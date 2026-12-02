// Sites where "Always run on this site" is never offered (docs/api-contract.md
// section 6). The list is about places where people handle their personal
// affairs: their money, mail, health, dealings with the state as a person,
// their children's school, their sign-ins and passwords; and FTM's own
// sites. It is not about government sites as such: the procurement, register
// and statistics sites (iub.gov.lv, ur.gov.lv, csp.gov.lv) are where an FTM
// customer may well want the extension to run, and they are not on it.
//
// Each entry is a host and a one-word reason. A host covers itself and every
// name under it (`seb.lv` covers `ibanka.seb.lv`). Data only;
// src/shared/own-sites.js applies it, and the panel says the reason.
//
// The list is deliberately short and certain rather than complete: a site
// not on it can still be switched on only by the person, for that one site,
// after Chrome's own permission prompt.

export const NEVER_SITES = Object.freeze([
  // Banks: the Latvian credit institutions, the Nordic and Baltic banks, and the largest European and American ones.
  ['swedbank.lv', 'bank'], ['seb.lv', 'bank'], ['citadele.lv', 'bank'], ['luminor.lv', 'bank'], ['bluorbank.lv', 'bank'],
  ['rietumu.lv', 'bank'], ['rietumu.com', 'bank'], ['signetbank.com', 'bank'], ['industra.finance', 'bank'], ['bigbank.lv', 'bank'],
  ['tbb.lv', 'bank'], ['inbank.lv', 'bank'],
  ['swedbank.ee', 'bank'], ['swedbank.lt', 'bank'], ['swedbank.se', 'bank'], ['swedbank.com', 'bank'], ['seb.ee', 'bank'], ['seb.lt', 'bank'],
  ['seb.se', 'bank'], ['luminor.ee', 'bank'], ['luminor.lt', 'bank'], ['lhv.ee', 'bank'],
  ['nordea.com', 'bank'], ['nordea.fi', 'bank'], ['nordea.se', 'bank'], ['nordea.dk', 'bank'], ['nordea.no', 'bank'], ['danskebank.com', 'bank'],
  ['danskebank.dk', 'bank'], ['danskebank.fi', 'bank'], ['handelsbanken.se', 'bank'],
  ['hsbc.com', 'bank'], ['hsbc.co.uk', 'bank'], ['barclays.co.uk', 'bank'], ['lloydsbank.com', 'bank'], ['natwest.com', 'bank'], ['santander.com', 'bank'],
  ['ing.com', 'bank'], ['ing.nl', 'bank'], ['ing.de', 'bank'], ['deutsche-bank.de', 'bank'], ['commerzbank.de', 'bank'], ['bnpparibas.com', 'bank'],
  ['societegenerale.fr', 'bank'], ['credit-agricole.fr', 'bank'], ['unicredit.it', 'bank'], ['ubs.com', 'bank'],
  ['chase.com', 'bank'], ['bankofamerica.com', 'bank'], ['wellsfargo.com', 'bank'], ['citi.com', 'bank'], ['capitalone.com', 'bank'], ['americanexpress.com', 'bank'],
  // Payments.
  ['klix.app', 'payment'], ['revolut.com', 'payment'], ['wise.com', 'payment'], ['paysera.lv', 'payment'], ['paysera.com', 'payment'],
  ['n26.com', 'payment'], ['paypal.com', 'payment'], ['stripe.com', 'payment'], ['klarna.com', 'payment'],
  // Web mail.
  ['mail.google.com', 'mail'], ['outlook.live.com', 'mail'], ['outlook.office.com', 'mail'], ['outlook.office365.com', 'mail'], ['outlook.com', 'mail'],
  ['mail.yahoo.com', 'mail'], ['proton.me', 'mail'], ['protonmail.com', 'mail'], ['icloud.com', 'mail'], ['mail.aol.com', 'mail'], ['gmx.net', 'mail'],
  ['gmx.com', 'mail'], ['web.de', 'mail'], ['e.mail.ru', 'mail'], ['tuta.com', 'mail'], ['tutanota.com', 'mail'], ['fastmail.com', 'mail'],
  ['mail.zoho.com', 'mail'], ['mail.zoho.eu', 'mail'], ['inbox.lv', 'mail'],
  // E-health: the state's health records and a large laboratory's results.
  ['eveseliba.gov.lv', 'health'], ['e-veseliba.lv', 'health'], ['manavesels.gov.lv', 'health'], ['egl.lv', 'health'],
  // The state's e-services for a person: the state portal (social insurance, e-address and most
  // other e-services run there), the tax system, the court e-case portal, vehicles, employment,
  // the land register and the cadastre.
  ['latvija.gov.lv', 'state'], ['latvija.lv', 'state'], ['eds.vid.gov.lv', 'state'], ['manas.tiesas.lv', 'state'], ['e.csdd.lv', 'state'],
  ['cvvp.nva.gov.lv', 'state'], ['zemesgramata.lv', 'state'], ['kadastrs.lv', 'state'],
  // School diaries.
  ['e-klase.lv', 'school'], ['mykoob.lv', 'school'],
  // Signing in and e-signature.
  ['eparaksts.lv', 'signin'], ['accounts.google.com', 'signin'], ['login.microsoftonline.com', 'signin'], ['login.live.com', 'signin'],
  ['login.yahoo.com', 'signin'], ['appleid.apple.com', 'signin'], ['account.apple.com', 'signin'],
  // Password managers.
  ['1password.com', 'password'], ['bitwarden.com', 'password'], ['lastpass.com', 'password'], ['dashlane.com', 'password'], ['keepersecurity.com', 'password'],
  // FTM's own sites: the extension has nothing to add there.
  ['ftm.lv', 'ftm'],
]);

/** The reasons, in the order the panel and the docs name them. */
export const NEVER_REASONS = Object.freeze(['bank', 'payment', 'mail', 'health', 'state', 'school', 'signin', 'password', 'ftm']);
