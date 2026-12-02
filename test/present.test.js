// Which reading answers a candidate, what is underlined, and how the panel
// groups companies (src/shared/present.js).

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { detect, readingKey } from '../src/detect.js';
import { answerOf, isUnderlined, arrange, unanswered, mergeResolve, emptyAnswers, isRemoved } from '../src/shared/present.js';

const LATVENERGO = '40003032949';
const RIMI = '40003053029';
const LUX = '40003192262';
const IMPEROS = '40003989325';
const DB = '50003118721';

function answers({ codes = {}, names = [], companies = {} } = {}) {
  const a = emptyAnswers();
  Object.assign(a.codes, codes);
  for (const [form, name, answer] of names) a.names[readingKey(form, name)] = answer;
  Object.assign(a.companies, companies);
  return a;
}

const company = (regcode, status = 'REGISTERED', extra = {}) => ({ regcode, name: `X ${regcode}`, type: 'LIMITED_LIABILITY_COMPANY_SIA', status, ...extra });

describe('the answer for a candidate', () => {
  test('a number: found, not_found, or nothing yet', () => {
    const [c] = detect(`Nr. ${LATVENERGO}.`).candidates;
    assert.deepEqual(answerOf(c, answers({ codes: { [LATVENERGO]: 'found' } })), { match: 'found', regcode: LATVENERGO });
    assert.deepEqual(answerOf(c, answers({ codes: { [LATVENERGO]: 'not_found' } })), { match: 'not_found' });
    assert.equal(answerOf(c, answers()), null);
  });

  test('a name: the first reading answered with anything but none decides', () => {
    // 'Izdevniecība "Dienas bizness"' then the inner 'Dienas bizness'
    const [c] = detect('SIA "Izdevniecība "Dienas bizness"" ziņo').candidates;
    assert.deepEqual(c.readings, ['Izdevniecība "Dienas bizness"', 'Dienas bizness']);
    const a = answers({ names: [['SIA', 'Izdevniecība "Dienas bizness"', { match: 'none' }], ['SIA', 'Dienas bizness', { match: 'exact', regcode: DB }]] });
    assert.deepEqual(answerOf(c, a), { match: 'exact', regcode: DB, count: undefined, reading: 1, name: 'Dienas bizness' });
  });

  test('an earlier reading that is ambiguous wins over a later exact one', () => {
    const [c] = detect('Ziņo AS Citadele banka.').candidates;
    assert.deepEqual(c.readings.slice(0, 2), ['Citadele banka', 'Citadele']);
    const a = answers({ names: [['AS', 'Citadele banka', { match: 'ambiguous', count: 2 }], ['AS', 'Citadele', { match: 'exact', regcode: '1' }]] });
    assert.equal(answerOf(c, a).match, 'ambiguous');
  });

  test('all readings none gives none; no answers gives null', () => {
    const [c] = detect('SIA "Nekas Tāds"').candidates;
    assert.deepEqual(answerOf(c, answers({ names: [['SIA', 'Nekas Tāds', { match: 'none' }]] })), { match: 'none' });
    assert.equal(answerOf(c, answers()), null);
  });
});

describe('what is underlined', () => {
  const text = `AS "Latvenergo" (${LATVENERGO}); SIA Lux Express Latvia; SIA "Imperos"; ZS "Ozoli"; SIA "Nav Tāda".`;
  const { candidates } = detect(text);
  const a = answers({
    codes: { [LATVENERGO]: 'found' },
    names: [
      ['AS', 'Latvenergo', { match: 'exact', regcode: LATVENERGO }],
      ['SIA', 'Lux Express Latvia', { match: 'exact', regcode: LUX }],
      ['SIA', 'Imperos', { match: 'removed', regcode: IMPEROS }],
      ['ZS', 'Ozoli', { match: 'ambiguous', count: 84 }],
      ['SIA', 'Nav Tāda', { match: 'none' }],
    ],
    companies: { [LATVENERGO]: company(LATVENERGO), [LUX]: company(LUX), [IMPEROS]: company(IMPEROS, 'REMOVED', { terminated: '2004-11-27' }) },
  });

  test('numbers found and quoted names exact, nothing else', () => {
    const underlined = candidates.filter((c) => isUnderlined(c, answerOf(c, a))).map((c) => text.slice(c.start, c.end));
    assert.deepEqual(underlined, ['AS "Latvenergo"', LATVENERGO]);
  });

  test('a number stays underlined when its company is removed', () => {
    const [c] = detect(`Nr. ${IMPEROS}`).candidates;
    assert.equal(isUnderlined(c, { match: 'found', regcode: IMPEROS }), true);
  });

  test('a quoted name answered removed, and an unquoted name answered exact, are not underlined', () => {
    const quoted = detect('SIA "Imperos"').candidates[0];
    const unquoted = detect('SIA Lux Express Latvia').candidates[0];
    assert.equal(quoted.confidence, 'high');
    assert.equal(unquoted.confidence, 'low');
    assert.equal(isUnderlined(quoted, { match: 'removed', regcode: IMPEROS }), false);
    assert.equal(isUnderlined(unquoted, { match: 'exact', regcode: LUX }), false);
  });

  test('the panel groups: page, also mentioned, removed, several with this name', () => {
    const view = arrange(candidates, a);
    assert.deepEqual(view.underline.map((u) => [text.slice(u.start, u.end), u.regcode]), [['AS "Latvenergo"', LATVENERGO], [LATVENERGO, LATVENERGO]]);
    assert.deepEqual(view.groups.page.map((g) => [g.regcode, g.mentions]), [[LATVENERGO, 2]]);
    assert.deepEqual(view.groups.mentioned.map((g) => g.regcode), [LUX]);
    assert.deepEqual(view.groups.removed.map((g) => g.regcode), [IMPEROS]);
    assert.equal(view.groups.removed[0].company.terminated, '2004-11-27');
    assert.deepEqual(view.groups.ambiguous.map((g) => [g.form, g.name, g.count]), [['ZS', 'Ozoli', 84]]);
    assert.equal(view.count, 3);
  });

  test('a company both underlined and mentioned unquoted is listed once, in the first group', () => {
    const t2 = `SIA Lux Express Latvia un SIA "Lux Express Latvia"`;
    const view = arrange(detect(t2).candidates, answers({ names: [['SIA', 'Lux Express Latvia', { match: 'exact', regcode: LUX }], ['SIA', 'Lux Express', { match: 'none' }]] }));
    assert.deepEqual(view.groups.page.map((g) => [g.regcode, g.mentions]), [[LUX, 2]]);
    assert.equal(view.groups.mentioned.length, 0);
    assert.equal(view.count, 1);
  });

  test('an unquoted name answered removed is not shown at all', () => {
    const view = arrange(detect('SIA Lux Express Latvia').candidates, answers({ names: [['SIA', 'Lux Express Latvia', { match: 'removed', regcode: LUX }], ['SIA', 'Lux Express', { match: 'none' }]] }));
    assert.equal(view.count, 0);
    assert.equal(view.groups.removed.length, 0);
  });

  test('groups keep page order', () => {
    const t3 = `"Swedbank" AS, tad AS "Latvenergo", tad SIA „Rimi Latvia”.`;
    const view = arrange(detect(t3).candidates, answers({ names: [['AS', 'Swedbank', { match: 'exact', regcode: '3' }], ['AS', 'Latvenergo', { match: 'exact', regcode: '1' }], ['SIA', 'Rimi Latvia', { match: 'exact', regcode: '2' }]] }));
    assert.deepEqual(view.groups.page.map((g) => g.regcode), ['3', '1', '2']);
  });
});

describe('the site’s own frame after a click', () => {
  const text = `Saturs: AS "Latvenergo" un SIA Lux Express Latvia; ZS "Ozoli". Kājene: © SIA "Rimi Latvia", AS "Latvenergo", reģ. nr. ${IMPEROS}, ZS "Bērzi".`;
  const { candidates } = detect(text);
  const footer = text.indexOf('Kājene');
  const a = answers({
    codes: { [IMPEROS]: 'found' },
    names: [
      ['AS', 'Latvenergo', { match: 'exact', regcode: LATVENERGO }],
      ['SIA', 'Lux Express Latvia', { match: 'exact', regcode: LUX }],
      ['ZS', 'Ozoli', { match: 'ambiguous', count: 84 }],
      ['SIA', 'Rimi Latvia', { match: 'exact', regcode: RIMI }],
      ['ZS', 'Bērzi', { match: 'ambiguous', count: 12 }],
    ],
    companies: { [LATVENERGO]: company(LATVENERGO), [LUX]: company(LUX), [RIMI]: company(RIMI), [IMPEROS]: company(IMPEROS, 'REMOVED') },
  });
  const view = arrange(candidates, a, { inFrame: (c) => c.start >= footer });

  test('a company named only in the frame is in the last group, not counted', () => {
    assert.deepEqual(view.groups.site.map((g) => [g.regcode || g.name, g.kind]), [[RIMI, 'page'], [IMPEROS, 'page'], ['Bērzi', 'ambiguous']]);
    assert.equal(view.count, 2, 'Latvenergo and Lux Express: the content only');
    assert.deepEqual(view.groups.ambiguous.map((g) => g.name), ['Ozoli']);
  });

  test('a company in the content and in the frame is a content company, its mentions the content’s', () => {
    assert.deepEqual(view.groups.page.map((g) => [g.regcode, g.mentions]), [[LATVENERGO, 1]]);
    assert.ok(!view.groups.site.some((g) => g.regcode === LATVENERGO));
  });

  test('the underlines stay where they are, in the frame too', () => {
    assert.deepEqual(view.underline.map((u) => text.slice(u.start, u.end)), ['AS "Latvenergo"', 'SIA "Rimi Latvia"', 'AS "Latvenergo"', IMPEROS]);
  });

  test('without a frame everything is content, as before', () => {
    const all = arrange(candidates, a);
    assert.equal(all.groups.site.length, 0);
    assert.deepEqual(all.groups.page.map((g) => [g.regcode, g.mentions]), [[LATVENERGO, 2], [RIMI, 1], [IMPEROS, 1]]);
    assert.equal(all.count, 4);
  });

  test('the frame alone: nothing counted, everything in the site group', () => {
    const only = arrange(candidates, a, { inFrame: () => true });
    assert.equal(only.count, 0);
    assert.equal(only.groups.page.length + only.groups.mentioned.length + only.groups.removed.length + only.groups.ambiguous.length, 0);
    assert.deepEqual(only.groups.site.map((g) => g.regcode || g.name), [LATVENERGO, LUX, 'Ozoli', RIMI, IMPEROS, 'Bērzi']);
    assert.equal(only.groups.site[1].kind, 'mentioned');
  });
});

describe('asking and merging', () => {
  test('only what is not answered yet is asked', () => {
    const result = detect(`AS "Latvenergo" ${LATVENERGO} SIA "Rimi Latvia" ${RIMI}`);
    const a = answers({ codes: { [LATVENERGO]: 'found' }, names: [['AS', 'Latvenergo', { match: 'exact', regcode: LATVENERGO }]] });
    assert.deepEqual(unanswered(result, a), { codes: [RIMI], names: [{ form: 'SIA', name: 'Rimi Latvia' }] });
  });

  test('names[i] answers request names[i]; codes and companies are kept by key', () => {
    const request = { codes: [LATVENERGO, '40003032948'], names: [{ form: 'AS', name: 'Latvenergo' }, { form: 'ZS', name: 'Ozoli' }] };
    const response = {
      companies: { [LATVENERGO]: company(LATVENERGO) },
      codes: { [LATVENERGO]: 'found', '40003032948': 'not_found' },
      names: [{ match: 'exact', regcode: LATVENERGO }, { match: 'ambiguous', count: 84 }],
    };
    const a = mergeResolve(emptyAnswers(), request, response);
    assert.deepEqual(a.codes, { [LATVENERGO]: 'found', '40003032948': 'not_found' });
    assert.deepEqual(a.names[readingKey('AS', 'Latvenergo')], { match: 'exact', regcode: LATVENERGO });
    assert.deepEqual(a.names[readingKey('ZS', 'Ozoli')], { match: 'ambiguous', count: 84 });
    assert.equal(a.companies[LATVENERGO].regcode, LATVENERGO);
  });

  test('a malformed answer adds nothing', () => {
    const a = mergeResolve(emptyAnswers(), { codes: ['1'], names: [{ form: 'AS', name: 'X' }] }, { codes: 'nope', names: [null] });
    assert.deepEqual(a, emptyAnswers());
  });

  test('removed means any status other than REGISTERED', () => {
    assert.equal(isRemoved(company('1', 'REMOVED')), true);
    assert.equal(isRemoved(company('1', 'REGISTERED')), false);
    assert.equal(isRemoved(null), false);
  });
});
