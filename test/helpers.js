// Shared helpers for the detector tests.

import { detect } from '../src/detect.js';

const WEIGHTS = [9, 1, 4, 8, 3, 10, 2, 5, 7, 6, 1];

/** Complete ten digits with the check digit that makes a valid number, or null when none exists. */
export function withCheckDigit(first10) {
  let sum = 0;
  for (let i = 0; i < 10; i++) sum += Number(first10[i]) * WEIGHTS[i];
  const d = (((3 - sum) % 11) + 11) % 11;
  return d === 10 ? null : first10 + d;
}

/** `count` distinct valid numbers starting with `prefix`. */
export function validCodes(prefix, count) {
  const out = [];
  for (let n = 0; out.length < count; n++) {
    const c = withCheckDigit((prefix + String(n).padStart(10, '0')).slice(0, 10));
    if (c && !out.includes(c)) out.push(c);
  }
  return out;
}

/** Name candidates as [form, name] pairs. */
export function names(text, options) {
  return detect(text, options)
    .candidates.filter((c) => c.kind === 'name')
    .map((c) => [c.form, c.name]);
}

/** Code candidates as their codes. */
export function codes(text, options) {
  return detect(text, options)
    .candidates.filter((c) => c.kind === 'code')
    .map((c) => c.code);
}

/** The one candidate in the text (fails the test otherwise). */
export function only(text, options) {
  const list = detect(text, options).candidates;
  if (list.length !== 1) throw new Error(`expected one candidate in ${JSON.stringify(text)}, got ${JSON.stringify(list)}`);
  return list[0];
}

/** Structural invariants every result must satisfy. */
export function checkInvariants(text, result) {
  const errors = [];
  let lastEnd = -1;
  for (const c of result.candidates) {
    if (!(c.start >= 0 && c.end <= text.length && c.start < c.end)) errors.push(`offsets out of range: ${JSON.stringify(c)}`);
    if (c.start < lastEnd) errors.push(`overlap or order: ${JSON.stringify(c)}`);
    lastEnd = c.end;
    if (c.kind === 'name') {
      if (!c.name || c.name.length > 120) errors.push(`bad name: ${JSON.stringify(c)}`);
      if (!(c.nameStart >= c.start && c.nameEnd <= c.end && c.nameStart < c.nameEnd)) errors.push(`bad name span: ${JSON.stringify(c)}`);
      if (!c.readings.includes(c.name)) errors.push(`name not among readings: ${JSON.stringify(c)}`);
      if (c.readings.length !== c.readingSpans.length) errors.push(`readings and spans differ: ${JSON.stringify(c)}`);
      if (!['high', 'low'].includes(c.confidence)) errors.push(`bad confidence: ${JSON.stringify(c)}`);
    } else if (c.kind === 'code') {
      if (!/^[4569][0-9]{10}$/.test(c.code)) errors.push(`bad code: ${JSON.stringify(c)}`);
    } else errors.push(`bad kind: ${JSON.stringify(c)}`);
  }
  return errors;
}
