// The local dev server answers as the contract says (docs/api-contract.md),
// on a tiny register built here, so the test needs nothing from .local/.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createDevServer } from '../tools/dev-server.js';
import { normalizeName } from '../src/detect.js';
import { devServer } from './stand-ins.js';

const ROWS = [
  { id: '1', code: '40003032949', legalName: 'Akciju sabiedrība "Latvenergo"', shortName: 'LATVENERGO', status: 'REGISTERED', type: 'PUBLIC_LIMITED_COMPANY_AS' },
  { id: '2', code: '40003989325', legalName: 'Sabiedrība ar ierobežotu atbildību "IMPEROS"', shortName: 'IMPEROS', status: 'REMOVED', type: 'LIMITED_LIABILITY_COMPANY_SIA' },
  { id: '3', code: '40000000001', legalName: 'ZS "OZOLI"', shortName: 'OZOLI', status: 'REGISTERED', type: 'FARM_ZEM' },
  { id: '4', code: '40000000002', legalName: 'ZS "OZOLI"', shortName: 'OZOLI', status: 'REGISTERED', type: 'FARM_ZEM' },
  { id: '5', code: '40000000003', legalName: 'SIA "KRAMERS"', shortName: 'KRAMERS', status: 'REGISTERED', type: 'LIMITED_LIABILITY_COMPANY_SIA' },
];

function tinyRegister() {
  const byCode = new Map();
  const byName = new Map();
  for (const row of ROWS) {
    byCode.set(row.code, row);
    const key = normalizeName(row.shortName);
    if (!byName.has(key)) byName.set(key, []);
    byName.get(key).push(row);
  }
  return { byCode, byName, byId: new Map(), byFormer: new Map() };
}

let dev;
let base;
before(async () => {
  dev = createDevServer({ register: tinyRegister() });
  const address = await dev.listen(0, '127.0.0.1');
  base = `http://127.0.0.1:${address.port}`;
});
after(() => dev.close());

const post = (body, headers = {}) => fetch(`${base}/api/v1/com/registry/resolve`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
const control = (path, body) => fetch(base + path, { method: 'POST', body: JSON.stringify(body || {}) });

describe('resolve', () => {
  test('numbers and names, as in the contract', async () => {
    await control('/__dev/reset');
    const res = await post({ codes: ['40003032949', '40003032948', '400030329'], names: [{ form: 'AS', name: '„Latvenergo”' }, { form: 'ZS', name: 'Ozoli' }, { form: 'SIA', name: 'Imperos' }, { form: 'AS', name: 'Imperos' }, { form: 'SIA', name: "Kramer's" }] });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('access-control-allow-origin'), null, 'no CORS headers, like the real API');
    const body = await res.json();
    assert.deepEqual(body.codes, { '40003032949': 'found', '40003032948': 'not_found', '400030329': 'not_found' });
    assert.deepEqual(body.names, [
      { match: 'exact', regcode: '40003032949' },
      { match: 'ambiguous', count: 2 },
      { match: 'removed', regcode: '40003989325' },
      { match: 'none' },
      { match: 'exact', regcode: '40000000003' },
    ]);
    assert.deepEqual(Object.keys(body.companies).sort(), ['40000000003', '40003032949', '40003989325']);
    const removed = body.companies['40003989325'];
    assert.equal(removed.status, 'REMOVED');
    assert.match(removed.terminated, /^\d{4}-\d{2}-\d{2}$/);
  });

  test('limits and malformed bodies are 400 invalid_request', async () => {
    await control('/__dev/reset');
    const cases = [
      { codes: Array(51).fill('40003032949') },
      { names: Array(51).fill({ form: 'SIA', name: 'x' }) },
      { names: [{ form: 'SIA', name: 'x'.repeat(121) }] },
      { codes: 'nope' },
      '{"codes": [',
      JSON.stringify({ names: [{ form: 'SIA', name: 'x'.repeat(100) }], pad: 'y'.repeat(17000) }),
    ];
    for (const body of cases) {
      const res = await post(body);
      assert.equal(res.status, 400, JSON.stringify(body).slice(0, 60));
      assert.deepEqual(await res.json(), { code: 'invalid_request', message_key: 'error.invalid_input' });
    }
    const gz = await post('{}', { 'Content-Encoding': 'gzip' });
    assert.equal(gz.status, 400);
  });

  test('30 a minute per address, then 429 with Retry-After', async () => {
    await control('/__dev/reset');
    for (let i = 0; i < 30; i++) assert.equal((await post({})).status, 200);
    const res = await post({});
    assert.equal(res.status, 429);
    assert.ok(Number(res.headers.get('retry-after')) > 0);
    assert.equal((await res.json()).code, 'rate_limited');
  });

  test('faults on purpose: 503 name_lookup_unavailable with Retry-After 60, once', async () => {
    await control('/__dev/reset');
    await control('/__dev/fault', { endpoint: 'resolve', status: 503, code: 'name_lookup_unavailable', retryAfter: 60 });
    const res = await post({ names: [{ form: 'AS', name: 'Latvenergo' }] });
    assert.equal(res.status, 503);
    assert.equal(res.headers.get('retry-after'), '60');
    assert.equal((await res.json()).code, 'name_lookup_unavailable');
    assert.equal((await post({})).status, 200);
  });

  test('the request log keeps what was sent', async () => {
    await control('/__dev/reset');
    await post({ codes: ['40003032949'] }, { 'X-FTM-Client': 'extension/1 (chrome)' });
    const log = await (await fetch(`${base}/__dev/requests`)).json();
    assert.equal(log.length, 1);
    assert.deepEqual(log[0].body, { codes: ['40003032949'] });
    assert.equal(log[0].headers['x-ftm-client'], 'extension/1 (chrome)');
  });
});

describe('card', () => {
  test('a card, a 404, a 400; Cache-Control as in the contract', async () => {
    await control('/__dev/reset');
    const ok = await fetch(`${base}/api/v1/com/registry/records/LV40003032949/card`);
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get('cache-control'), 'public, max-age=3600');
    const card = await ok.json();
    assert.equal(card.financials.revenue, 949824000);
    assert.deepEqual(Object.keys(card).sort(), ['address', 'financials', 'nace', 'name', 'regcode', 'registered', 'status', 'taxes', 'terminated', 'type']);
    const missing = await fetch(`${base}/api/v1/com/registry/records/40003032948/card`);
    assert.equal(missing.status, 404);
    assert.equal(missing.headers.get('cache-control'), 'public, max-age=300');
    const bad = await fetch(`${base}/api/v1/com/registry/records/abc/card`);
    assert.equal(bad.status, 400);
    assert.equal((await bad.json()).code, 'invalid_registration_code');
  });

  test('every scenario can be asked for, and none sends zero in place of unknown', async () => {
    await control('/__dev/reset');
    for (const scenario of ['full', 'loss', 'partial', 'none', 'quality', 'taxes', 'small']) {
      await control('/__dev/config', { scenarios: { '40000000001': scenario } });
      const card = await (await fetch(`${base}/api/v1/com/registry/records/40000000001/card`)).json();
      if (scenario === 'none') assert.deepEqual([card.nace, card.financials, card.taxes], [null, null, null]);
      if (scenario === 'loss') assert.ok(card.financials.net_income < 0);
      if (scenario === 'quality') assert.equal(card.financials.quality[0].code, 'rounding_unit_mismatch');
      if (scenario === 'taxes') assert.equal(card.financials, null);
      if (scenario === 'small') assert.ok(card.financials.revenue < 1000000);
      if (scenario === 'partial') assert.equal(card.nace.name, undefined);
      const json = JSON.stringify(card);
      assert.ok(!/":0[,}]/.test(json), `${scenario}: ${json}`);
    }
  });

  test('given cards (answers saved from staging) are sent as they are, and resolve names their identity', async () => {
    await control('/__dev/reset');
    const given = { regcode: '40003032949', name: 'Akciju sabiedrība "Latvenergo"', type: 'PUBLIC_LIMITED_COMPANY_AS', status: 'REGISTERED', registered: '1991-10-08', terminated: null, address: 'Pulkveža Brieža iela 12, Rīga, LV-1010', nace: { code: '35.12', name: 'Elektroenerģijas ražošana no atjaunojamiem resursiem' }, financials: null, taxes: null };
    await control('/__dev/config', { cards: { '40003032949': given } });
    const card = await (await fetch(`${base}/api/v1/com/registry/records/40003032949/card`)).json();
    assert.deepEqual(card, given);
    const body = await (await post({ codes: ['40003032949'], names: [{ form: 'AS', name: 'Latvenergo' }] })).json();
    const identity = Object.fromEntries(Object.entries(given).filter(([key]) => !['nace', 'financials', 'taxes'].includes(key)));
    assert.deepEqual(body.companies['40003032949'], identity);
    await control('/__dev/reset');
    const generated = await (await fetch(`${base}/api/v1/com/registry/records/40003032949/card`)).json();
    assert.equal(generated.financials.revenue, 949824000, 'a reset forgets the given cards');
  });
});

describe('signing in and the account endpoints (sections 4 and 5)', () => {
  let server;
  before(async () => {
    server = await devServer();
  });
  after(() => server.close());

  const authorizeUrl = (overrides = {}) => {
    const q = new URLSearchParams({ response_type: 'code', client_id: 'ftm-browser-extension', redirect_uri: server.redirect, code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM', code_challenge_method: 'S256', state: 'st', resource: `${server.base}/api/v1/ext`, scope: 'identity:read monitoring:read monitoring:write', ...overrides });
    return `${server.base}/oauth/authorize?${q}`;
  };
  const VERIFIER = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';

  async function grant(account, workspace, scope) {
    await server.control('/__dev/oauth', { action: 'auto', account, workspace });
    const res = await fetch(authorizeUrl(scope ? { scope } : {}), { redirect: 'manual' });
    const code = new URL(res.headers.get('location')).searchParams.get('code');
    const token = await fetch(`${server.base}/oauth/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', code, code_verifier: VERIFIER, client_id: 'ftm-browser-extension', redirect_uri: server.redirect, resource: `${server.base}/api/v1/ext` }) });
    return { code, tokens: await token.json() };
  }
  const ext = (path, access, init = {}) => fetch(`${server.base}/api/v1/ext/${path}`, { ...init, headers: { Authorization: `Bearer ${access}`, ...(init.headers || {}) } });

  test('a bad client, redirect address, PKCE method or resource is refused on the page, never redirected', async () => {
    await server.control('/__dev/reset', {});
    for (const bad of [{ client_id: 'other' }, { redirect_uri: 'https://evil.chromiumapp.org/oauth' }, { code_challenge_method: 'plain' }, { resource: 'https://elsewhere/api' }, { scope: 'legal:read' }, { state: '' }]) {
      const res = await fetch(authorizeUrl(bad), { redirect: 'manual' });
      assert.equal(res.status, 400, JSON.stringify(bad));
      assert.equal(res.headers.get('location'), null);
    }
  });

  test('the consent page: choose an account, then a workspace; allow sends back code, state and iss; deny sends access_denied', async () => {
    await server.control('/__dev/reset', {});
    const start = await fetch(authorizeUrl(), { redirect: 'manual' });
    const consent = new URL(start.headers.get('location'), server.base);
    assert.equal(consent.pathname, '/oauth/consent');
    const accounts = await (await fetch(consent)).text();
    for (const email of ['free@example.com', 'viewer@example.com', 'monitor@example.com', 'business@example.com', 'full@example.com', 'new@example.com']) assert.ok(accounts.includes(email), email);
    const choose = await (await fetch(`${consent}&account=monitor@example.com`)).text();
    assert.ok(choose.includes('value="ws-monitor"') && choose.includes('value="ws-team"'));
    const request = consent.searchParams.get('request');
    const allow = await fetch(`${server.base}/oauth/consent`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ request, account: 'monitor@example.com', workspace: 'ws-team', decision: 'allow' }) });
    const back = new URL(allow.headers.get('location'));
    assert.equal(back.origin + back.pathname, server.redirect);
    assert.deepEqual([...back.searchParams.keys()].sort(), ['code', 'iss', 'state']);
    assert.equal(back.searchParams.get('iss'), server.base);
    const again = await fetch(authorizeUrl(), { redirect: 'manual' });
    const second = new URL(again.headers.get('location'), server.base).searchParams.get('request');
    const deny = await fetch(`${server.base}/oauth/consent`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ request: second, account: 'monitor@example.com', workspace: 'ws-monitor', decision: 'deny' }) });
    const refused = new URL(deny.headers.get('location'));
    assert.equal(refused.searchParams.get('error'), 'access_denied');
    assert.equal(refused.searchParams.get('code'), null);
  });

  test('"no account yet" makes one: Free, nothing monitored', async () => {
    await server.control('/__dev/reset', {});
    const { tokens } = await grant('new@example.com', 'ws-new');
    const me = await (await ext('me', tokens.access_token)).json();
    assert.deepEqual([me.account.email, me.plan.paid, me.can.monitor, me.monitoring.used, me.monitoring.limit], ['new@example.com', false, true, 0, 10]);
  });

  test('a code works once; used again, its grant is revoked', async () => {
    await server.control('/__dev/reset', {});
    const { code, tokens } = await grant('free@example.com', 'ws-free');
    const reuse = await fetch(`${server.base}/oauth/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', code, code_verifier: VERIFIER, client_id: 'ftm-browser-extension', redirect_uri: server.redirect, resource: `${server.base}/api/v1/ext` }) });
    assert.equal(reuse.status, 400);
    assert.equal((await ext('me', tokens.access_token)).status, 401);
  });

  test('me, the list with ETag and 304, PUT and DELETE answers, changes; private, no-store', async () => {
    await server.control('/__dev/reset', {});
    const { tokens } = await grant('monitor@example.com', 'ws-monitor');
    const me = await ext('me', tokens.access_token);
    assert.equal(me.headers.get('cache-control'), 'private, no-store');
    const list = await ext('monitoring/companies', tokens.access_token);
    const etag = list.headers.get('etag');
    assert.deepEqual(await list.json(), { direct: ['40003032949', '40003074764'], group: ['40003520643'] });
    assert.equal((await ext('monitoring/companies', tokens.access_token, { headers: { 'If-None-Match': etag } })).status, 304);
    assert.deepEqual(await (await ext('monitoring/companies/40003053029', tokens.access_token, { method: 'PUT' })).json(), { state: 'direct', monitoring: { used: 4, limit: 250 } });
    assert.equal((await ext('monitoring/companies', tokens.access_token, { headers: { 'If-None-Match': etag } })).status, 200, 'the list changed');
    assert.deepEqual(await (await ext('monitoring/companies/40003053029', tokens.access_token, { method: 'DELETE' })).json(), { state: 'none', monitoring: { used: 3, limit: 250 } });
    assert.deepEqual(await (await ext('monitoring/companies/40003053029', tokens.access_token, { method: 'DELETE' })).json(), { state: 'none' });
    assert.equal((await ext('monitoring/companies/12345', tokens.access_token, { method: 'PUT' })).status, 404, 'malformed: not_found');
    const changes = await (await ext('monitoring/changes?limit=500', tokens.access_token)).json();
    assert.equal(changes.changes.length, 8, 'limit clamped to 50; the account has 8');
    assert.match(changes.changes[0].detected_at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/);
  });

  test('rights: Free has no changes; a viewer may not change monitoring; a restricted member sees none; a token without the scope is forbidden', async () => {
    await server.control('/__dev/reset', {});
    const free = await grant('free@example.com', 'ws-free');
    assert.equal((await (await ext('monitoring/changes', free.tokens.access_token)).json()).code, 'plan_required');
    const viewer = await grant('viewer@example.com', 'ws-shared');
    assert.equal((await (await ext('monitoring/companies/40003053029', viewer.tokens.access_token, { method: 'PUT' })).json()).code, 'forbidden');
    await server.control('/__dev/account', { email: 'viewer@example.com', role: 'restricted' });
    const me = await (await ext('me', viewer.tokens.access_token)).json();
    assert.deepEqual([me.monitoring, me.can.monitor, me.can.changes], [null, false, false]);
    const narrow = await grant('monitor@example.com', 'ws-monitor', 'identity:read');
    const refused = await ext('monitoring/companies/40003053029', narrow.tokens.access_token, { method: 'PUT' });
    assert.equal(refused.status, 403);
    assert.match(refused.headers.get('www-authenticate'), /insufficient_scope/);
  });
});
