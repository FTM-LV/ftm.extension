#!/usr/bin/env node
// The Chrome Web Store graphics, made from scratch: five screenshots in
// English and Latvian (1280×800), the small promo tile (440×280) and the
// 128-pixel icon, into store/. See store/README.md.
//
//   npm run store:assets                          everything (4 requests to the staging API)
//   node test-browser/store-assets.js --preview   the same scenes with the dev build, into
//                                                 .local/store-preview/; nothing is sent to staging
//
// Where the data comes from. The store images show real data only:
// - Scenes 1, 2, 3 and 5 (signed out) run the staging build against the real
//   staging API, as `npm run check:staging` does: only staging-api.ftm.lv is
//   reachable, every request is counted, and the run stops at STOP_AT.
//   Every company on the demo page must be answered `exact` and registered,
//   and the cards shown must have figures without a data-quality note.
// - Scene 4 (signed in) cannot use a real account, so it runs the dev build
//   with the dev server's example account (free@example.com, plan Free). The
//   dev server is given the staging answers of this same run, so the card
//   shown is FTM's real answer, not a generated one. No list of changes is
//   shown (the dev server's are generated).
// - The demo page (test-browser/fixtures/store-demo-*.html) is generic; its
//   text says nothing about the companies beyond their registered names,
//   legal forms and one registration number. No people are named.
// Nothing is written to store/ unless every check passes.
//
// The side panel cannot be in a page screenshot (it is Chrome's own UI), so
// scenes 2, 4 and 5 put the panel's page, opened as a tab at a real side panel
// width, beside the page at the width it keeps while the panel is open, with a
// plain dividing line; no browser frame is drawn. Scene 3 is the browser at
// 125 % (a 1024×640 viewport at device scale 1.25: 1280×800 pixels, not
// scaled afterwards).
//
// --preview uses the dev build and the dev server with the staging answers
// saved by the last full run (.local/store/staging-answers.json; without it,
// the dev server's generated figures), for trying layouts without spending
// staging requests. It never writes to store/.

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { chromePath } from '../tools/chrome-path.js';
import { startBench, openPage, openPanel, waitForScan, underlinePoint, cardContent, sleep } from './harness.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PREVIEW = process.argv.includes('--preview');
const OUT = PREVIEW ? path.join(ROOT, '.local/store-preview') : path.join(ROOT, 'store');
const WORK = path.join(ROOT, '.local/store/work');
const PARTS = path.join(ROOT, '.local/store/parts');
const SAVED = path.join(ROOT, '.local/store/staging-answers.json');
const FIXTURES = path.join(ROOT, 'test-browser/fixtures');
const API = 'https://staging-api.ftm.lv';
const STOP_AT = 12;
const LANGS = ['en', 'lv'];

const WIDTH = 1280;
const HEIGHT = 800;
const PANEL_WIDTH = 380;
const DIVIDER = 1;
const PAGE_WIDTH = WIDTH - PANEL_WIDTH - DIVIDER;
const SCREENSHOTS = ['1-card.png', '2-panel.png', '3-figures.png', '4-monitor.png', '5-privacy.png'];

// The companies of the demo page, as the page writes them (the quotation marks follow the language).
const COMPANIES = {
  latvenergo: { regcode: '40003032949', form: 'AS', name: 'Latvenergo' },
  rimi: { regcode: '40003053029', form: 'SIA', name: 'Rimi Latvia' },
  gaze: { regcode: '40003000642', form: 'AS', name: 'Latvijas Gāze' },
  swedbank: { regcode: '40003074764', form: 'AS', name: 'Swedbank', after: true },
  lmt: { regcode: '50003050931', form: 'SIA', name: 'Latvijas Mobilais Telefons', after: true },
};
// Whose card each scene shows. (AS "Latvijas Gāze" is not one of them: FTM
// shows its 2025 report with a rounding-unit note, which has no place in an
// advertisement.)
const HERO = 'latvenergo';
const CLOSE_UP = 'rimi';
const SIGNED_IN = 'lmt';
// The dev server's example account; it already monitors Latvenergo and Swedbank.
const ACCOUNT = { email: 'free@example.com', workspace: 'ws-free', name: { en: 'Personal workspace', lv: 'Personīgā darbvieta' } };

const T = {
  en: { monitor: 'Monitor', monitored: /✓\s*Monitored/, loading: /Loading/ },
  lv: { monitor: 'Monitorēt', monitored: /✓\s*Monitorēts/, loading: /Ielādē/ },
};

/** The text of a company on the page, as underlined. */
function written(key, lang) {
  const c = COMPANIES[key];
  const quoted = lang === 'lv' ? `„${c.name}”` : `“${c.name}”`;
  return c.after ? `${quoted} ${c.form}` : `${c.form} ${quoted}`;
}

// --- the demo page's server (plain HTTP: the page then has no host to offer "Always run on") ---

function demoServer() {
  const files = { '/store-demo-en.html': 'text/html; charset=utf-8', '/store-demo-lv.html': 'text/html; charset=utf-8', '/store-demo.css': 'text/css; charset=utf-8' };
  return http.createServer((req, res) => {
    const name = new URL(req.url, 'http://local').pathname;
    if (!files[name]) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': files[name], 'Cache-Control': 'no-store' });
    res.end(fs.readFileSync(path.join(FIXTURES, name.slice(1))));
  });
}

// --- the staging API's requests, counted and kept ------------------------------------------

const calls = [];

async function watchWorker(target) {
  const cdp = await target.createCDPSession();
  await cdp.send('Network.enable');
  cdp.on('Network.requestWillBeSent', (e) => {
    if (!e.request.url.startsWith(API)) return;
    calls.push({ id: e.requestId, method: e.request.method, url: e.request.url.slice(API.length), request: e.request.postData ? JSON.parse(e.request.postData) : null });
  });
  cdp.on('Network.responseReceived', (e) => {
    const call = calls.find((c) => c.id === e.requestId);
    if (call) call.status = e.response.status;
  });
  cdp.on('Network.loadingFinished', async (e) => {
    const call = calls.find((c) => c.id === e.requestId);
    if (!call) return;
    try {
      call.response = JSON.parse((await cdp.send('Network.getResponseBody', { requestId: e.requestId })).body);
    } catch (error) {
      call.response = { unreadable: String(error.message || error) };
    }
  });
}

function budget(step) {
  if (!PREVIEW) console.log(`  ${step}: ${calls.length} staging API requests so far`);
  if (calls.length >= STOP_AT) throw new Error(`stopped: ${calls.length} requests to the staging API`);
}

// --- the page ------------------------------------------------------------------------------

async function setLanguage(bench, lang) {
  const worker = await bench.worker();
  await worker.evaluate(async (l) => {
    const current = (await chrome.storage.local.get('settings')).settings || {};
    await chrome.storage.local.set({ settings: { ...current, lang: l } });
  }, lang);
  await sleep(250);
}

/** The index of the article paragraph (after the date line) that holds the underline `text`. */
function paragraphOf(page, text) {
  return page.evaluate((wanted) => {
    const range = [...(CSS.highlights.get('ftm-company') || []), ...(CSS.highlights.get('ftm-monitored') || [])].find((r) => r.toString() === wanted);
    const paragraphs = [...document.querySelectorAll('.article > p:not([class])')];
    return paragraphs.findIndex((p) => p.contains(range.startContainer));
  }, text);
}

/**
 * Scroll so that an article paragraph (-1: the top of the page; a list: the
 * first of them that works) starts just below the page's sticky header,
 * moved by a few pixels if needed so that neither the header's edge nor the
 * bottom of the view cuts a line of text or comes within 4 px (else 2 px) of one.
 */
async function scrollToParagraph(page, which) {
  await page.mouse.move(2, 2);
  await sleep(350);
  const done = await page.evaluate((indexes) => {
    if (indexes[0] < 0) {
      window.scrollTo(0, 0);
      return true;
    }
    const header = document.querySelector('.masthead');
    const edge = header.getBoundingClientRect().bottom;
    const paragraphs = document.querySelectorAll('.article > p:not([class])');
    const lines = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent.trim() || header.contains(node)) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const r of range.getClientRects()) if (r.height) lines.push({ top: r.top + window.scrollY, bottom: r.bottom + window.scrollY });
    }
    const shifts = [0, ...Array.from({ length: 12 }, (_, i) => [2 * (i + 1), -2 * (i + 1)]).flat()];
    for (const m of [4, 2]) {
      const cuts = (y) => lines.some((l) => l.top - m < y && y < l.bottom + m);
      for (const n of indexes) {
        const base = paragraphs[n].getBoundingClientRect().top + window.scrollY - edge - 18;
        for (const shift of shifts) {
          const top = base + shift;
          if (!cuts(top + edge) && !cuts(top + window.innerHeight)) {
            window.scrollTo(0, top);
            return true;
          }
        }
      }
    }
    window.scrollTo(0, paragraphs[indexes[0]].getBoundingClientRect().top + window.scrollY - edge - 18);
    return false;
  }, [].concat(which));
  if (!done) console.log(`  (paragraph ${which}: a line is cut at an edge)`);
  await sleep(350);
}

// --- the card ------------------------------------------------------------------------------

/** Run `fn` (a function's source) with `this` the card's closed shadow root; null when no card is open. */
async function inCard(page, fn, ...args) {
  const client = await page.createCDPSession();
  try {
    const { root } = await client.send('DOM.getDocument', { depth: -1, pierce: true });
    const find = (node) => (node.nodeName === 'FTM-CARD' ? node : [...(node.children || []), ...(node.shadowRoots || [])].map(find).find(Boolean));
    const host = find(root);
    if (!host || !host.shadowRoots || !host.shadowRoots.length) return null;
    const { object } = await client.send('DOM.resolveNode', { nodeId: host.shadowRoots[0].nodeId });
    const { result } = await client.send('Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration: fn, arguments: args.map((value) => ({ value })), returnByValue: true });
    return result.value;
  } finally {
    await client.detach();
  }
}

/** Point at an underline until its card is open and filled; the whole card must be in view, not scrolling inside. */
async function hover(page, text, lang) {
  await page.bringToFront();
  const point = await underlinePoint(page, text);
  if (!point) throw new Error(`no underline "${text}"`);
  await page.mouse.move(point.x + 30, point.y + 60);
  await page.mouse.move(point.x, point.y, { steps: 4 });
  let card = null;
  for (let i = 0; i < 80; i++) {
    await sleep(100);
    card = await cardContent(page);
    if (card && card.rects.pop && !T[lang].loading.test(card.text)) break;
  }
  if (!card || T[lang].loading.test(card.text)) throw new Error(`the card of "${text}" did not load`);
  await sleep(300);
  card = await cardContent(page);
  const { pop } = card.rects;
  if (pop.top < 0 || pop.bottom > card.viewport.height || pop.left < 0 || pop.right > card.viewport.width) throw new Error(`the card of "${text}" does not fit: ${JSON.stringify(pop)}`);
  const hidden = await inCard(page, 'function () { const p = this.querySelector(".pop"); return p.scrollHeight - p.clientHeight; }');
  if (hidden > 1) throw new Error(`the card of "${text}" scrolls inside (${hidden} px hidden): the line must be higher`);
  return card;
}

/** The middle of a button (or link) in the page's card, by its text. */
function cardButton(page, label) {
  return inCard(page, 'function (l) { const b = [...this.querySelectorAll("button, a")].find((x) => x.textContent.trim() === l); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }', label);
}

/** The scan found exactly the demo page's companies and underlined each of them. */
async function checkScan(bench, tabId, page, lang) {
  const state = await waitForScan(bench, tabId, { timeout: 20000 });
  if (state.status !== 'done' || state.error) throw new Error(`scan ${lang}: ${JSON.stringify(state)}`);
  const underlined = await page.evaluate(() => [...(CSS.highlights.get('ftm-company') || []), ...(CSS.highlights.get('ftm-monitored') || [])].map((r) => r.toString()));
  const wanted = [...Object.keys(COMPANIES).map((k) => written(k, lang)), COMPANIES.latvenergo.regcode];
  const missing = wanted.filter((w) => !underlined.includes(w));
  const extra = underlined.filter((u) => !wanted.includes(u));
  if (missing.length || extra.length) throw new Error(`underlines ${lang}: missing ${JSON.stringify(missing)}, unexpected ${JSON.stringify(extra)}`);
}

// --- the panel -----------------------------------------------------------------------------

/**
 * Scroll the panel to the position in [from, to] nearest `prefer` at which
 * `whole` (selectors) are entirely in view and neither edge of the view cuts
 * through a line of text or comes within `gap` px of one; the gaps are tried
 * in turn, and it throws when none works.
 */
async function scrollPanel(panel, { from, to, prefer }, whole, gaps = [5, 3, 1]) {
  const found = await panel.evaluate((range, selectors, margins) => {
    const lines = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent.trim()) continue;
      const r = document.createRange();
      r.selectNodeContents(node);
      for (const box of r.getClientRects()) if (box.height) lines.push({ top: box.top + window.scrollY, bottom: box.bottom + window.scrollY });
    }
    const boxes = selectors.map((s) => {
      const r = document.querySelector(s).getBoundingClientRect();
      return { top: r.top + window.scrollY, bottom: r.bottom + window.scrollY };
    });
    const max = document.documentElement.scrollHeight - window.innerHeight;
    const lo = Math.max(0, Math.ceil(range.from));
    const hi = Math.min(max, Math.floor(range.to));
    const tops = [];
    for (let y = lo; y <= hi; y++) tops.push(y);
    tops.sort((a, b) => Math.abs(a - range.prefer) - Math.abs(b - range.prefer));
    for (const m of margins) {
      const cuts = (y) => lines.some((l) => l.top - m < y && y < l.bottom + m);
      for (const top of tops) {
        const bottom = top + window.innerHeight;
        if (boxes.every((b) => b.top >= top && b.bottom <= bottom) && !cuts(top) && !cuts(bottom)) {
          window.scrollTo(0, top);
          return { top, gap: m };
        }
      }
    }
    return null;
  }, { from, to, prefer }, whole, gaps);
  if (!found) throw new Error(`no panel position in ${from}..${to} shows ${whole.join(', ')} without cutting a line`);
  await sleep(300);
  return found;
}

// --- images --------------------------------------------------------------------------------

async function shot(page, file, options = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await page.screenshot({ path: file, ...options });
}

/** The page and the panel side by side, each at its own width, one line between them. */
async function compose(browser, pageFile, panelFile, file) {
  const data = (f) => 'data:image/png;base64,' + fs.readFileSync(f).toString('base64');
  const sheet = await browser.newPage();
  await sheet.setViewport({ width: WIDTH, height: HEIGHT, deviceScaleFactor: 1 });
  await sheet.setContent(`<!doctype html><html><body style="margin:0;width:${WIDTH}px;height:${HEIGHT}px;overflow:hidden;background:#fff;position:relative">
    <img src="${data(pageFile)}" width="${PAGE_WIDTH}" height="${HEIGHT}" style="position:absolute;left:0;top:0;display:block">
    <div style="position:absolute;left:${PAGE_WIDTH}px;top:0;width:${DIVIDER}px;height:${HEIGHT}px;background:#c6cad1"></div>
    <img src="${data(panelFile)}" width="${PANEL_WIDTH}" height="${HEIGHT}" style="position:absolute;left:${PAGE_WIDTH + DIVIDER}px;top:0;display:block">
  </body></html>`);
  await sheet.waitForFunction(() => [...document.images].every((i) => i.complete && i.naturalWidth));
  await shot(sheet, file, { clip: { x: 0, y: 0, width: WIDTH, height: HEIGHT } });
  await sheet.close();
}

// --- the answers ---------------------------------------------------------------------------

/** Every company of the demo page answered `exact` (the number `found`), registered, and nothing else matched. */
function checkResolve(resolves) {
  const companies = {};
  const matched = new Set();
  if (!resolves.length) throw new Error('no resolve request was made');
  for (const call of resolves) {
    if (call.status !== 200 || !call.response || !call.response.names) throw new Error(`resolve answered ${call.status}: ${JSON.stringify(call.response)}`);
    Object.assign(companies, call.response.companies);
    (call.request.names || []).forEach((n, i) => {
      const answer = call.response.names[i];
      if (answer.match !== 'exact') throw new Error(`${n.form} "${n.name}" was answered ${answer.match}, not exact`);
      matched.add(answer.regcode);
    });
    for (const code of call.request.codes || []) {
      if (call.response.codes[code] !== 'found') throw new Error(`${code} was answered ${call.response.codes[code]}`);
      matched.add(code);
    }
  }
  const expected = Object.values(COMPANIES).map((c) => c.regcode);
  for (const code of expected) {
    if (!matched.has(code)) throw new Error(`${code} was not answered`);
    if (!companies[code] || companies[code].status !== 'REGISTERED') throw new Error(`${code} is not registered: ${JSON.stringify(companies[code])}`);
  }
  const unexpected = [...matched].filter((c) => !expected.includes(c));
  if (unexpected.length) throw new Error(`the page also matched ${unexpected.join(', ')}`);
  return companies;
}

/** The cards the scenes show: registered, with annual-report figures and no data-quality note; the close-up with every figure. */
function checkCards(cards) {
  for (const key of [HERO, CLOSE_UP, SIGNED_IN]) {
    const card = cards[COMPANIES[key].regcode];
    if (!card) throw new Error(`no staging card for ${key}`);
    const f = card.financials;
    if (card.status !== 'REGISTERED' || !f || f.quality) throw new Error(`the card of ${key} does not suit a store image: ${JSON.stringify(card)}`);
  }
  const { financials: f, taxes } = cards[COMPANIES[CLOSE_UP].regcode];
  const every = [f.revenue, f.net_income, f.total_assets, f.equity, f.employees, ...['net_margin', 'roe', 'equity_ratio', 'current_ratio'].map((k) => f.ratios && f.ratios[k]), taxes && taxes.paid];
  if (every.some((v) => v === undefined || v === null)) throw new Error(`the close-up's card lacks a figure: ${JSON.stringify(f)}`);
}

function savedAnswers() {
  return fs.existsSync(SAVED) ? JSON.parse(fs.readFileSync(SAVED, 'utf8')) : null;
}

// --- scenes --------------------------------------------------------------------------------

const work = (lang, name) => path.join(WORK, 'screenshots', lang, name);

/** Scenes 1, 2, 3 and 5: signed out. The staging build and API (the dev build with --preview). */
async function signedOutScenes(demo) {
  const bench = await startBench(PREVIEW ? {} : { build: 'staging', liveHosts: ['staging-api.ftm.lv'] });
  try {
    if (PREVIEW) {
      const saved = savedAnswers();
      await bench.control('/__dev/config', { limits: { resolvePerMinute: 0, cardPerMinute: 0, resolvePerDay: 0, cardPerDay: 0 }, cards: saved ? saved.cards : {} });
      console.log(saved ? `preview with the staging answers of ${saved.at}` : 'preview with the dev server\'s generated figures (no saved staging answers)');
    } else {
      await watchWorker(bench.workerTarget);
      bench.browser.on('targetcreated', (t) => {
        if (t.type() === 'service_worker' && t.url().startsWith(`chrome-extension://${bench.id}/`)) watchWorker(t).catch(() => {});
      });
    }
    for (const lang of LANGS) {
      console.log(`signed out, ${lang}`);
      await setLanguage(bench, lang);
      const { page, tabId } = await openPage(bench, `${demo}/store-demo-${lang}.html`, { width: WIDTH, height: HEIGHT });
      await bench.extension.triggerAction(page);
      await checkScan(bench, tabId, page, lang);
      budget('scan');

      // 1. The page with a card open.
      await scrollToParagraph(page, -1);
      await hover(page, written(HERO, lang), lang);
      await shot(page, work(lang, SCREENSHOTS[0]));
      budget('scene 1');

      // 3. A card close up: the browser at 125 %, the same 1280×800 pixels.
      await page.mouse.move(2, 2);
      await page.setViewport({ width: WIDTH / 1.25, height: HEIGHT / 1.25, deviceScaleFactor: 1.25 });
      await sleep(400);
      await scrollToParagraph(page, await paragraphOf(page, written(CLOSE_UP, lang)));
      await hover(page, written(CLOSE_UP, lang), lang);
      await shot(page, work(lang, SCREENSHOTS[2]));
      budget('scene 3');

      // The signed-in scene's company: its card is asked here, for the dev server to answer with.
      if (!PREVIEW) {
        await scrollToParagraph(page, await paragraphOf(page, written(SIGNED_IN, lang)));
        await hover(page, written(SIGNED_IN, lang), lang);
        budget('card for scene 4');
      }

      // 2. The page beside the panel, which lists every company.
      await page.mouse.move(2, 2);
      await page.setViewport({ width: PAGE_WIDTH, height: HEIGHT, deviceScaleFactor: 1 });
      await sleep(400);
      await scrollToParagraph(page, -1);
      const pagePart = path.join(PARTS, `page-${lang}.png`);
      await shot(page, pagePart);
      const panel = await openPanel(bench, tabId, { width: PANEL_WIDTH, height: HEIGHT });
      await panel.waitForSelector('.row-button');
      await sleep(500);
      const rows = await panel.$$eval('.group .row-button', (b) => b.length);
      if (rows !== Object.keys(COMPANIES).length) throw new Error(`the panel lists ${rows} companies`);
      // From the top; if the bottom edge cuts a line, a few pixels of the header's top padding go.
      await scrollPanel(panel, { from: 0, to: 12, prefer: 0 }, ['#logo', '#title', '#list'], [2]);
      const listPart = path.join(PARTS, `panel-list-${lang}.png`);
      await shot(panel, listPart);
      await compose(bench.browser, pagePart, listPart, work(lang, SCREENSHOTS[1]));

      // 5. The panel's settings and its privacy line.
      await panel.click('#settings > summary');
      await sleep(300);
      const max = await panel.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);
      await scrollPanel(panel, { from: max - 40, to: max, prefer: max }, ['#settings', '#privacy > p']);
      const settingsPart = path.join(PARTS, `panel-settings-${lang}.png`);
      await shot(panel, settingsPart);
      await panel.close();
      await page.bringToFront();
      await scrollToParagraph(page, [2, 1, 3]);
      const pageLower = path.join(PARTS, `page-lower-${lang}.png`);
      await shot(page, pageLower);
      await compose(bench.browser, pageLower, settingsPart, work(lang, SCREENSHOTS[4]));
      await page.close();
      budget(`${lang} done`);
    }
  } finally {
    await sleep(500);
    await bench.close();
  }
  if (PREVIEW) {
    const saved = savedAnswers();
    try {
      if (saved) checkCards(saved.cards);
    } catch (error) {
      console.log(`  (preview: ${error.message})`);
    }
    return { cards: saved ? saved.cards : {} };
  }
  // Every answer, checked, and saved for --preview.
  const companies = checkResolve(calls.filter((c) => c.url.endsWith('/resolve')));
  const cards = {};
  for (const call of calls.filter((c) => /\/card$/.test(c.url))) {
    if (call.status !== 200) throw new Error(`${call.url} answered ${call.status}`);
    cards[call.response.regcode] = call.response;
  }
  checkCards(cards);
  const saved = { at: new Date().toISOString(), api: API, requests: calls.length, companies, cards };
  fs.mkdirSync(path.dirname(SAVED), { recursive: true });
  fs.writeFileSync(SAVED, JSON.stringify(saved, null, 2));
  return saved;
}

/** Scene 4: signed in. The dev build, the dev server's example account, the card as staging answered it. */
async function signedInScene(demo, answers) {
  const bench = await startBench();
  try {
    for (const lang of LANGS) {
      console.log(`signed in, ${lang}`);
      const worker = await bench.worker();
      await worker.evaluate(async (l) => {
        await chrome.storage.session.clear();
        await chrome.storage.local.clear();
        await chrome.storage.local.set({ settings: { lang: l } });
      }, lang);
      await bench.control('/__dev/reset', {});
      await bench.control('/__dev/config', { limits: { resolvePerMinute: 0, cardPerMinute: 0, resolvePerDay: 0, cardPerDay: 0 }, cards: answers.cards });
      await bench.control('/__dev/account', { email: ACCOUNT.email, workspaceName: ACCOUNT.name[lang] });
      await bench.control('/__dev/oauth', { action: 'auto', account: ACCOUNT.email, workspace: ACCOUNT.workspace });

      const { page, tabId } = await openPage(bench, `${demo}/store-demo-${lang}.html`, { width: PAGE_WIDTH, height: HEIGHT });
      await bench.extension.triggerAction(page);
      await checkScan(bench, tabId, page, lang);
      let panel = await openPanel(bench, tabId, { width: PANEL_WIDTH, height: HEIGHT });
      await panel.waitForSelector('#sign-in');
      await panel.click('#sign-in');
      await panel.waitForSelector('#sign-out', { timeout: 15000 });
      await sleep(700);
      await panel.close();

      // The card: "Monitor" clicked, now monitored. The paragraph before the company's is at the top.
      await page.bringToFront();
      await sleep(400);
      await scrollToParagraph(page, Math.max(0, (await paragraphOf(page, written(SIGNED_IN, lang))) - 1));
      await hover(page, written(SIGNED_IN, lang), lang);
      const button = await cardButton(page, T[lang].monitor);
      if (!button) throw new Error('no Monitor button on the card');
      await page.mouse.move(button.x, button.y, { steps: 3 });
      await page.mouse.click(button.x, button.y);
      let card = null;
      for (let i = 0; i < 50; i++) {
        await sleep(100);
        card = await cardContent(page);
        if (card && T[lang].monitored.test(card.text)) break;
      }
      if (!card || !T[lang].monitored.test(card.text)) throw new Error(`the card did not change to monitored: ${card && card.text}`);
      // The pointer rests on the card, off its buttons.
      await page.mouse.move(button.x + 40, button.y - 70, { steps: 3 });
      await sleep(400);
      card = await cardContent(page);
      if (!card || !T[lang].monitored.test(card.text)) throw new Error(`the card closed: ${card && card.text}`);
      const pagePart = path.join(PARTS, `page-signed-in-${lang}.png`);
      await shot(page, pagePart);

      // The panel: the list with the monitored marks, then the account.
      panel = await openPanel(bench, tabId, { width: PANEL_WIDTH, height: HEIGHT });
      await panel.waitForSelector('#sign-out');
      await sleep(600);
      const shown = await panel.evaluate(() => ({ changes: document.querySelectorAll('#changes .change').length, email: document.querySelector('#account .account-email')?.textContent }));
      if (shown.changes) throw new Error('a list of changes is showing');
      if (shown.email !== ACCOUNT.email) throw new Error(`the panel shows ${shown.email}`);
      // Preferably from the list's heading down; the whole account in view.
      const at = await panel.evaluate(() => {
        const y = (el) => el.getBoundingClientRect().top + window.scrollY;
        return { heading: y(document.getElementById('group-page')) - 12, end: document.getElementById('account').getBoundingClientRect().bottom + window.scrollY + 14 - window.innerHeight };
      });
      await scrollPanel(panel, { from: Math.min(at.heading, at.end) - 20, to: at.end + 80, prefer: at.heading }, ['#account']);
      const panelPart = path.join(PARTS, `panel-signed-in-${lang}.png`);
      await shot(panel, panelPart);
      await panel.close();
      await compose(bench.browser, pagePart, panelPart, work(lang, SCREENSHOTS[3]));
      await page.close();
    }
  } finally {
    await bench.close();
  }
}

// --- the promo tile ------------------------------------------------------------------------

async function promoTile(file) {
  const svg = fs.readFileSync(path.join(ROOT, 'src/icons/ftm.svg'), 'utf8').replace(/<title>.*?<\/title>/, '');
  const browser = await puppeteer.launch({ executablePath: chromePath(), headless: true, args: ['--no-first-run'] });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 440, height: 280, deviceScaleFactor: 1 });
    // Colours and type from src/shared/card-style.js: the panel's surface, text and primary blue,
    // the monospace face for the name, and the dotted line the extension draws under a company.
    await page.setContent(`<!doctype html><html lang="en"><head><meta charset="utf-8"><style>
      html, body { margin: 0; width: 440px; height: 280px; overflow: hidden; }
      body { background: #f5f6fc; color: #24292f; font-family: ui-sans-serif, system-ui, 'Segoe UI', Roboto, 'Noto Sans', Arial, sans-serif; -webkit-font-smoothing: antialiased; }
      .tile { box-sizing: border-box; height: 280px; padding: 52px 44px; display: flex; flex-direction: column; justify-content: space-between; }
      .name { display: flex; align-items: center; gap: 20px; }
      .name svg { width: 72px; height: 72px; display: block; border-radius: 2px; }
      .name span { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', 'Courier New', monospace; font-size: 46px; font-weight: 700; letter-spacing: 0.02em; }
      .line { margin: 0; font-size: 25px; line-height: 1.35; font-weight: 600; }
      .line u { text-decoration: underline dotted #0860ca; text-decoration-thickness: 3px; text-underline-offset: 6px; }
    </style></head><body><div class="tile">
      <div class="name">${svg}<span>FTM</span></div>
      <p class="line"><u>Latvian companies</u>, recognised on any page</p>
    </div></body></html>`);
    await page.evaluate(() => document.fonts.ready);
    await shot(page, file, { clip: { x: 0, y: 0, width: 440, height: 280 } });
  } finally {
    await browser.close();
  }
}

// --- the files, measured -------------------------------------------------------------------

/** Width, height, bit depth and colour type from a PNG's IHDR. */
function pngInfo(file) {
  const b = fs.readFileSync(file);
  if (b.readUInt32BE(0) !== 0x89504e47 || b.toString('ascii', 12, 16) !== 'IHDR') throw new Error(`${file} is not a PNG`);
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20), depth: b[24], colourType: b[25], bytes: b.length };
}

function check(file, width, height, { alpha = false } = {}) {
  const info = pngInfo(file);
  const type = { 2: 'RGB', 6: 'RGBA' }[info.colourType] || `colour type ${info.colourType}`;
  if (info.width !== width || info.height !== height) throw new Error(`${file} is ${info.width}×${info.height}, not ${width}×${height}`);
  if (!alpha && (info.colourType !== 2 || info.depth !== 8)) throw new Error(`${file} must be 24-bit RGB without alpha (it is ${info.depth}-bit ${type})`);
  return `${info.width}×${info.height}, ${info.depth}-bit ${type} (colour type ${info.colourType}), ${Math.round(info.bytes / 1024)} KB`;
}

// --- run ---------------------------------------------------------------------------------------

const server = demoServer();
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const demo = `http://127.0.0.1:${server.address().port}`;
fs.rmSync(WORK, { recursive: true, force: true });
fs.rmSync(PARTS, { recursive: true, force: true });
try {
  const answers = await signedOutScenes(demo);
  await signedInScene(demo, answers);
  await promoTile(path.join(WORK, 'promo-small-440x280.png'));
  fs.copyFileSync(path.join(ROOT, 'src/icons/icon-128.png'), path.join(WORK, 'icon-128.png'));
} finally {
  server.close();
}

const files = [
  ...LANGS.flatMap((lang) => SCREENSHOTS.map((name) => [path.join('screenshots', lang, name), WIDTH, HEIGHT, {}])),
  ['promo-small-440x280.png', 440, 280, {}],
  ['icon-128.png', 128, 128, { alpha: true }],
];
const report = files.map(([name, w, h, options]) => `  ${path.relative(ROOT, path.join(OUT, name))}: ${check(path.join(WORK, name), w, h, options)}`);
for (const [name] of files) {
  fs.mkdirSync(path.dirname(path.join(OUT, name)), { recursive: true });
  fs.copyFileSync(path.join(WORK, name), path.join(OUT, name));
}
console.log(PREVIEW ? 'preview, nothing sent to staging:' : `${calls.length} requests to the staging API; the files:`);
console.log(report.join('\n'));
