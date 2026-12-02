// A small stand-in for the DOM: enough for page/text.js (node properties
// and a computed style per element) and shared/card-view.js (building
// elements). Not a browser; the browser tests cover the real thing.

class Node {
  constructor(doc) {
    this.ownerDocument = doc;
    this.parentNode = null;
    this.childNodes = [];
  }
  get firstChild() {
    return this.childNodes[0] || null;
  }
  get nextSibling() {
    if (!this.parentNode) return null;
    const siblings = this.parentNode.childNodes;
    return siblings[siblings.indexOf(this) + 1] || null;
  }
  append(...items) {
    for (const item of items) {
      const node = typeof item === 'string' ? this.ownerDocument.createTextNode(item) : item;
      if (node.parentNode) node.parentNode.childNodes.splice(node.parentNode.childNodes.indexOf(node), 1);
      node.parentNode = this;
      this.childNodes.push(node);
    }
  }
  replaceChildren(...items) {
    for (const child of this.childNodes) child.parentNode = null;
    this.childNodes = [];
    this.append(...items);
  }
  get textContent() {
    return this.childNodes.map((c) => c.textContent).join('');
  }
  set textContent(value) {
    this.replaceChildren(String(value));
  }
}

export class Text extends Node {
  constructor(doc, data) {
    super(doc);
    this.nodeType = 3;
    this.data = data;
  }
  get textContent() {
    return this.data;
  }
}

export class Element extends Node {
  constructor(doc, localName, style = {}) {
    super(doc);
    this.nodeType = 1;
    this.localName = localName;
    this.attributes = new Map();
    this.style = { display: 'inline', visibility: 'visible', ...style };
    this.hidden = false;
    this.className = '';
    this.id = '';
    this.title = '';
    this.dataset = {};
    this.listeners = [];
  }
  addEventListener(type, fn) {
    this.listeners.push([type, fn]);
  }
  /** Test only: call this element's listeners for `type` with `event`. */
  dispatch(type, event = {}) {
    for (const [t, fn] of this.listeners) if (t === type) fn({ type, isTrusted: true, ...event });
  }
  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }
  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }
  hasAttribute(name) {
    return this.attributes.has(name);
  }
  get isContentEditable() {
    const value = this.getAttribute('contenteditable');
    return value !== null && value !== 'false';
  }
  get childElementCount() {
    return this.childNodes.filter((c) => c.nodeType === 1).length;
  }
  get children() {
    return this.childNodes.filter((c) => c.nodeType === 1);
  }
  /** Descendant elements whose class list holds `name`. */
  byClass(name) {
    const out = [];
    const walk = (node) => {
      for (const child of node.children) {
        if (` ${child.className} `.includes(` ${name} `)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
  byTag(tag) {
    const out = [];
    const walk = (node) => {
      for (const child of node.children) {
        if (child.localName === tag) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
}

export class Document {
  createElement(name) {
    return new Element(this, name, BLOCKS.has(name) ? { display: 'block' } : {});
  }
  createElementNS(ns, name) {
    return new Element(this, name);
  }
  createTextNode(data) {
    return new Text(this, data);
  }
}

const BLOCKS = new Set(['p', 'div', 'li', 'ul', 'td', 'tr', 'table', 'h1', 'h2', 'h3', 'section', 'article', 'header', 'footer', 'main', 'body', 'blockquote', 'dl', 'dt', 'dd']);

/**
 * h('p', {style, hidden, attrs}, 'text', h('b', {}, 'more'))
 * Element defaults: block display for block tags, inline otherwise.
 */
export function h(doc, tag, props = {}, ...children) {
  const el = doc.createElement(tag);
  if (props.style) Object.assign(el.style, props.style);
  if (props.hidden) el.hidden = true;
  for (const [k, v] of Object.entries(props.attrs || {})) el.setAttribute(k, v);
  el.append(...children);
  return el;
}

/** The computed style the text builder asks for. */
export const styleOf = (el) => el.style;
