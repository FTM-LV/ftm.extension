// Own automatic sites (docs/api-contract.md section 6): a person on Monitor
// or higher can make FTM run by itself on a site of their choice, one site
// (one host name) at a time, at most 50. Pure rules shared by the side panel
// (what to offer) and the background (what to allow, register and give back).
//
// A site is the host name of an https page (`www.firma.lv`); its match
// pattern, and the one permission Chrome is asked for, is
// `https://www.firma.lv/*`.

import { NEVER_SITES } from './never-sites.js';
import { AUTO_SITES } from './sites.js';

export const OWN_SITES_KEY = 'ownSites';
export const OWN_SITES_MAX = 50;

const NEVER = NEVER_SITES;
const HOST = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/;

/** The host name of an https address, or null (other schemes, IP addresses, single labels). */
export function siteHostOf(href) {
  let url;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (!HOST.test(host) || /^[\d.]+$/.test(host)) return null;
  return host;
}

/** Why a site is never offered (one of NEVER_REASONS: bank, payment, mail, health, state, school, signin, password, ftm), or null. */
export function neverReason(host) {
  const h = String(host || '').toLowerCase();
  for (const [domain, kind] of NEVER) if (h === domain || h.endsWith('.' + domain)) return kind;
  return null;
}

/** A host that is one of the built-in automatic sites as a whole (db.lv, vestnesis.lv); delfi.lv runs by itself only under /bizness/. */
export function isBuiltInSite(host) {
  return AUTO_SITES.some((site) => site.path === '/' && site.hosts.includes(host));
}

/** The match pattern, and the optional host permission, for a site. */
export function originPattern(host) {
  return `https://${host}/*`;
}

/** The site of a match pattern made by originPattern, or null. */
export function hostOfPattern(pattern) {
  const m = /^https:\/\/([^/*]+)\/\*$/.exec(String(pattern || ''));
  return m && HOST.test(m[1]) ? m[1] : null;
}

/** The stored list with anything malformed or never-offered dropped, each host once, at most 50. */
export function normalizeOwnSites(stored) {
  const out = [];
  const seen = new Set();
  for (const entry of Array.isArray(stored) ? stored : []) {
    if (!entry || typeof entry.host !== 'string') continue;
    const host = entry.host.toLowerCase();
    if (!HOST.test(host) || seen.has(host) || neverReason(host) || isBuiltInSite(host)) continue;
    seen.add(host);
    out.push({ host, on: entry.on === true });
    if (out.length >= OWN_SITES_MAX) break;
  }
  return out;
}

/**
 * What the panel can offer for the site in front of the person.
 * @param {string|null} host from siteHostOf (null: not an https page)
 * @param {{entitled: boolean, sites: Array<{host: string, on: boolean}>}} context
 * @returns {{kind: 'none'} | {kind: 'builtin'} | {kind: 'never', reason: string}
 *   | {kind: 'locked'} | {kind: 'full'} | {kind: 'switch', on: boolean}}
 *   none: nothing to offer (not https); builtin: FTM runs there by itself
 *   already; never: never offered, and why; locked: needs Monitor or higher;
 *   full: 50 sites already; switch: the switch, on or off.
 */
export function offerFor(host, { entitled, sites }) {
  if (!host) return { kind: 'none' };
  if (isBuiltInSite(host)) return { kind: 'builtin' };
  const reason = neverReason(host);
  if (reason) return { kind: 'never', reason };
  if (!entitled) return { kind: 'locked' };
  const list = normalizeOwnSites(sites);
  const entry = list.find((s) => s.host === host);
  if (entry) return { kind: 'switch', on: entry.on };
  if (list.length >= OWN_SITES_MAX) return { kind: 'full' };
  return { kind: 'switch', on: false };
}
