// The two company endpoints (docs/api-contract.md sections 1 and 2), called only from the
// background service worker, which holds the host permission for the API.
//
// What a request carries: the numbers and names the detector found (resolve)
// or one registration number (card), the extension's version in
// X-FTM-Client, and what every request carries (the network address, the
// browser's User-Agent, the extension's origin). No cookies, no referrer, no
// page address, no identifier of the person or the installation.
//
// Responses are not stored in the browser's HTTP cache (cache: 'no-store'),
// which is on disk: the extension's own cache is in memory (cache.js).
//
// Back-off: a 429 or 503 blocks that endpoint until its Retry-After has
// passed; a 500 or a timeout for ten seconds. While blocked, calls fail at
// once without a request. Nothing is retried automatically.

export const RESOLVE_PATH = '/api/v1/com/registry/resolve';
export const MAX_BODY_BYTES = 16 * 1024;
const TIMEOUT_MS = 15000;
const DEFAULT_BLOCK_SECONDS = 10;
const MAX_BLOCK_SECONDS = 3600;

/** Retry-After (seconds or an HTTP date) as milliseconds from now, between 1 s and 1 h. */
export function retryAfterMs(header, now, fallbackSeconds = DEFAULT_BLOCK_SECONDS) {
  let seconds = fallbackSeconds;
  const value = typeof header === 'string' ? header.trim() : '';
  if (/^\d+$/.test(value)) seconds = Number(value);
  else if (value) {
    const date = Date.parse(value);
    if (Number.isFinite(date)) seconds = Math.ceil((date - now) / 1000);
  }
  return Math.min(MAX_BLOCK_SECONDS, Math.max(1, seconds)) * 1000;
}

/** Cache-Control max-age in milliseconds, or the fallback. */
export function maxAgeMs(header, fallbackMs) {
  const m = /(?:^|,)\s*max-age=(\d+)/i.exec(header || '');
  return m ? Number(m[1]) * 1000 : fallbackMs;
}

/**
 * Cut a resolve request until its JSON fits the contract's 16 KB: names are
 * dropped from the end, where the low-confidence ones are.
 */
export function fitRequest(request) {
  const out = { codes: [...(request.codes || [])].slice(0, 50), names: [...(request.names || [])].slice(0, 50) };
  const size = () => new TextEncoder().encode(JSON.stringify(out)).length;
  while (out.names.length && size() > MAX_BODY_BYTES) out.names.pop();
  while (out.codes.length && size() > MAX_BODY_BYTES) out.codes.pop();
  return out;
}

/**
 * Back-off state per scope ('resolve', 'names', 'card'): until when, and
 * why (rate_limited or unavailable). Kept in session storage so that a
 * restarted service worker still honours it.
 */
export class Backoff {
  constructor(store, now = () => Date.now()) {
    this.store = store;
    this.now = now;
    this.state = null;
  }

  async load() {
    if (this.state) return this.state;
    const saved = await this.store.get('backoff');
    this.state = (saved && saved.backoff) || {};
    return this.state;
  }

  /** Read the state again on the next call (session storage changed elsewhere). */
  reload() {
    this.state = null;
  }

  /** `{until, kind}` while the scope is blocked, otherwise null. */
  async blocked(scope) {
    const entry = (await this.load())[scope];
    return entry && entry.until > this.now() ? entry : null;
  }

  async block(scope, until, kind) {
    const state = await this.load();
    const current = state[scope];
    if (!current || current.until < until) state[scope] = { until, kind };
    await this.store.set({ backoff: state });
  }
}

/**
 * @param {{base: string, version: string, fetch: Function, backoff: Backoff, now?: () => number}} options
 */
export function createApi({ base, version, fetch, backoff, now = () => Date.now() }) {
  const headers = { 'X-FTM-Client': `extension/${version} (chrome)` };
  const common = { credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', redirect: 'error' };

  async function call(scope, path, init) {
    const blocked = await backoff.blocked(scope);
    if (blocked) return { ok: false, status: 0, error: { kind: blocked.kind, retryAt: blocked.until } };
    let response;
    try {
      response = await fetch(base + path, { ...common, ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch {
      return { ok: false, status: 0, error: { kind: 'network' } };
    }
    if (response.ok) {
      try {
        return { ok: true, status: response.status, body: await response.json(), response };
      } catch {
        return { ok: false, status: response.status, error: { kind: 'error' } };
      }
    }
    let code = '';
    try {
      const body = await response.json();
      code = body && typeof body.error === 'string' ? body.error : body && typeof body.code === 'string' ? body.code : '';
    } catch {
      // An error without a JSON body: the status says enough.
    }
    const status = response.status;
    const t = now();
    if (status === 429) {
      const retryAt = t + retryAfterMs(response.headers.get('Retry-After'), t, 60);
      await backoff.block(scope, retryAt, 'rate_limited');
      return { ok: false, status, code, error: { kind: 'rate_limited', retryAt } };
    }
    if (status === 503 && code === 'name_lookup_unavailable') {
      const retryAt = t + retryAfterMs(response.headers.get('Retry-After'), t, 60);
      await backoff.block('names', retryAt, 'names_unavailable');
      return { ok: false, status, code, error: { kind: 'names_unavailable', retryAt } };
    }
    if (status === 503 || status >= 500) {
      const retryAt = t + retryAfterMs(status === 503 ? response.headers.get('Retry-After') : '', t, DEFAULT_BLOCK_SECONDS);
      await backoff.block(scope, retryAt, 'unavailable');
      return { ok: false, status, code, error: { kind: 'unavailable', retryAt } };
    }
    return { ok: false, status, code, response, error: { kind: status === 404 ? 'not_found' : 'error' } };
  }

  return {
    /** POST resolve. `request` is {codes, names}; it is cut to fit 16 KB first. */
    async resolve(request) {
      const body = fitRequest(request);
      const result = await call('resolve', RESOLVE_PATH, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      return { ...result, request: body };
    },

    /** GET card. 9 to 11 digits only; anything else is refused here. */
    async card(regcode) {
      if (!/^\d{9,11}$/.test(String(regcode))) return { ok: false, status: 400, error: { kind: 'error' } };
      const result = await call('card', `/api/v1/com/registry/records/${regcode}/card`, { method: 'GET', headers });
      const cacheControl = result.response ? result.response.headers.get('Cache-Control') : '';
      return { ...result, maxAge: maxAgeMs(cacheControl, result.status === 404 ? 300000 : 3600000) };
    },

    /** `{until, kind}` while name lookups are paused (503 name_lookup_unavailable), otherwise null. */
    namesBlocked() {
      return backoff.blocked('names');
    },
  };
}
