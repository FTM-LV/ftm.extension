// The card on the page: one host element with a closed shadow root, added to
// <html> (never inside the page's own content) only while the card is shown
// and removed when it closes. The page's styles cannot reach inside, and its
// scripts cannot read the card. The card never traps the pointer: it is not
// modal, takes no focus, and closes when the pointer leaves it, on scroll or
// on Escape (content.js decides when).

import { tokensCss, CARD_CSS } from '../shared/card-style.js';

const WIDTH = 360;
const MARGIN = 8;
const GAP = 6;

// The host's own box. Inline and !important, so page rules for unknown
// elements or for `html > *` cannot move, hide or restyle it.
const HOST_STYLE = {
  all: 'initial',
  position: 'fixed',
  'z-index': '2147483647',
  display: 'block',
  margin: '0',
  padding: '0',
  border: '0',
  inset: 'auto',
  width: 'auto',
  height: 'auto',
  transform: 'none',
  opacity: '1',
  visibility: 'visible',
  'pointer-events': 'auto',
};

const POP_CSS = `
:host { all: initial; }
.pop {
  box-sizing: border-box;
  width: ${WIDTH}px;
  max-width: calc(100vw - ${2 * MARGIN}px);
  overflow: auto;
  overscroll-behavior: contain;
  padding: 14px 16px 16px;
  border: 1px solid var(--fc-border);
  border-radius: 2px;
  background: var(--fc-surface);
  box-shadow: var(--fc-shadow);
  font-size: 14px;
}
/* The actions are one row whatever the monitoring state, so the card's box,
   which the page can measure, does not depend on it; on a very narrow window
   the labels after the first are cut rather than wrapped. */
.pop .fc-actions { flex-wrap: nowrap; }
.pop .fc-actions > * + * { min-width: 0; overflow: hidden; white-space: nowrap; }
.pop a.fc-watch { text-decoration: none; }
.pop a.fc-watch:hover { text-decoration: underline; }
/* When the card has to scroll, its actions (and the monitoring line under them) stay in view. */
.pop .fc-foot {
  position: sticky;
  bottom: -16px;
  margin: 0.85em -16px -16px;
  padding: 10px 16px 14px;
  background: var(--fc-surface);
}
`;

export class CardHost {
  /** @param {Document} doc */
  constructor(doc) {
    this.doc = doc;
    this.host = null;
    this.pop = null;
    this.sheet = null;
  }

  get open() {
    return Boolean(this.host && this.host.isConnected);
  }

  /**
   * Show `content` next to `anchor` (the client rectangle of the line the
   * pointer is on), below it when there is room, otherwise above.
   * @param {HTMLElement} content
   * @param {DOMRect} anchor
   * @param {string} label accessible name
   */
  show(content, anchor, label) {
    if (!this.open) this.create();
    this.pop.replaceChildren(content);
    this.pop.setAttribute('aria-label', label);
    this.anchor = anchor;
    this.place();
  }

  /** Replace the content, keeping the position rules (the card grows when its figures arrive). */
  update(content) {
    if (!this.open) return;
    this.pop.replaceChildren(content);
    this.place();
  }

  hide() {
    if (this.host) this.host.remove();
    this.host = null;
    this.pop = null;
  }

  /** True when a viewport point is over the card. */
  contains(x, y) {
    if (!this.open) return false;
    const r = this.host.getBoundingClientRect();
    return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  }

  create() {
    const doc = this.doc;
    const host = doc.createElement('ftm-card');
    for (const [property, value] of Object.entries(HOST_STYLE)) host.style.setProperty(property, value, 'important');
    host.style.setProperty('top', '0px', 'important');
    host.style.setProperty('left', '0px', 'important');
    host.style.setProperty('visibility', 'hidden', 'important');
    const shadow = host.attachShadow({ mode: 'closed' });
    if (!this.sheet) {
      // A constructed stylesheet: not an inline <style>, so a page's CSP does not block it.
      this.sheet = new (doc.defaultView.CSSStyleSheet)();
      this.sheet.replaceSync(tokensCss(':host') + POP_CSS + CARD_CSS);
    }
    shadow.adoptedStyleSheets = [this.sheet];
    const pop = doc.createElement('div');
    pop.className = 'pop';
    pop.setAttribute('role', 'dialog');
    shadow.append(pop);
    // Clicks inside the card are the card's business: the page does not see them bubble.
    for (const type of ['click', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'keydown']) {
      shadow.addEventListener(type, (event) => event.stopPropagation());
    }
    (doc.documentElement || doc.body).append(host);
    this.host = host;
    this.pop = pop;
  }

  // Below the line the pointer is on when the card fits there, otherwise
  // above it; when it fits on neither side it takes the larger one and
  // scrolls inside. It never covers the line being read.
  place() {
    const win = this.doc.defaultView;
    const vw = win.innerWidth;
    const vh = win.innerHeight;
    const a = this.anchor;
    this.pop.style.maxHeight = 'none';
    const box = this.host.getBoundingClientRect();
    const width = box.width;
    const height = box.height;
    const below = vh - a.bottom - GAP - MARGIN;
    const above = a.top - GAP - MARGIN;
    let top;
    let room = height;
    if (height <= below) top = a.bottom + GAP;
    else if (height <= above) top = a.top - GAP - height;
    else if (below >= above) {
      room = Math.max(120, below);
      top = a.bottom + GAP;
    } else {
      room = Math.max(120, above);
      top = a.top - GAP - room;
    }
    if (room < height) this.pop.style.maxHeight = `${Math.floor(room)}px`;
    const left = Math.min(Math.max(MARGIN, a.left), Math.max(MARGIN, vw - MARGIN - width));
    this.host.style.setProperty('top', `${Math.round(top)}px`, 'important');
    this.host.style.setProperty('left', `${Math.round(left)}px`, 'important');
    this.host.style.setProperty('visibility', 'visible', 'important');
  }
}
