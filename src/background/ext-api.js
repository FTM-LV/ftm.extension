// The account endpoints, <API host>/api/v1/ext/… (docs/api-contract.md
// section 5), called only from the background service worker with the
// access token from tokens.js.
//
// What a request carries: the access token, the extension's version in
// X-FTM-Client, and, for "Monitor" and "Stop", the one registration number
// the person clicked. Nothing a page showed is ever sent with a token
// otherwise: which companies are monitored is fetched as one list and
// matched in the extension (monitored.js).
//
// A 401 renews the access token once and tries again; a second 401 means the
// grant is gone. Every answer is read into a `kind` the account code acts on.
// A 429 pauses every account endpoint until its Retry-After (Backoff 'ext');
// a 5xx with Retry-After only says when to try again (`retryAt`).

import { assertTokenTarget } from './token-rule.js';
import { retryAfterMs } from './api.js';

const TIMEOUT_MS = 15000;
const PREFIX = '/api/v1/ext/';

/**
 * @param {{base: string, version: string, fetch: Function,
 *   tokens: ReturnType<import('./tokens.js').createTokens>,
 *   backoff: import('./api.js').Backoff, now?: () => number}} deps
 */
export function createExtApi({ base, version, fetch, tokens, backoff, now = () => Date.now() }) {
  const common = { credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', redirect: 'error' };

  /**
   * @returns {Promise<{ok: true, status: number, body?: any, etag?: string|null}
   *   | {ok: false, status?: number, kind: string, retryAt?: number, monitoring?: object}>}
   *   kinds: signed_out, revoked, access_lost, forbidden, plan_required,
   *   not_found, limit_reached, monitored_by_group, rate_limited, unavailable, error
   */
  async function call(method, path, { etag } = {}) {
    const url = base + PREFIX + path;
    assertTokenTarget(url, base);
    const blocked = await backoff.blocked('ext');
    if (blocked) return { ok: false, kind: 'rate_limited', retryAt: blocked.until };
    let token = await tokens.accessToken();
    if (!token.ok) return { ok: false, kind: token.kind === 'rejected' ? 'revoked' : token.kind, retryAt: token.retryAt };

    let response;
    for (let attempt = 1; ; attempt++) {
      const headers = { 'X-FTM-Client': `extension/${version} (chrome)`, Authorization: `Bearer ${token.access}` };
      if (etag) headers['If-None-Match'] = etag;
      try {
        response = await fetch(url, { ...common, method, headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
      } catch {
        return { ok: false, kind: 'unavailable' };
      }
      if (response.status !== 401) break;
      if (attempt === 2) {
        // Renewed and still refused: the grant is gone.
        await tokens.forget();
        return { ok: false, status: 401, kind: 'revoked' };
      }
      token = await tokens.renew(token.access);
      if (!token.ok) return { ok: false, status: 401, kind: token.kind === 'unavailable' || token.kind === 'rate_limited' ? token.kind : 'revoked', retryAt: token.retryAt };
    }

    const status = response.status;
    if (status === 304) return { ok: true, status, etag: response.headers.get('ETag') || etag || null };
    let body = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    if (status >= 200 && status < 300) {
      if (body === null) return { ok: false, status, kind: 'unavailable' };
      return { ok: true, status, body, etag: response.headers.get('ETag') };
    }
    const code = body && typeof body.code === 'string' ? body.code : '';
    if (status === 429) {
      const t = now();
      const retryAt = t + retryAfterMs(response.headers.get('Retry-After'), t, 60);
      await backoff.block('ext', retryAt, 'rate_limited');
      return { ok: false, status, kind: 'rate_limited', retryAt };
    }
    if (status === 403) {
      const kind = code === 'workspace_access_lost' ? 'access_lost' : code === 'plan_required' ? 'plan_required' : 'forbidden';
      return { ok: false, status, kind };
    }
    if (status === 404) return { ok: false, status, kind: 'not_found' };
    if (status === 409 && code === 'limit_reached') return { ok: false, status, kind: 'limit_reached', monitoring: body && body.monitoring };
    if (status === 409 && code === 'monitored_by_group') return { ok: false, status, kind: 'monitored_by_group' };
    if (status >= 500) {
      // 503 sign_in_unavailable carries Retry-After: the time is passed on (the open panel's checks
      // wait for it), but nothing is blocked, so the person's own clicks behave as before.
      const header = response.headers.get('Retry-After');
      if (!header) return { ok: false, status, kind: 'unavailable' };
      const t = now();
      return { ok: false, status, kind: 'unavailable', retryAt: t + retryAfterMs(header, t, 60) };
    }
    return { ok: false, status, kind: 'error' };
  }

  const regcodeOk = (regcode) => typeof regcode === 'string' && /^\d{9,11}$/.test(regcode);

  return {
    /** GET me: the account, workspace, plan, rights and monitoring allowance. */
    me: () => call('GET', 'me'),
    /** GET the monitored companies; with `etag`, 304 when nothing changed. */
    companies: (etag) => call('GET', 'monitoring/companies', { etag }),
    /** PUT: start monitoring one company (the person clicked "Monitor"). */
    start: (regcode) => (regcodeOk(regcode) ? call('PUT', `monitoring/companies/${regcode}`) : Promise.resolve({ ok: false, kind: 'error' })),
    /** DELETE: stop monitoring one company (the person clicked "Stop"). */
    stop: (regcode) => (regcodeOk(regcode) ? call('DELETE', `monitoring/companies/${regcode}`) : Promise.resolve({ ok: false, kind: 'error' })),
    /** GET the latest changes, newest first. */
    changes: (limit = 20) => call('GET', `monitoring/changes?limit=${Math.min(50, Math.max(1, Math.floor(limit)))}`),
  };
}
