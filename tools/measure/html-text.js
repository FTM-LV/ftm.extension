// Text of a saved HTML page, for measurement only (the extension reads the
// live DOM instead). Imitates what the interface passes to detect(): text
// nodes joined as they are, BLOCK_SEPARATOR at block element boundaries,
// LINE_SEPARATOR for <br>; script, style, form fields and hidden elements
// left out. Optionally leaves out the page's own chrome (header, footer, nav,
// aside), which the site measurement reports both ways.

import { BLOCK_SEPARATOR, LINE_SEPARATOR } from '../../src/detect.js';

const RAW_TEXT = new Set(['script', 'style', 'noscript', 'template', 'svg', 'math', 'iframe', 'object', 'textarea', 'select', 'head', 'title', 'canvas', 'video', 'audio']);
const BLOCK = new Set([
  'address', 'article', 'aside', 'blockquote', 'body', 'button', 'caption', 'dd', 'details', 'dialog', 'div', 'dl', 'dt', 'fieldset',
  'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hgroup', 'hr', 'html', 'li', 'main',
  'nav', 'ol', 'p', 'pre', 'section', 'summary', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'ul', 'option', 'img',
  'input', 'label', 'legend', 'menu',
]);
const CHROME = new Set(['header', 'footer', 'nav', 'aside']);
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);

const NAMED = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00A0', shy: '\u00AD', ndash: '–', mdash: '—', hellip: '…',
  laquo: '«', raquo: '»', ldquo: '“', rdquo: '”', bdquo: '„', lsquo: '‘', rsquo: '’', sbquo: '‚', copy: '©', reg: '®',
  trade: '™', euro: '€', bull: '•', middot: '·', deg: '°', times: '×', thinsp: ' ', ensp: ' ', emsp: ' ',
  zwnj: '\u200C', zwj: '\u200D', lrm: '‎', rlm: '‏', prime: '′', Prime: '″', sect: '§', para: '¶', iexcl: '¡',
  aacute: 'á', eacute: 'é', iacute: 'í', oacute: 'ó', uacute: 'ú', auml: 'ä', ouml: 'ö', uuml: 'ü', szlig: 'ß', ccedil: 'ç',
  Scaron: 'Š', scaron: 'š', Zcaron: 'Ž', zcaron: 'ž', rarr: '→', larr: '←', minus: '−', frac12: '½', NewLine: '\n', Tab: '\t',
};

export function decodeEntities(s) {
  if (s.indexOf('&') < 0) return s;
  return s.replace(/&(#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|[A-Za-z][A-Za-z0-9]{1,31});?/g, (m, body) => {
    if (body[0] === '#') {
      const n = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      if (!Number.isFinite(n) || n <= 0 || n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff)) return '�';
      return String.fromCodePoint(n);
    }
    return Object.prototype.hasOwnProperty.call(NAMED, body) ? NAMED[body] : m;
  });
}

function isHidden(attrs) {
  if (/\bhidden\b(?!\s*=\s*["']?false)/i.test(attrs.replace(/"[^"]*"|'[^']*'/g, ''))) return true;
  if (/aria-hidden\s*=\s*["']?true/i.test(attrs)) return true;
  if (/style\s*=\s*["'][^"']*(display\s*:\s*none|visibility\s*:\s*hidden)/i.test(attrs)) return true;
  return false;
}

/**
 * @param {string} html
 * @param {{skipChrome?: boolean}} [options]
 * @returns {string} text with BLOCK_SEPARATOR / LINE_SEPARATOR
 */
export function htmlToText(html, options = {}) {
  const skipChrome = !!options.skipChrome;
  let out = '';
  let i = 0;
  const n = html.length;
  // skipping: name of the element whose content is skipped, and nesting depth of that name
  let skipName = null;
  let skipDepth = 0;
  const TAG = /<(\/?)([A-Za-z][A-Za-z0-9:-]*)([^>]*)>|<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<![^>]*>|<\?[^>]*>/g;
  let m;
  TAG.lastIndex = 0;
  const pushSep = (sep) => {
    if (out.length && out[out.length - 1] !== BLOCK_SEPARATOR) out += sep;
  };
  while ((m = TAG.exec(html)) !== null) {
    if (m.index > i && !skipName) out += decodeEntities(html.slice(i, m.index));
    i = TAG.lastIndex;
    if (!m[2]) continue; // comment, doctype, CDATA
    const closing = m[1] === '/';
    const name = m[2].toLowerCase();
    const attrs = m[3] || '';
    const selfClosing = /\/\s*$/.test(attrs) || VOID.has(name);
    if (skipName) {
      if (name === skipName) {
        if (closing) {
          skipDepth--;
          if (skipDepth === 0) {
            skipName = null;
            pushSep(BLOCK_SEPARATOR);
          }
        } else if (!selfClosing) skipDepth++;
      }
      continue;
    }
    if (!closing && RAW_TEXT.has(name)) {
      if (selfClosing) continue;
      // raw text elements: jump to the closing tag directly
      const closeRe = new RegExp('</' + name + '\\b', 'ig');
      closeRe.lastIndex = i;
      const found = closeRe.exec(html);
      if (!found) {
        i = n;
        break;
      }
      const end = html.indexOf('>', found.index);
      i = end < 0 ? n : end + 1;
      TAG.lastIndex = i;
      pushSep(BLOCK_SEPARATOR);
      continue;
    }
    if (!closing && !selfClosing && (isHidden(attrs) || (skipChrome && CHROME.has(name)))) {
      skipName = name;
      skipDepth = 1;
      pushSep(BLOCK_SEPARATOR);
      continue;
    }
    if (name === 'br') {
      out += LINE_SEPARATOR;
      continue;
    }
    if (BLOCK.has(name)) pushSep(BLOCK_SEPARATOR);
  }
  if (i < n && !skipName) out += decodeEntities(html.slice(i));
  return out;
}

/** Text for a human: separators as " | ", runs of white space as single spaces. Linear time. */
export function collapse(s) {
  const parts = s.split(/[\u2028\u2029]/);
  const out = [];
  for (const part of parts) {
    const t = part.replace(/[\s\u00A0\u00AD\u200B-\u200D\u2060\uFEFF]+/g, ' ').trim();
    if (t) out.push(t);
  }
  return out.join(' | ');
}
