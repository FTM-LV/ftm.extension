// The extension's tokens (docs/api-contract.md section 4), held by the
// background service worker alone: the side panel and the page script never
// see one.
//
// - The refresh token is kept in chrome.storage.local (it must survive a
//   browser restart), the access token in chrome.storage.session (memory
//   only). The background closes local storage to page scripts
//   (setAccessLevel), so neither is readable from a web page's process.
// - Renewal happens in one place at a time. Every renewal returns a new
//   refresh token and the old one stops working; using an old one again
//   revokes the whole grant. So: one renewal in flight per worker (callers
//   share it), the new refresh token is written to storage before the new
//   access token, and both are written before the call that asked for them
//   gets its answer. A worker stopped at any point then restarts with a
//   refresh token the server still accepts, except in one case nothing on
//   this side can cover: stopped after FTM rotated the token and before the
//   answer arrived. The next renewal then reuses the old token, FTM revokes
//   the grant, and the person is told they were signed out.
// - Only one service worker of an extension runs at a time, so there is no
//   second renewer to race with; the panel and page script ask the worker.
// - Every request here goes to <API host>/oauth/… (token-rule.js).

import { assertTokenTarget } from './token-rule.js';
import { CLIENT_ID, resourceOf } from './oauth.js';
import { retryAfterMs } from './api.js';

export const REFRESH_KEY = 'auth';
export const ACCESS_KEY = 'token';
/** An access token this close to its end is renewed before use. */
export const EARLY_MS = 60 * 1000;
const TIMEOUT_MS = 15000;

/**
 * @param {{
 *   local: {get: Function, set: Function, remove: Function},
 *   session: {get: Function, set: Function, remove: Function},
 *   fetch: Function, base: string, version?: string, now?: () => number,
 * }} deps
 */
export function createTokens({ local, session, fetch, base, version = '0', now = () => Date.now() }) {
  let inflight = null;
  // Bumped by every forget(): a renewal that started before a sign-out must not store its answer.
  let generation = 0;

  async function stored() {
    const [l, s] = await Promise.all([local.get(REFRESH_KEY), session.get(ACCESS_KEY)]);
    const auth = l && l[REFRESH_KEY];
    const token = s && s[ACCESS_KEY];
    return {
      refresh: auth && typeof auth.refresh === 'string' ? auth.refresh : null,
      scope: auth && typeof auth.scope === 'string' ? auth.scope : '',
      access: token && typeof token.access === 'string' && typeof token.expiresAt === 'number' ? token : null,
    };
  }

  /** POST a form to /oauth/<path>. @returns {Promise<{status: number, body: object|null, headers?: object}>} status 0: no answer */
  async function post(path, form) {
    const url = `${base}/oauth/${path}`;
    assertTokenTarget(url, base);
    let response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: { 'X-FTM-Client': `extension/${version} (chrome)` },
        body: new URLSearchParams(form),
        credentials: 'omit',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      return { status: 0, body: null };
    }
    let body = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    return { status: response.status, body, headers: response.headers };
  }

  /** A token answer: what to store, or null when it is not one. */
  function readTokens(body) {
    if (!body || typeof body.access_token !== 'string' || typeof body.refresh_token !== 'string' || !body.access_token || !body.refresh_token) return null;
    if (body.token_type && String(body.token_type).toLowerCase() !== 'bearer') return null;
    const seconds = Number.isFinite(body.expires_in) && body.expires_in > 0 ? body.expires_in : 3600;
    return { access: body.access_token, refresh: body.refresh_token, scope: typeof body.scope === 'string' ? body.scope : '', expiresAt: now() + seconds * 1000 };
  }

  /** The failure of a token request, in the extension's words. */
  function failure(result) {
    if (result.status === 0) return { ok: false, kind: 'unavailable' };
    if (result.status >= 500) {
      // Sign-in paused on the server may say when to try again; the open panel's checks wait for it.
      const header = result.headers && result.headers.get('Retry-After');
      return header ? { ok: false, kind: 'unavailable', retryAt: now() + retryAfterMs(header, now(), 60) } : { ok: false, kind: 'unavailable' };
    }
    if (result.status === 429) return { ok: false, kind: 'rate_limited', retryAt: now() + retryAfterMs(result.headers && result.headers.get('Retry-After'), now(), 60) };
    return { ok: false, kind: 'rejected', error: result.body && typeof result.body.error === 'string' ? result.body.error : '' };
  }

  /**
   * Store a new pair: the refresh token first, so that a worker stopped
   * between the two writes still holds a refresh token FTM accepts.
   * Nothing is stored when a sign-out happened since `since`.
   */
  async function keep(tokens, since) {
    if (generation !== since) return false;
    await local.set({ [REFRESH_KEY]: { refresh: tokens.refresh, scope: tokens.scope, at: now() } });
    await session.set({ [ACCESS_KEY]: { access: tokens.access, expiresAt: tokens.expiresAt } });
    if (generation !== since) {
      // Signed out while writing: undo.
      await Promise.all([local.remove(REFRESH_KEY), session.remove(ACCESS_KEY)]);
      return false;
    }
    return true;
  }

  async function forget() {
    generation++;
    await Promise.all([local.remove(REFRESH_KEY), session.remove(ACCESS_KEY)]);
  }

  /**
   * A new access token from the refresh token. One at a time: a second
   * caller gets the renewal already in flight. With `rejected` (an access
   * token FTM answered 401 to), a token stored since then is used without
   * renewing again.
   * @returns {Promise<{ok: true, access: string} | {ok: false, kind: 'signed_out'|'revoked'|'unavailable'|'rate_limited', retryAt?: number}>}
   */
  function renew(rejected) {
    if (inflight) return inflight;
    inflight = (async () => {
      const since = generation;
      const { refresh, access } = await stored();
      if (!refresh) return { ok: false, kind: 'signed_out' };
      if (rejected && access && access.access !== rejected && access.expiresAt - EARLY_MS > now()) return { ok: true, access: access.access };
      const result = await post('token', { grant_type: 'refresh_token', refresh_token: refresh, client_id: CLIENT_ID });
      const tokens = result.status === 200 ? readTokens(result.body) : null;
      if (!tokens) {
        const fail = result.status === 200 ? { ok: false, kind: 'unavailable' } : failure(result);
        if (fail.kind !== 'rejected') return fail;
        // invalid_grant and the like: the grant is gone (revoked on the website, or a reused token).
        if (generation === since) await forget();
        return { ok: false, kind: 'revoked' };
      }
      if (!(await keep(tokens, since))) {
        // Signed out meanwhile: the new token is not kept, and FTM is asked to drop it.
        post('revoke', { token: tokens.refresh, client_id: CLIENT_ID }).catch(() => {});
        return { ok: false, kind: 'signed_out' };
      }
      return { ok: true, access: tokens.access };
    })().finally(() => {
      inflight = null;
    });
    return inflight;
  }

  return {
    /** Whether a refresh token is stored (the person is signed in on this browser). */
    async signedIn() {
      return Boolean((await stored()).refresh);
    },

    /** The granted scope, as FTM answered it. */
    async scope() {
      return (await stored()).scope;
    },

    /**
     * An access token to use now: the stored one while it has more than a
     * minute left, otherwise a renewed one.
     * @returns {Promise<{ok: true, access: string} | {ok: false, kind: string, retryAt?: number}>}
     */
    async accessToken() {
      const { refresh, access } = await stored();
      if (!refresh) return { ok: false, kind: 'signed_out' };
      if (access && access.expiresAt - EARLY_MS > now()) return { ok: true, access: access.access };
      return renew();
    },

    renew,

    /**
     * Exchange the code of a finished sign-in for the first pair of tokens.
     * @returns {Promise<{ok: true, scope: string} | {ok: false, kind: 'unavailable'|'rate_limited'|'rejected', error?: string}>}
     */
    async exchange({ code, verifier, redirectUri }) {
      const since = generation;
      const result = await post('token', {
        grant_type: 'authorization_code',
        code,
        code_verifier: verifier,
        client_id: CLIENT_ID,
        redirect_uri: redirectUri,
        resource: resourceOf(base),
      });
      const tokens = result.status === 200 ? readTokens(result.body) : null;
      if (!tokens) return result.status === 200 ? { ok: false, kind: 'unavailable' } : failure(result);
      if (!(await keep(tokens, since))) return { ok: false, kind: 'rejected', error: 'signed out meanwhile' };
      return { ok: true, scope: tokens.scope };
    },

    /**
     * Sign out: forget both tokens first (so nothing can use them again,
     * whatever happens next), then ask FTM to revoke the grant. The answer
     * does not matter.
     */
    async signOut() {
      const { refresh } = await stored();
      await forget();
      if (refresh) await post('revoke', { token: refresh, client_id: CLIENT_ID });
    },

    /** Forget both tokens without telling FTM (FTM already refused them). */
    forget,
  };
}
