// Browser tests: Chrome for Testing with the unpacked "dev" build, the dev
// API and the fixture pages (test-browser/harness.js).
//
//   npm run test:browser
//
// The automatic sites (db.lv, vestnesis.lv, delfi.lv/bizness) are mapped to
// the local fixture server, so the manifest's own match patterns decide
// where the page script runs. "zinas.example" stands for any other site.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startBench, openPage, openPanel, pageState, waitForScan, underlinedTexts, underlinePoint, cardContent, tabIdOf, sleep, AUTO_ORIGIN, OTHER_ORIGIN } from './harness.js';

const UNLIMITED = { limits: { resolvePerMinute: 0, cardPerMinute: 0, resolvePerDay: 0, cardPerDay: 0 } };

let bench;
before(async () => {
  bench = await startBench();
});
after(async () => {
  await bench.close();
});

/** Back to a clean state: no cached answers, no back-off, no faults, default settings, an empty request log. */
async function fresh(settings = { lang: 'en' }) {
  const worker = await bench.worker();
  await worker.evaluate(async (s) => {
    await chrome.storage.session.clear();
    await chrome.storage.local.set({ settings: s });
  }, settings);
  await bench.control('/__dev/reset', {});
  await bench.control('/__dev/config', UNLIMITED);
  await sleep(100);
}

const requests = () => bench.control('/__dev/requests');
const resolveRequests = async () => (await requests()).filter((r) => r.path.endsWith('/resolve'));

async function hoverCard(page, text) {
  // Pointer handling runs on animation frames, which a hidden tab does not get.
  await page.bringToFront();
  const point = await underlinePoint(page, text);
  assert.ok(point, `an underline "${text}"`);
  await page.mouse.move(point.x + 30, point.y + 80);
  await page.mouse.move(point.x, point.y, { steps: 4 });
  for (let i = 0; i < 80; i++) {
    await sleep(100);
    const card = await cardContent(page);
    if (card && !/Loading|Ielādē/.test(card.text)) return card;
  }
  return cardContent(page);
}

// Checks that wait for something to happen poll for it with a generous
// timeout instead of sleeping a fixed time: a busy machine makes things
// happen later, not wrongly.
async function waitFor(check, { timeout = 8000, interval = 100, what = 'the expected state' } = {}) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(interval);
  }
}

async function moveAway(page) {
  await page.bringToFront();
  await page.mouse.move(2, 2);
  await waitFor(async () => (await cardContent(page)) === null, { what: 'the card to close' });
}

const ARTICLE_UNDERLINED = [
  'AS "Latvenergo"',
  '40003032949',
  'SIA „Rimi Latvia”',
  '"MAXIMA Latvija" SIA',
  '"Swedbank" AS',
  'AS „Citadele banka”',
  'SIA "BITE Latvija"',
  '"Dienas bizness" SIA',
  '50003118721',
];

describe('on an automatic site', () => {
  test('underlines exactly the numbers found and the quoted names answered exact', async () => {
    await fresh();
    const { page, tabId } = await openPage(bench, `${AUTO_ORIGIN}/test/article.html`);
    const state = await waitForScan(bench, tabId);
    assert.deepEqual(await underlinedTexts(page), ARTICLE_UNDERLINED);
    // One underline spans three nodes: "SIA " + <b>„Rimi Latvia”</b>.
    const spans = await page.evaluate(() => {
      const range = [...CSS.highlights.get('ftm-company')].find((r) => r.toString() === 'SIA „Rimi Latvia”');
      return [range.startContainer.data, range.endContainer.parentNode.localName];
    });
    assert.deepEqual(spans, ['Mazumtirdzniecības ķēdi uztur SIA ', 'b']);
    // Not found: hidden, display: none, script, textarea, contenteditable, across a block, across <br>.
    const all = JSON.stringify(state.groups);
    for (const name of ['Tele2', 'Latvijas Gāze', 'Elko', 'Olainfarm', 'Ventspils', 'Balzams']) assert.ok(!all.includes(name), name);
    await page.close();
  });

  test('the panel lists every company in its group, in page order', async () => {
    await fresh();
    const { page, tabId } = await openPage(bench, `${AUTO_ORIGIN}/test/article.html`);
    await waitForScan(bench, tabId);
    const panel = await openPanel(bench, tabId);
    await panel.waitForSelector('.group');
    const groups = await panel.evaluate(() =>
      [...document.querySelectorAll('.group')].map((g) => ({
        title: g.querySelector('.group-title').textContent,
        rows: [...g.querySelectorAll('.row-name')].map((r) => r.textContent),
      })),
    );
    assert.deepEqual(groups, [
      { title: 'Recognised on the page (7)', rows: ['AS "Latvenergo"', 'SIA "RIMI LATVIA"', '"MAXIMA Latvija" SIA', '"Swedbank" AS', 'AS "Citadele banka"', 'SIA "BITE Latvija"', 'Izdevniecība "Dienas bizness", SIA'] },
      { title: 'Also mentioned (1)', rows: ['SIA Lux Express Latvia'] },
      { title: 'Removed from the register (1)', rows: ['SIA "IMPEROS"'] },
      { title: 'Several with this name (1)', rows: ['ZS “Ozoli”'] },
    ]);
    const removedMeta = await panel.$eval('.group:nth-of-type(3) .row-meta', (e) => e.textContent.replace(/ /g, ' '));
    assert.match(removedMeta, /^40003989325 · Removed from the register on \d{1,2} \w{3,4} \d{4}$/);
    const search = await panel.$eval('.row--plain a', (a) => a.href);
    assert.equal(search, 'https://ftm.lv/en/registry?q=%22Ozoli%22&utm_source=extension');
    await panel.close();
    await page.close();
  });

  test('a row opens the same card, by keyboard too', async () => {
    await fresh();
    const { page, tabId } = await openPage(bench, `${AUTO_ORIGIN}/test/article.html`);
    await waitForScan(bench, tabId);
    const panel = await openPanel(bench, tabId);
    await panel.waitForSelector('.row-button');
    await panel.focus('#q');
    await panel.keyboard.press('Tab'); // search button
    await panel.keyboard.press('Tab'); // first row
    const focused = await panel.evaluate(() => document.activeElement.className);
    assert.equal(focused, 'row-button');
    await panel.keyboard.press('Enter');
    await panel.waitForFunction(() => document.querySelector('.row-button[aria-expanded="true"] + .row-card .fc-section'), { polling: 100 });
    const card = await panel.$eval('.row-button[aria-expanded="true"] + .row-card', (e) => e.innerText);
    for (const s of ['Stock Company', 'Annual report 2025', '€949.8m', 'Open in FTM', 'Monitor', 'Show on the page']) assert.ok(card.includes(s), s);
    // Visible focus: the focused row has an outline.
    const outline = await panel.evaluate(() => getComputedStyle(document.activeElement).outlineStyle);
    assert.equal(outline, 'solid');
    await panel.keyboard.press('Enter');
    assert.equal(await panel.$eval('.row-button', (b) => b.getAttribute('aria-expanded')), 'false');
    await panel.close();
    await page.close();
  });

  test('the badge counts the companies; a navigation clears it', async () => {
    await fresh();
    const { page, tabId } = await openPage(bench, `${AUTO_ORIGIN}/test/article.html`);
    await waitForScan(bench, tabId);
    const worker = await bench.worker();
    assert.equal(await worker.evaluate((id) => chrome.action.getBadgeText({ tabId: id }), tabId), '9');
    assert.equal(await worker.evaluate((id) => chrome.action.getTitle({ tabId: id }), tabId), 'FTM: 9 companies on this page');
    await page.goto(`${OTHER_ORIGIN}/test/empty.html`);
    await waitFor(async () => (await worker.evaluate((id) => chrome.action.getBadgeText({ tabId: id }), tabId)) === '', { what: 'the badge to clear' });
    await page.close();
  });

  test('switched off for db.lv: nothing runs until the icon is clicked', async () => {
    await fresh({ lang: 'en', auto: { 'db.lv': false } });
    const { page, tabId } = await openPage(bench, `${AUTO_ORIGIN}/test/article.html`);
    const idle = await waitFor(() => pageState(bench, tabId), { what: 'the page script' });
    await sleep(500);
    assert.equal(idle.status, 'idle');
    assert.equal((await pageState(bench, tabId)).status, 'idle');
    assert.deepEqual(await underlinedTexts(page), []);
    assert.equal((await resolveRequests()).length, 0);
    await bench.extension.triggerAction(page);
    await waitForScan(bench, tabId);
    assert.equal((await underlinedTexts(page)).length, 9);
    await page.close();
  });

  test('top frame only: a company inside an iframe is not read', async () => {
    await fresh();
    const { page, tabId } = await openPage(bench, `${AUTO_ORIGIN}/test/framed.html`);
    const state = await waitForScan(bench, tabId);
    assert.deepEqual(await underlinedTexts(page), ['AS "Latvenergo"']);
    assert.equal(state.count, 1);
    await page.close();
  });
});

describe('the card on the page', () => {
  test('one host under <html> with a closed shadow root, only while shown; the page DOM is not changed', async () => {
    await fresh();
    // On a site without automatic mode, so the page can be recorded before the extension does anything.
    const page = await bench.browser.newPage();
    await page.setViewport({ width: 1280, height: 900 });
    await page.evaluateOnNewDocument(() => {
      window.__mutations = [];
      new MutationObserver((records) => {
        for (const r of records) window.__mutations.push({ type: r.type, target: r.target.nodeName, added: [...r.addedNodes].map((n) => n.nodeName), removed: [...r.removedNodes].map((n) => n.nodeName), attribute: r.attributeName });
      }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
    });
    await page.goto(`${OTHER_ORIGIN}/test/article.html`, { waitUntil: 'load' });
    const before = await page.evaluate(() => {
      window.__mutations = [];
      return document.body.outerHTML;
    });
    const tabId = await tabIdOf(bench, page);
    await bench.extension.triggerAction(page);
    await waitForScan(bench, tabId);
    const card = await hoverCard(page, 'AS "Latvenergo"');
    assert.equal(card.mode, 'closed');
    assert.equal(card.parent, 'html');
    await page.keyboard.press('Escape');
    await waitFor(async () => (await cardContent(page)) === null, { what: 'Escape to close the card and remove its element' });
    assert.equal(await page.evaluate(() => document.body.outerHTML), before, 'the page’s own DOM is unchanged');
    // The card's own element changes its position (style) while shown; nothing else changes.
    const mutations = (await page.evaluate(() => window.__mutations)).filter((m) => !(m.type === 'attributes' && m.target === 'FTM-CARD' && m.attribute === 'style'));
    assert.deepEqual(mutations, [
      { type: 'childList', target: 'HTML', added: ['FTM-CARD'], removed: [], attribute: null },
      { type: 'childList', target: 'HTML', added: [], removed: ['FTM-CARD'], attribute: null },
    ]);
    await page.close();
  });

  test('every card case shows what it must', async () => {
    await fresh();
    const { page, tabId } = await openPage(bench, `${AUTO_ORIGIN}/test/cards.html`, { width: 1000, height: 800 });
    await waitForScan(bench, tabId);
    const show = async (id, text) => {
      await moveAway(page);
      await page.evaluate((s) => document.getElementById(s).scrollIntoView({ block: 'start' }), id);
      await sleep(150);
      const card = await hoverCard(page, text);
      return card.text.replace(/[  ]/g, ' ');
    };
    const full = await show('full', 'AS "Latvenergo"');
    const fullLinks = (await cardContent(page)).links.map((l) => l.href);
    assert.deepEqual(fullLinks, ['https://ftm.lv/en/registry/40003032949?utm_source=extension', 'https://ftm.lv/en/registry/40003032949?monitor=1&utm_source=extension']);
    assert.ok(full.includes('35.11 Production of electricity from non-renewable sources'), 'the English industry name');
    for (const s of ['AS "Latvenergo"', 'Stock Company', 'Registered on 8 Oct 1991', 'Pulkveža Brieža iela 12', '35.11', 'Annual report 2025', '€949.8m', '€190.2m', '€4.19bn', '€2.66bn', '1,389', '20.0%', '7.2%', '63.5%', '2.65', 'Taxes paid 2025', '€86.1m', 'Open in FTM', 'Monitor']) assert.ok(full.includes(s), `full: ${s}`);
    const loss = await show('loss', 'SIA "Lux Express Latvia"');
    assert.match(loss, /Net profit\n−€\d/);
    const quality = await show('quality', 'AS "Citadele banka"');
    assert.ok(quality.includes('probably filed in the wrong rounding unit'));
    assert.ok(!/Net turnover|Total assets/.test(quality), 'no amounts under the quality warning');
    assert.ok(/Employees\n[\d,]+/.test(quality) && quality.includes('Current ratio'));
    const partial = await show('partial', '"Swedbank" AS');
    assert.ok(partial.includes('Annual report 2024') && !partial.includes('Total assets') && !partial.includes('Equity ratio'));
    const taxes = await show('taxes', '"MAXIMA Latvija" SIA');
    assert.ok(!taxes.includes('Annual report') && taxes.includes('Taxes paid 2025') && taxes.includes('Employees (VID)'));
    const none = await show('none', 'SIA "BITE Latvija"');
    assert.ok(!none.includes('Annual report') && !none.includes('Taxes paid') && !none.includes('Industry'));
    const small = await show('small', '"Dienas bizness" SIA');
    assert.match(small, /Net turnover\n€\d{1,3},\d{3}\n/);
    const removed = await show('removed', '40003989325');
    assert.match(removed, /Removed from the register on \d{1,2} \w{3,4} \d{4}/);
    assert.ok(!removed.includes('Monitor'), 'no "Monitor" for a removed company');
    await page.close();
  });

  test('the card closes on scroll and when the pointer leaves; it does not cover the underlined line', async () => {
    await fresh();
    const { page, tabId } = await openPage(bench, `${AUTO_ORIGIN}/test/article.html`, { width: 1280, height: 800 });
    await waitForScan(bench, tabId);
    await hoverCard(page, 'AS "Latvenergo"');
    const overlap = await page.evaluate(() => {
      const range = [...CSS.highlights.get('ftm-company')].find((r) => r.toString() === 'AS "Latvenergo"');
      const line = range.getClientRects()[0];
      const host = document.querySelector('ftm-card').getBoundingClientRect();
      return host.top < line.bottom && host.bottom > line.top && host.left < line.right && host.right > line.left;
    });
    assert.equal(overlap, false);
    await page.mouse.wheel({ deltaY: 120 });
    await waitFor(async () => (await cardContent(page)) === null, { what: 'scrolling to close the card' });
    await page.evaluate(() => window.scrollTo(0, 0));
    await hoverCard(page, 'AS "Latvenergo"');
    await moveAway(page); // waits for the card to close
    await page.close();
  });
});

describe('what is read: the content in automatic mode, everything after a click', () => {
  const CONTENT = ['AS "Latvenergo"', '"MAXIMA Latvija" SIA', 'SIA "Lux Express Latvia"'];
  const WHOLE = ['SIA "Rimi Latvia"', '"Swedbank" AS', 'AS „Citadele banka”', 'SIA "BITE Latvija"', 'AS "Latvenergo"', '"MAXIMA Latvija" SIA', 'SIA "Lux Express Latvia"', '"Dienas bizness" SIA', '40003989325'];

  test('automatic: the main landmark only, without its navigation; the icon click then reads the whole page', async () => {
    await fresh();
    const { page, tabId } = await openPage(bench, `${AUTO_ORIGIN}/test/landmarks.html`);
    const auto = await waitForScan(bench, tabId);
    assert.equal(auto.scope, 'main');
    assert.deepEqual(await underlinedTexts(page), CONTENT);
    const panel = await openPanel(bench, tabId);
    await panel.waitForSelector('.summary-note');
    assert.match(await panel.$eval('.summary-note', (e) => e.textContent), /reads the page’s content, not its header, menus and footer/);
    await panel.close();
    await bench.extension.triggerAction(page);
    const whole = await waitForScan(bench, tabId, { version: 2 });
    assert.equal(whole.scope, 'whole');
    assert.deepEqual(await underlinedTexts(page), WHOLE);
    // Named only in the header, the navigation (one inside main) and the footer: the website's own, not counted.
    assert.deepEqual(whole.groups.site.map((g) => g.company.name), ['SIA "RIMI LATVIA"', '"Swedbank" AS', 'Akciju sabiedrība "Citadele banka"', 'Izdevniecība "Dienas bizness" , SIA', 'Sabiedrība ar ierobežotu atbildību "IMPEROS"']);
    assert.deepEqual(whole.groups.page.map((g) => g.company.name), ['SIA "BITE Latvija"', 'Akciju sabiedrība "Latvenergo"', '"MAXIMA Latvija" SIA', 'SIA Lux Express Latvia']);
    assert.equal(whole.count, 4, 'the section beside main and the article, its own header and footer included');
    await page.close();
  });

  test('on any other site the click reads everything at once', async () => {
    await fresh();
    const { page, tabId } = await openPage(bench, `${OTHER_ORIGIN}/test/landmarks.html`);
    await bench.extension.triggerAction(page);
    const state = await waitForScan(bench, tabId);
    assert.equal(state.scope, 'whole');
    assert.deepEqual(await underlinedTexts(page), WHOLE);
    await page.close();
  });
});

describe('after a click: companies named only in the site’s header, menus or footer', () => {
  test('a tv3.lv-shaped page: the publisher in a role="contentinfo" footer is "This website", not one of the page’s companies', async () => {
    await fresh();
    const { page, tabId } = await openPage(bench, `${OTHER_ORIGIN}/test/footer.html`);
    await bench.extension.triggerAction(page);
    const state = await waitForScan(bench, tabId);
    assert.equal(state.count, 0);
    assert.deepEqual(['page', 'mentioned', 'removed', 'ambiguous'].map((g) => state.groups[g].length), [0, 0, 0, 0]);
    assert.deepEqual(state.groups.site.map((g) => [g.regcode, g.kind]), [['40103065880', 'mentioned']]);
    const worker = await bench.worker();
    assert.equal(await worker.evaluate((id) => chrome.action.getBadgeText({ tabId: id }), tabId), '', 'no badge');
    const panel = await openPanel(bench, tabId);
    await panel.waitForSelector('#group-site');
    const text = await panel.$eval('#list', (e) => e.innerText);
    assert.match(text, /^No companies found in this page’s content\n/);
    assert.match(text, /THIS WEBSITE \(1\)\n+Named only in the site’s header, menus or footer, not in the page’s content\.\n+SIA All Media Latvia\n40103065880$/);
    assert.ok(!/mentioned 2 times/.test(text), 'the footer’s mentions are not counted');
    assert.equal(await panel.$$eval('.summary', (e) => e.length), 0, 'no count line');
    // The row opens the same card.
    await panel.click('#group-site ~ .rows .row-button');
    await panel.waitForFunction(() => document.querySelector('#group-site ~ .rows .row-card .fc-actions'), { polling: 100 });
    await panel.close();
    await page.close();
  });

  test('a company in the content and in the footer is listed once, as content, its mentions the content’s; the footer keeps its underlines', async () => {
    await fresh();
    const { page, tabId } = await openPage(bench, `${OTHER_ORIGIN}/test/footer-mixed.html`);
    await bench.extension.triggerAction(page);
    const state = await waitForScan(bench, tabId);
    assert.deepEqual(state.groups.page.map((g) => [g.regcode, g.mentions]), [['40003032949', 1]]);
    assert.deepEqual(state.groups.site.map((g) => [g.regcode, g.kind]), [['40003520643', 'page'], ['40103065880', 'mentioned']]);
    assert.equal(state.count, 1);
    assert.deepEqual(await underlinedTexts(page), ['AS "Latvenergo"', 'AS "Latvenergo"', '40003520643']);
    const worker = await bench.worker();
    assert.equal(await worker.evaluate((id) => chrome.action.getBadgeText({ tabId: id }), tabId), '1');
    const panel = await openPanel(bench, tabId);
    await panel.waitForSelector('#group-site');
    assert.deepEqual(await panel.$$eval('.group-title', (e) => e.map((x) => x.textContent)), ['Recognised on the page (1)', 'This website (2)']);
    assert.equal(await panel.$eval('.summary', (e) => e.textContent), '1 company found on this page');
    // Hovering the footer's underline opens the card there too.
    const card = await hoverCard(page, '40003520643');
    assert.ok(card.text.includes('MAXIMA'));
    await panel.close();
    await page.close();
  });

  test('automatic mode does not read the frame at all: no site group', async () => {
    await fresh();
    const { page, tabId } = await openPage(bench, `${AUTO_ORIGIN}/test/footer-mixed.html`);
    const state = await waitForScan(bench, tabId);
    assert.deepEqual(state.groups.site, []);
    assert.deepEqual(state.groups.page.map((g) => g.regcode), ['40003032949']);
    assert.deepEqual(await underlinedTexts(page), ['AS "Latvenergo"']);
    await page.close();
  });
});

describe('right-click "Search in FTM" (the handler, dispatched from the service worker)', () => {
  async function dispatch(tabId, selectionText) {
    const worker = await bench.worker();
    await worker.evaluate(async (id, text) => {
      const tab = await chrome.tabs.get(id);
      chrome.contextMenus.onClicked.dispatch({ menuItemId: 'ftm-search', selectionText: text, editable: false }, tab);
    }, tabId, selectionText);
  }
  const opened = (prefix) => bench.browser.waitForTarget((t) => t.url().startsWith(prefix), { timeout: 5000 }).then((t) => t.url());
  async function closeFtmTabs() {
    for (const p of await bench.browser.pages()) if (p.url().startsWith('https://ftm.lv/')) await p.close();
  }

  test('with the side panel open: a number and a form with a name show in the panel; other text opens the FTM search', async () => {
    await fresh();
    const { page, tabId } = await openPage(bench, `${OTHER_ORIGIN}/test/empty.html`);
    await bench.extension.triggerAction(page);
    const side = await (await bench.browser.waitForTarget((t) => t.url().endsWith('/panel/panel.html'), { timeout: 5000 })).asPage();
    await side.waitForSelector('#title');
    const tabsBefore = (await bench.browser.pages()).length;

    await dispatch(tabId, '40003032949');
    await side.waitForFunction(() => document.querySelector('#lookup .fc-title')?.textContent === 'AS "Latvenergo"', { timeout: 5000, polling: 100 });
    await dispatch(tabId, 'SIA „Rimi Latvia”');
    await side.waitForFunction(() => document.querySelector('#lookup .fc-title')?.textContent === 'SIA "RIMI LATVIA"', { timeout: 5000, polling: 100 });
    assert.equal((await bench.browser.pages()).length, tabsBefore, 'no tab opened for answers shown in the panel');

    const search = opened('https://ftm.lv/en/registry?q=');
    await dispatch(tabId, 'Jānis Bērziņš');
    assert.equal(await search, 'https://ftm.lv/en/registry?q=J%C4%81nis+B%C4%93rzi%C5%86%C5%A1&utm_source=extension');
    const sent = (await resolveRequests()).map((r) => r.body);
    assert.deepEqual(sent, [{ codes: ['40003032949'], names: [] }, { codes: [], names: [{ form: 'SIA', name: 'Rimi Latvia' }] }], 'a person’s name never goes to the API');
    await closeFtmTabs();
    await page.close();
  });

  test('when no side panel can be opened: the answer opens on ftm.lv in a new tab', async () => {
    await fresh();
    // A new window has no side panel, and a dispatched event is no user gesture, so the panel cannot open.
    const worker = await bench.worker();
    const tabId = await worker.evaluate(async (url) => (await chrome.windows.create({ url })).tabs[0].id, `${OTHER_ORIGIN}/test/empty.html`);
    await sleep(500);
    const company = opened('https://ftm.lv/en/registry/40003032949');
    await dispatch(tabId, 'LV 4000 303 2949');
    assert.equal(await company, 'https://ftm.lv/en/registry/40003032949?utm_source=extension');
    const several = opened('https://ftm.lv/en/registry?q=%22Ozoli%22');
    await dispatch(tabId, 'ZS "Ozoli"');
    assert.equal(await several, 'https://ftm.lv/en/registry?q=%22Ozoli%22&utm_source=extension');
    const none = opened('https://ftm.lv/en/registry?q=SIA+%22Nekas');
    await dispatch(tabId, 'SIA "Nekas Tāds Nav"');
    assert.match(await none, /^https:\/\/ftm\.lv\/en\/registry\?q=SIA\+%22Nekas\+T%C4%81ds\+Nav%22&utm_source=extension$/);
    await worker.evaluate((id) => chrome.tabs.get(id).then((t) => chrome.windows.remove(t.windowId)), tabId);
    await closeFtmTabs();
  });
});

describe('the card in tight places', () => {
  const inside = (r, v) => r.left >= 0 && r.top >= 0 && r.right <= v.width + 0.5 && r.bottom <= v.height + 0.5;

  test('a 109-character name and a long address keep the number and the FTM mark inside the header', async () => {
    await fresh();
    const { page, tabId } = await openPage(bench, `${AUTO_ORIGIN}/test/cards.html`, { width: 1000, height: 800 });
    await waitForScan(bench, tabId);
    await page.evaluate(() => document.getElementById('long').scrollIntoView({ block: 'start' }));
    await sleep(150);
    const card = await hoverCard(page, 'SIA "LATVIJAS INŽENIERU ASOCIĀCIJA INŽENIERPĒTNIECISKAIS UN TEHNISKAIS CENTRS"');
    const { pop, title, mark, code } = card.rects;
    assert.ok(card.text.includes('Ogres novada teritorija'));
    assert.ok(mark.right <= pop.right && mark.left >= pop.left, 'the mark stays in the card');
    assert.ok(title.right <= mark.left, 'the name wraps before the mark');
    assert.ok(code.right <= pop.right && code.left >= pop.left, 'the number stays in the card');
    assert.ok(card.overflowX <= 0, `no sideways scroll (${card.overflowX})`);
    await page.close();
  });

  test('a 360 px window: the card fits and does not cover the line', async () => {
    await fresh();
    const { page, tabId } = await openPage(bench, `${AUTO_ORIGIN}/test/article.html`, { width: 360, height: 740 });
    await waitForScan(bench, tabId);
    await page.evaluate(() => document.getElementById('p-latvenergo').scrollIntoView({ block: 'center' }));
    await sleep(150);
    const card = await hoverCard(page, 'AS "Latvenergo"');
    assert.ok(inside(card.rects.host, card.viewport), JSON.stringify(card.rects.host));
    assert.ok(card.rects.host.width <= 344);
    assert.ok(card.overflowX <= 0);
    const overlap = await page.evaluate((host) => {
      const range = [...CSS.highlights.get('ftm-company')].find((r) => r.toString() === 'AS "Latvenergo"');
      const line = range.getClientRects()[0];
      return host.top < line.bottom && host.bottom > line.top;
    }, card.rects.host);
    assert.equal(overlap, false, 'the card covers the line');
    await page.close();
  });

  test('at the right edge, at the bottom, in the corner: inside the window, never over the line', async () => {
    await fresh();
    const { page, tabId } = await openPage(bench, `${AUTO_ORIGIN}/test/edges.html`, { width: 1280, height: 800 });
    await waitForScan(bench, tabId);
    for (const text of ['AS "Latvenergo"', 'SIA "Lux Express Latvia"', '"Swedbank" AS']) {
      await moveAway(page);
      const card = await hoverCard(page, text);
      assert.ok(inside(card.rects.host, card.viewport), `${text}: ${JSON.stringify(card.rects.host)}`);
      const line = await page.evaluate((t) => {
        const r = [...CSS.highlights.get('ftm-company')].find((x) => x.toString() === t).getClientRects()[0];
        return { top: r.top, bottom: r.bottom };
      }, text);
      assert.ok(card.rects.host.bottom <= line.top || card.rects.host.top >= line.bottom, `${text}: the card covers its line`);
    }
    await page.close();
  });
});


describe('settings', () => {
  test('language: the panel, the card and the right-click menu follow the switch', async () => {
    await fresh({ lang: 'lv' });
    const { page, tabId } = await openPage(bench, `${AUTO_ORIGIN}/test/article.html`);
    await waitForScan(bench, tabId);
    const panel = await openPanel(bench, tabId);
    await panel.waitForSelector('#title');
    assert.equal(await panel.$eval('#title', (e) => e.textContent), 'Uzņēmumi šajā lapā');
    assert.equal(await panel.evaluate(() => document.documentElement.lang), 'lv');
    assert.ok((await hoverCard(page, 'AS "Latvenergo"')).text.includes('Atvērt FTM'));
    await moveAway(page);
    await panel.bringToFront();
    await panel.click('#settings > summary');
    await panel.click('input[name="lang"][value="en"]');
    await panel.waitForFunction(() => document.getElementById('title').textContent === 'Companies on this page', { polling: 100 });
    assert.equal(await panel.evaluate(() => document.documentElement.lang), 'en');
    // The page script picks up the language from storage; hover until its card is in English.
    const card = await waitFor(async () => {
      const shown = await hoverCard(page, 'AS "Latvenergo"');
      if (shown && shown.text.includes('Open in FTM')) return shown;
      await moveAway(page);
      return null;
    }, { what: 'the card in English' });
    assert.ok(card.text.includes('Open in FTM'));
    assert.ok(card.links[0].href.startsWith('https://ftm.lv/en/registry/40003032949'));
    await panel.close();
    await page.close();
  });

  test('underline off: no highlights, no card; the panel still lists everything; back on', async () => {
    await fresh();
    const { page, tabId } = await openPage(bench, `${AUTO_ORIGIN}/test/article.html`);
    await waitForScan(bench, tabId);
    const panel = await openPanel(bench, tabId);
    await panel.waitForSelector('#settings > summary');
    await panel.click('#settings > summary');
    const box = 'fieldset:nth-of-type(2) input[type="checkbox"]';
    await panel.click(box);
    await waitFor(async () => (await underlinedTexts(page)).length === 0, { what: 'the underlines to go' });
    await page.bringToFront();
    await page.mouse.move(600, 345);
    await sleep(700);
    assert.equal(await cardContent(page), null);
    assert.equal(await panel.$$eval('.row', (rows) => rows.length), 10);
    await panel.bringToFront();
    await panel.click(box);
    await waitFor(async () => (await underlinedTexts(page)).length === 9, { what: 'the underlines to come back' });
    await panel.close();
    await page.close();
  });
});

describe('the icon click and the panel', () => {
  test('on any other site the click scans that tab and opens the real side panel', async () => {
    await fresh();
    const { page, tabId } = await openPage(bench, `${OTHER_ORIGIN}/test/article.html`);
    await sleep(500);
    assert.equal(await pageState(bench, tabId), null, 'nothing runs before the click');
    assert.equal((await resolveRequests()).length, 0);
    await bench.extension.triggerAction(page);
    await waitForScan(bench, tabId);
    assert.deepEqual(await underlinedTexts(page), ARTICLE_UNDERLINED);
    const side = await bench.browser.waitForTarget((t) => t.url().endsWith('/panel/panel.html'), { timeout: 5000 });
    const sidePage = await side.asPage();
    await sidePage.waitForFunction(() => document.querySelectorAll('.row').length === 10, { timeout: 5000, polling: 100 });
    assert.equal(await sidePage.$eval('.summary', (e) => e.textContent), '9 companies found on this page');
    await page.close();
  });

  test('the search box: a number or a form with a name is shown in the panel; other text opens the FTM search', async () => {
    await fresh();
    const { tabId } = await openPage(bench, `${OTHER_ORIGIN}/test/empty.html`);
    const panel = await openPanel(bench, tabId);
    await panel.waitForSelector('#q');
    await panel.type('#q', 'sia rimi latvia');
    await panel.keyboard.press('Enter');
    await panel.waitForSelector('#lookup .fc-title');
    assert.equal(await panel.$eval('#lookup .fc-title', (e) => e.textContent), 'SIA "RIMI LATVIA"');
    const opened = new Promise((resolve) => bench.browser.once('targetcreated', (t) => resolve(t.url())));
    await panel.$eval('#q', (input) => {
      input.value = '';
    });
    await panel.type('#q', 'Jānis Bērziņš');
    await panel.keyboard.press('Enter');
    assert.equal(await opened, 'https://ftm.lv/en/registry?q=J%C4%81nis+B%C4%93rzi%C5%86%C5%A1&utm_source=extension');
    await panel.bringToFront();
    await panel.waitForFunction(() => document.querySelector('#lookup').innerText.includes('is open in the FTM search'), { polling: 100, timeout: 5000 });
    const names = (await resolveRequests()).map((r) => r.body);
    assert.deepEqual(names, [{ codes: [], names: [{ form: 'SIA', name: 'rimi latvia' }] }], 'the person’s name never went to the API');
    await panel.close();
  });

  test('the right-click menu item exists (the native menu itself cannot be clicked here)', async () => {
    const worker = await bench.worker();
    assert.equal(await worker.evaluate(() => chrome.contextMenus.update('ftm-search', {}).then(() => true, () => false)), true);
  });
});

describe('FTM unavailable or busy', () => {
  test('429: the panel says so, and no request is made again before Retry-After', async () => {
    await fresh();
    await bench.control('/__dev/fault', { endpoint: 'resolve', status: 429, code: 'rate_limited', retryAfter: 120 });
    const { page, tabId } = await openPage(bench, `${AUTO_ORIGIN}/test/article.html`);
    const state = await waitForScan(bench, tabId);
    assert.equal(state.status, 'error');
    assert.equal(state.error.kind, 'rate_limited');
    const panel = await openPanel(bench, tabId);
    await panel.waitForSelector('.state--error');
    assert.match(await panel.$eval('.state--error', (e) => e.innerText), /Too many requests\n+FTM has had too many requests from your network\. Try again in 2 minutes\./);
    assert.equal(await panel.$eval('.state--error button', (b) => b.disabled), true);
    // Another page within the wait: answered at once, nothing sent.
    const second = await openPage(bench, `${AUTO_ORIGIN}/test/cards.html`);
    const state2 = await waitForScan(bench, second.tabId);
    assert.equal(state2.error.kind, 'rate_limited');
    assert.equal((await resolveRequests()).length, 1);
    await panel.close();
    await second.page.close();
    await page.close();
  });

  test('503: FTM temporarily unavailable, with the wait', async () => {
    await fresh();
    await bench.control('/__dev/fault', { endpoint: 'resolve', status: 503, code: 'resolve_timeout', retryAfter: 10 });
    const { page, tabId } = await openPage(bench, `${AUTO_ORIGIN}/test/article.html`);
    const state = await waitForScan(bench, tabId);
    assert.equal(state.error.kind, 'unavailable');
    const panel = await openPanel(bench, tabId);
    await panel.waitForSelector('.state--error');
    assert.match(await panel.$eval('.state--error', (e) => e.innerText), /FTM is temporarily unavailable\n+Companies cannot be checked right now\. Try again in 10 seconds\./);
    await panel.close();
    await page.close();
  });

  test('503 name_lookup_unavailable: the next scan sends the numbers only', async () => {
    await fresh();
    await bench.control('/__dev/fault', { endpoint: 'resolve', status: 503, code: 'name_lookup_unavailable', retryAfter: 60 });
    const { page, tabId } = await openPage(bench, `${AUTO_ORIGIN}/test/article.html`);
    const first = await waitForScan(bench, tabId);
    assert.equal(first.error.kind, 'names_unavailable');
    const worker = await bench.worker();
    await worker.evaluate((id) => chrome.tabs.sendMessage(id, { type: 'scan' }), tabId);
    // The page was already scanned with an error: a click scans again.
    const second = await waitForScan(bench, tabId, { version: 2 });
    const sent = (await resolveRequests()).map((r) => r.body);
    assert.equal(sent.length, 2);
    assert.deepEqual(sent[1], { codes: ['40003032949', '50003118721'], names: [] });
    assert.deepEqual(await underlinedTexts(page), ['40003032949', '50003118721']);
    assert.equal(second.error.kind, 'names_unavailable');
    await page.close();
  });

  test('a card that fails says why and is asked again next time', async () => {
    await fresh();
    const { page, tabId } = await openPage(bench, `${AUTO_ORIGIN}/test/article.html`);
    await waitForScan(bench, tabId);
    await bench.control('/__dev/fault', { endpoint: 'card', status: 429, code: 'rate_limited', retryAfter: 1 });
    const failed = await hoverCard(page, 'AS "Latvenergo"');
    assert.ok(failed.text.includes('Too many requests'));
    assert.ok(failed.text.includes('Pulkveža Brieža iela 12'), 'what resolve said is still shown');
    await moveAway(page);
    await sleep(1200);
    const ok = await hoverCard(page, 'AS "Latvenergo"');
    assert.ok(ok.text.includes('Annual report 2025'));
    await page.close();
  });
});

describe('what leaves the browser', () => {
  test('only codes and names, a card number, and no cookie, referrer or page address', async () => {
    const log = await requests();
    assert.ok(log.length > 0);
    for (const r of log) {
      assert.ok(/^\/api\/v1\/com\/registry\/(resolve|records\/\d{9,11}\/card)$/.test(r.path), r.path);
      assert.equal(r.headers.cookie, undefined);
      assert.equal(r.headers.referer, undefined);
      assert.match(r.headers['x-ftm-client'], /^extension\/\d+\.\d+\.\d+ \(chrome\)$/);
      if (r.body) {
        assert.deepEqual(Object.keys(r.body).sort(), ['codes', 'names']);
        const text = JSON.stringify(r.body);
        assert.ok(!/https?:|zinas\.example|db\.lv|test\//.test(text), text);
      }
    }
  });
});

describe('performance and changing pages', () => {
  // One load of the page and its scan: the scan's own timings and the long
  // tasks that overlapped it (on the page's clock, which the page script shares).
  async function measureBigPage(query) {
    const page = await bench.browser.newPage();
    await page.setViewport({ width: 1280, height: 900 });
    await page.evaluateOnNewDocument(() => {
      window.__long = [];
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) window.__long.push({ start: e.startTime, duration: e.duration });
      }).observe({ type: 'longtask', buffered: true });
    });
    await page.goto(`${AUTO_ORIGIN}/test/big.html${query}`, { waitUntil: 'load', timeout: 60000 });
    const tabId = await tabIdOf(bench, page);
    const state = await waitForScan(bench, tabId, { timeout: 60000 });
    const perf = state.perf;
    // A dense page's own first rendering is a long task too; only those overlapping the scan count.
    const all = await page.evaluate(() => window.__long);
    const long = all.filter((e) => e.start + e.duration > perf.startedAt && e.start < perf.finishedAt);
    await page.close();
    return { state, perf, longest: Math.max(0, ...long.map((e) => e.duration)), all };
  }

  // What is asserted, and why it does not depend on how busy the machine is:
  //
  // - Reading the text: the walk must yield to the page. On every load, the
  //   typical slice (75th percentile) stays under four times the 8 ms budget,
  //   and the walk yielded at least once per 50 ms of reading on average. A
  //   walk that stopped yielding, or checked its clock too rarely, fails both
  //   (it would be one slice of the whole ~290 ms). The single longest slice
  //   is only reported: the operating system can pause the browser in the
  //   middle of any slice, so on a busy machine it measures the scheduler
  //   (with all 12 cores of the test machine busy, the longest slice ranged
  //   31-80 ms while the typical one stayed at 10 ms).
  // - Detecting is one task by design (15-45 ms in Node, about 40 ms here):
  //   its time and the longest task during the scan are checked on the best
  //   of up to three loads, against bounds about four times the normal
  //   figures. Load only adds time, so a busy moment fails one load, not
  //   three; a walk that does not yield (one ~290 ms task) or a detector run
  //   twice still fails. The detector's own speed is held more tightly by
  //   test/detect.perf.test.js.
  const BUDGET_MS = 8;
  const BEST_OF = { detect: 160, longTask: 200 };
  for (const [name, query] of [['paragraphs', ''], ['a dense DOM (every word in two elements)', '?dense']]) {
    test(`a 500,000-character page, ${name}: text and detection without a long block`, async () => {
      await fresh();
      const runs = [];
      for (let attempt = 1; attempt <= 3; attempt++) {
        const run = await measureBigPage(query);
        runs.push(run);
        const { perf, state } = run;
        console.log(`500k page, ${name}, load ${attempt}: ${JSON.stringify(perf)}; longest long task during the scan ${Math.round(run.longest)} ms; all long tasks: ${JSON.stringify(run.all.map((e) => [Math.round(e.start), Math.round(e.duration)]))}`);
        assert.ok(perf.chars >= 499000 && perf.chars <= 500000, String(perf.chars));
        assert.ok(state.count > 0);
        assert.ok(perf.textSlices >= Math.floor(perf.textMs / 50), `${perf.textSlices} slices for ${perf.textMs} ms of reading: the walk did not yield`);
        assert.ok(perf.sliceP75Ms < 4 * BUDGET_MS, `typical slice ${perf.sliceP75Ms} ms against a ${BUDGET_MS} ms budget`);
        if (perf.detectMs < BEST_OF.detect && run.longest < BEST_OF.longTask) break;
      }
      const best = runs[runs.length - 1];
      assert.ok(best.perf.detectMs < BEST_OF.detect, `detection on every load: ${runs.map((r) => r.perf.detectMs).join(', ')} ms`);
      assert.ok(best.longest < BEST_OF.longTask, `a task over ${BEST_OF.longTask} ms during the scan on every load: ${runs.map((r) => Math.round(r.longest)).join(', ')} ms`);
    });
  }

  test('a page that keeps adding content: scanned again one second after it stops, at most five times', async () => {
    await fresh();
    // Adds a paragraph every 300 ms for 4 s: one scan at load, one after the changes stop.
    const { page, tabId } = await openPage(bench, `${AUTO_ORIGIN}/test/dynamic.html?interval=300&duration=4000`);
    await page.waitForFunction(() => window.__done, { timeout: 10000, polling: 100 });
    const doneAt = Date.now();
    const state = await waitForScan(bench, tabId, { version: 2, timeout: 5000 });
    assert.ok(Date.now() - doneAt >= 700, 'not before the page settles');
    assert.equal(state.rescans, 1);
    const names = state.groups.page.map((g) => g.regcode);
    assert.ok(names.includes('40003053029') && names.includes('40003074764'), 'companies added later are found');
    await page.close();

    // Changes every 1.5 s forever: five rescans, then it stops watching.
    const forever = await openPage(bench, `${AUTO_ORIGIN}/test/dynamic.html?interval=1500&duration=0`);
    // Five rescans take about eight seconds here; a busy machine takes longer, never fewer.
    const fifth = await waitFor(async () => {
      const state = await pageState(bench, forever.tabId);
      return state && state.rescans === 5 && state.status !== 'scanning' ? state : null;
    }, { timeout: 45000, interval: 250, what: 'five rescans' });
    await sleep(3500);
    const later = await pageState(bench, forever.tabId);
    assert.equal(later.rescans, 5);
    assert.equal(later.version, fifth.version, 'no sixth rescan');
    assert.ok((await resolveRequests()).length <= 2 + 6, 'one request per scan at most');
    await forever.page.close();
  });
});
