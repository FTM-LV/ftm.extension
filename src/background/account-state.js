// The account as a small state machine: signed out, signing in, signed in.
// Pure: `reduce(state, event)` returns the next state, and the panel draws
// whatever state it is given. Kept in chrome.storage.local (key "account") so
// that the panel can show who is signed in at once after a browser restart.
//
//   signed_out ──start──► signing_in ──signed_in──► signed_in
//        ▲                   │ cancelled, denied,        │ me (refreshed), problem
//        │                   │ unavailable, error        │
//        └───────────────────┘                           │
//        └── signed_out (by the person), revoked, access_lost ─┘
//
// `reason` says why the last sign-in or session ended, shown once in the
// panel: cancelled (the window was closed), denied (refused on the consent
// page), unavailable (FTM could not be reached), error, revoked (the
// connection was removed on the website, or expired), access_lost (no longer
// a member of the workspace, or the account is disabled), signed_out (the
// person signed out). `problem` is a passing trouble while signed in (FTM
// unavailable, too many requests); the session stays.

import { PENDING_TTL_MS } from './oauth.js';

export const ACCOUNT_KEY = 'account';

const REASONS = new Set(['cancelled', 'denied', 'unavailable', 'error', 'revoked', 'access_lost', 'signed_out']);
const PROBLEMS = new Set(['unavailable', 'rate_limited']);

/** @returns {{status: 'signed_out'|'signing_in'|'signed_in', reason: string|null, me: object|null, meAt: number, problem: string|null, since: number}} */
export function initialAccount() {
  return { status: 'signed_out', reason: null, me: null, meAt: 0, problem: null, since: 0 };
}

/**
 * The `me` answer as the extension keeps it, or null when it is not one.
 * Only what the panel shows and what decides the features is kept.
 */
export function readMe(body) {
  if (!body || typeof body !== 'object') return null;
  const account = body.account && typeof body.account.email === 'string' ? { email: body.account.email } : null;
  const workspace = body.workspace && typeof body.workspace.id === 'string' ? { id: body.workspace.id, name: typeof body.workspace.name === 'string' ? body.workspace.name : '' } : null;
  if (!account || !workspace) return null;
  const plan = body.plan && typeof body.plan === 'object' ? { code: String(body.plan.code || ''), name: String(body.plan.name || ''), paid: body.plan.paid === true } : { code: '', name: '', paid: false };
  const can = body.can && typeof body.can === 'object' ? body.can : {};
  // null: the member may not see the workspace's monitoring.
  const m = body.monitoring && typeof body.monitoring === 'object' ? body.monitoring : null;
  const count = (v) => (Number.isFinite(v) && v >= 0 ? Math.floor(v) : null);
  return {
    account,
    workspace,
    plan,
    can: { monitor: can.monitor === true, own_sites: can.own_sites === true, changes: can.changes === true },
    monitoring: m ? { used: count(m.used) ?? 0, limit: count(m.limit) } : null,
  };
}

/**
 * @param {ReturnType<typeof initialAccount>} state
 * @param {{type: string, [key: string]: any}} event
 *   start; cancelled | denied | unavailable | error (the sign-in failed);
 *   signed_in {me, at}; me {me, at}; problem {problem}; revoked; access_lost;
 *   signed_out; dismiss (the notice was read); usage {monitoring}
 * @param {number} [now]
 */
export function reduce(state, event, now = Date.now()) {
  const s = { ...initialAccount(), ...(state || {}) };
  const type = event && event.type;
  switch (type) {
    case 'start':
      if (s.status === 'signed_in') return s;
      return { ...initialAccount(), status: 'signing_in', since: now };
    case 'cancelled':
    case 'denied':
    case 'unavailable':
    case 'error':
      if (s.status === 'signing_in') return { ...initialAccount(), reason: type };
      if (s.status === 'signed_in' && type === 'unavailable') return { ...s, problem: 'unavailable' };
      return s;
    case 'signed_in': {
      if (s.status === 'signed_in') return s;
      const me = readMe(event.me);
      if (!me) return { ...initialAccount(), reason: 'error' };
      return { ...initialAccount(), status: 'signed_in', me, meAt: event.at || now, since: now };
    }
    case 'me': {
      if (s.status !== 'signed_in') return s;
      const me = readMe(event.me);
      return me ? { ...s, me, meAt: event.at || now, problem: null } : s;
    }
    case 'usage': {
      if (s.status !== 'signed_in' || !event.monitoring || !s.me.monitoring) return s;
      const used = Number.isFinite(event.monitoring.used) ? event.monitoring.used : s.me.monitoring.used;
      const limit = event.monitoring.limit === null || Number.isFinite(event.monitoring.limit) ? event.monitoring.limit : s.me.monitoring.limit;
      return { ...s, me: { ...s.me, monitoring: { used, limit } } };
    }
    case 'problem':
      if (s.status !== 'signed_in') return s;
      return { ...s, problem: PROBLEMS.has(event.problem) ? event.problem : null };
    case 'revoked':
    case 'access_lost':
    case 'signed_out':
      return { ...initialAccount(), reason: type };
    case 'dismiss':
      return { ...s, reason: null };
    default:
      return s;
  }
}

/**
 * The state as it stands now: a sign-in that never came back (the panel was
 * closed while the window was open) counts as signed out after ten minutes;
 * anything unreadable is signed out.
 */
export function current(state, now = Date.now()) {
  const s = { ...initialAccount(), ...(state && typeof state === 'object' ? state : {}) };
  if (!['signed_out', 'signing_in', 'signed_in'].includes(s.status)) return initialAccount();
  if (s.reason !== null && !REASONS.has(s.reason)) s.reason = null;
  if (s.status === 'signing_in' && now - s.since > PENDING_TTL_MS) return initialAccount();
  if (s.status === 'signed_in' && !readMe(s.me)) return initialAccount();
  return s;
}

/** What the account allows, from the latest `me`. */
export function entitlements(state) {
  const signedIn = Boolean(state && state.status === 'signed_in' && state.me);
  const can = signedIn ? state.me.can : {};
  return { signedIn, monitor: signedIn && can.monitor === true, ownSites: signedIn && can.own_sites === true, changes: signedIn && can.changes === true };
}
