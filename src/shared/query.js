// What a search typed in the panel, or text selected for "Search in FTM",
// asks for: a registration number, a legal form with a name, or plain text.
// A number or a form with a name is looked up directly (resolve); anything
// else, a person's name included, goes to the FTM search on ftm.lv.
//
// A typed search is read more leniently than page text: people type "sia
// rimi latvia" in lower case and without quotes, and the whole field is the
// name, so case and quotes do not matter here. The page detector stays
// strict (docs/detection.md 2.3).

import { detect, isCompanyRegcode, LEGAL_FORMS, MAX_NAME_LENGTH, normalizeName } from '../detect.js';

const QUOTES = /["„“”«»‟'‘’‚]/g;

// Every abbreviation and written form, lower case and without diacritics, to its key.
const LEADING = new Map();
const TRAILING = new Map();
for (const form of LEGAL_FORMS) {
  for (const spelling of [...form.abbreviations, ...form.written]) LEADING.set(normalizeName(spelling), form.key);
  for (const spelling of form.afterName) TRAILING.set(normalizeName(spelling), form.key);
}
// The longest form is "sabiedrība ar ierobežotu atbildību", four words.
const MAX_FORM_WORDS = 4;

/** A registration number with optional LV prefix, spaces or dashes inside it, or null. */
export function codeIn(text) {
  const compact = String(text || '').trim().replace(/^LV\s?/i, '').replace(/[\s -]/g, '');
  return /^\d{11}$/.test(compact) && isCompanyRegcode(compact) ? compact : null;
}

/**
 * @param {string} text
 * @returns {{kind: 'code', code: string}
 *   | {kind: 'name', form: string, names: Array<{form: string, name: string}>}
 *   | {kind: 'text', text: string}}
 *   For a name, `names` are the readings to ask for, most specific first.
 */
export function classifyQuery(text) {
  const raw = String(text || '').replace(/\s+/g, ' ').trim();
  if (!raw) return { kind: 'text', text: '' };
  const code = codeIn(raw);
  if (code) return { kind: 'code', code };
  if (raw.length > MAX_NAME_LENGTH + 40) return { kind: 'text', text: raw };

  // Page-style text first (SIA "Rimi Latvia", "Swedbank" AS): when one
  // candidate covers the whole text, its readings are what to ask.
  const found = detect(raw);
  const only = found.candidates.length === 1 ? found.candidates[0] : null;
  if (only && only.kind === 'code' && raw.replace(/\D/g, '') === only.code) return { kind: 'code', code: only.code };
  if (only && only.kind === 'name' && covers(raw, only)) {
    return { kind: 'name', form: only.form, names: only.readings.map((name) => ({ form: only.form, name })) };
  }

  // Typed: a form at the start or at the end, the rest is the name.
  const words = raw.split(' ');
  for (let k = Math.min(MAX_FORM_WORDS, words.length - 1); k >= 1; k--) {
    const key = LEADING.get(normalizeName(words.slice(0, k).join(' ')));
    const name = key && cleanTypedName(words.slice(k).join(' '));
    if (name) return { kind: 'name', form: key, names: [{ form: key, name }] };
  }
  for (let k = Math.min(MAX_FORM_WORDS, words.length - 1); k >= 1; k--) {
    const key = TRAILING.get(normalizeName(words.slice(words.length - k).join(' ')));
    const name = key && cleanTypedName(words.slice(0, words.length - k).join(' '));
    if (name) return { kind: 'name', form: key, names: [{ form: key, name }] };
  }
  return { kind: 'text', text: raw };
}

// The candidate is the whole text, give or take punctuation and spaces around
// it. An unquoted name's longer readings ("AS Citadele banka") reach past the
// match itself, so their spans count too.
function covers(text, candidate) {
  let start = candidate.start;
  let end = candidate.end;
  for (const [s, e] of candidate.readingSpans || []) {
    start = Math.min(start, s);
    end = Math.max(end, e);
  }
  const outside = text.slice(0, start) + text.slice(end);
  return !/[\p{L}\p{N}]/u.test(outside);
}

// The name part of a typed search: quotes and edge punctuation removed.
function cleanTypedName(text) {
  const name = text.replace(QUOTES, '').replace(/^[\s,.;:–—-]+|[\s,.;:–—-]+$/g, '').replace(/\s+/g, ' ').trim();
  return /[\p{L}\p{N}]/u.test(name) && name.length <= MAX_NAME_LENGTH ? name : '';
}
