// The page's visible text as one string for the detector, and the way back
// from an offset in that string to a text node (docs/detection.md 4.1).
//
// - Text nodes are joined exactly as they are: no trimming, no
//   normalisation, so every offset belongs to exactly one text node.
//   Inline elements add nothing (`SIA <b>"Rimi"</b>` reads `SIA "Rimi"`).
// - BLOCK_SEPARATOR stands where a block boundary falls between two text
//   nodes: any element whose computed display is not `inline` (or
//   `contents`), and where skipped content was. LINE_SEPARATOR stands for
//   <br>. The detector matches across neither.
// - Left out: script, style, noscript, template, svg, math, iframes and other
//   embedded content, form fields, editable areas, hidden elements (the
//   `hidden` attribute, display: none) and text whose element is
//   visibility: hidden. Shadow trees and frames are not entered (version 1
//   reads the top frame's own document only).
// - With `withoutFrame` (automatic mode), also the site's own frame: the
//   banner, navigation and footer landmarks, where a site names its
//   publisher on every page. See `isFrameLandmark`.
// - With `markFrame` (a whole-page read after a click), the frame is read
//   like everything else and its text is reported in `frame`: the runs of
//   the built text that stand inside a banner, navigation or footer
//   landmark, or inside an element whose class or id names it the footer
//   (`isNamedFooter`), so that a company named only there can be told apart.
//
// The walk yields to the page every `budgetMs` so that a long page never
// blocks it for long. It only reads the DOM; nothing is written.
//
// The DOM is reached through the plain node properties below and one
// injected `styleOf(element)`, so the tests run this on a small stand-in.

import { BLOCK_SEPARATOR, LINE_SEPARATOR } from '../detect.js';

const TEXT_NODE = 3;
const ELEMENT_NODE = 1;

/** Elements whose content is never page text. */
export const SKIPPED = new Set([
  'script', 'style', 'noscript', 'template', 'svg', 'math', 'iframe', 'frame', 'frameset', 'object', 'embed', 'canvas',
  'video', 'audio', 'picture', 'img', 'input', 'textarea', 'select', 'option', 'datalist', 'head', 'title', 'meta', 'link',
]);

// Sectioning content and the roles that make a header or footer inside them
// part of the content rather than the site's banner or footer (HTML-AAM).
const SECTIONING = new Set(['article', 'aside', 'main', 'nav', 'section']);
const SECTIONING_ROLES = new Set(['article', 'complementary', 'main', 'navigation', 'region']);
// Roles of the site's own frame.
const FRAME_ROLES = new Set(['banner', 'navigation', 'contentinfo']);

function roleOf(el) {
  const role = typeof el.getAttribute === 'function' ? el.getAttribute('role') : null;
  return role ? role.trim().toLowerCase().split(/\s+/)[0] : '';
}

/**
 * The site's own frame: a banner, navigation or footer landmark.
 *
 * - An explicit ARIA role decides: banner, navigation and contentinfo are the
 *   frame; any other role (presentation, region, …) is not.
 * - `nav` is navigation wherever it stands.
 * - `header` and `footer` are the page's banner and footer only outside
 *   sectioning content: the header of an article, or the footer of a section
 *   inside the main content, is content.
 *
 * @param {Element} el
 * @param {boolean} inSectioning an ancestor is article, aside, main, nav or
 *   section (or has one of their roles)
 */
export function isFrameLandmark(el, inSectioning) {
  const role = roleOf(el);
  if (role) return FRAME_ROLES.has(role);
  if (el.localName === 'nav') return true;
  if (el.localName === 'header' || el.localName === 'footer') return !inSectioning;
  return false;
}

// Class or id tokens that name the page's footer (docs/detection.md 4.5:
// 72 of 610 saved pages mark their footer this way only; `footer` moved 48
// company mentions out of the content there, all of them the site's own).
const FOOTER_TOKENS = new Set(['footer', 'site-footer', 'page-footer']);

/**
 * A footer marked by its class or id only (`<div id="footer">`), outside
 * sectioning content: a whole-token, case-insensitive match. Used when a
 * click reads the whole page, never to leave text out.
 *
 * @param {Element} el
 * @param {boolean} inSectioning as for isFrameLandmark
 */
export function isNamedFooter(el, inSectioning) {
  if (inSectioning || typeof el.getAttribute !== 'function') return false;
  const id = (el.getAttribute('id') || '').trim().toLowerCase();
  if (FOOTER_TOKENS.has(id)) return true;
  for (const token of (el.getAttribute('class') || '').toLowerCase().split(/\s+/)) if (FOOTER_TOKENS.has(token)) return true;
  return false;
}

function isSectioning(el) {
  const role = roleOf(el);
  return role ? SECTIONING_ROLES.has(role) : SECTIONING.has(el.localName);
}

/**
 * @param {Node} root usually document.body
 * @param {{
 *   styleOf: (el: Element) => {display: string, visibility: string},
 *   maxLength?: number,
 *   budgetMs?: number,
 *   now?: () => number,
 *   pause?: () => Promise<void>,
 *   skip?: (el: Element) => boolean,
 *   withoutFrame?: boolean,
 *   markFrame?: boolean,
 *   namedFooters?: boolean,
 * }} env
 *   `withoutFrame`: leave out the banner, navigation and footer landmarks
 *   (automatic mode). When `root` is a main landmark, everything in it
 *   counts as sectioning content. `markFrame`: read them, and say where
 *   their text is (`frame`); footers named by class or id count too unless
 *   `namedFooters` is false (the measurement compares both).
 * @returns {Promise<{text: string, starts: number[], nodes: Text[], truncated: boolean,
 *   frame: Array<[number, number]>,
 *   elements: number, slices: number, sliceMs: number[], longestSliceMs: number, totalMs: number}>}
 *   `frame`: with `markFrame`, the [start, end) runs of `text` inside the
 *   frame, in order; otherwise empty. `sliceMs`: how long each slice ran, in order.
 */
export async function buildText(root, env) {
  const styleOf = env.styleOf;
  const maxLength = env.maxLength ?? 500000;
  const budget = env.budgetMs ?? 8;
  const now = env.now ?? (() => Date.now());
  const pause = env.pause ?? (() => Promise.resolve());
  const skip = env.skip ?? (() => false);
  const withoutFrame = Boolean(env.withoutFrame);
  const markFrame = Boolean(env.markFrame) && !withoutFrame;
  const namedFooters = markFrame && env.namedFooters !== false;

  const parts = [];
  const starts = [];
  const nodes = [];
  const frame = [];
  let length = 0;
  let pending = '';
  let truncated = false;
  let elements = 0;

  const separate = (separator) => {
    if (length === 0) return;
    if (separator === BLOCK_SEPARATOR || !pending) pending = separator;
  };

  const started = now();
  let sliceStart = started;
  let longest = 0;
  let slices = 1;
  const sliceMs = [];
  let steps = 0;

  const rootStyle = root && root.nodeType === ELEMENT_NODE ? styleOf(root) : null;
  const rootSectioning = Boolean(root && root.nodeType === ELEMENT_NODE && isSectioning(root));
  const stack = [{ el: root, block: false, visible: !rootStyle || rootStyle.visibility !== 'hidden', sectioning: rootSectioning, frame: false }];
  let current = root ? root.firstChild : null;

  walk: while (stack.length) {
    if (++steps % 16 === 0) {
      const elapsed = now() - sliceStart;
      if (elapsed >= budget) {
        longest = Math.max(longest, elapsed);
        sliceMs.push(elapsed);
        await pause();
        sliceStart = now();
        slices++;
      }
    }
    if (current) {
      const node = current;
      current = node.nextSibling;
      if (node.nodeType === TEXT_NODE) {
        const data = node.data;
        if (!data || !stack[stack.length - 1].visible) continue;
        if (pending) {
          parts.push(pending);
          length += 1;
          pending = '';
        }
        const room = maxLength - length;
        if (room <= 0) {
          truncated = true;
          break walk;
        }
        const piece = data.length > room ? data.slice(0, room) : data;
        starts.push(length);
        nodes.push(node);
        parts.push(piece);
        if (markFrame && stack[stack.length - 1].frame) {
          const last = frame[frame.length - 1];
          if (last && last[1] === length) last[1] += piece.length;
          else frame.push([length, length + piece.length]);
        }
        length += piece.length;
        if (piece.length < data.length) {
          truncated = true;
          break walk;
        }
        continue;
      }
      if (node.nodeType !== ELEMENT_NODE) continue;
      elements++;
      const name = node.localName;
      if (name === 'br') {
        separate(LINE_SEPARATOR);
        continue;
      }
      const parent = stack[stack.length - 1];
      const isFrame = (withoutFrame || markFrame) && !parent.frame && (isFrameLandmark(node, parent.sectioning) || (namedFooters && isNamedFooter(node, parent.sectioning)));
      if (SKIPPED.has(name) || node.hidden || skip(node) || isEditable(node) || (withoutFrame && isFrame)) {
        separate(BLOCK_SEPARATOR);
        continue;
      }
      const style = styleOf(node);
      if (!style || style.display === 'none') {
        separate(BLOCK_SEPARATOR);
        continue;
      }
      const block = style.display !== 'inline' && style.display !== 'contents';
      if (block) separate(BLOCK_SEPARATOR);
      if (node.firstChild) {
        stack.push({ el: node, block, visible: style.visibility !== 'hidden' && style.visibility !== 'collapse', sectioning: parent.sectioning || isSectioning(node), frame: parent.frame || isFrame });
        current = node.firstChild;
      } else if (block) separate(BLOCK_SEPARATOR);
      continue;
    }
    const done = stack.pop();
    if (done.block) separate(BLOCK_SEPARATOR);
    current = stack.length ? done.el.nextSibling : null;
  }

  const end = now();
  longest = Math.max(longest, end - sliceStart);
  sliceMs.push(end - sliceStart);
  return { text: parts.join(''), starts, nodes, truncated, frame, elements, slices, sliceMs, longestSliceMs: longest, totalMs: end - started };
}

/**
 * Whether an offset of the built text stands inside the site's frame.
 * @param {Array<[number, number]>} frame runs from buildText (`markFrame`)
 * @param {number} offset
 */
export function inFrame(frame, offset) {
  let lo = 0;
  let hi = frame.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (offset < frame[mid][0]) hi = mid - 1;
    else if (offset >= frame[mid][1]) lo = mid + 1;
    else return true;
  }
  return false;
}

// An editing area: the attribute marks where it starts; isContentEditable says whether it is on.
function isEditable(el) {
  if (typeof el.hasAttribute === 'function' && !el.hasAttribute('contenteditable')) return false;
  return el.isContentEditable !== false;
}

/**
 * The text node and the offset in it for an offset in the built text.
 *
 * A start offset that falls where one node ends and the next begins belongs
 * to the next node; an end offset there belongs to the node that ends. So a
 * candidate never starts or ends in an empty corner of a neighbour.
 *
 * @param {{starts: number[], nodes: Text[]}} map
 * @param {number} offset
 * @param {boolean} isEnd true for an exclusive end offset
 * @returns {{node: Text, offset: number, index: number} | null} null when the offset is
 *   outside every node (a separator) or the node has since got shorter.
 */
export function locate(map, offset, isEnd) {
  const { starts, nodes } = map;
  let lo = 0;
  let hi = starts.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (isEnd ? starts[mid] < offset : starts[mid] <= offset) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  if (found < 0) return null;
  const node = nodes[found];
  const local = offset - starts[found];
  const length = node.data.length;
  if (local < 0 || local > length || (!isEnd && local === length)) return null;
  return { node, offset: local, index: found };
}
