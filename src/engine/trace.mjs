// Step 4: follow SOL on chain.
// Backward: who paid for a wallet right before its first buy, walking through pass-through relay
// wallets (a wallet that receives SOL and forwards the same amount within minutes).
// Forward: where a wallet sent its SOL after its last sell, through the same kind of relays.
// Range: every transaction of one wallet over a time range (the dev over the window), for creator
// fee claims and money sent out, read in pages up to a cap and marked complete or not.
// All state lives in the investigation context `ctx`, so the result for a wallet never depends on
// which other traces ran before it.
import { history, historyRange, historyBefore, decode, inflowTo, outflowsFrom } from '../solana.mjs';
import { newContext } from './context.mjs';
import { observe } from './links.mjs';
import { JITO_TIP_ACCOUNTS } from './jito.mjs';

const MAX_HOPS = 3;
const close = (a, b) => Math.abs(a - b) <= Math.max(0.003, 0.02 * Math.max(a, b));
// creator fee claims, and the payouts of pump.fun fee sharing (DistributeCreatorFees pays every
// shareholder a creator named, without the shareholder's signature)
export const FEE_LOGS = /Instruction: (CollectCreatorFee|CollectCoinCreatorFee|ClaimCreatorFee|DistributeCreatorFees|collect_creator_fee|collect_coin_creator_fee|distribute_creator_fees)/i;
// the dev's activity over the window is read up to this many pages of 100 transactions
export const DEV_PAGES = 5;
// An inflow is a wallet's funding only when it is at least MIN_FUNDING_SOL and at least
// MIN_FUNDING_SHARE of what the first buy cost: a payout of a few hundredths of a SOL from a trading
// app does not pay for a 3 SOL buy. A wallet with no such inflow paid with SOL it already held.
export const MIN_FUNDING_SOL = 0.05;
export const MIN_FUNDING_SHARE = 0.1;
export const PUMP_FEES_PROGRAM = 'pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ';

// A relay is a pass-through wallet: the transaction right before it sends SOL on is an inflow of
// the same amount, minutes earlier at most. Relays may be fresh or reused. Busy addresses (three
// or more transactions in the 10 seconds before the anchor) are hubs or services, never relays.
// The check is made at each anchor and remembered per investigation by address and anchor, so an
// address that was busy at one moment is still checked on its own at another.
function before3(ctx, addr, sig, slot, time) {
  const key = `${addr}|${sig}`;
  let p = ctx.before3.get(key);
  if (!p) {
    p = (async () => {
      const h = await history(addr, { dir: 'before', sig, slot, limit: 3 });
      h.txs.forEach(t => observe(ctx, t));
      const txs = h.txs.map(t => decode(t)).filter(Boolean);
      if (!h.exhausted && txs.length >= 3 && time - txs[2].time < 10) return null;
      return { txs, count: h.count ?? txs.length, exhausted: h.exhausted, ended: h.ended ?? h.exhausted };
    })();
    ctx.before3.set(key, p);
  }
  return p;
}

// Walk backward from an inflow through relays. Returns { source, relays: [...] }.
async function upstream(inf, ctx) {
  const relays = [];
  let cur = inf;
  for (let hop = 0; hop < MAX_HOPS; hop++) {
    const p = await before3(ctx, cur.from, cur.sig, cur.slot, cur.time);
    if (!p || !p.txs.length) break;
    const prevIn = inflowTo(p.txs[0], cur.from);
    if (!prevIn || !close(prevIn.sol, cur.sol) || cur.time - prevIn.time > 600) break;
    relays.push({ relay: cur.from, inSig: prevIn.sig, inTime: prevIn.time, inSlot: prevIn.slot, outSig: cur.sig, outTime: cur.time, outSlot: cur.slot, sol: prevIn.sol, lagSec: cur.time - prevIn.time, priorTxs: p.ended ? p.count : `${p.count}+` });
    cur = prevIn;
  }
  return { source: cur.from, relays, sourceSig: cur.sig, sourceSlot: cur.slot, sourceTime: cur.time };
}

// anchor: { sig, slot, t, sol? } where sol is what the first buy cost (unknown for the dev's create).
export async function traceFunding(w, anchor, ctx = newContext()) {
  let h = await history(w, { dir: 'before', sig: anchor.sig, slot: anchor.slot, limit: 8 });
  h.txs.forEach(t => observe(ctx, t));
  let decoded = h.txs.map(t => decode(t)).filter(Boolean);
  let inflows = decoded.map(d => inflowTo(d, w)).filter(x => x && x.sol >= 0.01);
  if (!inflows.length && !h.exhausted) {
    h = await history(w, { dir: 'before', sig: anchor.sig, slot: anchor.slot, limit: 30 });
    h.txs.forEach(t => observe(ctx, t));
    decoded = h.txs.map(t => decode(t)).filter(Boolean);
    inflows = decoded.map(d => inflowTo(d, w)).filter(x => x && x.sol >= 0.01);
  }
  // fullHistory and firstSeen only when every earlier transaction was read and decoded (a read that
  // reached the end but returned fewer transactions than exist does not show the first one)
  const full = !!h.exhausted && decoded.length >= (h.count ?? decoded.length);
  const res = {
    w, anchorSig: anchor.sig, anchorTime: anchor.t,
    priorTxs: decoded.length, fullHistory: full,
    firstSeen: full && decoded.length ? decoded.at(-1).time : null,
    fundings: [],
  };
  // the most recent inflows are the ones that paid for the buy
  for (const inf of inflows.slice(0, 3)) {
    const up = await upstream(inf, ctx);
    res.fundings.push({ from: inf.from, sol: inf.sol, time: inf.time, sig: inf.sig, lagToBuy: anchor.t - inf.time, ...up });
  }
  const minSol = Math.max(MIN_FUNDING_SOL, MIN_FUNDING_SHARE * (anchor.sol || 0));
  res.minFundingSol = minSol;
  res.main = res.fundings.find(f => f.sol >= minSol) || null;
  // inflows were seen, but each too small to have paid for the buy
  if (!res.main && res.fundings.length) res.smallInflowsOnly = true;
  return res;
}

// Walk forward from an outflow through relays. Returns { dest, relays: [...] }. The same pass-through
// rule as upstream: the relay's very next transaction sends the same amount on, 600 s later at most.
async function downstream(out, ctx, freshAfter = null) {
  const relays = [];
  let cur = out;
  for (let hop = 0; hop < MAX_HOPS; hop++) {
    // busy addresses (exchanges, hubs) end the walk without paging through their history
    const p = await before3(ctx, cur.to, cur.sig, cur.slot, cur.time);
    if (!p) break;
    const h = await history(cur.to, { dir: 'after', sig: cur.sig, slot: cur.slot, limit: 3, freshAfter });
    h.txs.forEach(t => observe(ctx, t));
    const next = h.txs.length ? decode(h.txs[0]) : null;
    const fwd = next ? outflowsFrom(next, cur.to).sort((a, b) => b.sol - a.sol || (a.to < b.to ? -1 : 1))[0] : null;
    if (!fwd || !close(fwd.sol, cur.sol) || fwd.time - cur.time > 600) break;
    relays.push({ relay: cur.to, inSig: cur.sig, inTime: cur.time, inSlot: cur.slot, outSig: fwd.sig, outTime: fwd.time, outSlot: fwd.slot, sol: fwd.sol, lagSec: fwd.time - cur.time });
    cur = fwd;
  }
  return { dest: cur.to, relays, destSig: cur.sig, destSlot: cur.slot ?? null, destTime: cur.time };
}

// Where the outflows went: grouped by the address they were sent to (many transfers to one address
// count together), the three addresses that got the most, 0.05 SOL or more in all; the result is in
// time order. Each address is followed through relays from its largest transfer. When that transfer
// passed through a relay, or was the only one, the out is that transfer ({ to, sol, time, sig, slot }
// and what downstream found). Otherwise the out names the first transfer (to, sol, time, sig, slot,
// with the address itself as dest) and adds count, totalSol, lastTime and every transfer (transfers:
// [{ sig, slot, time, sol }] in time order, the first MAX_OUT_TRANSFERS; transfersCut says the list was
// cut, and count and totalSol still cover every transfer). toSigned (on an out, or on a transfer): the
// receiver signed that transaction too (see outflowsFrom).
// split ({ time, sig, mint }: the wallet's launch of another token, see traceRange): transfers from
// that moment on can be proceeds of that token, so they are summed apart from the ones before it, as
// their own out to the same address (marked afterLaunch).
export const MAX_OUT_TRANSFERS = 200;
export async function followOuts(outs, ctx, freshAfter = null, deps = { downstream }, { split = null } = {}) {
  const by = new Map();
  const late = o => !!split && o.time != null && o.time >= split.time;
  for (const o of outs) { const k = `${o.to}|${late(o) ? 1 : 0}`; (by.get(k) || by.set(k, []).get(k)).push(o); }
  const groups = [...by.values()].map(list => {
    list.sort((a, b) => a.time - b.time || (a.sig < b.sig ? -1 : 1));
    const big = list.slice().sort((a, b) => b.sol - a.sol || (a.sig < b.sig ? -1 : 1))[0];
    return { to: list[0].to, list, total: list.reduce((s, o) => s + o.sol, 0), big, after: late(list[0]) };
  }).filter(g => g.total >= 0.05).sort((a, b) => b.total - a.total || (a.to < b.to ? -1 : a.to > b.to ? 1 : 0) || a.after - b.after).slice(0, 3);
  const res = [];
  for (const g of groups) {
    const down = await deps.downstream(g.big, ctx, freshAfter);
    const mark = g.after ? { afterLaunch: { mint: split.mint, sig: split.sig, time: split.time } } : {};
    if (down.relays.length || g.list.length === 1) { res.push({ to: g.to, sol: g.big.sol, time: g.big.time, sig: g.big.sig, slot: g.big.slot ?? null, ...down, ...(g.big.toSigned ? { toSigned: true } : {}), ...mark }); continue; }
    const f = g.list[0];
    res.push({
      to: g.to, sol: f.sol, time: f.time, sig: f.sig, slot: f.slot ?? null,
      dest: g.to, relays: [], destSig: f.sig, destSlot: f.slot ?? null, destTime: f.time,
      count: g.list.length, totalSol: g.total, lastTime: g.list.at(-1).time,
      transfers: g.list.slice(0, MAX_OUT_TRANSFERS).map(o => ({ sig: o.sig, slot: o.slot ?? null, time: o.time, sol: o.sol, ...(o.toSigned ? { toSigned: true } : {}) })),
      ...(g.list.length > MAX_OUT_TRANSFERS ? { transfersCut: true } : {}),
      ...mark,
    });
  }
  return res.sort((a, b) => a.time - b.time || (a.sig < b.sig ? -1 : 1));
}

// a creator fee claim received by w: a launchpad fee instruction in the logs and SOL gained by w,
// native or wrapped (PumpSwap can pay the coin creator fee in WSOL to the creator's WSOL account, also
// inside another wallet's buy, which w did not sign). A collect that w signed, with no trade and no
// fee distribution in it, can pay w more than w kept: w may pass SOL on in the same transaction. Then
// the claim is w's gain plus what w sent out by System transfers in it, up to what the fee vaults paid
// out (paidOut: the SOL that accounts which did not sign lost; a token account counts once, by its
// wrapped SOL), and kept is w's own gain. sol is the claim. forwarded lists those transfers of 0.01 SOL
// or more, except Jito tips (a tip pays for landing the transaction, it passes nothing on).
const TRADE_LOGS = /Instruction: (Buy|Sell|Swap\w*|Route\w*|SharedAccountsRoute\w*|ExactOutRoute|BuyExactIn|SellExactIn|Trade)$/;
const COLLECT_LOGS = /Instruction: (CollectCreatorFee|CollectCoinCreatorFee|ClaimCreatorFee|collect_creator_fee|collect_coin_creator_fee)$/i;
const DISTRIBUTE_LOGS = /Instruction: (DistributeCreatorFees|distribute_creator_fees)$/i;
// pump.fun holder rewards: a program account that receives a token's creator fees pays them out to the
// token's holders with this instruction
const HOLDER_PAYOUT_LOGS = /Instruction: (DistributeFeeToHolders|distribute_fee_to_holders)$/i;
export function vaultPayout(d) {
  const tokenAccounts = new Set(Object.keys(d.owners || {}));
  let paid = 0;
  for (const [k, v] of Object.entries(d.solDelta || {})) if (v < 0 && !d.signers.includes(k) && !tokenAccounts.has(k)) paid -= v;
  for (const [o, v] of Object.entries(d.wsolDelta || {})) if (v < 0 && !d.signers.includes(o)) paid -= v;
  return paid;
}
export const feeClaimOf = (d, w) => {
  if (!d.logs.some(l => FEE_LOGS.test(l))) return null;
  const native = d.solDelta[w] || 0, wrapped = d.wsolDelta?.[w] || 0;
  const gain = native + wrapped;
  const collect = d.signers.includes(w) && d.logs.some(l => COLLECT_LOGS.test(l)) && !d.logs.some(l => DISTRIBUTE_LOGS.test(l) || TRADE_LOGS.test(l));
  let sol = gain;
  const extra = {};
  if (collect) {
    const paid = vaultPayout(d);
    if (paid > gain + 0.001) {
      const by = new Map();
      for (const x of d.transfers || []) if (x.from === w) { const o = d.owners?.[x.to] || x.to; if (o !== w) by.set(o, (by.get(o) || 0) + x.sol); }
      const fw = [...by.entries()].map(([to, v]) => ({ to, sol: v })).sort((a, b) => b.sol - a.sol || (a.to < b.to ? -1 : 1));
      const claim = Math.min(paid, gain + fw.reduce((s, x) => s + x.sol, 0));
      // forwarded lists the transfers of 0.01 SOL or more (account rent is left out) that were not tips
      if (claim > gain + 0.001) { sol = claim; Object.assign(extra, { paidOut: paid, kept: gain, forwarded: fw.filter(x => x.sol >= 0.01 && !JITO_TIP_ACCOUNTS.has(x.to)) }); }
    }
  }
  if (!(sol > 0.001)) return null;
  return { sol, time: d.time, sig: d.sig, slot: d.slot, ...(wrapped > 1e-9 ? { wsol: wrapped } : {}), ...extra };
};

// Where a wallet's SOL went after its last sell: its outflows in the next transactions, up to the
// first new SOL that a wallet sends it (a re-funding starts a new operation, and what it sends out
// after that is not the proceeds of this token; refundedAt records when that came).
// freshAfter (unix time, the window end): a cached read that ended before that moment is read again.
export async function traceSweep(w, anchor, { limit = 8, freshAfter = null } = {}, ctx = newContext()) {
  const h = await history(w, { dir: 'after', sig: anchor.sig, slot: anchor.slot, limit, freshAfter });
  h.txs.forEach(t => observe(ctx, t));
  const decoded = h.txs.map(t => decode(t)).filter(Boolean);
  const res = { w, anchorSig: anchor.sig, anchorTime: anchor.t, txsAfter: decoded.length, outs: [], feeClaims: [] };
  const outs = [];
  for (const d of decoded) {
    const inf = inflowTo(d, w);
    if (inf && inf.sol >= 0.05) { res.refundedAt = { time: inf.time, sig: inf.sig, from: inf.from, sol: inf.sol }; break; }
    const c = feeClaimOf(d, w);
    if (c) res.feeClaims.push(c);
    outs.push(...outflowsFrom(d, w));
  }
  res.outs = await followOuts(outs, ctx, freshAfter);
  return res;
}

// the first launch of a token other than `mint` in a list of launches (launchOf results), or null
export const nextLaunch = (creates, mint) => creates.filter(c => c.mint && c.mint !== mint && c.time != null)
  .sort((a, b) => a.time - b.time || (a.sig < b.sig ? -1 : 1))[0] || null;

// One wallet over a time range: creator fee claims it received and (when follow is set) where its
// biggest outflows went. Bounded by time, not by count: the range is read in pages of 100 up to
// `pages`, and complete says whether the whole range was read; failed says the read broke off on an
// RPC error (rather than reaching the page cap); lastTime is the last transaction read.
export async function traceRange(w, { fromTime, toTime }, ctx = newContext(), { follow = true, pages = DEV_PAGES } = {}) {
  const h = await historyRange(w, { fromTime, toTime, maxPages: pages, limit: 100 });
  h.txs.forEach(t => observe(ctx, t));
  const decoded = h.txs.map(t => decode(t)).filter(Boolean);
  const res = { w, fromTime, toTime, txsChecked: decoded.length, complete: !!h.complete, failed: !!h.failed, lastTime: decoded.length ? decoded.at(-1).time : null, outs: [], feeClaims: [], feeShares: [], creates: [], locks: [] };
  // what the wallet signed: fee sharing configs, other token launches, tokens put into a lock
  for (const t of h.txs) {
    for (const x of feeSharesOf(t, w, ctx?.mint || null)) res.feeShares.push(x);
    const cr = launchOf(t, w);
    if (cr) res.creates.push(cr);
    const lk = lockOf(t, w);
    if (lk) res.locks.push(lk);
  }
  // SOL sent from the moment the wallet launched another token can be proceeds of that launch: the
  // outflows to one address are summed apart before and after its first other launch in the range
  // (nextLaunch records it; see followOuts)
  const next = nextLaunch(res.creates, ctx?.mint || null);
  if (follow && next) res.nextLaunch = { time: next.time, sig: next.sig, mint: next.mint };
  const outs = [];
  // payouts to the token's holders (a holder rewards account paying out what it received): { n, sol,
  // firstT, lastT, sig (the first) }
  let pay = null;
  for (const d of decoded) {
    const c = feeClaimOf(d, w);
    // signed: false marks fees that came in a transaction w did not sign (another wallet or a crank
    // sent them: no claim by w)
    if (c) res.feeClaims.push(d.signers.includes(w) ? c : { ...c, signed: false });
    const lost = -((d.solDelta[w] || 0) + (d.wsolDelta?.[w] || 0));
    if (lost > 0.000001 && d.logs.some(l => HOLDER_PAYOUT_LOGS.test(l))) {
      pay = pay || { n: 0, sol: 0, firstT: d.time, lastT: d.time, sig: d.sig };
      pay.n++; pay.sol += lost; pay.lastT = d.time;
      continue;
    }
    if (follow) outs.push(...outflowsFrom(d, w));
  }
  if (pay) res.holderPayouts = pay;
  if (follow) res.outs = await followOuts(outs, ctx, toTime, undefined, { split: res.nextLaunch || null });
  return res;
}

// The other tokens w created before an anchor (its create of this token), from a bounded slice of its
// earlier history (up to `pages` pages of 100 transactions, newest first). A dev that sells each of
// its launches in a hundred or more transactions needs several pages per launch: DEV_BEFORE_PAGES (one
// call each, only for a history that long) reached the five launches the QROK dev made that day.
// Returns { creates (oldest first), txsRead, complete, pages }: complete when the slice reached the
// start of w's history.
export const DEV_BEFORE_PAGES = 10;
export async function launchesBefore(w, anchor, { pages = DEV_BEFORE_PAGES, deps = { historyBefore } } = {}) {
  const h = await deps.historyBefore(w, { sig: anchor.sig, slot: anchor.slot, maxPages: pages, limit: 100 });
  const creates = h.txs.filter(t => anchor.t == null || t.blockTime == null || t.blockTime <= anchor.t).map(t => launchOf(t, w)).filter(Boolean)
    .sort((a, b) => a.time - b.time || (a.sig < b.sig ? -1 : 1));
  return { creates, txsRead: h.txs.length, complete: !!h.complete, pages: h.pages ?? null };
}

// Section: what a creator signed

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function base58Decode(s) {
  let zeros = 0;
  while (zeros < s.length && s[zeros] === '1') zeros++;
  const bytes = [];
  for (let i = zeros; i < s.length; i++) {
    let carry = B58.indexOf(s[i]);
    if (carry < 0) throw new Error('not base58');
    for (let j = 0; j < bytes.length; j++) { carry += bytes[j] * 58; bytes[j] = carry & 0xff; carry >>= 8; }
    while (carry > 0) { bytes.push(carry & 0xff); carry >>= 8; }
  }
  return Uint8Array.from([...new Array(zeros).fill(0), ...bytes.reverse()]);
}
export function base58Encode(buf) {
  let zeros = 0;
  while (zeros < buf.length && buf[zeros] === 0) zeros++;
  const digits = [];
  for (let i = zeros; i < buf.length; i++) {
    let carry = buf[i];
    for (let j = 0; j < digits.length; j++) { carry += digits[j] * 256; digits[j] = carry % 58; carry = Math.floor(carry / 58); }
    while (carry > 0) { digits.push(carry % 58); carry = Math.floor(carry / 58); }
  }
  return '1'.repeat(zeros) + digits.reverse().map(d => B58[d]).join('');
}

// pump.fun fee sharing (program pfeeUx..., instructions update_fee_shares and update_fee_shares_v2 of
// its public IDL): the arguments are a vector of { address: pubkey, share_bps: u16 }. Returns the
// shareholders the signer w named in transaction t: [{ addr, bps, sig, slot, time }].
const FEE_SHARE_DISC = ['bd0d8863bba4ed23', '6ffb31064e4e4a12']; // update_fee_shares, update_fee_shares_v2
// mint: when given, only a configuration of that token counts (its mint is among the accounts).
export function feeSharesOf(t, w, mint = null) {
  const msg = t?.transaction?.message;
  if (!msg || !msg.accountKeys.some(k => (k.pubkey ?? k) === w && k.signer)) return [];
  if (mint && !msg.accountKeys.some(k => (k.pubkey ?? k) === mint)) return [];
  const out = [];
  for (const ix of msg.instructions || []) {
    if (ix.programId !== PUMP_FEES_PROGRAM || typeof ix.data !== 'string') continue;
    let b;
    try { b = base58Decode(ix.data); } catch { continue; }
    if (b.length < 12 || !FEE_SHARE_DISC.includes(Buffer.from(b.slice(0, 8)).toString('hex'))) continue;
    const n = b[8] | (b[9] << 8) | (b[10] << 16) | (b[11] << 24);
    if (n < 0 || n > 20 || b.length < 12 + n * 34) continue;
    for (let i = 0; i < n; i++) {
      const o = 12 + i * 34;
      const addr = base58Encode(b.slice(o, o + 32));
      const bps = b[o + 32] | (b[o + 33] << 8);
      out.push({ addr, bps, sig: t.transaction.signatures[0], slot: t.slot, time: t.blockTime });
    }
  }
  return out;
}

// another token launch signed by w: a pump.fun Create or CreateV2 (the new mint signs with it), with
// the name and ticker the create instruction set (its arguments start with name, symbol and uri as
// length-prefixed strings, after the 8-byte discriminator of create or create_v2 in pump.fun's IDL)
const PUMP = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
const CREATE_DISC = ['181ec828051c0777', 'd6904cec5f8b31b4']; // create, create_v2
export function createArgs(data) {
  let b;
  try { b = Buffer.from(base58Decode(data)); } catch { return null; }
  if (b.length < 20 || !CREATE_DISC.includes(b.subarray(0, 8).toString('hex'))) return null;
  let o = 8;
  const str = () => {
    if (o + 4 > b.length) return null;
    const n = b.readUInt32LE(o); o += 4;
    if (n > 200 || o + n > b.length) return null;
    const s = b.subarray(o, o + n).toString('utf8'); o += n;
    return /^[^\u0000-\u001f\u007f�]*$/.test(s) ? s : null;
  };
  const name = str(), symbol = str();
  return name != null && symbol != null ? { name, symbol } : null;
}
export function launchOf(t, w) {
  const msg = t?.transaction?.message;
  if (!msg) return null;
  const keys = msg.accountKeys;
  if (!keys.some(k => (k.pubkey ?? k) === w && k.signer)) return null;
  if (!keys.some(k => (k.pubkey ?? k) === PUMP)) return null;
  if (!(t.meta?.logMessages || []).some(l => /^Program log: Instruction: Create(V2)?$/.test(l))) return null;
  const mint = keys.filter(k => k.signer).map(k => k.pubkey ?? k).find(k => k !== w) || null;
  let meta = null;
  for (const ix of [...(msg.instructions || []), ...(t.meta?.innerInstructions || []).flatMap(g => g.instructions || [])]) {
    if (ix.programId === PUMP && typeof ix.data === 'string') { meta = createArgs(ix.data); if (meta) break; }
  }
  return { mint, sig: t.transaction.signatures[0], slot: t.slot, time: t.blockTime, ...(meta ? { name: meta.name, symbol: meta.symbol } : {}) };
}

// tokens w put into a Streamflow lock: w's balance of a token fell and the Streamflow program ran (its
// mainnet PROGRAM_ID in Streamflow's own SDK, packages/stream/solana/constants.ts). Returns
// { mint, tok, sig, slot, time } or null.
export const STREAMFLOW_PROGRAM = 'strmRqUCoQUgGUan5YhzUZa6KqdzwX5L6FpUxfmKg5m';
export function lockOf(t, w) {
  if (!(t?.meta?.logMessages || []).some(l => l.startsWith(`Program ${STREAMFLOW_PROGRAM} invoke`))) return null;
  const msg = t.transaction.message;
  if (!msg.accountKeys.some(k => (k.pubkey ?? k) === w && k.signer)) return null;
  const pre = new Map();
  for (const b of t.meta.preTokenBalances || []) if (b.owner === w) pre.set(b.accountIndex, b);
  for (const b of t.meta.postTokenBalances || []) {
    if (b.owner !== w) continue;
    const p = pre.get(b.accountIndex);
    const d = (+(p?.uiTokenAmount.amount || 0) - +b.uiTokenAmount.amount) / 10 ** (b.uiTokenAmount.decimals ?? 6);
    if (d > 0) return { mint: b.mint, tok: d, sig: t.transaction.signatures[0], slot: t.slot, time: t.blockTime };
  }
  for (const [i, p] of pre) {
    if ((t.meta.postTokenBalances || []).some(b => b.accountIndex === i)) continue;
    const d = +p.uiTokenAmount.amount / 10 ** (p.uiTokenAmount.decimals ?? 6);
    if (d > 0) return { mint: p.mint, tok: d, sig: t.transaction.signatures[0], slot: t.slot, time: t.blockTime };
  }
  return null;
}
