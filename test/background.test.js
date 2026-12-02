// The background's session cache, the API client's back-off, and the answer
// logic: cache first, one request for the rest (src/background/).

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { SessionCache, MAX_TTL_MS } from '../src/background/cache.js';
import { createApi, Backoff, retryAfterMs, maxAgeMs, fitRequest, MAX_BODY_BYTES } from '../src/background/api.js';
import { createAnswers } from '../src/background/answers.js';
import { readingKey } from '../src/detect.js';

/** chrome.storage.session stand-in. */
function memoryStore() {
  const data = {};
  return {
    data,
    async get(keys) {
      if (keys === null) return { ...data };
      const list = Array.isArray(keys) ? keys : [keys];
      return Object.fromEntries(list.filter((k) => k in data).map((k) => [k, data[k]]));
    },
    async set(items) {
      Object.assign(data, structuredClone(items));
    },
    async remove(keys) {
      for (const k of [].concat(keys)) delete data[k];
    },
  };
}

function clock(start = 1_000_000) {
  const c = { t: start, now: () => c.t };
  return c;
}

/** A fetch stand-in that answers from a queue and records every call. */
function fakeFetch(responses) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init, body: init.body ? JSON.parse(init.body) : null });
    const next = responses.shift();
    if (!next) throw new Error('unexpected request');
    if (next === 'network') throw new TypeError('Failed to fetch');
    const headers = new Map(Object.entries(next.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
    return {
      ok: next.status >= 200 && next.status < 300,
      status: next.status,
      headers: { get: (k) => headers.get(k.toLowerCase()) ?? null },
      json: async () => (typeof next.body === 'function' ? next.body(calls[calls.length - 1]) : next.body),
    };
  };
  fn.calls = calls;
  return fn;
}

describe('session cache', () => {
  test('values live until they expire, 24 hours at most', async () => {
    const store = memoryStore();
    const c = clock();
    const cache = new SessionCache(store, c.now);
    await cache.set([['a', 1, 1000], ['b', 2, 7 * 24 * 3600 * 1000]]);
    assert.deepEqual([...(await cache.get(['a', 'b', 'x']))], [['a', 1], ['b', 2]]);
    c.t += 1001;
    assert.deepEqual([...(await cache.get(['a', 'b']))], [['b', 2]]);
    assert.ok(!('c:a' in store.data), 'expired entries leave storage');
    c.t += MAX_TTL_MS;
    assert.equal((await cache.get(['b'])).size, 0, 'capped at 24 hours');
  });

  test('a restarted worker reads what is in session storage', async () => {
    const store = memoryStore();
    const c = clock();
    await new SessionCache(store, c.now).set([['k', { v: 1 }, 5000]]);
    const again = new SessionCache(store, c.now);
    assert.deepEqual((await again.get(['k'])).get('k'), { v: 1 });
  });

  test('entries removed elsewhere (a clear) are forgotten in memory too', async () => {
    const store = memoryStore();
    const cache = new SessionCache(store);
    await cache.set([['k', 1, 5000]]);
    cache.forgetRemoved({ 'c:k': { oldValue: {} } });
    assert.equal((await cache.get(['k'])).size, 0);
  });

  test('pruning keeps the cache under its size', async () => {
    const store = memoryStore();
    const cache = new SessionCache(store);
    const entries = [];
    for (let i = 0; i < 5200; i++) entries.push([`k${i}`, i, 60000]);
    await cache.set(entries);
    assert.ok(cache.memory.size <= 5000, `${cache.memory.size}`);
    assert.equal((await cache.get(['k5199'])).get('k5199'), 5199, 'the newest stay');
  });
});

describe('Retry-After and Cache-Control', () => {
  test('seconds, an HTTP date, nothing, nonsense; between 1 s and 1 h', () => {
    const now = Date.parse('2026-12-02T10:00:00Z');
    assert.equal(retryAfterMs('30', now), 30000);
    assert.equal(retryAfterMs('Wed, 02 Dec 2026 10:01:00 GMT', now), 60000);
    assert.equal(retryAfterMs(null, now, 60), 60000);
    assert.equal(retryAfterMs('soon', now, 10), 10000);
    assert.equal(retryAfterMs('0', now), 1000);
    assert.equal(retryAfterMs('999999', now), 3600000);
  });

  test('max-age', () => {
    assert.equal(maxAgeMs('public, max-age=3600', 1), 3600000);
    assert.equal(maxAgeMs('no-store', 5), 5);
  });

  test('a request is cut to 16 KB, low-confidence names (last) first', () => {
    // 3-byte characters: 50 names of 115 characters are about 17 KB of JSON.
    const names = Array.from({ length: 50 }, (_, i) => ({ form: 'SIA', name: `${'€'.repeat(112)} ${i}` }));
    const codes = Array.from({ length: 50 }, (_, i) => String(40000000000 + i));
    const fitted = fitRequest({ codes, names });
    assert.ok(new TextEncoder().encode(JSON.stringify(fitted)).length <= MAX_BODY_BYTES);
    assert.equal(fitted.codes.length, 50);
    assert.ok(fitted.names.length < 50 && fitted.names.length > 30);
    assert.deepEqual(fitted.names, names.slice(0, fitted.names.length));
  });
});

describe('API client', () => {
  const setup = (responses) => {
    const c = clock();
    const store = memoryStore();
    const fetch = fakeFetch(responses);
    const api = createApi({ base: 'https://api.test', version: '1.2.3', fetch, backoff: new Backoff(store, c.now), now: c.now });
    return { api, fetch, c, store };
  };

  test('a resolve request carries only codes and names, no cookies, no referrer, nothing cached on disk', async () => {
    const { api, fetch } = setup([{ status: 200, body: { companies: {}, codes: {}, names: [] } }]);
    await api.resolve({ codes: ['40003032949'], names: [{ form: 'AS', name: 'Latvenergo' }], url: 'https://secret.example/page', text: 'page text' });
    const [call] = fetch.calls;
    assert.equal(call.url, 'https://api.test/api/v1/com/registry/resolve');
    assert.deepEqual(Object.keys(call.body).sort(), ['codes', 'names']);
    assert.equal(call.init.credentials, 'omit');
    assert.equal(call.init.cache, 'no-store');
    assert.equal(call.init.referrerPolicy, 'no-referrer');
    assert.equal(call.init.headers['X-FTM-Client'], 'extension/1.2.3 (chrome)');
    assert.equal(call.init.method, 'POST');
  });

  test('429: blocked until Retry-After, without another request; then allowed again', async () => {
    const { api, fetch, c } = setup([
      { status: 429, headers: { 'Retry-After': '30' }, body: { code: 'rate_limited', message_key: 'error.rate_limited' } },
      { status: 200, body: { companies: {}, codes: {}, names: [] } },
    ]);
    const first = await api.resolve({ codes: ['40003032949'] });
    assert.deepEqual(first.error, { kind: 'rate_limited', retryAt: c.t + 30000 });
    c.t += 29000;
    const second = await api.resolve({ codes: ['40003032949'] });
    assert.equal(second.error.kind, 'rate_limited');
    assert.equal(fetch.calls.length, 1, 'no request while blocked');
    c.t += 1001;
    const third = await api.resolve({ codes: ['40003032949'] });
    assert.equal(third.ok, true);
    assert.equal(fetch.calls.length, 2);
  });

  test('503 name_lookup_unavailable pauses names only; resolve_timeout pauses resolve', async () => {
    const { api, c } = setup([
      { status: 503, headers: { 'Retry-After': '60' }, body: { code: 'name_lookup_unavailable', message_key: 'error.service_unavailable' } },
      { status: 503, headers: { 'Retry-After': '10' }, body: { code: 'resolve_timeout' } },
    ]);
    const first = await api.resolve({ names: [{ form: 'AS', name: 'X' }] });
    assert.equal(first.error.kind, 'names_unavailable');
    assert.equal((await api.namesBlocked()).until, c.t + 60000);
    const second = await api.resolve({ codes: ['40003032949'] });
    assert.equal(second.error.kind, 'unavailable');
    assert.equal(second.error.retryAt, c.t + 10000);
  });

  test('500 pauses for ten seconds; a network failure does not pause', async () => {
    const { api, fetch, c } = setup([{ status: 500, body: { code: 'db_error' } }, 'network', 'network']);
    assert.deepEqual((await api.card('40003032949')).error, { kind: 'unavailable', retryAt: c.t + 10000 });
    assert.equal((await api.card('40003032949')).error.kind, 'unavailable');
    assert.equal(fetch.calls.length, 1);
    c.t += 10001;
    assert.equal((await api.card('40003032949')).error.kind, 'network');
    assert.equal((await api.card('40003032949')).error.kind, 'network');
    assert.equal(fetch.calls.length, 3);
  });

  test('the card: its max-age, a 404 for five minutes, a bad number refused without a request', async () => {
    const { api, fetch } = setup([
      { status: 200, headers: { 'Cache-Control': 'public, max-age=3600' }, body: { regcode: '40003032949' } },
      { status: 404, headers: { 'Cache-Control': 'public, max-age=300' }, body: { code: 'not_found' } },
    ]);
    const ok = await api.card('40003032949');
    assert.equal(ok.maxAge, 3600000);
    assert.equal(fetch.calls[0].url, 'https://api.test/api/v1/com/registry/records/40003032949/card');
    assert.equal(fetch.calls[0].init.method, 'GET');
    const missing = await api.card('40003032948');
    assert.equal(missing.status, 404);
    assert.equal(missing.maxAge, 300000);
    assert.equal((await api.card('../../etc')).error.kind, 'error');
    assert.equal(fetch.calls.length, 2);
  });
});

describe('answers: cache first, one request for the rest', () => {
  const resolveBody = (call) => {
    const codes = Object.fromEntries((call.body.codes || []).map((c) => [c, c === '40003032949' ? 'found' : 'not_found']));
    const names = (call.body.names || []).map((n) => (n.name.toLowerCase() === 'latvenergo' ? { match: 'exact', regcode: '40003032949' } : n.name.toLowerCase() === 'ozoli' ? { match: 'ambiguous', count: 84 } : { match: 'none' }));
    const companies = codes['40003032949'] || names.some((n) => n.regcode) ? { '40003032949': { regcode: '40003032949', name: 'Akciju sabiedrība "Latvenergo"', status: 'REGISTERED' } } : {};
    return { companies, codes, names };
  };

  const setup = (responses) => {
    const c = clock();
    const store = memoryStore();
    const fetch = fakeFetch(responses);
    const api = createApi({ base: 'https://api.test', version: '1', fetch, backoff: new Backoff(store, c.now), now: c.now });
    const answers = createAnswers({ cache: new SessionCache(store, c.now), api });
    return { answers, fetch, c };
  };

  test('a second scan asks only for what the first did not', async () => {
    const { answers, fetch } = setup([{ status: 200, body: resolveBody }, { status: 200, body: resolveBody }]);
    const first = await answers.resolve({ codes: ['40003032949'], names: [{ form: 'AS', name: 'Latvenergo' }, { form: 'ZS', name: 'Ozoli' }] });
    assert.equal(first.answers.codes['40003032949'], 'found');
    assert.deepEqual(first.answers.names[readingKey('ZS', 'Ozoli')], { match: 'ambiguous', count: 84 });
    assert.equal(first.answers.companies['40003032949'].name, 'Akciju sabiedrība "Latvenergo"');
    const second = await answers.resolve({ codes: ['40003032949', '40003053029'], names: [{ form: 'AS', name: 'Latvenergo' }, { form: 'SIA', name: 'Jauns' }] });
    assert.equal(fetch.calls.length, 2);
    assert.deepEqual(fetch.calls[1].body, { codes: ['40003053029'], names: [{ form: 'SIA', name: 'Jauns' }] });
    assert.equal(second.answers.codes['40003032949'], 'found', 'from the cache');
    assert.equal(second.answers.companies['40003032949'].regcode, '40003032949', 'the company too');
  });

  test('everything cached: no request at all', async () => {
    const { answers, fetch } = setup([{ status: 200, body: resolveBody }]);
    await answers.resolve({ codes: ['40003032949'] });
    await answers.resolve({ codes: ['40003032949'] });
    assert.equal(fetch.calls.length, 1);
  });

  test('cached answers expire after 24 hours', async () => {
    const { answers, fetch, c } = setup([{ status: 200, body: resolveBody }, { status: 200, body: resolveBody }]);
    await answers.resolve({ codes: ['40003032949'] });
    c.t += MAX_TTL_MS + 1;
    await answers.resolve({ codes: ['40003032949'] });
    assert.equal(fetch.calls.length, 2);
  });

  test('while names are paused, numbers still go and the names wait', async () => {
    const { answers, fetch } = setup([
      { status: 503, headers: { 'Retry-After': '60' }, body: { code: 'name_lookup_unavailable' } },
      { status: 200, body: resolveBody },
    ]);
    const first = await answers.resolve({ codes: ['40003032949'], names: [{ form: 'AS', name: 'Latvenergo' }] });
    assert.equal(first.error.kind, 'names_unavailable');
    assert.equal(Object.keys(first.answers.codes).length, 0, 'one request per scan: the numbers wait for the next one');
    const second = await answers.resolve({ codes: ['40003032949'], names: [{ form: 'AS', name: 'Latvenergo' }] });
    assert.deepEqual(fetch.calls[1].body, { codes: ['40003032949'], names: [] });
    assert.equal(second.answers.codes['40003032949'], 'found');
    assert.equal(second.error.kind, 'names_unavailable');
  });

  test('an error leaves cached answers in place and says why the rest is missing', async () => {
    const { answers } = setup([{ status: 200, body: resolveBody }, { status: 429, headers: { 'Retry-After': '20' }, body: { code: 'rate_limited' } }]);
    await answers.resolve({ codes: ['40003032949'] });
    const reply = await answers.resolve({ codes: ['40003032949', '40003053029'] });
    assert.equal(reply.answers.codes['40003032949'], 'found');
    assert.equal(reply.error.kind, 'rate_limited');
  });

  test('cards: cached, asked once while in flight, 404 remembered', async () => {
    const { answers, fetch } = setup([
      { status: 200, headers: { 'Cache-Control': 'public, max-age=3600' }, body: { regcode: '40003032949', name: 'X' } },
      { status: 404, headers: { 'Cache-Control': 'public, max-age=300' }, body: { code: 'not_found' } },
    ]);
    const [a, b] = await Promise.all([answers.card('40003032949'), answers.card('40003032949')]);
    assert.equal(a.card.regcode, '40003032949');
    assert.equal(b.card.regcode, '40003032949');
    assert.equal((await answers.card('40003032949')).card.name, 'X');
    assert.equal(fetch.calls.length, 1);
    assert.equal((await answers.card('40003032948')).error.kind, 'not_found');
    assert.equal((await answers.card('40003032948')).error.kind, 'not_found');
    assert.equal(fetch.calls.length, 2);
  });

  test('lookups: a number, a form with a name, several, none, plain text', async () => {
    const { answers, fetch } = setup([{ status: 200, body: resolveBody }, { status: 200, body: resolveBody }, { status: 200, body: resolveBody }, { status: 200, body: resolveBody }]);
    assert.deepEqual(await answers.lookup('LV 4000 303 2949'), { kind: 'company', regcode: '40003032949', company: { regcode: '40003032949', name: 'Akciju sabiedrība "Latvenergo"', status: 'REGISTERED' }, match: 'found' });
    assert.equal((await answers.lookup('akciju sabiedrība latvenergo')).regcode, '40003032949');
    assert.deepEqual(await answers.lookup('ZS "Ozoli"'), { kind: 'ambiguous', form: 'ZS', name: 'Ozoli', count: 84 });
    assert.equal((await answers.lookup('SIA Nekāda Firma')).kind, 'none');
    assert.deepEqual(await answers.lookup('Jānis Bērziņš'), { kind: 'text', text: 'Jānis Bērziņš' });
    assert.equal(fetch.calls.length, 4, 'plain text goes to no API');
  });
});
