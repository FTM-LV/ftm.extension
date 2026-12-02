// The dev server's stand-in for FTM's authorization server and the account
// endpoints (docs/api-contract.md sections 4 and 5): authorize with a local
// consent page (account, workspace, allow or deny), the token endpoint with
// PKCE, refresh-token rotation and reuse detection, revocation, and
// /api/v1/ext/me, monitoring/companies (ETag), PUT/DELETE and changes.
//
// It runs inside tools/dev-server.js. Every error of the contract's table can
// also be asked for on purpose (faults), and the tests can revoke a grant as
// the website would, expire access tokens, or change an account's plan,
// role or membership (control()).

import crypto from 'node:crypto';
import { testAccounts, newAccount, used, rights, seesMonitoring, PLANS } from './accounts.js';
import { identity } from './cards.js';

export const CLIENT_ID = 'ftm-browser-extension';
const SCOPES = ['identity:read', 'monitoring:read', 'monitoring:write'];
const CODE_TTL_MS = 60 * 1000;
/** The account endpoints' limits per grant (the backend adds a per-address budget above these). */
export const EXT_LIMITS = { perMinute: 60, perDay: 5000 };
const REQUEST_TTL_MS = 10 * 60 * 1000;

const MESSAGE_KEYS = {
  invalid_token: 'error.unauthorized',
  forbidden: 'error.forbidden',
  plan_required: 'error.plan_required',
  workspace_access_lost: 'error.forbidden',
  not_found: 'error.not_found',
  limit_reached: 'monitoring.errors.monitoring_limit',
  monitored_by_group: 'monitoring.errors.monitored_by_group',
  rate_limited: 'error.rate_limited',
  invalid_request: 'error.invalid_input',
  db_error: 'error.database.query_failed',
};

const token = () => crypto.randomBytes(24).toString('base64url');
const s256 = (verifier) => crypto.createHash('sha256').update(verifier).digest('base64url');
const escape = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/**
 * @param {{register: object, redirects?: string[], now?: () => number}} options
 *   `redirects`: the redirect addresses accepted (the dev build's https://<id>.chromiumapp.org/oauth)
 */
export function createAccountApi({ register, redirects = [], now = () => Date.now() }) {
  let s = fresh();

  function fresh() {
    return {
      accounts: testAccounts({ now: now() }),
      redirects: new Set(redirects),
      requests: new Map(), // consent request id -> {params, at}
      codes: new Map(), // code -> {grant, challenge, redirectUri, resource, expiresAt, used}
      grants: new Map(), // id -> {email, workspace, scope, revoked, refresh, old: Set, rotations, reuse}
      access: new Map(), // access token -> {grant, expiresAt}
      refresh: new Map(), // refresh token -> grant id (current and old)
      accessTtl: 3600,
      limits: { ...EXT_LIMITS },
      windows: new Map(), // grant:span -> {start, count}
      auto: null, // {account, workspace, decision}: decide without the consent page
      log: [],
    };
  }

  // --- helpers --------------------------------------------------------------

  function json(res, status, body, headers = {}) {
    const text = JSON.stringify(body);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(text), 'Cache-Control': 'private, no-store', ...headers });
    res.end(text);
  }

  function html(res, status, body) {
    res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(body);
  }

  function apiError(res, status, code, extra = {}, headers = {}) {
    json(res, status, { code, message_key: MESSAGE_KEYS[code] || 'error.unknown', ...extra }, headers);
  }

  function oauthError(res, status, error, description) {
    json(res, status, { error, error_description: description }, { 'Cache-Control': 'no-store' });
  }

  function redirect(res, location) {
    res.writeHead(302, { Location: location, 'Cache-Control': 'no-store' });
    res.end();
  }

  const workspaceOf = (grant) => {
    const account = s.accounts.get(grant.email);
    const ws = account && account.workspaces.find((w) => w.id === grant.workspace);
    return { account, ws };
  };

  const monitoring = (ws) => (seesMonitoring(ws) ? { used: used(ws), limit: ws.limit } : null);

  /** Seconds to wait when the grant is over a limit, or 0 (and the request is counted). */
  function overLimit(grantId) {
    const t = now();
    let wait = 0;
    for (const [span, limit] of [[60000, s.limits.perMinute], [86400000, s.limits.perDay]]) {
      if (!limit) continue;
      const key = `${grantId}:${span}`;
      let w = s.windows.get(key);
      if (!w || t >= w.start + span) s.windows.set(key, (w = { start: t, count: 0 }));
      if (w.count >= limit) wait = Math.max(wait, Math.ceil((w.start + span - t) / 1000));
    }
    if (wait) return wait;
    // A limit of 0 is off: it has no window to count in.
    for (const span of [60000, 86400000]) {
      const w = s.windows.get(`${grantId}:${span}`);
      if (w) w.count++;
    }
    return 0;
  }

  // The scope each route needs (a token without it: 403 forbidden, insufficient_scope).
  const NEEDS = { me: 'identity:read', companies: 'monitoring:read', changes: 'monitoring:read', put: 'monitoring:write', delete: 'monitoring:write' };

  function issue(grantId) {
    const grant = s.grants.get(grantId);
    const access = token();
    const refresh = token();
    if (grant.refresh) grant.old.add(grant.refresh);
    grant.refresh = refresh;
    s.access.set(access, { grant: grantId, expiresAt: now() + s.accessTtl * 1000 });
    s.refresh.set(refresh, grantId);
    return { access_token: access, token_type: 'Bearer', expires_in: s.accessTtl, refresh_token: refresh, scope: grant.scope };
  }

  function revokeGrant(grantId) {
    const grant = s.grants.get(grantId);
    if (grant) grant.revoked = true;
  }

  // --- authorize and the consent page ---------------------------------------------

  function checkAuthorize(q, base) {
    if (q.get('client_id') !== CLIENT_ID) return 'unknown client_id';
    if (!s.redirects.has(q.get('redirect_uri') || '')) return 'redirect_uri is not on the list for this environment';
    if (q.get('response_type') !== 'code') return 'response_type must be code';
    if (q.get('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(q.get('code_challenge') || '')) return 'PKCE S256 is required';
    if (q.get('resource') !== `${base}/api/v1/ext`) return 'resource must be the account endpoints';
    const scope = (q.get('scope') || '').split(' ').filter(Boolean);
    if (!scope.length || scope.some((x) => !SCOPES.includes(x))) return 'unknown scope';
    if (!q.get('state')) return 'state is required';
    return null;
  }

  function decide(res, params, { account, workspace, decision }, base) {
    const target = new URL(params.get('redirect_uri'));
    target.searchParams.set('state', params.get('state'));
    target.searchParams.set('iss', base);
    if (decision !== 'allow') {
      target.searchParams.set('error', 'access_denied');
      return redirect(res, target.toString());
    }
    let person = s.accounts.get(account);
    if (!person && account === 'new@example.com') s.accounts.set(account, (person = newAccount(account)));
    const ws = person && person.workspaces.find((w) => w.id === workspace);
    if (!person || !ws) {
      target.searchParams.set('error', 'invalid_request');
      return redirect(res, target.toString());
    }
    const grantId = token();
    s.grants.set(grantId, { id: grantId, email: person.email, workspace: ws.id, scope: params.get('scope'), revoked: false, refresh: null, old: new Set(), rotations: 0, reuse: 0 });
    const code = token();
    s.codes.set(code, { grant: grantId, challenge: params.get('code_challenge'), redirectUri: params.get('redirect_uri'), resource: params.get('resource'), expiresAt: now() + CODE_TTL_MS, used: false });
    target.searchParams.set('code', code);
    return redirect(res, target.toString());
  }

  const PAGE_CSS = `body{margin:0;background:#f5f6fc;color:#24292f;font:15px/1.5 system-ui,sans-serif}main{max-width:520px;margin:32px auto;padding:0 16px}
.dev{font:12px ui-monospace,monospace;color:#57606a;border:1px dashed #d8d3ca;padding:6px 10px;margin-bottom:16px}
.card{background:#fff;border:1px solid #d8d3ca;border-radius:2px;padding:20px;margin-bottom:16px}h1{font-size:20px;margin:0 0 4px}h2{font-size:15px;margin:0 0 10px}
p{margin:0 0 10px;color:#57606a}label{display:flex;gap:10px;align-items:flex-start;padding:8px 0;border-bottom:1px solid #eef1f4;cursor:pointer}label small{display:block;color:#57606a}
select{font:inherit;padding:8px;width:100%;margin:6px 0 14px}ul{margin:0 0 10px;padding-left:18px;color:#57606a}code{background:#eef1f4;padding:1px 5px}
.row{display:flex;gap:10px;flex-wrap:wrap;margin-top:8px}button{font:600 15px system-ui,sans-serif;padding:10px 16px;border-radius:2px;border:1px solid #0860ca;background:#0860ca;color:#fff;cursor:pointer}
button.secondary{background:#fff;color:#24292f;border-color:#6e7781}button:focus-visible{outline:2px solid #0860ca;outline-offset:2px}`;

  function consentPage(res, id, params, email) {
    const head = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>FTM: allow the browser extension</title><style>${PAGE_CSS}</style></head><body><main>
<p class="dev">Local stand-in for FTM's consent page (tools/dev-server). On ftm.lv the person signs in here, with Google or two-factor if they use them.</p>`;
    if (!email) {
      const options = [...s.accounts.values()].filter((a) => a.email !== 'new@example.com')
        .map((a, i) => `<label><input type="radio" name="account" value="${escape(a.email)}"${i === 0 ? ' checked' : ''}><span>${escape(a.email)}<small>${escape(a.label)}</small></span></label>`)
        .join('');
      return html(res, 200, `${head}<form class="card" method="get" action="/oauth/consent"><h1>Sign in to FTM</h1><p>Choose a test account.</p>
<input type="hidden" name="request" value="${escape(id)}">${options}<label><input type="radio" name="account" value="new@example.com"><span>I have no FTM account yet<small>Creates new@example.com with a Free personal workspace</small></span></label>
<div class="row"><button type="submit" id="continue">Continue</button></div></form></main></body></html>`);
    }
    const person = s.accounts.get(email) || (email === 'new@example.com' ? newAccount(email) : null);
    if (!person) return html(res, 400, `${head}<div class="card"><h1>Unknown account</h1></div></main></body></html>`);
    const workspaces = person.workspaces.map((w) => `<option value="${escape(w.id)}">${escape(w.name)} · ${escape(w.plan.name)}</option>`).join('');
    const scopes = params.get('scope').split(' ').map((x) => `<li><code>${escape(x)}</code></li>`).join('');
    return html(res, 200, `${head}<form class="card" method="post" action="/oauth/consent"><h1>FTM browser extension</h1><p>is asking to connect to your FTM account <strong>${escape(person.email)}</strong>.</p>
<h2>Requested access</h2><ul>${scopes}</ul><p>See the workspace’s plan, and see and change its company monitoring.</p>
<input type="hidden" name="request" value="${escape(id)}"><input type="hidden" name="account" value="${escape(person.email)}">
<h2><label for="workspace" style="display:block;border:0;padding:0">Workspace</label></h2><select id="workspace" name="workspace">${workspaces}</select>
<div class="row"><button type="submit" name="decision" value="allow" id="allow">Allow</button><button type="submit" name="decision" value="deny" id="deny" class="secondary">Deny</button></div></form></main></body></html>`);
  }

  // --- the account endpoints ---------------------------------------------------------

  function authorized(req, res) {
    const header = String(req.headers.authorization || '');
    const m = /^Bearer ([A-Za-z0-9_-]+)$/.exec(header);
    const entry = m && s.access.get(m[1]);
    const grant = entry && s.grants.get(entry.grant);
    if (!entry || entry.expiresAt <= now() || !grant || grant.revoked) {
      apiError(res, 401, 'invalid_token', {}, { 'WWW-Authenticate': 'Bearer error="invalid_token"' });
      return null;
    }
    const { account, ws } = workspaceOf(grant);
    if (!account || account.disabled || !ws || !ws.members) {
      apiError(res, 403, 'workspace_access_lost');
      return null;
    }
    return { grant, account, ws };
  }

  function etagOf(ws) {
    return `W/"${ws.id}-${ws.version}"`;
  }

  function handleExt(req, res, url, take) {
    const path = url.pathname.slice('/api/v1/ext/'.length);
    const route =
      req.method === 'GET' && path === 'me' ? 'me'
        : req.method === 'GET' && path === 'monitoring/companies' ? 'companies'
          : req.method === 'GET' && path === 'monitoring/changes' ? 'changes'
            : /^monitoring\/companies\/[^/]+$/.test(path) && (req.method === 'PUT' || req.method === 'DELETE') ? (req.method === 'PUT' ? 'put' : 'delete')
              : null;
    if (!route) return apiError(res, 404, 'not_found');
    const fault = take(route);
    if (fault) {
      const extra = fault.code === 'limit_reached' ? { monitoring: fault.monitoring || { used: 10, limit: 10 } } : {};
      const headers = fault.retryAfter !== undefined ? { 'Retry-After': String(fault.retryAfter) } : {};
      if (fault.status === 401) headers['WWW-Authenticate'] = 'Bearer error="invalid_token"';
      return apiError(res, fault.status, fault.code || 'db_error', extra, headers);
    }
    const who = authorized(req, res);
    if (!who) return;
    const { account, ws, grant } = who;
    const wait = overLimit(grant.id);
    if (wait) return apiError(res, 429, 'rate_limited', {}, { 'Retry-After': String(wait) });
    if (!grant.scope.split(' ').includes(NEEDS[route])) return apiError(res, 403, 'forbidden', {}, { 'WWW-Authenticate': `Bearer error="insufficient_scope", scope="${NEEDS[route]}"` });

    if (route === 'me') {
      return json(res, 200, { account: { email: account.email }, workspace: { id: ws.id, name: ws.name }, plan: { code: ws.plan.code, name: ws.plan.name, paid: ws.plan.paid }, can: rights(ws), monitoring: monitoring(ws) });
    }
    if (route === 'companies') {
      if (!seesMonitoring(ws)) return apiError(res, 403, 'forbidden');
      const etag = etagOf(ws);
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304, { ETag: etag, 'Cache-Control': 'private, no-store' });
        return res.end();
      }
      return json(res, 200, { direct: [...ws.direct], group: [...ws.group].filter((c) => !ws.direct.has(c)) }, { ETag: etag });
    }
    if (route === 'changes') {
      if (!rights(ws).changes) return apiError(res, 403, 'plan_required');
      const limit = Math.min(50, Math.max(1, Number(url.searchParams.get('limit')) || 20));
      const changes = ws.changes.slice(0, limit).map((c) => {
        const row = register.byCode.get(c.regcode);
        return { id: c.id, regcode: c.regcode, name: row ? identity(row).name : c.regcode, type: c.type, detected_at: c.detected_at };
      });
      return json(res, 200, { changes });
    }
    // PUT and DELETE: the one company the person clicked.
    const regcode = decodeURIComponent(path.split('/').pop());
    if (!rights(ws).monitor) return apiError(res, 403, 'forbidden');
    if (!/^\d{9,11}$/.test(regcode) || !register.byCode.get(regcode)) return apiError(res, 404, 'not_found');
    if (route === 'put') {
      if (!ws.direct.has(regcode)) {
        const counted = ws.group.has(regcode);
        if (!counted && ws.limit !== null && used(ws) >= ws.limit) return apiError(res, 409, 'limit_reached', { monitoring: monitoring(ws) });
        ws.direct.add(regcode);
        ws.version++;
      }
      return json(res, 200, { state: 'direct', monitoring: monitoring(ws) });
    }
    if (ws.direct.has(regcode)) {
      ws.direct.delete(regcode);
      ws.version++;
      return json(res, 200, { state: ws.group.has(regcode) ? 'group' : 'none', monitoring: monitoring(ws) });
    }
    if (ws.group.has(regcode)) return apiError(res, 409, 'monitored_by_group');
    return json(res, 200, { state: 'none' });
  }

  // --- the token endpoint and revocation --------------------------------------------------

  function handleToken(res, form, base) {
    if (form.get('client_id') !== CLIENT_ID) return oauthError(res, 401, 'invalid_client', 'unknown client');
    const type = form.get('grant_type');
    if (type === 'authorization_code') {
      const entry = s.codes.get(form.get('code') || '');
      if (!entry || entry.expiresAt <= now()) return oauthError(res, 400, 'invalid_grant', 'the code is unknown or expired');
      if (entry.used) {
        // A code used twice: the grant it made is revoked (RFC 6749 4.1.2).
        revokeGrant(entry.grant);
        return oauthError(res, 400, 'invalid_grant', 'the code was already used');
      }
      entry.used = true;
      if (form.get('redirect_uri') !== entry.redirectUri) return oauthError(res, 400, 'invalid_grant', 'redirect_uri differs');
      if (form.get('resource') !== `${base}/api/v1/ext`) return oauthError(res, 400, 'invalid_target', 'resource differs');
      if (s256(form.get('code_verifier') || '') !== entry.challenge) return oauthError(res, 400, 'invalid_grant', 'PKCE verification failed');
      return json(res, 200, issue(entry.grant), { 'Cache-Control': 'no-store' });
    }
    if (type === 'refresh_token') {
      const refresh = form.get('refresh_token') || '';
      const grantId = s.refresh.get(refresh);
      const grant = grantId && s.grants.get(grantId);
      if (!grant || grant.revoked) return oauthError(res, 400, 'invalid_grant', 'the grant is revoked or unknown');
      if (grant.refresh !== refresh) {
        // A rotated token used again: the whole grant is revoked.
        grant.reuse++;
        revokeGrant(grantId);
        return oauthError(res, 400, 'invalid_grant', 'refresh token reused; the grant is revoked');
      }
      grant.rotations++;
      return json(res, 200, issue(grantId), { 'Cache-Control': 'no-store' });
    }
    return oauthError(res, 400, 'unsupported_grant_type', 'unsupported grant_type');
  }

  function handleRevoke(res, form) {
    const value = form.get('token') || '';
    const grantId = s.refresh.get(value) || (s.access.get(value) || {}).grant;
    if (grantId) revokeGrant(grantId);
    res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Length': 0 });
    res.end();
  }

  return {
    /** Routes this module answers; false for anything else. */
    async handle(req, res, url, { readBody, take, base, log }) {
      const path = url.pathname;
      if (path.startsWith('/api/v1/ext/')) {
        log({ body: null });
        handleExt(req, res, url, take);
        return true;
      }
      if (!path.startsWith('/oauth/')) return false;
      if (path === '/oauth/authorize' && req.method === 'GET') {
        log({ body: null });
        const fault = take('authorize');
        if (fault) return html(res, fault.status, '<h1>FTM is unavailable</h1>'), true;
        const problem = checkAuthorize(url.searchParams, base);
        // A bad client or redirect address is never redirected to (RFC 6749 4.1.2.1).
        if (problem) return html(res, 400, `<h1>Invalid authorization request</h1><p>${escape(problem)}</p>`), true;
        if (s.auto) return decide(res, url.searchParams, s.auto, base), true;
        const id = token();
        s.requests.set(id, { params: url.searchParams, at: now() });
        redirect(res, `/oauth/consent?request=${id}`);
        return true;
      }
      if (path === '/oauth/consent') {
        const form = req.method === 'POST' ? new URLSearchParams((await readBody(req, 64 * 1024))?.toString('utf8') || '') : url.searchParams;
        const request = s.requests.get(form.get('request') || '');
        if (!request || now() - request.at > REQUEST_TTL_MS) return html(res, 410, '<h1>This request has expired</h1><p>Start again from the extension.</p>'), true;
        if (req.method === 'GET') return consentPage(res, form.get('request'), request.params, form.get('account')), true;
        s.requests.delete(form.get('request'));
        decide(res, request.params, { account: form.get('account'), workspace: form.get('workspace'), decision: form.get('decision') }, base);
        return true;
      }
      if ((path === '/oauth/token' || path === '/oauth/revoke') && req.method === 'POST') {
        const raw = await readBody(req, 16 * 1024);
        const form = new URLSearchParams(raw ? raw.toString('utf8') : '');
        log({ body: Object.fromEntries(form) });
        const fault = take(path === '/oauth/token' ? 'token' : 'revoke');
        if (fault) {
          const headers = fault.retryAfter !== undefined ? { 'Retry-After': String(fault.retryAfter) } : {};
          json(res, fault.status, { error: fault.code || 'server_error' }, headers);
          return true;
        }
        if (path === '/oauth/token') handleToken(res, form, base);
        else handleRevoke(res, form);
        return true;
      }
      json(res, 404, { error: 'not_found' });
      return true;
    },

    /**
     * Test controls (POST /__dev/oauth and /__dev/account).
     *   {action: 'auto', account, workspace, decision}  decide without the consent page
     *   {action: 'manual'}                              the consent page again
     *   {action: 'revoke', account}                     revoked on the website (every grant of the account)
     *   {action: 'expire'}                              every access token expires now
     *   {action: 'ttl', seconds}                        lifetime of new access tokens
     *   {action: 'redirects', add: [...]}               accept more redirect addresses
     *   account: {email, workspace?, plan?, role?, member?, disabled?, limit?,
     *             monitor?: [regcode], stop?: [regcode]}   monitor/stop: changed on the website
     */
    control(kind, input) {
      if (kind === 'oauth') {
        if (input.action === 'auto') s.auto = { account: input.account, workspace: input.workspace, decision: input.decision || 'allow' };
        else if (input.action === 'manual') s.auto = null;
        else if (input.action === 'revoke') for (const g of s.grants.values()) if (g.email === input.account) g.revoked = true;
        else if (input.action === 'expire') for (const a of s.access.values()) a.expiresAt = 0;
        else if (input.action === 'ttl') s.accessTtl = Math.max(1, Number(input.seconds) || 3600);
        else if (input.action === 'redirects') for (const r of input.add || []) s.redirects.add(r);
        return this.summary();
      }
      const account = s.accounts.get(input.email);
      if (!account) return { error: 'unknown account' };
      if (typeof input.disabled === 'boolean') account.disabled = input.disabled;
      const ws = account.workspaces.find((w) => w.id === (input.workspace || account.workspaces[0].id));
      if (ws) {
        if (input.plan && PLANS[input.plan]) {
          ws.plan = PLANS[input.plan];
          ws.limit = PLANS[input.plan].limit;
        }
        if (input.role) ws.role = input.role;
        if (typeof input.workspaceName === 'string') ws.name = input.workspaceName;
        if (typeof input.member === 'boolean') ws.members = input.member;
        if (input.limit !== undefined) ws.limit = input.limit;
        // Companies started or stopped on the website: the list's ETag and `me`'s count follow.
        for (const regcode of [].concat(input.monitor || [])) {
          if (typeof regcode === 'string' && !ws.direct.has(regcode)) {
            ws.direct.add(regcode);
            ws.version++;
          }
        }
        for (const regcode of [].concat(input.stop || [])) if (ws.direct.delete(regcode)) ws.version++;
      }
      if (input.extLimits) Object.assign(s.limits, input.extLimits);
      return { ok: true };
    },

    /** Grants as the tests see them: no tokens, only what happened. */
    summary() {
      return {
        auto: s.auto,
        grants: [...s.grants.values()].map((g) => ({ email: g.email, workspace: g.workspace, revoked: g.revoked, rotations: g.rotations, reuse: g.reuse, scope: g.scope })),
      };
    },

    reset() {
      const keep = s.redirects;
      s = fresh();
      s.redirects = keep;
    },
  };
}
