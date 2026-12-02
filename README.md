# FTM browser extension

Recognises Latvian companies on the page you are reading and shows what
[FTM](https://ftm.lv), a service built on the Latvian company register, knows
about them: status, address, industry, the latest annual report's figures and
key ratios, and the taxes paid.

Status: version 1 in development for Chrome (it also installs in Edge, Brave,
Opera and Vivaldi). Not yet in the Chrome Web Store.

## What it does

- On **db.lv**, **vestnesis.lv** and the **delfi.lv business section** it
  runs by itself. On any other page nothing runs until you click the FTM icon.
- It recognises a company by its **registration number** (`40003032949`) or by
  a **legal form with a name** (`SIA "Rimi Latvia"`, `"Swedbank" AS`). Brand
  names without a legal form (airBaltic) are not recognised, and people are
  never recognised.
- What it recognises with certainty is **underlined** with a quiet dotted
  line; point at it for a moment and a **card** shows the company.
- The **side panel** lists every company on the page, lets you search FTM by
  number or name, and holds the settings (language, underlining, automatic
  sites).
- **Right-click** selected text and choose "Search in FTM".
- **Signing in** to an FTM account is optional. Signed in, "Monitor" on the
  card starts monitoring in place; the companies your workspace monitors are
  marked in the card and the panel, and with a green line on sites where FTM
  runs by itself (elsewhere a page could read that line, so it is not drawn
  there); on Monitor and higher the panel shows the latest changes in them
  and can make FTM run by itself on sites you choose (Chrome asks your
  permission for each one).

## Privacy

Only the company numbers and names found on a page are sent to FTM, never the
page address, its text, your selection's surroundings or anything that
identifies you or this installation. There are no analytics. Answers are kept
in memory for at most 24 hours; your settings are the only thing stored on
disk while you are not signed in.

Signed in, those requests stay exactly the same: no token goes with them.
The account adds its own requests: the monitored companies are fetched as one
list and matched in the extension, so FTM does not learn which pages you read;
only the registration number you click "Monitor" or "Stop" on is sent with
your token. While the side panel is open and in use, it checks your sign-in
about every 20 seconds (the token only, nothing about pages), so a sign-out
or a plan changed on the website shows there by itself. The sign-in tokens, the account and the monitored list are kept
by the extension (page scripts cannot read them) and deleted when you sign
out. [docs/extension.md](docs/extension.md) lists exactly what each request
contains, what is stored, and why each permission is needed.

FTM's privacy notice has a section on the extension:
<https://ftm.lv/en/privacy#browser-extension>.

## Install from source

You need Node.js 22 or newer. The extension itself has no dependencies; the
development tools use Puppeteer for the browser tests.

```sh
npm install
npm run build          # dist/production, dist/staging, dist/dev and a zip of each
```

Then in Chrome open `chrome://extensions`, switch on **Developer mode**, choose
**Load unpacked** and pick `dist/production` (or `dist/staging` /
`dist/dev`). The staging and dev builds keep the same extension id wherever
they are loaded from (their sign-in depends on it; `docs/extension.md` 7.1). Pin the FTM icon from the Extensions menu (the puzzle piece) if
you want it in the toolbar.

## Develop

```sh
npm run dev-server     # a local stand-in for the FTM API on http://localhost:8787
npm run build:dev      # dist/dev, which talks to the dev server
npm test               # unit tests (node --test)
npx @puppeteer/browsers install chrome@stable --path .local/browsers
npm run test:browser   # browser tests with Chrome for Testing
npm run screenshots    # .local/screens/
npm run screenshots:account   # the signed-in states, .local/screens/account/
npm run check:staging  # the staging build against the real staging API, about 13 requests
npm run store:assets   # the Chrome Web Store graphics in store/ (store/README.md), 4 requests to staging
```

The dev server answers from a register name list in `.local/names.tsv`, which
is not part of the repository (it is a large export of the public register:
id, registration number, legal name, short name, status, register, type, tab
separated). The unit tests do not need it; the browser tests and the
screenshots do.

## Layout

| Path | What |
| --- | --- |
| `src/detect.js` | Finds candidates in plain text: registration numbers and legal form + name ([docs/detection.md](docs/detection.md)) |
| `src/page/` | The page script: reads the page's text, underlines, shows the card |
| `src/background/` | The service worker: talks to FTM, caches answers, icon, right-click menu |
| `src/panel/` | The side panel |
| `src/shared/` | Card, formatting, links, texts, settings, shared by all three |
| `src/_locales/` | Latvian and English texts |
| `tools/` | Build, dev server, icon maker, detector measurements |
| `test/` | Unit tests; `test-browser/` browser tests and screenshots |
| `store/` | The Chrome Web Store graphics, made by `npm run store:assets` |
| `docs/` | The API contract, the detector, and how the extension works |

## Measurements

[docs/detection.md](docs/detection.md) reports how often the detector is right
on real pages. The labelled hits behind those figures are in
[data/labelled/](data/labelled/): short snippets (at most 200 characters) from
public Latvian web pages, with people's names replaced by `[person]`, each
with the detector's candidate and a hand-made label. `tools/measure/` holds
the scripts that produced them, so the measurement can be repeated.

## Security

Please report a security problem privately to <support@ftm.lv>, not in a
public issue.

## Licence

The code is under the [MIT licence](LICENSE). The FTM name and logo are
trademarks of SIA FTM DATA and are not covered by it: a modified build must
not present itself as FTM's own extension.
