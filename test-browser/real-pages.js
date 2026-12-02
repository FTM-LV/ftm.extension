#!/usr/bin/env node
// The extension (dev build, dev API) on real pages, for a person to review:
// what was underlined, how long reading the page took, whether the card sits
// well on a real layout.
//
//   node test-browser/real-pages.js            saved pages from .local/ (offline)
//   node test-browser/real-pages.js --live     up to 30 live pages on db.lv,
//                                              vestnesis.lv and delfi.lv/bizness
//
// Saved pages are served as https://db.lv/saved/<path under .local>, so the
// automatic mode runs on them; their stylesheets come from .local/assets when
// a live run has kept a copy (the browser reaches no other host offline).
// Live pages load normally; the extension's requests still go only to the
// local dev API, so no page's companies reach FTM.
//
// Output: .local/real-pages/<saved|live>.json, a summary on stdout, and
// screenshots of a hovered card in .local/real-pages/.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startBench, pageState, tabIdOf, underlinedTexts, underlinePoint, cardContent, sleep, AUTO_ORIGIN } from './harness.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOCAL = path.join(ROOT, '.local');
const OUT = path.join(LOCAL, 'real-pages');
fs.mkdirSync(OUT, { recursive: true });
const live = process.argv.includes('--live');
const perSiteArg = process.argv.indexOf('--per-site');
const perSite = perSiteArg >= 0 ? Number(process.argv[perSiteArg + 1]) : 10;
const onlyArg = process.argv.indexOf('--only');
const only = onlyArg >= 0 ? process.argv[onlyArg + 1].split(',') : null;

function readIndex(file, base) {
  if (!fs.existsSync(file)) return [];
  return JSON.parse(fs.readFileSync(file, 'utf8')).map((e) => ({ ...e, path: path.join(base, e.file) }));
}

function savedSample() {
  const fetched = readIndex(path.join(LOCAL, 'fetched/index.json'), path.join(LOCAL, 'fetched'));
  const corpus = readIndex(path.join(LOCAL, 'corpus/index.json'), LOCAL);
  const sites = readIndex(path.join(LOCAL, 'sites/index.json'), LOCAL);
  const take = (list, site, kinds, n) => list.filter((e) => e.site === site && (!kinds || kinds.includes(e.kind)) && fs.existsSync(e.path) && fs.statSync(e.path).size > 5000).slice(0, n);
  return [
    ...take(fetched, 'db', ['article'], 6),
    ...take(fetched, 'db', ['listing'], 2),
    ...take(fetched, 'vestnesis', ['article'], 6),
    ...take(fetched, 'vestnesis', ['listing'], 2),
    ...take(fetched, 'delfi', ['article'], 5),
    ...take(fetched, 'nra', ['article'], 3),
    ...take(fetched, 'urgov', ['article'], 2),
    ...take(corpus, 'lsm', null, 2),
    ...take(corpus, 'tvnet', null, 2),
    ...take(corpus, 'apollo', null, 2),
    ...['lursoft.lv', 'rimi.lv', 'seb.lv', 'citadele.lv', 'lmt.lv', 'cv.lv', 'sadalestikls.lv', 'depo.lv', 'maxima.lv', 'if.lv'].flatMap((site) => take(sites, site, null, 1)),
  ].map((e) => ({ label: `${e.site} ${e.kind || ''}`.trim(), url: `${AUTO_ORIGIN}/saved/${path.relative(LOCAL, e.path)}`, source: e.url || e.final_url }));
}

function liveSample() {
  const fetched = readIndex(path.join(LOCAL, 'fetched/index.json'), path.join(LOCAL, 'fetched'));
  const pick = (site, n) => fetched.filter((e) => e.site === site && e.kind === 'article').slice(0, n).map((e) => ({ label: `${site} live`, url: e.final_url || e.url }));
  return [...pick('db', perSite), ...pick('vestnesis', perSite), ...pick('delfi', perSite)].slice(0, 30);
}

// Keep a copy of the stylesheets and fonts of db.lv and vestnesis.lv, so that saved pages render offline.
function keepAssets(page) {
  page.on('response', async (response) => {
    try {
      const url = new URL(response.url());
      if (!['db.lv', 'www.vestnesis.lv'].includes(url.hostname)) return;
      const type = response.request().resourceType();
      if (!['stylesheet', 'font'].includes(type) || !response.ok()) return;
      const file = path.join(LOCAL, 'assets', url.hostname, url.pathname);
      if (fs.existsSync(file)) return;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, await response.buffer());
    } catch {
      // A response without a body (a redirect): nothing to keep.
    }
  });
}

const pages = (live ? liveSample() : savedSample()).filter((p) => !only || only.some((o) => p.label.startsWith(o)));

// Where the three sites' publishers are named, to see which part of the page holds them.
const PUBLISHERS = ['Dienas bizness', 'DELFI', 'Latvijas Vēstnesis', 'LATVIJAS VĒSTNESIS'];
function publisherPlaces(names) {
  const out = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const hit = names.find((name) => n.data.includes(name));
    if (!hit) continue;
    const chain = [];
    for (let el = n.parentElement; el && el !== document.body; el = el.parentElement) {
      const role = el.getAttribute('role');
      if (/^(header|footer|nav|main|article|section|aside)$/.test(el.localName) || role) chain.unshift(el.localName + (role ? `[role=${role}]` : ''));
    }
    out.push(`${hit}: ${chain.join(' > ') || '(no landmark)'} | ${n.data.trim().slice(0, 70)}`);
  }
  return out;
}
const bench = await startBench(live ? { network: true } : {});
const results = [];
try {
  await bench.control('/__dev/config', { limits: { resolvePerMinute: 0, cardPerMinute: 0, resolvePerDay: 0, cardPerDay: 0 } });
  const worker = await bench.worker();
  await worker.evaluate(() => chrome.storage.local.set({ settings: { lang: 'lv' } }));
  let shots = 0;
  for (const [i, item] of pages.entries()) {
    const page = await bench.browser.newPage();
    await page.setViewport({ width: 1366, height: 900 });
    await page.evaluateOnNewDocument(() => {
      window.__long = [];
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) window.__long.push(Math.round(e.duration));
      }).observe({ type: 'longtask', buffered: true });
    });
    const errors = [];
    page.on('console', (m) => {
      if (m.type() === 'error' && /chrome-extension:/.test(m.location()?.url || '')) errors.push(m.text());
    });
    if (live) keepAssets(page);
    const record = { label: item.label, url: item.url, source: item.source };
    try {
      await page.goto(item.url, { waitUntil: 'domcontentloaded', timeout: 45000 });
      await sleep(live ? 4000 : 500);
      const tabId = await tabIdOf(bench, page);
      let state = null;
      for (let t = 0; t < 150; t++) {
        state = await pageState(bench, tabId);
        if (state && (state.status === 'done' || state.status === 'error')) break;
        await sleep(200);
      }
      const underlined = await underlinedTexts(page);
      const long = await page.evaluate(() => window.__long);
      Object.assign(record, {
        status: state && state.status,
        error: state && state.error,
        perf: state && state.perf,
        count: state && state.count,
        groups: state && state.groups && Object.fromEntries(Object.entries(state.groups).map(([k, v]) => [k, v.map((g) => (g.company ? g.company.name : `${g.form} ${g.name} (${g.count})`))])),
        underlined,
        longTasks: long,
        errors,
        scope: state && state.scope,
        publishers: await page.evaluate(publisherPlaces, PUBLISHERS),
      });
      // A card on the first few pages with underlines, to look at.
      if (underlined.length && shots < (live ? 12 : 8)) {
        const point = await underlinePoint(page, underlined[0]);
        if (point) {
          await page.evaluate((y) => window.scrollBy(0, y - 260), point.y);
          await sleep(300);
          const again = await underlinePoint(page, underlined[0]);
          if (again && again.y > 0 && again.y < 900) {
            await page.mouse.move(again.x, again.y, { steps: 3 });
            await sleep(1300);
            const card = await cardContent(page);
            record.card = card ? card.text.slice(0, 120) : null;
            const file = path.join(OUT, `${live ? 'live' : 'saved'}-${String(i).padStart(2, '0')}.png`);
            await page.screenshot({ path: file });
            record.screenshot = path.relative(ROOT, file);
            shots++;
          }
        }
      }
    } catch (error) {
      record.failure = String(error.message || error).slice(0, 200);
    }
    results.push(record);
    const p = record.perf || {};
    const publisherFound = JSON.stringify(record.groups || {}).match(/Dienas bizness|DELFI|Latvijas Vēstnesis/gi);
    console.log(`${String(i + 1).padStart(2)} ${record.label.padEnd(18)} scope ${record.scope || '-'} publisher listed: ${publisherFound ? [...new Set(publisherFound)].join(',') : 'no'} |`);
    console.log(`${String(i + 1).padStart(2)} ${record.label.padEnd(18)} ${String(record.count ?? '-').padStart(3)} cos ${String(record.underlined?.length ?? '-').padStart(3)} ul  ${String(p.chars ?? '-').padStart(7)} ch  text ${p.textMs ?? '-'} ms (max slice ${p.longestSliceMs ?? '-'})  detect ${p.detectMs ?? '-'} ms  long ${JSON.stringify(record.longTasks || [])}${record.errors?.length ? '  ERRORS ' + record.errors.length : ''}${record.failure ? '  FAILED ' + record.failure : ''}`);
    await page.close();
  }
} finally {
  fs.writeFileSync(path.join(OUT, `${live ? 'live' : 'saved'}.json`), JSON.stringify(results, null, 2));
  await bench.close();
}
