// Runs the detector over saved pages and answers every candidate the way the
// server would (register.js). Shared by the measurement commands in run.js.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { detect, normalizeName } from '../../src/detect.js';
import { htmlToText, collapse } from './html-text.js';
import { resolveName, resolveNameFallback, resolveFormerName, resolveCode } from './register.js';

/**
 * Pages listed by an index.json: [{site, url, file}], `file` relative to the
 * index's folder or to its parent (the 1 December corpus used the parent).
 */
export function loadIndex(indexPath, setName) {
  const dir = path.dirname(indexPath);
  const items = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
  return items
    .map((it) => {
      let file = path.resolve(dir, it.file);
      if (!fs.existsSync(file)) file = path.resolve(dir, '..', it.file);
      return { ...it, file, set: setName || path.basename(dir) };
    })
    .filter((it) => fs.existsSync(it.file));
}

function rowInfo(row) {
  return row ? { regcode: row.code, legal_name: row.legalName, status: row.status, type: row.type } : null;
}

function answerOf(a) {
  const out = { match: a.match };
  if (a.regcode) Object.assign(out, rowInfo(a.row));
  if (a.count) out.count = a.count;
  return out;
}

/** A snippet of at most `max` characters around [start, end) of the block text. */
export function snippetAround(text, start, end, max = 200) {
  // the block that holds the hit
  const bs = text.lastIndexOf('\u2029', start - 1) + 1;
  let be = text.indexOf('\u2029', end);
  if (be < 0) be = text.length;
  const before = collapse(text.slice(Math.max(bs, start - 400), start));
  const after = collapse(text.slice(end, Math.min(be, end + 400)));
  const marked = '[[' + collapse(text.slice(start, end)) + ']]';
  const room = max - marked.length - 2;
  if (room <= 0) return marked.slice(0, max);
  let left = Math.min(before.length, Math.ceil(room / 2));
  const right = Math.min(after.length, room - left);
  left = Math.min(before.length, room - right);
  const l = before.slice(before.length - left);
  const r = after.slice(0, right);
  return (l ? l + ' ' : '') + marked + (r ? ' ' + r : '');
}

/**
 * Detect and resolve one page.
 * @returns {{text: string, hits: object[]}}
 */
export function scanPage(html, reg, { skipChrome = false } = {}) {
  const text = htmlToText(html, { skipChrome });
  const result = detect(text);
  const hits = [];
  for (const c of result.candidates) {
    const hit = {
      pattern: c.pattern,
      confidence: c.confidence,
      kind: c.kind,
      start: c.start,
      end: c.end,
      text: collapse(text.slice(c.start, c.end)),
    };
    if (c.kind === 'code') {
      hit.code = c.code;
      hit.answer = answerOf(resolveCode(reg, c.code));
    } else {
      hit.form = c.form;
      hit.name = c.name;
      hit.quoted = c.quoted;
      hit.key = c.form + ':' + normalizeName(c.name);
      hit.answer = answerOf(resolveName(reg, c.form, c.name));
      hit.readings = c.readings;
      // the interface asks for every reading and keeps the first one the server knows
      for (const reading of c.readings) {
        if (reading === c.name) {
          if (hit.answer.match === 'exact' || hit.answer.match === 'removed') break;
          continue;
        }
        const a = resolveName(reg, c.form, reading);
        if (a.match === 'exact' || a.match === 'removed') {
          hit.variant_answer = { name: reading, ...answerOf(a) };
          break;
        }
      }
      if (!resolved(hit)) {
        const fb = resolveNameFallback(reg, c.form, c.name);
        if (fb.match !== 'none') hit.fallback = answerOf(fb);
        const former = resolveFormerName(reg, c.form, c.name);
        if (former.match !== 'none') hit.former = answerOf(former);
      }
    }
    hits.push(hit);
  }
  return { text, hits, truncated: result.truncated };
}

/** Did the server resolve this hit to one company (what gets underlined)? */
export function resolved(hit) {
  const m = hit.answer && hit.answer.match;
  return m === 'found' || m === 'exact' || m === 'removed' || !!hit.variant_answer;
}

/** The register entity a resolved hit points to (a longer reading wins over the name as read). */
export function resolvedEntity(hit) {
  if (hit.variant_answer) return hit.variant_answer;
  return resolved(hit) ? hit.answer : null;
}

export function hitId(file, start) {
  return crypto.createHash('sha1').update(path.basename(file) + ':' + start).digest('hex').slice(0, 12);
}
