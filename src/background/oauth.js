// Signing in to FTM (docs/api-contract.md section 4): OAuth 2.1 authorization
// code with PKCE, as a public client without a secret. Pure functions over
// strings and an injected Web Crypto, so the tests run them in Node.
//
// The flow, and who does what:
// 1. The background creates a code_verifier and a state (newSignIn) and keeps
//    them in session storage; the side panel opens the authorize address in
//    Chrome's sign-in window (chrome.identity.launchWebAuthFlow), because a
//    page stays alive as long as the person looks at it.
// 2. FTM's consent page sends the browser back to
//    https://<extension id>.chromiumapp.org/oauth?code=…&state=…&iss=…, which
//    Chrome hands to the panel without loading it; the panel passes the
//    address to the background.
// 3. The background checks it (readRedirect) and exchanges the code
//    (tokens.js). Nothing else in the extension sees a token.

import { CLIENT_ID } from '../shared/config.js';

export { CLIENT_ID };
export const SCOPE = 'identity:read monitoring:read monitoring:write';
export const REDIRECT_PATH = 'oauth';
/** A sign-in that has not come back within ten minutes is void (FTM's consent requests last as long). */
export const PENDING_TTL_MS = 10 * 60 * 1000;

/** The resource the extension's tokens are for: the account endpoints only. */
export function resourceOf(base) {
  return `${base}/api/v1/ext`;
}

/** Bytes as base64url without padding (RFC 4648 section 5). */
export function base64url(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** `size` random bytes as base64url: 32 bytes give the 43 characters PKCE asks for at least. */
export function randomString(crypto, size = 32) {
  return base64url(crypto.getRandomValues(new Uint8Array(size)));
}

/** The S256 code challenge: base64url(SHA-256(verifier)). */
export async function challengeFor(crypto, verifier) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64url(new Uint8Array(digest));
}

/** The authorize address, exactly as the contract lists it. */
export function authorizeUrl({ base, redirectUri, challenge, state }) {
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: CLIENT_ID,
    redirect_uri: redirectUri,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
    resource: resourceOf(base),
    scope: SCOPE,
  });
  return `${base}/oauth/authorize?${params}`;
}

/**
 * A new sign-in: what to keep until the browser comes back, and where to send it.
 * @returns {Promise<{pending: {state: string, verifier: string, redirectUri: string, at: number}, url: string}>}
 */
export async function newSignIn({ crypto, base, redirectUri, now }) {
  const verifier = randomString(crypto, 32);
  const state = randomString(crypto, 16);
  const challenge = await challengeFor(crypto, verifier);
  return { pending: { state, verifier, redirectUri, at: now }, url: authorizeUrl({ base, redirectUri, challenge, state }) };
}

/**
 * The address the sign-in window came back to, checked against the sign-in
 * the background started.
 *
 * @returns {{kind: 'code', code: string} | {kind: 'denied'|'unavailable'|'error', why: string}}
 *   `denied`: the person refused on the consent page; `unavailable`: FTM said
 *   it cannot answer now; `error`: anything else (a stale or foreign answer,
 *   a wrong issuer), which is never acted on.
 */
export function readRedirect(address, pending, { base, now }) {
  if (!pending || typeof pending.state !== 'string') return { kind: 'error', why: 'no sign-in was started' };
  if (now - pending.at > PENDING_TTL_MS) return { kind: 'error', why: 'the sign-in took longer than ten minutes' };
  let url;
  try {
    url = new URL(address);
  } catch {
    return { kind: 'error', why: 'not an address' };
  }
  const expected = new URL(pending.redirectUri);
  if (url.origin !== expected.origin || url.pathname !== expected.pathname) return { kind: 'error', why: 'not the redirect address' };
  const q = url.searchParams;
  if (q.get('state') !== pending.state) return { kind: 'error', why: 'state does not match' };
  // RFC 9207: when FTM names the issuer, it must be the API host this build talks to.
  const iss = q.get('iss');
  if (iss !== null && iss.replace(/\/+$/, '') !== base) return { kind: 'error', why: 'issuer does not match' };
  const error = q.get('error');
  if (error === 'access_denied') return { kind: 'denied', why: error };
  if (error === 'temporarily_unavailable' || error === 'server_error') return { kind: 'unavailable', why: error };
  if (error) return { kind: 'error', why: error };
  const code = q.get('code');
  if (!code) return { kind: 'error', why: 'no code' };
  return { kind: 'code', code };
}

/**
 * Why Chrome's sign-in window ended without an answer, from its error
 * message: the person closed it, or the authorize page did not load (FTM
 * unreachable, or an HTTP error such as 503).
 * @returns {'cancelled'|'unavailable'|'error'}
 */
export function flowFailure(message) {
  const text = String(message || '');
  if (/did not approve/i.test(text)) return 'cancelled';
  if (/could not be loaded|ERR_|net::/i.test(text)) return 'unavailable';
  return 'error';
}
