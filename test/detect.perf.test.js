// Speed and linear time. The budget for ordinary text is 50 ms for 500,000
// characters (docs/detection.md); set DETECT_PERF_BUDGET_MS to change it on a
// slower machine. Adversarial inputs must scale linearly: doubling the input
// may at most roughly double the time.
//
// Every bound is checked against the FASTEST of several runs. Other work on
// the machine (a build, a browser) can only add time to a run, never take it
// away, so the fastest run measures the code and not the machine: one busy
// moment cannot fail a test, while a real slowdown slows every run and still
// does. The median is printed beside it. For the linear-time check the two
// sizes are timed in turns, so a busy stretch falls on both alike.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { detect } from '../src/detect.js';
import { checkInvariants } from './helpers.js';

const BUDGET_MS = Number(process.env.DETECT_PERF_BUDGET_MS || 50);
const SIZE = 500000;

function median(values) {
  const s = [...values].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

/** Time `fn` `runs` times: `ms` the fastest run (what is asserted), `median` for the log. */
function timeIt(fn, runs = 5) {
  const times = [];
  let result;
  for (let i = 0; i < runs; i++) {
    const t = performance.now();
    result = fn();
    times.push(performance.now() - t);
  }
  return { ms: Math.min(...times), median: median(times), result };
}

/** Time two functions in turns, `runs` times each; the fastest run of each. */
function timePair(fa, fb, runs = 5) {
  const ta = [];
  const tb = [];
  let ra;
  let rb;
  for (let i = 0; i < runs; i++) {
    let t = performance.now();
    ra = fa();
    ta.push(performance.now() - t);
    t = performance.now();
    rb = fb();
    tb.push(performance.now() - t);
  }
  return [{ ms: Math.min(...ta), median: median(ta), result: ra }, { ms: Math.min(...tb), median: median(tb), result: rb }];
}

function fill(unit, size) {
  return unit.repeat(Math.ceil(size / unit.length)).slice(0, size);
}

// Hand-written ordinary Latvian business text (no real article), about one
// company mention per 600 characters, with numbers, dates, prices and quotes.
const PARAGRAPH =
  'Pagājušajā nedēļā valdība apsprieda nākamā gada budžetu, un ekonomisti brīdināja, ka izaugsme būs lēna. ' +
  'Mazumtirdzniecības tīkls SIA "Rimi Latvia" paziņoja par jaunu veikalu Ogrē, bet AS „Latvenergo” atgādināja, ka ' +
  'elektroenerģijas cenas biržā svārstās. Ziņojumā minēti 2026. gada 1. decembra dati, cena 12,50 EUR, tālrunis ' +
  '+371 67012345 un rekvizīti: reģ. Nr. 40003053029, konts LV80BANK0000435195001. Eksperti saka, ka "pieprasījums ' +
  'atgūsies" tikai pavasarī, un uzņēmēji gaida skaidrību. Luminor Bank AS pārstāvji komentārus nesniedza. ' +
  'Rīgā līst, un satiksme ir lēna; autobusi kavējas, bet tramvaji kursē pēc saraksta. ';

describe('speed on ordinary text', () => {
  test(`500,000 characters under ${BUDGET_MS} ms (fastest warm run)`, () => {
    const text = fill(PARAGRAPH, SIZE);
    const cold = performance.now();
    detect(text);
    const coldMs = performance.now() - cold;
    const { ms, median, result } = timeIt(() => detect(text), 7);
    console.log(`ordinary 500k: first call ${coldMs.toFixed(1)} ms, warm fastest ${ms.toFixed(1)} ms, median ${median.toFixed(1)} ms, ${result.candidates.length} candidates`);
    assert.ok(ms < BUDGET_MS, `took ${ms.toFixed(1)} ms`);
    assert.deepEqual(checkInvariants(text, result), []);
  });
  test('500,000 characters of text without any candidate', () => {
    const text = fill('Šodien Rīgā līst, un satiksme ir lēna. Autobusi kavējas, tramvaji kursē. ', SIZE);
    const { ms, result } = timeIt(() => detect(text));
    console.log(`plain 500k: ${ms.toFixed(1)} ms`);
    assert.equal(result.candidates.length, 0);
    assert.ok(ms < BUDGET_MS, `took ${ms.toFixed(1)} ms`);
  });
});

// Each case: a unit repeated to the size. All must finish quickly at 500,000
// characters and scale linearly from 250,000 to 500,000.
const ADVERSARIAL = {
  'straight quotes': '"',
  'typographic quotes': '„',
  'mixed quotes': '"„“”«»\'‘’‚',
  'two apostrophes': "''",
  'capital letters': 'A',
  digits: '4',
  'eleven-digit numbers': '40003032949 ',
  'numbers with LV': 'LV40003032949',
  'SIA and a space': 'SIA ',
  'SIA and a quote': 'SIA "',
  'SIA and quoted single letters': 'SIA "a"',
  'nested quotes': 'SIA "a "b "c',
  'AS repeated': 'AS ',
  'capitalised word, AS': 'Ab AS ',
  'capitalised words': 'Rimi Latvia ',
  'written-out form': 'sabiedrība ar ierobežotu atbildību ',
  'written-out form, broken': 'sabiedrība ar ierobežotu ',
  'akciju without sabiedrība': 'akciju ',
  'branch words': 'AS "a b" filiāle ',
  'white space': ' ',
  'separators': '  ',
  'soft hyphens': '­',
  'form, long white space': 'SIA' + ' '.repeat(39),
  'long capitalised word': 'SIA ' + 'A'.repeat(39) + ' ',
  'lower-case words after a form': 'SIA Ab cd ef ',
  'quote, form, quote': '"SIA"AS"',
  'emoji and astral': '😀𝒜SIA"',
};

describe('linear time on adversarial input', () => {
  for (const [name, unit] of Object.entries(ADVERSARIAL)) {
    test(name, () => {
      const half = fill(unit, SIZE / 2);
      const full = fill(unit, SIZE);
      detect(half); // warm up
      const [a, b] = timePair(() => detect(half), () => detect(full), 5);
      console.log(`${name}: 250k ${a.ms.toFixed(1)} ms, 500k ${b.ms.toFixed(1)} ms, ${b.result.candidates.length} candidates`);
      assert.ok(b.ms < 500, `500k took ${b.ms.toFixed(1)} ms`);
      // linear: twice the input, at most about twice the time (with room for noise)
      assert.ok(b.ms < 3 * a.ms + 10, `250k ${a.ms.toFixed(1)} ms, 500k ${b.ms.toFixed(1)} ms`);
      assert.deepEqual(checkInvariants(full, b.result), []);
    });
  }
});

describe('the page limit', () => {
  test('a 5,000,000-character text is cut to 500,000 and stays fast', () => {
    const text = fill(PARAGRAPH, 5000000);
    const { ms, result } = timeIt(() => detect(text), 3);
    assert.equal(result.truncated.text, true);
    assert.ok(result.candidates.every((c) => c.end <= SIZE));
    assert.ok(ms < 2 * BUDGET_MS, `took ${ms.toFixed(1)} ms`);
  });
});
