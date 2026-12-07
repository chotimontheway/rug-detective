// Stage C of the engine: cliffs (the steepest one-minute falls), address labels, the new link kinds
// (fee sharing, common exits, SOL sent to another trader, lockstep trading), fact levels for single
// on-chain facts, the verdict policy and numbers keys that name their unit.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { minuteSeries, minuteCliffs, sellBursts, walletStats, buildLedger, normalize } from '../src/engine/ledger.mjs';
import { describeCliffs, writeFindings, verdictFor } from '../src/engine/analyze.mjs';
import { deriveLabels, loadLabels, labelsFor, LABELS_FILE } from '../src/engine/labels.mjs';
import { selectWallets, sweepTargets } from '../src/engine/select.mjs';
import { exitLinks, lockstepPairs, feeShareLinks } from '../src/engine/links.mjs';
import { feeSharesOf, base58Decode, base58Encode, launchOf, lockOf, STREAMFLOW_PROGRAM } from '../src/engine/trace.mjs';
import { staleRead } from '../src/solana.mjs';
import { seededRandom } from '../src/util.mjs';

const MINT = 'MintAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAApump';
const WSOL = 'So11111111111111111111111111111111111111112';
const T0 = Date.parse('2026-12-02T20:00:00Z') / 1000;
const iso = s => new Date((T0 + s) * 1000).toISOString().replace('.000Z', 'Z');
const raw = (w, s, side, tok, price, o = {}) => ({
  pool_address: 'P1', pool_dex: 'pumpswap', block_number: 1000 + s, block_timestamp: iso(s), tx_hash: `${w}-${s}-${side}-${tok}`, tx_from_address: w,
  from_token_address: side === 'sell' ? MINT : WSOL, to_token_address: side === 'sell' ? WSOL : MINT,
  from_token_amount: String(side === 'sell' ? tok : tok * price / 100), to_token_amount: String(side === 'sell' ? tok * price / 100 : tok),
  price_from_in_usd: String(side === 'sell' ? price : 100), price_to_in_usd: String(side === 'sell' ? 100 : price), volume_in_usd: String(tok * price), is_anomalous: false, ...o,
});

// Section: C1: cliffs

// A PLATO-like crash: ordinary trading at $0.0001 (a $100k market cap), then in the minute from
// 20:14 one wallet sells 30M tokens in pieces over 40 seconds and four smaller wallets sell beside it,
// never 5 in one second, so no burst; the price ends the minute at a third of where it began.
function plato() {
  const r = [];
  for (let s = 0; s < 14 * 60; s += 20) { r.push(raw('B' + s, s, 'buy', 20000, 1e-4)); r.push(raw('S' + s, s + 3, 'sell', 2000, 1e-4)); }
  const big = '6DQAGJT7VZPVBsuG4kn3AvpyHCEi7B2RFFvMZdbqQqqP';
  for (let k = 0; k < 6; k++) r.push(raw(big, 14 * 60 + 2 + k * 7, 'sell', 5e6, 1e-4 * (1 - 0.11 * (k + 1))));
  ['Q1', 'Q2', 'Q3', 'Q4'].forEach((w, i) => r.push(raw(w, 14 * 60 + 5 + i * 9, 'sell', 2e5, 1e-4 * (0.9 - 0.1 * i))));
  r.push(raw('BUYER', 14 * 60 + 50, 'buy', 1e5, 3.3e-5));
  for (let s = 15 * 60; s < 20 * 60; s += 30) { r.push(raw('L' + s, s, 'buy', 20000, 3.3e-5)); r.push(raw('M' + s, s + 1, 'sell', 2000, 3.3e-5)); }
  return r;
}

test('C1: a one-minute fall of 30% or more is a cliff, steepest first, with every net seller and the rule result', () => {
  const L = buildLedger({ token: { mint: MINT, supplyAtLaunch: 1e9, launchPool: 'P1', launchpad: null }, launchT: T0, trades: plato() });
  assert.equal(L.bursts.length, 0, 'never 5 sellers in one second: no burst');
  assert.equal(L.cliffs.length, 1);
  const c = L.cliffs[0];
  assert.equal(c.t, T0 + 14 * 60);
  assert.ok(c.fallPct > 60 && c.fallPct < 70, String(c.fallPct));
  assert.equal(c.afterPeak, true);
  assert.equal(c.sellersTotal, 5);
  assert.equal(c.sellers[0].w, '6DQAGJT7VZPVBsuG4kn3AvpyHCEi7B2RFFvMZdbqQqqP');
  assert.equal(c.sellers[0].sigs.length, 6);
  assert.equal(c.trades, 10);
  assert.equal(c.buyers, 1);
  assert.equal(c.burst, null);
  assert.equal(c.busiestSecond.sellers, 1);
  assert.ok(c.timesUsual > 1 && c.usualUsd > 0);
});

test('C1: a cliff keeps every burst that overlaps its minute, not only the first', () => {
  const series = [100, 90, 40, 39].map((mcap, i) => ({ t: T0 + i * 60, mcap }));
  // Jesus: one burst began 3 s before the minute, another lies wholly inside it, a third is later
  const bursts = [{ start: T0 + 117, end: T0 + 121 }, { start: T0 + 136, end: T0 + 136 }, { start: T0 + 200, end: T0 + 201 }];
  const [c] = minuteCliffs(series, [], { bursts });
  assert.equal(c.t, T0 + 120);
  assert.equal(c.burst, 0);
  assert.deepEqual(c.bursts, [0, 1]);
  // one overlapping burst: no list
  assert.equal(minuteCliffs(series, [], { bursts: bursts.slice(1) })[0].bursts, undefined);
});

test('C1: falls under the threshold are no cliffs; at most max are kept, steepest first', () => {
  const series = [100, 90, 40, 39, 10, 9, 6].map((mcap, i) => ({ t: T0 + i * 60, mcap }));
  const cl = minuteCliffs(series, [], { max: 2 });
  assert.deepEqual(cl.map(c => [c.t - T0, Math.round(c.fallPct)]), [[240, 74], [120, 56]]);
  assert.equal(minuteCliffs(series, [], { minFallPct: 80 }).length, 0);
});

test('C1: a wallet that bought back what it sold in the same minute is no seller of the cliff', () => {
  const r = [];
  for (let s = 0; s < 600; s += 30) r.push(raw('B' + s, s, 'buy', 1000, 1e-4));
  r.push(raw('RT', 605, 'sell', 1e6, 1e-4), raw('RT', 606, 'buy', 1e6, 9e-5));
  r.push(raw('D', 610, 'sell', 1e6, 4e-5));
  const rows = normalize(r, MINT);
  const cl = minuteCliffs(minuteSeries(rows, 1e9), rows, { ref: 1 });
  assert.equal(cl.length, 1);
  assert.deepEqual(cl[0].sellers.map(s => s.w), ['D']);
  assert.equal(cl[0].roundTrips, 1);
});

const cliff = (o = {}) => ({
  t: T0 + 840, fromT: T0 + 780, fromMcap: 100000, toMcap: 31000, fallPct: 69, afterPeak: true,
  sellersTotal: 6, trades: 9, sol: 40, tok: 3e7, usd: 4000, buyers: 2, buySol: 1, buyTok: 1e5, roundTrips: 0,
  busiestSecond: { t: T0 + 842, usd: 900, sellers: 1 }, usualUsd: 541, timesUsual: 1.6636, burst: null,
  sellers: ['BIG', 'G2', 'G3', 'X1', 'X2', 'X3'].map((w, i) => ({ w, sol: 30 - i * 5, tok: 1e7 - i * 1e6, usd: 3000 - i * 400, sigs: ['s' + w] })),
  ...o,
});

test('C1: describeCliffs names the five biggest sellers, their group, funding and label, and sums it up', () => {
  const groups = [{ id: 'G1', level: 'likely', members: ['DEV', 'BIG', 'G2'], addresses: ['DEV', 'BIG', 'G2', 'HUB'] }];
  const funding = new Map([['G3', { main: { source: 'HUB', relays: [] } }], ['X1', { main: null }], ['X2', { main: { source: 'CEX', relays: [] } }], ['BIG', { main: null }], ['G2', { main: null }]]);
  const traced = new Set(['DEV', 'BIG', 'G2', 'G3', 'X1', 'X2']);
  const out = describeCliffs({ cliffs: [cliff()], groups, funding, traced, labels: { X2: { name: 'Trading bot (trades in 6 of 14 cases checked)', kind: 'bot', source: 'cases' } } });
  const c = out[0];
  // funding is what each seller's own trace found: BIG and G2 are in G1 by other ties, but their funding
  // traces found nothing; G3's funder HUB is an address of G1
  assert.deepEqual(c.sellers.map(s => [s.w, s.group, s.funding]), [['BIG', 'G1', 'no funding found'], ['G2', 'G1', 'no funding found'], ['G3', null, 'linked'], ['X1', null, 'no funding found'], ['X2', null, 'not linked']]);
  assert.deepEqual(c.sellers[4].label, { name: 'Trading bot (trades in 6 of 14 cases checked)', kind: 'bot' });
  assert.equal(c.tie.level, 'likely');
  assert.equal(c.tie.group, 'G1');
  assert.deepEqual(c.groupSellers, { G1: 2 });
  assert.equal(c.summary, '2 of the 5 biggest sellers belong to group G1 (likely); all 5 were traced, and funding was found for 2 of them.');
  // without a group or a link, the cliff is information only
  const lone = describeCliffs({ cliffs: [cliff()], groups: [], funding: new Map(), traced: new Set() })[0];
  assert.equal(lone.tie.level, 'info');
  assert.equal(lone.summary, 'None of the 5 biggest sellers belongs to a proven or likely group; none of the 5 was traced.');
});

const DAY = Date.parse('2026-12-02T00:00:00Z') / 1000;
function kase(o = {}) {
  return {
    token: { mint: 'M', developer: 'DEV' },
    window: { from: DAY, to: DAY + 82800, hours: 23 },
    market: { launchT: DAY + 60, launchSource: 'create_tx', supply: 1e9, earlyEnd: DAY + 660, peak: { t: T0 }, drawdownPct: 90, bursts: [], cliffs: [] },
    groups: [], links: [],
    dev: { addr: 'DEV', how: 'create_signer', createSig: 'CREATE', createT: DAY + 60, feeRecipient: 'DEV', funding: null, feeClaims: [], feeClaimsComplete: true, sweep: { complete: true, lastTime: DAY + 80000, txsChecked: 40 } },
    volume: null,
    dataQuality: { burstAnomalousTrades: 0, traceFailures: { funding: 0, sweep: 0, skipped: 0, skippedFunding: 0, skippedSweep: 0, selected: 50, candidateHeads: 0, unknownHeads: 0 } },
    wallets: {}, solUsdNow: 100, limits: [],
    ...o,
  };
}

test('C1: each cliff gets a finding with the rule result in words; info unless a group ties its sellers', () => {
  const cl = describeCliffs({ cliffs: [cliff()], groups: [], funding: new Map(), traced: new Set() });
  const F = writeFindings(kase({ market: { ...kase().market, cliffs: cl } }));
  const f = F.find(x => x.id === 'cliff_0');
  assert.equal(f.level, 'info');
  assert.equal(f.title, 'Market cap fell 69% in one minute');
  assert.match(f.text, /^In the minute from Dec 2 20:14:00 UTC the market cap fell 69%, from \$100k to \$31k \(one-minute closes\)\. 6 wallets sold 3% of the supply for 40 SOL in 9 sells, while 2 wallets bought for 1 SOL\./);
  assert.match(f.text, /The biggest seller, BIG, sold 30 SOL \(75% of the selling in that minute\)\./);
  // the busiest second's own amount comes first, so the usual level in brackets is not read as it
  assert.match(f.text, /No burst of selling was found in it: selling in its busiest second, \$900, was 1\.66x the usual busiest seconds \(\$541\); the dump rule needs 4x, and 1 wallet sold in that second; the dump rule needs 5 sellers\./);
  assert.equal(f.numbers.t, T0 + 840);
  assert.equal(f.numbers.timesUsualX, 1.66);
  assert.equal(f.evidence[0].sig, 'sBIG');
  // the same cliff with two sellers of a proven group takes the group's level
  const g = [{ id: 'G1', level: 'proven', members: ['BIG', 'G2'], addresses: ['BIG', 'G2'], why: ['x'], links: {}, sources: [], trading: { burstSells: [], peakEarlyPct: 0 }, returned: [], devIn: false }];
  const cl2 = describeCliffs({ cliffs: [cliff()], groups: g, funding: new Map(), traced: new Set(['BIG', 'G2']) });
  const f2 = writeFindings(kase({ groups: g, market: { ...kase().market, cliffs: cl2 } })).find(x => x.id === 'cliff_0');
  assert.equal(f2.level, 'proven');
  assert.equal(f2.group, 'G1');
  // the summary already counts both group sellers among the biggest: the count is not said twice
  assert.match(f2.text, /2 of the 5 biggest sellers belong to group G1 \(proven\)/);
  assert.doesNotMatch(f2.text, /2 sellers in that minute belong to group G1\./);
});

// Section: C2: labels

test('C2: a wallet trading in 5 or more unrelated cases is a bot; a busy funder in 3 or more is a service', () => {
  const cs = [
    { mint: 'M1', dev: 'D1', traders: ['BOT', 'A'], funders: [{ addr: 'CEX', busy: true, activity: { n: 5000, spanSec: 600 } }] },
    { mint: 'M2', dev: 'D1', traders: ['BOT', 'A'], funders: [{ addr: 'CEX', busy: true }] }, // same creator: counts once
    { mint: 'M3', dev: 'D3', traders: ['BOT'], funders: [{ addr: 'CEX', busy: true }, { addr: 'QUIET', busy: false }] },
    { mint: 'M4', dev: 'D4', traders: ['BOT'], funders: [{ addr: 'QUIET', busy: false }] },
    { mint: 'M5', dev: 'D5', traders: ['BOT', 'D3'], funders: [{ addr: 'CEX', busy: true }, { addr: 'QUIET', busy: false }] },
    { mint: 'M6', dev: 'D6', traders: ['BOT'], funders: [] },
  ];
  const { addresses, casesChecked } = deriveLabels(cs);
  assert.equal(casesChecked, 5);
  assert.deepEqual(addresses.BOT, { name: 'Trading bot (trades in 5 of 5 cases checked)', kind: 'bot', source: 'cases', cases: 5, of: 5 });
  assert.equal(addresses.CEX.kind, 'service');
  assert.equal(addresses.CEX.name, 'Busy funding service (funds traders in 3 of 5 cases checked)');
  assert.deepEqual(addresses.CEX.activity, { n: 5000, spanSec: 600 });
  assert.equal(addresses.QUIET, undefined, 'a quiet funder is never a service');
  assert.equal(addresses.A, undefined);
  assert.equal(deriveLabels(cs, { keep: new Set(['BOT']) }).addresses.BOT, undefined);
});

test('C2: the labels file is read with its kinds checked, and a case keeps only the labels of its addresses', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-labels-'));
  try {
    const f = path.join(dir, 'addresses.json');
    fs.writeFileSync(f, JSON.stringify({ addresses: { A: { name: 'Jito tip account', kind: 'program', source: 'docs' }, B: { name: 'odd', kind: 'whatever' } } }));
    const all = loadLabels(f);
    assert.deepEqual(Object.keys(all), ['A']);
    assert.deepEqual(labelsFor(['Z', 'A', 'A'], all), { A: { name: 'Jito tip account', kind: 'program' } });
    assert.deepEqual(loadLabels(path.join(dir, 'missing.json')), {});
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('C2: every label in data/addresses.json has a name, a known kind and a source', () => {
  const all = JSON.parse(fs.readFileSync(LABELS_FILE, 'utf8')).addresses;
  assert.ok(Object.keys(all).length >= 8);
  for (const [a, v] of Object.entries(all)) {
    assert.match(a, /^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
    assert.ok(v.name && ['docs', 'cases'].includes(v.source), a);
    assert.ok(['bot', 'mev', 'service', 'exchange', 'launchpad', 'program'].includes(v.kind), a);
  }
  assert.equal(Object.keys(loadLabels()).length, Object.keys(all).length);
});

test('C2: labelled bots are kept out of the early, whale and top earner slots, never out of the dev or dump roles', () => {
  const w = (addr, o) => ({ addr, n: 2, nBuy: 1, nSell: 1, tokIn: 1000, tokOut: 1000, solIn: 1, solOut: 2, netSol: 1, botLike: false, first: { t: 1000, slot: 100, sig: addr }, firstBuy: { t: 1000, slot: 100, sig: addr }, lastSell: { t: 5000, slot: 900, sig: addr + 'x' }, last: { t: 5000, slot: 900, sig: addr + 'x' }, ...o });
  const L = { wallets: new Map([['BOT', w('BOT', { tokIn: 9e6, netSol: 50 })], ['A', w('A')], ['DEVBOT', w('DEVBOT')]]), rows: [], firstSlot: 100, earlyEnd: 1600, migrationT: null, peak: { t: 4000 },
    bursts: [{ start: 5000, sellers: [{ w: 'BOT', sol: 2, usd: 200 }] }] };
  const labels = { BOT: { name: 'Trading bot', kind: 'bot' }, DEVBOT: { name: 'Trading bot', kind: 'bot' } };
  const sel = selectWallets({ token: {}, launchT: 990, L, rnd: seededRandom('x'), dev: 'DEVBOT', labels });
  assert.deepEqual([...sel.roles.get('BOT')].sort(), ['dumper', 'first_slots']);
  assert.ok(sel.roles.get('DEVBOT').has('dev'));
  assert.ok(!sel.roles.get('DEVBOT').has('early'));
  assert.deepEqual([...sel.roles.get('A')].sort(), ['early', 'first_slots', 'top_profit', 'whale']);
  // without the labels BOT takes every slot
  const plain = selectWallets({ token: {}, launchT: 990, L, rnd: seededRandom('x'), dev: 'DEVBOT' });
  assert.ok(['early', 'top_profit', 'whale'].every(r => plain.roles.get('BOT').has(r)));
});

test('C2: cliff sellers no other role traces are traced, the top five of each cliff first', () => {
  const w = (addr, sol) => ({ addr, n: 2, nBuy: 1, nSell: 1, tokIn: 10, tokOut: 10, solIn: 0, solOut: sol, netSol: sol, botLike: false, first: { t: 9000, slot: 1, sig: addr }, firstBuy: null, lastSell: { t: 9000, slot: 1, sig: addr }, last: { t: 9000, slot: 1, sig: addr } });
  const names = ['C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C7'];
  const L = { wallets: new Map(names.map(n => [n, w(n, 5)])), rows: [], firstSlot: null, earlyEnd: null, migrationT: null, peak: { t: 4000 }, bursts: [],
    cliffs: [{ sellers: names.map((n, i) => ({ w: n, sol: 7 - i, usd: 700 })) }, { sellers: [{ w: 'C7', sol: 0.01, usd: 1 }] }] };
  const sel = selectWallets({ token: {}, launchT: null, L, rnd: seededRandom('x'), caps: { early: 0, dumpers: 0, profit: 0, whales: 0, volumeSample: 0, cliffSellers: 6 } });
  assert.deepEqual([...sel.roles.entries()].filter(([, r]) => r.has('cliff_seller')).map(([a]) => a), ['C1', 'C2', 'C3', 'C4', 'C5', 'C6']);
});

test('C1: cliff sellers are swept on top of the sweep cap and never push out another role', () => {
  const roles = new Map([['E1', new Set(['early'])], ['E2', new Set(['early'])], ['K1', new Set(['cliff_seller'])], ['K2', new Set(['volume_sample', 'cliff_seller'])], ['V', new Set(['volume_sample'])]]);
  const L = { wallets: new Map([['E1', { solOut: 3 }], ['E2', { solOut: 2 }], ['K1', { solOut: 9 }], ['K2', { solOut: 0.2 }], ['V', { solOut: 5 }]]) };
  assert.deepEqual(sweepTargets(roles, L, 2), ['E1', 'E2', 'K1', 'K2']);
  assert.deepEqual(sweepTargets(roles, L, 1), ['E1', 'K1', 'K2']);
});

// Section: new links

test('exit links: SOL sent to another trader is likely; three wallets into one quiet address in one slot are proven', () => {
  const out = (dest, sol, slot, time, sig) => ({ to: dest, dest, sol, slot, time, sig, destSig: sig, destSlot: slot, destTime: time, relays: [] });
  const sweeps = new Map([
    ['A', { outs: [out('SINK', 5, 77, 1000, 'a1')] }],
    ['B', { outs: [out('SINK', 4, 77, 1001, 'b1')] }],
    ['C', { outs: [out('SINK', 3, 77, 1001, 'c1'), out('T', 1, 80, 1100, 'c2')] }],
    ['D', { outs: [out('SINK', 2, 99, 5000, 'd1'), out('LABELLED', 9, 90, 1200, 'd2'), out('A', 0.05, 91, 1300, 'd3')] }],
  ]);
  const links = exitLinks(sweeps, { isTraced: w => 'ABCD'.includes(w) && w.length === 1, isTrader: w => w === 'T', skip: a => a === 'LABELLED' });
  const by = k => links.filter(l => l.kind === k);
  assert.deepEqual(by('sol_transfer').map(l => [l.a, l.b, l.level]), [['C', 'T', 'likely']]);
  assert.deepEqual(by('common_exit').map(l => [l.a, l.b, l.level, l.dest, l.destSig]), [['A', 'B', 'proven', 'SINK', 'b1'], ['A', 'C', 'proven', 'SINK', 'c1']]);
  // D sent to the same address more than 10 minutes later: no link; under 0.1 SOL: no link
  assert.ok(!links.some(l => l.a === 'D' || l.b === 'D'));
  // two wallets only, in different slots: likely
  const two = exitLinks(new Map([['A', { outs: [out('S2', 1, 1, 100, 'x')] }], ['B', { outs: [out('S2', 1, 2, 160, 'y')] }]]), { isTraced: w => w === 'A' || w === 'B' });
  assert.deepEqual(two.map(l => [l.kind, l.level]), [['common_exit', 'likely']]);
});

test('lockstep: two wallets trading in the same slots on the same side again and again are likely; bots never count', () => {
  const rows = [];
  for (let i = 0; i < 10; i++) { rows.push({ w: 'A', slot: 100 + i * 5, side: 'buy', sig: 'a' + i, t: i }); rows.push({ w: 'B', slot: 100 + i * 5, side: 'buy', sig: 'b' + i, t: i }); }
  rows.push({ w: 'B', slot: 999, side: 'sell', sig: 'bs', t: 99 });
  for (let i = 0; i < 10; i++) rows.push({ w: 'C', slot: 101 + i * 5, side: 'buy', sig: 'c' + i, t: i }); // one slot later: a copy trader
  const ls = lockstepPairs(rows, { isTraced: w => w === 'A' });
  assert.equal(ls.length, 1);
  assert.deepEqual([ls[0].a, ls[0].b, ls[0].level, ls[0].shared, ls[0].na, ls[0].nb, ls[0].sig], ['A', 'B', 'likely', 10, 10, 11, 'a0']);
  assert.equal(lockstepPairs(rows, { isTraced: w => w === 'A', exclude: w => w === 'B' }).length, 0);
  assert.equal(lockstepPairs(rows, { isTraced: w => w === 'A', min: 11 }).length, 0);
});

// TWIN (G5qsRcW6wXui5gj1SRYZ7JsTTzfb4pjCEVuFbsnDpump): the fee sharing update its creator
// e6X5k3onEwJiVy3M6TEDoxmcvsyx6kc4erXaTLGck1U signed, cut from the RPC cache to what feeSharesOf reads.
const TWIN = 'G5qsRcW6wXui5gj1SRYZ7JsTTzfb4pjCEVuFbsnDpump';
const TWIN_DEV = 'e6X5k3onEwJiVy3M6TEDoxmcvsyx6kc4erXaTLGck1U';
const FEE_TX = {
  slot: 476768516, blockTime: 1796257436,
  transaction: {
    signatures: ['3LJUhK59mPjkCWgjfEjCwis8vjRztSzkKAbkXQ9Nzi5iEjWr2Euc2kZfcaLAghGoGy3XULVp1RFTNQy1FB7mWYvU'],
    message: {
      accountKeys: [[TWIN_DEV, true], ['pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ', false], [TWIN, false], ['6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P', false]].map(([pubkey, signer]) => ({ pubkey, signer })),
      instructions: [
        { programId: 'pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ', data: 'ZfiMAoCYrsN', accounts: [] },
        { programId: 'pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ', data: 'MeVmhzUJB639DZAW1nPa7muDPMZa4ZniYUo7hk3V77Y8vcicH3QHPmhS1UH9kBx', accounts: [] },
      ],
    },
  },
  meta: { logMessages: [] },
};

test('TWIN: the creator\'s pump.fun fee sharing update pays 100% of the creator fees to GMV7h7: a proven fee_share link', () => {
  const shares = feeSharesOf(FEE_TX, TWIN_DEV, TWIN);
  assert.deepEqual(shares, [{ addr: 'GMV7h7EHJGKNTdGxjLZMvfDyVFitWz6AePqGMGVKCBhz', bps: 10000, sig: FEE_TX.transaction.signatures[0], slot: 476768516, time: 1796257436 }]);
  assert.deepEqual(feeSharesOf(FEE_TX, TWIN_DEV, 'OtherMint1111111111111111111111111111111111'), [], 'a configuration of another token does not count');
  assert.deepEqual(feeSharesOf(FEE_TX, 'GMV7h7EHJGKNTdGxjLZMvfDyVFitWz6AePqGMGVKCBhz'), [], 'only the signer names shareholders');
  const [l] = feeShareLinks(TWIN_DEV, shares);
  assert.deepEqual([l.kind, l.level, l.a, l.b, l.bps], ['fee_share', 'proven', TWIN_DEV, 'GMV7h7EHJGKNTdGxjLZMvfDyVFitWz6AePqGMGVKCBhz', 10000]);
  assert.match(l.note, /pays 100% of this token's creator fees to GMV7h7EHJGKNTdGxjLZMvfDyVFitWz6AePqGMGVKCBhz/);
  assert.deepEqual(feeShareLinks(TWIN_DEV, [{ ...shares[0], addr: TWIN_DEV }]), [], 'paying itself ties nobody');
});

test('base58 round trips, leading zeros included', () => {
  for (const s of ['11', '1112', TWIN_DEV, 'So11111111111111111111111111111111111111112']) assert.equal(base58Encode(base58Decode(s)), s);
  assert.deepEqual([...base58Decode('11')], [0, 0]);
});

test('another launch and a Streamflow lock signed by the dev are read from its transactions', () => {
  const keys = (...ks) => ks.map(([pubkey, signer]) => ({ pubkey, signer }));
  const create = { slot: 5, blockTime: 50, transaction: { signatures: ['cr'], message: { accountKeys: keys(['DEV', true], ['NEWMINT', true], ['6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P', false]) } }, meta: { logMessages: ['Program log: Instruction: Create'] } };
  assert.deepEqual(launchOf(create, 'DEV'), { mint: 'NEWMINT', sig: 'cr', slot: 5, time: 50 });
  assert.equal(launchOf(create, 'OTHER'), null);
  const lock = { slot: 6, blockTime: 60, transaction: { signatures: ['lk'], message: { accountKeys: keys(['DEV', true], [STREAMFLOW_PROGRAM, false]) } },
    meta: { logMessages: [`Program ${STREAMFLOW_PROGRAM} invoke [1]`], preTokenBalances: [{ accountIndex: 3, owner: 'DEV', mint: 'M', uiTokenAmount: { amount: '5000000000', decimals: 6 } }], postTokenBalances: [{ accountIndex: 3, owner: 'DEV', mint: 'M', uiTokenAmount: { amount: '1000000000', decimals: 6 } }] } };
  assert.deepEqual(lockOf(lock, 'DEV'), { mint: 'M', tok: 4000, sig: 'lk', slot: 6, time: 60 });
});

test('a cached read that ended before the window closed is read again; one fetched after is not', () => {
  assert.equal(staleRead(1000, true, 2000), true);
  assert.equal(staleRead(3000, true, 2000), false);
  assert.equal(staleRead(1000, false, 2000), false, 'a read cut by its limit holds all it needs');
  assert.equal(staleRead(1000, true, null), false);
});

// Section: the ledger: bot-like wallets and bursts

test('a bot turns its inventory over many times; a wallet selling its bag in many pieces is not one', () => {
  const rows = [];
  for (let i = 0; i < 25; i++) { rows.push({ w: 'BOT', side: 'buy', tok: 100, sol: 1, usd: 100, t: i * 2, slot: i * 2, sig: 'b' + i, pool: 'P' }); rows.push({ w: 'BOT', side: 'sell', tok: 100, sol: 1, usd: 100, t: i * 2 + 1, slot: i * 2 + 1, sig: 's' + i, pool: 'P' }); }
  for (let i = 0; i < 20; i++) rows.push({ w: 'BAG', side: 'buy', tok: 100, sol: 1, usd: 100, t: i, slot: i, sig: 'c' + i, pool: 'P' });
  for (let i = 0; i < 30; i++) rows.push({ w: 'BAG', side: 'sell', tok: 60, sol: 1, usd: 100, t: 100 + i, slot: 100 + i, sig: 'd' + i, pool: 'P' });
  const W = walletStats(rows);
  assert.equal(W.get('BOT').turnover, 25);
  assert.equal(W.get('BOT').botLike, true);
  assert.equal(W.get('BAG').turnover, 1);
  assert.equal(W.get('BAG').botLike, false);
});

test('a burst counts net sellers, the buyers beside them, and leaves out wallets that bought back in the same seconds', () => {
  const r = [];
  for (let s = 0; s < 1500; s += 30) { r.push(raw('B' + s, s, 'buy', 1000, 1e-4)); r.push(raw('S' + s, s + 1, 'sell', 100, 1e-4)); }
  for (let i = 0; i < 6; i++) r.push(raw('D' + i, 1600, 'sell', 1e6, 1e-4 * (1 - 0.12 * i)));
  r.push(raw('RT', 1600, 'sell', 1e6, 5e-5), raw('RT', 1600, 'buy', 1e6, 5e-5));
  r.push(raw('BUY', 1600, 'buy', 1e4, 4e-5));
  const b = sellBursts(normalize(r, MINT));
  assert.equal(b.length, 1);
  assert.equal(b[0].sellers.length, 6);
  assert.deepEqual(b[0].roundTrips, ['RT']);
  assert.equal(b[0].buyers, 2);
});

// Section: C3, C4, C5: levels, verdicts, units

test('C3: single on-chain facts are facts: fee claims, a fee recipient, the dev\'s own trades and its fee sharing', () => {
  const dev = { ...kase().dev, feeClaims: [{ sol: 2, time: DAY + 100, sig: 'c1' }],
    trades: { n: 3, buys: 1, sells: 2, tokIn: 5e7, tokOut: 5e7, solIn: 1.5, solOut: 9, netSol: 7.5, firstBuy: { sig: 'CREATE', t: DAY + 60 }, lastSell: { sig: 'ls', t: DAY + 3660 } },
    launches: [{ mint: 'OTHER', sig: 'o1', time: DAY + 500 }],
    feeShares: [{ addr: 'SH', bps: 5000, sig: 'fs', slot: 1, time: DAY + 200, read: true, complete: true, claims: [{ sol: 1.25, time: DAY + 300, sig: 'p1' }] }] };
  const F = writeFindings(kase({ dev }));
  const by = id => F.find(f => f.id === id);
  assert.equal(by('creator_fees').level, 'fact');
  const t = by('dev_trades');
  assert.equal(t.level, 'fact');
  // one buy, made in the create transaction: never "starting in" it
  assert.match(t.text, /^The dev wallet DEV bought 50,000,000 tokens \(5% of the supply\) for 1\.5 SOL in its create transaction and sold 50,000,000 tokens \(5%\) for 9 SOL in 2 sells, the last 60 min after the token was created: it made 7\.5 SOL on these trades\./);
  assert.match(t.text, /it also created 1 other pump\.fun token, at Dec 2 00:08:20 UTC\./);
  assert.equal(t.numbers.secondsToLastSell, 3600);
  const s = by('fee_share');
  assert.equal(s.level, 'fact');
  assert.match(s.text, /named SH to receive 50% of this token's creator fees \(pump\.fun fee sharing\)\. That address received 1\.25 SOL of creator fees in 1 payout/);
  // the dev's funding is a fact unless the dev is in a proven group
  const funded = { ...dev, funding: { main: { source: 'SRC', relays: [], sol: 3, time: DAY, sig: 'df' } } };
  assert.equal(writeFindings(kase({ dev: funded })).find(f => f.id === 'dev_funding').level, 'fact');
  const likely = [{ id: 'G1', level: 'likely', devIn: true, members: ['DEV', 'A'], addresses: ['DEV', 'A'], why: ['x'], links: {}, sources: [], returned: [], trading: { burstSells: [], peakEarlyPct: 0, solIn: 0, solOut: 0, netSol: 0 }, feeSol: 0, totalTakeSol: 0 }];
  assert.equal(writeFindings(kase({ dev: funded, groups: likely })).find(f => f.id === 'dev_funding').level, 'fact');
  assert.equal(writeFindings(kase({ dev: funded, groups: [{ ...likely[0], level: 'proven' }] })).find(f => f.id === 'dev_funding').level, 'proven');
});

test('C4: verdict levels and labels in plain words; crashed is kept as it is', () => {
  assert.deepEqual(verdictFor(kase()), { level: 'none', label: 'Crash without a burst of selling; no coordinated group found in the wallets checked', crashed: true });
  assert.deepEqual(verdictFor(kase({ market: { ...kase().market, drawdownPct: 40 } })), { level: 'none', label: 'No coordinated group found in the wallets checked', crashed: false });
  const g = { id: 'G1', level: 'likely', devIn: true, members: ['DEV', 'A', 'B'] };
  // after a crash the dev's group says whether its wallets sold in it
  // (this market has no burst and no cliff after the peak: no fall met the crash rules, clause b)
  assert.equal(verdictFor(kase({ groups: [g] })).label, 'Likely one operator: the dev and 2 other wallets; no fall after the peak met the crash rules, so none of them counts as a crash seller');
  assert.equal(verdictFor(kase({ groups: [{ ...g, level: 'weak' }] })).level, 'none');
  // every member sold in the crash: 'all of them' (two members: 'both'), never '3 of them' out of 3
  const crew = { id: 'G1', level: 'proven', devIn: false, material: true, crashSellers: 3, members: ['A', 'B', 'C'] };
  assert.equal(verdictFor(kase({ groups: [crew] })).label, 'One operator controlled 3 wallets, and all of them sold in the crash');
  assert.equal(verdictFor(kase({ groups: [{ ...crew, level: 'likely' }] })).label, 'Likely one operator behind 3 wallets, all of which sold in the crash');
  assert.equal(verdictFor(kase({ groups: [{ ...crew, devIn: true, members: ['DEV', 'A'], crashSellers: 2 }] })).label, 'Coordinated rug: the dev and 1 other wallet are one operator, and both of them sold in the crash');
  // a group that does not matter but has a crash seller is not said to be apart from the crash
  const pair = { id: 'G1', level: 'proven', devIn: false, material: false, crashSellers: 1, members: ['A', 'B'] };
  assert.equal(verdictFor(kase({ groups: [pair] })).label, 'Crash without a burst of selling; group G1 (2 tied wallets) is not tied to the dev, and only one of its wallets sold in the crash');
});

test('C5: every numbers key of every finding names its unit or is a count, a time, a flag or a share', () => {
  // the memo checker reads a key's unit from its first or last word (src/memo.mjs keyUnit)
  const UNITS = new Set('sol usd mcap pct wallets sellers buyers seconds sec claims trades tokens x population sampled linked anomalous'.split(' '));
  const UNITLESS = new Set('t launchT windowFrom windowTo complete testable afterPeak boughtBack links provenLinks weakGroups linksOutsideGroups'.split(' '));
  const named = k => { const w = k.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(' '); return UNITS.has(w.at(-1)) || UNITS.has(w[0]) || UNITLESS.has(k); };
  const cl = describeCliffs({ cliffs: [cliff()], groups: [], funding: new Map(), traced: new Set() });
  const dev = { ...kase().dev, feeClaims: [{ sol: 2, time: DAY + 100, sig: 'c1' }], funding: { main: { source: 'SRC', relays: [], sol: 3, time: DAY, sig: 'df' } },
    trades: { n: 2, tokIn: 5e7, tokOut: 5e7, solIn: 1, solOut: 2, netSol: 1, sells: 1, lastSell: { sig: 'ls', t: DAY + 100 } } };
  const b = { start: T0 + 900, end: T0 + 901, sellers: [{ w: 'S', tok: 1, sol: 1, usd: 1, sigs: ['x'] }], tok: 1e7, sol: 10, usd: 900, mcapBefore: 9e4, mcapAfter: 5e4, afterSource: 'end', afterPeak: true, buyers: 2, buySol: 1, roundTrips: ['R'], timesUsual: 5, mcapLater: 4e4, fallenFromPeakPct: 3 };
  const F = writeFindings(kase({ dev, market: { ...kase().market, cliffs: cl, bursts: [b] }, busyFunders: [] }));
  assert.ok(F.length >= 5);
  for (const f of F) for (const k of Object.keys(f.numbers)) assert.ok(named(k), `${f.id}.${k}`);
});

test('QROK: launches the dev made before this token are counted, with the same ticker named', () => {
  const dev = { ...kase().dev, trades: null,
    launches: [
      { mint: 'AFTER1', sig: 'a1', time: DAY + 7200, symbol: 'ZZZ' },
      { mint: 'SAME1', sig: 's1', time: DAY - 3600, symbol: 'qrok' },
      { mint: 'OLD1', sig: 'o1', time: DAY - 7200, symbol: 'AAA' },
    ],
    launchesRead: { txs: 18, complete: true, pages: 1 } };
  const t = writeFindings(kase({ dev, token: { mint: 'M', developer: 'DEV', symbol: 'QROK' } })).find(f => f.id === 'dev_trades');
  assert.match(t.text, /In its whole history before this token's create \(18 transactions\) it created 2 other pump\.fun tokens, the first at Dec 1 22:00:00 UTC and the last at Dec 1 23:00:00 UTC\./);
  assert.match(t.text, /After this token's create it created 1 more pump\.fun token, at Dec 2 02:00:00 UTC\./);
  // with launches before and after the create, the count names all of them, not only the 1 after
  assert.match(t.text, /One of these 3 other tokens, SAME1, has the same ticker as this token, QROK, and was created 61 min before it\./);
  assert.doesNotMatch(t.text, /One of them/);
  const tk = launches => writeFindings(kase({ dev: { ...dev, launches }, token: { mint: 'M', developer: 'DEV', symbol: 'QROK' } })).find(f => f.id === 'dev_trades').text;
  assert.match(tk(dev.launches.filter(x => x.mint !== 'AFTER1')), /\. One of them, SAME1, has the same ticker/);
  assert.match(tk(dev.launches.filter(x => x.mint === 'SAME1')), /\. That token, SAME1, has the same ticker/);
  assert.match(tk(dev.launches.map(x => (x.mint === 'AFTER1' ? { ...x, symbol: 'QROK' } : x))), /\. 2 of these 3 other tokens have the same ticker as this token, QROK: SAME1 and AFTER1\./);
  assert.match(tk(dev.launches.filter(x => x.mint !== 'OLD1').map(x => ({ ...x, symbol: 'QROK' }))), /\. Both have the same ticker as this token, QROK: SAME1 and AFTER1\./);
  assert.deepEqual([t.numbers.otherLaunchTokens, t.numbers.launchesBeforeCreate, t.numbers.sameTickerLaunches], [3, 2, 1]);
  assert.deepEqual(t.evidence.map(e => e.sig), ['s1', 'o1', 'a1']);
  // a read that did not reach the start of its history says how much was read
  const part = { ...dev, launchesRead: { txs: 300, complete: false, pages: 3 } };
  assert.match(writeFindings(kase({ dev: part })).find(f => f.id === 'dev_trades').text, /In the 300 transactions read before this token's create it created 2 other pump\.fun tokens/);
});
