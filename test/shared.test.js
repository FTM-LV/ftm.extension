// Typed searches, links, settings, the automatic sites and legal form labels.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { classifyQuery, codeIn } from '../src/shared/query.js';
import { companyUrl, monitorUrl, searchUrl, privacyUrl, nameSearchText, monitoringUrl, plansUrl, accountUrl } from '../src/shared/links.js';
import { defaultSettings, normalizeSettings, applySettingsPatch } from '../src/shared/settings.js';
import { AUTO_SITES, autoMatches, autoSiteOf } from '../src/shared/sites.js';
import { legalFormLabel, shortName } from '../src/shared/legal-forms.js';

describe('typed searches and selections', () => {
  test('registration numbers, with or without LV, spaces or dashes', () => {
    for (const q of ['40003032949', 'LV40003032949', 'LV 40003032949', '4000 303 2949', ' 40003-032949 ']) assert.deepEqual(classifyQuery(q), { kind: 'code', code: '40003032949' }, q);
    assert.equal(codeIn('40003032948'), null, 'bad check digit');
    assert.equal(codeIn('010101-12345'), null, 'personal code');
    assert.equal(classifyQuery('400030329').kind, 'text', 'nine digits go to the search');
  });

  test('a legal form with a name, written as on pages or typed loosely', () => {
    const names = (q) => {
      const r = classifyQuery(q);
      return r.kind === 'name' ? r.names.map((n) => `${n.form}:${n.name}`) : r.kind;
    };
    assert.deepEqual(names('SIA "Rimi Latvia"'), ['SIA:Rimi Latvia']);
    assert.deepEqual(names('"Swedbank" AS'), ['AS:Swedbank']);
    assert.deepEqual(names('sia rimi latvia'), ['SIA:rimi latvia']);
    assert.deepEqual(names('Rimi Latvia SIA'), ['SIA:Rimi Latvia']);
    assert.deepEqual(names('akciju sabiedrība latvenergo'), ['AS:latvenergo']);
    assert.deepEqual(names('Firma A/S'), ['AS:Firma']);
    assert.deepEqual(names('AS Citadele banka'), ['AS:Citadele banka', 'AS:Citadele']);
    assert.deepEqual(names('biedrība "Latvijas Ornitoloģijas biedrība"'), ['BDR:Latvijas Ornitoloģijas biedrība']);
  });

  test('everything else is text for the FTM search, a person’s name too', () => {
    for (const q of ['Jānis Bērziņš', 'SIA', 'airBaltic', 'kas ir SIA un AS atšķirība un kā to dibināt']) assert.equal(classifyQuery(q).kind, 'text', q);
    assert.deepEqual(classifyQuery('   '), { kind: 'text', text: '' });
  });

  test('a selection that holds one number is looked up by the number', () => {
    assert.deepEqual(classifyQuery('SIA X, reģ. nr. 40003032949'), { kind: 'code', code: '40003032949' });
  });
});

describe('links to ftm.lv', () => {
  test('company page by language, with utm_source=extension', () => {
    assert.equal(companyUrl('40003032949', 'lv'), 'https://ftm.lv/registry/40003032949?utm_source=extension');
    assert.equal(companyUrl('40003032949', 'en'), 'https://ftm.lv/en/registry/40003032949?utm_source=extension');
  });

  test('monitor: the company page with monitor=1 (contract section 3)', () => {
    assert.equal(monitorUrl('40003032949', 'lv'), 'https://ftm.lv/registry/40003032949?monitor=1&utm_source=extension');
    assert.equal(monitorUrl('40003032949', 'en'), 'https://ftm.lv/en/registry/40003032949?monitor=1&utm_source=extension');
  });

  test('the monitoring page, the plans page, the account page', () => {
    assert.equal(monitoringUrl('lv'), 'https://ftm.lv/monitoring?utm_source=extension');
    assert.equal(plansUrl('en'), 'https://ftm.lv/en/pricing?utm_source=extension');
    assert.equal(accountUrl('lv'), 'https://ftm.lv/account?utm_source=extension');
  });

  test('search text is encoded, cut at 200 characters, and nothing else is added', () => {
    const url = new URL(searchUrl('SIA „Rimi Latvia” & co', 'en'));
    assert.equal(url.pathname, '/en/registry');
    assert.equal(url.searchParams.get('q'), 'SIA „Rimi Latvia” & co');
    assert.deepEqual([...url.searchParams.keys()], ['q', 'utm_source']);
    assert.equal(new URL(searchUrl('x'.repeat(500), 'lv')).searchParams.get('q').length, 200);
    assert.equal(privacyUrl('lv'), 'https://ftm.lv/privacy?utm_source=extension#browser-extension');
    assert.equal(privacyUrl('en'), 'https://ftm.lv/en/privacy?utm_source=extension#browser-extension');
  });

  test('a name several companies have: the forms the FTM search understands, else the quoted name', () => {
    assert.equal(nameSearchText('SIA', 'Ozoli'), 'SIA "Ozoli"');
    assert.equal(nameSearchText('ZS', 'Ozoli'), '"Ozoli"');
    assert.equal(nameSearchText('AS', 'A "B"'), 'AS "A B"');
  });
});

describe('settings', () => {
  test('defaults: browser language, underline on, every site automatic', () => {
    assert.deepEqual(defaultSettings(), { lang: null, underline: true, markMonitored: true, auto: { 'db.lv': true, 'vestnesis.lv': true, 'delfi.lv/bizness': true } });
  });

  test('stored values are checked; unknown ones dropped', () => {
    assert.deepEqual(normalizeSettings({ lang: 'de', underline: 'yes', markMonitored: 'no', auto: { 'db.lv': false, 'evil.com': true }, extra: 1 }), { lang: null, underline: true, markMonitored: true, auto: { 'db.lv': false, 'vestnesis.lv': true, 'delfi.lv/bizness': true } });
  });

  test('a change from the panel', () => {
    let s = applySettingsPatch(null, { lang: 'en' });
    s = applySettingsPatch(s, { underline: false });
    s = applySettingsPatch(s, { auto: { 'vestnesis.lv': false } });
    s = applySettingsPatch(s, { markMonitored: false });
    assert.deepEqual(s, { lang: 'en', underline: false, markMonitored: false, auto: { 'db.lv': true, 'vestnesis.lv': false, 'delfi.lv/bizness': true } });
  });
});

describe('automatic sites', () => {
  test('exactly db.lv, vestnesis.lv and the delfi.lv business section', () => {
    assert.deepEqual(autoMatches(), ['https://db.lv/*', 'https://www.db.lv/*', 'https://vestnesis.lv/*', 'https://www.vestnesis.lv/*', 'https://www.delfi.lv/bizness/*']);
    assert.equal(AUTO_SITES.length, 3);
  });

  test('a page address to its site', () => {
    assert.equal(autoSiteOf('https://db.lv/zinas/x'), 'db.lv');
    assert.equal(autoSiteOf('https://www.vestnesis.lv/op/2026/1'), 'vestnesis.lv');
    assert.equal(autoSiteOf('https://www.delfi.lv/bizness/56/x'), 'delfi.lv/bizness');
    assert.equal(autoSiteOf('https://www.delfi.lv/sports/x'), null);
    assert.equal(autoSiteOf('http://db.lv/'), null);
    assert.equal(autoSiteOf('https://notdb.lv/'), null);
    assert.equal(autoSiteOf('not a url'), null);
  });
});

describe('legal forms', () => {
  test('labels in both languages; unknown types have none', () => {
    assert.equal(legalFormLabel('LIMITED_LIABILITY_COMPANY_SIA', 'lv'), 'Sabiedrība ar ierobežotu atbildību');
    assert.equal(legalFormLabel('LIMITED_LIABILITY_COMPANY_SIA', 'en'), 'Limited Liability Company');
    assert.equal(legalFormLabel('FARM_ZEM', 'lv'), 'Zemnieku saimniecība');
    assert.equal(legalFormLabel('NOPE', 'lv'), '');
    assert.equal(legalFormLabel(null, 'lv'), '');
  });

  test('register names with the form abbreviated', () => {
    assert.equal(shortName('Akciju sabiedrība "Latvenergo"'), 'AS "Latvenergo"');
    assert.equal(shortName('Sabiedrība ar ierobežotu atbildību "IMPEROS"'), 'SIA "IMPEROS"');
    assert.equal(shortName('Izdevniecība "Dienas bizness" , SIA'), 'Izdevniecība "Dienas bizness", SIA');
    assert.equal(shortName('"Swedbank" AS'), '"Swedbank" AS');
    assert.equal(shortName(undefined), '');
  });
});
