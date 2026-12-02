// Register legal forms (the `type` in FTM's answers) as the website names
// them, in Latvian and English. Copied from the register's own constants
// (ftm.frontend app/data/viss/all_constants.tsv, legal_form).

const LABELS = {
  ADDITIONAL_LIABILITY_COMPANY_PAP: ["Sabiedrība ar papildu atbildību (vēsturiska forma)", "Additional Liability Company (historical form)"],
  ALLIANCE_OF_POLITICAL_PARTIES_PPA: ["Politisko partiju apvienība", "Alliance of Political Parties"],
  ARBITRATION_COURT_SKT: ["Šķīrējtiesa", "Arbitration Court"],
  ASSOCIATION_BDR: ["Biedrība", "Association"],
  ASSOCIATION_OF_PUBLIC_ORGANISATIONS_SAA: ["Sabiedrisko organizāciju apvienība (vēsturiska forma)", "Association of Public Organisations (historical form)"],
  ASSOCIATION_OF_PUBLIC_SPORTS_ORGANISATIONS_SPA: ["Sporta sabiedrisko organizāciju apvienība (vēsturiska forma)", "Association of Public Sports Organisations (historical form)"],
  ASSOCIATION_OF_TRADE_UNIONS_ARA: ["Arodbiedrību apvienība", "Association of Trade Unions"],
  BRANCH_FIL: ["Filiāle", "Branch"],
  BRANCH_OF_EUROPEAN_ECONOMIC_INTEREST_GROUPING_EGF: ["Eiropas ekonomisko interešu grupas filiāle", "Branch of European Economic Interest Grouping"],
  BRANCH_OF_FOREIGN_COMPANY_AKF: ["Ārvalsts komersanta filiāle", "Branch of Foreign Company"],
  CHURCH_BAZ: ["Baznīca", "Church"],
  COMMUNITY_OF_APARTMENT_OWNERS: ["Dzīvokļu īpašnieku kopība", "Home owners association"],
  CONGREGATION_DRZ: ["Draudze", "Congregation"],
  COOPERATIVE_SHARE_COMPANY_PAJ: ["Paju sabiedrība (vēsturiska forma)", "Co-operative Share Company (historical form)"],
  COOPERATIVE_SOCIETIES_COMPANY_KBU: ["Kooperatīvo biedrību uzņēmums (vēsturiska forma)", "Undertaking of Co-operative Societies (historical form)"],
  COOPERATIVE_SOCIETY_KB: ["Kooperatīvā sabiedrība", "Co-operative Society"],
  DEACONATE_INSTITUTION_DIS: ["Diakonijas iestāde (vēsturiska forma)", "Deaconate Institution (historical form)"],
  DIOCESE_DIE: ["Diecēze", "Diocese"],
  DIVISION_RON: ["Reliģiskās organizācijas nodaļa", "Division of Religious Organisation"],
  EDUCATION_INSTITUTION_FOR_ECCLESIASTICS_GPM: ["Garīgā personāla mācību iestāde (vēsturiska forma)", "Education Institution for Ecclesiastics (historical form)"],
  EUROPEAN_COMPANY_SE: ["Eiropas komercsabiedrība", "European Company"],
  EUROPEAN_COOPERATIVE_SOCIETY_SCE: ["Eiropas kooperatīvā sabiedrība", "European Cooperative Society"],
  EUROPEAN_ECONOMIC_INTEREST_GROUPING_EIG: ["Eiropas ekonomisko interešu grupa", "European Economic Interest Grouping"],
  FAMILY_UNDERTAKING_GIM: ["Ģimenes uzņēmums (vēsturiska forma)", "Family Undertaking (historical form)"],
  FARM_ZEM: ["Zemnieku saimniecība", "Farm"],
  FISHING_UNDERTAKING_ZVJ: ["Zvejnieku saimniecība", "Fishing Undertaking"],
  FOREIGN_ENTITY: ["Ārvalstu juridiskā persona", "Foreign entity"],
  FOREIGN_REPRESENTATIVE_OFFICE_AKP: ["Ārvalsts komersanta pārstāvniecība (vēsturiska forma)", "Foreign Representative Office (historical form)"],
  FOREIGN_REPRESENTATIVE_OFFICE_PAR: ["Ārvalsts komersanta pārstāvniecība", "Foreign Representative Office"],
  FOUNDATION_NOD: ["Nodibinājums", "Foundation"],
  FULL_LIABILITY_PARTNERSHIP_LIG: ["Līgumsabiedrība ar pilnu atbildību (vēsturiska forma)", "Full Liability Partnership (historical form)"],
  GENERAL_PARTNERSHIP_PS: ["Pilnsabiedrība", "General Partnership"],
  INDIVIDUAL_UNDERTAKING_IND: ["Individuālais uzņēmums", "Individual Undertaking"],
  INSTITUTION_OF_RELIGIOUS_ORGANISATION_ROI: ["Reliģiskās organizācijas iestāde", "Institution of Religious Organisation"],
  JURIDIC_PERSON_UNDER_CANON_LAW_KAT: ["Katoļu baznīcas publisko tiesību juridiskā persona", "Juridic person governed by the Canon law of the Catholic Church"],
  LEGAL_ARRANGEMENTS: ["Juridiskais veidojums", "Legal formation"],
  LIMITED_LIABILITY_COMPANY_SIA: ["Sabiedrība ar ierobežotu atbildību", "Limited Liability Company"],
  LIMITED_PARTNERSHIP_KS: ["Komandītsabiedrība", "Limited Partnership"],
  MISSION_MIS: ["Misija (vēsturiska forma)", "Mission (historical form)"],
  MONASTERY_KLO: ["Klosteris (vēsturiska forma)", "Monastery (historical form)"],
  MUNICIPAL_COMPANY_PSV: ["Pašvaldības uzņēmums (vēsturiska forma)", "Municipal Company (historical form)"],
  NEW_CONGREGATION_DRJ: ["Draudze (jaunā)", "Congregation (new)"],
  OPEN_PUBLIC_FUND_ASF: ["Atklātais sabiedriskais fonds (vēsturiska forma)", "Open Public Fund (historical form)"],
  PERMANENT_UNIT_OF_TRADE_UNION_ARV: ["Arodbiedrības patstāvīgā vienība", "Permanent Unit of Trade Union"],
  POLITICAL_ORGANISATION_PARTY_POL: ["Politiska organizācija, partija (vēsturiska forma)", "Political Organisation, Party (historical form)"],
  POLITICAL_PARTY_PP: ["Politiskā partija", "Political Party"],
  PROFESSIONAL_CORPORATION_KOR: ["Korporācija, profesionālā biedrība (vēsturiska forma)", "Corporation, Professional Association (historical form)"],
  PROFESSIONAL_CREATIVE_ORGANISATION_PRO: ["Profesionālā radošā organizācija (vēsturiska forma)", "Trade Union (historical form)"],
  PUBLIC_BODY: ["Publiskā persona vai iestāde", "Public person or authority"],
  PUBLIC_LIMITED_COMPANY_AS: ["Akciju sabiedrība", "Stock Company"],
  PUBLIC_ORGANISATION_ENTERPRISE_SOU: ["Sabiedriskās organizācijas uzņēmums (vēsturiska forma)", "Undertaking of Public Organisation (historical form)"],
  PUBLIC_ORGANISATION_SAB: ["Sabiedriskā organizācija (vēsturiska forma)", "Public Organisation (historical form)"],
  PUBLIC_SPORTS_ORGANISATION_SPO: ["Sporta sabiedriskā organizācija (vēsturiska forma)", "Public Sports Organisation (historical form)"],
  RELIGIOUS_ASSOCIATION_BIE: ["Biedrība rel. (vēsturiska forma)", "Religious Association (historical form)"],
  RELIGIOUS_ORGANISATION_ENTERPRISE_REL: ["Reliģiskas organizācijas uzņēmums (vēsturiska forma)", "Undertaking of Religious Organisation (historical form)"],
  RELIGIOUS_UNION_SAV: ["Savienība", "Religious Union"],
  REPRESENTATIVE_OFFICE_OF_FOREIGN_ORGANISATION_POR: ["Ārvalsts organizācijas pārstāvniecība", "Representative Office of Foreign Organisation"],
  REPRESENTATIVE_OFFICE_PAR: ["Pārstāvniecība (vēsturiska forma)", "Representative Office (historical form)"],
  REPRESENTATIVE_PRV: ["Pārstāvis (vēsturiska forma)", "Representative (historical form)"],
  SOLE_TRADER_IK: ["Individuālais komersants", "Sole trader"],
  SPIRITUAL_CENTRE_CEN: ["Centrs (vēsturiska forma)", "Spiritual Centre (historical form)"],
  STATE_OWNED_ENTERPRISE_VU: ["Valsts uzņēmums (vēsturiska forma)", "State-owned Enterprise (historical form)"],
  TRADE_UNION_ARB: ["Arodbiedrība", "Trade Union"],
  TRADE_UNION_HISTORICAL_ARB: ["Arodbiedrība (vēsturiska forma)", "Trade Union (historical form)"],
  UNDERTAKING_OF_COMPANY_UZN: ["Uzņēmējsabiedrības uzņēmums (vēsturiska forma)", "Undertaking of Company (historical form)"],
  UNION_OF_COOPERATIVE_SOCIETIES_COMPANY_KSS: ["Kooperatīvo biedrību savienības uzņēmums (vēsturiska forma)", "Undertaking of Union of Co-operative Societies (historical form)"],
  UNION_OF_COOPRATIVE_SOCIETIES_KBS: ["Kooperatīvo biedrību savienība (vēsturiska forma)", "Union of Co-operative Societies (historical form)"],
};

/** The label of a register type, or '' when unknown. */
export function legalFormLabel(type, lang) {
  const entry = typeof type === 'string' ? LABELS[type] : undefined;
  return entry ? entry[lang === 'en' ? 1 : 0] : '';
}

// The register writes most names with the legal form spelt out. Lists and
// card titles use the abbreviation, as people write it: SIA "Rimi Latvia".
const SHORT_FORMS = [
  [/^sabiedrība ar ierobežotu atbildību\s+/iu, 'SIA '],
  [/^akciju sabiedrība\s+/iu, 'AS '],
  [/^individuālais komersants\s+/iu, 'IK '],
  [/^zemnieku saimniecība\s+/iu, 'ZS '],
  [/^komandītsabiedrība\s+/iu, 'KS '],
  [/^pilnsabiedrība\s+/iu, 'PS '],
  [/^kooperatīvā sabiedrība\s+/iu, 'KB '],
  [/\s*,?\s+sabiedrība ar ierobežotu atbildību$/iu, ' SIA'],
  [/\s*,?\s+akciju sabiedrība$/iu, ' AS'],
];

/** The register name with a spelt-out legal form at its start or end abbreviated. */
export function shortName(name) {
  if (typeof name !== 'string') return '';
  // The register sometimes writes 'Izdevniecība "Dienas bizness" , SIA'.
  let out = name.trim().replace(/\s+,/g, ',').replace(/\s{2,}/g, ' ');
  for (const [re, abbreviation] of SHORT_FORMS) {
    if (re.test(out)) {
      out = out.replace(re, abbreviation);
      break;
    }
  }
  return out;
}
