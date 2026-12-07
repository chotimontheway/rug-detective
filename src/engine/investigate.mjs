// The investigation pipeline. Deterministic: the same token and window give the same case, whatever
// ran before it in the process. Every counter and memo of a run lives in its own context.
import fs from 'node:fs';
import path from 'node:path';
import { dirs } from '../config.mjs';
import { collect } from './collect.mjs';
import { buildLedger, addChainRows, relayRows, slotsToOrder, orderWithinSlots, rebuildSelling, fallAfterPeak } from './ledger.mjs';
import { selectWallets, anchorsFor, sweepTargets, NOT_A_TRADER } from './select.mjs';
import { traceFunding, traceSweep, traceRange, launchesBefore, DEV_PAGES } from './trace.mjs';
import { buildGroups, volumeEstimate, writeFindings, verdictFor, eligibleWallets, sharedFundingNodes, fundingChain, busyActivity, busyLoose, busyAll, busyExit, bigSell, describeCliffs, feesAllShared, crashTally, crashEventList, earlierCrashOf, untracedBurstsOf, devTakeOf, feeRecipientOf, holderRewardsOf } from './analyze.mjs';
import { loadLabels, labelsFor } from './labels.mjs';
import { reattribute } from './ledger.mjs';
import { newContext, withContext } from './context.mjs';
import { dateTime, fmtN } from './format.mjs';
import { seenRecords, cosignPairs, cosignLink, tokenTransfers, transferLink, delegateMoves, confirmDelegates, delegateLinks, findBundles, gradeAdjacent, checkOversells, observe, exitLinks, lockstepPairs, feeShareLinks, sniperCheck, applySniperChecks, filterLinks, sponsorCheck, applySponsorChecks, txRecord, sellPayCandidates, sellPayLinks, crossTokenBundles, tokenOrigins, JITO_LOOKUPS_RAISED, MAX_CROSS_LOOKUPS, MIN_TRANSFER_SHARE, ORIGIN_READS } from './links.mjs';
import { bundleOfTx, bundleById } from './jito.mjs';
import { activity, recentSigners, isOnCurve, rpcMode, getTx, blockSignatures, history, findCreation, decode } from '../solana.mjs';
import { writeMemo } from '../memo.mjs';
import { mapLimit, seededRandom, round, isAddress, safeMessage, sum } from '../util.mjs';

export const CASE_VERSION = 2;
// wallets next to the create checked for launch sniping in one case (each check reads two pages of its
// history and up to 8 token creations); the rest stay unchecked and their placements are not used
export const MAX_SNIPER_CHECKS = 15;
// fee payers of cosign links checked for gas sponsoring in one case (one history read of 40 each)
export const MAX_SPONSOR_CHECKS = 30;
// transactions read to find relayed trades (rows CoinGecko booked to a sponsor, relayer or keeper);
// every read counts, cached or not, so a second run reads the same transactions
export const MAX_RELAY_READS = 120;
export const MAX_RELAY_ROWS_PER_WALLET = 60;
// a wallet whose rows that were read moved other wallets' tokens at least this often is a relayer (when
// it is a sponsor or moved them for 2 or more wallets it has no proven tie to)
export const RELAYER_SHARE = 0.9;
// very busy exit addresses whose latest senders are read in one case (one read of 100 transactions each)
export const MAX_EXIT_SENDER_READS = 30;
// The reads that find relayed trades. rowsOf: Map wallet -> its CoinGecko rows; recMap: Map signature
// -> record of every transaction this case already read (rows found there cost nothing), filled in
// here; isSponsor(w): a gas sponsor found by the cosign checks; sellSigs: the first sells of each burst
// and cliff seller; sellsOf: Map wallet -> every one of its sells in the bursts and cliffs.
// Read, in this order: the sellSigs (they set who the dump and cliff sellers are); then every burst and
// cliff sell of a wallet seen relaying in what is read so far, or found to be a sponsor; then the other
// rows of those wallets, biggest first, one wallet after another in turn, up to perWallet each. The
// disk cache is never looked into to choose what to read, and max counts every read, cached or not, so
// the same transactions are read (and the case comes out the same) whatever the cache holds.
// stop(): the RPC budget ran out. Returns { reads, failed, capped (max was reached), budget (the RPC
// budget stopped the reads), cut (a relaying wallet has rows that were never read) }.
export async function readRelayRows({ rowsOf, recMap, isSponsor = () => false, sellSigs = [], sellsOf = new Map(), getRecord, max = MAX_RELAY_READS, perWallet = MAX_RELAY_ROWS_PER_WALLET, stop = () => false }) {
  const relay = { reads: 0, failed: 0, capped: false, budget: false, cut: false };
  const readRec = async sig => {
    if (recMap.has(sig)) return;
    if (relay.reads >= max) { relay.capped = true; return; }
    if (stop()) { relay.budget = true; return; }
    relay.reads++;
    let rec = null;
    try { rec = await getRecord(sig); } catch { relay.failed++; }
    recMap.set(sig, rec);
  };
  const bigFirst = rs => rs.slice().sort((a, b) => (b.sol || 0) - (a.sol || 0) || b.tok - a.tok || (a.sig < b.sig ? -1 : 1));
  const relaying = () => [...rowsOf.keys()].filter(w => { if (isSponsor(w)) return true; const x = relayRows(rowsOf.get(w), recMap); return x.moves.length + x.escrow.length > 0; }).sort();
  for (const sig of sellSigs) await readRec(sig);
  for (const w of relaying()) for (const sig of sellsOf.get(w) || []) await readRec(sig);
  const queues = relaying().map(w => bigFirst(rowsOf.get(w)).slice(0, perWallet));
  for (let i = 0; i < perWallet; i++) for (const q of queues) if (q[i]) await readRec(q[i].sig);
  relay.cut = relaying().some(w => rowsOf.get(w).some(r => !recMap.has(r.sig)));
  return relay;
}
// The relayers among the wallets whose rows moved: relayInfo Map w -> { read, moved, escrow, owners }
// (rows read, rows moved to their owner, rows that moved a program's account, the owners); a relayer is
// eligible (a reported wallet the case traced for a role: not the dev, not only sampled), at least
// share of its rows that were read were not its own, and it is a gas sponsor (isSponsor) or moved them
// for 2 or more owners it has no proven tie to (tied(w, o)): an operator's own fee payer sending its
// wallets' trades is not one. Returns a Set.
export function relayersOf(relayInfo, { eligible = () => true, isSponsor = () => false, tied = () => false, share = RELAYER_SHARE } = {}) {
  const out = new Set();
  for (const [w, e] of relayInfo) {
    if (!eligible(w)) continue;
    const strangers = [...e.owners].filter(o => !tied(w, o)).length;
    if (e.moved + (e.escrow || 0) >= share * e.read && (isSponsor(w) || strangers >= 2)) out.add(w);
  }
  return out;
}
// The roles chosen again after trades moved. roles: Map w -> Set of the traced wallets' roles, changed
// in place; fresh: the roles selectWallets gives on the moved trades. A relayer keeps no trade role and
// gets 'relayer'. A traced wallet loses each trade role fresh no longer gives it, unless keep(w, role)
// says it still meets that role's own test (a launch buyer still bought in the first minutes, a dump
// seller still sold in the dump: the caps of selectWallets are a tracing budget, not part of the
// role; top earners and big buyers are ranks, so fresh decides them); a wallet traced for a trade role
// (or the dev) takes the ones fresh gives it (a sampled wallet is not given one: it was not traced for
// it). untracedRanked counts the wallets fresh gives a trade role that were not traced for one; untraced
// lists them with those roles (a wallet the case does not hold at all, or holds only as sampled).
// Returns { changes: [{ w, lost, gained }], untracedRanked, untraced: [{ w, roles }] }.
export function reselectRoles(roles, fresh, relayers = new Set(), { keep = () => false } = {}) {
  const tradeRoles = (rs, w) => (relayers.has(w) || !rs ? [] : TRADE_ROLES.filter(x => rs.has(x)));
  const changes = [];
  for (const [w, r] of roles) {
    const had = TRADE_ROLES.filter(x => r.has(x));
    const now = tradeRoles(fresh.get(w), w);
    const lost = had.filter(x => !now.includes(x) && (relayers.has(w) || !keep(w, x)));
    const gained = had.length || r.has('dev') ? now.filter(x => !had.includes(x)) : [];
    for (const x of lost) r.delete(x);
    for (const x of gained) r.add(x);
    if (relayers.has(w)) r.add('relayer');
    if (lost.length || gained.length) changes.push({ w, lost, gained });
  }
  const untraced = [];
  for (const [w, r] of fresh) {
    const cur = roles.get(w);
    if (tradeRoles(r, w).length && !(cur && (TRADE_ROLES.some(x => cur.has(x)) || cur.has('dev')))) untraced.push({ w, roles: tradeRoles(r, w) });
  }
  return { changes, untracedRanked: untraced.length, untraced };
}
// E4: of the wallets that rank among the dump or cliff sellers only once trades moved (to the wallet
// whose tokens moved, or into block order), those the case did not trace for a role, biggest crash
// selling first (crashSol(w)), then by address: [{ w, roles }]. A relayer, the dev and a wallet already
// traced for a trade role are never among them.
export const LATE_TRACE_ROLES = ['dumper', 'cliff_seller'];
export const MAX_LATE_TRACES = 30;
export function lateTraceCandidates(untraced, { isTraced = () => false, crashSol = () => 0 } = {}) {
  return untraced.filter(x => !isTraced(x.w) && x.roles.some(r => LATE_TRACE_ROLES.includes(r)))
    .sort((a, b) => crashSol(b.w) - crashSol(a.w) || (a.w < b.w ? -1 : 1));
}
// The limits line for very busy exit addresses whose latest senders were not read (see busyExit): es is
// linkChecks.exitSenders; one address can be checked at several moments (once per slot it received
// SOL in), so the line counts the addresses and the moments apart. Returns null when all were read.
export function exitSendersLimit(es) {
  if (!es || !(es.capped || es.budget || es.failed)) return null;
  const n = es.checked - es.read + es.failed, a = es.unreadAddresses || 1;
  const why = [es.failed ? 'RPC errors' : '', es.budget ? 'the RPC budget for one case ran out' : es.capped ? `only ${MAX_EXIT_SENDER_READS} reads are made` : ''].filter(Boolean).join(', and ');
  return `Who sent the latest transactions of ${a === 1 ? 'a very busy exit address' : `${a} very busy exit addresses`} could not be read at ${n === 1 ? 'one of the times' : `${n} of the times`} wallets sent SOL to ${a === 1 ? 'it' : 'them'} (${why}), so the links of those transfers were dropped as exits to a busy address.`;
}
// E3: sellers in the counted crash events whose sells passed their buys by this share of the supply have
// their tokens' origin read (the largest ORIGIN_SELLERS of them); oversold lists those past
// OVERSOLD_SHARE, with where their tokens came from
export const ORIGIN_EXCESS_SHARE = 0.001;
export const ORIGIN_SELLERS = 10;
export const OVERSOLD_SHARE = 0.005;
// The sellers in the counted crash events (of the crash seller amount, not relayers, not wallets labelled
// a bot, service, exchange, program or launchpad and not gas sponsors: notTrader) that sold
// OVERSOLD_SHARE of the supply or more beyond what they bought, with where their tokens came from as
// the origin reads found it (tokenOrigins). What they bought counts the buys the trade feed booked to
// them and the buys through other programs the reads found (swapIn). A sender is named only when it
// sent at least ORIGIN_NAME_SHARE of the excess: an address of a proven or likely group ('group'),
// else a launch buyer (a first slot or early buyer of this token, 'launch_buyer'), else 'unknown' with
// the sender that signed its transfers as from, or from null when no such sender was found (a dust
// sender is never named). senders: the biggest senders found
// (up to 5). reads: the transactions read for the seller (its own account and its senders');
// complete: its own account was read to its start. Returns [{ addr,
// pctSupply, sold, bought, reads, complete, source: { kind, from, sig, group?, senders } }], the
// largest first.
export const ORIGIN_NAME_SHARE = 0.1;
export function oversoldOf({ L, groups = [], origins = [], isRelayer = () => false, notTrader = () => false, roles = new Map(), supply = L.supply || 1e9 }) {
  const strong = new Map();
  for (const g of groups) if (g.level !== 'weak') for (const a of [...(g.members || []), ...(g.addresses || [])]) if (!strong.has(a)) strong.set(a, g.id);
  const launchBuyer = a => { const r = roles.get(a); if (r && (r.has('first_slots') || r.has('early'))) return true; const fb = L.wallets.get(a)?.firstBuy; return !!(fb && L.earlyEnd != null && fb.t <= L.earlyEnd); };
  const sellers = new Set();
  for (const x of crashEventList(L)) for (const s of x.ev.sellers) if (bigSell(s) && !isRelayer(s.w) && !notTrader(s.w)) sellers.add(s.w);
  const out = [];
  for (const w of sellers) {
    const st = L.wallets.get(w);
    const o = origins.find(x => x.w === w);
    const bought = (st?.tokIn || 0) + (o?.swapIn?.tok || 0);
    const excess = (st?.tokOut || 0) - bought;
    if (!(excess >= OVERSOLD_SHARE * supply)) continue;
    const hops = (o?.hops || []).filter(h => h.from !== w).slice().sort((a, b) => a.hop - b.hop || b.tok - a.tok || (a.from < b.from ? -1 : 1));
    const big = hops.filter(h => h.tok >= ORIGIN_NAME_SHARE * excess);
    const g = big.find(h => strong.has(h.from));
    const lb = g ? null : big.find(h => launchBuyer(h.from));
    const tr = g || lb ? null : big.find(h => h.hop === 1 && h.signed);
    const senders = hops.filter(h => h.hop === 1).slice(0, 5).map(h => ({ from: h.from, tok: round(h.tok, 0), sig: h.sig }));
    const source = g ? { kind: 'group', from: g.from, sig: g.sig, group: strong.get(g.from) }
      : lb ? { kind: 'launch_buyer', from: lb.from, sig: lb.sig }
        : tr ? { kind: 'unknown', from: tr.from, sig: tr.sig }
          : { kind: 'unknown', from: null, sig: null };
    if (senders.length) source.senders = senders;
    out.push({ addr: w, pctSupply: round(excess / supply * 100, 2), sold: round(st.tokOut, 0), bought: round(bought, 0),
      ...(o?.swapIn?.tok > 0 ? { swapIn: round(o.swapIn.tok, 0) } : {}),
      ...(o ? { reads: o.reads ?? null, complete: !!o.complete } : {}), source });
  }
  return out.sort((a, b) => b.pctSupply - a.pctSupply || (a.addr < b.addr ? -1 : 1));
}
// blocks read to put the rows of one slot in their real order (see slotsToOrder)
export const MAX_ORDER_BLOCKS = 10;
// sells read to find SOL a seller handed to the next buyer inside its own sell (see sellPayCandidates);
// a fixed list in slot order, so a second run reads the same transactions
export const MAX_PAY_READS = 40;
// roles that a relayed trade can give a wallet it does not deserve
const TRADE_ROLES = ['dumper', 'top_profit', 'whale', 'early', 'cliff_seller', 'first_slots'];
const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
const listing = xs => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
export const caseFile = mint => path.join(dirs.cases, mint + '.json');
// The saved case exactly as on disk (a seal hashes these bytes, so nothing is added to it).
export function loadCase(mint) {
  if (!isAddress(mint)) return null;
  try { return JSON.parse(fs.readFileSync(caseFile(mint), 'utf8')); } catch { return null; }
}
// stale: the case was written by an older version of the engine, whose rules and fields differ; it
// should be rebuilt before its verdict is trusted (listCases carries the flag)
export const isStale = c => !(c && c.version >= CASE_VERSION);
// strongest evidence first, then newest
const RANK = { proven: 5, likely: 4, signal: 3, none: 2, inconclusive: 1 };
const byStrength = (a, b) => (RANK[b.verdict.level] || 0) - (RANK[a.verdict.level] || 0) || (a.generatedAt < b.generatedAt ? 1 : -1);
export function listCases() {
  return fs.readdirSync(dirs.cases).filter(f => f.endsWith('.json')).map(f => {
    try {
      const c = JSON.parse(fs.readFileSync(path.join(dirs.cases, f), 'utf8'));
      return { mint: c.mint, name: c.token.name, symbol: c.token.symbol, image: c.token.image, verdict: c.verdict, generatedAt: c.generatedAt, peakMcap: c.market.peak.mcap, drawdownPct: c.market.drawdownPct, source: c.source || 'manual', version: c.version ?? 1, stale: isStale(c) };
    } catch { return null; }
  }).filter(Boolean).sort(byStrength);
}

// What the first run of this case cost: copied from the saved case; for a case saved before version
// 2, its usage when that was a real run (20 or more RPC calls); otherwise this run's, when it made real
// RPC calls and either no case was saved before or its calls outnumber its cache hits (a re-render of
// a saved case over a warm cache is not a first run).
export function firstRunOf(prev, usage, generatedAt) {
  if (prev?.usage?.firstRun) return prev.usage.firstRun;
  const u = prev?.usage;
  if (u && u.cached === undefined && (u.rpcCalls || 0) >= 20) {
    return { coingeckoCalls: u.coingeckoCalls ?? null, rpcCalls: u.rpcCalls, heliusCredits: u.heliusCredits ?? null, seconds: u.seconds ?? null, rpcMode: u.rpcMode ?? null, generatedAt: prev.generatedAt ?? null };
  }
  if (usage.rpcCalls > 0 && (!prev || usage.rpcCalls >= usage.cached.rpc)) {
    return { coingeckoCalls: usage.coingeckoCalls, rpcCalls: usage.rpcCalls, heliusCredits: usage.heliusCredits, seconds: usage.seconds, rpcMode: usage.rpcMode, generatedAt };
  }
  return null;
}

// When this case was first written: kept across re-runs (inside usage, so it is not in the sealed hash),
// else the first run's time, else when the saved case was written, else now.
export function firstSeenOf(prev, firstRun, generatedAt) {
  return prev?.usage?.firstSeen ?? firstRun?.generatedAt ?? prev?.usage?.firstRun?.generatedAt ?? prev?.generatedAt ?? generatedAt;
}

// investigate(mint, { windowHours, window: { from, to }, progress, source, rpcBudget, saved, write, now })
// window: re-run exactly this saved window (unix seconds). saved: the saved case to carry the first
// run cost and the memo from (default: the case on disk). write: false keeps the case off disk.
// A crash (a fall of 80% or more from the peak) with no lasting burst of selling and no cliff at or
// after the peak: the whole fall from the peak to its low, described like a cliff (its biggest
// sellers, their groups and traces), with its steepest minute. It is written as an info finding and
// changes no rule: no wallet counts as a crash seller in it.
export function fallOfCrash(L, ctx) {
  const lasting = (L.bursts || []).some(b => b.afterPeak && !b.boughtBack);
  const cliffAfter = (L.cliffs || []).some(cl => cl.afterPeak !== false);
  if (!(L.drawdownPct >= 80) || lasting || cliffAfter) return null;
  const raw = fallAfterPeak({ rows: L.rows, series: L.series, peak: L.peak, lowAfterPeak: L.lowAfterPeak });
  if (!raw) return null;
  const [d] = describeCliffs({ cliffs: [raw], ...ctx });
  const st = raw.steepest;
  return {
    ...d, toT: raw.toT, endT: raw.endT, seconds: raw.seconds, netSellers: raw.netSellers, buyTrades: raw.buyTrades,
    steepest: st ? { t: st.t, fromMcap: round(st.fromMcap, 0), toMcap: round(st.toMcap, 0), fallPct: round(st.fallPct, 2) } : null,
  };
}

export async function investigate(mint, opts = {}) {
  if (!isAddress(mint)) throw new Error('That is not a Solana token address');
  const ctx = newContext(mint);
  return withContext(ctx, () => run(mint, opts, ctx));
}

async function run(mint, { windowHours = 24, window = null, progress = () => {}, source = 'manual', rpcBudget = 12000, saved, write = true, now } = {}, ctx) {
  const started = Date.now();
  const prev = saved === undefined ? loadCase(mint) : saved;
  const limits = [];
  const rpcUsed = () => ctx.usage.rpc.calls;

  const data = await collect(mint, { windowHours, window, progress, ...(now ? { now } : {}) });
  const { token, launchT, creation } = data;
  const W = data.window;
  // clock times in limits carry their date, and their year when it is not the window's
  const at = t => dateTime(t, new Date(W.to * 1000).getUTCFullYear());
  limits.push(...data.notes);
  progress('ledger', 'Building the trade ledger');
  const L = buildLedger({ token, launchT, trades: data.trades, launchSlot: creation?.slot ?? null, launchInWindow: data.launchInWindow });
  // the creator's buy inside the create transaction, read from the chain when CoinGecko lists no trade
  // for that transaction (it does not when the launch curve is missing from its pool list)
  let createBuy = null;
  if (creation && data.launchInWindow && !L.rows.some(r => r.sig === creation.sig)) {
    try {
      const d = decode(await getTx(creation.sig), mint);
      const tok = d?.tokDelta?.[creation.creator] || 0;
      if (tok > 0) {
        const sol = -((d.solDelta[creation.creator] || 0) + (d.wsolDelta[creation.creator] || 0));
        const solUsd = L.solUsdAt(creation.t);
        const added = addChainRows(L, [{ t: creation.t, slot: creation.slot, sig: creation.sig, w: creation.creator, side: 'buy', tok, sol, usd: solUsd ? sol * solUsd : 0, solUsd, first: true }], { launchT });
        if (added.length) createBuy = { sig: creation.sig, tok, sol, source: 'chain' };
      }
    } catch { /* the create transaction could not be read: the ledger stays as CoinGecko lists it */ }
  }
  if (W.truncated) limits.push('The trade history was longer than the call cap allows; later trades in the window are missing.');
  if (launchT != null && !data.launchInWindow) {
    limits.push(`The token was created on ${at(launchT)}, ${launchT < W.from ? 'before' : 'after'} the analysed window (${at(W.from)} to ${at(W.to)}), so its launch, launch buyers and early holdings are not part of this case.`);
  }

  // the dev is the signer of the create transaction; when that is unknown, nobody takes its place
  const dev = creation?.creator || null;
  const createAnchor = creation ? { sig: creation.sig, slot: creation.slot, t: creation.t } : null;
  if (!dev) limits.push(`Without the create transaction the token's creator is unknown, so no wallet is treated as the dev${token.developer ? `; CoinGecko's developer address ${token.developer} is not used in its place` : ''}.`);

  // known addresses (data/addresses.json): labelled bots and services never take the early, whale and
  // top earner slots; a label never changes an evidence level
  const allLabels = loadLabels();
  const sel = selectWallets({ token, launchT, L, rnd: seededRandom(mint), dev, window: W, labels: allLabels });
  const wallets = [...sel.roles.keys()];
  const has = r => wallets.some(w => sel.roles.get(w).has(r));
  const kinds = [['dev', 'dev'], ['early', 'launch buyers'], ['dumper', 'dump sellers'], ['cliff_seller', 'sellers in the steepest falls'], ['top_profit', 'top earners'], ['whale', 'big buyers']].filter(([r]) => has(r)).map(([, t]) => t);
  progress('select', `Tracing ${wallets.length} wallets: ${kinds.join(', ')} and a random sample of ${sel.volume.sample.length} small wallets`);

  const fails = ctx.failures;
  const skippedWallets = new Set();
  const failedRoles = new Set();
  const noteFailure = w => { for (const r of sel.roles.get(w) || []) if (r !== 'volume_sample') failedRoles.add(r); };

  // backward funding traces
  const funding = new Map();
  let done = 0;
  await mapLimit(wallets, 8, async w => {
    if (rpcUsed() > rpcBudget) { fails.skippedFunding++; skippedWallets.add(w); }
    else {
      const a = anchorsFor(L, w, dev, createAnchor);
      try { funding.set(w, await traceFunding(w, a.fund, ctx)); }
      catch { fails.funding++; noteFailure(w); }
    }
    if (++done % 10 === 0 || done === wallets.length) progress('funding', `Funding traced for ${done} of ${wallets.length} wallets`, { done, total: wallets.length });
  });

  // forward traces after the last sell; the dev wallet's (and a separate fee recipient's) whole
  // activity from launch, or from the window start for an older token, to the window end
  const range = { fromTime: data.launchInWindow ? launchT : W.from, toTime: W.to };
  const targets = sweepTargets(sel.roles, L);
  const sweeps = new Map();
  let devTraceFailed = false;
  done = 0;
  await mapLimit(targets, 8, async w => {
    if (rpcUsed() > rpcBudget) { fails.skippedSweep++; skippedWallets.add(w); }
    else {
      try {
        if (w === sel.dev) sweeps.set(w, await traceRange(w, range, ctx, { pages: DEV_PAGES }));
        else sweeps.set(w, await traceSweep(w, anchorsFor(L, w).sweep, { freshAfter: W.to }, ctx));
      } catch { fails.sweep++; noteFailure(w); if (w === sel.dev) devTraceFailed = true; }
    }
    if (++done % 10 === 0 || done === targets.length) progress('sweep', `Followed the money out of ${done} of ${targets.length} wallets`, { done, total: targets.length });
  });
  const feeRecipient = token.developer || null;
  let recipientSweep = null, recipientFailed = false;
  if (sel.dev && feeRecipient && feeRecipient !== sel.dev) {
    progress('sweep', `Reading creator fee claims of the fee recipient ${feeRecipient}`);
    if (rpcUsed() > rpcBudget) recipientFailed = true;
    else {
      try { recipientSweep = await traceRange(feeRecipient, range, ctx, { follow: false, pages: DEV_PAGES }); }
      catch { fails.sweep++; recipientFailed = true; }
      // a program account (off the curve) has no key: what came to it was sent by others, no claim
      if (recipientSweep) recipientSweep.onCurve = isOnCurve(feeRecipient);
    }
  }
  // pump.fun fee sharing: addresses the dev named to receive this token's creator fees (the latest
  // setting per address), and the fee payouts each received in the window
  const devSweep0 = sel.dev ? sweeps.get(sel.dev) || null : null;
  const shareSet = new Map();
  for (const s of devSweep0?.feeShares || []) if (s.addr !== sel.dev && s.bps > 0) shareSet.set(s.addr, s);
  const feeShares = [];
  for (const s of [...shareSet.values()].sort((a, b) => a.time - b.time || (a.addr < b.addr ? -1 : 1)).slice(0, 5)) {
    let r = null;
    if (rpcUsed() <= rpcBudget) {
      progress('sweep', `Reading creator fee payouts of the fee shareholder ${s.addr}`);
      try { r = await traceRange(s.addr, range, ctx, { follow: false, pages: DEV_PAGES }); } catch { fails.sweep++; }
    }
    feeShares.push({ addr: s.addr, bps: s.bps, sig: s.sig, slot: s.slot, time: s.time, read: !!r, complete: r ? !!r.complete : false, txsChecked: r?.txsChecked ?? 0, claims: r ? r.feeClaims : [], ...(r?.failed ? { brokeOff: true } : {}) });
  }
  // the dev's other launches before this one: a bounded slice of its history before the create
  let earlierLaunches = [], launchesRead = null;
  if (sel.dev && createAnchor) {
    if (rpcUsed() > rpcBudget) limits.push('The dev wallet\'s transactions before the create were not read because the RPC budget ran out, so its earlier launches are not counted.');
    else {
      try {
        const r = await launchesBefore(sel.dev, createAnchor);
        earlierLaunches = r.creates;
        launchesRead = { txs: r.txsRead, complete: r.complete, pages: r.pages };
      } catch { limits.push('The dev wallet\'s transactions before the create could not be read, so its earlier launches are not counted.'); }
    }
  }

  // ties that do not depend on funding: read from every transaction the traces saw, plus Jito's
  // bundle records and the create block (see links.mjs)
  progress('links', 'Looking for wallets that signed together, launch bundles, token transfers and delegate sells');
  const traced = new Set(wallets);
  const supply = L.supply;
  // what each link check could do, so a missing check is never read as "no link" (see missingEvidence)
  const linkChecks = {
    skipped: rpcUsed() > rpcBudget,
    oversell: { ran: false, read: 0, failed: 0 },
    delegates: { ran: true, read: 0, failed: 0 },
    bundles: { lookups: 0, failed: 0, create: null },
    snipers: { checked: 0, snipers: 0, unchecked: 0 },
    activity: { lookups: 0, failed: 0, skipped: 0 },
  };
  // sells of tokens the seller never bought: a delegate selling for a traced wallet, or tokens a
  // wallet received by transfer (the transactions right before its first such sell are read)
  const readBefore = async (w, row) => { const h = await history(w, { dir: 'before', sig: row.sig, slot: row.slot, limit: 10, tokenAccounts: 'balanceChanged' }); h.txs.forEach(t => observe(ctx, t)); return h.txs; };
  let ds = { moves: [], records: [], read: 0, failed: 0 };
  if (!linkChecks.skipped) {
    try {
      ds = await checkOversells({ wallets: L.wallets, rows: L.rows, isOwner: w => traced.has(w), mint, supply, fetchTx: getTx, readBefore, isTraced: w => traced.has(w) });
      linkChecks.oversell = { ran: true, read: ds.read, failed: ds.failed || 0 };
    } catch { linkChecks.oversell = { ran: false, read: 0, failed: 0 }; }
  }
  const firstBuys = wallets.filter(w => !(sel.roles.get(w).size === 1 && sel.roles.get(w).has('volume_sample'))).map(w => L.wallets.get(w)?.firstBuy).filter(Boolean);
  let bundleRes = { bundles: [], links: [], lookups: 0, createLookup: null, notes: [], records: [], failed: 0 };
  if (creation && data.launchInWindow) {
    progress('links', 'Asking Jito which launch transactions landed in one bundle');
    bundleRes = await findBundles({ creation, rows: L.rows, traced, firstBuys, mint, raiseTo: JITO_LOOKUPS_RAISED, deps: { bundleOfTx, bundleById, fetchTx: getTx, blockSignatures } })
      .catch(() => ({ bundles: [], links: [], lookups: 0, createLookup: 'failed', notes: ['The Jito bundle records could not be read.'], records: [], failed: 1 }));
    linkChecks.bundles = { lookups: bundleRes.lookups, failed: bundleRes.failed || 0, create: bundleRes.createLookup, ...(bundleRes.raised ? { raised: true } : {}) };
  }
  limits.push(...bundleRes.notes);
  // E3: where the tokens of the crash and signal burst sellers that sold more than they bought came from
  // (see tokenOrigins): the counted crash events' sellers of the crash seller amount whose sells passed
  // their buys by ORIGIN_EXCESS_SHARE of the supply or more, the largest ORIGIN_SELLERS of them
  let origin = { origins: [], records: [], failed: 0 };
  linkChecks.origins = { sellers: 0, reads: 0, failed: 0, ran: false };
  const labelledOut = w => !!allLabels[w] && NOT_A_TRADER.has(allLabels[w].kind);
  // the crash sellers past the excess share that were not read yet, largest first (up to max)
  const originCands = (done, max) => {
    const sellerSet = new Map();
    for (const x of crashEventList(L)) for (const sl of x.ev.sellers) if (bigSell(sl)) sellerSet.set(sl.w, true);
    return [...sellerSet.keys()].filter(w => !done.has(w)).map(w => ({ w, excess: (L.wallets.get(w)?.tokOut || 0) - (L.wallets.get(w)?.tokIn || 0) }))
      .filter(x => x.excess >= ORIGIN_EXCESS_SHARE * supply && !labelledOut(x.w))
      .sort((a, b) => b.excess - a.excess || (a.w < b.w ? -1 : 1)).slice(0, max);
  };
  const tokenAccountOf = async (w, row) => {
    const t = await getTx(row.sig);
    if (!t) return null;
    const keys = t.transaction.message.accountKeys.map(k => k.pubkey ?? k);
    const b = [...(t.meta?.preTokenBalances || []), ...(t.meta?.postTokenBalances || [])].find(x => x.owner === w && x.mint === mint);
    return b ? keys[b.accountIndex] : null;
  };
  if (!linkChecks.skipped && data.launchInWindow) {
    const cand = originCands(new Set(), ORIGIN_SELLERS);
    if (cand.length) {
      progress('links', `Reading where ${cand.length} seller${cand.length === 1 ? '' : 's'} that sold more than ${cand.length === 1 ? 'it' : 'they'} bought got the tokens`);
      origin = await tokenOrigins({ sellers: cand, rows: L.rows, mint, isTrader: a => L.wallets.has(a), deps: { tokenAccountOf, accountHistory: (acct, o) => (rpcUsed() > rpcBudget ? Promise.resolve({ txs: [], exhausted: false }) : history(acct, { dir: 'before', sig: o.sig, slot: o.slot, limit: o.limit })) } })
        .catch(() => ({ origins: [], records: [], failed: 1 }));
      linkChecks.origins = { sellers: cand.length, reads: sum(origin.origins, o => o.reads), failed: origin.failed || 0, ran: true };
    }
  }
  if (creation && data.launchInWindow && bundleRes.createLookup === 'failed') limits.push("Jito's bundle record of the create transaction could not be read, so a launch bundle may be missed.");
  // sells that can hand SOL to the next buyer inside the sell: a traced wallet's sell in the slot of
  // another traced wallet's first buy (see sellPayCandidates), read up to MAX_PAY_READS, cached or not
  const payRecords = [];
  // read counts every transaction asked for, cached or not, so a second run stores the same numbers
  // candidates: how many such sells there were, before the cap; capped: more than MAX_PAY_READS;
  // budget: the RPC budget stopped the reads
  linkChecks.sellPays = { candidates: 0, read: 0, failed: 0, capped: false, budget: false };
  if (!linkChecks.skipped) {
    const nonSample = wallets.filter(w => !(sel.roles.get(w).size === 1 && sel.roles.get(w).has('volume_sample')));
    const isMain = new Set(nonSample);
    const fb = nonSample.map(w => (L.wallets.get(w)?.firstBuy ? { ...L.wallets.get(w).firstBuy, w } : null)).filter(Boolean);
    const st = {};
    const cands = sellPayCandidates(L.rows, { isTraced: w => isMain.has(w), firstBuys: fb, max: MAX_PAY_READS, stats: st });
    linkChecks.sellPays.candidates = st.total ?? cands.length;
    linkChecks.sellPays.capped = linkChecks.sellPays.candidates > cands.length;
    for (const c of cands) {
      if (rpcUsed() > rpcBudget) { linkChecks.sellPays.budget = true; break; }
      try { const t = await getTx(c.sig); const rec = t ? txRecord(t, mint) : null; if (rec) payRecords.push(rec); } catch { linkChecks.sellPays.failed++; }
      linkChecks.sellPays.read++;
    }
    const unread = linkChecks.sellPays.candidates - linkChecks.sellPays.read;
    if (unread > 0) limits.push(`${plural(unread, 'sell')} by a traced wallet in the slot of another traced wallet's first buy ${unread === 1 ? 'was' : 'were'} not read for SOL handed to that buyer inside the sell, because ${linkChecks.sellPays.budget ? 'the RPC budget for one case ran out' : `only the first ${MAX_PAY_READS} in slot order are read`}; such a payment there is missed.`);
  }
  const records = [...new Map([...seenRecords(ctx), ...ds.records, ...bundleRes.records, ...payRecords].map(r => [r.sig, r])).values()].sort((x, y) => (x.slot - y.slot) || (x.sig < y.sig ? -1 : x.sig > y.sig ? 1 : 0));
  const tokN = n => fmtN(Math.round(n));
  // a pair that signed together counts when one of the two is traced and the other traded this token,
  // and when the fee payer of its transactions is not a gas sponsor or relayer that pays for many
  // people (see sponsorCheck; the creator is not checked)
  const exempt = a => !!sel.dev && a === sel.dev;
  const cosPairs = cosignPairs(records, w => traced.has(w) || L.wallets.has(w)).filter(x => traced.has(x.a) || traced.has(x.b));
  const payerAt = new Map();
  for (const p of cosPairs) for (const f of p.feePayers) if (!exempt(f.addr) && !payerAt.has(f.addr)) payerAt.set(f.addr, f);
  const sponsorRes = new Map();
  linkChecks.sponsors = { payers: payerAt.size, checked: 0, sponsors: 0, failed: 0, skipped: 0 };
  if (payerAt.size) progress('links', `Checking ${payerAt.size} fee payer${payerAt.size === 1 ? '' : 's'} of wallets that signed together for gas sponsoring`);
  for (const [addr, f] of [...payerAt.entries()].sort((a, b) => (a[1].slot - b[1].slot) || (a[0] < b[0] ? -1 : 1))) {
    if (linkChecks.sponsors.checked >= MAX_SPONSOR_CHECKS || rpcUsed() > rpcBudget) { linkChecks.sponsors.skipped++; continue; }
    try {
      const r = await sponsorCheck(addr, { sig: f.sig, slot: f.slot, deps: { history }, isTrader: w => L.wallets.has(w) });
      sponsorRes.set(addr, r); linkChecks.sponsors.checked++; if (r.sponsor) linkChecks.sponsors.sponsors++;
    } catch { linkChecks.sponsors.failed++; }
  }
  // what each check found, so a "gas sponsor" in the case can be checked against its numbers
  linkChecks.sponsors.results = [...sponsorRes.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([addr, r]) => ({ addr, ...r }));
  const spc = applySponsorChecks(cosPairs.map(cosignLink), cosPairs, { sponsorOf: a => sponsorRes.get(a) ?? null, exempt });
  const cos = spc.links;
  const sponsors = spc.sponsors;
  // E1: Jito bundles of the cosign transactions already read and of the sells in slots where 2 or more
  // traced wallets sold this token, trades of any pump.fun token counted (see crossTokenBundles)
  let crossRes = { bundles: [], links: [], lookups: 0, candidates: 0, capped: false, reads: 0, failed: 0 };
  if (!linkChecks.skipped) {
    const slotOf = new Map(records.map(r => [r.sig, r.slot]));
    const cosSigs = [...new Set(cosPairs.flatMap(p => p.sigs || [p.sig]))].sort((a, b) => (slotOf.get(a) ?? 0) - (slotOf.get(b) ?? 0) || (a < b ? -1 : 1));
    const bySlot = new Map();
    for (const r of L.rows) if (r.side === 'sell' && traced.has(r.w)) (bySlot.get(r.slot) || bySlot.set(r.slot, []).get(r.slot)).push(r);
    // sells in a counted crash event are a kind of their own (crash_sell), so they get lookups too
    const crashSpans = crashEventList(L).map(x => [x.t, x.end]);
    const inCrash = t => crashSpans.some(([a, b]) => t >= a && t <= b);
    const slotSells = [...bySlot.entries()].filter(([, rs]) => new Set(rs.map(r => r.w)).size >= 2).sort((a, b) => a[0] - b[0])
      .flatMap(([, rs]) => rs.slice().sort((x, y) => (x.sig < y.sig ? -1 : 1)).map(r => ({ sig: r.sig, t: r.t, kind: inCrash(r.t) ? 'crash_sell' : 'slot_sell' })));
    const covered = new Set(bundleRes.bundles.flatMap(b => (b.txs || []).map(x => x.sig)));
    // cosign transactions, sells in crash slots and other slot sells share the lookups in turn (see
    // crossTokenBundles), each kind in slot order
    const cands = [...cosSigs.map(sig => ({ sig, t: records.find(r => r.sig === sig)?.t ?? null, kind: 'cosign' })), ...slotSells];
    if (cands.some(c => !covered.has(c.sig))) {
      progress('links', 'Asking Jito whether wallets that signed or sold together landed in one bundle, for any pump.fun token');
      crossRes = await crossTokenBundles({ cands, mint, isTraced: w => traced.has(w), isTrader: w => L.wallets.has(w), covered, deps: { bundleOfTx, bundleById, fetchTx: getTx }, maxLookups: MAX_CROSS_LOOKUPS })
        .catch(() => ({ bundles: [], links: [], lookups: 0, candidates: 0, capped: false, reads: 0, failed: 1 }));
    }
    linkChecks.crossBundles = { lookups: crossRes.lookups, candidates: crossRes.candidates, bundles: crossRes.bundles.length, links: crossRes.links.length, reads: crossRes.reads, failed: crossRes.failed, capped: crossRes.capped,
      ...(crossRes.asked ? { asked: crossRes.asked } : {}),
      kinds: Object.fromEntries(['cosign', 'crash_sell', 'slot_sell'].map(k => [k, cands.filter(c => c.kind === k && !covered.has(c.sig)).length])) };
    if (crossRes.capped) limits.push(`Only ${MAX_CROSS_LOOKUPS} of the transactions in which traced wallets signed together or sold in one slot were checked against Jito's bundle records for trades of other tokens.`);
  }
  // a plain transfer counts when the sender signed it and one of the two is traced (the sender traded this token too)
  // a receiver that is neither traced nor a trader of this token (outsider) must also not be a very busy
  // address (see filterLinks): an address many people send tokens to signs nothing, so the wallet test
  // alone never finds it busy
  const tts = tokenTransfers(records, { isSender: w => traced.has(w) || L.wallets.has(w), supply }).filter(x => traced.has(x.from) || traced.has(x.to)).map(x => transferLink(x, supply, tokN))
    .map(l => (traced.has(l.b) || L.wallets.has(l.b) ? l : { ...l, outsider: true }));
  // E3: the plain transfers into an overselling seller (and one hop further back) that their sender
  // signed are token_transfer links too (proven), from the same size per transfer as any other
  const ttKey = new Set(tts.map(l => `${l.a}|${l.b}`));
  const originLinks = [];
  for (const o of origin.origins) for (const h of o.hops) {
    if (!h.signed || h.from === h.to || ttKey.has(`${h.from}|${h.to}`)) continue;
    // the same floor per transfer as any token_transfer link (MIN_TRANSFER_SHARE of the supply)
    if (!((h.first ?? h.tok) >= MIN_TRANSFER_SHARE * supply)) continue;
    ttKey.add(`${h.from}|${h.to}`);
    const l = transferLink({ from: h.from, to: h.to, tok: h.tok, first: h.first ?? h.tok, count: h.count || 1, sig: h.sig, slot: h.slot, t: h.t }, supply, tokN);
    originLinks.push({ ...l, origin: true, ...(traced.has(l.b) || L.wallets.has(l.b) ? {} : { outsider: true }) });
  }
  const dm = delegateMoves(records, w => traced.has(w));
  // the same move can be found twice (seen by a trace and read as a delegate sell)
  dm.moves = [...new Map(dm.moves.map(m => [`${m.sig}|${m.owner}`, m])).values()];
  let confirmedMoves = [];
  if (dm.approvals.length) {
    const st = { read: 0, failed: 0 };
    try { confirmedMoves = await confirmDelegates(dm.approvals, L.rows, { mint, fetchTx: getTx, stats: st }); linkChecks.delegates = { ran: true, ...st }; }
    catch { linkChecks.delegates = { ran: false, ...st }; }
  }
  const moves = [...dm.moves, ...confirmedMoves];
  const dels = delegateLinks(moves, { supply, fmt: tokN });

  // launch snipers: a wallet in the create bundle or right after the create is linked by that placement
  // only when it is not a bot that buys other creators' launches too (see sniperCheck)
  const launchTies = bundleRes.links.filter(l => (l.kind === 'bundle' && l.createBundle) || l.kind === 'adjacent');
  // the dev and the addresses that funded it: a launch by one of them is no launch of another creator
  const devTies = new Set([sel.dev, ...(sel.dev ? fundingChain(funding.get(sel.dev)?.main).map(n => n.addr) : [])].filter(Boolean));
  const checks = new Map();
  const snipers = [];
  const toCheck = [];
  for (const l of launchTies) if (!checks.has(l.b) && l.b !== sel.dev) { checks.set(l.b, null); toCheck.push(l); }
  if (toCheck.length) progress('links', `Checking ${toCheck.length} wallet${toCheck.length === 1 ? '' : 's'} next to the create for launch sniping`);
  for (const l of toCheck.slice(0, MAX_SNIPER_CHECKS)) {
    if (rpcUsed() > rpcBudget) break;
    try {
      const r = await sniperCheck(l.b, { sig: l.sig, slot: l.slot, creator: sel.dev, mint, deps: { history, findCreation }, tiedTo: devTies });
      checks.set(l.b, r);
      linkChecks.snipers.checked++;
      if (r.sniper) {
        linkChecks.snipers.snipers++;
        snipers.push({ addr: l.b, where: l.kind === 'adjacent' ? 'adjacent' : 'bundle', bundle: l.bundle || null, tipped: !!l.tipped, sig: l.sig, launches: r.launches, buysSeen: r.buys, txsRead: r.txs });
      }
    } catch { /* stays null: its launch placements are not used */ }
  }
  const sn = applySniperChecks(bundleRes.links, checks);
  linkChecks.snipers.unchecked = [...checks.values()].filter(v => v == null).length;
  if (sn.dropped.sniper) limits.push(`${sn.dropped.sniper} launch placement${sn.dropped.sniper === 1 ? ' was' : 's were'} not used as links because ${sn.dropped.sniper === 1 ? 'the wallet that placed it is' : 'each was placed by'} a launch sniper that buys other creators' tokens within a minute of their creation.`);
  if (sn.dropped.unchecked) limits.push(`${sn.dropped.unchecked} launch placement${sn.dropped.unchecked === 1 ? ' was' : 's were'} not used as links because ${sn.dropped.unchecked === 1 ? 'the wallet that placed it' : 'the wallet that placed each'} could not be checked for launch sniping.`);
  for (const bd of bundleRes.bundles) for (const x of bd.txs) if (x.signer && checks.get(x.signer)?.sniper) x.sniper = true;

  // the dev's fee sharing; SOL sent to another trader or to the same quiet address; wallets trading in
  // the same slots (bot-like wallets, by their own turnover, never count). Labels play no part here: a
  // label only names an address and keeps it out of the early, whale and top earner slots, so it never
  // adds or removes a link (busy exit addresses are dropped by measurement). Lockstep is about who
  // signed the trades, so it is read before delegate sells move to their owners.
  const fsl = sel.dev ? feeShareLinks(sel.dev, feeShares) : [];
  const lastSellOf = w => L.wallets.get(w)?.lastSell?.t ?? null;
  const exits = exitLinks(sweeps, { isTraced: w => traced.has(w), isTrader: w => L.wallets.has(w), skip: a => a === mint, lastSellOf });
  const steps = lockstepPairs(L.rows, { isTraced: w => traced.has(w), exclude: w => !!L.wallets.get(w)?.botLike });
  // SOL a seller handed to another trader inside its own sell (the exit traces leave trades out)
  const sellPays = sellPayLinks(records, { isTraced: w => traced.has(w), isTrader: w => L.wallets.has(w), isBot: w => !!L.wallets.get(w)?.botLike, skipTo: a => !!sel.dev && a === sel.dev });
  // a bundle of another token with a known launch sniper in it ties nobody (as for this token's launch)
  const crossLinks = crossRes.links.filter(l => checks.get(l.a)?.sniper !== true && checks.get(l.b)?.sniper !== true);
  if (crossLinks.length < crossRes.links.length) linkChecks.crossBundles.droppedSniper = crossRes.links.length - crossLinks.length;
  const rawLinks = [...cos, ...sn.links, ...crossLinks, ...dels, ...tts, ...originLinks, ...fsl, ...exits, ...sellPays, ...steps];

  // how busy each address was at the moment that matters (an exchange hot wallet or a relayer service
  // is very busy): every funding address shared by traced wallets, every address in the dev's funding
  // chain, and both wallets of every link. A failed or skipped lookup stays unknown.
  const eligible0 = eligibleWallets({ roles: sel.roles, funding, links: rawLinks });
  const sharedNodes = sharedFundingNodes({ eligible: eligible0, funding });
  const lookups = new Map();
  const want = (addr, a) => { if (addr && a?.sig && !lookups.has(`${addr}|${a.sig}`)) lookups.set(`${addr}|${a.sig}`, { addr, sig: a.sig, slot: a.slot }); };
  for (const [addr, x] of sharedNodes) want(addr, x.anchor);
  const devChain = sel.dev ? fundingChain(funding.get(sel.dev)?.main) : [];
  for (const n of devChain) want(n.addr, n);
  // the creator is not checked: whoever holds its key launched the token, however busy that key is
  // (a serial launcher); the other wallet of a link with the creator is still checked
  for (const l of rawLinks) { if (!exempt(l.a)) want(l.a, l); if (!exempt(l.b)) want(l.b, l); }
  // the wallet that paid a bundle's tip, when it is neither of the two wallets the link ties
  for (const l of rawLinks) if (l.kind === 'bundle' && l.tipAnchor) for (const tp of l.tippers || []) if (tp !== l.a && tp !== l.b && !exempt(tp)) want(tp, l.tipAnchor);
  // the address two wallets exited to must be a quiet one at the moment it received (an exchange hot
  // wallet takes deposits from everyone)
  for (const l of rawLinks) if (l.kind === 'common_exit') want(l.dest, { sig: l.destSig, slot: l.destSlot });
  const actAt = new Map();
  linkChecks.activity.lookups = lookups.size;
  await mapLimit([...lookups.values()], 4, async q => {
    if (rpcUsed() > rpcBudget) { actAt.set(`${q.addr}|${q.sig}`, null); linkChecks.activity.skipped++; return; }
    try { actAt.set(`${q.addr}|${q.sig}`, await activity(q.addr, { sig: q.sig, slot: q.slot })); }
    catch { fails.activity++; linkChecks.activity.failed++; actAt.set(`${q.addr}|${q.sig}`, null); }
  });
  const fundAct = new Map();
  for (const [addr, x] of sharedNodes) fundAct.set(addr, x.anchor ? actAt.get(`${addr}|${x.anchor.sig}`) ?? null : null);
  for (const n of devChain) if (!fundAct.has(n.addr)) fundAct.set(n.addr, actAt.get(`${n.addr}|${n.sig}`) ?? null);
  const unknownHeads = [...sharedNodes.keys()].filter(a => fundAct.get(a) == null).length;
  // an exit address that took 1,000 or more transactions within 6 hours: who sent its latest 100 (an
  // operator sweeping its own wallets into one address makes it look as busy as an exchange; see
  // busyExit). Read for wallets only (a program's vault stays busy by its count), once per address and
  // slot, up to MAX_EXIT_SENDER_READS, every read counted, cached or not.
  const inside = w => traced.has(w) || L.wallets.has(w);
  const exitShare = new Map();
  linkChecks.exitSenders = { checked: 0, read: 0, failed: 0, capped: false, budget: false, addresses: 0, unreadAddresses: 0 };
  const unreadAddrs = new Set();
  const exitQs = new Map();
  for (const l of rawLinks) {
    if (l.kind !== 'common_exit' || !busyAll(actAt.get(`${l.dest}|${l.destSig}`)) || !isOnCurve(l.dest)) continue;
    const k = `${l.dest}|${l.destSlot}`;
    const q = exitQs.get(k) || exitQs.set(k, { addr: l.dest, sig: l.destSig, slot: l.destSlot, sigs: new Set() }).get(k);
    q.sigs.add(l.destSig);
  }
  linkChecks.exitSenders.checked = exitQs.size;
  linkChecks.exitSenders.addresses = new Set([...exitQs.values()].map(q => q.addr)).size;
  for (const q of [...exitQs.values()].sort((a, b) => (a.slot - b.slot) || (a.addr < b.addr ? -1 : 1))) {
    if (linkChecks.exitSenders.read >= MAX_EXIT_SENDER_READS) { linkChecks.exitSenders.capped = true; unreadAddrs.add(q.addr); continue; }
    if (rpcUsed() > rpcBudget) { linkChecks.exitSenders.budget = true; unreadAddrs.add(q.addr); continue; }
    linkChecks.exitSenders.read++;
    try {
      const sg = await recentSigners(q.addr, { sig: q.sig, slot: q.slot });
      const share = sg.filter(s => !s.includes(q.addr) && s.some(inside)).length / sg.length;
      for (const s of q.sigs) exitShare.set(`${q.addr}|${s}`, share);
    } catch { linkChecks.exitSenders.failed++; unreadAddrs.add(q.addr); }
  }
  linkChecks.exitSenders.unreadAddresses = unreadAddrs.size;
  const actOf = (addr, sig, what) => {
    const a = actAt.get(`${addr}|${sig}`) ?? null;
    return what === 'exit' && a ? { ...a, onCurve: isOnCurve(addr), insideShare: exitShare.get(`${addr}|${sig}`) ?? null } : a;
  };
  // a link counts only when neither wallet was very busy (or unknown) at that moment
  const fl = filterLinks(rawLinks, { actOf, busy: busyActivity, busyLoose, busyDest: busyExit, exempt, isSniper: a => checks.get(a)?.sniper === true || checks.get(a)?.sniperLoose === true });
  linkChecks.hardened = { busy: fl.hardened || 0, sniper: sn.hardened || 0 };
  linkChecks.bundles.downgraded = fl.downgraded;
  if (fl.downgraded) limits.push(`${fl.downgraded} bundle link${fl.downgraded === 1 ? ' is' : 's are'} likely only, because ${fl.downgraded === 1 ? "the bundle's" : "each bundle's"} tip was paid by a very busy wallet, a launch sniper or a wallet that could not be checked, which can put other people's transactions into one bundle.`);
  const dropped = { ...fl.dropped, sniper: sn.dropped.sniper, unchecked: sn.dropped.unchecked, sponsor: spc.dropped.sponsor, sponsorUnchecked: spc.dropped.sponsorUnchecked };
  if (spc.dropped.sponsor) limits.push(`${spc.dropped.sponsor} pair${spc.dropped.sponsor === 1 ? '' : 's'} of wallets that signed together ${spc.dropped.sponsor === 1 ? 'was' : 'were'} not used as links, because the fee payer of their transactions is a gas sponsor or relayer that pays for many different wallets (${sponsors.join(', ')}).`);
  if (spc.dropped.sponsorUnchecked) limits.push(`${spc.dropped.sponsorUnchecked} pair${spc.dropped.sponsorUnchecked === 1 ? '' : 's'} of wallets that signed together ${spc.dropped.sponsorUnchecked === 1 ? 'was' : 'were'} not used as links, because the fee payer could not be checked for gas sponsoring.`);
  const links = gradeAdjacent(fl.links).sort((x, y) => (x.slot ?? 0) - (y.slot ?? 0) || (x.sig < y.sig ? -1 : x.sig > y.sig ? 1 : 0) || (x.a < y.a ? -1 : 1));
  if (dropped.busy) limits.push(`${dropped.busy} possible link${dropped.busy === 1 ? ' was' : 's were'} not used because one of the wallets was a very busy address at that moment (a relayer, bot or service signs for many people).`);
  if (dropped.busyExit) limits.push(`${dropped.busyExit} possible link${dropped.busyExit === 1 ? ' was' : 's were'} not used because the address the wallets sent their SOL to was very busy when it received it (1,000 or more transactions within 6 hours, as an exchange or a service has).`);
  if (dropped.busyReceiver) limits.push(`${dropped.busyReceiver} possible link${dropped.busyReceiver === 1 ? ' was' : 's were'} not used because the address that received the SOL or tokens was very busy at that moment (1,000 or more transactions within 6 hours, as an exchange or a trading service's fee wallet has).`);
  if (dropped.unknown) limits.push(`${dropped.unknown} possible link${dropped.unknown === 1 ? ' was' : 's were'} not used because the activity of one of the wallets${rawLinks.some(l => l.kind === 'common_exit') ? ' or of the address they sent their SOL to' : ''} could not be checked.`);
  const esLine = exitSendersLimit(linkChecks.exitSenders);
  if (esLine) limits.push(esLine);

  // tokens a delegate sold out of an owner's account count for the owner's position: the sells move to
  // the owner, and bursts, the dump and cliffs are rebuilt, so the owner is a seller where they were sold.
  // tradersBefore: every wallet CoinGecko booked a trade to, before any trade moved (a fee payer whose
  // only booked trade moved to its co-signer still sent a trade of this token)
  const tradersBefore = new Set(L.wallets.keys());
  const confirmed = moves.filter(mv => links.some(l => l.kind === 'delegate' && l.a === mv.delegate && l.b === mv.owner));
  const delegateSells = reattribute(L, confirmed, { launchT });

  // relayed trades: CoinGecko books a trade to the wallet that sent it, so a gas sponsor, relayer or
  // order keeper gets other people's trades. The rows of the wallets the case reports (launch buyers,
  // burst and cliff sellers, top earners, big buyers) are checked against their transactions (see
  // readRelayRows); a relayed row moves to the owner whose balance moved.
  const reported = new Set();
  for (const [w, r] of sel.roles) if (TRADE_ROLES.some(x => r.has(x))) reported.add(w);
  for (const b of L.bursts) for (const x of b.sellers) reported.add(x.w);
  for (const cl of L.cliffs || []) for (const x of cl.sellers.slice(0, 10)) reported.add(x.w);
  const recMap = new Map(records.map(r => [r.sig, r]));
  const rowsOf = new Map();
  for (const r of L.rows) if (reported.has(r.w)) (rowsOf.get(r.w) || rowsOf.set(r.w, []).get(r.w)).push(r);
  // the burst and cliff sells, which set who the dump sellers are: the first ones of each seller, then
  // every one of a wallet found relaying
  const sellSigs = [...new Set([...L.bursts.flatMap(b => b.sellers.flatMap(x => x.sigs.slice(0, 2))), ...(L.cliffs || []).flatMap(cl => cl.sellers.slice(0, 10).flatMap(x => x.sigs.slice(0, 1)))])];
  const sellsOf = new Map();
  const addSells = (w, sigs) => { const s = sellsOf.get(w) || sellsOf.set(w, []).get(w); for (const g of sigs) if (!s.includes(g)) s.push(g); };
  for (const b of L.bursts) for (const x of b.sellers) addSells(x.w, x.sigs);
  for (const cl of L.cliffs || []) for (const x of cl.sellers.slice(0, 10)) addSells(x.w, x.sigs);
  const relay = await readRelayRows({ rowsOf, recMap, isSponsor: w => sponsors.includes(w), sellSigs, sellsOf, getRecord: async sig => { const t = await getTx(sig); return t ? txRecord(t, mint) : null; }, stop: () => rpcUsed() > rpcBudget });
  // each wallet's own rows before the relayed ones move (rows: booked to it; read: their transaction was read)
  const ownSigs = new Map();
  for (const r of L.rows) (ownSigs.get(r.w) || ownSigs.set(r.w, []).get(r.w)).push(r.sig);
  const rr = relayRows(L.rows, recMap);
  const relayCands = rr.moves.filter(m => reported.has(m.delegate) || traced.has(m.owner));
  // rows that moved a program's account (an order escrow a keeper fills): not the sender's own, but
  // there is no wallet to move them to, so they stay booked to it (see relayRows)
  const escrowRows = rr.escrow.filter(m => reported.has(m.delegate));
  const relayedRows = reattribute(L, relayCands, { launchT });
  const relayInfo = new Map();
  const infoOf = d => { const own = ownSigs.get(d) || []; return relayInfo.get(d) || relayInfo.set(d, { rows: own.length, read: own.filter(s => recMap.get(s)).length, moved: 0, movedSol: 0, escrow: 0, owners: new Set() }).get(d); };
  for (const m of relayedRows) { const e = infoOf(m.delegate); e.moved++; e.movedSol += m.sol || 0; e.owners.add(m.owner); }
  for (const m of escrowRows) { const e = infoOf(m.delegate); e.escrow++; e.owners.add(m.owner); }
  // a relayer: a reported wallet (not the dev) at least RELAYER_SHARE of whose rows that were read moved
  // other wallets' tokens, and that is a gas sponsor found by the cosign checks or moved them for 2 or
  // more wallets it has no proven tie to (an operator's own fee payer sending its wallets' trades is
  // not one). It keeps no trade role.
  const provenTie = new Set(links.filter(l => l.level === 'proven').flatMap(l => [`${l.a}|${l.b}`, `${l.b}|${l.a}`]));
  const relayers = relayersOf(relayInfo, {
    eligible: w => { const r = sel.roles.get(w); return !!r && w !== sel.dev && reported.has(w) && !(r.size === 1 && r.has('volume_sample')); },
    isSponsor: w => sponsors.includes(w), tied: (w, o) => provenTie.has(`${w}|${o}`),
  });
  // trades that moved change who the top earners, big buyers, launch buyers and dump and cliff sellers
  // are: the roles of every traced wallet are chosen again by the same rules (selectWallets) on the
  // moved trades. A traced wallet loses a role it no longer has; one traced for a trade role (or the
  // dev) takes a new one; a wallet that now ranks there but was not traced is counted (not traced).
  let roleChanges = [], untracedRanked = 0;
  // the roles chosen again by the same rules on the trades as they now stand (also after the trades
  // inside slots are put in block order, E4)
  const rechooseRoles = () => {
    // a relayer is kept out of the top earner, big buyer and launch buyer slots as a service is
    const asService = Object.fromEntries([...relayers].map(w => [w, { name: 'relayer', kind: 'service' }]));
    const sel2 = selectWallets({ token, launchT, L, rnd: seededRandom(mint), dev, window: W, labels: { ...allLabels, ...asService } });
    // the tests of the roles that are not ranks (see reselectRoles)
    const labelled = w => !!allLabels[w] && NOT_A_TRADER.has(allLabels[w].kind);
    const keep = (w, role) => {
      const st = L.wallets.get(w);
      if (role === 'early') return !!(st?.firstBuy && L.earlyEnd != null && st.firstBuy.t <= L.earlyEnd && !st.botLike && !labelled(w));
      if (role === 'first_slots') return !!(st?.firstBuy && L.firstSlot != null && st.firstBuy.slot <= L.firstSlot + 3);
      if (role === 'dumper') return L.bursts.some(b => b.sellers.some(x => x.w === w && bigSell(x)));
      if (role === 'cliff_seller') return (L.cliffs || []).some(cl => cl.sellers.some(x => x.w === w && bigSell(x)));
      return false;
    };
    return reselectRoles(sel.roles, sel2.roles, relayers, { keep });
  };
  // E4: wallets that rank among the dump or cliff sellers only once trades moved (to the wallet whose
  // tokens moved in them, or into block order) are traced as the first ones were (funding, and where
  // their money went), biggest crash selling first, up to MAX_LATE_TRACES per case. Their funding joins
  // the grouping (a shared funder they bring is checked for activity as the first ones were) and their
  // exits are linked and filtered by the same rules; the transactions their traces saw are not read
  // again for wallets that signed together, token transfers or bundles. Returns the wallets traced.
  const late = { candidates: 0, traced: 0, failed: 0, capped: 0, budget: 0, links: 0 };
  linkChecks.lateTraces = late;
  const lateSeen = new Set();
  const traceLate = async untraced => {
    const tally = crashTally(L);
    const cands = lateTraceCandidates(untraced, { crashSol: w => tally.sellers.get(w)?.sol || 0 }).filter(x => x.w !== sel.dev && !relayers.has(x.w) && !lateSeen.has(x.w));
    const done = [];
    for (const { w, roles: rs } of cands) {
      lateSeen.add(w);
      late.candidates++;
      if (late.traced >= MAX_LATE_TRACES) { late.capped++; continue; }
      if (rpcUsed() > rpcBudget) { late.budget++; continue; }
      let f = funding.get(w) || null, s = sweeps.get(w) || null;
      try {
        if (!f) { const a = anchorsFor(L, w, dev, createAnchor).fund; if (a) f = await traceFunding(w, a, ctx); }
        if (!s) { const a = anchorsFor(L, w).sweep; if (a) s = await traceSweep(w, a, { freshAfter: W.to }, ctx); }
      } catch { late.failed++; continue; }
      if (f) funding.set(w, f);
      if (s) sweeps.set(w, s);
      const r = sel.roles.get(w) || new Set();
      for (const x of rs) r.add(x);
      sel.roles.set(w, r);
      if (!traced.has(w)) { traced.add(w); wallets.push(w); }
      done.push(w);
      late.traced++;
    }
    if (!done.length) return done;
    // their exits, linked and filtered as the first ones were
    const isLate = new Set(done);
    const key = l => `${l.kind}|${l.a}|${l.b}|${l.sig}`;
    const have = new Set([...rawLinks, ...links].map(key));
    const fresh = exitLinks(sweeps, { isTraced: w => traced.has(w), isTrader: w => L.wallets.has(w), skip: a => a === mint, lastSellOf })
      .filter(l => (isLate.has(l.a) || isLate.has(l.b)) && !have.has(key(l)));
    // the activity of their link ends and of the shared funders they bring
    const ask = new Map();
    const want2 = (addr, a) => { if (addr && a?.sig && !actAt.has(`${addr}|${a.sig}`)) ask.set(`${addr}|${a.sig}`, { addr, sig: a.sig, slot: a.slot }); };
    for (const l of fresh) { if (!exempt(l.a)) want2(l.a, l); if (!exempt(l.b)) want2(l.b, l); if (l.kind === 'common_exit') want2(l.dest, { sig: l.destSig, slot: l.destSlot }); }
    const nodes2 = sharedFundingNodes({ eligible: eligibleWallets({ roles: sel.roles, funding, links }), funding });
    const newNodes = [...nodes2].filter(([a]) => !sharedNodes.has(a));
    for (const [a, x] of newNodes) want2(a, x.anchor);
    for (const q of ask.values()) {
      linkChecks.activity.lookups++;
      if (rpcUsed() > rpcBudget) { actAt.set(`${q.addr}|${q.sig}`, null); linkChecks.activity.skipped++; continue; }
      try { actAt.set(`${q.addr}|${q.sig}`, await activity(q.addr, { sig: q.sig, slot: q.slot })); }
      catch { fails.activity++; linkChecks.activity.failed++; actAt.set(`${q.addr}|${q.sig}`, null); }
    }
    for (const [a, x] of nodes2) if (sharedNodes.has(a)) sharedNodes.get(a).wallets = x.wallets;
    for (const [a, x] of newNodes) { sharedNodes.set(a, x); fundAct.set(a, x.anchor ? actAt.get(`${a}|${x.anchor.sig}`) ?? null : null); }
    const fl2 = filterLinks(fresh, { actOf, busy: busyActivity, busyLoose, busyDest: busyExit, exempt, isSniper: a => checks.get(a)?.sniper === true || checks.get(a)?.sniperLoose === true });
    for (const [k, n] of Object.entries(fl2.dropped)) dropped[k] = (dropped[k] || 0) + n;
    links.push(...fl2.links);
    links.sort((x, y) => (x.slot ?? 0) - (y.slot ?? 0) || (x.sig < y.sig ? -1 : x.sig > y.sig ? 1 : 0) || (x.a < y.a ? -1 : 1));
    late.links += fl2.links.length;
    return done;
  };
  if (delegateSells.length || relayedRows.length || relayers.size) {
    const rc = rechooseRoles();
    roleChanges = rc.changes;
    untracedRanked = rc.untracedRanked;
    // the sellers the moved trades reveal are traced, then counted again (a traced wallet keeps its roles)
    if ((await traceLate(rc.untraced)).length) untracedRanked = rechooseRoles().untracedRanked;
  }
  if (relayedRows.length) limits.push(`${plural(relayedRows.length, 'trade')} that CoinGecko booked to the wallet that sent ${relayedRows.length === 1 ? 'it' : 'them'} ${relayedRows.length === 1 ? 'was' : 'were'} moved to the wallet whose tokens moved in ${relayedRows.length === 1 ? 'it' : 'them'} (sent by ${listing([...new Set(relayedRows.map(m => m.delegate))].sort())}).`);
  if (escrowRows.length) limits.push(`${plural(escrowRows.length, 'trade')} that CoinGecko booked to ${listing([...new Set(escrowRows.map(m => m.delegate))].sort())} moved the tokens of a program's account (such as an order escrow a keeper fills), not the sender's own; ${escrowRows.length === 1 ? 'it stays' : 'they stay'} booked to the sender, as there is no wallet to move ${escrowRows.length === 1 ? 'it' : 'them'} to.`);
  if (relayers.size) {
    const rl = [...relayers].sort(), one = rl.length === 1;
    limits.push(`${listing(rl)} ${one ? 'is treated as a relayer' : 'are treated as relayers'}: at least ${Math.round(RELAYER_SHARE * 100)}% of ${one ? 'its' : 'their'} trades that were read moved other wallets' tokens, for a gas sponsor found by the cosign checks or for 2 or more wallets with no proven tie to ${one ? 'it' : 'them'}. ${one ? 'It keeps' : 'They keep'} no trade role and ${one ? 'is' : 'are'} never counted as a crash seller; ${one ? 'its' : 'their'} trades that were not read stay booked to ${one ? 'it' : 'them'}, and the findings say they went through ${one ? 'it' : 'them'} for wallets that are not identified.`);
  }
  if (roleChanges.length) {
    const lostN = roleChanges.filter(x => x.lost.length).length, gainedN = roleChanges.filter(x => x.gained.length).length;
    limits.push(`After the trades that relayers sent were moved to the wallets whose tokens moved in them, the roles were chosen again: ${[lostN ? `${plural(lostN, 'traced wallet')} lost a role (top earner, big buyer, launch buyer, dump or cliff seller)` : '', gainedN ? `${plural(gainedN, 'traced wallet')} took a new one` : ''].filter(Boolean).join(' and ')}${untracedRanked ? `; ${plural(untracedRanked, 'wallet')} that now rank${untracedRanked === 1 ? 's' : ''} there ${untracedRanked === 1 ? 'was' : 'were'} not traced, so ${untracedRanked === 1 ? 'its' : 'their'} funding and exits are not part of this case` : ''}.`);
  } else if (untracedRanked) limits.push(`After the trades that relayers sent were moved to the wallets whose tokens moved in them, ${plural(untracedRanked, 'wallet')} that now rank${untracedRanked === 1 ? 's' : ''} among the top earners, big buyers, launch buyers or dump and cliff sellers ${untracedRanked === 1 ? 'was' : 'were'} not traced, so ${untracedRanked === 1 ? 'its' : 'their'} funding and exits are not part of this case.`);
  if (relay.capped) limits.push(`Only ${relay.reads} transactions were read to find trades one wallet sent for another; ${relay.cut ? 'some trades of the wallets found sending them were not read' : 'some trades of the wallets checked were not read'}.`);
  else if (relay.cut) limits.push(`Some trades of the wallets found sending trades for other wallets were not read (up to ${MAX_RELAY_ROWS_PER_WALLET} are read per wallet), so they stay booked to the wallet that sent them.`);
  if (relay.budget) limits.push(`The RPC budget for one case ran out while reading trades one wallet sent for another (${relay.reads} transactions were read); the rest stay booked to the wallet that sent them.`);
  // a wallet that traded this token and is tied by a proven link to a traced wallet joins the grouping
  // as a linked wallet (its funding and exits are not traced)
  const linkedWallets = [...new Set(links.filter(l => l.level === 'proven').flatMap(l => [[l.a, l.b], [l.b, l.a]]).filter(([x, y]) => !traced.has(x) && traced.has(y) && tradersBefore.has(x)).map(([x]) => x))].sort();
  const roles = new Map(sel.roles);
  for (const w of linkedWallets) roles.set(w, new Set(['linked']));

  const skippedFunding = fails.skippedFunding, skippedSweep = fails.skippedSweep;
  if (skippedWallets.size) limits.push(`${skippedWallets.size} wallet traces were skipped because the RPC budget for one case (${rpcBudget} calls) ran out.`);
  if (fails.funding || fails.sweep) limits.push(`${fails.funding + fails.sweep} wallet traces failed after retries (RPC errors) and are left out${failedRoles.size ? ` (roles: ${[...failedRoles].join(', ')})` : ''}.`);
  if (unknownHeads) limits.push(`The activity of ${unknownHeads} of ${sharedNodes.size} shared funding addresses could not be checked; such an address is not treated as an ordinary wallet and links nobody.`);
  const devSweep = sel.dev ? sweeps.get(sel.dev) || null : null;
  if (sel.dev && devTraceFailed) limits.push(`The dev wallet's transactions in the window could not be read, so its creator fee claims and the money it sent out are unknown.`);
  if (devSweep && !devSweep.complete) limits.push(devSweep.failed
    ? `Reading the dev wallet's transactions in the window broke off on an RPC error after ${fmtN(devSweep.txsChecked)} transactions (up to ${devSweep.lastTime ? at(devSweep.lastTime) : 'the start'}), so creator fee claims and money sent out after that are not counted.`
    : `The dev wallet made more than ${DEV_PAGES * 100} transactions in the window; they were read up to ${devSweep.lastTime ? at(devSweep.lastTime) : 'the start'}, so creator fee claims and money sent out after that are not counted.`);
  if (recipientFailed) limits.push(`The transactions of the creator fee recipient ${feeRecipient} could not be read, so its fee claims are unknown.`);
  else if (recipientSweep && !recipientSweep.complete) limits.push(recipientSweep.failed
    ? `Reading the transactions of the creator fee recipient ${feeRecipient} broke off on an RPC error after ${fmtN(recipientSweep.txsChecked)} transactions (up to ${recipientSweep.lastTime ? at(recipientSweep.lastTime) : 'the start'}), so later fee claims are not counted.`
    : `The creator fee recipient ${feeRecipient} made more than ${DEV_PAGES * 100} transactions in the window; they were read up to ${recipientSweep.lastTime ? at(recipientSweep.lastTime) : 'the start'}, so later fee claims are not counted.`);

  progress('analyze', 'Grouping wallets and testing the evidence');
  const devFeeClaims = devSweep?.feeClaims || [];
  const feeShareClaims = feeShares.filter(s => links.some(l => l.kind === 'fee_share' && l.b === s.addr)).flatMap(s => s.claims);
  // a relayer, a gas sponsor or a labelled bot or service pays many people: paying two traced wallets
  // makes it no likely star; a relayer's sells are not its own, so it is never a crash seller
  const isRelayer = w => !!roles.get(w)?.has('relayer');
  const noStar = a => isRelayer(a) || sponsors.includes(a) || (!!allLabels[a] && NOT_A_TRADER.has(allLabels[a].kind));
  // CoinGecko lists no curve pool for a token that spent a while on its curve: its curve trades are
  // missing, so what a group still held when it left the curve is not given
  L.curveMissing = !!(data.launchInWindow && launchT != null && L.migrationT && !L.curvePool && L.migrationT - launchT > 5);
  if (L.curveMissing) limits.push(`CoinGecko lists no bonding curve pool for this token, so its trades on the curve (from ${at(launchT)} to ${at(L.migrationT)}) are missing; how much a group still held when the token left the curve is not given.`);
  // fee sharing that sends all of this token's creator fees elsewhere from the create on: the dev's own
  // claims hold none of them and are not the group's take from this token (see feesAllShared)
  const devClaimsCount = !(sel.dev && creation && feesAllShared({ feeShares, createT: creation.t }));
  const groupArgs = { roles, funding, sweeps, L, launchT, activity: fundAct, links, devFeeClaims: devClaimsCount ? devFeeClaims : [], feeShareClaims, noStar, notOwn: isRelayer };
  let groups = buildGroups(groupArgs);
  // rows inside one slot come in no particular order: where that order can change how much of the
  // supply a group held at once, the block is read and its rows put in block order (slotsToOrder)
  linkChecks.slotOrder = { slots: 0, read: 0, changed: 0 };
  if (L.earlyEnd != null) {
    const need = slotsToOrder(L.rows, groups.filter(g => g.level !== 'weak').map(g => new Set(g.members)), L.earlyEnd);
    const orders = new Map();
    for (const { slot } of need.slice(0, MAX_ORDER_BLOCKS)) {
      if (rpcUsed() > rpcBudget) break;
      try { const sigs = await blockSignatures(slot); if (sigs) orders.set(slot, sigs); } catch { /* left in CoinGecko's order */ }
    }
    const changed = orders.size ? orderWithinSlots(L.rows, orders) : 0;
    linkChecks.slotOrder = { slots: need.length, read: orders.size, changed };
    if (changed) {
      rebuildSelling(L, { launchT });
      // the roles again on the trades in block order (E4); the sellers that reveals are traced
      const rc = rechooseRoles();
      const lateNow = await traceLate(rc.untraced);
      for (const w of lateNow) roles.set(w, sel.roles.get(w));
      if (lateNow.length) rc.untracedRanked = rechooseRoles().untracedRanked;
      linkChecks.slotOrder.roleChanges = rc.changes.length;
      linkChecks.slotOrder.untracedRanked = rc.untracedRanked;
      if (rc.changes.length || rc.untracedRanked) {
        const lostN = rc.changes.filter(x => x.lost.length).length, gainedN = rc.changes.filter(x => x.gained.length).length;
        limits.push(`After the trades inside ${plural(changed, 'slot')} were put in their block order, the roles were chosen again${[lostN ? `: ${plural(lostN, 'traced wallet')} lost a role` : '', gainedN ? `${lostN ? ' and' : ':'} ${plural(gainedN, 'traced wallet')} took a new one` : ''].join('')}${rc.untracedRanked ? `; ${plural(rc.untracedRanked, 'wallet')} that now rank${rc.untracedRanked === 1 ? 's' : ''} among the traced roles ${rc.untracedRanked === 1 ? 'was' : 'were'} not traced` : ''}.`);
      }
      groups = buildGroups(groupArgs);
    }
    if (need.length > orders.size) limits.push(`The order of the trades inside ${plural(need.length - orders.size, 'slot')} could not be read from the block, so a group's peak holding at launch is computed with CoinGecko's order there, which can put a buy before a sell that came first.`);
  }
  // the wallets that ranked among the dump or cliff sellers only once trades moved (see traceLate)
  if (late.candidates) {
    const left = late.candidates - late.traced;
    const why = [late.capped ? `only ${MAX_LATE_TRACES} are traced this way in one case` : '', late.budget ? 'the RPC budget for one case ran out' : '', late.failed ? 'RPC errors' : ''].filter(Boolean).join(', and ');
    limits.push(`${plural(late.candidates, 'wallet')} ranked among the dump or cliff sellers only once trades moved` +
      (late.traced ? `; ${late.traced === late.candidates ? (late.traced === 1 ? 'it was' : 'all of them were') : `${fmtN(late.traced)} of them ${late.traced === 1 ? 'was' : 'were'}`} traced then (funding and exits), but the transactions ${late.traced === 1 ? 'its trace' : 'their traces'} saw were not read for wallets that signed together, token transfers or bundles` : '') +
      (left ? `; ${plural(left, 'wallet')} ${left === 1 ? 'was' : 'were'} not traced (${why})` : '') + '.');
  }
  let volume = volumeEstimate({ volume: sel.volume, funding, groups, L, labels: allLabels });
  // the shared funder of the small wallets is named only when it was not a very busy address when it
  // first paid one of them (an exchange hot wallet funds many unrelated wallets); one lookup, and an
  // address that is busy or cannot be checked is not named (the next one is not tried)
  if (volume.sharedFunder) {
    const sf = volume.sharedFunder;
    let act = null;
    if (rpcUsed() <= rpcBudget && sf.anchor?.sig) { try { act = await activity(sf.addr, { sig: sf.anchor.sig, slot: sf.anchor.slot }); } catch { fails.activity++; } }
    linkChecks.sharedFunder = { addr: sf.addr, activity: act ? { n: act.n, spanSec: act.spanSec, ...(act.ownShare != null ? { ownShare: round(act.ownShare, 3) } : {}) } : null, busy: act ? busyActivity(act) : null };
    if (!act || busyActivity(act)) volume = volumeEstimate({ volume: sel.volume, funding, groups, L, labels: allLabels, funderOk: a => a !== sf.addr });
  }
  // the largest burst of selling (by SOL) for the anomalous-trade note
  const big = L.bursts.reduce((a, b) => (!a || b.sol > a.sol ? b : a), null);
  const hyg = L.hygiene;
  const dataQuality = {
    anomalousTrades: L.anomalous.trades, anomalousSol: L.anomalous.sol,
    burstTrades: big?.trades || 0, burstAnomalousTrades: big?.anomalousTrades || 0,
    burstSolWith: big?.sol || 0, burstSolWithout: big ? big.sol - big.anomalousSol : 0,
    traceFailures: {
      funding: fails.funding, sweep: fails.sweep, skipped: skippedWallets.size, skippedFunding, skippedSweep,
      activity: fails.activity, selected: wallets.length, traced: funding.size, sweepTargets: targets.length,
      candidateHeads: sharedNodes.size, unknownHeads,
      // reads of a whole wallet's window (the dev, a separate fee recipient, fee shareholders) that broke off
      rangeBrokeOff: [devSweep, recipientSweep, ...feeShares.map(x => x.brokeOff ? { failed: true } : null)].filter(x => x?.failed).length,
    },
    arbRowsExcluded: { count: hyg.arbRowsExcluded.count, sol: round(hyg.arbRowsExcluded.sol, 4), usd: round(hyg.arbRowsExcluded.usd, 2), dropped: hyg.arbRowsExcluded.dropped },
    routedRowsNetted: { count: hyg.routedRowsNetted.rows, txs: hyg.routedRowsNetted.txs },
    crossPairRowsExcluded: { count: hyg.crossPairRowsExcluded.count, usd: round(hyg.crossPairRowsExcluded.usd, 2) },
    linksDropped: dropped, linkChecks, jitoLookups: bundleRes.lookups + (crossRes.lookups || 0), txsRead: records.length, oversellReads: ds.read,
    relayedTrades: { rows: relayedRows.length, escrowRows: escrowRows.length, wallets: relayInfo.size, relayers: relayers.size, reads: relay.reads, failed: relay.failed, capped: relay.capped, budget: relay.budget, cut: relay.cut, roleChanges: roleChanges.length, untracedRanked },
  };
  // the activity of every funding address that was checked, and the shared funders that link nobody
  // n and spanSec count successful transactions (basis 'succeeded'), or every transaction for an entry
  // measured before that rule that was not busy either way (basis 'all'); ownShare: the share of the
  // latest 100 the address signed, read when the count alone would make it busy
  const actOut = a => (a ? { n: a.n, spanSec: a.spanSec, ...(a.ownShare != null ? { ownShare: round(a.ownShare, 3) } : {}), ...(a.basis ? { basis: a.basis } : {}), busy: busyActivity(a) } : null);
  const addressActivity = {};
  for (const [addr, a] of fundAct) addressActivity[addr] = actOut(a);
  const busyFunders = [...sharedNodes.entries()].filter(([a]) => fundAct.get(a) == null || busyActivity(fundAct.get(a)))
    .map(([addr, x]) => ({ addr, wallets: x.wallets, activity: actOut(fundAct.get(addr)) }))
    .sort((a, b) => b.wallets - a.wallets || (a.addr < b.addr ? -1 : 1));

  const groupOf = new Map();
  for (const g of groups) for (const w of g.members) groupOf.set(w, g.id);
  // a link belongs to the group whose addresses hold both its ends (a delegate or a receiver that was
  // not traced is one of the group's addresses, not a member)
  const nodeGroup = new Map();
  for (const g of groups) for (const a of g.addresses) if (!nodeGroup.has(a)) nodeGroup.set(a, g.id);
  const tradesOf = s => (s
    ? { n: s.n, buys: s.nBuy, sells: s.nSell, tokIn: round(s.tokIn, 0), tokOut: round(s.tokOut, 0), solIn: round(s.solIn, 4), solOut: round(s.solOut, 4), netSol: round(s.netSol, 4), firstBuy: s.firstBuy, lastSell: s.lastSell, botLike: s.botLike }
    : { n: 0, buys: 0, sells: 0, tokIn: 0, tokOut: 0, solIn: 0, solOut: 0, netSol: 0, firstBuy: null, lastSell: null, botLike: false });
  const Wl = {};
  for (const w of linkedWallets) Wl[w] = { roles: ['linked'], group: groupOf.get(w) || null, trades: tradesOf(L.wallets.get(w)), funding: null, sweep: null };
  for (const w of wallets) {
    const ri = relayInfo.get(w);
    Wl[w] = {
      roles: [...sel.roles.get(w)],
      group: groupOf.get(w) || null,
      trades: tradesOf(L.wallets.get(w)),
      funding: funding.get(w) || null,
      sweep: sweeps.get(w) || null,
      // trades CoinGecko booked to this wallet that moved another wallet's tokens, or a program's account's
      // (escrow; see relayRows)
      ...(ri ? { relayed: { rows: ri.rows, read: ri.read, moved: ri.moved, movedSol: round(ri.movedSol, 4), ...(ri.escrow ? { escrow: ri.escrow } : {}), owners: ri.owners.size } } : {}),
    };
  }

  const events = [];
  if (launchT != null && data.launchInWindow) events.push({ type: 'launch', t: launchT, label: 'Token created', ...(creation ? { sig: creation.sig } : {}) });
  if (L.migrationT && L.migrationT >= W.from && L.migrationT <= W.to) events.push({ type: 'migration', t: L.migrationT, label: 'Left the bonding curve' });
  events.push({ type: 'peak', t: L.peak.t, label: 'Peak market cap' });
  for (const b of L.bursts) {
    const what = b.end === b.start ? `${b.sellers.length} wallets sold in the same second` : `${b.sellers.length} wallets sold within ${b.end - b.start + 1} s`;
    events.push(b.afterPeak ? { type: 'dump', t: b.start, label: what } : { type: 'burst', t: b.start, label: `${what}, before the peak` });
  }
  // the fall as market.cliffs stores it (two decimals) and the cliff findings show it (one decimal)
  for (const cl of L.cliffs) events.push({ type: 'cliff', t: cl.t, label: `Market cap fell ${round(round(cl.fallPct, 2), 1)}% in one minute${cl.afterPeak === false ? ', before the peak' : ''}` });
  // chart only the claims that matter: the largest three, and none under 0.5 SOL
  const claimsAll = [...devFeeClaims.map(x => ({ ...x, by: 'dev' })), ...(recipientSweep?.feeClaims || []).map(x => ({ ...x, by: 'recipient' }))];
  const bigClaims = claimsAll.sort((a, b) => b.sol - a.sol || a.time - b.time).slice(0, 3).filter((x, i) => i === 0 || x.sol >= 0.5);
  const recipientPda = recipientSweep?.onCurve === false;
  for (const x of bigClaims) events.push({ type: 'fee', t: x.time, label: x.by === 'dev' ? `Dev claimed ${round(x.sol, 2)} SOL of creator fees` : recipientPda ? `Fee recipient program account received ${round(x.sol, 2)} SOL of creator fees` : `Fee recipient claimed ${round(x.sol, 2)} SOL of creator fees`, sig: x.sig });
  const main = groups[0];
  if (main && main.level !== 'weak') {
    if (main.firstFunding != null) events.push({ type: 'funding', t: main.firstFunding, label: `Group funding starts (${main.members.length} wallets)` });
    const firstRet = main.returned.map(r => r.time).sort((a, b) => a - b)[0];
    if (firstRet) events.push({ type: 'return', t: firstRet, label: 'SOL starts flowing back to the funder' });
  }
  events.sort((a, b) => a.t - b.t);

  const linksOut = links.map(({ kind, level, a, b, sig, slot, t, note, sigs, dest, destSig, bps, shared, crossToken, otherMint, createOf, origin, sameMoment }) => ({ kind, level, a, b, sig, slot: slot ?? null, t: t ?? null, note, group: nodeGroup.get(a) && nodeGroup.get(a) === nodeGroup.get(b) ? nodeGroup.get(a) : null, ...(sigs && sigs.length > 1 ? { sigs } : {}), ...(dest ? { dest, destSig } : {}), ...(bps != null ? { bps } : {}), ...(shared != null ? { shared } : {}),
    // a bundle of another token (E1), the transfer found by the token origin read (E3), a bundle that
    // shows only the same moment (busy, unknown or sniper tipper)
    ...(crossToken ? { crossToken: true, ...(otherMint ? { otherMint } : {}), ...(createOf ? { createOf } : {}) } : {}), ...(origin ? { origin: true } : {}), ...(sameMoment ? { sameMoment: true } : {}) }));
  // the labels of every address the case names: traders, funders and relays, exits, link ends
  const named = new Set([...L.wallets.keys(), ...(sel.dev ? [sel.dev] : []), ...(feeRecipient ? [feeRecipient] : []), ...feeShares.map(s => s.addr)]);
  for (const f of funding.values()) if (f?.main) { named.add(f.main.source); for (const r of f.main.relays || []) named.add(r.relay); }
  for (const sw of sweeps.values()) for (const o of sw?.outs || []) { named.add(o.to); if (o.dest) named.add(o.dest); }
  for (const l of linksOut) { named.add(l.a); named.add(l.b); if (l.dest) named.add(l.dest); }
  for (const b of [...bundleRes.bundles, ...crossRes.bundles]) for (const a of b.tippers || []) named.add(a);
  const labels = labelsFor([...named], allLabels);
  const cliffs = describeCliffs({ cliffs: L.cliffs, groups, funding, traced, labels, links: linksOut, relayers });
  const fall = fallOfCrash(L, { groups, funding, traced, labels, links: linksOut, relayers });
  // other launches of the dev: before the create (earlierLaunches) and in the window, once per mint
  const devLaunches = [...new Map([...earlierLaunches, ...(devSweep?.creates || [])].filter(x => x.mint && x.mint !== mint).map(x => [x.mint, x])).values()]
    .sort((a, b) => a.time - b.time || (a.mint < b.mint ? -1 : 1));
  const devLocks = (devSweep?.locks || []).filter(x => x.mint === mint);
  const generatedAt = new Date().toISOString();
  const earlier = earlierCrashOf(L.series, L.peak?.t);
  // a wallet added only for its link (role 'linked') was not traced: its funding and exits were not read
  dataQuality.untracedBursts = untracedBurstsOf(L, w => !!Wl[w] && !(Wl[w].roles?.length === 1 && Wl[w].roles[0] === 'linked'));
  const c = {
    version: CASE_VERSION, mint, source,
    generatedAt,
    token, window: W, solUsdNow: data.solUsdNow,
    market: {
      launchT, launchSource: data.launchSource, migrationT: L.migrationT, earlyEnd: L.earlyEnd, supply: L.supply,
      peak: L.peak, peakHigh: L.peakHigh, last: L.last, lowAfterPeak: L.lowAfterPeak, drawdownPct: L.drawdownPct,
      series: L.series.map(b => [b.t, round(b.mcap, 0), round(b.vol, 0)]),
      bursts: L.bursts.map(b => ({ ...b, sellers: b.sellers.map(s => ({ w: s.w, tok: round(s.tok, 0), sol: round(s.sol, 4), usd: round(s.usd, 2), sigs: s.sigs.slice(0, 3) })) })),
      cliffs, ...(fall ? { fallAfterPeak: fall } : {}), usualSellUsd: round(L.usualSellUsd, 2),
      traders: L.wallets.size, trades: L.rows.length,
      // all selling in the counted crash events, each second once (see crashTally)
      crashSol: round(crashTally(L).sol, 4),
      ...(earlier ? { earlierCrash: earlier } : {}),
    },
    dev: sel.dev ? {
      addr: sel.dev, how: 'create_signer', createSig: creation.sig, createSlot: creation.slot, createT: creation.t,
      feeRecipient,
      funding: funding.get(sel.dev) || null,
      feeClaims: devFeeClaims, feeClaimsComplete: devSweep ? !!devSweep.complete : false,
      sweep: devSweep,
      ...(feeRecipient && feeRecipient !== sel.dev ? { feeRecipientSweep: recipientSweep } : {}),
      fundingActivity: devChain.map(n => ({ addr: n.addr, ...(actOut(fundAct.get(n.addr)) || { n: null, spanSec: null, busy: null }) })),
      trades: Wl[sel.dev]?.trades,
      feeShares, launches: devLaunches, launchesRead, locks: devLocks,
      ...(createBuy ? { createBuy } : {}),
    } : null,
    groups: groups.map(({ headRef, ...g }) => ({ ...g, returned: g.returned.slice(0, 200) })),
    links: linksOut,
    labels,
    bundles: [...bundleRes.bundles, ...crossRes.bundles],
    snipers,
    delegateSells,
    addressActivity, busyFunders,
    volume, dataQuality, events, wallets: Wl,
    limits,
  };
  // only when the window starts at the launch: otherwise a seller's buys before the window are not seen;
  // a labelled bot or service and a gas sponsor found by the cosign checks are left out (C9)
  // sells moved to their owner after the reads above (delegate and relayed trades, see reattribute) can
  // make a wallet an overseller that was not read: read those now (their links are not added; the
  // oversold list gets their source), within the same seller cap
  if (!linkChecks.skipped && data.launchInWindow && origin.origins.length < ORIGIN_SELLERS && rpcUsed() <= rpcBudget) {
    const late = originCands(new Set(origin.origins.map(o => o.w)), ORIGIN_SELLERS - origin.origins.length);
    if (late.length) {
      const more = await tokenOrigins({ sellers: late, rows: L.rows, mint, isTrader: a => L.wallets.has(a), deps: { tokenAccountOf, accountHistory: (acct, o) => (rpcUsed() > rpcBudget ? Promise.resolve({ txs: [], exhausted: false }) : history(acct, { dir: 'before', sig: o.sig, slot: o.slot, limit: o.limit })) } })
        .catch(() => ({ origins: [], records: [], failed: 1 }));
      origin.origins.push(...more.origins);
      linkChecks.origins = { ...linkChecks.origins, lateSellers: late.length, lateReads: sum(more.origins, o => o.reads), lateFailed: more.failed || 0 };
    }
  }
  const oversold = data.launchInWindow ? oversoldOf({ L, groups, origins: origin.origins, isRelayer, notTrader: w => (!!allLabels[w] && NOT_A_TRADER.has(allLabels[w].kind)) || sponsors.includes(w), roles, supply }) : [];
  if (oversold.length) c.oversold = oversold;
  // a read of a seller's token account that stopped before it found where the extra tokens came from
  const cut = oversold.filter(o => o.source.kind === 'unknown' && o.complete === false);
  if (cut.length) c.limits.push(`For ${cut.length === 1 ? '1 wallet' : `${cut.length} wallets`} that sold more of the token than ${cut.length === 1 ? 'it' : 'they'} bought, the read of ${cut.length === 1 ? 'its' : 'their'} token account history stopped (up to ${ORIGIN_READS} transactions each) before it found where the extra tokens came from: ${listing(cut.slice(0, 3).map(o => o.addr))}${cut.length > 3 ? ` and ${cut.length - 3} more` : ''}.`);
  const devTake = devTakeOf(c, { devTraceFailed });
  if (devTake) c.devTake = devTake;
  const feeRec = feeRecipientOf(c);
  if (feeRec) c.feeRecipient = feeRec;
  const holderRewards = holderRewardsOf(c);
  if (holderRewards) c.holderRewards = holderRewards;
  c.findings = writeFindings(c);
  c.verdict = verdictFor(c);
  c.limits.push(
    'Wallets funded from exchanges, bridges or long-used wallets cannot be linked by funding; such links are reported as weak or not at all.',
    (() => {
      const ex = [];
      if (delegateSells.length) ex.push(`${delegateSells.length === 1 ? 'one sell' : `${delegateSells.length} sells`} that a delegate made out of another wallet's token account`);
      if (relayedRows.length) ex.push(`${relayedRows.length === 1 ? 'one trade' : `${relayedRows.length} trades`} that one wallet sent for another wallet whose tokens moved in ${relayedRows.length === 1 ? 'it' : 'them'}`);
      return ex.length
        ? `CoinGecko attributes a trade to the wallet that sent it; tokens bought for another wallet are counted for the sender, except ${listing(ex)}, which ${delegateSells.length + relayedRows.length === 1 ? 'counts' : 'count'} for that wallet.`
        : 'CoinGecko attributes a trade to the wallet that sent it; tokens bought for another wallet are counted for the sender.';
    })(),
    // the small-wallet clause only when the case gives a small-wallet figure with its range
    `Only ${wallets.length} wallets were traced on chain (selection rules in the method section)${volume?.testable && volume.fundingFound > 0 && volume.ciHigh != null ? '; the small-wallet figure is a sample estimate with its 95% range' : ''}.`,
  );
  const u = ctx.usage;
  c.usage = {
    coingeckoCalls: u.cg.calls, rpcCalls: u.rpc.calls, rpcByMethod: { ...u.rpc.byMethod }, heliusCredits: u.rpc.credits, rpcMode: rpcMode(),
    seconds: Math.round((Date.now() - started) / 1000),
    cached: { cg: u.cg.cached, rpc: u.rpc.cached },
    rpcFallbacks: u.rpc.fallbacks,
    jito: { calls: u.jito.calls, cached: u.jito.cached },
  };
  c.usage.firstRun = firstRunOf(prev, c.usage, generatedAt);
  c.usage.firstSeen = firstSeenOf(prev, c.usage.firstRun, generatedAt);
  progress('memo', 'Writing the case memo');
  c.memo = await writeMemo(c, { previous: prev?.memo }).catch(e => ({ mode: 'error', text: '', error: safeMessage(e) }));
  if (write) fs.writeFileSync(caseFile(mint), JSON.stringify(c));
  progress('done', `Case written: ${c.verdict.label}`);
  return c;
}
