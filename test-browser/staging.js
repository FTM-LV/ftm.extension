#!/usr/bin/env node
// The staging build against the REAL staging API (https://staging-api.ftm.lv),
// on the fixture pages and one saved db.lv article, for screenshots and for
// comparing the real answers with the dev server's.
//
//   npm run check:staging
//
// Only the staging API is reachable; every other host is not (the pages come
// from the local fixture server). Every API request is counted from the
// service worker; the run stops before 50 (the API allows 30 resolve and 60
// card requests a minute per address). Answers are cached in the browser's
// session, so a company's card is asked once however often it is shown.
//
// Output in .local/screens/staging/: screenshots, responses.json (every
// request and answer) and compare.txt (the real answers next to the dev
// server's for the same requests).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startBench, openPage, openPanel, waitForScan, underlinePoint, cardContent, sleep, AUTO_ORIGIN } from './harness.js';
import { loadRegister } from '../tools/measure/register.js';
import { createDevServer } from '../tools/dev-server.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, '.local/screens/staging');
const API = 'https://staging-api.ftm.lv';
const STOP_AT = 50;
fs.mkdirSync(OUT, { recursive: true });

const calls = [];
class Budget extends Error {}

/** Count and record every request the service worker makes to the API (a restarted worker is followed). */
async function watchWorker(target) {
  const cdp = await target.createCDPSession();
  await cdp.send('Network.enable');
  cdp.on('Network.requestWillBeSent', (e) => {
    if (!e.request.url.startsWith(API)) return;
    calls.push({ id: e.requestId, method: e.request.method, url: e.request.url.slice(API.length), request: e.request.postData ? JSON.parse(e.request.postData) : null });
  });
  cdp.on('Network.responseReceived', (e) => {
    const call = calls.find((c) => c.id === e.requestId);
    if (call) Object.assign(call, { status: e.response.status, cacheControl: e.response.headers['cache-control'] || e.response.headers['Cache-Control'] });
  });
  cdp.on('Network.loadingFinished', async (e) => {
    const call = calls.find((c) => c.id === e.requestId);
    if (!call) return;
    try {
      const { body } = await cdp.send('Network.getResponseBody', { requestId: e.requestId });
      call.response = JSON.parse(body);
    } catch (error) {
      call.response = { unreadable: String(error.message || error) };
    }
  });
}

function guard(step) {
  console.log(`${step}: ${calls.length} API requests so far`);
  if (calls.length >= STOP_AT) throw new Budget(`stopped at ${calls.length} requests`);
}

async function setLanguage(bench, lang) {
  const worker = await bench.worker();
  await worker.evaluate((l) => chrome.storage.local.set({ settings: { lang: l } }), lang);
  await sleep(250);
}

async function hover(page, text) {
  await page.bringToFront();
  await page.mouse.move(2, 2);
  await sleep(400);
  const point = await underlinePoint(page, text);
  if (!point) throw new Error(`no underline "${text}"`);
  await page.mouse.move(point.x + 30, point.y + 60);
  await page.mouse.move(point.x, point.y, { steps: 4 });
  for (let i = 0; i < 60; i++) {
    await sleep(100);
    const card = await cardContent(page);
    if (card && !/Ielādē|Loading/.test(card.text)) return card;
  }
  return cardContent(page);
}

async function shot(page, name, options = {}) {
  const file = path.join(OUT, `${name}.png`);
  await page.screenshot({ path: file, ...options });
  console.log('  ' + path.relative(ROOT, file));
}

async function scrollTo(page, text, offset) {
  const point = await underlinePoint(page, text);
  await page.evaluate((y, o) => window.scrollBy(0, y - o), point.y, offset);
  await sleep(250);
}

const bench = await startBench({ build: 'staging', liveHosts: ['staging-api.ftm.lv'] });
await watchWorker(bench.workerTarget);
bench.browser.on('targetcreated', (t) => {
  if (t.type() === 'service_worker' && t.url().startsWith(`chrome-extension://${bench.id}/`)) watchWorker(t).catch(() => {});
});

const cards = {};
try {
  // 1. The fixture article: Latvenergo (full figures), a removed name, an ambiguous name.
  for (const scheme of ['light', 'dark']) {
    for (const lang of ['lv', 'en']) {
      await setLanguage(bench, lang);
      const { page, tabId } = await openPage(bench, `${AUTO_ORIGIN}/test/article.html`, { width: 1280, height: 800, scheme });
      const state = await waitForScan(bench, tabId, { timeout: 20000 });
      guard(`article ${lang} ${scheme} (${state.status}${state.error ? ' ' + state.error.kind : ''}, ${state.count} companies)`);
      await page.evaluate(() => window.scrollTo(0, 0));
      await scrollTo(page, 'AS "Latvenergo"', 170);
      const card = await hover(page, 'AS "Latvenergo"');
      cards.latvenergo = card && card.text;
      await shot(page, `card-latvenergo-${lang}-${scheme}`);
      guard('card Latvenergo');
      const panel = await openPanel(bench, tabId, { scheme, height: 1500 });
      await panel.waitForSelector('.group, .state', { timeout: 10000 });
      await sleep(300);
      await shot(panel, `panel-${lang}-${scheme}`, { fullPage: true });
      // The removed company opened in the panel; the ambiguous name is the row below it.
      const removed = await panel.$('.group:nth-of-type(3) .row-button');
      if (removed) {
        await removed.click();
        await sleep(2500);
        await panel.evaluate(() => document.querySelector('.row-button[aria-expanded="true"]').scrollIntoView({ block: 'start' }));
        await shot(panel, `panel-removed-and-ambiguous-${lang}-${scheme}`, { fullPage: true });
        guard('removed card');
      }
      await panel.close();
      await page.close();
    }
  }

  // 2. A real article (saved db.lv page with its own stylesheet).
  for (const [lang, scheme] of [['lv', 'light'], ['en', 'dark']]) {
    await setLanguage(bench, lang);
    const { page, tabId } = await openPage(bench, `${AUTO_ORIGIN}/saved/fetched/db/9b771ae5cae4.html`, { width: 1280, height: 800, scheme });
    await waitForScan(bench, tabId, { timeout: 20000 });
    guard(`saved db.lv article ${lang}`);
    await scrollTo(page, 'AS "Dobeles dzirnavnieks"', 150);
    await hover(page, 'AS "Dobeles dzirnavnieks"');
    await shot(page, `card-real-article-${lang}-${scheme}`);
    guard('card Dobeles dzirnavnieks');
    await page.close();
  }

  // 3. The other card cases of the fixture page, as the real data has them.
  await setLanguage(bench, 'lv');
  const { page, tabId } = await openPage(bench, `${AUTO_ORIGIN}/test/cards.html`, { width: 1000, height: 760 });
  await waitForScan(bench, tabId, { timeout: 20000 });
  guard('card cases page');
  for (const [id, text] of [['lux', 'SIA "Lux Express Latvia"'], ['citadele', 'AS "Citadele banka"'], ['swedbank', '"Swedbank" AS'], ['maxima', '"MAXIMA Latvija" SIA'], ['bite', 'SIA "BITE Latvija"'], ['dienas-bizness', '"Dienas bizness" SIA'], ['removed-by-number', '40003989325'], ['long-name', 'SIA "LATVIJAS INŽENIERU ASOCIĀCIJA INŽENIERPĒTNIECISKAIS UN TEHNISKAIS CENTRS"']]) {
    await page.mouse.move(2, 2);
    await page.evaluate((t) => {
      const range = [...CSS.highlights.get('ftm-company')].find((r) => r.toString() === t);
      window.scrollTo(0, range.getBoundingClientRect().top + window.scrollY - 60);
    }, text);
    await sleep(200);
    const card = await hover(page, text);
    cards[id] = card && card.text;
    await shot(page, `card-${id}-lv`);
    guard(`card ${id}`);
  }
  await page.close();
} catch (error) {
  if (!(error instanceof Budget)) throw error;
  console.log(String(error.message));
} finally {
  await sleep(500);
  fs.writeFileSync(path.join(OUT, 'responses.json'), JSON.stringify(calls, null, 2));
  await bench.close();
}

// 4. The same requests answered by the dev server, side by side.
const register = loadRegister(path.join(ROOT, '.local'));
const dev = createDevServer({ register });
const address = await dev.listen(0, '127.0.0.1');
const lines = [`Staging check ${new Date().toISOString()}: ${calls.length} requests to ${API}`, ''];
const shape = (value, prefix = '') => {
  const out = [];
  if (value === null) return [`${prefix}: null`];
  if (Array.isArray(value)) return [`${prefix}: array(${value.length})`, ...value.slice(0, 1).flatMap((v) => shape(v, prefix + '[0]'))];
  if (typeof value === 'object') {
    for (const key of Object.keys(value).sort()) out.push(...shape(value[key], prefix ? `${prefix}.${key}` : key));
    return out;
  }
  const type = typeof value === 'number' ? (Number.isInteger(value) ? 'integer' : 'number') : typeof value;
  return [`${prefix}: ${type}${typeof value === 'string' ? `(${value.length})` : ''}`];
};
for (const call of calls) {
  lines.push(`== ${call.method} ${call.url} → ${call.status} (${call.cacheControl || '-'})`);
  let devBody = null;
  try {
    const res = await fetch(`http://127.0.0.1:${address.port}${call.url}`, { method: call.method, headers: { 'Content-Type': 'application/json' }, body: call.request ? JSON.stringify(call.request) : undefined });
    devBody = await res.json();
  } catch (error) {
    devBody = { error: String(error) };
  }
  if (call.url.endsWith('/resolve')) {
    const real = call.response || {};
    lines.push(`  codes   real ${JSON.stringify(real.codes)}`);
    lines.push(`          dev  ${JSON.stringify(devBody.codes)}`);
    lines.push(`  names   real ${JSON.stringify(real.names)}`);
    lines.push(`          dev  ${JSON.stringify(devBody.names)}`);
    const one = Object.values(real.companies || {})[0];
    const devOne = Object.values(devBody.companies || {})[0];
    lines.push(`  a company, real: ${shape(one).join('; ')}`);
    lines.push(`  a company, dev:  ${shape(devOne).join('; ')}`);
  } else {
    const realShape = new Set(shape(call.response));
    const devShape = new Set(shape(devBody));
    const onlyReal = [...realShape].filter((x) => !devShape.has(x));
    const onlyDev = [...devShape].filter((x) => !realShape.has(x));
    lines.push(`  real: ${JSON.stringify(call.response)}`);
    lines.push(`  differs from the dev server's shape: real-only [${onlyReal.join('; ')}] dev-only [${onlyDev.join('; ')}]`);
  }
  lines.push('');
}
await dev.close();
fs.writeFileSync(path.join(OUT, 'compare.txt'), lines.join('\n'));
console.log(`${calls.length} API requests; ${path.relative(ROOT, path.join(OUT, 'compare.txt'))}`);
