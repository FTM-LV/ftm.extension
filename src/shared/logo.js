// The FTM logo (ftm.frontend public/favicon.svg): white letters on a black
// square, drawn from the same paths so it stays sharp at any size.

const SVG_NS = 'http://www.w3.org/2000/svg';

const LETTERS = [
  ['0,0', 'M 11.890625 -110.578125 L 101.265625 -110.578125 L 101.265625 -84.0625 L 47.421875 -84.0625 L 47.421875 -65.09375 L 93.703125 -65.09375 L 93.703125 -39.703125 L 47.421875 -39.703125 L 47.421875 0 L 11.890625 0 Z'],
  ['107.209142,0', 'M 75.546875 -82.296875 L 75.546875 0 L 40.015625 0 L 40.015625 -82.296875 L 3.703125 -82.296875 L 3.703125 -110.578125 L 111.703125 -110.578125 L 111.703125 -82.296875 Z'],
  ['223.258619,0', 'M 106.890625 0 L 106.890625 -39.859375 C 106.890625 -44.785156 107.078125 -49.847656 107.453125 -55.046875 C 107.828125 -60.242188 108.226562 -64.609375 108.65625 -68.140625 C 109.082031 -71.679688 109.347656 -73.9375 109.453125 -74.90625 L 108.8125 -74.90625 L 88.40625 0 L 60.59375 0 L 40.015625 -74.734375 L 39.375 -74.734375 C 39.488281 -73.773438 39.785156 -71.550781 40.265625 -68.0625 C 40.742188 -64.582031 41.195312 -60.242188 41.625 -55.046875 C 42.050781 -49.847656 42.265625 -44.785156 42.265625 -39.859375 L 42.265625 0 L 9.640625 0 L 9.640625 -110.578125 L 59.796875 -110.578125 L 76.515625 -46.78125 L 77.15625 -46.78125 L 93.703125 -110.578125 L 142.09375 -110.578125 L 142.09375 0 Z'],
];

/**
 * The logo as an SVG element, decorative (hidden from assistive technology:
 * the text next to it names FTM).
 * @param {Document} doc
 * @param {number} size CSS pixels
 */
export function logoElement(doc, size) {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 512 512');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const square = doc.createElementNS(SVG_NS, 'rect');
  square.setAttribute('width', '512');
  square.setAttribute('height', '512');
  square.setAttribute('fill', '#000');
  svg.append(square);
  const group = doc.createElementNS(SVG_NS, 'g');
  group.setAttribute('fill', '#fff');
  group.setAttribute('transform', 'translate(26.492,323.274) scale(1.21676)');
  for (const [translate, d] of LETTERS) {
    const path = doc.createElementNS(SVG_NS, 'path');
    path.setAttribute('transform', `translate(${translate})`);
    path.setAttribute('d', d);
    group.append(path);
  }
  svg.append(group);
  return svg;
}
