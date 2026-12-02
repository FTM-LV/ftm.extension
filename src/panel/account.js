// The side panel's account parts: the account block (sign in, who is signed
// in, sign out), the latest changes in monitored companies, "Always run on
// this site" and the list of the person's own sites. panel.js owns the page
// and calls these with its state; everything here only draws and sends
// messages to the background, which holds the tokens and talks to FTM.
//
// Signed out, the panel shows one quiet block: two lines on what signing in
// adds and a Sign in button. Nothing else in the panel or the card asks
// anyone to sign in.

import { accountUrl, monitoringUrl, plansUrl, companyUrl } from '../shared/links.js';
import { changeLabelKey, unseen, isUnseen } from '../shared/changes.js';
import { offerFor, originPattern, OWN_SITES_MAX } from '../shared/own-sites.js';
import { shortName } from '../shared/legal-forms.js';

const NOTICES = {
  cancelled: 'noticeCancelled',
  denied: 'noticeDenied',
  unavailable: 'noticeUnavailable',
  error: 'noticeError',
  revoked: 'noticeRevoked',
  access_lost: 'noticeAccessLost',
  signed_out: 'noticeSignedOut',
};

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

function outLink(className, href, text, t) {
  const a = el('a', className, text);
  a.href = href;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  a.append(el('span', 'fc-sr', ` (${t('opensNewTab')})`));
  return a;
}

/** A quiet one-line note with a link to the plans page (Free: what Monitor and higher add). */
export function lockedLine(text, ctx) {
  const p = el('p', 'quiet-line', text + ' ');
  p.append(outLink('text-link', plansUrl(ctx.lang), ctx.t('seePlans'), ctx.t));
  return p;
}

/**
 * The account block.
 * @param {HTMLElement} box
 * @param {object|null} account the background's view (account.js view())
 * @param {{t: Function, fmt: object, lang: string, signingIn: boolean, signingOut: boolean,
 *   onSignIn: Function, onSignOut: Function, onDismiss: Function}} ctx
 */
export function renderAccount(box, account, ctx) {
  const { t, fmt, lang } = ctx;
  box.replaceChildren();
  const title = el('h2', 'section-title', t('accountTitle'));
  title.id = 'account-title';
  box.append(title);
  if (!account) return;

  const reason = account.reason && NOTICES[account.reason];
  if (reason && !ctx.signingIn) {
    const notice = el('div', `notice notice--row${['revoked', 'access_lost', 'unavailable', 'error'].includes(account.reason) ? ' notice--strong' : ''}`);
    notice.setAttribute('role', ['signed_out', 'cancelled'].includes(account.reason) ? 'status' : 'alert');
    notice.append(el('span', '', t(reason)));
    const close = el('button', 'icon-button icon-button--small', '×');
    close.type = 'button';
    close.setAttribute('aria-label', t('dismiss'));
    close.addEventListener('click', ctx.onDismiss);
    notice.append(close);
    box.append(notice);
  }

  if (account.status !== 'signed_in' || !account.me) {
    box.append(el('p', 'account-why', t('signInWhy1')), el('p', 'account-why', t('signInWhy2')));
    const actions = el('div', 'account-actions');
    const button = el('button', 'button button--tonal', t('signIn'));
    button.type = 'button';
    button.id = 'sign-in';
    if (ctx.signingIn) {
      button.setAttribute('aria-disabled', 'true');
      const wait = el('p', 'account-wait', t('signingIn'));
      wait.setAttribute('role', 'status');
      actions.append(button, wait);
    } else actions.append(button);
    button.addEventListener('click', () => {
      if (!ctx.signingIn) ctx.onSignIn();
    });
    box.append(actions);
    return;
  }

  const me = account.me;
  if (account.problem) {
    const p = el('p', 'notice');
    p.setAttribute('role', 'status');
    p.textContent = t('accountProblem');
    box.append(p);
  }
  const email = el('p', 'account-email', me.account.email);
  box.append(email);
  const facts = el('dl', 'account-facts');
  const fact = (label, value) => {
    const row = el('div');
    row.append(el('dt', '', label), el('dd', '', value));
    facts.append(row);
    return row;
  };
  fact(t('accountWorkspace'), me.workspace.name || '—');
  // FTM names the plan, in English; its code is internal and never shown or relied on.
  // The free plan's name is a word, written in the panel's language as on the website;
  // every other name (Monitor, Pro, Team, Business, Freemium) is a name, shown as sent.
  if (me.plan.name) fact(t('accountPlan'), !me.plan.paid && me.plan.name === 'Free' ? t('planFree') : me.plan.name);
  // `monitoring` is null for a member who may not see the workspace's monitoring.
  const used = me.monitoring ? me.monitoring.used : null;
  const limit = me.monitoring ? me.monitoring.limit : null;
  const usageRow = me.monitoring
    ? fact(t('accountMonitored'), Number.isFinite(limit) && limit > 0 ? t('accountUsage', { used: fmt.integer(used), limit: fmt.integer(limit) }) : t.plural('accountUsageUnlimited', used))
    : null;
  box.append(facts);
  if (usageRow && Number.isFinite(limit) && limit > 0) {
    // A thin meter under the numbers; the numbers say it in words.
    const meter = el('div', 'meter' + (used >= limit ? ' meter--full' : ''));
    meter.setAttribute('aria-hidden', 'true');
    const fill = el('span', 'meter-fill');
    fill.style.width = `${Math.min(100, Math.round((used / limit) * 100))}%`;
    meter.append(fill);
    usageRow.querySelector('dd').append(meter);
  }
  if (!me.monitoring) box.append(el('p', 'account-note', t('accountNoMonitoring')));
  else if (!me.can.monitor) box.append(el('p', 'account-note', t('accountReadOnly')));

  const actions = el('div', 'account-actions');
  actions.append(outLink('text-link', monitoringUrl(lang), t('accountManage'), t));
  const out = el('button', 'button button--tonal button--small', t(ctx.signingOut ? 'signingOut' : 'signOut'));
  out.type = 'button';
  out.id = 'sign-out';
  if (ctx.signingOut) out.setAttribute('aria-disabled', 'true');
  out.addEventListener('click', () => {
    if (!ctx.signingOut) ctx.onSignOut();
  });
  actions.append(out);
  box.append(actions);
  const connected = el('p', 'account-note', t('accountConnected') + ' ');
  connected.append(outLink('text-link', accountUrl(lang), t('accountPage'), t));
  box.append(connected);
}

/**
 * The changes section: the latest changes for Monitor and higher, one quiet
 * line on Free, nothing when signed out.
 * @param {HTMLElement} box
 * @param {object|null} account
 * @param {{t, fmt, lang, open: boolean, seenBase: string|null, onToggle: (open: boolean) => void}} ctx
 */
export function renderChanges(box, account, ctx) {
  const { t, fmt, lang } = ctx;
  box.replaceChildren();
  if (!account || account.status !== 'signed_in' || !account.me) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  if (!account.entitled.changes) {
    box.append(lockedLine(t('changesLocked'), ctx));
    return;
  }
  const changes = account.changes || { list: null, seen: null, limit: 20 };
  const details = el('details', 'changes-box');
  details.open = ctx.open;
  const summary = el('summary');
  summary.append(el('span', 'changes-title', t('changesTitle')));
  const fresh = changes.list ? unseen(changes.list, changes.seen, changes.limit) : { count: 0, more: false };
  if (fresh.count > 0) {
    const badge = el('span', 'badge', fresh.more ? t('changesNewMore', { count: fmt.integer(fresh.count) }) : t.plural('changesNew', fresh.count));
    summary.append(badge);
  }
  details.append(summary);
  const body = el('div', 'changes-body');
  if (!changes.list) {
    const p = el('p', 'quiet-line', t(changes.error ? 'changesFailed' : 'changesLoading'));
    p.setAttribute('role', 'status');
    body.append(p);
  } else {
    if (changes.error) body.append(el('p', 'notice', t('changesFailed')));
    if (!changes.list.length) body.append(el('p', 'quiet-line', t('changesEmpty')));
    else {
      const list = el('ul', 'change-list');
      for (const change of changes.list) {
        const li = el('li');
        const a = el('a', 'change');
        a.href = companyUrl(change.regcode, lang);
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.append(el('span', 'change-name', shortName(change.name) || change.regcode));
        a.append(el('span', 'change-type', t(changeLabelKey(change.type))));
        const when = el('span', 'change-when', t('changesDetected', { when: fmt.detected(change.detected_at) }));
        if (isUnseen(change, ctx.seenBase)) {
          when.append(' ', el('span', 'tag-new', t('changesNewLabel')));
        }
        a.append(when, el('span', 'fc-sr', ` (${t('opensNewTab')})`));
        li.append(a);
        list.append(li);
      }
      body.append(list);
    }
  }
  body.append(outLink('text-link changes-all', monitoringUrl(lang), t('changesAll'), t));
  details.append(body);
  details.addEventListener('toggle', () => ctx.onToggle(details.open));
  box.append(details);
}

/**
 * "Always run on this site" for the page in front of the person; null when
 * nothing is to be shown (signed out, not an https page, a built-in site).
 * @param {{host: string|null, own: string|null}} page the page script's state
 * @param {object|null} account
 * @param {{t, lang, note: {host: string, kind: string}|null, busy: boolean, onSwitch: (host: string, on: boolean) => void}} ctx
 */
export function ownSiteControl(page, account, ctx) {
  const { t } = ctx;
  if (!account || account.status !== 'signed_in' || !page || !page.host) return null;
  const host = page.host;
  const offer = offerFor(host, { entitled: account.entitled.ownSites, sites: account.ownSites });
  if (offer.kind === 'none' || offer.kind === 'builtin') return null;
  const box = el('div', 'own-site');
  if (offer.kind === 'never') {
    box.append(el('p', 'quiet-line', t(`ownSiteNever_${offer.reason}`)));
    return box;
  }
  const row = el('label', 'switch-row');
  const input = el('input', 'switch');
  input.type = 'checkbox';
  input.setAttribute('role', 'switch');
  input.id = 'own-site-switch';
  input.checked = offer.kind === 'switch' && offer.on;
  input.disabled = offer.kind !== 'switch';
  if (ctx.busy) input.setAttribute('aria-busy', 'true');
  const text = el('span', 'switch-text');
  text.append(el('span', 'switch-title', t('ownSiteTitle', { host })));
  if (offer.kind === 'switch') text.append(el('span', 'switch-hint', t('ownSiteHint')));
  row.append(input, text);
  box.append(row);
  // Chrome's permission is asked for in the click itself: only then may an extension page ask.
  input.addEventListener('change', () => ctx.onSwitch(host, input.checked, input));
  if (offer.kind === 'locked') box.append(lockedLine(t('ownSiteLocked'), ctx));
  if (offer.kind === 'full') box.append(el('p', 'quiet-line', t('ownSiteFull')));
  const note = ctx.note && ctx.note.host === host ? ctx.note.kind : null;
  if (note) {
    const key = { refused: 'ownSiteRefused', failed: 'ownSiteFailed', on: 'ownSiteOnNow', locked: 'ownSiteLocked', full: 'ownSiteFull' }[note] || 'ownSiteFailed';
    const p = el('p', note === 'on' ? 'quiet-line' : 'notice', t(key));
    p.setAttribute('role', note === 'on' ? 'status' : 'alert');
    box.append(p);
  }
  return box;
}

/**
 * The person's own sites in Settings, under the built-in automatic sites;
 * null when signed out or when there is nothing to show.
 */
export function ownSitesSettings(account, ctx) {
  const { t, fmt } = ctx;
  if (!account || account.status !== 'signed_in') return null;
  const sites = account.ownSites || [];
  const entitled = account.entitled.ownSites;
  if (!sites.length && !entitled) return null;
  const group = el('div', 'own-sites');
  const head = el('p', 'own-sites-title', t('settingsOwnSites'));
  if (sites.length) head.append(' ', el('span', 'own-sites-count', `(${t('settingsOwnSitesCount', { count: fmt.integer(sites.length) })})`));
  group.append(head);
  if (!sites.length) {
    group.append(el('p', 'hint', t('settingsOwnSitesEmpty')));
    return group;
  }
  const list = el('ul', 'own-sites-list');
  for (const site of sites) {
    const li = el('li', 'own-sites-row');
    const label = el('label', 'check');
    const input = el('input');
    input.type = 'checkbox';
    input.setAttribute('role', 'switch');
    input.checked = site.on;
    input.disabled = !entitled;
    input.dataset.host = site.host;
    input.addEventListener('change', () => ctx.onSwitch(site.host, input.checked, input));
    label.append(input, el('span', 'own-sites-host', site.host));
    const remove = el('button', 'icon-button icon-button--small', '×');
    remove.type = 'button';
    remove.setAttribute('aria-label', t('settingsOwnSiteRemove', { host: site.host }));
    remove.addEventListener('click', () => ctx.onForget(site.host));
    li.append(label, remove);
    list.append(li);
  }
  group.append(list);
  if (!entitled) group.append(lockedLine(t('settingsOwnSitesLocked'), ctx));
  return group;
}

/** Ask Chrome for one site's permission; must be called inside the person's click. */
export function requestSite(host) {
  return chrome.permissions.request({ origins: [originPattern(host)] });
}

export { OWN_SITES_MAX };
