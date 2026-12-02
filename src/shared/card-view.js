// The company card as DOM, built with createElement and textContent only
// (nothing is parsed as HTML). The same card appears on the page, inside a
// closed shadow root, and in the side panel when a row is opened.
//
// What it shows (owner's brief, contract section 2): name, legal form,
// active or removed with the date, address, industry; from the latest annual
// report revenue, net profit, total assets, equity and employees with the
// year; net profit margin, return on equity, equity ratio and current ratio;
// taxes paid with their year, and VID's employee count where the report has
// none. A figure FTM does not have is left out and a section with nothing in
// it is not drawn: there are no zeros or dashes standing in for "unknown".
// The figures sit in a grid that closes up around a missing tile, so no
// placeholder is needed to keep the layout. When the annual report's
// rounding unit is in doubt (`financials.quality`), the amounts are not
// shown; employees and the ratios, which do not depend on the unit, are.
//
// Monitoring: signed out, "Monitor" is the link to the website it always
// was. Signed in, it starts monitoring in place and the card shows the
// state: monitored (with "Stop monitoring"), monitored through a group
// (managed on the website), the plan's allowance used up (with the plans
// page), or, for a member who may not change monitoring, the state alone.

import { legalFormLabel, shortName } from './legal-forms.js';
import { companyUrl, monitorUrl, monitoringUrl, plansUrl } from './links.js';
import { logoElement } from './logo.js';
import { naceEnglish } from './nace-en.js';
import { isRemoved } from './present.js';

let counter = 0;

/**
 * @param {Document} doc
 * @param {{regcode: string, company?: object|null, card?: object|null,
 *   state: 'loading'|'ready'|'error', error?: {kind: string, retryAt?: number},
 *   monitor?: MonitorModel|null}} model
 *   `monitor` null or absent: signed out ("Monitor" links to the website).
 * @param {{t: Function, fmt: object, lang: 'lv'|'en'}} ctx
 * @param {{brand?: boolean, titleLevel?: number|null, compact?: boolean, onMonitor?: (on: boolean) => void}} [options]
 *   `brand` adds the FTM mark (the card on a page must say whose it is);
 *   `compact` (the card on a page): the monitoring state takes the same room
 *   in every state, one row of actions and no note under it, because the page
 *   can measure the card's box ("monitored in a group" links to the website
 *   instead of a note); a note appears only after the person's own click;
 *   `titleLevel` is the heading level of the name, or null to leave the name
 *   out (the panel row already shows it). Section headings are one level lower.
 *   `onMonitor` is called with true (Monitor) or false (Stop) on the person's click.
 * @returns {HTMLElement}
 *
 * @typedef {{state: 'none'|'direct'|'group', canMonitor: boolean, busy?: 'start'|'stop'|null,
 *   error?: {kind: string, retryAt?: number, monitoring?: {used: number, limit: number|null}}|null,
 *   changed?: boolean}} MonitorModel
 *   `changed`: the person's own click just changed it (the new state is announced).
 */
export function renderCard(doc, model, ctx, options = {}) {
  const { t, fmt, lang } = ctx;
  const id = `fc${++counter}`;
  const el = (tag, className, text) => {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  };

  const card = model.state === 'ready' && model.card ? model.card : null;
  // Identity from the card when it is in, from the resolve answer before that.
  const who = { ...(model.company || {}), ...(card || {}) };
  const regcode = who.regcode || model.regcode;
  const titleLevel = options.titleLevel === undefined ? 2 : options.titleLevel;
  const sectionTag = `h${Math.min(6, (titleLevel || 2) + 1)}`;

  const root = el('article', 'fc');
  root.dataset.regcode = regcode;
  const head = el('header', 'fc-head');
  const main = el('div', 'fc-head-main');
  if (titleLevel) {
    const title = el(`h${titleLevel}`, 'fc-title', shortName(who.name) || regcode);
    title.id = `${id}-title`;
    root.setAttribute('aria-labelledby', title.id);
    main.append(title);
  }
  const form = legalFormLabel(who.type, lang);
  if (form) main.append(el('p', 'fc-meta', form));
  head.append(main);
  if (options.brand) {
    // Whose card this is: on someone else's page the reader must be able to tell.
    const mark = el('span', 'fc-mark');
    mark.title = 'FTM';
    mark.append(logoElement(doc, 22));
    head.append(mark);
  }
  root.append(head);
  const statusRow = el('div', 'fc-status-row');
  const status = statusText(who, t, fmt);
  if (status) statusRow.append(el('p', `fc-status fc-status--${status.kind}`, status.text));
  // The panel's row already shows the number; the card on a page and the search result show it here.
  if (titleLevel) {
    const code = el('p', 'fc-code');
    code.append(el('span', 'fc-sr', t('regcodeLabel') + ' '), regcode);
    statusRow.append(code);
  }
  if (statusRow.childElementCount) root.append(statusRow);

  const facts = el('dl', 'fc-facts');
  const fact = (label, value, className) => {
    if (!value) return;
    const dd = el('dd', className || '', value);
    // A long industry name is cut at two lines; the whole name stays in the tooltip.
    if (className) dd.title = value;
    facts.append(el('dt', '', label), dd);
  };
  // A postcode (LV-1230) never breaks at its hyphen.
  fact(t('address'), typeof who.address === 'string' ? who.address.replace(/\bLV-(\d{4})\b/g, 'LV\u2011$1') : '');
  if (card && card.nace && card.nace.code) {
    // The API names the class in Latvian; English comes from the extension's own table.
    const name = (lang === 'en' && naceEnglish(card.nace.code)) || card.nace.name || '';
    fact(t('industry'), name ? `${card.nace.code} ${name}` : card.nace.code, 'fc-clamp');
  }
  if (facts.childElementCount) root.append(facts);

  if (model.state === 'loading') {
    root.append(el('p', 'fc-line', t('cardLoading')));
    const skeleton = el('div', 'fc-skeleton');
    skeleton.setAttribute('aria-hidden', 'true');
    root.append(skeleton);
  } else if (model.state === 'error') {
    const line = el('p', 'fc-line fc-line--error', errorText(model.error, t, fmt));
    root.append(line);
  } else if (card) {
    const financial = financialSection(doc, card, ctx, el, sectionTag, id, regcode);
    if (financial) root.append(financial);
    const taxes = taxSection(card, ctx, el, sectionTag, id);
    if (taxes) root.append(taxes);
  }

  // The actions and, signed in, a line about monitoring under them: one footer
  // (on a page it stays in view when the card scrolls).
  const foot = el('div', 'fc-foot');
  const actions = el('div', 'fc-actions');
  actions.append(link(el, 'fc-button fc-button--primary', companyUrl(regcode, lang), t('openInFtm'), t('opensNewTab')));
  const monitor = model.monitor || null;
  foot.append(actions);
  if (!monitor) {
    // Signed out: the website's own Monitor. Monitoring is for companies in
    // the register; not offered for one that was removed.
    if (!isRemoved(who)) actions.append(link(el, 'fc-button fc-button--tonal', monitorUrl(regcode, lang), t('monitor'), t('opensNewTab')));
  } else {
    monitorActions(doc, el, actions, monitor, { ...ctx, removed: isRemoved(who), name: shortName(who.name) || regcode, compact: Boolean(options.compact) }, options.onMonitor);
    const note = monitorNote(el, monitor, ctx, Boolean(options.compact));
    if (note) foot.append(note);
  }
  root.append(foot);
  return root;
}

/** Signed in: Monitor, or the monitored state with Stop, in the actions row. */
function monitorActions(doc, el, actions, monitor, ctx, onMonitor) {
  const { t } = ctx;
  const click = (on) => (event) => {
    // Only the person's own click, never a synthetic one.
    if (!event.isTrusted || monitor.busy || typeof onMonitor !== 'function') return;
    onMonitor(on);
  };
  if (monitor.state === 'direct' || monitor.state === 'group') {
    // In a compact card, "monitored in a group" is itself the link to where groups are managed.
    const groupLink = ctx.compact && monitor.state === 'group';
    const chip = el(groupLink ? 'a' : 'span', 'fc-watch');
    chip.append(el('span', 'fc-watch-mark', '✓'), t(monitor.state === 'group' ? 'monitoredGroup' : 'monitored'));
    chip.firstChild.setAttribute('aria-hidden', 'true');
    if (groupLink) {
      chip.href = monitoringUrl(ctx.lang);
      chip.target = '_blank';
      chip.rel = 'noopener noreferrer';
      chip.title = t('monitorGroupNote');
      chip.append(el('span', 'fc-sr', ` (${t('monitorGroupNote')} ${t('opensNewTab')})`));
    }
    // The person's own click changed it: say so to a screen reader too.
    if (monitor.changed) chip.setAttribute('role', 'status');
    actions.append(chip);
    if (monitor.state === 'direct' && monitor.canMonitor) {
      // A short label beside "Monitored"; the accessible name says what and whom.
      const stop = el('button', 'fc-button fc-button--quiet', t(monitor.busy === 'stop' ? 'monitorStopping' : 'monitorStopShort'));
      stop.type = 'button';
      stop.dataset.monitorAction = 'stop';
      stop.setAttribute('aria-label', t(monitor.busy === 'stop' ? 'monitorStopping' : 'monitorStopNamed', { name: ctx.name }));
      if (monitor.busy) stop.setAttribute('aria-disabled', 'true');
      stop.addEventListener('click', click(false));
      actions.append(stop);
    }
    return;
  }
  // Not monitored: Monitor, for a member who may change monitoring and a company in the register.
  if (!monitor.canMonitor || ctx.removed) return;
  const start = el('button', 'fc-button fc-button--tonal', t(monitor.busy === 'start' ? 'monitorStarting' : 'monitor'));
  start.type = 'button';
  start.dataset.monitorAction = 'start';
  if (monitor.busy) start.setAttribute('aria-disabled', 'true');
  if (monitor.changed) {
    const done = el('span', 'fc-sr', t('monitorStopped'));
    done.setAttribute('role', 'status');
    actions.append(done);
  }
  start.addEventListener('click', click(true));
  actions.append(start);
}

/** A line under the actions: the group note (not in a compact card), or why a click did not work. */
function monitorNote(el, monitor, ctx, compact = false) {
  const { t, fmt, lang } = ctx;
  const linkTo = (href, text) => {
    const a = el('a', '', text);
    a.href = href;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.append(el('span', 'fc-sr', ` (${t('opensNewTab')})`));
    return a;
  };
  const error = monitor.error;
  if (error) {
    const kind = error.kind;
    if (kind === 'limit_reached') {
      const m = error.monitoring || {};
      const p = el('p', 'fc-note fc-note--plain');
      const text = Number.isFinite(m.limit) ? t.plural('monitorLimit', m.limit) : t('monitorLimitNoNumber');
      p.append(text + ' ', linkTo(plansUrl(lang), t('seePlans')));
      p.setAttribute('role', 'alert');
      return p;
    }
    if (kind === 'plan_required') {
      const p = el('p', 'fc-note fc-note--plain');
      p.append(t('monitorPlanRequired') + ' ', linkTo(plansUrl(lang), t('seePlans')));
      p.setAttribute('role', 'alert');
      return p;
    }
    if (kind === 'monitored_by_group') {
      const p = el('p', 'fc-note fc-note--plain');
      p.append(t('monitorByGroup') + ' ', linkTo(monitoringUrl(lang), t('manageOnFtm')));
      p.setAttribute('role', 'alert');
      return p;
    }
    const after = error.retryAt ? fmt.after(error.retryAt) : '';
    const key = {
      rate_limited: after ? 'monitorRateLimitedAfter' : 'monitorRateLimited',
      unavailable: 'monitorUnavailable',
      network: 'monitorUnavailable',
      signed_out: 'monitorSignedOut',
      revoked: 'monitorSignedOut',
      access_lost: 'monitorSignedOut',
      forbidden: 'monitorForbidden',
      not_found: 'monitorNotFound',
    }[kind] || 'monitorError';
    const p = el('p', 'fc-line fc-line--error', t(key, { after }));
    p.setAttribute('role', 'alert');
    return p;
  }
  if (monitor.state === 'group' && !compact) {
    const p = el('p', 'fc-line');
    p.append(t('monitorGroupNote') + ' ', linkTo(monitoringUrl(lang), t('manageOnFtm')));
    return p;
  }
  return null;
}

function link(el, className, href, label, hidden) {
  const a = el('a', className);
  a.href = href;
  a.target = '_blank';
  // No referrer: ftm.lv must not learn which page the card was opened on.
  a.rel = 'noopener noreferrer';
  a.append(label, el('span', 'fc-sr', ` (${hidden})`));
  return a;
}

/** Active or removed, with the date. */
export function statusText(who, t, fmt) {
  if (!who || typeof who.status !== 'string') return null;
  if (who.status === 'REGISTERED') {
    const date = fmt.date(who.registered);
    return { kind: 'active', text: date ? t('statusRegisteredOn', { date }) : t('statusRegistered') };
  }
  const date = fmt.date(who.terminated);
  return { kind: 'removed', text: date ? t('statusRemovedOn', { date }) : t('statusRemoved') };
}

function errorText(error, t, fmt) {
  const kind = error && error.kind;
  if (kind === 'rate_limited') return error.retryAt ? t('cardRateLimitedUntil', { after: fmt.after(error.retryAt) }) : t('cardRateLimited');
  if (kind === 'not_found') return t('cardNotFound');
  if (kind === 'unavailable' || kind === 'network') return t('cardUnavailable');
  return t('cardError');
}

const isNumber = (v) => typeof v === 'number' && Number.isFinite(v);

function financialSection(doc, card, ctx, el, sectionTag, id, regcode) {
  const { t, fmt, lang } = ctx;
  const f = card.financials;
  if (!f || typeof f !== 'object') return null;
  const quality = Array.isArray(f.quality) && f.quality.length > 0;

  // Amounts as tiles; employees and the ratios as a list beside their values.
  const tiles = [];
  const tile = (label, value, text) => {
    if (isNumber(value)) tiles.push({ label, text, negative: value < 0, wide: false });
  };
  if (!quality) {
    tile(t('revenue'), f.revenue, fmt.money(f.revenue));
    tile(t('netProfit'), f.net_income, fmt.money(f.net_income));
    tile(t('totalAssets'), f.total_assets, fmt.money(f.total_assets));
    tile(t('equity'), f.equity, fmt.money(f.equity));
  }
  // An odd tile out spans the row instead of leaving a hole.
  if (tiles.length % 2 === 1) tiles[tiles.length - 1].wide = true;

  const r = f.ratios && typeof f.ratios === 'object' ? f.ratios : {};
  const ratios = [];
  const ratio = (label, value, text) => {
    if (isNumber(value)) ratios.push({ label, text, negative: value < 0 });
  };
  ratio(t('employees'), f.employees, fmt.integer(f.employees));
  ratio(t('netMargin'), r.net_margin, fmt.percent(r.net_margin));
  ratio(t('roe'), r.roe, fmt.percent(r.roe));
  ratio(t('equityRatio'), r.equity_ratio, fmt.percent(r.equity_ratio));
  ratio(t('currentRatio'), r.current_ratio, fmt.ratio(r.current_ratio));

  if (!tiles.length && !ratios.length && !quality) return null;

  const section = el('section', 'fc-section');
  const heading = el(sectionTag, 'fc-section-title');
  heading.id = `${id}-fin`;
  section.setAttribute('aria-labelledby', heading.id);
  heading.append(doc.createTextNode(t('annualReport') + ' '), el('span', 'fc-year', fmt.year(f.year)));
  section.append(heading);

  if (tiles.length) {
    const grid = el('dl', 'fc-grid');
    for (const item of tiles) {
      const cell = el('div', 'fc-tile' + (item.wide ? ' fc-tile--wide' : ''));
      cell.append(el('dt', '', item.label), el('dd', item.negative ? 'fc-neg' : '', item.text));
      grid.append(cell);
    }
    section.append(grid);
  }
  if (ratios.length) {
    const list = el('dl', 'fc-ratios');
    for (const item of ratios) {
      const row = el('div');
      row.append(el('dt', '', item.label), el('dd', item.negative ? 'fc-neg' : '', item.text));
      list.append(row);
    }
    section.append(list);
  }
  if (quality) {
    const note = el('p', 'fc-note', t('qualityNote', { year: fmt.year(f.year) }) + ' ');
    const a = el('a', '', t('qualityLink'));
    a.href = companyUrl(regcode, lang);
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    note.append(a);
    section.append(note);
  }
  return section;
}

function taxSection(card, ctx, el, sectionTag, id) {
  const { t, fmt } = ctx;
  const x = card.taxes;
  if (!x || typeof x !== 'object') return null;
  const reportEmployees = card.financials && isNumber(card.financials.employees);
  const paid = isNumber(x.paid) ? fmt.money(x.paid) : '';
  const employees = !reportEmployees && isNumber(x.employees) ? t('vidEmployees', { count: fmt.integer(x.employees) }) : '';
  if (!paid && !employees) return null;

  const section = el('section', 'fc-section');
  const row = el('div', 'fc-tax');
  const heading = el(sectionTag, 'fc-section-title');
  heading.id = `${id}-tax`;
  section.setAttribute('aria-labelledby', heading.id);
  heading.append(el('span', '', t('taxesPaid') + ' '), el('span', 'fc-year', fmt.year(x.year)));
  row.append(heading);
  if (paid) row.append(el('span', 'fc-tax-value' + (x.paid < 0 ? ' fc-neg' : ''), paid));
  if (employees) row.append(el('span', 'fc-tax-extra', employees));
  section.append(row);
  return section;
}
