// Where the extension's tokens may go: the API host of the build, and on it
// only the authorization server (/oauth/…) and the account endpoints
// (/api/v1/ext/…). Every request that carries a token or a refresh token is
// checked against this rule before it is sent; the company endpoints
// (resolve, card) are sent by api.js, which has no access to tokens at all.

/**
 * @param {string} url the request address
 * @param {string} base the build's API origin (shared/config.js API_BASE)
 * @returns {boolean}
 */
export function tokenMayGoTo(url, base) {
  let target;
  let api;
  try {
    target = new URL(url);
    api = new URL(base);
  } catch {
    return false;
  }
  if (target.origin !== api.origin || target.username || target.password) return false;
  // Paths are compared after URL parsing, so "/api/v1/ext/../com" cannot slip through.
  return target.pathname.startsWith('/oauth/') || target.pathname.startsWith('/api/v1/ext/');
}

/** Throws when a token would leave for anywhere else; a bug, never a state the person sees. */
export function assertTokenTarget(url, base) {
  if (!tokenMayGoTo(url, base)) throw new Error(`a token must not be sent to ${url}`);
}
