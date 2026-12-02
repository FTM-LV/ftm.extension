// FTM's answers for the page script and the panel: from the session cache
// where possible, the rest in one request; cards one company at a time;
// typed searches and selections. Chrome-free, so the tests run it with a
// stand-in cache and API.

import { readingKey } from '../detect.js';
import { MAX_TTL_MS } from './cache.js';
import { mergeResolve, emptyAnswers } from '../shared/present.js';
import { classifyQuery } from '../shared/query.js';

const codeKey = (code) => 'r:c:' + code;
const nameKey = (form, name) => 'r:n:' + readingKey(form, name);
const cardKey = (regcode) => 'card:' + regcode;

/**
 * @param {{cache: import('./cache.js').SessionCache, api: ReturnType<import('./api.js').createApi>}} deps
 */
export function createAnswers({ cache, api }) {
  /**
   * Answers for these numbers and names: from the cache where possible, the
   * rest in one request. `error` says why some are missing.
   * @returns {Promise<{answers: object, error: object|null}>}
   */
  async function resolve(request) {
    const codes = (Array.isArray(request.codes) ? request.codes : []).filter((c) => typeof c === 'string' && /^\d{11}$/.test(c)).slice(0, 50);
    const names = (Array.isArray(request.names) ? request.names : [])
      .filter((n) => n && typeof n.form === 'string' && typeof n.name === 'string' && n.name.length <= 120)
      .slice(0, 50)
      .map((n) => ({ form: n.form, name: n.name }));

    const answers = emptyAnswers();
    const cached = await cache.get([...codes.map(codeKey), ...names.map((n) => nameKey(n.form, n.name))]);
    const missing = { codes: [], names: [] };
    for (const code of codes) {
      const hit = cached.get(codeKey(code));
      if (!hit) missing.codes.push(code);
      else {
        answers.codes[code] = hit.a;
        if (hit.co) answers.companies[code] = hit.co;
      }
    }
    for (const n of names) {
      const hit = cached.get(nameKey(n.form, n.name));
      if (!hit) missing.names.push(n);
      else {
        answers.names[readingKey(n.form, n.name)] = hit.a;
        if (hit.co && hit.a.regcode) answers.companies[hit.a.regcode] = hit.co;
      }
    }
    if (!missing.codes.length && !missing.names.length) return { answers, error: null };

    // Name lookups paused by the server (503 name_lookup_unavailable): numbers still go.
    let error = null;
    const namesBlocked = missing.names.length ? await api.namesBlocked() : null;
    if (namesBlocked) {
      error = { kind: 'names_unavailable', retryAt: namesBlocked.until };
      missing.names = [];
      if (!missing.codes.length) return { answers, error };
    }

    const result = await api.resolve(missing);
    if (!result.ok) return { answers, error: result.error };
    const fresh = mergeResolve(emptyAnswers(), result.request, result.body);
    const entries = [];
    for (const code of result.request.codes) {
      const a = fresh.codes[code];
      if (!a) continue;
      answers.codes[code] = a;
      const co = a === 'found' ? fresh.companies[code] : undefined;
      if (co) answers.companies[code] = co;
      entries.push([codeKey(code), { a, co }, MAX_TTL_MS]);
    }
    for (const n of result.request.names) {
      const key = readingKey(n.form, n.name);
      const a = fresh.names[key];
      if (!a) continue;
      answers.names[key] = a;
      const co = a.regcode ? fresh.companies[a.regcode] : undefined;
      if (co) answers.companies[a.regcode] = co;
      entries.push([nameKey(n.form, n.name), { a, co }, MAX_TTL_MS]);
    }
    if (entries.length) await cache.set(entries);
    return { answers, error };
  }

  const cardsInFlight = new Map();

  /** One company's card. @returns {Promise<{card?: object, error?: object}>} */
  async function card(regcode) {
    if (typeof regcode !== 'string' || !/^\d{9,11}$/.test(regcode)) return { error: { kind: 'error' } };
    const cached = (await cache.get([cardKey(regcode)])).get(cardKey(regcode));
    if (cached) return cached.notFound ? { error: { kind: 'not_found' } } : { card: cached.card };
    if (!cardsInFlight.has(regcode)) {
      const request = (async () => {
        const result = await api.card(regcode);
        if (result.ok) {
          await cache.set([[cardKey(regcode), { card: result.body }, result.maxAge]]);
          return { card: result.body };
        }
        if (result.status === 404) {
          await cache.set([[cardKey(regcode), { notFound: true }, result.maxAge]]);
          return { error: { kind: 'not_found' } };
        }
        return { error: result.error };
      })().finally(() => cardsInFlight.delete(regcode));
      cardsInFlight.set(regcode, request);
    }
    return cardsInFlight.get(regcode);
  }

  /**
   * A search typed in the panel or a selection: a number or a legal form with
   * a name is looked up; anything else is for the FTM search.
   * @returns {Promise<object>} {kind: 'company', regcode, company, match} |
   *   {kind: 'ambiguous', form, name, count} | {kind: 'none'} | {kind: 'text'} | {kind: 'error', error}
   */
  async function lookup(text) {
    const q = classifyQuery(text);
    if (q.kind === 'text') return { kind: 'text', text: q.text };
    if (q.kind === 'code') {
      const { answers, error } = await resolve({ codes: [q.code], names: [] });
      const a = answers.codes[q.code];
      if (a === 'found') return { kind: 'company', regcode: q.code, company: answers.companies[q.code] || null, match: 'found' };
      if (a === 'not_found') return { kind: 'none', query: q.code };
      return { kind: 'error', error: error || { kind: 'error' } };
    }
    const { answers, error } = await resolve({ codes: [], names: q.names });
    let answered = false;
    for (const n of q.names) {
      const a = answers.names[readingKey(n.form, n.name)];
      if (!a) continue;
      answered = true;
      if (a.match === 'exact' || a.match === 'removed') return { kind: 'company', regcode: a.regcode, company: answers.companies[a.regcode] || null, match: a.match };
      if (a.match === 'ambiguous') return { kind: 'ambiguous', form: n.form, name: n.name, count: a.count || 0 };
    }
    if (answered) return { kind: 'none', query: text };
    return { kind: 'error', error: error || { kind: 'error' } };
  }

  return { resolve, card, lookup };
}
