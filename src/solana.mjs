// Solana RPC layer. Routes each method to an endpoint that can answer it correctly:
// - solana-rpc.publicnode.com is fast but keeps only about two days of address history and
//   silently returns fewer signatures, so it is used for getTransaction only.
// - api.mainnet-beta.solana.com has full history but a strict rate limit.
// - A Helius key (or any full-history RPC URL) replaces both; with Helius the agent uses
//   getTransactionsForAddress, which returns full transactions for an address in one call.
// Every fetched transaction is cached on disk, so re-running a case costs no RPC calls.
// A failed or empty answer is an error, never an empty history: callers count it as a failed trace.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config, dirs } from './config.mjs';
import { Limiter, sleep, addUsage } from './util.mjs';
import { currentContext } from './engine/context.mjs';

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
export const rpcStats = { calls: 0, credits: 0, cached: 0, byEndpoint: {}, byMethod: {} };
export const rpcMode = () => (heliusMode ? 'helius' : config.rpcUrl ? 'custom' : 'public');

// per-investigation counters (see engine/context.mjs)
const scopeUsage = () => currentContext()?.usage.rpc || null;
function countCached() { rpcStats.cached++; const u = scopeUsage(); if (u) u.cached++; }

async function call(ep, method, params, credits = 1) {
  const lim = ep.limFor ? ep.limFor(method) : ep.lim;
  for (let i = 0; i < 8; i++) {
    const res = await lim.run(async () => {
      rpcStats.calls++; rpcStats.byEndpoint[ep.name] = (rpcStats.byEndpoint[ep.name] || 0) + 1; rpcStats.byMethod[method] = (rpcStats.byMethod[method] || 0) + 1; addUsage('rpc');
      const u = scopeUsage();
      if (u) { u.calls++; u.byMethod[method] = (u.byMethod[method] || 0) + 1; }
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
      const err = new Error(`${ep.name} ${method}: ${body.error.message}`);
      err.code = body.error.code;
      throw err;
    }
    lim.ok();
    if (ep.helius) { rpcStats.credits += credits; addUsage('credits', credits); const u = scopeUsage(); if (u) u.credits += credits; }
    return body?.result ?? null;
  }
  throw new Error(`${ep.name} ${method}: failed after retries`);
}

// Section: transactions
const txFile = sig => path.join(dirs.tx, sig + '.json');
const readTx = sig => { const f = txFile(sig); return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null; };
export async function getTx(sig) {
  const cached = readTx(sig);
  if (cached) { countCached(); return cached; }
  const params = [sig, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1, commitment: 'confirmed' }];
  let t = null;
  if (primary !== mainnet) t = await call(primary, 'getTransaction', params);
  else {
    t = await call(publicnode, 'getTransaction', params).catch(() => null);
    if (!t) t = await call(mainnet, 'getTransaction', params);
  }
  if (t) fs.writeFileSync(txFile(sig), JSON.stringify(t));
  return t;
}
// whether a transaction is in the disk cache (reading it then costs no RPC call)
export const hasCachedTx = sig => !!sig && fs.existsSync(txFile(sig));
const cacheTx = t => { const s = t?.transaction?.signatures?.[0]; if (s && !fs.existsSync(txFile(s))) fs.writeFileSync(txFile(s), JSON.stringify(t)); };
// transactions of a cached history entry: every one was written to the tx cache when it was fetched
const txsOf = async sigs => (await Promise.all(sigs.map(s => readTx(s) || getTx(s)))).filter(Boolean);

// Section: address history around an anchor
const histFile = key => path.join(dirs.hist, crypto.createHash('sha1').update(key).digest('hex') + '.json');
const readHist = key => { const f = histFile(key); return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null; };
// every entry records when it was read (fetchedAt, unix seconds), so a read that ended before the
// moment a case needs (the window end) is not taken as final
const writeHist = (key, v) => fs.writeFileSync(histFile(key), JSON.stringify({ ...v, fetchedAt: Math.floor(Date.now() / 1000) }));
// when an entry was read: its fetchedAt, else (entries written before that field existed) the file time
const fetchedAtOf = (key, h) => h.fetchedAt ?? Math.floor(fs.statSync(histFile(key)).mtimeMs / 1000);
// A cached read that reached the end of what existed (exhausted 'after' history, a complete range) is
// final only when it was read after freshAfter; before that moment later transactions could still come.
export const staleRead = (fetchedAt, ended, freshAfter) => !!(ended && freshAfter != null && fetchedAt != null && fetchedAt < freshAfter);

// Helius getTransactionsForAddress. Returns the result ({ data, paginationToken }) or null, and
// null means: answer this one request with the standard methods. Only a definite "this endpoint
// does not offer the method" turns it off for the rest of the process; any other failure is
// retried with backoff and then falls back for that request alone.
let gtfaOk = heliusMode;
const UNSUPPORTED = /method not found|not supported|unsupported|not available on|upgrade your plan|requires a paid plan/i;
// a definite "this endpoint does not offer the method"; every other error is a failure of one call
export const gtfaUnsupported = e => e?.code === -32601 || UNSUPPORTED.test(e?.message || '');
async function gtfa(addr, opts, credits) {
  if (!gtfaOk) return null;
  for (let i = 0; i < 3; i++) {
    try {
      const r = await call(primary, 'getTransactionsForAddress', [addr, opts], credits);
      if (r && Array.isArray(r.data)) return r;
      throw new Error('unexpected result shape');
    } catch (e) {
      if (gtfaUnsupported(e)) {
        if (gtfaOk) console.error(`getTransactionsForAddress is not offered by this RPC endpoint (${e.message}); using standard RPC methods`);
        gtfaOk = false;
        break;
      }
      // call() already retried throttling and server errors with backoff
      if (/failed after retries/.test(e.message || '') || i === 2) break;
      await sleep(1000 * (i + 1));
    }
  }
  rpcStats.fallbacks = (rpcStats.fallbacks || 0) + 1;
  const u = scopeUsage(); if (u) u.fallbacks++;
  return null;
}
const signatureList = (page, addr) => {
  if (!Array.isArray(page)) throw new Error(`the RPC returned no signature list for ${addr}`);
  return page;
};

// Successful transactions of `addr` before an anchor (newest first) or after it (oldest first).
// The anchor is a signature plus its slot. Returns { txs, exhausted, ended, count }: ended means the
// address has no more transactions in that direction than the count seen (count is then exact);
// exhausted means txs holds every one of them (for 'before': its whole earlier history), so it is
// false when more transactions exist than limit, even when the read reached the end; count is the
// number of successful transactions seen in that direction (can exceed txs.length).
// Both paths measure the same window: up to limit + 4 successful transactions besides the anchor.
// tokenAccounts ('balanceChanged') also lists transactions that touched only the address's token
// accounts (a transfer into an existing token account names the account, not its owner); only the
// getTransactionsForAddress path can do that.
// freshAfter (unix seconds, for dir 'after'): a cached read that found the end of the history before
// that moment is read again (see staleRead).
// What history() returns from a read that ended (no more transactions in that direction than count)
// or not: exhausted only when txs holds all count of them. The cache keeps ended under its old name
// exhausted, and count; exhausted is derived on every read.
export const historyResult = (txs, ended, count, extra = {}) => ({ txs, exhausted: !!ended && (count ?? txs.length) <= txs.length, ended: !!ended, count, ...extra });
export async function history(addr, { dir = 'before', sig, slot, limit = 8, tokenAccounts = null, freshAfter = null }) {
  const key = `${addr}|${dir}|${sig}|${limit}${tokenAccounts ? `|ta:${tokenAccounts}` : ''}`;
  const h = readHist(key);
  const result = historyResult;
  if (h && !(dir === 'after' && staleRead(fetchedAtOf(key, h), h.exhausted, freshAfter))) { countCached(); return result(await txsOf(h.sigs), h.exhausted, h.count, { cached: true }); }
  let txs = [], exhausted = false, count = 0;
  const r = slot ? await gtfa(addr, {
    transactionDetails: 'full', encoding: 'jsonParsed', maxSupportedTransactionVersion: 1,
    sortOrder: dir === 'before' ? 'desc' : 'asc', limit: limit + 4,
    filters: { status: 'succeeded', slot: dir === 'before' ? { lte: slot } : { gte: slot }, ...(tokenAccounts ? { tokenAccounts } : {}) },
  }, 10) : null;
  if (r) {
    r.data.forEach(cacheTx);
    // drop the anchor itself; a tx in the anchor's slot may sit on either side of it
    const others = r.data.filter(t => t.transaction.signatures[0] !== sig);
    txs = others.slice(0, limit);
    count = others.length;
    exhausted = r.data.length < limit + 4;
  } else {
    const ep = primary;
    let sigs = [];
    if (dir === 'before') {
      const want = Math.min(100, Math.max(limit * 3, limit + 4));
      const page = signatureList(await call(ep, 'getSignaturesForAddress', [addr, { before: sig, limit: want }]), addr);
      const ok = page.filter(s => !s.err);
      exhausted = page.length < want && ok.length < limit + 4;
      count = Math.min(ok.length, limit + 4);
      sigs = ok.slice(0, limit).map(s => s.signature);
    } else {
      // signatures newer than the anchor come newest first; page back until the anchor is reached
      let before, all = [], reached = false;
      for (let p = 0; p < 3; p++) {
        const page = signatureList(await call(ep, 'getSignaturesForAddress', [addr, { until: sig, limit: 1000, before }]), addr);
        all.push(...page);
        if (page.length < 1000) { reached = true; break; }
        before = page.at(-1).signature;
      }
      // more than 3,000 later transactions: the ones right after the anchor were not reached
      if (!reached) throw new Error(`${addr} has more than 3,000 transactions after the anchor; the standard RPC path cannot reach the ones right after it`);
      const ok = all.reverse().filter(s => !s.err);
      exhausted = ok.length < limit + 4;
      count = Math.min(ok.length, limit + 4);
      sigs = ok.slice(0, limit).map(s => s.signature);
    }
    txs = (await Promise.all(sigs.map(getTx))).filter(Boolean);
  }
  writeHist(key, { sigs: txs.map(t => t.transaction.signatures[0]), exhausted, count });
  return result(txs, exhausted, count);
}

// Reads pages oldest first until a page comes back short or without a next token (the range is read
// to its end: complete) or maxPages are read (not complete). fetchPage(token) returns { data,
// paginationToken } or null; null on the first page means "use the standard methods", null later
// means the read broke off (complete false, failed true).
export async function pageRange(fetchPage, { maxPages = 5, limit = 100 } = {}) {
  const txs = [];
  let token = null, pages = 0;
  while (pages < maxPages) {
    const r = await fetchPage(token);
    if (!r) return pages ? { txs, complete: false, pages, failed: true } : null;
    pages++;
    txs.push(...r.data);
    token = r.paginationToken || null;
    // a page shorter than asked for is the last one (pages are filled after the status filter)
    if (!token || r.data.length < limit) return { txs, complete: true, pages, failed: false };
  }
  return { txs, complete: false, pages, failed: false };
}

// Every successful transaction of `addr` with fromTime <= blockTime <= toTime, oldest first, read in
// pages of `limit` up to maxPages. Used for a wallet whose whole activity in the window matters
// (the dev). Returns { txs, complete, pages, failed }: complete is true when the range was read to its
// end; failed is true when a later page could not be read (the read broke off, so it is incomplete for
// that reason and not because the range held more than maxPages pages). A read that broke off is not
// cached, so the next run tries again.
export async function historyRange(addr, { fromTime, toTime, maxPages = 5, limit = 100 }) {
  const key = `range|${addr}|${fromTime}|${toTime}|${maxPages}|${limit}`;
  const h = readHist(key);
  // a range read before its end time passed may miss its last transactions
  if (h && !staleRead(fetchedAtOf(key, h), h.complete, toTime)) { countCached(); return { txs: await txsOf(h.sigs), complete: h.complete, pages: h.pages, failed: false, cached: true }; }
  let res = await pageRange(async token => {
    const r = await gtfa(addr, {
      transactionDetails: 'full', encoding: 'jsonParsed', maxSupportedTransactionVersion: 1, sortOrder: 'asc', limit,
      filters: { status: 'succeeded', blockTime: { gte: fromTime, lte: toTime } },
      ...(token ? { paginationToken: token } : {}),
    }, 10);
    if (r) r.data.forEach(cacheTx);
    return r;
  }, { maxPages, limit });
  if (!res) {
    // standard RPC: signatures come newest first; page back to fromTime, then read each transaction
    let before, sigs = [], reachedStart = false, pages = 0;
    for (let p = 0; p < maxPages; p++) {
      const page = signatureList(await call(primary, 'getSignaturesForAddress', [addr, { limit: 1000, ...(before ? { before } : {}) }]), addr);
      pages++;
      for (const s of page) {
        if (s.blockTime != null && s.blockTime < fromTime) { reachedStart = true; break; }
        if (!s.err && (s.blockTime == null || s.blockTime <= toTime)) sigs.push(s.signature);
      }
      if (reachedStart || page.length < 1000) { reachedStart = true; break; }
      before = page.at(-1).signature;
    }
    sigs.reverse();
    const txs = (await Promise.all(sigs.slice(0, maxPages * limit).map(getTx))).filter(Boolean);
    res = { txs, complete: reachedStart && sigs.length <= maxPages * limit, pages, failed: false };
  }
  if (!res.failed) writeHist(key, { sigs: res.txs.map(t => t.transaction.signatures[0]), complete: res.complete, pages: res.pages });
  return { txs: res.txs, complete: res.complete, pages: res.pages, failed: !!res.failed };
}

// Up to maxPages pages of `limit` successful transactions of `addr` before an anchor (the anchor
// itself left out), newest first: a bounded slice of a wallet's earlier history (the dev's launches
// before this token). Returns { txs, complete, pages, failed }: complete when the slice reached the
// start of the wallet's history. Without getTransactionsForAddress, the standard path reads the
// latest `fallbackLimit` transactions before the anchor (each one is a call). A read that broke off is
// not cached.
export async function historyBefore(addr, { sig, slot, maxPages = 3, limit = 100, fallbackLimit = 30 }) {
  const key = `before|${addr}|${sig}|${maxPages}|${limit}`;
  const h = readHist(key);
  if (h) { countCached(); return { txs: await txsOf(h.sigs), complete: h.complete, pages: h.pages, failed: false, cached: true }; }
  let res = slot ? await pageRange(async token => {
    const r = await gtfa(addr, {
      transactionDetails: 'full', encoding: 'jsonParsed', maxSupportedTransactionVersion: 1, sortOrder: 'desc', limit,
      filters: { status: 'succeeded', slot: { lte: slot } },
      ...(token ? { paginationToken: token } : {}),
    }, 10);
    if (r) r.data.forEach(cacheTx);
    return r;
  }, { maxPages, limit }) : null;
  if (!res) {
    const r = await history(addr, { dir: 'before', sig, slot, limit: fallbackLimit });
    res = { txs: r.txs, complete: !!r.exhausted, pages: 0, failed: false };
  }
  const txs = res.txs.filter(t => t.transaction.signatures[0] !== sig);
  if (!res.failed) writeHist(key, { sigs: txs.map(t => t.transaction.signatures[0]), complete: res.complete, pages: res.pages });
  return { txs, complete: res.complete, pages: res.pages, failed: !!res.failed };
}

// The transaction that created a token: the first successful transaction of the mint address whose
// logs show a launchpad Create instruction or that the mint keypair itself signed. The creator is the
// signer that is not the mint (the fee payer). Returns { sig, slot, t, creator, signers, mintSigned,
// pump } (pump: created by the pump.fun program, so the token is a pump.fun token even when its mint
// has no "pump" suffix and its curve is not in CoinGecko's pool list) or null when the mint's history
// has no such transaction or cannot be read to its start.
const CREATE_LOG = /^Program log: Instruction: (Create|CreateV2|create|create_v2|InitializeMint|InitializeMint2)$/;
export const PUMP_PROGRAM = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
export function creationOf(t, mint) {
  const d = decode(t);
  if (!d) return null;
  const mintSigned = d.signers.includes(mint);
  const createLog = d.logs.some(l => CREATE_LOG.test(l));
  if (!mintSigned && !createLog) return null;
  const creator = d.signers.find(s => s !== mint) || null;
  if (!creator) return null;
  const pump = d.logs.some(l => /^Program log: Instruction: Create(V2)?$/.test(l)) && t.transaction.message.accountKeys.some(k => (k.pubkey ?? k) === PUMP_PROGRAM);
  return { sig: d.sig, slot: d.slot, t: d.time, creator, feePayer: d.feePayer, signers: d.signers, mintSigned, pump };
}
export async function findCreation(mint) {
  const key = `create|${mint}`;
  const h = readHist(key);
  if (h) {
    countCached();
    // entries saved before the pump field existed are read again from the cached create transaction
    if (h.creation && h.creation.pump === undefined) { const t = readTx(h.creation.sig); if (t) return creationOf(t, mint) || h.creation; }
    return h.creation;
  }
  let txs = null;
  const r = await gtfa(mint, { transactionDetails: 'full', encoding: 'jsonParsed', maxSupportedTransactionVersion: 1, sortOrder: 'asc', limit: 5, filters: { status: 'succeeded' } }, 10);
  if (r) { r.data.forEach(cacheTx); txs = r.data; }
  else {
    // standard RPC: page the signatures back to the oldest one (at most 20 pages of 1000)
    let before, last = [], reached = false;
    for (let p = 0; p < 20; p++) {
      const page = signatureList(await call(primary, 'getSignaturesForAddress', [mint, { limit: 1000, ...(before ? { before } : {}) }]), mint);
      if (page.length) last = page;
      if (page.length < 1000) { reached = true; break; }
      before = page.at(-1).signature;
    }
    if (!reached) return null; // history too long to reach its start this way; not cached
    const oldest = last.filter(s => !s.err).reverse().slice(0, 5);
    txs = (await Promise.all(oldest.map(s => getTx(s.signature)))).filter(Boolean);
  }
  let creation = null;
  for (const t of txs) { creation = creationOf(t, mint); if (creation) break; }
  // an empty answer (an address not indexed yet) is not remembered; a history without a create is
  if (txs.length) writeHist(key, { creation });
  return creation;
}

// How busy an address was before an anchor: up to 1000 successful transactions before it and the
// time they span (n, spanSec). Failed transactions and transactions other wallets sent to it (spam,
// failed bot attempts that name it) say nothing about who controls it, so when those 1000 fill less
// than 6 hours, the latest 100 are read in full and ownShare is the share of them the address signed
// (as signer or fee payer): busyActivity in analyze.mjs counts only its own transactions.
// Entries cached before this rule counted every transaction, failed ones included: such an entry that
// was not busy is still not busy (successful transactions are a subset, so 1000 of them span at least
// as long), and it is reused with basis 'all'; a busy one is measured again.
// A failed lookup throws (the caller records the activity as unknown); it is never cached.
export const BUSY_TXS = 1000;
export const BUSY_SPAN_SEC = 6 * 3600;
// Whether a transaction moved value beyond its fee: a token balance changed, or SOL moved to or from an
// account other than the fee payer paying the fee (a transfer, a tip, rent). A transaction that only
// paid its fee (a memo, a no-op a bot sends to look busy) moved none.
export function movesValue(t) {
  const m = t?.meta;
  if (!m) return false;
  const pre = m.preBalances || [], post = m.postBalances || [];
  for (let i = 0; i < Math.max(pre.length, post.length); i++) {
    const d = (post[i] ?? 0) - (pre[i] ?? 0) + (i === 0 ? (m.fee || 0) : 0);
    if (d !== 0) return true;
  }
  const tb = new Map();
  for (const b of m.preTokenBalances || []) tb.set(b.accountIndex, b.uiTokenAmount?.amount);
  for (const b of m.postTokenBalances || []) if (tb.get(b.accountIndex) !== b.uiTokenAmount?.amount) return true;
  for (const b of m.preTokenBalances || []) if (!(m.postTokenBalances || []).some(x => x.accountIndex === b.accountIndex)) return true;
  return false;
}
// The latest 100 successful transactions of a busy address up to a slot, in full (cached in the tx
// cache), with the share the address signed and the share that moved value beyond the fee.
async function busySample(addr, { sig, slot, list = null }) {
  let txs = null;
  const f = slot ? await gtfa(addr, { transactionDetails: 'full', encoding: 'jsonParsed', maxSupportedTransactionVersion: 1, sortOrder: 'desc', limit: 100, filters: { status: 'succeeded', slot: { lte: slot } } }, 10) : null;
  if (f) { f.data.forEach(cacheTx); txs = f.data; }
  else {
    const sigs = list ? list.slice(0, 100).map(x => x.sig) : signatureList(await call(primary, 'getSignaturesForAddress', [addr, { before: sig, limit: 100 }]), addr).filter(x => !x.err).map(x => x.signature);
    txs = (await Promise.all(sigs.map(getTx))).filter(Boolean);
  }
  if (!txs.length) throw new Error(`the transactions of ${addr} could not be read`);
  const own = txs.filter(t => t.transaction.message.accountKeys.some(k => (k.pubkey ?? k) === addr && k.signer));
  return { txs, f, ownShare: own.length / txs.length, valueShare: own.length ? own.filter(movesValue).length / own.length : txs.filter(movesValue).length / txs.length, sample: txs.length };
}
export async function activity(addr, { sig, slot }) {
  const key = `act2|${addr}|${sig}`;
  const h = readHist(key);
  // a busy entry read before valueShare existed: its latest 100 transactions are read again (E6)
  if (h && h.n >= BUSY_TXS && h.spanSec != null && h.spanSec < BUSY_SPAN_SEC && h.valueShare === undefined) {
    const b = await busySample(addr, { sig, slot });
    const out = { n: h.n, spanSec: h.spanSec, ownShare: b.ownShare, sample: b.sample, valueShare: b.valueShare };
    writeHist(key, out);
    return { ...out, basis: 'succeeded' };
  }
  if (h) { countCached(); return { n: h.n, spanSec: h.spanSec, ownShare: h.ownShare ?? null, sample: h.sample ?? null, ...(h.valueShare != null ? { valueShare: h.valueShare } : {}), basis: 'succeeded' }; }
  const old = readHist(`act|${addr}|${sig}`);
  if (old && !(old.n >= BUSY_TXS && old.spanSec != null && old.spanSec < BUSY_SPAN_SEC)) { countCached(); return { n: old.n, spanSec: old.spanSec, ownShare: null, sample: null, basis: 'all' }; }
  let list;
  const r = slot ? await gtfa(addr, { transactionDetails: 'signatures', sortOrder: 'desc', limit: 1000, filters: { status: 'succeeded', slot: { lte: slot } } }, 10) : null;
  if (r) list = r.data.map(s => ({ t: s.blockTime, sig: s.signature }));
  else {
    const page = signatureList(await call(primary, 'getSignaturesForAddress', [addr, { before: sig, limit: 1000 }]), addr);
    list = page.filter(s => !s.err).map(s => ({ t: s.blockTime, sig: s.signature }));
  }
  const out = { n: list.length, spanSec: list.length ? list[0].t - list.at(-1).t : null, ownShare: null, sample: null };
  if (out.n >= BUSY_TXS && out.spanSec != null && out.spanSec < BUSY_SPAN_SEC) {
    // who signed them, and whether they moved value beyond the fee: the latest 100 in full
    const b = await busySample(addr, { sig, slot, list });
    out.ownShare = b.ownShare;
    out.sample = b.sample;
    out.valueShare = b.valueShare;
    if (b.f && slot) writeHist(`rsig|${addr}|${slot}`, { signers: b.txs.map(signersOf) });
  }
  writeHist(key, out);
  return { ...out, basis: 'succeeded' };
}
const signersOf = t => t.transaction.message.accountKeys.filter(k => k.signer).map(k => k.pubkey ?? k);

// Who signed the latest 100 successful transactions of addr up to a slot: [[signer, ...], ...], newest
// first (an exit address that took 1,000 transactions within hours: were they its own, other people's,
// or the traders of one token sending it their SOL?). Cached per address and slot; activity() stores
// the same read when it makes it. A failed read throws.
export async function recentSigners(addr, { sig, slot }) {
  const key = `rsig|${addr}|${slot}`;
  const h = readHist(key);
  if (h) { countCached(); return h.signers; }
  let txs = null;
  const f = await gtfa(addr, { transactionDetails: 'full', encoding: 'jsonParsed', maxSupportedTransactionVersion: 1, sortOrder: 'desc', limit: 100, filters: { status: 'succeeded', slot: { lte: slot } } }, 10);
  if (f) { f.data.forEach(cacheTx); txs = f.data; }
  else {
    const page = signatureList(await call(primary, 'getSignaturesForAddress', [addr, { before: sig, limit: 100 }]), addr);
    txs = (await Promise.all(page.filter(x => !x.err).map(x => getTx(x.signature)))).filter(Boolean);
  }
  if (!txs.length) throw new Error(`the transactions of ${addr} could not be read`);
  const signers = txs.map(signersOf);
  writeHist(key, { signers });
  return signers;
}

// The signatures of one block in their order inside the block (getBlock with transactionDetails
// 'signatures'), or null for a skipped slot. Cached; a failed read throws.
export async function blockSignatures(slot) {
  const key = `block|${slot}`;
  const h = readHist(key);
  if (h) { countCached(); return h.sigs; }
  const r = await call(primary === mainnet ? mainnet : primary, 'getBlock', [slot, { encoding: 'json', transactionDetails: 'signatures', rewards: false, maxSupportedTransactionVersion: 0, commitment: 'confirmed' }]);
  const sigs = Array.isArray(r?.signatures) ? r.signatures : null;
  if (sigs) writeHist(key, { sigs });
  return sigs;
}

export async function getBalance(addr) {
  const r = await call(primary === mainnet ? publicnode : primary, 'getBalance', [addr]);
  return r?.value != null ? r.value / 1e9 : null;
}

// Section: wallets and program addresses
// A wallet's address is an ed25519 public key, a point on the curve. A program derived address (the
// owner of a pool's or a bonding curve's token accounts, a program vault) is made off the curve so that
// no private key exists for it: only its program can move what it holds. isOnCurve follows the
// runtime's own test (curve25519-dalek decompression): with y read from the 32 bytes (top bit
// dropped), x^2 = (y^2 - 1) / (d y^2 + 1) must be a square mod p.
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function b58bytes(s) {
  let n = 0n;
  for (const ch of s) { const v = B58.indexOf(ch); if (v < 0) return null; n = n * 58n + BigInt(v); }
  const out = [];
  while (n > 0n) { out.push(Number(n & 0xffn)); n >>= 8n; }
  for (const ch of s) { if (ch !== '1') break; out.push(0); }
  return out.reverse();
}
const P = 2n ** 255n - 19n;
const modp = x => ((x % P) + P) % P;
const powp = (b, e) => { let r = 1n; b = modp(b); while (e > 0n) { if (e & 1n) r = r * b % P; b = b * b % P; e >>= 1n; } return r; };
const D = modp(-121665n * powp(121666n, P - 2n));
const curveMemo = new Map();
// Returns null for a string that is not a 32-byte base58 address.
export function isOnCurve(addr) {
  if (typeof addr !== 'string') return null;
  if (curveMemo.has(addr)) return curveMemo.get(addr);
  const b = b58bytes(addr);
  let ok = null;
  if (b && b.length === 32) {
    let y = 0n;
    for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(b[i]);
    y = modp(y & (2n ** 255n - 1n));
    const yy = y * y % P;
    const u = modp(yy - 1n), v = modp(D * yy + 1n);
    const x2 = u * powp(v, P - 2n) % P;
    ok = x2 === 0n || powp(x2, (P - 1n) / 2n) === 1n;
  }
  if (curveMemo.size > 50000) curveMemo.clear();
  curveMemo.set(addr, ok);
  return ok;
}

// Section: decoding
const WSOL_MINT = 'So11111111111111111111111111111111111111112';
const SYSTEM_PROGRAM = '11111111111111111111111111111111';
// The SOL moves of the System program in a transaction (outer and inner instructions, parsed):
// transfers and new accounts funded by a wallet, [{ from, to, sol }].
export function systemTransfers(t) {
  const msg = t?.transaction?.message;
  if (!msg) return [];
  const ixs = [...(msg.instructions || []), ...(t.meta?.innerInstructions || []).flatMap(g => g.instructions || [])];
  const out = [];
  for (const i of ixs) {
    if (!(i.program === 'system' || i.programId === SYSTEM_PROGRAM) || !i.parsed || typeof i.parsed !== 'object') continue;
    const { type, info = {} } = i.parsed;
    const lamports = +info.lamports || 0;
    if (!(lamports > 0)) continue;
    if ((type === 'transfer' || type === 'transferWithSeed') && info.source && info.destination) out.push({ from: info.source, to: info.destination, sol: lamports / 1e9 });
    else if ((type === 'createAccount' || type === 'createAccountWithSeed') && info.source && info.newAccount) out.push({ from: info.source, to: info.newAccount, sol: lamports / 1e9 });
  }
  return out;
}

// SOL that the signers of a transaction paid to other owners by System transfers or by funding new
// accounts: a receiving token account counts as its owner (a seller can create and fill a wrapped SOL
// account owned by another wallet inside its own sell), and a signer paying its own accounts is left
// out. One entry per payer and receiver, [{ from, to, sol, wrapped }] (wrapped: some of it went into a
// wrapped SOL account of the receiver), of more than 0.005 SOL.
export function payments(t) {
  const msg = t?.transaction?.message;
  if (!msg) return [];
  const keys = msg.accountKeys.map(k => k.pubkey ?? k);
  const signers = new Set(msg.accountKeys.filter(k => k.signer).map(k => k.pubkey ?? k));
  const acct = {};
  for (const b of [...(t.meta?.preTokenBalances || []), ...(t.meta?.postTokenBalances || [])]) if (b.owner && keys[b.accountIndex]) acct[keys[b.accountIndex]] = { owner: b.owner, mint: b.mint };
  const by = new Map();
  for (const x of systemTransfers(t)) {
    if (!signers.has(x.from)) continue;
    const a = acct[x.to];
    const to = a ? a.owner : x.to;
    if (to === x.from) continue;
    const k = `${x.from}|${to}`;
    const e = by.get(k) || by.set(k, { from: x.from, to, sol: 0, wrapped: false }).get(k);
    e.sol += x.sol;
    if (a?.mint === WSOL_MINT) e.wrapped = true;
  }
  return [...by.values()].filter(e => e.sol > 0.005);
}

// decode(t, mint): signers, fee payer, SOL change per account (solDelta), change of `mint` per owner
// (tokDelta), owners whose token balances changed (tokChanged), wrapped SOL received or paid per
// owner (wsolDelta, in SOL), the owner of each token account in the transaction (owners: account ->
// owner) and the System program's SOL moves (transfers, see systemTransfers).
export function decode(t, mint = '') {
  if (!t) return null;
  const keys = t.transaction.message.accountKeys.map(k => k.pubkey ?? k);
  const signers = t.transaction.message.accountKeys.filter(k => k.signer).map(k => k.pubkey);
  const tokDelta = {}, tokChanged = new Set(), wsolDelta = {}, owners = {};
  const bal = new Map();
  for (const b of t.meta.preTokenBalances || []) bal.set(b.accountIndex, { owner: b.owner, mint: b.mint, pre: +b.uiTokenAmount.amount, post: 0 });
  for (const b of t.meta.postTokenBalances || []) { const x = bal.get(b.accountIndex) || { owner: b.owner, mint: b.mint, pre: 0 }; x.post = +b.uiTokenAmount.amount; x.dec = b.uiTokenAmount.decimals; bal.set(b.accountIndex, x); }
  for (const [i, x] of bal) if (x.owner && keys[i]) owners[keys[i]] = x.owner;
  for (const x of bal.values()) {
    if (x.pre !== x.post) tokChanged.add(x.owner);
    if (mint && x.mint === mint) { const d = (x.post - x.pre) / 10 ** (x.dec ?? 6); if (Math.abs(d) > 1e-9) tokDelta[x.owner] = (tokDelta[x.owner] || 0) + d; }
    if (x.mint === WSOL_MINT && x.owner) { const d = (x.post - x.pre) / 1e9; if (Math.abs(d) > 1e-9) wsolDelta[x.owner] = (wsolDelta[x.owner] || 0) + d; }
  }
  const solDelta = {};
  keys.forEach((k, i) => { const d = (t.meta.postBalances[i] - t.meta.preBalances[i]) / 1e9; if (Math.abs(d) > 1e-9) solDelta[k] = d; });
  return { sig: t.transaction.signatures[0], slot: t.slot, time: t.blockTime, signers, feePayer: keys[0], tokDelta, tokChanged, solDelta, wsolDelta, owners, transfers: systemTransfers(t), logs: t.meta.logMessages || [] };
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

// Pure SOL movements out of `w` that w signed (no token balance of w changed). A receiving token
// account (a wrapped SOL account, a pool's vault) counts as its owner, and w itself is never a
// receiver. When w is the only signer whose SOL fell, every account that gained SOL received it from
// w. When other signers paid SOL too, a gain cannot be told apart by balances (in a swap that six
// wallets pay into, the pool's vault gains what all of them sent), so only the System transfers whose
// source is w count (d.transfers), each to its own destination. toSigned: the receiver signed the
// transaction too (a joint transaction, not a payment to an outside address).
export function outflowsFrom(d, w) {
  const loss = d.solDelta[w] || 0;
  if (loss > -0.005 || !(d.signers.includes(w) || d.feePayer === w) || d.tokChanged.has(w)) return [];
  const ownerOf = k => d.owners?.[k] || k;
  const payers = d.signers.filter(s => (d.solDelta[s] || 0) < -0.005);
  const moves = payers.length === 1 && payers[0] === w
    ? Object.entries(d.solDelta).filter(([k, v]) => k !== w && v > 0).map(([k, v]) => [k, v])
    : (d.transfers || []).filter(x => x.from === w).map(x => [x.to, x.sol]);
  const by = new Map();
  for (const [k, v] of moves) { const o = ownerOf(k); if (o !== w) by.set(o, (by.get(o) || 0) + v); }
  return [...by.entries()].filter(([, v]) => v > 0.005).map(([k, v]) => ({ from: w, to: k, sol: v, time: d.time, slot: d.slot, sig: d.sig, ...(d.signers.includes(k) ? { toSigned: true } : {}) }));
}

export const solscanTx = sig => `https://solscan.io/tx/${sig}`;
export const solscanAccount = a => `https://solscan.io/account/${a}`;
