import test from 'node:test';
import assert from 'node:assert/strict';
import { normalize, walletStats, sellBursts, holdingsAt, priceAround, markArbRows, cleanRows, buildLedger } from '../src/engine/ledger.mjs';

const MINT = 'MintAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAApump';
const WSOL = 'So11111111111111111111111111111111111111112';
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const trade = (o) => ({
  pool_address: 'P1', pool_dex: 'pumpswap', block_number: 100, block_timestamp: '2026-12-02T17:00:00Z', tx_hash: 'sig' + Math.random(),
  tx_from_address: 'W1', kind: 'buy', from_token_address: WSOL, to_token_address: MINT, from_token_amount: '1', to_token_amount: '1000',
  price_from_in_usd: '70', price_to_in_usd: '0.07', volume_in_usd: '70', is_anomalous: false, ...o,
});

test('buy or sell comes from the token addresses, not the kind field', () => {
  // CoinGecko says "buy" from the pool's point of view, but the wallet gave away the token
  const rows = normalize([trade({ kind: 'buy', from_token_address: MINT, to_token_address: WSOL, from_token_amount: '500', to_token_amount: '0.5', price_from_in_usd: '0.07', price_to_in_usd: '70' })], MINT);
  assert.equal(rows[0].side, 'sell');
  assert.equal(rows[0].tok, 500);
  assert.equal(rows[0].sol, 0.5);
});

test('SOL is counted only on SOL pairs', () => {
  const rows = normalize([trade({ from_token_address: USDC, from_token_amount: '70' })], MINT);
  assert.equal(rows[0].side, 'buy');
  assert.equal(rows[0].sol, null);
});

test('trades that do not involve the token are ignored', () => {
  assert.equal(normalize([trade({ to_token_address: USDC })], MINT).length, 0);
});

test('wallet totals and net SOL', () => {
  const rows = normalize([
    trade({ tx_from_address: 'A', from_token_amount: '2', to_token_amount: '1000', block_number: 1 }),
    trade({ tx_from_address: 'A', from_token_address: MINT, to_token_address: WSOL, from_token_amount: '1000', to_token_amount: '5', price_from_in_usd: '0.35', price_to_in_usd: '70', block_number: 2, block_timestamp: '2026-12-02T17:10:00Z' }),
  ], MINT);
  const w = walletStats(rows).get('A');
  assert.equal(w.solIn, 2);
  assert.equal(w.solOut, 5);
  assert.equal(w.netSol, 3);
  assert.equal(w.firstBuy.slot, 1);
  assert.equal(w.lastSell.slot, 2);
});

// 50 ordinary buys and small sells, then 12 wallets selling in one second (each sale moving the price
// from 0.28 toward endPrice), then a trade at endPrice
function dumpScenario(endPrice) {
  const raw = [];
  for (let i = 0; i < 50; i++) {
    const ts = `2026-12-02T17:${String(10 + (i % 30)).padStart(2, '0')}:${String(i).padStart(2, '0')}Z`;
    raw.push(trade({ tx_from_address: 'B' + i, block_number: i * 2, block_timestamp: ts, price_to_in_usd: '0.28' }));
    raw.push(trade({ tx_from_address: 'S' + i, from_token_address: MINT, to_token_address: WSOL, from_token_amount: '10', to_token_amount: '0.04', price_from_in_usd: '0.28', price_to_in_usd: '70', volume_in_usd: '2.8', block_number: i * 2 + 1, block_timestamp: ts }));
  }
  for (let i = 0; i < 12; i++) raw.push(trade({ tx_from_address: 'D' + i, from_token_address: MINT, to_token_address: WSOL, from_token_amount: '1000', to_token_amount: '4', price_from_in_usd: String(0.28 + (endPrice - 0.28) * (i + 1) / 12), price_to_in_usd: '70', volume_in_usd: '280', block_number: 900, block_timestamp: '2026-12-02T17:50:09Z' }));
  raw.push(trade({ tx_from_address: 'X', to_token_amount: '100', price_to_in_usd: String(endPrice), block_number: 950, block_timestamp: '2026-12-02T17:50:30Z' }));
  return normalize(raw, MINT);
}

test('a second where many wallets sell together and the price breaks is a burst', () => {
  const b = sellBursts(dumpScenario(0.01));
  assert.equal(b.length, 1);
  assert.equal(b[0].sellers.length, 12);
  assert.equal(b[0].sol, 48);
});

test('heavy selling into a rising price is not a dump', () => {
  assert.equal(sellBursts(dumpScenario(0.35)).length, 0);
});

test('holdings at a time follow buys minus sells', () => {
  const rows = normalize([
    trade({ tx_from_address: 'A', to_token_amount: '1000', block_timestamp: '2026-12-02T17:00:00Z' }),
    trade({ tx_from_address: 'A', from_token_address: MINT, to_token_address: WSOL, from_token_amount: '400', to_token_amount: '1', block_number: 101, block_timestamp: '2026-12-02T17:05:00Z' }),
  ], MINT);
  assert.equal(holdingsAt(rows, Date.parse('2026-12-02T17:01:00Z') / 1000).get('A'), 1000);
  assert.equal(holdingsAt(rows, Date.parse('2026-12-02T17:06:00Z') / 1000).get('A'), 600);
});

// Section: timed scenarios: t(s) is 2026-12-02 17:00:00 UTC plus s seconds, one slot per second
const T0 = Date.parse('2026-12-02T17:00:00Z') / 1000;
const at = sec => new Date((T0 + sec) * 1000).toISOString().replace('.000Z', 'Z');
const buyAt = (w, sec, price, o = {}) => trade({ tx_from_address: w, block_number: 1000 + sec, block_timestamp: at(sec), to_token_amount: '1000', from_token_amount: String(1000 * price / 70), price_to_in_usd: String(price), price_from_in_usd: '70', volume_in_usd: String(1000 * price), ...o });
const sellAt = (w, sec, price, tok = 10, o = {}) => trade({ tx_from_address: w, block_number: 1000 + sec, block_timestamp: at(sec), from_token_address: MINT, to_token_address: WSOL, from_token_amount: String(tok), to_token_amount: String(tok * price / 70), price_from_in_usd: String(price), price_to_in_usd: '70', volume_in_usd: String(tok * price), ...o });
const ordinary = (raw, from, to, price) => { for (let s = from, i = 0; s < to; s += 30, i++) { raw.push(buyAt('B' + s, s, typeof price === 'function' ? price(s) : price)); raw.push(sellAt('S' + s, s + 1, typeof price === 'function' ? price(s) : price)); } };

// 12 wallets sell at 17:50:09 at prices falling to 5% of the start; what follows is set by the test
function finalDump(after = []) {
  const raw = [];
  ordinary(raw, 0, 1500, 0.28);
  for (let i = 0; i < 12; i++) raw.push(sellAt('D' + i, 3009, 0.28 * (1 - i * 0.95 / 11), 1000));
  for (const a of after) raw.push(buyAt('X' + a.sec, 3009 + a.sec, a.price, a.anomalous ? { is_anomalous: true } : {}));
  return normalize(raw, MINT);
}

test('a burst is judged by the price at its own end: the median of its last slot', () => {
  // the 12 sales share one slot, so the end price is their median, 0.28 x (1 - 5.5 x 0.95 / 11)
  for (const rows of [finalDump(), finalDump([{ sec: 180, price: 0.01 }])]) {
    const b = sellBursts(rows);
    assert.equal(b.length, 1);
    assert.equal(b[0].sellers.length, 12);
    const p = priceAround(rows, 3009 + T0, 3009 + T0);
    assert.equal(p.afterSource, 'end');
    assert.equal(p.afterLagSec, 0);
    assert.ok(Math.abs(p.after - 0.147) < 1e-9, String(p.after));
  }
  // the minute after and 5 to 10 minutes later are reported apart
  const p = priceAround(finalDump([{ sec: 30, price: 0.02 }, { sec: 400, price: 0.03 }]), 3009 + T0, 3009 + T0);
  assert.equal(p.minuteAfter, 0.02);
  assert.equal(p.later, 0.03);
});

test('a burst made only of anomalous prints takes the next ordinary trade, and says how long after', () => {
  const raw = [];
  ordinary(raw, 0, 1500, 0.28);
  for (let i = 0; i < 12; i++) raw.push(sellAt('D' + i, 3009, 0.28 * (1 - i * 0.08), 1000, { is_anomalous: true }));
  raw.push(buyAt('X', 3189, 0.01));
  const p = priceAround(normalize(raw, MINT), 3009 + T0, 3009 + T0);
  assert.equal(p.afterSource, 'next_trade');
  assert.equal(p.afterLagSec, 180);
  assert.equal(p.after, 0.01);
});

test('anomalous prints after a burst do not set its price', () => {
  // the sells are anomalous prints at the ordinary price, a clean trade 21 s later is higher, two
  // anomalous prints are near zero
  const raw = [];
  ordinary(raw, 0, 1500, 0.28);
  for (let i = 0; i < 12; i++) raw.push(sellAt('D' + i, 3009, 0.28, 1000, { is_anomalous: true }));
  raw.push(buyAt('X', 3030, 0.30));
  raw.push(buyAt('Y1', 3034, 0.0001, { is_anomalous: true }), buyAt('Y2', 3039, 0.0001, { is_anomalous: true }));
  const rows = normalize(raw, MINT);
  assert.equal(priceAround(rows, 3009 + T0, 3009 + T0).after, 0.30);
  assert.equal(sellBursts(rows).length, 0);
});

// a burst before the peak (6 sellers, price -25%), a climb to a new peak, then the dump (10 sellers)
function twoBursts() {
  const raw = [];
  ordinary(raw, 0, 1800, 0.20);
  for (let i = 0; i < 6; i++) raw.push(sellAt('A' + i, 1805, 0.20 * (1 - i * 0.12), 1000));
  raw.push(buyAt('R', 1830, 0.15));
  ordinary(raw, 1860, 3600, s => 0.15 + 0.45 * Math.min(1, (s - 1860) / 1710));
  for (let i = 0; i < 10; i++) raw.push(sellAt('Z' + i, 3605, 0.60 * (1 - i * 0.09), 1000));
  ordinary(raw, 3630, 3900, 0.05);
  return raw;
}
const TOKEN = { mint: MINT, supplyAtLaunch: 1e9, launchPool: 'P1', launchpad: null };

test('bursts come in time order, each marked before or after the peak; the dump is the first after it', () => {
  const L = buildLedger({ token: TOKEN, launchT: T0, trades: twoBursts() });
  assert.equal(L.bursts.length, 2);
  assert.deepEqual(L.bursts.map(b => b.start - T0), [1805, 3605]);
  assert.deepEqual(L.bursts.map(b => b.afterPeak), [false, true]);
  assert.equal(L.dump, L.bursts[1]);
  assert.ok(L.bursts[1].sol > L.bursts[0].sol);
  assert.equal(L.peak.t, T0 + 3540);
  // the dump lasted: 5 to 10 minutes later the market cap was still far below where it was before
  assert.equal(L.bursts[1].boughtBack, false);
  assert.ok(L.bursts[1].mcapLater < L.bursts[1].mcapBefore);
});

test('the usual busiest seconds leave out the first 10 minutes after launch', () => {
  // launch minutes: 60 seconds with one big sell each, then ordinary trading and a burst of 6 sellers
  const raw = [];
  for (let s = 5; s < 600; s += 10) raw.push(sellAt('L' + s, s, 0.20, 2500));
  ordinary(raw, 600, 3000, 0.20);
  for (let i = 0; i < 6; i++) raw.push(sellAt('D' + i, 3005, 0.20 * (1 - i * 0.12), 1000));
  raw.push(buyAt('N', 3030, 0.10));
  const rows = normalize(raw, MINT);
  assert.equal(sellBursts(rows).length, 0, 'launch selling would set the bar at 4 x $500');
  const b = sellBursts(rows, { launchT: T0 });
  assert.equal(b.length, 1);
  assert.equal(b[0].usualUsd, 2);
  assert.equal(b[0].timesUsual, 420); // $840 of selling against $2
});

// So Did Jesus (DCVewg5k2np9mcgHqk9uCpQtH4D35nhgjYBzoaCnpump): the two legs of transaction 4epCv4qD...,
// cut from the CoinGecko trades. One wallet sold 68.4 tokens on Meteora at an absurd "566 SOL" and
// bought them back on PumpSwap in the same transaction: an arbitrage, not dump selling.
const DCV = 'DCVewg5k2np9mcgHqk9uCpQtH4D35nhgjYBzoaCnpump';
const ARB_SIGNER = 'GNoYNXQ66dnTqcR39nKi2QJSizjxvHHAy9GSbNszQuuq';
const ARB_LEGS = [
  { pool_address: '7DRc6faM6UMe3DjVjvf5tKrYDhXJSjnUsqfYi2hxPN9m', pool_dex: 'meteora', block_number: 477448126, block_timestamp: '2026-12-04T16:53:58Z', tx_hash: '4epCv4qDq86RD32zv8DA2J5kMd4TJcMr2NZRCAkQLPJmCc1ratwS1tcwJkUzwxkxvXuVhMKSiYAdo1Ve3xNKQWZP', tx_from_address: ARB_SIGNER, kind: 'sell', from_token_address: DCV, to_token_address: WSOL, from_token_amount: '68.446132', to_token_amount: '566.016099633', price_from_in_usd: '531.43603', price_to_in_usd: '64.264498', volume_in_usd: '36374.740639', is_anomalous: true },
  { pool_address: '6BwLgfEqGvNwQGjz3tJNq8UGfy1KNMdCvNgoWmBRhdmp', pool_dex: 'pumpswap', block_number: 477448126, block_timestamp: '2026-12-04T16:53:58Z', tx_hash: '4epCv4qDq86RD32zv8DA2J5kMd4TJcMr2NZRCAkQLPJmCc1ratwS1tcwJkUzwxkxvXuVhMKSiYAdo1Ve3xNKQWZP', tx_from_address: ARB_SIGNER, kind: 'buy', from_token_address: WSOL, to_token_address: DCV, from_token_amount: '0.00011158', to_token_amount: '68.446132', price_from_in_usd: '64.264498', price_to_in_usd: '0.00010476315', volume_in_usd: '0.007171', is_anomalous: false },
];
function dcvTrades() {
  const P = 0.00010476315, SOLUSD = 64.264498, t0 = Date.parse('2026-12-04T16:30:00Z') / 1000;
  const iso = t => new Date(t * 1000).toISOString().replace('.000Z', 'Z');
  const leg = (w, t, side, tok, price, i) => ({
    pool_address: '6BwLgfEqGvNwQGjz3tJNq8UGfy1KNMdCvNgoWmBRhdmp', pool_dex: 'pumpswap', block_number: 477440000 + (t - t0) * 2 + (i % 2), block_timestamp: iso(t), tx_hash: `${w}-${t}-${i}`, tx_from_address: w,
    from_token_address: side === 'sell' ? DCV : WSOL, to_token_address: side === 'sell' ? WSOL : DCV,
    from_token_amount: String(side === 'sell' ? tok : tok * price / SOLUSD), to_token_amount: String(side === 'sell' ? tok * price / SOLUSD : tok),
    price_from_in_usd: String(side === 'sell' ? price : SOLUSD), price_to_in_usd: String(side === 'sell' ? SOLUSD : price), volume_in_usd: String(tok * price), is_anomalous: false,
  });
  const raw = [];
  for (let k = 0; k < 70; k++) { raw.push(leg('b' + k, t0 + k * 20, 'buy', 100000, P, 0)); raw.push(leg('s' + k, t0 + k * 20 + 1, 'sell', 10000, P, 1)); }
  const dump = Date.parse('2026-12-04T16:53:58Z') / 1000;
  // the six dump sales walk the price down in the two slots after the arbitrage hop's slot
  for (let i = 0; i < 6; i++) raw.push({ ...leg('dumper' + i, dump, 'sell', 1e6, P * (1 - 0.15 * i), i), block_number: 477448127 + (i % 2) });
  raw.push(...ARB_LEGS);
  for (let k = 0; k < 10; k++) raw.push(leg('after' + k, dump + 22 + k * 20, 'buy', 100000, P * 0.4, k));
  return raw;
}

test('the 566 SOL arbitrage route on So Did Jesus is netted and adds nothing to the dump', () => {
  const raw = dcvTrades();
  // without the cleaning the arbitrage leg dominates the selling in the dump second
  const dump = Date.parse('2026-12-04T16:53:58Z') / 1000;
  const dirty = normalize(raw, DCV).filter(r => r.side === 'sell' && r.t === dump);
  assert.ok(dirty.reduce((a, r) => a + r.sol, 0) > 566 && dirty.some(r => r.w === ARB_SIGNER));
  const L = buildLedger({ token: { mint: DCV, supplyAtLaunch: 1e9, launchPool: null, launchpad: null }, launchT: null, trades: raw });
  assert.equal(L.bursts.length, 1);
  assert.ok(!L.dump.sellers.some(s => s.w === ARB_SIGNER));
  assert.equal(L.dump.sellers.length, 6);
  assert.ok(Math.abs(L.dump.sol - 3.75 * 1e6 * 0.00010476315 / 64.264498) < 1e-6, String(L.dump.sol));
  assert.deepEqual(L.hygiene.routedRowsNetted, { txs: 1, rows: 2 });
  assert.equal(L.hygiene.arbRowsExcluded.count, 1);
  assert.ok(Math.abs(L.hygiene.arbRowsExcluded.sol - 566.016099633) < 1e-6);
  assert.ok(!L.wallets.has(ARB_SIGNER), 'a netted route is neither a buy nor a sell');
});

test('an anomalous row far off its neighbours keeps only a plausible token amount', () => {
  const raw = [];
  ordinary(raw, 0, 600, 0.28);
  raw.push(sellAt('ARB', 301, 0.28, 50, { to_token_amount: '400', volume_in_usd: '28000', is_anomalous: true }));
  raw.push(sellAt('HUGE', 302, 0.28, 5e7, { to_token_amount: '0.001', volume_in_usd: '0.07', is_anomalous: true }));
  raw.push(sellAt('ODD', 303, 0.30, 10, { is_anomalous: true }));
  const rows = normalize(raw, MINT);
  const st = markArbRows(rows, { supply: 1e9 });
  assert.equal(st.count, 2);
  assert.equal(st.dropped, 1);
  const arb = rows.find(r => r.w === 'ARB');
  assert.equal(arb.sol, 0);
  assert.equal(arb.rawSol, 400);
  assert.equal(arb.tok, 50);
  assert.ok(rows.find(r => r.w === 'HUGE').drop);
  // an anomalous row at an ordinary price is left as it is
  assert.ok(!rows.find(r => r.w === 'ODD').arb);
});

test('real dump sales in a crash slot are not arbitrage, even far from the median price (pup)', () => {
  // pup (FyGDTJSS1U6F3kgiAxZZAppF1XyzoByg4gTPMcADpump) slot 476658574: ordinary prints from $0.000399 down to
  // $0.0000196 within two slots; anomalous sells of about 2.7M tokens at $0.00015 to $0.00019 sit inside
  // that range although 5 to 6.5 times the median
  const raw = [];
  const P = [3.99e-4, 2.03e-4, 9e-5, 4e-5, 3.92e-5, 2.93e-5, 2.9e-5, 2.5e-5, 1.96e-5];
  P.forEach((p, i) => raw.push(sellAt('C' + i, 100, p, 1000, { block_number: 476658572 + (i % 3) })));
  raw.push(sellAt('D1', 100, 1.9e-4, 2732680, { block_number: 476658574, is_anomalous: true }));
  raw.push(sellAt('D2', 100, 1.52e-4, 2536458, { block_number: 476658574, is_anomalous: true }));
  // and an arbitrage print far above every ordinary price in reach
  raw.push(sellAt('M', 100, 0.611, 59596, { block_number: 476658574, is_anomalous: true }));
  const rows = normalize(raw, MINT);
  const st = markArbRows(rows, { supply: 1e9 });
  assert.equal(st.count, 1);
  assert.ok(rows.find(r => r.w === 'M').arb);
  assert.ok(!rows.find(r => r.w === 'D1').arb && !rows.find(r => r.w === 'D2').arb);
});

test('rows against another token are not trades of this one; a route through it is netted (Pois)', () => {
  const POIS = 'CM65K38bqGePYkNQBjGRRDYMhyxgh9xTQg2HPQTFpump', OTHER = 'OtherTokenQuotedInPois1111111111111111pump';
  const row = o => trade({ block_number: 5, block_timestamp: '2026-11-17T04:45:00Z', ...o });
  const raw = [
    // "PATRICK / Pois": someone pays Pois for the other token
    row({ tx_hash: 'x1', tx_from_address: 'P1', from_token_address: POIS, to_token_address: OTHER, from_token_amount: '500', to_token_amount: '9000', price_from_in_usd: '0.002', price_to_in_usd: '0.0001', volume_in_usd: '1' }),
    // one transaction: the other token to Pois, then Pois to SOL
    row({ tx_hash: 'r1', tx_from_address: 'R', from_token_address: OTHER, to_token_address: POIS, from_token_amount: '9000', to_token_amount: '400', price_from_in_usd: '0.0001', price_to_in_usd: '0.002', volume_in_usd: '0.8' }),
    row({ tx_hash: 'r1', tx_from_address: 'R', from_token_address: POIS, to_token_address: WSOL, from_token_amount: '400', to_token_amount: '0.0114', price_from_in_usd: '0.002', price_to_in_usd: '70', volume_in_usd: '0.8' }),
    // an ordinary Pois buy
    row({ tx_hash: 'w1', tx_from_address: 'W', from_token_address: WSOL, to_token_address: POIS, from_token_amount: '1', to_token_amount: '35000', price_from_in_usd: '70', price_to_in_usd: '0.002', volume_in_usd: '70' }),
  ];
  const c = cleanRows(normalize(raw, POIS));
  assert.deepEqual(c.rows.map(r => r.w), ['W']);
  assert.equal(c.cross.count, 1);
  assert.deepEqual(c.routed, { txs: 1, rows: 2 });
  // the route's volume counts once, on its SOL leg
  const vol = c.seriesRows.reduce((a, r) => a + r.usd, 0);
  assert.ok(Math.abs(vol - 70.8) < 1e-9, String(vol));
});

// Section: Part 1 audit fixes: relayed trades, in-slot order, chain rows, holdings at migration

import { relayMoves, relayRows, reattribute, slotsToOrder, orderWithinSlots, addChainRows, holdingsAtMigration, curvePoolOf, peakCombinedHolding } from '../src/engine/ledger.mjs';

const row = (o) => ({ t: 100, slot: 10, sig: 'x', w: 'W', side: 'buy', tok: 1e6, sol: 1, usd: 100, pool: 'POOL', price: 1e-4, anomalous: false, ...o });
// a ledger shaped like buildLedger's output, small enough to rebuild after reattribute
function miniLedger(rows) {
  const L = buildLedger({ token: { mint: MINT, supplyAtLaunch: 1e9 }, launchT: T0, trades: [
    trade({ block_timestamp: at(0), block_number: 1, tx_hash: 'seed1', tx_from_address: 'SEED', from_token_address: WSOL, to_token_address: MINT, from_token_amount: '1', to_token_amount: '1000000', price_to_in_usd: '0.0001', volume_in_usd: '100' }),
    trade({ block_timestamp: at(60), block_number: 2, tx_hash: 'seed2', tx_from_address: 'SEED', from_token_address: MINT, to_token_address: WSOL, from_token_amount: '1000000', to_token_amount: '1', price_from_in_usd: '0.0001', volume_in_usd: '100' }),
  ], launchSlot: 1 });
  L.rows.push(...rows);
  return L;
}

test('KNDL: trades CoinGecko booked to a relayer move to the wallet whose tokens moved (AgmLJ sell, FHpc buy for B5Rtbv, keeper 64fc)', () => {
  const AG = 'AgmLJBMDCqWynYnQiPCuj9ewsNNsBJXyzoUhD9LJzN51', GB = 'GbKQEiVpxkx3zU5i5cvmCPk9xPs22Mm4RhC8JU3Bx8bi';
  const FH = 'FHpcNSe6tb2n15bAdq4BkeYWGyZKFD7yLYrH92ng7wCT', B5 = 'B5RtbvHrjUTFSSy4bQia3SveGENyjv6vpfmyJNeiQuZf';
  const K = '64fcNUtAAockLpMJZ1DudHCMHJhLRBmgrmGvbrwmQzQw', ED = 'EDL3SbRLph1BzaxatRmf3iUfAriDDWZyU4KEBZXB22qG';
  const POOL = '6L1LcfRHHNuCV2Hg7cYJgGGctTChwVJjda1KCVJW2y2S';
  const rows = [
    row({ sig: '3ZKY', w: AG, side: 'sell', tok: 1315135.599996, sol: 1.19, t: T0 + 200, slot: 20 }),
    row({ sig: '3s2t', w: FH, side: 'buy', tok: 19741059.91, sol: 10.75, t: T0 + 210, slot: 21 }),
    row({ sig: '2S2W', w: K, side: 'sell', tok: 500000, sol: 0.15, t: T0 + 220, slot: 22 }),
    row({ sig: 'own', w: B5, side: 'sell', tok: 5e6, sol: 4.01, t: T0 + 230, slot: 23 }),
  ];
  const records = [
    // a relayed sell moves only when the owner signed it (a gasless relayer) or got the SOL (a keeper)
    { sig: '3ZKY', tok: { [GB]: -1315135.599996, [POOL]: 1315135.599996 }, signers: [AG, GB] },
    { sig: '3s2t', tok: { [B5]: 19741059.91, [POOL]: -19741059.91 }, signers: [FH, B5] },
    { sig: '2S2W', tok: { [ED]: -500000, [POOL]: 500000 }, signers: [K], ownerSol: { [ED]: 0.149 } },
    { sig: 'own', tok: { [B5]: -5e6, [POOL]: 5e6 } },
  ];
  const mv = relayMoves(rows, records);
  assert.deepEqual(mv.map(m => [m.sig, m.delegate, m.owner, m.side]), [['3ZKY', AG, GB, 'sell'], ['3s2t', FH, B5, 'buy']]);
  // the keeper's sell moved the tokens of an order escrow, a program's account off the curve: not the
  // keeper's own trade, but no wallet to move it to, so it stays and is listed apart
  const rr = relayRows(rows, records);
  assert.deepEqual(rr.escrow.map(m => [m.sig, m.delegate, m.owner]), [['2S2W', K, ED]]);
  const L = miniLedger(rows);
  const moved = reattribute(L, mv);
  assert.equal(moved.length, 2);
  assert.equal(L.wallets.get(B5).nBuy, 1);
  assert.ok(Math.abs(L.wallets.get(B5).solIn - 10.75) < 1e-9);
  assert.equal(L.wallets.get(AG), undefined);
  assert.equal(L.wallets.get(GB).nSell, 1);
  assert.equal(L.rows.find(r => r.sig === '3ZKY').signer, AG);
  // a row whose own wallet's tokens moved is not relayed; two owners moving the row's way is not resolved
  assert.equal(relayMoves([rows[3]], records).length, 0);
  assert.equal(relayMoves([rows[0]], [{ sig: '3ZKY', tok: { A: -1315135.599996, B: -1315135.599996 } }]).length, 0);
  // a drainer that sells a victim's tokens with a delegate approval and keeps the SOL: the victim did not
  // sign and got nothing, so the sell stays the drainer's (the victim is no crash seller)
  assert.equal(relayMoves([rows[0]], [{ sig: '3ZKY', tok: { [GB]: -1315135.599996, [POOL]: 1315135.599996 }, signers: [AG], ownerSol: { [GB]: 0 } }]).length, 0);
  // a program's escrow (an address off the curve) is no owner: the row stays
  assert.equal(relayMoves([rows[1]], [{ sig: '3s2t', tok: { [POOL]: 19741059.91 }, signers: [FH] }], { isWallet: a => a !== POOL }).length, 0);
});

test('reattribute moves the very row relayMoves found, and never two rows for one move', () => {
  // two sells of one wallet in one transaction, 2.03% apart: the old rule (2% of the larger) could move
  // both to one owner; a move carries its row, and a move without one takes the first untaken match
  const rows = [
    row({ sig: 'tx', w: 'R', side: 'sell', tok: 1000000, sol: 1, t: T0 + 10, slot: 10 }),
    row({ sig: 'tx', w: 'R', side: 'sell', tok: 1020300, sol: 1.02, t: T0 + 10, slot: 10 }),
  ];
  const L = miniLedger(rows);
  const moved = reattribute(L, [{ sig: 'tx', owner: 'O', delegate: 'R', tok: 1010000, side: 'sell' }]);
  assert.equal(moved.length, 1);
  assert.deepEqual(L.rows.filter(r => r.sig === 'tx').map(r => r.w), ['O', 'R']);
  // relayMoves: one owner's change in a transaction stands for one row, the closer one
  const two = relayMoves(rows.map(r => ({ ...r, w: 'R' })), [{ sig: 'tx', tok: { O: -1000000, POOL: 2020300 }, signers: ['O'] }], { isWallet: a => a !== 'POOL' });
  assert.deepEqual(two.map(m => [m.owner, m.tok]), [['O', 1000000]]);
  const L2 = miniLedger(rows.map(r => ({ ...r, w: 'R' })));
  const r2 = L2.rows.filter(r => r.sig === 'tx')[1];
  const mv = reattribute(L2, [{ sig: 'tx', owner: 'O', delegate: 'R', tok: 1020300, side: 'sell', row: r2 }, { sig: 'tx', owner: 'O', delegate: 'R', tok: 1020300, side: 'sell', row: r2 }]);
  assert.equal(mv.length, 1);
  assert.deepEqual(L2.rows.filter(r => r.sig === 'tx').map(r => r.w), ['R', 'O']);
});

test('QTERM: rows of one slot are put in block order, so the group peak is 26.99% and not 38.89%', () => {
  // slot 477653767: the J6oj sell (index 112) comes before the YTBJ (113) and 2Eg6 (114) buys
  const J6 = 'J6ojB7tX7XwSYZBaYm1d6WxE2HUxA2ssqMTMZfuVbq5b', YT = 'YTBJjFR3Kf1kFodhLBSzaZNNUBtqQ48831h89akCaqi', E2 = '2Eg6uAkzYz6rmgyQnWu1HkHKRbVQ1AqdNjZDmfa8jAaf';
  const rows = [
    row({ sig: 'create', w: 'DEV', tok: 14977763, t: 1796447330, slot: 477653739 }),
    row({ sig: 'buy47', w: J6, tok: 254920769.879902, t: 1796447332, slot: 477653739 }),
    row({ sig: '4K4z', w: E2, tok: 118988172.007825, t: 1796447337, slot: 477653767 }),
    row({ sig: '3dHc', w: YT, tok: 125824641.174693, t: 1796447337, slot: 477653767 }),
    row({ sig: '3uo1', w: J6, side: 'sell', tok: 254920769.879902, t: 1796447337, slot: 477653767 }),
  ];
  const group = new Set(['DEV', J6, YT, E2]);
  const before = peakCombinedHolding(rows, group, 1796447400);
  assert.ok(before.tok > 0.38 * 1e9);
  const need = slotsToOrder(rows, [group], 1796447400);
  assert.deepEqual(need.map(x => x.slot), [477653767]);
  const changed = orderWithinSlots(rows, new Map([[477653767, ['other', '3uo1', '3dHc', '4K4z', 'tip']]]));
  assert.equal(changed, 1);
  assert.deepEqual(rows.map(r => r.sig), ['create', 'buy47', '3uo1', '3dHc', '4K4z']);
  const after = peakCombinedHolding(rows, group, 1796447400);
  assert.ok(Math.abs(after.tok / 1e9 * 100 - 26.99) < 0.01);
  assert.equal(after.t, 1796447332);
  // a slot where the group only bought cannot change the peak and is not read
  assert.deepEqual(slotsToOrder(rows.slice(0, 2), [group], 1796447400), []);
});

test('QROK: the create buy CoinGecko does not list is added from the chain, first in its slot; at migration only the curve side counts', () => {
  const DEV = 'EGGuvXireJ5CVbpBpkAFNFeo3x9yBG16P6ztQGcrYP9n', FV = 'Fvg7nexyiy9PtXrEfdrfHX55gzUxnXZC8UbhgtT9sB6e';
  const L = miniLedger([]);
  L.rows.push(row({ sig: 'gUaP', w: FV, tok: 145046498.057, sol: 200.87, t: T0 + 120, slot: 477867410, pool: 'AMM' }));
  L.rows.sort((a, b) => a.slot - b.slot);
  const added = addChainRows(L, [{ t: T0 + 120, slot: 477867410, sig: '3TRe', w: DEV, side: 'buy', tok: 793100000, sol: 86.075433807, usd: 0, first: true }]);
  assert.equal(added.length, 1);
  assert.equal(added[0].source, 'chain');
  const i = L.rows.findIndex(r => r.sig === '3TRe');
  assert.equal(L.rows[i + 1].sig, 'gUaP');
  assert.equal(L.wallets.get(DEV).firstBuy.sig, '3TRe');
  assert.ok(Math.abs(L.wallets.get(DEV).solIn - 86.075433807) < 1e-9);
  // adding it again changes nothing
  assert.equal(addChainRows(L, [{ t: T0 + 120, slot: 477867410, sig: '3TRe', w: DEV, side: 'buy', tok: 793100000, sol: 86.075433807 }]).length, 0);
  const g = new Set([DEV, FV]);
  assert.ok(Math.abs(peakCombinedHolding(L.rows, g, T0 + 600).tok / 1e9 * 100 - 93.81) < 0.01);
  // the migration came at position 2 of the bundle: Fvg7's buy in the new pool in that second came after it
  // CoinGecko lists no curve pool for QROK: its only own SOL pool is the one it migrated to
  const curve = curvePoolOf({ launchPool: 'AMM', launchpad: { completed: true, migratedPool: 'AMM' } });
  assert.equal(curve, null);
  const H = holdingsAtMigration(L.rows, T0 + 120, curve);
  assert.ok(Math.abs(((H.get(DEV) || 0) + (H.get(FV) || 0)) / 1e9 * 100 - 79.31) < 0.01);
  // a listed curve pool still counts in that second
  assert.equal(curvePoolOf({ launchPool: 'CURVE', launchpad: { migratedPool: 'AMM' } }), 'CURVE');
  const H2 = holdingsAtMigration(L.rows.map(r => (r.sig === 'gUaP' ? { ...r, pool: 'CURVE' } : r)), T0 + 120, 'CURVE');
  assert.ok(Math.abs(((H2.get(DEV) || 0) + (H2.get(FV) || 0)) / 1e9 * 100 - 93.81) < 0.01);
});

import { fallAfterPeak } from '../src/engine/ledger.mjs';

test('OpenFile: the fall from the peak to its low is one stretch, with its net sellers, buyers and steepest minute', () => {
  const r = (t, w, side, tok, sol, sig) => ({ t, w, side, tok, sol, usd: sol * 100, solUsd: 100, sig, arb: false });
  const rows = [
    r(1000, 'P', 'buy', 5, 1, 'p0'), // in the peak minute: not part of the fall
    r(1070, 'Q', 'sell', 1, 1, 'q1'), // in the peak minute too
    r(1090, 'A', 'sell', 10, 3, 'a1'), r(1130, 'A', 'sell', 5, 1, 'a2'),
    r(1140, 'B', 'sell', 4, 2, 'b1'), r(1150, 'B', 'buy', 4, 2, 'b2'), // bought it all back: a round trip, no seller
    r(1200, 'C', 'buy', 2, 0.5, 'c1'),
    r(1250, 'D', 'sell', 1, 0.2, 'd1'),
    r(1300, 'E', 'sell', 9, 9, 'e1'), // after the low's minute: not part of the fall
  ];
  const series = [{ t: 960, mcap: 50 }, { t: 1020, mcap: 100 }, { t: 1080, mcap: 80 }, { t: 1140, mcap: 40 }, { t: 1200, mcap: 30 }, { t: 1260, mcap: 35 }];
  const f = fallAfterPeak({ rows, series, peak: { t: 1020, mcap: 100 }, lowAfterPeak: { t: 1200, mcap: 30 } });
  assert.deepEqual([f.t, f.fromT, f.toT, f.endT, f.seconds, f.fallPct], [1080, 1020, 1200, 1259, 180, 70]);
  assert.deepEqual(f.sellers.map(x => [x.w, x.sol]), [['A', 4], ['D', 0.2]]);
  // all selling and buying are gross (B sold and bought back: it is in the totals, not a net seller)
  assert.deepEqual([f.sellersTotal, f.trades, f.sol, f.tok, f.buyers, f.buyTrades, f.buySol], [3, 4, 6.2, 20, 2, 2, 2.5]);
  assert.deepEqual([f.netSellers, f.roundTrips], [2, 1]);
  // the steepest minute between the peak and the low: 80 to 40
  assert.deepEqual(f.steepest, { t: 1140, fromMcap: 80, toMcap: 40, fallPct: 50 });
  assert.equal(f.afterPeak, true);
  // no fall when the low is the peak itself
  assert.equal(fallAfterPeak({ rows, series, peak: { t: 1020, mcap: 100 }, lowAfterPeak: { t: 1020, mcap: 100 } }), null);
});
