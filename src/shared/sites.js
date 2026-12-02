// The sites where the extension runs by itself (automatic mode). Measured in
// docs/detection.md 6.6: on these at least 30 % of pages name a company the
// register knows. Everywhere else nothing runs until the person clicks the
// FTM icon. tools/build.js writes the manifest's content script matches from
// this list, so the two cannot drift apart.

export const AUTO_SITES = Object.freeze([
  Object.freeze({ key: 'db.lv', label: 'db.lv', hosts: ['db.lv', 'www.db.lv'], path: '/' }),
  Object.freeze({ key: 'vestnesis.lv', label: 'vestnesis.lv', hosts: ['vestnesis.lv', 'www.vestnesis.lv'], path: '/' }),
  Object.freeze({ key: 'delfi.lv/bizness', label: 'delfi.lv/bizness', hosts: ['www.delfi.lv'], path: '/bizness/' }),
]);

/** Match patterns for the manifest's content script. */
export function autoMatches() {
  return AUTO_SITES.flatMap((site) => site.hosts.map((host) => `https://${host}${site.path}*`));
}

/** The automatic site a page belongs to, by its address, or null. Runs in the page only; the address is never sent anywhere. */
export function autoSiteOf(href) {
  let url;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  for (const site of AUTO_SITES) {
    if (site.hosts.includes(url.hostname) && url.pathname.startsWith(site.path)) return site.key;
  }
  return null;
}
