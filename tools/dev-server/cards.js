// Plausible, made-up company details for the local dev server: the register
// export (.local/names.tsv) has names, numbers, types and statuses but no
// dates, addresses or figures. Everything here is generated from the
// registration number, so the same company always gets the same card. These
// are NOT real figures (except Latvenergo's, which are the contract's staging
// example).
//
// Every card case the extension must handle has a scenario:
//   full      every figure, a profit
//   loss      a loss and negative equity (no return on equity, as the API leaves it out)
//   partial   some figures and ratios, taxes without employees, NACE without a name
//   none      no industry, no figures, no taxes
//   quality   the annual report's unit is in doubt (financials.quality)
//   taxes     no annual report figures, VID taxes and employees only
//   small     a small company: amounts under a million (whole euros on the card)
//   removed   a removed company (status from the register), an old report or none

export const SCENARIOS = ['full', 'loss', 'partial', 'none', 'quality', 'taxes', 'small'];

/** Fixed scenarios for the companies the fixture pages use. */
export const FIXED = {
  '40003032949': 'latvenergo', // AS "Latvenergo": the contract's figures
  '40003053029': 'full', // SIA "RIMI LATVIA"
  '40003192262': 'loss', // SIA Lux Express Latvia
  '40103303559': 'quality', // AS "Citadele banka"
  '40003074764': 'partial', // "Swedbank" AS
  '40003520643': 'taxes', // "MAXIMA Latvija" SIA
  '40003742426': 'none', // SIA "BITE Latvija"
  '50003118721': 'small', // Izdevniecība "Dienas bizness" SIA
  '40103018477': 'full', // a 109-character legal name, with a long address below
};

/** Addresses longer than the generated ones, for layout checks. */
const ADDRESSES = {
  '40003032949': 'Pulkveža Brieža iela 12, Rīga, LV-1230',
  '40103018477': '"Jaunzemji-Lejasbrieži", Lielvārdes pag., Ogres nov., Ogres novada teritorija, LV-5070',
};

const NACE = [
  ['47.11', 'Nespecializēta galvenokārt pārtikas, dzērienu vai tabakas mazumtirdzniecība'],
  ['62.10', 'Datorprogrammēšana'],
  ['41.00', 'Dzīvojamo un nedzīvojamo ēku būvniecība'],
  ['49.41', 'Kravu autotransports'],
  ['68.20', 'Sava vai nomāta nekustamā īpašuma izīrēšana un pārvaldīšana'],
  ['70.20', 'Uzņēmējdarbības konsultācijas un citas vadības konsultācijas'],
  ['56.11', 'Restorānu pakalpojumi'],
  ['01.11', 'Graudaugu (izņemot rīsu), pākšaugu un eļļas augu sēklu audzēšana'],
  ['46.90', 'Nespecializēta vairumtirdzniecība'],
  ['43.21', 'Elektroinstalācijas ierīkošana'],
  ['58.13', 'Žurnālu un periodisko izdevumu izdošana'],
  ['86.21', 'Vispārējās ārstu prakses'],
];

const STREETS = ['Brīvības iela', 'Krišjāņa Valdemāra iela', 'Elizabetes iela', 'Dzirnavu iela', 'Kr. Barona iela', 'Lāčplēša iela', 'Ganību dambis', 'Mūkusalas iela', 'Skanstes iela', 'Gustava Zemgala gatve', 'Rīgas iela', 'Lielā iela', 'Pils iela', 'Jelgavas iela'];
const PLACES = [
  ['Rīga', 'LV-10'],
  ['Rīga', 'LV-10'],
  ['Rīga', 'LV-10'],
  ['Jelgava', 'LV-30'],
  ['Liepāja', 'LV-34'],
  ['Daugavpils', 'LV-54'],
  ['Valmiera', 'LV-42'],
  ['Ventspils', 'LV-36'],
  ['Mārupes pag., Mārupes nov.', 'LV-21'],
];

function hash(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pick = (rnd, list) => list[Math.floor(rnd() * list.length)];
const between = (rnd, lo, hi) => Math.round(lo + rnd() * (hi - lo));
const day = (rnd, fromYear, toYear) => {
  const y = between(rnd, fromYear, toYear);
  const m = between(rnd, 1, 12);
  const d = between(rnd, 1, 28);
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
};

/** The identification fields of resolve's `companies` and of the card. */
export function identity(row) {
  const rnd = random(hash('id' + row.code));
  const registered = row.code === '40003032949' ? '1991-10-08' : day(rnd, 1991, 2024);
  const removed = row.status !== 'REGISTERED';
  const year = Number(registered.slice(0, 4));
  const terminated = removed ? day(rnd, Math.min(2025, year + 1), 2025) : null;
  const [city, postal] = pick(rnd, PLACES);
  const address = ADDRESSES[row.code] || `${pick(rnd, STREETS)} ${between(rnd, 1, 140)}, ${city}, ${postal}${String(between(rnd, 10, 99))}`;
  return {
    regcode: row.code,
    name: row.legalName,
    type: row.type || null,
    status: row.status || null,
    registered,
    terminated,
    address,
  };
}

export function scenarioFor(row, overrides = {}) {
  if (overrides[row.code]) return overrides[row.code];
  if (FIXED[row.code]) return FIXED[row.code];
  if (row.status !== 'REGISTERED') return 'removed';
  return SCENARIOS[hash('sc' + row.code) % SCENARIOS.length];
}

const ratio = (a, b) => (b > 0 ? Math.round((a / b) * 10000) / 10000 : undefined);

/** The card for a register row. */
export function card(row, overrides = {}) {
  const scenario = scenarioFor(row, overrides);
  const rnd = random(hash('card' + row.code));
  const base = identity(row);
  if (scenario === 'latvenergo') {
    return {
      ...base,
      nace: { code: '35.11', name: 'Elektroenerģijas ražošana no neatjaunojamiem resursiem' },
      financials: {
        year: 2025, revenue: 949824000, net_income: 190216000, total_assets: 4189397000, equity: 2658423000, employees: 1389,
        ratios: { net_margin: 0.2003, roe: 0.0716, equity_ratio: 0.6346, current_ratio: 2.6484 },
      },
      taxes: { year: 2025, paid: 86146120, employees: 1416 },
    };
  }
  const [code, name] = pick(rnd, NACE);
  const nace = { code, name };
  const big = scenario !== 'small';
  const revenue = big ? between(rnd, 2_000_000, 400_000_000) : between(rnd, 20_000, 900_000);
  const margin = scenario === 'loss' ? -(0.03 + rnd() * 0.2) : 0.01 + rnd() * 0.15;
  const netIncome = Math.round(revenue * margin);
  const totalAssets = Math.round(revenue * (0.4 + rnd() * 1.2));
  // Loss-makers often have negative equity (as on staging): return on equity is then not calculated.
  const equity = scenario === 'loss' ? -Math.round(totalAssets * (0.05 + rnd() * 0.25)) : Math.round(totalAssets * (0.2 + rnd() * 0.6));
  const employees = big ? between(rnd, 15, 2400) : between(rnd, 1, 14);
  const year = 2025;
  const ratios = {
    net_margin: ratio(netIncome, revenue),
    roe: ratio(netIncome, equity),
    equity_ratio: ratio(equity, totalAssets),
    current_ratio: Math.round((0.6 + rnd() * 2.4) * 10000) / 10000,
  };
  const taxes = { year, paid: Math.round(revenue * (0.04 + rnd() * 0.08)), employees: employees + between(rnd, -3, 12) };
  const full = { year, revenue, net_income: netIncome, total_assets: totalAssets, equity, employees, ratios };

  switch (scenario) {
    case 'full':
    case 'loss':
    case 'small':
      return { ...base, nace, financials: full, taxes };
    case 'partial':
      return {
        ...base,
        nace: { code },
        financials: { year: 2024, revenue, net_income: netIncome, employees, ratios: { net_margin: ratios.net_margin } },
        taxes: { year: 2025, paid: taxes.paid },
      };
    case 'none':
      return { ...base, nace: null, financials: null, taxes: null };
    case 'quality':
      return {
        ...base,
        nace,
        financials: {
          ...full,
          revenue: Math.round(revenue / 1000),
          net_income: Math.round(netIncome / 1000),
          total_assets: Math.round(totalAssets / 1000),
          equity: Math.round(equity / 1000),
          quality: [{ code: 'rounding_unit_mismatch', severity: 'warning', unit: 'ONES', expected_unit: 'THOUSANDS', implied_multiplier: 1000 }],
        },
        taxes,
      };
    case 'taxes':
      return { ...base, nace, financials: null, taxes };
    case 'removed': {
      const old = rnd() < 0.5;
      return {
        ...base,
        nace: old ? nace : null,
        financials: old ? { year: 2019, revenue: Math.round(revenue / 20), net_income: -Math.round(revenue / 400), employees: between(rnd, 1, 9), ratios: {} } : null,
        taxes: null,
      };
    }
    default:
      return { ...base, nace, financials: full, taxes };
  }
}
