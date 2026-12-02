// The side panel: every company on the current tab's page, in four groups
// (and a fifth for companies named only in the site's own header, menus or
// footer), each row opening the same card as on the page; a search box;
// settings; the privacy line. It is the accessible way through the extension: everything
// the page underlines is listed here, reachable by keyboard.
//
// The panel follows the active tab of its window. The list comes from the
// page script in that tab (it holds the scan); cards and searches go through
// the background, which talks to FTM.
//
// Signed in (optional; account.js draws those parts): monitored companies
// are marked in the list and the card's Monitor acts in place; the account
// block, the latest changes and "Always run on this site" appear. The
// background holds the tokens; the panel only opens Chrome's sign-in window
// and asks Chrome for an own site's permission, both inside the person's click.
// While it is open, signed in, in view and in use, it asks the background to
// check the account (presence.js: when the person turns to it, and every 20
// seconds), so that a sign-out, a plan or monitoring changed on the website
// shows here without anyone pressing anything.

import { tokensCss, CARD_CSS } from '../shared/card-style.js';
import { renderCard, statusText } from '../shared/card-view.js';
import { createTranslator, effectiveLanguage } from '../shared/i18n.js';
import { createFormat } from '../shared/format.js';
import { searchUrl, privacyUrl, nameSearchText } from '../shared/links.js';
import { shortName } from '../shared/legal-forms.js';
import { logoElement } from '../shared/logo.js';
import { AUTO_SITES } from '../shared/sites.js';
import { normalizeSettings, SETTINGS_KEY } from '../shared/settings.js';
import { isRemoved, GROUPS } from '../shared/present.js';
import { renderAccount, renderChanges, ownSiteControl, ownSitesSettings, requestSite } from './account.js';
import { createPresence, HEARTBEAT_MS } from './presence.js';
import { ENVIRONMENT } from '../shared/config.js';
import { DEV_TIMING_KEY, devTiming } from '../shared/dev-timing.js';

const sheet = new CSSStyleSheet();
sheet.replaceSync(tokensCss(':root') + CARD_CSS);
document.adoptedStyleSheets = [sheet];

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
// ?tab=<id> binds the panel to one tab (the browser tests open the panel page in a tab of its own).
const fixedTab = params.has('tab') ? Number(params.get('tab')) : null;

const ui = {
  lang: 'lv',
  t: createTranslator('lv', {}),
  fmt: createFormat('lv'),
  settings: normalizeSettings(null),
  tabId: null,
  windowId: null,
  page: null, // the page script's state, or null when there is none
  unreadable: false,
  expanded: new Set(),
  cards: new Map(), // regcode -> {state, card, error}
  lookup: null, // {text, result}
  account: null, // the background's account view, or null before it answers
  signingIn: false,
  signingOut: false,
  monitor: null, // {canMonitor, states} for the companies shown, while signed in
  monitorUi: new Map(), // regcode -> {busy, error, changed}
  focusMonitor: null, // after Monitor or Stop, the keyboard goes back to that card's action
  changesOpen: false,
  changesSeenBase: null, // when the person last looked, as of this panel's opening ("new" tags)
  ownSiteNote: null, // {host, kind}: the result of the last own-site switch
};

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

function send(message) {
  return chrome.runtime.sendMessage(message).catch(() => null);
}

// Whether the person is here, and the heartbeat that keeps the account current (presence.js).
let presence = null;

/** The heartbeat's interval: 20 seconds; the dev build's browser tests may set a shorter one (shared/dev-timing.js). */
async function heartbeatMs() {
  if (ENVIRONMENT !== 'dev') return HEARTBEAT_MS;
  try {
    const timing = devTiming(ENVIRONMENT, (await chrome.storage.session.get(DEV_TIMING_KEY))[DEV_TIMING_KEY]);
    return (timing && timing.heartbeatMs) || HEARTBEAT_MS;
  } catch {
    return HEARTBEAT_MS;
  }
}

/** Signs that the person is here, from the panel itself. Each costs a comparison or two. */
function watchPresence() {
  document.addEventListener('visibilitychange', () => presence.visibilityChanged());
  window.addEventListener('focus', () => presence.sign('focus'));
  document.documentElement.addEventListener('pointerenter', () => presence.sign('enter'));
  let x = null;
  let y = null;
  document.addEventListener(
    'pointermove',
    (event) => {
      // A pointer at rest while the panel is drawn again under it is not the person.
      if (event.screenX === x && event.screenY === y) return;
      x = event.screenX;
      y = event.screenY;
      presence.sign('move');
    },
    { passive: true },
  );
  document.addEventListener('keydown', () => presence.sign('key'), true);
}

// --- start ---------------------------------------------------------------------

async function start() {
  $('logo').append(logoElement(document, 24));
  presence = createPresence({
    check: (reason) => send({ type: 'accountCheck', reason }),
    visible: () => document.visibilityState === 'visible',
    online: () => navigator.onLine !== false,
    heartbeatMs: await heartbeatMs(),
  });
  watchPresence();
  presence.sign('open');
  await loadLanguage();
  const win = await chrome.windows.getCurrent();
  ui.windowId = win.id;
  if (fixedTab !== null) ui.tabId = fixedTab;
  else {
    const [tab] = await chrome.tabs.query({ active: true, windowId: ui.windowId });
    ui.tabId = tab ? tab.id : null;
  }
  renderStatic();
  await refresh();
  await takeLookup();
  // The panel opened: the background refreshes the account, sparingly, and says when it has.
  ui.account = await send({ type: 'panelOpened' });
  ui.changesSeenBase = ui.account && ui.account.changes ? ui.account.changes.seen : null;
  renderAccountParts();
  await loadMonitor();
  renderList();

  chrome.tabs.onActivated.addListener((info) => {
    if (info.windowId !== ui.windowId) return;
    presence.sign('tab');
    if (fixedTab !== null) return;
    ui.tabId = info.tabId;
    ui.expanded.clear();
    refresh();
  });
  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (!message) return false;
    // The background asks whether a side panel is open in a window (the right-click menu).
    if (message.type === 'panelHere') {
      if (fixedTab === null && message.windowId === ui.windowId) reply(true);
      return false;
    }
    if ((message.type === 'pageState' && sender.tab && sender.tab.id === ui.tabId) || (message.type === 'tabChanged' && message.tabId === ui.tabId)) {
      // A page loaded or was read in the panel's tab: the list to draw again (presence.js does not count it as the person).
      presence.sign('page');
      scheduleRefresh();
    }
    if (message.type === 'lookupDone') takeLookup();
    if (message.type === 'accountChanged') reloadAccount();
    return false;
  });
  chrome.storage.onChanged.addListener(async (changes, area) => {
    if (area !== 'local' || !changes[SETTINGS_KEY]) return;
    const before = ui.settings;
    ui.settings = normalizeSettings(changes[SETTINGS_KEY].newValue);
    if (before.lang !== ui.settings.lang) {
      await loadLanguage();
      renderStatic();
      renderAccountParts();
      renderList();
      renderLookup();
    }
  });
  $('search').addEventListener('submit', onSearch);
}

async function loadLanguage() {
  const reply = await send({ type: 'hello' });
  if (!reply) return;
  ui.settings = normalizeSettings(reply.settings);
  ui.lang = effectiveLanguage(reply.lang, chrome.i18n.getUILanguage());
  ui.t = createTranslator(ui.lang, reply.messages);
  ui.fmt = createFormat(ui.lang);
  document.documentElement.lang = ui.lang;
}

let refreshTimer = 0;
function scheduleRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(refresh, 60);
}

async function refresh() {
  if (ui.tabId === null) {
    ui.page = null;
    renderList();
    return;
  }
  const tabId = ui.tabId;
  let page = null;
  try {
    page = await chrome.tabs.sendMessage(tabId, { type: 'getState' });
  } catch {
    page = null;
  }
  const note = page ? null : await send({ type: 'tabNote', tabId });
  if (tabId !== ui.tabId) return;
  const changed = !ui.page || !page || ui.page.version !== page.version;
  ui.page = page;
  ui.unreadable = Boolean(note && note.unreadable);
  if (changed) ui.expanded.clear();
  await loadMonitor();
  if (tabId !== ui.tabId) return;
  renderList();
}

// --- the account -------------------------------------------------------------------

async function reloadAccount() {
  const view = await send({ type: 'account' });
  if (!view) return;
  const accountSame = JSON.stringify(view) === JSON.stringify(ui.account);
  const statesBefore = JSON.stringify(ui.monitor);
  const wasSignedIn = Boolean(ui.account && ui.account.status === 'signed_in');
  const hadChanges = Boolean(ui.account && ui.account.changes);
  ui.account = view;
  // The changes appeared while the panel is open (a plan gained): "new" is counted from the last look as of now.
  if (!hadChanges && view.changes) ui.changesSeenBase = view.changes.seen;
  if (view.status !== 'signed_in') {
    ui.signingOut = false;
    // The session ended elsewhere (removed on the website, access lost): nothing the account brought stays.
    if (wasSignedIn) forgetAccountUi();
  }
  // The background tells the panel after every change; nothing is drawn again when nothing changed.
  if (!accountSame) renderAccountParts();
  await loadMonitor();
  if (accountSame && JSON.stringify(ui.monitor) === statesBefore) return;
  renderList();
  renderLookup();
}

/** What the panel held for the signed-in account: monitoring notes on cards, the own-site note, the open changes. */
function forgetAccountUi() {
  ui.monitorUi.clear();
  ui.focusMonitor = null;
  ui.ownSiteNote = null;
  ui.changesOpen = false;
}

/** Which of the companies shown are monitored, matched by the background against its own list. */
async function loadMonitor() {
  const codes = [];
  if (ui.page && ui.page.groups) for (const g of GROUPS) for (const item of ui.page.groups[g] || []) if (item.regcode) codes.push(item.regcode);
  if (ui.lookup && ui.lookup.result && ui.lookup.result.regcode) codes.push(ui.lookup.result.regcode);
  if (!ui.account || ui.account.status !== 'signed_in') {
    ui.monitor = null;
    return;
  }
  const reply = codes.length ? await send({ type: 'monitorStates', regcodes: [...new Set(codes)] }) : { signedIn: true, canMonitor: ui.account.entitled.monitor, states: {} };
  ui.monitor = reply && reply.signedIn ? { canMonitor: reply.canMonitor === true, states: { ...(reply.states || {}) } } : null;
}

function monitorModel(regcode) {
  if (!ui.monitor) return null;
  const extra = ui.monitorUi.get(regcode) || {};
  return { state: ui.monitor.states[regcode] || 'none', canMonitor: ui.monitor.canMonitor, busy: extra.busy || null, error: extra.error || null, changed: Boolean(extra.changed) };
}

/** Monitor or Stop, clicked in a card in the panel. */
async function toggleMonitor(regcode, on) {
  ui.monitorUi.set(regcode, { busy: on ? 'start' : 'stop' });
  ui.focusMonitor = regcode;
  renderList();
  renderLookup();
  const reply = await send({ type: 'setMonitoring', regcode, on });
  if (reply && reply.ok) {
    if (ui.monitor) {
      if (reply.state === 'direct' || reply.state === 'group') ui.monitor.states[regcode] = reply.state;
      else delete ui.monitor.states[regcode];
    }
    ui.monitorUi.set(regcode, { changed: true });
  } else {
    if (reply && reply.kind === 'monitored_by_group' && ui.monitor) ui.monitor.states[regcode] = 'group';
    ui.monitorUi.set(regcode, { error: reply ? { kind: reply.kind, retryAt: reply.retryAt, monitoring: reply.monitoring } : { kind: 'error' } });
  }
  ui.focusMonitor = regcode;
  renderList();
  renderLookup();
}

function accountCtx() {
  return { t: ui.t, fmt: ui.fmt, lang: ui.lang };
}

function renderAccountParts() {
  // Every change of the account is drawn here: the heartbeat runs only while signed in.
  if (presence) presence.setSignedIn(Boolean(ui.account && ui.account.status === 'signed_in' && ui.account.me));
  // Drawn anew: the keyboard stays on the control it was on.
  const active = document.activeElement;
  const keep = active && active.id && active.closest('#account, #changes, #settings') ? active.id : null;
  renderAccount($('account'), ui.account, {
    ...accountCtx(),
    signingIn: ui.signingIn,
    signingOut: ui.signingOut,
    onSignIn: signIn,
    onSignOut: signOut,
    onDismiss: async () => {
      ui.account = await send({ type: 'dismissNotice' });
      renderAccountParts();
      const button = $('sign-in');
      if (button) button.focus();
    },
  });
  renderChanges($('changes'), ui.account, {
    ...accountCtx(),
    open: ui.changesOpen,
    seenBase: ui.changesSeenBase,
    onToggle(open) {
      ui.changesOpen = open;
      // Opened: everything listed is seen from now on ("new" stays marked while the panel is open).
      const list = ui.account && ui.account.changes && ui.account.changes.list;
      if (open && list && list.length) send({ type: 'changesSeen', at: list[0].detected_at, ids: list.map((c) => c.id).filter(Boolean) });
    },
  });
  renderSettings();
  renderPrivacy();
  if (keep && $(keep) && document.activeElement !== $(keep)) $(keep).focus();
}

/**
 * Sign in: the background prepares the authorize address; Chrome's sign-in
 * window runs here, in the panel, which stays open while the person signs in;
 * the address it comes back to goes to the background, which checks it and
 * exchanges the code.
 */
async function signIn() {
  ui.signingIn = true;
  renderAccountParts();
  const begin = await send({ type: 'signInBegin' });
  let end;
  if (!begin || !begin.url) end = { error: 'could not be loaded' };
  else {
    try {
      end = { url: await chrome.identity.launchWebAuthFlow({ url: begin.url, interactive: true }) };
    } catch (error) {
      end = { error: String((error && error.message) || error) };
    }
  }
  ui.account = await send({ type: 'signInEnd', ...end });
  ui.signingIn = false;
  ui.changesSeenBase = ui.account && ui.account.changes ? ui.account.changes.seen : null;
  renderAccountParts();
  await loadMonitor();
  renderList();
  renderLookup();
  const target = $('sign-out') || $('sign-in');
  if (target) target.focus();
}

async function signOut() {
  ui.signingOut = true;
  renderAccountParts();
  ui.account = await send({ type: 'signOut' });
  ui.signingOut = false;
  forgetAccountUi();
  renderAccountParts();
  await loadMonitor();
  renderList();
  renderLookup();
  const button = $('sign-in');
  if (button) button.focus();
}

/** An own site switched on or off (in the list or in Settings). Chrome's prompt is asked for in the click. */
function onOwnSiteSwitch(host, on, input) {
  if (!on) {
    send({ type: 'ownSiteOff', host }).then(() => reloadAccount());
    return;
  }
  let request;
  try {
    request = requestSite(host);
  } catch {
    request = Promise.resolve(false);
  }
  input.setAttribute('aria-busy', 'true');
  request.then(
    async (granted) => {
      if (!granted) {
        ui.ownSiteNote = { host, kind: 'refused' };
        // Nothing changed in the account: only the switch and its note are drawn again.
        renderList();
        renderSettings();
        return;
      }
      const result = await send({ type: 'ownSiteOn', host });
      ui.ownSiteNote = { host, kind: result && result.ok ? 'on' : result && (result.why === 'locked' || result.why === 'full') ? result.why : 'failed' };
      await reloadAccount();
      renderList();
    },
    () => {
      ui.ownSiteNote = { host, kind: 'failed' };
      renderList();
      renderSettings();
    },
  );
}

async function onOwnSiteForget(host) {
  await send({ type: 'ownSiteForget', host });
  await reloadAccount();
  const settings = $('settings');
  const next = settings.querySelector('.own-sites-row input, .own-sites-title');
  if (next) (next.tagName === 'INPUT' ? next : settings.querySelector('summary')).focus();
}

// --- texts that do not depend on the page ----------------------------------------

function renderStatic() {
  const { t, lang } = ui;
  document.title = t('panelTitle');
  $('title').textContent = t('panelTitle');
  $('search-label').textContent = t('searchLabel');
  $('q').placeholder = t('searchPlaceholder');
  $('search-button').textContent = t('searchButton');
  $('search-hint').textContent = t('searchHint');
  renderSettings();
  renderPrivacy();
}

/** The privacy line everyone sees; signed in, what that adds, one click away. */
function renderPrivacy() {
  const { t, lang } = ui;
  const privacy = $('privacy');
  const signedIn = ui.account && ui.account.status === 'signed_in';
  const wasOpen = Boolean(privacy.querySelector('details[open]'));
  const line = el('p', '', t('privacyLine') + ' ');
  const link = el('a', 'text-link', t('privacyLink'));
  link.href = privacyUrl(lang);
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  line.append(link);
  privacy.replaceChildren(line);
  if (!signedIn) return;
  const more = el('details', 'privacy-more');
  more.open = wasOpen;
  more.append(el('summary', '', t('privacySignedInTitle')));
  const list = el('ul', 'privacy-list');
  for (const key of ['privacySignedIn1', 'privacySignedIn2', 'privacySignedIn3', 'privacySignedInCheck', 'privacySignedIn4', 'privacySignedIn5']) list.append(el('li', '', t(key)));
  more.append(list);
  privacy.append(more);
}

function renderSettings() {
  const { t, settings } = ui;
  const details = $('settings');
  const open = details.open;
  details.replaceChildren();
  details.append(el('summary', '', t('settingsTitle')));
  const body = el('div', 'settings-body');

  const language = el('fieldset');
  language.append(el('legend', '', t('settingsLanguage')));
  for (const [value, label] of [['lv', 'Latviešu'], ['en', 'English']]) {
    const row = el('label', 'check');
    const input = el('input');
    input.type = 'radio';
    input.name = 'lang';
    input.value = value;
    input.checked = ui.lang === value;
    input.lang = value;
    input.addEventListener('change', () => saveSettings({ lang: value }));
    const text = el('span', '', label);
    text.lang = value;
    row.append(input, text);
    language.append(row);
  }
  body.append(language);

  const signedIn = ui.account && ui.account.status === 'signed_in';
  const marks = el('fieldset');
  marks.append(el('legend', '', t('settingsPage')));
  marks.append(checkbox(t('settingsUnderline'), settings.underline, (on) => saveSettings({ underline: on })));
  if (signedIn) {
    marks.append(checkbox(t('settingsMarkMonitored'), settings.markMonitored, (on) => saveSettings({ markMonitored: on })));
    marks.append(el('p', 'hint', t('settingsMarkMonitoredHint')));
  }
  body.append(marks);

  const auto = el('fieldset');
  auto.append(el('legend', '', t('settingsAuto')));
  for (const site of AUTO_SITES) {
    auto.append(checkbox(site.label, settings.auto[site.key], (on) => saveSettings({ auto: { [site.key]: on } }, site.key, on)));
  }
  const own = ownSitesSettings(ui.account, { ...accountCtx(), onSwitch: onOwnSiteSwitch, onForget: onOwnSiteForget });
  if (own) auto.append(own);
  auto.append(el('p', 'hint', t('settingsAutoHint')));
  body.append(auto);

  details.append(body);
  details.open = open;
}

function checkbox(label, checked, onChange) {
  const row = el('label', 'check');
  const input = el('input');
  input.type = 'checkbox';
  input.checked = checked;
  input.addEventListener('change', () => onChange(input.checked));
  row.append(input, el('span', '', label));
  return row;
}

async function saveSettings(patch, siteKey, on) {
  const reply = await send({ type: 'setSettings', patch });
  if (reply && reply.settings) ui.settings = normalizeSettings(reply.settings);
  // Turning a site back on scans the page in front of the person, if it is that site.
  if (siteKey && on && ui.page && ui.page.site === siteKey && ui.page.status === 'idle') {
    send({ type: 'scanTab', tabId: ui.tabId }).then(scheduleRefresh);
  }
}

// --- the list ---------------------------------------------------------------------

const GROUP_TEXT = {
  page: ['groupPage', 'groupPageNote'],
  mentioned: ['groupMentioned', 'groupMentionedNote'],
  removed: ['groupRemoved', 'groupRemovedNote'],
  ambiguous: ['groupAmbiguous', 'groupAmbiguousNote'],
  site: ['groupSite', 'groupSiteNote'],
};

function renderList() {
  const { t } = ui;
  const list = $('list');
  // Keep the keyboard where it was across a re-render: on a row, or on a card's monitoring action.
  const focused = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.focusKey : null;
  const action = document.activeElement && document.activeElement.dataset && document.activeElement.dataset.monitorAction ? document.activeElement.closest('.fc') : null;
  if (action && action.dataset.regcode && list.contains(action)) ui.focusMonitor = action.dataset.regcode;
  list.replaceChildren();
  const page = ui.page;

  if (!page) {
    if (ui.unreadable) list.append(stateBox('state', t('unreadableTitle'), [t('unreadableText')]));
    else list.append(stateBox('state', t('notScannedTitle'), [t('notScannedText'), t('notScannedSearch')]));
    return;
  }
  if (page.status === 'idle') {
    const site = AUTO_SITES.find((s) => s.key === page.site);
    list.append(stateBox('state', t('autoOffTitle', { site: site ? site.label : '' }), [t('autoOffText')]));
    return;
  }
  if (page.status === 'scanning' && !page.groups) {
    const box = stateBox('state state--wait', t('scanningTitle'), []);
    box.setAttribute('role', 'status');
    list.append(box);
    return;
  }

  const groups = { page: [], mentioned: [], removed: [], ambiguous: [], site: [], ...(page.groups || {}) };
  const total = page.count + groups.ambiguous.length;
  const site = groups.site.length;

  if (page.status === 'error' || (page.error && !total && !site)) {
    list.append(errorBox(page.error));
    return;
  }

  if (total) {
    const summary = el('p', 'summary', page.count ? t.plural('summaryCount', page.count) : t('summaryNoneExact'));
    summary.setAttribute('role', 'status');
    list.append(summary);
  }
  if (page.site) {
    const site = AUTO_SITES.find((s) => s.key === page.site);
    if (site) list.append(el('p', 'summary-note', t(page.scope === 'whole' ? 'autoOnNote' : 'autoContentNote', { site: site.label })));
  } else if (page.own) list.append(el('p', 'summary-note', page.scope === 'whole' ? t('autoOnNote', { site: page.own }) : t('ownSiteNote', { site: page.own })));
  if (page.error) list.append(el('p', 'notice', errorText(page.error)));
  if (page.truncated) list.append(el('p', 'notice', t('truncatedNote')));

  // Nothing in the content: say so, then list what the site's frame names.
  if (!total) list.append(emptyBox(site > 0));
  if (!total && !site) {
    appendOwnSite(list, page);
    return;
  }

  for (const name of ['page', 'mentioned', 'removed', 'ambiguous', 'site']) {
    const items = groups[name];
    if (!items || !items.length) continue;
    const [titleKey, noteKey] = GROUP_TEXT[name];
    const section = el('section', 'group');
    const heading = el('h2', 'group-title', `${t(titleKey)} (${ui.fmt.integer(items.length)})`);
    heading.id = `group-${name}`;
    section.setAttribute('aria-labelledby', heading.id);
    section.append(heading);
    if (noteKey && t.has(noteKey)) section.append(el('p', 'group-note', t(noteKey)));
    const rows = el('ul', 'rows');
    for (const item of items) rows.append(name === 'ambiguous' || item.kind === 'ambiguous' ? ambiguousRow(item) : companyRow(item, name));
    section.append(rows);
    list.append(section);
  }
  appendOwnSite(list, page);

  if (focused) {
    const again = list.querySelector(`[data-focus-key="${CSS.escape(focused)}"]`);
    if (again) again.focus();
  }
}

/** "Always run on this site" under the list, for a signed-in person on an https page FTM has read. */
function appendOwnSite(list, page) {
  const control = ownSiteControl(page, ui.account, { ...accountCtx(), note: ui.ownSiteNote, onSwitch: onOwnSiteSwitch });
  if (control) list.append(control);
}

function companyRow(item, group) {
  const { t, fmt } = ui;
  const company = item.company || { regcode: item.regcode };
  const li = el('li', 'row');
  const button = el('button', 'row-button');
  button.type = 'button';
  button.dataset.focusKey = `${group}:${item.regcode}`;
  const panelId = `card-${group}-${item.regcode}`;
  button.setAttribute('aria-controls', panelId);
  const expanded = ui.expanded.has(panelId);
  button.setAttribute('aria-expanded', String(expanded));

  button.append(el('span', 'row-name', shortName(company.name) || item.regcode));
  const meta = el('span', 'row-meta');
  meta.append(item.regcode);
  const status = statusText(company, t, fmt);
  if (status && (status.kind === 'removed' || isRemoved(company))) {
    meta.append(' · ', el('span', 'removed', status.text));
  }
  // How often the content names it; the site's own frame is not counted.
  if (item.mentions > 1 && group !== 'site') meta.append(' · ', t.plural('mentions', item.mentions));
  button.append(meta);
  // Monitored by the signed-in person's workspace: said in words, not only by colour.
  const watched = ui.monitor && ui.monitor.states[item.regcode];
  if (watched) {
    const tag = el('span', 'tag-watch');
    tag.append(el('span', '', '✓ '), t(watched === 'group' ? 'monitoredGroup' : 'monitored'));
    tag.firstChild.setAttribute('aria-hidden', 'true');
    button.append(tag);
  }
  const chevron = el('span', 'chevron');
  chevron.setAttribute('aria-hidden', 'true');
  button.append(chevron);

  const region = el('div', 'row-card');
  region.id = panelId;
  region.hidden = !expanded;
  if (expanded) fillCard(region, item, group);
  button.addEventListener('click', () => {
    const open = button.getAttribute('aria-expanded') !== 'true';
    button.setAttribute('aria-expanded', String(open));
    region.hidden = !open;
    if (open) {
      ui.expanded.add(panelId);
      fillCard(region, item, group);
    } else ui.expanded.delete(panelId);
  });
  li.append(button, region);
  return li;
}

/** The card inside a row (or in the search result), loading it from the background when needed. */
function fillCard(region, item, group, options = {}) {
  const regcode = item.regcode;
  const draw = () => {
    const entry = ui.cards.get(regcode) || { state: 'loading' };
    const model = { regcode, company: item.company, state: entry.state, card: entry.card, error: entry.error, monitor: monitorModel(regcode) };
    const card = renderCard(document, model, { t: ui.t, fmt: ui.fmt, lang: ui.lang }, { titleLevel: options.titleLevel ?? null, onMonitor: (on) => toggleMonitor(regcode, on) });
    region.replaceChildren(card);
    if (ui.focusMonitor === regcode) {
      // After Monitor or Stop the card is drawn anew: the keyboard stays on its monitoring action.
      // Kept until it lands: the panel may be drawn again before the next frame.
      const action = card.querySelector('[data-monitor-action]') || card.querySelector('.fc-actions .fc-button');
      if (action) {
        requestAnimationFrame(() => {
          if (!action.isConnected) return;
          action.focus();
          if (ui.focusMonitor === regcode) ui.focusMonitor = null;
        });
      }
    }
    // Underlined in the page (in its content, or in the site's frame): it can be shown there.
    if (group === 'page' || (group === 'site' && item.kind === 'page')) {
      const tools = el('div', 'row-tools');
      const show = el('button', 'button button--tonal button--small', ui.t('showOnPage'));
      show.type = 'button';
      show.addEventListener('click', () => chrome.tabs.sendMessage(ui.tabId, { type: 'reveal', regcode }).catch(() => {}));
      tools.append(show);
      region.append(tools);
    }
  };
  const entry = ui.cards.get(regcode);
  draw();
  if (entry && entry.state !== 'error') return;
  ui.cards.set(regcode, { state: 'loading' });
  draw();
  send({ type: 'card', regcode }).then((reply) => {
    ui.cards.set(regcode, reply && reply.card ? { state: 'ready', card: reply.card } : { state: 'error', error: (reply && reply.error) || { kind: 'error' } });
    if (region.isConnected) draw();
  });
}

// How a legal form key is written before a name: the abbreviation, or the word for forms without one.
const FORM_WORDS = { BDR: 'biedrība', NOD: 'nodibinājums' };
function formAndName(form, name) {
  const quoted = ui.lang === 'lv' ? `„${name}”` : `“${name}”`;
  return `${FORM_WORDS[form] || form} ${quoted}`;
}

function ambiguousRow(item) {
  const { t, lang } = ui;
  const li = el('li', 'row row--plain');
  li.append(el('span', 'row-name', formAndName(item.form, item.name)));
  li.append(el('span', 'row-meta', t.plural('ambiguousCount', item.count)));
  const link = el('a', 'text-link', t('searchInFtm'));
  link.href = searchUrl(nameSearchText(item.form, item.name), lang);
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.dataset.focusKey = `ambiguous:${item.form}:${item.name}`;
  link.append(el('span', 'fc-sr', ` (${t('opensNewTab')})`));
  li.append(link);
  return li;
}

function stateBox(className, title, lines) {
  const box = el('div', className);
  box.append(el('p', 'state-title', title));
  for (const line of lines) box.append(el('p', 'state-text', line));
  return box;
}

/** Nothing recognised; `inContent`: the site's own frame names a company, listed below. */
function emptyBox(inContent = false) {
  const { t } = ui;
  const box = stateBox('state', t(inContent ? 'emptyContentTitle' : 'emptyTitle'), [t('emptyText')]);
  const examples = el('ul', 'state-list');
  for (const key of ['emptyExampleCode', 'emptyExampleQuoted', 'emptyExampleAfter']) examples.append(el('li', '', t(key)));
  box.append(examples);
  box.append(el('p', 'state-text', t('emptySearch')));
  const actions = el('div', 'state-actions');
  const focus = el('button', 'button button--tonal button--small', t('emptySearchButton'));
  focus.type = 'button';
  focus.addEventListener('click', () => $('q').focus());
  actions.append(focus);
  box.append(actions);
  return box;
}

function errorText(error) {
  const { t, fmt } = ui;
  const kind = error && error.kind;
  const after = error && error.retryAt ? fmt.after(error.retryAt) : '';
  if (kind === 'rate_limited') return after ? t('errorRateLimitedAfter', { after }) : t('errorRateLimited');
  if (kind === 'names_unavailable') return t('errorNamesUnavailable');
  if (kind === 'unavailable') return after ? t('errorUnavailableAfter', { after }) : t('errorUnavailable');
  if (kind === 'network') return t('errorNetwork');
  return t('errorGeneric');
}

function errorBox(error) {
  const { t } = ui;
  const kind = error && error.kind;
  const title = kind === 'rate_limited' ? t('errorRateLimitedTitle') : kind === 'network' ? t('errorNetworkTitle') : t('errorUnavailableTitle');
  const box = stateBox('state state--error', title, [errorText(error)]);
  box.setAttribute('role', 'alert');
  const actions = el('div', 'state-actions');
  const retry = el('button', 'button button--tonal button--small', t('tryAgain'));
  retry.type = 'button';
  // Numbers still work while names are paused, so "Try again" is not held back then.
  const wait = error && error.retryAt && kind !== 'names_unavailable' ? error.retryAt - Date.now() : 0;
  if (wait > 0) {
    retry.disabled = true;
    setTimeout(() => {
      retry.disabled = false;
    }, Math.min(wait, 3600000));
  }
  retry.addEventListener('click', () => send({ type: 'scanTab', tabId: ui.tabId }).then(scheduleRefresh));
  actions.append(retry);
  box.append(actions);
  return box;
}

// --- search ---------------------------------------------------------------------------

async function onSearch(event) {
  event.preventDefault();
  const text = $('q').value.trim();
  if (!text) {
    $('q').focus();
    return;
  }
  ui.lookup = { text, result: null };
  renderLookup();
  const result = await send({ type: 'lookup', text });
  if (!ui.lookup || ui.lookup.text !== text) return;
  if (!result || result.kind === 'text' || result.kind === 'none') {
    // Not a number or a form with a name the register knows: the FTM search takes it.
    chrome.tabs.create({ url: searchUrl(text, ui.lang) });
    ui.lookup = { text, result: { ...(result || { kind: 'none' }), searched: true } };
  } else ui.lookup = { text, result };
  if (ui.lookup.result.kind === 'company') await loadMonitor();
  renderLookup();
}

async function takeLookup() {
  const entry = await send({ type: 'takeLookup' });
  if (!entry) return;
  ui.lookup = entry;
  $('q').value = entry.text;
  if (entry.result && entry.result.kind === 'company') await loadMonitor();
  renderLookup();
}

function renderLookup() {
  const { t, lang } = ui;
  const box = $('lookup');
  const lookup = ui.lookup;
  if (!lookup) {
    box.hidden = true;
    box.replaceChildren();
    return;
  }
  box.hidden = false;
  box.replaceChildren();
  const head = el('div', 'lookup-head');
  const title = el('h2', 'lookup-title', t('lookupTitle'));
  title.id = 'lookup-title';
  const close = el('button', 'icon-button', '×');
  close.type = 'button';
  close.setAttribute('aria-label', t('lookupClose'));
  close.addEventListener('click', () => {
    ui.lookup = null;
    renderLookup();
    $('q').focus();
  });
  head.append(title, close);
  box.append(head);

  const result = lookup.result;
  if (!result) {
    const line = el('p', 'state-text', t('lookupBusy', { query: lookup.text }));
    line.setAttribute('role', 'status');
    box.append(line);
    return;
  }
  if (result.kind === 'company') {
    const region = el('div');
    box.append(region);
    fillCard(region, { regcode: result.regcode, company: result.company }, 'lookup', { titleLevel: 3 });
    return;
  }
  if (result.kind === 'ambiguous') {
    box.append(el('p', 'state-title', formAndName(result.form, result.name)));
    box.append(el('p', 'state-text', t.plural('ambiguousCount', result.count)));
    const link = el('a', 'text-link', t('searchInFtm'));
    link.href = searchUrl(nameSearchText(result.form, result.name), lang);
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    box.append(link);
    return;
  }
  if (result.searched) {
    const line = el('p', 'state-text', t(result.kind === 'none' ? 'lookupNotFound' : 'lookupOpened', { query: lookup.text }));
    line.setAttribute('role', 'status');
    box.append(line);
    return;
  }
  const line = el('p', 'state-text', errorText(result.error));
  line.setAttribute('role', 'alert');
  box.append(line);
}

start();
