# Detection: finding Latvian companies in page text

`src/detect.js` finds Latvian companies in the text of a web page: an
11-digit registration number, or a legal form written next to a company name
(`SIA "Rimi Latvia"`, `"Swedbank" AS`, `Luminor Bank AS`). It only proposes
candidates; the FTM server decides which company, if any, each one is
(`docs/api-contract.md`, section 1).

This document describes the rules as built, the module's surface and what the
code around it must do, and the measurements behind every rule (made 1–2
December 2026).

Contents: [1 Summary](#1-summary) · [2 Rules](#2-rules) ·
[3 Module surface](#3-module-surface) · [4 What the interface must do](#4-what-the-interface-must-do) ·
[5 How it was measured](#5-how-it-was-measured) · [6 Results](#6-results) ·
[7 Known misses](#7-known-misses-and-limits) · [8 Recommendations](#8-recommendations)

## 1. Summary

| Question | Answer (measured) |
| --- | --- |
| Is the high-confidence class precise enough to underline? | Yes: 238 of 239 resolved hits correct (99.6 %) on 368 hand-labelled hits. The one error is a name the server answers `removed` |
| Unquoted names (`SIA Lux Express Latvia`)? | 97 of 101 correct (96.0 %); every error is a `removed` answer. Answered `exact`: 94 of 94. Keep them in the side panel for version 1 (section 8) |
| Recall on business news | 8 of 54 companies in 30 articles (15 %) found by underlined patterns, 11 (20 %) with unquoted names. Almost every miss is a brand written without a legal form ("airBaltic", "Sadales tīkls") |
| Fall-back to other legal forms | Adds 5 distinct matches over all pages, all right. Small gain, low risk |
| Former names | Adds 5 distinct matches, 4 right (the wrong one is a `removed` answer) |
| Sites where 30 % of pages qualify | db.lv (100 %), vestnesis.lv (60 %; its company announcements 100 %), delfi.lv business section (33 %). nra.lv economy 29 %; the rest below 20 % |
| Speed | 500,000 characters of real page text: 25–43 ms on the first call, 15–19 ms after that (Node 26, this workstation). Adversarial input is linear |

## 2. Rules

### 2.1 Patterns

| Pattern (`pattern`) | Example | `confidence` |
| --- | --- | --- |
| `code` | `40003032949`, `LV40003032949`, `LV 40003032949` | high |
| `form-quoted` | `SIA "Rimi Latvia"`, `AS „Latvenergo”`, `akciju sabiedrības «Latvenergo»`, `biedrība "…"` | high |
| `quoted-form` | `"Swedbank" AS`, `"Luxury & Sports Cars" SE` | high |
| `form-name` | `SIA Lux Express Latvia`, `AS Citadele banka` | low |
| `name-form` | `Luminor Bank AS`, `Karavela SIA` | low |

Not used: a quoted name alone (`"Laflora"`), a bare name (`Rimi`). 93,582
active entities have one-word names (OZOLI, AVOTI); quoted words such as
"Excel" or "Dod pieci!" equal real entity names.

### 2.2 Registration numbers

- Exactly 11 ASCII digits, check digit valid (weights 9 1 4 8 3 10 2 5 7 6 1,
  sum modulo 11 is 3), first digit 4, 5, 6 or 9 (`isCompanyRegcode`).
  Personal codes start with 0–3 (date of birth, or 32 for codes issued since
  2017) and are never candidates, with or without the dash, even when their
  check digit happens to be valid.
- Not part of a longer number: a longer digit run, digits joined by `.`, `,`,
  `-` or `/` (`1.40003032949`, `40003032949-1`), a leading `+` (an
  international phone number such as a Romanian `+40…`).
- No letter may touch the digits, except the VAT prefix `LV` (upper case),
  directly or after one space or NBSP; the candidate then starts at `LV`.
  IBANs (`LV80BANK0000435195001`), card numbers and grouped numbers are thus
  out.
- 9-digit numbers (7,281, all removed entities) are not looked for.

### 2.3 Legal forms

`LEGAL_FORMS` in the module is the table. Keys are the contract's.

| Key | Abbreviations (case-sensitive, whole tokens) | Written out (any case, with or without diacritics, every case ending) | May follow the name |
| --- | --- | --- | --- |
| `SIA` | SIA, VSIA, PSIA, BO SIA, BO VSIA, BO PSIA | sabiedrība ar ierobežotu atbildību | SIA |
| `AS` | AS, A/S, A/s, a/s, AAS, VAS, PAS, IPAS, BO VAS | akciju sabiedrība | AS, A/S, AAS, IPAS |
| `IK` | IK, I/K, I.K. | individuālais komersants | IK |
| `ZS` | ZS, Z/S, z/s, Z.S. | zemnieku saimniecība | – |
| `PS` | PS | pilnsabiedrība | PS |
| `KS` | KS, K/S, k/s | komandītsabiedrība | KS |
| `KB` | KB, LKS, LPKS | kooperatīvā sabiedrība | – |
| `BDR` | – | biedrība | – |
| `NOD` | – | nodibinājums | – |
| `IU` | IU | individuālais uzņēmums | – |
| `SE` | SE | Eiropas komercsabiedrība | SE |

- Case endings: every word that inflects is matched in all singular and plural
  cases (`sabiedrība, -as, -ai, -u, -ā, -ām, -ās`; `individuālais,
  individuālā, individuālajam …`; `komersants, -a, -am …`;
  `nodibinājums, -a, -am …`; `kooperatīvā, -ās, -ajai …`).
  `inflections(written)` lists them; the tests check each one in lower case,
  upper case, title case and without diacritics. In "sabiedrība ar ierobežotu
  atbildību" only the first word inflects.
- Qualifiers before a written-out form need no rule: "Apdrošināšanas akciju
  sabiedrība", "Valsts sabiedrība ar ierobežotu atbildību" match on the form.
- **Abbreviations are upper case only.** Lower-case `as`, `ik`, `ps`, `se`,
  `sia` are words ("known as", "ik dienas", Italian "sia"). In the saved pages
  every lower-case `as "…"` was English prose; no lower-case `sia "…"`
  appeared in visible text. `A/s` and `a/s` are accepted because the slash
  makes them unambiguous and they occur in bank details.
- Whole tokens: `ASV`, `AS-2`, `N/A/S`, `PS5`, `X.I.K.` are not forms;
  "biedrība" inside "sabiedrība" is not.
- Between the words of a written-out form: 1–8 white-space characters (source
  HTML wraps lines). An optional word "firma" or "komercfirma" may stand
  between a form and a quoted name, as in register names.
- `IPAS`, `A/s`, `a/s`, `LKS`, `LPKS`, `Z.S.`, `I.K.`, `I/K`, `K/S` are not in
  the contract's table of written forms; they map to existing keys, so the
  request is unchanged. The table there could list them (section 8.6).

### 2.4 Quoted names

- Quote characters. Double family: `"` `„` `“` `”` `«` `»` `‟` and two
  apostrophes `''`. Single family: `'` `‘` `’` `‚`. A name opened by one
  family is closed only by the same family: `SIA „Rimi"` is accepted (sloppy
  but common), `SIA "Rimi’` is not.
- Whether a quote opens or closes is decided from its neighbours, as in
  Markdown: it opens when the next character is not white space and the
  previous one is white space, an opening bracket, a dash or another quote;
  closing is the mirror. `„` and `‚` only open. A single-family character
  between two letters is an apostrophe (`McDonald's`), never a quote.
  Invisible characters next to a quote are looked past. Directly after a form
  a quote between two non-space characters opens (`SIA"MK TRADE"`).
- Nesting is counted (`SIA "Firma "Nosaukums""` gives `Firma "Nosaukums"`),
  up to depth 4. The inner name is added as a second reading
  (`Izdevniecība "Dienas bizness"` → also `Dienas bizness`), because the
  register's short name often keeps only the inner part
  (`Izdevniecība "Dienas bizness" , SIA` has the short name `DIENAS
  BIZNESS`).
- The closing quote must come within 160 characters, without a block or line
  separator in between. The name sent is at most 120 characters (contract);
  longer ones are dropped, not cut.
- The name sent: invisible characters (soft hyphen, zero-width space and
  joiners, BOM) removed, white space collapsed, inner quotes kept.
- Names of one letter or digit are dropped: they are placeholders in worked
  examples (`sabiedrības ar ierobežotu atbildību „A”`, `SIA “B”` on
  ur.gov.lv resolved to unrelated companies). 22 active entities have such
  names; their numbers still match. Digit-only names of two or more
  characters are kept when quoted (`SIA "38"` is a company).
- Quoted name before the form: only for the abbreviations in the last column
  of 2.3 (the register writes `"Swedbank" AS`, `"X" SIA`, `"X" IK`). A form
  followed by its own quoted name takes that name (`"Alfa" AS "Beta"` →
  Beta).

### 2.5 Unquoted names (low confidence)

- After an abbreviation, or after the written-out SIA or AS forms: 1–5 words
  that start with a capital letter or a digit (letters, digits, `& . - ' ’ +`
  inside; `&` and `+` may stand alone between words). Before a form: the same
  run read backwards, only for the abbreviations that may follow a name.
- Not after the other written-out forms: "biedrība Latvijā", "biedrības Gada
  balva", "individuālais komersants Jānis Bērziņš" (a person) were the
  typical hits. Not with `SE` at all: shops write "Apple Watch SE 3",
  "Edifier W800BT SE".
- A run stops at punctuation, a lower-case word, a block or line separator,
  or a word ending a sentence (a full stop that is not part of an initialism
  such as `T.A.V.M.`).
- Readings, all sent to the server, first known one wins (section 4.4):
  - for runs of one or two words, the run plus one or two following
    lower-case words (`AS Citadele banka`, `SIA Latvijas Zaļais punkts`,
    `SIA Valmiermuižas alus`). Function words and roles stop the
    continuation ("un", "valdes", "īpašnieks", "vadītāja", "filiāle" …);
  - the run itself;
  - shorter runs that keep the words nearest the form (`2026 Euronics Latvia
    SIA` → also `Euronics Latvia`), but never a single word cut from a longer
    run (`Bank` from `Luminor Bank AS`).
  When the run alone is too short to stand (`AS SEB banka`: "SEB" has three
  letters) its continuation is used, unless the run is digits or a stop word
  (`SIA 24 stundas`, `AS Latvijas filiāle` give nothing).
- Dropped: digit-only names, one-word names under four letters, and names
  whose first word is on `UNQUOTED_STOP_WORDS` (Konta, Swift, PVN, Reģ, Nr,
  Banka, Latvija, Rīgas, IBAN, …). This removes the false matches of the first
  measurement: `SIA Konta` ("SIA Konta numurs"), `SIA Swift`, `SIA 24`.
- One Title-case word, then the form, then a lower-case word is a sentence,
  not a name: "Jaunais SIA reģistrācijas process", "Piesakot SIA vai AS …",
  "Viņš AS frakciju" (AS is also the party Apvienotais saraksts).

### 2.6 Branches

A candidate followed by up to two capitalised words and "filiāle" (any case
ending) or "pārstāvniecība" is dropped: `"Swedbank" AS Valmieras filiāle`,
`Luminor Bank AS Latvijas filiālē`, `If P&C Insurance AS Latvijas filiāle`.
Branches are separate register entities without a contract form key, so such
a candidate could only resolve to the wrong entity (for Luminor, the Latvian
bank removed after the 2019 merger).

### 2.7 Overlaps, order, limits

- Candidates are returned sorted by position and never overlap. High
  confidence candidates are chosen first (earliest start wins); unquoted ones
  only where they touch no high-confidence candidate.
- Text longer than `maxTextLength` (500,000) is cut; `truncated.text`.
- At most `maxCodes` (50) distinct numbers and `maxNames` (50) distinct
  (form, normalised name) pairs, counting every reading. High-confidence names
  are admitted before low ones; a name candidate is admitted only if all its
  readings fit. Repeats of an admitted company are kept (to underline every
  occurrence), up to `maxCandidates` (1,000).
- At most 2,000 legal forms and 2,000 digit runs are examined per call
  (`truncated.candidates`): real pages have a few hundred at most, and the
  bound keeps adversarial text fast.

## 3. Module surface

ES module, no dependencies, no DOM and no Node APIs; runs unchanged in a
content script and in Node.

```js
import {
  detect, findCandidates, isValidRegcode, isCompanyRegcode, normalizeName,
  candidateKey, readingKey, inflections,
  LEGAL_FORMS, UNQUOTED_STOP_WORDS, DEFAULTS, MAX_NAME_LENGTH,
  BLOCK_SEPARATOR, LINE_SEPARATOR,
} from './detect.js';
```

`detect(text, options?)` → `{candidates, codes, names, truncated}`

- `options` overrides `DEFAULTS`: `maxTextLength` 500000, `maxCodes` 50,
  `maxNames` 50, `maxCandidates` 1000, `includeLow` true.
- `codes`: distinct numbers, in page order, for the request.
- `names`: distinct `{form, name}` pairs for the request, every reading
  included, high confidence first.
- `truncated`: `{text, codes, names, candidates}` booleans.
- Never throws: any input that is not a string, or an internal error, gives an
  empty result. Deterministic.

A code candidate:

```js
{kind: 'code', code: '40003053029', prefixed: true, confidence: 'high', pattern: 'code',
 start, end}            // text.slice(start, end) === 'LV40003053029'
```

A name candidate:

```js
{kind: 'name', form: 'SIA', formText: 'sabiedrības ar ierobežotu atbildību',
 name: 'Rimi Latvia', quoted: true, confidence: 'high', pattern: 'form-quoted',
 start, end,            // the whole match, form and quotes included
 nameStart, nameEnd,    // the name inside the quotes
 readings: ['Rimi Latvia'],          // every name to ask for, in preference order
 readingSpans: [[nameStart, nameEnd]]}  // where each reading stands in the text
```

All offsets are UTF-16 indexes into the string passed in (what
`String.prototype.slice` and DOM `Range` offsets use).

`findCandidates(text, options?)` is `detect(...).candidates`.
`isValidRegcode(s)` checks 11 digits and the check digit;
`isCompanyRegcode(s)` also the first digit. `normalizeName(s)` is the
server's `public.search_normalize` (accents removed, lower case, other
characters one space). `readingKey(form, name)` and `candidateKey(c)` give the
key the server answers under (`'name:SIA:rimi latvia'`, `'code:4000…'`).

## 4. What the interface must do

### 4.1 Build the text

- Walk the visible text nodes of `document.body` in document order. Leave out
  `script`, `style`, `noscript`, `template`, `svg`, form fields (`input`,
  `textarea`, `select`), editable areas (`[contenteditable]`) and hidden
  elements (`display: none`, `visibility: hidden`, `hidden`).
- Join text nodes of the same block as they are, **without changing a
  character** (no trimming, no normalisation), so that every offset maps back
  to one text node. Inline elements add nothing: `SIA <b>"Rimi"</b>` must
  read `SIA "Rimi"`.
- Put `BLOCK_SEPARATOR` (U+2029) where a block boundary falls between two text
  nodes: an element whose computed `display` is not `inline` (paragraphs,
  table cells, list items, headings, `inline-block` buttons and menu items).
  Put `LINE_SEPARATOR` (U+2028) for `<br>`. Nothing matches across either.
  Newlines and indentation inside text nodes are ordinary white space, as the
  browser renders them.
- Keep a sorted array of `{textStart, node}`; map an offset to `(node,
  offset - textStart)` by binary search. A candidate may span several text
  nodes (`SIA <b>"Rimi"</b>`): the Range starts in one node and ends in
  another.
- Stop at 500,000 characters (the module also cuts there).
- Re-run on page changes at most five times, one second after the last
  change (plan section 4); a full re-run costs 15–45 ms for 500,000
  characters, so incremental scanning is not needed.

### 4.2 Ask the server

Send `codes` and `names` from the result as they are: they are already
distinct, capped at 50 each and ordered high confidence first. Send nothing
else from the page.

### 4.3 Read the answer

- A code candidate: `codes[code] === 'found'` → `companies[code]`.
- A name candidate: go through `readings` in order and take the first reading
  whose answer is a match (see 4.4); its span is `readingSpans[i]`.
- `ambiguous`: panel only, "N companies with this name", link to the FTM
  search.

### 4.4 What to show

| Candidate | Server answer | Show |
| --- | --- | --- |
| code | `found` | underline |
| high-confidence name | `exact` | underline |
| high-confidence name | `removed` | panel only, marked as a removed company (recommended, 8.2) |
| low-confidence name | `exact` | panel only (version 1, 8.1) |
| low-confidence name | `removed` | panel only, marked removed, or not at all |
| any name | `ambiguous` | panel: "N companies with this name" |
| any | `none`, `not_found` | nothing |

Underline the whole match (`start` … `end`, the form included), so that the
reader sees what was recognised.

### 4.5 The site's own frame after a click

In automatic mode the frame is not read at all (`docs/extension.md` section
5). A click reads the whole page, because on a company's or a shop's own
site the footer is where its name and number are. A company recognised
**only** in the frame is then not one of the companies on the page:

- The frame is a banner, navigation or footer landmark (`header`, `footer`
  and `nav`, the roles `banner`, `navigation` and `contentinfo`; a header or
  footer inside `article`, `aside`, `main`, `nav` or `section` is content), or
  an element outside sectioning content whose class or id is, as a whole
  token, `footer`, `site-footer` or `page-footer` (`<div id="footer">`).
- Such a company goes to a last panel group, "This website", with one line
  saying it is named in the site's header, menus or footer. It is not in the
  other groups, not in the badge count, and its mentions are not counted.
  The same goes for a name several companies share.
- A company found in the content and in the frame is a content company,
  listed once; its mention count is the content's.
- Underlines stay where the rules of 4.4 put them, in the frame too:
  pointing at the operator's name in a footer is one of the main uses.
- When the content has nothing, the panel says "No companies found in this
  page's content" and lists the "This website" group below.

The class/id rule was measured on 610 saved pages (135 news pages of the
1 December corpus, 189 company-site pages, 286 pages fetched from the news
and official sites; `node tools/measure/footers.js`, 2 December 2026):

| | Pages |
| --- | --- |
| The footer is a landmark (`footer` outside sectioning content, or `role="contentinfo"`) | 459 (75 %) |
| No footer landmark; a class or id names the footer | 72 (12 %) |
| Neither | 79 (13 %) |

Of 889 companies recognised on these pages (counted once per page), 261 stood
only in landmarks of the frame. A class/id rule moves 48 more (on 41 pages of
3 sites; 7 distinct companies) out of the content: the publisher's copyright
line on lvportals.lv (`© VSIA "Latvijas Vēstnesis"`, 36 pages), the
operator's own details on karavela.lv (its registration number and its bank;
3 pages) and swedbank.lv's own and group companies (2 pages). Each was checked by hand: all 48
are the site's own, none is content. Every one was caught by the token
`footer`; a wider list (`site-footer`, `page-footer`, `main-footer`,
`global-footer`, `footer-wrapper`, `copyright`, `copyrights`, `kajene`) and
the same rule applied inside sectioning content caught exactly the same 48.
The rule keeps `footer` and its two unambiguous spellings, outside sectioning
content. `copyright` is left out: it matched nothing here, and the class is
common on photo credits inside articles. The 79 pages whose footer has no
recognisable name stay out of reach. Automatic mode is unchanged (it leaves
out landmarks only); on the measured pages of its three sites the class/id
rule would have changed nothing.

## 5. How it was measured

### 5.1 Data (local, never committed)

- `.local/names.tsv`: the public register name list exported from staging on
  1 December 2026: 463,874 entities, 218,994 active (`REGISTERED`).
  `.local/prev.tsv`: 93,421 former names.
- `.local/corpus/`: 135 news articles, the 15 newest from 9 main RSS feeds on
  1 December (lsm.lv, delfi.lv, db.lv, tvnet.lv, la.lv, diena.lv, jauns.lv,
  lvportals.lv, apollo.lv).
- `.local/sites/`: 204 saved home, contact and about pages of 64 Latvian
  company and shop websites (1 December).
- `.local/fetched/`: 293 pages fetched for this measurement on 1–2 December
  2026 with `tools/measure/fetch.js`: home and section pages of the 14 sites
  in section 6.6, then article pages linked from their business or economy
  sections. 342 requests in all (49 of them for robots.txt), a generic
  browser User-Agent, at most one request a second per host, robots.txt
  honoured for every path, no other network use.

### 5.2 The server simulation

`tools/measure/register.js` answers like the contract: normalise the name
(`normalizeName`, the same as `public.search_normalize`), compare with the
normalised `cleaned_short_name`, keep the given form's register types, then
one active → `exact`; none active and one entity → `removed`; several active
→ `ambiguous`; else `none`. Codes: `found` when the number is in the list.
The form-to-type mapping is the measurement's assumption (the backend owns
the real one): SIA → `LIMITED_LIABILITY_COMPANY_SIA`, AS →
`PUBLIC_LIMITED_COMPANY_AS`, IK → `SOLE_TRADER_IK`, ZS → `FARM_ZEM`, PS →
`GENERAL_PARTNERSHIP_PS`, KS → `LIMITED_PARTNERSHIP_KS`, KB →
`COOPERATIVE_SOCIETY_KB`, BDR → `ASSOCIATION_BDR`, NOD → `FOUNDATION_NOD`, IU
→ `INDIVIDUAL_UNDERTAKING_IND`, SE → `EUROPEAN_COMPANY_SE`.

For the two rules not in version 1 it also answers: *fall-back* (when the
form gives `none`, the same decision over all types) and *former names* (when
the current names give nothing, the same decision over former names, the
legal form taken off the stored former name).

### 5.3 Text of saved pages

`tools/measure/html-text.js` imitates section 4.1 on saved HTML: text joined
as is, `BLOCK_SEPARATOR` at block elements, `LINE_SEPARATOR` for `<br>`,
scripts, styles, form fields, comments and hidden elements left out.
Optionally it leaves out `header`, `footer`, `nav` and `aside`. It is
measurement code and stays out of `src/`.

### 5.4 Labelling

`tools/measure/run.js hits` scans every saved page and writes each hit with
its snippet and simulated answers. `tools/measure/label.js sample` keeps one
hit per (site, form, name) or (site, number), at most 60 for vestnesis.lv, 30
for zl.lv and 25 for sadalestikls.lv (dense listing pages), chosen by a hash
of the hit id: 368 hits from 59 sites (57 from the news corpus, 174 from
company sites, 137 from the fetched business and official pages).

Each hit was read by a person and judged against the register entity the
simulated server chose (its legal name, status and type, and the other
entities with the same name). Labels:

- for a resolved hit: `correct` (the entity is the one the page means),
  `wrong_company` (the page means another company: a predecessor, a foreign
  company, an unrelated company of the same name), `not_a_company` (the text
  is no company mention), `unsure`;
- for an unresolved hit (nothing would be shown): `correct` when the text is a
  real company mention, `not_a_company` when it is not or was read wrongly;
- for a fall-back or former-name answer, the same judgement in
  `fallback_label` and `former_label`.

Every label other than `correct` has a reason. The result is
`data/labelled/hits.jsonl` (kept locally: the snippets quote other
publishers' pages, so the folder is not part of the repository): snippet (at most 200 characters, the hit in
`[[…]]`, names of people replaced by `[person]`), site, page id (first 10 hex
digits of the SHA-1 of the URL), the candidate, the simulated answers and the
labels. Rules were changed after labelling (one-character names, a few
reading rules); the set was regenerated and the 7 new hits labelled the same
way.

### 5.5 Recall

30 business-section articles (db.lv 7, lsm.lv 5, delfi.lv 5, nra.lv 3,
bnn.lv 3, la.lv 3, tvnet.lv 2, ir.lv 2), chosen by a hash of the URL among
the fetched articles. Each body was read and every Latvian registered entity
it names was listed, brands included (the publisher itself, state
institutions and foreign companies left out; teaser blocks of other articles
on the page not counted), before looking at the detector's hits. Result in
`data/labelled/recall-30-articles.json`.

### 5.6 Commands

```sh
npm test                                   # node --test: unit, measurement and speed tests
node tools/measure/fetch.js --out .local/fetched --cap 400 --list urls.txt
node tools/measure/run.js hits             # .local/measure/hits.jsonl
node tools/measure/label.js sample         # .local/measure/to-label.jsonl
node tools/measure/label.js show 0 40      # read items; labels go to .local/measure/labels.tsv
node tools/measure/label.js merge          # data/labelled/hits.jsonl
node tools/measure/run.js precision        # tables of section 6.1-6.3
node tools/measure/run.js rules            # 6.2
node tools/measure/run.js server-rules     # 6.4
node tools/measure/run.js sites            # 6.6
```

## 6. Results

### 6.1 Precision of what would be underlined

368 labelled hits, 340 resolved by the simulated server.

| Pattern | Resolved | Correct | Wrong company | Not a company | Precision |
| --- | --- | --- | --- | --- | --- |
| code | 70 | 70 | 0 | 0 | 100 % |
| form-quoted | 163 | 162 | 1 | 0 | 99.4 % |
| quoted-form | 6 | 6 | 0 | 0 | 100 % |
| **high confidence** | **239** | **238** | **1** | **0** | **99.6 %** |
| form-name | 64 | 63 | 1 | 0 | 98.4 % |
| name-form | 37 | 34 | 3 | 0 | 91.9 % |
| low confidence | 101 | 97 | 4 | 0 | 96.0 % |

By server answer (high confidence): numbers `found` 70 of 70; names `exact`
162 of 162 (and 2 of 2 through the inner-quote reading); names `removed` 4 of
5. No `unsure` labels were needed.

The exit bar (98 % of the high-confidence class) is met. Before two rules
were tightened it was 237 of 240 (98.75 %): two one-character placeholders
in a worked example on ur.gov.lv (`SIA “B”`, `sabiedrības ar ierobežotu
atbildību „A”`) resolved to unrelated companies; one-character names are now
dropped (22 active entities lose name matching; their numbers still match).
The remaining error is `AS „Luminor Bank”` in a bank list: the Latvian
"Luminor Bank AS" was removed after the 2019 merger and the page means the
Estonian bank's Latvian branch.

By source of the labelled hits (correct of resolved, high / low): news corpus
42 of 42 / 8 of 9; company sites 90 of 91 / 69 of 72; fetched business and
official pages 106 of 106 / 20 of 20.

### 6.2 Unquoted names

| Rule | Resolved | Correct | Precision |
| --- | --- | --- | --- |
| all unquoted | 101 | 97 | 96.0 % |
| name as read (no other reading) | 91 | 87 | 95.6 % |
| answered `exact` only | 94 | 94 | 100 % |
| answered `removed` | 7 | 3 | 43 % |
| two or more words | 60 | 57 | 95.0 % |
| `SIA Name` | 64 | 63 | 98.4 % |
| `Name SIA` | 37 | 34 | 91.9 % |
| two or more words, `exact`, name as read | 44 | 44 | 100 % |

All four errors are `removed` answers: three times "Luminor Bank AS" (bank
lists, Luminor's own footer) and once "SIA Holding" (a current donor; the
only "Holding" SIA was removed). Readings other than the name as read
(`Citadele banka`, `Euronics Latvia` from `2026 Euronics Latvia SIA`)
resolved 10 hits, all right.

Unresolved candidates (nothing shown): 15 high-confidence (14 real company
mentions the register lacks under that name or form, foreign companies, one
e-address identifier) and 13 low-confidence (8 real mentions; 5 not: "AS
Saeimas" where AS is the party, "Mazkapitāla SIA", a language menu glued to
"SIA Draugiem", "SIA ATR projekta", "SIA SMA finansējumu").

### 6.3 Removed companies

Over both classes `removed` answers were right 7 times out of 12 labelled.
The errors are predecessors and namesakes: a removed entity with the same
name as the company the page means. Section 8.2.

### 6.4 Fall-back to other legal forms and former names

Over all 1,081 name hits on all saved pages (405 distinct site, form and
name): the contract rules resolve 1,023 (369 distinct); 58 stay unresolved.

| Rule (only where the contract rules give nothing) | Extra hits | Distinct | Right |
| --- | --- | --- | --- |
| Fall-back to other forms | 6 | 5 | 5 of 5 (4 labelled, 1 checked against the number printed next to it) |
| Former names (same form) | 7 | 5 | 4 of 5 |

Fall-back cases: pages that write the wrong form (`SIA "Rankas piens"`, `SIA
"Tukuma piens"` are AS; `AS "Daugavpils siltumtīkli"` is an SIA; an agency
listed as SIA is an IK; a trade union written as "Biedrība"). Former-name
cases: a renamed association in news, and three 2021 registrations listed
under their first names in vestnesis.lv; the wrong one is a farm "Kalves"
matched to another farm's removed former name.

### 6.5 Recall on 30 articles

21 of the 30 articles name a Latvian entity; 54 entities in all.

| | Entities | Share |
| --- | --- | --- |
| Found by high-confidence patterns | 8 | 15 % |
| Added by unquoted names | 3 | 5 % |
| Missed | 43 | 80 % |

Without one article that lists 15 wineries by brand: 39 entities, 8 (21 %)
high, 11 (28 %) with unquoted names.

Why the 43 were missed:

| Reason | Count | Examples |
| --- | --- | --- |
| Brand without a legal form | 33 | airBaltic (in 5 articles), LETA, TV3, Rīgas lidosta, Schwenk, Powerlynk, DeskTime, Draugiem Group, Culligan, 12 wineries |
| Quoted brand or name without a legal form | 4 | "Rīgas satiksme", "Euso", "Patria", "SIAPLG.EU" |
| Brand in a case ending | 3 | "Latvijas finiera", "Sadales tīkla", Latvijas Televīzijas |
| Association named without "biedrība" | 1 | Latvijas Mežu sertifikācijas padome |
| Abbreviation | 1 | LVRTC |
| Generic "sabiedrība" instead of a form | 1 | sabiedrība "Lights" |

Two of the brands (Latvijas Radio, Latvijas Televīzija) are now one company
under another name (a former-name case as well). Foreign companies
(Lufthansa, Norse Atlantic Airways, Nokia …) were not counted.

### 6.6 Sites for automatic mode

A page qualifies when at least one high-confidence candidate resolves to a
company that is not the site's own chrome. "Own content" leaves out
`header`, `footer`, `nav` and `aside`, and any company found on at least half
of a site's pages (the publisher in the footer, an EU funding notice).
"Raw" counts everything.

| Site (pages measured) | Pages | Qualify: raw / own | Share (own) | Companies per page | With unquoted names |
| --- | --- | --- | --- | --- | --- |
| db.lv (latest news list) | 24 | 24 / 24 | **100 %** | 3.1 | 100 %, 3.8 |
| db.lv (main feed, 1 Dec corpus) | 15 | 15 / 13 | 87 % | 2.6 | 87 % |
| vestnesis.lv (announcement lists and official publications) | 25 | 15 / 15 | **60 %** | 5.4 | 60 % |
| delfi.lv business section | 24 | 8 / 8 | **33 %** | 0.3 | 33 % |
| nra.lv economy | 17 | 5 / 5 | 29 % | 0.9 | 35 % |
| lsm.lv economy | 24 | 4 / 4 | 17 % | 0.3 | 17 % |
| lvportals.lv | 23 | 23 / 4 | 17 % | 0.2 | 17 % |
| bnn.lv business | 22 | 3 / 3 | 14 % | 0.5 | 14 % |
| la.lv economy | 23 | 23 / 3 | 13 % | 0.2 | 17 % |
| eis.gov.lv | 20 | 1 / 1 | 5 % | 0.1 | 5 % |
| iub.gov.lv | 23 | 1 / 1 | 4 % | 0.0 | 4 % |
| tvnet.lv business | 24 | 24 / 0 | 0 % | 0.0 | 0 % |
| ur.gov.lv | 23 | 0 / 0 | 0 % | 0.0 | 0 % |
| ir.lv money section | 14 | 0 / 0 | 0 % | 0.0 | 50 % |
| labsoflatvia.com | – | – | not measurable | – | – |

Notes:

- vestnesis.lv: the company announcement pages (creditor notices, register
  notices and their two list pages) qualified 13 of 13, with 3 to 90
  companies each; legal acts and other official notices (auctions,
  inheritance) 2 of 11; the home page 0.
- delfi.lv qualifies only in its business section (`/bizness/`); its main feed
  7 %. 8 of 24 is close to the line.
- iub.gov.lv and eis.gov.lv: the static pages are news, guidance and empty
  search forms; procurement results are loaded by scripts (EIS) or live on
  pvs.iub.gov.lv. A browser may see many companies there; this was not
  measurable with static HTML.
- ir.lv is paywalled; what is visible names companies unquoted in photo
  captions ("SIA Ice Berry īpašnieks").
- labsoflatvia.com renders everything with scripts (the static page says
  JavaScript is required); its sitemap shows almost no posts after mid-2024.
- ur.gov.lv news is about the register itself; its worked examples use
  placeholders (`SIA “B”`), which are no longer candidates.

### 6.7 Speed

Node 26 on the workstation used for this work, `detect()` on 500,000
characters:

| Text | First call | After that (median) |
| --- | --- | --- |
| Real news pages (the 1 December corpus) | 25–27 ms | 15–17 ms |
| Real business and official pages (db.lv, vestnesis.lv, nra.lv) | 40–43 ms | 18–19 ms |
| Synthetic business text, a company every ~140 characters | 46–51 ms | 24–28 ms |
| Plain text without candidates | – | 7–8 ms |

Linear time: every regular expression has bounded, non-nested quantifiers;
every look-around in the hand-written loops is bounded (160 characters for a
quoted name, 40 of white space, 7 words of 40 characters). The speed tests
run 27 adversarial inputs (500,000 quote characters, capital letters, digits,
`SIA ` repeated, nested quotes, separators, soft hyphens, …) at 250,000 and
500,000 characters: each takes at most about 60 ms and doubling the input at
most doubles the time.

## 7. Known misses and limits

- Brands without a legal form (section 6.5): most company mentions in news.
- Inflected unquoted names ("Latvijas finiera") and names with inner
  lower-case words beyond two (`SIA Ceļu būvniecības sabiedrība “IGATE”` reads
  "Ceļu būvniecības sabiedrība").
- Lists that write the form once: in `SIA "A", "B" un "C"` only A is found.
- "sabiedrība" alone ("sabiedrība "Lights"") is not a form.
- Russian and English forms (АО, ООО, JSC, Ltd) are not read. English pages of
  Latvian companies mostly write `SIA`/`AS` anyway.
- Numbers written in groups (`4000 303 2949`) are not read.
- A page that glues two inline elements without a space produces glued words
  ("SIA DraugiemEnglish"); nothing in the text can tell.
- Branch names are dropped, not resolved (contract has no key for branches).
- The register's short name differs from the quoted part of the legal name for
  2,991 of 395,806 quoted names (1,334 active): 218 because apostrophes are
  joined (`THE WORLD PEOPLES OLYMPIC UNION`, while normalisation turns `'`
  into a space), 1,091 with nested quotes (covered by the inner reading), and
  1,682 others (`NODIBINAJUMS UZDAVINI LATVIJAI GAUJU!`, `UAB FORMEDICS`). A
  page that writes such a name correctly gets `none`.

## 8. Recommendations

### 8.1 Unquoted names: keep them in the panel for version 1

96 % overall and 94 of 94 when the answer is `exact`. That is promising but
not proof of 98 %: with 0 errors in 94 the true error rate may still be up to
about 3 % (95 % confidence), and the sample leans on lists (zl.lv,
sadalestikls.lv, cv.lv) and captions. Underline them later when a second
labelled set (phase 2, real browser) confirms, under these rules: answer
`exact` only, name as read or a longer reading, and either two or more words
or the `SIA Name` order (44 of 44 and 63 of 64 here). The stop list, the
four-letter minimum for one word, the digit rule and the sentence rule
(2.5) are already in place.

### 8.2 Names answered `removed`: panel only

7 of 12 right. Underline `exact` names and `found` numbers only; list
`removed` name matches in the panel as "a removed company with this name".
This changes the plan's rule "underlined only when the server answers exact
or removed". Numbers are exact identifiers and stay underlined whatever the
company's status.

### 8.3 Fall-back to other legal forms: later, panel only

5 of 5 right, but it adds 6 hits in 1,081 (0.6 %). If built, apply it only
when the given form gives `none`, only for one active entity across all
types, and show it in the panel with the register's form ("registered as
AS"), not underlined.

### 8.4 Former names: later, `exact` only

4 of 5 right, the error a `removed` match. If built: only where the current
names give nothing, only an active entity (`exact`), shown as "formerly …".
Most gain is on official lists of old registrations and news about past
events.

### 8.5 Automatic site list

At least 30 % of pages qualify on: **db.lv**, **vestnesis.lv**, and the
**delfi.lv business section** (`https://www.delfi.lv/bizness/*`, borderline
at 33 %). That meets the plan's "at least 3 sites". Re-measure delfi.lv,
nra.lv (29 %) and, in a real browser, iub.gov.lv and eis.gov.lv in phase 2.
Leave out lsm.lv, la.lv, bnn.lv, tvnet.lv, lvportals.lv, ur.gov.lv, ir.lv and
labsoflatvia.com.

### 8.6 For the contract and the backend

- The resolve request carries every reading of a candidate as a separate
  name (1.32 readings per unquoted candidate on average, 1.09 per quoted
  one). The 50-name limit is enough for the pages measured; the densest list
  page had 93 candidates and is capped at 50.
- Consider matching names against both `cleaned_short_name` and the quoted
  part of `legal_name`, and comparing with apostrophes removed instead of
  turned into spaces (7.: 1,334 active entities unreachable by a correctly
  written name).
- The table of written forms in `docs/api-contract.md` could add IPAS, A/s,
  LKS, LPKS, Z.S., I.K., I/K, K/S. No key changes.
- The brand gap (6.5) is where recall is: the plan's later curated alias list
  (airBaltic → Air Baltic Corporation AS) would have caught 15 to 17 of the
  43 misses in the 30 articles (airBaltic 5, LETA 2, TV3, Rīgas lidosta,
  Schwenk, Sadales tīkls, Latvijas finieris, LTV, Latvijas Radio, Rīgas
  satiksme, LVRTC, Draugiem Group).
