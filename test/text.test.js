// Building the page text and mapping offsets back to text nodes
// (src/page/text.js), on a DOM stand-in.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { buildText, locate, isFrameLandmark, isNamedFooter, inFrame } from '../src/page/text.js';
import { detect, BLOCK_SEPARATOR as B, LINE_SEPARATOR as L } from '../src/detect.js';
import { Document, h as make, styleOf } from './fake-dom.js';

const doc = new Document();
const h = (...args) => make(doc, ...args);
const build = (root, env = {}) => buildText(root, { styleOf, ...env });

describe('text building', () => {
  test('inline elements add nothing; blocks are separated', async () => {
    const body = h('body', {}, h('p', {}, 'SIA ', h('b', {}, '"Rimi Latvia"'), ' atvēra veikalu.'), h('p', {}, 'Otra rindkopa.'));
    const { text, nodes } = await build(body);
    assert.equal(text, `SIA "Rimi Latvia" atvēra veikalu.${B}Otra rindkopa.`);
    assert.equal(nodes.length, 4);
  });

  test('text is kept exactly: no trimming, no normalisation', async () => {
    const body = h('body', {}, h('p', {}, '  SIA\n    "Rimi"  '));
    const { text } = await build(body);
    assert.equal(text, '  SIA\n    "Rimi"  ');
  });

  test('<br> is a line separator; a block separator wins over it', async () => {
    const body = h('body', {}, h('p', {}, 'AS', h('br'), '"Latvijas Balzams"'), h('p', {}, 'x', h('br')), h('p', {}, 'y'));
    const { text } = await build(body);
    assert.equal(text, `AS${L}"Latvijas Balzams"${B}x${B}y`);
  });

  test('inline-block and other non-inline displays separate; contents does not', async () => {
    const body = h('body', {}, h('span', { style: { display: 'inline-block' } }, 'SIA'), h('span', {}, ' "A1"'), h('span', { style: { display: 'contents' } }, ' tail'));
    const { text } = await build(body);
    assert.equal(text, `SIA${B} "A1" tail`);
  });

  test('scripts, styles, form fields, hidden and editable content are left out', async () => {
    const body = h(
      'body',
      {},
      h('p', {}, 'Redzams: AS "Latvenergo".'),
      h('script', {}, 'SIA "Elko Grupa"'),
      h('style', {}, '.x{}'),
      h('textarea', {}, 'SIA "Elko Grupa"'),
      h('p', { hidden: true }, 'SIA "Tele2"'),
      h('p', { style: { display: 'none' } }, 'AS "Latvijas Gāze"'),
      h('div', { attrs: { contenteditable: 'true' } }, 'AS "Olainfarm"'),
      h('div', { attrs: { contenteditable: 'false' } }, 'noteikts'),
    );
    const { text } = await build(body);
    assert.ok(text.includes('AS "Latvenergo"'));
    for (const gone of ['Elko', 'Tele2', 'Gāze', 'Olainfarm', '.x{}']) assert.ok(!text.includes(gone), gone);
    assert.ok(text.includes('noteikts'), 'contenteditable="false" is ordinary text');
  });

  test('visibility: hidden drops its own text but not a visible child', async () => {
    const body = h('body', {}, h('div', { style: { visibility: 'hidden', display: 'block' } }, 'slēpts ', h('span', { style: { visibility: 'visible' } }, 'redzams')));
    const { text } = await build(body);
    assert.equal(text, 'redzams');
  });

  test('no separator before the first text', async () => {
    const body = h('body', {}, h('div', {}, h('p', {}, 'pirmais')));
    const { text } = await build(body);
    assert.equal(text, 'pirmais');
  });

  test('stops at maxLength, cutting the last node', async () => {
    const body = h('body', {}, h('p', {}, 'abcdef'), h('p', {}, 'ghijkl'));
    const result = await build(body, { maxLength: 9 });
    assert.equal(result.text, `abcdef${B}gh`);
    assert.equal(result.truncated, true);
  });

  test('yields to the page when a slice runs over its budget', async () => {
    const body = h('body', {});
    for (let i = 0; i < 1000; i++) body.append(h('p', {}, `rindkopa ${i}`));
    let clock = 0;
    let pauses = 0;
    const result = await build(body, {
      now: () => (clock += 1),
      budgetMs: 2,
      pause: async () => {
        pauses++;
      },
    });
    assert.ok(pauses > 5, `paused ${pauses} times`);
    assert.equal(result.slices, pauses + 1);
    assert.ok(result.text.startsWith('rindkopa 0'));
    assert.ok(result.text.endsWith('rindkopa 999'));
  });

  test('a skipped element separates the text around it', async () => {
    const body = h('body', {}, h('p', {}, 'SIA', h('script', {}, 'x'), '"Rimi"'));
    const { text } = await build(body);
    assert.equal(text, `SIA${B}"Rimi"`);
    assert.equal(detect(text).candidates.length, 0);
  });
});

describe('the site’s own frame (automatic mode)', () => {
  const page = () =>
    h(
      'body',
      {},
      h('header', {}, 'Izdevējs SIA "Rimi Latvia"'),
      h('nav', {}, '"Swedbank" AS'),
      h('div', { attrs: { role: 'banner' } }, 'AS "Citadele banka"'),
      h('div', { attrs: { role: 'contentinfo' } }, 'SIA "Tet"'),
      h('header', { attrs: { role: 'presentation' } }, 'SIA "Kept One"'),
      h('section', {}, 'Paziņojums: SIA "BITE Latvija"'),
      h(
        'main',
        {},
        h('article', {}, h('header', {}, 'AS "Latvenergo"'), h('p', {}, '"MAXIMA Latvija" SIA'), h('footer', {}, 'SIA "Lux Express Latvia"')),
        h('nav', {}, 'Izdevniecība "Dienas bizness" SIA'),
        h('footer', {}, 'SIA "Main Footer"'),
      ),
      h('footer', {}, '© SIA "Imperos"'),
    );
  const names = (text) => detect(text).candidates.map((c) => c.name);

  test('everything is read unless asked otherwise', async () => {
    const { text } = await build(page());
    assert.deepEqual(names(text), ['Rimi Latvia', 'Swedbank', 'Citadele banka', 'Tet', 'Kept One', 'BITE Latvija', 'Latvenergo', 'MAXIMA Latvija', 'Lux Express Latvia', 'Dienas bizness', 'Main Footer', 'Imperos']);
  });

  test('without the frame: no banner, navigation or footer landmarks; headers and footers inside sectioning content stay', async () => {
    const { text } = await build(page(), { withoutFrame: true });
    assert.deepEqual(names(text), ['Kept One', 'BITE Latvija', 'Latvenergo', 'MAXIMA Latvija', 'Lux Express Latvia', 'Main Footer']);
  });

  test('from the main landmark: everything in it is sectioning content, nav still left out', async () => {
    const body = page();
    const main = body.children.find((c) => c.localName === 'main');
    const { text } = await build(main, { withoutFrame: true });
    assert.deepEqual(names(text), ['Latvenergo', 'MAXIMA Latvija', 'Lux Express Latvia', 'Main Footer']);
  });

  test('a whole-page read marks where the frame’s text is; the text itself is unchanged', async () => {
    const plain = await build(page());
    const marked = await build(page(), { markFrame: true });
    assert.equal(marked.text, plain.text);
    assert.deepEqual(plain.frame, [], 'nothing is marked unless asked');
    const framed = detect(marked.text).candidates.filter((c) => inFrame(marked.frame, c.start)).map((c) => c.name);
    assert.deepEqual(framed, ['Rimi Latvia', 'Swedbank', 'Citadele banka', 'Tet', 'Dienas bizness', 'Imperos']);
    for (const [start, end] of marked.frame) assert.ok(start < end);
  });

  test('a frame inside a frame is one run; automatic mode marks nothing (the frame is not read)', async () => {
    const body = h('body', {}, h('p', {}, 'Saturs'), h('footer', {}, h('nav', {}, 'a'), h('p', {}, 'b')));
    const marked = await build(body, { markFrame: true });
    assert.equal(marked.text, `Saturs${B}a${B}b`);
    assert.deepEqual(marked.frame, [[7, 8], [9, 10]]);
    const auto = await build(body, { withoutFrame: true, markFrame: true });
    assert.equal(auto.text, 'Saturs');
    assert.deepEqual(auto.frame, []);
  });

  test('a footer named only by its class or id counts as the frame after a click, never in automatic mode', async () => {
    const body = h(
      'body',
      {},
      h('div', { attrs: { class: 'content' } }, h('p', {}, 'AS "Latvenergo" ziņo.')),
      h('div', { attrs: { id: 'Footer' } }, '© VSIA "Latvijas Vēstnesis"'),
      h('div', { attrs: { class: 'wrap site-footer dark' } }, 'SIA "Karavela"'),
      h('div', { attrs: { class: 'footer-links' } }, 'SIA "Not Whole Token"'),
      h('article', {}, h('div', { attrs: { class: 'footer' } }, 'Avots: SIA "Article Footer"')),
    );
    const marked = await build(body, { markFrame: true });
    const framed = detect(marked.text).candidates.map((c) => [c.name, inFrame(marked.frame, c.start)]);
    assert.deepEqual(framed, [['Latvenergo', false], ['Latvijas Vēstnesis', true], ['Karavela', true], ['Not Whole Token', false], ['Article Footer', false]]);
    const landmarksOnly = await build(body, { markFrame: true, namedFooters: false });
    assert.deepEqual(landmarksOnly.frame, []);
    const auto = await build(body, { withoutFrame: true });
    assert.equal(detect(auto.text).candidates.length, 5, 'automatic mode leaves out landmarks only');
    assert.equal(isNamedFooter(h('div', { attrs: { class: 'copyright' } }), false), false, 'copyright is not a footer word (photo credits)');
    assert.equal(isNamedFooter(h('div', { attrs: { id: 'page-footer' } }), false), true);
    assert.equal(isNamedFooter(h('div', { attrs: { id: 'footer' } }), true), false, 'inside sectioning content it is content');
  });

  test('an offset is in the frame when a run holds it', () => {
    const runs = [[3, 6], [10, 12]];
    assert.deepEqual([0, 3, 5, 6, 9, 10, 11, 12].map((o) => inFrame(runs, o)), [false, true, true, false, false, true, true, false]);
    assert.equal(inFrame([], 0), false);
  });

  test('a tv3.lv-shaped footer (a div with role="contentinfo"): both mentions of the publisher are in the frame', async () => {
    const body = h(
      'body',
      {},
      h('main', {}, h('article', {}, h('h1', {}, 'Ziņa'), h('p', {}, 'Raksta teksts bez uzņēmumiem.'))),
      h(
        'div',
        { attrs: { class: 'footer d-lg-flex', role: 'contentinfo' } },
        h('ul', {}, h('li', {}, 'Par mums')),
        h('div', { attrs: { class: 'copyrights' } }, h('p', {}, '© SIA All Media Latvia, 2026.'), h('p', {}, 'Jebkādu materiālu pilnīga vai daļēja izmantošana atļauta tikai ar SIA All Media Latvia iepriekšēju rakstisku atļauju.')),
      ),
    );
    const map = await build(body, { markFrame: true });
    const found = detect(map.text).candidates.map((c) => [c.name, inFrame(map.frame, c.start)]);
    assert.deepEqual(found, [['All Media Latvia', true], ['All Media Latvia', true]]);
  });

  test('which elements are the frame', () => {
    const el = (tag, role) => h(tag, role ? { attrs: { role } } : {});
    assert.equal(isFrameLandmark(el('header'), false), true);
    assert.equal(isFrameLandmark(el('header'), true), false);
    assert.equal(isFrameLandmark(el('footer'), false), true);
    assert.equal(isFrameLandmark(el('footer'), true), false);
    assert.equal(isFrameLandmark(el('nav'), true), true);
    assert.equal(isFrameLandmark(el('div', 'navigation'), true), true);
    assert.equal(isFrameLandmark(el('div', 'banner'), true), true);
    assert.equal(isFrameLandmark(el('div', 'contentinfo'), false), true);
    assert.equal(isFrameLandmark(el('nav', 'presentation'), false), false);
    assert.equal(isFrameLandmark(el('header', 'region'), false), false);
    assert.equal(isFrameLandmark(el('section'), false), false);
  });
});

describe('offsets back to nodes', () => {
  test('a candidate that spans inline elements starts in one node and ends in another', async () => {
    const body = h('body', {}, h('p', {}, 'Ķēdi uztur SIA ', h('b', {}, '„Rimi ', h('i', {}, 'Latvia”')), ', kas aug.'));
    const map = await build(body);
    const [c] = detect(map.text).candidates;
    assert.equal(map.text.slice(c.start, c.end), 'SIA „Rimi Latvia”');
    const start = locate(map, c.start, false);
    const end = locate(map, c.end, true);
    assert.equal(start.node.data, 'Ķēdi uztur SIA ');
    assert.equal(start.offset, 'Ķēdi uztur '.length);
    assert.equal(end.node.data, 'Latvia”');
    assert.equal(end.offset, 'Latvia”'.length);
    assert.deepEqual(map.nodes.slice(start.index, end.index + 1).map((n) => n.data), ['Ķēdi uztur SIA ', '„Rimi ', 'Latvia”']);
  });

  test('a start where one node ends and the next begins belongs to the next node; an end there to the first', async () => {
    const body = h('body', {}, h('p', {}, 'ab', h('b', {}, 'cd')));
    const map = await build(body);
    assert.deepEqual(pick(locate(map, 2, false)), ['cd', 0]);
    assert.deepEqual(pick(locate(map, 2, true)), ['ab', 2]);
    assert.deepEqual(pick(locate(map, 0, false)), ['ab', 0]);
    assert.deepEqual(pick(locate(map, 4, true)), ['cd', 2]);
  });

  test('a separator belongs to no node', async () => {
    const body = h('body', {}, h('p', {}, 'ab'), h('p', {}, 'cd'));
    const map = await build(body);
    assert.equal(map.text, `ab${B}cd`);
    assert.equal(locate(map, 2, false), null);
    assert.deepEqual(pick(locate(map, 3, false)), ['cd', 0]);
    assert.deepEqual(pick(locate(map, 2, true)), ['ab', 2]);
  });

  test('every candidate on a long mixed page maps back to exactly its text', async () => {
    const body = h('body', {});
    const samples = ['AS "Latvenergo"', 'SIA „Rimi Latvia”', '"Swedbank" AS', 'LV40003032949', 'Luminor Bank AS', 'akciju sabiedrības «Latvenergo»'];
    for (let i = 0; i < 300; i++) {
      const s = samples[i % samples.length];
      const cut = 1 + (i % (s.length - 1));
      body.append(h('p', {}, `Teksts ${i}: `, h('span', {}, s.slice(0, cut)), h('em', {}, s.slice(cut)), ' beigas.'));
    }
    const map = await build(body);
    const { candidates } = detect(map.text);
    assert.equal(candidates.length, 300);
    for (const c of candidates) {
      const s = locate(map, c.start, false);
      const e = locate(map, c.end, true);
      let rebuilt = '';
      for (let i = s.index; i <= e.index; i++) {
        const data = map.nodes[i].data;
        rebuilt += data.slice(i === s.index ? s.offset : 0, i === e.index ? e.offset : data.length);
      }
      assert.equal(rebuilt, map.text.slice(c.start, c.end));
    }
  });
});

const pick = (r) => (r ? [r.node.data, r.offset] : null);
