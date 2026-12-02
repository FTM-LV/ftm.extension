// The register name list (.local/names.tsv) and former names (.local/prev.tsv),
// indexed the way the server matches (docs/api-contract.md section 1), plus a
// simulation of POST /api/v1/com/registry/resolve. For measurement only.

import fs from 'node:fs';
import { normalizeName, isCompanyRegcode } from '../../src/detect.js';

/**
 * Register types per contract form key. The backend owns the real mapping;
 * this is the measurement's assumption, stated in docs/detection.md.
 */
export const FORM_TYPES = {
  SIA: ['LIMITED_LIABILITY_COMPANY_SIA'],
  AS: ['PUBLIC_LIMITED_COMPANY_AS'],
  IK: ['SOLE_TRADER_IK'],
  ZS: ['FARM_ZEM'],
  PS: ['GENERAL_PARTNERSHIP_PS'],
  KS: ['LIMITED_PARTNERSHIP_KS'],
  KB: ['COOPERATIVE_SOCIETY_KB'],
  BDR: ['ASSOCIATION_BDR'],
  NOD: ['FOUNDATION_NOD'],
  IU: ['INDIVIDUAL_UNDERTAKING_IND'],
  SE: ['EUROPEAN_COMPANY_SE'],
};

const NULL = '\\N';

export function loadRegister(dir) {
  const byCode = new Map();
  const byId = new Map();
  const byName = new Map(); // normalised short name -> rows
  const text = fs.readFileSync(dir + '/names.tsv', 'utf8');
  let start = 0;
  while (start < text.length) {
    let end = text.indexOf('\n', start);
    if (end < 0) end = text.length;
    const line = text.slice(start, end);
    start = end + 1;
    if (!line) continue;
    const f = line.split('\t');
    if (f.length < 7) continue;
    const row = { id: f[0], code: f[1], legalName: f[2], shortName: f[3] === NULL ? '' : f[3], status: f[4], register: f[5], type: f[6] === NULL ? '' : f[6] };
    byCode.set(row.code, row);
    byId.set(row.id, row);
    const key = normalizeName(row.shortName);
    if (!key) continue;
    let list = byName.get(key);
    if (!list) byName.set(key, (list = []));
    list.push(row);
  }
  // former names: the register writes them with the legal form; keep the name part
  const byFormer = new Map();
  if (fs.existsSync(dir + '/prev.tsv')) {
    for (const line of fs.readFileSync(dir + '/prev.tsv', 'utf8').split('\n')) {
      const f = line.split('\t');
      if (f.length < 2) continue;
      const row = byId.get(f[0]);
      if (!row) continue;
      const key = normalizeName(formerShortName(f[1]));
      if (!key) continue;
      let list = byFormer.get(key);
      if (!list) byFormer.set(key, (list = []));
      if (!list.includes(row)) list.push(row);
    }
  }
  return { byCode, byId, byName, byFormer };
}

const FORM_WORDS =
  /^(?:sabiedrība ar ierobežotu atbildību|akciju sabiedrība|individuālais komersants|zemnieku saimniecība|biedrība|nodibinājums|pilnsabiedrība|komandītsabiedrība|SIA|AS|IK|ZS|PS|KS|SE|A\/S|AAS|VAS|IPAS)\s+|\s+(?:SIA|AS|IK|SE|PS|KS|IPAS|AAS)$/i;

/** 'SIA "Gulbītis VS"' -> 'Gulbītis VS'; 'Luminor Bank AS' -> 'Luminor Bank'. */
export function formerShortName(legalName) {
  const first = legalName.search(/["„“«]/);
  if (first >= 0) {
    const last = Math.max(legalName.lastIndexOf('"'), legalName.lastIndexOf('”'), legalName.lastIndexOf('“'), legalName.lastIndexOf('»'));
    if (last > first) return legalName.slice(first + 1, last);
  }
  let s = legalName.trim();
  for (let k = 0; k < 2; k++) s = s.replace(FORM_WORDS, '');
  return s;
}

function ofForm(rows, form) {
  const types = FORM_TYPES[form];
  if (!types) return rows;
  return rows.filter((r) => types.includes(r.type));
}

function decide(rows) {
  const active = rows.filter((r) => r.status === 'REGISTERED');
  if (active.length === 1) return { match: 'exact', regcode: active[0].code, row: active[0] };
  if (active.length > 1) return { match: 'ambiguous', count: active.length };
  if (rows.length === 1) return { match: 'removed', regcode: rows[0].code, row: rows[0] };
  return { match: 'none' };
}

/**
 * One name, as the contract says: normalise, compare with the short name,
 * keep only the given form, then exact / removed / ambiguous / none.
 */
export function resolveName(reg, form, name) {
  const key = normalizeName(name);
  if (!key || name.length > 120) return { match: 'none' };
  const rows = reg.byName.get(key) || [];
  return decide(FORM_TYPES[form] ? ofForm(rows, form) : rows);
}

/** What a fall-back to other legal forms would answer when the form gives nothing. */
export function resolveNameFallback(reg, form, name) {
  const key = normalizeName(name);
  if (!key) return { match: 'none' };
  return decide(reg.byName.get(key) || []);
}

/** What matching former names (same legal form) would answer. */
export function resolveFormerName(reg, form, name) {
  const key = normalizeName(name);
  if (!key) return { match: 'none' };
  const rows = reg.byFormer.get(key) || [];
  return decide(FORM_TYPES[form] ? ofForm(rows, form) : rows);
}

export function resolveCode(reg, code) {
  if (!isCompanyRegcode(code)) return { match: 'not_found' };
  const row = reg.byCode.get(code);
  return row ? { match: 'found', regcode: code, row } : { match: 'not_found' };
}
