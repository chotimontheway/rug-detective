// Solana RPC layer. Routes each method to an endpoint that can answer it correctly:
// - solana-rpc.publicnode.com is fast but keeps only about two days of address history and
//   silently returns fewer signatures, so it is used for getTransaction only.
// - api.mainnet-beta.solana.com has full history but a strict rate limit.
// - A Helius key (or any full-history RPC URL) replaces both; with Helius the agent uses
//   getTransactionsForAddress, which returns full transactions for an address in one call.
// Every fetched transaction is cached on disk, so re-running a case costs no RPC calls.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config, dirs } from './config.mjs';
import { Limiter, sleep, addUsage } from './util.mjs';

const endpoints = [];
if (config.heliusKey) endpoints.push({ name: 'helius', url: `https://mainnet.helius-rpc.com/?api-key=${config.heliusKey}`, helius: true, history: true, lim: new Limiter({ rps: config.rpcRps, concurrency: 8 }) });
else if (config.rpcUrl) endpoints.push({ name: 'custom', url: config.rpcUrl, helius: /helius-rpc\.com/.test(config.rpcUrl), history: true, lim: new Limiter({ rps: config.rpcRps, concurrency: 8 }) });
const publicnode = { name: 'publicnode', url: 'https://solana-rpc.publicnode.com', history: false, lim: new Limiter({ rps: 12, concurrency: 8 }) };
// api.mainnet-beta answers with x-ratelimit-method-limit=10: about ten calls per method per
// ten seconds, so each method gets its own limiter just under one call per second
const mainnet = { name: 'solana-mainnet', url: 'https://api.mainnet-beta.solana.com', history: true, perMethod: new Map() };
mainnet.limFor = m => mainnet.perMethod.get(m) || mainnet.perMethod.set(m, new Limiter({ rps: 0.95, concurrency: 2, minRps: 0.5 })).get(m);
endpoints.push(publicnode, mainnet);

const primary = endpoints.find(e => e.history);
export const heliusMode = !!endpoints[0].helius;
export const rpcStats = { calls: 0, credits: 0, byEndpoint: {}, byMethod: {} };
export const rpcMode = () => (heliusMode ? 'helius' : config.rpcUrl ? 'custom' : 'public');

async function call(ep, method, params, credits = 1) {
  const lim = ep.limFor ? ep.limFor(method) : ep.lim;
  for (let i = 0; i < 8; i++) {
    const res = await lim.run(async () => {
      rpcStats.calls++; rpcStats.byEndpoint[ep.name] = (rpcStats.byEndpoint[ep.name] || 0) + 1; rpcStats.byMethod[method] = (rpcStats.byMethod[method] || 0) + 1; addUsage('rpc');
      try {
        const r = await fetch(ep.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(30000) });
        if (r.status === 429) return { throttled: true };
        if (r.status >= 500) return { retry: true };
        return { body: await r.json() };
      } catch { return { retry: true }; }
    });
    if (res.throttled) { lim.throttled(); await sleep(1500 * (i + 1)); continue; }
    if (res.retry) { await sleep(800 * (i + 1)); continue; }
    const { body } = res;
    if (body?.error) {
      // -32007 / -32009: slot skipped or tx not available on this node; -32004 block not available
      if ([-32007, -32009, -32004].includes(body.error.code)) return null;
      if (body.error.code === 429 || /rate|too many/i.test(body.error.message || '')) { lim.throttled(); await sleep(1500 * (i + 1)); continue; }
      throw new Error(`${ep.name} ${method}: ${body.error.message}`);
    }
    lim.ok();
    if (ep.helius) { rpcStats.credits += credits; addUsage('credits', credits); }
    return body?.result ?? null;
  }
  throw new Error(`${ep.name} ${method}: failed after retries`);
}

// ---------- transactions ----------
const txFile = sig => path.join(dirs.tx, sig + '.json');
export async function getTx(sig) {
  const f = txFile(sig);
  if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8'));
  const params = [sig, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1, commitment: 'confirmed' }];
  let t = null;
  if (primary !== mainnet) t = await call(primary, 'getTransaction', params);
  else {
    t = await call(publicnode, 'getTransaction', params).catch(() => null);
    if (!t) t = await call(mainnet, 'getTransaction', params);
  }
  if (t) fs.writeFileSync(f, JSON.stringify(t));
  return t;
}
const cacheTx = t => { const s = t?.transaction?.signatures?.[0]; if (s && !fs.existsSync(txFile(s))) fs.writeFileSync(txFile(s), JSON.stringify(t)); };

// ---------- address history around an anchor ----------
const histFile = key => path.join(dirs.hist, crypto.createHash('sha1').update(key).digest('hex') + '.json');

// Helius getTransactionsForAddress; if it fails or answers in an unexpected shape, the agent
// switches to the standard getSignaturesForAddress + getTransaction path for the rest of the run.
let gtfaOk = heliusMode;
async function gtfa(addr, opts, credits) {
  try {
    const r = await call(primary, 'getTransactionsForAddress', [addr, opts], credits);
    if (!r || !Array.isArray(r.data)) throw new Error('unexpected result shape');
    return r.data;
  } catch (e) {
    if (gtfaOk) console.error(`getTransactionsForAddress unavailable (${e.message}); using standard RPC methods`);
    gtfaOk = false;
    return null;
  }
}

// Successful transactions of `addr` before an anchor (newest first) or after it (oldest first).
// The anchor is a signature plus its slot. Returns { txs, exhausted } where exhausted means the
// address has no more transactions in that direction (for 'before': its whole earlier history).
export async function history(addr, { dir = 'before', sig, slot, limit = 8 }) {
  const key = `${addr}|${dir}|${sig}|${limit}`;
  const hf = histFile(key);
  if (fs.existsSync(hf)) {
    const h = JSON.parse(fs.readFileSync(hf, 'utf8'));
    const txs = (await Promise.all(h.sigs.map(getTx))).filter(Boolean);
    return { txs, exhausted: h.exhausted, count: h.count, cached: true };
  }
  // count: successful transactions seen in that direction (can exceed txs.length)
  let txs = [], exhausted = false, count = 0;
  const all = gtfaOk && slot ? await gtfa(addr, {
    transactionDetails: 'full', encoding: 'jsonParsed', maxSupportedTransactionVersion: 1,
    sortOrder: dir === 'before' ? 'desc' : 'asc', limit: limit + 4,
    filters: { status: 'succeeded', slot: dir === 'before' ? { lte: slot } : { gte: slot } },
  }, 10) : null;
  if (all) {
    all.forEach(cacheTx);
    // drop the anchor itself; a tx in the anchor's slot may sit on either side of it
    const others = all.filter(t => t.transaction.signatures[0] !== sig);
    txs = others.slice(0, limit);
    count = others.length;
    exhausted = all.length < limit + 4;
  } else {
    const ep = primary;
    let sigs = [];
    if (dir === 'before') {
      const page = await call(ep, 'getSignaturesForAddress', [addr, { before: sig, limit: Math.min(100, limit * 3) }]) || [];
      exhausted = page.length < Math.min(100, limit * 3);
      const ok = page.filter(s => !s.err);
      count = ok.length;
      sigs = ok.slice(0, limit).map(s => s.signature);
    } else {
      // signatures newer than the anchor come newest first; page back until the anchor is reached
      let before, all = [], reached = false;
      for (let p = 0; p < 3; p++) {
        const page = await call(ep, 'getSignaturesForAddress', [addr, { until: sig, limit: 1000, before }]) || [];
        all.push(...page);
        if (page.length < 1000) { reached = true; break; }
        before = page.at(-1).signature;
      }
      const ok = all.reverse().filter(s => !s.err);
      exhausted = reached && ok.length <= limit;
      count = ok.length;
      sigs = ok.slice(0, reached ? limit : 0).map(s => s.signature);
    }
    txs = (await Promise.all(sigs.map(getTx))).filter(Boolean);
  }
  fs.writeFileSync(hf, JSON.stringify({ sigs: txs.map(t => t.transaction.signatures[0]), exhausted, count }));
  return { txs, exhausted, count };
}

// How busy an address was before an anchor: up to 1000 signatures and the time they span.
export async function activity(addr, { sig, slot }) {
  const hf = histFile(`act|${addr}|${sig}`);
  if (fs.existsSync(hf)) return JSON.parse(fs.readFileSync(hf, 'utf8'));
  let list = [];
  const r = gtfaOk && slot ? await gtfa(addr, { transactionDetails: 'signatures', sortOrder: 'desc', limit: 1000, filters: { slot: { lte: slot } } }, 10) : null;
  if (r) list = r.map(s => ({ t: s.blockTime }));
  else {
    const page = await call(primary, 'getSignaturesForAddress', [addr, { before: sig, limit: 1000 }]) || [];
    list = page.map(s => ({ t: s.blockTime }));
  }
  const out = { n: list.length, spanSec: list.length ? list[0].t - list.at(-1).t : null };
  fs.writeFileSync(hf, JSON.stringify(out));
  return out;
}

export async function getBalance(addr) {
  const r = await call(primary === mainnet ? publicnode : primary, 'getBalance', [addr]);
  return r?.value != null ? r.value / 1e9 : null;
}

// ---------- decoding ----------
export function decode(t, mint = '') {
  if (!t) return null;
  const keys = t.transaction.message.accountKeys.map(k => k.pubkey ?? k);
  const signers = t.transaction.message.accountKeys.filter(k => k.signer).map(k => k.pubkey);
  const tokDelta = {}, tokChanged = new Set();
  const bal = new Map();
  for (const b of t.meta.preTokenBalances || []) bal.set(b.accountIndex, { owner: b.owner, mint: b.mint, pre: +b.uiTokenAmount.amount, post: 0 });
  for (const b of t.meta.postTokenBalances || []) { const x = bal.get(b.accountIndex) || { owner: b.owner, mint: b.mint, pre: 0 }; x.post = +b.uiTokenAmount.amount; x.dec = b.uiTokenAmount.decimals; bal.set(b.accountIndex, x); }
  for (const x of bal.values()) {
    if (x.pre !== x.post) tokChanged.add(x.owner);
    if (mint && x.mint === mint) { const d = (x.post - x.pre) / 10 ** (x.dec ?? 6); if (Math.abs(d) > 1e-9) tokDelta[x.owner] = (tokDelta[x.owner] || 0) + d; }
  }
  const solDelta = {};
  keys.forEach((k, i) => { const d = (t.meta.postBalances[i] - t.meta.preBalances[i]) / 1e9; if (Math.abs(d) > 1e-9) solDelta[k] = d; });
  return { sig: t.transaction.signatures[0], slot: t.slot, time: t.blockTime, signers, feePayer: keys[0], tokDelta, tokChanged, solDelta, logs: t.meta.logMessages || [] };
}

// A pure SOL movement into `w` (no token balance of w changed, w did not sign). The sender must
// have signed: SOL paid out by a program account (pump.fun DistributeFeeToHolders, creator vaults,
// reward pools) moves without the sender's signature and is a payout, not funding by a wallet.
export function inflowTo(d, w) {
  const gain = d.solDelta[w] || 0;
  if (gain < 0.005 || d.signers.includes(w) || d.tokChanged.has(w)) return null;
  const from = Object.entries(d.solDelta).filter(([k, v]) => k !== w && v < 0).sort((a, b) => a[1] - b[1])[0];
  if (!from || !d.signers.includes(from[0])) return null;
  return { from: from[0], to: w, sol: gain, time: d.time, slot: d.slot, sig: d.sig };
}

// Pure SOL movements out of `w` that w signed (no token balance of w changed).
export function outflowsFrom(d, w) {
  const loss = d.solDelta[w] || 0;
  if (loss > -0.005 || !(d.signers.includes(w) || d.feePayer === w) || d.tokChanged.has(w)) return [];
  return Object.entries(d.solDelta).filter(([k, v]) => k !== w && v > 0.005).map(([k, v]) => ({ from: w, to: k, sol: v, time: d.time, slot: d.slot, sig: d.sig }));
}

export const solscanTx = sig => `https://solscan.io/tx/${sig}`;
export const solscanAccount = a => `https://solscan.io/account/${a}`;
