// The background service worker: the only part of the extension that talks
// to FTM. It answers the page script and the side panel, keeps FTM's answers
// in session memory, shows the count on the icon, runs the icon click and
// the right-click "Search in FTM".
//
// It never receives a page's text or address: the page script sends only the
// numbers and names it found, and a selection reaches FTM only as a number or
// a legal form with a name (or as an FTM search the person asked to open).
//
// Signed in (optional), it also holds the tokens and talks to the account
// endpoints (account.js); the company endpoints stay exactly as anonymous.

import { API_BASE, ENVIRONMENT } from '../shared/config.js';
import { createApi, Backoff } from './api.js';
import { SessionCache } from './cache.js';
import { createAnswers } from './answers.js';
import { createTokens } from './tokens.js';
import { createExtApi } from './ext-api.js';
import { MonitoredList } from './monitored.js';
import { createOwnSites } from './own-sites.js';
import { createAccount } from './account.js';
import { REDIRECT_PATH } from './oauth.js';
import { classifyQuery } from '../shared/query.js';
import { normalizeSettings, applySettingsPatch, SETTINGS_KEY } from '../shared/settings.js';
import { createTranslator, effectiveLanguage, LANGUAGES } from '../shared/i18n.js';
import { searchUrl, companyUrl, nameSearchText } from '../shared/links.js';
import { DEV_TIMING_KEY, devTiming } from '../shared/dev-timing.js';

const MENU_ID = 'ftm-search';
const BADGE_COLOR = '#0860ca';

// Local storage holds the refresh token and the account: closed to page
// scripts, which then reach it only through the messages below. (Chrome
// already keeps session storage to the extension's own pages.)
chrome.storage.local.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' })?.catch(() => {});

const session = chrome.storage.session;
const local = chrome.storage.local;
const version = chrome.runtime.getManifest().version;
const cache = new SessionCache(session);
const backoff = new Backoff(session);
const api = createApi({ base: API_BASE, version, fetch: (...args) => fetch(...args), backoff });

// --- the account (optional) -------------------------------------------------------

const tokens = createTokens({ local, session, fetch: (...args) => fetch(...args), base: API_BASE, version });
const monitored = new MonitoredList(local);
const ownSites = createOwnSites({ store: local, scripting: chrome.scripting, permissions: chrome.permissions });
const account = createAccount({
  local,
  session,
  tokens,
  ext: createExtApi({ base: API_BASE, version, fetch: (...args) => fetch(...args), tokens, backoff }),
  monitored,
  ownSites,
  crypto: self.crypto,
  base: API_BASE,
  redirectUri: () => chrome.identity.getRedirectURL(REDIRECT_PATH),
  broadcast,
});

/** Tell the panel (account) and the page scripts (monitored companies) that something changed. */
function broadcast({ account: accountChanged = false, monitored: monitoredChanged = false } = {}) {
  if (accountChanged) chrome.runtime.sendMessage({ type: 'accountChanged' }).catch(() => {});
  if (monitoredChanged) toPages({ type: 'monitoredChanged' });
}

/** A message to the page script in every tab that has one (others ignore it). Tab ids only; no addresses. */
async function toPages(message) {
  for (const tab of await chrome.tabs.query({})) chrome.tabs.sendMessage(tab.id, message).catch(() => {});
}

// Own sites follow the stored entitlement at every start of the worker, and
// Chrome's own settings (a site's access taken away there switches it off).
account.start().catch(() => {});
chrome.permissions.onRemoved.addListener(() => account.start().then(() => broadcast({ account: true }), () => {}));

// Session storage is the source of truth; the worker's copies follow it.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && 'monitored' in changes) monitored.reload();
  if (area !== 'session') return;
  cache.forgetRemoved(changes);
  if ('backoff' in changes) backoff.reload();
});

// --- settings and texts ------------------------------------------------------

const tables = {};
async function messagesFor(lang) {
  if (!tables[lang]) {
    tables[lang] = fetch(chrome.runtime.getURL(`_locales/${lang}/messages.json`)).then((r) => r.json());
  }
  return tables[lang];
}

async function settings() {
  const stored = await chrome.storage.local.get(SETTINGS_KEY);
  return normalizeSettings(stored[SETTINGS_KEY]);
}

async function language() {
  return effectiveLanguage((await settings()).lang, chrome.i18n.getUILanguage());
}

async function translator() {
  const lang = await language();
  return createTranslator(lang, await messagesFor(lang));
}

async function setupMenuAndTitle() {
  const t = await translator();
  await chrome.contextMenus.removeAll();
  chrome.contextMenus.create({ id: MENU_ID, title: t('menuSearch'), contexts: ['selection'] });
  await chrome.action.setTitle({ title: t('actionTitle') });
}

chrome.runtime.onInstalled.addListener(() => setupMenuAndTitle());
chrome.runtime.onStartup.addListener(() => setupMenuAndTitle());
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes[SETTINGS_KEY]) return;
  setupMenuAndTitle();
  // Page scripts cannot read local storage: they are told, and ask again.
  toPages({ type: 'settingsChanged' });
});

// --- FTM answers -------------------------------------------------------------

const { resolve, card, lookup } = createAnswers({ cache, api });

// --- tabs: badge, notes for the panel ---------------------------------------

// Pages the extension cannot read (browser pages, the Web Store), by tab, for the panel.
const unreadable = new Set();

async function setBadge(tabId, count) {
  const t = await translator();
  const text = count > 99 ? '99+' : count > 0 ? String(count) : '';
  await chrome.action.setBadgeBackgroundColor({ tabId, color: BADGE_COLOR });
  if (chrome.action.setBadgeTextColor) await chrome.action.setBadgeTextColor({ tabId, color: '#ffffff' });
  await chrome.action.setBadgeText({ tabId, text });
  await chrome.action.setTitle({ tabId, title: count > 0 ? t.plural('actionTitleCount', count) : t('actionTitle') });
}

chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.status !== 'loading') return;
  unreadable.delete(tabId);
  setBadge(tabId, 0).catch(() => {});
  chrome.runtime.sendMessage({ type: 'tabChanged', tabId }).catch(() => {});
});
chrome.tabs.onRemoved.addListener((tabId) => unreadable.delete(tabId));

/** Scan a tab: ask the page script if it is there, otherwise inject it (allowed by the click's activeTab grant). */
async function scanTab(tabId) {
  try {
    await chrome.tabs.sendMessage(tabId, { type: 'scan' });
    return;
  } catch {
    // No page script in this tab yet.
  }
  try {
    await chrome.scripting.insertCSS({ target: { tabId }, files: ['page/highlight.css'] });
    await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
    unreadable.delete(tabId);
  } catch {
    unreadable.add(tabId);
    chrome.runtime.sendMessage({ type: 'tabChanged', tabId }).catch(() => {});
  }
}

// The icon: open the panel (within the click, as Chrome requires) and scan this tab.
chrome.action.onClicked.addListener((tab) => {
  chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
  scanTab(tab.id);
});

// --- right-click "Search in FTM" ----------------------------------------------

let lastLookup = null;

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== MENU_ID) return;
  searchSelection(String(info.selectionText || '').slice(0, 500), tab);
});

/**
 * "Search in FTM" on a selection. A number or a legal form with a name is
 * shown in the side panel, opened at once while the click still counts as a
 * user gesture. If the panel cannot be opened and none is open in that
 * window, the answer opens on ftm.lv in a new tab instead: the company page,
 * or the search. Anything else goes to the FTM search.
 */
function searchSelection(text, tab) {
  const q = classifyQuery(text);
  if (q.kind === 'text') return openSearch(text);
  const windowId = tab && tab.windowId !== undefined ? tab.windowId : undefined;
  const opened = windowId !== undefined ? chrome.sidePanel.open({ windowId }).then(() => true, () => false) : Promise.resolve(false);
  const entry = { text, at: Date.now(), result: null };
  lastLookup = entry;
  return lookup(text).then(async (result) => {
    const inPanel = (await opened) || (await panelIsOpen(windowId));
    if (result.kind === 'none') {
      await openSearch(text);
      result = { ...result, searched: true };
    } else if (!inPanel) {
      const lang = await language();
      if (result.kind === 'company') await chrome.tabs.create({ url: companyUrl(result.regcode, lang) });
      else if (result.kind === 'ambiguous') await chrome.tabs.create({ url: searchUrl(nameSearchText(result.form, result.name), lang) });
      else await openSearch(text);
      result = { ...result, inTab: true };
    }
    entry.result = result;
    chrome.runtime.sendMessage({ type: 'lookupDone' }).catch(() => {});
    return result;
  });
}

/**
 * Whether a side panel of this extension is open in the window. The side
 * panel answers for its own window (chrome.runtime.getContexts reports no
 * window for side panels).
 */
async function panelIsOpen(windowId) {
  if (windowId === undefined) return false;
  try {
    return (await chrome.runtime.sendMessage({ type: 'panelHere', windowId })) === true;
  } catch {
    return false;
  }
}

async function openSearch(text) {
  await chrome.tabs.create({ url: searchUrl(text, await language()) });
}

// --- messages from the page script and the panel ------------------------------

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (!message || typeof message !== 'object') return false;
  // The account is answered to the extension's own pages (the side panel) only;
  // a page script may ask which of its companies are monitored, and send a Monitor or Stop click.
  const handler = handlers[message.type] || (fromExtensionPage(sender) ? panelHandlers[message.type] : null);
  if (!handler) return false;
  Promise.resolve(handler(message, sender)).then(reply, () => reply(null));
  return true;
});

function fromExtensionPage(sender) {
  return Boolean(sender && sender.id === chrome.runtime.id && typeof sender.url === 'string' && sender.url.startsWith(chrome.runtime.getURL('')));
}

const handlers = {
  async hello() {
    const s = await settings();
    const lang = effectiveLanguage(s.lang, chrome.i18n.getUILanguage());
    return { settings: s, lang, messages: await messagesFor(lang) };
  },
  resolve: (message) => resolve(message),
  card: (message) => card(message.regcode),
  lookup: (message) => lookup(String(message.text || '').slice(0, 500)),
  async pageState(message, sender) {
    if (sender.tab && sender.tab.id !== undefined) await setBadge(sender.tab.id, Number(message.count) || 0);
    return { ok: true };
  },
  async setSettings(message) {
    const stored = await chrome.storage.local.get(SETTINGS_KEY);
    const next = applySettingsPatch(stored[SETTINGS_KEY], message.patch);
    await chrome.storage.local.set({ [SETTINGS_KEY]: next });
    return { settings: next };
  },
  tabNote: (message) => ({ unreadable: unreadable.has(message.tabId) }),
  takeLookup() {
    const entry = lastLookup;
    if (!entry || Date.now() - entry.at > 60000) return null;
    if (entry.result) lastLookup = null;
    return { text: entry.text, result: entry.result };
  },
  scanTab: (message) => scanTab(message.tabId),
  async messages(message) {
    const lang = LANGUAGES.includes(message.lang) ? message.lang : await language();
    return { lang, messages: await messagesFor(lang) };
  },
  // From a page script: matched against the list kept here; nothing is sent to FTM for it.
  monitorStates: (message) => account.monitorStates(Array.isArray(message.regcodes) ? message.regcodes.filter((c) => typeof c === 'string') : []),
  // The person clicked Monitor or Stop (on the page's card or in the panel).
  setMonitoring: (message) => account.setMonitoring(String(message.regcode || ''), message.on === true),
};

/** Messages answered to the side panel (an extension page) only. */
const panelHandlers = {
  account: () => account.view(),
  panelOpened() {
    account.panelOpened();
    return account.view();
  },
  // The open panel saw a sign of the person, or its heartbeat ticked: `me` is read again, sparingly.
  accountCheck: async (message) => account.check(message.reason === 'tick' ? 'tick' : 'sign', await devCheckFloor()),
  signInBegin: () => account.beginSignIn(),
  signInEnd: (message) => account.finishSignIn({ url: typeof message.url === 'string' ? message.url : null, error: typeof message.error === 'string' ? message.error : '' }),
  signOut: () => account.signOut(),
  dismissNotice: () => account.dismiss(),
  changesSeen: (message) => account.changesSeen(message.at, message.ids),
  ownSiteOn: (message) => account.ownSiteOn(String(message.host || '')),
  ownSiteOff: (message) => account.ownSiteOff(String(message.host || '')),
  ownSiteForget: (message) => account.ownSiteForget(String(message.host || '')),
};

/** The dev build only: the browser tests' shorter floor for the panel's checks (shared/dev-timing.js); otherwise the fixed ones. */
async function devCheckFloor() {
  if (ENVIRONMENT !== 'dev') return undefined;
  const timing = devTiming(ENVIRONMENT, (await session.get(DEV_TIMING_KEY))[DEV_TIMING_KEY]);
  return timing ? timing.checkFloorMs : undefined;
}
