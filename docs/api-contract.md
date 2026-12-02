# API contract between the extension and FTM

The extension calls two public endpoints. Production host `https://api.ftm.lv`,
staging `https://staging-api.ftm.lv`. No cookies, no session, no page address,
no referrer. Optional header `X-FTM-Client: extension/<version> (<browser>)`.

The backend's own description is `ftm.backend/docs/browser-extension.md`; the
two documents must agree. A change starts here and is made in both.

**All calls are made from the extension's background service worker**, which
holds the host permission for the API host. The backend sends no CORS headers
for the extension, so a call from a page script would be blocked.

## 1. Which companies are these: `POST /api/v1/com/registry/resolve`

Asked once per page with everything the detector found.

```json
{"codes": ["40003032949"],
 "names": [{"form": "AS", "name": "Latvenergo"}, {"form": "ZS", "name": "Ozoli"}]}
```

```json
{"companies": {"40003032949": {"regcode": "40003032949",
   "name": "Akciju sabiedrība \"Latvenergo\"", "type": "PUBLIC_LIMITED_COMPANY_AS",
   "status": "REGISTERED", "registered": "1991-10-08", "terminated": null,
   "address": "…"}},
 "codes": {"40003032949": "found"},
 "names": [{"match": "exact", "regcode": "40003032949"},
           {"match": "ambiguous", "count": 84}]}
```

Request

- `codes`: up to 50 registration numbers. Only an 11-digit number with a valid
  check digit and a first digit from 4 to 9 is looked up. Anything else (wrong
  length, a 9-digit number, an `LV` prefix, spaces, a bad check digit) is
  answered `not_found`; it does not fail the request. The extension sends
  digits only.
- `names`: up to 50 entries. `name` is the text as found on the page, at most
  120 characters. `form` is one of the keys below or `""`; case and
  surrounding spaces do not matter, an unknown key is treated as `""`.
- The whole request is at most 16 KB of plain JSON (a compressed body is
  refused). Either list may be empty or absent. Unknown fields are ignored.

Legal form keys

| Key | Written on pages as | Register type |
| --- | --- | --- |
| `SIA` | SIA, VSIA, PSIA, BO SIA, sabiedrība ar ierobežotu atbildību | `LIMITED_LIABILITY_COMPANY_SIA` |
| `AS` | AS, A/S, A/s, AAS, VAS, PAS, IPAS, akciju sabiedrība | `PUBLIC_LIMITED_COMPANY_AS` |
| `IK` | IK, I.K., I/K, individuālais komersants | `SOLE_TRADER_IK` |
| `ZS` | ZS, Z/S, Z.S., zemnieku saimniecība | `FARM_ZEM` |
| `PS` | PS, pilnsabiedrība | `GENERAL_PARTNERSHIP_PS` |
| `KS` | KS, K/S, komandītsabiedrība | `LIMITED_PARTNERSHIP_KS` |
| `KB` | KB, LKS, LPKS, kooperatīvā sabiedrība | `COOPERATIVE_SOCIETY_KB` |
| `BDR` | biedrība | `ASSOCIATION_BDR` |
| `NOD` | nodibinājums | `FOUNDATION_NOD` |
| `IU` | IU, individuālais uzņēmums | `INDIVIDUAL_UNDERTAKING_IND` |
| `SE` | SE | `EUROPEAN_COMPANY_SE` |

The server owns the mapping to register types. Branches and historical forms
belong to no key, so `AS "Swedbank"` is the bank and not one of its twelve
branches. The detector owns the written variants (`src/detect.js`,
`LEGAL_FORMS`; `docs/detection.md` section 2.3).

Answer

- `codes`: for each requested number `found` or `not_found`.
- `names[i]` answers request `names[i]`:
  - `exact`: exactly one active (`REGISTERED`) entity has that name; with
    `regcode`.
  - `removed`: no active entity has it and exactly one entity that is no
    longer registered does; with `regcode` (which can be a 9-digit number).
  - `ambiguous`: more than one active entity has it; `count` is the number of
    active ones.
  - `none`: anything else.
- `companies`: one entry for every number that was `found` and every `regcode`
  named in `names`. `name` is always present. `type`, `status` and `address`
  are strings or `null`. `registered` and `terminated` are `YYYY-MM-DD` or
  `null`.
- `Cache-Control: no-store`.

How a name is matched (server side)

1. The name is normalised like the search (`public.search_normalize`: lower
   case, accents removed, every run of other characters becomes one space).
2. Entities whose short name (the register name without the legal form,
   `cleaned_short_name`) normalises to the same text are the candidates.
3. With a `form`, only candidates of that legal form count. There is no
   fall-back to other forms.
4. A name that holds an apostrophe (`'` `’` `‘` `ʼ` `` ` `` `´`) is also
   looked up with those characters deleted, because the register's short name
   drops them (`"People's …"` is `PEOPLES …`). The name as written wins when
   any company of the form has it.
5. Former names are not matched in version 1.

What the extension does with the answer (`docs/detection.md` section 4)

- Underline in the page: numbers answered `found`, and high-confidence names
  answered `exact`.
- Side panel only: `removed` (shown as removed from the register, with the
  date), `ambiguous` (a link to the FTM search), and every low-confidence
  (unquoted) name.
- After an icon click, a company named only in the site's header, menus or
  footer is listed last, under "This website", and is not counted among the
  page's companies (`docs/detection.md` section 4.5).

Errors. Every error body is `{"code": "…", "message_key": "…"}`; the extension
reads `code`.

| Status | Code | Meaning |
| --- | --- | --- |
| 400 | `invalid_request` | Limits exceeded, malformed or compressed body |
| 429 | `rate_limited` | 30 requests a minute or 2,000 in 24 hours per address (an IPv6 /64 counts as one); `Retry-After` |
| 503 | `name_lookup_unavailable` | The name index is not built yet (right after a first release); `Retry-After: 60`. Numbers alone are still answered |
| 503 | `resolve_timeout` | `Retry-After: 10` |
| 500 | `db_error` | |

## 2. One company's card: `GET /api/v1/com/registry/records/:regcode/card`

Asked when the reader opens a card. One company at a time; financial figures
are never returned in bulk. The path takes what the other company routes take
(9 to 11 digits, optional `LV`).

```json
{"regcode": "40003032949", "name": "Akciju sabiedrība \"Latvenergo\"",
 "type": "PUBLIC_LIMITED_COMPANY_AS", "status": "REGISTERED",
 "registered": "1991-10-08", "terminated": null, "address": "…",
 "nace": {"code": "35.11", "name": "…"},
 "financials": {"year": 2025, "revenue": 949824000, "net_income": 190216000,
   "total_assets": 4189397000, "equity": 2658423000, "employees": 1389,
   "ratios": {"net_margin": 0.2003, "roe": 0.0716, "equity_ratio": 0.6346,
              "current_ratio": 2.6484}},
 "taxes": {"year": 2025, "paid": 86146120, "employees": 1416}}
```

(The figures are the staging values of 2 December 2026; the industry code is
illustrative.)

- `financials`: the latest year, within the industry comparison's window of
  the last seven completed years, that has any of these values; the same
  values and definitions as the industry comparison on the company page.
  Amounts in EUR. `net_margin`, `roe` and `equity_ratio` are fractions (0.12 =
  12 %); `current_ratio` is a plain ratio. `ratios` is always an object,
  possibly empty.
- `financials.quality`: present only when the company page warns about that
  year's annual report. A list of
  `{"code", "severity", "unit", "expected_unit", "implied_multiplier"}`; today
  the only code is `rounding_unit_mismatch` (for example thousands filed as
  ones). The amounts are then as filed and must not be shown as they are: the
  card shows employees and the ratios, which do not depend on the unit, and in
  place of the amounts a note with a link to the company page.
- `taxes`: the latest year of VID tax payments, `paid` in EUR, `employees`
  VID's average number of employees.
- `nace.name` is the Latvian name of the class. The English name comes from
  the extension's own table, generated from the website's classification
  (`ftm.frontend/app/data/nace_lv_en.json`); a code missing there shows the
  Latvian name.
- `nace`, `financials` and `taxes` are `null` when there is nothing. Inside
  them a value that does not exist, or a ratio that cannot be calculated, is
  absent (`nace.name` too). Nothing is ever sent as zero in place of
  "unknown".
- `Cache-Control: public, max-age=3600`; a 404 `public, max-age=300`; other
  errors `no-store`.

Errors

| Status | Code | Meaning |
| --- | --- | --- |
| 400 | `invalid_registration_code` | |
| 404 | `not_found` | No such company |
| 429 | `rate_limited` | 60 requests a minute or 1,500 in 24 hours per address; `Retry-After` |
| 503 | `card_timeout` | `Retry-After: 10` |
| 500 | `db_error` | |

## 3. Links to ftm.lv

- Company page: `https://ftm.lv/registry/<regcode>` (Latvian),
  `https://ftm.lv/en/registry/<regcode>` (English).
- Start monitoring: the company page with exactly `monitor=1`
  (`https://ftm.lv/registry/<regcode>?monitor=1`). The website does once what
  its own Monitor button does and then removes `monitor` from the address:
  a signed-in visitor whose workspace may monitor gets the monitoring dialog;
  a visitor who is not signed in goes to the sign-in page (which also offers
  a new account) and returns to the company page with the dialog open; a
  signed-in visitor whose workspace may not monitor gets the company page
  only. After an e-mail confirmation the return works in the same browser
  within 24 hours. The extension does not offer the action for a company that
  is no longer registered (the website itself would accept it).
- Search: `https://ftm.lv/registry?q=<text>` (and `/en/registry?q=`).
- Privacy: `https://ftm.lv/privacy#browser-extension` (and `/en/privacy#browser-extension`), the notice's section on the extension.
- Every link adds `utm_source=extension`.
- The staging build links to `https://staging.ftm.lv` in the same way.

## 4. Signing in (optional)

Everything in sections 1 to 3 works without an account and stays anonymous
after signing in: `resolve` and `card` never carry a token and are the same
requests, byte for byte, signed in or not. Signing in adds the account
endpoints of section 5.

| | No account | Free account | Monitor and higher |
| --- | --- | --- | --- |
| Recognition, the card with figures | yes | yes | yes |
| Start and stop monitoring from the card, "monitored" marks | no | yes, within the plan's allowance | yes, within the plan's allowance |
| Own automatic sites (section 6) | no | no | yes |
| Changes in monitored companies, in the panel | no | no | yes |

"Monitor and higher" is every paid website plan (Monitor, Pro, Team Monitor,
Team, Business). A pass earned without paying (Freemium) is not one.

Signing in is OAuth 2.1 authorization code with PKCE against FTM's
authorization server on the API host, the one AI tools already use. The
extension never sees a password; sign-in, Google and two-factor happen on
ftm.lv.

1. The extension creates a `code_verifier` and a `state` and opens, with
   `chrome.identity.launchWebAuthFlow`:

   `GET <API host>/oauth/authorize?response_type=code&client_id=ftm-browser-extension&redirect_uri=https://<extension id>.chromiumapp.org/oauth&code_challenge=<S256>&code_challenge_method=S256&state=<state>&resource=<API host>/api/v1/ext&scope=identity:read monitoring:read monitoring:write`

2. FTM sends the browser to its consent page. The person signs in if needed,
   picks one of their workspaces and approves what the extension may do: see
   the workspace's plan, see and change its monitoring.
3. The browser returns to `redirect_uri?code=…&state=…&iss=…`. `iss` is the
   API origin (`https://api.ftm.lv`); the extension acts only when `state`
   is its own and `iss`, when present, is that origin. A refusal comes back as
   `error=access_denied` with `state`.
4. `POST <API host>/oauth/token` (form): `grant_type=authorization_code`,
   `code`, `code_verifier`, `client_id`, `redirect_uri`, `resource` (may be
   omitted) →
   `{"access_token", "token_type": "Bearer", "expires_in": 3600, "refresh_token", "scope"}`.
5. Renewal: `grant_type=refresh_token`, `refresh_token`, `client_id`. Every
   renewal returns a new refresh token and the old one stops working; using an
   old one again revokes the whole grant. The extension therefore renews in
   one place at a time, stores the new token before using it, and always
   presents the newest one it has. One exception makes a lost answer
   harmless: within 60 seconds of a renewal the previous refresh token is
   accepted once more, provided the pair that replaced it was never used.
6. Sign out: `POST <API host>/oauth/revoke` (form) with `token=<refresh
   token>` and `client_id`; the extension forgets its tokens whatever the
   answer.

Errors of `/oauth/token` and `/oauth/revoke` are the standard
`{"error", "error_description"}`. Only `invalid_grant` or `invalid_client`
means the sign-in is over. A `429` (`slow_down`, with `Retry-After`; 120
requests a minute per address), a `5xx` (for example `503
temporarily_unavailable` while sign-in is switched off on the server) or a
network failure means "try later": the extension keeps its tokens.

Rules

- `ftm-browser-extension` is FTM's own client: no secret, no dynamic
  registration. FTM issues tokens for the resource `<API host>/api/v1/ext`
  only to it, and only to redirect addresses on the server's list for that
  environment, matched exactly. A token for this resource is not accepted by
  the AI-tools (MCP) server, and the other way round.
- The extension's id must therefore be stable. The development and staging
  builds carry a manifest `key`; the store build's id is the one the store
  assigns.

  | Build | Extension id | Redirect address |
  | --- | --- | --- |
  | development | `aaboecpnobepjmapkggmmpfghpnjlcmo` | `https://aaboecpnobepjmapkggmmpfghpnjlcmo.chromiumapp.org/oauth` |
  | staging | `jlhifmbeajofgnfboggjaoffhpckhapm` | `https://jlhifmbeajofgnfboggjaoffhpckhapm.chromiumapp.org/oauth` |
  | production | assigned by the Chrome Web Store | `https://<that id>.chromiumapp.org/oauth` |

- A grant is tied to one account and one workspace. It shows on the account
  page as the FTM browser extension and can be disconnected there.
- A sign-in ends, and the extension shows itself signed out, when: the person
  signs out or disconnects it on the account page; the account's sessions end
  (a password reset, a two-factor change, an administrator's action, a Google
  unlink); FTM removes that build's redirect address from its list; the
  account signs in from more than ten browsers (the one unused for longest
  ends); the person is no longer a member of the workspace.
- How soon the extension shows it: with its side panel open and in use,
  within about 20 seconds (at once when the person turns to the panel);
  otherwise at its next account request. FTM cannot tell the extension, so
  the open panel asks `me`: every 20 seconds while it is in view, signed in
  and the person was there in the last 5 minutes, and never at the moment of
  a page load or a tab switch. The same answer brings a changed plan and a
  changed monitored count into the panel.
- Tokens: the access token lives in session storage (memory), the refresh
  token in the extension's local storage, which is closed to page scripts.
  Neither is sent anywhere but to `/oauth/*` and `/api/v1/ext/*` on the API
  host.

## 5. Account endpoints: `<API host>/api/v1/ext/…`

`Authorization: Bearer <access token>`. Every answer is
`Cache-Control: private, no-store`. FTM checks the account, the workspace
membership and the plan on every request, so a change of plan or role applies
at once.

### `GET /api/v1/ext/me`

```json
{"account": {"email": "name@example.com"},
 "workspace": {"id": "…", "name": "…"},
 "plan": {"code": "personal_monitor", "name": "Monitor", "paid": true},
 "can": {"monitor": true, "own_sites": true, "changes": true},
 "monitoring": {"used": 12, "limit": 250}}
```

- `can.monitor`: this member may see and change the workspace's monitoring
  (the website's own rule).
- `can.own_sites`: the workspace's website plan is Monitor or higher.
- `can.changes`: Monitor or higher, and the member may see monitoring.
- `monitoring`: distinct monitored companies and the plan's allowance, or
  `null` when this member may not see monitoring (that is not "unlimited").
  `limit` is a whole number; `null` there would mean no limit.
- `plan.name` is shown as sent, except that the extension writes the free
  plan's name in its own language. `plan.code` is an internal code and is not
  used; `plan.paid` and `can` decide everything.

### `GET /api/v1/ext/monitoring/companies`

```json
{"direct": ["40003032949"], "group": ["40003053029"]}
```

Every company the workspace monitors: `direct` individually (the extension
can stop these), `group` only through a monitoring group (managed on the
website). Answered with an `ETag`; `If-None-Match` gives `304`. A member who
may not see monitoring gets `403 forbidden` (the extension does not ask when
`monitoring` is `null`). The extension keeps this list and marks matches
itself, so FTM never learns from a signed-in person which pages they read or
which companies those pages name.

### `PUT /api/v1/ext/monitoring/companies/:regcode`

Starts individual monitoring of the company with the settings the website's
dialog proposes by default. Already monitored individually: nothing changes.

```json
{"state": "direct", "monitoring": {"used": 13, "limit": 250}}
```

### `DELETE /api/v1/ext/monitoring/companies/:regcode`

Stops individual monitoring and answers the same shape. `state` is then
`group` when a group still monitors the company, otherwise `none` (also for a
company that was not monitored).

### `GET /api/v1/ext/monitoring/changes?limit=20`

The latest changes FTM detected in the workspace's monitored companies, newest
first (`limit` 1 to 50, clamped). Monitor and higher.

```json
{"changes": [{"id": "…", "regcode": "40003032949",
   "name": "Akciju sabiedrība \"Latvenergo\"", "type": "directors",
   "detected_at": "2026-12-01T07:30:00.123456Z"}]}
```

`id` is a stable opaque string; the extension counts a change as new when its
id was not shown at the person's last look. `type` is one of the website's
monitoring event types (the extension carries the website's label for each
and a general one for an unknown key). `name` is the registration number when
the register holds no name.

### Limits

Per sign-in: 60 requests a minute and 5,000 a day. The two changing routes
have their own budgets: 10 a minute and 300 a day per sign-in, 20 a minute and
2,000 a day per workspace. Over any of them: `429` with `Retry-After`.
One open panel in use asks `me` three times a minute (180 an hour), so the
daily budget covers more than a day of continuous use.

### Errors

Bodies are `{"code": "…", "message_key": "…"}` as elsewhere.

| Status | Code | Meaning |
| --- | --- | --- |
| 401 | `invalid_token` | Missing, expired or ended token: renew once, then treat as signed out |
| 403 | `forbidden` | The member may not do this, or the token lacks the scope the route needs |
| 403 | `plan_required` | The plan does not include this (the changes list needs Monitor or higher) |
| 403 | `workspace_access_lost` | No longer a member of the workspace, or the account is disabled: signed out |
| 404 | `not_found` | No such company, or not a registration number |
| 409 | `limit_reached` | The plan's monitoring allowance is used up; the body also carries `monitoring` |
| 409 | `monitored_by_group` | `DELETE` of a company monitored only through a group |
| 429 | `rate_limited` | `Retry-After` |
| 500 | `db_error` | |
| 503 | `sign_in_unavailable` | Sign-in is switched off on the server for the moment; `Retry-After: 60`. Nothing is decided about the token: the extension keeps it, and the open panel asks nothing before that time |

## 6. Own automatic sites, and the monitored mark

A person on Monitor or higher (`can.own_sites`) can switch on "Always run on
this site" in the panel. No FTM endpoint is involved.

- The extension declares the optional permission to ask for any `https` site
  and asks Chrome for the one site (one exact host) when the switch is turned
  on; turning it off gives the access back.
- Never offered where people handle personal affairs: banks and payment
  services, webmail, e-health, the state portal and e-service sites, school
  diaries, sign-in and password sites, and FTM's own sites (a list of hosts
  shipped in the extension, `src/shared/never-sites.js`). Government sites as
  such are not on it: procurement and register sites can be switched on.
- When `can.own_sites` stops being true (signed out, plan ended), the
  extension stops running on those sites and gives their access back; it
  remembers the list so the person can switch them on again.
- At most 50 own sites.

A page's own scripts can see which text the extension underlines. The
separate underline for monitored companies is therefore drawn only where the
extension runs by itself (the built-in sites and the person's own sites).
After an icon click on any other page nothing a page can observe depends on
what is monitored; the state shows only in the card and the panel.
