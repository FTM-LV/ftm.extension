// Stand-ins for chrome.storage and the clock, shared by the account tests,
// and a way to start the dev server with a small register for them.

import { createDevServer } from '../tools/dev-server.js';
import { normalizeName } from '../src/detect.js';

/** chrome.storage.local or .session: get(null | key | keys), set, remove; values are copied as Chrome does. */
export function memoryStore(data = {}) {
  const store = {
    data,
    writes: [],
    async get(keys) {
      if (keys === null || keys === undefined) return structuredClone(data);
      const list = Array.isArray(keys) ? keys : [keys];
      return structuredClone(Object.fromEntries(list.filter((k) => k in data).map((k) => [k, data[k]])));
    },
    async set(items) {
      store.writes.push(...Object.keys(items));
      Object.assign(data, structuredClone(items));
    },
    async remove(keys) {
      for (const k of [].concat(keys)) delete data[k];
    },
  };
  return store;
}

/**
 * The same storage as a worker that is stopped at a chosen moment sees it:
 * calls before `stopAt` go through; from then on every call never returns,
 * as when Chrome stops the service worker while it waits.
 * @param {ReturnType<typeof memoryStore>} store
 * @param {(op: string, arg: any) => boolean} stopAt
 */
export function stoppable(store, stopAt) {
  let stopped = false;
  const never = () => new Promise(() => {});
  const wrap = (op) => async (arg) => {
    if (stopped || stopAt(op, arg)) {
      stopped = true;
      return never();
    }
    return store[op](arg);
  };
  return { get: wrap('get'), set: wrap('set'), remove: wrap('remove'), get stopped() { return stopped; } };
}

export function clock(start = 1_800_000_000_000) {
  const c = { t: start, now: () => c.t };
  return c;
}

export const COMPANIES = {
  LATVENERGO: '40003032949',
  RIMI: '40003053029',
  SWEDBANK: '40003074764',
  MAXIMA: '40003520643',
  CITADELE: '40103303559',
  BITE: '40003742426',
  LUX: '40003192262',
  DB: '50003118721',
  TET: '40003052786',
  LMT: '50003050931',
  ELKO: '40003129564',
  DEPO: '50003719281',
};

/** The dev server on a free port, with the companies above as its register. */
export async function devServer(redirects = ['https://test.chromiumapp.org/oauth']) {
  const rows = Object.entries(COMPANIES).map(([name, code]) => ({ id: code, code, legalName: `SIA "${name}"`, shortName: name, status: 'REGISTERED', type: 'LIMITED_LIABILITY_COMPANY_SIA' }));
  const byCode = new Map(rows.map((r) => [r.code, r]));
  const byName = new Map(rows.map((r) => [normalizeName(r.shortName), [r]]));
  const dev = createDevServer({ register: { byCode, byName, byId: new Map(), byFormer: new Map() }, redirects });
  const { port } = await dev.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${port}`;
  const control = async (path, body) => (await fetch(base + path, { method: body === undefined ? 'GET' : 'POST', body: body === undefined ? undefined : JSON.stringify(body) })).json();
  return { dev, base, control, redirect: redirects[0], close: () => dev.close() };
}
