#!/usr/bin/env node
// Helps a person label detector hits by hand. Labels are never assigned by a
// rule here: `show` prints what a person needs to judge a hit (the snippet,
// the candidate, the register entity the simulated server picked), and
// `merge` joins the person's labels with the hits into data/labelled/.
//
//   node tools/measure/label.js sample            # .local/measure/hits.jsonl -> .local/measure/to-label.jsonl
//   node tools/measure/label.js show FROM COUNT   # print items for reading
//   node tools/measure/label.js merge             # + .local/measure/labels.tsv -> data/labelled/hits.jsonl
//
// labels.tsv: one line per item: id <TAB> label <TAB> reason [<TAB> fallback_label <TAB> former_label]
// Labels: correct, wrong_company, not_a_company, unsure (docs/detection.md says what each means).

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { loadRegister } from './register.js';
import { normalizeName } from '../../src/detect.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const M = path.join(ROOT, '.local/measure');

const SITE_NAMES = {
  db: 'db.lv', lsm: 'lsm.lv', delfi: 'delfi.lv', tvnet: 'tvnet.lv', la: 'la.lv', diena: 'diena.lv', jauns: 'jauns.lv',
  lvportals: 'lvportals.lv', apollo: 'apollo.lv', ir: 'ir.lv', nra: 'nra.lv', bnn: 'bnn.lv', iub: 'iub.gov.lv', eis: 'eis.gov.lv',
  vestnesis: 'vestnesis.lv', urgov: 'ur.gov.lv',
};
// Caps per site so that a few dense listing pages do not make up the whole set.
const PER_SITE_CAP = { vestnesis: 60, 'sadalestikls.lv': 25, 'zl.lv': 30 };

const readJsonl = (f) => fs.readFileSync(f, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
const order = (id) => crypto.createHash('sha1').update('label-sample:' + id).digest('hex');

function sample() {
  const hits = readJsonl(path.join(M, 'hits.jsonl'));
  const distinct = new Map();
  for (const h of hits) {
    const k = h.site + '|' + (h.key || 'code:' + h.code);
    if (!distinct.has(k)) distinct.set(k, h);
  }
  const bySite = new Map();
  for (const h of distinct.values()) {
    if (!bySite.has(h.site)) bySite.set(h.site, []);
    bySite.get(h.site).push(h);
  }
  const out = [];
  for (const [site, list] of bySite) {
    list.sort((a, b) => (order(a.id) < order(b.id) ? -1 : 1));
    out.push(...list.slice(0, PER_SITE_CAP[site] || list.length));
  }
  // keep any labels already written for items that are still hits
  out.sort((a, b) => (a.set + a.site + a.id < b.set + b.site + b.id ? -1 : 1));
  fs.writeFileSync(path.join(M, 'to-label.jsonl'), out.map((o) => JSON.stringify(o)).join('\n') + '\n');
  console.log(`${out.length} items to label (of ${distinct.size} distinct hits, ${hits.length} hits)`);
}

function entityLine(a) {
  if (!a) return '';
  if (a.regcode) return `${a.match} ${a.regcode} ${a.legal_name} [${a.status} ${a.type}]`;
  return a.match + (a.count ? ' x' + a.count : '');
}

function show(from, count) {
  const items = readJsonl(path.join(M, 'to-label.jsonl')).slice(from, from + count);
  const reg = loadRegister(path.join(ROOT, '.local'));
  const done = readLabels();
  items.forEach((h, i) => {
    const lines = [];
    lines.push(`#${from + i} ${h.id} ${h.site} ${h.pattern}/${h.confidence}${done.has(h.id) ? '  LABELLED: ' + done.get(h.id).label : ''}`);
    lines.push(`  ${h.snippet}`);
    if (h.kind === 'code') lines.push(`  code ${h.code} -> ${entityLine(h.answer)}`);
    else {
      lines.push(`  ${h.form} "${h.name}" -> ${entityLine(h.answer)}`);
      if (h.readings && h.readings.length > 1) lines.push(`  readings: ${h.readings.map((r) => JSON.stringify(r)).join(', ')}`);
      if (h.variant_answer) lines.push(`  via reading "${h.variant_answer.name}" -> ${entityLine(h.variant_answer)}`);
      // the other entities that share the name, any form: helps to judge a wrong company
      const same = (reg.byName.get(normalizeName(h.variant_answer ? h.variant_answer.name : h.name)) || []).filter(
        (r) => r.code !== (h.variant_answer || h.answer).regcode,
      );
      if (same.length) lines.push(`  same name elsewhere: ${same.slice(0, 4).map((r) => `${r.legalName} [${r.status} ${r.type}]`).join(' | ')}${same.length > 4 ? ' +' + (same.length - 4) : ''}`);
      if (h.fallback) lines.push(`  FALLBACK -> ${entityLine(h.fallback)}`);
      if (h.former) lines.push(`  FORMER NAME -> ${entityLine(h.former)}`);
    }
    console.log(lines.join('\n'));
  });
}

function readLabels() {
  const f = path.join(M, 'labels.tsv');
  const map = new Map();
  if (!fs.existsSync(f)) return map;
  for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
    if (!line.trim() || line.startsWith('#')) continue;
    const [id, label, reason, fallbackLabel, formerLabel] = line.split('\t');
    map.set(id, { label, reason: reason || '', fallback_label: fallbackLabel || undefined, former_label: formerLabel || undefined });
  }
  return map;
}

// Names of people are masked in the committed snippets: they add nothing to
// a label and the repository is public. The list lives in .local/ only.
function maskPeople(snippet) {
  const f = path.join(M, 'mask-names.txt');
  if (!fs.existsSync(f)) return snippet;
  const people = fs
    .readFileSync(f, 'utf8')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
    .sort((a, b) => b.length - a.length);
  // never inside the hit itself ([[SIA Uldis Ceplis]] is a company)
  return snippet
    .split(/(\[\[[^\]]*\]\])/)
    .map((part) => {
      if (part.startsWith('[[')) return part;
      for (const name of people) {
        const re = new RegExp(`(?<![\\p{L}])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}])`, 'gu');
        part = part.replace(re, '[person]');
      }
      return part;
    })
    .join('');
}

const pageId = (url) => (url ? crypto.createHash('sha1').update(url).digest('hex').slice(0, 10) : undefined);

function merge() {
  const items = readJsonl(path.join(M, 'to-label.jsonl'));
  const labels = readLabels();
  const out = [];
  const missing = [];
  for (const h of items) {
    const l = labels.get(h.id);
    if (!l) {
      missing.push(h.id);
      continue;
    }
    if (!['correct', 'wrong_company', 'not_a_company', 'unsure'].includes(l.label)) throw new Error(`bad label ${l.label} for ${h.id}`);
    if (l.label !== 'correct' && !l.reason) throw new Error(`label ${l.label} without a reason for ${h.id}`);
    const candidate =
      h.kind === 'code'
        ? { kind: 'code', pattern: 'code', confidence: 'high', code: h.code }
        : { kind: 'name', pattern: h.pattern, confidence: h.confidence, form: h.form, name: h.name, readings: h.readings };
    const pick = (a) => (a ? Object.fromEntries(Object.entries(a).filter(([k]) => ['match', 'regcode', 'legal_name', 'status', 'type', 'count', 'name'].includes(k))) : undefined);
    const rec = {
      id: h.id,
      source: h.set,
      site: SITE_NAMES[h.site] || h.site,
      page: pageId(h.url),
      snippet: maskPeople(h.snippet.length > 200 ? h.snippet.slice(0, 200) : h.snippet),
      candidate,
      server: pick(h.answer),
      variant_server: pick(h.variant_answer),
      fallback: pick(h.fallback),
      former: pick(h.former),
      label: l.label,
      reason: l.reason || undefined,
      fallback_label: h.fallback ? l.fallback_label : undefined,
      former_label: h.former ? l.former_label : undefined,
    };
    out.push(JSON.stringify(rec));
  }
  fs.mkdirSync(path.join(ROOT, 'data/labelled'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'data/labelled/hits.jsonl'), out.join('\n') + '\n');
  console.log(`${out.length} labelled records written; ${missing.length} items without a label${missing.length ? ': ' + missing.slice(0, 10).join(' ') : ''}`);
}

const [cmd, a, b] = process.argv.slice(2);
if (cmd === 'sample') sample();
else if (cmd === 'show') show(Number(a || 0), Number(b || 40));
else if (cmd === 'merge') merge();
else {
  console.log('usage: label.js sample | show FROM COUNT | merge');
  process.exitCode = 2;
}
