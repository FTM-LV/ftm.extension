// The look of the company card, shared by the card in the page (inside a
// closed shadow root) and the side panel. Colours, type and corners follow
// ftm.lv (ftm.frontend app/assets/css/main.css): monospace for data and
// controls, a proportional face for sentences, 2 px corners, the site's
// light and dark palettes, every pair at WCAG AA contrast or better.
//
// Sizes are in em so that the card scales with the font size it is given:
// a fixed 14 px in a page (a page may set any root size), rem-based in the
// panel (follows the person's text size and zoom).

/**
 * The colour tokens, for a selector (`:host` in the page, `:root` in the panel).
 * Light first; dark when the system asks for it.
 */
export function tokensCss(selector) {
  return `
${selector} {
  --fc-surface: #ffffff;
  --fc-surface-low: #f5f6fc;
  --fc-surface-high: #eef1fb;
  --fc-text: #24292f;
  --fc-muted: #57606a;
  --fc-border: #d8d3ca;
  --fc-outline: #6e7781;
  --fc-primary: #0860ca;
  --fc-on-primary: #ffffff;
  --fc-primary-hover: #0550ae;
  --fc-primary-soft: #ddf4ff;
  --fc-on-primary-soft: #0550ae;
  --fc-tonal: #eef1f4;
  --fc-tonal-hover: #e1e5ea;
  --fc-on-tonal: #24292f;
  --fc-good: #1a7f37;
  --fc-good-soft: #dafbe1;
  --fc-on-good-soft: #116329;
  --fc-bad: #cf222e;
  --fc-bad-soft: #ffebe9;
  --fc-on-bad-soft: #a40e26;
  --fc-warn-soft: #fff8c5;
  --fc-on-warn-soft: #633c01;
  --fc-shadow: 0 8px 28px rgb(0 0 0 / 0.16), 0 1px 2px rgb(0 0 0 / 0.08);
  --fc-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', 'Courier New', monospace;
  --fc-sans: ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, 'Noto Sans', sans-serif;
  color-scheme: light;
}
@media (prefers-color-scheme: dark) {
  ${selector} {
    --fc-surface: #111526;
    --fc-surface-low: #0d101e;
    --fc-surface-high: #192136;
    --fc-text: #f0f6fc;
    --fc-muted: #b1bac4;
    --fc-border: #30363d;
    --fc-outline: #8c959f;
    --fc-primary: #58a6ff;
    --fc-on-primary: #0d1117;
    --fc-primary-hover: #79c0ff;
    --fc-primary-soft: #0d419d;
    --fc-on-primary-soft: #cae8ff;
    --fc-tonal: #30363d;
    --fc-tonal-hover: #3d444d;
    --fc-on-tonal: #f0f6fc;
    --fc-good: #3fb950;
    --fc-good-soft: #1b4721;
    --fc-on-good-soft: #aff5b4;
    --fc-bad: #ff7b72;
    --fc-bad-soft: #5c1e24;
    --fc-on-bad-soft: #ffdcd7;
    --fc-warn-soft: #4d2d00;
    --fc-on-warn-soft: #ffe17a;
    --fc-shadow: 0 8px 28px rgb(0 0 0 / 0.5), 0 0 0 1px rgb(255 255 255 / 0.04);
    color-scheme: dark;
  }
}
@media (prefers-contrast: more) {
  ${selector} { --fc-border: #80878f; --fc-muted: #3d444d; }
}
@media (prefers-contrast: more) and (prefers-color-scheme: dark) {
  ${selector} { --fc-border: #6e7681; --fc-muted: #d1d9e0; }
}`;
}

/** The card's own rules. Every class starts with `fc-`. */
export const CARD_CSS = `
.fc {
  box-sizing: border-box;
  color: var(--fc-text);
  font-family: var(--fc-mono);
  font-size: 1em;
  line-height: 1.4;
  letter-spacing: 0.01em;
  text-align: start;
  -webkit-font-smoothing: antialiased;
}
.fc *, .fc *::before, .fc *::after { box-sizing: border-box; }
.fc :is(h2, h3, h4, p, dl, dt, dd) { margin: 0; padding: 0; font-size: inherit; font-weight: inherit; }
.fc-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.75em;
}
.fc-head-main { min-width: 0; }
.fc-mark { flex: none; display: inline-flex; margin-top: 0.1em; }
.fc-mark svg { border-radius: 2px; }
@media (prefers-color-scheme: dark) {
  .fc-mark svg { outline: 1px solid rgb(255 255 255 / 0.22); }
}
.fc-title {
  font-size: 1.0714em;
  font-weight: 650;
  line-height: 1.3;
  overflow-wrap: anywhere;
}
.fc .fc-title { font-size: 1.0714em; font-weight: 650; }
.fc-meta {
  margin-top: 0.2em;
  color: var(--fc-muted);
  font-size: 0.8571em;
  overflow-wrap: anywhere;
}
.fc-status-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.35em 0.75em;
  margin-top: 0.5em;
}
.fc .fc-code {
  margin-left: auto;
  color: var(--fc-muted);
  font-size: 0.8571em;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.03em;
}
.fc-status {
  display: inline-flex;
  align-items: center;
  gap: 0.45em;
  padding: 0.1em 0.5em;
  border-radius: 2px;
  font-size: 0.8571em;
  font-weight: 600;
}
.fc-status::before {
  content: '';
  width: 0.5em;
  height: 0.5em;
  border-radius: 50%;
  background: currentColor;
  flex: none;
}
.fc-status--active { background: var(--fc-good-soft); color: var(--fc-on-good-soft); }
.fc-status--removed { background: var(--fc-bad-soft); color: var(--fc-on-bad-soft); }
.fc-facts {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 0.3em 0.9em;
  margin-top: 0.7em;
  font-size: 0.8571em;
  line-height: 1.4;
}
.fc-facts dt { color: var(--fc-muted); }
.fc-facts dd { overflow-wrap: anywhere; font-family: var(--fc-sans); letter-spacing: 0; }
.fc-clamp {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  overflow: hidden;
}
.fc-section {
  margin-top: 0.75em;
  padding-top: 0.65em;
  border-top: 1px solid var(--fc-border);
}
.fc .fc-section-title {
  color: var(--fc-muted);
  font-size: 0.8571em;
  font-weight: 600;
}
.fc-section-title .fc-year { color: var(--fc-text); }
.fc-grid {
  display: grid;
  /* Two columns at normal sizes; one when the text is large (200 % text or zoom), so no amount is cut. */
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 10em), 1fr));
  gap: 1px;
  margin-top: 0.45em;
  border: 1px solid var(--fc-border);
  border-radius: 2px;
  background: var(--fc-border);
  overflow: hidden;
}
.fc-tile {
  min-width: 0;
  padding: 0.35em 0.6em 0.4em;
  background: var(--fc-surface-low);
}
.fc-tile dt {
  color: var(--fc-muted);
  font-size: 0.7857em;
  line-height: 1.3;
}
.fc .fc-tile dd {
  margin-top: 0.1em;
  font-size: 1em;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
.fc-tile--wide { grid-column: 1 / -1; }
.fc .fc-neg { color: var(--fc-bad); }
.fc-ratios {
  display: grid;
  gap: 0.15em;
  margin-top: 0.5em;
  font-size: 0.8571em;
}
.fc-ratios > div {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 0.75em;
  min-width: 0;
}
.fc-ratios dt { color: var(--fc-muted); min-width: 0; }
.fc .fc-ratios dd { font-weight: 600; font-variant-numeric: tabular-nums; white-space: nowrap; text-align: end; }
.fc-note {
  margin-top: 0.5em;
  padding: 0.45em 0.6em;
  border-radius: 2px;
  background: var(--fc-warn-soft);
  color: var(--fc-on-warn-soft);
  font-family: var(--fc-sans);
  font-size: 0.8571em;
  line-height: 1.45;
  letter-spacing: 0;
}
.fc-note a { color: inherit; font-weight: 600; text-decoration: underline; text-underline-offset: 0.15em; }
.fc-tax {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.2em 1em;
}
.fc .fc-tax-value { font-weight: 650; font-variant-numeric: tabular-nums; }
.fc-tax-extra {
  width: 100%;
  color: var(--fc-muted);
  font-size: 0.8571em;
}
.fc-line {
  margin-top: 0.75em;
  color: var(--fc-muted);
  font-family: var(--fc-sans);
  font-size: 0.8571em;
  letter-spacing: 0;
}
.fc-line--error { padding: 0.45em 0.6em; border-radius: 2px; background: var(--fc-bad-soft); color: var(--fc-on-bad-soft); }
.fc-foot { margin-top: 0.85em; }
.fc-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5em;
}
.fc-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.35em;
  min-height: 2.3em;
  padding: 0.3em 0.85em;
  border: 1px solid transparent;
  border-radius: 2px;
  font: inherit;
  font-size: 0.9286em;
  font-weight: 600;
  line-height: 1.2;
  text-decoration: none;
  cursor: pointer;
}
.fc-button--primary { background: var(--fc-primary); color: var(--fc-on-primary); }
.fc-button--primary:hover { background: var(--fc-primary-hover); }
.fc-button--tonal { background: var(--fc-tonal); color: var(--fc-on-tonal); }
.fc-button--tonal:hover { background: var(--fc-tonal-hover); }
.fc-button--quiet { padding-inline: 0.65em; background: transparent; color: var(--fc-text); border-color: var(--fc-outline); }
.fc-button--quiet:hover { background: var(--fc-tonal); }
.fc-button[aria-disabled='true'] { cursor: progress; opacity: 0.72; }
.fc-button:focus-visible, .fc a:focus-visible { outline: 2px solid var(--fc-primary); outline-offset: 2px; }
/* Monitored: a chip in the actions row, the same height as the buttons beside it. */
.fc-watch {
  display: inline-flex;
  align-items: center;
  gap: 0.35em;
  min-height: 2.3em;
  padding: 0.3em 0.6em;
  border-radius: 2px;
  background: var(--fc-good-soft);
  color: var(--fc-on-good-soft);
  font-size: 0.9286em;
  font-weight: 600;
  line-height: 1.2;
}
.fc-watch-mark { font-weight: 700; }
.fc-note--plain { background: var(--fc-surface-high); color: var(--fc-text); }
.fc-actions + .fc-line, .fc-actions + .fc-note { margin-top: 0.6em; }
.fc-line a { color: var(--fc-primary); font-weight: 600; text-decoration: underline; text-underline-offset: 0.15em; }
.fc-sr {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
  border: 0;
}
.fc-skeleton {
  height: 4em;
  margin-top: 0.45em;
  border-radius: 2px;
  background: linear-gradient(90deg, var(--fc-surface-low), var(--fc-surface-high), var(--fc-surface-low));
  background-size: 200% 100%;
  animation: fc-shimmer 1.4s ease-in-out infinite;
}
@keyframes fc-shimmer { from { background-position: 100% 0; } to { background-position: -100% 0; } }
@media (prefers-reduced-motion: reduce) {
  .fc-skeleton { animation: none; }
  .fc * { transition: none !important; }
}
@media (forced-colors: active) {
  .fc-button { border-color: ButtonText; }
  .fc-status, .fc-note, .fc-line--error, .fc-watch { border: 1px solid CanvasText; }
}
`;
