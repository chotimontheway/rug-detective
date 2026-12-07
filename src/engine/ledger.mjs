// Step 2: turn raw CoinGecko trades into a ledger: per-wallet totals, a market cap series,
// launch buying, migration, sell bursts (many wallets selling in the same seconds) and cliffs (the
// steepest one-minute falls of the market cap, with who sold in them).
// Before anything is counted, three kinds of rows are cleaned, and dataQuality reports each:
// - rows against another token (this token as the quote of someone else's pool, for example
//   "PATRICK / Pois") are not trades of this token and are left out;
// - multi-hop routes, where the token goes into the signer and out again in the same transaction,
//   are netted: no buy and no sell, and their volume counts once;
// - anomalous rows whose price is far off the ordinary trades around them (arbitrage hops) keep
//   their token amount when it is plausible, but their SOL and USD are left out of every total.
import { WSOL } from '../config.mjs';
import { median, sum } from '../util.mjs';
import { isOnCurve } from '../solana.mjs';

// US dollar stablecoins on Solana: USDC, USDT, USD1, PYUSD
export const STABLES = new Set([
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
  'USD1ttGY1N17NEEHLmELoaybftRBUSErhqYiQzvEmuB', '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo',
]);
export const ARB_FACTOR = 5;            // an anomalous price this many times outside its neighbours' range is an arbitrage hop
export const ARB_MAX_SUPPLY_SHARE = 0.01; // its token amount still counts when it is at most this share of supply
export const ROUTE_TOLERANCE = 0.02;    // token in and out of the signer within this share is a route
export const AFTER_CAP_SEC = 1800;      // how long after a burst the next trade may come to set its price
const toUnix = s => Math.floor(Date.parse(s) / 1000);

export function normalize(trades, mint) {
  const out = [];
  for (const t of trades) {
    const sell = t.from_token_address === mint, buy = t.to_token_address === mint;
    if (sell === buy) continue;
    const other = sell ? t.to_token_address : t.from_token_address;
    const otherAmt = sell ? +t.to_token_amount : +t.from_token_amount;
    out.push({
      t: toUnix(t.block_timestamp),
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
      counter: other,
      // traded against a token that is neither SOL nor a dollar stablecoin
      cross: other !== WSOL && !STABLES.has(other),
    });
  }
  out.sort((a, b) => a.slot - b.slot || a.t - b.t);
  return out;
}

const lowerBound = (a, x) => { let lo = 0, hi = a.length; while (lo < hi) { const m = (lo + hi) >> 1; if (a[m] < x) lo = m + 1; else hi = m; } return lo; };
const upperBound = (a, x) => { let lo = 0, hi = a.length; while (lo < hi) { const m = (lo + hi) >> 1; if (a[m] <= x) lo = m + 1; else hi = m; } return lo; };

// Anomalous rows whose price, taken from their own legs, lies more than ARB_FACTOR times outside the
// prices of ordinary rows in nearby slots: above the highest or below the lowest (same slot and two
// either side, widened only when fewer than three ordinary rows are there). The range, not the
// median, is the yardstick because in a crash the price falls many times over within a slot or two,
// and real dump sales then sit far from the median but inside the range. Their SOL and USD are set to
// zero (raw values kept in rawSol and rawUsd); a row whose token amount is implausible is dropped.
export function markArbRows(rows, { supply = 1e9 } = {}) {
  const clean = rows.filter(r => !r.anomalous && !r.cross && r.price > 0).sort((a, b) => a.slot - b.slot);
  const slots = clean.map(r => r.slot);
  const refRange = slot => {
    for (const span of [2, 10, 50, 250]) {
      const lo = lowerBound(slots, slot - span), hi = upperBound(slots, slot + span);
      if (hi - lo >= 3 || (span === 250 && hi > lo)) {
        let min = Infinity, max = 0;
        for (let i = lo; i < hi; i++) { const p = clean[i].price; if (p < min) min = p; if (p > max) max = p; }
        return { min, max };
      }
    }
    return null;
  };
  const stats = { count: 0, sol: 0, usd: 0, dropped: 0 };
  for (const r of rows) {
    if (!r.anomalous || r.cross || !(r.tok > 0)) continue;
    const value = r.sol != null && r.solUsd ? r.sol * r.solUsd : r.usd;
    const ref = value > 0 ? refRange(r.slot) : null;
    if (!ref) continue;
    const price = value / r.tok;
    const off = price > ref.max * ARB_FACTOR ? price / ref.max : price < ref.min / ARB_FACTOR ? price / ref.min : null;
    if (off == null) continue;
    r.arb = true; r.priceOff = off; r.rawSol = r.sol; r.rawUsd = r.usd;
    stats.count++; stats.sol += r.sol || 0; stats.usd += r.usd || 0;
    if (r.sol != null) r.sol = 0;
    r.usd = 0;
    if (r.tok > ARB_MAX_SUPPLY_SHARE * supply) { r.drop = true; stats.dropped++; }
  }
  return stats;
}

// Multi-hop routes: within one transaction the signer receives the token and gives it away again
// (for example PATRICK to Pois to SOL, or an arbitrage between two pools). When the legs cancel
// within ROUTE_TOLERANCE none of them is a buy or a sell. The route's volume is counted once, on
// its biggest leg against SOL or a stablecoin (none when every leg is against another token).
export function netRoutes(rows, { tolerance = ROUTE_TOLERANCE } = {}) {
  const byTx = new Map();
  for (const r of rows) { const k = r.sig + '|' + r.w; (byTx.get(k) || byTx.set(k, []).get(k)).push(r); }
  const stats = { txs: 0, rows: 0 };
  for (const legs of byTx.values()) {
    if (legs.length < 2) continue;
    const tin = sum(legs.filter(r => r.side === 'buy'), r => r.tok), tout = sum(legs.filter(r => r.side === 'sell'), r => r.tok);
    if (!tin || !tout || Math.abs(tin - tout) > tolerance * Math.max(tin, tout)) continue;
    const keep = legs.filter(r => !r.cross).sort((a, b) => b.usd - a.usd)[0] || null;
    for (const r of legs) {
      r.routed = true;
      if (r.rawUsd === undefined) r.rawUsd = r.usd;
      if (r !== keep) r.usd = 0;
    }
    stats.txs++; stats.rows += legs.length;
  }
  return stats;
}

// The cleaning above, in order. rows: the trades that count (buys and sells of this token against
// SOL or a stablecoin). seriesRows: rows for price and volume (counted rows plus each route once).
export function cleanRows(all, { supply = 1e9 } = {}) {
  const arb = markArbRows(all, { supply });
  const live = all.filter(r => !r.drop);
  const routed = netRoutes(live);
  const cross = { count: 0, usd: 0 };
  const rows = [];
  for (const r of live) {
    if (r.routed) continue;
    if (r.cross) { cross.count++; cross.usd += r.usd; continue; }
    rows.push(r);
  }
  const seriesRows = live.filter(r => !r.cross);
  return { rows, seriesRows, arb, routed, cross };
}

// A wallet that bought this many times what it ever held at once turns its inventory over like a bot.
export const BOT_TURNOVER = 5;

export function walletStats(rows) {
  const W = new Map();
  for (const r of rows) {
    let w = W.get(r.w);
    if (!w) W.set(r.w, w = { addr: r.w, n: 0, nBuy: 0, nSell: 0, tokIn: 0, tokOut: 0, solIn: 0, solOut: 0, usdIn: 0, usdOut: 0, first: null, firstBuy: null, lastSell: null, last: null, pools: new Set(), bal: 0, peakHold: 0 });
    w.n++; w.pools.add(r.pool);
    const ref = { t: r.t, sig: r.sig, slot: r.slot };
    if (!w.first) w.first = ref;
    w.last = ref;
    if (r.side === 'buy') {
      w.nBuy++; w.tokIn += r.tok; w.solIn += r.sol || 0; w.usdIn += r.usd;
      w.bal += r.tok; if (w.bal > w.peakHold) w.peakHold = w.bal;
      // the first buy carries what it cost, so a funding trace can tell funding from a small payout
      if (!w.firstBuy) w.firstBuy = { ...ref, sol: r.sol };
    } else { w.nSell++; w.tokOut += r.tok; w.solOut += r.sol || 0; w.usdOut += r.usd; w.bal -= r.tok; w.lastSell = ref; }
  }
  for (const w of W.values()) {
    w.netSol = w.solOut - w.solIn;
    w.netUsd = w.usdOut - w.usdIn;
    // how many times over a wallet bought what it ever held at once (its inventory turnover)
    w.turnover = w.peakHold > 0 ? w.tokIn / w.peakHold : null;
    // arbitrage and market making bots turn their inventory over many times: many buys and many sells,
    // and BOT_TURNOVER times or more bought in all than ever held at once. A wallet that sells its bag
    // in many small pieces, or that ends flat after claiming and selling for an operator, is not one.
    w.botLike = w.n >= 40 && Math.min(w.nBuy, w.nSell) >= 15 && w.turnover != null && w.turnover >= BOT_TURNOVER;
    w.pools = w.pools.size;
    delete w.bal;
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
// non-overlapping bursts in time order. A burst needs at least 5 sellers, selling far above the
// busiest ordinary seconds (4 times the median of the next 100 busiest, and at least 0.5% of all
// selling), and a price fall of at least 20% across it. The busiest ordinary seconds are taken
// outside the first 10 minutes after launch, where trading is busy by nature. Thresholds are
// relative because wash trading can make total volume huge; the price condition keeps out the busy
// sell seconds of a launch, where bots sell into rising prices. Arbitrage rows (see markArbRows) are
// not sales into the market: they neither make a seller nor add to a burst, and arbRows counts them.
// value a row from its SOL leg when it has one (anomalous trades can carry odd USD volumes)
export const valueOf = r => (r.sol != null && r.solUsd ? r.sol * r.solUsd : r.usd);
const inLaunchOf = launchT => t => launchT != null && t >= launchT && t < launchT + 600;

// The usual busiest sell seconds: the median of the 100 busiest seconds of selling after the very
// busiest one, leaving out the first 10 minutes after launch (launch trading is busy by nature).
// The yardstick of the burst rule (4 times this) and of the cliff findings.
export function usualSellSecond(rows, { launchT = null } = {}) {
  const bySec = new Map();
  for (const r of rows) if (r.side === 'sell' && !r.arb) bySec.set(r.t, (bySec.get(r.t) || 0) + valueOf(r));
  const inLaunch = inLaunchOf(launchT);
  return median([...bySec.entries()].filter(([t]) => !inLaunch(t)).map(([, usd]) => usd).sort((a, b) => b - a).slice(1, 101)) || 0;
}

// What wallets did in the seconds [start, end]: each seller's sells and buys there. A wallet that
// bought back at least ROUND_TRIP_SHARE of what it sold in those seconds made a round trip, not a
// sale: it is no seller and its rows add nothing to the selling. Buyers are counted beside them.
export const ROUND_TRIP_SHARE = 0.98;
function secondsActivity(rows, start, end) {
  const inB = rows.filter(r => r.t >= start && r.t <= end && !r.arb);
  const per = new Map();
  for (const r of inB) {
    const s = per.get(r.w) || per.set(r.w, { w: r.w, tok: 0, sol: 0, usd: 0, sigs: [], boughtTok: 0, boughtSol: 0, sells: [] }).get(r.w);
    if (r.side === 'sell') { s.tok += r.tok; s.sol += r.sol || 0; s.usd += valueOf(r); s.sigs.push(r.sig); s.sells.push(r); }
    else { s.boughtTok += r.tok; s.boughtSol += r.sol || 0; }
  }
  const sellers = [], roundTrips = [];
  for (const s of per.values()) {
    if (!(s.tok > 0)) continue;
    (s.boughtTok >= ROUND_TRIP_SHARE * s.tok ? roundTrips : sellers).push(s);
  }
  sellers.sort((a, b) => b.sol - a.sol || b.usd - a.usd || (a.w < b.w ? -1 : 1));
  const sells = sellers.flatMap(s => s.sells);
  const buys = inB.filter(r => r.side === 'buy');
  const buyers = new Set(buys.map(r => r.w));
  return {
    sellers: sellers.map(({ sells: _s, boughtTok, boughtSol, ...s }) => ({ ...s, ...(boughtTok ? { boughtTok, boughtSol } : {}) })),
    sells, roundTrips: roundTrips.map(s => s.w).sort(),
    buySol: sum(buys, r => r.sol), buyTok: sum(buys, r => r.tok), buyUsd: sum(buys, valueOf), buyers: buyers.size,
  };
}

// Seconds in which many different wallets sold at once and the price broke. Returns up to 3
// non-overlapping bursts in time order. A burst needs at least 5 net sellers (a wallet that bought
// back what it sold in the same seconds is not one), selling far above the busiest ordinary seconds
// (4 times usualSellSecond, and at least 0.5% of all selling), and a price fall of at least 20% from
// the last trade before it to the end of the burst. Thresholds are relative because wash trading can
// make total volume huge; the price condition keeps out the busy sell seconds of a launch, where bots
// sell into rising prices. Arbitrage rows (see markArbRows) are not sales into the market: they neither
// make a seller nor add to a burst, and arbRows counts them.
export function sellBursts(rows, { minSellers = 5, launchT = null, priceRows = rows } = {}) {
  const sells = rows.filter(r => r.side === 'sell' && !r.arb);
  const totalSellUsd = sum(sells, valueOf);
  const bySec = new Map();
  for (const r of sells) { const s = bySec.get(r.t) || bySec.set(r.t, { t: r.t, usd: 0 }).get(r.t); s.usd += valueOf(r); }
  const seconds = [...bySec.values()].sort((a, b) => b.usd - a.usd || a.t - b.t);
  const ref = usualSellSecond(rows, { launchT });
  const bursts = [];
  for (const top of seconds.slice(0, 30)) {
    if (bursts.length >= 3) break;
    if (bursts.some(b => top.t >= b.start - 5 && top.t <= b.end + 5)) continue;
    let start = top.t, end = top.t;
    // extend only over neighbouring seconds of comparable selling
    while (bySec.get(start - 1)?.usd >= top.usd * 0.5 && top.t - start < 5) start--;
    while (bySec.get(end + 1)?.usd >= top.usd * 0.5 && end - top.t < 5) end++;
    const act = secondsActivity(rows, start, end);
    const inB = act.sells;
    const usd = sum(inB, valueOf);
    if (act.sellers.length < minSellers) continue;
    const p = priceAround(priceRows, start, end);
    const fall = p.before && p.after ? 1 - p.after / p.before : 0;
    const standsOut = usd >= 4 * ref && usd >= totalSellUsd * 0.005;
    if (!standsOut || fall < 0.2) continue;
    const slots = [...new Set(inB.map(r => r.slot))].sort((a, b) => a - b);
    bursts.push({ priceFallPct: fall * 100,
      start, end, slots: [slots[0], slots.at(-1)], trades: inB.length,
      sellers: act.sellers,
      sol: sum(inB, r => r.sol), usd, tok: sum(inB, r => r.tok),
      buyers: act.buyers, buySol: act.buySol, buyTok: act.buyTok, roundTrips: act.roundTrips,
      anomalousTrades: inB.filter(r => r.anomalous).length,
      anomalousSol: sum(inB.filter(r => r.anomalous), r => r.sol),
      usualUsd: ref, timesUsual: ref ? usd / ref : null,
      arbRows: rows.filter(r => r.arb && r.side === 'sell' && r.t >= start && r.t <= end).length,
    });
  }
  return bursts.sort((a, b) => a.start - b.start);
}

// Prices around a moment [t0, t1] (a burst), from ordinary trades only (anomalous prints never set a
// price):
// - before: the last trade before t0;
// - after: the price at the end of the moment, the median of the trades in its last slot that has any
//   ('end'); when the moment holds only anomalous prints, the next trade within capSec, and how long
//   after it came ('next_trade');
// - minuteAfter: the median of the minute after t1, which can hold a later wave of selling, so it is
//   reported apart and never decides the 20% rule;
// - later: the median of the trades 5 to 10 minutes after t1 (else the last one up to 10 minutes
//   after), to tell a fall that lasted from one that was bought back.
export function priceAround(rows, t0, t1, { capSec = AFTER_CAP_SEC } = {}) {
  const ok = r => !r.anomalous && r.price > 0;
  let before = null;
  for (const r of rows) { if (r.t >= t0) break; if (ok(r)) before = r.price; }
  const inside = rows.filter(r => r.t >= t0 && r.t <= t1 && ok(r));
  const minute = rows.filter(r => r.t > t1 && r.t <= t1 + 60 && ok(r)).map(r => r.price);
  const late = rows.filter(r => r.t >= t1 + 300 && r.t <= t1 + 600 && ok(r)).map(r => r.price);
  let later = late.length ? median(late) : null;
  if (later == null) { const upTo = rows.filter(r => r.t > t1 && r.t <= t1 + 600 && ok(r)); if (upTo.length) later = upTo.at(-1).price; }
  const extra = { minuteAfter: minute.length ? median(minute) : null, later };
  if (inside.length) {
    const lastSlot = inside.at(-1).slot;
    return { before, after: median(inside.filter(r => r.slot === lastSlot).map(r => r.price)), afterSource: 'end', afterLagSec: 0, ...extra };
  }
  const next = rows.find(r => r.t > t1 && r.t <= t1 + capSec && ok(r));
  if (next) return { before, after: next.price, afterSource: 'next_trade', afterLagSec: next.t - t1, ...extra };
  return { before, after: null, afterSource: null, afterLagSec: null, ...extra };
}

// The steepest one-minute falls of the market cap, close to close (the close of a minute with no
// trade is the last close before it, so the fall always happened inside the later minute): up to max
// falls of minFallPct or more, steepest first. Each comes with what happened in that minute: every
// net seller (biggest first), the buying beside it, its busiest second of selling against the usual
// busiest seconds (ref), and the burst it holds, if any.
export const CLIFF_MIN_FALL_PCT = 30;
export function minuteCliffs(series, rows, { minFallPct = CLIFF_MIN_FALL_PCT, max = 3, ref = 0, peakT = null, bursts = [] } = {}) {
  const falls = [];
  for (let i = 1; i < series.length; i++) {
    const a = series[i - 1], b = series[i];
    if (!(a.mcap > 0) || !(b.mcap >= 0)) continue;
    const fallPct = (1 - b.mcap / a.mcap) * 100;
    if (fallPct >= minFallPct) falls.push({ t: b.t, fromT: a.t, fromMcap: a.mcap, toMcap: b.mcap, fallPct });
  }
  falls.sort((x, y) => y.fallPct - x.fallPct || x.t - y.t);
  // bought back: as for a burst, 5 to 10 minutes after the minute began the market cap stood at or
  // above where it was before the fall (the median close of those minutes, or the last close within
  // 10 minutes when none of them traded)
  const laterOf = t => {
    const late = series.filter(b => b.t >= t + 300 && b.t <= t + 600 && b.mcap > 0).map(b => b.mcap);
    if (late.length) return median(late);
    const upTo = series.filter(b => b.t > t && b.t <= t + 600 && b.mcap > 0);
    return upTo.length ? upTo.at(-1).mcap : null;
  };
  return falls.slice(0, max).map(f => {
    const mcapLater = laterOf(f.t);
    const end = f.t + 59;
    const act = secondsActivity(rows, f.t, end);
    const bySec = new Map();
    for (const r of act.sells) { const s = bySec.get(r.t) || bySec.set(r.t, { t: r.t, usd: 0, ws: new Set() }).get(r.t); s.usd += valueOf(r); s.ws.add(r.w); }
    const top = [...bySec.values()].sort((a, b) => b.usd - a.usd || a.t - b.t)[0] || null;
    const burst = bursts.findIndex(b => b.start <= end && b.end >= f.t);
    // every burst that overlaps the minute (a burst can end in it while another lies inside it)
    const all = bursts.map((b, j) => (b.start <= end && b.end >= f.t ? j : -1)).filter(j => j >= 0);
    return {
      ...f,
      mcapLater, boughtBack: !!(mcapLater && f.fromMcap && mcapLater >= f.fromMcap),
      afterPeak: peakT == null ? null : f.t >= peakT,
      sellersTotal: act.sellers.length, trades: act.sells.length,
      sol: sum(act.sells, r => r.sol), tok: sum(act.sells, r => r.tok), usd: sum(act.sells, valueOf),
      buyers: act.buyers, buySol: act.buySol, buyTok: act.buyTok, roundTrips: act.roundTrips.length,
      busiestSecond: top ? { t: top.t, usd: top.usd, sellers: top.ws.size } : null,
      usualUsd: ref, timesUsual: top && ref ? top.usd / ref : null,
      burst: burst >= 0 ? burst : null,
      ...(all.length > 1 ? { bursts: all } : {}),
      sellers: act.sellers,
    };
  });
}

// The fall from the peak to the lowest one-minute close after it, as one stretch (from the minute
// after the peak's to the end of the low's): all selling and all buying in it (over hours the same
// wallets trade both ways, so the totals are gross), the wallets that sold and did not buy back what
// they sold (net sellers, biggest first, as in a one-minute fall), and its steepest one-minute fall. It
// describes a crash that came without a lasting burst of selling and without one of the cliffs at or
// after the peak; it changes no rule (its sellers are not crash sellers). null when the low is the
// peak itself.
export function fallAfterPeak({ rows, series, peak, lowAfterPeak }) {
  if (!peak || !lowAfterPeak || !(lowAfterPeak.t > peak.t) || !(peak.mcap > 0)) return null;
  const start = peak.t + 60, end = lowAfterPeak.t + 59;
  const act = secondsActivity(rows, start, end);
  const inF = rows.filter(r => r.t >= start && r.t <= end && !r.arb);
  const sells = inF.filter(r => r.side === 'sell'), buys = inF.filter(r => r.side === 'buy');
  let steepest = null;
  for (let i = 1; i < series.length; i++) {
    const a = series[i - 1], b = series[i];
    if (b.t <= peak.t || b.t > lowAfterPeak.t || !(a.mcap > 0)) continue;
    const fallPct = (1 - b.mcap / a.mcap) * 100;
    if (!steepest || fallPct > steepest.fallPct) steepest = { t: b.t, fromMcap: a.mcap, toMcap: b.mcap, fallPct };
  }
  return {
    t: start, fromT: peak.t, toT: lowAfterPeak.t, endT: end, seconds: lowAfterPeak.t - peak.t,
    fromMcap: peak.mcap, toMcap: lowAfterPeak.mcap, fallPct: (1 - lowAfterPeak.mcap / peak.mcap) * 100, afterPeak: true,
    sellersTotal: new Set(sells.map(r => r.w)).size, trades: sells.length,
    sol: sum(sells, r => r.sol || 0), tok: sum(sells, r => r.tok), usd: sum(sells, valueOf),
    buyers: act.buyers, buyTrades: buys.length, buySol: act.buySol, buyTok: act.buyTok,
    netSellers: act.sellers.length, roundTrips: act.roundTrips.length,
    busiestSecond: null, usualUsd: 0, timesUsual: null, burst: null,
    steepest, sellers: act.sellers,
  };
}

// Token balance of each wallet at time T from its trades (CoinGecko attributes a trade to its signer).
export function holdingsAt(rows, T) {
  const H = new Map();
  for (const r of rows) { if (r.t > T) break; H.set(r.w, (H.get(r.w) || 0) + (r.side === 'buy' ? r.tok : -r.tok)); }
  return H;
}
// The pool the token traded in before it left its launch curve: the launch pool, unless that is the
// pool it migrated to (CoinGecko lists no curve pool for some tokens, and then the oldest pool is the
// new one).
export function curvePoolOf(token) {
  const p = token?.launchPool || null;
  return p && p !== token?.launchpad?.migratedPool ? p : null;
}
// Token balance of each wallet when the token left its launch curve at time T: the rows before T, and
// the rows of second T that came before the migration (on the curve pool, or read from the chain for
// the create transaction); a trade in the new pool in that second came after it.
export function holdingsAtMigration(rows, T, curvePool = null) {
  const H = new Map();
  for (const r of rows) {
    if (r.t > T) break;
    if (r.t === T && !(r.source === 'chain' || (curvePool && r.pool === curvePool))) continue;
    H.set(r.w, (H.get(r.w) || 0) + (r.side === 'buy' ? r.tok : -r.tok));
  }
  return H;
}

// The most a set of wallets held together (net of their sells) at any moment up to T, and when.
// Gross buying is not used: wash trading on the curve can push it past 100% of supply. When T is the
// moment the token left its launch curve (migrationT), the rows of that second count as in
// holdingsAtMigration: only those before the migration (on the curve pool, or read from the chain).
export function peakCombinedHolding(rows, wallets, T, { migrationT = null, curvePool = null } = {}) {
  let cur = 0, peak = 0, at = null;
  for (const r of rows) {
    if (r.t > T) break;
    if (!wallets.has(r.w)) continue;
    if (migrationT != null && r.t === T && T === migrationT && !(r.source === 'chain' || (curvePool && r.pool === curvePool))) continue;
    cur += r.side === 'buy' ? r.tok : -r.tok;
    if (cur > peak) { peak = cur; at = r.t; }
  }
  return { tok: peak, t: at };
}

// Bursts (with the prices around each), the dump, the usual busiest seconds and the cliffs: everything
// that names sellers, so it can be rebuilt when sells move to another wallet (see reattribute).
function sellingOf({ rows, seriesRows, series, peak, supply, launchT }) {
  const bursts = sellBursts(rows, { launchT, priceRows: seriesRows });
  for (const b of bursts) {
    const p = priceAround(seriesRows, b.start, b.end);
    b.mcapBefore = p.before ? p.before * supply : null;
    b.mcapAfter = p.after ? p.after * supply : null;
    b.afterSource = p.afterSource;
    b.afterLagSec = p.afterLagSec;
    b.mcapMinuteAfter = p.minuteAfter ? p.minuteAfter * supply : null;
    b.mcapLater = p.later ? p.later * supply : null;
    // bought back: 5 to 10 minutes later the market cap stood at or above where it was before the burst
    b.boughtBack = !!(b.mcapLater && b.mcapBefore && b.mcapLater >= b.mcapBefore);
    b.afterPeak = b.start >= peak.t;
    // how far the market cap had already fallen from its peak when the burst began
    b.fallenFromPeakPct = b.afterPeak && b.mcapBefore && peak.mcap ? Math.max(0, (1 - b.mcapBefore / peak.mcap) * 100) : null;
  }
  // "the dump": the first burst at or after the peak whose fall lasted (not bought back)
  const dump = bursts.find(b => b.afterPeak && !b.boughtBack) || null;
  const usualUsd = usualSellSecond(rows, { launchT });
  const cliffs = minuteCliffs(series, rows, { ref: usualUsd, peakT: peak.t, bursts });
  markCrashCliffs(bursts, cliffs, peak.t);
  return { bursts, dump, usualUsd, cliffs };
}

// A one-minute fall at or after the peak counts as a crash event only when its selling was at least
// CLIFF_EVENT_SHARE of the SOL of the case's biggest crash event (a counted burst or a cliff at or
// after the peak): a late minute of a few tenths of a SOL after the crash is a fall of a dead token, not
// part of the crash. A minute whose fall was bought back (boughtBack, as for a burst) does not set the
// size of the biggest event: one huge minute that the market bought back does not push a real crash
// minute after it out of the crash. Each cliff at or after the peak gets crashEvent (true or false) and,
// when dropped, biggestEventSol (the SOL of that biggest event); a cliff before the peak keeps
// crashEvent null.
export const CLIFF_EVENT_SHARE = 0.2;
export function markCrashCliffs(bursts, cliffs, peakT) {
  const counted = bursts.filter(b => b.start >= peakT && !b.boughtBack);
  const after = cliffs.filter(cl => cl.afterPeak !== false && (peakT == null || cl.t >= peakT));
  const maxSol = Math.max(0, ...counted.map(b => b.sol || 0), ...after.filter(cl => !cl.boughtBack).map(cl => cl.sol || 0));
  for (const cl of cliffs) {
    if (!after.includes(cl)) { cl.crashEvent = null; continue; }
    cl.crashEvent = (cl.sol || 0) >= CLIFF_EVENT_SHARE * maxSol * (1 - 1e-9);
    if (!cl.crashEvent) cl.biggestEventSol = maxSol;
  }
  return cliffs;
}

// The seconds of selling in the counted crash events, each second once: a cliff covers its minute
// [t, t + 59], a burst its seconds [start, end]; overlapping or touching spans are merged. Returns the
// merged spans [{ start, end }] in time order.
export function mergeSpans(spans) {
  const xs = spans.filter(s => s && s.end >= s.start).map(s => ({ start: s.start, end: s.end })).sort((a, b) => a.start - b.start || a.end - b.end);
  const out = [];
  for (const s of xs) {
    const last = out.at(-1);
    if (last && s.start <= last.end + 1) last.end = Math.max(last.end, s.end);
    else out.push({ ...s });
  }
  return out;
}
// Net sellers of every merged span (secondsActivity: a wallet that bought back what it sold in a span
// is no seller there): { spans, sellers: Map(w -> { sol, usd, tok }) } summed over the spans.
export function spanSellers(rows, spans) {
  const merged = mergeSpans(spans);
  const per = new Map();
  for (const sp of merged) {
    for (const s of secondsActivity(rows, sp.start, sp.end).sellers) {
      const e = per.get(s.w) || per.set(s.w, { sol: 0, usd: 0, tok: 0 }).get(s.w);
      e.sol += s.sol || 0; e.usd += s.usd || 0; e.tok += s.tok || 0;
    }
  }
  return { spans: merged, sellers: per };
}

// Sells a delegate made out of another wallet's token account count for that wallet (the owner).
// CoinGecko books a trade to its signer, so the ledger first names the delegate; once a delegate move is
// confirmed, reattribute(L, moves) gives each matching sell row (same transaction, the delegate as
// seller, the same token amount within 2%) to the owner, keeps the delegate in row.signer, and rebuilds
// wallet stats, bursts, the dump and cliffs, so the owner is a seller wherever its tokens were sold.
// The same is done for relayed trades (see relayMoves): a move with side 'buy' moves a buy row.
// Price, volume and the market cap series do not change. moves: [{ sig, owner, delegate, tok, side,
// row }] (side defaults to 'sell'; row: the very row to move, as relayMoves gives it). A move without
// a row moves the first matching row it has not moved already, so two moves never take one row and
// one move never takes two. Returns the moved rows [{ sig, owner, delegate, tok, sol, side }] (L is
// changed in place).
export function reattribute(L, moves, { launchT = null } = {}) {
  const moved = [];
  const taken = new Set();
  for (const mv of moves) {
    const side = mv.side || 'sell';
    const r = mv.row
      ? (L.rows.includes(mv.row) && mv.row.w === mv.delegate && !taken.has(mv.row) ? mv.row : null)
      : L.rows.find(x => !taken.has(x) && x.sig === mv.sig && x.w === mv.delegate && x.side === side && Math.abs(x.tok - mv.tok) <= 0.02 * Math.max(x.tok, mv.tok));
    if (!r) continue;
    taken.add(r);
    r.signer = r.w; r.w = mv.owner;
    moved.push({ sig: r.sig, owner: mv.owner, delegate: mv.delegate, tok: r.tok, sol: r.sol, side });
  }
  if (moved.length) rebuildSelling(L, { launchT });
  return moved;
}

// wallet stats, bursts, the dump and cliffs again, after rows changed hands or order
export function rebuildSelling(L, { launchT = null } = {}) {
  L.wallets = walletStats(L.rows);
  const peak = L.series.find(b => b.t === L.peak.t) || { t: L.peak.t, mcap: L.peak.mcap };
  const x = sellingOf({ rows: L.rows, seriesRows: L.seriesRows, series: L.series, peak, supply: L.supply, launchT });
  L.bursts = x.bursts; L.dump = x.dump; L.usualSellUsd = x.usualUsd; L.cliffs = x.cliffs;
}

// Relayed trades. CoinGecko books a trade to the wallet that sent it (tx_from_address, the fee payer):
// a gas sponsor, a relayer or an order keeper that sends trades for other people gets their trades.
// records: transactions read on chain (txRecord in links.mjs: tok is this token's change per owner,
// ownerSol the SOL each of those owners gained or lost, signers who signed).
// A row is relayed when, in its transaction, the row's wallet's own balance of this token did not move
// (less than 1% of the row's amount) and exactly one other owner's balance moved the row's way (rose
// for a buy, fell for a sell) by the row's amount within 2%: that owner traded. For a sell the owner
// must have signed the transaction or got SOL in it (a drainer that sells a victim's tokens with a
// delegate approval keeps the SOL: that sell stays the drainer's). The owner must be a wallet (an
// address on the curve): when it is a program's account (an order escrow a keeper fills, a pool's
// vault in a route), the row is not the sender's own trade, but there is no wallet to move it to, so it
// stays and is listed in escrow. One owner's change in one transaction stands for one row only: when
// two rows of a transaction match it, the closer one takes it (the first on a tie), so the owner's
// tokens are never counted twice. which(row) chooses the rows to look at. Returns { moves, escrow },
// each [{ sig, owner, delegate (the row's wallet), tok, side, row }] in row order; moves go to
// reattribute.
export function relayRows(rows, records, { which = () => true, isWallet = isOnCurve } = {}) {
  const bySig = records instanceof Map ? records : new Map(records.map(r => [r.sig, r]));
  const best = new Map();
  rows.forEach((r, i) => {
    if (!(r.tok > 0) || !which(r)) return;
    const rec = bySig.get(r.sig);
    if (!rec?.tok) return;
    if (Math.abs(rec.tok[r.w] || 0) >= 0.01 * r.tok) return;
    const want = r.side === 'buy' ? 1 : -1;
    const hits = Object.entries(rec.tok).filter(([o, d]) => o !== r.w && Math.sign(d) === want && Math.abs(Math.abs(d) - r.tok) <= 0.02 * r.tok);
    if (hits.length !== 1) return;
    const [owner, d] = hits[0];
    const wallet = isWallet(owner) !== false;
    if (wallet && r.side === 'sell' && !((rec.signers || []).includes(owner) || (rec.ownerSol?.[owner] ?? 0) > 0)) return;
    const k = `${r.sig}|${owner}`, gap = Math.abs(Math.abs(d) - r.tok), cur = best.get(k);
    if (!cur || gap < cur.gap) best.set(k, { i, gap, wallet, mv: { sig: r.sig, owner, delegate: r.w, tok: r.tok, side: r.side, row: r } });
  });
  const picked = [...best.values()].sort((a, b) => a.i - b.i);
  return { moves: picked.filter(x => x.wallet).map(x => x.mv), escrow: picked.filter(x => !x.wallet).map(x => x.mv) };
}
// the moves alone (see relayRows)
export const relayMoves = (rows, records, opts) => relayRows(rows, records, opts).moves;

// Trades CoinGecko does not list, read from the chain (the creator's buy inside the create transaction
// when the launch curve is not in CoinGecko's pool list). Each row is { t, slot, sig, w, side, tok,
// sol, usd, ... } and carries source 'chain'; a row with first: true goes before the other rows of its
// slot (the create comes first in its block). Rows already in the ledger (same signature and wallet)
// are skipped. The market cap series is not changed (prices come from CoinGecko). Returns the rows
// added (L is changed in place: rows, wallet stats, bursts, the dump and cliffs).
export function addChainRows(L, rows, { launchT = null } = {}) {
  const added = [];
  for (const x of rows) {
    if (L.rows.some(r => r.sig === x.sig && r.w === x.w)) continue;
    const row = { pool: null, dex: null, price: x.tok > 0 && x.usd ? x.usd / x.tok : null, solUsd: null, anomalous: false, counter: null, cross: false, ...x, source: 'chain' };
    let i = L.rows.findIndex(r => r.slot > row.slot || (r.slot === row.slot && (row.first || r.t > row.t)));
    if (i < 0) i = L.rows.length;
    L.rows.splice(i, 0, row);
    added.push(row);
  }
  if (added.length) rebuildSelling(L, { launchT });
  return added;
}

// Rows inside one slot come from CoinGecko in no particular order. A running sum (the supply a group
// held at once) can peak at a moment that never existed when a buy is put before a sell that came
// first. slotsToOrder lists the slots up to time T whose order can change the peak of the combined
// holding of each wallet set in sets: slots where the set both bought and sold, and where putting the
// buys first would lift the running sum above the peak reached with the sells put first. Each slot is
// { slot, gain } (gain: how much higher the peak could be), biggest first.
export function slotsToOrder(rows, sets, T) {
  const need = new Map();
  for (const set of sets) {
    const bySlot = new Map();
    for (const r of rows) {
      if (r.t > T) break;
      if (!set.has(r.w)) continue;
      const e = bySlot.get(r.slot) || bySlot.set(r.slot, { slot: r.slot, buy: 0, sell: 0 }).get(r.slot);
      if (r.side === 'buy') e.buy += r.tok; else e.sell += r.tok;
    }
    // the lowest possible peak: sells first in every slot
    let cur = 0, low = 0;
    const slots = [...bySlot.values()].sort((a, b) => a.slot - b.slot);
    const start = new Map();
    for (const e of slots) { start.set(e.slot, cur); cur -= e.sell; cur += e.buy; low = Math.max(low, cur); }
    for (const e of slots) {
      if (!(e.buy > 0 && e.sell > 0)) continue;
      const high = start.get(e.slot) + e.buy;
      if (high > low + 1e-6) need.set(e.slot, Math.max(need.get(e.slot) || 0, high - low));
    }
  }
  return [...need.entries()].map(([slot, gain]) => ({ slot, gain })).sort((a, b) => b.gain - a.gain || a.slot - b.slot);
}

// Put the rows of each slot in orders (Map slot -> [signature in block order]) in that order. Rows
// whose signature is not in the list keep their place after the listed ones. Returns how many slots
// changed order.
export function orderWithinSlots(rows, orders) {
  let changed = 0;
  for (const [slot, sigs] of orders) {
    if (!Array.isArray(sigs)) continue;
    const pos = new Map(sigs.map((s, i) => [s, i]));
    const idx = [];
    rows.forEach((r, i) => { if (r.slot === slot) idx.push(i); });
    if (idx.length < 2) continue;
    const these = idx.map(i => rows[i]);
    const sorted = these.map((r, k) => ({ r, k, p: pos.has(r.sig) ? pos.get(r.sig) : Infinity })).sort((a, b) => a.p - b.p || a.k - b.k).map(x => x.r);
    if (sorted.some((r, k) => r !== these[k])) changed++;
    idx.forEach((i, k) => { rows[i] = sorted[k]; });
  }
  return changed;
}

// launchSlot: the slot of the creation transaction. launchInWindow: whether the creation lies inside
// the analysed window (for an older token it does not, and there are no launch buyers to find).
export function buildLedger({ token, launchT, trades, launchSlot = null, launchInWindow = true }) {
  const supply = token.supplyAtLaunch || 1e9;
  const clean = cleanRows(normalize(trades, token.mint), { supply });
  const rows = clean.rows;
  if (!rows.length) throw new Error('No trades for this token in the window');
  const wallets = walletStats(rows);
  const series = minuteSeries(clean.seriesRows, supply);
  const firstSlot = launchInWindow ? (launchSlot ?? rows[0].slot) : null;
  const completedT = token.launchpad?.completedAt ? toUnix(token.launchpad.completedAt) : null;
  const migrationT = completedT ?? (token.launchPool && rows.some(r => r.pool === token.launchPool) ? (rows.find(r => r.pool !== token.launchPool)?.t ?? null) : null);
  // the peak is the highest one-minute close; the highest single ordinary print is kept beside it
  const peak = series.reduce((a, b) => (b.mcap > (a?.mcap ?? 0) ? b : a), null);
  const peakHigh = series.reduce((a, b) => (b.high > (a?.high ?? 0) ? b : a), null);
  const lastBar = series.at(-1);
  const lowAfterPeak = series.filter(b => b.t >= peak.t).reduce((a, b) => (b.mcap < a.mcap ? b : a), peak);
  const { bursts, dump, usualUsd, cliffs } = sellingOf({ rows, seriesRows: clean.seriesRows, series, peak, supply, launchT });
  // the launch stretch (first 10 minutes, or up to migration) exists only when the launch is in the window
  const earlyEnd = launchInWindow && launchT != null ? Math.min(migrationT ?? Infinity, launchT + 600) : null;
  const solUsdAt = t => { let v = null; for (const r of rows) { if (r.t > t && v) break; if (r.solUsd) v = r.solUsd; } return v; };
  return {
    rows, seriesRows: clean.seriesRows, supply, wallets, series, firstSlot, migrationT, earlyEnd, curvePool: curvePoolOf(token),
    peak: { t: peak.t, mcap: peak.mcap, basis: 'minute_close' },
    peakHigh: peakHigh ? { t: peakHigh.t, mcap: peakHigh.high } : null,
    last: { t: lastBar.t, mcap: lastBar.mcap },
    lowAfterPeak: { t: lowAfterPeak.t, mcap: lowAfterPeak.mcap },
    drawdownPct: peak.mcap ? (1 - lowAfterPeak.mcap / peak.mcap) * 100 : null,
    bursts, dump, cliffs, usualSellUsd: usualUsd,
    anomalous: { trades: rows.filter(r => r.anomalous).length, sol: sum(rows.filter(r => r.anomalous), r => r.sol) },
    hygiene: { arbRowsExcluded: clean.arb, routedRowsNetted: clean.routed, crossPairRowsExcluded: clean.cross },
    solUsdAt,
  };
}
