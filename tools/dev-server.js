#!/usr/bin/env node
// A local stand-in for the FTM API (docs/api-contract.md), for the "dev"
// build and the browser tests. The two company endpoints answer from the
// register name list in .local/names.tsv with the contract's matching rules
// (the measurement's simulation, tools/measure/register.js, plus the
// backend's apostrophe rule) and generated cards (tools/dev-server/cards.js).
// Signing in and the account endpoints (sections 4 and 5) are in
// tools/dev-server/account-api.js, with test accounts in accounts.js. Errors
// and limits can be triggered on purpose.
//
//   node tools/dev-server.js [--port 8787] [--data .local] [--delay 0]
//
// Like the real API it sends no CORS headers: only the extension's service
// worker, which holds the host permission, can read its answers.
//
// Controls (for tests and for trying the error states by hand):
//   POST /__dev/fault   {"endpoint": "resolve"|"card"|"authorize"|"token"|"revoke"|"me"|"companies"|"put"|"delete"|"changes",
//                        "status": 429, "code": "rate_limited", "retryAfter": 30, "times": 1}
//                        the next `times` answers fail (-1: until reset)
//   POST /__dev/oauth   {"action": "auto", "account": "monitor@example.com", "workspace": "ws-monitor"}  no consent page
//                       {"action": "revoke", "account": "…"} as on the website · {"action": "expire"} access tokens
//   POST /__dev/account {"email": "…", "plan": "free", "role": "viewer", "member": false, "disabled": true}
//                       {"email": "…", "monitor": ["<regcode>"], "stop": ["<regcode>"]} as on the website
//   GET  /__dev/oauth    grants: rotations, reuse detected, revoked
//   POST /__dev/config  {"delayMs": 0, "limits": {"resolvePerMinute": 30, "cardPerMinute": 60,
//                        "resolvePerDay": 2000, "cardPerDay": 1500}, "scenarios": {"<regcode>": "loss"},
//                        "cards": {"<regcode>": {card body}}}
//                        `cards`: answer these companies with the given card bodies (and their
//                        identity fields in resolve's `companies`), e.g. answers saved from staging
//   POST /__dev/reset   faults, counters, request log and config back to the start
//   GET  /__dev/requests the API requests received (method, path, selected headers, body)
//
// Examples:
//   curl -X POST localhost:8787/__dev/fault -d '{"endpoint":"resolve","status":429,"code":"rate_limited","retryAfter":30}'
//   curl -X POST localhost:8787/__dev/fault -d '{"endpoint":"resolve","status":503,"code":"name_lookup_unavailable","retryAfter":60}'

import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadRegister, FORM_TYPES } from './measure/register.js';
import { normalizeName, isCompanyRegcode } from '../src/detect.js';
import { card as makeCard, identity } from './dev-server/cards.js';
import { createAccountApi } from './dev-server/account-api.js';
import { readKeys, extensionId } from './make-key.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAX_BODY = 16 * 1024;
const APOSTROPHES = /['’‘ʼ`´]/g;
const HAS_APOSTROPHE = /['’‘ʼ`´]/;
const MESSAGE_KEYS = {
  invalid_request: 'error.invalid_input',
  invalid_registration_code: 'error.invalid_input',
  not_found: 'error.not_found',
  rate_limited: 'error.rate_limited',
  name_lookup_unavailable: 'error.service_unavailable',
  resolve_timeout: 'error.service_unavailable',
  card_timeout: 'error.service_unavailable',
  db_error: 'error.database.query_failed',
};

const DEFAULT_LIMITS = { resolvePerMinute: 30, resolvePerDay: 2000, cardPerMinute: 60, cardPerDay: 1500 };
const ENDPOINTS = ['resolve', 'card', 'authorize', 'token', 'revoke', 'me', 'companies', 'put', 'delete', 'changes'];

/** The sign-in redirect addresses this server accepts: the dev build's, and any given. */
function devRedirects(extra = []) {
  const keys = readKeys();
  return [...(keys.dev ? [`https://${extensionId(keys.dev.key)}.chromiumapp.org/oauth`] : []), ...extra];
}

/**
 * @param {{data?: string, register?: object, delayMs?: number}} options
 */
export function createDevServer(options = {}) {
  const register = options.register || loadRegister(options.data || path.join(ROOT, '.local'));
  const accounts = createAccountApi({ register, redirects: devRedirects(options.redirects) });
  const state = fresh();

  function fresh() {
    return {
      faults: Object.fromEntries(ENDPOINTS.map((e) => [e, []])),
      windows: new Map(),
      requests: [],
      delayMs: options.delayMs || 0,
      limits: { ...DEFAULT_LIMITS },
      scenarios: {},
      cards: {},
    };
  }

  /** resolve's `companies` entry: a given card's identity fields, or the generated ones. */
  function companyOf(row) {
    const given = state.cards[row.code];
    if (!given) return identity(row);
    const { regcode, name, type, status, registered, terminated, address } = given;
    return { regcode, name, type, status, registered, terminated, address };
  }

  // --- matching (contract section 1, backend docs/browser-extension.md) ---------

  function candidates(form, text) {
    const key = normalizeName(text);
    if (!key) return [];
    const rows = register.byName.get(key) || [];
    const types = FORM_TYPES[String(form || '').trim().toUpperCase()];
    return types ? rows.filter((r) => types.includes(r.type)) : rows;
  }

  function decide(rows) {
    const active = rows.filter((r) => r.status === 'REGISTERED');
    if (active.length === 1) return { match: 'exact', regcode: active[0].code, row: active[0] };
    if (active.length > 1) return { match: 'ambiguous', count: active.length };
    if (rows.length === 1) return { match: 'removed', regcode: rows[0].code, row: rows[0] };
    return { match: 'none' };
  }

  function resolveName(form, name) {
    let rows = candidates(form, name);
    // A name with apostrophes is also tried without them (the register's short names drop them).
    if (!rows.length && HAS_APOSTROPHE.test(name)) rows = candidates(form, name.replace(APOSTROPHES, ''));
    return decide(rows);
  }

  function resolve(body) {
    const answer = { companies: {}, codes: {}, names: [] };
    for (const code of body.codes || []) {
      const row = isCompanyRegcode(code) ? register.byCode.get(code) : null;
      answer.codes[code] = row ? 'found' : 'not_found';
      if (row) answer.companies[code] = companyOf(row);
    }
    for (const entry of body.names || []) {
      const result = resolveName(entry.form, entry.name);
      const out = { match: result.match };
      if (result.regcode) out.regcode = result.regcode;
      if (result.count) out.count = result.count;
      answer.names.push(out);
      if (result.row) answer.companies[result.regcode] = companyOf(result.row);
    }
    return answer;
  }

  // --- limits and faults ---------------------------------------------------------

  function overLimit(endpoint, address) {
    const now = Date.now();
    const perMinute = state.limits[`${endpoint}PerMinute`];
    const perDay = state.limits[`${endpoint}PerDay`];
    let waits = 0;
    for (const [span, limit] of [[60000, perMinute], [86400000, perDay]]) {
      if (!limit) continue;
      const key = `${endpoint}:${span}:${address}`;
      let w = state.windows.get(key);
      if (!w || now >= w.start + span) state.windows.set(key, (w = { start: now, count: 0 }));
      if (w.count >= limit) waits = Math.max(waits, Math.ceil((w.start + span - now) / 1000));
    }
    if (waits) return waits;
    for (const span of [60000, 86400000]) {
      const w = state.windows.get(`${endpoint}:${span}:${address}`);
      if (w) w.count++;
    }
    return 0;
  }

  function takeFault(endpoint) {
    const list = state.faults[endpoint];
    if (!list.length) return null;
    const fault = list[0];
    if (fault.times > 0 && --fault.times === 0) list.shift();
    return fault;
  }

  // --- HTTP ---------------------------------------------------------------------

  function send(res, status, body, headers = {}) {
    const text = JSON.stringify(body);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(text), ...headers });
    res.end(text);
  }

  function error(res, status, code, headers = {}) {
    const cache = status === 404 ? 'public, max-age=300' : 'no-store';
    send(res, status, { code, message_key: MESSAGE_KEYS[code] || 'error.unknown' }, { 'Cache-Control': cache, ...headers });
  }

  function readBody(req, limit) {
    return new Promise((resolve) => {
      const chunks = [];
      let size = 0;
      let over = false;
      req.on('data', (chunk) => {
        size += chunk.length;
        if (size > limit) over = true;
        else chunks.push(chunk);
      });
      req.on('end', () => resolve(over ? null : Buffer.concat(chunks)));
    });
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const address = req.socket.remoteAddress || 'local';

    if (url.pathname.startsWith('/__dev/')) return control(req, res, url);

    // Signing in and the account endpoints.
    const base = `http://${req.headers.host || 'localhost'}`;
    const log = (extra) => {
      state.requests.push({
        at: Date.now(),
        method: req.method,
        path: url.pathname + url.search,
        headers: Object.fromEntries(['x-ftm-client', 'cookie', 'referer', 'origin', 'content-type', 'authorization', 'if-none-match'].filter((h) => req.headers[h] !== undefined).map((h) => [h, req.headers[h]])),
        ...extra,
      });
    };
    if (await accounts.handle(req, res, url, { readBody, take: takeFault, base, log })) return;

    const isResolve = req.method === 'POST' && url.pathname === '/api/v1/com/registry/resolve';
    const cardMatch = req.method === 'GET' && /^\/api\/v1\/com\/registry\/records\/([^/]+)\/card$/.exec(url.pathname);
    if (!isResolve && !cardMatch) return error(res, 404, 'not_found');

    const body = isResolve ? await readBody(req, MAX_BODY) : null;
    const record = {
      at: Date.now(),
      method: req.method,
      path: url.pathname + url.search,
      headers: Object.fromEntries(['x-ftm-client', 'cookie', 'referer', 'origin', 'content-type', 'content-encoding', 'user-agent', 'authorization'].filter((h) => req.headers[h] !== undefined).map((h) => [h, req.headers[h]])),
      // Every header as sent, and the body's bytes: the tests compare these signed in and signed out.
      raw: { headers: req.rawHeaders, body: body ? body.toString('base64') : null },
      body: null,
    };
    state.requests.push(record);
    if (state.delayMs) await new Promise((r) => setTimeout(r, state.delayMs));

    const endpoint = isResolve ? 'resolve' : 'card';
    const fault = takeFault(endpoint);
    if (fault) {
      const headers = fault.retryAfter !== undefined ? { 'Retry-After': String(fault.retryAfter) } : {};
      return error(res, fault.status, fault.code || 'db_error', headers);
    }
    const wait = overLimit(endpoint, address);
    if (wait) return error(res, 429, 'rate_limited', { 'Retry-After': String(wait) });

    if (isResolve) {
      const encoding = String(req.headers['content-encoding'] || 'identity').toLowerCase();
      if (body === null || encoding !== 'identity') return error(res, 400, 'invalid_request');
      let parsed;
      try {
        parsed = JSON.parse(body.toString('utf8'));
      } catch {
        return error(res, 400, 'invalid_request');
      }
      record.body = parsed;
      if (!valid(parsed)) return error(res, 400, 'invalid_request');
      return send(res, 200, resolve(parsed), { 'Cache-Control': 'no-store' });
    }

    const raw = decodeURIComponent(cardMatch[1]).replace(/^LV/i, '');
    if (!/^\d{9,11}$/.test(raw)) return error(res, 400, 'invalid_registration_code');
    const row = register.byCode.get(raw);
    if (!row) return error(res, 404, 'not_found');
    return send(res, 200, state.cards[raw] || makeCard(row, state.scenarios), { 'Cache-Control': 'public, max-age=3600' });
  });

  function valid(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) return false;
    if (body.codes !== undefined && (!Array.isArray(body.codes) || body.codes.length > 50 || body.codes.some((c) => typeof c !== 'string'))) return false;
    if (body.names !== undefined) {
      if (!Array.isArray(body.names) || body.names.length > 50) return false;
      for (const n of body.names) {
        if (!n || typeof n !== 'object' || typeof n.name !== 'string' || [...n.name].length > 120) return false;
        if (n.form !== undefined && typeof n.form !== 'string') return false;
      }
    }
    return true;
  }

  async function control(req, res, url) {
    const body = req.method === 'POST' ? await readBody(req, 1 << 20) : null;
    let input = {};
    try {
      input = body && body.length ? JSON.parse(body.toString('utf8')) : {};
    } catch {
      return send(res, 400, { error: 'bad json' });
    }
    if (url.pathname === '/__dev/fault' && req.method === 'POST') {
      const endpoint = ENDPOINTS.includes(input.endpoint) ? input.endpoint : 'resolve';
      state.faults[endpoint].push({ status: Number(input.status) || 500, code: input.code, retryAfter: input.retryAfter, monitoring: input.monitoring, times: input.times === undefined ? 1 : Number(input.times) });
      return send(res, 200, { ok: true });
    }
    if (url.pathname === '/__dev/oauth') return send(res, 200, req.method === 'POST' ? accounts.control('oauth', input) : accounts.summary());
    if (url.pathname === '/__dev/account' && req.method === 'POST') return send(res, 200, accounts.control('account', input));
    if (url.pathname === '/__dev/config' && req.method === 'POST') {
      if (input.delayMs !== undefined) state.delayMs = Number(input.delayMs) || 0;
      if (input.limits) Object.assign(state.limits, input.limits);
      if (input.scenarios) Object.assign(state.scenarios, input.scenarios);
      if (input.cards) Object.assign(state.cards, input.cards);
      return send(res, 200, { ok: true, limits: state.limits, delayMs: state.delayMs });
    }
    if (url.pathname === '/__dev/reset' && req.method === 'POST') {
      Object.assign(state, fresh());
      accounts.reset();
      return send(res, 200, { ok: true });
    }
    if (url.pathname === '/__dev/requests') {
      const list = state.requests;
      if (url.searchParams.has('clear')) state.requests = [];
      return send(res, 200, list);
    }
    return send(res, 404, { error: 'unknown control' });
  }

  return {
    server,
    register,
    listen(port = 8787, host = 'localhost') {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => resolve(server.address()));
      });
    },
    close() {
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const value = (flag, fallback) => {
    const i = args.indexOf(flag);
    return i >= 0 ? args[i + 1] : fallback;
  };
  const port = Number(value('--port', 8787));
  const started = Date.now();
  const dev = createDevServer({ data: path.resolve(value('--data', path.join(ROOT, '.local'))), delayMs: Number(value('--delay', 0)) });
  await dev.listen(port);
  console.log(`FTM dev API on http://localhost:${port} (${dev.register.byCode.size} register entries, loaded in ${Date.now() - started} ms)`);
}
