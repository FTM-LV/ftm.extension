// Shorter timings for the browser tests, honoured by the dev build only, so
// that a test of the open panel's heartbeat does not wait 20 seconds.
//
// The tests write them into chrome.storage.session (key "devTiming") through
// DevTools. Nothing in the extension writes them; web pages have no access to
// extension storage, and page scripts none to session storage (Chrome opens
// it to the extension's own pages and worker only). The staging and
// production builds never use them: there the panel's heartbeat is 20 seconds
// and the background's floors are the fixed ones (account.js).

export const DEV_TIMING_KEY = 'devTiming';

/**
 * The stored timings, for the dev build; null for every other build or when
 * nothing usable is stored.
 * @param {string} environment ENVIRONMENT from shared/config.js
 * @param {any} stored
 * @returns {{heartbeatMs?: number, checkFloorMs?: number}|null}
 */
export function devTiming(environment, stored) {
  if (environment !== 'dev' || !stored || typeof stored !== 'object') return null;
  const within = (value, min) => (Number.isFinite(value) && value >= min && value <= 10 * 60 * 1000 ? value : undefined);
  const out = { heartbeatMs: within(stored.heartbeatMs, 50), checkFloorMs: within(stored.checkFloorMs, 0) };
  return out.heartbeatMs === undefined && out.checkFloorMs === undefined ? null : out;
}
