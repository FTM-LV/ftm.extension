// What the card shows for each kind of answer (src/shared/card-view.js), on
// the DOM stand-in: figures that do not exist are not there, sections with
// nothing are not drawn, a loss is negative, the quality warning hides the
// amounts.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderCard } from '../src/shared/card-view.js';
import { createTranslator } from '../src/shared/i18n.js';
import { createFormat } from '../src/shared/format.js';
import { Document } from './fake-dom.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const doc = new Document();
const ctx = (lang) => ({ lang, t: createTranslator(lang, JSON.parse(fs.readFileSync(path.join(ROOT, `src/_locales/${lang}/messages.json`), 'utf8'))), fmt: createFormat(lang) });
const plain = (s) => s.replace(/[  ]/g, ' ');

const BASE = { regcode: '40003032949', name: 'Akciju sabiedrība "Latvenergo"', type: 'PUBLIC_LIMITED_COMPANY_AS', status: 'REGISTERED', registered: '1991-10-08', terminated: null, address: 'Pulkveža Brieža iela 12, Rīga, LV-1230' };
const FULL = {
  ...BASE,
  nace: { code: '35.11', name: 'Elektroenerģijas ražošana' },
  financials: { year: 2025, revenue: 949824000, net_income: 190216000, total_assets: 4189397000, equity: 2658423000, employees: 1389, ratios: { net_margin: 0.2003, roe: 0.0716, equity_ratio: 0.6346, current_ratio: 2.6484 } },
  taxes: { year: 2025, paid: 86146120, employees: 1416 },
};

function render(card, lang = 'en', options = {}, state = 'ready') {
  const el = renderCard(doc, { regcode: card.regcode, company: null, card, state }, ctx(lang), options);
  const text = plain(el.textContent);
  const labels = el.byTag('dt').map((d) => plain(d.textContent));
  const values = el.byTag('dd').map((d) => plain(d.textContent));
  return { el, text, labels, values };
}

describe('card content', () => {
  test('everything, in English', () => {
    const { text, labels, values, el } = render(FULL);
    assert.equal(el.byTag('h2')[0].textContent, 'AS "Latvenergo"');
    for (const s of ['Stock Company', '40003032949', 'Registered on 8 Oct 1991', 'Annual report 2025', 'Taxes paid 2025', 'Open in FTM', 'Monitor']) assert.ok(text.includes(s), s);
    assert.deepEqual(labels, ['Address', 'Industry', 'Net turnover', 'Net profit', 'Total assets', 'Equity', 'Employees', 'Net profit margin', 'Return on equity (ROE)', 'Equity ratio', 'Current ratio']);
    assert.ok(values.includes('€949.8m') && values.includes('€190.2m') && values.includes('€4.19bn') && values.includes('€2.66bn') && values.includes('1,389'));
    assert.ok(values.includes('20.0%') && values.includes('7.2%') && values.includes('63.5%') && values.includes('2.65'));
    assert.ok(text.includes('€86.1m'));
    assert.ok(!text.includes('Employees (VID)'), "VID's count only when the report has none");
  });

  test('everything, in Latvian with the site’s words', () => {
    const { text, labels } = render(FULL, 'lv');
    for (const s of ['Akciju sabiedrība', 'Reģistrēts 08.10.1991', 'Gada pārskats 2025', 'Samaksātie nodokļi 2025', '949,8 milj. €', 'Atvērt FTM', 'Monitorēt']) assert.ok(text.includes(s), s);
    assert.ok(labels.includes('Neto apgrozījums') && labels.includes('Peļņa pēc nodokļiem') && labels.includes('Pašu kapitāls') && labels.includes('Tekošās likviditātes koeficients'));
  });

  test('a loss is a negative profit, marked', () => {
    const card = { ...FULL, financials: { ...FULL.financials, net_income: -13701317, ratios: { net_margin: -0.0797, roe: -0.86 } } };
    const { el } = render(card);
    const negatives = el.byClass('fc-neg').map((e) => plain(e.textContent));
    assert.deepEqual(negatives, ['−€13.7m', '−8.0%', '−86.0%']);
  });

  test('missing figures are simply not there: no zeros, no dashes', () => {
    const card = { ...BASE, nace: { code: '64.19' }, financials: { year: 2024, revenue: 1200, employees: 3, ratios: {} }, taxes: { year: 2025, paid: 0 } };
    const { labels, values, text } = render(card);
    assert.deepEqual(labels, ['Address', 'Industry', 'Net turnover', 'Employees']);
    assert.ok(values.includes('64.19 Other monetary intermediation'), 'English: the name from the extension’s table');
    assert.ok(render(card, 'lv').values.includes('64.19'), 'Latvian: an industry without its name shows the code');
    assert.ok(text.includes('€0'), 'a real zero (no taxes paid) is a value');
    assert.ok(!/—|–|-\s|n\/a/.test(text.replace(/LV.1230/, '')), text);
  });

  test('nothing at all: no financial or tax section', () => {
    const { el, labels } = render({ ...BASE, nace: null, financials: null, taxes: null });
    assert.equal(el.byClass('fc-section').length, 0);
    assert.deepEqual(labels, ['Address']);
  });

  test('VID employees only when the report has none', () => {
    const { text } = render({ ...BASE, nace: null, financials: null, taxes: { year: 2025, paid: 5000, employees: 4 } });
    assert.ok(text.includes('Employees (VID): 4'));
  });

  test('quality warning: no amounts, employees and ratios stay, a note links to the company page', () => {
    const card = { ...FULL, financials: { ...FULL.financials, quality: [{ code: 'rounding_unit_mismatch', severity: 'warning', unit: 'ONES', expected_unit: 'THOUSANDS', implied_multiplier: 1000 }] } };
    const { el, labels, text } = render(card);
    assert.deepEqual(labels.slice(2), ['Employees', 'Net profit margin', 'Return on equity (ROE)', 'Equity ratio', 'Current ratio']);
    assert.ok(!text.includes('€949.8m'));
    const note = el.byClass('fc-note')[0];
    assert.ok(note.textContent.includes('2025 annual report'));
    assert.equal(note.byTag('a')[0].href, 'https://ftm.lv/en/registry/40003032949?utm_source=extension');
  });

  test('removed, with the date, and no "Monitor"', () => {
    const { el, text } = render({ ...BASE, status: 'REMOVED', terminated: '2004-11-27', financials: null, taxes: null, nace: null }, 'lv');
    assert.equal(plain(el.byClass('fc-status--removed')[0].textContent), 'Izslēgts no reģistra 27.11.2004');
    assert.deepEqual(el.byTag('a').map((a) => a.textContent.split(' (')[0]), ['Atvērt FTM']);
    assert.ok(!text.includes('Monitorēt'));
  });

  test('industry: the API’s Latvian name in Latvian, the extension’s English name in English, Latvian when the table lacks the code', () => {
    const lv = render(FULL, 'lv');
    assert.ok(lv.values.includes('35.11 Elektroenerģijas ražošana'));
    const en = render(FULL, 'en');
    assert.ok(en.values.includes('35.11 Production of electricity from non-renewable sources'), en.values.join(' | '));
    const unknown = render({ ...FULL, nace: { code: '99.99', name: 'Nezināma klase' } }, 'en');
    assert.ok(unknown.values.includes('99.99 Nezināma klase'));
  });

  test('links: the chosen language, utm_source, no referrer, a new tab', () => {
    const { el } = render(FULL, 'lv');
    const links = el.byTag('a');
    assert.deepEqual(links.map((a) => a.href), ['https://ftm.lv/registry/40003032949?utm_source=extension', 'https://ftm.lv/registry/40003032949?monitor=1&utm_source=extension']);
    for (const a of links) {
      assert.equal(a.rel, 'noopener noreferrer');
      assert.equal(a.target, '_blank');
    }
  });

  test('loading and error states keep what resolve already said', () => {
    const company = { ...BASE };
    const loading = renderCard(doc, { regcode: BASE.regcode, company, state: 'loading' }, ctx('en'), { titleLevel: 2 });
    assert.ok(plain(loading.textContent).includes('Loading the figures'));
    assert.ok(plain(loading.textContent).includes('Pulkveža Brieža iela 12'));
    const limited = renderCard(doc, { regcode: BASE.regcode, company, state: 'error', error: { kind: 'rate_limited', retryAt: Date.now() + 90000 } }, ctx('en'));
    assert.ok(plain(limited.textContent).includes('Too many requests. Try again in 2 minutes.'));
    const missing = renderCard(doc, { regcode: BASE.regcode, company, state: 'error', error: { kind: 'not_found' } }, ctx('lv'));
    assert.ok(plain(missing.textContent).includes('FTM nav šī uzņēmuma kartītes.'));
  });

  test('in a panel row: no title (the row has it) and no number', () => {
    const { el } = render(FULL, 'en', { titleLevel: null });
    assert.equal(el.byTag('h2').length, 0);
    assert.equal(el.byClass('fc-code').length, 0);
    assert.equal(el.byTag('h3').length, 2, 'section headings one level below the panel’s');
  });
});

describe('monitoring in the card', () => {
  const card = (monitor, lang = 'en', extra = {}, onMonitor = () => {}) => {
    const el = renderCard(doc, { regcode: FULL.regcode, company: null, card: { ...FULL, ...extra }, state: 'ready', monitor }, ctx(lang), { titleLevel: 2, onMonitor });
    const actions = el.byClass('fc-actions')[0];
    return {
      el,
      text: plain(el.textContent),
      actions: actions.children.map((c) => `${c.localName}${c.className.includes('fc-watch') ? '.watch' : ''}:${plain(c.textContent).replace(/ \(opens in a new tab\)| \(atveras jaunā cilnē\)/, '')}`),
      links: el.byTag('a').map((a) => a.href),
      buttons: el.byTag('button'),
    };
  };
  const NONE = { state: 'none', canMonitor: true };

  test('signed out: "Monitor" is the website’s link, as before', () => {
    const c = card(null);
    assert.deepEqual(c.actions, ['a:Open in FTM', 'a:Monitor']);
    assert.ok(c.links.includes('https://ftm.lv/en/registry/40003032949?monitor=1&utm_source=extension'));
    assert.equal(c.buttons.length, 0);
  });

  test('signed in, not monitored: Monitor is a button that acts in place, only on the person’s own click', () => {
    const calls = [];
    const c = card(NONE, 'en', {}, (on) => calls.push(on));
    assert.deepEqual(c.actions, ['a:Open in FTM', 'button:Monitor']);
    assert.ok(!c.links.some((l) => l.includes('monitor=1')), 'no new tab');
    const [button] = c.buttons;
    assert.equal(button.dataset.monitorAction, 'start');
    button.dispatch('click', { isTrusted: false });
    assert.deepEqual(calls, [], 'a synthetic click does nothing');
    button.dispatch('click');
    assert.deepEqual(calls, [true]);
  });

  test('monitored: a clear "Monitored" and a way to stop, named for the company', () => {
    const calls = [];
    const c = card({ state: 'direct', canMonitor: true }, 'en', {}, (on) => calls.push(on));
    assert.deepEqual(c.actions, ['a:Open in FTM', 'span.watch:✓Monitored', 'button:Stop']);
    assert.equal(c.buttons[0].getAttribute('aria-label'), 'Stop monitoring AS "Latvenergo"');
    c.buttons[0].dispatch('click');
    assert.deepEqual(calls, [false]);
    assert.deepEqual(card({ state: 'direct', canMonitor: true }, 'lv').actions, ['a:Atvērt FTM', 'span.watch:✓Monitorēts', 'button:Pārtraukt']);
    assert.equal(card({ state: 'direct', canMonitor: true }, 'lv').buttons[0].getAttribute('aria-label'), 'Pārtraukt monitoringu: AS "Latvenergo"');
  });

  test('monitored through a group: shown as monitored, managed on the website, no Stop', () => {
    const c = card({ state: 'group', canMonitor: true });
    assert.deepEqual(c.actions, ['a:Open in FTM', 'span.watch:✓Monitored in a group']);
    assert.ok(c.text.includes('groups are managed on the FTM website'));
    assert.ok(c.links.includes('https://ftm.lv/en/monitoring?utm_source=extension'));
  });

  test('a member who may not change monitoring sees the state and no action', () => {
    assert.deepEqual(card({ state: 'none', canMonitor: false }).actions, ['a:Open in FTM']);
    assert.deepEqual(card({ state: 'direct', canMonitor: false }).actions, ['a:Open in FTM', 'span.watch:✓Monitored']);
  });

  test('a removed company: no Monitor, but a monitored one can still be stopped', () => {
    assert.deepEqual(card(NONE, 'en', { status: 'REMOVED', terminated: '2004-11-27' }).actions, ['a:Open in FTM']);
    assert.deepEqual(card({ state: 'direct', canMonitor: true }, 'en', { status: 'REMOVED' }).actions, ['a:Open in FTM', 'span.watch:✓Monitored', 'button:Stop']);
  });

  test('busy: the button says so and keeps the keyboard; a second click does nothing', () => {
    const calls = [];
    const c = card({ ...NONE, busy: 'start' }, 'en', {}, (on) => calls.push(on));
    assert.deepEqual(c.actions, ['a:Open in FTM', 'button:Starting…']);
    assert.equal(c.buttons[0].getAttribute('aria-disabled'), 'true');
    c.buttons[0].dispatch('click');
    assert.deepEqual(calls, []);
  });

  test('the allowance used up: what the plan allows, and the plans page', () => {
    const c = card({ ...NONE, error: { kind: 'limit_reached', monitoring: { used: 10, limit: 10 } } });
    assert.ok(c.text.includes('Your plan can monitor 10 companies, and all of them are in use. See plans'));
    assert.ok(c.links.includes('https://ftm.lv/en/pricing?utm_source=extension'));
    const lv = card({ ...NONE, error: { kind: 'limit_reached', monitoring: { used: 10, limit: 10 } } }, 'lv');
    assert.ok(lv.text.includes('Jūsu plānā var monitorēt 10 uzņēmumus, un visi jau ir izmantoti. Skatīt plānus'));
  });

  test('each failure says what happened, and that nothing changed', () => {
    const say = (kind, extra = {}) => card({ ...NONE, error: { kind, ...extra } }).text;
    assert.ok(say('unavailable').includes('FTM is temporarily unavailable; monitoring was not changed.'));
    assert.ok(say('rate_limited', { retryAt: Date.now() + 90000 }).includes('Too many requests; monitoring was not changed. Try again in 2 minutes.'));
    assert.ok(say('revoked').includes('Your FTM sign-in has ended; monitoring was not changed.'));
    assert.ok(say('forbidden').includes('Your role in this workspace does not allow changing monitoring.'));
    assert.ok(say('plan_required').includes('The workspace’s plan does not include monitoring. See plans'));
    assert.ok(say('monitored_by_group').includes('A monitoring group follows this company; change that on the FTM website.'));
    assert.ok(say('error').includes('Monitoring could not be changed. Try again.'));
  });
});
