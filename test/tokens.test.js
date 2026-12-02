// The token store (src/background/tokens.js) against the dev server's
// authorization server, which rotates refresh tokens and revokes a grant
// whose old refresh token is used again, as FTM's does.
//
// A stopped service worker is a store or a fetch that never returns from a
// chosen moment on; a new createTokens() over the same storage is the worker
// Chrome starts again.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTokens, REFRESH_KEY, ACCESS_KEY } from '../src/background/tokens.js';
import { memoryStore, stoppable, devServer } from './stand-ins.js';

let server;
before(async () => {
  server = await devServer();
});
after(() => server.close());

/** A fresh grant for monitor@example.com, through the authorize endpoint (consent decided without the page). */
async function code() {
  await server.control('/__dev/oauth', { action: 'auto', account: 'monitor@example.com', workspace: 'ws-monitor' });
  const crypto = globalThis.crypto;
  const verifier = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url');
  const challenge = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))).toString('base64url');
  const q = new URLSearchParams({ response_type: 'code', client_id: 'ftm-browser-extension', redirect_uri: server.redirect, code_challenge: challenge, code_challenge_method: 'S256', state: 's', resource: `${server.base}/api/v1/ext`, scope: 'identity:read monitoring:read monitoring:write' });
  const res = await fetch(`${server.base}/oauth/authorize?${q}`, { redirect: 'manual' });
  return { code: new URL(res.headers.get('location')).searchParams.get('code'), verifier };
}

/** Counts the requests to /oauth/token; `hold` lets a test stop the worker around one. */
function countingFetch(hold) {
  const calls = [];
  const fn = async (url, init) => {
    const form = new URLSearchParams(String(init.body));
    calls.push({ url, grant: form.get('grant_type'), refresh: form.get('refresh_token') });
    if (hold && hold.before) return new Promise(() => {});
    const response = await fetch(url, init);
    if (hold && hold.after) return new Promise(() => {});
    return response;
  };
  fn.calls = calls;
  return fn;
}

async function signedIn(local = memoryStore(), session = memoryStore()) {
  const tokens = createTokens({ local, session, fetch: countingFetch(), base: server.base });
  const { code: c, verifier } = await code();
  const result = await tokens.exchange({ code: c, verifier, redirectUri: server.redirect });
  assert.equal(result.ok, true);
  return { local, session };
}

const grants = async () => (await server.control('/__dev/oauth')).grants;

describe('tokens', () => {
  test('the code is exchanged; the refresh token is kept on disk, the access token in memory', async () => {
    await server.control('/__dev/reset', {});
    const local = memoryStore();
    const session = memoryStore();
    await signedIn(local, session);
    assert.match(local.data[REFRESH_KEY].refresh, /^[A-Za-z0-9_-]{20,}$/);
    assert.equal(local.data[REFRESH_KEY].scope, 'identity:read monitoring:read monitoring:write');
    assert.match(session.data[ACCESS_KEY].access, /^[A-Za-z0-9_-]{20,}$/);
    assert.ok(!(ACCESS_KEY in local.data) && !(REFRESH_KEY in session.data));
  });

  test('a wrong verifier is refused and nothing is stored', async () => {
    await server.control('/__dev/reset', {});
    const local = memoryStore();
    const tokens = createTokens({ local, session: memoryStore(), fetch: countingFetch(), base: server.base });
    const { code: c } = await code();
    const result = await tokens.exchange({ code: c, verifier: 'x'.repeat(43), redirectUri: server.redirect });
    assert.deepEqual(result, { ok: false, kind: 'rejected', error: 'invalid_grant' });
    assert.deepEqual(local.data, {});
  });

  test('a fresh access token is used as it is; one within a minute of its end is renewed', async () => {
    await server.control('/__dev/reset', {});
    const { local, session } = await signedIn();
    let t = Date.now();
    const f = countingFetch();
    const tokens = createTokens({ local, session, fetch: f, base: server.base, now: () => t });
    const first = await tokens.accessToken();
    assert.equal(first.access, session.data[ACCESS_KEY].access);
    assert.equal(f.calls.length, 0);
    t = session.data[ACCESS_KEY].expiresAt - 30000;
    const second = await tokens.accessToken();
    assert.equal(f.calls.length, 1);
    assert.notEqual(second.access, first.access);
  });

  test('the new refresh token is written before the new access token, both before the caller gets it', async () => {
    await server.control('/__dev/reset', {});
    const { local, session } = await signedIn();
    const order = [];
    const spy = (store, name) => ({ get: (k) => store.get(k), remove: (k) => store.remove(k), set: async (items) => { order.push(`${name}:${Object.keys(items)}`); await store.set(items); } });
    const tokens = createTokens({ local: spy(local, 'local'), session: spy(session, 'session'), fetch: countingFetch(), base: server.base });
    const result = await tokens.renew();
    order.push('returned');
    assert.equal(result.ok, true);
    assert.deepEqual(order, ['local:auth', 'session:token', 'returned']);
  });

  test('two callers at once: one renewal, one request, the same token', async () => {
    await server.control('/__dev/reset', {});
    const { local, session } = await signedIn();
    delete session.data[ACCESS_KEY];
    const f = countingFetch();
    const tokens = createTokens({ local, session, fetch: f, base: server.base });
    const [a, b, c] = await Promise.all([tokens.accessToken(), tokens.accessToken(), tokens.renew()]);
    assert.equal(f.calls.length, 1);
    assert.ok(a.ok && a.access === b.access && b.access === c.access);
    assert.equal((await grants())[0].reuse, 0);
  });

  test('two calls refused with the same token: the second uses the first one’s renewal', async () => {
    await server.control('/__dev/reset', {});
    const { local, session } = await signedIn();
    const f = countingFetch();
    const tokens = createTokens({ local, session, fetch: f, base: server.base });
    const old = (await tokens.accessToken()).access;
    const first = await tokens.renew(old);
    const second = await tokens.renew(old);
    assert.equal(f.calls.length, 1, 'the second 401 does not renew again');
    assert.equal(first.access, second.access);
  });

  describe('a worker stopped between the steps of a renewal, then started again', () => {
    // Each case: worker A renews and is stopped at one point; worker B, over the
    // same storage, then needs a token. What B does, and whether FTM saw a reused token.
    async function stopAt(point) {
      await server.control('/__dev/reset', {});
      const { local, session } = await signedIn();
      delete session.data[ACCESS_KEY]; // so that A must renew
      const before = local.data[REFRESH_KEY].refresh;
      const hold = { before: point === 'before-request', after: point === 'after-answer' };
      const stopLocal = stoppable(local, (op) => point === 'before-refresh-write' && op === 'set');
      const stopSession = stoppable(session, (op) => point === 'between-writes' && op === 'set');
      const a = createTokens({ local: stopLocal, session: stopSession, fetch: countingFetch(hold), base: server.base });
      const pending = a.renew();
      // A is stopped once its pending step can no longer finish; give it the time a renewal takes here.
      const settled = await Promise.race([pending.then(() => 'finished'), new Promise((r) => setTimeout(() => r('stopped'), 400))]);
      const afterA = { refresh: local.data[REFRESH_KEY]?.refresh, access: session.data[ACCESS_KEY]?.access };
      const f = countingFetch();
      const b = createTokens({ local, session, fetch: f, base: server.base });
      const result = await b.accessToken();
      return { settled, before, afterA, result, requestsByB: f.calls, grant: (await grants())[0], local, session };
    }

    test('stopped before its request went out: B renews with the same token, FTM is content', async () => {
      const r = await stopAt('before-request');
      assert.equal(r.settled, 'stopped');
      assert.equal(r.afterA.refresh, r.before);
      assert.equal(r.result.ok, true);
      assert.equal(r.requestsByB.length, 1);
      assert.equal(r.requestsByB[0].refresh, r.before);
      assert.equal(r.grant.reuse, 0);
    });

    test('stopped after FTM rotated the token but before its answer arrived: B’s renewal reuses the old token, FTM revokes the grant, B is signed out (the one case the client cannot cover)', async () => {
      const r = await stopAt('after-answer');
      assert.equal(r.settled, 'stopped');
      assert.equal(r.afterA.refresh, r.before, 'nothing was stored: the answer never arrived');
      assert.deepEqual(r.result, { ok: false, kind: 'revoked' });
      assert.equal(r.grant.reuse, 1);
      assert.equal(r.grant.revoked, true);
      assert.equal(r.local.data[REFRESH_KEY], undefined, 'B forgets the dead token');
    });

    test('stopped with the answer in hand, before writing it: as above (FTM rotated); B is signed out', async () => {
      const r = await stopAt('before-refresh-write');
      assert.equal(r.afterA.refresh, r.before);
      assert.equal(r.result.ok, false);
      assert.equal(r.result.kind, 'revoked');
    });

    test('stopped between writing the refresh token and the access token: B renews with the new refresh token, no reuse', async () => {
      const r = await stopAt('between-writes');
      assert.notEqual(r.afterA.refresh, r.before, 'the new refresh token was written first');
      assert.equal(r.afterA.access, undefined, 'the access token was not');
      assert.equal(r.result.ok, true);
      assert.equal(r.requestsByB[0].refresh, r.afterA.refresh);
      assert.equal(r.grant.reuse, 0);
      assert.equal(r.grant.revoked, false);
    });

    test('stopped after both writes, before the caller used the token: B uses it without a request', async () => {
      await server.control('/__dev/reset', {});
      const { local, session } = await signedIn();
      delete session.data[ACCESS_KEY];
      const a = createTokens({ local, session, fetch: countingFetch(), base: server.base });
      const renewed = await a.renew(); // written; "stopped" before anything used it
      const f = countingFetch();
      const b = createTokens({ local, session, fetch: f, base: server.base });
      assert.equal((await b.accessToken()).access, renewed.access);
      assert.equal(f.calls.length, 0);
    });
  });

  test('revoked on the website: the renewal is refused, both tokens are forgotten', async () => {
    await server.control('/__dev/reset', {});
    const { local, session } = await signedIn();
    await server.control('/__dev/oauth', { action: 'revoke', account: 'monitor@example.com' });
    const tokens = createTokens({ local, session, fetch: countingFetch(), base: server.base });
    assert.deepEqual(await tokens.renew(), { ok: false, kind: 'revoked' });
    assert.deepEqual(local.data, {});
    assert.deepEqual(session.data, {});
  });

  test('FTM unreachable or failing during a renewal: the tokens stay, the answer says unavailable', async () => {
    await server.control('/__dev/reset', {});
    const { local, session } = await signedIn();
    const kept = local.data[REFRESH_KEY].refresh;
    const offline = createTokens({ local, session, fetch: async () => { throw new TypeError('Failed to fetch'); }, base: server.base });
    assert.deepEqual(await offline.renew(), { ok: false, kind: 'unavailable' });
    await server.control('/__dev/fault', { endpoint: 'token', status: 503, code: 'temporarily_unavailable' });
    const failing = createTokens({ local, session, fetch: countingFetch(), base: server.base });
    assert.deepEqual(await failing.renew(), { ok: false, kind: 'unavailable' });
    await server.control('/__dev/fault', { endpoint: 'token', status: 429, code: 'rate_limited', retryAfter: 30 });
    const limited = await failing.renew();
    assert.equal(limited.kind, 'rate_limited');
    assert.ok(limited.retryAt > Date.now() + 25000);
    assert.equal(local.data[REFRESH_KEY].refresh, kept);
    assert.equal((await failing.renew()).ok, true, 'and works when FTM is back');
  });

  test('sign out: the tokens are forgotten first, then FTM is asked to revoke the grant', async () => {
    await server.control('/__dev/reset', {});
    const { local, session } = await signedIn();
    const order = [];
    const f = async (url, init) => {
      order.push(`fetch ${new URL(url).pathname} (tokens stored: ${REFRESH_KEY in local.data})`);
      return fetch(url, init);
    };
    const tokens = createTokens({ local, session, fetch: f, base: server.base });
    await tokens.signOut();
    assert.deepEqual(order, ['fetch /oauth/revoke (tokens stored: false)']);
    assert.deepEqual(local.data, {});
    assert.equal((await grants())[0].revoked, true);
    // Without a connection the tokens are forgotten all the same.
    const again = await signedIn();
    const offline = createTokens({ local: again.local, session: again.session, fetch: async () => { throw new TypeError('offline'); }, base: server.base });
    await offline.signOut();
    assert.deepEqual(again.local.data, {});
  });

  test('a sign-out while a renewal is on its way: the renewal’s token is not kept, and FTM is asked to drop it', async () => {
    await server.control('/__dev/reset', {});
    const { local, session } = await signedIn();
    delete session.data[ACCESS_KEY];
    let release;
    const gate = new Promise((r) => (release = r));
    const slow = async (url, init) => {
      const res = await fetch(url, init);
      if (new URLSearchParams(String(init.body)).get('grant_type') === 'refresh_token') await gate;
      return res;
    };
    const tokens = createTokens({ local, session, fetch: slow, base: server.base });
    const renewal = tokens.renew();
    await new Promise((r) => setTimeout(r, 100));
    await tokens.forget();
    release();
    assert.deepEqual(await renewal, { ok: false, kind: 'signed_out' });
    assert.deepEqual(local.data, {});
    assert.deepEqual(session.data, {});
    await new Promise((r) => setTimeout(r, 200));
    assert.equal((await grants())[0].revoked, true, 'the token it got was revoked');
  });

  test('every request of the token store goes to /oauth/ on the API host, nowhere else', async () => {
    await server.control('/__dev/reset', {});
    const { local, session } = await signedIn();
    const urls = [];
    const f = (url, init) => {
      urls.push(url);
      return fetch(url, init);
    };
    const tokens = createTokens({ local, session, fetch: f, base: server.base });
    await tokens.renew();
    await tokens.signOut();
    assert.deepEqual(urls, [`${server.base}/oauth/token`, `${server.base}/oauth/revoke`]);
  });
});
