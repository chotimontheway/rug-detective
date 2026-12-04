// Step 4: follow SOL on chain.
// Backward: who paid for a wallet right before its first buy, walking through pass-through relay
// wallets (a wallet that receives SOL and forwards the same amount within minutes).
// Forward: where a wallet sent its SOL after its last sell, through the same kind of relays.
import { history, decode, inflowTo, outflowsFrom } from '../solana.mjs';

const MAX_HOPS = 3;
const close = (a, b) => Math.abs(a - b) <= Math.max(0.003, 0.02 * Math.max(a, b));
const FEE_LOGS = /Instruction: (CollectCreatorFee|CollectCoinCreatorFee|ClaimCreatorFee|collect_creator_fee|collect_coin_creator_fee)/i;

// A relay is a pass-through wallet: the transaction right before it sends SOL on is an inflow of
// the same amount, minutes earlier at most. Relays may be fresh or reused. Busy addresses (three
// or more transactions in the 10 seconds before) are hubs or services, never relays; they are
// remembered so later traces skip them without an RPC call.
const busy = new Set();
async function before3(addr, sig, slot, time) {
  if (busy.has(addr)) return null;
  const h = await history(addr, { dir: 'before', sig, slot, limit: 3 });
  const txs = h.txs.map(t => decode(t)).filter(Boolean);
  if (!h.exhausted && txs.length >= 3 && time - txs[2].time < 10) { busy.add(addr); return null; }
  return { txs, count: h.count ?? txs.length, exhausted: h.exhausted };
}
export const isBusy = a => busy.has(a);

// Walk backward from an inflow through relays. Returns { source, relays: [...] }.
async function upstream(inf) {
  const relays = [];
  let cur = inf;
  for (let hop = 0; hop < MAX_HOPS; hop++) {
    const p = await before3(cur.from, cur.sig, cur.slot, cur.time);
    if (!p || !p.txs.length) break;
    const prevIn = inflowTo(p.txs[0], cur.from);
    if (!prevIn || !close(prevIn.sol, cur.sol) || cur.time - prevIn.time > 600) break;
    relays.push({ relay: cur.from, inSig: prevIn.sig, inTime: prevIn.time, outSig: cur.sig, outTime: cur.time, sol: prevIn.sol, lagSec: cur.time - prevIn.time, priorTxs: p.exhausted ? p.count : `${p.count}+` });
    cur = prevIn;
  }
  return { source: cur.from, relays, sourceSig: cur.sig, sourceSlot: cur.slot, sourceTime: cur.time };
}

export async function traceFunding(w, anchor) {
  let h = await history(w, { dir: 'before', sig: anchor.sig, slot: anchor.slot, limit: 8 });
  let decoded = h.txs.map(t => decode(t)).filter(Boolean);
  let inflows = decoded.map(d => inflowTo(d, w)).filter(x => x && x.sol >= 0.01);
  if (!inflows.length && !h.exhausted) {
    h = await history(w, { dir: 'before', sig: anchor.sig, slot: anchor.slot, limit: 30 });
    decoded = h.txs.map(t => decode(t)).filter(Boolean);
    inflows = decoded.map(d => inflowTo(d, w)).filter(x => x && x.sol >= 0.01);
  }
  const res = {
    w, anchorSig: anchor.sig, anchorTime: anchor.t,
    priorTxs: decoded.length, fullHistory: !!h.exhausted,
    firstSeen: h.exhausted && decoded.length ? decoded.at(-1).time : null,
    fundings: [],
  };
  // the most recent inflows are the ones that paid for the buy
  for (const inf of inflows.slice(0, 3)) {
    const up = await upstream(inf);
    res.fundings.push({ from: inf.from, sol: inf.sol, time: inf.time, sig: inf.sig, lagToBuy: anchor.t - inf.time, ...up });
  }
  res.main = res.fundings.find(f => f.sol >= 0.05) || res.fundings[0] || null;
  return res;
}

// Walk forward from an outflow through relays. Returns { dest, relays: [...] }.
async function downstream(out) {
  const relays = [];
  let cur = out;
  for (let hop = 0; hop < MAX_HOPS; hop++) {
    // busy addresses (exchanges, hubs) end the walk without paging through their history
    const p = await before3(cur.to, cur.sig, cur.slot, cur.time);
    if (!p) break;
    const h = await history(cur.to, { dir: 'after', sig: cur.sig, slot: cur.slot, limit: 3 });
    const later = h.txs.map(t => decode(t)).filter(Boolean);
    let fwd = null;
    for (const d of later) {
      const outs = outflowsFrom(d, cur.to);
      if (outs.length) { fwd = outs.sort((a, b) => b.sol - a.sol)[0]; break; }
    }
    if (!fwd || !close(fwd.sol, cur.sol) || fwd.time - cur.time > 7200) break;
    relays.push({ relay: cur.to, inSig: cur.sig, inTime: cur.time, outSig: fwd.sig, outTime: fwd.time, sol: fwd.sol, lagSec: fwd.time - cur.time });
    cur = fwd;
  }
  return { dest: cur.to, relays, destSig: cur.sig, destTime: cur.time };
}

export async function traceSweep(w, anchor, { limit = 8 } = {}) {
  const h = await history(w, { dir: 'after', sig: anchor.sig, slot: anchor.slot, limit });
  const decoded = h.txs.map(t => decode(t)).filter(Boolean);
  const res = { w, anchorSig: anchor.sig, anchorTime: anchor.t, txsAfter: decoded.length, outs: [], feeClaims: [] };
  const outs = [];
  for (const d of decoded) {
    const gain = d.solDelta[w] || 0;
    if (gain > 0.001 && d.logs.some(l => FEE_LOGS.test(l))) res.feeClaims.push({ sol: gain, time: d.time, sig: d.sig, slot: d.slot });
    outs.push(...outflowsFrom(d, w));
  }
  const big = outs.filter(o => o.sol >= 0.05).sort((a, b) => b.sol - a.sol).slice(0, 3);
  for (const o of big) {
    const down = await downstream(o);
    res.outs.push({ to: o.to, sol: o.sol, time: o.time, sig: o.sig, ...down });
  }
  return res;
}

// The dev wallet: fee claims and outflows over its activity after launch.
export async function traceDev(dev, anchor) {
  return traceSweep(dev, anchor, { limit: 80 });
}
