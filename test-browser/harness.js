// The browser test bench: the dev API (tools/dev-server.js) on
// localhost:8787, an HTTPS server for the fixture pages, and Chrome for
// Testing with the unpacked "dev" build.
//
// The browser resolves the automatic sites (db.lv, www.vestnesis.lv,
// www.delfi.lv) and a neutral site (zinas.example) to the local fixture
// server, so the manifest's real match patterns are what decide where the
// page script runs. Every other host is unreachable: nothing leaves the
// machine except what the live-page check opens on purpose
// (`liveHosts`).

import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { chromePath } from '../tools/chrome-path.js';
import { build } from '../tools/build.js';
import { createDevServer } from '../tools/dev-server.js';
import { bigPage, dynamicPage } from './pages.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOCAL = path.join(ROOT, '.local');
export const API_PORT = 8787;
export const PAGE_PORT = 8443;
export const AUTO_ORIGIN = 'https://db.lv';
export const OTHER_ORIGIN = 'https://zinas.example';
// ibanka.seb.lv stands for a bank's site, where "Always run on this site" is never offered.
const MAPPED = ['db.lv', 'www.db.lv', 'www.vestnesis.lv', 'vestnesis.lv', 'www.delfi.lv', 'zinas.example', 'ibanka.seb.lv'];

function certificate() {
  const dir = path.join(LOCAL, 'certs');
  const key = path.join(dir, 'key.pem');
  const cert = path.join(dir, 'cert.pem');
  if (!fs.existsSync(cert)) {
    fs.mkdirSync(dir, { recursive: true });
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '365', '-subj', '/CN=ftm-extension-test'], { stdio: 'ignore' });
  }
  return { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };

function pageServer() {
  const generated = { '/test/big.html': (url) => bigPage(500000, url.searchParams.has('dense')), '/test/dynamic.html': (url) => dynamicPage(url.searchParams) };
  const server = https.createServer(certificate(), (req, res) => {
    const url = new URL(req.url, 'https://local');
    let file = null;
    let body = null;
    if (generated[url.pathname]) body = generated[url.pathname](url);
    else if (url.pathname.startsWith('/test/')) file = path.join(ROOT, 'test-browser/fixtures', path.basename(url.pathname));
    else if (url.pathname.startsWith('/saved/')) {
      // /saved/<set>/<file>: a page saved under .local/ (corpus, sites, fetched/<site>)
      const rel = decodeURIComponent(url.pathname.slice('/saved/'.length));
      const resolved = path.resolve(LOCAL, rel);
      if (resolved.startsWith(LOCAL + path.sep)) file = resolved;
    } else {
      // A saved page's stylesheet or font, kept by a live run of real-pages.js.
      const host = String(req.headers.host || '').split(':')[0];
      const assets = path.join(LOCAL, 'assets');
      const resolved = path.resolve(assets, host, '.' + url.pathname);
      if (resolved.startsWith(assets + path.sep)) file = resolved;
    }
    if (body !== null) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(body);
      return;
    }
    if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return server;
}

/**
 * @param {{headless?: boolean, liveHosts?: string[], buildFirst?: boolean, network?: boolean, build?: string, userDataDir?: string}} options
 *   `build`: the environment to build and load (dev by default; the dev API
 *   runs only for dev). `liveHosts`: hosts that go to the real network (the
 *   staging check lets through staging-api.ftm.lv only); everything else
 *   not mapped to the fixture server is unreachable. `network`: no mapping
 *   at all, the browser uses the network as usual (the live-page check).
 *   `userDataDir`: a browser profile kept from one bench to the next (a browser restart);
 *   the extension is then loaded with Chrome's own --load-extension switch,
 *   because an extension loaded through DevTools does not stay in a profile.
 */
export async function startBench(options = {}) {
  const live = options.liveHosts || [];
  const environment = options.build || 'dev';
  const built = options.buildFirst === false ? { dir: path.join(ROOT, 'dist', environment) } : build(environment, { zip: false });
  const dev = environment === 'dev' ? createDevServer({ data: LOCAL }) : null;
  if (dev) await dev.listen(API_PORT, 'localhost');
  const pages = pageServer();
  await new Promise((resolve) => pages.listen(PAGE_PORT, '127.0.0.1', resolve));

  const rules = [
    ...MAPPED.filter((h) => !live.includes(h)).map((h) => `MAP ${h} 127.0.0.1:${PAGE_PORT}`),
    'MAP * ~NOTFOUND',
    'EXCLUDE localhost',
    'EXCLUDE 127.0.0.1',
    ...live.map((h) => `EXCLUDE ${h}`),
  ];
  const browser = await puppeteer.launch({
    executablePath: chromePath(),
    headless: options.headless ?? true,
    pipe: true,
    ...(options.userDataDir ? { userDataDir: options.userDataDir, ignoreDefaultArgs: ['--disable-extensions'] } : { enableExtensions: [built.dir] }),
    acceptInsecureCerts: !options.network,
    defaultViewport: null,
    args: [
      ...(options.network ? [] : [`--host-resolver-rules=${rules.join(', ')}`, '--ignore-certificate-errors']),
      '--no-first-run',
      '--no-default-browser-check',
      '--lang=lv',
      '--window-size=1280,900',
      ...(options.userDataDir ? [`--load-extension=${built.dir}`, `--disable-extensions-except=${built.dir}`] : []),
    ],
  });
  let extension = null;
  for (let i = 0; i < 50 && !extension; i++) {
    extension = [...(await browser.extensions()).values()].find((e) => e.name.startsWith('FTM'));
    if (!extension) await new Promise((r) => setTimeout(r, 100));
  }
  if (!extension) throw new Error('the dev build did not load');
  const workerTarget = await browser.waitForTarget((t) => t.type() === 'service_worker' && t.url().startsWith(`chrome-extension://${extension.id}/`), { timeout: 15000 });
  const bench = {
    browser,
    dev,
    pages,
    extension,
    id: extension.id,
    workerTarget,
    async worker() {
      const target = await browser.waitForTarget((t) => t.type() === 'service_worker' && t.url().startsWith(`chrome-extension://${extension.id}/`), { timeout: 15000 });
      return target.worker();
    },
    environment,
    async control(pathname, body) {
      if (!dev) throw new Error(`no dev API with the ${environment} build`);
      const res = await fetch(`http://localhost:${API_PORT}${pathname}`, { method: body === undefined ? 'GET' : 'POST', body: body === undefined ? undefined : JSON.stringify(body) });
      return res.json();
    },
    async close() {
      await browser.close().catch(() => {});
      if (dev) await dev.close();
      await new Promise((resolve) => pages.close(() => resolve()));
    },
  };
  return bench;
}

/** Open a page and return it with its tab id (from the extension's side). */
export async function openPage(bench, url, { width = 1280, height = 900, scheme = 'light' } = {}) {
  const page = await bench.browser.newPage();
  await page.setViewport({ width, height });
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: scheme }]);
  await page.goto(url, { waitUntil: 'load' });
  await page.bringToFront();
  const tabId = await tabIdOf(bench, page);
  return { page, tabId };
}

/** The tab id of a page: the active tab of the last focused window, asked of the service worker. */
export async function tabIdOf(bench, page) {
  await page.bringToFront();
  const worker = await bench.worker();
  return worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    return tab ? tab.id : null;
  });
}

/** The page script's state for a tab, or null. */
export async function pageState(bench, tabId) {
  const worker = await bench.worker();
  return worker.evaluate(async (id) => {
    try {
      return await chrome.tabs.sendMessage(id, { type: 'getState' });
    } catch {
      return null;
    }
  }, tabId);
}

/** Wait until the page script has finished a scan (status done or error) with at least `version` scans. */
export async function waitForScan(bench, tabId, { version = 1, timeout = 15000 } = {}) {
  const end = Date.now() + timeout;
  let state = null;
  while (Date.now() < end) {
    state = await pageState(bench, tabId);
    if (state && (state.status === 'done' || state.status === 'error') && state.version >= version) return state;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`no finished scan in tab ${tabId}: ${JSON.stringify(state)}`);
}

/** The texts of the underlined ranges, read from the page's highlight registry. */
export function underlinedTexts(page) {
  return page.evaluate(() => {
    const h = CSS.highlights.get('ftm-company');
    return h ? [...h].map((r) => r.toString()) : [];
  });
}

/** The viewport point at the middle of the first underline whose text is `text` (plain or monitored). */
export function underlinePoint(page, text) {
  return page.evaluate((wanted) => {
    for (const range of [...(CSS.highlights.get('ftm-company') || []), ...(CSS.highlights.get('ftm-monitored') || [])]) {
      if (range.toString() !== wanted) continue;
      const rect = range.getClientRects()[0];
      return { x: rect.left + Math.min(rect.width / 2, 30), y: rect.top + rect.height / 2 };
    }
    return null;
  }, text);
}

/** The card's text and markup, read through the closed shadow root with DevTools' DOM access. */
export async function cardContent(page) {
  const client = await page.createCDPSession();
  try {
    const { root } = await client.send('DOM.getDocument', { depth: -1, pierce: true });
    const host = find(root, (n) => n.nodeName === 'FTM-CARD');
    if (!host || !host.shadowRoots || !host.shadowRoots.length) return null;
    const shadow = host.shadowRoots[0];
    const { object } = await client.send('DOM.resolveNode', { nodeId: shadow.nodeId });
    const { result } = await client.send('Runtime.callFunctionOn', {
      objectId: object.objectId,
      functionDeclaration: `function () {
        const pop = this.querySelector('.pop');
        const box = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; };
        return {
          text: pop.innerText,
          html: pop.innerHTML,
          mode: this.mode,
          links: [...this.querySelectorAll('a')].map((a) => ({ text: a.textContent, href: a.href, rel: a.rel, target: a.target })),
          rects: { host: box(this.host), pop: box(pop), title: box(pop.querySelector('.fc-title')), mark: box(pop.querySelector('.fc-mark')), code: box(pop.querySelector('.fc-code')), status: box(pop.querySelector('.fc-status')) },
          overflowX: pop.scrollWidth - pop.clientWidth,
          viewport: { width: innerWidth, height: innerHeight },
        };
      }`,
      returnByValue: true,
    });
    return { ...result.value, parent: host.parentId === root.children.find((c) => c.nodeName === 'HTML')?.nodeId ? 'html' : 'other' };
  } finally {
    await client.detach();
  }
}

function find(node, test) {
  if (test(node)) return node;
  for (const child of [...(node.children || []), ...(node.shadowRoots || [])]) {
    const hit = find(child, test);
    if (hit) return hit;
  }
  return null;
}

/** Open the side panel's page in a tab of its own, bound to `tabId`. */
export async function openPanel(bench, tabId, { width = 380, height = 900, scheme = 'light' } = {}) {
  const page = await bench.browser.newPage();
  await page.setViewport({ width, height });
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: scheme }]);
  await page.goto(`chrome-extension://${bench.id}/panel/panel.html?tab=${tabId}`, { waitUntil: 'load' });
  return page;
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
