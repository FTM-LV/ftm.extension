// Changes FTM detected in the workspace's monitored companies
// (GET /api/v1/ext/monitoring/changes, docs/api-contract.md section 5), and
// which of them the person has not seen yet.
//
// `type` is the website's change type key. The extension has a label for each
// key the website knows today (ftm.frontend i18n monitoring.types, in the
// website's words) and a general one for any other.
//
// "Seen" is the person's last look: the newest `detected_at` then shown, and
// the `id` of every change then shown when FTM sends ids. With ids, a change
// is new when its id was not among them (so one that FTM detected earlier
// but delivered later still counts); without, when it is newer than the look.

/** The website's change type keys (ftm.frontend i18n/locales/*\/monitoring.json, monitoring.types). */
export const CHANGE_TYPES = Object.freeze([
  'legal_entity', 'legal_status', 'registered_address', 'activities', 'capital', 'directors', 'ownership',
  'beneficial_owners', 'representatives', 'procurations', 'insolvency', 'sanctions', 'securing_measures',
  'reorganizations', 'liquidations', 'branches', 'financial_report', 'notices', 'vat_status', 'taxpayer_rating',
  'activity_suspensions', 'public_benefit', 'tax_payments', 'nace_activities', 'procurement', 'commercial_pledges',
  'insolvency_events', 'filed_documents',
]);
const KNOWN = new Set(CHANGE_TYPES);

/** The message key of a change type's label: changeType_<key>, or changeTypeOther. */
export function changeLabelKey(type) {
  return KNOWN.has(type) ? `changeType_${type}` : 'changeTypeOther';
}

/** The answer's changes, newest first, with anything malformed left out. */
export function readChanges(body) {
  if (!body || !Array.isArray(body.changes)) return null;
  const out = [];
  for (const c of body.changes) {
    if (!c || typeof c !== 'object') continue;
    if (typeof c.regcode !== 'string' || !/^\d{9,11}$/.test(c.regcode)) continue;
    const at = Date.parse(c.detected_at);
    if (!Number.isFinite(at)) continue;
    const change = { regcode: c.regcode, name: typeof c.name === 'string' ? c.name : '', type: typeof c.type === 'string' ? c.type : '', detected_at: new Date(at).toISOString() };
    if (typeof c.id === 'string' && c.id && c.id.length <= 200) change.id = c.id;
    out.push(change);
  }
  return out.sort((a, b) => (a.detected_at < b.detected_at ? 1 : a.detected_at > b.detected_at ? -1 : 0));
}

/** The last look as {at, ids}; null or an ISO time are accepted too. */
function lookOf(seen) {
  if (!seen) return { at: null, ids: new Set() };
  if (typeof seen === 'string') return { at: seen, ids: new Set() };
  return { at: typeof seen.at === 'string' ? seen.at : null, ids: new Set(Array.isArray(seen.ids) ? seen.ids : []) };
}

/** Whether one change is new since the last look (before any look, every change is). */
export function isUnseen(change, seen) {
  const look = lookOf(seen);
  if (!look.at && !look.ids.size) return true;
  if (change.id && look.ids.size) return !look.ids.has(change.id);
  return !look.at || change.detected_at > look.at;
}

/**
 * How many changes are new since the last look. `more`: every change of an
 * answer as long as was asked for is new, so there may be more than counted
 * (the panel then says "20+").
 * @param {Array<{detected_at: string, id?: string}>} changes
 * @param {{at: string|null, ids?: string[]}|string|null} seen
 * @param {number} limit how many were asked for
 * @returns {{count: number, more: boolean}}
 */
export function unseen(changes, seen, limit) {
  const list = Array.isArray(changes) ? changes : [];
  const count = list.filter((c) => isUnseen(c, seen)).length;
  return { count, more: count > 0 && count === list.length && list.length >= limit };
}
