#!/usr/bin/env node
// Draws the extension's icons from FTM's logo (src/icons/ftm.svg, the
// website's favicon) with the test browser: 16, 32 and 48 px fill the
// square, as toolbar and menu icons do; 128 px keeps the Chrome Web Store's
// 16 px transparent margin around 96 px of artwork.
//
//   node tools/make-icons.js

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { chromePath } from './chrome-path.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const svg = fs.readFileSync(path.join(ROOT, 'src/icons/ftm.svg'), 'utf8');
const dataUrl = 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64');

const browser = await puppeteer.launch({ executablePath: chromePath(), headless: true, args: ['--no-first-run'] });
try {
  const page = await browser.newPage();
  for (const [size, art] of [[16, 16], [32, 32], [48, 48], [128, 96]]) {
    await page.setViewport({ width: size, height: size, deviceScaleFactor: 1 });
    const margin = (size - art) / 2;
    await page.setContent(`<!doctype html><html><body style="margin:0;background:transparent"><img src="${dataUrl}" width="${art}" height="${art}" style="display:block;margin:${margin}px"></body></html>`);
    await page.waitForFunction(() => document.images[0].complete);
    const file = path.join(ROOT, `src/icons/icon-${size}.png`);
    await page.screenshot({ path: file, omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } });
    console.log(path.relative(ROOT, file));
  }
} finally {
  await browser.close();
}
