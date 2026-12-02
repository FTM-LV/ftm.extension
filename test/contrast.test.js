// Every text colour of the card and the panel on every background it is used
// on reaches WCAG AA (4.5:1), in the light and the dark palette
// (src/shared/card-style.js). The underline (src/page/highlight.css) reaches
// 3:1, the minimum for a non-text mark, on white and on black.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tokensCss } from '../src/shared/card-style.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function palettes() {
  const css = tokensCss(':root');
  const blocks = [...css.matchAll(/:root \{([^}]*)\}/g)].map((m) => m[1]);
  const read = (block) => Object.fromEntries([...block.matchAll(/--fc-([a-z-]+):\s*(#[0-9a-f]{6})/gi)].map((m) => [m[1], m[2]]));
  return { light: read(blocks[0]), dark: { ...read(blocks[0]), ...read(blocks[1]) } };
}

function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a, b) {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

// [text, background] pairs as the stylesheets use them.
const PAIRS = [
  ['text', 'surface'], ['text', 'surface-low'], ['text', 'surface-high'],
  ['muted', 'surface'], ['muted', 'surface-low'], ['muted', 'surface-high'],
  ['primary', 'surface'], ['primary', 'surface-low'], ['primary', 'surface-high'],
  ['on-primary', 'primary'], ['on-primary', 'primary-hover'],
  ['on-tonal', 'tonal'], ['on-tonal', 'tonal-hover'],
  ['bad', 'surface'], ['bad', 'surface-low'], ['bad', 'surface-high'],
  ['on-good-soft', 'good-soft'], ['on-bad-soft', 'bad-soft'], ['on-warn-soft', 'warn-soft'],
  // Signed in: the "new" badge and tag, the plans note, links in the account block.
  ['on-primary-soft', 'primary-soft'], ['text', 'tonal'],
];

// Edges and marks that are not text, at 3:1 (WCAG 1.4.11): the switch's track and knob, the meter.
const NON_TEXT = [['outline', 'surface'], ['outline', 'surface-high'], ['primary', 'surface'], ['primary', 'tonal']];

for (const [name, palette] of Object.entries(palettes())) {
  test(`${name} palette: every text pair at 4.5:1 or more`, () => {
    for (const [fg, bg] of PAIRS) {
      assert.ok(palette[fg] && palette[bg], `${fg} / ${bg} defined`);
      const ratio = contrast(palette[fg], palette[bg]);
      assert.ok(ratio >= 4.5, `${name}: --fc-${fg} ${palette[fg]} on --fc-${bg} ${palette[bg]} is ${ratio.toFixed(2)}:1`);
    }
  });
}

for (const [name, palette] of Object.entries(palettes())) {
  test(`${name} palette: the switch and the meter at 3:1 or more`, () => {
    for (const [fg, bg] of NON_TEXT) {
      const ratio = contrast(palette[fg], palette[bg]);
      assert.ok(ratio >= 3, `${name}: --fc-${fg} on --fc-${bg} is ${ratio.toFixed(2)}:1`);
    }
  });
}

test('both underlines are visible marks on white and on black pages (3:1), the monitored one in another style too', () => {
  const css = fs.readFileSync(path.join(ROOT, 'src/page/highlight.css'), 'utf8');
  const rule = (name) => new RegExp(`::highlight\\(${name}\\)\\s*\\{([^}]*)\\}`).exec(css)[1];
  for (const name of ['ftm-company', 'ftm-monitored']) {
    const color = /text-decoration-color:\s*(#[0-9a-f]{6})/i.exec(rule(name))[1];
    assert.ok(contrast(color, '#ffffff') >= 3, `${name} on white ${contrast(color, '#ffffff').toFixed(2)}`);
    assert.ok(contrast(color, '#000000') >= 3, `${name} on black ${contrast(color, '#000000').toFixed(2)}`);
  }
  const style = (name) => /text-decoration-style:\s*(\w+)/.exec(rule(name))[1];
  assert.deepEqual([style('ftm-company'), style('ftm-monitored')], ['dotted', 'solid'], 'told apart without colour');
});
