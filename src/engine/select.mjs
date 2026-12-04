// Step 3: choose which wallets to trace on chain. Tracing costs RPC calls, so the set is bounded:
// the dev, the first buyers, the biggest early buyers, the wallets that sold in a burst, the top
// earners, the biggest buyers, plus a random sample of small wallets to measure fake volume.
import { sample } from '../util.mjs';

export const CAPS = { early: 100, dumpers: 70, profit: 25, whales: 15, volumeSample: 60, sweep: 140 };

// The stretch whose small-wallet volume is measured: from migration to the first dump, or from
// launch when that leaves under 10 minutes (a token dumped right after migration). A stretch still
// under 10 minutes is too short to say anything, and is left empty.
export const MIN_VOLUME_WINDOW = 600;
export function volumeWindow({ launchT, L }) {
  const end = L.bursts[0]?.start ?? (L.peak.t + 3600);
  let start = L.migrationT ?? launchT;
  if (end - start < MIN_VOLUME_WINDOW) start = launchT;
  return end - start < MIN_VOLUME_WINDOW ? { activeStart: start, activeEnd: start } : { activeStart: start, activeEnd: end };
}

export function selectWallets({ token, launchT, L, rnd, caps = CAPS }) {
  const all = [...L.wallets.values()];
  const roles = new Map();
  const add = (w, r) => { if (!w) return; (roles.get(w) || roles.set(w, new Set()).get(w)).add(r); };

  let dev = token.developer;
  if (!dev || !L.wallets.has(dev)) dev = L.rows.find(r => r.pool === token.launchPool && r.side === 'buy')?.w || dev;
  if (dev && L.wallets.has(dev)) add(dev, 'dev');

  for (const w of all) if (w.firstBuy && w.firstBuy.slot <= L.firstSlot + 3) add(w.addr, 'first_slots');

  all.filter(w => w.firstBuy && w.firstBuy.t <= L.earlyEnd && !w.botLike)
    .sort((a, b) => b.tokIn - a.tokIn).slice(0, caps.early).forEach(w => add(w.addr, 'early'));

  let n = 0;
  for (const b of L.bursts) for (const s of b.sellers) {
    if (n >= caps.dumpers) break;
    if (s.sol >= 0.1 || s.usd >= 20) { add(s.w, 'dumper'); n++; }
  }

  all.filter(w => w.solIn > 0 && !w.botLike).sort((a, b) => b.netSol - a.netSol).slice(0, caps.profit).forEach(w => add(w.addr, 'top_profit'));
  all.filter(w => !w.botLike).sort((a, b) => b.tokIn - a.tokIn).slice(0, caps.whales).forEach(w => add(w.addr, 'whale'));

  // small wallets trading in the busy stretch between migration (or launch) and the first dump
  const { activeStart, activeEnd } = volumeWindow({ launchT, L });
  const population = all.filter(w => w.n <= 6 && w.first.t >= activeStart && w.first.t < activeEnd && !roles.has(w.addr));
  const picked = sample(population.map(w => w.addr), caps.volumeSample, rnd);
  for (const w of picked) add(w, 'volume_sample');

  return { roles, dev: roles.has(dev) ? dev : null, volume: { activeStart, activeEnd, population: population.map(w => w.addr), sample: picked } };
}

export function anchorsFor(L, w) {
  const s = L.wallets.get(w);
  return { fund: s.firstBuy || s.first, sweep: s.lastSell || s.last };
}

export function sweepTargets(roles, L, cap = CAPS.sweep) {
  const score = w => {
    const r = roles.get(w), s = L.wallets.get(w);
    return (r.has('dev') ? 1e9 : 0) + (r.has('dumper') ? 1e6 : 0) + (r.has('top_profit') ? 1e5 : 0) + (s?.solOut || 0);
  };
  return [...roles.keys()].filter(w => {
    const r = roles.get(w), s = L.wallets.get(w);
    if (r.size === 1 && r.has('volume_sample')) return false;
    return r.has('dev') || r.has('dumper') || r.has('top_profit') || (s?.solOut || 0) >= 1;
  }).sort((a, b) => score(b) - score(a)).slice(0, cap);
}
