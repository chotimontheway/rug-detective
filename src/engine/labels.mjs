// Address labels: who an address is, when that is known. data/addresses.json holds two kinds:
// - public services and programs whose name was checked in their own documentation (Jito's tip
//   accounts, the pump.fun programs and fee recipients), source 'docs';
// - labels derived from the saved cases (research/scripts/build-labels.mjs): a wallet that trades in
//   BOT_MIN_CASES or more unrelated cases is a bot, and a funding address seen in SERVICE_MIN_CASES
//   or more cases that also meets the busy rule is a service, source 'cases'.
// A label names an address; it never raises or lowers an evidence level. Labelled bots and services
// are kept out of the early, whale and top earner slots only (see select.mjs).
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../config.mjs';

export const LABELS_FILE = path.join(ROOT, 'data', 'addresses.json');
export const LABEL_KINDS = ['bot', 'mev', 'service', 'exchange', 'launchpad', 'program'];
export const BOT_MIN_CASES = 5;
export const SERVICE_MIN_CASES = 3;

// The labels file as { addr: { name, kind, source, ... } }; an empty map when it is missing or broken.
// Read fresh each time (it is small), so a rebuilt file is used by the next case.
export function loadLabels(file = LABELS_FILE) {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    const a = j && typeof j === 'object' ? (j.addresses || {}) : {};
    const out = {};
    for (const [k, v] of Object.entries(a)) if (v && typeof v.name === 'string' && LABEL_KINDS.includes(v.kind)) out[k] = v;
    return out;
  } catch { return {}; }
}

// The labels of the given addresses only, as the case stores them: { addr: { name, kind } }.
export function labelsFor(addresses, all) {
  const out = {};
  for (const a of [...new Set(addresses)].filter(Boolean).sort()) if (all[a]) out[a] = { name: all[a].name, kind: all[a].kind };
  return out;
}

// Labels derived from saved cases.
// cases: [{ mint, dev, traders: Set|Array of signer addresses that traded, funders: [{ addr, busy }] }]
// Two cases are related when they share a creator (dev); related cases count once.
// Returns { addresses: { addr: { name, kind, source, cases, of } }, casesChecked }.
export function deriveLabels(cases, { minBotCases = BOT_MIN_CASES, minServiceCases = SERVICE_MIN_CASES, keep = new Set() } = {}) {
  // one unit per creator: a creator's cases count once
  const unitOf = c => (c.dev ? `dev:${c.dev}` : `mint:${c.mint}`);
  const units = [...new Set(cases.map(unitOf))];
  const M = units.length;
  const traded = new Map(), funded = new Map(), busy = new Map();
  for (const c of cases) {
    const u = unitOf(c);
    for (const w of c.traders || []) { if (w === c.dev) continue; (traded.get(w) || traded.set(w, new Set()).get(w)).add(u); }
    for (const f of c.funders || []) {
      (funded.get(f.addr) || funded.set(f.addr, new Set()).get(f.addr)).add(u);
      if (f.busy) busy.set(f.addr, f.activity || busy.get(f.addr) || null);
    }
  }
  const out = {};
  for (const [w, us] of [...traded.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    if (us.size < minBotCases || keep.has(w)) continue;
    out[w] = { name: `Trading bot (trades in ${us.size} of ${M} cases checked)`, kind: 'bot', source: 'cases', cases: us.size, of: M };
  }
  for (const [a, us] of [...funded.entries()].sort((x, y) => (x[0] < y[0] ? -1 : 1))) {
    if (us.size < minServiceCases || !busy.has(a) || keep.has(a)) continue;
    const act = busy.get(a);
    out[a] = { name: `Busy funding service (funds traders in ${us.size} of ${M} cases checked)`, kind: 'service', source: 'cases', cases: us.size, of: M, ...(act ? { activity: { n: act.n, spanSec: act.spanSec } } : {}) };
  }
  return { addresses: out, casesChecked: M };
}
