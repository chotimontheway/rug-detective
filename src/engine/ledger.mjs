// Step 2: turn raw CoinGecko trades into a ledger: per-wallet totals, a market cap series,
// launch buying, migration, and coordinated sell bursts (many wallets selling in the same seconds).
import { WSOL } from '../config.mjs';
import { median, sum } from '../util.mjs';

export function normalize(trades, mint) {
  const out = [];
  for (const t of trades) {
    const sell = t.from_token_address === mint, buy = t.to_token_address === mint;
    if (sell === buy) continue;
    const other = sell ? t.to_token_address : t.from_token_address;
    const otherAmt = sell ? +t.to_token_amount : +t.from_token_amount;
    out.push({
      t: Math.floor(Date.parse(t.block_timestamp) / 1000),
      slot: t.block_number,
      sig: t.tx_hash,
      w: t.tx_from_address,
      pool: t.pool_address,
      dex: t.pool_dex,
      side: sell ? 'sell' : 'buy',
      tok: sell ? +t.from_token_amount : +t.to_token_amount,
      sol: other === WSOL ? otherAmt : null,
      usd: +t.volume_in_usd || 0,
      price: sell ? +t.price_from_in_usd : +t.price_to_in_usd,
      solUsd: other === WSOL ? (sell ? +t.price_to_in_usd : +t.price_from_in_usd) : null,
      anomalous: !!t.is_anomalous,
    });
  }
  out.sort((a, b) => a.slot - b.slot || a.t - b.t);
  return out;
}

export function walletStats(rows) {
  const W = new Map();
  for (const r of rows) {
    let w = W.get(r.w);
    if (!w) W.set(r.w, w = { addr: r.w, n: 0, nBuy: 0, nSell: 0, tokIn: 0, tokOut: 0, solIn: 0, solOut: 0, usdIn: 0, usdOut: 0, first: null, firstBuy: null, lastSell: null, last: null, pools: new Set() });
    w.n++; w.pools.add(r.pool);
    const ref = { t: r.t, sig: r.sig, slot: r.slot };
    if (!w.first) w.first = ref;
    w.last = ref;
    if (r.side === 'buy') { w.nBuy++; w.tokIn += r.tok; w.solIn += r.sol || 0; w.usdIn += r.usd; if (!w.firstBuy) w.firstBuy = ref; }
    else { w.nSell++; w.tokOut += r.tok; w.solOut += r.sol || 0; w.usdOut += r.usd; w.lastSell = ref; }
  }
  for (const w of W.values()) {
    w.netSol = w.solOut - w.solIn;
    w.netUsd = w.usdOut - w.usdIn;
    // arbitrage and market making bots: many trades, almost no net position
    w.botLike = w.n >= 40 && w.tokIn > 0 && Math.abs(w.tokIn - w.tokOut) / w.tokIn < 0.02;
    w.pools = w.pools.size;
  }
  return W;
}

// Market cap per minute from non-anomalous trades (anomalous prices are often outliers),
// volume from every trade.
export function minuteSeries(rows, supply) {
  const M = new Map();
  for (const r of rows) {
    const m = Math.floor(r.t / 60) * 60;
    let b = M.get(m);
    if (!b) M.set(m, b = { t: m, close: null, high: null, low: null, vol: 0, buys: 0, sells: 0 });
    b.vol += r.usd; r.side === 'buy' ? b.buys++ : b.sells++;
    if (!r.anomalous && r.price > 0) {
      b.close = r.price; b.high = Math.max(b.high ?? 0, r.price); b.low = Math.min(b.low ?? Infinity, r.price);
    }
  }
  const s = [...M.values()].sort((a, b) => a.t - b.t);
  let last = null;
  for (const b of s) { if (b.close == null) b.close = last; else last = b.close; }
  return s.filter(b => b.close != null).map(b => ({ t: b.t, mcap: b.close * supply, high: (b.high ?? b.close) * supply, low: (b.low ?? b.close) * supply, vol: b.vol, buys: b.buys, sells: b.sells }));
}

// Seconds in which many different wallets sold at once and the price broke. Returns up to 3
// non-overlapping bursts. A burst needs at least 5 sellers, selling far above the busiest ordinary
// seconds (4 times the median of the next 100 busiest, and at least 0.5% of all selling), and a
// price fall of at least 20% across it. Thresholds are relative because wash trading can make total
// volume huge; the price condition keeps out the busy sell seconds of a launch, where bots sell
// into rising prices.
export function sellBursts(rows, { minSellers = 5 } = {}) {
  const sells = rows.filter(r => r.side === 'sell');
  // value each sell from its SOL leg when it has one (anomalous trades can carry odd USD volumes)
  const val = r => (r.sol != null && r.solUsd ? r.sol * r.solUsd : r.usd);
  const totalSellUsd = sum(sells, val);
  const bySec = new Map();
  for (const r of sells) { const s = bySec.get(r.t) || bySec.set(r.t, { t: r.t, usd: 0 }).get(r.t); s.usd += val(r); }
  const seconds = [...bySec.values()].sort((a, b) => b.usd - a.usd);
  const ref = median(seconds.slice(1, 101).map(s => s.usd)) || 0;
  const bursts = [];
  for (const top of seconds.slice(0, 30)) {
    if (bursts.length >= 3) break;
    if (bursts.some(b => top.t >= b.start - 5 && top.t <= b.end + 5)) continue;
    let start = top.t, end = top.t;
    // extend only over neighbouring seconds of comparable selling
    while (bySec.get(start - 1)?.usd >= top.usd * 0.5 && top.t - start < 5) start--;
    while (bySec.get(end + 1)?.usd >= top.usd * 0.5 && end - top.t < 5) end++;
    const inB = sells.filter(r => r.t >= start && r.t <= end);
    const sellers = new Map();
    for (const r of inB) { const s = sellers.get(r.w) || sellers.set(r.w, { w: r.w, tok: 0, sol: 0, usd: 0, sigs: [] }).get(r.w); s.tok += r.tok; s.sol += r.sol || 0; s.usd += val(r); s.sigs.push(r.sig); }
    const usd = sum(inB, val);
    if (sellers.size < minSellers) continue;
    const p = priceAround(rows, start, end);
    const fall = p.before && p.after ? 1 - p.after / p.before : 0;
    const standsOut = usd >= 4 * ref && usd >= totalSellUsd * 0.005;
    if (!standsOut || fall < 0.2) continue;
    const slots = [...new Set(inB.map(r => r.slot))].sort((a, b) => a - b);
    bursts.push({ priceFallPct: fall * 100,
      start, end, slots: [slots[0], slots.at(-1)], trades: inB.length,
      sellers: [...sellers.values()].sort((a, b) => b.sol - a.sol || b.usd - a.usd),
      sol: sum(inB, r => r.sol), usd, tok: sum(inB, r => r.tok),
      anomalousTrades: inB.filter(r => r.anomalous).length,
      anomalousSol: sum(inB.filter(r => r.anomalous), r => r.sol),
    });
  }
  return bursts.sort((a, b) => b.sol - a.sol || b.usd - a.usd);
}

// Price just before a moment (last non-anomalous trade) and the median trade price in the minute after.
export function priceAround(rows, t0, t1) {
  let before = null;
  for (const r of rows) { if (r.t >= t0) break; if (!r.anomalous && r.price > 0) before = r.price; }
  const after = median(rows.filter(r => r.t > t1 && r.t <= t1 + 60 && r.price > 0).map(r => r.price));
  return { before, after };
}

// Token balance of each wallet at time T from its trades (CoinGecko attributes a trade to its signer).
export function holdingsAt(rows, T) {
  const H = new Map();
  for (const r of rows) { if (r.t > T) break; H.set(r.w, (H.get(r.w) || 0) + (r.side === 'buy' ? r.tok : -r.tok)); }
  return H;
}

// The most a set of wallets held together (net of their sells) at any moment up to T, and when.
// Gross buying is not used: wash trading on the curve can push it past 100% of supply.
export function peakCombinedHolding(rows, wallets, T) {
  let cur = 0, peak = 0, at = null;
  for (const r of rows) {
    if (r.t > T) break;
    if (!wallets.has(r.w)) continue;
    cur += r.side === 'buy' ? r.tok : -r.tok;
    if (cur > peak) { peak = cur; at = r.t; }
  }
  return { tok: peak, t: at };
}

export function buildLedger({ token, launchT, trades }) {
  const rows = normalize(trades, token.mint);
  if (!rows.length) throw new Error('No trades for this token in the window');
  const supply = token.supplyAtLaunch || 1e9;
  const wallets = walletStats(rows);
  const series = minuteSeries(rows, supply);
  const firstSlot = rows[0].slot;
  const migrationT = token.launchpad?.completedAt ? Math.floor(Date.parse(token.launchpad.completedAt) / 1000)
    : (rows.find(r => r.pool !== token.launchPool)?.t ?? null);
  const peak = series.reduce((a, b) => (b.mcap > (a?.mcap ?? 0) ? b : a), null);
  const lastBar = series.at(-1);
  const lowAfterPeak = series.filter(b => b.t >= peak.t).reduce((a, b) => (b.mcap < a.mcap ? b : a), peak);
  const bursts = sellBursts(rows);
  for (const b of bursts) {
    const p = priceAround(rows, b.start, b.end);
    b.mcapBefore = p.before ? p.before * supply : null;
    b.mcapAfter = p.after ? p.after * supply : null;
  }
  const earlyEnd = Math.min(migrationT ?? Infinity, launchT + 600);
  const solUsdAt = t => { let v = null; for (const r of rows) { if (r.t > t && v) break; if (r.solUsd) v = r.solUsd; } return v; };
  return {
    rows, supply, wallets, series, firstSlot, migrationT, earlyEnd,
    peak: { t: peak.t, mcap: peak.mcap },
    last: { t: lastBar.t, mcap: lastBar.mcap },
    lowAfterPeak: { t: lowAfterPeak.t, mcap: lowAfterPeak.mcap },
    drawdownPct: peak.mcap ? (1 - lowAfterPeak.mcap / peak.mcap) * 100 : null,
    bursts,
    anomalous: { trades: rows.filter(r => r.anomalous).length, sol: sum(rows.filter(r => r.anomalous), r => r.sol) },
    solUsdAt,
  };
}
