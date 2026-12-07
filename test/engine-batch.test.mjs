// The engine batch: the pre-peak exit (B1), the cliff floor (B2), token funnels (B3), the crash SOL
// counted each second once, the dev's take, an earlier crash, untraced bursts, and the label clauses.
import test from 'node:test';
import assert from 'node:assert/strict';
import { markCrashCliffs, mergeSpans, spanSellers, CLIFF_EVENT_SHARE } from '../src/engine/ledger.mjs';
import {
  crashSellersOf, crashShareOf, crashMaxFallOf, crashTally, funnelsOf, prePeakOf, prePeakClause, noCrashEvent,
  earlierCrashOf, untracedBurstsOf, devTakeOf, feeRecipientOf, describeCliffs, writeFindings, verdictFor, signalTie,
  NO_CRASH_EVENT_CLAUSE, sol2,
} from '../src/engine/analyze.mjs';
import { buildGroups } from '../src/engine/analyze.mjs';
import { reselectRoles, lateTraceCandidates, MAX_LATE_TRACES } from '../src/engine/investigate.mjs';
import { checkMemo, factSheet, templateMemo } from '../src/memo.mjs';

const DAY = Date.UTC(2026, 11, 3) / 1000;
const at = s => DAY + s;
const sell = (w, t, tok, sol, o = {}) => ({ t, slot: t, sig: `s_${w}_${t}`, w, side: 'sell', tok, sol, usd: sol * 100, ...o });
const buy = (w, t, tok, sol, o = {}) => ({ t, slot: t, sig: `b_${w}_${t}`, w, side: 'buy', tok, sol, usd: sol * 100, ...o });
const stats = rows => {
  const W = new Map();
  for (const r of rows) {
    const w = W.get(r.w) || W.set(r.w, { solIn: 0, solOut: 0, tokIn: 0, tokOut: 0, lastSell: null }).get(r.w);
    if (r.side === 'buy') { w.solIn += r.sol; w.tokIn += r.tok; } else { w.solOut += r.sol; w.tokOut += r.tok; w.lastSell = { t: r.t, sig: r.sig, slot: r.slot }; }
  }
  return W;
};

// Section: B2, the cliff floor

test('B2: a cliff at exactly 20% of the biggest crash event counts; just under it is after the crash', () => {
  const peakT = 1000;
  const bursts = [{ start: 1100, end: 1102, sol: 50, boughtBack: false, sellers: [] }];
  const cliffs = [
    { t: 1080, afterPeak: true, sol: 10, sellers: [] }, // exactly 20% of 50
    { t: 5000, afterPeak: true, sol: 9.99, sellers: [] }, // under
    { t: 900, afterPeak: false, sol: 1, sellers: [] }, // before the peak
  ];
  markCrashCliffs(bursts, cliffs, peakT);
  assert.equal(CLIFF_EVENT_SHARE, 0.2);
  assert.equal(cliffs[0].crashEvent, true);
  assert.equal(cliffs[1].crashEvent, false);
  assert.equal(cliffs[1].biggestEventSol, 50);
  assert.equal(cliffs[2].crashEvent, null);
  // a bought back burst is no crash event and does not set the floor
  const c2 = [{ t: 1080, afterPeak: true, sol: 3, sellers: [] }, { t: 1200, afterPeak: true, sol: 12, sellers: [] }];
  markCrashCliffs([{ start: 1100, end: 1100, sol: 100, boughtBack: true, sellers: [] }], c2, peakT);
  assert.deepEqual(c2.map(c => c.crashEvent), [true, true]);
  // the biggest event is always a crash event, however thin
  const c3 = [{ t: 9000, afterPeak: true, sol: 0.3, sellers: [] }];
  markCrashCliffs([], c3, peakT);
  assert.equal(c3[0].crashEvent, true);
});

test('B2: the sellers of a minute after the crash are no crash sellers, and its finding says why', () => {
  const late = { t: at(20000), afterPeak: true, crashEvent: false, biggestEventSol: 50, sol: 9.97, tok: 1e6, fromMcap: 2000, toMcap: 1000, fallPct: 50,
    sellers: ['G1', 'G2', 'G3', 'G4'].map(w => ({ w, sol: 2.49, usd: 249, tok: 2e5, sigs: ['x' + w] })), sellersTotal: 4, trades: 4, buyers: 0, buySol: 0, roundTrips: 0, usualUsd: 100, timesUsual: 1, burst: null };
  const L = { peak: { t: at(1000) }, bursts: [], cliffs: [late], rows: [] };
  const set = new Set(['G1', 'G2', 'G3', 'G4']);
  assert.equal(crashSellersOf(L, set).size, 0);
  assert.equal(crashShareOf(L, set), 0);
  const groups = [{ id: 'G3', level: 'proven', members: [...set], addresses: [...set] }];
  const [d] = describeCliffs({ cliffs: [late], groups });
  assert.equal(d.crashEvent, false);
  assert.equal(d.tie.level, 'info');
  const c = { token: { mint: 'M' }, window: { from: at(0), to: at(80000) }, market: { supply: 1e9, peak: { t: at(1000) }, drawdownPct: 95, bursts: [], cliffs: [d] }, groups: [], links: [], dev: null, dataQuality: {}, wallets: {}, limits: [] };
  const f = writeFindings(c).find(x => x.id === 'cliff_0');
  assert.equal(f.level, 'info');
  assert.match(f.title, /, after the crash$/);
  assert.match(f.text, /This came after the crash: it sold 9\.97 SOL, under 20% of the 50 SOL of the biggest crash event, so it is not counted as a crash event/);
  assert.equal(f.numbers.crashEvent, false);
  // the only fall after the peak is under the floor here only in this hand-made case: no counted event
  assert.equal(noCrashEvent(c.market), true);
});

// Section: the crash SOL counted each second once

test('crash SOL: a burst inside a counted cliff minute counts once, in the cliff', () => {
  const rows = [sell('A', 1105, 100, 5), sell('B', 1110, 100, 3), sell('C', 1130, 100, 2), buy('C', 1131, 100, 2), sell('D', 1300, 50, 1)];
  assert.deepEqual(mergeSpans([{ start: 1080, end: 1139 }, { start: 1105, end: 1110 }, { start: 1140, end: 1150 }]), [{ start: 1080, end: 1150 }]);
  const L = {
    peak: { t: 1000 }, rows, supply: 1e9,
    bursts: [{ start: 1105, end: 1110, sol: 8, boughtBack: false, afterPeak: true, sellers: [{ w: 'A', sol: 5, usd: 500, tok: 100 }, { w: 'B', sol: 3, usd: 300, tok: 100 }] }],
    cliffs: [{ t: 1080, afterPeak: true, crashEvent: true, sol: 10, sellers: [{ w: 'A', sol: 5, usd: 500, tok: 100 }, { w: 'B', sol: 3, usd: 300, tok: 100 }] }],
  };
  const T = crashTally(L);
  // C bought back what it sold in the minute: no seller; D sold outside every event
  assert.equal(T.sol, 8);
  assert.deepEqual([...T.sellers.keys()].sort(), ['A', 'B']);
  const span = spanSellers(rows, [{ start: 1080, end: 1139 }]);
  assert.equal(span.sellers.get('A').sol, 5);
  // the fall with the largest share: the burst and the cliff hold the same share, the first one wins
  const mf = crashMaxFallOf(L, new Set(['A']));
  assert.deepEqual({ pct: Math.round(mf.pct * 100) / 100, kind: mf.kind, id: mf.id, sol: mf.sol, groupSol: mf.groupSol }, { pct: 62.5, kind: 'burst', id: 'dump_0', sol: 8, groupSol: 5 });
  assert.equal(crashMaxFallOf(L, new Set(['Z'])), null);
});

// Section: B3, token funnels

test('B3: a member whose tokens another member sold in the crash counts as a crash seller; a funnel worth under 0.1 SOL does not', () => {
  const L = {
    peak: { t: 1000 }, supply: 1e9,
    rows: [sell('R', 1100, 4e6, 7.72), sell('X', 1100, 1e6, 20)],
    bursts: [{ start: 1100, end: 1100, sol: 27.72, tok: 5e6, boughtBack: false, afterPeak: true, sellers: [{ w: 'X', sol: 20, usd: 2000, tok: 1e6, sigs: ['sx'] }, { w: 'R', sol: 7.72, usd: 772, tok: 4e6, sigs: ['sr'] }] }],
    cliffs: [],
  };
  const members = new Set(['R', 'S1', 'S2', 'S3']);
  const crash = crashSellersOf(L, members);
  assert.deepEqual([...crash], ['R']);
  const links = [
    { kind: 'token_transfer', level: 'proven', a: 'S1', b: 'R', tok: 2e6, t: 1050, sig: 'T1' },
    { kind: 'token_transfer', level: 'proven', a: 'S2', b: 'R', tok: 2e6, t: 1060, sig: 'T2' },
    // 40,000 tokens of a 4,000,000 token sale of 7.72 SOL: 0.0772 SOL and $7.72, under the crash seller amount
    { kind: 'token_transfer', level: 'proven', a: 'S3', b: 'R', tok: 4e4, t: 1060, sig: 'T3' },
    // a transfer after the receiver's last crash event ended moved tokens it did not sell there
    { kind: 'token_transfer', level: 'proven', a: 'S3', b: 'R', tok: 3e6, t: 5000, sig: 'T4' },
  ];
  const fun = funnelsOf(L, members, crash, links);
  assert.deepEqual(fun.map(f => f.from), ['S1', 'S2']);
  // R took in 4,040,000 tokens before the burst: S1's 2,000,000 are 49.5% of its crash sale
  assert.equal(Math.round(fun[0].sol * 100) / 100, 3.82);
  // the tokens of S1 that R sold in the crash: its share of the 4,000,000 sold
  assert.equal(Math.round(fun[0].tokens), 1980198);
  // a funnel to a receiver that sold nothing in the crash counts nothing
  assert.deepEqual(funnelsOf(L, members, new Set(), links), []);
  // the finding says whose tokens were sold, with the receiver in full
  const g = { id: 'G4', level: 'proven', members: ['R', 'S1', 'S2'], addresses: ['R', 'S1', 'S2'], head: 'R', headKind: 'link', crashSellers: 3, crashSharePct: 27.85, funnel: fun.map(({ usd, ...f }) => f), trading: { burstSells: [{ wallets: 1, sol: 7.72 }] } };
  const main = { id: 'G1', level: 'proven', devIn: true, members: ['DEV', 'A', 'B'], addresses: ['DEV', 'A', 'B'], head: 'DEV', headKind: 'link', why: ['x'], links: {}, sources: [], returned: [], crashSellers: 0, crashSharePct: 0, material: true, trading: { burstSells: [{ wallets: 0 }], peakEarlyPct: 0, solIn: 0, solOut: 0, netSol: 0 }, feeSol: 0, totalTakeSol: 0 };
  const c = { token: { mint: 'M' }, window: { from: 0, to: 100000 }, market: { supply: 1e9, peak: { t: 1000 }, drawdownPct: 95, bursts: L.bursts, cliffs: [] }, groups: [main, g], links: [], dev: { addr: 'DEV' }, dataQuality: {}, wallets: {}, limits: [] };
  const f = writeFindings(c).find(x => x.id === 'other_crash_groups');
  assert.match(f.text, /group G4 \(proven, 3 wallets\), all 3, with up to 27\.9% of the selling in one fall of the crash; 2 of its 3 crash sellers count only through tokens they sent to a wallet of the group that sold them in the crash \(the tokens of 2 wallets were sold in the crash by R\)/);
  assert.equal(verdictFor(c).label, 'The dev and 2 other wallets are one operator; none of them sold in the crash; another group of tied wallets had 3 crash sellers');
});

test('B3: senders that together sent more than the receiver sold in the crash share its sale pro rata', () => {
  // R sold 1,850,000 tokens in the crash for 0.527 SOL ($11.07 at $21 per SOL); 3 members sent it
  // 2,746,000 tokens in one transfer: only the biggest sender's share reaches 0.1 SOL
  const L = {
    peak: { t: 1000 }, supply: 1e9,
    rows: [sell('R', 1100, 1.85e6, 0.527, { usd: 11.07 })],
    bursts: [{ start: 1100, end: 1100, sol: 0.527, tok: 1.85e6, boughtBack: false, afterPeak: true, sellers: [{ w: 'R', sol: 0.527, usd: 11.07, tok: 1.85e6, sigs: ['sr'] }] }],
    cliffs: [],
  };
  const members = new Set(['R', 'A', 'B', 'C']);
  const links = [
    { kind: 'token_transfer', level: 'proven', a: 'A', b: 'R', tok: 1.849e6, t: 1050, sig: 'T' },
    { kind: 'token_transfer', level: 'proven', a: 'B', b: 'R', tok: 4.49e5, t: 1050, sig: 'T' },
    { kind: 'token_transfer', level: 'proven', a: 'C', b: 'R', tok: 4.48e5, t: 1050, sig: 'T' },
  ];
  const fun = funnelsOf(L, members, crashSellersOf(L, members), links);
  assert.deepEqual(fun.map(f => f.from), ['A']);
  assert.equal(Math.round(fun[0].sol * 1000) / 1000, 0.355);
  // the receiver's own buys before the sale are part of what it sold
  const L2 = { ...L, rows: [buy('R', 900, 8e6, 2), ...L.rows], bursts: L.bursts.map(b => ({ ...b })) };
  assert.deepEqual(funnelsOf(L2, members, crashSellersOf(L2, members), links), []);
});

test('B3: in a built group, a member that sold in the crash itself is counted once and not listed as a funnel', () => {
  const rows = [buy('A', 100, 6e6, 1), buy('B', 110, 2e6, 0.5), sell('A', 1100, 3e6, 3), sell('R', 1100, 4e6, 4)];
  const W = stats(rows);
  const L = { rows, wallets: W, supply: 1e9, earlyEnd: 200, migrationT: null, peak: { t: 1000 }, cliffs: [],
    bursts: [{ start: 1100, end: 1100, sol: 7, tok: 7e6, boughtBack: false, afterPeak: true, sellers: [{ w: 'A', sol: 3, usd: 300, tok: 3e6, sigs: ['s_A_1100'] }, { w: 'R', sol: 4, usd: 400, tok: 4e6, sigs: ['s_R_1100'] }] }] };
  const roles = new Map([['A', new Set(['early'])], ['B', new Set(['early'])], ['R', new Set(['dumper'])]]);
  const links = [
    { kind: 'cosign', level: 'proven', a: 'A', b: 'B', sig: 'c1' }, { kind: 'cosign', level: 'proven', a: 'A', b: 'R', sig: 'c2' },
    // A sold in the burst itself; B only sent R the tokens R sold there
    { kind: 'token_transfer', level: 'proven', a: 'A', b: 'R', tok: 2e6, t: 1050, sig: 'T1' },
    { kind: 'token_transfer', level: 'proven', a: 'B', b: 'R', tok: 2e6, t: 1060, sig: 'T2' },
  ];
  const [g] = buildGroups({ roles, funding: new Map(), sweeps: new Map(), L, launchT: 50, links });
  assert.deepEqual(g.members, ['A', 'B', 'R']);
  assert.equal(g.crashSellers, 3);
  assert.deepEqual(g.funnel, [{ from: 'B', to: 'R', tokens: 2e6, sol: 2, sig: 'T2' }]);
  assert.equal(g.crashSol, 7);
  assert.equal(g.crashShareAllPct, 100);
});

// Section: B1, the pre-peak exit

test('B1: wallets that sold out before the peak, split at the peak; a wallet that bought back is not sold out', () => {
  const peakT = 2000;
  const rows = [
    buy('A', 100, 1e7, 1), sell('A', 1900, 1e7, 30),
    buy('B', 100, 1e7, 1), sell('B', 1950, 9.95e6, 25), // keeps 0.5% of its biggest holding: sold out
    buy('C', 100, 1e7, 1), sell('C', 1500, 1e7, 20), buy('C', 1600, 5e6, 3), // bought back before the peak
    buy('D', 100, 1e7, 1), sell('D', 1700, 1e7, 10), buy('D', 2100, 1e6, 1), sell('D', 2200, 1e6, 0.5), // sold again after the peak
  ];
  const L = { peak: { t: peakT }, rows, supply: 1e9, wallets: stats(rows) };
  const p = prePeakOf(L, ['A', 'B', 'C', 'D']);
  assert.equal(p.members, 4);
  assert.equal(p.sellers, 4);
  assert.equal(p.soldOut, 2);
  assert.deepEqual(p.soldOutWallets.map(x => x.w), ['A', 'B']);
  assert.equal(p.solIn, 2);
  assert.equal(p.solOut, 55);
  assert.equal(p.netSol, 53);
  assert.equal(p.lastSellT, 1950);
  assert.equal(p.lastSellSig, 's_B_1950');
  assert.equal(p.tokPct, round2((1e7 + 9.95e6 + 1e7 + 1e7) / 1e9 * 100));
  // a sell in the peak's own minute is not before the peak
  const L2 = { peak: { t: peakT }, rows: [buy('E', 100, 1e7, 1), sell('E', 2000, 1e7, 30)], supply: 1e9 };
  L2.wallets = stats(L2.rows);
  assert.equal(prePeakOf(L2, ['E']).soldOut, 0);
});
const round2 = x => Math.round(x * 100) / 100;

test('B1: one signer that bought for another wallet of its group: the group holding decides, not the own trades of the signer', () => {
  const peakT = 2000;
  // S bought 2e7 tokens, 1.5e7 of them for R (the trade feed books the buy on S); R sold them with no buy
  const rows = [buy('S', 100, 2e7, 4), sell('S', 1800, 5e6, 6), sell('R', 1810, 1.5e7, 15)];
  const L = { peak: { t: peakT }, rows, supply: 1e9, wallets: stats(rows) };
  // R sold more than it ever got on its trades: it is sold out only through the group rule, which needs
  // a tie that shows its tokens came from inside the group (here the transaction S and R signed)
  const cos = [{ kind: 'cosign', level: 'proven', a: 'S', b: 'R', sig: 'CS' }];
  const p = prePeakOf(L, ['S', 'R'], { links: cos });
  assert.equal(p.soldOut, 2);
  assert.deepEqual(p.soldOutWallets.map(x => [x.w, x.by]), [['S', 'group'], ['R', 'group']]);
  assert.equal(p.netSol, 17);
  // without that tie R's tokens may have come from outside the group: nobody is sold out
  assert.equal(prePeakOf(L, ['S', 'R']).soldOut, 0);
  // a third member still holding what it bought: the group held 33% of its top, so neither is sold out
  const rows3 = [...rows, buy('H', 150, 1e7, 2)];
  const L3 = { peak: { t: peakT }, rows: rows3, supply: 1e9, wallets: stats(rows3) };
  const p3 = prePeakOf(L3, ['S', 'R', 'H'], { links: cos });
  assert.deepEqual(p3.soldOutWallets.map(x => [x.w, x.by]), []);
  assert.equal(p3.netSol, 0);
});

test('B1: the label clause comes after the sold clause, with 2 decimals and thousands separators, only from 10 SOL', () => {
  const pp = (o = {}) => ({ members: 3, sellers: 3, soldOut: 3, solIn: 10, solOut: 1282.894, netSol: 1272.894, tokPct: 25.06, lastSellT: 1900, lastSellSig: 'S', ...o });
  assert.equal(sol2(72.8888), '72.89');
  assert.equal(prePeakClause({ prePeak: pp() }), "the group's 3 wallets had all sold out before the peak, for a net 1,272.89 SOL on their trades");
  assert.equal(prePeakClause({ prePeak: pp({ soldOut: 2 }) }), "2 of the group's 3 wallets had sold out before the peak, for a net 1,272.89 SOL on their trades");
  assert.equal(prePeakClause({ prePeak: pp({ netSol: 9.99 }) }), null);
  assert.equal(prePeakClause({ prePeak: pp({ soldOut: 0 }) }), null);
  const g = { id: 'G1', level: 'proven', devIn: true, members: ['DEV', 'A', 'B'], crashSellers: 0, crashSharePct: 0, material: true, prePeak: pp({ netSol: 72.8888 }) };
  const other = { id: 'G2', level: 'likely', members: ['X', 'Y', 'Z'], crashSellers: 3 };
  const c = { market: { drawdownPct: 95, peak: { t: 2000 }, bursts: [{ start: 2100, end: 2100, afterPeak: true, sellers: [] }], cliffs: [] }, groups: [g, other] };
  assert.equal(verdictFor(c).label, "The dev and 2 other wallets are one operator; none of them sold in the crash; the group's 3 wallets had all sold out before the peak, for a net 72.89 SOL on their trades; another group of tied wallets had 3 crash sellers");
  // a coordinated rug has its sold clause in the head: the exit clause follows it
  const rug = { ...g, crashSellers: 2, crashSharePct: 40 };
  assert.equal(verdictFor({ ...c, groups: [rug] }).label, "Coordinated rug: the dev and 2 other wallets are one operator, and 2 of them sold in the crash; the group's 3 wallets had all sold out before the peak, for a net 72.89 SOL on their trades");
});

test('B1: the pre_peak_exit finding is a fact with the last sells as evidence, and never says rug or dump', () => {
  const pp = { members: 3, sellers: 3, soldOut: 3, solIn: 3.1, solOut: 75.99, netSol: 72.89, tokPct: 25.06, lastSellT: at(71801), lastSellSig: 'SIG_C',
    soldOutWallets: [{ w: 'A', t: at(71000), sig: 'SIG_A' }, { w: 'B', t: at(71500), sig: 'SIG_B' }, { w: 'C', t: at(71801), sig: 'SIG_C' }] };
  const g = { id: 'G1', level: 'proven', devIn: true, members: ['A', 'B', 'C'], addresses: ['A', 'B', 'C'], head: 'A', headKind: 'link', why: ['x'], links: {}, sources: [], returned: [], crashSellers: 0, crashSharePct: 0, material: true, prePeak: pp, trading: { burstSells: [], peakEarlyPct: 0, solIn: 0, solOut: 0, netSol: 0 }, feeSol: 0, totalTakeSol: 0 };
  const c = { token: { mint: 'M' }, window: { from: at(0), to: at(80000) }, market: { supply: 1e9, peak: { t: at(72060) }, drawdownPct: 95, bursts: [], cliffs: [] }, groups: [g], links: [], dev: { addr: 'A' }, dataQuality: {}, wallets: {}, limits: [] };
  const f = writeFindings(c).find(x => x.id === 'pre_peak_exit');
  assert.equal(f.level, 'fact');
  assert.equal(f.group, 'G1');
  assert.match(f.text, /^All 3 wallets of group G1 had sold out before the peak \(at Dec 3 20:01:00 UTC\), for a net 72\.89 SOL on their trades of this token in the window\. Each made its last sell before the peak and held under 1% of its own biggest holding at the peak, counting its trades and the token transfers between the group's wallets; they received 75\.99 SOL from sells against 3\.10 SOL spent on buys\. Before the peak the 3 wallets of the group sold 25\.1% of the supply; the last sell of the wallets that sold out was at 19:56:41 UTC, 4 min before the peak\.$/);
  assert.doesNotMatch(f.text, /\b(?:rug|dump|insider)/i);
  assert.deepEqual(f.evidence.map(e => e.sig), ['SIG_A', 'SIG_B', 'SIG_C']);
  assert.equal(f.numbers.netSol, 72.89);
  assert.equal(f.numbers.secondsBeforePeak, 259);
  // under 10 SOL: no finding
  assert.equal(writeFindings({ ...c, groups: [{ ...g, prePeak: { ...pp, netSol: 9 } }] }).find(x => x.id === 'pre_peak_exit'), undefined);
});

// Section: clause b and clause c

test('clause b: a crash with no counted fall says no fall met the crash rules, in the label and the group finding', () => {
  const g = { id: 'G1', level: 'likely', devIn: true, members: ['DEV', 'A', 'B'], addresses: ['DEV', 'A', 'B'], head: 'DEV', headKind: 'link', why: ['x'], links: {}, sources: [], returned: [], crashSellers: 0, crashSharePct: 0, material: true, trading: { burstSells: [], peakEarlyPct: 0, solIn: 0, solOut: 0, netSol: 0 }, feeSol: 0, totalTakeSol: 0 };
  const market = { supply: 1e9, peak: { t: 1000 }, drawdownPct: 95, bursts: [{ start: 900, end: 900, afterPeak: false, sellers: [] }], cliffs: [{ t: 800, afterPeak: false, sellers: [] }] };
  const c = { token: { mint: 'M' }, window: { from: 0, to: 100000 }, market, groups: [g], links: [], dev: { addr: 'DEV' }, dataQuality: {}, wallets: {}, limits: [] };
  assert.equal(noCrashEvent(market), true);
  assert.equal(verdictFor(c).label, `Likely one operator: the dev and 2 other wallets; ${NO_CRASH_EVENT_CLAUSE}`);
  assert.match(writeFindings(c).find(f => f.id === 'operator_group').text, /The dev wallet is one of them\. No fall after the peak met the crash rules, so none of the 3 wallets of the group counts as a crash seller\. A wallet counts as a crash seller/);
  // a counted burst: the old clause
  const m2 = { ...market, bursts: [{ start: 1100, end: 1100, afterPeak: true, boughtBack: false, sellers: [] }] };
  assert.equal(verdictFor({ ...c, market: m2 }).label, 'Likely one operator: the dev and 2 other wallets; none of them sold in the crash');
});

test('clause c: a signal names the share of the burst SOL its groups sold instead of "too few"', () => {
  const sellers = Array.from({ length: 15 }, (_, i) => ({ w: 'W' + i, sol: i < 2 ? 14 : 7.67 / 13, usd: 10, tok: 1 }));
  const d = { start: 1100, end: 1100, afterPeak: true, boughtBack: false, sol: 35.67, sellers };
  const g = { id: 'G1', level: 'likely', members: ['W0', 'W1'], trading: { burstSells: [{ wallets: 2, sol: 28 }] } };
  const s = signalTie({ market: { peak: { t: 1000 }, bursts: [d] }, groups: [g], wallets: {} });
  assert.equal(s.label, 'group G1 (likely) holds 2 of its 15 sellers, with 28 of its 35.67 SOL, fewer than the 3 crash sellers the rule needs (78.5% of its SOL) (funding found for none of the 15)');
  assert.equal(s.groupSolPct, 78.5);
  assert.doesNotMatch(s.text, /too few/);
});

// Section: case fields

test('earlierCrash: a fall of 80% or more of the closes from a running high before the peak', () => {
  const series = [{ t: 0, mcap: 10 }, { t: 60, mcap: 100 }, { t: 120, mcap: 15 }, { t: 180, mcap: 50 }, { t: 240, mcap: 300 }, { t: 300, mcap: 10 }];
  assert.deepEqual(earlierCrashOf(series, 240), { fallPct: 85, highT: 60, highUsd: 100, lowT: 120, lowUsd: 15 });
  assert.equal(earlierCrashOf(series.map(b => (b.t === 120 ? { ...b, mcap: 25 } : b)), 240), null);
});

test('untracedBursts: counted crash bursts where untraced sellers made 25% or more of the SOL', () => {
  const L = { peak: { t: 1000 }, cliffs: [], bursts: [
    { start: 900, end: 900, afterPeak: false, sellers: [{ w: 'U', sol: 10 }] },
    { start: 1100, end: 1101, afterPeak: true, boughtBack: false, sellers: [{ w: 'T', sol: 6 }, { w: 'U1', sol: 3 }, { w: 'U2', sol: 1 }] },
    { start: 1500, end: 1500, afterPeak: true, boughtBack: false, sellers: [{ w: 'T', sol: 8 }, { w: 'U1', sol: 1 }] },
  ] };
  assert.deepEqual(untracedBurstsOf(L, w => w === 'T'), [{ id: 'dump_1', t: 1100, sol: 10, untracedSol: 4, pct: 40, topUntraced: { w: 'U1', sol: 3 } }]);
});

test('devTake: trading net plus claims plus fee share payouts, with its bound', () => {
  const base = { token: { isPump: true }, groups: [{ id: 'G1', level: 'proven', devIn: true, material: true, members: ['DEV'] }],
    dev: { addr: 'DEV', createT: 100, trades: { netSol: 5 }, feeClaims: [{ sol: 1, time: 200 }], feeClaimsComplete: true, feeShares: [], launches: [], launchesRead: { complete: true } } };
  assert.deepEqual(devTakeOf(base), { tradingNet: 5, claimsSol: 1, feeShareSol: 0, total: 6, bound: 'exact', inVerdictGroup: true });
  // another launch before the last claim: one claim can hold its fees too
  assert.equal(devTakeOf({ ...base, dev: { ...base.dev, launches: [{ mint: 'O', time: 150 }] } }).bound, 'up to');
  // a cut short read of the dev's window: more can exist
  const short = devTakeOf({ ...base, dev: { ...base.dev, feeClaimsComplete: false, launches: [{ mint: 'O', time: 150 }] } });
  assert.equal(short.bound, 'at least');
  assert.equal(short.mixed, true);
  // all of this token's fees named to another address at the create: the own claims are not this token's
  const shared = devTakeOf({ ...base, dev: { ...base.dev, feeShares: [{ addr: 'S', bps: 10000, time: 100, claims: [{ sol: 2 }], complete: true }] } });
  assert.deepEqual([shared.claimsSol, shared.feeShareSol, shared.total, shared.bound], [0, 2, 7, 'up to']);
  assert.equal(devTakeOf({ ...base, dev: null }), null);
  assert.equal(devTakeOf({ ...base, groups: [] }).inVerdictGroup, false);
});

test('feeRecipient: only for a separate recipient whose transactions were read', () => {
  const dev = { addr: 'DEV', feeRecipient: 'REC', feeRecipientSweep: { complete: true, feeClaims: [{ sol: 1.5, time: 300 }, { sol: 0.5, time: 400 }] } };
  assert.deepEqual(feeRecipientOf({ dev, groups: [] }), { addr: 'REC', sol: 2, claims: 2, firstT: 300, complete: true, tied: false });
  assert.equal(feeRecipientOf({ dev: { ...dev, feeRecipientSweep: null }, groups: [] }), null);
  assert.equal(feeRecipientOf({ dev: { ...dev, feeRecipient: 'DEV' }, groups: [] }), null);
});

// Section: the memo covers the new finding

test('memo: the template leads with the pre-peak exit and passes the fact check', () => {
  const pp = { members: 3, sellers: 3, soldOut: 3, solIn: 3.1, solOut: 75.99, netSol: 72.89, tokPct: 25.06, lastSellT: at(71801), lastSellSig: 'SIG_C',
    soldOutWallets: [{ w: 'A', t: at(71000), sig: 'SIG_A' }] };
  const g = { id: 'G1', level: 'proven', devIn: true, members: ['DEVDEVDEVDEVDEVDEVDEVDEVDEVDEVDEVDEV', 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB'], addresses: [], head: 'DEVDEVDEVDEVDEVDEVDEVDEVDEVDEVDEVDEV', headKind: 'link', why: ['1 pair of wallets signed the same transaction'], links: { cosign: 1 }, memberLinks: { cosign: 1 }, sources: [], returned: [], crashSellers: 0, crashSharePct: 0, material: true, prePeak: pp, trading: { burstSells: [{ wallets: 0, sol: 0 }], peakEarlyPct: 0, solIn: 3.1, solOut: 75.99, netSol: 72.89 }, feeSol: 0, totalTakeSol: 72.89 };
  const burstB = { start: at(72100), end: at(72100), afterPeak: true, boughtBack: false, sol: 30, tok: 1e7, mcapBefore: 50000, mcapAfter: 20000, afterSource: 'end', trades: 5, buyers: 0, sellers: [1, 2, 3, 4, 5].map(i => ({ w: 'S' + i, tok: 2e6, sol: 6, usd: 600, sigs: ['sig' + i] })) };
  const c = { token: { mint: 'MINTMINTMINTMINTMINTMINTMINTMINTpump', name: 'Test', symbol: 'TST', isPump: true }, window: { from: at(0), to: at(80000), hours: 22 },
    market: { launchT: at(60), supply: 1e9, earlyEnd: null, peak: { t: at(72060), mcap: 9e4 }, drawdownPct: 95, bursts: [burstB], cliffs: [] },
    groups: [g], links: [{ kind: 'cosign', level: 'proven', a: g.members[0], b: g.members[1], sig: 'C'.repeat(88), group: 'G1', note: 'They signed the same transaction.' }],
    dev: { addr: g.members[0], createSig: 'CREATE', createT: at(60), feeRecipient: g.members[0], feeClaims: [], feeClaimsComplete: true }, dataQuality: { traceFailures: {} }, wallets: {}, limits: ['Only 50 wallets were traced on chain.'], solUsdNow: 100 };
  c.findings = writeFindings(c);
  c.verdict = verdictFor(c);
  assert.match(c.verdict.label, /; the group's 3 wallets had all sold out before the peak, for a net 72\.89 SOL on their trades$/);
  const m = templateMemo(c);
  const pre = m.sentences.find(s => s.cites.includes('pre_peak_exit'));
  assert.ok(pre, m.text);
  // all of the group sold out and the group's own net follows in the memo: the lead says the net once
  if (m.sentences.some(s => s.cites.includes('group_pnl'))) assert.match(pre.text, /^All 3 wallets of group G1 had sold out before the peak(?: \(at Dec 3 20:01:00 UTC\))?\.$/);
  else assert.match(pre.text, /^All 3 wallets of group G1 had sold out before the peak(?: \(at Dec 3 20:01:00 UTC\))?, for a net 72\.89 SOL/);
  const check = checkMemo(m.sentences, factSheet(c));
  assert.ok(check.ok, check.problems.join('; '));
  assert.ok(m.sentences.length >= 4 && m.sentences.length <= 11, String(m.sentences.length));
  assert.ok(m.text.length <= 1800);
});

// Section: E1, bundles of trades of any pump.fun token

import { crossTokenBundles, pumpTrade, inflowsBySender, tokenOrigins, findBundles, sniperCheck, applySniperChecks, filterLinks } from '../src/engine/links.mjs';
import { busyActivity, busyLoose } from '../src/engine/analyze.mjs';
import { movesValue } from '../src/solana.mjs';
import { oversoldOf } from '../src/engine/investigate.mjs';
import { selectWallets } from '../src/engine/select.mjs';

const PUMP = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
const amt = n => ({ amount: String(n), decimals: 6 });
// a pump.fun trade of `mint` by `signer`: its balance goes from pre to post (raw units)
const pumpTx = (sig, signer, mint, pre, post, o = {}) => ({
  slot: 50, blockTime: 500,
  transaction: { signatures: [sig], message: { accountKeys: [{ pubkey: signer, signer: true }, { pubkey: PUMP, signer: false }, { pubkey: 'ACC_' + sig, signer: false }] } },
  meta: { err: null, fee: 5000, preBalances: [1e9, 0, 0], postBalances: [1e9 - 5000, 0, 0], logMessages: [`Program ${PUMP} invoke [1]`, ...(o.logs || [])],
    preTokenBalances: pre == null ? [] : [{ accountIndex: 2, owner: signer, mint, uiTokenAmount: amt(pre) }],
    postTokenBalances: [{ accountIndex: 2, owner: signer, mint, uiTokenAmount: amt(post) }] },
});
const tipTx = (sig, signer) => ({ slot: 50, blockTime: 500, transaction: { signatures: [sig], message: { accountKeys: [{ pubkey: signer, signer: true }, { pubkey: 'TIP', signer: false }] } }, meta: { err: null, fee: 5000, preBalances: [1e9, 0], postBalances: [1e9 - 105000, 100000], logMessages: [], preTokenBalances: [], postTokenBalances: [] } });
const jitoDeps = (bundleOf, bundles, txs) => ({
  bundleOfTx: async sig => ({ id: bundleOf[sig] || null }),
  bundleById: async id => bundles[id],
  fetchTx: async sig => txs[sig] || null,
});

test('E1: two traced wallets trading another pump.fun token in one bundle are tied (proven), with the other token named', async () => {
  const txs = { t1: pumpTx('t1', 'A', 'OTHER', 0, 500), t2: pumpTx('t2', 'B', 'OTHER', 0, 700), tip: tipTx('tip', 'A') };
  const deps = jitoDeps({ c1: 'BUN' }, { BUN: { id: 'BUN', slot: 50, t: 500, tippers: ['A'], txs: ['t1', 't2', 'tip'] } }, txs);
  const r = await crossTokenBundles({ cands: [{ sig: 'c1', t: 500 }], mint: 'M', isTraced: w => w === 'A' || w === 'B', deps });
  assert.equal(r.lookups, 1);
  assert.equal(r.bundles.length, 1);
  assert.equal(r.bundles[0].crossToken, true);
  assert.equal(r.bundles[0].otherMint, 'OTHER');
  assert.deepEqual(r.links.map(l => [l.kind, l.level, l.a, l.b, l.crossToken, l.otherMint]), [['bundle', 'proven', 'A', 'B', true, 'OTHER']]);
  assert.match(r.links[0].note, /holds the pump\.fun buy of token OTHER by A at position 1 and the pump\.fun buy of token OTHER by B at position 2/);
  assert.deepEqual(r.links[0].tipAnchor, { sig: 't1', slot: 50 });
  // a transaction already in a bundle found is not asked again
  const r2 = await crossTokenBundles({ cands: [{ sig: 'c1' }, { sig: 't2' }], mint: 'M', isTraced: () => true, deps, covered: new Set(['c1']) });
  assert.equal(r2.lookups, 1);
});

test('E1 hostile: a bundle with a sandwich links nobody, and a service bundle of one trade and a tip links nobody', async () => {
  // V buys, A buys, V sells: V sandwiched A
  const txs = { v1: pumpTx('v1', 'V', 'OTHER', 0, 900), a1: pumpTx('a1', 'A', 'OTHER', 0, 100), v2: pumpTx('v2', 'V', 'OTHER', 900, 0), b1: pumpTx('b1', 'B', 'OTHER', 0, 10), tip: tipTx('tip', 'SVC') };
  const deps = jitoDeps({ x: 'S1', y: 'S2' }, { S1: { id: 'S1', slot: 50, tippers: ['V'], txs: ['v1', 'a1', 'v2'] }, S2: { id: 'S2', slot: 51, tippers: ['SVC'], txs: ['b1', 'tip'] } }, txs);
  const r = await crossTokenBundles({ cands: [{ sig: 'x' }, { sig: 'y' }], mint: 'M', isTraced: () => true, deps });
  assert.equal(r.links.length, 0);
  assert.equal(r.bundles.find(b => b.id === 'S1').sandwich, true);
  // the service bundle has one trader: nothing to tie, and it is not kept
  assert.equal(r.bundles.some(b => b.id === 'S2'), false);
  // the cap counts questions
  const capped = await crossTokenBundles({ cands: [{ sig: 'x' }, { sig: 'y' }], mint: 'M', isTraced: () => true, deps, maxLookups: 1 });
  assert.equal(capped.capped, true);
});

test('E1: a bundle holding another token\'s create keeps createOf; pumpTrade reads creates, buys and sells', async () => {
  const create = pumpTx('cr', 'DEV2', 'NEWMINT', null, 1e6, { logs: ['Program log: Instruction: Create'] });
  create.transaction.message.accountKeys.push({ pubkey: 'NEWMINT', signer: true });
  assert.deepEqual(pumpTrade(create), { signer: 'DEV2', action: 'create', mint: 'NEWMINT' });
  assert.deepEqual(pumpTrade(pumpTx('s', 'A', 'X', 500, 100)), { signer: 'A', action: 'sell', mint: 'X' });
  assert.equal(pumpTrade(tipTx('t', 'A')), null);
  const txs = { cr: create, b: pumpTx('b', 'A', 'NEWMINT', 0, 5) };
  const deps = jitoDeps({ q: 'CB' }, { CB: { id: 'CB', slot: 7, tippers: [], txs: ['cr', 'b'] } }, txs);
  const r = await crossTokenBundles({ cands: [{ sig: 'q' }], mint: 'M', isTraced: w => w === 'A', isTrader: w => w === 'DEV2', deps });
  assert.equal(r.bundles[0].createOf, 'NEWMINT');
  assert.equal(r.links[0].createOf, 'NEWMINT');
  assert.match(r.links[0].note, /The bundle holds the create transaction of token NEWMINT\./);
});

// Section: E3, where an overselling seller's tokens came from

const xferTx = (sig, from, to, tok, slot, signers = [from]) => ({
  slot, blockTime: slot,
  transaction: { signatures: [sig], message: { accountKeys: [...signers.map(s => ({ pubkey: s, signer: true })), { pubkey: 'AF_' + sig, signer: false }, { pubkey: 'AT_' + sig, signer: false }], instructions: [] } },
  meta: { err: null, fee: 5000, preBalances: [1e9, 0, 0], postBalances: [1e9 - 5000, 0, 0], logMessages: ['Program TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA invoke [1]'], innerInstructions: [],
    preTokenBalances: [{ accountIndex: signers.length, owner: from, mint: 'M', uiTokenAmount: amt(tok * 1e6) }],
    postTokenBalances: [{ accountIndex: signers.length, owner: from, mint: 'M', uiTokenAmount: amt(0) }, { accountIndex: signers.length + 1, owner: to, mint: 'M', uiTokenAmount: amt(tok * 1e6) }] },
});

test('E3: inflows summed per sender with no floor, followed one hop back through a sender that never traded', async () => {
  const rows = [sell('SEL', 3000, 2e7, 10)];
  const hist = {
    ACC_SEL: [xferTx('h1', 'QUIET', 'SEL', 1.5e7, 2000), xferTx('h2', 'TINY', 'SEL', 1, 2100)],
    ACC_QUIET: [xferTx('h3', 'G2', 'QUIET', 1.5e7, 1500)],
  };
  const deps = {
    tokenAccountOf: async (w) => 'ACC_' + w,
    accountHistory: async (acct, { limit }) => ({ txs: (hist[acct] || []).slice(0, limit), exhausted: true }),
  };
  const r = await tokenOrigins({ sellers: [{ w: 'SEL', excess: 2e7 }], rows, mint: 'M', isTrader: a => a === 'G2' || a === 'SEL', deps });
  const o = r.origins[0];
  assert.deepEqual(o.hops.map(h => [h.from, h.to, h.tok, h.hop, h.signed]), [['QUIET', 'SEL', 1.5e7, 1, true], ['TINY', 'SEL', 1, 1, true], ['G2', 'QUIET', 1.5e7, 2, true]]);
  assert.ok(o.reads <= 30);
  // a transfer the sender did not sign is not signed
  const m = inflowsBySender([{ sig: 'z', slot: 1, signers: ['OTHER'], tok: { S: -5, R: 5 }, walletsOnly: true, lost: false, swapLike: false, programs: [] }], 'R');
  assert.equal(m.get('S').signed, false);
  // oversold: the seller past 0.5% of the supply, its tokens traced to a group's wallet
  const L = { supply: 1e9, earlyEnd: 100, peak: { t: 1000 }, cliffs: [], rows, wallets: new Map([['SEL', { tokIn: 0, tokOut: 2e7 }], ['G2', { tokIn: 5e7, tokOut: 0, firstBuy: { t: 50 } }]]),
    bursts: [{ start: 3000, end: 3000, afterPeak: true, boughtBack: false, sellers: [{ w: 'SEL', sol: 10, usd: 1000, tok: 2e7 }] }] };
  const groups = [{ id: 'G2', level: 'proven', members: ['G2', 'X'], addresses: ['G2', 'X', 'QUIET'] }];
  const senders = [{ from: 'QUIET', tok: 1.5e7, sig: 'h1' }, { from: 'TINY', tok: 1, sig: 'h2' }];
  assert.deepEqual(oversoldOf({ L, groups, origins: r.origins }), [{ addr: 'SEL', pctSupply: 2, sold: 2e7, bought: 0, reads: 3, complete: true, source: { kind: 'group', from: 'QUIET', sig: 'h1', group: 'G2', senders } }]);
  // no group: the launch buyer one hop further back is reported; with no sender known, unknown
  assert.deepEqual(oversoldOf({ L, groups: [], origins: r.origins })[0].source, { kind: 'launch_buyer', from: 'G2', sig: 'h3', senders });
  assert.deepEqual(oversoldOf({ L, groups: [], origins: [] })[0].source, { kind: 'unknown', from: null, sig: null });
  // a relayer or a wallet labelled a bot or service sells for others: not listed
  assert.deepEqual(oversoldOf({ L, groups, origins: r.origins, isRelayer: w => w === 'SEL' }), []);
  assert.deepEqual(oversoldOf({ L, groups, origins: r.origins, notTrader: w => w === 'SEL' }), []);
  assert.deepEqual(oversoldOf({ L, groups: [], origins: [{ w: 'SEL', hops: [{ from: 'G2', to: 'SEL', tok: 2e7, sig: 'h9', hop: 1 }] }] })[0].source, { kind: 'launch_buyer', from: 'G2', sig: 'h9', senders: [{ from: 'G2', tok: 2e7, sig: 'h9' }] });
  // under 0.5% of the supply: not listed
  L.wallets.set('SEL', { tokIn: 0, tokOut: 4e6 });
  assert.deepEqual(oversoldOf({ L, groups, origins: r.origins }), []);
});

// Section: E4, wider caps

test('E4: the Jito cap rises from 40 to 80 when 40 is used up', async () => {
  const creation = { sig: 'CREATE', slot: 10, t: 100, creator: 'DEV' };
  const rows = Array.from({ length: 100 }, (_, i) => ({ sig: 'r' + String(i).padStart(3, '0'), slot: 10, t: 100, w: 'W' + i, side: 'buy', tok: 1, sol: 1 }));
  let asked = 0;
  const deps = { bundleOfTx: async () => { asked++; return { id: null }; }, bundleById: async () => null, fetchTx: async () => null, blockSignatures: async () => null };
  const r = await findBundles({ creation, rows, traced: new Set(), deps, raiseTo: 80 });
  assert.equal(r.lookups, 80);
  assert.equal(r.raised, true);
  assert.match(r.notes.join(' '), /Only the first 80 transactions were checked/);
  asked = 0;
  const r2 = await findBundles({ creation, rows: rows.slice(0, 20), traced: new Set(), deps, raiseTo: 80 });
  assert.equal(r2.raised, undefined);
  assert.equal(r2.lookups, 21);
});

test('E4: every seller of the crash seller amount in the counted crash bursts is traced, up to 150', () => {
  const sellers = Array.from({ length: 160 }, (_, i) => ({ w: 'S' + i, sol: i < 155 ? 0.2 : 0.05, usd: i < 155 ? 20 : 5, tok: 1 }));
  const wallets = new Map(sellers.map(s => [s.w, { addr: s.w, n: 1, tokIn: 0, solIn: 0, netSol: 0, first: { t: 10 }, firstBuy: null }]));
  const L = { wallets, peak: { t: 1000 }, bursts: [{ start: 1100, end: 1101, boughtBack: false, sellers }, { start: 500, end: 500, boughtBack: false, sellers: [{ w: 'PRE', sol: 1, usd: 100 }] }], cliffs: [], rows: [] };
  wallets.set('PRE', { addr: 'PRE', n: 1, tokIn: 0, solIn: 0, netSol: 0, first: { t: 10 } });
  const sel = selectWallets({ token: {}, launchT: null, L, rnd: () => 0.5 });
  const dumpers = [...sel.roles].filter(([, r]) => r.has('dumper')).map(([w]) => w);
  assert.equal(dumpers.length, 150);
  assert.ok(!dumpers.includes('PRE'));
});

test('E4: the wallets that rank as dump or cliff sellers only after trades moved are listed for tracing, biggest crash selling first', () => {
  // OWN took a relayed sell and now ranks as a dump seller; TOP now ranks as a top earner only; SMP was
  // sampled and now sells in a fall; DEV and RL (a relayer) are never traced this way; KEPT is traced
  const roles = new Map([['DEV', new Set(['dev'])], ['SMP', new Set(['volume_sample'])], ['KEPT', new Set(['dumper'])], ['RL', new Set(['dumper'])]]);
  const fresh = new Map([['OWN', new Set(['dumper'])], ['TOP', new Set(['top_profit'])], ['SMP', new Set(['cliff_seller'])], ['KEPT', new Set(['dumper'])], ['RL', new Set(['dumper'])], ['DEV', new Set(['dev', 'dumper'])]]);
  const r = reselectRoles(roles, fresh, new Set(['RL']));
  assert.equal(r.untracedRanked, 3);
  assert.deepEqual(r.untraced, [{ w: 'OWN', roles: ['dumper'] }, { w: 'TOP', roles: ['top_profit'] }, { w: 'SMP', roles: ['cliff_seller'] }]);
  const sol = new Map([['OWN', 0.4], ['SMP', 2.5]]);
  assert.deepEqual(lateTraceCandidates(r.untraced, { crashSol: w => sol.get(w) || 0 }).map(x => x.w), ['SMP', 'OWN']);
  assert.equal(MAX_LATE_TRACES, 30);
});

// Section: E6, sniper and busy hardening

const buyTx6 = (w, mint, slot, sig, o = {}) => ({
  slot, blockTime: slot, transaction: { signatures: [sig], message: { accountKeys: [{ pubkey: w, signer: true }, { pubkey: o.with || 'POOL', signer: false }] } },
  meta: { preBalances: [1e9, 0], postBalances: o.with ? [1e9 - 1e8, 1e8] : [1e9, 0], preTokenBalances: [], postTokenBalances: [{ accountIndex: 1, owner: w, mint, uiTokenAmount: amt(1000) }] },
});

test('E6: a launch counts toward the sniper rule only when its creator has no SOL tie and the token had other buyers', async () => {
  const txs = [buyTx6('SN', 'T1', 900, 'b1'), buyTx6('SN', 'T2', 950, 'b2'), buyTx6('SN', 'T3', 1100, 'b3'),
    // SN paid C3, the creator of T3
    { ...buyTx6('SN', 'XX', 1150, 'pay', { with: 'C3' }), meta: { preBalances: [1e9, 0], postBalances: [9e8, 1e8], preTokenBalances: [], postTokenBalances: [] } }];
  const creations = { T1: { slot: 890, creator: 'C1', sig: 'c1' }, T2: { slot: 950, creator: 'C2', sig: 'c2' }, T3: { slot: 1060, creator: 'C3', sig: 'c3' } };
  const history = async (addr, { dir }) => (creations[addr] ? { txs: addr === 'T2' ? [] : [buyTx6('OTHER', addr, creations[addr].slot + 1, 'o' + addr)] }
    : { txs: dir === 'before' ? txs.filter(t => t.slot < 1000) : txs.filter(t => t.slot > 1000) });
  const r = await sniperCheck('SN', { sig: 'x', slot: 1000, creator: 'DEV', mint: 'M', deps: { history, findCreation: async m => creations[m] || null } });
  // T2 had no other buyer and C3 is tied to SN by a payment: one launch left, no sniper; by the old rule it was one
  assert.equal(r.sniper, false);
  assert.equal(r.sniperLoose, true);
  assert.deepEqual(r.launches.map(l => [l.mint, l.tied, l.otherBuyers]), [['T2', false, 0], ['T1', false, 1], ['T3', true, null]]);
  // a launch by the dev's funder is no launch of another creator
  const r2 = await sniperCheck('SN', { sig: 'x', slot: 1000, creator: 'DEV', mint: 'M', deps: { history, findCreation: async m => creations[m] || null }, tiedTo: new Set(['C1']) });
  assert.equal(r2.launches.find(l => l.mint === 'T1').tied, true);
  // its create bundle link is kept, as likely only
  const links = [{ kind: 'bundle', level: 'proven', a: 'DEV', b: 'SN', sig: 's', slot: 5, bundle: 'B', createBundle: true, note: 'Jito bundle B.' }];
  const out = applySniperChecks(links, new Map([['SN', r]]));
  assert.equal(out.links[0].level, 'likely');
  assert.equal(out.hardened, 1);
  assert.match(out.links[0].note, /is not counted as a launch sniper; this placement is likely only\./);
});

test('E6: only transactions that moved value beyond the fee make an address busy; a link kept by that is likely', () => {
  assert.equal(movesValue({ meta: { fee: 5000, preBalances: [1e9, 5], postBalances: [1e9 - 5000, 5], preTokenBalances: [], postTokenBalances: [] } }), false);
  assert.equal(movesValue({ meta: { fee: 5000, preBalances: [1e9, 5], postBalances: [1e9 - 6000, 1005], preTokenBalances: [], postTokenBalances: [] } }), true);
  const spam = { n: 5000, spanSec: 3600, ownShare: 1, valueShare: 0.01 };
  assert.equal(busyLoose(spam), true);
  assert.equal(busyActivity(spam), false);
  assert.equal(busyActivity({ ...spam, valueShare: 0.9 }), true);
  assert.equal(busyActivity({ n: 5000, spanSec: 3600, ownShare: 1 }), true);
  const quiet = { n: 10, spanSec: 86400 };
  const acts = { A: spam, B: quiet };
  const r = filterLinks([{ kind: 'cosign', level: 'proven', a: 'A', b: 'B', sig: 's', note: 'They signed together.' }], { actOf: a => acts[a], busy: busyActivity, busyLoose });
  assert.equal(r.links[0].level, 'likely');
  assert.equal(r.hardened, 1);
  assert.match(r.links[0].note, /A made 5,000 transactions in 60 min, but most of its own moved no value beyond the fee, so it is not counted as very busy; this link is likely only\./);
});
