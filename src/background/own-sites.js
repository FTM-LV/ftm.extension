// Own automatic sites in the background: the person's list (in
// chrome.storage.local, key "ownSites"), the one dynamically registered page
// script that runs on the sites switched on, and the optional host
// permissions behind it (docs/api-contract.md section 6).
//
// - The side panel asks Chrome for the one site's permission on the person's
//   click (only an extension page can, and only during a click); the
//   background then checks the entitlement, the never-offered list and the
//   cap, keeps the site and registers the page script for it. Anything it
//   refuses has its permission given back at once.
// - Registered scripts persist across browser restarts by themselves; sync()
//   makes the registration match the list, the entitlement and the
//   permissions Chrome holds, and runs at every start of the worker.
// - Switched off, removed from the list, or when the entitlement ends
//   (signed out, plan ended): the permission is given back and the page
//   script no longer runs there. On an entitlement's end every site is
//   switched off but the list is kept, so the person can switch them on again.
//
// chrome.scripting and chrome.permissions come in as `scripting` and
// `permissions`, so the tests run this with stand-ins.

import { OWN_SITES_KEY, OWN_SITES_MAX, normalizeOwnSites, originPattern, neverReason, isBuiltInSite } from '../shared/own-sites.js';
import { autoMatches } from '../shared/sites.js';

export const SCRIPT_ID = 'ftm-own-sites';

/**
 * @param {{store: {get: Function, set: Function}, scripting: object, permissions: object}} deps
 */
export function createOwnSites({ store, scripting, permissions }) {
  // One change at a time: a list read, changed and written back.
  let queue = Promise.resolve();
  const serial = (fn) => {
    const run = queue.then(fn, fn);
    queue = run.catch(() => {});
    return run;
  };

  async function list() {
    const saved = await store.get(OWN_SITES_KEY);
    return normalizeOwnSites(saved && saved[OWN_SITES_KEY]);
  }

  async function save(sites) {
    const list = normalizeOwnSites(sites);
    // An empty list is not kept at all.
    if (list.length) await store.set({ [OWN_SITES_KEY]: list });
    else await store.remove(OWN_SITES_KEY);
  }

  async function granted() {
    const all = await permissions.getAll();
    return new Set((all && all.origins) || []);
  }

  async function giveBack(hosts) {
    if (!hosts.length) return;
    try {
      await permissions.remove({ origins: hosts.map(originPattern) });
    } catch {
      // Already gone (the person removed it in Chrome's settings).
    }
  }

  /**
   * Make the registered page script match the list: the sites switched on,
   * with their permission granted, and only while entitled. A site whose
   * permission was taken away in Chrome's own settings is switched off.
   */
  async function syncNow(entitled) {
    let sites = await list();
    const have = await granted();
    let changed = false;
    sites = sites.map((s) => {
      if (s.on && (!entitled || !have.has(originPattern(s.host)))) {
        changed = true;
        return { ...s, on: false };
      }
      return s;
    });
    if (changed) await save(sites);
    const matches = sites.filter((s) => s.on).map((s) => originPattern(s.host));
    const existing = await scripting.getRegisteredContentScripts({ ids: [SCRIPT_ID] });
    if (!matches.length) {
      if (existing.length) await scripting.unregisterContentScripts({ ids: [SCRIPT_ID] });
      return sites;
    }
    const script = {
      id: SCRIPT_ID,
      matches,
      // The built-in automatic sites have their own page script; never twice on one page.
      excludeMatches: autoMatches(),
      js: ['own-site.js', 'content.js'],
      css: ['page/highlight.css'],
      runAt: 'document_idle',
      allFrames: false,
      persistAcrossSessions: true,
    };
    if (existing.length) await scripting.updateContentScripts([script]);
    else await scripting.registerContentScripts([script]);
    return sites;
  }

  return {
    list,

    /** Bring the registration in line with the list; at start-up and after any change of entitlement. */
    sync: (entitled) => serial(() => syncNow(entitled)),

    /**
     * Switch a site on. The panel has asked Chrome for its permission already.
     * @returns {Promise<{ok: true, sites: object[]} | {ok: false, why: 'locked'|'never'|'full'|'permission'|'invalid', sites: object[]}>}
     */
    switchOn: (host, entitled) =>
      serial(async () => {
        const sites = await list();
        const refuse = async (why) => {
          // Whatever was granted for a site the extension will not run on goes back.
          if (why !== 'permission' && !sites.some((s) => s.host === host && s.on)) await giveBack([host]);
          return { ok: false, why, sites: await syncNow(entitled) };
        };
        if (typeof host !== 'string' || !normalizeOwnSites([{ host }]).length) return refuse(neverReason(host) ? 'never' : isBuiltInSite(host) ? 'never' : 'invalid');
        if (!entitled) return refuse('locked');
        const known = sites.find((s) => s.host === host);
        if (!known && sites.length >= OWN_SITES_MAX) return refuse('full');
        if (!(await granted()).has(originPattern(host))) return refuse('permission');
        const next = known ? sites.map((s) => (s.host === host ? { host, on: true } : s)) : [...sites, { host, on: true }];
        await save(next);
        return { ok: true, sites: await syncNow(entitled) };
      }),

    /** Switch a site off, keep it in the list, give its access back. */
    switchOff: (host, entitled) =>
      serial(async () => {
        const sites = (await list()).map((s) => (s.host === host ? { ...s, on: false } : s));
        await save(sites);
        await giveBack([host]);
        return { ok: true, sites: await syncNow(entitled) };
      }),

    /** Take a site off the list, give its access back. */
    forget: (host, entitled) =>
      serial(async () => {
        await save((await list()).filter((s) => s.host !== host));
        await giveBack([host]);
        return { ok: true, sites: await syncNow(entitled) };
      }),

    /**
     * The entitlement ended (signed out, plan ended, access lost): stop
     * running on every own site and give the access back. The list stays,
     * switched off.
     */
    entitlementEnded: () =>
      serial(async () => {
        const sites = await list();
        const on = sites.filter((s) => s.on).map((s) => s.host);
        await save(sites.map((s) => ({ ...s, on: false })));
        await giveBack(on);
        return syncNow(false);
      }),
  };
}
