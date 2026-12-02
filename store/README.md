# Chrome Web Store graphics

Made by `test-browser/store-assets.js`; do not edit the images by hand.

```sh
npm run store:assets                          # everything, from scratch (4 requests to the staging API)
node test-browser/store-assets.js --preview   # the same scenes with the dev build, into .local/store-preview/
```

It needs what the browser tests need: Chrome for Testing in `.local/browsers`
and the register name list `.local/names.tsv` (README, "Develop"), and it
reaches `staging-api.ftm.lv`. Nothing is written here unless every check
passes. The fonts are the machine's own (on Linux: Noto and Liberation), so a
run elsewhere looks slightly different. `--preview` sends nothing to staging
(it uses the staging answers the last full run saved in `.local/store/`) and
never writes here.

| File | Size | For |
| --- | --- | --- |
| `screenshots/en/*.png`, `screenshots/lv/*.png` | 1280×800, 24-bit PNG, no alpha | Screenshots of the English and the Latvian listing, in this order |
| `promo-small-440x280.png` | 440×280, 24-bit PNG, no alpha | Small promo tile |
| `icon-128.png` | 128×128 PNG with transparency | Store icon (a copy of `src/icons/icon-128.png`: 96 px of artwork in a 16 px transparent margin) |

The screenshots, in both languages:

1. `1-card.png`: a page with the companies it names underlined, and the card
   of AS "Latvenergo".
2. `2-panel.png`: the same page beside the side panel, which lists every
   company on it.
3. `3-figures.png`: the card of SIA "RIMI LATVIA" close up (the browser at
   125 %): annual-report figures, ratios, taxes, employees.
4. `4-monitor.png`: signed in, "Monitor" clicked on the card of
   "Latvijas Mobilais Telefons" SIA, and the panel's account part.
5. `5-privacy.png`: the panel's settings and its privacy line.

What is real and what is not:

- The page is a demo page (`test-browser/fixtures/store-demo-en.html`,
  `store-demo-lv.html`), generic and not modelled on any real site. Its text
  says nothing about the companies beyond their registered names, legal forms
  and one registration number, and names no people.
- Every company figure is FTM's real answer: scenes 1, 2, 3 and 5 are the
  staging build against the staging API, which serves the public register
  data; the generator stops if a company on the page is not answered `exact`
  and registered, or if a card shown lacks figures or carries a data-quality
  note.
- Scene 4 is the dev build signed in to the dev server's example account
  (`free@example.com`, plan Free, which already monitors two of the page's
  companies), because a real account must not appear here; the dev server
  answers with the staging card of the same run, so the card is real too. No
  list of changes is shown.
- The side panel is Chrome's own UI, so scenes 2, 4 and 5 show the panel's
  page (opened as a tab, 380 px wide) beside the page at the width it keeps
  while the panel is open, divided by a plain line. No browser frame is drawn.

`listing.md` holds the texts entered in the developer dashboard: the description in
both languages, the reasons given for each permission, the data-use answers and the
notes for the reviewer. The store item's id is `mdhhjfckehdodchehkinbfnofblgegcl`.
