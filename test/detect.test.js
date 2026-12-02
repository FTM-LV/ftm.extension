import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  detect,
  findCandidates,
  isValidRegcode,
  isCompanyRegcode,
  normalizeName,
  candidateKey,
  readingKey,
  inflections,
  LEGAL_FORMS,
  BLOCK_SEPARATOR,
  LINE_SEPARATOR,
  DEFAULTS,
} from '../src/detect.js';
import { withCheckDigit, validCodes, names, codes, only, checkInvariants } from './helpers.js';

// Real numbers from the public register.
const LATVENERGO = '40003032949';
const RIMI = '40003053029';
const LMT = '50003050931';

describe('registration numbers: check digit', () => {
  test('real numbers pass', () => {
    for (const c of [LATVENERGO, RIMI, LMT, '40003520643', '40103303559', '40008134576', '50003118721', '90000042516'.slice(0, 10) && withCheckDigit('9000004251')].filter(Boolean)) {
      assert.equal(isValidRegcode(c), true, c);
    }
  });
  test('a changed digit fails', () => {
    for (let i = 0; i < 11; i++) {
      const d = (Number(LATVENERGO[i]) + 1) % 10;
      const changed = LATVENERGO.slice(0, i) + d + LATVENERGO.slice(i + 1);
      assert.equal(isValidRegcode(changed), false, changed);
    }
  });
  test('wrong length, non-digits and non-strings fail', () => {
    for (const v of ['', '4000303294', '400030329490', '4000303294a', ' 40003032949', '40003032949 ', '٤0003032949', null, undefined, 40003032949, {}, []]) {
      assert.equal(isValidRegcode(v), false, String(v));
      assert.equal(isCompanyRegcode(v), false, String(v));
    }
  });
  test('first digit: 4, 5, 6 and 9 only', () => {
    for (const first of '0123456789') {
      const code = validCodes(first, 1)[0];
      assert.equal(isValidRegcode(code), true);
      assert.equal(isCompanyRegcode(code), '4569'.includes(first), code);
    }
  });
});

describe('registration numbers in text', () => {
  test('bare, with Reģ. Nr., in a sentence', () => {
    assert.deepEqual(codes(`Reģ. Nr. ${LATVENERGO}`), [LATVENERGO]);
    assert.deepEqual(codes(`Reģ.nr.${LATVENERGO}, juridiskā adrese`), [LATVENERGO]);
    assert.deepEqual(codes(`(reģ.nr. ${LMT}, juridiskā adrese Ropažu iela 6)`), [LMT]);
    assert.deepEqual(codes(LATVENERGO), [LATVENERGO]);
  });
  test('LV prefix with and without a space, offsets cover the prefix', () => {
    for (const [text, raw] of [
      [`PVN Nr. LV${RIMI}.`, `LV${RIMI}`],
      [`PVN Nr. LV ${RIMI}.`, `LV ${RIMI}`],
      [`PVN Nr. LV ${RIMI}.`, `LV ${RIMI}`],
      [`LV${RIMI}`, `LV${RIMI}`],
    ]) {
      const c = only(text);
      assert.equal(c.kind, 'code');
      assert.equal(c.code, RIMI);
      assert.equal(c.prefixed, true);
      assert.equal(text.slice(c.start, c.end), raw);
    }
  });
  test('a letter prefix other than LV, or letters around LV, is rejected', () => {
    for (const t of [`X${RIMI}`, `ALV${RIMI}`, `lv${RIMI}`, `Nr${RIMI}`, `${RIMI}EUR`, `${RIMI}LV`]) assert.deepEqual(codes(t), [], t);
  });
  test('a failing check digit is rejected', () => {
    assert.deepEqual(codes('Reģ. Nr. 40003032948'), []);
    assert.deepEqual(codes('PVN LV40003053028'), []);
  });
  test('inside longer digit runs', () => {
    assert.deepEqual(codes(`1${LATVENERGO}`), []);
    assert.deepEqual(codes(`${LATVENERGO}1`), []);
    assert.deepEqual(codes(`00${LATVENERGO}00`), []);
    assert.deepEqual(codes('4'.repeat(12)), []);
  });
  test('IBANs, bank accounts and SWIFT codes', () => {
    for (const t of [
      'Konts: LV80BANK0000435195001',
      'LV64HABA0551043479309',
      'LV59 HABA 0551 0023 26082',
      'IBAN LV22RIKO0000081829006, RIKOLV2X',
      `LV12HABA00${LATVENERGO}`,
      'SWIFT: HABALV22',
    ]) assert.deepEqual(codes(t), [], t);
  });
  test('phone numbers, including an international number that passes the check digit', () => {
    const romanian = validCodes('4072', 1)[0]; // 11 digits starting with 40: a Romanian mobile number
    assert.equal(isCompanyRegcode(romanian), true);
    assert.deepEqual(codes(`Tālr. +${romanian}`), []);
    assert.deepEqual(codes('Tālr. +371 67012345, 26117175, +37167012345'), []);
    assert.deepEqual(codes('0037167012345'), []);
  });
  test('card numbers, prices, decimals, dates', () => {
    for (const t of [
      '4000 0012 3456 7899',
      '4000001234567899',
      '40 003 032 949 EUR',
      `1.${LATVENERGO}`,
      `${LATVENERGO},50`,
      `${LATVENERGO}.5`,
      `12-${LATVENERGO}`,
      `${LATVENERGO}-1`,
      `3/${LATVENERGO}`,
      '2026-12-01',
      '01.12.2026.',
      '20261201',
    ]) assert.deepEqual(codes(t), [], t);
  });
  test('a number followed by punctuation or a quote is accepted', () => {
    for (const t of [`${RIMI}.`, `${RIMI},`, `(${RIMI})`, `"${RIMI}"`, `${RIMI}; `, `/registry/${RIMI}`]) assert.deepEqual(codes(t), [RIMI], t);
  });
  test('personal codes never become candidates, with or without the dash', () => {
    // valid check digits on purpose: the first digit alone keeps them out
    const old = withCheckDigit('0101801234') || withCheckDigit('0101801235');
    const newer = validCodes('32', 3);
    for (const code of [old, ...newer, ...validCodes('1', 2), ...validCodes('2', 2), ...validCodes('3', 2)]) {
      assert.equal(isValidRegcode(code), true);
      assert.deepEqual(codes(`personas kods ${code}`), [], code);
      assert.deepEqual(codes(`personas kods ${code.slice(0, 6)}-${code.slice(6)}`), [], code);
      assert.deepEqual(codes(`LV${code}`), [], code);
    }
  });
  test('several numbers keep their order and exact offsets', () => {
    const text = `A: ${RIMI}; B: LV${LATVENERGO}; C: ${LMT}`;
    const list = detect(text).candidates;
    assert.deepEqual(list.map((c) => c.code), [RIMI, LATVENERGO, LMT]);
    for (const c of list) assert.ok(text.slice(c.start, c.end).endsWith(c.code));
  });
});

describe('quoted names: quote characters', () => {
  const pairs = [
    ['"', '"'],
    ['„', '”'],
    ['„', '“'],
    ['“', '”'],
    ['«', '»'],
    ['»', '«'],
    ['‘', '’'],
    ['‚', '‘'],
    ["'", "'"],
    ["''", "''"],
    ['”', '”'],
    ['„', '"'], // sloppy but common
    ['"', '”'],
    ['«', '"'],
  ];
  for (const [open, close] of pairs) {
    test(`${open}…${close}`, () => {
      const text = `Tirgotājs SIA ${open}Rimi Latvia${close} paziņoja.`;
      const c = only(text);
      assert.equal(c.kind, 'name');
      assert.equal(c.form, 'SIA');
      assert.equal(c.name, 'Rimi Latvia');
      assert.equal(c.quoted, true);
      assert.equal(c.confidence, 'high');
      assert.equal(c.pattern, 'form-quoted');
      assert.equal(text.slice(c.start, c.end), `SIA ${open}Rimi Latvia${close}`);
      assert.equal(text.slice(c.nameStart, c.nameEnd), 'Rimi Latvia');
    });
  }
  test('a double quote is not closed by a single one, nor the reverse', () => {
    for (const t of ['SIA "Rimi’ un tā tālāk', 'SIA ‘Rimi” un tā tālāk', "SIA „Rimi' un tā tālāk", 'SIA \'Rimi" un tā tālāk']) {
      assert.deepEqual(detect(t, { includeLow: false }).candidates, [], t);
    }
  });
  test('an unclosed quote gives nothing', () => {
    assert.deepEqual(detect('SIA "Rimi Latvia un vēl daudz vārdu bez beigām', { includeLow: false }).candidates, []);
    assert.deepEqual(detect('SIA "', { includeLow: false }).candidates, []);
    assert.deepEqual(detect('SIA ""', { includeLow: false }).candidates, []);
  });
  test('a quote that opens nothing (space after it) gives nothing', () => {
    assert.deepEqual(detect('pieder SIA " Rimi"', { includeLow: false }).candidates, []);
  });
  test('a closing quote too far away gives nothing', () => {
    assert.deepEqual(detect(`SIA "${'a'.repeat(200)}"`).candidates, []);
  });
  test('names longer than 120 characters are dropped, 120 are kept', () => {
    assert.equal(only(`SIA "${'A'.repeat(120)}"`).name.length, 120);
    assert.deepEqual(detect(`SIA "${'A'.repeat(121)}"`).candidates, []);
  });
  test('apostrophes inside names', () => {
    assert.equal(only('SIA "McDonald\'s Latvia" pārstāvis').name, "McDonald's Latvia");
    assert.equal(only('SIA \'McDonald\'s\' pārstāvis').name, "McDonald's");
    assert.equal(only('SIA ‘McDonald’s’ pārstāvis').name, 'McDonald’s');
  });
  test('no space between the form and the quote', () => {
    assert.equal(only('SIA"MK TRADE"').name, 'MK TRADE');
    assert.equal(only('AS„Latvenergo”').name, 'Latvenergo');
  });
});

describe('quoted names: content', () => {
  test('nested quotes keep the inner quotes and add the inner name as a reading', () => {
    for (const [text, name, inner] of [
      ['SIA "Firma "Nosaukums"" ziņo', 'Firma "Nosaukums"', 'Nosaukums'],
      ['SIA “Izdevniecība “Dienas bizness”” noslēdza', 'Izdevniecība “Dienas bizness”', 'Dienas bizness'],
      ['SIA „Izdevniecība „Dienas bizness”” noslēdza', 'Izdevniecība „Dienas bizness”', 'Dienas bizness'],
      ['Sabiedrība ar ierobežotu atbildību "Zvērinātu advokātu birojs "ERNSTSONS, REISA un PARTNERI""', 'Zvērinātu advokātu birojs "ERNSTSONS, REISA un PARTNERI"', 'ERNSTSONS, REISA un PARTNERI'],
    ]) {
      const c = only(text);
      assert.equal(c.name, name);
      assert.deepEqual(c.readings, [name, inner]);
      const [s, e] = c.readingSpans[1];
      assert.equal(text.slice(s, e), inner);
    }
  });
  test('ampersands, dots, digits, hyphens, apostrophes, plus signs', () => {
    for (const name of ['Ekis & Co-Posi', 'T.A.V.M.', '4finance', 'Enerģijas risinājumi. RIX', 'A-Rent', 'Zaļā iela 34', 'Gādība.Cēsis', 'SPORT4FUN', "People's Choice", 'Re:Baltica', 'Lasi.lv', '1+1 Studija', 'BALTIJAS KRAVU CENTRS']) {
      assert.equal(only(`SIA "${name}" ziņo`).name, name, name);
    }
  });
  test('quoted digit-only names of two or more characters are kept', () => {
    assert.equal(only('SIA "38" ziņo').name, '38');
    assert.equal(only('SIA "2709"').name, '2709');
  });
  test('one-character names are placeholders and are dropped', () => {
    for (const t of ['SIA "A" pieder SIA "B"', 'SIA „X”', 'sabiedrības ar ierobežotu atbildību „A”', 'AS "1"', 'SIA "-"', 'SIA "…"']) {
      assert.deepEqual(detect(t, { includeLow: false }).candidates, [], t);
    }
  });
  test('white space inside the name is collapsed, invisible characters removed', () => {
    assert.equal(only('SIA "Rimi \n  Latvia"').name, 'Rimi Latvia');
    assert.equal(only('SIA "Rimi Latvia"').name, 'Rimi Latvia');
    assert.equal(only('AS "Latven­ergo"').name, 'Latvenergo');
    assert.equal(only('AS "Latven​ergo"').name, 'Latvenergo');
    assert.equal(only('SIA "﻿Rimi"').name, 'Rimi');
  });
  test('an interposed "firma" as in register names', () => {
    const c = only('Sabiedrība ar ierobežotu atbildību firma "SMAIDS K"');
    assert.deepEqual([c.form, c.name], ['SIA', 'SMAIDS K']);
    assert.deepEqual(names('SIA komercfirma "POINT"'), [['SIA', 'POINT']]);
    assert.deepEqual(names('SIA labākā "POINT"', { includeLow: false }), []);
  });
});

describe('quoted name before the form', () => {
  test('"Swedbank" AS and other abbreviations that follow names in the register', () => {
    for (const [text, form, name] of [
      ['Banka: "Swedbank" AS, konts', 'AS', 'Swedbank'],
      ['„Swedbank” AS', 'AS', 'Swedbank'],
      ['"Minols" SIA', 'SIA', 'Minols'],
      ['"Luxury & Sports Cars" SE', 'SE', 'Luxury & Sports Cars'],
      ['"Koha ASB" SIA', 'SIA', 'Koha ASB'],
      ['"Akurāts" IK', 'IK', 'Akurāts'],
      ['"Norse Atlantic Airways" AS iesniedza', 'AS', 'Norse Atlantic Airways'],
    ]) {
      const c = only(text);
      assert.deepEqual([c.form, c.name, c.pattern, c.confidence], [form, name, 'quoted-form', 'high'], text);
      assert.ok(text.slice(c.start, c.end).endsWith(form));
    }
  });
  test('forms that never follow a name, and written-out forms, are not read backwards', () => {
    assert.deepEqual(names('"Ozoli" ZS'), []);
    assert.deepEqual(names('"Latvenergo" akciju sabiedrība'), []);
    assert.deepEqual(names('"Dod pieci!" biedrība'), []);
  });
  test('a form followed by its own quoted name takes that name', () => {
    assert.deepEqual(names('"Alfa" AS "Beta"'), [['AS', 'Beta']]);
  });
});

describe('legal forms', () => {
  for (const form of LEGAL_FORMS) {
    for (const abbreviation of form.abbreviations) {
      test(`${abbreviation} -> ${form.key}`, () => {
        const c = only(`Uzņēmums ${abbreviation} "Alfa Beta" ziņo`);
        assert.deepEqual([c.form, c.name, c.formText.replace(/\s+/g, ' ')], [form.key, 'Alfa Beta', abbreviation]);
      });
    }
    for (const written of form.written) {
      test(`${written}: every case ending, upper case, title case, without diacritics -> ${form.key}`, () => {
        const all = inflections(written);
        assert.ok(all.length >= 7);
        const stripped = (s) => s.normalize('NFD').replace(/\p{M}/gu, '');
        for (const spelling of all) {
          for (const variant of [spelling, spelling.toUpperCase(), spelling[0].toUpperCase() + spelling.slice(1), stripped(spelling)]) {
            const text = `Ziņo ${variant} "Alfa Beta".`;
            const c = only(text);
            assert.deepEqual([c.form, c.name, c.formText], [form.key, 'Alfa Beta', variant], variant);
            assert.equal(text.slice(c.start, c.start + variant.length), variant);
          }
        }
      });
    }
  }
  test('inflections of the written forms include the common case endings', () => {
    const sia = inflections('sabiedrība ar ierobežotu atbildību');
    for (const s of ['sabiedrība ar ierobežotu atbildību', 'sabiedrības ar ierobežotu atbildību', 'sabiedrībai ar ierobežotu atbildību', 'sabiedrību ar ierobežotu atbildību', 'sabiedrībā ar ierobežotu atbildību', 'sabiedrībām ar ierobežotu atbildību', 'sabiedrībās ar ierobežotu atbildību']) {
      assert.ok(sia.includes(s), s);
    }
    assert.ok(inflections('individuālais komersants').includes('individuālajam komersantam'));
    assert.ok(inflections('kooperatīvā sabiedrība').includes('kooperatīvās sabiedrības'));
    assert.ok(inflections('nodibinājums').includes('nodibinājumā'));
    assert.ok(inflections('zemnieku saimniecība').includes('zemnieku saimniecībā'));
  });
  test('qualifiers before a written-out form do not matter', () => {
    assert.deepEqual(names('Apdrošināšanas akciju sabiedrība "BALTA"'), [['AS', 'BALTA']]);
    assert.deepEqual(names('Valsts sabiedrība ar ierobežotu atbildību "Latvijas Vēstnesis"'), [['SIA', 'Latvijas Vēstnesis']]);
    assert.deepEqual(names('Dzīvokļu īpašnieku kooperatīvā sabiedrība "LEMEŠU"'), [['KB', 'LEMEŠU']]);
    assert.deepEqual(names('Ogres rajona Jumpravas pagasta zemnieku saimniecība "ZIEDKRASTI"'), [['ZS', 'ZIEDKRASTI']]);
  });
  test('abbreviations are case-sensitive: lower case is an ordinary word', () => {
    for (const t of ['sia "Rimi"', 'Sia "Rimi"', 'sIA "Rimi"', 'known as "Excel"', 'ik "dienas"', 'se "x y"', 'ps "Paldies"', 'iu "Alfa"', 'Ik "Alfa"']) {
      assert.deepEqual(detect(t).candidates, [], t);
    }
  });
  test('abbreviations are whole tokens', () => {
    for (const t of ['ASV "Alfa"', 'SIAS "Alfa"', 'N/A/S "Alfa"', 'AS-2 "Alfa"', 'PS5 "Alfa"', 'X.I.K. "Alfa"', '1AS "Alfa"', 'IKS "Alfa"', 'KBA "Alfa"', 'xSIA "Alfa"', 'SIA_ "Alfa"']) {
      assert.deepEqual(detect(t).candidates, [], t);
    }
  });
  test('"biedrība" inside "sabiedrība" is not an association', () => {
    assert.deepEqual(names('sabiedrība "Rimi"'), []);
    assert.deepEqual(names('Biedrība "Rimi"'), [['BDR', 'Rimi']]);
  });
  test('BO, VSIA, PSIA, VAS, IPAS keep the contract key', () => {
    assert.deepEqual(names('BO SIA "Alfa" un BO VSIA "Beta" un PSIA "Gamma"'), [['SIA', 'Alfa'], ['SIA', 'Beta'], ['SIA', 'Gamma']]);
    assert.deepEqual(names('VAS "Latvijas Pasts", IPAS "SEB Investment Management", AAS "BALTA"'), [['AS', 'Latvijas Pasts'], ['AS', 'SEB Investment Management'], ['AS', 'BALTA']]);
    assert.deepEqual(names('A/S "BALTICOM", A/s Swedbank'), [['AS', 'BALTICOM'], ['AS', 'Swedbank']]);
  });
});

describe('separators and white space between form and name', () => {
  test('nothing matches across a block or line separator', () => {
    for (const sep of [BLOCK_SEPARATOR, LINE_SEPARATOR]) {
      assert.deepEqual(detect(`SIA${sep}"Rimi"`).candidates, []);
      assert.deepEqual(detect(`SIA "Rimi${sep}Latvia"`).candidates, []);
      assert.deepEqual(detect(`"Swedbank"${sep}AS`).candidates, []);
      assert.deepEqual(detect(`SIA${sep}Lux Express`).candidates, []);
      assert.deepEqual(detect(`Luminor Bank${sep}AS`).candidates, []);
    }
  });
  test('spaces, NBSP, narrow NBSP, tabs and source line breaks are white space', () => {
    for (const gap of [' ', ' ', ' ', '\t', '\n', '\r\n      ', '  ', ' ']) {
      assert.deepEqual(names(`SIA${gap}"Rimi Latvia"`), [['SIA', 'Rimi Latvia']], JSON.stringify(gap));
      assert.deepEqual(names(`akciju${gap}sabiedrība "Latvenergo"`), [['AS', 'Latvenergo']], JSON.stringify(gap));
    }
  });
  test('more than 40 characters of white space is too far', () => {
    assert.deepEqual(names(`SIA${' '.repeat(41)}"Rimi"`), []);
    assert.deepEqual(names(`SIA${' '.repeat(40)}"Rimi"`), [['SIA', 'Rimi']]);
  });
  test('inline markup already removed: a form and a name in separate inline elements still match', () => {
    // the interface joins text nodes of one block without a separator: SIA <b>"Rimi"</b>
    assert.deepEqual(names('SIA ' + '"Rimi"'), [['SIA', 'Rimi']]);
  });
});

describe('unquoted names (low confidence)', () => {
  test('form, capitalised words', () => {
    const c = only('Brauciet ar SIA Lux Express Latvia autobusiem.');
    assert.deepEqual([c.form, c.name, c.quoted, c.confidence, c.pattern], ['SIA', 'Lux Express Latvia', false, 'low', 'form-name']);
    assert.deepEqual(c.readings, ['Lux Express Latvia', 'Lux Express']);
  });
  test('capitalised words, form', () => {
    const c = only('Banka: Luminor Bank AS, konts');
    assert.deepEqual([c.form, c.name, c.pattern], ['AS', 'Luminor Bank', 'name-form']);
    assert.deepEqual(c.readings, ['Luminor Bank']);
    assert.deepEqual(only('BluOr Bank AS vidējais darbinieku skaits').name, 'BluOr Bank');
    assert.deepEqual(only('[[Air Baltic Corporation AS]]'.slice(2, -2)).readings, ['Air Baltic Corporation', 'Baltic Corporation']);
  });
  test('lower-case continuations become longer readings, longest first', () => {
    assert.deepEqual(only('AS Citadele banka bija 1335 darbinieki').readings, ['Citadele banka', 'Citadele']);
    assert.deepEqual(only('SIA Valmiermuižas alus noslēdza līgumu').readings, ['Valmiermuižas alus noslēdza', 'Valmiermuižas alus', 'Valmiermuižas']);
    assert.deepEqual(only('SIA Latvijas Zaļais punkts valdes loceklis').readings, ['Latvijas Zaļais punkts', 'Latvijas Zaļais']);
    // runs of three or more capitalised words get no continuation
    assert.deepEqual(only('SIA Lux Express Latvia autobusi').readings, ['Lux Express Latvia', 'Lux Express']);
    assert.deepEqual(only('AS Latvijas Valsts meži (LVM)').readings, ['Latvijas Valsts meži', 'Latvijas Valsts']);
    // function words and roles stop the continuation
    assert.deepEqual(only('AS Citadele un citi').readings, ['Citadele']);
    assert.deepEqual(only('SIA Zen IS vadītāji').readings, ['Zen IS']);
  });
  test('readings never cut a single word out of a longer run', () => {
    assert.deepEqual(only('© 2026 Euronics Latvia SIA').readings, ['2026 Euronics Latvia', 'Euronics Latvia']);
  });
  test('the false matches seen in the first measurement', () => {
    assert.deepEqual(names('Bankas rekvizīti: SIA Konta numurs LV12'), []);
    assert.deepEqual(names('Banka: AS SEB banka, SIA SWIFT: UNLALV2X'), [['AS', 'SEB banka']]);
    assert.deepEqual(only('AS SEB banka').readings, ['SEB banka']);
    assert.deepEqual(names('SIA SWIFT: HABALV22'), []);
    assert.deepEqual(names('SIA 24 stundas'), []);
    assert.deepEqual(names('SIA PVN Nr. LV40003032949').filter(([, n]) => /PVN/i.test(n)), []);
  });
  test('digit-only, too short and stop-listed single words are dropped', () => {
    for (const t of ['SIA 2709', 'SIA Abc', 'SIA Reģ. Nr.', 'SIA Latvija', 'AS Rīgas', 'SIA IBAN', 'SIA E-pasts']) assert.deepEqual(names(t), [], t);
    assert.deepEqual(names('SIA Abcd'), [['SIA', 'Abcd']]);
  });
  test('sentences are not names: one ordinary word, the form, a lower-case word', () => {
    for (const t of ['Viņš AS frakciju apmeklēja.', 'Jaunais SIA reģistrācijas process.', 'Piesakot SIA vai AS juridiskās adreses maiņu', 'Pieprasīt IK neieinteresētības paziņojumus']) {
      assert.deepEqual(names(t), [], t);
    }
    assert.deepEqual(names('Karavela SIA, Atlantijas iela 15'), [['SIA', 'Karavela']]);
    assert.deepEqual(names('CEWOOD SIA ir 100% Latvijas uzņēmums'), [['SIA', 'CEWOOD']]);
  });
  test('SE only with a quoted name: product names end in SE', () => {
    assert.deepEqual(names('Apple Watch SE 3 Aluminium Case'), []);
    assert.deepEqual(names('Edifier W800BT SE gray'), []);
    assert.deepEqual(names('SE Pension Baltic'), []);
    assert.deepEqual(names('SE "Capitalia"'), [['SE', 'Capitalia']]);
  });
  test('unquoted names after written-out forms only for SIA and AS', () => {
    assert.deepEqual(names('apdrošināšanas akciju sabiedrībā BALTA strādāja'), [['AS', 'BALTA']]);
    assert.deepEqual(names('Sabiedrība ar ierobežotu atbildību ENTEIL'), [['SIA', 'ENTEIL']]);
    assert.deepEqual(names('biedrība Latvijas Tirdzniecības un rūpniecības kamera'), []);
    assert.deepEqual(names('Pasniegta Latvijas Muzeju biedrības Gada balva'), []);
    assert.deepEqual(names('individuālais komersants Jānis Bērziņš'), []);
  });
  test('a run stops at a sentence end but keeps initialisms', () => {
    assert.deepEqual(names('Rīgā. Luminor Bank AS paziņoja'), [['AS', 'Luminor Bank']]);
    assert.deepEqual(names('SIA T.A.V.M. ziņo'), [['SIA', 'T.A.V.M.']]);
    assert.deepEqual(names('Pirka SIA Mikrotīkls.'), [['SIA', 'Mikrotīkls']]);
  });
  test('a name inside quotes that include the form', () => {
    assert.deepEqual(names('"Norse Atlantic Airways AS" padome'), [['AS', 'Norse Atlantic Airways']]);
  });
  test('includeLow: false leaves unquoted names out', () => {
    assert.deepEqual(names('SIA Lux Express Latvia un SIA "Rimi"', { includeLow: false }), [['SIA', 'Rimi']]);
  });
});

describe('branches are not the company', () => {
  test('a candidate followed by "filiāle" or "pārstāvniecība" is dropped', () => {
    for (const t of [
      'Luminor Bank AS Latvijas filiāle',
      'Luminor Bank AS Latvijas filiālē darbinieku skaits',
      '"Swedbank" AS Valmieras filiāle',
      'AS "SEB banka" Vecrīgas filiāle',
      'If P&C Insurance AS Latvijas filiāle',
      'SIA "Furors" Tukuma filiāle "KLONDAIKA"',
      'AS "Alfa" pārstāvniecība',
      'AS "Alfa" FILIĀLE',
    ]) assert.deepEqual(names(t), [], t);
    assert.deepEqual(names('AS "SEB banka" filiāles darbiniekiem nav saistības').length, 0);
    assert.deepEqual(names('AS "SEB banka" atver jaunu klientu centru'), [['AS', 'SEB banka']]);
  });
});

describe('several companies', () => {
  test('in one sentence and in a comma list, in order, not overlapping', () => {
    const text = 'Lieta ierosināta pēc SIA "Alfor", SIA "Klondaika" un SIA "Olympic Casino Latvia" pieteikuma.';
    const list = detect(text).candidates;
    assert.deepEqual(list.map((c) => c.name), ['Alfor', 'Klondaika', 'Olympic Casino Latvia']);
    assert.deepEqual(checkInvariants(text, detect(text)), []);
    assert.deepEqual(names('AS "SEB banka", IPAS "SEB Investment Management", AS "SEB atklātais pensiju fonds", SEB Life and Pension Baltic SE'), [
      ['AS', 'SEB banka'],
      ['AS', 'SEB Investment Management'],
      ['AS', 'SEB atklātais pensiju fonds'],
    ]);
  });
  test('a name and its number', () => {
    const text = `SIA "Rimi Latvia", reģ. Nr. ${RIMI}, juridiskā adrese`;
    const list = detect(text).candidates;
    assert.deepEqual(list.map((c) => c.kind), ['name', 'code']);
  });
  test('high-confidence candidates win over overlapping unquoted ones', () => {
    // "Rimi Latvia SIA" would read backwards into the quoted name
    const list = detect('AS "Latvenergo" SIA Rimi').candidates;
    assert.equal(list[0].name, 'Latvenergo');
    assert.equal(list[0].confidence, 'high');
  });
});

describe('edges of the text', () => {
  test('a form at the very start or end', () => {
    assert.deepEqual(names('SIA "Rimi"'), [['SIA', 'Rimi']]);
    assert.deepEqual(names('"Rimi" SIA'), [['SIA', 'Rimi']]);
    assert.deepEqual(names('ziņo SIA'), []);
    // one capitalised word before a form at the end is read as a name (low confidence; the server decides)
    assert.deepEqual(names('Karavela SIA'), [['SIA', 'Karavela']]);
    assert.deepEqual(names('SIA'), []);
    assert.deepEqual(names('AS'), []);
    assert.deepEqual(names('SIA "Rimi'), []);
    assert.deepEqual(names('Rimi Latvia SIA'), [['SIA', 'Rimi Latvia']]);
  });
  test('text with no candidates', () => {
    for (const t of ['', ' ', 'Šodien Rīgā līst.', 'Dod pieci! "Excel" "Istaba"', 'OZOLI AVOTI LIEPAS', '"Laflora"', 'Rimi', '12345678901']) {
      const r = detect(t);
      assert.deepEqual(r.candidates, [], t);
      assert.deepEqual(r.codes, []);
      assert.deepEqual(r.names, []);
    }
  });
  test('offsets stay exact after astral characters (UTF-16 indexes)', () => {
    const text = '😀🇱🇻 𝒜 SIA "Rimi" un LV' + RIMI;
    const list = detect(text).candidates;
    assert.equal(text.slice(list[0].start, list[0].end), 'SIA "Rimi"');
    assert.equal(text.slice(list[1].start, list[1].end), 'LV' + RIMI);
  });
});

describe('never throws, deterministic', () => {
  test('inputs that are not strings', () => {
    for (const v of [undefined, null, 0, 1, NaN, true, {}, [], () => 1, Symbol('x'), new String('SIA "Rimi"')]) {
      const r = detect(v);
      assert.deepEqual(r.candidates, []);
      assert.deepEqual(findCandidates(v), []);
    }
  });
  test('odd options', () => {
    for (const o of [null, 5, 'x', [], { maxNames: -1 }, { maxCodes: NaN }, { maxTextLength: 'a' }, { includeLow: 'yes' }]) {
      assert.doesNotThrow(() => detect(`SIA "Rimi" ${RIMI}`, o));
    }
    assert.deepEqual(detect('SIA "Rimi"', { maxNames: 0 }).candidates, []);
  });
  test('lone surrogates, control characters, NUL', () => {
    for (const t of ['\uD800SIA "Rimi"\uDC00', 'SIA "Ri\u0000mi"', '\u0001\u0002SIA "Rimi"\u001F', 'SIA "\uD83D"']) {
      assert.doesNotThrow(() => detect(t));
      assert.deepEqual(checkInvariants(t, detect(t)), []);
    }
  });
  test('same input, same output', () => {
    const text = `SIA "Rimi Latvia" un Luminor Bank AS, ${RIMI}, AS Citadele banka`;
    assert.deepEqual(detect(text), detect(text));
  });
  test('random text keeps the invariants', () => {
    const alphabet = ['SIA', 'AS', ' ', ' ', '"', '„', '”', '“', '«', '»', "'", '’', 'Rimi', 'Latvia', 'banka', ',', '.', '\n', ' ', ' ', RIMI, 'LV', '4', 'akciju sabiedrība', 'filiāle', '&', 'Ā', 'x'];
    let seed = 42;
    const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    for (let i = 0; i < 3000; i++) {
      let t = '';
      const n = 1 + Math.floor(rand() * 40);
      for (let j = 0; j < n; j++) t += alphabet[Math.floor(rand() * alphabet.length)];
      const r = detect(t);
      assert.deepEqual(checkInvariants(t, r), [], t);
    }
  });
});

describe('limits', () => {
  test('text longer than maxTextLength is cut and reported', () => {
    const text = 'a'.repeat(100) + ` SIA "Rimi" ${RIMI}`;
    const r = detect(text, { maxTextLength: 100 });
    assert.deepEqual(r.candidates, []);
    assert.equal(r.truncated.text, true);
    assert.equal(detect(text).truncated.text, false);
    assert.equal(DEFAULTS.maxTextLength, 500000);
  });
  test('50 distinct numbers, the rest reported; repeats of admitted numbers kept', () => {
    const list = validCodes('40003', 60);
    const text = list.join(', ') + ', ' + list[0];
    const r = detect(text);
    assert.equal(r.codes.length, 50);
    assert.deepEqual(r.codes, list.slice(0, 50));
    assert.equal(r.truncated.codes, true);
    assert.equal(r.candidates.filter((c) => c.code === list[0]).length, 2);
    assert.equal(r.candidates.some((c) => c.code === list[55]), false);
  });
  test('50 distinct names; high confidence admitted before low', () => {
    const lows = Array.from({ length: 30 }, (_, i) => `SIA Zemais${i}uzņēmums`).join(', ');
    const highs = Array.from({ length: 40 }, (_, i) => `SIA "Augstais ${i + 10}"`).join(', ');
    const r = detect(lows + '. ' + highs);
    assert.equal(r.names.length, 50);
    assert.equal(r.truncated.names, true);
    assert.equal(r.names.slice(0, 40).every((n) => n.name.startsWith('Augstais')), true);
    assert.equal(r.candidates.filter((c) => c.confidence === 'high').length, 40);
    assert.equal(r.candidates.filter((c) => c.confidence === 'low').length, 10);
  });
  test('names in the request are distinct by the server key and include every reading', () => {
    const r = detect('SIA "Rimi Latvia", SIA “RIMI LATVIA”, SIA „Rīmi Latvia”, AS Citadele banka');
    assert.deepEqual(r.names, [
      { form: 'SIA', name: 'Rimi Latvia' },
      { form: 'AS', name: 'Citadele banka' },
      { form: 'AS', name: 'Citadele' },
    ]);
  });
  test('maxCandidates bounds the list', () => {
    const r = detect(Array(20).fill(`SIA "Rimi"`).join(' '), { maxCandidates: 5 });
    assert.equal(r.candidates.length, 5);
    assert.equal(r.truncated.candidates, true);
  });
});

describe('server keys', () => {
  test('normalizeName matches public.search_normalize', () => {
    for (const [a, b] of [
      ['Rimi Latvia', 'rimi latvia'],
      ['RĪGAS SILTUMS', 'rigas siltums'],
      ['Ekis & Co-Posi', 'ekis co posi'],
      ['T.A.V.M.', 't a v m'],
      ['  Ķepu–ķepā!  ', 'kepu kepa'],
      ['Straße Øre', 'strasse ore'],
      ['Izdevniecība “Dienas bizness”', 'izdevnieciba dienas bizness'],
      ['', ''],
    ]) assert.equal(normalizeName(a), b, a);
    assert.equal(normalizeName(null), '');
  });
  test('candidateKey and readingKey', () => {
    const [c] = findCandidates('SIA „RĪMI Latvia”');
    assert.equal(candidateKey(c), 'name:SIA:rimi latvia');
    assert.equal(readingKey('AS', 'Latvenergo'), 'name:AS:latvenergo');
    assert.equal(candidateKey(findCandidates(RIMI)[0]), 'code:' + RIMI);
    assert.equal(candidateKey(null), '');
  });
});
