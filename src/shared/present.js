// What the extension shows for the detector's candidates once FTM has
// answered: which ranges are underlined in the page, and how the side panel
// groups the companies. The rules are docs/detection.md section 4.4 and the
// contract's "What the extension does with the answer":
//
//   candidate              answer      shown
//   number                 found       underlined
//   quoted name (high)     exact       underlined
//   quoted name (high)     removed     panel, "removed from the register"
//   unquoted name (low)    exact       panel, "also mentioned"
//   unquoted name (low)    removed     not shown (every wrong unquoted match
//                                      measured was a removed answer)
//   any name               ambiguous   panel, "N companies with this name"
//   any                    none        not shown
//
// Pure functions over plain data, shared by the page script and the tests.

import { readingKey, normalizeName } from '../detect.js';

/**
 * Answers collected from the resolve endpoint, keyed the way the detector
 * keys candidates.
 * @typedef {{
 *   codes: Record<string, 'found'|'not_found'>,
 *   names: Record<string, {match: string, regcode?: string, count?: number}>,
 *   companies: Record<string, object>,
 * }} Answers
 */

/** An empty answer set. */
export function emptyAnswers() {
  return { codes: {}, names: {}, companies: {} };
}

/**
 * The server's answer for one candidate, or null while it has none.
 *
 * A name candidate carries several readings (docs/detection.md 2.4, 2.5),
 * most specific first. The first reading answered with anything other than
 * `none` decides; its span is where that reading stands in the text.
 *
 * @returns {null | {match: 'found'|'not_found'|'exact'|'removed'|'ambiguous'|'none',
 *   regcode?: string, count?: number, reading?: number, name?: string}}
 */
export function answerOf(candidate, answers) {
  if (!candidate || !answers) return null;
  if (candidate.kind === 'code') {
    const answer = answers.codes[candidate.code];
    if (answer === 'found') return { match: 'found', regcode: candidate.code };
    return answer ? { match: 'not_found' } : null;
  }
  let answered = false;
  for (let i = 0; i < candidate.readings.length; i++) {
    const answer = answers.names[readingKey(candidate.form, candidate.readings[i])];
    if (!answer) continue;
    answered = true;
    if (answer.match && answer.match !== 'none') {
      return { match: answer.match, regcode: answer.regcode, count: answer.count, reading: i, name: candidate.readings[i] };
    }
  }
  return answered ? { match: 'none' } : null;
}

/** Underlined in the page: numbers answered found, high-confidence names answered exact. */
export function isUnderlined(candidate, answer) {
  if (!answer) return false;
  if (candidate.kind === 'code') return answer.match === 'found';
  return candidate.confidence === 'high' && answer.match === 'exact';
}

/** The panel groups, in the order they are shown. */
export const GROUPS = Object.freeze(['page', 'mentioned', 'removed', 'ambiguous', 'site']);

/**
 * Everything the page and the panel show for one scan.
 *
 * A company named only in the site's own frame (its banner, navigation or
 * footer landmarks, read after a click) is not one of the companies on the
 * page: it goes to the last group, `site`, and is not counted. A company
 * named in the content and in the frame is a content company; its mentions
 * count the content only. Underlines are drawn wherever the rules allow, in
 * the frame too.
 *
 * @param {Array<object>} candidates detect(text).candidates
 * @param {Answers} answers
 * @param {{inFrame?: (candidate: object) => boolean}} [options] whether a
 *   candidate stands in the site's frame (none does when not given)
 * @returns {{
 *   underline: Array<{index: number, start: number, end: number, regcode: string}>,
 *   groups: {page: object[], mentioned: object[], removed: object[], ambiguous: object[], site: object[]},
 *   count: number,
 * }}
 *   `underline` in text order, `index` into `candidates`. Company items:
 *   `{regcode, company, first, mentions}`; ambiguous items: `{form, name,
 *   count, first, mentions}`; `site` holds both kinds (an ambiguous one has
 *   `form`), each with `kind` ('page', 'mentioned', 'removed' or
 *   'ambiguous'). Within a group, items are in the order they first appear
 *   on the page. `count` is the number of distinct companies in the first
 *   three groups (ambiguous names are not companies, and the site's frame
 *   is not the page's content).
 */
export function arrange(candidates, answers, options = {}) {
  const framed = typeof options.inFrame === 'function' ? options.inFrame : () => false;
  const underline = [];
  // Content and frame are kept apart, then merged by company.
  const content = { companies: new Map(), ambiguous: new Map() };
  const frame = { companies: new Map(), ambiguous: new Map() };

  const company = (where, regcode, position) => {
    let item = where.companies.get(regcode);
    if (!item) where.companies.set(regcode, (item = { regcode, first: position, mentions: 0, underlined: false, mentioned: false, removedName: false }));
    item.mentions++;
    return item;
  };

  (candidates || []).forEach((candidate, index) => {
    const answer = answerOf(candidate, answers);
    if (!answer) return;
    const where = framed(candidate) ? frame : content;
    if (isUnderlined(candidate, answer)) {
      underline.push({ index, start: candidate.start, end: candidate.end, regcode: answer.regcode });
      company(where, answer.regcode, candidate.start).underlined = true;
      return;
    }
    if (candidate.kind !== 'name') return;
    if (answer.match === 'exact') {
      company(where, answer.regcode, candidate.start).mentioned = true;
    } else if (answer.match === 'removed' && candidate.confidence === 'high') {
      company(where, answer.regcode, candidate.start).removedName = true;
    } else if (answer.match === 'ambiguous') {
      const key = candidate.form + ':' + normalizeName(answer.name);
      let item = where.ambiguous.get(key);
      if (!item) where.ambiguous.set(key, (item = { form: candidate.form, name: answer.name, count: answer.count || 0, first: candidate.start, mentions: 0 }));
      item.mentions++;
    }
  });

  const kindOf = (item) => (item.underlined ? 'page' : item.mentioned ? 'mentioned' : item.removedName ? 'removed' : null);
  const groups = { page: [], mentioned: [], removed: [], ambiguous: [], site: [] };
  for (const item of content.companies.values()) {
    const kind = kindOf(item);
    if (kind) groups[kind].push({ regcode: item.regcode, company: answers.companies[item.regcode] || null, first: item.first, mentions: item.mentions });
  }
  groups.ambiguous = [...content.ambiguous.values()];
  for (const item of frame.companies.values()) {
    const kind = kindOf(item);
    if (!kind || content.companies.has(item.regcode)) continue;
    groups.site.push({ regcode: item.regcode, company: answers.companies[item.regcode] || null, first: item.first, mentions: item.mentions, kind });
  }
  for (const [key, item] of frame.ambiguous) if (!content.ambiguous.has(key)) groups.site.push({ ...item, kind: 'ambiguous' });
  for (const name of GROUPS) groups[name].sort((a, b) => a.first - b.first);

  return { underline, groups, count: groups.page.length + groups.mentioned.length + groups.removed.length };
}

/**
 * The part of a detect() result still to be asked: numbers and names the
 * answers do not cover yet. One resolve request per scan carries only these.
 */
export function unanswered(result, answers) {
  const codes = result.codes.filter((code) => !(code in answers.codes));
  const names = result.names.filter((n) => !(readingKey(n.form, n.name) in answers.names));
  return { codes, names };
}

/**
 * Merge a resolve response into the answers, keyed like the candidates.
 * `request` is what was sent: `response.names[i]` answers `request.names[i]`.
 */
export function mergeResolve(answers, request, response) {
  if (!response || typeof response !== 'object') return answers;
  const codes = response.codes && typeof response.codes === 'object' ? response.codes : {};
  for (const code of request.codes || []) if (codes[code]) answers.codes[code] = codes[code] === 'found' ? 'found' : 'not_found';
  const names = Array.isArray(response.names) ? response.names : [];
  (request.names || []).forEach((n, i) => {
    const answer = names[i];
    if (!answer || typeof answer.match !== 'string') return;
    const kept = { match: answer.match };
    if (typeof answer.regcode === 'string') kept.regcode = answer.regcode;
    if (Number.isFinite(answer.count)) kept.count = answer.count;
    answers.names[readingKey(n.form, n.name)] = kept;
  });
  const companies = response.companies && typeof response.companies === 'object' ? response.companies : {};
  for (const [regcode, entry] of Object.entries(companies)) if (entry && typeof entry === 'object') answers.companies[regcode] = entry;
  return answers;
}

/** True when the company is no longer in the register. */
export function isRemoved(company) {
  return Boolean(company) && typeof company.status === 'string' && company.status !== 'REGISTERED';
}
