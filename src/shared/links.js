// Links into ftm.lv. Every link carries utm_source=extension (the site's
// request log and analytics already record it) and follows the language
// chosen in the panel: /registry/<code> in Latvian, /en/registry/<code> in
// English. Nothing about the page the person is reading is added.

import { SITE_BASE, PRIVACY_PATH, PRIVACY_SECTION } from './config.js';

function url(path, lang, params) {
  const prefix = lang === 'en' ? '/en' : '';
  const u = new URL(prefix + path, SITE_BASE);
  for (const [key, value] of Object.entries(params || {})) if (value !== undefined && value !== '') u.searchParams.set(key, value);
  u.searchParams.set('utm_source', 'extension');
  return u.toString();
}

/** The company page. */
export function companyUrl(regcode, lang) {
  return url('/registry/' + encodeURIComponent(regcode), lang);
}

/**
 * "Monitor": the company page with monitor=1, which opens the website's
 * monitoring dialog for that company, after sign-in when needed
 * (docs/api-contract.md, section 3).
 */
export function monitorUrl(regcode, lang) {
  return url('/registry/' + encodeURIComponent(regcode), lang, { monitor: '1' });
}

/** The website's monitoring page: groups and everything the extension does not change. */
export function monitoringUrl(lang) {
  return url('/monitoring', lang);
}

/** The plans page. */
export function plansUrl(lang) {
  return url('/pricing', lang);
}

/** The account page, where connected applications are listed and can be disconnected. */
export function accountUrl(lang) {
  return url('/account', lang);
}

/** The FTM search for a text. Long selections are cut at 200 characters. */
export function searchUrl(text, lang) {
  const q = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  return url('/registry', lang, { q });
}

/** The privacy notice, at its section on the extension (ftm.lv/privacy#browser-extension). */
export function privacyUrl(lang) {
  const u = new URL(url(PRIVACY_PATH, lang));
  u.hash = PRIVACY_SECTION;
  return u.toString();
}

// Forms the FTM search reads as a type filter when written beside a name
// ("SIA Rimi Latvia" searches "Rimi Latvia" among SIAs). For other forms the
// quoted name alone is searched.
const SEARCH_FORMS = new Set(['SIA', 'AS', 'IK', 'PS', 'KS']);

/** The search text for a name that several companies have: `SIA "Name"` or `"Name"`. */
export function nameSearchText(form, name) {
  const quoted = `"${String(name).replace(/"/g, '')}"`;
  return SEARCH_FORMS.has(form) ? `${form} ${quoted}` : quoted;
}
