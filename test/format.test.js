// Numbers, dates and texts in both languages (src/shared/format.js,
// src/shared/i18n.js), and the message files themselves.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFormat } from '../src/shared/format.js';
import { createTranslator, defaultLanguage, effectiveLanguage } from '../src/shared/i18n.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const messages = (lang) => JSON.parse(fs.readFileSync(path.join(ROOT, `src/_locales/${lang}/messages.json`), 'utf8'));
const NBSP = ' ';
const NNBSP = ' ';
// Intl uses no-break spaces; compare with plain spaces.
const plain = (s) => s.replaceAll(NBSP, ' ').replaceAll(NNBSP, ' ');

describe('amounts', () => {
  const lv = createFormat('lv');
  const en = createFormat('en');

  test('large amounts are compact in each language’s units: two decimals below ten of a unit, one above', () => {
    assert.equal(plain(lv.money(949824000)), '949,8 milj. €');
    assert.equal(plain(en.money(949824000)), '€949.8m');
    assert.equal(plain(lv.money(4189397000)), '4,19 mljrd. €');
    assert.equal(plain(en.money(4189397000)), '€4.19bn');
    assert.equal(plain(lv.money(1037323)), '1,04 milj. €');
    assert.equal(plain(en.money(5676273)), '€5.68m');
    assert.equal(plain(lv.money(31768230)), '31,8 milj. €');
    assert.equal(plain(lv.money(1000000)), '1 milj. €');
    assert.equal(plain(en.money(12400000000)), '€12.4bn');
  });

  test('below a million, whole euros', () => {
    assert.equal(plain(lv.money(60104)), '60 104 €');
    assert.equal(plain(en.money(60104)), '€60,104');
    assert.equal(plain(lv.money(2782)), '2782 €');
    assert.equal(plain(en.money(999999)), '€999,999');
    assert.equal(plain(lv.money(0)), '0 €');
  });

  test('a loss gets a real minus sign', () => {
    assert.equal(plain(lv.money(-13701317)), '−13,7 milj. €');
    assert.equal(plain(en.money(-13701317)), '−€13.7m');
    assert.equal(plain(lv.money(-1234567)), '−1,23 milj. €');
    assert.equal(plain(lv.money(-765035)), '−765 035 €');
    assert.equal(plain(en.money(-765035)), '−€765,035');
  });

  test('anything that is not a number is empty, never zero', () => {
    for (const v of [undefined, null, NaN, Infinity, '12']) {
      assert.equal(lv.money(v), '');
      assert.equal(lv.percent(v), '');
      assert.equal(lv.ratio(v), '');
      assert.equal(lv.integer(v), '');
    }
  });
});

describe('ratios, counts, years, dates', () => {
  const lv = createFormat('lv');
  const en = createFormat('en');

  test('percentages with one decimal, the current ratio as a plain number', () => {
    assert.equal(plain(lv.percent(0.2003)), '20,0%');
    assert.equal(plain(en.percent(0.2003)), '20.0%');
    assert.equal(plain(lv.percent(-0.8604)), '−86,0%');
    assert.equal(plain(lv.ratio(2.6484)), '2,65');
    assert.equal(plain(en.ratio(2.6484)), '2.65');
  });

  test('employees grouped as each language groups them; years never', () => {
    assert.equal(plain(lv.integer(1389)), '1389');
    assert.equal(plain(lv.integer(12389)), '12 389');
    assert.equal(plain(en.integer(1389)), '1,389');
    assert.equal(lv.year(2025), '2025');
    assert.equal(en.year(2025), '2025');
  });

  test('dates: numeric in Latvian (CLDR: no closing full stop), day month year in English, never shifted by the time zone', () => {
    assert.equal(plain(lv.date('1991-10-08')), '08.10.1991');
    assert.equal(plain(en.date('1991-10-08')), '8 Oct 1991');
    assert.equal(lv.date('2004-11-27'), '27.11.2004');
    assert.equal(lv.date(null), '');
    assert.equal(lv.date('2004-13-45'), '');
    assert.ok(!en.date('2004-11-27').includes(' '), 'no breakable space inside a date');
  });

  test('"try again in": seconds below a minute, then minutes rounded up', () => {
    const now = 1_000_000;
    assert.equal(lv.after(now + 10_000, now), 'pēc 10 sekundēm');
    assert.equal(en.after(now + 10_000, now), 'in 10 seconds');
    assert.equal(en.after(now + 125_000, now), 'in 3 minutes');
    assert.equal(lv.after(now + 60_000, now), 'pēc 1 minūtes');
  });
});

describe('translator', () => {
  const table = {
    hello: { message: 'Sveiki, $NAME$! $$5', placeholders: { name: { content: '$1' } } },
    n_one: { message: '$COUNT$ uzņēmums', placeholders: { count: { content: '$1' } } },
    n_other: { message: '$COUNT$ uzņēmumi', placeholders: { count: { content: '$1' } } },
  };

  test('named placeholders and a literal dollar', () => {
    const t = createTranslator('lv', table);
    assert.equal(t('hello', { name: 'Anna' }), 'Sveiki, Anna! $5');
  });

  test('a missing key shows itself', () => {
    assert.equal(createTranslator('lv', table)('nav'), 'nav');
  });

  test('Latvian plurals: 1, 21, 101 singular; 11, 2, 10 plural', () => {
    const t = createTranslator('lv', table);
    assert.equal(t.plural('n', 1), '1 uzņēmums');
    assert.equal(t.plural('n', 21), '21 uzņēmums');
    assert.equal(t.plural('n', 101), '101 uzņēmums');
    assert.equal(t.plural('n', 11), '11 uzņēmumi');
    assert.equal(t.plural('n', 2), '2 uzņēmumi');
    assert.equal(t.plural('n', 10), '10 uzņēmumi');
  });

  test('English plurals: only 1 is singular', () => {
    const t = createTranslator('en', table);
    assert.equal(t.plural('n', 1), '1 uzņēmums');
    assert.equal(t.plural('n', 21), '21 uzņēmumi');
  });

  test('the default language follows the browser: Latvian for lv, English otherwise', () => {
    assert.equal(defaultLanguage('lv'), 'lv');
    assert.equal(defaultLanguage('lv-LV'), 'lv');
    assert.equal(defaultLanguage('en-US'), 'en');
    assert.equal(defaultLanguage('ru'), 'en');
    assert.equal(effectiveLanguage('en', 'lv'), 'en');
    assert.equal(effectiveLanguage(null, 'lv'), 'lv');
    assert.equal(effectiveLanguage('de', 'lv'), 'lv');
  });
});

describe('message files', () => {
  const lv = messages('lv');
  const en = messages('en');

  test('both languages have the same keys and the same placeholders, and no empty text', () => {
    assert.deepEqual(Object.keys(lv).sort(), Object.keys(en).sort());
    for (const key of Object.keys(lv)) {
      assert.ok(lv[key].message.trim() && en[key].message.trim(), key);
      const names = (m) => [...m.message.matchAll(/\$([A-Z]+)\$/g)].map((x) => x[1]).sort();
      assert.deepEqual(names(lv[key]), names(en[key]), key);
      for (const name of names(lv[key])) assert.ok(lv[key].placeholders && lv[key].placeholders[name.toLowerCase()], `${key}: ${name}`);
    }
  });

  test('every key the code uses exists, and every plural has both forms', () => {
    const files = [];
    const walk = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.isDirectory()) walk(path.join(dir, e.name));
        else if (e.name.endsWith('.js')) files.push(path.join(dir, e.name));
      }
    };
    walk(path.join(ROOT, 'src'));
    const used = new Set();
    const plurals = new Set();
    for (const file of files) {
      const source = fs.readFileSync(file, 'utf8');
      for (const m of source.matchAll(/\bt\('([A-Za-z]+)'/g)) used.add(m[1]);
      for (const m of source.matchAll(/\bt\.plural\('([A-Za-z]+)'/g)) plurals.add(m[1]);
    }
    for (const key of used) assert.ok(lv[key], `missing message ${key}`);
    for (const key of plurals) assert.ok(lv[`${key}_one`] && lv[`${key}_other`], `missing plural ${key}`);
    const manifest = fs.readFileSync(path.join(ROOT, 'src/manifest.json'), 'utf8');
    for (const m of manifest.matchAll(/__MSG_([A-Za-z]+)__/g)) assert.ok(lv[m[1]], `manifest uses ${m[1]}`);
  });

  test('keys made at run time exist: every change type, every never-offered kind, every sign-in notice, every card error', async () => {
    const { CHANGE_TYPES } = await import('../src/shared/changes.js');
    const { NEVER_SITES, NEVER_REASONS } = await import('../src/shared/never-sites.js');
    for (const type of CHANGE_TYPES) assert.ok(lv[`changeType_${type}`], type);
    assert.ok(lv.changeTypeOther);
    for (const kind of NEVER_REASONS) assert.ok(lv[`ownSiteNever_${kind}`], kind);
    for (const [host, kind] of NEVER_SITES) assert.ok(NEVER_REASONS.includes(kind), host);
    const panel = fs.readFileSync(path.join(ROOT, 'src/panel/account.js'), 'utf8');
    const card = fs.readFileSync(path.join(ROOT, 'src/shared/card-view.js'), 'utf8');
    for (const source of [panel, card]) for (const m of source.matchAll(/'((?:notice|monitor|ownSite)[A-Z][A-Za-z]+)'/g)) assert.ok(lv[m[1]] || lv[`${m[1]}_one`], m[1]);
  });

  test('the change type labels are the website’s, word for word', () => {
    const site = (lang) => JSON.parse(fs.readFileSync(path.join(ROOT, `../ftm.frontend/i18n/locales/${lang}/monitoring.json`), 'utf8'));
    let checked = 0;
    for (const [lang, table] of [['lv', lv], ['en', en]]) {
      let types;
      try {
        const data = site(lang);
        types = (data.monitoring || data).types;
      } catch {
        return; // the website's sources are not beside this repository: nothing to compare
      }
      for (const [key, label] of Object.entries(types)) {
        assert.equal(table[`changeType_${key}`].message, label, `${lang} ${key}`);
        checked++;
      }
    }
    assert.equal(checked, 56);
  });

  test('store limits: name at most 75 characters, description at most 132', () => {
    for (const table of [lv, en]) {
      assert.ok(table.extName.message.length <= 75);
      assert.ok(table.extDescription.message.length <= 132, table.extDescription.message.length);
    }
  });
});
