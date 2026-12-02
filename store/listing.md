# Chrome Web Store listing

The texts entered in the developer dashboard for the FTM browser extension.
The name and the short description come from the package
(`src/_locales/*/messages.json`: `extName`, `extDescription`).

## Store listing

**Category:** Tools
**Languages:** English (default), Latvian
**Homepage URL:** https://ftm.lv
**Support URL:** https://ftm.lv/support

### Description (English)

FTM recognises Latvian companies on the page you are reading and shows what the public registers say about them, without leaving the page.

WHAT IT DOES
• Finds companies by registration number (40003032949) or by legal form and name (SIA "Rimi Latvia", "Swedbank" AS).
• Underlines what it recognised with certainty. Point at a company and a card shows its status, address, industry, the latest annual report's revenue, profit, assets and equity, key ratios, taxes paid and number of employees.
• The side panel lists every company on the page and lets you search FTM by number or name.
• Right-click selected text and choose "Search in FTM".
• One click opens the company's full profile on ftm.lv.

WHERE IT RUNS
• By itself on db.lv, vestnesis.lv and the business section of delfi.lv.
• On any other page only when you click the FTM icon.
• You can switch each automatic site off in the settings.

OPTIONAL: SIGN IN TO YOUR FTM ACCOUNT
• Start or stop monitoring a company straight from its card.
• See which companies on a page your workspace already monitors.
• With the Monitor plan and higher: the latest changes in your monitored companies, and your own sites where FTM runs by itself (Chrome asks your permission for each site).
The extension works without an account. An FTM account is free; some functions need a paid plan.

PRIVACY
• A page's text is read in your browser. Only the company numbers and names found on it are sent to FTM, never the page address or its text.
• No analytics, no advertising, no cookies.
• Signed in, your monitored companies are downloaded as one list and matched in your browser, so FTM does not learn which pages you read.
• Full details: https://ftm.lv/en/privacy#browser-extension
• The source code is public: https://github.com/FTM-LV/ftm.extension

WHAT IT DOES NOT DO
• It does not recognise brand names without a legal form (for example airBaltic); you can search for them in the panel.
• It does not look for people.

The data comes from Latvia's public registers: the Enterprise Register, the State Revenue Service and annual reports, as published on ftm.lv.

### Description (Latvian)

FTM atpazīst Latvijas uzņēmumus lapā, ko lasāt, un parāda, kas par tiem zināms publiskajos reģistros, nepametot lapu.

KO TAS DARA
• Atrod uzņēmumus pēc reģistrācijas numura (40003032949) vai pēc juridiskās formas un nosaukuma (SIA „Rimi Latvia”, „Swedbank” AS).
• Pasvītro to, ko atpazinis droši. Norādiet uz uzņēmumu, un kartīte parāda tā statusu, adresi, nozari, pēdējā gada pārskata apgrozījumu, peļņu, aktīvus un pašu kapitālu, galvenos rādītājus, samaksātos nodokļus un darbinieku skaitu.
• Sānu panelī ir visi lapā atrastie uzņēmumi, un tajā var meklēt FTM pēc numura vai nosaukuma.
• Iezīmējiet tekstu, noklikšķiniet ar peles labo pogu un izvēlieties „Meklēt FTM”.
• Ar vienu klikšķi atveras uzņēmuma pilnais profils ftm.lv.

KUR TAS DARBOJAS
• Automātiski vietnēs db.lv, vestnesis.lv un delfi.lv biznesa sadaļā.
• Jebkurā citā lapā tikai tad, kad noklikšķināt uz FTM ikonas.
• Katru automātisko vietni var izslēgt iestatījumos.

PĒC IZVĒLES: PIERAKSTIETIES SAVĀ FTM KONTĀ
• Sāciet vai pārtrauciet uzņēmuma monitoringu tieši no kartītes.
• Redziet, kurus lapas uzņēmumus jūsu darbvieta jau monitorē.
• Ar plānu Monitor un augstāku: jaunākās izmaiņas monitorētajos uzņēmumos un jūsu pašu vietnes, kurās FTM darbojas automātiski (Chrome katrai vietnei lūdz jūsu atļauju).
Paplašinājums darbojas arī bez konta. FTM konts ir bez maksas; dažām funkcijām vajadzīgs maksas plāns.

PRIVĀTUMS
• Lapas teksts tiek nolasīts jūsu pārlūkā. Uz FTM tiek sūtīti tikai lapā atrastie uzņēmumu numuri un nosaukumi, nekad lapas adrese vai tās teksts.
• Nav analītikas, reklāmu un sīkdatņu.
• Kad esat pierakstījies, monitorētie uzņēmumi tiek lejupielādēti vienā sarakstā un salīdzināti jūsu pārlūkā, tāpēc FTM neuzzina, kuras lapas lasāt.
• Sīkāk: https://ftm.lv/privacy#browser-extension
• Pirmkods ir publisks: https://github.com/FTM-LV/ftm.extension

KO TAS NEDARA
• Neatpazīst zīmolus bez juridiskās formas (piemēram, airBaltic); tos var meklēt panelī.
• Nemeklē personas.

Dati nāk no Latvijas publiskajiem reģistriem: Uzņēmumu reģistra, Valsts ieņēmumu dienesta un gada pārskatiem, kā tie publicēti ftm.lv.

## Privacy practices

**Single purpose:**
Recognise Latvian companies named on the web page the user is reading and show public register information about them from FTM (ftm.lv).

**Permission justifications**

- **activeTab:** When the user clicks the extension's icon (or its right-click menu item), the extension reads that one tab's text to find company registration numbers and names. Access ends when the tab navigates. This is how the extension works on every site outside its three automatic sites.
- **scripting:** Injects the extension's own bundled page script and stylesheet into the tab the user clicked on (activeTab), and registers the same bundled script for sites the user has explicitly switched on. No remote code is loaded.
- **sidePanel:** The extension's main view is Chrome's side panel: the list of companies found on the page, a search field and the settings.
- **contextMenus:** Adds one item, "Search in FTM", for selected text.
- **storage:** Stores the user's settings (language, underlining, automatic sites) locally; keeps FTM's answers in session storage (memory only, at most 24 hours) so the same company is not requested again; when the user signs in, stores the sign-in tokens and the list of monitored companies locally.
- **identity:** Optional sign-in to the user's FTM account with chrome.identity.launchWebAuthFlow (OAuth 2.1 authorization code with PKCE against FTM's own server). It is not used to access the user's Google account: identity.email and oauth2 are not requested.
- **Host permission (https://api.ftm.lv/\*):** The extension's background service worker sends the company numbers and names found on a page to FTM's API and receives the companies' public data. This is the only host the extension contacts.
- **Content script sites (db.lv, vestnesis.lv, delfi.lv/bizness):** On these three Latvian business and official-publication sites the extension recognises companies automatically, because nearly every article there names companies. Each can be switched off in the settings.
- **Optional host permissions (https://\*/\*):** Never requested at install and never for all sites. A signed-in user on a paid plan can switch on "Always run on this site" for the site they are on; Chrome then asks permission for that one host only. The permission is given back when the user switches the site off. Banks, payment, mail, health, state e-service, school, sign-in and password-manager sites are never offered.

**Remote code:** No. All code is in the package; the Content Security Policy allows scripts from the package only.

**Data usage (what the extension collects)**

- **Website content:** yes. Only the company registration numbers and company names (legal form + name) found in the page text are sent to FTM. The page address and the rest of the text are not sent.
- **Authentication information:** yes. If the user signs in, OAuth tokens for their FTM account are stored in the extension and sent to FTM's API.
- **Location:** yes, in the sense of the IP address. FTM's server sees the IP address of each request and keeps it in its request log for 30 days for security and rate limits. No other location data.
- Personally identifiable information, health, financial and payment information, personal communications, web history, user activity: no.

**Privacy policy URL:** https://ftm.lv/en/privacy#browser-extension

## Distribution

Free. Public. All regions.

## Notes for the reviewer (test instructions)

No account is needed for the main function.
1. Open https://www.db.lv and any article: company names are underlined; point at one for the card.
2. On any other page that names a Latvian company (for example https://www.lsm.lv business news), click the FTM icon: the side panel lists the companies found.
3. Select a company name, right-click, "Search in FTM".
Sign-in is optional (side panel, "Sign in"); a free account can be created at https://ftm.lv/register. The optional host permission is requested only from the panel's "Always run on this site" switch, for the current site, on a paid plan.
