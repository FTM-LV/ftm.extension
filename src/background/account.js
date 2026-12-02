// The signed-in side of the extension, in the background service worker:
// signing in and out, the account's state, the monitored-company list, the
// latest changes, and own automatic sites tied to the plan
// (docs/api-contract.md sections 4 to 6).
//
// What goes to FTM, and when (nothing here carries anything a page showed,
// except the one registration number of a Monitor or Stop click):
// - me: after sign-in; when the side panel opens (at most every 30 seconds);
//   while the panel is open, signed in, in view and used in the last 5
//   minutes, when it asks (check(): when the person turns to the panel, at
//   most every 5 seconds; on its heartbeat every 20 seconds, at most every 15
//   seconds however many panels are open; never at the moment of a page load
//   or a tab switch); when a page needs the account and the last answer is
//   older than 15 minutes. Only the access token goes with it.
// - monitoring/companies (with If-None-Match): after sign-in; a moment after
//   the person's own Monitor or Stop; when the panel opens (at most every 30
//   seconds); when a new `me` answer counts a different number of monitored
//   companies than the last one (added or stopped elsewhere, on the
//   website); otherwise when a page needs it and the copy is older than 15
//   minutes.
// - monitoring/changes: for Monitor and higher, when the panel opens (at
//   most every 30 seconds), and when a new `me` answer shows the monitored
//   count changed, the changes just became available (a plan gained), or
//   their last load failed.
// - PUT / DELETE monitoring/companies/<regcode>: the person's click.
// No timers here: the one timer is the open panel's heartbeat
// (panel/presence.js), and a browser with no panel open, or a panel nobody
// has used for 5 minutes, sends nothing by itself.
//
// Chrome-free: storage, the token store, the API client, the monitored list,
// own sites and the broadcast come in as dependencies, so the tests run it.

import { ACCOUNT_KEY, reduce, current, entitlements, readMe } from './account-state.js';
import { newSignIn, readRedirect, flowFailure } from './oauth.js';
import { STALE_MS } from './monitored.js';
import { readChanges } from '../shared/changes.js';

export const SIGN_IN_KEY = 'signIn';
export const CHANGES_KEY = 'changes';
export const SEEN_KEY = 'changesSeen';
/** The panel opening refreshes what is older than this. */
export const PANEL_FLOOR_MS = 30 * 1000;
/** A sign of the person in the open panel reads `me` again when the last answer (or try) is older than this. */
export const SIGN_FLOOR_MS = 5 * 1000;
/** The open panel's heartbeat reads `me` again when the last answer (or try) is older than this: several open panels share one request. */
export const HEARTBEAT_FLOOR_MS = 15 * 1000;
export const CHANGES_LIMIT = 20;
/** After a Monitor or Stop, the list is fetched again this much later (several clicks share one fetch). */
const AFTER_CHANGE_MS = 1500;

/**
 * @param {{
 *   local: object, session: object,
 *   tokens: ReturnType<import('./tokens.js').createTokens>,
 *   ext: ReturnType<import('./ext-api.js').createExtApi>,
 *   monitored: import('./monitored.js').MonitoredList,
 *   ownSites: ReturnType<import('./own-sites.js').createOwnSites>,
 *   crypto: Crypto, base: string, redirectUri: () => string,
 *   broadcast?: (what: {account?: boolean, monitored?: boolean}) => void,
 *   now?: () => number, schedule?: (fn: Function, ms: number) => any,
 * }} deps
 */
export function createAccount({ local, session, tokens, ext, monitored, ownSites, crypto, base, redirectUri, broadcast = () => {}, now = () => Date.now(), schedule = (fn, ms) => setTimeout(fn, ms) }) {
  let queue = Promise.resolve();
  const flights = new Map();
  let afterChange = null;
  // When the panel's last check asked FTM, answered or not (memory only: a restarted worker may ask once more).
  let checkedAt = -Infinity;

  /** One flight per name: callers while it runs share it. */
  function once(name, fn) {
    if (!flights.has(name)) flights.set(name, Promise.resolve().then(fn).finally(() => flights.delete(name)));
    return flights.get(name);
  }

  async function state() {
    const saved = await local.get(ACCOUNT_KEY);
    return current(saved && saved[ACCOUNT_KEY], now());
  }

  /** Apply an event to the stored state, one at a time: the state before and after. */
  function apply(event) {
    const run = queue.then(async () => {
      const prev = await state();
      const next = reduce(prev, event, now());
      await local.set({ [ACCOUNT_KEY]: next });
      return { prev, next };
    });
    queue = run.catch(() => {});
    return run;
  }

  function dispatch(event) {
    return apply(event).then(({ next }) => next);
  }

  async function clearData() {
    await Promise.all([monitored.clear(), session.remove(CHANGES_KEY), local.remove(SEEN_KEY)]);
  }

  /** The session ended from FTM's side or by the person: forget everything the account brought. */
  async function endSession(reason) {
    if (reason === 'revoked') await tokens.forget();
    else await tokens.signOut();
    await clearData();
    await ownSites.entitlementEnded();
    await dispatch({ type: reason });
    broadcast({ account: true, monitored: true });
  }

  /** Act on what an account call answered; returns the answer. */
  async function handle(result) {
    if (result.ok) return result;
    if (['revoked', 'signed_out', 'access_lost'].includes(result.kind)) {
      // Already ended (the person signed out while this request was on its way): the reason stays theirs.
      if ((await state()).status !== 'signed_in') return result;
      await endSession(result.kind === 'access_lost' ? 'access_lost' : 'revoked');
    } else if (result.kind === 'unavailable' || result.kind === 'rate_limited') {
      // Told once: a heartbeat failing again and again does not make the panel draw anything again.
      const { prev, next } = await apply({ type: 'problem', problem: result.kind });
      if (prev.problem !== next.problem) broadcast({ account: true });
    } else if (result.kind === 'plan_required' || result.kind === 'forbidden') refreshMe({ force: true });
    return result;
  }

  // --- refreshing ------------------------------------------------------------------

  /**
   * Read `me` again and follow what it shows: rights, plan, and the number of
   * monitored companies. A different number than the last answer (the
   * person's own Monitor or Stop has already brought the stored one up to
   * date) means companies were added or stopped elsewhere: the list is
   * fetched again, and the changes when the account may see them. Changes
   * that just became available (a plan gained), or whose last load failed,
   * are fetched once. A change elsewhere that leaves the number the same
   * (one added, one stopped) is not seen here; the panel opening and the
   * 15-minute rule bring the list up to date then.
   * @returns {Promise<object|null>} the answer, or null when nothing was asked
   */
  function refreshMe({ force = false, maxAge = STALE_MS } = {}) {
    return once('me', async () => {
      const start = await state();
      if (start.status !== 'signed_in') return null;
      if (!force && now() - start.meAt < maxAge) return null;
      const result = await handle(await ext.me());
      if (!result.ok || !readMe(result.body)) return result;
      // Compared with the state just before this answer is stored, not before it was asked:
      // a Monitor or Stop answered meanwhile has updated the count already.
      const { prev: before, next: after } = await apply({ type: 'me', me: result.body, at: now() });
      // Signed out while the answer was on its way: nothing to follow.
      if (before.status !== 'signed_in' || after.status !== 'signed_in') return result;
      const was = entitlements(before);
      const is = entitlements(after);
      if (was.ownSites && !is.ownSites) await ownSites.entitlementEnded();
      else if (is.ownSites !== was.ownSites) await ownSites.sync(is.ownSites);
      if (!is.changes) await session.remove(CHANGES_KEY);
      const otherWorkspace = before.me.workspace.id !== after.me.workspace.id;
      if (otherWorkspace) await clearData();
      // Told only when something the panel shows changed: a heartbeat that finds nothing new draws nothing.
      if (otherWorkspace || before.problem !== after.problem || JSON.stringify(before.me) !== JSON.stringify(after.me)) broadcast({ account: true });
      const listMoved = otherWorkspace || countMoved(before.me.monitoring, after.me.monitoring);
      if (listMoved) await refreshMonitored({ force: true });
      // The changes: for other companies, newly available, or the last load failed (FTM answers again now).
      if (is.changes && (listMoved || !was.changes || (await changesFailed(after.me.workspace.id)))) await refreshChanges({ force: true });
      return result;
    });
  }

  /** Whether the last load of the changes for this workspace failed. */
  async function changesFailed(workspace) {
    const saved = (await session.get(CHANGES_KEY))[CHANGES_KEY];
    return Boolean(saved && saved.workspace === workspace && saved.error);
  }

  /** Whether `me` counts a different number of monitored companies, or monitoring became visible or hidden. */
  function countMoved(was, is) {
    if (!was || !is) return Boolean(was) !== Boolean(is);
    return was.used !== is.used;
  }

  function refreshMonitored({ force = false, maxAge = STALE_MS } = {}) {
    return once('monitored', async () => {
      const s = await state();
      if (s.status !== 'signed_in') return;
      // A member who may not see the workspace's monitoring gets no list, and none is kept.
      if (!s.me.monitoring) {
        if ((await monitored.size()) > 0) {
          await monitored.clear();
          broadcast({ monitored: true });
        }
        return;
      }
      const workspace = s.me.workspace.id;
      if (!force && (await monitored.fresh(workspace, maxAge))) return;
      const result = await handle(await ext.companies(await monitored.etagFor(workspace)));
      if (!result.ok) return;
      if (result.status === 304) await monitored.touch();
      else if (await monitored.replace(result.body, result.etag, workspace)) broadcast({ monitored: true, account: true });
    });
  }

  function refreshChanges({ force = false, maxAge = PANEL_FLOOR_MS } = {}) {
    return once('changes', async () => {
      const s = await state();
      if (!entitlements(s).changes) return;
      const saved = (await session.get(CHANGES_KEY))[CHANGES_KEY];
      if (!force && saved && saved.workspace === s.me.workspace.id && now() - saved.at < maxAge) return;
      const result = await handle(await ext.changes(CHANGES_LIMIT));
      const list = result.ok ? readChanges(result.body) : null;
      const entry = list
        ? { list, at: now(), workspace: s.me.workspace.id, error: null }
        : { list: saved && saved.workspace === s.me.workspace.id ? saved.list : [], at: now(), workspace: s.me.workspace.id, error: result.ok ? 'error' : result.kind };
      if (result.kind === 'revoked' || result.kind === 'access_lost' || result.kind === 'signed_out') return;
      await session.set({ [CHANGES_KEY]: entry });
      broadcast({ account: true });
    });
  }

  // --- what the panel shows ----------------------------------------------------------

  async function view() {
    const s = await state();
    const allowed = entitlements(s);
    const out = { status: s.status, reason: s.reason, problem: s.problem, me: s.me, entitled: allowed, monitoredCount: 0, changes: null, ownSites: await ownSites.list() };
    if (allowed.signedIn) out.monitoredCount = await monitored.size();
    if (allowed.changes) {
      const saved = (await session.get(CHANGES_KEY))[CHANGES_KEY];
      const seen = (await local.get(SEEN_KEY))[SEEN_KEY];
      const mine = saved && saved.workspace === s.me.workspace.id ? saved : null;
      out.changes = {
        list: mine ? mine.list : null,
        at: mine ? mine.at : 0,
        error: mine ? mine.error : null,
        seen: seen && seen.workspace === s.me.workspace.id ? { at: seen.at || null, ids: Array.isArray(seen.ids) ? seen.ids : [] } : null,
        limit: CHANGES_LIMIT,
      };
    }
    return out;
  }

  return {
    state,
    view,

    /** Start signing in: the authorize address for the panel to open. */
    async beginSignIn() {
      const s = await state();
      if (s.status === 'signed_in') return { error: 'signed_in' };
      const { pending, url } = await newSignIn({ crypto, base, redirectUri: redirectUri(), now: now() });
      await session.set({ [SIGN_IN_KEY]: pending });
      await dispatch({ type: 'start' });
      broadcast({ account: true });
      return { url };
    },

    /**
     * The sign-in window came back: with the address it ended at, or with
     * Chrome's error message when it ended without one.
     */
    async finishSignIn({ url, error }) {
      const saved = (await session.get(SIGN_IN_KEY))[SIGN_IN_KEY];
      await session.remove(SIGN_IN_KEY);
      const fail = async (type) => {
        await dispatch({ type });
        broadcast({ account: true });
        return view();
      };
      if (!url) return fail(flowFailure(error));
      const answer = readRedirect(url, saved, { base, now: now() });
      if (answer.kind !== 'code') return fail(answer.kind === 'denied' || answer.kind === 'unavailable' ? answer.kind : 'error');
      const exchanged = await tokens.exchange({ code: answer.code, verifier: saved.verifier, redirectUri: saved.redirectUri });
      if (!exchanged.ok) return fail(exchanged.kind === 'unavailable' || exchanged.kind === 'rate_limited' ? 'unavailable' : 'error');
      const me = await ext.me();
      if (!me.ok || !readMe(me.body)) {
        // Signed in at FTM but the account could not be read: do not keep half a session.
        await tokens.signOut();
        return fail(me.kind === 'unavailable' || me.kind === 'rate_limited' ? 'unavailable' : me.kind === 'access_lost' ? 'error' : 'error');
      }
      await clearData();
      const s = await dispatch({ type: 'signed_in', me: me.body, at: now() });
      await ownSites.sync(entitlements(s).ownSites);
      broadcast({ account: true });
      await refreshMonitored({ force: true });
      if (entitlements(s).changes) await refreshChanges({ force: true });
      broadcast({ account: true, monitored: true });
      return view();
    },

    /** The person signed out: revoke at FTM, forget the tokens and what the account brought. */
    async signOut() {
      await endSession('signed_out');
      return view();
    },

    /** The panel showed a notice (why the last session ended); it is not shown again. */
    async dismiss() {
      await dispatch({ type: 'dismiss' });
      return view();
    },

    /** The side panel opened: bring what it shows up to date, sparingly. Does not wait. */
    panelOpened() {
      const work = (async () => {
        const s = await state();
        if (s.status !== 'signed_in') return;
        await refreshMe({ maxAge: PANEL_FLOOR_MS });
        await refreshMonitored({ maxAge: PANEL_FLOOR_MS });
        await refreshChanges({ maxAge: PANEL_FLOOR_MS });
      })();
      work.catch(() => {});
      return work;
    },

    /**
     * The open panel asks to check the account: the person turned to it
     * ('sign') or its heartbeat ticked ('tick'). Only `me` is read, and only when
     * the last answer, or the last try, is older than the floor (5 seconds for
     * a sign, 15 for a tick, so that several open panels share one request).
     * What `me` shows is followed (refreshMe); a sign-in that has ended signs
     * out as anywhere else.
     * @param {'sign'|'tick'} reason
     * @param {number} [floor] the dev build's browser tests pass a shorter one
     * @returns {Promise<{sent: boolean, ok?: boolean, kind?: string, retryAt?: number}>}
     *   `retryAt`: rate-limited, nothing more is sent before then (the panel waits too)
     */
    async check(reason, floor = reason === 'tick' ? HEARTBEAT_FLOOR_MS : SIGN_FLOOR_MS) {
      const s = await state();
      if (s.status !== 'signed_in') return { sent: false };
      if (now() - Math.max(s.meAt, checkedAt) < floor) return { sent: false };
      checkedAt = now();
      const result = await refreshMe({ maxAge: floor });
      if (!result) return { sent: false };
      return result.ok ? { sent: true, ok: true } : { sent: true, ok: false, kind: result.kind, retryAt: result.retryAt };
    },

    /**
     * The monitoring state of a page's companies, matched here. Anything
     * older than 15 minutes is refreshed afterwards (the answer does not wait).
     * @returns {Promise<{signedIn: boolean, canMonitor?: boolean, states?: Record<string, 'direct'|'group'>, usage?: object}>}
     */
    async monitorStates(regcodes) {
      const s = await state();
      if (s.status !== 'signed_in') return { signedIn: false };
      if (!s.me.monitoring) return { signedIn: true, canMonitor: false, states: {}, usage: null };
      const states = await monitored.states(Array.isArray(regcodes) ? regcodes.slice(0, 500) : []);
      if (!(await monitored.fresh(s.me.workspace.id))) refreshMonitored().catch(() => {});
      if (now() - s.meAt >= STALE_MS) refreshMe().catch(() => {});
      return { signedIn: true, canMonitor: s.me.can.monitor, states, usage: s.me.monitoring };
    },

    /**
     * Monitor or Stop, clicked by the person: the one registration number goes to FTM.
     * @returns {Promise<{ok: true, state: 'direct'|'group'|'none', monitoring?: object}
     *   | {ok: false, kind: string, monitoring?: object, retryAt?: number}>}
     */
    async setMonitoring(regcode, on) {
      const s = await state();
      if (s.status !== 'signed_in') return { ok: false, kind: 'signed_out' };
      if (!s.me.can.monitor) return { ok: false, kind: 'forbidden' };
      const result = await handle(await (on ? ext.start(regcode) : ext.stop(regcode)));
      if (result.ok) {
        const next = ['direct', 'group', 'none'].includes(result.body.state) ? result.body.state : on ? 'direct' : 'none';
        await monitored.apply(regcode, next);
        if (result.body.monitoring) await dispatch({ type: 'usage', monitoring: result.body.monitoring });
        broadcast({ account: true, monitored: true });
        // The authoritative list follows a moment later; several clicks share one fetch.
        clearTimeout(afterChange);
        afterChange = schedule(() => refreshMonitored({ force: true }).catch(() => {}), AFTER_CHANGE_MS);
        return { ok: true, state: next, monitoring: result.body.monitoring || s.me.monitoring };
      }
      if (result.kind === 'limit_reached' && result.monitoring) await dispatch({ type: 'usage', monitoring: result.monitoring });
      if (result.kind === 'monitored_by_group') {
        await monitored.apply(regcode, 'group');
        broadcast({ monitored: true });
      }
      const after = await state();
      return { ok: false, kind: result.kind, retryAt: result.retryAt, monitoring: result.monitoring || (after.me && after.me.monitoring) || null };
    },

    /** The person looked at the changes: those up to `at`, and those with these ids, are seen. */
    async changesSeen(at, ids) {
      const s = await state();
      if (s.status !== 'signed_in' || typeof at !== 'string' || !Number.isFinite(Date.parse(at))) return;
      const saved = (await local.get(SEEN_KEY))[SEEN_KEY];
      const mine = saved && saved.workspace === s.me.workspace.id ? saved : null;
      const iso = new Date(Date.parse(at)).toISOString();
      const list = Array.isArray(ids) ? ids.filter((id) => typeof id === 'string' && id.length <= 200).slice(0, 50) : [];
      await local.set({ [SEEN_KEY]: { workspace: s.me.workspace.id, at: mine && mine.at > iso ? mine.at : iso, ids: list } });
    },

    // --- own automatic sites ---------------------------------------------------------

    async ownSiteOn(host) {
      const result = await ownSites.switchOn(host, entitlements(await state()).ownSites);
      broadcast({ account: true });
      return result;
    },

    async ownSiteOff(host) {
      const result = await ownSites.switchOff(host, entitlements(await state()).ownSites);
      broadcast({ account: true });
      return result;
    },

    async ownSiteForget(host) {
      const result = await ownSites.forget(host, entitlements(await state()).ownSites);
      broadcast({ account: true });
      return result;
    },

    /** At every start of the worker: the registration follows the stored entitlement. */
    async start() {
      await ownSites.sync(entitlements(await state()).ownSites);
    },

    // For the tests.
    refreshMe,
    refreshMonitored,
    refreshChanges,
  };
}
