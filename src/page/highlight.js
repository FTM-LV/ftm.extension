// Underlines through the CSS Custom Highlight API: the page's own elements
// are never wrapped, moved or changed. A highlight is a set of Ranges the
// browser paints; page/highlight.css says how (::highlight(ftm-company)).
//
// Hit testing for the card is one caret lookup per animation frame while the
// pointer moves: the caret position under the pointer gives a text node, a
// Map gives the underlines in that node, and only then are the underline's
// rectangles measured to be sure the pointer is on the text and not merely
// beside the end of a line.

import { locate } from './text.js';

export const HIGHLIGHT = 'ftm-company';
/** Companies the signed-in person's workspace monitors: the second underline. */
export const HIGHLIGHT_MONITORED = 'ftm-monitored';
export const HIGHLIGHT_ACTIVE = 'ftm-company-active';

/**
 * Ranges for the underlined candidates.
 * @param {Document} doc
 * @param {{starts: number[], nodes: Text[]}} map from buildText
 * @param {Array<{start: number, end: number, regcode: string}>} underline from arrange()
 * @returns {Array<{range: Range, regcode: string, nodes: Text[]}>}
 */
export function rangesFor(doc, map, underline) {
  const out = [];
  for (const u of underline) {
    const start = locate(map, u.start, false);
    const end = locate(map, u.end, true);
    if (!start || !end || end.index < start.index) continue;
    try {
      const range = doc.createRange();
      range.setStart(start.node, start.offset);
      range.setEnd(end.node, end.offset);
      if (range.collapsed) continue;
      out.push({ range, regcode: u.regcode, nodes: map.nodes.slice(start.index, end.index + 1) });
    } catch {
      // The node changed since the text was read; the next scan will see it.
    }
  }
  return out;
}

export class Underlines {
  /** @param {Window} win */
  constructor(win) {
    this.win = win;
    this.doc = win.document;
    this.items = [];
    this.byNode = new Map();
    this.supported = Boolean(win.CSS && win.CSS.highlights && typeof win.Highlight === 'function');
  }

  /**
   * Show these underlines, replacing any shown before. With `isMonitored`,
   * the items it accepts get the monitored underline instead of the plain one.
   */
  set(items, isMonitored = null) {
    this.items = items;
    this.byNode = new Map();
    for (const item of items) {
      for (const node of item.nodes) {
        let list = this.byNode.get(node);
        if (!list) this.byNode.set(node, (list = []));
        list.push(item);
      }
    }
    if (!this.supported) return;
    const monitored = isMonitored ? items.filter((i) => isMonitored(i)) : [];
    const plain = monitored.length ? items.filter((i) => !monitored.includes(i)) : items;
    for (const [name, list] of [[HIGHLIGHT, plain], [HIGHLIGHT_MONITORED, monitored]]) {
      if (list.length) this.win.CSS.highlights.set(name, new this.win.Highlight(...list.map((i) => i.range)));
      else this.win.CSS.highlights.delete(name);
    }
  }

  /** Mark one underline as the one whose card is open (a light tint), or none. */
  setActive(item) {
    if (!this.supported) return;
    if (item) this.win.CSS.highlights.set(HIGHLIGHT_ACTIVE, new this.win.Highlight(item.range));
    else this.win.CSS.highlights.delete(HIGHLIGHT_ACTIVE);
  }

  clear() {
    this.items = [];
    this.byNode = new Map();
    if (!this.supported) return;
    this.win.CSS.highlights.delete(HIGHLIGHT);
    this.win.CSS.highlights.delete(HIGHLIGHT_MONITORED);
    this.win.CSS.highlights.delete(HIGHLIGHT_ACTIVE);
  }

  /**
   * The underline under a viewport point, with the rectangle of the line the
   * point is on, or null.
   * @returns {{item: object, rect: DOMRect} | null}
   */
  hit(x, y) {
    if (!this.items.length) return null;
    const node = caretNode(this.doc, x, y);
    if (!node) return null;
    const list = this.byNode.get(node);
    if (!list) return null;
    for (const item of list) {
      const rects = item.range.getClientRects();
      for (const rect of rects) {
        if (x >= rect.left - 1 && x <= rect.right + 1 && y >= rect.top - 1 && y <= rect.bottom + 1) return { item, rect };
      }
    }
    return null;
  }

  /** The first underline of a company, for "show on page". */
  first(regcode) {
    return this.items.find((item) => item.regcode === regcode) || null;
  }
}

function caretNode(doc, x, y) {
  if (typeof doc.caretPositionFromPoint === 'function') {
    const position = doc.caretPositionFromPoint(x, y);
    return position ? position.offsetNode : null;
  }
  if (typeof doc.caretRangeFromPoint === 'function') {
    const range = doc.caretRangeFromPoint(x, y);
    return range ? range.startContainer : null;
  }
  return null;
}
