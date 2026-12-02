// Signing in: PKCE, state, the authorize address, reading the address the
// sign-in window came back to (src/background/oauth.js), and where a token
// may be sent (src/background/token-rule.js).

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { base64url, challengeFor, randomString, authorizeUrl, newSignIn, readRedirect, flowFailure, PENDING_TTL_MS, SCOPE } from '../src/background/oauth.js';
import { tokenMayGoTo, assertTokenTarget } from '../src/background/token-rule.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const webcrypto = crypto.webcrypto;
const BASE = 'https://api.ftm.lv';
const REDIRECT = 'https://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/oauth';

describe('PKCE and state', () => {
  test('the S256 challenge of RFC 7636 appendix B', async () => {
    assert.equal(await challengeFor(webcrypto, 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'), 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  });

  test('base64url has no padding and no + or /', () => {
    assert.equal(base64url(new Uint8Array([251, 255, 191])), '-_-_');
    assert.equal(base64url(new Uint8Array([1])), 'AQ');
  });

  test('a verifier is 43 unreserved characters from 32 random bytes; no two alike', () => {
    const seen = new Set();
    for (let i = 0; i < 200; i++) {
      const v = randomString(webcrypto, 32);
      assert.match(v, /^[A-Za-z0-9_-]{43}$/);
      seen.add(v);
    }
    assert.equal(seen.size, 200);
  });

  test('a new sign-in: what is kept, and the authorize address exactly as the contract lists it', async () => {
    const { pending, url } = await newSignIn({ crypto: webcrypto, base: BASE, redirectUri: REDIRECT, now: 1000 });
    assert.match(pending.verifier, /^[A-Za-z0-9_-]{43}$/);
    assert.match(pending.state, /^[A-Za-z0-9_-]{22}$/);
    assert.equal(pending.redirectUri, REDIRECT);
    assert.equal(pending.at, 1000);
    const u = new URL(url);
    assert.equal(u.origin + u.pathname, 'https://api.ftm.lv/oauth/authorize');
    assert.deepEqual([...u.searchParams.keys()], ['response_type', 'client_id', 'redirect_uri', 'code_challenge', 'code_challenge_method', 'state', 'resource', 'scope']);
    assert.equal(u.searchParams.get('response_type'), 'code');
    assert.equal(u.searchParams.get('client_id'), 'ftm-browser-extension');
    assert.equal(u.searchParams.get('redirect_uri'), REDIRECT);
    assert.equal(u.searchParams.get('code_challenge'), await challengeFor(webcrypto, pending.verifier));
    assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(u.searchParams.get('state'), pending.state);
    assert.equal(u.searchParams.get('resource'), 'https://api.ftm.lv/api/v1/ext');
    assert.equal(u.searchParams.get('scope'), 'identity:read monitoring:read monitoring:write');
    assert.equal(SCOPE, 'identity:read monitoring:read monitoring:write');
    assert.ok(!url.includes(pending.verifier), 'the verifier never leaves the extension');
  });

  test('authorizeUrl encodes every value', () => {
    const url = authorizeUrl({ base: BASE, redirectUri: REDIRECT, challenge: 'a+b', state: 's&t' });
    assert.ok(url.includes('code_challenge=a%2Bb') && url.includes('state=s%26t'));
  });
});

describe('the address the sign-in window came back to', () => {
  const pending = { state: 'STATE123', verifier: 'v', redirectUri: REDIRECT, at: 0 };
  const read = (query, options = {}) => readRedirect(`${REDIRECT}?${query}`, options.pending || pending, { base: BASE, now: options.now ?? 1000 });

  test('a code with the right state and issuer', () => {
    assert.deepEqual(read('code=C0DE&state=STATE123&iss=https%3A%2F%2Fapi.ftm.lv'), { kind: 'code', code: 'C0DE' });
    assert.deepEqual(read('code=C0DE&state=STATE123'), { kind: 'code', code: 'C0DE' }, 'iss is checked when present');
    assert.deepEqual(read('code=C0DE&state=STATE123&iss=https%3A%2F%2Fapi.ftm.lv%2F'), { kind: 'code', code: 'C0DE' }, 'a trailing slash is the same issuer');
  });

  test('refused on the consent page, FTM unavailable, other errors', () => {
    assert.equal(read('error=access_denied&state=STATE123').kind, 'denied');
    assert.equal(read('error=temporarily_unavailable&state=STATE123').kind, 'unavailable');
    assert.equal(read('error=server_error&state=STATE123').kind, 'unavailable');
    assert.equal(read('error=invalid_scope&state=STATE123').kind, 'error');
  });

  test('never acted on: a foreign state, a wrong issuer, another address, no sign-in started, a stale one', () => {
    assert.equal(read('code=C&state=OTHER').kind, 'error');
    assert.equal(read('code=C').kind, 'error');
    assert.equal(read('code=C&state=STATE123&iss=https%3A%2F%2Fevil.example').kind, 'error');
    assert.equal(readRedirect('https://evil.chromiumapp.org/oauth?code=C&state=STATE123', pending, { base: BASE, now: 1 }).kind, 'error');
    assert.equal(readRedirect(`${REDIRECT}/other?code=C&state=STATE123`, pending, { base: BASE, now: 1 }).kind, 'error');
    assert.equal(readRedirect(`${REDIRECT}?code=C&state=STATE123`, null, { base: BASE, now: 1 }).kind, 'error');
    assert.equal(read('code=C&state=STATE123', { now: PENDING_TTL_MS + 1 }).kind, 'error');
    assert.equal(read('state=STATE123').kind, 'error', 'no code');
    assert.equal(readRedirect('not a url', pending, { base: BASE, now: 1 }).kind, 'error');
  });

  test('Chrome’s window errors: closed by the person, the page did not load', () => {
    assert.equal(flowFailure('The user did not approve access.'), 'cancelled');
    assert.equal(flowFailure('Authorization page could not be loaded.'), 'unavailable');
    assert.equal(flowFailure('net::ERR_NAME_NOT_RESOLVED'), 'unavailable');
    assert.equal(flowFailure('User interaction required.'), 'error');
    assert.equal(flowFailure(undefined), 'error');
  });
});

describe('where a token may go', () => {
  test('only /oauth/ and /api/v1/ext/ on the build’s API host', () => {
    for (const ok of ['https://api.ftm.lv/oauth/token', 'https://api.ftm.lv/oauth/revoke', 'https://api.ftm.lv/api/v1/ext/me', 'https://api.ftm.lv/api/v1/ext/monitoring/companies/40003032949']) assert.equal(tokenMayGoTo(ok, BASE), true, ok);
    for (const bad of [
      'https://api.ftm.lv/api/v1/com/registry/resolve',
      'https://api.ftm.lv/api/v1/com/registry/records/40003032949/card',
      'https://api.ftm.lv/api/v1/ext/../com/registry/resolve',
      'https://api.ftm.lv/api/v1/extra',
      'https://ftm.lv/api/v1/ext/me',
      'https://staging-api.ftm.lv/api/v1/ext/me',
      'http://api.ftm.lv/api/v1/ext/me',
      'https://api.ftm.lv.evil.example/api/v1/ext/me',
      'https://user:pw@api.ftm.lv/api/v1/ext/me',
      'not a url',
    ]) assert.equal(tokenMayGoTo(bad, BASE), false, bad);
    assert.throws(() => assertTokenTarget('https://api.ftm.lv/api/v1/com/registry/resolve', BASE));
  });

  test('the company endpoints cannot carry a token: api.js has no access to one, and only tokens.js and ext-api.js send one', () => {
    const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
    assert.ok(!/token|Authorization/i.test(read('src/background/api.js').replace(/\/\/.*$/gm, '')), 'api.js mentions no token');
    assert.ok(!/tokens|ext-api/.test(read('src/background/answers.js')));
    const senders = [];
    const walk = (dir) => {
      for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
        const rel = `${dir}/${e.name}`;
        if (e.isDirectory()) walk(rel);
        else if (rel.endsWith('.js') && /Authorization|refresh_token/.test(read(rel).replace(/^\s*\/\/.*$/gm, ''))) senders.push(rel);
      }
    };
    walk('src');
    assert.deepEqual(senders.sort(), ['src/background/ext-api.js', 'src/background/tokens.js']);
  });
});
