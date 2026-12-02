#!/usr/bin/env node
// How sites mark their footer, and what a class/id rule for footers would do
// (docs/detection.md 4.5). For every saved page (.local/corpus, .local/sites,
// .local/fetched) it loads the page in the test browser, reads the whole page
// the way a click does (src/page/text.js with markFrame), finds and resolves
// the companies (the dev server's register), and records for each company
// mention whether it stands in a banner, navigation or footer landmark, in an
// element whose class or id names it a footer, or in the content. The page is
// read with the landmark rule only (src/page/text.js marks class/id footers
// too since this measurement; here they are measured on their own).
//
//   node tools/measure/footers.js [--limit N] [--out .local/measure/footers.json]
//
// Prints the counts and every company a class/id rule would move out of the
// page's content, with the words around it, for labelling by hand.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundle } from '../build.js';
import { detect } from '../../src/detect.js';
import { arrange, emptyAnswers, mergeResolve } from '../../src/shared/present.js';
import { inFrame } from '../../src/page/text.js';
import { fitRequest } from '../../src/background/api.js';
import { loadIndex, snippetAround } from './scan.js';
import { startBench, OTHER_ORIGIN, API_PORT } from '../../test-browser/harness.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const LOCAL = path.join(ROOT, '.local');
const args = process.argv.slice(2);
const opt = (flag, fallback) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : fallback);
const limit = Number(opt('--limit', 0));
const outFile = path.resolve(opt('--out', path.join(LOCAL, 'measure/footers.json')));

// The rules measured. Whole-token match on a class name or the id, case-insensitive.
const RULES = {
  strict: ['footer', 'site-footer', 'copyright', 'kajene'],
  wide: ['footer', 'site-footer', 'page-footer', 'main-footer', 'global-footer', 'footer-wrapper', 'copyright', 'copyrights', 'kajene', 'kajene-wrapper'],
};

const sets = {
  news: path.join(LOCAL, 'corpus/index.json'),
  sites: path.join(LOCAL, 'sites/index.json'),
  fetched: path.join(LOCAL, 'fetched/index.json'),
};
let pages = [];
for (const [name, file] of Object.entries(sets)) if (fs.existsSync(file)) pages.push(...loadIndex(file, name));
pages = pages.filter((p) => p.kind !== 'other' && fs.statSync(p.file).size > 3000);
if (limit) pages = pages.slice(0, limit);

const textModule = bundle(path.join(ROOT, 'src/page/text.js'), { expose: true });

/** Runs in the page: the whole text with the frame marked, and the class/id footer runs per rule. */
async function inPage(moduleSource, rules) {
  const mod = (0, eval)(moduleSource);
  const styleOf = (el) => getComputedStyle(el);
  const built = await mod.buildText(document.body, { styleOf, markFrame: true, namedFooters: false, budgetMs: 1000 });
  const SECTIONING = 'article, aside, main, nav, section, [role="article"], [role="complementary"], [role="main"], [role="navigation"], [role="region"]';
  const tokens = (el) => [...(el.classList || [])].map((c) => c.toLowerCase()).concat(el.id ? [el.id.toLowerCase()] : []);
  const visible = (el) => (typeof el.checkVisibility === 'function' ? el.checkVisibility() : el.getClientRects().length > 0);
  const isFooterLandmark = (el) => {
    const role = (el.getAttribute('role') || '').trim().toLowerCase().split(/\s+/)[0];
    if (role) return role === 'contentinfo';
    return el.localName === 'footer' && !el.parentElement?.closest(SECTIONING);
  };
  const footerLandmarks = [...document.querySelectorAll('footer, [role="contentinfo"]')].filter((el) => isFooterLandmark(el) && visible(el));
  const out = { chars: built.text.length, text: built.text, frame: built.frame, footerLandmark: footerLandmarks.length > 0, rules: {} };
  for (const [name, words] of Object.entries(rules)) {
    const set = new Set(words);
    const match = (el) => tokens(el).find((t) => set.has(t));
    // Elements the rule names, outside any landmark of the frame; "outer" ones also outside sectioning content.
    const named = [...document.body.querySelectorAll('*')].filter((el) => match(el) && visible(el));
    const outsideLandmark = named.filter((el) => !el.closest('footer, header, nav, [role="contentinfo"], [role="banner"], [role="navigation"]'));
    const runs = { any: [], outer: [] };
    const tokenAt = { any: [], outer: [] };
    built.nodes.forEach((node, i) => {
      let el = node.parentElement;
      let found = null;
      while (el && el !== document.body) {
        if (match(el)) {
          found = el;
          break;
        }
        el = el.parentElement;
      }
      if (!found) return;
      const run = [built.starts[i], built.starts[i] + node.data.length];
      runs.any.push(run);
      tokenAt.any.push(match(found));
      if (!found.parentElement?.closest(SECTIONING) && !found.matches(SECTIONING)) {
        runs.outer.push(run);
        tokenAt.outer.push(match(found));
      }
    });
    out.rules[name] = { named: named.length, outsideLandmark: outsideLandmark.length, runs, tokenAt };
  }
  return out;
}

async function resolveAll(result) {
  const answers = emptyAnswers();
  const codes = [...result.codes];
  const names = [...result.names];
  while (codes.length || names.length) {
    const request = fitRequest({ codes: codes.splice(0, 50), names: names.splice(0, 50) });
    const res = await fetch(`http://localhost:${API_PORT}/api/v1/com/registry/resolve`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request) });
    if (!res.ok) throw new Error(`resolve ${res.status}`);
    mergeResolve(answers, request, await res.json());
  }
  return answers;
}

const runIndex = (runs, offset) => runs.findIndex(([s, e]) => offset >= s && offset < e);
const listed = (view) => [...view.groups.page, ...view.groups.mentioned, ...view.groups.removed];

const bench = await startBench();
const report = { pages: 0, failed: 0, bySet: {}, caught: { strict: [], wide: [] } };
try {
  await bench.control('/__dev/config', { limits: { resolvePerMinute: 0, cardPerMinute: 0, resolvePerDay: 0, cardPerDay: 0 } });
  const page = await bench.browser.newPage();
  await page.setBypassCSP(true);
  for (const [n, entry] of pages.entries()) {
    const url = `${OTHER_ORIGIN}/saved/${path.relative(LOCAL, entry.file)}`;
    let data;
    try {
      await page.goto(url, { waitUntil: 'load', timeout: 20000 });
      data = await page.evaluate(inPage, textModule, RULES);
    } catch (error) {
      report.failed++;
      continue;
    }
    report.pages++;
    const set = (report.bySet[entry.set] ??= { pages: 0, footerLandmark: 0, classOnly: { strict: 0, wide: 0 }, neither: { strict: 0, wide: 0 }, companies: 0, inLandmark: 0, inClassOnly: { strict: 0, wide: 0 } });
    set.pages++;
    if (data.footerLandmark) set.footerLandmark++;
    for (const rule of Object.keys(RULES)) {
      const r = data.rules[rule];
      if (!data.footerLandmark && r.named > 0) set.classOnly[rule]++;
      if (!data.footerLandmark && r.named === 0) set.neither[rule]++;
    }
    const result = detect(data.text);
    const answers = await resolveAll(result);
    const byLandmark = arrange(result.candidates, answers, { inFrame: (c) => inFrame(data.frame, c.start) });
    set.companies += byLandmark.count + byLandmark.groups.site.filter((g) => g.regcode).length;
    set.inLandmark += byLandmark.groups.site.filter((g) => g.regcode).length;
    for (const rule of Object.keys(RULES)) {
      for (const variant of ['outer', 'any']) {
        const runs = data.rules[rule].runs[variant];
        const view = arrange(result.candidates, answers, { inFrame: (c) => inFrame(data.frame, c.start) || runIndex(runs, c.start) >= 0 });
        const moved = byLandmark.groups.page.concat(byLandmark.groups.mentioned, byLandmark.groups.removed).filter((g) => !listed(view).some((x) => x.regcode === g.regcode));
        if (variant === 'outer') set.inClassOnly[rule] += moved.length;
        for (const g of moved) {
          const c = result.candidates.find((x) => x.start === g.first);
          report.caught[rule].push({
            variant,
            set: entry.set,
            site: entry.site,
            url: entry.url,
            file: path.relative(LOCAL, entry.file),
            regcode: g.regcode,
            name: g.company && g.company.name,
            token: data.rules[rule].tokenAt[variant][runIndex(runs, c.start)],
            snippet: snippetAround(data.text, c.start, c.end, 160),
          });
        }
      }
    }
    if ((n + 1) % 50 === 0) console.error(`${n + 1} / ${pages.length}`);
  }
} finally {
  await bench.close();
}

fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, JSON.stringify(report, null, 2));
console.log(`pages read: ${report.pages} (failed to load: ${report.failed})`);
console.log('set        pages  footer landmark  class/id only (strict, wide)  neither (strict, wide)  companies  only in landmark frame  only in class/id footer, outside sectioning (strict, wide)');
for (const [name, s] of Object.entries(report.bySet)) {
  console.log(`${name.padEnd(10)} ${String(s.pages).padStart(5)}  ${String(s.footerLandmark).padStart(15)}  ${`${s.classOnly.strict}, ${s.classOnly.wide}`.padStart(28)}  ${`${s.neither.strict}, ${s.neither.wide}`.padStart(22)}  ${String(s.companies).padStart(9)}  ${String(s.inLandmark).padStart(22)}  ${`${s.inClassOnly.strict}, ${s.inClassOnly.wide}`}`);
}
for (const rule of Object.keys(RULES)) {
  for (const variant of ['outer', 'any']) {
    const list = report.caught[rule].filter((c) => c.variant === variant);
    console.log(`\n${rule} rule (${RULES[rule].join(', ')}), ${variant === 'outer' ? 'outside sectioning content' : 'anywhere'}: ${list.length} companies moved out of the content`);
    for (const c of list) console.log(`  ${c.set}/${c.site} ${c.regcode} [${c.token}] ${c.snippet}`);
  }
}
console.log(`\nwritten: ${path.relative(ROOT, outFile)}`);
