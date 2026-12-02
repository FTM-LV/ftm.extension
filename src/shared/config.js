// Where the extension talks to and links to. This file holds the production
// values; tools/build.js writes a different one into the staging and local
// development builds. Nothing else in the code names a host.

export const ENVIRONMENT = 'production';

/** The FTM API. The manifest's only host permission is this origin. */
export const API_BASE = 'https://api.ftm.lv';

/** The FTM website, for "Open in FTM", "Monitor" and search links. */
export const SITE_BASE = 'https://ftm.lv';

/** The privacy notice on the website (/privacy, /en/privacy). */
export const PRIVACY_PATH = '/privacy';
/** The anchor of the notice's section on the extension. */
export const PRIVACY_SECTION = 'browser-extension';

/** The extension's OAuth client at FTM (docs/api-contract.md section 4): FTM's own, public, no secret. */
export const CLIENT_ID = 'ftm-browser-extension';
