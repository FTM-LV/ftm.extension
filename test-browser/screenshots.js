#!/usr/bin/env node
// Screenshots of the card and the panel in every state, for review, into
// .local/screens/ (the store's images are made by store-assets.js). Uses the
// dev build, the dev API (generated figures, except Latvenergo's, which are
// the contract's staging values) and the fixture pages.
//
//   node test-browser/screenshots.js [only-this-name ...]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startBench, openPage, openPanel, waitForScan, underlinePoint, cardContent, sleep, AUTO_ORIGIN, OTHER_ORIGIN } from './harness.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, '.local/screens');
fs.mkdirSync(OUT, { recursive: true });
const only = process.argv.slice(2);
const want = (name) => !only.length || only.some((o) => name.includes(o));

export async function setLanguage(bench, lang, extra = {}) {
  const worker = await bench.worker();
  await worker.evaluate(async (l, more) => {
    const current = (await chrome.storage.local.get('settings')).settings || {};
    await chrome.storage.local.set({ settings: { ...current, lang: l, ...more } });
  }, lang, extra);
  await sleep(150);
}

export async function clearCache(bench) {
  const worker = await bench.worker();
  await worker.evaluate(() => chrome.storage.session.clear());
}

/** Hover an underline until its card is open and filled. */
export async function hover(page, text) {
  const point = await underlinePoint(page, text);
  if (!point) throw new Error(`no underline "${text}"`);
  await page.mouse.move(point.x + 40, point.y + 60);
  await page.mouse.move(point.x, point.y, { steps: 4 });
  for (let i = 0; i < 40; i++) {
    await sleep(100);
    const card = await cardContent(page);
    if (card && !/Ielādē|Loading/.test(card.text)) return card;
  }
  return cardContent(page);
}

async function scrollTo(page, selector, offset = 200) {
  await page.evaluate((s, o) => {
    const el = document.querySelector(s);
    window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - o);
  }, selector, offset);
  await sleep(100);
}

async function shot(page, name, options = {}) {
  const file = path.join(OUT, name + '.png');
  await page.screenshot({ path: file, ...options });
  console.log(path.relative(ROOT, file));
}

const bench = await startBench();
try {
  await bench.control('/__dev/config', { limits: { resolvePerMinute: 0, cardPerMinute: 0, resolvePerDay: 0, cardPerDay: 0 } });

  // --- cards on the fixture article, light and dark ---------------------------------
  for (const scheme of ['light', 'dark']) {
    for (const lang of ['lv', 'en']) {
      const name = `card-article-${lang}-${scheme}`;
      if (!want(name)) continue;
      await setLanguage(bench, lang);
      const { page, tabId } = await openPage(bench, `${AUTO_ORIGIN}/test/article.html`, { width: 1280, height: 800, scheme });
      await waitForScan(bench, tabId);
      await scrollTo(page, '#p-latvenergo', 170);
      await hover(page, 'AS "Latvenergo"');
      await shot(page, name);
      await page.close();
    }
  }

  // --- a card on a real article (saved db.lv page, its own stylesheet kept from the live check) ---
  for (const scheme of ['light', 'dark']) {
    for (const lang of ['lv', 'en']) {
      const name = `card-real-${lang}-${scheme}`;
      if (!want(name)) continue;
      await setLanguage(bench, lang);
      await bench.control('/__dev/config', { scenarios: { '40003020653': 'full' } });
      const { page, tabId } = await openPage(bench, `${AUTO_ORIGIN}/saved/fetched/db/9b771ae5cae4.html`, { width: 1280, height: 800, scheme });
      await waitForScan(bench, tabId);
      const point = await underlinePoint(page, 'AS "Dobeles dzirnavnieks"');
      await page.evaluate((y) => window.scrollBy(0, y - 150), point.y);
      await sleep(300);
      await hover(page, 'AS "Dobeles dzirnavnieks"');
      await shot(page, name);
      await page.close();
    }
  }

  // --- every card case ------------------------------------------------------------------
  const cases = [
    ['full', 'AS "Latvenergo"'],
    ['loss', 'SIA "Lux Express Latvia"'],
    ['quality', 'AS "Citadele banka"'],
    ['partial', '"Swedbank" AS'],
    ['taxes', '"MAXIMA Latvija" SIA'],
    ['none', 'SIA "BITE Latvija"'],
    ['small', '"Dienas bizness" SIA'],
    ['removed', '40003989325'],
  ];
  for (const lang of ['lv', 'en']) {
    if (!cases.some(([c]) => want(`card-${c}-${lang}`))) continue;
    await setLanguage(bench, lang);
    const { page, tabId } = await openPage(bench, `${AUTO_ORIGIN}/test/cards.html`, { width: 900, height: 700 });
    await waitForScan(bench, tabId);
    for (const [id, text] of cases) {
      const name = `card-${id}-${lang}`;
      if (!want(name)) continue;
      await page.mouse.move(5, 5);
      await sleep(400);
      await scrollTo(page, `#${id}`, 60);
      await hover(page, text);
      await shot(page, name);
    }
    await page.close();
  }

  // --- the panel with companies, Latvian and English, light and dark -------------------
  for (const scheme of ['light', 'dark']) {
    for (const lang of ['lv', 'en']) {
      const name = `panel-list-${lang}-${scheme}`;
      if (!want(name)) continue;
      await setLanguage(bench, lang);
      const { page, tabId } = await openPage(bench, `${AUTO_ORIGIN}/test/article.html`, { scheme });
      await waitForScan(bench, tabId);
      const panel = await openPanel(bench, tabId, { scheme, height: 1400 });
      await sleep(500);
      await shot(panel, name, { fullPage: true });
      await panel.close();
      await page.close();
    }
  }

  // --- a removed company opened in the panel; a loss opened in the panel ----------------
  for (const lang of ['lv', 'en']) {
    for (const [name, group, regcode] of [[`panel-removed-${lang}`, 'removed', '40003989325'], [`panel-loss-${lang}`, 'mentioned', '40003192262']]) {
      if (!want(name)) continue;
      await setLanguage(bench, lang);
      const { page, tabId } = await openPage(bench, `${AUTO_ORIGIN}/test/article.html`);
      await waitForScan(bench, tabId);
      const panel = await openPanel(bench, tabId, { height: 1500 });
      await sleep(400);
      await panel.click(`[aria-controls="card-${group}-${regcode}"]`);
      await sleep(700);
      await panel.evaluate((id) => document.getElementById(id).scrollIntoView({ block: 'center' }), `card-${group}-${regcode}`);
      await shot(panel, name, { fullPage: true });
      await panel.close();
      await page.close();
    }
  }

  // --- empty and error states -----------------------------------------------------------
  const states = [
    ['not-scanned', async () => (await openPage(bench, `${OTHER_ORIGIN}/test/article.html`)).tabId],
    ['empty', async () => {
      const { page, tabId } = await openPage(bench, `${AUTO_ORIGIN}/test/empty.html`);
      await waitForScan(bench, tabId);
      return tabId;
    }],
    ['unavailable', async () => {
      await clearCache(bench);
      await bench.control('/__dev/fault', { endpoint: 'resolve', status: 503, code: 'resolve_timeout', retryAfter: 10 });
      const { tabId } = await openPage(bench, `${AUTO_ORIGIN}/test/article.html`);
      await waitForScan(bench, tabId);
      return tabId;
    }],
    ['rate-limited', async () => {
      await clearCache(bench);
      await bench.control('/__dev/fault', { endpoint: 'resolve', status: 429, code: 'rate_limited', retryAfter: 180 });
      const { tabId } = await openPage(bench, `${AUTO_ORIGIN}/test/article.html`);
      await waitForScan(bench, tabId);
      return tabId;
    }],
    ['scanning', async () => {
      await clearCache(bench);
      await bench.control('/__dev/config', { delayMs: 20000 });
      const { tabId } = await openPage(bench, `${AUTO_ORIGIN}/test/article.html`);
      await sleep(800);
      return tabId;
    }],
  ];
  for (const lang of ['lv', 'en']) {
    for (const [state, prepare] of states) {
      const name = `panel-${state}-${lang}`;
      if (!want(name)) continue;
      await setLanguage(bench, lang);
      // A fresh worker state: no back-off left from the previous case.
      const worker = await bench.worker();
      await worker.evaluate(() => chrome.storage.session.clear());
      await bench.control('/__dev/reset', {});
      await bench.control('/__dev/config', { limits: { resolvePerMinute: 0, cardPerMinute: 0, resolvePerDay: 0, cardPerDay: 0 } });
      const tabId = await prepare();
      const panel = await openPanel(bench, tabId, { height: 760 });
      await sleep(500);
      await shot(panel, name);
      await panel.close();
      await bench.control('/__dev/config', { delayMs: 0 });
    }
  }

  // --- the panel at 200 % text size and at 200 % zoom ---------------------------------
  for (const [name, setup] of [
    ['panel-text-200-lv', { width: 380, height: 1200, prepare: (panel) => panel.evaluate(() => { document.documentElement.style.fontSize = '200%'; }) }],
    ['panel-zoom-200-lv', { width: 190, height: 600, scale: 2 }],
  ]) {
    if (!want(name)) continue;
    await setLanguage(bench, 'lv');
    await bench.control('/__dev/reset', {});
    await bench.control('/__dev/config', { limits: { resolvePerMinute: 0, cardPerMinute: 0, resolvePerDay: 0, cardPerDay: 0 } });
    const { tabId } = await openPage(bench, `${AUTO_ORIGIN}/test/article.html`);
    await waitForScan(bench, tabId);
    const panel = await openPanel(bench, tabId, { width: setup.width, height: setup.height });
    if (setup.scale) await panel.setViewport({ width: setup.width, height: setup.height, deviceScaleFactor: setup.scale });
    if (setup.prepare) await setup.prepare(panel);
    await sleep(400);
    await panel.click('.row-button');
    await sleep(600);
    const overflow = await panel.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    console.log(`${name}: horizontal overflow ${overflow}px`);
    await shot(panel, name, { fullPage: true });
    await panel.close();
  }

  // --- what Chrome lists as the extension's permissions -------------------------------
  if (want('permissions')) {
    await setLanguage(bench, 'en');
    const page = await bench.browser.newPage();
    await page.setViewport({ width: 900, height: 1100 });
    await page.goto(`chrome://extensions/?id=${bench.id}`, { waitUntil: 'load' });
    await sleep(1000);
    const text = await page.evaluate(() => {
      const manager = document.querySelector('extensions-manager');
      const view = manager && manager.shadowRoot.querySelector('extensions-detail-view');
      return view ? view.shadowRoot.textContent.replace(/\s+/g, ' ') : '';
    });
    const permissions = /Permissions(.*?)Site access/.exec(text);
    console.log('chrome://extensions permissions: ' + (permissions ? permissions[1].trim() : text.slice(0, 600)));
    await shot(page, 'permissions-details');
    await page.close();
  }

  // --- after a click: companies named only in the site's header, menus or footer -----------
  for (const [file, label] of [['footer.html', 'site-only'], ['footer-mixed.html', 'site-mixed']]) {
    for (const scheme of ['light', 'dark']) {
      for (const lang of ['lv', 'en']) {
        const name = `panel-${label}-${lang}-${scheme}`;
        if (!want(name)) continue;
        await setLanguage(bench, lang);
        await bench.control('/__dev/reset', {});
        await bench.control('/__dev/config', { limits: { resolvePerMinute: 0, cardPerMinute: 0, resolvePerDay: 0, cardPerDay: 0 } });
        const { page, tabId } = await openPage(bench, `${OTHER_ORIGIN}/test/${file}`, { scheme });
        await bench.extension.triggerAction(page);
        await waitForScan(bench, tabId);
        const panel = await openPanel(bench, tabId, { scheme, height: 900 });
        await panel.waitForSelector('#group-site');
        await sleep(400);
        await shot(panel, name, { fullPage: true });
        await panel.close();
        await page.close();
      }
    }
  }

  // --- the search result in the panel ----------------------------------------------------
  for (const lang of ['lv', 'en']) {
    const name = `panel-search-${lang}`;
    if (!want(name)) continue;
    await setLanguage(bench, lang);
    await bench.control('/__dev/reset', {});
    const { tabId } = await openPage(bench, `${OTHER_ORIGIN}/test/empty.html`);
    const panel = await openPanel(bench, tabId, { height: 900 });
    await sleep(300);
    await panel.type('#q', 'sia rimi latvia');
    await panel.keyboard.press('Enter');
    await sleep(900);
    await shot(panel, name, { fullPage: true });
    await panel.close();
  }
} finally {
  await bench.close();
}
