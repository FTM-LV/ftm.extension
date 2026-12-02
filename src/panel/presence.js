// The open side panel keeps the account current by itself, cheaply, and only
// while a person is plausibly there: a connection removed on the website, a
// plan changed there, companies added or stopped there show in the panel
// without anyone pressing anything (docs/extension.md sections 3 and 12).
//
// Signs that the person is here, and what each does while signed in and
// visible (signed out or hidden: nothing at all, and no timer):
// - The person turns to the panel: it becomes visible, it gets focus, the
//   pointer enters it. The background is asked to check the account at once,
//   at most every 5 seconds.
// - The pointer moves over the panel, a key is pressed in it, the active tab
//   of its window changes: nothing is sent at that moment; the heartbeat is
//   kept going, or started again on its own clock.
// - The heartbeat: every 20 seconds the background is asked to check the
//   account, while the panel is visible, signed in, and the last sign above
//   is less than 5 minutes old. Without one for 5 minutes it stops by itself.
// A page loading in the panel's tab is not a sign of the person (a page can
// reload itself with nobody there), and nothing is ever sent at the moment
// of a page load or a tab switch: a request with the account then never goes
// out in step with a page's own requests, which are anonymous and name that
// page's companies.
// A check answered with a time to wait ("too many requests", or FTM's sign-in
// paused): nothing is asked before that time. Offline: the tick is skipped.
//
// What a check sends is decided in the background (account.js check()): only
// GET /api/v1/ext/me with the access token, nothing about pages or tabs.
//
// Pure: the clock, the timer functions, the visibility, the network state and
// the "check" callback come in as dependencies, so the tests run it on a fake
// clock. One timer at most, and none when there is nothing to do.

/** The heartbeat's interval. */
export const HEARTBEAT_MS = 20 * 1000;
/** No sign of the person for this long: the heartbeat stops. */
export const IDLE_MS = 5 * 60 * 1000;
/** The person turning to the panel asks for a check at once at most this often. */
export const CHECK_FLOOR_MS = 5 * 1000;
/** Pointer moves are counted at most this often. */
export const MOVE_EVERY_MS = 1000;

/** Every kind the panel reports. */
export const SIGNS = ['open', 'visible', 'focus', 'enter', 'move', 'key', 'tab', 'page'];
/** The person turns to the panel: a check at once. */
const AT_ONCE = new Set(['visible', 'focus', 'enter']);
/** Signs of the person ('page' is not one). */
const PERSON = new Set(['open', 'visible', 'focus', 'enter', 'move', 'key', 'tab']);

/**
 * @param {{
 *   check: (reason: 'sign'|'tick') => Promise<{retryAt?: number}|null|undefined>|any,
 *   now?: () => number,
 *   setTimer?: (fn: Function, ms: number) => any,
 *   clearTimer?: (id: any) => void,
 *   visible?: () => boolean,
 *   online?: () => boolean,
 *   heartbeatMs?: number,
 * }} deps
 */
export function createPresence({ check, now = () => Date.now(), setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = (id) => clearTimeout(id), visible = () => true, online = () => true, heartbeatMs = HEARTBEAT_MS }) {
  let signedIn = false;
  let lastSign = -Infinity;
  let lastMove = -Infinity;
  let lastCheck = -Infinity;
  let waitUntil = 0;
  let timer = null;

  const active = () => signedIn && visible() && now() - lastSign < IDLE_MS;

  function stop() {
    if (timer === null) return;
    clearTimer(timer);
    timer = null;
  }

  /**
   * The next tick, on the heartbeat's own clock (a whole number of intervals
   * after the last check, never now), and never before a time to wait.
   * No timer when there is nothing to do.
   */
  function schedule() {
    stop();
    if (!active()) return;
    const t = now();
    const due = Number.isFinite(lastCheck) ? lastCheck + heartbeatMs * (Math.floor((t - lastCheck) / heartbeatMs) + 1) : t + heartbeatMs;
    timer = setTimer(tick, Math.max(0, Math.max(due, waitUntil) - t));
  }

  function tick() {
    timer = null;
    // Hidden, signed out or nobody there for 5 minutes: it stops by itself.
    if (!active()) return;
    if (now() < waitUntil || !online()) {
      schedule();
      return;
    }
    send('tick');
  }

  function send(reason) {
    lastCheck = now();
    schedule();
    let reply;
    try {
      reply = check(reason);
    } catch {
      reply = null;
    }
    Promise.resolve(reply).then(
      (answer) => {
        // A time to wait: nothing is asked before it.
        if (signedIn && answer && Number.isFinite(answer.retryAt) && answer.retryAt > waitUntil) {
          waitUntil = answer.retryAt;
          if (timer !== null) schedule();
        }
      },
      () => {},
    );
  }

  /** Something happened in or around the panel (one of SIGNS). */
  function sign(kind) {
    if (!PERSON.has(kind)) return;
    const t = now();
    if (kind === 'move') {
      if (t - lastMove < MOVE_EVERY_MS) return;
      lastMove = t;
    }
    lastSign = t;
    if (!signedIn || !visible()) return;
    if (AT_ONCE.has(kind) && t - lastCheck >= CHECK_FLOOR_MS && t >= waitUntil && online()) send('sign');
    else if (timer === null) schedule();
  }

  return {
    sign,

    /** The panel's account: signed in or not. Signed in just now means the account was just read. */
    setSignedIn(on) {
      on = Boolean(on);
      if (on === signedIn) return;
      signedIn = on;
      if (on) {
        lastCheck = now();
        schedule();
      } else {
        stop();
        waitUntil = 0;
      }
    },

    /** The panel's document became visible or hidden. */
    visibilityChanged() {
      if (visible()) sign('visible');
      else stop();
    },

    /** Whether a tick is scheduled (for the tests). */
    pending: () => timer !== null,

    stop,
  };
}
