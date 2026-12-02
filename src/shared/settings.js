// The person's settings: the only data the extension writes to disk
// (chrome.storage.local, key "settings"). Nothing about visited pages is
// kept there.

import { AUTO_SITES } from './sites.js';
import { LANGUAGES } from './i18n.js';

export const SETTINGS_KEY = 'settings';

/**
 * `lang` null means "follow the browser's language". `markMonitored`: give
 * companies the signed-in person monitors their own underline on pages.
 */
export function defaultSettings() {
  return {
    lang: null,
    underline: true,
    markMonitored: true,
    auto: Object.fromEntries(AUTO_SITES.map((site) => [site.key, true])),
  };
}

/** Stored settings with every gap filled from the defaults and every unknown value dropped. */
export function normalizeSettings(stored) {
  const out = defaultSettings();
  if (!stored || typeof stored !== 'object') return out;
  if (LANGUAGES.includes(stored.lang)) out.lang = stored.lang;
  if (typeof stored.underline === 'boolean') out.underline = stored.underline;
  if (typeof stored.markMonitored === 'boolean') out.markMonitored = stored.markMonitored;
  if (stored.auto && typeof stored.auto === 'object') {
    for (const site of AUTO_SITES) if (typeof stored.auto[site.key] === 'boolean') out.auto[site.key] = stored.auto[site.key];
  }
  return out;
}

/** Apply a change from the panel: `{lang}`, `{underline}`, `{markMonitored}` or `{auto: {site: bool}}`. */
export function applySettingsPatch(current, patch) {
  const next = normalizeSettings(current);
  if (!patch || typeof patch !== 'object') return next;
  if ('lang' in patch) next.lang = LANGUAGES.includes(patch.lang) ? patch.lang : null;
  if (typeof patch.underline === 'boolean') next.underline = patch.underline;
  if (typeof patch.markMonitored === 'boolean') next.markMonitored = patch.markMonitored;
  if (patch.auto && typeof patch.auto === 'object') {
    for (const site of AUTO_SITES) if (typeof patch.auto[site.key] === 'boolean') next.auto[site.key] = patch.auto[site.key];
  }
  return next;
}
