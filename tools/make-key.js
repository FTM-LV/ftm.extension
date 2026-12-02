#!/usr/bin/env node
// Makes the key pair that gives a development or staging build a stable
// extension id, whatever folder it is loaded from (docs/extension.md 7.1).
//
//   node tools/make-key.js dev|staging [--force]
//
// Chrome derives an unpacked extension's id from the manifest's `key` (the
// public key, base64 DER): the first 32 hex digits of its SHA-256, written
// with the letters a to p. FTM's authorization server only sends sign-ins
// back to https://<id>.chromiumapp.org/oauth for ids on its list, so the id
// must not change.
//
// - The public key and the id go into tools/keys.json, which is committed:
//   they are in every copy of the built manifest anyway.
// - The private key goes into .local/keys/<environment>.pem (never
//   committed). Loading an unpacked build does not need it; it is kept only to
//   pack a signed .crx with the same id. Losing it changes nothing for
//   unpacked builds.
// - The production build has no key: the Chrome Web Store assigns its id.
//
// An existing key is not replaced without --force, because a new key is a
// new id, and the server's list would have to change with it.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const KEYS_FILE = path.join(ROOT, 'tools/keys.json');
const PRIVATE_DIR = path.join(ROOT, '.local/keys');

/** The extension id Chrome gives a manifest `key` (base64 of the DER public key). */
export function extensionId(key) {
  const hex = crypto.createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex').slice(0, 32);
  return [...hex].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
}

/** The keys file: {environment: {key, id}}. */
export function readKeys() {
  return fs.existsSync(KEYS_FILE) ? JSON.parse(fs.readFileSync(KEYS_FILE, 'utf8')) : {};
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const environment = args.find((a) => !a.startsWith('--'));
  if (!['dev', 'staging'].includes(environment)) {
    console.error('usage: node tools/make-key.js dev|staging [--force]   (production has no key: the store assigns its id)');
    process.exit(1);
  }
  const keys = readKeys();
  if (keys[environment] && !args.includes('--force')) {
    console.error(`${environment} already has a key (id ${keys[environment].id}). A new key means a new id; pass --force to replace it.`);
    process.exit(1);
  }
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const key = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  fs.mkdirSync(PRIVATE_DIR, { recursive: true });
  const privateFile = path.join(PRIVATE_DIR, `${environment}.pem`);
  fs.writeFileSync(privateFile, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  keys[environment] = { key, id: extensionId(key) };
  fs.writeFileSync(KEYS_FILE, JSON.stringify(keys, null, 2) + '\n');
  console.log(`${environment}: id ${keys[environment].id}, redirect https://${keys[environment].id}.chromiumapp.org/oauth`);
  console.log(`public key: ${path.relative(ROOT, KEYS_FILE)} (commit it); private key: ${path.relative(ROOT, privateFile)} (never commit)`);
}
