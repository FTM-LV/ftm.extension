// The signed-in side, without a browser: the account state machine, the
// monitored-company list and its ETag, the changes and what is unseen, the
// account endpoints' client, own automatic sites (rules, the never-offered
// list, the registration), and the background's account code end to end
// against the dev server.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { reduce, initialAccount, current, entitlements, readMe } from '../src/background/account-state.js';
import { MonitoredList, readCompanies, STALE_MS } from '../src/background/monitored.js';
import { readChanges, unseen, isUnseen, changeLabelKey, CHANGE_TYPES } from '../src/shared/changes.js';
import { createTokens } from '../src/background/tokens.js';
import { createExtApi } from '../src/background/ext-api.js';
import { Backoff } from '../src/background/api.js';
import { createAccount, PANEL_FLOOR_MS } from '../src/background/account.js';
import { createOwnSites, SCRIPT_ID } from '../src/background/own-sites.js';
import { siteHostOf, neverReason, offerFor, normalizeOwnSites, originPattern, hostOfPattern, isBuiltInSite, OWN_SITES_MAX } from '../src/shared/own-sites.js';
import { NEVER_SITES, NEVER_REASONS } from '../src/shared/never-sites.js';
import { memoryStore, clock, devServer, COMPANIES } from './stand-ins.js';

const ME = {
  account: { email: 'name@example.com' },
  workspace: { id: 'ws1', name: 'Personīgā darbvieta' },
  plan: { code: 'personal_monitor', name: 'Monitor', paid: true },
  can: { monitor: true, own_sites: true, changes: true },
  monitoring: { used: 12, limit: 250 },
};

describe('the account state machine', () => {
  test('sign in: signing in, then signed in with the account', () => {
    let s = reduce(initialAccount(), { type: 'start' }, 10);
    assert.equal(s.status, 'signing_in');
    s = reduce(s, { type: 'signed_in', me: ME, at: 11 }, 11);
    assert.equal(s.status, 'signed_in');
    assert.equal(s.me.account.email, 'name@example.com');
    assert.deepEqual(entitlements(s), { signedIn: true, monitor: true, ownSites: true, changes: true });
  });

  test('each way a sign-in ends without an account, with its reason', () => {
    for (const reason of ['cancelled', 'denied', 'unavailable', 'error']) {
      const s = reduce(reduce(initialAccount(), { type: 'start' }), { type: reason });
      assert.deepEqual([s.status, s.reason], ['signed_out', reason]);
    }
  });

  test('each way a session ends: revoked on the website, workspace access lost, signed out by the person', () => {
    const signedIn = reduce(reduce(initialAccount(), { type: 'start' }), { type: 'signed_in', me: ME });
    for (const reason of ['revoked', 'access_lost', 'signed_out']) {
      const s = reduce(signedIn, { type: reason });
      assert.deepEqual([s.status, s.reason, s.me], ['signed_out', reason, null]);
      assert.equal(reduce(s, { type: 'dismiss' }).reason, null);
    }
  });

  test('signed in: FTM unavailable is a passing problem, not a sign-out; a new me clears it', () => {
    const signedIn = reduce(reduce(initialAccount(), { type: 'start' }), { type: 'signed_in', me: ME });
    const trouble = reduce(signedIn, { type: 'unavailable' });
    assert.deepEqual([trouble.status, trouble.problem], ['signed_in', 'unavailable']);
    const later = reduce(trouble, { type: 'me', me: { ...ME, plan: { code: 'free', name: 'Free', paid: false }, can: { monitor: true, own_sites: false, changes: false } } });
    assert.equal(later.problem, null);
    assert.deepEqual(entitlements(later), { signedIn: true, monitor: true, ownSites: false, changes: false });
  });

  test('a usage answer updates the allowance; events out of turn change nothing', () => {
    const signedIn = reduce(reduce(initialAccount(), { type: 'start' }), { type: 'signed_in', me: ME });
    assert.deepEqual(reduce(signedIn, { type: 'usage', monitoring: { used: 13, limit: 250 } }).me.monitoring, { used: 13, limit: 250 });
    assert.equal(reduce(initialAccount(), { type: 'me', me: ME }).status, 'signed_out');
    assert.equal(reduce(signedIn, { type: 'start' }).status, 'signed_in');
    assert.equal(reduce(signedIn, { type: 'cancelled' }).status, 'signed_in');
    assert.deepEqual(reduce(signedIn, { type: 'nonsense' }), signedIn);
  });

  test('a member who may not see monitoring: monitoring is null and stays null', () => {
    const me = readMe({ ...ME, can: { monitor: false, own_sites: true, changes: false }, monitoring: null });
    assert.equal(me.monitoring, null);
    const s = reduce(reduce(initialAccount(), { type: 'start' }), { type: 'signed_in', me });
    assert.equal(reduce(s, { type: 'usage', monitoring: { used: 1, limit: 2 } }).me.monitoring, null);
  });

  test('an unreadable me is not a session; a sign-in that never came back expires after ten minutes', () => {
    assert.equal(readMe({ account: {} }), null);
    assert.equal(reduce(reduce(initialAccount(), { type: 'start' }), { type: 'signed_in', me: { nope: 1 } }).reason, 'error');
    const signing = reduce(initialAccount(), { type: 'start' }, 0);
    assert.equal(current(signing, 9 * 60 * 1000).status, 'signing_in');
    assert.equal(current(signing, 11 * 60 * 1000).status, 'signed_out');
    assert.equal(current({ status: 'weird' }).status, 'signed_out');
    assert.equal(current({ status: 'signed_in', me: { broken: true } }).status, 'signed_out');
  });
});

describe('the monitored-company list', () => {
  test('a 200 replaces the list; the ETag goes back with the next request; a 304 only marks it fresh', async () => {
    const store = memoryStore();
    const c = clock();
    const list = new MonitoredList(store, c.now);
    assert.equal(await list.etagFor('ws1'), null);
    await list.replace({ direct: ['40003032949', 'junk', 40003053029], group: ['40003520643', '40003032949'] }, 'W/"1"', 'ws1');
    assert.equal(await list.etagFor('ws1'), 'W/"1"');
    assert.equal(await list.etagFor('ws2'), null, 'another workspace gets the whole list');
    assert.deepEqual(await list.states(['40003032949', '40003520643', '40003074764', 7]), { '40003032949': 'direct', '40003520643': 'group' });
    assert.equal(await list.size(), 2);
    c.t += STALE_MS - 1;
    assert.equal(await list.fresh('ws1'), true);
    c.t += 2;
    assert.equal(await list.fresh('ws1'), false);
    await list.touch();
    assert.equal(await list.fresh('ws1'), true);
  });

  test('kept on disk: a restarted worker has it at once', async () => {
    const store = memoryStore();
    await new MonitoredList(store).replace({ direct: ['40003032949'], group: [] }, 'W/"x"', 'ws1');
    const again = new MonitoredList(store);
    assert.deepEqual(await again.states(['40003032949']), { '40003032949': 'direct' });
    assert.equal(await again.etagFor('ws1'), 'W/"x"');
  });

  test('the person’s own change applies at once and drops the ETag, so the next fetch cannot answer 304', async () => {
    const list = new MonitoredList(memoryStore());
    await list.replace({ direct: ['40003032949'], group: ['40003520643'] }, 'W/"1"', 'ws1');
    await list.apply('40003053029', 'direct');
    await list.apply('40003032949', 'none');
    await list.apply('40003520643', 'group');
    assert.deepEqual(await list.states(['40003032949', '40003053029', '40003520643']), { '40003053029': 'direct', '40003520643': 'group' });
    assert.equal(await list.etagFor('ws1'), null);
  });

  test('25,000 companies: matched in well under a millisecond each, about 400 KB kept', async () => {
    const store = memoryStore();
    const codes = Array.from({ length: 25000 }, (_, i) => String(40000000000 + i * 7));
    const list = new MonitoredList(store);
    await list.replace({ direct: codes, group: [] }, 'W/"big"', 'ws1');
    const page = Array.from({ length: 50 }, (_, i) => codes[i * 400]);
    let best = Infinity;
    for (let run = 0; run < 5; run++) {
      const t0 = performance.now();
      const states = await list.states(page);
      best = Math.min(best, performance.now() - t0);
      assert.equal(Object.keys(states).length, 50);
    }
    assert.ok(best < 20, `${best} ms for 50 companies`);
    const bytes = JSON.stringify(store.data).length;
    assert.ok(bytes > 300000 && bytes < 450000, String(bytes));
  });

  test('a malformed answer is not a list', () => {
    assert.equal(readCompanies(null), null);
    assert.equal(readCompanies({ nope: [] }), null);
    assert.deepEqual(readCompanies({ direct: ['1'] }), { direct: [], group: [] });
  });
});

describe('changes', () => {
  const answer = {
    changes: [
      { regcode: '40003032949', name: 'Akciju sabiedrība "Latvenergo"', type: 'directors', detected_at: '2026-12-01T07:30:00.123456Z' },
      { regcode: '40003074764', name: '40003074764', type: 'financial_report', detected_at: '2026-12-01T09:00:00Z' },
      { regcode: 'nope', type: 'directors', detected_at: '2026-12-01T10:00:00Z' },
      { regcode: '40003520643', type: 'tax_payments', detected_at: 'not a date' },
      { regcode: '40003520643', name: 'X', type: 'a_new_kind', detected_at: '2026-11-30T23:59:59.999999Z' },
    ],
  };

  test('read newest first, malformed ones left out; microseconds are understood', () => {
    const list = readChanges(answer);
    assert.deepEqual(list.map((c) => [c.regcode, c.detected_at]), [
      ['40003074764', '2026-12-01T09:00:00.000Z'],
      ['40003032949', '2026-12-01T07:30:00.123Z'],
      ['40003520643', '2026-11-30T23:59:59.999Z'],
    ]);
    assert.equal(readChanges({}), null);
  });

  test('with ids: a change is new when its id was not shown at the last look, a late one too; without ids, by time', () => {
    const list = readChanges({ changes: [
      { id: 'c3', regcode: '40003032949', type: 'directors', detected_at: '2026-12-01T10:00:00Z' },
      { id: 'late', regcode: '40003032949', type: 'directors', detected_at: '2026-12-01T07:00:00Z' },
      { id: 'c1', regcode: '40003074764', type: 'capital', detected_at: '2026-12-01T06:00:00Z' },
    ] });
    assert.deepEqual(list.map((c) => c.id), ['c3', 'late', 'c1']);
    const look = { at: '2026-12-01T08:00:00.000Z', ids: ['c1', 'c0'] };
    assert.deepEqual(list.map((c) => isUnseen(c, look)), [true, true, false], 'the late one, detected before the look, is still new');
    assert.deepEqual(unseen(list, look, 20), { count: 2, more: false });
    assert.deepEqual(list.map((c) => isUnseen(c, { at: '2026-12-01T08:00:00.000Z', ids: [] })), [true, false, false], 'no ids kept: by time');
    const noIds = readChanges({ changes: [{ regcode: '40003032949', type: 'x', detected_at: '2026-12-01T10:00:00Z' }] });
    assert.equal(isUnseen(noIds[0], look), true, 'a change without an id: by time');
    assert.equal(isUnseen(noIds[0], { at: '2026-12-02T00:00:00.000Z', ids: ['c1'] }), false);
  });

  test('unseen since the last look; before any look, all; "20+" when the answer was full', () => {
    const list = readChanges(answer);
    assert.deepEqual(unseen(list, '2026-12-01T08:00:00.000Z', 20), { count: 1, more: false });
    assert.deepEqual(unseen(list, null, 20), { count: 3, more: false });
    assert.deepEqual(unseen(list, null, 3), { count: 3, more: true });
    assert.deepEqual(unseen(list, '2026-12-02T00:00:00.000Z', 20), { count: 0, more: false });
    assert.equal(isUnseen(list[0], '2026-12-01T08:00:00.000Z'), true);
    assert.equal(isUnseen(list[1], '2026-12-01T08:00:00.000Z'), false);
  });

  test('the website’s 28 change types have labels; any other key gets the general one', () => {
    assert.equal(CHANGE_TYPES.length, 28);
    assert.equal(changeLabelKey('directors'), 'changeType_directors');
    assert.equal(changeLabelKey('officers'), 'changeTypeOther');
    assert.equal(changeLabelKey(''), 'changeTypeOther');
  });
});

describe('own automatic sites: the rules', () => {
  test('a site is the host name of an https page', () => {
    assert.equal(siteHostOf('https://www.firma.lv/par-mums?x=1'), 'www.firma.lv');
    assert.equal(siteHostOf('https://WWW.Firma.LV./'), 'www.firma.lv');
    for (const no of ['http://www.firma.lv/', 'https://192.168.1.1/', 'https://localhost/', 'chrome://extensions', 'file:///x', 'nonsense']) assert.equal(siteHostOf(no), null, no);
    assert.equal(originPattern('www.firma.lv'), 'https://www.firma.lv/*');
    assert.equal(hostOfPattern('https://www.firma.lv/*'), 'www.firma.lv');
    assert.equal(hostOfPattern('https://*/*'), null);
  });

  test('never offered: where people handle personal affairs, and FTM; names under them too', () => {
    const cases = {
      'ibanka.seb.lv': 'bank', 'www.swedbank.lv': 'bank', 'online.citadele.lv': 'bank', 'www.paypal.com': 'payment', 'revolut.com': 'payment',
      'mail.google.com': 'mail', 'outlook.office.com': 'mail', 'mail.inbox.lv': 'mail', 'proton.me': 'mail',
      'www.eveseliba.gov.lv': 'health', 'e-veseliba.lv': 'health', 'manavesels.gov.lv': 'health',
      'latvija.gov.lv': 'state', 'www.latvija.lv': 'state', 'eds.vid.gov.lv': 'state', 'manas.tiesas.lv': 'state', 'e.csdd.lv': 'state',
      'my.e-klase.lv': 'school', 'www.mykoob.lv': 'school',
      'www.eparaksts.lv': 'signin', 'accounts.google.com': 'signin', 'login.microsoftonline.com': 'signin',
      'vault.bitwarden.com': 'password', 'my.1password.com': 'password',
      'ftm.lv': 'ftm', 'staging.ftm.lv': 'ftm', 'api.ftm.lv': 'ftm',
    };
    for (const [host, kind] of Object.entries(cases)) assert.equal(neverReason(host), kind, host);
    // Government sites as such are not on it: procurement, the register, statistics, the tax office's own site.
    for (const fine of ['www.iub.gov.lv', 'www.ur.gov.lv', 'info.ur.gov.lv', 'www.csp.gov.lv', 'www.vid.gov.lv', 'www.eis.gov.lv', 'likumi.lv', 'www.firma.lv', 'google.com', 'www.google.com', 'news.lv', 'notseb.lv', 'seb.lv.example', 'ftm.lv.example', 'www.lsm.lv']) assert.equal(neverReason(fine), null, fine);
  });

  test('the never-offered list is data: a host and a one-word reason each, lower case, no duplicates, every reason used', () => {
    const hosts = NEVER_SITES.map(([host]) => host);
    assert.equal(new Set(hosts).size, hosts.length);
    for (const [host, reason] of NEVER_SITES) {
      assert.match(host, /^[a-z0-9.-]+\.[a-z]{2,}$/);
      assert.ok(NEVER_REASONS.includes(reason), `${host}: ${reason}`);
    }
    for (const reason of NEVER_REASONS) assert.ok(NEVER_SITES.some(([, r]) => r === reason), reason);
    assert.ok(!hosts.includes('gov.lv'), 'not every state site');
  });

  test('what the panel offers for a site', () => {
    const sites = [{ host: 'www.firma.lv', on: true }];
    assert.deepEqual(offerFor('www.firma.lv', { entitled: true, sites }), { kind: 'switch', on: true });
    assert.deepEqual(offerFor('www.cita.lv', { entitled: true, sites }), { kind: 'switch', on: false });
    assert.deepEqual(offerFor('www.cita.lv', { entitled: false, sites }), { kind: 'locked' });
    assert.deepEqual(offerFor('ibanka.seb.lv', { entitled: true, sites }), { kind: 'never', reason: 'bank' });
    assert.deepEqual(offerFor('db.lv', { entitled: true, sites }), { kind: 'builtin' });
    assert.deepEqual(offerFor('www.delfi.lv', { entitled: true, sites }), { kind: 'switch', on: false }, 'delfi.lv runs by itself only under /bizness/');
    assert.deepEqual(offerFor(null, { entitled: true, sites }), { kind: 'none' });
    const full = Array.from({ length: OWN_SITES_MAX }, (_, i) => ({ host: `s${i}.example`, on: true }));
    assert.deepEqual(offerFor('one-more.example', { entitled: true, sites: full }), { kind: 'full' });
    assert.deepEqual(offerFor('s3.example', { entitled: true, sites: full }), { kind: 'switch', on: true });
    assert.equal(isBuiltInSite('www.db.lv'), true);
  });

  test('the stored list is checked: malformed, never-offered and built-in sites dropped, each once, 50 at most', () => {
    const stored = [{ host: 'www.firma.lv', on: true }, { host: 'www.firma.lv', on: false }, { host: 'ibanka.seb.lv', on: true }, { host: 'db.lv', on: true }, { host: 'bad host', on: true }, null, ...Array.from({ length: 60 }, (_, i) => ({ host: `s${i}.example`, on: 'yes' }))];
    const list = normalizeOwnSites(stored);
    assert.equal(list.length, 50);
    assert.deepEqual(list[0], { host: 'www.firma.lv', on: true });
    assert.deepEqual(list[1], { host: 's0.example', on: false });
  });
});

/** chrome.scripting and chrome.permissions stand-ins. */
function chromeStandIns(granted = []) {
  const origins = new Set(granted);
  let registered = [];
  return {
    origins,
    get registered() {
      return registered;
    },
    permissions: {
      getAll: async () => ({ origins: [...origins], permissions: [] }),
      remove: async ({ origins: list }) => {
        for (const o of list) origins.delete(o);
        return true;
      },
    },
    scripting: {
      getRegisteredContentScripts: async ({ ids }) => registered.filter((s) => ids.includes(s.id)),
      registerContentScripts: async (scripts) => {
        registered = [...registered, ...structuredClone(scripts)];
      },
      updateContentScripts: async (scripts) => {
        registered = registered.map((s) => structuredClone(scripts.find((x) => x.id === s.id) || s));
      },
      unregisterContentScripts: async ({ ids }) => {
        registered = registered.filter((s) => !ids.includes(s.id));
      },
    },
  };
}

describe('own automatic sites: the registration', () => {
  test('switched on with its permission: registered with the page script, persisting, never on the built-in sites', async () => {
    const c = chromeStandIns(['https://www.firma.lv/*']);
    const own = createOwnSites({ store: memoryStore(), scripting: c.scripting, permissions: c.permissions });
    const result = await own.switchOn('www.firma.lv', true);
    assert.equal(result.ok, true);
    assert.deepEqual(c.registered.map((s) => [s.id, s.matches, s.js, s.css, s.runAt, s.allFrames, s.persistAcrossSessions]), [[SCRIPT_ID, ['https://www.firma.lv/*'], ['own-site.js', 'content.js'], ['page/highlight.css'], 'document_idle', false, true]]);
    assert.ok(c.registered[0].excludeMatches.includes('https://www.delfi.lv/bizness/*'));
  });

  test('refused: without the entitlement, without the permission, a never-offered site, the 51st; anything granted for a refused site is given back', async () => {
    const c = chromeStandIns(['https://www.firma.lv/*', 'https://ibanka.seb.lv/*']);
    const own = createOwnSites({ store: memoryStore(), scripting: c.scripting, permissions: c.permissions });
    assert.equal((await own.switchOn('www.firma.lv', false)).why, 'locked');
    assert.ok(!c.origins.has('https://www.firma.lv/*'), 'given back');
    assert.equal((await own.switchOn('www.cita.lv', true)).why, 'permission');
    assert.equal((await own.switchOn('ibanka.seb.lv', true)).why, 'never');
    assert.ok(!c.origins.has('https://ibanka.seb.lv/*'));
    const store = memoryStore({ ownSites: Array.from({ length: 50 }, (_, i) => ({ host: `s${i}.example`, on: false })) });
    const c2 = chromeStandIns(['https://one-more.example/*']);
    const full = createOwnSites({ store, scripting: c2.scripting, permissions: c2.permissions });
    assert.equal((await full.switchOn('one-more.example', true)).why, 'full');
    assert.deepEqual(c.registered, []);
  });

  test('switched off: access given back, kept in the list; removed: gone from the list', async () => {
    const c = chromeStandIns(['https://www.firma.lv/*', 'https://www.cita.lv/*']);
    const store = memoryStore();
    const own = createOwnSites({ store, scripting: c.scripting, permissions: c.permissions });
    await own.switchOn('www.firma.lv', true);
    await own.switchOn('www.cita.lv', true);
    assert.deepEqual(c.registered[0].matches, ['https://www.firma.lv/*', 'https://www.cita.lv/*']);
    await own.switchOff('www.firma.lv', true);
    assert.deepEqual(await own.list(), [{ host: 'www.firma.lv', on: false }, { host: 'www.cita.lv', on: true }]);
    assert.ok(!c.origins.has('https://www.firma.lv/*'));
    assert.deepEqual(c.registered[0].matches, ['https://www.cita.lv/*']);
    await own.forget('www.cita.lv', true);
    assert.deepEqual(await own.list(), [{ host: 'www.firma.lv', on: false }]);
    assert.deepEqual(c.registered, [], 'nothing on: nothing registered');
  });

  test('the entitlement ends: every site off and its access given back, the list kept', async () => {
    const c = chromeStandIns(['https://www.firma.lv/*', 'https://www.cita.lv/*']);
    const own = createOwnSites({ store: memoryStore(), scripting: c.scripting, permissions: c.permissions });
    await own.switchOn('www.firma.lv', true);
    await own.switchOn('www.cita.lv', true);
    await own.entitlementEnded();
    assert.deepEqual(await own.list(), [{ host: 'www.firma.lv', on: false }, { host: 'www.cita.lv', on: false }]);
    assert.equal(c.origins.size, 0);
    assert.deepEqual(c.registered, []);
  });

  test('at a restart the registration follows the list, the entitlement and Chrome’s own settings', async () => {
    const c = chromeStandIns(['https://www.firma.lv/*']);
    const store = memoryStore({ ownSites: [{ host: 'www.firma.lv', on: true }, { host: 'www.cita.lv', on: true }] });
    const own = createOwnSites({ store, scripting: c.scripting, permissions: c.permissions });
    await own.sync(true);
    assert.deepEqual(c.registered[0].matches, ['https://www.firma.lv/*']);
    assert.deepEqual(await own.list(), [{ host: 'www.firma.lv', on: true }, { host: 'www.cita.lv', on: false }], 'its access was taken away in Chrome: off');
    await own.sync(false);
    assert.deepEqual(c.registered, []);
  });

  test('changes one at a time: two switches at once both land', async () => {
    const c = chromeStandIns(['https://a.example/*', 'https://b.example/*']);
    const own = createOwnSites({ store: memoryStore(), scripting: c.scripting, permissions: c.permissions });
    await Promise.all([own.switchOn('a.example', true), own.switchOn('b.example', true)]);
    assert.deepEqual((await own.list()).map((s) => s.host), ['a.example', 'b.example']);
  });
});

describe('the account endpoints and the background’s account code, against the dev server', () => {
  let server;
  before(async () => {
    server = await devServer();
  });
  after(() => server.close());

  /** The background's account code with stand-in storage and Chrome, the dev server behind it. */
  function background({ fetchSpy, now = () => Date.now() } = {}) {
    const local = memoryStore();
    const session = memoryStore();
    const requests = [];
    const f = (url, init) => {
      requests.push({ url, method: (init && init.method) || 'GET', headers: { ...((init && init.headers) || {}) } });
      return (fetchSpy || fetch)(url, init);
    };
    const tokens = createTokens({ local, session, fetch: f, base: server.base, now });
    const ext = createExtApi({ base: server.base, version: '1.0.0', fetch: f, tokens, backoff: new Backoff(session, now), now });
    const c = chromeStandIns();
    const ownSites = createOwnSites({ store: local, scripting: c.scripting, permissions: c.permissions });
    const events = [];
    const timers = [];
    const account = createAccount({
      local,
      session,
      tokens,
      ext,
      monitored: new MonitoredList(local, now),
      ownSites,
      crypto: crypto.webcrypto,
      base: server.base,
      redirectUri: () => server.redirect,
      broadcast: (what) => events.push(what),
      schedule: (fn) => timers.push(fn),
      now,
    });
    return { account, local, session, requests, events, timers, chrome: c };
  }

  /** Sign in as `email`: the consent is decided without the page; the window's answer goes to finishSignIn. */
  async function signIn(b, email, workspace, decision = 'allow') {
    await server.control('/__dev/oauth', { action: 'auto', account: email, workspace, decision });
    const { url } = await b.account.beginSignIn();
    const res = await fetch(url, { redirect: 'manual' });
    return b.account.finishSignIn({ url: res.headers.get('location') });
  }

  test('sign in as Monitor: the account, the list, the changes; requests only to /oauth/ and /api/v1/ext/, each with the token', async () => {
    await server.control('/__dev/reset', {});
    const b = background();
    const view = await signIn(b, 'monitor@example.com', 'ws-monitor');
    assert.equal(view.status, 'signed_in');
    assert.equal(view.me.plan.name, 'Monitor');
    assert.deepEqual(view.entitled, { signedIn: true, monitor: true, ownSites: true, changes: true });
    assert.equal(view.monitoredCount, 3);
    assert.equal(view.changes.list.length, 8);
    assert.equal(view.changes.seen, null);
    const paths = b.requests.map((r) => `${r.method} ${new URL(r.url).pathname}`);
    assert.deepEqual(paths, ['POST /oauth/token', 'GET /api/v1/ext/me', 'GET /api/v1/ext/monitoring/companies', 'GET /api/v1/ext/monitoring/changes']);
    for (const r of b.requests.filter((x) => x.url.includes('/api/v1/ext/'))) assert.match(r.headers.Authorization, /^Bearer [A-Za-z0-9_-]+$/);
    assert.deepEqual(await b.account.monitorStates([COMPANIES.LATVENERGO, COMPANIES.MAXIMA, COMPANIES.RIMI]), {
      signedIn: true,
      canMonitor: true,
      states: { [COMPANIES.LATVENERGO]: 'direct', [COMPANIES.MAXIMA]: 'group' },
      usage: { used: 3, limit: 250 },
    });
  });

  test('the sign-in that ends otherwise: refused, window closed, page not loaded, FTM down at the token step, a foreign answer', async () => {
    await server.control('/__dev/reset', {});
    const b = background();
    assert.equal((await signIn(b, 'monitor@example.com', 'ws-monitor', 'deny')).reason, 'denied');
    await b.account.beginSignIn();
    assert.equal((await b.account.finishSignIn({ error: 'The user did not approve access.' })).reason, 'cancelled');
    await b.account.beginSignIn();
    assert.equal((await b.account.finishSignIn({ error: 'Authorization page could not be loaded.' })).reason, 'unavailable');
    await server.control('/__dev/fault', { endpoint: 'token', status: 503, code: 'temporarily_unavailable' });
    assert.equal((await signIn(b, 'monitor@example.com', 'ws-monitor')).reason, 'unavailable');
    await b.account.beginSignIn();
    assert.equal((await b.account.finishSignIn({ url: `${server.redirect}?code=x&state=forged` })).reason, 'error');
    assert.deepEqual(b.local.data.auth, undefined, 'no token kept from any of them');
  });

  test('Monitor and Stop: one registration number per click, the list follows at once and is fetched again after', async () => {
    await server.control('/__dev/reset', {});
    const b = background();
    await signIn(b, 'monitor@example.com', 'ws-monitor');
    b.requests.length = 0;
    const started = await b.account.setMonitoring(COMPANIES.RIMI, true);
    assert.deepEqual(started, { ok: true, state: 'direct', monitoring: { used: 4, limit: 250 } });
    assert.equal((await b.account.monitorStates([COMPANIES.RIMI])).states[COMPANIES.RIMI], 'direct');
    assert.deepEqual(b.requests.map((r) => `${r.method} ${new URL(r.url).pathname}`), [`PUT /api/v1/ext/monitoring/companies/${COMPANIES.RIMI}`]);
    assert.equal(b.timers.length, 1, 'the list is fetched again a moment later');
    await b.timers[0]();
    await new Promise((r) => setTimeout(r, 50));
    const stopped = await b.account.setMonitoring(COMPANIES.LATVENERGO, false);
    assert.deepEqual(stopped.state, 'group', 'still monitored through a group');
    const groupOnly = await b.account.setMonitoring(COMPANIES.MAXIMA, false);
    assert.equal(groupOnly.kind, 'monitored_by_group');
    const view = await b.account.view();
    assert.equal(view.me.monitoring.used, 4);
  });

  test('the allowance used up: limit_reached with the allowance; a read-only member: no request at all', async () => {
    await server.control('/__dev/reset', {});
    const full = background();
    await signIn(full, 'full@example.com', 'ws-full');
    const refused = await full.account.setMonitoring(COMPANIES.RIMI, true);
    assert.deepEqual([refused.ok, refused.kind, refused.monitoring], [false, 'limit_reached', { used: 10, limit: 10 }]);
    const viewer = background();
    await signIn(viewer, 'viewer@example.com', 'ws-shared');
    viewer.requests.length = 0;
    assert.equal((await viewer.account.setMonitoring(COMPANIES.RIMI, true)).kind, 'forbidden');
    assert.equal(viewer.requests.length, 0);
    assert.equal((await viewer.account.monitorStates([COMPANIES.LATVENERGO])).canMonitor, false);
    assert.equal((await viewer.account.view()).changes, null, 'Free: no changes');
  });

  test('Business: 25,000 companies fetched once, then 304; matched locally', async () => {
    await server.control('/__dev/reset', {});
    const b = background();
    await signIn(b, 'business@example.com', 'ws-business');
    assert.equal((await b.account.view()).monitoredCount, 25000);
    b.requests.length = 0;
    await b.account.refreshMonitored({ force: true });
    const last = b.requests.at(-1);
    assert.match(last.headers['If-None-Match'], /^W\/"ws-business-\d+"$/);
    assert.deepEqual((await b.account.monitorStates([COMPANIES.TET, COMPANIES.LATVENERGO, '40003074764'])).states, { [COMPANIES.TET]: 'group', [COMPANIES.LATVENERGO]: 'direct', '40003074764': 'direct' });
  });

  test('refreshed sparingly: the panel opening at most every 30 seconds (the list with If-None-Match); a page only after 15 minutes; no timers', async () => {
    await server.control('/__dev/reset', {});
    const c = clock(Date.now());
    const b = background({ now: c.now });
    await signIn(b, 'monitor@example.com', 'ws-monitor');
    const sent = () => b.requests.splice(0).map((r) => `${r.method} ${new URL(r.url).pathname}${r.headers['If-None-Match'] ? ' (If-None-Match)' : ''}`);
    sent();
    await b.account.panelOpened();
    assert.deepEqual(sent(), [], 'everything was fetched just now');
    c.t += 31 * 1000;
    await b.account.panelOpened();
    assert.deepEqual(sent(), ['GET /api/v1/ext/me', 'GET /api/v1/ext/monitoring/companies (If-None-Match)', 'GET /api/v1/ext/monitoring/changes']);
    c.t += 14 * 60 * 1000;
    await b.account.monitorStates([COMPANIES.LATVENERGO]);
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(sent(), [], 'a page within 15 minutes of the last fetch: nothing');
    c.t += 2 * 60 * 1000;
    await b.account.monitorStates([COMPANIES.LATVENERGO]);
    await new Promise((r) => setTimeout(r, 100));
    assert.deepEqual(sent().sort(), ['GET /api/v1/ext/me', 'GET /api/v1/ext/monitoring/companies (If-None-Match)'], 'after 15 minutes: the list (304) and the account');
    assert.equal(b.timers.length, 0, 'nothing scheduled while nothing was changed');
  });

  test('the token revoked on the website: the next call renews once, is refused, and the person is signed out with the reason', async () => {
    await server.control('/__dev/reset', {});
    const b = background();
    await signIn(b, 'monitor@example.com', 'ws-monitor');
    await server.control('/__dev/oauth', { action: 'revoke', account: 'monitor@example.com' });
    b.requests.length = 0;
    await b.account.refreshMe({ force: true });
    assert.deepEqual(b.requests.map((r) => `${r.method} ${new URL(r.url).pathname}`), ['GET /api/v1/ext/me', 'POST /oauth/token']);
    const view = await b.account.view();
    assert.deepEqual([view.status, view.reason], ['signed_out', 'revoked']);
    assert.equal(b.local.data.monitored, undefined, 'the list is forgotten');
    assert.ok(b.events.some((e) => e.monitored), 'the pages are told');
  });

  test('access to the workspace lost: signed out with that reason; the grant is revoked too', async () => {
    await server.control('/__dev/reset', {});
    const b = background();
    await signIn(b, 'monitor@example.com', 'ws-monitor');
    await server.control('/__dev/account', { email: 'monitor@example.com', member: false });
    await b.account.refreshMe({ force: true });
    const view = await b.account.view();
    assert.deepEqual([view.status, view.reason], ['signed_out', 'access_lost']);
    assert.equal((await server.control('/__dev/oauth')).grants[0].revoked, true);
  });

  test('the plan ends while own sites are on: they stop and their access is given back; the list stays', async () => {
    await server.control('/__dev/reset', {});
    const b = background();
    await signIn(b, 'monitor@example.com', 'ws-monitor');
    b.chrome.origins.add('https://www.firma.lv/*');
    assert.equal((await b.account.ownSiteOn('www.firma.lv')).ok, true);
    assert.equal(b.chrome.registered.length, 1);
    await server.control('/__dev/account', { email: 'monitor@example.com', plan: 'free' });
    await b.account.refreshMe({ force: true });
    const view = await b.account.view();
    assert.equal(view.entitled.ownSites, false);
    assert.deepEqual(view.ownSites, [{ host: 'www.firma.lv', on: false }]);
    assert.equal(b.chrome.registered.length, 0);
    assert.equal(b.chrome.origins.size, 0);
    assert.equal(view.changes, null);
  });

  test('sign out: revoked at FTM, tokens, list and changes forgotten, own sites stopped', async () => {
    await server.control('/__dev/reset', {});
    const b = background();
    await signIn(b, 'monitor@example.com', 'ws-monitor');
    b.chrome.origins.add('https://www.firma.lv/*');
    await b.account.ownSiteOn('www.firma.lv');
    const view = await b.account.signOut();
    assert.deepEqual([view.status, view.reason], ['signed_out', 'signed_out']);
    assert.deepEqual(Object.keys(b.local.data).sort(), ['account', 'ownSites']);
    assert.deepEqual(b.session.data, {});
    assert.equal((await server.control('/__dev/oauth')).grants[0].revoked, true);
    assert.equal(b.chrome.origins.size, 0);
    assert.deepEqual(await b.account.monitorStates([COMPANIES.LATVENERGO]), { signedIn: false });
  });

  test('every error of the contract’s table, on demand, read as the extension acts on it', async () => {
    await server.control('/__dev/reset', {});
    const b = background();
    await signIn(b, 'monitor@example.com', 'ws-monitor');
    const cases = [
      [{ endpoint: 'put', status: 403, code: 'forbidden' }, 'forbidden'],
      [{ endpoint: 'put', status: 403, code: 'plan_required' }, 'plan_required'],
      [{ endpoint: 'put', status: 404, code: 'not_found' }, 'not_found'],
      [{ endpoint: 'put', status: 409, code: 'limit_reached', monitoring: { used: 250, limit: 250 } }, 'limit_reached'],
      [{ endpoint: 'put', status: 429, code: 'rate_limited', retryAfter: 1 }, 'rate_limited'],
      [{ endpoint: 'put', status: 500, code: 'db_error' }, 'unavailable'],
    ];
    for (const [fault, kind] of cases) {
      await server.control('/__dev/fault', fault);
      const result = await b.account.setMonitoring(COMPANIES.RIMI, true);
      assert.equal(result.kind, kind, JSON.stringify(fault));
      if (kind === 'rate_limited') {
        assert.ok(result.retryAt > Date.now());
        // While paused nothing is sent; then it is.
        assert.equal((await b.account.setMonitoring(COMPANIES.RIMI, true)).kind, 'rate_limited');
        await new Promise((r) => setTimeout(r, 1100));
      }
    }
    await server.control('/__dev/fault', { endpoint: 'me', status: 401, code: 'invalid_token' });
    await b.account.refreshMe({ force: true });
    assert.equal((await b.account.view()).status, 'signed_in', 'a single 401 is renewed and retried');
    await server.control('/__dev/fault', { endpoint: 'me', status: 401, code: 'invalid_token', times: 2 });
    await b.account.refreshMe({ force: true });
    assert.deepEqual([(await b.account.view()).status, (await b.account.view()).reason], ['signed_out', 'revoked'], 'refused again after renewing: signed out');
  });

  test('a member who may not see monitoring: no list is fetched, nothing is marked', async () => {
    await server.control('/__dev/reset', {});
    await server.control('/__dev/account', { email: 'viewer@example.com', role: 'restricted' });
    const b = background();
    const view = await signIn(b, 'viewer@example.com', 'ws-shared');
    assert.equal(view.me.monitoring, null);
    assert.ok(!b.requests.some((r) => r.url.includes('/monitoring/companies')));
    assert.deepEqual(await b.account.monitorStates([COMPANIES.LATVENERGO]), { signedIn: true, canMonitor: false, states: {}, usage: null });
  });

  test('the dev server’s own limits per grant: 60 a minute, then 429 with Retry-After', async () => {
    await server.control('/__dev/reset', {});
    const b = background();
    await signIn(b, 'free@example.com', 'ws-free');
    let limited = null;
    for (let i = 0; i < 70 && !limited; i++) {
      const r = await b.account.setMonitoring(COMPANIES.RIMI, i % 2 === 0);
      if (!r.ok && r.kind === 'rate_limited') limited = r;
    }
    assert.ok(limited, 'a 429 within 70 requests');
    assert.ok(limited.retryAt > Date.now());
  });
  // --- the open panel's checks (account.check) -------------------------------------

  /** Signed in as Monitor on a controlled clock; `sent()` takes the requests made since, as "METHOD /path". */
  async function checking(email = 'monitor@example.com', workspace = 'ws-monitor', options = {}) {
    await server.control('/__dev/reset', {});
    const c = clock(Date.now());
    const b = background({ now: c.now, ...options });
    await signIn(b, email, workspace);
    const sent = () => b.requests.splice(0).map((r) => `${r.method} ${new URL(r.url).pathname}`);
    sent();
    b.events.length = 0;
    return { c, b, sent };
  }

  const ME = 'GET /api/v1/ext/me';
  const LIST = 'GET /api/v1/ext/monitoring/companies';
  const CHANGES = 'GET /api/v1/ext/monitoring/changes';

  test('the panel’s checks: only me, at most every 5 seconds for a sign and 15 for a heartbeat; panels at once share one request; nothing else on an ordinary tick', async () => {
    const { c, b, sent } = await checking();
    assert.deepEqual(await b.account.check('sign'), { sent: false }, 'the account was read at sign-in');
    c.t += 4999;
    await b.account.check('sign');
    assert.deepEqual(sent(), []);
    c.t += 1;
    assert.deepEqual(await b.account.check('sign'), { sent: true, ok: true });
    assert.deepEqual(sent(), [ME]);
    c.t += 14999;
    await b.account.check('tick');
    assert.deepEqual(sent(), [], 'a tick within 15 seconds of the last answer');
    c.t += 1;
    await Promise.all([b.account.check('tick'), b.account.check('tick'), b.account.check('sign')]);
    assert.deepEqual(sent(), [ME], 'three panels at once: one request');
    for (let i = 0; i < 5; i++) {
      c.t += 20000;
      await b.account.check('tick');
    }
    assert.deepEqual(sent(), [ME, ME, ME, ME, ME], 'neither the list nor the changes');
    assert.deepEqual(b.events, [], 'nothing changed: the panel is not told');
    assert.equal(b.timers.length, 0, 'no timers in the background');
  });

  test('removed on the website while the panel is open: the next check signs out (revoked), tokens, list and changes forgotten, the panel and pages told; then nothing is sent', async () => {
    const { c, b, sent } = await checking();
    await b.account.changesSeen(new Date().toISOString(), []);
    await server.control('/__dev/oauth', { action: 'revoke', account: 'monitor@example.com' });
    c.t += 20000;
    const answer = await b.account.check('tick');
    assert.deepEqual([answer.sent, answer.ok, answer.kind], [true, false, 'revoked']);
    assert.deepEqual(sent(), [ME, 'POST /oauth/token']);
    const view = await b.account.view();
    assert.deepEqual([view.status, view.reason, view.me, view.changes, view.monitoredCount], ['signed_out', 'revoked', null, null, 0]);
    assert.deepEqual(Object.keys(b.local.data).sort(), ['account'], 'no refresh token, list or last look kept');
    assert.equal(b.session.data.token, undefined, 'no access token');
    assert.equal(b.session.data.changes, undefined, 'no changes');
    assert.deepEqual(b.events, [{ account: true, monitored: true }]);
    c.t += 20000;
    assert.deepEqual(await b.account.check('tick'), { sent: false });
    assert.deepEqual(sent(), []);
  });

  test('companies started or stopped on the website: the next check fetches the list and the changes once; the check after it only me', async () => {
    const { c, b, sent } = await checking();
    await server.control('/__dev/account', { email: 'monitor@example.com', monitor: [COMPANIES.RIMI] });
    c.t += 20000;
    await b.account.check('tick');
    assert.deepEqual(sent(), [ME, LIST, CHANGES]);
    assert.equal((await b.account.monitorStates([COMPANIES.RIMI])).states[COMPANIES.RIMI], 'direct');
    assert.equal((await b.account.view()).me.monitoring.used, 4);
    assert.ok(b.events.some((e) => e.monitored), 'the pages are told');
    c.t += 20000;
    await b.account.check('tick');
    assert.deepEqual(sent(), [ME], 'the stored count now equals the answer: no second fetch');
    await server.control('/__dev/account', { email: 'monitor@example.com', stop: [COMPANIES.RIMI] });
    c.t += 20000;
    await b.account.check('tick');
    assert.deepEqual(sent(), [ME, LIST, CHANGES]);
    assert.deepEqual((await b.account.monitorStates([COMPANIES.RIMI])).states, {});
    c.t += 20000;
    await b.account.check('tick');
    assert.deepEqual(sent(), [ME]);
  });

  test('the person’s own Monitor: the list once, a moment later as before; the checks around it fetch nothing more', async () => {
    const { c, b, sent } = await checking();
    await b.account.setMonitoring(COMPANIES.RIMI, true);
    assert.equal(b.timers.length, 1);
    c.t += 16000;
    await b.account.check('tick');
    assert.deepEqual(sent(), [`PUT /api/v1/ext/monitoring/companies/${COMPANIES.RIMI}`, ME], 'the click already brought the count up to date');
    await b.timers[0]();
    assert.deepEqual(sent(), [LIST]);
    c.t += 16000;
    await b.account.check('tick');
    assert.deepEqual(sent(), [ME]);
  });

  test('a plan gained while the panel is open: the changes are fetched once and the own sites allowed; the next check only me', async () => {
    const { c, b, sent } = await checking('free@example.com', 'ws-free');
    assert.equal((await b.account.view()).changes, null);
    await server.control('/__dev/account', { email: 'free@example.com', plan: 'personal_monitor' });
    c.t += 20000;
    await b.account.check('tick');
    assert.deepEqual(sent(), [ME, CHANGES]);
    const view = await b.account.view();
    assert.deepEqual(view.entitled, { signedIn: true, monitor: true, ownSites: true, changes: true });
    assert.deepEqual([view.changes.list, view.changes.error], [[], null], 'loaded, not waiting');
    c.t += 20000;
    await b.account.check('tick');
    assert.deepEqual(sent(), [ME]);
  });

  test('the changes failed to load: the next check that reaches FTM loads them again', async () => {
    const { c, b, sent } = await checking();
    await server.control('/__dev/fault', { endpoint: 'changes', status: 503, code: 'db_error' });
    c.t += PANEL_FLOOR_MS + 1000;
    await b.account.refreshChanges();
    assert.equal((await b.account.view()).changes.error, 'unavailable');
    sent();
    c.t += 20000;
    await b.account.check('tick');
    assert.deepEqual(sent(), [ME, CHANGES]);
    const changes = (await b.account.view()).changes;
    assert.deepEqual([changes.error, changes.list.length], [null, 8]);
    c.t += 20000;
    await b.account.check('tick');
    assert.deepEqual(sent(), [ME]);
  });

  test('FTM unavailable or sign-in paused (503, Retry-After): the time is passed on, nothing is blocked; the notice is told once, shared by a heartbeat and the panel opening alike; cleared when FTM answers', async () => {
    const { c, b, sent } = await checking();
    await server.control('/__dev/fault', { endpoint: 'me', status: 503, code: 'sign_in_unavailable', retryAfter: 60, times: 3 });
    c.t += PANEL_FLOOR_MS + 1000;
    // A heartbeat and the panel opening at the same moment: one request, one answer for both.
    const [tick, opening] = await Promise.all([b.account.check('tick'), b.account.refreshMe({ maxAge: PANEL_FLOOR_MS })]);
    assert.deepEqual(sent(), [ME]);
    assert.equal(tick.kind, 'unavailable');
    assert.equal(tick.retryAt, c.t + 60000, 'Retry-After passed on');
    assert.equal(opening.kind, 'unavailable');
    assert.equal((await b.account.view()).problem, 'unavailable', 'the notice shows, whoever asked');
    assert.deepEqual(b.events, [{ account: true }]);
    // The other way round: the panel opening first, a heartbeat joining it.
    c.t += 20000;
    const [opening2, tick2] = await Promise.all([b.account.refreshMe({ maxAge: PANEL_FLOOR_MS }), b.account.check('tick')]);
    assert.deepEqual(sent(), [ME]);
    assert.deepEqual([opening2.kind, tick2.kind], ['unavailable', 'unavailable']);
    assert.deepEqual(b.events, [{ account: true }], 'failing again: nothing drawn again');
    // Not blocked: the person's own click still goes out as before.
    await server.control('/__dev/fault', { endpoint: 'put', status: 503, code: 'sign_in_unavailable', retryAfter: 60 });
    assert.equal((await b.account.setMonitoring(COMPANIES.RIMI, true)).kind, 'unavailable');
    assert.deepEqual(sent(), [`PUT /api/v1/ext/monitoring/companies/${COMPANIES.RIMI}`]);
    c.t += 20000;
    await b.account.check('tick');
    assert.deepEqual(b.events, [{ account: true }]);
    c.t += 20000;
    await b.account.check('tick');
    assert.equal((await b.account.view()).problem, null, 'FTM answers again: the notice goes');
    assert.deepEqual(b.events, [{ account: true }, { account: true }]);
  });

  test('rate limited: the time is passed on, and nothing is sent before it, by any check', async () => {
    const { c, b, sent } = await checking();
    await server.control('/__dev/fault', { endpoint: 'me', status: 429, code: 'rate_limited', retryAfter: 30 });
    c.t += 20000;
    const first = await b.account.check('tick');
    assert.deepEqual([first.kind, first.retryAt], ['rate_limited', c.t + 30000]);
    assert.deepEqual(sent(), [ME]);
    c.t += 20000;
    const second = await b.account.check('tick');
    assert.deepEqual([second.kind, second.retryAt], ['rate_limited', first.retryAt]);
    assert.deepEqual(sent(), [], 'paused');
    assert.deepEqual(b.events, [{ account: true }], 'told once');
    // The paused try counts for the floor too: the next tick, 20 seconds on, goes out.
    c.t += 20000;
    assert.equal((await b.account.check('tick')).ok, true);
    assert.deepEqual(sent(), [ME]);
  });

  test('signed out while a check’s me is on its way: nothing breaks, and the reason stays the person’s own', async () => {
    for (const when of ['answered before the sign-out', 'sent after the sign-out']) {
      let hold = false;
      let release = () => {};
      const gate = new Promise((r) => {
        release = r;
      });
      const isMe = (url) => new URL(url).pathname === '/api/v1/ext/me';
      // FTM answered before the sign-out, the answer arrives after it; or the request leaves after it (and FTM refuses it).
      const fetchSpy = async (url, init) => {
        if (!hold || !isMe(url)) return fetch(url, init);
        if (when === 'sent after the sign-out') await gate;
        const response = await fetch(url, init);
        await gate;
        return response;
      };
      const { c, b } = await checking('monitor@example.com', 'ws-monitor', { fetchSpy });
      hold = true;
      c.t += 20000;
      const pending = b.account.check('tick');
      for (let i = 0; i < 100 && !b.requests.some((r) => isMe(r.url)); i++) await new Promise((r) => setTimeout(r, 10));
      await new Promise((r) => setTimeout(r, 50));
      await b.account.signOut();
      release();
      const answer = await pending;
      assert.equal(answer.sent, true, when);
      const view = await b.account.view();
      assert.deepEqual([view.status, view.reason], ['signed_out', 'signed_out'], when);
      assert.deepEqual(Object.keys(b.local.data).sort(), ['account'], when);
    }
  });
});
