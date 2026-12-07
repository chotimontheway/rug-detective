// Step 5: group wallets by the ties between them, test each group against strict evidence rules,
// estimate how much of the volume came from the group, and write findings that each carry
// the numbers and the transactions behind them.
//
// Two kinds of ties join wallets into a group:
// - links (links.mjs): signed the same transaction, landed in one Jito bundle, moved tokens for each
//   other, sent tokens to each other, or bought right after the create transaction. Each link is
//   proven or likely on its own and does not depend on who funded whom.
// - funding, counted per source with the rules of the README, using only the wallets that source
//   funded: relay funded (3 or more through pass-through relays), funded within 60 s (5 or more),
//   funded by one ordinary wallet (5 or more), funded with the same amount within 60 s (3 or more),
//   a funder that bought in the same slot as 2 or more wallets it funded, and the round trip (3 or
//   more relay funded wallets that sent their SOL back). A source shared by traced wallets must be
//   checked: a very busy address (an exchange hot wallet) or one whose activity is unknown links
//   nobody, except through the round trip, which holds whatever the source is.
// A group is proven when proven ties alone connect all its members, likely when proven and likely
// ties do, weak when only a shared ordinary funder does (weak ties never attach to a stronger group).
import { holdingsAt, holdingsAtMigration, peakCombinedHolding, mergeSpans, valueOf } from './ledger.mjs';
import { wilson, sum, median, round } from '../util.mjs';
import { fmtN, fmtSol, fmtPct, fmtUsd, fmtSolSum, solSumDigits, dur, stamper } from './format.mjs';

const ROLE_ORDER = ['dev', 'first_slots', 'early', 'dumper', 'cliff_seller', 'top_profit', 'whale', 'linked', 'volume_sample'];
export const LINK_KINDS = ['cosign', 'bundle', 'adjacent', 'delegate', 'token_transfer', 'fee_share', 'common_exit', 'sol_transfer', 'lockstep'];
// a group that is not the dev's decides the verdict only when it mattered to the token: this many of
// its wallets sold in the crash, or it held this share of the supply at launch
export const CRASH_SELLERS_MIN = 3;
export const LAUNCH_SHARE_MIN = 10;
// a wallet sold in the crash when it sold at least this much in one of its falls (the dump seller rule)
export const CRASH_SELL_MIN_SOL = 0.1;
export const CRASH_SELL_MIN_USD = 20;
// the rule in words, beside every count of a group's crash sellers
// (B2: a one-minute fall counts only when its selling was at least 20% of the SOL of the crash's biggest
// fall; B3: a wallet whose tokens another wallet of its group sold in the crash counts too)
export const CLIFF_EVENT_PCT = 20;
export const CRASH_SELLER_RULE = `A wallet counts as a crash seller when it sold ${CRASH_SELL_MIN_SOL} SOL or $${CRASH_SELL_MIN_USD} or more at or after the peak, either in a burst of selling that was not bought back or in a one-minute fall of 30% or more among the 3 steepest of the window that sold at least ${CLIFF_EVENT_PCT}% of the SOL of the crash's biggest fall, or when a wallet of its group sold that much of the tokens it sent there in such a fall.`;
// "Coordinated rug" needs the dev's group to have sold at least this share of the selling in one of the
// crash's falls (a member that sold a few tenths of a SOL into a crash of many sellers did not make it)
export const CRASH_SHARE_MIN = 10;
const LEVEL_RANK = { proven: 3, likely: 2, weak: 1 };
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

class DSU {
  constructor() { this.p = new Map(); }
  find(x) { if (!this.p.has(x)) this.p.set(x, x); let r = x; while (this.p.get(r) !== r) r = this.p.get(r); this.p.set(x, r); return r; }
  union(a, b) { const ra = this.find(a), rb = this.find(b); if (ra !== rb) this.p.set(ra, rb); }
}

// A very busy address (an exchange hot wallet pays out a withdrawal every few seconds, a relayer signs
// for many people): 1,000 or more of its own transactions within 6 hours before the moment that
// matters. activity() (solana.mjs) counts successful transactions; when they are that many, ownShare
// is the share of the latest 100 the address signed, and the rule asks that its own transactions keep
// that pace (n x ownShare transactions in spanSec seconds, at least 1,000 per 6 hours). An address
// most of whose transactions are other wallets' (spam sent to it, bots naming it) is not busy.
// Hardened (E6): only its own transactions that moved value beyond the fee count (valueShare, the share
// of its own latest transactions that did; see movesValue in solana.mjs), so a key that sends
// thousands of empty transactions to look like a service is not busy. busyLoose is the rule before
// that test: a link kept only because of it is likely, never proven.
export const busyLoose = act => !!(act && act.n >= 1000 && act.spanSec != null && act.spanSec < 6 * 3600 &&
  (act.ownShare == null || act.n * act.ownShare * 6 * 3600 >= 1000 * act.spanSec));
export const busyActivity = act => busyLoose(act) && (act.valueShare == null || act.n * (act.ownShare ?? 1) * act.valueShare * 6 * 3600 >= 1000 * act.spanSec);
// An exit address is busy by all its transactions, signed or not: a pool's vault or an exchange's
// deposit address takes SOL from everyone and never signs, so its own share says nothing.
export const busyAll = act => !!(act && act.n >= 1000 && act.spanSec != null && act.spanSec < 6 * 3600);
// An exit address (common_exit): busy by all its transactions, unless it is a wallet (onCurve: an
// address with a key, not a program's vault) and the transactions sent by others than the traced
// wallets and traders of this token do not keep that pace on their own (insideShare: the share of its
// latest 100 transactions that a traced wallet or a trader of this token signed and it did not). An
// operator sweeping a hundred of its wallets into one address in a minute makes it look as busy as an
// exchange; the senders tell them apart.
export const busyExit = act => busyAll(act) && !(act.onCurve === true && act.insideShare != null && act.n * (1 - act.insideShare) * 6 * 3600 < 1000 * act.spanSec);

const isSampleOnly = (roles, w) => { const r = roles.get(w); return !!r && r.size === 1 && r.has('volume_sample'); };

// The wallets that can sit in a group: every traced wallet except the random small-wallet sample, and
// the wallets the investigation adds with the role 'linked' (traders of this token tied by a proven
// link to a traced wallet); a sampled wallet joins when a link ties it or when it funded one of the others.
export function eligibleWallets({ roles, funding, links = [] }) {
  const set = new Set([...roles.keys()].filter(w => !isSampleOnly(roles, w)));
  const linked = new Set(links.flatMap(l => [l.a, l.b]));
  for (const w of roles.keys()) if (isSampleOnly(roles, w) && linked.has(w)) set.add(w);
  for (const w of [...set]) {
    const m = funding.get(w)?.main;
    if (!m) continue;
    for (const a of [m.source, ...m.relays.map(r => r.relay)]) if (isSampleOnly(roles, a)) set.add(a);
  }
  return set;
}

// The funding chain of a wallet, nearest first: its relays, then its source, each with the transfer
// in which that address paid the next hop (the moment its activity is measured at).
export function fundingChain(m) {
  if (!m) return [];
  return [
    ...m.relays.map(r => ({ addr: r.relay, sig: r.outSig, slot: r.outSlot ?? null, t: r.outTime ?? null })),
    { addr: m.source, sig: m.sourceSig || m.sig, slot: m.sourceSlot ?? m.slot ?? null, t: m.sourceTime ?? m.time ?? null },
  ];
}

// Funding addresses that touch two or more eligible wallets (counting the address itself when it is
// one): the only ones that can join wallets, so the only ones whose activity must be checked. Each
// comes with its earliest payment in those chains. Returns Map addr -> { wallets, anchor }.
export function sharedFundingNodes({ eligible, funding }) {
  const touch = new Map();
  for (const w of eligible) {
    for (const n of fundingChain(funding.get(w)?.main)) {
      const e = touch.get(n.addr) || touch.set(n.addr, { ws: new Set(), anchor: null }).get(n.addr);
      e.ws.add(w);
      if (n.sig && (!e.anchor || (n.t ?? Infinity) < (e.anchor.t ?? Infinity) || ((n.t ?? Infinity) === (e.anchor.t ?? Infinity) && n.sig < e.anchor.sig))) e.anchor = { sig: n.sig, slot: n.slot, t: n.t };
    }
  }
  const out = new Map();
  for (const [a, e] of touch) {
    const n = e.ws.size + (eligible.has(a) && !e.ws.has(a) ? 1 : 0);
    if (n >= 2) out.set(a, { wallets: n, anchor: e.anchor });
  }
  return out;
}

// activity maps an address to { n, spanSec } or to null when its lookup failed (headActivity is the
// older name). links: the case's links (only those between eligible wallets or their addresses count).
// feeShareClaims: creator fees paid to addresses the dev named in a fee sharing configuration; they
// count in the take of the dev's group like the dev's own claims. noStar(addr): a funder that never
// makes a likely star by itself (a relayer, a gas sponsor, a labelled bot or service pays many people);
// notOwn(w): a wallet whose sells are not its own (a relayer), never a crash seller.
export function buildGroups({ roles, funding, sweeps = new Map(), L, launchT, activity, headActivity, links = [], devFeeClaims = [], feeShareClaims = [], noStar = () => false, notOwn = () => false }) {
  const act = activity || headActivity || new Map();
  const eligible = eligibleWallets({ roles, funding, links });
  const shared = sharedFundingNodes({ eligible, funding });
  const blocked = a => shared.has(a) && (!act.has(a) || act.get(a) == null || busyActivity(act.get(a)));
  const dev = [...roles.keys()].find(w => roles.get(w).has('dev')) || null;

  // each wallet's effective funding: the chain up to its source, or up to the first address in it
  // that is busy or unknown, or that is itself a traced wallet (which then counts as the source)
  const eff = new Map();
  for (const w of eligible) {
    const m = funding.get(w)?.main;
    if (!m) continue;
    const chain = fundingChain(m);
    let k = chain.findIndex(n => blocked(n.addr) || (eligible.has(n.addr) && n.addr !== w));
    const isBlocked = k >= 0 && blocked(chain[k].addr);
    if (k < 0) k = chain.length - 1;
    eff.set(w, { src: chain[k].addr, via: chain.slice(0, k).map(n => n.addr), relayed: k > 0, blocked: isBlocked, m });
  }
  const bySource = new Map();
  for (const [w, e] of eff) (bySource.get(e.src) || bySource.set(e.src, []).get(e.src)).push(w);

  // SOL a wallet sent back to a set of addresses: the first such outflow in time order (at or after
  // afterT when given), straight there or through relays that are not themselves the funded wallets.
  // An out that sums several transfers to one address counts those at or after afterT (count: how
  // many, when more than one). A sweep starts at the wallet's last sell; the dev's range covers the
  // whole window.
  // Outflows made after the wallet created another token (afterLaunch) are left out: they can be that
  // token's money. A summed out whose transfer list was cut (transfersCut) still counts every transfer:
  // the ones not listed came after the last listed one.
  const returnOf = (w, addrs, members, afterT = null) => {
    const sw = sweeps.get(w);
    if (!sw) return null;
    const ok = x => afterT == null || x.time >= afterT;
    const outs = sw.outs.filter(o => !o.afterLaunch).map(o => {
      const many = !(o.relays || []).length && Array.isArray(o.transfers) && o.transfers.length > 1;
      const parts = many ? o.transfers.filter(ok) : ok(o) ? [{ sig: o.sig, time: o.time, sol: o.sol }] : [];
      const rest = many && o.transfersCut && ok(o.transfers.at(-1)) ? { sol: Math.max(0, (o.totalSol ?? 0) - sum(o.transfers, p => p.sol)), n: Math.max(0, (o.count ?? 0) - o.transfers.length) } : { sol: 0, n: 0 };
      return parts.length ? { o, many, parts, rest } : null;
    }).filter(Boolean).sort((a, b) => a.parts[0].time - b.parts[0].time || cmp(a.parts[0].sig, b.parts[0].sig));
    for (const { o, many, parts, rest } of outs) {
      const hit = addrs.has(o.dest) ? o.dest : o.relays.map(r => r.relay).find(a => addrs.has(a) && !members.has(a));
      const n = parts.length + rest.n;
      if (hit) return { w, sol: sum(parts, p => p.sol) + rest.sol, dest: hit, time: parts[0].time, sig: parts[0].sig, destSig: many ? parts[0].sig : o.destSig, relays: o.relays, ...(n > 1 ? { count: n } : {}) };
    }
    return null;
  };

  // the funding rules, per source
  const stars = [];
  for (const [S, ws] of [...bySource.entries()].sort((a, b) => cmp(a[0], b[0]))) {
    const isBlocked = blocked(S);
    const cand = (isBlocked ? ws.filter(w => eff.get(w).relayed) : ws).slice().sort(cmp);
    const selfIn = eligible.has(S) && !cand.includes(S);
    if (cand.length + (selfIn ? 1 : 0) < 2) continue;
    const memberSet = new Set(cand);
    const addrs = new Set([S, ...cand, ...cand.flatMap(w => eff.get(w).via)]);
    const returned = cand.map(w => returnOf(w, addrs, memberSet)).filter(Boolean);
    const relayFunded = cand.filter(w => eff.get(w).relayed).length;
    const times = cand.map(w => eff.get(w).m.time).sort((a, b) => a - b);
    let burst = 0;
    for (let i = 0, j = 0; i < times.length; i++) { while (times[i] - times[j] > 60) j++; burst = Math.max(burst, i - j + 1); }
    // the same amount (within 0.1%) to 3 or more wallets within 60 s
    let sameAmount = 0;
    const fs = cand.map(w => eff.get(w).m).sort((a, b) => a.time - b.time);
    for (let i = 0; i < fs.length; i++) {
      const n = fs.filter(f => Math.abs(f.time - fs[i].time) <= 60 && Math.abs(f.sol - fs[i].sol) <= 0.001 * fs[i].sol).length;
      sameAmount = Math.max(sameAmount, n);
    }
    // a funder that bought the token itself, and how many wallets it funded bought in its slot
    const own = L.wallets?.get(S);
    const headBuySlot = own?.firstBuy?.slot ?? null;
    const sameSlot = headBuySlot != null ? cand.filter(w => L.wallets.get(w)?.firstBuy?.slot === headBuySlot).length : 0;
    const devIn = !!dev && cand.includes(dev);
    const devBack = devIn && returned.some(r => r.w === dev);
    const a = act.get(S) ?? null;
    let level = null;
    const why = [];
    if (relayFunded >= 3 && returned.length >= 3) { level = 'proven'; why.push(`${relayFunded} wallets were funded by ${S} through pass-through relays and ${returned.length} sent their SOL back to the same addresses`); }
    else if (devIn && devBack && relayFunded >= 2) { level = 'proven'; why.push(`the dev wallet was funded by ${S} and sent its SOL back to it`); }
    else if (isBlocked) level = null;
    else if (relayFunded >= 3) { level = 'likely'; why.push(`${relayFunded} wallets were funded by ${S} through pass-through relays`); }
    else if (burst >= 5) { level = 'likely'; why.push(`${burst} wallets were funded by ${S} within 60 seconds`); }
    else if (sameAmount >= 3) { level = 'likely'; why.push(`${sameAmount} wallets were funded by ${S} with the same amount within 60 seconds`); }
    else if (cand.length >= 5) { level = 'likely'; why.push(`${cand.length} wallets were funded by the same ordinary wallet ${S}`); }
    // a funder that is itself a traced trader of this token needs only one funded wallet in its slot
    else if (own?.firstBuy && sameSlot >= (eligible.has(S) ? 1 : 2)) { level = 'likely'; why.push(`the funder ${S} bought this token itself, in the same slot as ${sameSlot} of the wallets it funded`); }
    // a funder that is itself a traced wallet and a trader of this token: its payment to a wallet before
    // that wallet's first buy is one trader paying another, a likely tie as a sol_transfer link is; not
    // when the funder is bot-like by its own turnover (a trading service's wallet pays many users)
    else if (selfIn && own && !own.botLike && !noStar(S)) { level = 'likely'; why.push(`${cand.length} wallet${cand.length === 1 ? ' was' : 's were'} funded by ${S}, a traced wallet that also traded this token`); }
    else {
      level = 'weak';
      why.push(own?.firstBuy
        ? `the funder ${S} also bought this token (first buy at slot ${own.firstBuy.slot})${sameSlot ? `, in the same slot as ${sameSlot} of the wallets it funded` : ''}; one shared funder is not enough to call them one operator`
        : `only a shared funder ${S}; that alone can be an exchange or a service`);
    }
    if (!level) continue;
    stars.push({ S, level, why, cand, selfIn, blocked: isBlocked, act: a, relayFunded, returned, burst, sameAmount, headBuySlot, sameSlot, devIn });
  }

  // components: proven and likely ties first; weak funding only among wallets left over
  const strong = new DSU(), proven = new DSU(), weak = new DSU();
  const joinStar = (dsu, st) => {
    for (const w of st.cand) { dsu.union(w, st.S); for (const v of eff.get(w).via) dsu.union(w, v); }
  };
  for (const st of stars) {
    if (st.level === 'proven') { joinStar(strong, st); joinStar(proven, st); }
    else if (st.level === 'likely') joinStar(strong, st);
  }
  const goodLinks = links.filter(l => l && l.a && l.b && l.a !== l.b && (l.level === 'proven' || l.level === 'likely'));
  for (const l of goodLinks) { strong.union(l.a, l.b); if (l.level === 'proven') proven.union(l.a, l.b); }
  const comps = new Map();
  for (const w of [...eligible].sort(cmp)) {
    if (!strong.p.has(w)) continue;
    const r = strong.find(w);
    (comps.get(r) || comps.set(r, []).get(r)).push(w);
  }
  const out = [];
  const inStrong = new Set();
  for (const [root, members] of comps) {
    if (members.length < 2) continue;
    members.forEach(w => inStrong.add(w));
    const roots = new Map();
    for (const w of members) { const r = proven.find(w); (roots.get(r) || roots.set(r, []).get(r)).push(w); }
    const cores = [...roots.values()].filter(x => x.length >= 2).sort((a, b) => b.length - a.length || cmp(a[0], b[0]));
    const level = roots.size === 1 ? 'proven' : 'likely';
    const nodes = [...strong.p.keys()].filter(x => strong.find(x) === root);
    out.push({ members, nodes, level, core: level === 'likely' && cores.length ? cores[0] : null });
  }
  for (const st of stars) {
    if (st.level !== 'weak' || inStrong.has(st.S)) continue;
    const cand = st.cand.filter(w => !inStrong.has(w));
    if (cand.length + (st.selfIn ? 1 : 0) < 2) continue;
    joinStar(weak, { ...st, cand });
  }
  const wcomps = new Map();
  for (const w of [...eligible].sort(cmp)) {
    if (inStrong.has(w) || !weak.p.has(w)) continue;
    const r = weak.find(w);
    (wcomps.get(r) || wcomps.set(r, []).get(r)).push(w);
  }
  for (const [root, members] of wcomps) {
    if (members.length < 2) continue;
    out.push({ members, nodes: [...weak.p.keys()].filter(x => weak.find(x) === root), level: 'weak', core: null });
  }

  const groups = out.map(g => describeGroup(g, { roles, eff, stars, goodLinks, act, L, launchT, devFeeClaims, feeShareClaims, returnOf, notOwn }));
  // the group the case is about comes first: the dev's group when it is proven or likely, then other
  // proven or likely groups that mattered to the token (wallets that sold in the crash, or a large
  // share of the supply at launch), then the other proven or likely groups, then weak groups; within
  // each, proven before likely and the larger group first. Among the groups that did not matter, the one
  // with the most wallets that sold in the crash comes first: with no group behind the crash, the case
  // describes the group nearest to it (KNDL: the likely group that held 2 of the burst's sellers, not a
  // proven pair that lost money).
  const tier = g => (g.level === 'weak' ? 0 : g.devIn ? 3 : g.material ? 2 : 1);
  groups.sort((a, b) => tier(b) - tier(a) || (tier(a) === 1 ? (b.crashSellers || 0) - (a.crashSellers || 0) : 0) || LEVEL_RANK[b.level] - LEVEL_RANK[a.level] || b.members.length - a.members.length || cmp(a.head, b.head));
  groups.forEach((g, i) => { g.id = 'G' + (i + 1); });
  return groups;
}

const LINK_WHY = {
  cosign: n => `${n} pair${n === 1 ? '' : 's'} of wallets signed the same transaction`,
  bundle: n => `${n} pair${n === 1 ? '' : 's'} of wallets landed in one Jito bundle`,
  adjacent: n => `${n} buy${n === 1 ? '' : 's'} sat right after the create transaction in its block`,
  delegate: n => `${n} wallet${n === 1 ? '' : 's'} sold or moved tokens out of another group wallet's account as its delegate`,
  // a link is one pair of wallets (a sender and a receiver, or two senders), however many transfers it holds
  token_transfer: n => `${n} pair${n === 1 ? '' : 's'} of wallets of the group tied by plain token transfers`,
  fee_share: n => `the dev named ${n} address${n === 1 ? '' : 'es'} of the group to receive its creator fees`,
  common_exit: n => `${n} pair${n === 1 ? '' : 's'} of wallets of the group sent SOL to the same address`,
  sol_transfer: n => `${n} pair${n === 1 ? '' : 's'} of wallets of the group in which one sent SOL to the other`,
  lockstep: n => `${n} pair${n === 1 ? '' : 's'} of wallets traded in the same slots again and again`,
};

// The wallets of a set that sold in the crash (see describeGroup): one rule for the verdict, the group
// findings and the cliff findings. A wallet counts when it sold CRASH_SELL_MIN_SOL or CRASH_SELL_MIN_USD
// or more in a burst at or after the peak that was not bought back, or in a one-minute fall at or after
// the peak; exclude(w): wallets whose sells are not their own (a relayer that sends other people's).
export const bigSell = x => (x.sol || 0) >= CRASH_SELL_MIN_SOL || (x.usd || 0) >= CRASH_SELL_MIN_USD;
// The counted crash events: bursts at or after the peak that were not bought back, and one-minute falls
// at or after the peak that the cliff floor keeps (crashEvent, see markCrashCliffs in ledger.mjs: a
// minute whose selling was under 20% of the SOL of the biggest crash event came after the crash). Each
// carries its kind, the id of its finding (dump_i, cliff_i), its start and the last second it covers.
export function crashEventList(L) {
  const peakT = L.peak?.t ?? -Infinity;
  return [
    ...(L.bursts || []).map((b, i) => ({ ev: b, kind: 'burst', id: 'dump_' + i, t: b.start, end: b.end ?? b.start }))
      .filter(x => x.ev.afterPeak !== false && x.ev.start >= peakT && !x.ev.boughtBack),
    ...(L.cliffs || []).map((cl, i) => ({ ev: cl, kind: 'cliff', id: 'cliff_' + i, t: cl.t, end: cl.t + 59 }))
      .filter(x => x.ev.afterPeak !== false && x.ev.crashEvent !== false),
  ];
}
const crashEvents = L => crashEventList(L).map(x => x.ev);
export function crashSellersOf(L, set, { exclude = () => false } = {}) {
  const crash = new Set();
  for (const ev of crashEvents(L)) for (const x of ev.sellers) if (set.has(x.w) && !exclude(x.w) && bigSell(x)) crash.add(x.w);
  return crash;
}
// The largest share of the SOL sold in one fall of the crash that the set's wallets sold (percent).
export function crashShareOf(L, set, opts = {}) {
  return crashMaxFallOf(L, set, opts)?.pct ?? 0;
}
// The fall of the crash in which the set's wallets sold the largest share of the SOL: { pct, sol (all
// SOL sold in it), groupSol (the set's), t, kind ('burst' or 'cliff'), id (its finding) }; the first
// such fall when two share the largest. null when the set sold nothing in any counted fall.
export function crashMaxFallOf(L, set, { exclude = () => false } = {}) {
  let best = null;
  for (const x of crashEventList(L)) {
    const tot = sum(x.ev.sellers, s => s.sol || 0);
    if (!(tot > 0)) continue;
    const mine = sum(x.ev.sellers.filter(s => set.has(s.w) && !exclude(s.w)), s => s.sol || 0);
    const pct = mine / tot * 100;
    if (mine > 0 && (!best || pct > best.pct)) best = { pct, sol: tot, groupSol: mine, t: x.t, kind: x.kind, id: x.id };
  }
  return best;
}
// All selling in the counted crash events, each sell row once: a sell row counts when its second lies
// in a counted event (a burst's seconds [start, end], a cliff's minute [t, t + 59]) that lists its
// wallet as a seller, so the SOL agrees with crashSellersOf and crashMaxFallOf (a wallet that is a net
// seller of one event and bought back over a wider one still counts there). A row in two events (a
// burst inside a counted cliff minute) counts once. { spans (the merged seconds of the events),
// sellers: Map(w -> { sol, usd, tok }), sol, events, rows (the counted sell rows) }.
const tallyCache = new WeakMap();
export function crashTally(L) {
  const key = Array.isArray(L.bursts) ? L.bursts : null;
  const hit = key && tallyCache.get(key);
  if (hit && hit.cliffs === L.cliffs && hit.rows === L.rows) return hit.v;
  const evs = crashEventList(L);
  const spans = mergeSpans(evs.map(x => ({ start: x.t, end: x.end })));
  const sets = evs.map(x => ({ start: x.t, end: x.end, ws: new Set((x.ev.sellers || []).map(s => s.w)) }));
  const sellers = new Map(), counted = [];
  for (const r of L.rows || []) {
    if (r.side !== 'sell' || r.arb) continue;
    if (!sets.some(e => r.t >= e.start && r.t <= e.end && e.ws.has(r.w))) continue;
    const e = sellers.get(r.w) || sellers.set(r.w, { sol: 0, usd: 0, tok: 0 }).get(r.w);
    e.sol += r.sol || 0; e.usd += valueOf(r); e.tok += r.tok || 0;
    counted.push(r);
  }
  const v = { spans, sellers, sol: sum([...sellers.values()], s => s.sol), events: evs, rows: counted };
  if (key) tallyCache.set(key, { cliffs: L.cliffs, rows: L.rows, v });
  return v;
}
// Token funnels: a member whose tokens another member of the group sold in a counted crash event
// counts as a crash seller when its share of those sales is worth CRASH_SELL_MIN_SOL or
// CRASH_SELL_MIN_USD or more. The tokens are followed through the group in time order: each member
// holds tokens it bought itself and tokens that came to it by plain transfers (token_transfer links,
// each transfer at its own time); a transfer passes on a pro rata share of everything the sender held,
// and what it sent beyond what it held (tokens that reached it by a road not seen) counts as the
// sender's own. A sale takes a pro rata share of everything the seller held. A crash sale (a sell row
// that crashTally counts) credits every member the sold tokens passed through on their way to the
// seller (in A -> B -> C, both A and B when C sells). Transfers after the sale, and tokens the
// receiver bought or got from elsewhere, take no share. Returns [{ from, to, tokens (the sender's
// tokens sold in the crash by to), sol, usd (their share of the crash sale), sig (the sender's first
// transfer on that road) }], one per sender and receiver.
export function funnelsOf(L, memberSet, crash, links, { exclude = () => false, sources = links } = {}) {
  const tally = crashTally(L);
  const crashRow = new Set(tally.rows);
  const xfers = [], seen = new Set();
  for (const l of [...links, ...sources]) {
    if (l.kind !== 'token_transfer' || l.a === l.b || !(memberSet.has(l.a) || memberSet.has(l.b))) continue;
    const list = Array.isArray(l.transfers) && l.transfers.length ? l.transfers : [{ tok: l.tok, t: l.t, sig: l.sig }];
    for (const x of list) {
      if (!(x.tok > 0)) continue;
      const k = `${l.a}|${l.b}|${x.sig}|${x.t}`;
      if (seen.has(k)) continue;
      seen.add(k);
      xfers.push({ t: x.t ?? -Infinity, a: l.a, b: l.b, tok: x.tok, sig: x.sig ?? l.sig });
    }
  }
  if (!xfers.length) return [];
  // events in time order; in one second, trades come before transfers (a transfer has no slot order)
  const evs = [];
  for (const r of L.rows || []) if (memberSet.has(r.w) && !r.arb && r.tok > 0) evs.push({ t: r.t, o: 0, r });
  for (const x of xfers) evs.push({ t: x.t, o: 1, x });
  evs.sort((p, q) => p.t - q.t || p.o - q.o);
  // holdings: w -> Map(road -> { tok, road: [{ w, sig }] }); a road lists the members the tokens left
  const hold = new Map();
  const H = w => hold.get(w) || hold.set(w, new Map()).get(w);
  const total = h => { let n = 0; for (const c of h.values()) n += c.tok; return n; };
  const add = (h, road, tok) => {
    const k = road.map(x => x.w).join('>');
    const c = h.get(k);
    if (c) c.tok += tok; else h.set(k, { tok, road });
  };
  const take = (w, tok) => {
    const h = H(w), have = total(h);
    if (!(have > 0)) return [];
    const f = Math.min(1, tok / have);
    const out = [];
    for (const [k, c] of h) {
      const part = c.tok * f;
      if (part > 0) out.push({ tok: part, road: c.road });
      c.tok -= part;
      if (c.tok <= 1e-9 * (have || 1)) h.delete(k);
    }
    return out;
  };
  const credit = new Map();
  for (const e of evs) {
    if (e.r) {
      const r = e.r;
      if (r.side === 'buy') { add(H(r.w), [], r.tok); continue; }
      const parts = take(r.w, r.tok);
      if (!crashRow.has(r) || exclude(r.w)) continue;
      for (const p of parts) {
        const sol = (r.sol || 0) * p.tok / r.tok, usd = valueOf(r) * p.tok / r.tok;
        for (const hop of p.road) {
          if (hop.w === r.w || exclude(hop.w) || !memberSet.has(hop.w)) continue;
          const k = `${hop.w}|${r.w}`;
          const c = credit.get(k) || credit.set(k, { from: hop.w, to: r.w, tokens: 0, sol: 0, usd: 0, sig: hop.sig }).get(k);
          c.tokens += p.tok; c.sol += sol; c.usd += usd;
        }
      }
      continue;
    }
    const x = e.x;
    const have = memberSet.has(x.a) ? total(H(x.a)) : 0;
    const parts = memberSet.has(x.a) ? take(x.a, x.tok) : [];
    if (!memberSet.has(x.b)) continue;
    const hop = memberSet.has(x.a) ? [{ w: x.a, sig: x.sig }] : [];
    for (const p of parts) add(H(x.b), [...p.road, ...hop], p.tok);
    const extra = x.tok - Math.min(x.tok, Math.max(0, have));
    if (extra > 0) add(H(x.b), hop, extra);
  }
  const out = [...credit.values()].filter(f => crash.has(f.to) && bigSell(f));
  return out.sort((a, b) => b.sol - a.sol || cmp(a.from, b.from) || cmp(a.to, b.to));
}
// What a set of wallets did before the peak (market.peak.t, the start of the peak minute), from their
// own trades: sellers (any sell before the peak), soldOut (see below), the SOL the soldOut wallets
// spent and received on their trades of this token in the window, the share of the supply all of them
// sold before the peak (gross: tokens bought back and sold again count each time, so it can pass
// 100%), and the latest sell before the peak among the soldOut wallets.
// A wallet is sold out ('own') when its last sell in the window came before the peak and at the peak it
// held under 1% of the most it held before then, counting its trades and the plain transfers between
// the group's wallets (links: token_transfer links, each transfer at its time). A wallet that sold more
// than it ever got that way (a balance below 0: tokens reached it by a road not seen) is not sold out
// on its own. Tokens can also move inside a group without a transfer (one signer buying for several
// wallets, which the trade feed books on the signer), so a wallet whose last sell came before the peak
// also counts as sold out ('group') when the group's wallets together held under 1% of the most they
// held together, and every member below 0 is tied to another member by a cosign or token_transfer link
// (its tokens came from inside the group). A member whose tokens another member sold in the crash
// (funnelFrom, see funnelsOf) is never sold out before the peak. soldOutWallets[].by is 'own' or
// 'group'. transferIn: the tokens that came to the sold out wallets by transfer from members that are
// not sold out, and transferCostSol, what those senders paid for them at their average buy price
// (the net on trades does not subtract it).
export const SOLD_OUT_SHARE = 0.01;
export function prePeakOf(L, members, { links = [], funnelFrom = [] } = {}) {
  const peakT = L.peak?.t;
  if (peakT == null) return null;
  const set = new Set(members);
  const noOut = new Set(funnelFrom);
  const bal = new Map(), top = new Map(), lastPre = new Map(), sold = new Set();
  let tokSold = 0, gBal = 0, gTop = 0;
  const evs = [];
  for (const r of L.rows || []) if (set.has(r.w) && r.t < peakT) evs.push({ t: r.t, o: 0, r });
  const fed = new Set(), seen = new Set(), xin = [];
  for (const l of links) {
    if (!set.has(l.a) || !set.has(l.b) || l.a === l.b) continue;
    if (l.kind === 'cosign' || l.kind === 'token_transfer') { fed.add(l.a); fed.add(l.b); }
    if (l.kind !== 'token_transfer') continue;
    const list = Array.isArray(l.transfers) && l.transfers.length ? l.transfers : [{ tok: l.tok, t: l.t, sig: l.sig }];
    for (const x of list) {
      const k = `${l.a}|${l.b}|${x.sig}|${x.t}`;
      if (!(x.tok > 0) || x.t == null || !(x.t < peakT) || seen.has(k)) continue;
      seen.add(k);
      evs.push({ t: x.t, o: 1, x: { a: l.a, b: l.b, tok: x.tok } });
      xin.push({ a: l.a, b: l.b, tok: x.tok });
    }
  }
  evs.sort((p, q) => p.t - q.t || p.o - q.o);
  const move = (w, d) => {
    const b = (bal.get(w) || 0) + d;
    bal.set(w, b);
    if (b > (top.get(w) || 0)) top.set(w, b);
  };
  for (const e of evs) {
    if (e.x) { move(e.x.a, -e.x.tok); move(e.x.b, e.x.tok); continue; }
    const r = e.r;
    const d = r.side === 'buy' ? r.tok : -r.tok;
    move(r.w, d);
    gBal += d;
    if (gBal > gTop) gTop = gBal;
    if (r.side === 'sell') {
      sold.add(r.w); tokSold += r.tok;
      const p = lastPre.get(r.w);
      if (!p || r.t > p.t || (r.t === p.t && (r.slot ?? 0) >= (p.slot ?? 0))) lastPre.set(r.w, { t: r.t, sig: r.sig, slot: r.slot });
    }
  }
  const under = (b, hi) => b < SOLD_OUT_SHARE * hi || b <= 0;
  // below 0 by more than rounding: the wallet sold tokens that reached it by a road not seen
  const negative = w => (bal.get(w) || 0) < -SOLD_OUT_SHARE * Math.max(top.get(w) || 0, L.wallets?.get(w)?.tokOut || 0);
  const groupOut = members.length > 1 && under(gBal, gTop) && members.every(w => !negative(w) || fed.has(w));
  const by = new Map();
  const soldOut = members.filter(w => {
    const ws = L.wallets?.get(w);
    const last = ws?.lastSell;
    if (noOut.has(w) || !sold.has(w) || !last || !(last.t < peakT)) return false;
    if (!negative(w) && under(bal.get(w) || 0, top.get(w) || 0)) { by.set(w, 'own'); return true; }
    if (groupOut) { by.set(w, 'group'); return true; }
    return false;
  });
  const S = soldOut.map(w => L.wallets.get(w)).filter(Boolean);
  const solIn = sum(S, s => s.solIn || 0), solOut = sum(S, s => s.solOut || 0);
  const lasts = soldOut.map(w => lastPre.get(w)).filter(Boolean).sort((a, b) => b.t - a.t || (b.slot ?? 0) - (a.slot ?? 0));
  const outSet = new Set(soldOut);
  let transferIn = 0, transferCostSol = 0;
  for (const x of xin) {
    if (!outSet.has(x.b) || outSet.has(x.a)) continue;
    transferIn += x.tok;
    const ws = L.wallets?.get(x.a);
    if (ws?.tokIn > 0) transferCostSol += x.tok * (ws.solIn || 0) / ws.tokIn;
  }
  return {
    members: members.length, sellers: sold.size, soldOut: soldOut.length,
    solIn: round(solIn, 4), solOut: round(solOut, 4), netSol: round(solOut - solIn, 4),
    tokPct: round(tokSold / (L.supply || 1e9) * 100, 2),
    lastSellT: lasts[0]?.t ?? null, lastSellSig: lasts[0]?.sig ?? null,
    soldOutWallets: soldOut.map(w => ({ w, t: lastPre.get(w)?.t ?? null, sig: lastPre.get(w)?.sig ?? null, by: by.get(w) })),
    ...(transferIn > 0 ? { transferIn: round(transferIn, 0), transferCostSol: round(transferCostSol, 4) } : {}),
  };
}

function describeGroup(g, { roles, eff, stars, goodLinks, act, L, launchT, devFeeClaims, feeShareClaims = [], returnOf, notOwn = () => false }) {
  const nodeSet = new Set(g.nodes);
  const members = g.members.slice().sort((a, b) => ROLE_ORDER.findIndex(r => roles.get(a)?.has(r)) - ROLE_ORDER.findIndex(r => roles.get(b)?.has(r)) || cmp(a, b));
  const memberSet = new Set(members);
  const groupStars = stars.filter(st => nodeSet.has(st.S) && st.cand.some(w => memberSet.has(w)) && (g.level === 'weak' ? st.level === 'weak' : st.level !== 'weak'));
  const glinks = goodLinks.filter(l => nodeSet.has(l.a) && nodeSet.has(l.b));
  const sameMomentOnly = !groupStars.length && glinks.length > 0 && glinks.every(l => l.sameMoment === true);
  const linkCount = Object.fromEntries(LINK_KINDS.map(k => [k, glinks.filter(l => l.kind === k).length]));
  for (const l of glinks) if (!(l.kind in linkCount)) linkCount[l.kind] = (linkCount[l.kind] || 0) + 1;
  // the links with both ends among the members ("links between them"); the others tie a member to an
  // address of the group that is not a member (a receiver or a funder that was not traced)
  const memberLinkCount = {};
  for (const l of glinks) if (memberSet.has(l.a) && memberSet.has(l.b)) memberLinkCount[l.kind] = (memberLinkCount[l.kind] || 0) + 1;

  // the head: the source that funded the most members, else the dev, else the most linked member
  const topStar = groupStars.slice().sort((a, b) => b.cand.length - a.cand.length || LEVEL_RANK[b.level] - LEVEL_RANK[a.level] || cmp(a.S, b.S))[0] || null;
  const devIn = members.some(w => roles.get(w)?.has('dev'));
  let head, headKind;
  if (topStar) { head = topStar.S; headKind = 'funder'; }
  else if (devIn) { head = members.find(w => roles.get(w).has('dev')); headKind = 'link'; }
  else {
    const deg = new Map();
    for (const l of glinks) for (const x of [l.a, l.b]) if (memberSet.has(x)) deg.set(x, (deg.get(x) || 0) + 1);
    head = members.slice().sort((a, b) => (deg.get(b) || 0) - (deg.get(a) || 0) || cmp(a, b))[0];
    headKind = 'link';
  }
  let headRef = null;
  if (topStar) {
    const ms = topStar.cand.map(w => eff.get(w).m).filter(Boolean);
    const refM = ms.slice().sort((a, b) => (a.sourceTime ?? a.time) - (b.sourceTime ?? b.time) || cmp(a.sig, b.sig))[0];
    if (refM) headRef = { sig: refM.sourceSig || refM.sig, slot: refM.sourceSlot || refM.slot, t: refM.sourceTime ?? refM.time };
  }
  const headActivity = headKind === 'funder' ? (act.get(head) ?? null) : null;
  const headBusy = headKind === 'funder' ? (act.get(head) != null ? busyActivity(act.get(head)) : null) : null;

  // funding statistics over the members that a source of this group funded
  const fundedSet = new Set(groupStars.flatMap(st => st.cand).filter(w => memberSet.has(w)));
  const funded = [...fundedSet].sort(cmp);
  const fm = w => eff.get(w).m;
  const fundTimes = funded.map(w => fm(w).time).sort((a, b) => a - b);
  const relayFunded = funded.filter(w => eff.get(w).relayed).length;
  const burst = Math.max(0, ...groupStars.map(st => st.burst));

  // why this level
  const why = [];
  // a count that includes pairs with untraced addresses of the group says so, so it never disagrees with
  // the link list and the memo, which count only pairs of traced members
  const outside = k => {
    const n = linkCount[k], m = memberLinkCount[k] || 0;
    if (m >= n) return '';
    return m ? ` (${fmtN(m)} of them between traced wallets of the group, the rest with addresses of the group that were not traced)` : ' (all with addresses of the group that were not traced)';
  };
  const linkWhy = LINK_KINDS.filter(k => linkCount[k]).map(k => LINK_WHY[k](linkCount[k]) + outside(k) + (glinks.some(l => l.kind === k && l.level === 'likely') && !glinks.some(l => l.kind === k && l.level === 'proven') ? ' (likely)' : ''));
  if (g.level === 'weak') why.push(...groupStars.flatMap(st => st.why));
  else {
    why.push(...groupStars.filter(st => st.level === 'proven').flatMap(st => st.why));
    why.push(...linkWhy);
    why.push(...groupStars.filter(st => st.level === 'likely').flatMap(st => st.why.map(x => `${x} (likely)`)));
    if (g.level === 'likely' && g.core) why.push(`the tie between ${g.core.length} of them is proven; the others are tied to them by likely evidence only`);
  }

  // SOL sent back to the wallets that funded it: a member's own funding source or relays, or a source
  // of this group, after its last sell (a wallet that never sold: any time in the window). A payment to
  // another member that did not fund it is a sol_transfer link, not a return.
  const returned = [];
  const groupSources = groupStars.map(st => st.S);
  for (const w of members) {
    const m = eff.get(w)?.m;
    const addrs = new Set([...groupSources, ...(m ? [m.source, ...m.relays.map(r => r.relay)] : [])]);
    addrs.delete(w);
    if (!addrs.size) continue;
    const last = L.wallets?.get(w)?.lastSell?.t ?? null;
    const r = returnOf(w, addrs, memberSet, last);
    if (r) returned.push({ ...r, afterSell: last != null });
  }

  // trading results of the group, from CoinGecko trades
  const S = members.map(w => L.wallets.get(w)).filter(Boolean);
  const supply = L.supply;
  const peakEarly = L.earlyEnd != null ? peakCombinedHolding(L.rows, memberSet, L.earlyEnd, { migrationT: L.migrationT, curvePool: L.curvePool }) : { tok: 0, t: null };
  // what the group held when the token left the curve: the members' trades summed over the group, so
  // tokens one member passed to another (which CoinGecko does not list) cancel out; a member that sold
  // tokens it got from another member is negative on its own, and is not cut to zero (that would count
  // the tokens twice). The sum is never below zero. When it is zero but a member's own trades still
  // held some (another member's minus can be tokens it got from outside the group), what the group
  // held is not known (heldAtMigrationUnclear). Not measured when the curve trades are missing
  // (L.curveMissing: CoinGecko lists no curve pool and the curve phase lasted).
  let heldAtMigration = null, heldUnclear = false;
  if (L.migrationT && L.earlyEnd != null && !L.curveMissing) {
    const H = holdingsAtMigration(L.rows, L.migrationT, L.curvePool);
    heldAtMigration = Math.max(0, sum(members, w => H.get(w) || 0));
    const pos = sum(members, w => Math.max(0, H.get(w) || 0));
    heldUnclear = heldAtMigration < 5e-5 * L.supply && pos >= 5e-5 * L.supply;
    // not known is no measured 0%
    if (heldUnclear) heldAtMigration = null;
  }
  const burstSells = L.bursts.map(b => {
    const s = b.sellers.filter(x => memberSet.has(x.w));
    return { start: b.start, wallets: s.length, of: b.sellers.length, tok: sum(s, x => x.tok), sol: sum(s, x => x.sol) };
  });
  const cliffSells = (L.cliffs || []).map(cl => {
    const s = cl.sellers.filter(x => memberSet.has(x.w));
    return { t: cl.t, wallets: s.length, of: cl.sellers.length, tok: sum(s, x => x.tok), sol: sum(s, x => x.sol) };
  });
  // the wallets of the group that sold in the crash: in a burst at or after the peak that was not
  // bought back, or in a one-minute fall at or after the peak (every net seller of that minute, as the
  // cliff findings count them)
  const crash = crashSellersOf(L, memberSet, { exclude: notOwn });
  // members whose tokens a member sold in the crash (funnels) count as crash sellers too; a member that
  // sold in the crash itself is counted already and is not listed as a funnel
  const funnel = funnelsOf(L, memberSet, crash, glinks, { exclude: notOwn, sources: goodLinks }).filter(f => !crash.has(f.from));
  for (const f of funnel) crash.add(f.from);
  const maxFall = crashMaxFallOf(L, memberSet, { exclude: notOwn });
  const crashShare = maxFall?.pct ?? 0;
  const tally = crashTally(L);
  const crashSol = sum(members.filter(w => !notOwn(w)), w => tally.sellers.get(w)?.sol || 0);
  // a member whose tokens were sold in the crash is no pre-peak exit; the other members' net on their
  // trades is kept for the finding (the group's whole net)
  const prePeak = prePeakOf(L, members, { links: glinks, funnelFrom: funnel.map(f => f.from) });
  if (prePeak && prePeak.soldOut > 0 && prePeak.soldOut < members.length) {
    const outSet = new Set(prePeak.soldOutWallets.map(x => x.w));
    const rest = members.filter(w => !outSet.has(w)).map(w => L.wallets?.get(w)).filter(Boolean);
    prePeak.restNetSol = round(sum(rest, s => (s.solOut || 0) - (s.solIn || 0)), 4);
  }
  const peakEarlyPct = peakEarly.tok / supply * 100;
  const material = devIn || crash.size >= CRASH_SELLERS_MIN || peakEarlyPct >= LAUNCH_SHARE_MIN;
  const devFeeSol = devIn ? sum(devFeeClaims, c => c.sol) : 0, shareFeeSol = devIn ? sum(feeShareClaims, c => c.sol) : 0;
  const feeSol = devFeeSol + shareFeeSol;
  const solIn = sum(S, s => s.solIn), solOut = sum(S, s => s.solOut);
  const roleCount = {};
  for (const r of ROLE_ORDER.filter(r => r !== 'volume_sample')) roleCount[r] = members.filter(w => roles.get(w)?.has(r)).length;
  return {
    head, headKind, headRef, headActivity, headBusy, level: g.level, why,
    members, material, crashSellers: crash.size, crashSharePct: crashShare,
    // every tie of the group is a bundle that a busy or unknown tipper or a launch sniper may have put
    // together around other people's transactions, and no funding source joins it: it shows only that
    // its transactions were sent at the same moment
    ...(sameMomentOnly ? { sameMomentOnly: true } : {}),
    crashSol: round(crashSol, 4),
    crashShareAllPct: tally.sol > 0 ? round(crashSol / tally.sol * 100, 2) : null,
    crashMaxFall: maxFall ? { pct: round(maxFall.pct, 2), sol: round(maxFall.sol, 4), groupSol: round(maxFall.groupSol, 4), t: maxFall.t, kind: maxFall.kind, id: maxFall.id } : null,
    funnel: funnel.map(f => ({ from: f.from, to: f.to, tokens: round(f.tokens, 0), sol: round(f.sol, 4), sig: f.sig })),
    ...(prePeak ? { prePeak } : {}),
    addresses: g.nodes.slice().sort(cmp),
    roleCount, devIn,
    links: linkCount, memberLinks: memberLinkCount,
    core: g.core ? g.core.slice().sort(cmp) : null,
    sources: groupStars.map(st => ({ addr: st.S, level: st.level, wallets: st.cand.filter(w => memberSet.has(w)).length, relayFunded: st.relayFunded, returned: st.returned.length, burst: st.burst, sameAmount: st.sameAmount, busy: st.blocked ? (act.get(st.S) == null ? null : true) : false, buySlot: st.headBuySlot, boughtSameSlot: st.headBuySlot != null ? st.sameSlot : null })),
    relayFunded, burst,
    fundedWallets: funded.length,
    fundedBeforeLaunch: launchT != null && funded.length ? funded.filter(w => fm(w).time < launchT).length : null,
    firstFunding: fundTimes[0] ?? null, lastFunding: fundTimes.at(-1) ?? null,
    medianLagToBuy: funded.length ? median(funded.map(w => fm(w).lagToBuy)) : null,
    fundedSol: sum(funded, w => fm(w).sol),
    returned, returnedSol: sum(returned, r => r.sol),
    trading: {
      solIn, solOut, netSol: solOut - solIn,
      peakEarlyPct, peakEarlyT: peakEarly.t,
      heldAtMigrationPct: heldAtMigration != null ? heldAtMigration / supply * 100 : null,
      ...(heldUnclear ? { heldAtMigrationUnclear: true } : {}),
      burstSells, cliffSells,
    },
    feeSol, devFeeSol, shareFeeSol,
    totalTakeSol: solOut - solIn + feeSol,
  };
}

// Share of the random small-wallet sample whose funding leads into a proven or likely group. Only
// sampled wallets whose funder was found count (a wallet with no funding found cannot be tested), and
// with no proven or likely group there is nothing to test against: the estimate is not testable.
export const SHARED_FUNDER_MIN = 5;
export const SHARED_FUNDER_SHARE = 0.3;
export function volumeEstimate({ volume, funding, groups, L, labels = {}, funderOk = () => true }) {
  const strong = groups.filter(g => g.level !== 'weak');
  const testable = strong.length > 0;
  const addrToGroup = new Map();
  for (const g of strong) for (const a of g.addresses) addrToGroup.set(a, g.id);
  const found = volume.sample.filter(w => funding.get(w)?.main);
  const linked = [];
  if (testable) for (const w of found) {
    const m = funding.get(w).main;
    const hit = [m.source, ...m.relays.map(r => r.relay)].map(a => addrToGroup.get(a)).find(Boolean);
    if (hit) linked.push({ w, group: hit, sig: m.sig, source: m.source, relays: m.relays.length });
  }
  // The estimate is a lower bound: the share is taken over the whole sample S, so a sampled wallet whose
  // funder was not found counts as not funded by a group (as for the shared funder below). With none of
  // the found wallets linked there is no bound to give: the range is then over the wallets whose funder
  // was found, which is what the sample cannot rule out if the others are like them.
  const N = volume.population.length, n = found.length, k = linked.length, S = volume.sample.length;
  const measured = testable && n > 0;
  const base = k > 0 ? S : n;
  const [lo, hi] = measured ? wilson(k, base) : [null, null];
  const inWin = L.rows.filter(r => r.t >= volume.activeStart && r.t < volume.activeEnd);
  const pop = new Set(volume.population);
  const totalUsd = sum(inWin, r => r.usd), popUsd = sum(inWin.filter(r => pop.has(r.w)), r => r.usd);
  // The source that funded the most sampled wallets, named on its own when it funded at least
  // SHARED_FUNDER_MIN of them and SHARED_FUNDER_SHARE of those whose funding was found, is in no proven
  // or likely group and carries no label (an exchange or a service funds many unrelated wallets). Its
  // share is taken over the whole sample (a sampled wallet whose funder was not found counts as not
  // funded by it), so the estimate of how many small wallets it paid is a lower bound. It never joins
  // them to a group. funderOk(addr): false for an address that may not be named so (the caller checks
  // its activity: a very busy address, or one whose activity is unknown, can be an exchange).
  const bySrc = new Map();
  for (const w of found) { const m = funding.get(w).main; const e = bySrc.get(m.source) || bySrc.set(m.source, { addr: m.source, wallets: [] }).get(m.source); e.wallets.push({ w, sig: m.sig }); }
  const top = [...bySrc.values()].sort((a, b) => b.wallets.length - a.wallets.length || (a.addr < b.addr ? -1 : 1))[0];
  let sharedFunder = null;
  if (top && top.wallets.length >= SHARED_FUNDER_MIN && top.wallets.length / n >= SHARED_FUNDER_SHARE && !addrToGroup.has(top.addr) && !labels?.[top.addr] && funderOk(top.addr)) {
    const S = volume.sample.length;
    const [slo, shi] = wilson(top.wallets.length, S);
    const first = top.wallets.map(x => funding.get(x.w).main).sort((a, b) => a.time - b.time || cmp(a.sig, b.sig))[0];
    sharedFunder = { addr: top.addr, wallets: top.wallets.length, of: S, found: n, estimate: Math.round(N * top.wallets.length / S), ciLow: Math.round(N * slo), ciHigh: Math.round(N * shi), examples: top.wallets.slice(0, 3), anchor: { sig: first.sig, slot: first.slot ?? null } };
  }
  return {
    activeStart: volume.activeStart, activeEnd: volume.activeEnd,
    population: N,
    sampleSize: S, fundingFound: n,
    // the sample the estimate is taken over (a sampled wallet whose funder was not found counts as not
    // funded by a group), and the wallets its range is taken over (rangeBase: S, or n when none is linked)
    sampled: S, rangeBase: measured ? base : null,
    testable,
    linked: testable ? k : null,
    sharePct: measured ? k / base * 100 : null,
    estimate: measured ? Math.round(N * k / base) : null,
    ciLow: measured ? Math.round(N * lo) : null, ciHigh: measured ? Math.round(N * hi) : null,
    smallWalletVolumePct: totalUsd ? popUsd / totalUsd * 100 : null,
    windowVolumeUsd: totalUsd,
    linkedWallets: linked,
    sharedFunder,
  };
}

// What is missing to decide: each reason makes a case without a proven or likely group inconclusive.
export const TRACE_FAIL_SHARE = 0.2;
// Besides the creator and the funding traces, the checks that find links count: a possible link whose
// wallet could not be checked, a launch placement that could not be checked for a sniper, a link check
// that could not run or lost more than TRACE_FAIL_SHARE of its reads, and the traces of money sent out.
export function missingEvidence(c) {
  const out = [];
  if (!c.dev) out.push('the token\'s creator could not be identified');
  const dq = c.dataQuality || {};
  const tf = dq.traceFailures;
  if (tf) {
    const bad = (tf.funding || 0) + (tf.skippedFunding || 0);
    if (tf.selected && bad > TRACE_FAIL_SHARE * tf.selected) out.push(`${bad} of ${tf.selected} wallet traces failed or were skipped`);
    if (tf.candidateHeads && tf.unknownHeads >= tf.candidateHeads) out.push(tf.candidateHeads === 1 ? 'the activity of the only shared funder could not be checked' : `the activity of all ${tf.candidateHeads} shared funders could not be checked`);
    const badSweep = (tf.sweep || 0) + (tf.skippedSweep || 0);
    if (tf.sweepTargets && badSweep > TRACE_FAIL_SHARE * tf.sweepTargets) out.push(`${badSweep} of ${tf.sweepTargets} traces of money sent out failed or were skipped`);
  }
  out.push(...linkStageGaps(dq, { strict: true }));
  return out;
}

// What the link checks could not do, in words. strict: only what makes a "no group" answer unsafe
// (any link left out as unknown, a check that did not run, more than TRACE_FAIL_SHARE of a check's
// reads failed); otherwise every failure, for the trace_gaps finding.
function linkStageGaps(dq, { strict = false } = {}) {
  const out = [];
  const lc = dq.linkChecks, ld = dq.linksDropped || {};
  const over = (failed, read) => (strict ? read > 0 && failed > TRACE_FAIL_SHARE * read : failed > 0);
  if (lc?.skipped) out.push('the checks for links between wallets were skipped because the RPC budget ran out');
  if (lc?.activity?.skipped) out.push(`the activity checks behind ${plural(lc.activity.skipped, 'possible link')} were skipped because the RPC budget ran out`);
  if (ld.unknown) out.push(`${plural(ld.unknown, 'possible link')} could not be used because the activity of a wallet behind ${ld.unknown === 1 ? 'it' : 'them'} could not be checked`);
  if (ld.unchecked) out.push(`${plural(ld.unchecked, 'launch placement')} (create bundle or right after the create) could not be checked for a launch sniper`);
  if (ld.sponsorUnchecked) out.push(`${plural(ld.sponsorUnchecked, 'pair')} of wallets that signed together could not be used because the fee payer of their transactions could not be checked for gas sponsoring`);
  if (lc?.oversell) {
    if (lc.oversell.ran === false) out.push('the delegate and token transfer checks could not run');
    else if (over(lc.oversell.failed || 0, lc.oversell.read || 0)) out.push(`${fmtN(lc.oversell.failed)} of ${fmtN(lc.oversell.read)} reads for the delegate and token transfer checks failed`);
  }
  if (lc?.delegates) {
    if (lc.delegates.ran === false) out.push('the delegate approvals found could not be confirmed');
    else if (over(lc.delegates.failed || 0, lc.delegates.read || 0)) out.push(`${fmtN(lc.delegates.failed)} of ${fmtN(lc.delegates.read)} reads to confirm delegate sells failed`);
  }
  if (lc?.sellPays && over(lc.sellPays.failed || 0, lc.sellPays.read || 0)) out.push(`${fmtN(lc.sellPays.failed)} of ${fmtN(lc.sellPays.read)} reads of sells that may have paid the next buyer failed`);
  if (lc?.bundles) {
    if (lc.bundles.create === 'failed') out.push('Jito\'s record of the create transaction could not be read');
    else if (over(lc.bundles.failed || 0, lc.bundles.lookups || 0)) out.push(`${fmtN(lc.bundles.failed)} Jito lookups and bundle reads failed (${plural(lc.bundles.lookups, 'lookup')})`);
  }
  return out;
}

const plural = (n, one, many = one + 's') => `${fmtN(n)} ${n === 1 ? one : many}`;
const sentence = s => s.charAt(0).toUpperCase() + s.slice(1);
const listing = xs => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
// A group's token funnels in words, one clause per receiver: "the tokens of 3 wallets were sold in the
// crash by <receiver>" (the receiver's own and those of the members that sent it tokens).
function funnelClauses(g) {
  const by = new Map();
  for (const f of g?.funnel || []) (by.get(f.to) || by.set(f.to, new Set()).get(f.to)).add(f.from);
  return [...by.entries()].map(([to, from]) => `the tokens of ${fmtN(from.size)} ${from.size === 1 ? 'wallet were' : 'wallets were'} sold in the crash by ${to}`);
}
const funnelText = g => { const xs = funnelClauses(g); return xs.length ? ` ${sentence(xs.join('; '))}.` : ''; };

// how each kind of link is named in a finding
const LINK_TEXT = {
  cosign: { title: n => n === 1 ? 'Two wallets signed the same transaction' : `${fmtN(n)} pairs of wallets signed the same transaction`, count: n => plural(n, 'pair of wallets that signed one transaction together', 'pairs of wallets that signed one transaction together'), label: 'signed together' },
  bundle: { title: () => 'Transactions in one Jito bundle', count: n => plural(n, 'pair of wallets in one Jito bundle', 'pairs of wallets in one Jito bundle'), label: 'same bundle' },
  adjacent: { title: () => 'Buys placed right after the create transaction', count: n => plural(n, 'buy placed right after the create transaction', 'buys placed right after the create transaction'), label: 'placed after the create' },
  delegate: { title: () => 'Tokens sold or moved by a delegate', count: n => plural(n, 'wallet that sold or moved tokens for another as its delegate', 'wallets that sold or moved tokens for another as its delegate'), label: 'delegate move' },
  // token_transfer, common_exit and sol_transfer links are pairs of wallets: one link can hold several
  // transfers (its note says how many), and one wallet can be in several pairs
  token_transfer: { title: n => n === 1 ? 'Tokens handed from one wallet to another' : 'Tokens handed between wallets', count: n => plural(n, 'pair of wallets tied by a plain token transfer', 'pairs of wallets tied by plain token transfers'), label: 'token transfer' },
  fee_share: { title: () => 'Creator fees shared with another address', count: n => plural(n, 'address the dev named to receive its creator fees', 'addresses the dev named to receive its creator fees'), label: 'fee share' },
  common_exit: { title: () => 'SOL sent to the same address', count: n => plural(n, 'pair of traced wallets that sent SOL to the same address', 'pairs of traced wallets that sent SOL to the same address'), label: 'same exit' },
  sol_transfer: { title: n => n === 1 ? 'SOL sent to another trader' : 'SOL sent to other traders', count: n => plural(n, 'pair of wallets in which one sent SOL to the other, a trader of this token', 'pairs of wallets in which one sent SOL to the other, a trader of this token'), label: 'SOL sent' },
  lockstep: { title: () => 'Wallets that traded in the same slots', count: n => plural(n, 'pair of wallets that traded in the same slots again and again', 'pairs of wallets that traded in the same slots again and again'), label: 'traded in step' },
};
const linkText = k => LINK_TEXT[k] || { title: () => `Wallets tied by ${k.replace(/_/g, ' ')}`, count: n => plural(n, `${k.replace(/_/g, ' ')} link`), label: k.replace(/_/g, ' ') };
const busyText = a => `${fmtN(a.n)} transactions in ${dur(a.spanSec)}${a.ownShare != null ? `, ${fmtPct(a.ownShare * 100)} of them signed by it` : ''}`;

// The cliffs of the case as they are stored: each one-minute fall (from minuteCliffs) with its five
// biggest sellers (whether each was traced, what its funding trace found, its group and its label),
// how many of the minute's sellers belong to each proven or likely group, what ties them, and a
// summary in plain words. funding: Map w -> funding trace; traced: the traced wallets; links: the
// case's links; labels: { addr: { name, kind } } (a label never changes a level). relayers: wallets that
// send trades for other wallets (CoinGecko books those trades to them); their sells in the minute are
// listed apart (relayed: [{ w, sol, tok, trades }]), never as one of the biggest sellers.
// How many of the n biggest sellers were traced, and for how many of the k traced their funding was
// found, in words: "all 5 were traced", "both were traced", "none of the 4 was traced"; "and funding
// was found for 2 of them", "but no funding was found for any of them".
const tracedText = (k, n) => (k === n ? `${n === 1 ? 'it was' : n === 2 ? 'both were' : `all ${n} were`} traced`
  : k === 0 ? `${n === 1 ? 'it was not' : `none of the ${n} was`} traced` : `${k} of the ${n} ${k === 1 ? 'was' : 'were'} traced`);
const fundingText = (f, k) => (f === 0 ? `but no funding was found for ${k === 1 ? 'it' : k === 2 ? 'either' : 'any of them'}`
  : `and funding was found for ${f === k ? (k === 1 ? 'it' : k === 2 ? 'both' : 'all of them') : `${f} of them`}`);
export function describeCliffs({ cliffs = [], groups = [], funding = new Map(), traced = new Set(), labels = {}, links = [], relayers = new Set() }) {
  const groupOf = new Map(), strongAddr = new Map();
  for (const g of groups) for (const w of g.members) if (!groupOf.has(w)) groupOf.set(w, g);
  for (const g of groups) if (g.level !== 'weak') for (const a of g.addresses || g.members) if (!strongAddr.has(a)) strongAddr.set(a, g);
  const strongOf = w => { const g = groupOf.get(w); return g && g.level !== 'weak' ? g : null; };
  // what the seller's own funding trace found: 'linked' only when its funding source or a relay is an
  // address of a proven or likely group (group membership by other ties is in `group`)
  const fundingOf = w => {
    if (!traced.has(w) || !funding.has(w)) return 'not traced';
    const m = funding.get(w)?.main;
    if (!m) return 'no funding found';
    return [m.source, ...(m.relays || []).map(r => r.relay)].some(a => a !== w && strongAddr.has(a)) ? 'linked' : 'not linked';
  };
  return cliffs.map(cl => {
    const relayed = cl.sellers.filter(s => relayers.has(s.w)).map(s => ({ w: s.w, sol: round(s.sol, 4), tok: round(s.tok, 0), trades: s.sigs.length }));
    const top = cl.sellers.filter(s => !relayers.has(s.w)).slice(0, 5).map(s => ({
      w: s.w, sol: round(s.sol, 4), tok: round(s.tok, 0), usd: round(s.usd, 2), sigs: s.sigs.slice(0, 3),
      traced: traced.has(s.w), group: groupOf.get(s.w)?.id || null,
      label: labels[s.w] ? { name: labels[s.w].name, kind: labels[s.w].kind } : null,
      funding: fundingOf(s.w),
    }));
    const inGroup = new Map();
    for (const s of cl.sellers) {
      const g = strongOf(s.w);
      if (!g || relayers.has(s.w)) continue;
      const e = inGroup.get(g.id) || inGroup.set(g.id, { g, n: 0, sol: 0, big: 0 }).get(g.id);
      e.n++; e.sol += s.sol; if (bigSell(s)) e.big++;
    }
    const tieGroup = [...inGroup.values()].filter(x => x.n >= 2).sort((a, b) => LEVEL_RANK[b.g.level] - LEVEL_RANK[a.g.level] || b.n - a.n || cmp(a.g.id, b.g.id))[0] || null;
    const sellerSet = new Set(cl.sellers.map(s => s.w));
    const tieLinks = links.filter(l => sellerSet.has(l.a) && sellerSet.has(l.b) && (l.level === 'proven' || l.level === 'likely'));
    // a minute after the crash (under the cliff floor) is a measurement, not evidence
    const level = cl.crashEvent === false ? 'info' : tieGroup ? tieGroup.g.level : tieLinks.length ? (tieLinks.some(l => l.level === 'proven') ? 'proven' : 'likely') : 'info';
    // the summary: which groups the biggest sellers belong to, and what the traces found for them
    const topGroups = new Map();
    for (const s of top) { const g = strongOf(s.w); if (g) topGroups.set(g.id, (topGroups.get(g.id) || 0) + 1); }
    const n = top.length;
    // "2 of the 5 biggest sellers belong to group G3 (likely) and 1 to group G7 (likely)"; all of them in
    // one group: "All 5 biggest sellers belong to group G1 (likely)", "The biggest seller belongs to ..."
    const lead = topGroups.size
      ? sentence(listing([...topGroups.entries()].sort((a, b) => b[1] - a[1] || cmp(a[0], b[0])).map(([id, k], i) => `${i ? `${k} ` : k === n ? (n === 1 ? 'the biggest seller belongs ' : n === 2 ? 'both biggest sellers belong ' : `all ${n} biggest sellers belong `) : `${k} of the ${n} biggest sellers ${k === 1 ? 'belongs' : 'belong'} `}to group ${id} (${groups.find(g => g.id === id).level})`)))
      : n === 1 ? 'The biggest seller belongs to no proven or likely group' : `None of the ${n} biggest sellers belongs to a proven or likely group`;
    const tr = top.filter(s => s.traced), found = tr.filter(s => s.funding !== 'no funding found' && s.funding !== 'not traced');
    const trace = !n ? '' : `${tracedText(tr.length, n)}${tr.length ? `, ${fundingText(found.length, tr.length)}` : ''}`;
    return {
      t: cl.t, fromT: cl.fromT, fromMcap: round(cl.fromMcap, 0), toMcap: round(cl.toMcap, 0), fallPct: round(cl.fallPct, 2), afterPeak: cl.afterPeak,
      ...(cl.crashEvent != null ? { crashEvent: cl.crashEvent } : {}),
      ...(cl.crashEvent === false && cl.biggestEventSol != null ? { biggestEventSol: round(cl.biggestEventSol, 4) } : {}),
      sellers: top,
      sellersTotal: cl.sellersTotal, trades: cl.trades, sol: round(cl.sol, 4), tok: round(cl.tok, 0), usd: round(cl.usd, 2),
      buyers: cl.buyers, buySol: round(cl.buySol, 4), roundTrips: cl.roundTrips,
      busiestSecond: cl.busiestSecond ? { t: cl.busiestSecond.t, usd: round(cl.busiestSecond.usd, 2), sellers: cl.busiestSecond.sellers } : null,
      usualUsd: round(cl.usualUsd, 2), timesUsual: cl.timesUsual != null ? round(cl.timesUsual, 2) : null, burst: cl.burst,
      ...(cl.bursts && cl.bursts.length > 1 ? { bursts: cl.bursts } : {}),
      groupSellers: Object.fromEntries([...inGroup.entries()].map(([id, x]) => [id, x.n])),
      groupBigSellers: Object.fromEntries([...inGroup.entries()].map(([id, x]) => [id, x.big])),
      ...(relayed.length ? { relayed } : {}),
      tie: { level, group: tieGroup ? tieGroup.g.id : null, links: tieLinks.length },
      summary: `${lead}${trace ? `; ${trace}` : ''}.`,
    };
  });
}

// The order in which a link finding shows its links (its first 3 are written out): links inside the
// case's main group first (those with the dev first), then other links of the dev, then the other
// groups' links by group number, then links to wallets outside every group; the case's order otherwise.
// members: the main group's members; its links between two of them come before its links to an address
// of the group that was not traced.
export function orderLinks(ls, { mainId = null, devAddr = null, members = null } = {}) {
  const gnum = l => (l.group ? Number(String(l.group).replace(/^\D+/, '')) || 0 : Infinity);
  const rank = l => {
    const withDev = devAddr != null && (l.a === devAddr || l.b === devAddr);
    const inner = !members || (members.has(l.a) && members.has(l.b));
    if (mainId && l.group === mainId) return (inner ? 0 : 2) + (withDev ? 0 : 1);
    if (withDev) return 4;
    return l.group ? 5 : 6;
  };
  return ls.map((l, i) => ({ l, i })).sort((x, y) => rank(x.l) - rank(y.l) || gnum(x.l) - gnum(y.l) || x.i - y.i).map(x => x.l);
}

// The notes of a few links in one text: a sentence that an earlier note already holds (the rule behind
// the link, the count of one slot) is left out of the later ones.
export function dedupeSentences(notes) {
  const seen = new Set();
  return notes.map(n => String(n).split(/(?<=\.)\s+(?=[A-Z0-9])/).filter(s => { if (seen.has(s)) return false; seen.add(s); return true; }).join(' ')).filter(Boolean);
}

// Whether the dev named other addresses to receive all (100%) of this token's creator fees in a fee
// sharing configuration made at or before the create: then none of this token's fees reach the dev's own
// vault, and its claims hold only other tokens' fees. dev: { feeShares: [{ bps, time }], createT }.
export function feesAllShared(dev) {
  if (!dev?.feeShares?.length || dev.createT == null) return false;
  return sum(dev.feeShares.filter(s => s.time != null && s.time <= dev.createT), s => s.bps || 0) >= 10000;
}
// a SOL amount in numbers{} at the decimals its text shows (fmtSol: 1 from 100 SOL, else 2), or digits
// when the text wrote it at those (fmtSolSum); small amounts keep their thousandths
const rSol = (x, digits = null) => round(x, digits ?? (Math.abs(x) >= 100 ? 1 : Math.abs(x) < 1 ? 4 : 2));

// Whether the dev's creator fee claims can hold other tokens' fees: others counts the dev's other
// launches made before its last claim (launches before the create and in the window), complete says
// its earlier history was read to its start (so no older token is missing), mixed: either way possible.
export function devVaultMix(c) {
  const dev = c.dev;
  const claims = dev?.feeClaims || [];
  const lastT = claims.length ? Math.max(...claims.map(x => x.time ?? 0)) : null;
  const others = lastT == null ? 0 : (dev?.launches || []).filter(x => x.mint !== c.mint && x.time != null && x.time <= lastT).length;
  const complete = !!dev?.launchesRead?.complete;
  return { others, complete, mixed: others > 0 || !complete };
}

// An earlier crash: the deepest fall of the one-minute closes from a running high before the peak
// (bars with t < peak.t), when it was EARLIER_CRASH_PCT or more. series: [{ t, mcap }]. Returns
// { fallPct, highT, highUsd, lowT, lowUsd } or null.
export const EARLIER_CRASH_PCT = 80;
export function earlierCrashOf(series, peakT) {
  let hi = null, best = null;
  for (const b of series || []) {
    if (peakT == null || b.t >= peakT) break;
    // a close of 0 is a gap or a bad print, not a market cap
    if (!(b.mcap > 0)) continue;
    if (!hi || b.mcap > hi.mcap) { hi = b; continue; }
    const fall = hi.mcap > 0 ? (1 - b.mcap / hi.mcap) * 100 : 0;
    if (!best || fall > best.fallPct) best = { fallPct: fall, highT: hi.t, highUsd: hi.mcap, lowT: b.t, lowUsd: b.mcap };
  }
  if (!best || best.fallPct < EARLIER_CRASH_PCT) return null;
  return { fallPct: round(best.fallPct, 2), highT: best.highT, highUsd: round(best.highUsd, 0), lowT: best.lowT, lowUsd: round(best.lowUsd, 0) };
}
// Counted crash bursts in which sellers that were not traced made UNTRACED_BURST_PCT or more of the SOL:
// [{ id, t, sol, untracedSol, pct, topUntraced: { w, sol } }].
export const UNTRACED_BURST_PCT = 25;
export function untracedBurstsOf(L, isTraced) {
  const out = [];
  for (const x of crashEventList(L)) {
    if (x.kind !== 'burst') continue;
    const tot = sum(x.ev.sellers, s => s.sol || 0);
    const un = x.ev.sellers.filter(s => !isTraced(s.w));
    const unSol = sum(un, s => s.sol || 0);
    if (!(tot > 0) || unSol / tot * 100 < UNTRACED_BURST_PCT) continue;
    const top = un.slice().sort((a, b) => (b.sol || 0) - (a.sol || 0) || cmp(a.w, b.w))[0];
    out.push({ id: x.id, t: x.t, sol: round(tot, 4), untracedSol: round(unSol, 4), pct: round(unSol / tot * 100, 2), topUntraced: top ? { w: top.w, sol: round(top.sol || 0, 4) } : null });
  }
  return out;
}
// What the dev took from this token: its own trading net, its creator fee claims (none when the dev named
// other addresses to receive all of this token's fees at the create, see feesAllShared), and the fee
// payouts to the addresses it named. bound: 'at least' when a read of the dev's or a shareholder's
// window was cut short or failed (more may exist), 'up to' when a pump.fun claim or payout can hold other
// tokens' fees (devVaultMix, or any fee share payout), else 'exact'; mixed: both apply. inVerdictGroup:
// the dev is in the group the verdict is about. null without a dev.
export function devTakeOf(c, { devTraceFailed = false } = {}) {
  const dev = c.dev;
  if (!dev) return null;
  const tradingNet = dev.trades?.netSol || 0;
  const shared = feesAllShared(dev);
  const claimsSol = shared ? 0 : sum(dev.feeClaims || [], x => x.sol || 0);
  const shares = (dev.feeShares || []).filter(s => s.bps > 0);
  const feeShareSol = sum(shares, s => sum(s.claims || [], x => x.sol || 0));
  const short = devTraceFailed || dev.feeClaimsComplete === false || shares.some(s => s.read === false || s.complete === false || s.brokeOff);
  const mix = (claimsSol > 0 && !!c.token?.isPump && devVaultMix(c).mixed) || feeShareSol > 0;
  const main = c.groups?.[0] && c.groups[0].level !== 'weak' ? c.groups[0] : null;
  return {
    tradingNet: round(tradingNet, 4), claimsSol: round(claimsSol, 4), feeShareSol: round(feeShareSol, 4),
    total: round(tradingNet + claimsSol + feeShareSol, 4),
    bound: short ? 'at least' : mix ? 'up to' : 'exact',
    ...(short && mix ? { mixed: true } : {}),
    inVerdictGroup: !!(main && main.devIn && groupMatters(main)),
  };
}
// A creator fee recipient apart from the dev whose transactions were read: { addr, sol, claims, firstT,
// complete, tied } (tied: the address is one of a proven or likely group's addresses). null otherwise,
// and null for a program account (an address off the curve, with no key: no one signs a claim for it;
// see holderRewardsOf).
export function feeRecipientOf(c) {
  const dev = c.dev;
  const r = dev?.feeRecipientSweep;
  if (!dev || !dev.feeRecipient || dev.feeRecipient === dev.addr || !r || r.onCurve === false) return null;
  const claims = r.feeClaims || [];
  const tied = (c.groups || []).some(g => g.level !== 'weak' && (g.addresses || g.members || []).includes(dev.feeRecipient));
  return { addr: dev.feeRecipient, sol: round(sum(claims, x => x.sol || 0), 4), claims: claims.length, firstT: claims[0]?.time ?? null, complete: !!r.complete, tied };
}

// A creator fee recipient that is a program account (off the curve, no key), such as the pump.fun
// holder rewards account: what came to it (its fee transfers, signed by others) and what it paid out to
// holders (DistributeFeeToHolders). { addr, sol, transfers, paidOutSol, payouts, firstT, complete }, or
// null when the recipient is a wallet or was not read.
export function holderRewardsOf(c) {
  const dev = c.dev;
  const r = dev?.feeRecipientSweep;
  if (!dev || !dev.feeRecipient || dev.feeRecipient === dev.addr || !r || r.onCurve !== false) return null;
  const claims = r.feeClaims || [];
  const pay = r.holderPayouts || null;
  return {
    addr: dev.feeRecipient, sol: round(sum(claims, x => x.sol || 0), 4), transfers: claims.length,
    paidOutSol: round(pay?.sol || 0, 4), payouts: pay?.n || 0, firstT: claims[0]?.time ?? null, complete: !!r.complete,
  };
}

// Findings: each has a level, a sentence, the numbers it uses, and evidence links. Every clock time
// carries its date (see format.mjs). Levels: proven, likely and weak come only from group grading and
// link rules; a single on-chain fact (a fee claim, a payment to the dev, the dev's own trades) is a
// fact; measurements of the market are info. numbers{} keys name their unit (sol, pct, usd, wallets,
// seconds, claims, tokens, trades) so a memo can be checked against them.
export function writeFindings(c) {
  const { token, market, groups, dev, volume, dataQuality, solUsdNow } = c;
  const W = c.window || {};
  const stamp = stamper(W);
  const F = [];
  const add = (level, id, title, text, numbers, evidence = [], group = null) => F.push({ level, id, title, text, numbers, evidence, ...(group ? { group } : {}) });
  const main = groups[0] && groups[0].level !== 'weak' ? groups[0] : null;
  const dump = market.bursts.find(b => b.afterPeak && !b.boughtBack) || null;
  const launchInWindow = market.launchT != null && W.from != null && market.launchT >= W.from && market.launchT <= W.to;
  const supply = market.supply || 1e9;

  if (market.launchT != null && !launchInWindow && W.from != null) {
    const t = stamp();
    const before = market.launchT < W.from;
    const by = dev ? ` by ${dev.addr}` : '';
    add('fact', 'created_before_window', before ? 'Created before the analysed window' : 'Created after the analysed window',
      `The token was created on ${t(market.launchT)}${by}${market.launchSource === 'pool' ? ' (the creation time of its first pool)' : ''}, ${dur(Math.abs((before ? W.from : W.to) - market.launchT))} ${before ? 'before' : 'after'} the analysed window, which runs from ${t(W.from)} to ${t(W.to)}. ` +
      'Its launch, launch buyers and early holdings are not part of this case.',
      { launchT: market.launchT, windowFrom: W.from, windowTo: W.to, secondsOutsideWindow: Math.abs((before ? W.from : W.to) - market.launchT) },
      [dev?.createSig ? { label: 'create transaction', sig: dev.createSig } : null, dev ? { label: 'creator', addr: dev.addr } : null].filter(Boolean));
  }
  if (!dev) {
    add('info', 'dev_unknown', 'Creator unknown',
      'The transaction that created this token was not found in its on-chain history, so its creator is unknown and no wallet is treated as the dev: the creator\'s funding, fee claims and exits are not checked.' +
      (token.developer ? ` CoinGecko lists ${token.developer} as the developer (the creator fee recipient), which is not taken for the creator without the create transaction.` : ''),
      {}, token.developer ? [{ label: 'developer listed by CoinGecko', addr: token.developer }] : []);
  }
  // the dev's funding is a single fact; it is proven only when the dev is in a proven group
  const devGroup = dev ? groups.find(g => g.devIn && g.level !== 'weak') || null : null;
  if (dev?.funding?.main) {
    const m = dev.funding.main;
    const createT = dev.createT ?? market.launchT;
    const viaRelay = m.relays.length ? ` through ${plural(m.relays.length, 'wallet')} that passed the same amount on within minutes` : '';
    const acts = (dev.fundingActivity || []).filter(a => a && a.busy);
    // one busy payer: "X was a very busy address when it paid (...)"; several: each with its own count
    const busyNote = acts.length === 1
      ? ` ${acts[0].addr} was a very busy address when it paid (${busyText(acts[0])}), like an exchange or a payment service, so this payment ties the dev to no other wallet.`
      : acts.length ? ` ${listing(acts.map(a => `${a.addr} (${busyText(a)})`))} were very busy addresses when they paid, like an exchange or a payment service, so this payment ties the dev to no other wallet.`
        : '';
    const groupNote = devGroup ? ` The dev wallet belongs to group ${devGroup.id} (${devGroup.level}).` : '';
    const lag = Math.max(0, createT - m.time);
    const when = lag < 1 ? 'in the same second as the token was created' : `${dur(lag)} before the token was created`;
    // the wallet that paid the dev directly was a very busy address: it is named as the payer, and the
    // hops the trace followed back from it are given as unreliable (a busy address passes on many
    // people's SOL, so the same amount going on from it says little about where this SOL came from)
    const direct = m.relays[0]?.relay || null;
    const directAct = direct ? acts.find(a => a.addr === direct) : null;
    const text = directAct
      ? `The dev wallet ${dev.addr}, which signed the token's create transaction, received ${fmtSol(m.sol)} from ${direct}, ${when}. ${direct} was a very busy address when it paid (${busyText(directAct)}), like an exchange or a payment service, so this payment ties the dev to no other wallet. ` +
        `The trace followed the same amount back${m.relays.length > 1 ? ` through ${listing(m.relays.slice(1).map(r => r.relay))}` : ''} to ${m.source}${acts.some(a => a.addr === m.source) ? ', also a very busy address' : ''}, but a pass-through hop out of a very busy address is not reliable.${groupNote}`
      : `The dev wallet ${dev.addr}, which signed the token's create transaction, received ${fmtSol(m.sol)} from ${m.source}${viaRelay}, ${when}.${busyNote}${groupNote}`;
    add(devGroup?.level === 'proven' ? 'proven' : 'fact', 'dev_funding', 'Who paid the dev wallet', text,
      { sol: round(m.sol, 4), relayWallets: m.relays.length, secondsBeforeLaunch: createT - m.time, busyFunderWallets: acts.length },
      [{ label: 'funding transfer', sig: m.sig }, ...m.relays.map(r => ({ label: 'relay received', sig: r.inSig })), { label: 'funding source', addr: m.source }],
      devGroup ? devGroup.id : null);
  }
  // what the dev did with the token itself, other launches it signed, tokens it locked
  if (dev && (dev.trades || dev.launches?.length || dev.locks?.length)) {
    const t = stamp();
    const tr = dev.trades || { n: 0 };
    const createT = dev.createT ?? market.launchT;
    const parts = [];
    const nums = {};
    const ev = [];
    if (tr.n > 0 && tr.tokIn > 0) {
      const inCreate = tr.firstBuy && dev.createSig && tr.firstBuy.sig === dev.createSig;
      const cb = dev.createBuy;
      parts.push(`The dev wallet ${dev.addr} bought ${fmtN(round(tr.tokIn, 0))} tokens (${fmtPct(tr.tokIn / supply * 100)} of the supply) for ${fmtSol(tr.solIn)}${inCreate ? (tr.buys === 1 ? ' in its create transaction' : ', starting in its create transaction,') : ''}`);
      if (cb?.source === 'chain') parts.push(`CoinGecko lists no trade for its create transaction; the buy in it, ${fmtN(round(cb.tok, 0))} tokens (${fmtPct(cb.tok / supply * 100)} of the supply) for ${fmtSol(cb.sol)} including fees, is read from the chain.`);
      if (tr.tokOut > 0) {
        // one sell: "in 1 sell, 5 min after the token was created"; a sell in the create's own second
        // says so ("the last 0 s after" reads wrong)
        const lag = tr.lastSell && createT != null ? Math.max(0, tr.lastSell.t - createT) : null;
        const when = lag == null ? '' : lag < 1 ? 'in the same second as the token was created' : `${dur(lag)} after the token was created`;
        const last = when ? `, ${tr.sells === 1 ? '' : 'the last '}${when}` : '';
        // tokens it bought and did not sell: a loss on the trades is not final while it still holds them
        const unsold = tr.tokIn - tr.tokOut;
        const holds = unsold >= 1e-3 * supply;
        const result = tr.netSol >= 0 ? `it made ${fmtSol(tr.netSol)} on these trades` : holds ? `${tr.sells === 1 ? 'its sell' : 'its sells'} brought back ${fmtSol(-tr.netSol)} less than ${tr.buys === 1 ? 'its buy' : 'its buys'} cost` : `it lost ${fmtSol(-tr.netSol)} on these trades`;
        parts[0] += ` and sold ${fmtN(round(tr.tokOut, 0))} tokens (${fmtPct(tr.tokOut / supply * 100)}) for ${fmtSol(tr.solOut)} in ${plural(tr.sells, 'sell')}${last}: ${result}` +
          (holds ? `, with ${fmtN(round(unsold, 0))} of the tokens it bought (${fmtPct(unsold / supply * 100)} of the supply) not sold in the window.` : '.');
      } else parts[0] += ' and sold none of them in the window.';
      Object.assign(nums, { boughtTokens: round(tr.tokIn, 0), boughtPct: round(tr.tokIn / supply * 100, 2), solIn: round(tr.solIn, 4), soldTokens: round(tr.tokOut, 0), soldPct: round(tr.tokOut / supply * 100, 2), solOut: round(tr.solOut, 4), netSol: round(tr.netSol, 4), sellTrades: tr.sells, ...(tr.lastSell && createT != null && tr.tokOut > 0 ? { secondsToLastSell: Math.max(0, tr.lastSell.t - createT) } : {}) });
      if (inCreate) ev.push({ label: 'create and first buy', sig: dev.createSig });
      if (tr.lastSell && tr.tokOut > 0) ev.push({ label: 'last sell by the dev', sig: tr.lastSell.sig });
    } else if (tr.n > 0) {
      parts.push(`The dev wallet ${dev.addr} sold ${fmtN(round(tr.tokOut, 0))} tokens (${fmtPct(tr.tokOut / supply * 100)} of the supply) for ${fmtSol(tr.solOut)} in the window and bought none.`);
      Object.assign(nums, { soldTokens: round(tr.tokOut, 0), soldPct: round(tr.tokOut / supply * 100, 2), solOut: round(tr.solOut, 4) });
    } else parts.push(`The dev wallet ${dev.addr} made no trade of this token in the ${launchInWindow ? 'window' : 'analysed window'}.`);
    for (const lk of dev.locks || []) {
      parts.push(`At ${t(lk.time)} it put ${fmtN(round(lk.tok, 0))} tokens (${fmtPct(lk.tok / supply * 100)} of the supply) into a Streamflow lock.`);
      nums.lockedTokens = round((nums.lockedTokens || 0) + lk.tok, 0); nums.lockedPct = round(nums.lockedTokens / supply * 100, 2);
      ev.push({ label: 'tokens locked by the dev', sig: lk.sig });
    }
    // other launches: those found in a slice of its history before this token's create (launchesRead),
    // and those in its transactions in the window
    const L2 = (dev.launches || []).slice().sort((a, b) => a.time - b.time || (a.mint < b.mint ? -1 : 1));
    if (L2.length) {
      const lr = dev.launchesRead || null;
      const before = createT != null ? L2.filter(x => x.time < createT) : [];
      const after = L2.filter(x => !before.includes(x));
      const span = xs => `${xs.length === 1 ? 'at' : 'the first at'} ${t(xs[0].time)}${xs.length > 1 ? ` and the last at ${t(xs.at(-1).time)}` : ''}`;
      if (before.length) {
        const where = lr?.complete ? `its whole history before this token's create (${plural(lr.txs, 'transaction')})` : `the ${lr ? `${plural(lr.txs, 'transaction')}` : 'transactions'} read before this token's create`;
        parts.push(`In ${where} it created ${plural(before.length, 'other pump.fun token')}, ${span(before)}.`);
      }
      if (after.length) parts.push(before.length ? `After this token's create it created ${plural(after.length, 'more pump.fun token')}, ${span(after)}.` : `In the transactions read it also created ${plural(after.length, 'other pump.fun token')}, ${span(after)}.`);
      const tick = s => (typeof s === 'string' ? s.trim().toLowerCase() : '');
      const same = tick(token.symbol) ? L2.filter(x => tick(x.symbol) === tick(token.symbol)) : [];
      // "of them" right after a sentence on the launches after the create would point at those alone,
      // so with launches on both sides the count names all of them
      const ofThem = before.length && after.length ? `of these ${fmtN(L2.length)} other tokens` : 'of them';
      const whole = same.length === L2.length;
      if (same.length) parts.push(same.length === 1
        ? `${whole ? 'That token' : `One ${ofThem}`}, ${same[0].mint}, has the same ticker as this token, ${token.symbol}, and was created ${dur(Math.abs((createT ?? same[0].time) - same[0].time))} ${same[0].time < createT ? 'before' : 'after'} it.`
        : `${whole ? (same.length === 2 ? 'Both' : `All ${fmtN(same.length)}`) : `${fmtN(same.length)} ${ofThem}`} have the same ticker as this token, ${token.symbol}: ${listing(same.map(x => x.mint))}.`);
      Object.assign(nums, { otherLaunchTokens: L2.length, launchesBeforeCreate: before.length, ...(same.length ? { sameTickerLaunches: same.length } : {}) });
      const shown = [...same, ...before.slice().reverse(), ...after].filter((x, i, all) => all.indexOf(x) === i).slice(0, 3);
      for (const x of shown) ev.push({ label: `another token created by the dev: ${x.mint}${x.symbol ? ` (${x.symbol})` : ''}`, sig: x.sig });
    }
    add('fact', 'dev_trades', 'What the dev did with its tokens', parts.join(' '), nums, ev);
  }
  const caseLinks = Array.isArray(c.links) ? c.links : [];
  if (main) {
    const g = main;
    const n = g.members.length;
    const lc = g.links || {};
    const linkKinds = Object.keys(lc).filter(k => lc[k] > 0);
    const linkTotal = linkKinds.reduce((s, k) => s + lc[k], 0);
    const srcs = (g.sources || []).slice().sort((a, b) => b.wallets - a.wallets || (a.addr < b.addr ? -1 : 1));
    const title = !linkTotal ? `One funding source behind ${fmtN(n)} trading wallets`
      : srcs.length ? `${fmtN(n)} wallets tied by funding and on-chain links` : `${fmtN(n)} wallets tied on chain`;
    const parts = [];
    const memberSet = new Set(g.members);
    if (srcs.length) {
      const relayNote = s => (s.relayFunded ? ` (${s.relayFunded === s.wallets ? (s.wallets === 1 ? 'through' : s.wallets === 2 ? 'both through' : 'all through') : `${fmtN(s.relayFunded)} through`} pass-through relay wallets)` : '');
      // one source that funded every wallet: "All 71 wallets in this group were funded by X"
      if (srcs.length === 1 && srcs[0].wallets === n) parts.push(`${n === 2 ? 'Both' : `All ${fmtN(n)}`} wallets in this group were funded by ${srcs[0].addr}${relayNote(srcs[0])}.`);
      else {
        const shown = srcs.slice(0, 3).map(s => `${fmtN(s.wallets)} ${s.wallets === 1 ? 'was' : 'were'} funded by ${s.addr}${relayNote(s)}`);
        parts.push(`Of the ${fmtN(n)} wallets in this group, ${listing(shown)}${srcs.length > 3 ? `, and more by ${plural(srcs.length - 3, 'other source')}` : ''}.`);
      }
      for (const s of srcs.slice(0, 3)) {
        if (s.busy) parts.push(`${s.addr} was a very busy address when it paid, which alone would tie nobody, but the wallets it funded through relays sent their SOL back to it.`);
        // a funder that is itself a wallet of the group is no outsider: what an exchange would not do
        // says nothing there
        if (s.buySlot != null) parts.push(memberSet.has(s.addr)
          ? `The funder ${s.addr}, itself a wallet of the group, bought this token too (first buy in slot ${s.buySlot})${s.boughtSameSlot ? `, in the same slot as ${s.boughtSameSlot} of the wallets it funded` : ''}.`
          : `The funder ${s.addr} also bought this token itself (first buy in slot ${s.buySlot})${s.boughtSameSlot ? `, in the same slot as ${s.boughtSameSlot} of the wallets it funded` : ''}, which an exchange or a payment service does not do.`);
      }
      if (g.fundedBeforeLaunch != null) {
        const fb = g.fundedBeforeLaunch;
        parts.push(`${fb === 0 ? 'None was' : `${fmtN(fb)} ${fb === 1 ? 'was' : 'were'}`} funded before launch${g.burst >= 5 ? `, and ${fmtN(g.burst)} ${fb === 0 ? 'were funded ' : ''}within a single minute` : ''}.`);
      }
      else if (g.burst >= 5) parts.push(`${g.burst} were funded within a single minute.`);
      // a median of one value is that value
      if (g.medianLagToBuy != null) parts.push(g.fundedWallets === 1 ? `Time from funding to first buy: ${dur(g.medianLagToBuy)} (1 wallet).` : `Median time from funding to first buy: ${dur(g.medianLagToBuy)}.`);
    } else parts.push(`The ${fmtN(n)} wallets of group ${g.id} are tied to each other on chain, not through a shared funder.`);
    if (linkTotal) {
      // links between members, each kind marked when its links between them are likely only; then the
      // links that tie a member to an address of the group that was not traced (a token receiver, a
      // relay or a funder), which are not links "between them"
      const ml = g.memberLinks || lc;
      const inner = caseLinks.filter(l => l.group === g.id && memberSet.has(l.a) && memberSet.has(l.b));
      const likelyOnly = k => inner.some(l => l.kind === k) && !inner.some(l => l.kind === k && l.level === 'proven');
      const innerKinds = linkKinds.filter(k => ml[k] > 0);
      const outerKinds = linkKinds.filter(k => lc[k] > (ml[k] || 0));
      const outer = outerKinds.reduce((s, k) => s + lc[k] - (ml[k] || 0), 0);
      const outerList = listing(outerKinds.map(k => linkText(k).count(lc[k] - (ml[k] || 0))));
      if (innerKinds.length) parts.push(`On-chain links between them: ${listing(innerKinds.map(k => linkText(k).count(ml[k]) + (likelyOnly(k) ? ' (likely)' : '')))}.` +
        (outer ? ` ${plural(outer, 'more link')} ${outer === 1 ? 'ties' : 'tie'} them to addresses of the group that were not traced: ${outerList}.` : ''));
      else parts.push(`On-chain links tie them to addresses of the group that were not traced: ${outerList}.`);
    }
    if (g.devIn) parts.push('The dev wallet is one of them.');
    // how many of its wallets sold in the crash, also when the dev is one of them and when none did:
    // the count the verdict uses, with its rule
    const k = g.crashSellers || 0;
    if (!k && market.drawdownPct >= 80 && noCrashEvent(market)) parts.push(`No fall after the peak met the crash rules, so none of the ${fmtN(n)} wallets of the group counts as a crash seller. ${CRASH_SELLER_RULE}`);
    else if (k || market.drawdownPct >= 80) parts.push(`${k ? `${plural(k, 'wallet')} of the group` : `None of the ${fmtN(n)} wallets of the group`} sold in the crash.${funnelText(g)} ${CRASH_SELLER_RULE}`);
    parts.push(`Why this level: ${g.why.join('; ')}.`);
    // the links between members first as evidence
    const glinks = caseLinks.filter(l => l.group === g.id).map((l, i) => ({ l, i })).sort((x, y) => (memberSet.has(y.l.a) && memberSet.has(y.l.b)) - (memberSet.has(x.l.a) && memberSet.has(x.l.b)) || x.i - y.i).map(x => x.l);
    add(g.level, 'operator_group', title, parts.join(' '),
      { wallets: n, relayFundedWallets: g.relayFunded, fundedBeforeLaunchWallets: g.fundedBeforeLaunch, fundedInOneMinuteWallets: g.burst, medianLagToBuySec: g.medianLagToBuy, sourceWallets: srcs.length, links: linkTotal, crashSellerWallets: g.crashSellers ?? null, ...(g.funnel?.length ? { funnelWallets: new Set(g.funnel.map(f => f.from)).size } : {}) },
      [
        ...srcs.slice(0, 3).map(s => ({ label: 'funding source', addr: s.addr })),
        ...(srcs.length ? [] : [{ label: g.devIn ? 'dev wallet' : 'most linked wallet', addr: g.head }]),
        ...g.members.slice(0, 6).map(w => ({ label: 'funding of ' + w, sig: c.wallets?.[w]?.funding?.main?.sig })).filter(e => e.sig && srcs.length),
        ...glinks.slice(0, 4).map(l => ({ label: `${linkText(l.kind).label}: ${l.a} and ${l.b}`, sig: l.sig })),
      ], g.id);
    if (market.earlyEnd != null && g.trading.peakEarlyPct > 1) {
      const t = stamp();
      add(g.level, 'launch_control', 'Supply held at launch',
        `Up to ${t(market.earlyEnd)} the traced wallets of group ${g.id} held at least ${fmtPct(g.trading.peakEarlyPct)} of the supply at once (net of their own sells, peak at ${t(g.trading.peakEarlyT)})` +
        (g.trading.heldAtMigrationUnclear ? '. What they held when the token left the bonding curve is not known: their own buys and sells sum to none of it, but some of them sold tokens they got by transfer, which CoinGecko does not list.'
          : g.trading.heldAtMigrationPct == null ? '.'
          : g.trading.heldAtMigrationPct < 0.005 ? ', but by their own buys and sells held none of it when the token left the bonding curve.'
          // the curve can end after the launch period: what they held then can be more than their peak in it
          : g.trading.heldAtMigrationPct > g.trading.peakEarlyPct && market.migrationT ? ` and held at least ${fmtPct(g.trading.heldAtMigrationPct)} at ${t(market.migrationT)}, when the token left the bonding curve.`
          : ` and still held at least ${fmtPct(g.trading.heldAtMigrationPct)} when the token left the bonding curve.`) +
        ' Launch buyers that were not traced are not counted, so the share can be higher.',
        { peakEarlyPct: round(g.trading.peakEarlyPct, 2), heldAtMigrationPct: round(g.trading.heldAtMigrationPct, 2) }, [], g.id);
    }
    // the verdict group's wallets that had sold out before the peak, when they made PRE_PEAK_EXIT_SOL or
    // more on their trades (the label's pre-peak exit clause): what their own trades show
    const pp = g.prePeak;
    if (groupMatters(g) && prePeakClause(g) && market.peak?.t != null) {
      const t = stamp();
      const M = pp.members, k = pp.soldOut, all = k >= M;
      // the sentence opens on the wallets (never on "Both", which reads as pointing back), and its first
      // part is the memo's short lead word for word: "N of the M wallets of group G1 had sold out before the
      // peak, for a net X SOL on their trades" (the peak time sits in brackets)
      const who = all ? `${M === 2 ? 'The 2' : `All ${fmtN(M)}`} wallets of group ${g.id}` : `${fmtN(k)} of the ${fmtN(M)} wallets of group ${g.id}`;
      const each = k === 1 ? 'it made its' : 'each made its';
      const lag = pp.lastSellT != null ? market.peak.t - pp.lastSellT : null;
      const byGroup = (pp.soldOutWallets || []).some(x => x.by === 'group');
      add('fact', 'pre_peak_exit', all ? 'The group sold out before the peak' : 'Wallets of the group sold out before the peak',
        `${who} had sold out before the peak (at ${t(market.peak.t)}), for a net ${sol2(pp.netSol)} SOL on ${k === 1 ? 'its' : 'their'} trades of this token in the window. ` +
        `${sentence(each)} last sell before the peak and ${byGroup ? `at the peak the group's wallets together held under 1% of the most they had held together on their trades, and each wallet that sold more than it got is tied to another wallet of the group by a shared transaction or a token transfer (tokens can move between the wallets of one group, so the trades of one wallet do not show all it holds)` : `held under 1% of its own biggest holding at the peak, counting its trades and the token transfers between the group's wallets`}; ${k === 1 ? 'it' : 'they'} received ${sol2(pp.solOut)} SOL from sells against ${sol2(pp.solIn)} SOL spent on buys. ` +
        (pp.transferCostSol > 0 ? `Part of the tokens ${k === 1 ? 'it' : 'they'} sold came by transfer from wallets of the group that had not sold out, which paid about ${sol2(pp.transferCostSol)} SOL for them; the net above does not subtract that. ` : '') +
        (!all && pp.restNetSol != null ? `${M - k === 1 ? 'The other wallet of the group netted' : `The other ${fmtN(M - k)} wallets of the group netted`} ${sol2(pp.restNetSol)} SOL on ${M - k === 1 ? 'its' : 'their'} trades, so the group's net on its trades is ${sol2(pp.netSol + pp.restNetSol)} SOL. ` : '') +
        (pp.tokPct > 100
          ? `Before the peak the ${fmtN(M)} wallets of the group sold tokens equal to ${fmtPct(pp.tokPct)} of the supply in all, counting tokens bought back and sold again`
          : `Before the peak the ${fmtN(M)} wallets of the group sold ${fmtPct(pp.tokPct)} of the supply`) +
        (pp.lastSellT != null ? `; the last sell of the wallets that sold out was at ${t(pp.lastSellT)}, ${dur(Math.max(0, lag))} before the peak.` : '.'),
        { wallets: M, soldOutWallets: k, ...(byGroup ? { soldOutByGroupHolding: (pp.soldOutWallets || []).filter(x => x.by === 'group').length } : {}), sellerWallets: pp.sellers, solIn: round(pp.solIn, 2), solOut: round(pp.solOut, 2), netSol: round(pp.netSol, 2), supplyPct: round(pp.tokPct, 2),
          ...(pp.transferCostSol > 0 ? { transferCostSol: round(pp.transferCostSol, 2) } : {}),
          ...(!all && pp.restNetSol != null ? { restNetSol: round(pp.restNetSol, 2), groupNetSol: round(pp.netSol + pp.restNetSol, 2) } : {}),
          peakT: market.peak.t, ...(pp.lastSellT != null ? { lastSellT: pp.lastSellT, secondsBeforePeak: Math.max(0, lag) } : {}) },
        (pp.soldOutWallets || []).filter(x => x.sig).slice(0, 6).map(x => ({ label: `last sell before the peak by ${x.w}`, sig: x.sig })), g.id);
    }
  }
  // other proven or likely groups that had CRASH_SELLERS_MIN or more crash sellers: the verdict is about
  // the case's first group, and these are named so it never reads as the only group in the crash. Info:
  // the groups' own evidence is in their link findings; this finding only counts what they sold.
  const crashGroups = main ? groups.filter(g => g !== main && g.level !== 'weak' && (g.crashSellers || 0) >= CRASH_SELLERS_MIN) : [];
  // groups tied only by bundles that show the same moment (sameMomentOnly) are named apart, not counted
  const otherCrash = crashGroups.filter(g => !g.sameMomentOnly);
  const momentOnly = crashGroups.filter(g => g.sameMomentOnly);
  if (crashGroups.length) {
    const one = otherCrash.length === 1;
    const funnelOnly = g => new Set((g.funnel || []).map(f => f.from)).size;
    const desc = g => `group ${g.id} (${g.level}, ${plural(g.members.length, 'wallet')}), ${g.crashSellers >= g.members.length ? (g.members.length === 2 ? 'both' : `all ${fmtN(g.members.length)}`) : `${fmtN(g.crashSellers)} of them`}, with up to ${fmtPct(g.crashSharePct || 0)} of the selling in one fall of the crash${funnelOnly(g) ? `; ${fmtN(funnelOnly(g))} of its ${fmtN(g.crashSellers)} crash sellers count only through tokens they sent to a wallet of the group that sold them in the crash (${funnelClauses(g).join('; ')})` : ''}`;
    const shown = otherCrash.slice(0, 4);
    const counted = otherCrash.length
      ? `Besides group ${main.id}, ${one ? 'another group of tied wallets' : `${fmtN(otherCrash.length)} other groups of tied wallets`} had ${CRASH_SELLERS_MIN} or more wallets that sold in the crash: ${listing(shown.map(desc))}${otherCrash.length > shown.length ? `, and ${plural(otherCrash.length - shown.length, 'more group')}` : ''}. ` +
        `${one ? 'It does not include' : 'None of them includes'} the dev, and no proven or likely tie joins ${one ? 'it' : 'them'} to group ${main.id}. `
      : '';
    const apart = momentOnly.length
      ? `${otherCrash.length ? 'Not counted with them' : `Besides group ${main.id}`}: ${listing(momentOnly.slice(0, 4).map(g => `group ${g.id} (${plural(g.members.length, 'wallet')}, ${fmtN(g.crashSellers)} crash sellers)`))}${momentOnly.length > 4 ? `, and ${plural(momentOnly.length - 4, 'more group')}` : ''}, ${momentOnly.length === 1 ? 'whose only ties are' : 'whose only ties are'} Jito bundles that a busy or unknown tipper or a launch sniper may have put together around other people's transactions, with no funding source in common; ${momentOnly.length === 1 ? 'it shows' : 'they show'} only that ${momentOnly.length === 1 ? 'its' : 'their'} transactions were sent at the same moment. `
      : '';
    const allShown = [...shown, ...momentOnly.slice(0, 4)];
    add('info', 'other_crash_groups', otherCrash.length === 0 ? (momentOnly.length === 1 ? 'Another group sold in the crash, tied only by the same moment' : 'Other groups sold in the crash, tied only by the same moment') : one ? 'Another group sold in the crash' : 'Other groups sold in the crash',
      `${counted}${apart}${CRASH_SELLER_RULE}`,
      { groups: otherCrash.length, crashSellerWallets: sum(otherCrash, g => g.crashSellers || 0), wallets: sum(otherCrash, g => g.members.length),
        ...(momentOnly.length ? { sameMomentGroups: momentOnly.length } : {}),
        ...(sum(otherCrash, funnelOnly) ? { funnelOnlyWallets: sum(otherCrash, funnelOnly) } : {}) },
      allShown.map(g => ({ label: g.headKind === 'funder' ? `funding source of group ${g.id}` : `wallet of group ${g.id}`, addr: g.head })),
      crashGroups.length === 1 ? crashGroups[0].id : null);
  }
  // one finding per kind of link: what ties the wallets, with the transactions
  const kinds = [...new Set(caseLinks.map(l => l.kind))].sort((a, b) => (LINK_KINDS.indexOf(a) + 1 || 99) - (LINK_KINDS.indexOf(b) + 1 || 99) || (a < b ? -1 : 1));
  for (const k of kinds) {
    const ls = orderLinks(caseLinks.filter(l => l.kind === k), { mainId: main?.id, devAddr: dev?.addr, members: main ? new Set(main.members) : null });
    const level = ls.some(l => l.level === 'proven') ? 'proven' : 'likely';
    const T = linkText(k);
    const wallets = new Set(ls.flatMap(l => [l.a, l.b]));
    const gids = [...new Set(ls.map(l => l.group))];
    const inGroup = ls.filter(l => l.group).length;
    // a sentence that every example repeats (the rule behind the link, one slot's count) is written once
    const notes = dedupeSentences(ls.slice(0, 3).map(l => l.note).filter(Boolean));
    // "9 of the 13" after the sentence on the links not shown: "9 of them" would read as 9 of those
    const groupNote = inGroup ? ` ${inGroup === ls.length ? (ls.length === 1 ? 'It joins' : 'They join') : `${fmtN(inGroup)} of ${ls.length > 3 ? `the ${fmtN(ls.length)}` : 'them'} ${inGroup === 1 ? 'joins' : 'join'}`} wallets of ${listing([...new Set(ls.filter(l => l.group).map(l => 'group ' + l.group))])}.` : '';
    const likelyNote = level === 'proven' && ls.some(l => l.level === 'likely') ? ` ${plural(ls.filter(l => l.level === 'likely').length, 'link')} of this kind ${ls.filter(l => l.level === 'likely').length === 1 ? 'is' : 'are'} likely only.` : '';
    // a bundle is a launch bundle only when every one of them landed in the create's slot
    const title = k === 'bundle' && dev?.createSlot != null && ls.every(l => l.slot === dev.createSlot) ? 'Launch transactions in one Jito bundle' : T.title(ls.length);
    add(level, 'link_' + k, title,
      `Found on chain: ${T.count(ls.length)}. ${notes.join(' ')}${ls.length > 3 ? ` ${plural(ls.length - 3, 'more link')} of this kind ${ls.length - 3 === 1 ? 'is' : 'are'} listed in the case.` : ''}${likelyNote}${groupNote}`,
      { links: ls.length, wallets: wallets.size, provenLinks: ls.filter(l => l.level === 'proven').length },
      [...ls.slice(0, 6).map(l => ({ label: `${T.label}: ${l.a} and ${l.b}`, sig: l.sig })),
        ...ls.slice(0, 6).flatMap(l => (l.sigs || []).filter(x => x !== l.sig).map(x => ({ label: `${T.label}: ${l.a} and ${l.b}, again`, sig: x })))]
        .filter((e, i, all) => all.findIndex(x => x.sig === e.sig) === i).slice(0, 10),
      gids.length === 1 && gids[0] ? gids[0] : null);
  }
  // wallets of the create bundle or right after the create that buy other creators' launches
  const snipers = Array.isArray(c.snipers) ? c.snipers : [];
  if (snipers.length) {
    const shown = snipers.slice(0, 3).map(x => `${x.addr} ${x.where === 'adjacent' ? 'was placed right after the create' : `was in the create bundle${x.tipped ? ' and paid its tip' : ''}`}; in the transactions read around its buy it bought ${plural(x.launches.length, 'token')} of ${plural(new Set(x.launches.map(l => l.creator)).size, 'other creator')} ${listing(x.launches.map(l => fmtN(l.slots)))} slots after their creation (${listing(x.launches.map(l => l.mint))}).`);
    add('info', 'launch_snipers', snipers.length === 1 ? 'A launch sniper next to the create' : 'Launch snipers next to the create',
      `${shown.join(' ')}${snipers.length > 3 ? ` ${sentence(plural(snipers.length - 3, 'more wallet'))} did the same.` : ''} A launch sniper buys new tokens in the first seconds after their creation, whoever created them; it lands right after the create and can even wrap a create it sees in a Jito bundle of its own, so its place there ties it to nobody and is not used as a link.`,
      { snipers: snipers.length, launchBuyTrades: sum(snipers, x => x.launches.length) },
      snipers.slice(0, 3).flatMap(x => x.launches.slice(0, 3).map(l => ({ label: `launch buy by ${x.addr} of ${l.mint}`, sig: l.sig }))));
  }
  // wallets that send trades for other wallets: their sells are not their own
  const isRelayer = w => (c.wallets?.[w]?.roles || []).includes('relayer');
  const relayedNote = (sellers, what) => {
    const rs = sellers.filter(x => isRelayer(x.w));
    if (!rs.length) return '';
    const tot = sum(rs, x => x.sol || 0);
    return ` ${rs.length === 1 ? `One of the sellers, ${rs[0].w}, is` : `${listing(rs.map(x => x.w))} are`} ${rs.length === 1 ? 'a relayer that sends' : 'relayers that send'} trades for other wallets: ${fmtSol(tot)} of these sells went through ${rs.length === 1 ? 'it' : 'them'} for wallets that are not identified, so ${rs.length === 1 ? 'it is' : 'they are'} not ${what}.`;
  };
  // the burst a signal verdict names, when no group explains the crash: its finding states the same
  // thing as the verdict label (which groups hold its sellers, and for how many funding was found)
  const sig = !groupMatters(main) && market.drawdownPct >= 80 ? signalTie(c) : null;
  for (const [i, b] of market.bursts.entries()) {
    const t = stamp();
    const gs = main ? main.trading.burstSells[i] : null;
    const span = b.end === b.start ? 'in the same second' : `within ${b.end - b.start + 1} seconds`;
    let move = '.';
    if (b.mcapBefore && b.mcapAfter) {
      const end = b.afterSource === 'end' ? ' by the end of the burst'
        : b.afterSource === 'next_trade' ? ` at the next ordinary trade, ${dur(b.afterLagSec)} later`
          : b.afterSource === 'in_burst' ? ' at the last sale inside the burst' : '';
      move = `; market cap went from ${fmtUsd(b.mcapBefore)} to ${fmtUsd(b.mcapAfter)}${end}`;
      if (b.mcapMinuteAfter && b.mcapMinuteAfter < 0.9 * b.mcapAfter) move += ` and stood at ${fmtUsd(b.mcapMinuteAfter)} a minute later`;
      move += '.';
    }
    const rt = b.roundTrips?.length || 0;
    const one = b.end === b.start;
    // the groups the text names and how many of the burst's sellers each holds (numbers.groupSellers is
    // their sum, so it never reads 0 beside a sentence that names a group's sellers)
    const others = groups.filter(g => g !== main && g.level !== 'weak' && g.trading?.burstSells?.[i]?.wallets > 0);
    const named = sig && sig.di === i ? sig.inBurst.slice(0, 2).map(x => x.g) : [...(gs && gs.wallets ? [main] : []), ...others.slice(0, 3)];
    const byGroup = Object.fromEntries(named.map(g => [g.id, g.trading.burstSells[i].wallets]));
    // the selling itself is a plain fact; it is evidence of coordination only when the group took part
    add(gs && gs.wallets >= 3 ? main.level : 'info', 'dump_' + i, one ? `${b.sellers.length} wallets sold in the same second` : `${b.sellers.length} wallets sold within ${b.end - b.start + 1} s`,
      `At ${t(b.start)} ${b.sellers.length} wallets sold ${fmtPct(b.tok / supply * 100)} of the supply for ${fmtSol(b.sol)} ${span}${move}` +
      (b.buyers ? ` In ${one ? 'that second' : 'the same seconds'} ${plural(b.buyers, 'wallet')} bought for ${fmtSol(b.buySol)}.` : '') +
      relayedNote(b.sellers, 'a seller of its own tokens here') +
      (rt ? ` ${plural(rt, 'wallet')} that bought back what ${rt === 1 ? 'it' : 'they'} sold in ${one ? 'that second' : 'those seconds'} ${rt === 1 ? 'is' : 'are'} not counted as ${rt === 1 ? 'a seller' : 'sellers'}.` : '') +
      (b.arbRows ? ` ${plural(b.arbRows, 'arbitrage row')} in these seconds ${b.arbRows === 1 ? 'is' : 'are'} left out, because ${b.arbRows === 1 ? 'its price was' : 'their prices were'} far off the trades around them.` : '') +
      (b.afterPeak && b.fallenFromPeakPct >= 20 ? ` When it began, the market cap was already ${fmtPct(b.fallenFromPeakPct)} below its peak.` : '') +
      (b.boughtBack ? ` 5 to 10 minutes later the market cap stood at ${fmtUsd(b.mcapLater)}, back above where it was before the burst: the selling was bought back, so this is not counted as the dump.` : '') +
      (b.afterPeak === false ? ` This came before the peak market cap at ${t(market.peak.t)}, so it is not the crash.` : '') +
      (sig && sig.di === i ? ` ${sig.text}`
        : (gs && gs.wallets ? ` ${gs.wallets} of these sellers ${gs.wallets === 1 ? 'belongs' : 'belong'} to group ${main.id}.` : '') +
          others.slice(0, 3).map(g => ` ${g.trading.burstSells[i].wallets} of these sellers, with ${fmtSol(g.trading.burstSells[i].sol)}, ${g.trading.burstSells[i].wallets === 1 ? 'belongs' : 'belong'} to group ${g.id} (${g.level}).`).join('')),
      { sellers: b.sellers.length, seconds: b.end - b.start + 1, supplyPct: round(b.tok / supply * 100, 2), sol: round(b.sol, 1), mcapBefore: round(b.mcapBefore, 0), mcapAfter: round(b.mcapAfter, 0), groupSellers: sum(Object.values(byGroup), x => x), ...(named.length ? { groupSellersByGroup: byGroup } : {}), afterPeak: b.afterPeak !== false,
        ...(sig && sig.di === i ? { fundingFoundSellers: sig.found } : {}),
        ...(b.buyers ? { buyers: b.buyers, buySol: round(b.buySol, 1) } : {}), ...(rt ? { roundTripWallets: rt } : {}),
        ...(b.mcapMinuteAfter ? { mcapMinuteAfter: round(b.mcapMinuteAfter, 0) } : {}), ...(b.mcapLater ? { mcapLater: round(b.mcapLater, 0) } : {}),
        ...(b.fallenFromPeakPct != null ? { fallenFromPeakPct: round(b.fallenFromPeakPct, 1) } : {}), boughtBack: !!b.boughtBack,
        ...(b.timesUsual != null ? { timesUsualX: round(b.timesUsual, 2) } : {}),
        ...(b.afterSource === 'next_trade' ? { afterLagSec: b.afterLagSec } : {}), ...(b.arbRows ? { arbTrades: b.arbRows } : {}) },
      b.sellers.slice(0, 5).map(s => ({ label: 'sell by ' + s.w, sig: s.sigs[0] })), gs && gs.wallets ? main.id : null);
  }
  // the steepest one-minute falls, with who sold in them and the dump rule in words
  for (const [i, cl] of (market.cliffs || []).entries()) {
    const t = stamp();
    const top = cl.sellers[0] || null;
    const share = top && cl.sol ? top.sol / cl.sol * 100 : null;
    const parts = [`In the minute from ${t(cl.t)} the market cap fell ${fmtPct(cl.fallPct)}, from ${fmtUsd(cl.fromMcap)} to ${fmtUsd(cl.toMcap)} (one-minute closes).`];
    // the sellers are net sellers, the buyers every wallet that bought: a wallet that bought back what it
    // sold is in the buying and not in the selling, which the text says so the buying never looks odd
    const rtc = cl.roundTrips || 0;
    parts.push(cl.sellersTotal
      ? `${plural(cl.sellersTotal, 'wallet')} sold ${fmtPct(cl.tok / supply * 100)} of the supply for ${fmtSol(cl.sol)} in ${plural(cl.trades, 'sell')}${cl.buyers ? `, while ${plural(cl.buyers, 'wallet')} bought for ${fmtSol(cl.buySol)}` : ''}.` +
        (rtc ? ` ${plural(rtc, 'wallet')} that bought back what ${rtc === 1 ? 'it' : 'they'} sold in that minute ${rtc === 1 ? 'is' : 'are'} counted among the buyers, not the sellers.` : '')
      : `Nobody sold this token for SOL or a stablecoin in that minute${cl.buyers ? `; ${plural(cl.buyers, 'wallet')} bought` : ''}.`);
    const rl = cl.relayed || [];
    if (rl.length) {
      const tot = sum(rl, x => x.sol);
      parts.push(`${rl.length === 1 ? `One of the sellers, ${rl[0].w}, is` : `${listing(rl.map(x => x.w))} are`} ${rl.length === 1 ? 'a relayer that sends' : 'relayers that send'} trades for other wallets: ${fmtSol(tot)} of these sells (${plural(sum(rl, x => x.trades), 'sell')}) went through ${rl.length === 1 ? 'it' : 'them'} for wallets that are not identified, so ${rl.length === 1 ? 'it is' : 'they are'} not counted among the biggest sellers below.`);
    }
    if (top) parts.push(`The biggest seller${rl.length ? ' of its own tokens' : ''}, ${top.w}, sold ${fmtSol(top.sol)}${share != null ? ` (${fmtPct(share)} of the selling in that minute)` : ''}${top.label ? `; it is labelled "${top.label.name}"` : ''}.`);
    if (cl.summary) parts.push(cl.summary);
    // how many of the minute's sellers the group holds, unless the summary already counted them all
    // among the biggest sellers
    const inTop = cl.tie?.group ? cl.sellers.filter(s => s.group === cl.tie.group).length : 0;
    if (cl.tie?.group && cl.groupSellers?.[cl.tie.group] >= 2) {
      const big = cl.groupBigSellers?.[cl.tie.group];
      const thin = big != null && big < cl.groupSellers[cl.tie.group];
      if (cl.groupSellers[cl.tie.group] > inTop || thin) parts.push(`${plural(cl.groupSellers[cl.tie.group], 'seller')} in that minute belong to group ${cl.tie.group}${thin ? ` (${big === 0 ? 'none' : fmtN(big)} of them for ${CRASH_SELL_MIN_SOL} SOL or $${CRASH_SELL_MIN_USD} or more)` : ''}.`);
    }
    else if (cl.tie?.links) parts.push(`${plural(cl.tie.links, 'on-chain link')} ${cl.tie.links === 1 ? 'ties' : 'tie'} sellers of that minute to each other (see the link findings).`);
    const bs = cl.busiestSecond;
    // every burst of selling that overlaps the minute: those inside it first, then one that began before
    // it or ran on after it, which the text says
    const held = (cl.bursts || (cl.burst != null ? [cl.burst] : [])).map(j => market.bursts[j]).filter(Boolean)
      .map(b => ({ b, inside: b.start >= cl.t && b.end <= cl.t + 59 })).sort((x, y) => y.inside - x.inside || x.b.start - y.b.start);
    if (held.length) {
      const what = held.map(({ b, inside }, j) => `${j ? 'the one' : 'the burst of selling'} at ${t(b.start)}${inside ? '' : b.start < cl.t ? `, which began ${dur(cl.t - b.start)} before the minute` : ', which ran on past the minute'}`);
      parts.push(`This minute holds ${what.length > 1 && !held[0].inside ? what.join(', and ') : listing(what)}.`);
    }
    else if (bs) {
      const x = cl.timesUsual;
      const miss = [];
      if (!(x >= 4)) miss.push(`selling in its busiest second, ${fmtUsd(bs.usd)}, was ${x != null ? `${x}x` : 'not comparable with'} the usual busiest seconds (${fmtUsd(cl.usualUsd)}); the dump rule needs 4x`);
      if (bs.sellers < 5) miss.push(`${plural(bs.sellers, 'wallet')} sold in that second; the dump rule needs 5 sellers`);
      parts.push(miss.length ? `No burst of selling was found in it: ${miss.join(', and ')}.`
        : `Its busiest second held ${fmtUsd(bs.usd)} of selling by ${plural(bs.sellers, 'wallet')}, ${x}x the usual busiest seconds, but the price did not fall 20% across those seconds, so the dump rule did not count it.`);
    }
    if (cl.afterPeak === false) parts.push(`This came before the peak market cap at ${t(market.peak.t)}, so it is not the crash.`);
    // a minute under the cliff floor: after the crash, not counted as a crash event
    const late = cl.afterPeak !== false && cl.crashEvent === false;
    if (late) parts.push(`This came after the crash: it sold ${fmtSol(cl.sol)}, under ${CLIFF_EVENT_PCT}% of the ${fmtSol(cl.biggestEventSol)} of the biggest crash event, so it is not counted as a crash event and none of its sellers counts as a crash seller for it.`);
    const tracedTop = cl.sellers.filter(s => s.traced).length;
    add(late ? 'info' : cl.tie?.level || 'info', 'cliff_' + i, `Market cap fell ${fmtPct(cl.fallPct)} in one minute${late ? ', after the crash' : ''}`, parts.join(' '),
      { t: cl.t, fallPct: round(cl.fallPct, 2), mcapBefore: round(cl.fromMcap, 0), mcapAfter: round(cl.toMcap, 0), sellers: cl.sellersTotal, sol: round(cl.sol, 1), supplyPct: round(cl.tok / supply * 100, 2),
        buyers: cl.buyers, buySol: round(cl.buySol, 1), ...(top ? { biggestSellerSol: round(top.sol, 2), biggestSellerPct: round(share, 1) } : {}),
        ...(bs ? { busiestSecondUsd: round(bs.usd, 0), busiestSecondSellers: bs.sellers } : {}), usualUsd: round(cl.usualUsd, 0), ...(cl.timesUsual != null ? { timesUsualX: cl.timesUsual } : {}),
        groupSellers: cl.tie?.group ? cl.groupSellers[cl.tie.group] : Math.max(0, ...Object.values(cl.groupSellers || {})), tracedSellers: tracedTop, afterPeak: cl.afterPeak !== false,
        ...(late ? { crashEvent: false, biggestEventSol: rSol(cl.biggestEventSol) } : {}),
        ...(rl.length ? { relayedSol: round(sum(rl, x => x.sol), 2) } : {}) },
      cl.sellers.map(s => ({ label: 'sell by ' + s.w, sig: s.sigs[0] })).filter(e => e.sig),
      cl.tie?.group || null);
  }
  // a crash with no lasting burst and no cliff at or after the peak: the fall from the peak to its low,
  // who sold in it, and that no wallet counts as a crash seller in it
  const fall = market.fallAfterPeak;
  if (fall) {
    const t = stamp();
    const top = fall.sellers[0] || null;
    const share = top && fall.sol ? top.sol / fall.sol * 100 : null;
    const rl = fall.relayed || [];
    // over hours the same wallets trade both ways: all selling and all buying are given, then the wallets
    // that sold and did not buy back what they sold, of which the biggest are named
    const parts = [`From its peak at ${t(fall.fromT)} the market cap fell ${fmtPct(fall.fallPct)} in ${dur(fall.seconds)}, from ${fmtUsd(fall.fromMcap)} to ${fmtUsd(fall.toMcap)} at ${t(fall.toT)} (one-minute closes).`];
    parts.push(fall.sellersTotal
      ? `In that time ${plural(fall.sellersTotal, 'wallet')} sold for ${fmtSol(fall.sol)} in ${plural(fall.trades, 'sell')}${fall.buyers ? `, and ${plural(fall.buyers, 'wallet')} bought for ${fmtSol(fall.buySol)}${fall.buyTrades ? ` in ${plural(fall.buyTrades, 'buy')}` : ''}` : ''}; ` +
        ((ns, st) => (st === 1 ? (ns ? 'the seller did not buy back what it sold' : 'the seller bought back what it sold')
          : ns === st ? 'none of the sellers bought back what they sold' : ns === 0 ? 'every seller bought back what it sold'
            : `${fmtN(ns)} of the sellers did not buy back what they sold`))(fall.netSellers ?? 0, fall.sellersTotal) + '.'
      : `Nobody sold this token for SOL or a stablecoin in that time${fall.buyers ? `; ${plural(fall.buyers, 'wallet')} bought` : ''}.`);
    if (rl.length) parts.push(`${rl.length === 1 ? `One of the sellers, ${rl[0].w}, is` : `${listing(rl.map(x => x.w))} are`} ${rl.length === 1 ? 'a relayer that sends' : 'relayers that send'} trades for other wallets: ${fmtSol(sum(rl, x => x.sol))} of these sells went through ${rl.length === 1 ? 'it' : 'them'} for wallets that are not identified, so ${rl.length === 1 ? 'it is' : 'they are'} not counted among the biggest sellers below.`);
    const ns = fall.netSellers ?? fall.sellers.length;
    if (top) parts.push(`${ns === 1 ? 'That seller' : `Of the ${fmtN(ns)} sellers that did not buy back, the biggest${rl.length ? ' that sold its own tokens' : ''}`}, ${top.w}, sold ${fmtSol(top.sol)}${share != null ? ` (${fmtPct(share)} of all selling in that time)` : ''}${top.label ? `; it is labelled "${top.label.name}"` : ''}.`);
    if (fall.summary && top) parts.push(fall.summary);
    if (fall.tie?.group && fall.groupSellers?.[fall.tie.group] >= 2) parts.push(`${plural(fall.groupSellers[fall.tie.group], 'seller')} in that time belong to group ${fall.tie.group}.`);
    const st = fall.steepest;
    if (st && st.fallPct > 0) parts.push(`The steepest one-minute fall in that time was ${fmtPct(st.fallPct)}, from ${fmtUsd(st.fromMcap)} to ${fmtUsd(st.toMcap)} in the minute from ${t(st.t)}.`);
    parts.push('No lasting burst of selling and none of the 3 steepest one-minute falls of 30% or more came at or after the peak: no fall after the peak met the crash rules, so no wallet counts as a crash seller.');
    add('info', 'fall_after_peak', `Market cap fell ${fmtPct(fall.fallPct)} after its peak`, parts.join(' '),
      { fromT: fall.fromT, toT: fall.toT, seconds: fall.seconds, fallPct: round(fall.fallPct, 2), mcapBefore: round(fall.fromMcap, 0), mcapAfter: round(fall.toMcap, 0),
        sellers: fall.sellersTotal, sellTrades: fall.trades, sol: round(fall.sol, 1), buyers: fall.buyers, buySol: round(fall.buySol, 1), ...(fall.buyTrades ? { buyTrades: fall.buyTrades } : {}),
        netSellers: fall.netSellers ?? null,
        ...(top ? { biggestSellerSol: round(top.sol, 2), biggestSellerPct: round(share, 1) } : {}),
        ...(st ? { steepestFallPct: round(st.fallPct, 2), steepestT: st.t } : {}),
        tracedSellers: fall.sellers.filter(s => s.traced).length, crashSellerWallets: 0 },
      fall.sellers.map(s => ({ label: 'sell by ' + s.w, sig: s.sigs[0] })).filter(e => e.sig));
  }
  if (dataQuality.burstAnomalousTrades > 0) add('info', 'hidden_trades', 'Dump trades hidden by default',
    `CoinGecko marks ${dataQuality.burstAnomalousTrades} of the ${dataQuality.burstTrades} trades in the largest burst of selling as anomalous and leaves them out unless include_anomalous=true is passed. Without them the burst shows ${fmtSol(dataQuality.burstSolWithout)} of selling instead of ${fmtSol(dataQuality.burstSolWith)}. This agent always includes them.`,
    { anomalous: dataQuality.burstAnomalousTrades, trades: dataQuality.burstTrades, solWithout: round(dataQuality.burstSolWithout, 1), solWith: round(dataQuality.burstSolWith, 1) }, []);
  // pump.fun pays a creator's fees from all its tokens into one vault per creator wallet (bonding curve
  // and PumpSwap alike), and a claim empties that vault: it cannot be split by token. The dev's other
  // launches made before its last claim send their creator fees to the same vault, so a claim mixes
  // them; when the dev's earlier history was not read to its start, older tokens may exist too.
  const devVault = devVaultMix(c);
  const vaultNote = token.isPump ? ' On pump.fun one claim collects the creator fees of every token that names the wallet as its creator, so part of it can come from other tokens' +
    (devVault.others ? `; the dev created ${plural(devVault.others, 'other pump.fun token')} before its last claim in the transactions read${devVault.complete ? '' : ', and possibly older ones'}, and their fees go to the same vault.` : devVault.complete ? '.' : '; older tokens of the dev, before the transactions read, would pay into the same vault.') : '';
  if (dev?.feeClaims?.length) {
    const t = stamp();
    const claims = dev.feeClaims, tot = sum(claims, x => x.sol), firstC = claims[0];
    const complete = dev.feeClaimsComplete !== false;
    // the dump is the first lasting burst after the peak; a later one that came after the claim is named
    // too, so the claim never reads as if it followed the whole crash
    const later = dump ? market.bursts.find(b => b !== dump && b.afterPeak && !b.boughtBack && b.start > firstC.time) : null;
    // a function: its times come after the claim's own, the first time of the text, which names its day
    const after = () => (dump && firstC.time >= dump.end
      ? (firstC.time - dump.end < 1 ? ', in the last second of the crash' : `, ${dur(firstC.time - dump.end)} after the crash`) +
        (later ? ` (the burst of selling at ${t(dump.start)}) and ${dur(later.start - firstC.time)} before the burst of selling at ${t(later.start)}` : '')
      : '');
    // what the dev sent out of a claim in the same transaction: passed on when it sent most of the claim
    // (never more than the claim counts as passed on), a payment out of the claim when less
    const outOf = claims.filter(x => x.paidOut != null && (x.forwarded || []).length).map(x => {
      const sent = sum(x.forwarded, f => f.sol);
      const passedSol = Math.min(sent, Math.max(0, x.sol - Math.max(x.kept || 0, 0)));
      return { x, sent, passedSol, passedOn: passedSol >= 0.5 * x.sol };
    });
    const passed = outOf.filter(o => o.passedOn);
    // the lead is written first, so the first time in the text is the one that names its day
    // with the reading cut short, one claim found is still one claim: "claimed 0.37 SOL ... at", and
    // the sentence on where the reading stopped says later claims are not counted
    const lead = complete
      ? `The dev wallet claimed ${fmtSol(tot)} of creator fees ${claims.length > 1 ? `in ${claims.length} claims; the first, ${fmtSol(firstC.sol)}, at` : 'at'} ${t(firstC.time)}${after()}.`
      : ((claims.length > 1
        ? `The dev wallet claimed at least ${fmtSol(tot)} of creator fees in ${fmtN(claims.length)} or more claims; the first, ${fmtSol(firstC.sol)}, at ${t(firstC.time)}${after()}.`
        : `The dev wallet claimed ${fmtSol(tot)} of creator fees at ${t(firstC.time)}${after()}.`) +
        (dev.sweep?.lastTime ? ` The dev wallet's transactions were read up to ${t(dev.sweep.lastTime)}; later claims in the window are not counted.`
          : claims.length > 1 ? '' : ' Its transactions were not read to the end of the window, so later claims are not counted.'));
    const fw = x => listing(x.forwarded.slice(0, 2).map(f => `${fmtSol(f.sol)} to ${f.to}`));
    const passedNote = outOf.length ? ' ' + outOf.slice(0, 2).map(({ x, sent, passedOn }) => passedOn
      ? `In the claim at ${t(x.time)} the fee vaults paid out ${fmtSol(x.paidOut)}, and in the same transaction the dev wallet sent ${fw(x)}, ${sent > x.sol + 0.005 ? 'more than the claim, so it also spent SOL of its own' : `keeping ${x.kept >= 0.005 ? fmtSol(x.kept) : 'less than 0.01 SOL'}`}.`
      : `In the claim at ${t(x.time)} the dev wallet paid ${fw(x)} in the same transaction, ${fmtPct(sent / x.sol * 100)} of the ${fmtSol(x.sol)} claimed, and kept ${fmtSol(Math.max(0, x.kept))}.`).join(' ') : '';
    add('fact', 'creator_fees', 'Creator fees claimed', lead + passedNote + vaultNote,
      { sol: round(tot, 2), claims: claims.length, firstSol: round(firstC.sol, 2), complete, ...(passed.length ? { passedOnSol: round(sum(passed, o => o.passedSol), 4) } : {}), ...(outOf.length > passed.length ? { paidOutOfClaimsSol: round(sum(outOf.filter(o => !o.passedOn), o => o.sent), 4) } : {}) },
      [...claims.slice(0, 4).map(x => ({ label: 'fee claim', sig: x.sig })), ...outOf.slice(0, 2).flatMap(o => o.x.forwarded.slice(0, 1).map(f => ({ label: o.passedOn ? 'claimed fees passed on to' : 'paid out of the claim to', addr: f.to })))]);
  }
  if (dev && dev.feeRecipient && dev.feeRecipient !== dev.addr) {
    const t = stamp();
    const r = dev.feeRecipientSweep;
    const claims = r?.feeClaims || [], tot = sum(claims, x => x.sol);
    // a program account (off the curve, such as the pump.fun holder rewards account) has no key: no one
    // claims for it; what came to it was sent by others, and it can pay out to the token's holders
    const pda = r?.onCurve === false;
    const pay = r?.holderPayouts || null;
    const lead = pda
      ? `CoinGecko lists ${dev.feeRecipient} as the creator fee recipient. It is a program account, not a wallet: it has no key, so no one signs a claim for it.`
      : `CoinGecko lists ${dev.feeRecipient} as the creator fee recipient, a different wallet from the creator ${dev.addr}.`;
    let rest;
    if (!r) rest = ' Its transactions could not be read, so its fee claims are not known.';
    else if (pda) {
      const got = !claims.length ? (r.complete ? ` It received no creator fees in the window (${plural(r.txsChecked, 'transaction')} read).` : ` No creator fees reached it in the ${plural(r.txsChecked, 'transaction')} read, up to ${t(r.lastTime)}.`)
        : ` It received ${r.complete ? '' : 'at least '}${fmtSol(tot)} of creator fees in ${plural(claims.length, 'transfer')} that other wallets signed, the first at ${t(claims[0].time)}.`;
      const out = pay ? ` It paid out ${fmtSol(pay.sol)} to the token's holders in ${plural(pay.n, 'DistributeFeeToHolders transaction')}.` : '';
      const upTo = claims.length && !r.complete ? ` Its transactions were read up to ${t(r.lastTime)}.` : '';
      add('fact', 'fee_recipient', 'Creator fee recipient', lead + got + out + upTo,
        { sol: round(tot, 2), transfers: claims.length, ...(pay ? { paidOutSol: round(pay.sol, 2), payouts: pay.n } : {}), complete: !!r.complete },
        [{ label: 'fee recipient (program account)', addr: dev.feeRecipient }, ...claims.slice(0, 3).map(x => ({ label: 'fee transfer', sig: x.sig })), ...(pay ? [{ label: 'payout to holders', sig: pay.sig }] : [])]);
    }
    else if (claims.length) rest = r.complete
      ? ` It claimed ${fmtSol(tot)} of creator fees ${claims.length > 1 ? `in ${claims.length} claims; the first at` : 'at'} ${t(claims[0].time)}.`
      : ` It claimed at least ${fmtSol(tot)} of creator fees in ${fmtN(claims.length)} or more claims; its transactions were read up to ${t(r.lastTime)}.`;
    else rest = r.complete ? ` It made no creator fee claim in the window (${plural(r.txsChecked, 'transaction')} read).` : ` No creator fee claim was found in the ${plural(r.txsChecked, 'transaction')} read, up to ${t(r.lastTime)}.`;
    const recipientNote = token.isPump ? ' On pump.fun one claim collects the creator fees of every token that names the wallet as its creator, so part of it can come from other tokens.' : '';
    if (!pda) add('fact', 'fee_recipient', 'Creator fee recipient', lead + rest + (claims.length ? recipientNote : ''),
      { sol: round(tot, 2), claims: claims.length, complete: !!r?.complete },
      [{ label: 'fee recipient', addr: dev.feeRecipient }, ...claims.slice(0, 4).map(x => ({ label: 'fee claim', sig: x.sig }))]);
  }
  for (const [i, s] of (dev?.feeShares || []).entries()) {
    const t = stamp();
    const claims = s.claims || [], tot = sum(claims, x => x.sol);
    add('fact', i ? `fee_share_${i}` : 'fee_share', 'Creator fees paid to another address',
      `At ${t(s.time)} the dev wallet named ${s.addr} to receive ${s.bps / 100}% of this token's creator fees (pump.fun fee sharing).` +
      (s.read === false ? ' The transactions of that address could not be read, so the fees it received are not known.'
        : claims.length ? ` That address received ${s.complete === false ? 'at least ' : ''}${fmtSol(tot)} of creator fees in ${plural(claims.length, 'payout')} in the window, the first at ${t(claims[0].time)}.`
          : ' No fee payout to it was found in the window.'),
      { sharePct: s.bps / 100, sol: round(tot, 2), claims: claims.length, complete: s.complete !== false },
      [{ label: 'fee sharing update signed by the dev', sig: s.sig }, { label: 'fee shareholder', addr: s.addr }, ...claims.slice(0, 3).map(x => ({ label: 'fee payout', sig: x.sig }))],
      devGroup ? devGroup.id : null);
  }
  if (main && main.returned.length) {
    const r = main.returned;
    const noSell = r.filter(x => x.afterSell === false).length;
    add(main.level, 'money_returned', 'Money sent back to the funder',
      `${plural(r.length, 'wallet')} of the group sent ${fmtSol(sum(r, x => x.sol))} back to the wallets that funded ${r.length === 1 ? 'it' : 'them'} (${r.length === 1 ? 'its' : 'their'} own funding source or relay, or a funding source of the group)` +
      (noSell === r.length ? ` with no sell of this token in the window`
        : noSell ? `, each after its last sell, except ${noSell === 1 ? 'one wallet that sold' : `${fmtN(noSell)} wallets that sold`} none of this token in the window`
          : ` after ${r.length === 1 ? 'its' : 'their'} last sell`) +
      ((rl => (!rl ? '' : r.length === 1 ? ', through pass-through relay wallets' : `, ${rl === r.length ? (rl === 2 ? 'both' : 'all of them') : `${fmtN(rl)} of the ${fmtN(r.length)}`} through pass-through relay wallets`))(r.filter(x => x.relays.length).length)) + '.',
      { wallets: r.length, sol: round(sum(r, x => x.sol), 1), viaRelaysWallets: r.filter(x => x.relays.length).length },
      r.slice(0, 6).map(x => ({ label: `return from ${x.w}`, sig: x.sig })), main.id);
  }
  if (main) {
    const take = main.totalTakeSol;
    // the net, the fees and the total at one precision, so the parts add up as shown
    const [netS, feeS, takeS] = main.feeSol ? fmtSolSum(main.trading.netSol, main.feeSol, take) : [fmtSol(main.trading.netSol), '', fmtSol(take)];
    const sd = main.feeSol ? solSumDigits(main.trading.netSol, main.feeSol, take) : null;
    // the dev named addresses to receive all of this token's creator fees at its create: its own claims
    // hold none of them and are not counted (see feesAllShared), only the payouts to those addresses
    const shared = feesAllShared(dev) && !main.devFeeSol && main.shareFeeSol > 0;
    const shareTo = (dev?.feeShares || []).filter(s => s.bps > 0 && (s.claims || []).length).map(s => s.addr);
    const upTo = !!main.feeSol && token.isPump && (shared || devVault.mixed);
    add(main.level, 'group_pnl', 'What the group made',
      `Trading result of the ${fmtN(main.members.length)} wallets of group ${main.id}: ${fmtSol(main.trading.solOut)} received from sells against ${fmtSol(main.trading.solIn)} spent on buys, net ${netS}` +
      (!main.feeSol ? ''
        : shared ? `, plus up to ${feeS} of creator fees paid out to ${listing(shareTo)}, ${shareTo.length === 1 ? 'the address' : 'the addresses'} the dev named at the create to receive all of this token's creator fees (a payout can also hold the fees of other tokens that name ${shareTo.length === 1 ? 'it' : 'them'}); the dev's own claims hold none of this token's fees and are not counted: up to ${takeS} in total`
        : upTo ? `, plus up to ${feeS} of creator fees (one pump.fun claim also collects the fees of the dev's other tokens): up to ${takeS} in total`
        : `, plus ${feeS} of creator fees: ${takeS} in total`) +
      (solUsdNow ? ` (about ${fmtUsd(take * solUsdNow)} at the current SOL price of ${fmtUsd(solUsdNow)}).` : '.') +
      ' Only SOL-paired trades are counted; fees and tips are not subtracted, and wallets outside the group that the same funder paid (for example for fake volume) are not netted.',
      { solOut: round(main.trading.solOut, 1), solIn: round(main.trading.solIn, 1), netSol: rSol(main.trading.netSol, sd), feeSol: rSol(main.feeSol, sd), takeSol: rSol(take, sd), takeUsd: solUsdNow ? round(take * solUsdNow, 0) : null, solUsd: round(solUsdNow, 2), ...(upTo ? { feeUpperBound: true } : {}), ...(shared ? { feeShareOnly: true } : {}) }, [], main.id);
  }
  if (volume && volume.sampleSize) {
    const t = stamp();
    const who = `${fmtN(volume.population)} small wallets (6 trades or fewer, not counting wallets traced for other roles) first traded between ${t(volume.activeStart)} and ${t(volume.activeEnd)} and made ${fmtPct(volume.smallWalletVolumePct ?? 0)} of that period's volume.`;
    const nums = { population: volume.population, sampled: volume.sampleSize, fundingFoundWallets: volume.fundingFound, linked: volume.linked, estimateWallets: volume.estimate, ciLowWallets: volume.ciLow, ciHighWallets: volume.ciHigh, smallWalletVolumePct: round(volume.smallWalletVolumePct, 1), testable: volume.testable };
    const sf = volume.sharedFunder;
    if (sf) Object.assign(nums, { sharedFunder: sf.addr, sharedFunderWallets: sf.wallets, sharedFunderEstimateWallets: sf.estimate, sharedFunderCiLowWallets: sf.ciLow, sharedFunderCiHighWallets: sf.ciHigh });
    // one unlabelled address that funded a large share of the sample, outside every proven or likely group
    const shared = sf ? ` One address, ${sf.addr}, funded ${fmtN(sf.wallets)} of the ${fmtN(sf.of)} sampled wallets: about ${fmtN(sf.estimate)} small wallets in total (95% range ${fmtN(sf.ciLow)} to ${fmtN(sf.ciHigh)}), a lower bound, because a sampled wallet whose funder was not found counts as not funded by it. It carries no known label, was not a very busy address when it paid, and is not in a proven or likely group of this case, so these wallets are not counted as a group's.` : '';
    const sfEv = sf ? sf.examples.map(x => ({ label: `funding of sampled wallet ${x.w} by ${sf.addr}`, sig: x.sig })) : [];
    if (!volume.testable) {
      add('info', 'fake_volume', 'Where the small-wallet volume came from',
        `${who} Funding was found for ${fmtN(volume.fundingFound)} of ${fmtN(volume.sampleSize)} randomly sampled wallets, but with no proven or likely group there is nothing to test them against, so the share is not testable.${shared}`, nums, sfEv);
    } else if (!volume.fundingFound) {
      add('info', 'fake_volume', 'Where the small-wallet volume came from',
        `${who} Funding was found for none of the ${fmtN(volume.sampleSize)} randomly sampled wallets, so the share funded by the group cannot be estimated.`, nums, []);
    } else {
      add(volume.linked ? 'likely' : 'info', 'fake_volume', 'Where the small-wallet volume came from',
        `${who} In a random sample of ${fmtN(volume.sampleSize)}, funding was found for ${fmtN(volume.fundingFound)}, and ` +
        (volume.linked
          // the share over the whole sample: a lower bound (see volumeEstimate)
          ? `${fmtN(volume.linked)} of those ${volume.linked === 1 ? 'was' : 'were'} funded from a proven or likely group: about ${fmtN(volume.estimate)} of the ${fmtN(volume.population)} small wallets (95% range ${fmtN(volume.ciLow)} to ${fmtN(volume.ciHigh)}). Wallets whose funder was not found are not counted as funded by a group, so this is a lower bound.`
          // none linked: no estimate to give, only how many the sample cannot rule out
          : `none of those was funded from a proven or likely group; if the wallets whose funder was not found are like them, the 95% range for all ${fmtN(volume.population)} small wallets is ${fmtN(volume.ciLow)} to ${fmtN(volume.ciHigh)} such wallets. Wallets whose funder was not found are not counted.`) +
        shared,
        nums, [...volume.linkedWallets.slice(0, 4).map(x => ({ label: 'funding of sampled wallet ' + x.w, sig: x.sig })), ...sfEv]);
    }
  }
  const tf = dataQuality.traceFailures;
  const lgaps = linkStageGaps(dataQuality);
  if (tf && (tf.funding || tf.sweep || tf.skipped || tf.unknownHeads || tf.rangeBrokeOff || lgaps.length)) {
    const parts = [];
    if (tf.funding) parts.push(`${fmtN(tf.funding)} of ${fmtN(tf.selected)} funding traces failed`);
    if (tf.skippedFunding) parts.push(`${plural(tf.skippedFunding, 'funding trace')} ${tf.skippedFunding === 1 ? 'was' : 'were'} skipped because the RPC budget ran out`);
    if (tf.sweep) parts.push(`${fmtN(tf.sweep)} of ${fmtN(tf.sweepTargets)} traces of money sent out failed`);
    if (tf.skippedSweep) parts.push(`${plural(tf.skippedSweep, 'exit trace')} ${tf.skippedSweep === 1 ? 'was' : 'were'} skipped because the RPC budget ran out`);
    if (tf.unknownHeads) parts.push(`the activity of ${fmtN(tf.unknownHeads)} of ${plural(tf.candidateHeads, 'shared funder')} could not be checked`);
    if (tf.rangeBrokeOff) parts.push(`${plural(tf.rangeBrokeOff, 'read')} of a whole wallet's transactions in the window (the dev, the fee recipient or a fee shareholder) broke off on an RPC error, so ${tf.rangeBrokeOff === 1 ? 'its' : 'their'} fee claims and transfers after that point are not counted`);
    parts.push(...lgaps);
    const ld = dataQuality.linksDropped || {};
    add('info', 'trace_gaps', 'Traces that could not be completed',
      `${sentence(parts.join('; '))}. Wallets whose traces failed are left out of the grouping, a shared funder whose activity is unknown is not treated as an ordinary wallet, and a link that could not be checked is not used.`,
      { fundingFailedWallets: tf.funding || 0, sweepFailedWallets: tf.sweep || 0, skippedFundingWallets: tf.skippedFunding || 0, skippedSweepWallets: tf.skippedSweep || 0, selectedWallets: tf.selected || 0, unknownFunderWallets: tf.unknownHeads || 0, sharedFunderWallets: tf.candidateHeads || 0, unknownLinks: ld.unknown || 0, uncheckedLaunchLinks: ld.unchecked || 0 }, []);
  }
  if (!main || !(main.devIn || main.material)) {
    const gaps = missingEvidence(c);
    // what was tested, in words, so "no group" never claims more than the checks did
    const lc = dataQuality.linkChecks;
    const bundleChecked = ((dataQuality.jitoLookups || 0) > 0 || (c.bundles || []).length > 0) && lc?.bundles?.create !== 'failed';
    const oversellRan = !lc || (lc.oversell?.ran !== false && !lc.skipped);
    const exitsRan = !tf || !tf.sweepTargets || (tf.sweep || 0) + (tf.skippedSweep || 0) < tf.sweepTargets;
    const fundingRan = !tf || !tf.selected || tf.traced == null || tf.traced > 0;
    const checks = ['signed a transaction together',
      ...(bundleChecked ? ['landed in one Jito bundle or were placed right after the create transaction'] : []),
      ...(oversellRan ? ['sold or moved tokens for each other'] : []),
      ...(exitsRan ? ['sent their SOL to each other or to the same quiet address after selling'] : []),
      'traded in the same slots again and again',
      ...(fundingRan ? ['share a funding source that meets the rules (3 or more wallets funded through pass-through relays, 5 or more funded within a minute or by one ordinary wallet, 3 or more funded with the same amount within a minute)'] : [])];
    const tested = `${checks.slice(0, -1).join(', ')}, or ${checks.at(-1)}`;
    const busy = (c.busyFunders || []).filter(b => b.activity && b.activity.busy);
    const unknown = (c.busyFunders || []).filter(b => !b.activity);
    const extra = [], first = [];
    // every proven or likely group, not only the first: none of them explains the fall here. They come
    // before "Apart from that group, none of the traced wallets ...", which points back to them. When
    // the launch is not in the trades read, what a group held at launch is not known and is not claimed.
    const strong = groups.filter(g => g.level !== 'weak');
    if (strong.length) {
      const ids = strong.map(g => `${g.id} (${g.level}, ${plural(g.members.length, 'wallet')})`);
      const one = strong.length === 1;
      const launchKnown = market.earlyEnd != null;
      const why = market.launchT == null ? 'the launch time is not known'
        : W.from != null && market.launchT < W.from ? 'the token was created before the analysed window' : 'the launch is outside the analysed window';
      const unknownNote = launchKnown ? '' : `; what ${one ? 'it' : 'they'} held at launch is not known, because ${why}`;
      first.push(one
        ? (launchKnown
          ? `Group ${ids[0]} is tied on chain, but it does not include the dev, fewer than ${CRASH_SELLERS_MIN} of its wallets sold in the crash, and it held under ${LAUNCH_SHARE_MIN}% of the supply at launch, so it does not meet the rules for a group behind the token's fall.`
          : `Group ${ids[0]} is tied on chain, but it does not include the dev and fewer than ${CRASH_SELLERS_MIN} of its wallets sold in the crash, so it does not meet the rules for a group behind the token's fall${unknownNote}.`)
        : (launchKnown
          ? `Groups ${listing(ids)} are tied on chain, but none of them includes the dev, has ${CRASH_SELLERS_MIN} or more wallets that sold in the crash, or held ${LAUNCH_SHARE_MIN}% or more of the supply at launch, so they do not meet the rules for a group behind the token's fall.`
          : `Groups ${listing(ids)} are tied on chain, but none of them includes the dev or has ${CRASH_SELLERS_MIN} or more wallets that sold in the crash, so they do not meet the rules for a group behind the token's fall${unknownNote}.`));
      const sold = strong.filter(g => (g.crashSellers || 0) > 0);
      if (sold.length) first.push(`${listing(sold.map(g => `${plural(g.crashSellers, 'wallet')} of group ${g.id}`))} sold in the crash.`);
    }
    if (busy.length) extra.push(`${plural(busy.length, 'shared funding address', 'shared funding addresses')} ${busy.length === 1 ? 'was a very busy address' : 'were very busy addresses'} (an exchange or a service pays many people) and ${busy.length === 1 ? 'links' : 'link'} nobody: ${listing(busy.slice(0, 3).map(b => `${b.addr} (${plural(b.wallets, 'traced wallet')}, ${busyText(b.activity)})`))}${busy.length > 3 ? ` and ${fmtN(busy.length - 3)} more` : ''}.`);
    if (unknown.length && !gaps.length) extra.push(`The activity of ${plural(unknown.length, 'shared funding address', 'shared funding addresses')} could not be checked, so ${unknown.length === 1 ? 'it links' : 'they link'} nobody.`);
    const weakN = groups.filter(g => g.level === 'weak').length;
    if (weakN) extra.push(`${plural(weakN, 'weak group')} ${weakN === 1 ? 'shares' : 'share'} only an ordinary funder, which is not enough to call ${weakN === 1 ? 'it' : 'them'} one operator.`);
    // links outside every group (see the link findings) are named in the same sentence as "none of the
    // traced wallets ...", so it never reads as if no such link was found
    const isTraced = w => !!c.wallets?.[w];
    const loose = caseLinks.filter(l => !l.group);
    const outside = loose.filter(l => !isTraced(l.a) || !isTraced(l.b)).length;
    const between = loose.length - outside;
    const OUT = 'a traced wallet to a wallet outside the traced set', IN = 'traced wallets that are in no group together';
    // "; the only other link found ties ...", "; the 3 other links found all tie ..."
    const other = strong.length ? 'other ' : '';
    const onlyLinks = loose.length === 1 ? `; the only ${other}link found` : `; the ${fmtN(loose.length)} ${other}links found`;
    const looseNote = !loose.length ? ''
      : !between ? `${onlyLinks} ${outside === 1 ? 'ties' : 'all tie'} ${OUT} (see the link findings), which makes no group of two traced wallets`
        : !outside ? `${onlyLinks} ${between === 1 ? 'joins' : 'all join'} ${IN} (see the link findings)`
          : `${onlyLinks} (see the link findings) are these: ${fmtN(outside)} ${outside === 1 ? 'ties' : 'tie'} ${OUT}, and ${fmtN(between)} ${between === 1 ? 'joins' : 'join'} ${IN}`;
    const tail = extra.length ? ' ' + extra.join(' ') : '';
    const head = first.length ? first.join(' ') + ' ' : '';
    const nums = { busyFunderWallets: busy.length, weakGroups: weakN, linksOutsideGroups: outside, ...(between ? { linksBetweenUngroupedWallets: between } : {}), crashSellerWallets: sum(strong, g => g.crashSellers || 0) };
    const who = strong.length ? `Apart from ${strong.length === 1 ? 'that group' : 'those groups'}, none of the` : 'None of the';
    if (gaps.length) add('info', 'no_group', 'No coordinated group found in what could be checked',
      `${head}${who} wallets that could be traced ${tested}${looseNote}, but the check is incomplete: ${gaps.join('; ')}. This is evidence neither way.${tail}`, nums, []);
    else add('info', 'no_group', main ? 'No group tied to the dev or the crash' : 'No coordinated group found',
      `${head}${who} traced wallets ${tested}${looseNote}.${tail} This is not proof that the token is safe: wallets funded from exchanges or older wallets cannot be linked this way.`, nums, []);
  }
  return F;
}

// The burst a signal verdict names: the first lasting burst of selling at or after the peak (not
// bought back), the proven or likely groups that hold its sellers (2 at most named, the stronger and
// larger first), and for how many of its sellers a funding trace found a payer. label goes into the
// verdict ("group G5 (likely) holds 2 of its 15 sellers with ..."), text into the burst's finding (the
// same statement as a sentence). A group with 3 or more sellers in it says how many of them sold the
// crash seller amount (0.1 SOL or $20), the count the rule uses. null when there is no such burst.
export function signalTie(c) {
  const bursts = c.market?.bursts || [];
  const d = bursts.find(b => (b.afterPeak ?? b.start >= c.market.peak.t) && !b.boughtBack);
  if (!d) return null;
  const di = bursts.indexOf(d);
  const n = d.sellers.length;
  const isRelayer = w => (c.wallets?.[w]?.roles || []).includes('relayer');
  const found = d.sellers.filter(s => c.wallets?.[s.w]?.funding?.main).length;
  const strong = (c.groups || []).filter(g => g.level !== 'weak');
  const inBurst = strong.map(g => ({ g, bs: g.trading?.burstSells?.[di] })).filter(x => x.bs?.wallets > 0)
    .sort((a, b) => (LEVEL_RANK[b.g.level] || 0) - (LEVEL_RANK[a.g.level] || 0) || b.bs.sol - a.bs.sol || cmp(a.g.id, b.g.id));
  const bigOf = g => { const m = new Set(g.members); return d.sellers.filter(s => m.has(s.w) && !isRelayer(s.w) && bigSell(s)).length; };
  const bigNote = g => (g.trading.burstSells[di].wallets >= CRASH_SELLERS_MIN ? ` (${fmtN(bigOf(g))} of them for ${CRASH_SELL_MIN_SOL} SOL or $${CRASH_SELL_MIN_USD} or more)` : '');
  const more = inBurst.length > 2 ? ` and ${plural(inBurst.length - 2, 'more group')} ${inBurst.length - 2 === 1 ? 'holds' : 'hold'} others` : '';
  // the share of the burst's SOL the named groups sold, so "fewer than the 3 crash sellers" never reads
  // as a small part of the selling
  const namedSol = sum(inBurst.slice(0, 2), x => x.bs.sol || 0);
  const solPct = d.sol > 0 ? fmtPct(namedSol / d.sol * 100) : null;
  const fewer = `fewer than the ${CRASH_SELLERS_MIN} crash sellers the rule needs${solPct ? ` (${solPct} of its SOL)` : ''}`;
  // in the burst's finding "its" would point at the group: the burst is named
  const fewerText = `fewer than the ${CRASH_SELLERS_MIN} crash sellers the rule needs${solPct ? ` (${solPct} of the burst's SOL)` : ''}`;
  // the label is short (the finding gives the rule in full): "group G1 (likely) holds 2 of its 15 sellers,
  // with 27.99 of its 35.67 SOL, fewer than the 3 crash sellers the rule needs (78.5% of its SOL)
  // (funding found for 2 of the 15)"
  const bare = x => fmtSol(x).replace(/ SOL$/, '');
  const foundOf = `funding found for ${found === 0 ? 'none' : fmtN(found)} of the ${fmtN(n)}`;
  const label = inBurst.length
    ? `${listing(inBurst.slice(0, 2).map(({ g, bs }) => `group ${g.id} (${g.level}) holds ${bs.wallets === 1 ? 'one' : fmtN(bs.wallets)} of its ${fmtN(n)} sellers${bigNote(g)}, with ${bare(bs.sol)} of its ${fmtSol(d.sol)}`))}${more}, ${fewer} (${foundOf})`
    : `no link found among its ${fmtN(n)} sellers (${foundOf})`;
  const foundText = `funding was found for ${found === 0 ? 'none' : fmtN(found)} of the ${fmtN(n)}`;
  const text = inBurst.length
    ? `${sentence(listing(inBurst.slice(0, 2).map(({ g, bs }) => `group ${g.id} (${g.level}) holds ${fmtN(bs.wallets)} of these ${fmtN(n)} sellers${bigNote(g)}, with ${fmtSol(bs.sol)} of the ${fmtSol(d.sol)}`)))}${more}, ${fewerText}; ${foundText}.`
    : `No link was found among these sellers: none of them belongs to a proven or likely group, and ${foundText}.`;
  return { d, di, found, inBurst, label, text, groupSolPct: d.sol > 0 ? round(namedSol / d.sol * 100, 2) : null };
}

// The verdict. Proven and likely come from the case's first group when it includes the dev or
// mattered to the token (CRASH_SELLERS_MIN or more of its wallets sold in the crash, or it held
// LAUNCH_SHARE_MIN% or more of the supply at launch). Otherwise missing evidence makes the case
// inconclusive; a crash with a lasting burst of selling at or after the peak is a signal; anything
// else is none. Bursts before the peak and bursts that were bought back never count.
// whether the case's main group sets the verdict (it includes the dev or mattered to the token)
const groupMatters = main => !!main && !!(main.devIn || (main.material ?? (main.roleCount?.dumper || 0) >= CRASH_SELLERS_MIN));
// whether no fall after the peak met the crash rules (no counted burst and no counted cliff), so no
// wallet can count as a crash seller; not known (false) for a market that lists no cliffs (a case
// written before cliffs were kept)
export const noCrashEvent = market => !!market && Array.isArray(market.bursts) && Array.isArray(market.cliffs) && crashEventList(market).length === 0;
export const NO_CRASH_EVENT_CLAUSE = 'no fall after the peak met the crash rules, so none of them counts as a crash seller';
// The pre-peak exit clause of the label: the verdict group's wallets that had sold out before the peak
// (prePeak, see prePeakOf), when their net on their own trades of this token was PRE_PEAK_EXIT_SOL or
// more. The amount has 2 decimals and thousands separators. null when it does not apply.
export const PRE_PEAK_EXIT_SOL = 10;
export const sol2 = x => Number(x).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export function prePeakClause(g) {
  const p = g?.prePeak;
  if (!p || !(p.soldOut >= 1) || !(p.netSol >= PRE_PEAK_EXIT_SOL)) return null;
  const M = p.members ?? g.members?.length ?? 0;
  return p.soldOut >= M
    ? `the group's ${fmtN(M)} wallets had all sold out before the peak, for a net ${sol2(p.netSol)} SOL on their trades`
    : `${fmtN(p.soldOut)} of the group's ${fmtN(M)} wallets had sold out before the peak, for a net ${sol2(p.netSol)} SOL on their trades`;
}
export function verdictFor(c) {
  const main = c.groups[0] && c.groups[0].level !== 'weak' ? c.groups[0] : null;
  const crashed = c.market.drawdownPct >= 80;
  const material = groupMatters(main);
  if (material) {
    const n = main.members?.length ?? 0;
    const crash = main.crashSellers ?? main.roleCount?.dumper ?? 0;
    const launchPct = main.trading?.peakEarlyPct || 0;
    const others = `${fmtN(n - 1)} other wallet${n === 2 ? '' : 's'}`;
    // how many of the group sold in the crash, in words: 'one of them', '3 of them', 'all of them'
    const ofThem = (k, rel = 'them') => (k >= n ? `${n === 2 ? 'both' : 'all'} of ${rel}` : `${k === 1 ? 'one' : fmtN(k)} of ${rel}`);
    // the dev's group, when it is no coordinated rug: whether its wallets sold in the crash, so a proven
    // tie is never read as a proven dump ("; none of them sold in the crash")
    const share = main.crashSharePct ?? 100;
    // a crash in which no fall after the peak met the crash rules: nobody can count as a crash seller,
    // which the label says instead of "none of them sold in the crash"
    const devCrash = !crashed ? '' : crash === 0 ? (noCrashEvent(c.market) ? `; ${NO_CRASH_EVENT_CLAUSE}` : '; none of them sold in the crash')
      : `; ${ofThem(crash)} sold in the crash${share < CRASH_SHARE_MIN ? `, under ${CRASH_SHARE_MIN}% of the selling in each of its falls` : ''}`;
    // the group's wallets that had sold out before the peak, when they made PRE_PEAK_EXIT_SOL or more on
    // their trades: right after the sold clause (or the head), before the other groups
    const exit = prePeakClause(main);
    const exitPart = exit ? `; ${exit}` : '';
    // other proven or likely groups with CRASH_SELLERS_MIN or more crash sellers (see other_crash_groups):
    // the label never reads as if this group were the only one in the crash
    // a group whose only ties are bundles that show only the same moment (sameMomentOnly) is not
    // counted here: the other_crash_groups finding names it apart
    const otherCrash = crashed ? (c.groups || []).filter(g => g !== main && g.level !== 'weak' && !g.sameMomentOnly && (g.crashSellers || 0) >= CRASH_SELLERS_MIN) : [];
    const also = !otherCrash.length ? '' : otherCrash.length === 1 ? `; another group of tied wallets had ${fmtN(otherCrash[0].crashSellers)} crash sellers`
      : `; ${fmtN(otherCrash.length)} other groups of tied wallets had ${CRASH_SELLERS_MIN} or more crash sellers each`;
    const out = (level, label) => ({ level, label: label + exitPart + also, crashed });
    if (main.level === 'proven') {
      if (main.devIn && crash >= 1 && share >= CRASH_SHARE_MIN) return out('proven', `Coordinated rug: the dev and ${others} are one operator, and ${ofThem(crash)} sold in the crash`);
      if (main.devIn) return out('proven', `The dev and ${others} are one operator${devCrash}`);
      if (crash >= CRASH_SELLERS_MIN) return out('proven', `One operator controlled ${fmtN(n)} wallets, and ${ofThem(crash)} sold in the crash`);
      return out('proven', `One operator controlled ${fmtN(n)} wallets that held ${fmtPct(launchPct)} of the supply at launch`);
    }
    if (main.devIn) return out('likely', `Likely one operator: the dev and ${others}${devCrash}`);
    if (crash >= CRASH_SELLERS_MIN) return out('likely', `Likely one operator behind ${fmtN(n)} wallets, ${ofThem(crash, 'which')} sold in the crash`);
    return out('likely', `Likely one operator behind ${fmtN(n)} wallets that held ${fmtPct(launchPct)} of the supply at launch`);
  }
  // every proven or likely group (none of them mattered enough to set the level): the label names
  // the ones that hold wallets that sold in the crash, so it never says no link was found when one was
  const strong = (c.groups || []).filter(g => g.level !== 'weak');
  const sold = strong.filter(g => (g.crashSellers || 0) > 0);
  // what the label says of the groups: none found, or the groups found and that none of them is tied to
  // the dev or sold in the crash with 3 or more wallets (never "no coordinated group found" beside "2
  // groups of tied wallets"); the counts per group are in the no_group finding
  const m = strong.length;
  const k1 = m === 1 ? strong[0].crashSellers || 0 : 0;
  const groupsText = !m ? 'no coordinated group found in the wallets checked'
    : m === 1
      ? `group ${strong[0].id} (${fmtN(strong[0].members.length)} tied wallets) is not tied to the dev${!crashed ? '' : k1 ? `, and only ${k1 === 1 ? 'one' : fmtN(k1)} of its wallets sold in the crash` : ' or the crash'}`
      : `${m === 2 ? 'neither' : 'none'} of the ${fmtN(m)} groups of tied wallets is tied to the dev${!crashed ? '' : sold.length ? `, and each had fewer than ${CRASH_SELLERS_MIN} crash sellers` : ' or the crash'}`;
  const gaps = missingEvidence(c);
  if (gaps.length) return { level: 'inconclusive', label: `Inconclusive: ${gaps.join('; ')}`, crashed };
  const s = crashed ? signalTie(c) : null;
  // the signal names its burst's groups itself; with none in the burst, the groups found are named after
  if (s) {
    // every group found is one the signal named: only that it is not tied to the dev is added
    const allNamed = m > 0 && m <= 2 && strong.every(g => s.inBurst.slice(0, 2).some(x => x.g === g));
    const tail = !m ? '' : allNamed ? `; ${m === 1 ? 'it is not' : 'neither is'} tied to the dev` : `; ${groupsText}`;
    return { level: 'signal', label: `Crash with a burst of selling; ${s.label}${tail}`, crashed };
  }
  if (crashed && c.market.bursts.length) return { level: 'none', label: `Crash without a lasting burst of selling after the peak; ${groupsText}`, crashed };
  if (crashed) return { level: 'none', label: `Crash without a burst of selling; ${groupsText}`, crashed };
  return { level: 'none', label: sentence(groupsText), crashed };
}
