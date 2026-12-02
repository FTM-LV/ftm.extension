// The page script. On the automatic sites Chrome runs it on every page; on a
// person's own automatic site (Monitor and higher) it runs through the
// background's dynamic registration, after own-site.js; on any other page the
// background injects it when the person clicks the FTM icon (activeTab: that
// tab only, until it navigates).
//
// What is read: in automatic mode the page's content only (its single main
// landmark when it has one, and never its banner, navigation or footer
// landmarks, where a site names its own publisher on every page); after a
// click on the icon everything, because on a company's own site the footer
// is where its name and number are. A company named only in that frame is
// then listed apart, as the website's own, and not counted as one of the
// page's companies.
//
// One scan: read the visible text (page/text.js), find candidates
// (detect.js), ask the background for FTM's answers with nothing but the
// numbers and names found, underline what the rules allow (shared/present.js)
// and tell the background how many companies there are (the icon badge). The
// side panel asks this script for the list.
//
// The page's DOM is only read. Underlines are CSS highlights; the card is one
// element under <html> while it is shown. Signed in, the background says
// which of the page's companies the workspace monitors (it matches them
// against its own copy of the list; nothing is asked of FTM for this), and
// the card's Monitor acts in place.
//
// A page's own scripts can read the highlight registry and measure the card's
// host element. So the monitored companies get their own underline only where
// the extension runs by itself (the built-in automatic sites and the person's
// own sites); on a page read after a click on the icon, nothing the page can
// observe depends on which companies are monitored: one highlight, painted
// once, and a card whose box is the same in every monitoring state. There the
// state shows only inside the card and in the panel. A changing page is scanned again
// one second after it stops changing (at most ten seconds after the first
// change), at most five times.

import { detect } from '../detect.js';
import { buildText, isFrameLandmark, inFrame } from './text.js';
import { Underlines, rangesFor } from './highlight.js';
import { CardHost } from './card-host.js';
import { arrange, emptyAnswers, unanswered, GROUPS } from '../shared/present.js';
import { renderCard } from '../shared/card-view.js';
import { createTranslator } from '../shared/i18n.js';
import { createFormat } from '../shared/format.js';
import { autoSiteOf } from '../shared/sites.js';
import { normalizeSettings } from '../shared/settings.js';
import { shortName } from '../shared/legal-forms.js';

const RESCAN_DELAY = 1000;
const RESCAN_MAX_WAIT = 10000;
const MAX_RESCANS = 5;
const HOVER_DELAY = 350;
const CLOSE_DELAY = 300;

export function start() {
  // Started by the own-site registration (own-site.js ran just before)?
  const own = globalThis.__ftmOwnSite === true;
  delete globalThis.__ftmOwnSite;
  // Injected a second time (a click on a page that already has the script):
  // the first copy answers.
  if (globalThis.__ftmPage) {
    if (!own) globalThis.__ftmPage.scan('click');
    return;
  }
  if (!document.body) return;
  const page = new PageScan(window, { own });
  globalThis.__ftmPage = page;
  page.init().catch(() => {});
}

class PageScan {
  constructor(win, { own = false } = {}) {
    this.win = win;
    this.doc = win.document;
    this.site = autoSiteOf(win.location.href);
    // A person's own automatic site: the host name, for the panel. Read like an automatic site.
    this.own = !this.site && own ? win.location.hostname : null;
    this.monitor = null; // {canMonitor, states, usage} while signed in
    this.monitorUi = new Map(); // regcode -> {busy, error, changed} for the open card
    this.settings = normalizeSettings(null);
    this.lang = 'lv';
    this.t = createTranslator('lv', {});
    this.fmt = createFormat('lv');
    this.status = 'idle'; // idle | scanning | done | error
    this.error = null;
    this.answers = emptyAnswers();
    this.result = null;
    this.map = null;
    this.view = null;
    this.items = [];
    this.perf = null;
    this.scanning = false;
    this.again = false;
    this.rescans = 0;
    this.version = 0;
    this.whole = false; // read the whole page (after a click) or the content only (automatic mode)
    this.scope = null; // what the last scan read: 'whole', 'main' or 'content'
    this.observer = null;
    this.underlines = new Underlines(win);
    this.card = new CardHost(this.doc);
    this.cards = new Map();
    this.pointer = { x: -1, y: -1, frame: 0 };
    this.hover = null;
    this.openTimer = 0;
    this.closeTimer = 0;
    this.openItem = null;
    this.listening = false;
  }

  async init() {
    await this.loadSettings();
    // The background tells this script when settings or the monitored companies change
    // (it cannot read the extension's storage itself).
    chrome.runtime.onMessage.addListener((message, sender, reply) => this.onMessage(message, reply));
    // On an automatic site the scan starts by itself unless the person turned
    // that site off (an own site is turned off by unregistering it); a page
    // opened in a background tab waits until it is seen. Anywhere else this
    // script only exists because of a click.
    const automatic = Boolean(this.site || this.own);
    if (this.site && !this.settings.auto[this.site]) return;
    if (automatic && this.doc.visibilityState === 'hidden') {
      const onVisible = () => {
        if (this.doc.visibilityState !== 'visible') return;
        this.doc.removeEventListener('visibilitychange', onVisible);
        this.scan('load');
      };
      this.doc.addEventListener('visibilitychange', onVisible);
      return;
    }
    this.scan(automatic ? 'load' : 'click');
  }

  async loadSettings() {
    const reply = await send({ type: 'hello' });
    if (reply && reply.settings) this.applyLanguage(reply);
  }

  applyLanguage(reply) {
    this.settings = normalizeSettings(reply.settings);
    this.lang = reply.lang;
    this.t = createTranslator(reply.lang, reply.messages);
    this.fmt = createFormat(reply.lang);
  }

  /** Settings changed in the panel: ask the background again, then redraw what changed. */
  async onSettings() {
    const before = this.settings;
    const lang = this.lang;
    await this.loadSettings();
    const next = this.settings;
    if (this.lang !== lang && this.openItem) this.renderOpenCard();
    if (next.underline !== before.underline || (this.automatic && next.markMonitored !== before.markMonitored)) this.paint();
  }

  /** Which of this page's companies the workspace monitors, from the background; null when signed out. */
  async loadMonitor() {
    const regcodes = this.view ? GROUPS.flatMap((g) => this.view.groups[g].map((item) => item.regcode)).filter(Boolean) : [];
    if (!regcodes.length) {
      this.monitor = null;
      return;
    }
    const reply = await send({ type: 'monitorStates', regcodes: [...new Set(regcodes)] });
    this.monitor = reply && reply.signedIn ? { canMonitor: reply.canMonitor === true, states: { ...(reply.states || {}) }, usage: reply.usage || null } : null;
  }

  async onMonitoredChanged() {
    await this.loadMonitor();
    // Elsewhere the underlines do not change with the monitored set: nothing is painted again.
    if (this.automatic) this.paint();
    if (this.openItem) this.renderOpenCard();
  }

  /** The extension runs here by itself: a built-in automatic site, or the person's own site. */
  get automatic() {
    return Boolean(this.site || this.own);
  }

  onMessage(message, reply) {
    if (!message || typeof message !== 'object') return false;
    if (message.type === 'scan') {
      this.scan('click');
      reply({ ok: true });
      return false;
    }
    if (message.type === 'getState') {
      reply(this.state());
      return false;
    }
    if (message.type === 'reveal') {
      reply({ ok: this.reveal(message.regcode) });
      return false;
    }
    if (message.type === 'settingsChanged') this.onSettings();
    if (message.type === 'monitoredChanged') this.onMonitoredChanged();
    return false;
  }

  /** What the panel shows. Companies and names only; no page text. */
  state() {
    return {
      version: this.version,
      status: this.status,
      error: this.error,
      site: this.site,
      own: this.own,
      // The host name, for the panel's "Always run on this site" (https pages only); never sent anywhere.
      host: this.win.location.protocol === 'https:' ? this.win.location.hostname : null,
      auto: this.site ? Boolean(this.settings.auto[this.site]) : false,
      count: this.view ? this.view.count : 0,
      groups: this.view ? this.view.groups : null,
      underlined: this.view ? new Set(this.view.underline.map((u) => u.regcode)).size : 0,
      truncated: this.result ? Object.values(this.result.truncated).some(Boolean) : false,
      rescans: this.rescans,
      scope: this.scope,
      perf: this.perf,
    };
  }

  async scan(reason) {
    let widened = false;
    if (reason === 'click') {
      this.rescans = 0;
      // A click asks for the whole page: if the automatic scan read only the content, read again.
      widened = !this.whole;
      this.whole = true;
    }
    if (!this.site && !this.own) this.whole = true;
    if (this.scanning) {
      this.again = true;
      return;
    }
    // A click on a page already scanned whole only brings the list up to date.
    if (reason === 'click' && !widened && this.status === 'done' && !this.error && !this.again) {
      this.watch();
      this.notify();
      return;
    }
    this.scanning = true;
    this.status = 'scanning';
    this.notify();
    try {
      await this.runScan();
    } catch (error) {
      this.status = 'error';
      this.error = { kind: 'error' };
    } finally {
      this.scanning = false;
      this.version++;
      this.notify();
      this.watch();
      if (this.again) {
        this.again = false;
        this.scheduleRescan();
      }
    }
  }

  async runScan() {
    const win = this.win;
    const now = () => win.performance.now();
    const startedAt = now();
    const scheduler = win.scheduler;
    const pause = scheduler && typeof scheduler.yield === 'function' ? () => scheduler.yield() : () => new Promise((r) => setTimeout(r, 0));
    const whole = this.whole;
    const main = whole ? null : mainLandmark(this.doc);
    const built = await buildText(main || this.doc.body, {
      styleOf: (el) => win.getComputedStyle(el),
      now,
      pause,
      budgetMs: 8,
      withoutFrame: !whole,
      markFrame: whole,
    });
    this.scope = whole ? 'whole' : main ? 'main' : 'content';
    await pause();
    const t0 = now();
    const result = detect(built.text);
    const detectMs = now() - t0;

    // One request for what is not answered yet; the background answers the rest from its cache.
    const ask = unanswered(result, this.answers);
    let error = null;
    if (ask.codes.length || ask.names.length) {
      const reply = await send({ type: 'resolve', codes: ask.codes, names: ask.names });
      if (!reply) error = { kind: 'error' };
      else {
        mergeAnswers(this.answers, reply.answers);
        error = reply.error || null;
      }
    }

    this.result = result;
    this.map = built;
    this.view = arrange(result.candidates, this.answers, { inFrame: (c) => inFrame(built.frame, c.start) });
    const t1 = now();
    this.items = rangesFor(this.doc, built, this.view.underline);
    this.paint();
    const paintMs = now() - t1;

    this.error = error;
    this.status = error && !this.view.count ? 'error' : 'done';
    this.perf = {
      chars: built.text.length,
      textNodes: built.nodes.length,
      elements: built.elements,
      textMs: round(built.totalMs),
      textSlices: built.slices,
      longestSliceMs: round(built.longestSliceMs),
      sliceP75Ms: round(percentile(built.sliceMs, 0.75)),
      detectMs: round(detectMs),
      paintMs: round(paintMs),
      candidates: result.candidates.length,
      underlined: this.items.length,
      asked: ask.codes.length + ask.names.length,
      startedAt: round(startedAt),
      finishedAt: round(now()),
    };
    // Which of these companies are monitored (signed in only) is asked after
    // painting, so that the scan itself is exactly what it is signed out;
    // monitored companies get their underline a moment later.
    this.loadMonitor().then(() => {
      if (this.automatic && this.monitor && Object.keys(this.monitor.states).length) this.paint();
      if (this.monitor && this.openItem) this.renderOpenCard();
    }, () => {});
  }

  /** Draw or remove the underlines and the pointer watch, following the settings. */
  paint() {
    if (this.settings.underline && this.items.length) {
      // Companies the workspace monitors get the second underline (unless the person turned that off).
      // Only where the extension runs by itself (see the top of this file).
      const states = this.automatic && this.monitor && this.settings.markMonitored ? this.monitor.states : null;
      this.underlines.set(this.items, states ? (item) => Boolean(states[item.regcode]) : null);
      this.listen(true);
    } else {
      this.underlines.clear();
      this.listen(false);
      this.closeCard();
    }
  }

  notify() {
    const count = this.view ? this.view.count : 0;
    send({ type: 'pageState', status: this.status, count, version: this.version, error: this.error });
  }

  // --- changes to the page -------------------------------------------------

  watch() {
    if (this.observer || this.rescans >= MAX_RESCANS) return;
    this.observer = new MutationObserver((records) => {
      if (records.some(relevant)) this.scheduleRescan();
    });
    this.observer.observe(this.doc.body, { childList: true, subtree: true, characterData: true });
  }

  scheduleRescan() {
    if (this.rescans >= MAX_RESCANS) {
      this.stopWatching();
      return;
    }
    const now = Date.now();
    if (!this.firstChange) this.firstChange = now;
    clearTimeout(this.rescanTimer);
    const wait = Math.min(RESCAN_DELAY, Math.max(0, this.firstChange + RESCAN_MAX_WAIT - now));
    this.rescanTimer = setTimeout(() => {
      this.firstChange = 0;
      this.rescans++;
      if (this.rescans >= MAX_RESCANS) this.stopWatching();
      this.scan('change');
    }, wait);
  }

  stopWatching() {
    if (this.observer) this.observer.disconnect();
    this.observer = null;
  }

  // --- the card ---------------------------------------------------------------

  listen(on) {
    if (on === this.listening) return;
    this.listening = on;
    const doc = this.doc;
    const win = this.win;
    if (on) {
      this.onMove = (event) => this.pointerMoved(event);
      this.onScroll = () => this.closeCard();
      this.onKey = (event) => {
        if (event.key === 'Escape' && this.card.open) this.closeCard();
      };
      this.onLeave = () => this.closeCard();
      doc.addEventListener('pointermove', this.onMove, { passive: true, capture: true });
      doc.addEventListener('scroll', this.onScroll, { passive: true, capture: true });
      doc.addEventListener('keydown', this.onKey, { capture: true });
      win.addEventListener('blur', this.onLeave);
      win.addEventListener('resize', this.onLeave);
      doc.addEventListener('visibilitychange', this.onLeave);
    } else {
      doc.removeEventListener('pointermove', this.onMove, { capture: true });
      doc.removeEventListener('scroll', this.onScroll, { capture: true });
      doc.removeEventListener('keydown', this.onKey, { capture: true });
      win.removeEventListener('blur', this.onLeave);
      win.removeEventListener('resize', this.onLeave);
      doc.removeEventListener('visibilitychange', this.onLeave);
    }
  }

  pointerMoved(event) {
    if (event.pointerType === 'touch') return;
    this.pointer.x = event.clientX;
    this.pointer.y = event.clientY;
    if (this.pointer.frame) return;
    this.pointer.frame = this.win.requestAnimationFrame(() => {
      this.pointer.frame = 0;
      this.checkPointer();
    });
  }

  checkPointer() {
    const { x, y } = this.pointer;
    if (this.card.contains(x, y)) {
      clearTimeout(this.closeTimer);
      clearTimeout(this.openTimer);
      this.hover = null;
      return;
    }
    const hit = this.underlines.hit(x, y);
    if (hit) {
      if (this.openItem && hit.item === this.openItem) {
        clearTimeout(this.closeTimer);
        return;
      }
      if (!this.hover || this.hover.item !== hit.item) {
        this.hover = hit;
        clearTimeout(this.openTimer);
        this.openTimer = setTimeout(() => {
          if (this.hover === hit) this.openCard(hit);
        }, HOVER_DELAY);
      }
      return;
    }
    this.hover = null;
    clearTimeout(this.openTimer);
    if (this.openItem && !this.closeTimer) {
      this.closeTimer = setTimeout(() => {
        this.closeTimer = 0;
        const { x: px, y: py } = this.pointer;
        if (!this.card.contains(px, py)) this.closeCard();
      }, CLOSE_DELAY);
    }
  }

  openCard(hit) {
    clearTimeout(this.closeTimer);
    this.closeTimer = 0;
    this.openItem = hit.item;
    this.anchor = hit.rect;
    this.underlines.setActive(hit.item);
    const regcode = hit.item.regcode;
    const company = this.answers.companies[regcode] || null;
    this.card.show(this.cardContent(regcode), hit.rect, shortName(company && company.name) || regcode);
    if (!this.cards.has(regcode)) {
      const request = send({ type: 'card', regcode }).then((reply) => {
        const entry = reply && reply.card ? { state: 'ready', card: reply.card } : { state: 'error', error: (reply && reply.error) || { kind: 'error' } };
        // A failed card is asked again the next time it is opened.
        if (entry.state === 'ready') this.cards.set(regcode, entry);
        else this.cards.delete(regcode);
        this.failed = entry.state === 'error' ? { regcode, entry } : null;
        if (this.openItem && this.openItem.regcode === regcode) this.renderOpenCard();
      });
      this.cards.set(regcode, { state: 'loading', request });
    }
  }

  cardContent(regcode) {
    const entry = this.cards.get(regcode) || (this.failed && this.failed.regcode === regcode ? this.failed.entry : null);
    const model = {
      regcode,
      company: this.answers.companies[regcode] || null,
      state: entry ? entry.state : 'loading',
      card: entry && entry.card,
      error: entry && entry.error,
      monitor: this.monitorModel(regcode),
    };
    // compact: the card's box is the same in every monitoring state (the page can measure it).
    return renderCard(this.doc, model, { t: this.t, fmt: this.fmt, lang: this.lang }, { brand: true, titleLevel: 2, compact: true, onMonitor: (on) => this.toggleMonitor(regcode, on) });
  }

  /** The card's monitoring part: null when signed out (the card then links to the website as before). */
  monitorModel(regcode) {
    if (!this.monitor) return null;
    const ui = this.monitorUi.get(regcode) || {};
    return { state: this.monitor.states[regcode] || 'none', canMonitor: this.monitor.canMonitor, busy: ui.busy || null, error: ui.error || null, changed: Boolean(ui.changed) };
  }

  /** Monitor or Stop, clicked in the card: the background sends this one registration number to FTM. */
  async toggleMonitor(regcode, on) {
    if (!this.monitor) return;
    this.monitorUi.set(regcode, { busy: on ? 'start' : 'stop' });
    this.renderOpenCard();
    const reply = await send({ type: 'setMonitoring', regcode, on });
    if (reply && reply.ok) {
      if (this.monitor) {
        if (reply.state === 'direct' || reply.state === 'group') this.monitor.states[regcode] = reply.state;
        else delete this.monitor.states[regcode];
      }
      this.monitorUi.set(regcode, { changed: true });
      if (this.automatic) this.paint();
    } else {
      const error = reply ? { kind: reply.kind, retryAt: reply.retryAt, monitoring: reply.monitoring } : { kind: 'error' };
      if (reply && reply.kind === 'monitored_by_group' && this.monitor) this.monitor.states[regcode] = 'group';
      this.monitorUi.set(regcode, { error });
    }
    this.renderOpenCard();
  }

  renderOpenCard() {
    if (!this.openItem) return;
    this.card.update(this.cardContent(this.openItem.regcode));
  }

  closeCard() {
    clearTimeout(this.openTimer);
    clearTimeout(this.closeTimer);
    this.closeTimer = 0;
    this.hover = null;
    if (!this.openItem && !this.card.open) return;
    this.openItem = null;
    this.failed = null;
    this.monitorUi.clear();
    this.card.hide();
    this.underlines.setActive(null);
  }

  /** Scroll the first underline of a company into view and mark it for a moment. */
  reveal(regcode) {
    const item = this.underlines.first(regcode);
    if (!item) return false;
    const rect = item.range.getBoundingClientRect();
    const reduce = this.win.matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.win.scrollBy({ top: rect.top - this.win.innerHeight / 3, behavior: reduce ? 'auto' : 'smooth' });
    this.underlines.setActive(item);
    clearTimeout(this.revealTimer);
    this.revealTimer = setTimeout(() => {
      if (!this.openItem) this.underlines.setActive(null);
    }, 2500);
    return true;
  }
}

/**
 * The page's main content: its one visible main landmark (`main` or
 * role="main", not inside a banner, navigation or footer), or null when it
 * has none or several.
 */
function mainLandmark(doc) {
  const visible = [...doc.querySelectorAll('main, [role="main"]')].filter((el) => {
    if (el.hidden || el.parentElement?.closest('main, [role="main"]')) return false;
    for (let p = el.parentElement; p && p !== doc.body; p = p.parentElement) if (isFrameLandmark(p, false)) return false;
    return typeof el.checkVisibility === 'function' ? el.checkVisibility() : el.getClientRects().length > 0;
  });
  return visible.length === 1 ? visible[0] : null;
}

// Mutations inside scripts and styles do not change the text.
function relevant(record) {
  const target = record.target.nodeType === 1 ? record.target : record.target.parentNode;
  if (!target) return false;
  const name = target.localName;
  return name !== 'script' && name !== 'style' && name !== 'noscript' && name !== 'template';
}

function mergeAnswers(answers, incoming) {
  if (!incoming) return;
  Object.assign(answers.codes, incoming.codes || {});
  Object.assign(answers.names, incoming.names || {});
  Object.assign(answers.companies, incoming.companies || {});
}

function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
}

function round(ms) {
  return Math.round(ms * 10) / 10;
}

/** A message to the background; null when it cannot be reached (the extension was updated or reloaded). */
function send(message) {
  try {
    return chrome.runtime.sendMessage(message).catch(() => null);
  } catch {
    return Promise.resolve(null);
  }
}
