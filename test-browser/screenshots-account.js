#!/usr/bin/env node
// Screenshots of the signed-in side, for review (the store's images are made
// by store-assets.js), into .local/screens/account/: the panel signed out,
// signing in, every notice, each account type, the changes, own sites, the
// card's monitoring states and the two underlines, in Latvian and English,
// light and dark where colours matter. Dev build, dev server (its test
// accounts), fixture pages.
//
//   node test-browser/screenshots-account.js [only-this-name ...]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startBench, openPage, openPanel, waitForScan, underlinePoint, cardContent, sleep, AUTO_ORIGIN, OTHER_ORIGIN } from './harness.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, '.local/screens/account');
fs.mkdirSync(OUT, { recursive: true });
const only = process.argv.slice(2);
const want = (name) => !only.length || only.some((o) => name.includes(o));
const UNLIMITED = { limits: { resolvePerMinute: 0, cardPerMinute: 0, resolvePerDay: 0, cardPerDay: 0 } };

const bench = await startBench();

async function fresh(lang, extra = {}) {
  const worker = await bench.worker();
  await worker.evaluate(async (settings) => {
    await chrome.storage.session.clear();
    await chrome.storage.local.clear();
    await chrome.storage.local.set({ settings });
    await chrome.scripting.unregisterContentScripts({ ids: ['ftm-own-sites'] }).catch(() => {});
    const required = new Set([...chrome.runtime.getManifest().host_permissions, ...chrome.runtime.getManifest().content_scripts.flatMap((c) => c.matches)]);
    const extra = (await chrome.permissions.getAll()).origins.filter((o) => !required.has(o));
    if (extra.length) await chrome.permissions.remove({ origins: extra });
  }, { lang, ...extra });
  await bench.control('/__dev/reset', {});
  await bench.control('/__dev/config', UNLIMITED);
  for (const p of await bench.browser.pages()) if (/^https:\/\/|\/panel\/panel\.html|\/oauth\//.test(p.url())) await p.close().catch(() => {});
  await sleep(150);
}

async function signIn(panel, email = 'monitor@example.com', workspace = 'ws-monitor') {
  await bench.control('/__dev/oauth', { action: 'auto', account: email, workspace });
  await panel.waitForSelector('#sign-in');
  await panel.click('#sign-in');
  await panel.waitForSelector('#sign-out', { timeout: 15000 });
  await sleep(700);
}

async function shot(target, name, options = {}) {
  const file = path.join(OUT, name + '.png');
  await target.screenshot({ path: file, ...options });
  console.log(path.relative(ROOT, file));
}

async function hover(page, text) {
  const point = await underlinePoint(page, text);
  if (!point) throw new Error(`no underline "${text}"`);
  await page.mouse.move(point.x + 40, point.y + 60);
  await page.mouse.move(point.x, point.y, { steps: 4 });
  for (let i = 0; i < 60; i++) {
    await sleep(100);
    const card = await cardContent(page);
    if (card && !/Ielādē|Loading/.test(card.text)) return card;
  }
  return cardContent(page);
}

/** The middle of a button in the page's card (closed shadow root), by its text. */
async function cardButton(page, label) {
  const client = await page.createCDPSession();
  try {
    const { root } = await client.send('DOM.getDocument', { depth: -1, pierce: true });
    const find = (node) => (node.nodeName === 'FTM-CARD' ? node : [...(node.children || []), ...(node.shadowRoots || [])].map(find).find(Boolean));
    const host = find(root);
    const { object } = await client.send('DOM.resolveNode', { nodeId: host.shadowRoots[0].nodeId });
    const { result } = await client.send('Runtime.callFunctionOn', {
      objectId: object.objectId,
      functionDeclaration: 'function (l) { const b = [...this.querySelectorAll("button")].find((x) => x.textContent.trim() === l); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }',
      arguments: [{ value: label }],
      returnByValue: true,
    });
    return result.value;
  } finally {
    await client.detach();
  }
}

async function grantSite(host) {
  const page = await bench.browser.newPage();
  await page.goto(`chrome://extensions/?id=${bench.id}`, { waitUntil: 'load' });
  await page.evaluate((id, pattern) => new Promise((resolve) => chrome.developerPrivate.addHostPermission(id, pattern, resolve)), bench.id, `https://${host}/*`);
  await page.close();
}

const T = (lang, lv, en) => (lang === 'lv' ? lv : en);

try {
  // --- what Chrome lists for the extension (first: before any site is granted in Chrome's settings) ------------------------------------------------------------
  if (want('permissions')) {
    await fresh('en');
    const page = await bench.browser.newPage();
    await page.setViewport({ width: 900, height: 1300 });
    await page.goto(`chrome://extensions/?id=${bench.id}`, { waitUntil: 'load' });
    await sleep(1000);
    const text = await page.evaluate(() => {
      const manager = document.querySelector('extensions-manager');
      const view = manager && manager.shadowRoot.querySelector('extensions-detail-view');
      return view ? view.shadowRoot.textContent.replace(/\s+/g, ' ') : '';
    });
    console.log('chrome://extensions: ' + text.slice(text.indexOf('Permissions'), text.indexOf('Permissions') + 700));
    await shot(page, 'permissions-details');
    await page.close();
  }
  // --- the panel signed out: one quiet block -----------------------------------------
  for (const scheme of ['light', 'dark']) {
    for (const lang of ['lv', 'en']) {
      const name = `panel-signed-out-${lang}-${scheme}`;
      if (!want(name)) continue;
      await fresh(lang);
      const { page, tabId } = await openPage(bench, `${AUTO_ORIGIN}/test/article.html`, { scheme });
      await waitForScan(bench, tabId);
      const panel = await openPanel(bench, tabId, { scheme, height: 1500 });
      await panel.waitForSelector('#sign-in');
      await sleep(300);
      await shot(panel, name, { fullPage: true });
      await panel.close();
      await page.close();
    }
  }

  // --- signing in: the window is open --------------------------------------------------
  for (const lang of ['lv', 'en']) {
    const name = `panel-signing-in-${lang}`;
    if (!want(name) && !want('consent')) continue;
    await fresh(lang);
    const { tabId } = await openPage(bench, `${OTHER_ORIGIN}/test/empty.html`);
    const panel = await openPanel(bench, tabId, { height: 900 });
    await panel.waitForSelector('#sign-in');
    await panel.click('#sign-in');
    const consent = await (await bench.browser.waitForTarget((t) => t.url().includes('/oauth/consent'), { timeout: 10000 })).asPage();
    await consent.waitForSelector('#continue');
    await panel.bringToFront();
    await sleep(300);
    const box = await panel.$('#account');
    await shot(box, name);
    if (lang === 'en' && want('consent')) {
      await consent.bringToFront();
      await consent.setViewport({ width: 620, height: 760 });
      await consent.click('input[value="monitor@example.com"]');
      await Promise.all([consent.waitForNavigation(), consent.click('#continue')]);
      await shot(consent, 'consent-stand-in-en');
    }
    await consent.close();
    await panel.close();
  }

  // --- every notice ------------------------------------------------------------------------
  const notices = [
    ['cancelled', async (panel) => {
      await bench.control('/__dev/oauth', { action: 'manual' });
      await panel.click('#sign-in');
      const consent = await (await bench.browser.waitForTarget((t) => t.url().includes('/oauth/consent'), { timeout: 10000 })).asPage();
      await consent.close();
    }],
    ['denied', async (panel) => {
      await bench.control('/__dev/oauth', { action: 'auto', account: 'monitor@example.com', workspace: 'ws-monitor', decision: 'deny' });
      await panel.click('#sign-in');
    }],
    ['unavailable', async (panel) => {
      await bench.control('/__dev/fault', { endpoint: 'authorize', status: 503 });
      await bench.control('/__dev/oauth', { action: 'auto', account: 'monitor@example.com', workspace: 'ws-monitor' });
      await panel.click('#sign-in');
    }],
    ['revoked', async (panel) => {
      await signIn(panel);
      await bench.control('/__dev/oauth', { action: 'revoke', account: 'monitor@example.com' });
      await bench.control('/__dev/oauth', { action: 'expire' });
      const worker = await bench.worker();
      await worker.evaluate(async () => {
        const { account } = await chrome.storage.local.get('account');
        account.meAt -= 60000;
        await chrome.storage.local.set({ account });
      });
      await panel.reload();
    }],
    ['access-lost', async (panel) => {
      await signIn(panel);
      await bench.control('/__dev/account', { email: 'monitor@example.com', member: false });
      const worker = await bench.worker();
      await worker.evaluate(async () => {
        const { account } = await chrome.storage.local.get('account');
        account.meAt -= 60000;
        await chrome.storage.local.set({ account });
      });
      await panel.reload();
    }],
    ['signed-out', async (panel) => {
      await signIn(panel);
      await panel.click('#sign-out');
    }],
  ];
  for (const lang of ['lv', 'en']) {
    for (const [kind, act] of notices) {
      const name = `notice-${kind}-${lang}`;
      if (!want(name)) continue;
      await fresh(lang);
      const { tabId } = await openPage(bench, `${OTHER_ORIGIN}/test/empty.html`);
      const panel = await openPanel(bench, tabId, { height: 1000 });
      await panel.waitForSelector('#sign-in');
      await act(panel);
      await panel.waitForSelector('#account .notice', { timeout: 15000 });
      await panel.waitForSelector('#sign-in', { timeout: 15000 });
      await sleep(400);
      await shot(await panel.$('#account'), name);
      await panel.close();
    }
  }

  // --- signed in on Monitor: the list with its marks, the changes, the account -------------
  for (const scheme of ['light', 'dark']) {
    for (const lang of ['lv', 'en']) {
      for (const open of [false, true]) {
        const name = `panel-monitor-${open ? 'changes-' : ''}${lang}-${scheme}`;
        if (!want(name)) continue;
        await fresh(lang);
        const { page, tabId } = await openPage(bench, `${AUTO_ORIGIN}/test/article.html`, { scheme });
        await waitForScan(bench, tabId);
        const panel = await openPanel(bench, tabId, { scheme, height: 1700 });
        await signIn(panel);
        if (open) {
          await panel.click('#changes summary');
          await panel.waitForSelector('#changes .change');
          await sleep(200);
          await shot(await panel.$('#changes'), name);
        } else await shot(panel, name, { fullPage: true });
        await panel.close();
        await page.close();
      }
    }
  }

  // --- each account type's account block ---------------------------------------------------------
  const accounts = [['free', 'free@example.com', 'ws-free'], ['viewer', 'viewer@example.com', 'ws-shared'], ['business', 'business@example.com', 'ws-business'], ['full', 'full@example.com', 'ws-full'], ['new', 'new@example.com', 'ws-new']];
  for (const lang of ['lv', 'en']) {
    for (const [label, email, ws] of accounts) {
      const name = `account-${label}-${lang}`;
      if (!want(name)) continue;
      await fresh(lang);
      const { tabId } = await openPage(bench, `${OTHER_ORIGIN}/test/empty.html`);
      const panel = await openPanel(bench, tabId, { height: 1000 });
      await signIn(panel, email, ws);
      const parts = await panel.$$('#changes:not([hidden]), #account');
      // The changes line (or section) and the account block together.
      const box = await panel.evaluate(() => {
        const a = document.getElementById('changes');
        const b = document.getElementById('account');
        const top = (a.hidden ? b : a).getBoundingClientRect().top;
        const r = b.getBoundingClientRect();
        return { x: 0, y: Math.floor(top - 8 + scrollY), width: innerWidth, height: Math.ceil(r.bottom - top + 16) };
      });
      await shot(panel, name, { clip: box });
      void parts;
      await panel.close();
    }
  }

  // --- the card on the page: Monitor, Monitored, in a group, the allowance used up ------------------
  for (const scheme of ['light', 'dark']) {
    for (const lang of ['lv', 'en']) {
      const base = `card-${lang}-${scheme}`;
      if (!['monitor', 'monitored', 'group', 'limit', 'readonly'].some((k) => want(`card-${k}-${lang}-${scheme}`))) continue;
      void base;
      // Monitor, then Monitored, then a group.
      await fresh(lang);
      let { page, tabId } = await openPage(bench, `${AUTO_ORIGIN}/test/article.html`, { width: 1280, height: 860, scheme });
      await waitForScan(bench, tabId);
      let panel = await openPanel(bench, tabId);
      await signIn(panel);
      await panel.close();
      await page.bringToFront();
      await sleep(400);
      await page.evaluate(() => document.getElementById('p-latvenergo').scrollIntoView({ block: 'start' }));
      await page.evaluate(() => window.scrollBy(0, -60));
      await sleep(200);
      await hover(page, 'SIA „Rimi Latvia”');
      if (want(`card-monitor-${lang}-${scheme}`)) await shot(page, `card-monitor-${lang}-${scheme}`);
      const button = await cardButton(page, T(lang, 'Monitorēt', 'Monitor'));
      await page.mouse.move(button.x, button.y, { steps: 3 });
      await page.mouse.click(button.x, button.y);
      for (let i = 0; i < 50; i++) {
        await sleep(100);
        const c = await cardContent(page);
        if (c && /✓\s*(Monitorēts|Monitored)/.test(c.text)) break;
      }
      await page.mouse.move(button.x + 20, button.y - 4);
      await sleep(250);
      if (want(`card-monitored-${lang}-${scheme}`)) await shot(page, `card-monitored-${lang}-${scheme}`);
      await page.mouse.move(5, 5);
      await sleep(600);
      if (want(`card-group-${lang}-${scheme}`)) {
        await hover(page, '"MAXIMA Latvija" SIA');
        await shot(page, `card-group-${lang}-${scheme}`);
        await page.mouse.move(5, 5);
        await sleep(500);
      }
      if (want(`underlines-${lang}-${scheme}`)) {
        // Both kinds side by side: Latvenergo, Rimi and Maxima monitored (solid), Citadele and BITE not (dotted).
        const top = await page.evaluate(() => document.getElementById('p-latvenergo').getBoundingClientRect().top);
        await shot(page, `underlines-${lang}-${scheme}`, { clip: { x: 280, y: Math.max(0, top - 16), width: 720, height: 360 } });
      }
      await page.close();
      // The allowance used up.
      if (want(`card-limit-${lang}-${scheme}`)) {
        await fresh(lang);
        ({ page, tabId } = await openPage(bench, `${AUTO_ORIGIN}/test/article.html`, { width: 1280, height: 860, scheme }));
        await waitForScan(bench, tabId);
        panel = await openPanel(bench, tabId);
        await signIn(panel, 'full@example.com', 'ws-full');
        await panel.close();
        await page.bringToFront();
        await page.evaluate(() => document.getElementById('p-latvenergo').scrollIntoView({ block: 'start' }));
        await page.evaluate(() => window.scrollBy(0, -60));
        await sleep(300);
        await hover(page, 'SIA „Rimi Latvia”');
        const start = await cardButton(page, T(lang, 'Monitorēt', 'Monitor'));
        await page.mouse.move(start.x, start.y, { steps: 3 });
        await page.mouse.click(start.x, start.y);
        for (let i = 0; i < 50; i++) {
          await sleep(100);
          const c = await cardContent(page);
          if (c && /pricing|plānus|plans/i.test(c.text)) break;
        }
        await sleep(200);
        await shot(page, `card-limit-${lang}-${scheme}`);
        await page.close();
      }
    }
  }

  // --- own sites: the switch on a clicked page, on; Settings with the list; locked on Free; a bank ---------
  for (const scheme of ['light', 'dark']) {
    for (const lang of ['lv', 'en']) {
      const name = `own-site-${lang}-${scheme}`;
      if (!want(name) && !want(`own-settings-${lang}-${scheme}`)) continue;
      await fresh(lang);
      const { page, tabId } = await openPage(bench, `${OTHER_ORIGIN}/test/cards.html`, { scheme });
      await bench.extension.triggerAction(page);
      await waitForScan(bench, tabId);
      const panel = await openPanel(bench, tabId, { scheme, height: 1900 });
      await signIn(panel);
      await grantSite('zinas.example');
      // A few sites already in the list, one of them off.
      const worker = await bench.worker();
      await worker.evaluate(() => chrome.storage.local.set({ ownSites: [{ host: 'www.lursoft.example', on: false }, { host: 'iepirkumi.example', on: false }] }));
      await panel.click('#own-site-switch');
      await panel.waitForFunction(() => document.querySelector('#own-site-switch')?.checked, { timeout: 8000 });
      await sleep(400);
      if (want(name)) await shot(await panel.$('.own-site'), name);
      if (want(`own-settings-${lang}-${scheme}`)) {
        await panel.click('#settings > summary');
        await sleep(300);
        await shot(await panel.$('#settings'), `own-settings-${lang}-${scheme}`);
      }
      await panel.close();
      await page.close();
    }
  }
  for (const lang of ['lv', 'en']) {
    for (const [label, url, email, ws] of [['locked', `${OTHER_ORIGIN}/test/cards.html`, 'free@example.com', 'ws-free'], ['bank', 'https://ibanka.seb.lv/test/cards.html', 'monitor@example.com', 'ws-monitor']]) {
      const name = `own-site-${label}-${lang}`;
      if (!want(name)) continue;
      await fresh(lang);
      const { page, tabId } = await openPage(bench, url);
      await bench.extension.triggerAction(page);
      await waitForScan(bench, tabId);
      const panel = await openPanel(bench, tabId, { height: 1900 });
      await signIn(panel, email, ws);
      await panel.waitForSelector('.own-site');
      await shot(await panel.$('.own-site'), name);
      await panel.close();
      await page.close();
    }
  }

  // --- an own site's page, read by itself -------------------------------------------------------------
  for (const lang of ['lv', 'en']) {
    const name = `own-site-page-${lang}`;
    if (!want(name)) continue;
    await fresh(lang);
    const first = await openPage(bench, `${OTHER_ORIGIN}/test/empty.html`);
    await bench.extension.triggerAction(first.page);
    await waitForScan(bench, first.tabId);
    const panel = await openPanel(bench, first.tabId);
    await signIn(panel);
    await grantSite('zinas.example');
    await panel.click('#own-site-switch');
    await panel.waitForFunction(() => document.querySelector('#own-site-switch')?.checked, { timeout: 8000 });
    await panel.close();
    const next = await openPage(bench, `${OTHER_ORIGIN}/test/landmarks.html`);
    await waitForScan(bench, next.tabId);
    const view = await openPanel(bench, next.tabId, { height: 1300 });
    await view.waitForSelector('.summary-note');
    await sleep(400);
    await shot(view, name, { clip: { x: 0, y: 0, width: 380, height: 760 } });
    await view.close();
    await next.page.close();
    await first.page.close();
  }

  // --- the privacy details, signed in ---------------------------------------------------------------
  for (const lang of ['lv', 'en']) {
    const name = `privacy-signed-in-${lang}`;
    if (!want(name)) continue;
    await fresh(lang);
    const { tabId } = await openPage(bench, `${OTHER_ORIGIN}/test/empty.html`);
    const panel = await openPanel(bench, tabId, { height: 1300 });
    await signIn(panel);
    await panel.click('.privacy-more > summary');
    await sleep(200);
    await shot(await panel.$('#privacy'), name);
    await panel.close();
  }

  // --- a card after a click: monitored in a group, in the compact form ------------------------------------
  for (const lang of ['lv', 'en']) {
    const name = `card-group-clicked-${lang}`;
    if (!want(name)) continue;
    await fresh(lang);
    const blank = await openPage(bench, `${OTHER_ORIGIN}/test/empty.html`);
    const panel = await openPanel(bench, blank.tabId);
    await signIn(panel);
    await panel.close();
    const { page, tabId } = await openPage(bench, `${OTHER_ORIGIN}/test/article.html`, { width: 1280, height: 860 });
    await bench.extension.triggerAction(page);
    await waitForScan(bench, tabId);
    await sleep(800);
    await page.evaluate(() => document.getElementById('p-latvenergo').scrollIntoView({ block: 'start' }));
    await page.evaluate(() => window.scrollBy(0, -60));
    await sleep(200);
    await hover(page, '"MAXIMA Latvija" SIA');
    await shot(page, name);
    await page.close();
    await blank.page.close();
  }

  // --- the signed-in panel at 200 % text --------------------------------------------------------------
  if (want('panel-text-200')) {
    await fresh('lv');
    const { page, tabId } = await openPage(bench, `${AUTO_ORIGIN}/test/article.html`);
    await waitForScan(bench, tabId);
    const panel = await openPanel(bench, tabId, { height: 1200 });
    await signIn(panel);
    await panel.evaluate(() => {
      document.documentElement.style.fontSize = '200%';
    });
    await panel.click(`[aria-controls="card-page-40003053029"]`);
    await sleep(800);
    const overflow = await panel.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    console.log(`panel-text-200-lv: horizontal overflow ${overflow}px`);
    await shot(panel, 'panel-text-200-lv', { fullPage: true });
    await panel.close();
    await page.close();
  }

} finally {
  await bench.close();
}
