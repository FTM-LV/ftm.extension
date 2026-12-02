// Finds Latvian companies in plain text: registration numbers, and a legal
// form written next to a company name. Pure functions, no dependencies, no
// DOM and no Node APIs, so the same file runs in a content script and in the
// tests. The rules, the measurements behind them and what the caller must do
// around this module are in docs/detection.md.
//
// Every offset is a UTF-16 index into the string the caller passed, so the
// caller can turn a candidate into a DOM Range without searching again.
//
// Linear time: the scanner only uses regular expressions whose quantifiers
// are bounded and not nested, and hand-written loops whose look-around is
// bounded by a constant (a name is at most MAX_NAME_SCAN characters away from
// its legal form). test/detect.perf.test.js checks this with adversarial
// input.

/** Separator the caller puts between block elements (paragraphs, cells, list items). Nothing matches across it. */
export const BLOCK_SEPARATOR = '\u2029';
/** Separator the caller puts for a <br>. Nothing matches across it either. */
export const LINE_SEPARATOR = '\u2028';

/** Defaults; every one can be changed per call through `options`. */
export const DEFAULTS = Object.freeze({
  /** Characters scanned; the rest of a longer text is ignored (`truncated.text`). */
  maxTextLength: 500000,
  /** Distinct registration numbers returned (the resolve request takes 50). */
  maxCodes: 50,
  /** Distinct (form, name) pairs returned (the resolve request takes 50). High confidence ones are admitted first. */
  maxNames: 50,
  /** Candidates returned in total, repeats of the same company included. */
  maxCandidates: 1000,
  /** Return low-confidence candidates (unquoted names). */
  includeLow: true,
});

/** The longest name sent to the server (contract: 120 characters). */
export const MAX_NAME_LENGTH = 120;

// How far the scanner looks for a quote or the end of a quoted name. A quoted
// name is at most MAX_NAME_LENGTH characters after clean-up; the scan allows
// some room for invisible characters and collapsed white space.
const MAX_NAME_SCAN = 160;
// White space allowed between a legal form and its name. Source HTML often
// wraps lines and indents, which a text node keeps.
const MAX_GAP = 40;
// Words in an unquoted name.
const MAX_UNQUOTED_WORDS = 5;
const MAX_WORD_LENGTH = 40;
// Legal forms and digit runs examined per call. Real pages have a few hundred
// at most; the bound keeps adversarial text (a page of "SIA SIA SIA ...")
// fast. Reported as truncated.candidates.
const MAX_OCCURRENCES = 2000;

// ---------------------------------------------------------------------------
// Legal forms

/**
 * Legal forms as written on pages, by contract key (docs/api-contract.md).
 *
 * - `abbreviations` are matched case-sensitively and as whole tokens.
 *   Lower-case `as`, `ik`, `ps`, `se` and `sia` are ordinary words in
 *   Latvian, English or Italian ("ik dienas", "known as", "sia ... che").
 * - `written` are the written-out forms in the nominative singular; they are
 *   matched without regard to case or to Latvian diacritics, in every case
 *   ending, singular and plural (`inflections(written)` lists them), as whole
 *   words.
 * - `afterName`: abbreviations that may follow the name (`"Swedbank" AS`,
 *   `Luminor Bank AS`), as the register itself writes some names.
 */
export const LEGAL_FORMS = Object.freeze([
  {
    key: 'SIA',
    abbreviations: ['SIA', 'VSIA', 'PSIA', 'BO SIA', 'BO VSIA', 'BO PSIA'],
    written: ['sabiedrība ar ierobežotu atbildību'],
    afterName: ['SIA'],
  },
  {
    key: 'AS',
    abbreviations: ['AS', 'A/S', 'A/s', 'a/s', 'AAS', 'VAS', 'PAS', 'IPAS', 'BO VAS'],
    written: ['akciju sabiedrība'],
    afterName: ['AS', 'A/S', 'AAS', 'IPAS'],
  },
  { key: 'IK', abbreviations: ['IK', 'I/K', 'I.K.'], written: ['individuālais komersants'], afterName: ['IK'] },
  { key: 'ZS', abbreviations: ['ZS', 'Z/S', 'z/s', 'Z.S.'], written: ['zemnieku saimniecība'], afterName: [] },
  { key: 'PS', abbreviations: ['PS'], written: ['pilnsabiedrība'], afterName: ['PS'] },
  { key: 'KS', abbreviations: ['KS', 'K/S', 'k/s'], written: ['komandītsabiedrība'], afterName: ['KS'] },
  { key: 'KB', abbreviations: ['KB', 'LKS', 'LPKS'], written: ['kooperatīvā sabiedrība'], afterName: [] },
  { key: 'BDR', abbreviations: [], written: ['biedrība'], afterName: [] },
  { key: 'NOD', abbreviations: [], written: ['nodibinājums'], afterName: [] },
  { key: 'IU', abbreviations: ['IU'], written: ['individuālais uzņēmums'], afterName: [] },
  { key: 'SE', abbreviations: ['SE'], written: ['Eiropas komercsabiedrība'], afterName: ['SE'] },
]);

// Case endings of the written-out forms. Keys are the nominative word endings
// as written in LEGAL_FORMS; each word of a written form is matched as
// stem + one of these endings.
const WORD_ENDINGS = [
  // -ība, a feminine noun of the 4th declension: sabiedrība, biedrība, saimniecība
  ['ība', 'īb', ['a', 'as', 'ai', 'u', 'ā', 'ām', 'ās']],
  // -ums / -ants, masculine 1st declension: nodibinājums, uzņēmums, komersants
  ['ums', 'um', ['s', 'a', 'am', 'u', 'ā', 'i', 'iem', 'us', 'os']],
  ['ants', 'ant', ['s', 'a', 'am', 'u', 'ā', 'i', 'iem', 'us', 'os']],
  // definite adjectives: individuālais (masculine), kooperatīvā (feminine)
  ['ālais', 'āl', ['ais', 'ā', 'ajam', 'o', 'ajā', 'ie', 'ajiem', 'os', 'ajos']],
  ['īvā', 'īv', ['ā', 'ās', 'ajai', 'o', 'ajā', 'ajām', 'ajās']],
];

/**
 * Every inflected spelling of a written-out form, for documentation and tests.
 * @param {string} written a form from LEGAL_FORMS[].written
 * @returns {string[]}
 */
export function inflections(written) {
  let results = [''];
  const words = written.split(' ');
  words.forEach((word, index) => {
    const rule = WORD_ENDINGS.find(([nominative]) => word.endsWith(nominative));
    // In "sabiedrība ar ierobežotu atbildību" only the head noun inflects.
    const inflects = rule && !(index > 0 && words[0].endsWith('ība'));
    const options = inflects ? rule[2].map((ending) => word.slice(0, word.length - rule[0].length) + rule[1] + ending) : [word];
    const next = [];
    for (const prefix of results) for (const option of options) next.push(prefix ? prefix + ' ' + option : option);
    results = next;
  });
  return results;
}

// Diacritic-insensitive regular expression source for a literal Latvian word.
const FOLD = { a: '[aā]', c: '[cč]', e: '[eē]', g: '[gģ]', i: '[iī]', k: '[kķ]', l: '[lļ]', n: '[nņ]', s: '[sš]', u: '[uū]', z: '[zž]' };
const UNFOLD = { ā: 'a', č: 'c', ē: 'e', ģ: 'g', ī: 'i', ķ: 'k', ļ: 'l', ņ: 'n', š: 's', ū: 'u', ž: 'z' };
function foldSource(literal) {
  let out = '';
  for (const ch of literal.toLowerCase()) {
    const base = UNFOLD[ch] || ch;
    out += FOLD[base] || base.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  }
  return out;
}

// White space between the words of a written-out form or between a form and
// its name: anything the browser renders as a space, never a block or line
// separator. Kept as a character class string for the regular expressions.
const GAP_CLASS = '[\\t\\n\\v\\f\\r \\u00A0\\u1680\\u2000-\\u200A\\u202F\\u205F\\u3000]';

function writtenSource(written) {
  const words = written.split(' ');
  const parts = words.map((word, index) => {
    const rule = WORD_ENDINGS.find(([nominative]) => word.endsWith(nominative));
    const inflects = rule && !(index > 0 && words[0].endsWith('ība'));
    if (!inflects) return foldSource(word);
    const stem = word.slice(0, word.length - rule[0].length) + rule[1];
    // longest ending first so that "ām" wins over "ā"
    const endings = [...rule[2]].sort((a, b) => b.length - a.length).map(foldSource);
    return foldSource(stem) + '(?:' + endings.join('|') + ')';
  });
  // up to 8 white-space characters: source HTML may wrap a line between the words
  return parts.join(GAP_CLASS + '{1,8}');
}

// Letters, digits and combining marks. A form or a code must not touch them.
const WORD_CLASS = '\\p{L}\\p{N}\\p{M}';

const ABBREVIATIONS = new Map(); // spelling -> key
const AFTER_NAME = new Set();
for (const form of LEGAL_FORMS) {
  for (const spelling of form.abbreviations) ABBREVIATIONS.set(spelling, form.key);
  for (const spelling of form.afterName) AFTER_NAME.add(spelling);
}

function escapeSource(literal) {
  return literal.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&').replace(/ /g, GAP_CLASS + '{1,3}');
}

// Abbreviations: case-sensitive, whole tokens. "A/S" must not be part of
// "N/A/S", "I.K." not of "X.I.K.", "AS" not of "ASV" or "AS-2".
const ABBREVIATION_RE = new RegExp(
  `(?<![${WORD_CLASS}/\\\\@&._-])(?:${[...ABBREVIATIONS.keys()]
    .sort((a, b) => b.length - a.length)
    .map(escapeSource)
    .join('|')})(?![${WORD_CLASS}/\\\\@_-])`,
  'gu',
);

const WRITTEN = []; // [key, RegExp source]
for (const form of LEGAL_FORMS) for (const written of form.written) WRITTEN.push([form.key, writtenSource(written)]);
// Written-out forms: any case, any diacritics, whole words. "biedrība" must
// not be the end of "sabiedrība".
const WRITTEN_RE = new RegExp(
  `(?<![${WORD_CLASS}])(?:${WRITTEN.map(([, source], i) => `(?<w${i}>${source})`).join('|')})(?![${WORD_CLASS}])`,
  'giu',
);

// Optional word between a written-out or abbreviated form and the quoted name,
// as in the register's 'Sabiedrība ar ierobežotu atbildību firma "SMAIDS K"'.
const INTERPOSED_RE = /^(?:firma|komercfirma)$/iu;
const INTERPOSED_WORD_RE = /\p{L}{5,11}/uy;

// ---------------------------------------------------------------------------
// Registration numbers

const WEIGHTS = [9, 1, 4, 8, 3, 10, 2, 5, 7, 6, 1];

/**
 * True for an 11-digit Latvian registration number with a valid check digit
 * (weights 9 1 4 8 3 10 2 5 7 6 1, sum modulo 11 equals 3). Accepts a string
 * of exactly 11 ASCII digits; anything else is false. Does not check the
 * first digit (see isCompanyRegcode).
 * @param {unknown} digits
 */
export function isValidRegcode(digits) {
  if (typeof digits !== 'string' || digits.length !== 11) return false;
  let sum = 0;
  for (let i = 0; i < 11; i++) {
    const d = digits.charCodeAt(i) - 48;
    if (d < 0 || d > 9) return false;
    sum += d * WEIGHTS[i];
  }
  return sum % 11 === 3;
}

/**
 * True for a number the extension may look up: valid check digit and a first
 * digit of 4, 5, 6 or 9. Personal codes start with 0-3 (date of birth, or 32
 * for the codes issued since 2017) and are never accepted.
 * @param {unknown} digits
 */
export function isCompanyRegcode(digits) {
  if (!isValidRegcode(digits)) return false;
  const first = digits.charCodeAt(0);
  return first === 52 || first === 53 || first === 54 || first === 57; // 4 5 6 9
}

// ---------------------------------------------------------------------------
// Character classes (hand-written for speed in the scanning loops)

const LETTER_OR_DIGIT = /[\p{L}\p{N}\p{M}]/u;
const UPPER_START = /[\p{Lu}\p{Lt}\p{N}]/u;
const nonAsciiWordCache = new Map();

function isWordChar(code) {
  if (code < 128) return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
  if (code >= 0xd800 && code <= 0xdfff) return true; // astral letters are rare; treat as word characters
  let v = nonAsciiWordCache.get(code);
  if (v === undefined) {
    v = LETTER_OR_DIGIT.test(String.fromCharCode(code));
    if (nonAsciiWordCache.size < 4096) nonAsciiWordCache.set(code, v);
  }
  return v;
}

function isDigit(code) {
  return code >= 48 && code <= 57;
}

/** Rendered as white space, or invisible. Never a separator. */
function isSpace(code) {
  return (
    code === 32 || (code >= 9 && code <= 13) || code === 0xa0 || code === 0x1680 || (code >= 0x2000 && code <= 0x200a) ||
    code === 0x202f || code === 0x205f || code === 0x3000 || isInvisible(code)
  );
}

/** Characters with no width that pages insert into words (soft hyphen, zero-width space and joiners, BOM). */
function isInvisible(code) {
  return code === 0xad || (code >= 0x200b && code <= 0x200d) || code === 0x2060 || code === 0xfeff;
}

/** Nothing matches across these. */
function isHardBoundary(code) {
  return code === 0x2028 || code === 0x2029 || code === 0 || (code >= 0x1c && code <= 0x1f);
}

// ---------------------------------------------------------------------------
// Quotes
//
// Double family: " „ “ ” « » and two apostrophes ''. Single family: ' ‘ ’ ‚.
// A name opened by one family is closed only by the same family, so
// `SIA "Rimi’` is not a name while `SIA „Rimi"` is (sloppy but common).
// Whether a quote opens or closes is decided from its neighbours, as in
// Markdown: it opens when the next character is not a space and the previous
// one is a space or punctuation; it closes in the mirror case. „ and ‚ only
// open. A single-family character between two letters is an apostrophe
// (McDonald's), never a quote.

const DOUBLE = 2;
const SINGLE = 1;

function quoteFamily(code) {
  switch (code) {
    case 0x22: // "
    case 0x201e: // „
    case 0x201c: // “
    case 0x201d: // ”
    case 0xab: // «
    case 0xbb: // »
    case 0x201f: // ‟
      return DOUBLE;
    case 0x27: // '
    case 0x2018: // ‘
    case 0x2019: // ’
    case 0x201a: // ‚
      return SINGLE;
    default:
      return 0;
  }
}

/**
 * The quote token at index i: {len, family} or null. Two apostrophes in a row
 * are one double-family quote.
 */
function quoteAt(text, i) {
  const code = text.charCodeAt(i);
  const family = quoteFamily(code);
  if (!family) return null;
  if (code === 0x27 && text.charCodeAt(i + 1) === 0x27) return { start: i, len: 2, family: DOUBLE, code };
  return { start: i, len: 1, family, code };
}

/** The quote token that ends just before index `end` (exclusive), or null. */
function quoteEndingAt(text, end) {
  const code = text.charCodeAt(end - 1);
  const family = quoteFamily(code);
  if (!family) return null;
  if (code === 0x27 && text.charCodeAt(end - 2) === 0x27) return { start: end - 2, len: 2, family: DOUBLE, code };
  return { start: end - 1, len: 1, family, code };
}

// Punctuation a quote may follow when it opens, or precede when it closes.
function isOpeningContext(code) {
  return code === 0x28 || code === 0x5b || code === 0x7b || code === 0x2d || code === 0x2013 || code === 0x2014 || code === 0x2f || code === 0x3a;
}
function isClosingContext(code) {
  // , . ; : ! ? ) ] } - – — /
  return (
    code === 0x2c || code === 0x2e || code === 0x3b || code === 0x3a || code === 0x21 || code === 0x3f || code === 0x29 ||
    code === 0x5d || code === 0x7d || code === 0x2d || code === 0x2013 || code === 0x2014 || code === 0x2f || code === 0x2026
  );
}

const OPENS = 1;
const CLOSES = 2;
const EITHER = 3;

/**
 * How a quote token can act: OPENS, CLOSES, EITHER (between two non-space
 * characters, e.g. `SIA"Rimi"`), or 0 (stands alone between spaces, or is an
 * apostrophe inside a word).
 */
function quoteRole(text, q) {
  // invisible characters (soft hyphen, zero-width space, BOM) are looked past
  let b = q.start - 1;
  while (b >= 0 && b > q.start - 5 && isInvisible(text.charCodeAt(b))) b--;
  let a = q.start + q.len;
  while (a < text.length && a < q.start + q.len + 4 && isInvisible(text.charCodeAt(a))) a++;
  const before = b >= 0 ? text.charCodeAt(b) : -1;
  const after = a < text.length ? text.charCodeAt(a) : -1;
  const spaceBefore = before === -1 || isSpace(before) || isHardBoundary(before);
  const spaceAfter = after === -1 || isSpace(after) || isHardBoundary(after);
  if (q.family === SINGLE && !spaceBefore && !spaceAfter && isWordChar(before) && isWordChar(after)) return 0; // apostrophe
  if (q.code === 0x201e || q.code === 0x201a) return spaceAfter ? 0 : OPENS; // „ ‚ open only
  const opens = !spaceAfter && (spaceBefore || isOpeningContext(before) || quoteFamily(before) !== 0);
  const closes = !spaceBefore && (spaceAfter || isClosingContext(after) || quoteFamily(after) !== 0);
  if (opens && closes) return EITHER;
  if (opens) return OPENS;
  if (closes) return CLOSES;
  if (!spaceBefore && !spaceAfter) return EITHER;
  return 0;
}

/**
 * From the opening quote `open`, find its closing quote: the first quote of
 * the same family that brings the nesting depth back to zero. Returns the
 * closing quote token or null. Bounded by MAX_NAME_SCAN characters; stops at
 * a block or line separator.
 */
function findClosingQuote(text, open) {
  let depth = 1;
  const limit = Math.min(text.length, open.start + open.len + MAX_NAME_SCAN);
  let i = open.start + open.len;
  while (i < limit) {
    const code = text.charCodeAt(i);
    if (isHardBoundary(code)) return null;
    const q = quoteFamily(code) ? quoteAt(text, i) : null;
    if (q && q.family === open.family) {
      const role = quoteRole(text, q);
      if (role === CLOSES || role === EITHER) {
        depth--;
        if (depth === 0) return q;
      } else if (role === OPENS) {
        depth++;
        if (depth > 4) return null;
      }
      i += q.len;
      continue;
    }
    i++;
  }
  return null;
}

/** Mirror of findClosingQuote: from a closing quote, find its opening quote. */
function findOpeningQuote(text, close) {
  let depth = 1;
  const limit = Math.max(0, close.start - MAX_NAME_SCAN);
  let end = close.start; // exclusive end of the next token to the left
  while (end > limit) {
    const code = text.charCodeAt(end - 1);
    if (isHardBoundary(code)) return null;
    const q = quoteFamily(code) ? quoteEndingAt(text, end) : null;
    if (q && q.family === close.family) {
      const role = quoteRole(text, q);
      if (role === OPENS || role === EITHER) {
        depth--;
        if (depth === 0) return q;
      } else if (role === CLOSES) {
        depth++;
        if (depth > 4) return null;
      }
      end = q.start;
      continue;
    }
    end--;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Names

/**
 * The name as it is sent to the server: invisible characters removed, white
 * space collapsed, trimmed. Quotes inside the name are kept (the server's
 * normalisation drops them).
 */
function cleanName(raw) {
  let out = '';
  let pendingSpace = false;
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (isInvisible(code)) continue;
    if (isSpace(code)) {
      pendingSpace = out.length > 0;
      continue;
    }
    if (pendingSpace) out += ' ';
    pendingSpace = false;
    out += raw[i];
  }
  return out;
}

function hasWordChar(s) {
  for (let i = 0; i < s.length; i++) if (isWordChar(s.charCodeAt(i))) return true;
  return false;
}

function isDigitsOnly(s) {
  let digits = 0;
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (isDigit(code)) digits++;
    else if (isWordChar(code)) return false;
  }
  return digits > 0;
}

// Characters NFKD does not decompose but PostgreSQL's unaccent maps.
const EXTRA_UNACCENT = { ß: 'ss', æ: 'ae', Æ: 'AE', œ: 'oe', Œ: 'OE', ø: 'o', Ø: 'O', ł: 'l', Ł: 'L', đ: 'd', Đ: 'D', ð: 'd', þ: 'th', ı: 'i' };
const EXTRA_UNACCENT_RE = /[ßæÆœŒøØłŁđĐðþı]/g;

/**
 * The server's name normalisation (public.search_normalize): accents removed,
 * lower case, every run of other characters one space, trimmed. Two names
 * the server treats as equal normalise to the same string.
 * @param {string} name
 */
export function normalizeName(name) {
  if (typeof name !== 'string') return '';
  return name
    .replace(EXTRA_UNACCENT_RE, (ch) => EXTRA_UNACCENT[ch])
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/**
 * Single words that follow a legal form on pages without being a name
 * ("SIA Konta numurs", "SIA SWIFT: HABALV22", "SIA PVN Nr."). Compared after
 * normalizeName. Applies to unquoted names only.
 */
export const UNQUOTED_STOP_WORDS = Object.freeze(
  new Set([
    'konta', 'konts', 'swift', 'bic', 'iban', 'pvn', 'reg', 'regnr', 'registracijas', 'nr', 'nmr', 'banka', 'bankas', 'kods',
    'juridiska', 'juridiskais', 'adrese', 'tel', 'talr', 'talrunis', 'fakss', 'fax', 'e', 'epasts', 'email', 'mail', 'www',
    'valde', 'valdes', 'rekviziti', 'rekvizti', 'lv', 'latvija', 'latvijas', 'riga', 'rigas', 'eur', 'euro', 'ltd', 'llc',
    'un', 'and', 'the', 'vai', 'no', 'ir', 'par', 'ka',
  ]),
);

// One word of an unquoted name: starts with an upper-case letter or a digit;
// letters, digits and & . - ' ’ + inside. Bounded length.
const WORD_RE = new RegExp(`[\\p{Lu}\\p{Lt}\\p{N}][${WORD_CLASS}&.'’+-]{0,${MAX_WORD_LENGTH}}`, 'yu');
const GAP_RE = new RegExp(`${GAP_CLASS}{1,3}`, 'y');
const CONNECTORS = new Set(['&', '+']);

/**
 * Read up to MAX_UNQUOTED_WORDS capitalised words starting at `from`.
 * Returns [{start, end}] word spans (connectors such as & included but never last).
 */
function readWordsForward(text, from) {
  const words = [];
  let i = from;
  while (words.length < MAX_UNQUOTED_WORDS + 2) {
    let span = null;
    if (CONNECTORS.has(text[i]) && words.length > 0) {
      span = { start: i, end: i + 1, connector: true };
    } else {
      WORD_RE.lastIndex = i;
      const m = WORD_RE.exec(text);
      if (!m) break;
      const end = i + m[0].length;
      // the word must end at a word boundary
      if (end < text.length && isWordChar(text.charCodeAt(end))) break;
      span = { start: i, end, connector: false };
    }
    words.push(span);
    // a word that ends a sentence ends the name
    if (!span.connector && endsSentence(text, span)) break;
    GAP_RE.lastIndex = span.end;
    const gap = GAP_RE.exec(text);
    if (!gap) break;
    i = span.end + gap[0].length;
  }
  while (words.length && words[words.length - 1].connector) words.pop();
  return trimWordPunctuation(text, words.slice(0, MAX_UNQUOTED_WORDS));
}

/** Read up to MAX_UNQUOTED_WORDS capitalised words that end just before `to` (exclusive), nearest last. */
function readWordsBackward(text, to) {
  const words = [];
  let end = to;
  while (words.length < MAX_UNQUOTED_WORDS + 2 && end > 0) {
    if (CONNECTORS.has(text[end - 1]) && words.length > 0 && (end - 1 === 0 || isSpace(text.charCodeAt(end - 2)))) {
      words.unshift({ start: end - 1, end, connector: true });
    } else {
      let start = end;
      let steps = 0;
      while (start > 0 && steps <= MAX_WORD_LENGTH) {
        const code = text.charCodeAt(start - 1);
        if (isWordChar(code) || code === 0x26 || code === 0x2e || code === 0x27 || code === 0x2019 || code === 0x2b || code === 0x2d) {
          start--;
          steps++;
        } else break;
      }
      if (steps > MAX_WORD_LENGTH || start === end) break;
      // leading punctuation is not part of the word
      while (start < end && !isWordChar(text.charCodeAt(start))) start++;
      if (start === end || !UPPER_START.test(text[start])) break;
      let last = false;
      if (start > 0) {
        const prev = text.charCodeAt(start - 1);
        if (quoteFamily(prev)) last = true; // "Norse Atlantic Airways AS"
        else if (!isSpace(prev) && !isHardBoundary(prev) && prev !== 0x28 && prev !== 0x5b) break; // ( [
      }
      const span = { start, end, connector: false };
      // a word that ends a sentence is not part of the name that follows it
      if (words.length > 0 && endsSentence(text, span)) break;
      words.unshift(span);
      if (last) break;
    }
    // gap of 1-3 spaces before the word
    let gapStart = words[0].start;
    let gap = 0;
    while (gapStart > 0 && gap < 3 && isSpace(text.charCodeAt(gapStart - 1)) && !isHardBoundary(text.charCodeAt(gapStart - 1))) {
      gapStart--;
      gap++;
    }
    if (gap === 0) break;
    end = gapStart;
  }
  while (words.length && words[0].connector) words.shift();
  return trimWordPunctuation(text, words.slice(-MAX_UNQUOTED_WORDS));
}

// Function words and the roles that follow a company in news ("SIA Zen IS
// vadītāji", "AS Rietumu Banka valdes ...") never continue a name.
const TAIL_STOP_WORDS = new Set([
  'un', 'ir', 'ar', 'no', 'par', 'uz', 'ka', 'bet', 'vai', 'ari', 'jau', 'kas', 'ko', 'to', 'ta', 'tas', 'pie', 'pec', 'lidz',
  'gan', 'tad', 'ne', 'nav', 'bija', 'bus', 'tiek', 'tika', 'savu', 'sava', 'kura', 'kuru', 'kurs', 'kopa', 'starp',
  'the', 'and', 'for', 'with', 'from', 'that', 'has', 'was', 'are', 'its', 'which',
  'valde', 'valdes', 'padome', 'padomes', 'ipasnieks', 'ipasniece', 'ipasnieki', 'lidzipasnieks', 'lidzipasniece', 'vaditajs',
  'vaditaja', 'vaditaji', 'direktors', 'direktore', 'parstavis', 'parstave', 'parstavji', 'darbinieks', 'darbiniece',
  'darbinieki', 'darbinieku', 'priekssedetajs', 'priekssedetaja', 'loceklis', 'locekle', 'dibinatajs', 'dibinataja',
  'eksperts', 'eksperte', 'specialists', 'specialiste', 'klienti', 'klientiem', 'meitas', 'meitasuznemums',
  'rekviziti', 'adrese', 'filiale', 'filiales', 'filiali', 'filiale', 'parstavnieciba', 'parstavniecibas',
]);
const LOWER_WORD_RE = new RegExp(`\\p{Ll}[\\p{L}\\p{M}-]{0,${MAX_WORD_LENGTH}}`, 'yu');

/**
 * Up to two lower-case words right after a capitalised run, for names such as
 * "AS Citadele banka" or "SIA Valmiermuižas alus". Returned as word spans.
 */
function readLowerTail(text, from) {
  const words = [];
  let i = from;
  while (words.length < 2) {
    GAP_RE.lastIndex = i;
    const gap = GAP_RE.exec(text);
    if (!gap) break;
    LOWER_WORD_RE.lastIndex = i + gap[0].length;
    const m = LOWER_WORD_RE.exec(text);
    if (!m) break;
    const start = i + gap[0].length;
    const end = start + m[0].length;
    if (end < text.length && (isWordChar(text.charCodeAt(end)) || (text.charCodeAt(end) === 0x2e && isWordChar(text.charCodeAt(end + 1))))) break;
    if (m[0].length < 3 || TAIL_STOP_WORDS.has(normalizeName(m[0]))) break;
    words.push({ start, end, connector: false });
    i = end;
  }
  return words;
}

/** The word ends with a full stop that is not part of an initialism such as T.A.V.M. */
function endsSentence(text, span) {
  if (text.charCodeAt(span.end - 1) !== 0x2e) return false;
  return !INITIALISM_RE.test(text.slice(span.start, span.end));
}
const INITIALISM_RE = /^(?:\p{L}{1,2}\.){2,}$/u;

/** Drop a trailing full stop or hyphen from the last word, unless the word is an initialism (T.A.V.M.). */
function trimWordPunctuation(text, words) {
  const out = words.map((w) => ({ ...w }));
  for (const w of out) {
    while (w.end > w.start && /[-'’+&]/.test(text[w.end - 1])) w.end--;
  }
  const last = out[out.length - 1];
  if (last && text[last.end - 1] === '.' && !INITIALISM_RE.test(text.slice(last.start, last.end))) last.end--;
  return out.filter((w) => w.end > w.start);
}

function acceptableUnquoted(name) {
  const norm = normalizeName(name);
  if (!norm || isDigitsOnly(name)) return false;
  const words = norm.split(' ');
  if (words.length === 1) {
    if (norm.length < 4) return false;
    if (UNQUOTED_STOP_WORDS.has(norm)) return false;
  }
  if (UNQUOTED_STOP_WORDS.has(words[0]) && words[0] !== 'latvijas') return false;
  return true;
}

// ---------------------------------------------------------------------------
// Scanning

function skipGapForward(text, i) {
  let n = 0;
  while (i < text.length && n < MAX_GAP) {
    const code = text.charCodeAt(i);
    if (!isSpace(code)) break;
    i++;
    n++;
  }
  return { index: i, length: n };
}

function skipGapBackward(text, i) {
  let n = 0;
  while (i > 0 && n < MAX_GAP) {
    const code = text.charCodeAt(i - 1);
    if (!isSpace(code)) break;
    i--;
    n++;
  }
  return { index: i, length: n };
}

/** All legal form occurrences in text order: {key, start, end, text, abbreviation}. */
function findForms(text, state) {
  const forms = [];
  ABBREVIATION_RE.lastIndex = 0;
  let m;
  while ((m = ABBREVIATION_RE.exec(text)) !== null) {
    if (forms.length >= MAX_OCCURRENCES) {
      state.truncated = true;
      break;
    }
    const spelling = m[0].replace(/[\s\u00A0\u202F]+/g, ' ');
    const key = ABBREVIATIONS.get(spelling);
    if (key) forms.push({ key, start: m.index, end: m.index + m[0].length, text: m[0], abbreviation: true, afterName: AFTER_NAME.has(spelling) });
  }
  WRITTEN_RE.lastIndex = 0;
  let written = 0;
  while ((m = WRITTEN_RE.exec(text)) !== null) {
    if (++written > MAX_OCCURRENCES) {
      state.truncated = true;
      break;
    }
    let key = '';
    for (let i = 0; i < WRITTEN.length; i++) {
      if (m.groups[`w${i}`] !== undefined) {
        key = WRITTEN[i][0];
        break;
      }
    }
    forms.push({ key, start: m.index, end: m.index + m[0].length, text: m[0], abbreviation: false, afterName: false });
  }
  forms.sort((a, b) => a.start - b.start || b.end - a.end);
  // "akciju sabiedrība" can contain no abbreviation, but keep the list clean anyway
  const out = [];
  let lastEnd = -1;
  for (const f of forms) {
    if (f.start < lastEnd) continue;
    out.push(f);
    lastEnd = f.end;
  }
  return out;
}

function makeName(text, form, pattern, start, end, nameStart, nameEnd, quoted) {
  const name = cleanName(text.slice(nameStart, nameEnd));
  if (!name || name.length > MAX_NAME_LENGTH || !hasWordChar(name)) return null;
  // One letter or digit is a placeholder in examples ("SIA "A" pieder SIA "B""),
  // not a name. 22 active entities have such names; their numbers still match.
  if (normalizeName(name).length < 2) return null;
  return {
    kind: 'name',
    form: form.key,
    formText: form.text,
    name,
    quoted,
    confidence: quoted ? 'high' : 'low',
    pattern,
    start,
    end,
    nameStart,
    nameEnd,
    readings: [name],
    readingSpans: [[nameStart, nameEnd]],
  };
}

/** `SIA "Rimi Latvia"`: form, optional "firma", opening quote, name, closing quote. */
function formThenQuoted(text, form) {
  let gap = skipGapForward(text, form.end);
  let i = gap.index;
  // optional interposed word: SIA firma "X"
  if (!quoteFamily(text.charCodeAt(i))) {
    INTERPOSED_WORD_RE.lastIndex = i;
    const m = INTERPOSED_WORD_RE.exec(text);
    if (!m || !INTERPOSED_RE.test(m[0]) || gap.length === 0) return null;
    gap = skipGapForward(text, i + m[0].length);
    if (gap.length === 0) return null;
    i = gap.index;
  }
  const open = quoteAt(text, i);
  if (!open) return null;
  const role = quoteRole(text, open);
  // directly after a form a quote opens unless a space follows it
  if (role === CLOSES || role === 0) return null;
  const close = findClosingQuote(text, open);
  if (!close) return null;
  return makeName(text, form, 'form-quoted', form.start, close.start + close.len, open.start + open.len, close.start, true);
}

/** `"Swedbank" AS`: opening quote, name, closing quote, form. */
function quotedThenForm(text, form) {
  if (!form.afterName) return null;
  const gap = skipGapBackward(text, form.start);
  const close = quoteEndingAt(text, gap.index);
  if (!close) return null;
  const role = quoteRole(text, close);
  if (role === OPENS || role === 0) return null;
  const open = findOpeningQuote(text, close);
  if (!open) return null;
  return makeName(text, form, 'quoted-form', open.start, form.end, open.start + open.len, close.start, true);
}

// Unquoted names follow only abbreviations and the written-out SIA and AS
// forms. "biedrība Latvijā", "biedrības Gada balva", "individuālais komersants
// Jānis Bērziņš" (a person) showed that the others are followed by ordinary
// capitalised words. "SE" is followed by product names (Apple Watch SE 3).
function unquotedAllowedAfter(form) {
  if (form.key === 'SE') return false;
  return form.abbreviation || form.key === 'SIA' || form.key === 'AS';
}
// SE also follows product names ("Apple Watch SE", "Edifier W800BT SE"); the
// register has ten SE companies. Only quoted SE names are used.
function unquotedAllowedBefore(form) {
  return form.afterName && form.key !== 'SE';
}

/** `SIA Lux Express Latvia`: form, capitalised words. */
function formThenWords(text, form) {
  if (!unquotedAllowedAfter(form)) return null;
  const gap = skipGapForward(text, form.end);
  if (gap.length === 0 || gap.length > 3) return null;
  const words = readWordsForward(text, gap.index);
  if (!words.length) return null;
  const last = words[words.length - 1];
  // Lower-case continuations only for short runs: "AS Citadele banka", "SIA
  // Latvijas Zaļais punkts". Longer runs are complete names in practice, and
  // every reading costs a place in the request.
  const tail = words.length <= 2 && !endsSentence(text, last) ? readLowerTail(text, last.end) : [];
  return unquotedCandidate(text, form, words, 'form-name', false, tail);
}

const TITLE_CASE_WORD_RE = /^\p{Lu}[\p{Ll}\p{M}'’-]*$/u;
const FOLLOWED_BY_LOWER_RE = new RegExp(`${GAP_CLASS}{1,3}\\p{Ll}`, 'yu');

/** `Luminor Bank AS`: capitalised words, form. */
function wordsThenForm(text, form) {
  if (!unquotedAllowedBefore(form)) return null;
  const gap = skipGapBackward(text, form.start);
  if (gap.length === 0 || gap.length > 3) return null;
  const words = readWordsBackward(text, gap.index);
  // One ordinary capitalised word, then the form, then a lower-case word is a
  // sentence, not a name: "Jaunais SIA reģistrācijas process", "Piesakot SIA
  // vai AS ...", "Viņš AS frakciju" (AS is also the party Apvienotais saraksts).
  if (words.length === 1 && TITLE_CASE_WORD_RE.test(text.slice(words[0].start, words[0].end))) {
    FOLLOWED_BY_LOWER_RE.lastIndex = form.end;
    if (FOLLOWED_BY_LOWER_RE.test(text)) return null;
  }
  return unquotedCandidate(text, form, words, 'name-form', true, []);
}

/**
 * An unquoted name: `name` is the capitalised run next to the form;
 * `readings` lists every reading, longest first: the run with one or two
 * lower-case words after it ("Citadele banka"), the run itself, then shorter
 * runs that keep the words nearest the form ("Euronics Latvia" from "2026
 * Euronics Latvia SIA"). The caller asks for all of them and keeps the first
 * one the server knows.
 */
function unquotedCandidate(text, form, words, pattern, before, tail) {
  if (!words.length) return null;
  const readings = [];
  const add = (span) => {
    if (!span.length || span[0].connector || span[span.length - 1].connector) return;
    const start = span[0].start;
    const end = span[span.length - 1].end;
    const name = cleanName(text.slice(start, end));
    if (acceptableUnquoted(name)) readings.push({ name, start, end });
  };
  for (let n = tail.length; n >= 1; n--) add(words.concat(tail.slice(0, n)));
  const tails = readings.length;
  // shorter runs, but never a single word cut from a longer run ("Bank" from "Luminor Bank AS")
  const realWords = words.filter((w) => !w.connector).length;
  for (let n = words.length; n >= 1; n--) {
    const span = before ? words.slice(words.length - n) : words.slice(0, n);
    if (realWords > 1 && span.filter((w) => !w.connector).length < 2) continue;
    add(span);
  }
  if (!readings.length) return null;
  // The capitalised run itself. When it is too short to stand alone ("AS SEB
  // banka") the shortest continuation, but only for a run with letters that is
  // not a stop word ("SIA 24 stundas", "AS Latvijas filiāle" stay out).
  let best = readings[tails];
  if (!best) {
    const run = cleanName(text.slice(words[0].start, words[words.length - 1].end));
    const norm = normalizeName(run);
    if (isDigitsOnly(run) || norm.length < 2 || UNQUOTED_STOP_WORDS.has(norm)) return null;
    best = readings[tails - 1];
  }
  const start = before ? best.start : form.start;
  const end = before ? form.end : best.end;
  const c = makeName(text, form, pattern, start, end, best.start, best.end, false);
  if (!c) return null;
  c.readings = readings.map((r) => r.name);
  c.readingSpans = readings.map((r) => [r.start, r.end]);
  return c;
}

// A branch is not the company: `"Swedbank" AS Valmieras filiāle`, `Luminor
// Bank AS Latvijas filiāle`, `If P&C Insurance AS Latvijas filiāle`. The
// register keeps branches as separate entities without a legal form key, so
// such a candidate could only resolve to the wrong entity (often the removed
// Latvian predecessor). Up to two capitalised words may stand between.
const BRANCH_RE = new RegExp(
  `${GAP_CLASS}{1,3}(?:[\\p{Lu}][\\p{L}\\p{M}-]{1,30}${GAP_CLASS}{1,3}){0,2}(?:[Ff]ili[aā]l|[Pp][aā]rst[aā]vniec[iī]b|FILI[AĀ]L)`,
  'yu',
);

function followedByBranch(text, end) {
  BRANCH_RE.lastIndex = end;
  return BRANCH_RE.test(text);
}

/** For `SIA "Izdevniecība "Dienas bizness""` the inner name, which is what the register's short name often keeps. */
function innerQuotedName(text, nameStart, nameEnd) {
  for (let i = nameStart; i < nameEnd; i++) {
    if (!quoteFamily(text.charCodeAt(i))) continue;
    const q = quoteAt(text, i);
    const role = quoteRole(text, q);
    if (role !== OPENS && role !== EITHER) continue;
    const close = findClosingQuote(text, q);
    if (!close || close.start + close.len > nameEnd) return null;
    const inner = cleanName(text.slice(q.start + q.len, close.start));
    return inner && hasWordChar(inner) && normalizeName(inner).length >= 2 ? { name: inner, start: q.start + q.len, end: close.start } : null;
  }
  return null;
}

function withInnerVariant(text, c) {
  if (!c) return c;
  const inner = innerQuotedName(text, c.nameStart, c.nameEnd);
  if (inner && inner.name !== c.name) {
    c.readings.push(inner.name);
    c.readingSpans.push([inner.start, inner.end]);
  }
  return c;
}

/** Registration numbers: exactly 11 digits, optional LV prefix, not part of a longer number, IBAN, phone or decimal. */
function findCodes(text, out, state) {
  const DIGITS = /[0-9]{11,}/g; // a run of 11 or more; longer runs are rejected below
  let m;
  let runs = 0;
  while ((m = DIGITS.exec(text)) !== null) {
    if (++runs > MAX_OCCURRENCES) {
      state.truncated = true;
      break;
    }
    if (m[0].length !== 11) continue;
    const s = m.index;
    const e = s + 11;
    const code = m[0];
    if (!isCompanyRegcode(code)) continue;
    let start = s;
    let prefixed = false;
    const before = s > 0 ? text.charCodeAt(s - 1) : -1;
    if (before !== -1 && isWordChar(before)) {
      // only the VAT prefix "LV" may touch the digits
      if (text.charCodeAt(s - 1) === 0x56 && text.charCodeAt(s - 2) === 0x4c && (s - 2 === 0 || !isWordChar(text.charCodeAt(s - 3)))) {
        start = s - 2;
        prefixed = true;
      } else continue;
    } else if (before === 0x20 || before === 0xa0) {
      // "LV 40003032949"
      if (text.charCodeAt(s - 2) === 0x56 && text.charCodeAt(s - 3) === 0x4c && (s - 3 === 0 || !isWordChar(text.charCodeAt(s - 4)))) {
        start = s - 3;
        prefixed = true;
      }
    } else if (before === 0x2b) {
      continue; // +40..., an international phone number
    } else if ((before === 0x2e || before === 0x2c || before === 0x2d || before === 0x2f) && s >= 2 && isDigit(text.charCodeAt(s - 2))) {
      continue; // 1.40003032949, 12-40003032949, 3/40003032949: part of a longer number
    }
    const after = e < text.length ? text.charCodeAt(e) : -1;
    if (after !== -1 && isWordChar(after)) continue;
    if ((after === 0x2e || after === 0x2c || after === 0x2d || after === 0x2f) && e + 1 < text.length && isDigit(text.charCodeAt(e + 1))) continue;
    out.push({ kind: 'code', code, prefixed, confidence: 'high', pattern: 'code', start, end: e });
  }
}

/**
 * Scan text for company candidates.
 *
 * @param {string} text Text of a page or a part of it. Blocks (paragraphs,
 *   table cells, list items, headings) separated by BLOCK_SEPARATOR, <br> as
 *   LINE_SEPARATOR; inline elements joined without a separator.
 * @param {object} [options] Overrides of DEFAULTS.
 * @returns {{
 *   candidates: Array<object>,
 *   codes: string[],
 *   names: Array<{form: string, name: string}>,
 *   truncated: {text: boolean, codes: boolean, names: boolean, candidates: boolean}
 * }}
 *   `candidates` sorted by position and not overlapping. `codes` and `names`
 *   are the distinct values, ready for the resolve request (high-confidence
 *   names first). Never throws; any input that is not a string gives an empty
 *   result.
 */
export function detect(text, options) {
  const opts = { ...DEFAULTS, ...(options && typeof options === 'object' ? options : {}) };
  const result = { candidates: [], codes: [], names: [], truncated: { text: false, codes: false, names: false, candidates: false } };
  if (typeof text !== 'string' || text.length === 0) return result;
  try {
    if (text.length > opts.maxTextLength) {
      text = text.slice(0, Math.max(0, opts.maxTextLength));
      result.truncated.text = true;
    }
    return collect(text, opts, result);
  } catch {
    // A bug must never break the page. Return what is safe: nothing.
    return { candidates: [], codes: [], names: [], truncated: result.truncated };
  }
}

/**
 * Candidates only: detect(text, options).candidates.
 * @param {string} text
 * @param {object} [options]
 */
export function findCandidates(text, options) {
  return detect(text, options).candidates;
}

/** The key under which the server answers a candidate: the code, or form + normalised name. */
export function candidateKey(c) {
  if (!c) return '';
  return c.kind === 'code' ? 'code:' + c.code : readingKey(c.form, c.name);
}

/** The key of one (form, name) pair as the server sees it. */
export function readingKey(form, name) {
  return 'name:' + form + ':' + normalizeName(name);
}

function collect(text, opts, result) {
  const high = [];
  const low = [];
  const state = { truncated: false };
  findCodes(text, high, state);
  for (const form of findForms(text, state)) {
    const quoted = withInnerVariant(text, formThenQuoted(text, form) || quotedThenForm(text, form));
    if (quoted) {
      if (!followedByBranch(text, quoted.end)) high.push(quoted);
      continue;
    }
    if (!opts.includeLow) continue;
    const unquoted = formThenWords(text, form) || wordsThenForm(text, form);
    if (unquoted && !followedByBranch(text, unquoted.end)) low.push(unquoted);
  }

  // Non-overlapping: high confidence first (earliest start wins), then low
  // confidence candidates that touch none of them.
  const chosen = pickNonOverlapping(high, []);
  const all = pickNonOverlapping(low, chosen);
  if (state.truncated) result.truncated.candidates = true;

  // Caps on distinct values; high-confidence names are admitted first.
  const codeKeys = new Set();
  const nameKeys = new Map();
  for (const c of all) {
    if (c.kind !== 'code') continue;
    if (codeKeys.has(c.code)) continue;
    if (codeKeys.size >= opts.maxCodes) {
      result.truncated.codes = true;
      continue;
    }
    codeKeys.add(c.code);
  }
  // A name candidate is admitted when all its readings fit in the request.
  const admittedNames = new Set();
  for (const confidence of ['high', 'low']) {
    for (const c of all) {
      if (c.kind !== 'name' || c.confidence !== confidence) continue;
      const keys = c.readings.map((r) => readingKey(c.form, r));
      const missing = [...new Set(keys.filter((k) => !nameKeys.has(k)))];
      if (nameKeys.size + missing.length > opts.maxNames) {
        result.truncated.names = true;
        continue;
      }
      c.readings.forEach((r, i) => {
        if (!nameKeys.has(keys[i])) nameKeys.set(keys[i], { form: c.form, name: r });
      });
      admittedNames.add(c);
    }
  }
  for (const c of all) {
    const admitted = c.kind === 'code' ? codeKeys.has(c.code) : admittedNames.has(c);
    if (!admitted) continue;
    if (result.candidates.length >= opts.maxCandidates) {
      result.truncated.candidates = true;
      break;
    }
    result.candidates.push(c);
  }
  result.codes = [...codeKeys];
  result.names = [...nameKeys.values()];
  return result;
}

function pickNonOverlapping(list, already) {
  const sorted = [...list].sort((a, b) => a.start - b.start || b.end - a.end);
  const taken = [...already].sort((a, b) => a.start - b.start);
  const out = [...taken];
  let lastEnd = -1;
  let t = 0;
  for (const c of sorted) {
    if (c.start < lastEnd) continue;
    while (t < taken.length && taken[t].end <= c.start) t++;
    if (t < taken.length && taken[t].start < c.end) continue;
    out.push(c);
    lastEnd = c.end;
  }
  return out.sort((a, b) => a.start - b.start);
}
