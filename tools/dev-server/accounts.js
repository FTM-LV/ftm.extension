// Test accounts for the dev server's account endpoints (docs/api-contract.md
// sections 4 and 5). Each covers one case the extension must handle:
//
//   new@example.com       no account yet: the consent page creates one (Free, nothing monitored)
//   free@example.com      Free, may monitor, 2 of 10 companies
//   viewer@example.com    Free shared workspace, a member who may not change monitoring
//   monitor@example.com   Monitor (paid), 3 of 250, latest changes; a second workspace on Team
//   business@example.com  Business, 25,000 monitored companies of 30,000, many changes
//   full@example.com      Free with its allowance used: 10 of 10
//
// The companies are those of the fixture pages (test-browser/fixtures),
// where they exist in the register the server was given; the Business list is
// filled up to 25,000 with valid registration numbers.

const LATVENERGO = '40003032949';
const RIMI = '40003053029';
const MAXIMA = '40003520643';
const SWEDBANK = '40003074764';
const CITADELE = '40103303559';
const BITE = '40003742426';
const LUX = '40003192262';
const DB = '50003118721';
const TET = '40003052786';
const LMT = '50003050931';
const ELKO = '40003129564';
const DEPO = '50003719281';

export const PLANS = {
  free: { code: 'free', name: 'Free', paid: false, limit: 10 },
  personal_monitor: { code: 'personal_monitor', name: 'Monitor', paid: true, limit: 250 },
  pro: { code: 'pro', name: 'Team', paid: true, limit: 1000 },
  team: { code: 'team', name: 'Business', paid: true, limit: 30000 },
};

const WEIGHTS = [9, 1, 4, 8, 3, 10, 2, 5, 7, 6];

/** `count` valid 11-digit registration numbers, the same every time, none of them in `avoid`. */
export function fillerCodes(count, avoid = new Set()) {
  const out = [];
  for (let n = 0; out.length < count; n++) {
    const first10 = '4' + String(900000000 + n).slice(-9);
    let sum = 0;
    for (let i = 0; i < 10; i++) sum += Number(first10[i]) * WEIGHTS[i];
    const check = (((3 - sum) % 11) + 11) % 11;
    if (check === 10) continue;
    const code = first10 + check;
    if (!avoid.has(code)) out.push(code);
  }
  return out;
}

const CHANGE_TYPES = ['directors', 'financial_report', 'beneficial_owners', 'tax_payments', 'registered_address', 'ownership', 'capital', 'vat_status', 'notices', 'procurement'];

/** Changes for the companies of a workspace, newest first, `count` of them; one has a type the extension does not know. */
function changesFor(codes, count, now) {
  const out = [];
  for (let i = 0; i < count; i++) {
    const regcode = codes[i % codes.length];
    const type = i === 3 ? 'something_new' : CHANGE_TYPES[(i * 7) % CHANGE_TYPES.length];
    // UTC with microseconds, as the backend writes it.
    out.push({ id: `chg-${regcode}-${i}`, regcode, type, detected_at: new Date(now - (i * 5 + 2) * 3600 * 1000 - (i % 4) * 600 * 1000).toISOString().replace(/Z$/, `${String(i * 37 % 1000).padStart(3, '0')}Z`) });
  }
  return out;
}

/**
 * A fresh set of accounts.
 * @param {{now?: number}} [options]
 * @returns {Map<string, {email: string, label: string, disabled: boolean, workspaces: object[]}>}
 */
export function testAccounts({ now = Date.now() } = {}) {
  const accounts = new Map();
  const workspace = (id, name, plan, role, direct, group = [], changes = 0) => ({
    id,
    name,
    plan: PLANS[plan],
    limit: PLANS[plan].limit,
    role,
    members: true,
    direct: new Set(direct),
    group: new Set(group),
    version: 1,
    changes: changes ? changesFor([...new Set([...direct, ...group])], changes, now) : [],
  });
  const add = (email, label, workspaces) => accounts.set(email, { email, label, disabled: false, workspaces });

  add('free@example.com', 'Free, may monitor (2 of 10)', [workspace('ws-free', 'Personīgā darbvieta', 'free', 'owner', [LATVENERGO, SWEDBANK])]);
  add('viewer@example.com', 'Free, read-only member', [workspace('ws-shared', 'Biedrības komanda', 'free', 'viewer', [LATVENERGO], [MAXIMA])]);
  add('monitor@example.com', 'Monitor (3 of 250), changes', [
    workspace('ws-monitor', 'Personīgā darbvieta', 'personal_monitor', 'owner', [LATVENERGO, SWEDBANK], [MAXIMA, LATVENERGO], 8),
    workspace('ws-team', 'SIA "Piemērs" komanda', 'pro', 'member', [RIMI], [], 3),
  ]);
  const businessKnown = [LATVENERGO, RIMI, SWEDBANK, CITADELE, BITE, LUX, DB];
  const filler = fillerCodes(25000 - businessKnown.length - 2, new Set([...businessKnown, MAXIMA, TET]));
  add('business@example.com', 'Business, 25,000 monitored', [workspace('ws-business', 'Uzņēmuma darbvieta', 'team', 'admin', [...businessKnown, ...filler], [MAXIMA, TET], 50)]);
  add('full@example.com', 'Free, allowance used (10 of 10)', [workspace('ws-full', 'Personīgā darbvieta', 'free', 'owner', [LATVENERGO, SWEDBANK, CITADELE, BITE, LUX, DB, TET, LMT, ELKO, DEPO])]);
  return accounts;
}

/** The account a person without one gets on the consent page. */
export function newAccount(email = 'new@example.com') {
  return {
    email,
    label: 'New account',
    disabled: false,
    workspaces: [{ id: 'ws-new', name: 'Personīgā darbvieta', plan: PLANS.free, limit: PLANS.free.limit, role: 'owner', members: true, direct: new Set(), group: new Set(), version: 1, changes: [] }],
  };
}

/** Distinct companies a workspace monitors. */
export function used(ws) {
  let n = ws.direct.size;
  for (const code of ws.group) if (!ws.direct.has(code)) n++;
  return n;
}

/** Whether the member may see the workspace's monitoring (a "restricted" member may not). */
export function seesMonitoring(ws) {
  return ws.role !== 'restricted';
}

/** What the member may do (contract section 5, `can`, as the backend built it). */
export function rights(ws) {
  return { monitor: seesMonitoring(ws) && ws.role !== 'viewer', own_sites: ws.plan.paid, changes: ws.plan.paid && seesMonitoring(ws) };
}
