#!/usr/bin/env node
// Polite fetcher for the measurement pages. Public static HTML only, a
// generic browser User-Agent, one request a second per site at most,
// robots.txt honoured for every path, and a hard cap on the total number of
// requests (robots.txt files included). Pages are saved under .local/ only;
// they are other publishers' content and are never committed.
//
// Usage:
//   node tools/measure/fetch.js --out .local/fetched --cap 400 URL...
//   node tools/measure/fetch.js --out .local/fetched --cap 400 --list urls.txt
// Each URL may be prefixed with "<label> " to set the site label in the index.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36';
const GAP_MS = 1100;

function args(argv) {
  const out = { urls: [], out: '.local/fetched', cap: 400 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out') out.out = argv[++i];
    else if (a === '--cap') out.cap = Number(argv[++i]);
    else if (a === '--list') out.urls.push(...fs.readFileSync(argv[++i], 'utf8').split('\n').map((s) => s.trim()).filter((s) => s && !s.startsWith('#')));
    else out.urls.push(a);
  }
  return out;
}

// --- robots.txt -------------------------------------------------------------

/** Rules of the group that applies to us (`*`), as [{allow, pattern}]. */
export function parseRobots(text) {
  const groups = [];
  let current = null;
  let lastWasAgent = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const field = m[1].toLowerCase();
    const value = m[2].trim();
    if (field === 'user-agent') {
      if (!lastWasAgent || !current) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
    } else {
      lastWasAgent = false;
      if (!current) continue;
      if (field === 'allow' || field === 'disallow') current.rules.push({ allow: field === 'allow', pattern: value });
    }
  }
  const star = groups.filter((g) => g.agents.includes('*'));
  return star.flatMap((g) => g.rules);
}

function patternToRegExp(pattern) {
  let src = '';
  for (const ch of pattern) {
    if (ch === '*') src += '.*';
    else if (ch === '$') src += '$';
    else src += ch.replace(/[.+?^{}()|[\]\\]/g, '\\$&');
  }
  return new RegExp('^' + src);
}

/** Longest matching rule wins; Allow wins a tie; no rule means allowed. */
export function robotsAllows(rules, pathAndQuery) {
  let best = null;
  for (const r of rules) {
    if (r.pattern === '') continue; // "Disallow:" with nothing allows everything
    if (!patternToRegExp(r.pattern).test(pathAndQuery)) continue;
    if (!best || r.pattern.length > best.pattern.length || (r.pattern.length === best.pattern.length && r.allow)) best = r;
  }
  return !best || best.allow;
}

// --- fetching ---------------------------------------------------------------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function get(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 25000);
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', 'Accept-Language': 'lv,en;q=0.8' },
      redirect: 'follow',
      signal: ctrl.signal,
    });
    const type = res.headers.get('content-type') || '';
    const body = await res.text();
    return { status: res.status, type, body, finalUrl: res.url };
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  const opts = args(process.argv.slice(2));
  fs.mkdirSync(opts.out, { recursive: true });
  const indexPath = path.join(opts.out, 'index.json');
  const index = fs.existsSync(indexPath) ? JSON.parse(fs.readFileSync(indexPath, 'utf8')) : [];
  const ledgerPath = path.join(opts.out, 'requests.log');
  const ledger = fs.existsSync(ledgerPath) ? fs.readFileSync(ledgerPath, 'utf8').split('\n').filter(Boolean) : [];
  let used = ledger.length;
  const have = new Set(index.map((it) => it.url));
  const robotsCache = new Map();
  const lastHit = new Map();

  const jobs = opts.urls.map((line) => {
    const parts = line.split(/\s+/);
    const url = parts.length > 1 ? parts[1] : parts[0];
    const label = parts.length > 1 ? parts[0] : new URL(url).hostname.replace(/^www\./, '');
    return { url, label };
  });
  // one queue per host, hosts in parallel
  const byHost = new Map();
  for (const j of jobs) {
    const host = new URL(j.url).host;
    if (!byHost.has(host)) byHost.set(host, []);
    byHost.get(host).push(j);
  }

  const record = (url, status) => {
    used++;
    fs.appendFileSync(ledgerPath, `${new Date().toISOString()}\t${status}\t${url}\n`);
  };

  async function politeGet(host, url) {
    const wait = (lastHit.get(host) || 0) + GAP_MS - Date.now();
    if (wait > 0) await sleep(wait);
    lastHit.set(host, Date.now());
    return get(url);
  }

  async function robotsFor(origin, host) {
    if (robotsCache.has(origin)) return robotsCache.get(origin);
    let rules = [];
    if (used >= opts.cap) throw new Error('request cap reached');
    try {
      const r = await politeGet(host, origin + '/robots.txt');
      record(origin + '/robots.txt', r.status);
      if (r.status >= 200 && r.status < 300) rules = parseRobots(r.body);
      else if (r.status === 401 || r.status === 403) rules = [{ allow: false, pattern: '/' }];
    } catch (e) {
      record(origin + '/robots.txt', 'error');
    }
    robotsCache.set(origin, rules);
    return rules;
  }

  await Promise.all(
    [...byHost.entries()].map(async ([host, list]) => {
      for (const job of list) {
        if (have.has(job.url)) continue;
        const u = new URL(job.url);
        try {
          const rules = await robotsFor(u.origin, host);
          if (!robotsAllows(rules, u.pathname + u.search)) {
            console.log('robots.txt disallows', job.url);
            continue;
          }
          if (used >= opts.cap) {
            console.log('request cap reached, skipping', job.url);
            continue;
          }
          const r = await politeGet(host, job.url);
          record(job.url, r.status);
          if (r.status !== 200 || !/html|xml/i.test(r.type)) {
            console.log(r.status, r.type, job.url);
            continue;
          }
          const file = path.join(job.label.replace(/[^a-z0-9.-]/gi, '_'), crypto.createHash('sha1').update(job.url).digest('hex').slice(0, 12) + '.html');
          fs.mkdirSync(path.join(opts.out, path.dirname(file)), { recursive: true });
          fs.writeFileSync(path.join(opts.out, file), r.body);
          index.push({ site: job.label, url: job.url, final_url: r.finalUrl, file, size: r.body.length, fetched: new Date().toISOString() });
          have.add(job.url);
          fs.writeFileSync(indexPath, JSON.stringify(index, null, 1));
          console.log('ok', r.body.length, job.label, job.url);
        } catch (e) {
          console.log('error', job.url, e.message);
        }
      }
    }),
  );
  console.log('requests used', used, 'of', opts.cap);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
