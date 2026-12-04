// Shared helpers: cached Solana RPC with retries, CoinGecko fetch, tx decoding.
import fs from 'fs';
import path from 'path';
const DIR = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1'));
const CACHE = path.join(DIR, 'cache');
fs.mkdirSync(path.join(CACHE, 'tx'), { recursive: true });
fs.mkdirSync(path.join(CACHE, 'sigs'), { recursive: true });
export const RPC = process.env.RPC || 'https://api.mainnet-beta.solana.com';
export const sleep = ms => new Promise(r => setTimeout(r, ms));
export let rpcCalls = 0;

const EPS = ['https://solana-rpc.publicnode.com', 'https://solana-rpc.publicnode.com', 'https://solana-rpc.publicnode.com', 'https://api.mainnet-beta.solana.com'];
let rr = 0;
export async function rpc(method, params, tries = 14) {
  for (let i = 0; i < tries; i++) {
    rpcCalls++;
    // history older than publicnode keeps, and retries, go to the official endpoint
    const ep = i >= 2 ? EPS[(rr++ % 2) ? 0 : 3] : EPS[rr++ % EPS.length];
    try {
      const r = await fetch(ep, { signal: AbortSignal.timeout(20000), method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
      if (r.status === 429 || r.status >= 500) { await sleep(Math.min(1500 * (i + 1), 12000)); continue; }
      const j = await r.json();
      if (j.error) { if ((j.error.code === -32009 || j.error.code === -32007) && i >= 3) return null; await sleep(500 * (i + 1)); continue; }
      if (j.result === null && method === 'getTransaction' && i < 4) continue;
      return j.result;
    } catch { await sleep(800 * (i + 1)); }
  }
  throw new Error('rpc failed ' + method + ' ' + JSON.stringify(params).slice(0, 80));
}

export async function getTx(sig) {
  const f = path.join(CACHE, 'tx', sig + '.json');
  if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8'));
  const t = await rpc('getTransaction', [sig, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1 }]);
  if (t) fs.writeFileSync(f, JSON.stringify(t));
  return t;
}

// Fetch many txs with limited concurrency.
export async function getTxs(sigs, conc = 4, label = '') {
  const out = new Map(); let i = 0, done = 0;
  const todo = sigs.filter(s => !fs.existsSync(path.join(CACHE, 'tx', s + '.json')));
  if (label) console.error(label, 'total', sigs.length, 'to fetch', todo.length);
  async function worker() {
    while (i < sigs.length) {
      const s = sigs[i++];
      try { out.set(s, await getTx(s)); } catch (e) { out.set(s, null); }
      done++; if (label && done % 200 === 0) console.error(label, done, '/', sigs.length, 'rpc calls', rpcCalls);
      await sleep(150);
    }
  }
  await Promise.all(Array.from({ length: conc }, worker));
  return out;
}

// All signatures for an address in [fromTs, toTs] (newest first from RPC), cached per address+window.
export async function sigsFor(addr, { fromTs = 0, toTs = 2e9, max = 20000 } = {}) {
  const key = `${addr}_${fromTs}_${toTs}_${max}`;
  const f = path.join(CACHE, 'sigs', key + '.json');
  if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8'));
  const res = []; let before; let truncated = false;
  while (true) {
    const page = await rpc('getSignaturesForAddress', [addr, { limit: 1000, before }]);
    if (!page || !page.length) break;
    for (const s of page) if (s.blockTime >= fromTs && s.blockTime <= toTs) res.push(s);
    before = page.at(-1).signature;
    if (page.at(-1).blockTime < fromTs || page.length < 1000) break;
    if (res.length >= max) { truncated = true; break; }
  }
  const out = { addr, sigs: res, truncated };
  fs.writeFileSync(f, JSON.stringify(out));
  return out;
}

// Decode one tx: signer, per-owner token delta for a mint, per-account SOL delta, programs.
export function decode(t, mint) {
  if (!t) return null;
  const keys = t.transaction.message.accountKeys.map(k => k.pubkey);
  const signers = t.transaction.message.accountKeys.filter(k => k.signer).map(k => k.pubkey);
  const tokDelta = {};
  const add = (arr, sign) => { for (const b of arr || []) if (b.mint === mint) { tokDelta[b.owner] = (tokDelta[b.owner] || 0) + sign * (+b.uiTokenAmount.uiAmount || 0); } };
  add(t.meta.postTokenBalances, 1); add(t.meta.preTokenBalances, -1);
  for (const k of Object.keys(tokDelta)) if (Math.abs(tokDelta[k]) < 1e-6) delete tokDelta[k];
  const solDelta = {};
  keys.forEach((k, i) => { const d = (t.meta.postBalances[i] - t.meta.preBalances[i]) / 1e9; if (Math.abs(d) > 1e-6) solDelta[k] = d; });
  const progs = [...new Set(t.transaction.message.instructions.map(x => x.programId))];
  return { sig: t.transaction.signatures[0], slot: t.slot, time: t.blockTime, err: !!t.meta.err, signers, feePayer: keys[0], tokDelta, solDelta, progs, fee: t.meta.fee / 1e9 };
}

export async function cg(p) {
  const r = await fetch('https://pro-api.coingecko.com/api/v3' + p, { headers: { 'x-cg-pro-api-key': process.env.CG } });
  return r.json();
}
export const short = a => a; // always print full addresses
