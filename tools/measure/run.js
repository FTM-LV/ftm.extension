#!/usr/bin/env node
// Measurement commands for the detector. Reads saved pages and the register
// export from .local/ (never committed), writes results to stdout or to
// .local/measure/.
//
//   node tools/measure/run.js hits      [--set name=path/index.json ...] [--out file.jsonl]
//   node tools/measure/run.js sites     [--set name=path/index.json ...]
//   node tools/measure/run.js precision [data/labelled/*.jsonl]
//   node tools/measure/run.js rules     [data/labelled/*.jsonl]
//   node tools/measure/run.js server-rules [hits.jsonl]
//
// Default sets: the 1 December news corpus, the company sites, and the pages
// fetched for this measurement (see docs/detection.md for how each was made).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadRegister } from './register.js';
import { loadIndex, scanPage, snippetAround, resolved, resolvedEntity, hitId } from './scan.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const LOCAL = path.join(ROOT, '.local');
const DEFAULT_SETS = {
  news: path.join(LOCAL, 'corpus/index.json'),
  sites: path.join(LOCAL, 'sites/index.json'),
  fetched: path.join(LOCAL, 'fetched/index.json'),
};

function parseArgs(argv) {
  const out = { cmd: argv[0], sets: {}, rest: [], out: null };
  for (let i = 1; i < argv.length; i++) {
    if (argv[i] === '--set') {
      const [name, p] = argv[++i].split('=');
      out.sets[name] = path.resolve(p);
    } else if (argv[i] === '--out') out.out = argv[++i];
    else out.rest.push(argv[i]);
  }
  if (!Object.keys(out.sets).length) for (const [k, v] of Object.entries(DEFAULT_SETS)) if (fs.existsSync(v)) out.sets[k] = v;
  return out;
}

function pages(sets) {
  const list = [];
  for (const [name, p] of Object.entries(sets)) list.push(...loadIndex(p, name));
  return list.filter((p) => p.kind !== 'other');
}

// ---------------------------------------------------------------------------

function cmdHits(opts) {
  const reg = loadRegister(LOCAL);
  const lines = [];
  for (const p of pages(opts.sets)) {
    const html = fs.readFileSync(p.file, 'utf8');
    const { text, hits } = scanPage(html, reg);
    for (const h of hits) {
      lines.push(
        JSON.stringify({
          id: hitId(p.file, h.start),
          set: p.set,
          site: p.site,
          url: p.url || null,
          page_kind: p.kind || null,
          ...h,
          snippet: snippetAround(text, h.start, h.end),
        }),
      );
    }
  }
  const out = opts.out || path.join(LOCAL, 'measure/hits.jsonl');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, lines.join('\n') + '\n');
  console.log(`${lines.length} hits written to ${path.relative(ROOT, out)}`);
}

// ---------------------------------------------------------------------------

/** A company counted on a page: a resolved code, or a resolved high-confidence name. */
function pageCompanies(hits, { includeLow = false } = {}) {
  const set = new Set();
  for (const h of hits) {
    if (!resolved(h)) continue;
    if (h.confidence !== 'high' && !includeLow) continue;
    set.add(resolvedEntity(h).regcode);
  }
  return set;
}

function cmdSites(opts) {
  const reg = loadRegister(LOCAL);
  const bySite = new Map();
  for (const p of pages(opts.sets)) {
    if (p.set !== 'fetched' && p.set !== 'news') continue;
    const html = fs.readFileSync(p.file, 'utf8');
    const raw = pageCompanies(scanPage(html, reg, { skipChrome: false }).hits);
    const own = pageCompanies(scanPage(html, reg, { skipChrome: true }).hits);
    const withLow = pageCompanies(scanPage(html, reg, { skipChrome: true }).hits, { includeLow: true });
    const site = p.set === 'news' ? p.site + ' (main feed)' : p.site;
    if (!bySite.has(site)) bySite.set(site, []);
    bySite.get(site).push({ url: p.url, kind: p.kind, raw, own, withLow });
  }
  const rows = [];
  for (const [site, list] of bySite) {
    // a company on at least half of a site's pages is the site's own chrome (footer, sidebar, advertiser)
    const freq = new Map();
    for (const pg of list) for (const c of pg.own) freq.set(c, (freq.get(c) || 0) + 1);
    const chrome = new Set([...freq].filter(([, n]) => list.length >= 4 && n >= list.length / 2).map(([c]) => c));
    const n = list.length;
    const qualifyRaw = list.filter((pg) => pg.raw.size > 0).length;
    const ownCounts = list.map((pg) => [...pg.own].filter((c) => !chrome.has(c)).length);
    const lowCounts = list.map((pg) => [...pg.withLow].filter((c) => !chrome.has(c)).length);
    const qualify = ownCounts.filter((c) => c > 0).length;
    rows.push({
      site,
      pages: n,
      listings: list.filter((pg) => pg.kind === 'listing').length,
      qualify_raw: qualifyRaw,
      qualify,
      share: qualify / n,
      avg: ownCounts.reduce((a, b) => a + b, 0) / n,
      avg_with_low: lowCounts.reduce((a, b) => a + b, 0) / n,
      share_with_low: lowCounts.filter((c) => c > 0).length / n,
      chrome: [...chrome].map((c) => reg.byCode.get(c)?.legalName || c),
    });
  }
  rows.sort((a, b) => b.share - a.share);
  const pct = (x) => (100 * x).toFixed(0) + ' %';
  console.log('| Site | Pages (listings) | Pages with a resolved high-confidence match: raw / own content | Share (own) | Companies per page (own) | With unquoted too: share, per page | Site chrome left out |');
  console.log('| --- | --- | --- | --- | --- | --- | --- |');
  for (const r of rows) {
    console.log(
      `| ${r.site} | ${r.pages} (${r.listings}) | ${r.qualify_raw} / ${r.qualify} | ${pct(r.share)} | ${r.avg.toFixed(1)} | ${pct(r.share_with_low)}, ${r.avg_with_low.toFixed(1)} | ${r.chrome.join('; ') || '-'} |`,
    );
  }
}

// ---------------------------------------------------------------------------

function readLabels(files) {
  if (!files.length) {
    const dir = path.join(ROOT, 'data/labelled');
    files = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')).map((f) => path.join(dir, f));
  }
  const out = [];
  for (const f of files) {
    for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      out.push(JSON.parse(line));
    }
  }
  return out;
}

const LABELS = ['correct', 'wrong_company', 'not_a_company', 'unsure'];

function tally(records, labelOf) {
  const t = { hits: records.length, correct: 0, wrong_company: 0, not_a_company: 0, unsure: 0 };
  for (const r of records) t[labelOf(r)]++;
  const decided = t.correct + t.wrong_company + t.not_a_company;
  t.precision = decided ? t.correct / decided : NaN;
  return t;
}

function printTable(title, groups, labelOf) {
  console.log(`\n${title}\n`);
  console.log('| Group | Hits | Correct | Wrong company | Not a company | Unsure | Precision (decided) |');
  console.log('| --- | --- | --- | --- | --- | --- | --- |');
  for (const [name, recs] of groups) {
    if (!recs.length) continue;
    const t = tally(recs, labelOf);
    console.log(`| ${name} | ${t.hits} | ${t.correct} | ${t.wrong_company} | ${t.not_a_company} | ${t.unsure} | ${isNaN(t.precision) ? '-' : (100 * t.precision).toFixed(1) + ' %'} |`);
  }
}

function isResolved(r) {
  return ['found', 'exact', 'removed'].includes(r.server?.match) || ['exact', 'removed'].includes(r.variant_server?.match);
}

function cmdPrecision(opts) {
  const recs = readLabels(opts.rest);
  for (const r of recs) if (!LABELS.includes(r.label)) throw new Error(`bad label in ${r.id}: ${r.label}`);
  const by = (pred) => recs.filter(pred);
  const res = recs.filter(isResolved);
  console.log(`${recs.length} labelled hits, ${res.length} resolved by the simulated server.`);
  const patterns = ['code', 'form-quoted', 'quoted-form', 'form-name', 'name-form'];
  printTable(
    'Resolved hits (what the extension would underline or list), by pattern',
    [
      ...patterns.map((p) => [p, res.filter((r) => r.candidate.pattern === p)]),
      ['**high confidence (underlined)**', res.filter((r) => r.candidate.confidence === 'high')],
      ['low confidence (panel)', res.filter((r) => r.candidate.confidence === 'low')],
    ],
    (r) => r.label,
  );
  printTable(
    'Resolved high-confidence hits by server answer',
    [
      ['code found', res.filter((r) => r.candidate.kind === 'code')],
      ['name exact', res.filter((r) => r.candidate.confidence === 'high' && r.candidate.kind === 'name' && r.server.match === 'exact')],
      ['name removed', res.filter((r) => r.candidate.confidence === 'high' && r.candidate.kind === 'name' && r.server.match === 'removed')],
      ['name exact via inner-quote variant', res.filter((r) => r.candidate.confidence === 'high' && r.server.match === 'none' && r.variant_server)],
    ],
    (r) => r.label,
  );
  printTable(
    'Low-confidence resolved hits by how they resolved',
    [
      ['name as read', res.filter((r) => r.candidate.confidence === 'low' && ['exact', 'removed'].includes(r.server.match))],
      ['a variant (longer or shorter reading)', res.filter((r) => r.candidate.confidence === 'low' && r.server.match === 'none' && r.variant_server)],
      ['exact', res.filter((r) => r.candidate.confidence === 'low' && (r.server.match === 'exact' || r.variant_server?.match === 'exact'))],
      ['removed', res.filter((r) => r.candidate.confidence === 'low' && (r.server.match === 'removed' || r.variant_server?.match === 'removed'))],
    ],
    (r) => r.label,
  );
  printTable(
    'Unresolved hits (nothing underlined): is the candidate a company mention?',
    [
      ['high confidence', recs.filter((r) => !isResolved(r) && r.candidate.confidence === 'high')],
      ['low confidence', recs.filter((r) => !isResolved(r) && r.candidate.confidence === 'low')],
    ],
    (r) => r.label,
  );
  const fb = by((r) => r.fallback && r.fallback_label);
  printTable('Fall-back to other legal forms (only where the form gives nothing)', [
    ['exact or removed via fall-back', fb],
    ['of which high confidence', fb.filter((r) => r.candidate.confidence === 'high')],
  ], (r) => r.fallback_label);
  const fm = by((r) => r.former && r.former_label);
  printTable('Former names (only where the current name gives nothing)', [['exact or removed via former name', fm]], (r) => r.former_label);
  const sites = new Map();
  for (const r of recs) sites.set(r.source, (sites.get(r.source) || 0) + 1);
  console.log('\nLabelled hits by source:', Object.fromEntries(sites));
}

// What would rules for unquoted names keep? Simulates each rule on the labelled low-confidence hits.
function cmdRules(opts) {
  const recs = readLabels(opts.rest).filter((r) => r.candidate.confidence === 'low' && isResolved(r));
  const name = (r) => (r.server.match === 'none' && r.variant_server ? r.variant_server.name : r.candidate.name);
  const words = (r) => name(r).trim().split(/\s+/).length;
  const rules = [
    ['all unquoted', () => true],
    ['name as read only (no variants)', (r) => r.server.match !== 'none'],
    ['exact only (no removed)', (r) => (r.server.match === 'none' ? r.variant_server.match : r.server.match) === 'exact'],
    ['two or more words', (r) => words(r) >= 2],
    ['form before the name (SIA Name)', (r) => r.candidate.pattern === 'form-name'],
    ['name before the form (Name SIA)', (r) => r.candidate.pattern === 'name-form'],
    ['two or more words, exact, name as read', (r) => words(r) >= 2 && r.server.match === 'exact'],
  ];
  printTable('Unquoted (low confidence) resolved hits under candidate rules', rules.map(([n, f]) => [n, recs.filter(f)]), (r) => r.label);
}

// What a fall-back to other legal forms, or matching former names, would add over all hits.
function cmdServerRules(opts) {
  const hits = fs.readFileSync(opts.rest[0] || path.join(LOCAL, 'measure/hits.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const names = hits.filter((h) => h.kind === 'name');
  const distinct = (list) => new Set(list.map((h) => h.site + '|' + h.key)).size;
  const resolvedNames = names.filter((h) => resolved(h));
  const unresolved = names.filter((h) => !resolved(h));
  const fb = unresolved.filter((h) => h.fallback && ['exact', 'removed'].includes(h.fallback.match));
  const fm = unresolved.filter((h) => h.former && ['exact', 'removed'].includes(h.former.match));
  const row = (label, list) => `| ${label} | ${list.length} | ${distinct(list)} | ${list.filter((h) => h.confidence === 'high').length} |`;
  console.log('| Name hits | Hits | Distinct (site, form, name) | High confidence |');
  console.log('| --- | --- | --- | --- |');
  console.log(row('all name hits', names));
  console.log(row('resolved under the contract rules', resolvedNames));
  console.log(row('unresolved', unresolved));
  console.log(row('+ resolved by fall-back to other forms', fb));
  console.log(row('+ resolved by former names', fm));
  console.log('\nFall-back examples:');
  for (const h of [...new Map(fb.map((h) => [h.site + h.key, h])).values()]) console.log(`  ${h.site}: ${h.form} "${h.name}" -> ${h.fallback.match} ${h.fallback.legal_name} [${h.fallback.type}]`);
  console.log('\nFormer-name examples:');
  for (const h of [...new Map(fm.map((h) => [h.site + h.key, h])).values()]) console.log(`  ${h.site}: ${h.form} "${h.name}" -> ${h.former.match} ${h.former.legal_name}`);
}

const opts = parseArgs(process.argv.slice(2));
if (opts.cmd === 'hits') cmdHits(opts);
else if (opts.cmd === 'sites') cmdSites(opts);
else if (opts.cmd === 'precision') cmdPrecision(opts);
else if (opts.cmd === 'rules') cmdRules(opts);
else if (opts.cmd === 'server-rules') cmdServerRules(opts);
else {
  console.log('usage: node tools/measure/run.js hits|sites|precision|rules [options]');
  process.exitCode = 2;
}
