#!/usr/bin/env node
// Builds the extension for one environment: an unpacked directory to load in
// Chrome and a zip for the store.
//
//   node tools/build.js production|staging|dev|all [--no-zip]
//
//   production  https://api.ftm.lv           links to https://ftm.lv
//   staging     https://staging-api.ftm.lv   links to https://staging.ftm.lv
//   dev         http://localhost:8787 (tools/dev-server.js)   links to https://ftm.lv
//
// Output: dist/<environment>/ and dist/ftm-extension-<environment>-<version>.zip.
// The output names each build's extension id and the address FTM's
// authorization server must accept for it (https://<id>.chromiumapp.org/oauth).
//
// What the build does to the source:
// - copies src/ as it is (the background service worker and the side panel
//   are ES modules and load unchanged);
// - writes shared/config.js and the manifest for the environment (the API
//   host is the only host permission and the only connect-src; the dev and
//   staging builds carry the public key from tools/keys.json, so their id is
//   stable; the production build has none, the store assigns its id);
// - writes shared/dev-timing.js: the dev build gets the source (the browser
//   tests may shorten the open panel's heartbeat); every other build a stub
//   that reads nothing and shortens nothing, so production and staging run
//   with the fixed timings whatever is stored;
// - writes content.js, the page script. Chrome cannot load a page script as a
//   module, and loading one with import() would need the files listed in
//   web_accessible_resources, which lets every web page probe for the
//   extension. So the page-side modules (src/page/main.js and what it
//   imports, src/detect.js among them) are put into one file: each module in
//   its own function scope, in dependency order, its import lines turned
//   into constants and the word `export` removed. Every other line is the
//   source as written. See docs/extension.md.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { zip } from './zip.js';
import { readKeys, extensionId } from './make-key.js';
import { autoMatches } from '../src/shared/sites.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'src');
const DIST = path.join(ROOT, 'dist');

export const ENVIRONMENTS = {
  production: { api: 'https://api.ftm.lv', site: 'https://ftm.lv', name: null },
  staging: { api: 'https://staging-api.ftm.lv', site: 'https://staging.ftm.lv', name: 'FTM (staging)' },
  dev: { api: 'http://localhost:8787', site: 'https://ftm.lv', name: 'FTM (local)' },
};

// Files of src/ that are not shipped as they are.
const NOT_COPIED = [/^page\/.*\.js$/, /^manifest\.json$/, /^shared\/config\.js$/, /^shared\/dev-timing\.js$/, /^icons\/ftm\.svg$/];

// --- the page script --------------------------------------------------------

const IMPORT_RE = /^import\s*\{([^}]*)\}\s*from\s*'([^']+)';[ \t]*$/gm;
const EXPORT_DECL_RE = /^export\s+((?:async\s+)?function\*?|const|let|class)\s+([A-Za-z_$][\w$]*)/gm;

function moduleId(file) {
  return '__' + path.relative(SRC, file).replace(/\.js$/, '').replace(/[^A-Za-z0-9]/g, '_');
}

/**
 * Put an ES module and everything it imports into one classic script.
 * @param {string} entry absolute path
 * @param {{expose?: boolean, sources?: Record<string, string>}} [options]
 *   `expose`: the script evaluates to the entry module's exports (used by the
 *   tests to load the assembled detector). `sources`: file contents to use in
 *   place of what is on disk, by absolute path (the environment's config).
 * @returns {string}
 */
export function bundle(entry, options = {}) {
  const sources = options.sources || {};
  const modules = [];
  const state = new Map(); // file -> 'visiting' | 'done'

  function visit(file) {
    if (state.get(file) === 'done') return;
    if (state.get(file) === 'visiting') throw new Error(`import cycle at ${path.relative(ROOT, file)}`);
    state.set(file, 'visiting');
    const source = sources[file] ?? fs.readFileSync(file, 'utf8');
    const imports = [];
    let code = source.replace(IMPORT_RE, (whole, names, spec) => {
      if (!spec.startsWith('.')) throw new Error(`${path.relative(ROOT, file)}: only relative imports can be assembled (${spec})`);
      const target = path.resolve(path.dirname(file), spec);
      imports.push(target);
      const bindings = names
        .split(',')
        .map((n) => n.trim())
        .filter(Boolean)
        .map((n) => {
          const m = /^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/.exec(n);
          if (!m) throw new Error(`${path.relative(ROOT, file)}: cannot read import "${n}"`);
          return m[2] ? `${m[1]}: ${m[2]}` : m[1];
        });
      return `const { ${bindings.join(', ')} } = ${moduleId(target)};`;
    });
    const exported = [];
    code = code.replace(EXPORT_DECL_RE, (whole, kind, name) => {
      exported.push(name);
      return `${kind} ${name}`;
    });
    // Anything the two patterns above did not handle stops the build.
    const leftover = /^\s*(import\b|export\b)|\bimport\.meta\b|\bimport\s*\(/m.exec(code);
    if (leftover) throw new Error(`${path.relative(ROOT, file)}: module syntax the build does not assemble: "${leftover[0].trim()}"`);
    for (const target of imports) visit(target);
    for (const target of imports) {
      const names = modules.find((m) => m.file === target).exports;
      const wanted = [...source.matchAll(IMPORT_RE)].filter((m) => path.resolve(path.dirname(file), m[2]) === target).flatMap((m) => m[1].split(',').map((n) => n.trim().split(/\s+as\s+/)[0]).filter(Boolean));
      for (const name of wanted) if (!names.includes(name)) throw new Error(`${path.relative(ROOT, file)} imports ${name}, which ${path.relative(ROOT, target)} does not export`);
    }
    modules.push({ file, id: moduleId(file), exports: exported, code });
    state.set(file, 'done');
  }

  visit(entry);
  const parts = [
    '// The FTM extension\'s page script, assembled by tools/build.js from the ES',
    '// modules in src/ (MV3 page scripts cannot be modules). Each module below',
    '// is its source file as written, in its own scope; only the import and',
    '// export lines differ. Do not edit this file: edit src/ and build.',
    options.expose ? '(() => {' : '(() => {',
    "'use strict';",
  ];
  for (const m of modules) {
    parts.push('', `// ---- src/${path.relative(SRC, m.file)} ----`, `const ${m.id} = (() => {`, m.code.replace(/\s+$/, ''), `return { ${m.exports.join(', ')} };`, '})();');
  }
  if (options.expose) parts.push(`return ${modules[modules.length - 1].id};`);
  parts.push(options.expose ? '})()' : '})();', '');
  return parts.join('\n');
}

// --- one environment ----------------------------------------------------------

function copyTree(from, to, rel = '') {
  for (const entry of fs.readdirSync(path.join(from, rel), { withFileTypes: true })) {
    const relative = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) copyTree(from, to, relative);
    else if (!NOT_COPIED.some((re) => re.test(relative))) {
      fs.mkdirSync(path.dirname(path.join(to, relative)), { recursive: true });
      fs.copyFileSync(path.join(from, relative), path.join(to, relative));
    }
  }
}

function listFiles(dir, rel = '') {
  const out = [];
  for (const entry of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const relative = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...listFiles(dir, relative));
    else out.push(relative);
  }
  return out;
}

export function manifestFor(environment, version) {
  const env = ENVIRONMENTS[environment];
  const manifest = JSON.parse(fs.readFileSync(path.join(SRC, 'manifest.json'), 'utf8'));
  manifest.version = version;
  if (env.name) {
    manifest.name = env.name;
    manifest.version_name = `${version} ${environment}`;
  }
  manifest.host_permissions = [`${env.api}/*`];
  // A stable id for the builds FTM's server must recognise before the store has one.
  const key = environment === 'production' ? null : readKeys()[environment];
  if (key) manifest.key = key.key;
  manifest.content_scripts[0].matches = autoMatches();
  manifest.content_security_policy.extension_pages = manifest.content_security_policy.extension_pages.replace('https://api.ftm.lv', env.api);
  return manifest;
}

/** The page script for an environment, with that environment's config. */
export function pageScript(environment) {
  return bundle(path.join(SRC, 'page/main.js'), { sources: { [path.join(SRC, 'shared/config.js')]: configFor(environment) } });
}

/**
 * shared/dev-timing.js for an environment: the source in the dev build; in
 * every other build a stub with the same exports that never shortens anything.
 */
export function devTimingFor(environment) {
  if (environment === 'dev') return fs.readFileSync(path.join(SRC, 'shared/dev-timing.js'), 'utf8');
  return [
    `// Written by tools/build.js for the ${environment} build: the browser tests' shorter`,
    '// timings exist only in the dev build. Here nothing is read and nothing is',
    "// shortened: the open panel's heartbeat and the background's floors are fixed.",
    '',
    "export const DEV_TIMING_KEY = 'devTiming';",
    '',
    'export function devTiming() {',
    '  return null;',
    '}',
    '',
  ].join('\n');
}

export function configFor(environment) {
  const env = ENVIRONMENTS[environment];
  const source = fs.readFileSync(path.join(SRC, 'shared/config.js'), 'utf8');
  return source
    .replace(/export const ENVIRONMENT = '[^']*';/, `export const ENVIRONMENT = '${environment}';`)
    .replace(/export const API_BASE = '[^']*';/, `export const API_BASE = '${env.api}';`)
    .replace(/export const SITE_BASE = '[^']*';/, `export const SITE_BASE = '${env.site}';`);
}

export function build(environment, { zip: makeZip = true } = {}) {
  if (!ENVIRONMENTS[environment]) throw new Error(`unknown environment "${environment}"`);
  const version = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
  const out = path.join(DIST, environment);
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });

  copyTree(SRC, out);
  fs.writeFileSync(path.join(out, 'shared/config.js'), configFor(environment));
  fs.writeFileSync(path.join(out, 'shared/dev-timing.js'), devTimingFor(environment));
  fs.writeFileSync(path.join(out, 'manifest.json'), JSON.stringify(manifestFor(environment, version), null, 2) + '\n');
  fs.writeFileSync(path.join(out, 'content.js'), pageScript(environment));

  for (const size of [16, 32, 48, 128]) {
    if (!fs.existsSync(path.join(out, `icons/icon-${size}.png`))) throw new Error(`icons/icon-${size}.png is missing: run node tools/make-icons.js`);
  }

  let zipPath = null;
  if (makeZip) {
    const files = listFiles(out).map((name) => ({ name, data: fs.readFileSync(path.join(out, name)) }));
    zipPath = path.join(DIST, `ftm-extension-${environment}-${version}.zip`);
    fs.writeFileSync(zipPath, zip(files));
  }
  return { dir: out, zip: zipPath, version, ...identity(environment) };
}

/** The extension id and sign-in redirect address of a build; null for production until the store assigns one. */
export function identity(environment) {
  const key = environment === 'production' ? null : readKeys()[environment];
  if (!key) return { id: null, redirect: null };
  const id = extensionId(key.key);
  return { id, redirect: `https://${id}.chromiumapp.org/oauth` };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const target = args.find((a) => !a.startsWith('--')) || 'all';
  const environments = target === 'all' ? Object.keys(ENVIRONMENTS) : [target];
  for (const environment of environments) {
    const result = build(environment, { zip: !args.includes('--no-zip') });
    console.log(`${environment}: ${path.relative(ROOT, result.dir)}${result.zip ? `, ${path.relative(ROOT, result.zip)}` : ''}`);
    console.log(result.id ? `  extension id ${result.id}, sign-in redirect ${result.redirect}` : environment === 'production' ? '  extension id: assigned by the Chrome Web Store (redirect https://<that id>.chromiumapp.org/oauth)' : '  no key: run node tools/make-key.js ' + environment);
  }
}
