// Browser tests for the signed-in side (docs/api-contract.md sections 4 to 6):
// Chrome for Testing with the dev build, the dev server's authorization
// server and account endpoints, the fixture pages.
//
//   npm run test:browser      (runs this file after test-browser/suite.js)
//
// Signing in uses Chrome's real sign-in window (chrome.identity.launchWebAuthFlow
// from the panel): it opens the dev server's consent page as a page this test
// can drive, and Chrome catches the redirect to https://<id>.chromiumapp.org.
// Where the consent page itself is not under test, the dev server decides at
// once ("auto") and the window closes by itself.
//
// Chrome's permission prompt for an own site is browser UI, which DevTools
// cannot answer. The site is granted the way a person can in Chrome's own
// settings (the extensions page's "Site access", through its developerPrivate
// API), after which the extension's permissions.request() answers at once
// without a prompt and everything after it runs for real. A refused prompt is
// stood in for by a permissions.request() that answers false.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startBench, openPage, openPanel, pageState, waitForScan, underlinedTexts, underlinePoint, cardContent, tabIdOf, sleep, AUTO_ORIGIN, OTHER_ORIGIN } from './harness.js';

const UNLIMITED = { limits: { resolvePerMinute: 0, cardPerMinute: 0, resolvePerDay: 0, cardPerDay: 0 } };
const LATVENERGO = '40003032949';
const RIMI = '40003053029';
const MAXIMA = '40003520643';

let bench;
before(async () => {
  bench = await startBench();
});
after(async () => {
  await bench.close();
});

async function waitFor(check, { timeout = 10000, interval = 100, what = 'the expected state' } = {}) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(interval);
  }
}

/** Signed out, nothing cached, no own site registered or granted, the dev server as new. */
async function fresh(settings = { lang: 'en' }) {
  const worker = await bench.worker();
  await worker.evaluate(async (s) => {
    await chrome.storage.session.clear();
    await chrome.storage.local.clear();
    await chrome.storage.local.set({ settings: s });
    await chrome.scripting.unregisterContentScripts({ ids: ['ftm-own-sites'] }).catch(() => {});
    const required = new Set([...chrome.runtime.getManifest().host_permissions, ...chrome.runtime.getManifest().content_scripts.flatMap((c) => c.matches)]);
    const extra = (await chrome.permissions.getAll()).origins.filter((o) => !required.has(o));
    if (extra.length) await chrome.permissions.remove({ origins: extra });
  }, settings);
  await bench.control('/__dev/reset', {});
  await bench.control('/__dev/config', UNLIMITED);
  for (const p of await bench.browser.pages()) if (/^https:\/\/|\/panel\/panel\.html/.test(p.url())) await p.close().catch(() => {});
  // Chrome's own side panel, opened by an icon click, is not among the pages: closed too, so that
  // no panel from an earlier test is still open (signed in and in view, it would keep checking).
  for (const t of bench.browser.targets()) {
    if (t.type() === 'page' && t.url().includes('/panel/panel.html')) await (await t.asPage()).close().catch(() => {});
  }
  await sleep(100);
}

const requests = () => bench.control('/__dev/requests');

/**
 * The dev build's shorter timings for the panel opened next (a heartbeat every
 * 400 ms, the background's floors 200 ms; shared/dev-timing.js), so a test of
 * the panel following the account by itself waits well under a second, not
 * 20 seconds. The many checks are taken off the dev server's per-grant limit.
 */
async function quickChecks() {
  const worker = await bench.worker();
  await worker.evaluate(() => chrome.storage.session.set({ devTiming: { heartbeatMs: 400, checkFloorMs: 200 } }));
  await bench.control('/__dev/account', { email: 'monitor@example.com', extLimits: { perMinute: 0, perDay: 0 } });
}

const meRequests = async () => (await requests()).filter((r) => r.method === 'GET' && r.path === '/api/v1/ext/me').length;

/**
 * Click an element of the panel with a real (trusted) click. The panel draws
 * parts of itself again when the background reports a change; an element
 * replaced between finding and clicking it is found again.
 */
async function click(panel, selector) {
  for (let attempt = 0; ; attempt++) {
    try {
      await panel.waitForSelector(selector, { timeout: 8000 });
      await panel.click(selector);
      return;
    } catch (error) {
      if (attempt >= 5 || !/detached|not clickable|no node/i.test(String(error && error.message))) throw error;
      await sleep(100);
    }
  }
}

/**
 * Sign in from the panel with Chrome's real sign-in window. With `page`
 * true the consent page is driven (account, then workspace, then the
 * decision); otherwise the dev server decides at once.
 */
async function signIn(panel, { email = 'monitor@example.com', workspace = 'ws-monitor', decision = 'allow', page = false } = {}) {
  if (!page) await bench.control('/__dev/oauth', { action: 'auto', account: email, workspace, decision });
  else await bench.control('/__dev/oauth', { action: 'manual' });
  await panel.bringToFront();
  await panel.waitForSelector('#sign-in');
  await click(panel, '#sign-in');
  if (page) {
    const consent = await (await bench.browser.waitForTarget((t) => t.url().includes('/oauth/consent'), { timeout: 10000 })).asPage();
    await consent.waitForSelector('#continue');
    await consent.click(`input[value="${email}"]`);
    await Promise.all([consent.waitForNavigation(), consent.click('#continue')]);
    await consent.select('#workspace', workspace);
    await consent.click(decision === 'allow' ? '#allow' : '#deny');
  }
  if (decision === 'allow') await panel.waitForSelector('#sign-out', { timeout: 15000 });
  else await panel.waitForSelector('#account .notice', { timeout: 15000 });
}

/** Hover an underline until its card is open and filled (no "Loading"). */
async function hoverCard(page, text) {
  await page.bringToFront();
  const point = await underlinePoint(page, text);
  assert.ok(point, `an underline "${text}"`);
  await page.mouse.move(point.x + 30, point.y + 80);
  await page.mouse.move(point.x, point.y, { steps: 4 });
  return waitFor(async () => {
    const card = await cardContent(page);
    return card && !/Loading|Ielādē/.test(card.text) ? card : null;
  }, { timeout: 8000, what: `the card of ${text}` });
}

/** The middle of a button in the page's card (inside its closed shadow root), found by its text. */
async function cardButton(page, label) {
  const client = await page.createCDPSession();
  try {
    const { root } = await client.send('DOM.getDocument', { depth: -1, pierce: true });
    const find = (node) => (node.nodeName === 'FTM-CARD' ? node : [...(node.children || []), ...(node.shadowRoots || [])].map(find).find(Boolean));
    const host = find(root);
    if (!host) return null;
    const { object } = await client.send('DOM.resolveNode', { nodeId: host.shadowRoots[0].nodeId });
    const { result } = await client.send('Runtime.callFunctionOn', {
      objectId: object.objectId,
      functionDeclaration: `function (label) {
        const b = [...this.querySelectorAll('button')].find((x) => x.textContent.trim() === label);
        if (!b) return null;
        const r = b.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      }`,
      arguments: [{ value: label }],
      returnByValue: true,
    });
    return result.value;
  } finally {
    await client.detach();
  }
}

/** The text ranges of one of the page's highlights. */
const highlight = (page, name) => page.evaluate((n) => [...(CSS.highlights.get(n) || [])].map((r) => r.toString()), name);

/** Grant one site's optional permission as a person can in Chrome's extension settings ("Site access"). */
async function grantInChromeSettings(host) {
  const page = await bench.browser.newPage();
  try {
    await page.goto(`chrome://extensions/?id=${bench.id}`, { waitUntil: 'load' });
    const result = await page.evaluate((id, pattern) => new Promise((resolve) => chrome.developerPrivate.addHostPermission(id, pattern, () => resolve(chrome.runtime.lastError ? chrome.runtime.lastError.message : 'ok'))), bench.id, `https://${host}/*`);
    assert.equal(result, 'ok');
  } finally {
    await page.close();
  }
}

/** An article on a site with no automatic mode, read after a click on the icon, and its panel. */
async function clickedPage(url = `${OTHER_ORIGIN}/test/article.html`) {
  const { page, tabId } = await openPage(bench, url);
  await bench.extension.triggerAction(page);
  await waitForScan(bench, tabId);
  const panel = await openPanel(bench, tabId, { height: 1600 });
  return { page, tabId, panel };
}

describe('signing in', () => {
  test('through Chrome’s sign-in window and the consent page: account, workspace, plan, allowance; the page’s monitored companies get the second underline', async () => {
    await fresh();
    const { page, tabId } = await openPage(bench, `${AUTO_ORIGIN}/test/article.html`);
    await waitForScan(bench, tabId);
    assert.deepEqual(await highlight(page, 'ftm-monitored'), [], 'nothing marked while signed out');
    const panel = await openPanel(bench, tabId, { height: 1600 });
    // Signed out: one quiet block, two lines and a button.
    assert.match(await panel.$eval('#account', (e) => e.innerText), /^FTM ACCOUNT\n+Sign in to monitor companies straight from the card and see which ones you already monitor\.\n+With Monitor and higher, also their latest changes and your own sites where FTM runs by itself\.\n+Sign in$/);
    assert.equal(await panel.$eval('#changes', (e) => e.hidden), true);
    await signIn(panel, { email: 'monitor@example.com', workspace: 'ws-monitor', page: true });
    const account = await panel.$eval('#account', (e) => e.innerText);
    for (const s of ['monitor@example.com', 'Workspace\nPersonīgā darbvieta', 'Plan\nMonitor', 'Monitored\n3 of 250 companies', 'Sign out']) assert.ok(account.includes(s), s);
    // The page in the other tab is told, and marks the monitored companies with the solid line.
    await waitFor(async () => (await highlight(page, 'ftm-monitored')).length === 4, { what: 'the monitored underlines' });
    assert.deepEqual(await highlight(page, 'ftm-monitored'), ['AS "Latvenergo"', '40003032949', '"MAXIMA Latvija" SIA', '"Swedbank" AS']);
    assert.equal((await highlight(page, 'ftm-company')).length, 5);
    const tags = await panel.$$eval('.row-button', (rows) => rows.map((r) => r.querySelector('.tag-watch')?.textContent || '').slice(0, 4));
    assert.deepEqual(tags, ['✓ Monitored', '', '✓ Monitored in a group', '✓ Monitored']);
    // What went to FTM: the sign-in, then the account endpoints.
    const sent = (await requests()).map((r) => `${r.method} ${r.path.split('?')[0]}`);
    assert.deepEqual(sent.slice(sent.indexOf('GET /oauth/authorize')), ['GET /oauth/authorize', 'POST /oauth/token', 'GET /api/v1/ext/me', 'GET /api/v1/ext/monitoring/companies', 'GET /api/v1/ext/monitoring/changes']);
    const authorize = (await requests()).find((r) => r.path.startsWith('/oauth/authorize'));
    assert.match(authorize.path, new RegExp(`redirect_uri=https%3A%2F%2F${bench.id}\\.chromiumapp\\.org%2Foauth`));
    await panel.close();
    await page.close();
  });

  test('every way a sign-in can end without one: window closed, refused, FTM unavailable; each says so, and nothing is kept', async () => {
    await fresh();
    const { tabId } = await openPage(bench, `${OTHER_ORIGIN}/test/empty.html`);
    const panel = await openPanel(bench, tabId);
    await panel.waitForSelector('#sign-in');
    // The person closes the window.
    await bench.control('/__dev/oauth', { action: 'manual' });
    await click(panel, '#sign-in');
    assert.match(await panel.$eval('#account', (e) => e.innerText), /Finish signing in in the FTM window…/);
    const consent = await (await bench.browser.waitForTarget((t) => t.url().includes('/oauth/consent'), { timeout: 10000 })).asPage();
    await consent.close();
    await panel.waitForFunction(() => document.querySelector('#account .notice')?.textContent.includes('Sign-in was cancelled: the window was closed before it finished.'), { polling: 100, timeout: 10000 });
    // Refused on the consent page.
    await signIn(panel, { decision: 'deny', page: true });
    assert.ok((await panel.$eval('#account .notice', (e) => e.textContent)).includes('Access was not allowed, so nothing was connected.'));
    // FTM down: the authorize page does not load.
    await bench.control('/__dev/fault', { endpoint: 'authorize', status: 503, code: 'unavailable' });
    await bench.control('/__dev/oauth', { action: 'auto', account: 'monitor@example.com', workspace: 'ws-monitor' });
    await click(panel, '#account .icon-button'); // dismiss the last notice
    await click(panel, '#sign-in');
    await panel.waitForFunction(() => document.querySelector('#account .notice')?.textContent.includes('FTM could not be reached.'), { polling: 100, timeout: 10000 });
    const worker = await bench.worker();
    const kept = await worker.evaluate(async () => Object.keys(await chrome.storage.local.get(null)).sort());
    assert.deepEqual(kept, ['account', 'settings']);
    await panel.close();
  });

  test('no account yet: the consent page makes one, Free, nothing monitored, changes as one quiet line', async () => {
    await fresh();
    const { panel } = await clickedPage();
    await signIn(panel, { email: 'new@example.com', workspace: 'ws-new', page: true });
    const account = await panel.$eval('#account', (e) => e.innerText);
    assert.ok(account.includes('new@example.com') && account.includes('Plan\nFree') && account.includes('0 of 10 companies'));
    assert.equal(await panel.$eval('#changes', (e) => e.textContent.trim()), 'Changes in your monitored companies show here with Monitor and higher. See plans (opens in a new tab)');
    assert.equal(await panel.$eval('#changes a', (a) => a.href), 'https://ftm.lv/en/pricing?utm_source=extension');
    await panel.close();
  });
});

describe('monitoring from the card and the panel', () => {
  test('on the page: Monitor in the card starts monitoring in place, the card says so, the underline changes; Stop undoes it', async () => {
    await fresh();
    const { page, tabId } = await openPage(bench, `${AUTO_ORIGIN}/test/article.html`);
    await waitForScan(bench, tabId);
    const panel = await openPanel(bench, tabId);
    await signIn(panel);
    await panel.close();
    await waitFor(async () => (await highlight(page, 'ftm-monitored')).length === 4, { what: 'the marks' });
    const tabsBefore = (await bench.browser.pages()).length;
    let card = await hoverCard(page, 'SIA „Rimi Latvia”');
    assert.ok(/Open in FTM[\s\S]*Monitor$/.test(card.text.trim()), card.text);
    assert.ok(!card.links.some((l) => l.href.includes('monitor=1')), 'a button, not the website link');
    const monitor = await cardButton(page, 'Monitor');
    await page.mouse.move(monitor.x, monitor.y, { steps: 3 });
    await page.mouse.click(monitor.x, monitor.y);
    await waitFor(() => cardButton(page, 'Stop'), { what: 'the monitored state in the card' });
    card = await cardContent(page);
    assert.match(card.text, /✓\s*Monitored/);
    assert.equal((await bench.browser.pages()).length, tabsBefore, 'no new tab');
    await waitFor(async () => (await highlight(page, 'ftm-monitored')).includes('SIA „Rimi Latvia”'), { what: 'Rimi’s solid underline' });
    const put = (await requests()).filter((r) => r.method === 'PUT');
    assert.deepEqual(put.map((r) => r.path), [`/api/v1/ext/monitoring/companies/${RIMI}`]);
    assert.match(put[0].headers.authorization, /^Bearer /);
    // Stop.
    const stop = await cardButton(page, 'Stop');
    await page.mouse.move(stop.x, stop.y, { steps: 2 });
    await page.mouse.click(stop.x, stop.y);
    await waitFor(async () => !(await cardButton(page, 'Stop')) && (await cardButton(page, 'Monitor')), { what: 'Monitor again' });
    await waitFor(async () => !(await highlight(page, 'ftm-monitored')).includes('SIA „Rimi Latvia”'), { what: 'the plain underline again' });
    assert.deepEqual((await requests()).filter((r) => r.method === 'DELETE').map((r) => r.path), [`/api/v1/ext/monitoring/companies/${RIMI}`]);
    await page.close();
  });

  test('in the panel: Monitor and Stop by keyboard, the row’s tag follows, the account’s count too', async () => {
    await fresh();
    const { page, tabId } = await openPage(bench, `${AUTO_ORIGIN}/test/article.html`);
    await waitForScan(bench, tabId);
    const panel = await openPanel(bench, tabId, { height: 1600 });
    await signIn(panel);
    await click(panel, `[aria-controls="card-page-${RIMI}"]`);
    const button = `#card-page-${RIMI} [data-monitor-action="start"]`;
    await panel.waitForSelector(button);
    await panel.focus(button);
    await panel.keyboard.press('Enter');
    await panel.waitForSelector(`#card-page-${RIMI} [data-monitor-action="stop"]`, { timeout: 8000 });
    await waitFor(() => panel.evaluate((id) => document.activeElement?.dataset.monitorAction === 'stop' && document.activeElement.closest(`#card-page-${id}`) !== null, RIMI), { what: 'the keyboard on Stop' });
    assert.equal(await panel.$eval(`[aria-controls="card-page-${RIMI}"] .tag-watch`, (e) => e.textContent), '✓ Monitored');
    await waitFor(async () => (await panel.$eval('#account', (e) => e.innerText)).includes('4 of 250'), { what: 'the count' });
    await panel.keyboard.press('Enter');
    await panel.waitForSelector(`#card-page-${RIMI} [data-monitor-action="start"]`, { timeout: 8000 });
    assert.equal(await panel.$(`[aria-controls="card-page-${RIMI}"] .tag-watch`), null);
    assert.ok(await panel.$eval(`#card-page-${RIMI}`, (e) => e.innerText.includes('') && e.querySelector('[role="status"]')?.textContent === 'Monitoring stopped.'));
    // Monitored through a group: shown, managed on the website, no Stop.
    await click(panel, `[aria-controls="card-page-${MAXIMA}"]`);
    await panel.waitForSelector(`#card-page-${MAXIMA} .fc-watch`);
    const group = await panel.$eval(`#card-page-${MAXIMA}`, (e) => e.innerText);
    assert.ok(group.includes('Monitored in a group') && group.includes('groups are managed on the FTM website') && !/\bStop\b/.test(group));
    await panel.close();
    await page.close();
  });

  test('the allowance used up: the card explains it and links to the plans page', async () => {
    await fresh();
    const { page, tabId } = await openPage(bench, `${AUTO_ORIGIN}/test/article.html`);
    await waitForScan(bench, tabId);
    const panel = await openPanel(bench, tabId, { height: 1600 });
    await signIn(panel, { email: 'full@example.com', workspace: 'ws-full' });
    assert.ok((await panel.$eval('#account', (e) => e.innerText)).includes('10 of 10 companies'));
    await click(panel, `[aria-controls="card-page-${RIMI}"]`);
    await panel.waitForSelector(`#card-page-${RIMI} [data-monitor-action="start"]`);
    await click(panel, `#card-page-${RIMI} [data-monitor-action="start"]`);
    await panel.waitForSelector(`#card-page-${RIMI} .fc-note`, { timeout: 8000 });
    const note = await panel.$eval(`#card-page-${RIMI} .fc-note`, (e) => ({ text: e.textContent, href: e.querySelector('a').href, role: e.getAttribute('role') }));
    assert.equal(note.text, 'Your plan can monitor 10 companies, and all of them are in use. See plans (opens in a new tab)');
    assert.equal(note.href, 'https://ftm.lv/en/pricing?utm_source=extension');
    assert.equal(note.role, 'alert');
    await panel.close();
    await page.close();
  });

  test('a member who may not change monitoring: the state, no action, in the card and the panel', async () => {
    await fresh();
    const { page, tabId } = await openPage(bench, `${AUTO_ORIGIN}/test/article.html`);
    await waitForScan(bench, tabId);
    const panel = await openPanel(bench, tabId, { height: 1600 });
    await signIn(panel, { email: 'viewer@example.com', workspace: 'ws-shared' });
    assert.ok((await panel.$eval('#account', (e) => e.innerText)).includes('Your role in this workspace lets you see monitoring but not change it.'));
    await click(panel, `[aria-controls="card-page-${LATVENERGO}"]`);
    await panel.waitForSelector(`#card-page-${LATVENERGO} .fc-watch`);
    assert.equal(await panel.$(`#card-page-${LATVENERGO} [data-monitor-action]`), null);
    await panel.close();
    const card = await hoverCard(page, 'SIA „Rimi Latvia”');
    assert.ok(!card.text.includes('Monitor'), 'no Monitor for Rimi');
    assert.equal(card.links.length, 1);
    await page.close();
  });

  test('Business with 25,000 monitored companies: one list, then 304; matched in the extension', async () => {
    await fresh();
    const { page, tabId } = await openPage(bench, `${AUTO_ORIGIN}/test/article.html`);
    await waitForScan(bench, tabId);
    const panel = await openPanel(bench, tabId, { height: 1600 });
    await signIn(panel, { email: 'business@example.com', workspace: 'ws-business' });
    assert.ok((await panel.$eval('#account', (e) => e.innerText)).includes('25,000 of 30,000 companies'));
    await waitFor(async () => (await highlight(page, 'ftm-monitored')).length >= 9, { what: 'the marks' });
    // Reopening the panel 30 seconds later sends If-None-Match and gets 304: simulated by letting the floor pass.
    const worker = await bench.worker();
    await worker.evaluate(async () => {
      const { monitored } = await chrome.storage.local.get('monitored');
      monitored.at -= 60 * 1000;
      await chrome.storage.local.set({ monitored });
    });
    await bench.control('/__dev/requests?clear', undefined);
    await panel.reload();
    await waitFor(async () => (await requests()).some((r) => r.path === '/api/v1/ext/monitoring/companies'), { what: 'the conditional fetch' });
    const conditional = (await requests()).find((r) => r.path === '/api/v1/ext/monitoring/companies');
    assert.match(conditional.headers['if-none-match'], /^W\/"ws-business-\d+"$/);
    await panel.close();
    await page.close();
  });
});

describe('changes in monitored companies', () => {
  test('Monitor: the latest changes with an unseen count; opening the section marks them seen', async () => {
    await fresh();
    const { tabId } = await openPage(bench, `${OTHER_ORIGIN}/test/empty.html`);
    const panel = await openPanel(bench, tabId, { height: 1600 });
    await signIn(panel);
    await panel.waitForSelector('#changes .badge');
    assert.equal(await panel.$eval('#changes .badge', (e) => e.textContent), '8 new');
    await click(panel, '#changes summary');
    await panel.waitForSelector('#changes .change');
    const items = await panel.$$eval('#changes .change', (rows) => rows.map((r) => ({ text: r.innerText, href: r.href })));
    assert.equal(items.length, 8);
    assert.match(items[0].text, /^AS "Latvenergo"\nOfficers and board members\nDetected \d{1,2} \w{3} 2026, \d\d:\d\d new/);
    assert.equal(items[0].href, `https://ftm.lv/en/registry/${LATVENERGO}?utm_source=extension`);
    assert.ok(items.some((i) => i.text.includes('Other change')), 'an unknown type gets the general label');
    // Reopened: nothing new.
    await panel.reload();
    await panel.waitForSelector('#changes summary');
    await sleep(300);
    assert.equal(await panel.$('#changes .badge'), null);
    await panel.close();
  });
});

describe('own automatic sites', () => {
  test('switched on for a site after a click: Chrome’s permission for that one site, the page script registered; the next page runs by itself; switched off: access given back', async () => {
    await fresh();
    const { page, panel } = await clickedPage();
    await signIn(panel);
    await panel.waitForSelector('#own-site-switch');
    assert.equal(await panel.$eval('.own-site .switch-title', (e) => e.textContent), 'Always run on zinas.example');
    assert.equal(await panel.$eval('#own-site-switch', (e) => e.checked), false);
    await grantInChromeSettings('zinas.example');
    await click(panel, '#own-site-switch');
    await panel.waitForFunction(() => document.querySelector('.own-site [role="status"]')?.textContent.startsWith('On.'), { polling: 100, timeout: 8000 });
    assert.equal(await panel.$eval('#own-site-switch', (e) => e.checked), true);
    const worker = await bench.worker();
    const registered = await worker.evaluate(() => chrome.scripting.getRegisteredContentScripts());
    assert.deepEqual(registered.map((s) => [s.id, s.matches, s.js, s.persistAcrossSessions]), [['ftm-own-sites', ['https://zinas.example/*'], ['own-site.js', 'content.js'], true]]);
    // A new page of that site: read by itself, its content only, as on an automatic site.
    const next = await openPage(bench, `${OTHER_ORIGIN}/test/landmarks.html`);
    const state = await waitForScan(bench, next.tabId);
    assert.equal(state.own, 'zinas.example');
    assert.equal(state.scope, 'main');
    const nextPanel = await openPanel(bench, next.tabId);
    await nextPanel.waitForSelector('.summary-note');
    assert.match(await nextPanel.$eval('.summary-note', (e) => e.textContent), /^FTM runs automatically on zinas\.example, as you chose, and reads the page’s content/);
    // Off: the access goes back, nothing is registered, the site stays in the list.
    await nextPanel.waitForSelector('#own-site-switch');
    await click(nextPanel, '#own-site-switch');
    await waitFor(async () => (await worker.evaluate(() => chrome.scripting.getRegisteredContentScripts())).length === 0, { what: 'the registration to go' });
    assert.equal(await worker.evaluate(() => chrome.permissions.contains({ origins: ['https://zinas.example/*'] })), false);
    assert.deepEqual(await worker.evaluate(async () => (await chrome.storage.local.get('ownSites')).ownSites), [{ host: 'zinas.example', on: false }]);
    const later = await openPage(bench, `${OTHER_ORIGIN}/test/article.html`);
    await sleep(800);
    assert.equal(await pageState(bench, later.tabId), null, 'nothing runs there by itself any more');
    for (const p of [later.page, next.page, nextPanel, panel, page]) await p.close();
  });

  test('Chrome’s permission refused: nothing changes, and the panel says so', async () => {
    await fresh();
    const { panel } = await clickedPage();
    await signIn(panel);
    await panel.waitForSelector('#own-site-switch');
    // The prompt cannot be answered from here: a refusal is what permissions.request() then answers.
    const replaced = await panel.evaluate(() => {
      Object.defineProperty(chrome.permissions, 'request', { value: () => Promise.resolve(false), configurable: true, writable: true });
      return chrome.permissions.request.toString().includes('false');
    });
    assert.equal(replaced, true);
    await click(panel, '#own-site-switch');
    await panel.waitForFunction(() => document.querySelector('.own-site [role="alert"]')?.textContent === 'Chrome’s permission was not given, so nothing changed.', { polling: 100, timeout: 8000 });
    assert.equal(await panel.$eval('#own-site-switch', (e) => e.checked), false);
    const worker = await bench.worker();
    assert.deepEqual(await worker.evaluate(() => chrome.scripting.getRegisteredContentScripts()), []);
    await panel.close();
  });

  test('without Monitor or higher the control is there but locked, with one quiet line; never offered on a bank', async () => {
    await fresh();
    const { panel } = await clickedPage();
    await signIn(panel, { email: 'free@example.com', workspace: 'ws-free' });
    await panel.waitForSelector('#own-site-switch');
    assert.equal(await panel.$eval('#own-site-switch', (e) => e.disabled), true);
    assert.equal(await panel.$eval('.own-site .quiet-line', (e) => e.textContent), 'Your own automatic sites come with Monitor and higher. See plans (opens in a new tab)');
    await panel.close();
    // A bank's site (the test browser sends ibanka.seb.lv to the fixture server): never offered, and why, even on Monitor.
    await fresh();
    const bank = await clickedPage('https://ibanka.seb.lv/test/article.html');
    await signIn(bank.panel);
    await bank.panel.waitForSelector('.own-site .quiet-line');
    assert.equal(await bank.panel.$eval('.own-site', (e) => e.textContent), 'FTM never offers to run by itself on banks’ sites.');
    assert.equal(await bank.panel.$('#own-site-switch'), null);
    await bank.panel.close();
    await bank.page.close();
    return;
    await panel.close();
  });

  test('the entitlement ends while a site is on: it stops running there, its access is given back, the list stays', async () => {
    await fresh();
    const { panel } = await clickedPage();
    await signIn(panel);
    await grantInChromeSettings('zinas.example');
    await panel.waitForSelector('#own-site-switch');
    await click(panel, '#own-site-switch');
    await panel.waitForFunction(() => document.querySelector('#own-site-switch')?.checked === true, { polling: 100, timeout: 8000 });
    await bench.control('/__dev/account', { email: 'monitor@example.com', plan: 'free' });
    // The panel opening after its 30-second floor refreshes the account: simulated by ageing the last answer.
    const worker = await bench.worker();
    await worker.evaluate(async () => {
      const { account } = await chrome.storage.local.get('account');
      account.meAt -= 60 * 1000;
      await chrome.storage.local.set({ account });
    });
    await panel.reload();
    await waitFor(async () => (await worker.evaluate(() => chrome.scripting.getRegisteredContentScripts())).length === 0, { what: 'the registration to go' });
    assert.equal(await worker.evaluate(() => chrome.permissions.contains({ origins: ['https://zinas.example/*'] })), false);
    assert.deepEqual(await worker.evaluate(async () => (await chrome.storage.local.get('ownSites')).ownSites), [{ host: 'zinas.example', on: false }]);
    await panel.waitForSelector('#own-site-switch:disabled');
    await panel.close();
  });
});

describe('sessions ending', () => {
  test('sign out: revoked at FTM, the marks leave the page, the panel is as for anyone signed out', async () => {
    await fresh();
    const { page, tabId } = await openPage(bench, `${AUTO_ORIGIN}/test/article.html`);
    await waitForScan(bench, tabId);
    const panel = await openPanel(bench, tabId, { height: 1600 });
    await signIn(panel);
    await waitFor(async () => (await highlight(page, 'ftm-monitored')).length === 4, { what: 'the marks' });
    await click(panel, '#sign-out');
    await panel.waitForSelector('#sign-in');
    assert.ok((await panel.$eval('#account .notice', (e) => e.textContent)).includes('You are signed out of FTM in this browser.'));
    assert.equal(await panel.evaluate(() => document.activeElement.id), 'sign-in', 'the keyboard lands on Sign in');
    await waitFor(async () => (await highlight(page, 'ftm-monitored')).length === 0, { what: 'the marks to go' });
    assert.equal((await highlight(page, 'ftm-company')).length, 9);
    assert.equal((await bench.control('/__dev/oauth')).grants[0].revoked, true);
    assert.equal(await panel.$('.tag-watch'), null);
    const worker = await bench.worker();
    assert.deepEqual(await worker.evaluate(async () => Object.keys(await chrome.storage.local.get(null)).sort()), ['account', 'settings']);
    await panel.close();
    await page.close();
  });

  test('revoked on the website: the next account request renews once, is refused, and the panel says why', async () => {
    await fresh();
    const { panel } = await clickedPage();
    await signIn(panel);
    await bench.control('/__dev/oauth', { action: 'revoke', account: 'monitor@example.com' });
    await bench.control('/__dev/oauth', { action: 'expire' });
    await click(panel, `[aria-controls="card-page-${RIMI}"]`);
    await panel.waitForSelector(`#card-page-${RIMI} [data-monitor-action="start"]`);
    await click(panel, `#card-page-${RIMI} [data-monitor-action="start"]`);
    await panel.waitForSelector('#sign-in', { timeout: 10000 });
    assert.ok((await panel.$eval('#account .notice', (e) => e.textContent)).includes('the connection was removed on the FTM website or is no longer valid'));
    await panel.close();
  });

  test('access to the workspace lost: signed out with that reason', async () => {
    await fresh();
    const { panel } = await clickedPage();
    await signIn(panel);
    await bench.control('/__dev/account', { email: 'monitor@example.com', member: false });
    await click(panel, `[aria-controls="card-page-${RIMI}"]`);
    await panel.waitForSelector(`#card-page-${RIMI} [data-monitor-action="start"]`);
    await click(panel, `#card-page-${RIMI} [data-monitor-action="start"]`);
    await panel.waitForSelector('#sign-in', { timeout: 10000 });
    assert.ok((await panel.$eval('#account .notice', (e) => e.textContent)).includes('your account no longer has access to that workspace'));
    await panel.close();
  });
});

describe('the open panel follows the account by itself', () => {
  test('disconnected on the website: with nothing done in the panel, it shows signed out with the reason, and nothing the account brought stays', async () => {
    await fresh();
    await quickChecks();
    const { page, panel } = await clickedPage();
    await signIn(panel);
    // What the account brought: the monitored tags, the changes, "Always run on this site", the privacy details.
    await panel.waitForSelector('.tag-watch');
    await panel.waitForSelector('#own-site-switch');
    assert.equal(await panel.$eval('#changes', (e) => e.hidden), false);
    await bench.control('/__dev/requests?clear', undefined);
    await bench.control('/__dev/oauth', { action: 'revoke', account: 'monitor@example.com' });
    // Nothing else: no click, no key, no reload.
    await panel.waitForSelector('#sign-in', { timeout: 10000 });
    assert.ok((await panel.$eval('#account .notice', (e) => e.textContent)).includes('You are signed out: the connection was removed on the FTM website or is no longer valid.'));
    assert.equal(await panel.$('.tag-watch'), null);
    assert.equal(await panel.$eval('#changes', (e) => e.hidden), true);
    assert.equal(await panel.$('#own-site-switch'), null);
    assert.equal(await panel.$('#privacy details'), null);
    assert.equal(await panel.$('#account .account-email'), null);
    const sent = (await requests()).map((r) => `${r.method} ${r.path.split('?')[0]}`);
    assert.deepEqual(sent.slice(0, 2), ['GET /api/v1/ext/me', 'POST /oauth/token'], 'the check, then the refused renewal');
    const worker = await bench.worker();
    assert.deepEqual(await worker.evaluate(async () => Object.keys(await chrome.storage.local.get(null)).sort()), ['account', 'settings']);
    // Signed out, the panel asks nothing more.
    await bench.control('/__dev/requests?clear', undefined);
    await sleep(1500);
    assert.deepEqual(await requests(), []);
    await panel.close();
    await page.close();
  });

  test('a company started on the website shows as monitored in the open panel and on the page, without any click', async () => {
    await fresh();
    await quickChecks();
    const { page, tabId } = await openPage(bench, `${AUTO_ORIGIN}/test/article.html`);
    await waitForScan(bench, tabId);
    const panel = await openPanel(bench, tabId, { height: 1600 });
    await signIn(panel);
    await waitFor(async () => (await highlight(page, 'ftm-monitored')).length === 4, { what: 'the marks' });
    assert.equal(await panel.$(`[aria-controls="card-page-${RIMI}"] .tag-watch`), null);
    await bench.control('/__dev/account', { email: 'monitor@example.com', monitor: [RIMI] });
    await waitFor(() => panel.$eval(`[aria-controls="card-page-${RIMI}"]`, (e) => e.querySelector('.tag-watch')?.textContent === '✓ Monitored'), { what: 'Rimi’s tag in the panel' });
    assert.ok((await panel.$eval('#account', (e) => e.innerText)).includes('4 of 250 companies'));
    await waitFor(async () => (await highlight(page, 'ftm-monitored')).includes('SIA „Rimi Latvia”'), { what: 'Rimi’s solid underline on the automatic site' });
    await panel.close();
    await page.close();
  });

  test('hidden behind another tab, the panel asks nothing; in front again, it checks at once', async () => {
    await fresh();
    await quickChecks();
    const { page, tabId } = await openPage(bench, `${OTHER_ORIGIN}/test/empty.html`);
    const panel = await openPanel(bench, tabId);
    await signIn(panel);
    await waitFor(async () => (await meRequests()) >= 2, { what: 'the heartbeat while the panel is in front' });
    await page.bringToFront();
    await waitFor(() => panel.evaluate(() => document.visibilityState === 'hidden'), { what: 'the panel hidden' });
    await sleep(300);
    await bench.control('/__dev/requests?clear', undefined);
    await sleep(2000); // five heartbeats' time
    assert.equal(await meRequests(), 0, 'nothing while hidden');
    await panel.bringToFront();
    await waitFor(async () => (await meRequests()) >= 1, { timeout: 3000, what: 'a check once the panel is in front' });
    await panel.close();
    await page.close();
  });
});

describe('privacy', () => {
  test('resolve and card requests are byte for byte the same signed in and signed out; a token only ever goes to /oauth/ and /api/v1/ext/', async () => {
    const companyRequests = async () => {
      const { page, tabId } = await openPage(bench, `${AUTO_ORIGIN}/test/article.html`);
      await waitForScan(bench, tabId);
      await hoverCard(page, 'AS "Latvenergo"');
      await page.close();
      return (await requests()).filter((r) => r.path.startsWith('/api/v1/com/')).map((r) => ({ method: r.method, path: r.path, headers: r.raw.headers, body: r.raw.body }));
    };
    await fresh();
    const anonymous = await companyRequests();
    await fresh();
    const { tabId } = await openPage(bench, `${OTHER_ORIGIN}/test/empty.html`);
    const panel = await openPanel(bench, tabId);
    await signIn(panel);
    await panel.close();
    await bench.control('/__dev/requests?clear', undefined);
    const worker = await bench.worker();
    await worker.evaluate(async () => {
      // The answer cache is cleared so that the same requests are made again; the account stays.
      const all = await chrome.storage.session.get(null);
      await chrome.storage.session.remove(Object.keys(all).filter((k) => k.startsWith('c:')));
    });
    const signedIn = await companyRequests();
    assert.equal(anonymous.length, 2);
    assert.deepEqual(signedIn, anonymous);
    for (const r of anonymous) assert.ok(!r.headers.some((h) => /^authorization$/i.test(h)));
    const withToken = (await requests()).filter((r) => r.headers.authorization);
    for (const r of withToken) assert.match(r.path, /^\/api\/v1\/ext\//);
  });

  test('page scripts cannot read the extension’s local storage, where the refresh token is, nor write its session storage', async () => {
    await fresh();
    const { page, tabId } = await openPage(bench, `${AUTO_ORIGIN}/test/article.html`);
    await waitForScan(bench, tabId);
    const client = await page.createCDPSession();
    const contexts = [];
    client.on('Runtime.executionContextCreated', (e) => contexts.push(e.context));
    await client.send('Runtime.enable');
    const world = await waitFor(() => contexts.find((c) => c.origin === `chrome-extension://${bench.id}`), { what: 'the page script’s world' });
    const { result } = await client.send('Runtime.evaluate', { expression: "chrome.storage.local.get(null).then(() => 'read', (e) => e.message)", contextId: world.id, awaitPromise: true, returnByValue: true });
    assert.equal(result.value, 'Access to storage is not allowed from this context.');
    // Nor can it write session storage, where the dev build's test timings would be.
    const write = await client.send('Runtime.evaluate', { expression: "chrome.storage.session.set({ devTiming: { heartbeatMs: 50 } }).then(() => 'written', (e) => e.message)", contextId: world.id, awaitPromise: true, returnByValue: true });
    assert.equal(write.result.value, 'Access to storage is not allowed from this context.');
    const worker = await bench.worker();
    assert.deepEqual(await worker.evaluate(() => chrome.storage.session.get('devTiming')), {});
    await client.detach();
    await page.close();
  });
});

describe('what a page can observe after a click', () => {
  // A page's own scripts, watching as a curious page could: the highlight
  // names, whether the highlight object is replaced (a second paint), the
  // underlined ranges, and the size of the card's box.
  async function watched(signedIn) {
    await fresh();
    let control = null;
    if (signedIn) {
      const blank = await openPage(bench, `${OTHER_ORIGIN}/test/empty.html`);
      control = await openPanel(bench, blank.tabId);
      await signIn(control);
    }
    const page = await bench.browser.newPage();
    await page.setViewport({ width: 1280, height: 900 });
    await page.evaluateOnNewDocument(() => {
      const seen = { names: new Set(), objects: new WeakSet(), paints: 0 };
      window.__seen = seen;
      setInterval(() => {
        for (const [name, h] of CSS.highlights) {
          seen.names.add(name);
          if (name === 'ftm-company' && !seen.objects.has(h)) {
            seen.objects.add(h);
            seen.paints++;
          }
        }
      }, 10);
    });
    await page.goto(`${OTHER_ORIGIN}/test/article.html`, { waitUntil: 'load' });
    const tabId = await tabIdOf(bench, page);
    await bench.extension.triggerAction(page);
    await waitForScan(bench, tabId);
    await sleep(1000); // the monitored states arrive after the scan
    if (signedIn) {
      // A change of the monitored set while the page is open: Rimi is monitored from the panel.
      const panel = await openPanel(bench, tabId, { height: 1600 });
      await click(panel, `[aria-controls="card-page-${RIMI}"]`);
      await click(panel, `#card-page-${RIMI} [data-monitor-action="start"]`);
      await panel.waitForSelector(`#card-page-${RIMI} [data-monitor-action="stop"]`, { timeout: 8000 });
      await panel.close();
      await sleep(2500); // the list is fetched again after a change, and the pages are told
    }
    const boxes = {};
    const texts = {};
    for (const name of ['AS "Latvenergo"', '"MAXIMA Latvija" SIA', 'SIA „Rimi Latvia”', 'AS „Citadele banka”']) {
      await page.mouse.move(2, 2);
      await waitFor(async () => (await cardContent(page)) === null, { what: 'no card' });
      const card = await hoverCard(page, name);
      texts[name] = card.text;
      boxes[name] = await page.evaluate(() => {
        const host = document.querySelector('ftm-card');
        const r = host.getBoundingClientRect();
        return { width: r.width, height: r.height, attributes: host.getAttributeNames().sort() };
      });
    }
    const seen = await page.evaluate(() => ({ names: [...window.__seen.names].sort(), paints: window.__seen.paints, ranges: [...CSS.highlights.get('ftm-company')].map((r) => r.toString()) }));
    await page.close();
    if (control) await control.close();
    return { seen, boxes, texts };
  }

  test('signed in, the page sees exactly what it sees signed out: one highlight, painted once, the same ranges, cards of the same size', async () => {
    const out = await watched(false);
    const inn = await watched(true);
    assert.deepEqual(inn.seen.names, out.seen.names);
    assert.deepEqual(inn.seen.names, ['ftm-company', 'ftm-company-active'], 'no second highlight name');
    assert.equal(inn.seen.paints, out.seen.paints, 'no second paint after the monitored states or a change of them');
    assert.deepEqual(inn.seen.ranges, out.seen.ranges);
    assert.deepEqual(inn.boxes, out.boxes, 'the card’s box does not depend on the monitoring state');
    // The state is there, inside the card the page cannot read.
    assert.match(inn.texts['AS "Latvenergo"'], /✓\s*Monitored/);
    assert.match(inn.texts['"MAXIMA Latvija" SIA'], /✓\s*Monitored in a group/);
    assert.match(inn.texts['SIA „Rimi Latvia”'], /✓\s*Monitored/);
    assert.ok(!/Monitored/.test(out.texts['AS "Latvenergo"']));
  });

  test('where the extension runs by itself the mark is drawn; the setting turns it off there too', async () => {
    await fresh();
    const { page, tabId } = await openPage(bench, `${AUTO_ORIGIN}/test/article.html`);
    await waitForScan(bench, tabId);
    const panel = await openPanel(bench, tabId, { height: 1600 });
    await signIn(panel);
    await waitFor(async () => (await highlight(page, 'ftm-monitored')).length === 4, { what: 'the marks' });
    await click(panel, '#settings > summary');
    const box = await panel.$$eval('#settings fieldset:nth-of-type(2) .check span', (spans) => spans.map((s) => s.textContent));
    assert.deepEqual(box, ['Underline recognised companies', 'On sites where FTM runs by itself, mark companies you monitor with a solid green line']);
    await click(panel, '#settings fieldset:nth-of-type(2) .check:nth-of-type(2) input');
    await waitFor(async () => (await highlight(page, 'ftm-monitored')).length === 0, { what: 'the marks to go' });
    assert.equal((await highlight(page, 'ftm-company')).length, 9);
    await panel.close();
    await page.close();
  });
});

describe('a browser restart', () => {
  test('signed in and an own site on: after the browser restarts, still signed in, the site still runs by itself', async () => {
    // A bench of its own with a kept profile; the main bench is closed meanwhile (one dev server port).
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ftm-restart-'));
    await bench.close();
    let first = await startBench({ userDataDir: profile, buildFirst: false });
    try {
      bench = first;
      await fresh();
      const { panel } = await clickedPage();
      await signIn(panel);
      await grantInChromeSettings('zinas.example');
      await click(panel, '#own-site-switch');
      await panel.waitForFunction(() => document.querySelector('#own-site-switch')?.checked === true, { polling: 100, timeout: 8000 });
    } finally {
      await first.close();
    }
    const second = await startBench({ userDataDir: profile, buildFirst: false });
    bench = second;
    try {
      const worker = await bench.worker();
      const registered = await waitFor(async () => {
        const list = await worker.evaluate(() => chrome.scripting.getRegisteredContentScripts());
        return list.length ? list : null;
      }, { what: 'the registration after the restart' });
      assert.deepEqual(registered.map((s) => s.matches), [['https://zinas.example/*']]);
      const { tabId } = await openPage(bench, `${OTHER_ORIGIN}/test/article.html`);
      const state = await waitForScan(bench, tabId);
      assert.equal(state.own, 'zinas.example', 'read by itself, without a click');
      const account = await worker.evaluate(async () => (await chrome.storage.local.get('account')).account.status);
      assert.equal(account, 'signed_in');
    } finally {
      fs.rmSync(profile, { recursive: true, force: true });
    }
  });
});
