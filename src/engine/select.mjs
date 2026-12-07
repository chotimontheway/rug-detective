// Step 3: choose which wallets to trace on chain. Tracing costs RPC calls, so the set is bounded:
// the dev (the token's creator), the first buyers, the biggest early buyers, the wallets that sold
// in a burst, the top earners, the biggest buyers, plus a random sample of small wallets to
// measure fake volume, and the biggest sellers of the steepest one-minute falls (cliffs).
import { sample } from '../util.mjs';

// dumpers: sellers of the bursts that are not crash events (before the peak, or bought back);
// crashDumpers: every seller of CRASH_SELL_MIN (0.1 SOL or $20) or more in the counted crash bursts (E4)
export const CAPS = { early: 100, dumpers: 70, crashDumpers: 150, profit: 25, whales: 15, volumeSample: 60, sweep: 140, cliffSellers: 20 };
// labels (data/addresses.json) of these kinds keep a wallet out of the early, whale and top earner
// slots; never out of the dev, dump or cliff roles, and a label never changes an evidence level
export const NOT_A_TRADER = new Set(['bot', 'mev', 'service', 'exchange', 'program', 'launchpad']);

// "The dump": the first burst at or after the peak whose fall lasted (bursts before the peak are not
// the crash, and a burst that was bought back within minutes did not crash it).
export const dumpOf = L => ('dump' in L ? L.dump : L.bursts.find(b => b.start >= L.peak.t && !b.boughtBack)) ?? null;

// The stretch whose small-wallet volume is measured: from migration to the dump (or to an hour
// after the peak when there is no dump), or from launch when that leaves under 10 minutes (a token
// dumped right after migration). A stretch still under 10 minutes is too short to say anything, and
// is left empty. The stretch never leaves the analysed window.
export const MIN_VOLUME_WINDOW = 600;
export function volumeWindow({ launchT, L, window = null }) {
  const lo = window?.from ?? -Infinity, hi = window?.to ?? Infinity;
  const dump = dumpOf(L);
  const end = Math.min(dump ? dump.start : L.peak.t + 3600, hi);
  const base = launchT != null ? Math.max(launchT, lo) : Number.isFinite(lo) ? lo : (L.rows[0]?.t ?? 0);
  let start = Math.max(L.migrationT ?? base, lo);
  if (end - start < MIN_VOLUME_WINDOW) start = base;
  return end - start < MIN_VOLUME_WINDOW ? { activeStart: start, activeEnd: start } : { activeStart: start, activeEnd: end };
}

// dev: the creator from the create transaction, or null when it is unknown. The dev is traced
// whether or not it traded in the window; no other wallet ever takes its place.
// labels: address -> { name, kind }. Bot-like wallets (inventory turned over many times, see
// walletStats) and labelled bots or services are kept out of the early and whale slots; only labelled
// ones out of the top earner slot (net SOL is not inflated by churn).
export function selectWallets({ token, launchT, L, rnd, caps = CAPS, dev = null, window = null, labels = {} }) {
  const all = [...L.wallets.values()];
  const roles = new Map();
  const add = (w, r) => { if (!w) return; (roles.get(w) || roles.set(w, new Set()).get(w)).add(r); };
  const labelled = w => !!labels[w] && NOT_A_TRADER.has(labels[w].kind);

  if (dev) add(dev, 'dev');

  // launch buyers exist only when the launch lies inside the analysed window
  if (L.firstSlot != null) for (const w of all) if (w.firstBuy && w.firstBuy.slot <= L.firstSlot + 3) add(w.addr, 'first_slots');
  if (L.earlyEnd != null) {
    all.filter(w => w.firstBuy && w.firstBuy.t <= L.earlyEnd && !w.botLike && !labelled(w.addr))
      .sort((a, b) => b.tokIn - a.tokIn).slice(0, caps.early).forEach(w => add(w.addr, 'early'));
  }

  // every seller of 0.1 SOL or $20 or more in the counted crash bursts (at or after the peak, not bought
  // back), up to caps.crashDumpers; then the sellers of the other bursts at or after the peak and of the
  // earlier ones while the dumpers stay under caps.dumpers
  const big = s => s.sol >= 0.1 || s.usd >= 20;
  const dumpers = new Set();
  const counted = L.bursts.filter(b => b.start >= L.peak.t && !b.boughtBack);
  const crashCap = caps.crashDumpers ?? caps.dumpers;
  for (const b of counted) for (const s of b.sellers) {
    if (dumpers.size >= crashCap) break;
    if (big(s) && !dumpers.has(s.w)) { add(s.w, 'dumper'); dumpers.add(s.w); }
  }
  const rest = [...L.bursts.filter(b => b.start >= L.peak.t && b.boughtBack), ...L.bursts.filter(b => b.start < L.peak.t)];
  for (const b of rest) for (const s of b.sellers) {
    if (dumpers.size >= caps.dumpers) break;
    if (big(s) && !dumpers.has(s.w)) { add(s.w, 'dumper'); dumpers.add(s.w); }
  }

  all.filter(w => w.solIn > 0 && !labelled(w.addr)).sort((a, b) => b.netSol - a.netSol || (a.addr < b.addr ? -1 : 1)).slice(0, caps.profit).forEach(w => add(w.addr, 'top_profit'));
  all.filter(w => !w.botLike && !labelled(w.addr)).sort((a, b) => b.tokIn - a.tokIn).slice(0, caps.whales).forEach(w => add(w.addr, 'whale'));

  // small wallets trading in the busy stretch between migration (or launch) and the dump
  const { activeStart, activeEnd } = volumeWindow({ launchT, L, window });
  const population = all.filter(w => w.n <= 6 && w.first.t >= activeStart && w.first.t < activeEnd && !roles.has(w.addr));
  const picked = sample(population.map(w => w.addr), caps.volumeSample, rnd);
  for (const w of picked) add(w, 'volume_sample');

  // the biggest sellers of each cliff that no other role traces (a sampled wallet may also be one):
  // the top five of every cliff first, then the next ones, up to caps.cliffSellers. Chosen after the
  // sample, so the sample does not depend on the cliffs.
  let left = caps.cliffSellers || 0;
  const traced = w => { const r = roles.get(w); return !!r && !(r.size === 1 && r.has('volume_sample')); };
  for (const [from, to] of [[0, 5], [5, Infinity]]) {
    for (const c of L.cliffs || []) for (const s of c.sellers.slice(from, to)) {
      if (left <= 0) break;
      if (traced(s.w) || !(s.sol >= 0.1 || s.usd >= 20)) continue;
      add(s.w, 'cliff_seller'); left--;
    }
  }

  return { roles, dev: dev && roles.has(dev) ? dev : null, volume: { activeStart, activeEnd, population: population.map(w => w.addr), sample: picked } };
}

// Trace anchors. A trader: funding right before its first buy, money out after its last sell. The
// dev: funding right before the create transaction (createAnchor { sig, slot, t }); its activity
// after launch is read over the whole window instead of from one anchor.
export function anchorsFor(L, w, dev = null, createAnchor = null) {
  if (dev && w === dev && createAnchor) return { fund: createAnchor, sweep: null };
  const s = L.wallets.get(w);
  if (!s) return { fund: null, sweep: null };
  return { fund: s.firstBuy || s.first, sweep: s.lastSell || s.last };
}

// Cliff sellers have their own budget (caps.cliffSellers in selectWallets): they are swept on top of
// the cap, so adding them never pushes out a wallet the other roles would sweep.
export function sweepTargets(roles, L, cap = CAPS.sweep) {
  const score = w => {
    const r = roles.get(w), s = L.wallets.get(w);
    return (r.has('dev') ? 1e9 : 0) + (r.has('dumper') ? 1e6 : 0) + (r.has('top_profit') ? 1e5 : 0) + (s?.solOut || 0);
  };
  const cliff = [], rest = [];
  for (const [w, r] of roles) {
    if (r.has('cliff_seller')) { cliff.push(w); continue; }
    if (r.size === 1 && r.has('volume_sample')) continue;
    if (r.has('dev') || r.has('dumper') || r.has('top_profit') || (L.wallets.get(w)?.solOut || 0) >= 1) rest.push(w);
  }
  return [...rest.sort((a, b) => score(b) - score(a)).slice(0, cap), ...cliff];
}
