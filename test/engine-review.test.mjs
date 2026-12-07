// Regression tests for the engine review of the integrated build: each test is a shape a reviewer
// showed to give a wrong or unfair result, with what the engine must say now.
import test from 'node:test';
import assert from 'node:assert/strict';
import { funnelsOf, crashSellersOf, crashMaxFallOf, crashTally, crashShareOf, prePeakOf, prePeakClause, verdictFor, writeFindings, earlierCrashOf, busyActivity, busyLoose, feeRecipientOf, holderRewardsOf } from '../src/engine/analyze.mjs';
import { markCrashCliffs, minuteCliffs } from '../src/engine/ledger.mjs';
import { tokenTransfers, transferLink, crossTokenBundles, filterLinks, applySniperChecks, tokenOrigins, sniperCheck } from '../src/engine/links.mjs';
import { oversoldOf } from '../src/engine/investigate.mjs';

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
// the net sellers of a span, as the ledger lists them (a wallet that bought back 98% of what it sold is none)
const burstOf = (rows, start, end) => {
  const per = new Map();
  for (const r of rows.filter(x => x.t >= start && x.t <= end)) {
    const s = per.get(r.w) || per.set(r.w, { w: r.w, tok: 0, sol: 0, usd: 0, sigs: [], bt: 0 }).get(r.w);
    if (r.side === 'sell') { s.tok += r.tok; s.sol += r.sol; s.usd += r.usd; s.sigs.push(r.sig); } else s.bt += r.tok;
  }
  const sellers = [...per.values()].filter(s => s.tok > 0 && s.bt < 0.98 * s.tok).map(({ bt, ...s }) => s).sort((a, b) => b.sol - a.sol);
  return { start, end, afterPeak: true, boughtBack: false, sellers, sol: sellers.reduce((a, s) => a + s.sol, 0) };
};
const rec = (sig, slot, from, to, tok) => ({ sig, slot, t: slot, tok: { [from]: -tok, [to]: tok }, signers: [from], walletsOnly: true, lost: false, swapLike: false, programs: [] });
const quiet = { n: 10, spanSec: 86400 };

// Section: B3, token funnels followed in time order

test('B3: a transfer after the crash sale takes no share of it, and each transfer counts at its own time', () => {
  // A sent B 1,000,000 tokens before the crash and 100,000,000 after it; B bought 50,000,000 itself and
  // sold 51,000,000 in the crash for 2 SOL: A's share is 1/51 of it, 0.04 SOL, under the crash seller amount
  const tts = tokenTransfers([rec('x1', 100, 'A', 'B', 1e6), rec('x2', 10000, 'A', 'B', 1e8)], { isSender: () => true, supply: 1e9 });
  const link = { ...transferLink(tts[0], 1e9), level: 'proven' };
  assert.equal(link.tok, 1.01e8);
  assert.deepEqual(link.transfers.map(x => [x.tok, x.t]), [[1e6, 100], [1e8, 10000]]);
  const rows = [buy('B', 50, 5e7, 1), sell('B', 5000, 5.1e7, 2), ...['X1', 'X2', 'X3', 'X4'].map(w => sell(w, 5000, 1e6, 1))];
  const L = { peak: { t: 1000 }, supply: 1e9, rows, bursts: [burstOf(rows, 5000, 5000)], cliffs: [] };
  const members = new Set(['A', 'B']);
  assert.deepEqual(funnelsOf(L, members, crashSellersOf(L, members), [link]), []);
});

test('B3: in a chain A to B to C, both A and B count when C sells the tokens in the crash', () => {
  const rows = [sell('C', 5000, 1e7, 5), ...['X1', 'X2', 'X3', 'X4'].map(w => sell(w, 5000, 1e6, 1))];
  const L = { peak: { t: 1000 }, supply: 1e9, rows, bursts: [burstOf(rows, 5000, 5000)], cliffs: [] };
  const links = [{ kind: 'token_transfer', level: 'proven', a: 'A', b: 'B', tok: 1e7, t: 100, sig: 'T1' }, { kind: 'token_transfer', level: 'proven', a: 'B', b: 'C', tok: 1e7, t: 200, sig: 'T2' }];
  const members = new Set(['A', 'B', 'C']);
  const fun = funnelsOf(L, members, crashSellersOf(L, members), links);
  assert.deepEqual(fun.map(f => [f.from, f.to, f.sol, f.sig]), [['A', 'C', 5, 'T1'], ['B', 'C', 5, 'T2']]);
});

test('B3: what a receiver traded before the peak does not dilute the tokens it got and sold in the crash', () => {
  const rows = [buy('B', 50, 1e8, 1), sell('B', 500, 1e8, 2), sell('B', 5000, 1e7, 0.5, { usd: 15 }), ...['X1', 'X2', 'X3', 'X4'].map(w => sell(w, 5000, 1e6, 1))];
  const L = { peak: { t: 1000 }, supply: 1e9, rows, bursts: [burstOf(rows, 5000, 5000)], cliffs: [] };
  const links = [{ kind: 'token_transfer', level: 'proven', a: 'A', b: 'B', tok: 1e7, t: 600, sig: 'T1' }];
  const members = new Set(['A', 'B']);
  const fun = funnelsOf(L, members, crashSellersOf(L, members), links);
  assert.deepEqual(fun.map(f => [f.from, f.to, f.sol, f.tokens]), [['A', 'B', 0.5, 1e7]]);
});

// Section: the crash SOL agrees with the crash sellers

test('crash SOL: a burst inside a counted cliff minute whose sellers bought back later in the minute still counts their sells', () => {
  const G = ['W1', 'W2', 'W3', 'W4'];
  const rows = [
    ...G.map(w => buy(w, 50, 1e6, 0.5)),
    ...['X1', 'X2', 'X3', 'X4', 'X5'].map(w => sell(w, 1116, 2e6, 10)),
    ...G.map(w => sell(w, 1116, 1e6, 3)),
    ...G.map(w => buy(w, 1130, 1e6, 3)),
  ];
  const cliff = { ...burstOf(rows.filter(r => r.t >= 1100 && r.t <= 1159), 1100, 1159), t: 1100, crashEvent: true };
  const L = { peak: { t: 1000 }, supply: 1e9, rows, bursts: [burstOf(rows, 1116, 1116)], cliffs: [cliff] };
  const set = new Set(G);
  const T = crashTally(L);
  assert.equal(crashSellersOf(L, set).size, 4);
  assert.ok(crashMaxFallOf(L, set).pct > 19);
  assert.equal(G.reduce((a, w) => a + (T.sellers.get(w)?.sol || 0), 0), 12);
  // every sell row once: the 5 outside sellers' 50 SOL and the group's 12
  assert.equal(T.sol, 62);
});

test('crash SOL: a net seller of one counted minute keeps its SOL when it bought back in the touching minute', () => {
  const rows = [buy('W', 50, 1e6, 0.5), sell('W', 1120, 1e6, 3), buy('W', 1170, 1e6, 2), ...['X1', 'X2', 'X3'].map(w => sell(w, 1130, 1e6, 5)), ...['Y1', 'Y2'].map(w => sell(w, 1180, 1e6, 4))];
  const c1 = { ...burstOf(rows.filter(r => r.t >= 1100 && r.t <= 1159), 1100, 1159), t: 1100, crashEvent: true };
  const c2 = { ...burstOf(rows.filter(r => r.t >= 1160 && r.t <= 1219), 1160, 1219), t: 1160, crashEvent: true };
  const L = { peak: { t: 1000 }, supply: 1e9, rows, bursts: [], cliffs: [c1, c2] };
  assert.equal(crashSellersOf(L, new Set(['W'])).size, 1);
  assert.equal(crashTally(L).sellers.get('W').sol, 3);
});

// Section: B1, wallets that sold out before the peak

test('B1: a wallet fed by a transfer from outside that sold half and held the rest is not sold out', () => {
  const rows = [sell('T', 500, 5e6, 6), buy('D', 100, 1e7, 1), sell('D', 600, 1e7, 8)];
  const L = { peak: { t: 1000 }, rows, supply: 1e9, wallets: stats(rows) };
  const p = prePeakOf(L, ['D', 'T']);
  assert.deepEqual(p.soldOutWallets.map(x => [x.w, x.by]), [['D', 'own']]);
});

test('B1: the group rule never marks a holder sold out when another member sold tokens from outside the group', () => {
  const rows = [buy('H', 100, 1e7, 1), sell('H', 500, 1e6, 2), sell('O', 600, 9e6, 15)];
  const L = { peak: { t: 1000 }, rows, supply: 1e9, wallets: stats(rows) };
  const p = prePeakOf(L, ['H', 'O']);
  assert.equal(p.soldOut, 0);
  assert.equal(prePeakClause({ prePeak: p }), null);
});

test('B1: tokens a member got by transfer from a member that is not sold out are counted in its balance, and their cost is said', () => {
  const rows = [buy('S', 100, 9e7, 3.42), sell('T1', 500, 2.4e7, 6.7), sell('T2', 520, 3.3e7, 10.6), sell('S', 2000, 3.3e7, 10)];
  const L = { peak: { t: 1000 }, rows, supply: 1e9, wallets: stats(rows) };
  const links = [{ kind: 'token_transfer', level: 'proven', a: 'S', b: 'T1', tok: 2.4e7, t: 200, sig: 'X1' }, { kind: 'token_transfer', level: 'proven', a: 'S', b: 'T2', tok: 3.3e7, t: 210, sig: 'X2' }];
  const p = prePeakOf(L, ['S', 'T1', 'T2'], { links });
  assert.deepEqual(p.soldOutWallets.map(x => [x.w, x.by]), [['T1', 'own'], ['T2', 'own']]);
  assert.equal(p.netSol, 17.3);
  assert.equal(p.transferIn, 5.7e7);
  assert.equal(Math.round(p.transferCostSol * 100) / 100, 2.17);
});

test('B1: a member whose tokens were sold in the crash is no pre-peak exit, so the label never says both of one wallet', () => {
  const rows = [buy('DEV', 100, 1e7, 1), sell('DEV', 900, 1e7, 30), sell('B', 1100, 5e6, 3), ...['X1', 'X2', 'X3', 'X4'].map(w => sell(w, 1100, 1e6, 1))];
  const L = { peak: { t: 1000 }, rows, supply: 1e9, wallets: stats(rows), bursts: [burstOf(rows, 1100, 1100)], cliffs: [] };
  const set = new Set(['DEV', 'B']);
  const crash = crashSellersOf(L, set);
  const fun = funnelsOf(L, set, crash, [{ kind: 'token_transfer', level: 'proven', a: 'DEV', b: 'B', tok: 5e6, t: 950, sig: 'T' }]);
  assert.deepEqual(fun.map(f => f.from), ['DEV']);
  for (const f of fun) crash.add(f.from);
  const pp = prePeakOf(L, ['DEV', 'B'], { funnelFrom: fun.map(f => f.from) });
  assert.equal(pp.soldOut, 0);
  const g = { id: 'G1', level: 'proven', devIn: true, members: ['DEV', 'B'], material: true, crashSellers: crash.size, crashSharePct: crashShareOf(L, set), prePeak: pp };
  const c = { market: { drawdownPct: 95, peak: { t: 1000 }, bursts: L.bursts, cliffs: [] }, groups: [g] };
  assert.equal(verdictFor(c).label, 'Coordinated rug: the dev and 1 other wallet are one operator, and both of them sold in the crash');
});

// a case with one proven dev group whose prePeak is given, for the finding's text
const at = s => 1764720000 + s;
const caseWith = (pp, members = ['DEVDEVDEVDEVDEVDEVDEVDEVDEVDEVDEVDEV', 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB']) => {
  const g = { id: 'G1', level: 'proven', devIn: true, members, addresses: [], head: members[0], headKind: 'link', why: ['x'], links: { cosign: 1 }, memberLinks: { cosign: 1 }, sources: [], returned: [], crashSellers: 0, crashSharePct: 0, material: true, prePeak: pp, trading: { burstSells: [{ wallets: 0, sol: 0 }], peakEarlyPct: 0, solIn: 1, solOut: 2, netSol: 1 }, feeSol: 0, totalTakeSol: 1 };
  const burst = { start: at(72100), end: at(72100), afterPeak: true, boughtBack: false, sol: 30, tok: 1e7, sellers: [1, 2, 3, 4, 5].map(i => ({ w: 'S' + i, tok: 2e6, sol: 6, usd: 600, sigs: ['sig' + i] })) };
  return { token: { mint: 'M', isPump: true }, window: { from: at(0), to: at(80000) }, market: { launchT: at(60), supply: 1e9, peak: { t: at(72060), mcap: 9e4 }, drawdownPct: 95, bursts: [burst], cliffs: [] }, groups: [g], links: [], dev: { addr: members[0], feeClaims: [] }, dataQuality: {}, wallets: {}, limits: [] };
};

test('B1: a gross share past 100% is worded as tokens equal to that share, and a partial exit gives the group\'s whole net', () => {
  const pp = { members: 3, sellers: 3, soldOut: 2, solIn: 1, solOut: 31, netSol: 30, restNetSol: -4, tokPct: 150, lastSellT: at(71801), lastSellSig: 'SIG_C', soldOutWallets: [{ w: 'A', t: at(71000), sig: 'SIG_A', by: 'own' }, { w: 'B', t: at(71801), sig: 'SIG_C', by: 'own' }] };
  const f = writeFindings(caseWith(pp)).find(x => x.id === 'pre_peak_exit');
  assert.match(f.text, /sold tokens equal to 150% of the supply in all, counting tokens bought back and sold again/);
  assert.match(f.text, /The other wallet of the group netted -4\.00 SOL on its trades, so the group's net on its trades is 26\.00 SOL\./);
  assert.equal(f.numbers.groupNetSol, 26);
});

// Section: B2, the cliff floor

test('B2: a huge minute that was bought back does not push a real crash minute out of the crash', () => {
  const cliffs = [{ t: 1100, afterPeak: true, sol: 500, boughtBack: true, sellers: [] }, { t: 1300, afterPeak: true, sol: 90, sellers: [] }];
  markCrashCliffs([], cliffs, 1000);
  assert.deepEqual(cliffs.map(c => c.crashEvent), [true, true]);
  // minuteCliffs marks a fall bought back 5 to 10 minutes later
  const series = [{ t: 0, mcap: 100 }, { t: 60, mcap: 40 }, { t: 120, mcap: 45 }, { t: 360, mcap: 110 }, { t: 420, mcap: 105 }];
  const [cl] = minuteCliffs(series, []);
  assert.equal(cl.t, 60);
  assert.equal(cl.boughtBack, true);
  const [cl2] = minuteCliffs([{ t: 0, mcap: 100 }, { t: 60, mcap: 40 }, { t: 360, mcap: 50 }], []);
  assert.equal(cl2.boughtBack, false);
});

// Section: E1, bundles of other tokens

const PUMP = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
const amt = n => ({ amount: String(n), decimals: 6 });
const pumpTx = (sig, signer, mint, pre, post, o = {}) => ({
  slot: 50, blockTime: 500,
  transaction: { signatures: [sig], message: { accountKeys: [{ pubkey: signer, signer: true }, { pubkey: PUMP, signer: false }, { pubkey: 'ACC_' + sig, signer: false }, ...(o.extraKeys || [])], instructions: o.instructions || [] } },
  meta: { err: null, fee: 5000, preBalances: [1e9, 0, 0], postBalances: [1e9 - 5000, 0, 0], logMessages: [`Program ${PUMP} invoke [1]`, ...(o.logs || [])], innerInstructions: [],
    preTokenBalances: pre == null ? [] : [{ accountIndex: 2, owner: signer, mint, uiTokenAmount: amt(pre) }],
    postTokenBalances: [{ accountIndex: 2, owner: signer, mint, uiTokenAmount: amt(post) }] },
});
const jitoDeps = (bundleOf, bundles, txs, asked = []) => ({
  bundleOfTx: async sig => { asked.push(sig); return { id: bundleOf[sig] || null }; },
  bundleById: async id => bundles[id],
  fetchTx: async sig => txs[sig] || null,
});
const fl = links => filterLinks(links, { actOf: () => quiet, busy: busyActivity, busyLoose }).links;

test('E1: a sandwich run from two wallets ties the victim to neither as proven', async () => {
  const txs = { f: pumpTx('f', 'F', 'M', 0, 900), v: pumpTx('v', 'V', 'M', 0, 100), k: pumpTx('k', 'K', 'M', 900, 0) };
  const deps = jitoDeps({ c: 'SW' }, { SW: { id: 'SW', slot: 50, tippers: ['F'], txs: ['f', 'v', 'k'] } }, txs);
  const r = await crossTokenBundles({ cands: [{ sig: 'c' }], mint: 'M', isTraced: w => w === 'V', isTrader: w => w === 'F' || w === 'K', deps });
  const out = fl(r.links);
  assert.ok(out.every(l => l.level === 'likely' && l.sameMoment === true));
  assert.match(out[0].note, /one wallet bought a token and another wallet sold it/);
});

test('E1: a back-run bundle (the victim sells, a searcher buys and tips) is likely only, unless SOL moved between them in it', async () => {
  const txs = { v: pumpTx('v', 'V', 'M', 500, 0), s: pumpTx('s', 'S', 'M', 0, 500) };
  const deps = jitoDeps({ c: 'BR' }, { BR: { id: 'BR', slot: 50, tippers: ['S'], txs: ['v', 's'] } }, txs);
  const r = await crossTokenBundles({ cands: [{ sig: 'c' }], mint: 'M', isTraced: w => w === 'V', isTrader: w => w === 'S', deps });
  assert.equal(fl(r.links)[0].level, 'likely');
  // the victim paid the searcher inside the bundle: money ties them
  const pay = { program: 'system', parsed: { type: 'transfer', info: { source: 'V', destination: 'S', lamports: 1e8 } } };
  const txs2 = { v: pumpTx('v', 'V', 'M', 500, 0, { instructions: [pay] }), s: pumpTx('s', 'S', 'M', 0, 500) };
  const r2 = await crossTokenBundles({ cands: [{ sig: 'c' }], mint: 'M', isTraced: w => w === 'V', isTrader: w => w === 'S', deps: jitoDeps({ c: 'BR' }, { BR: { id: 'BR', slot: 50, tippers: ['S'], txs: ['v', 's'] } }, txs2) });
  assert.equal(r2.links[0].level, 'proven');
});

test('E1: another token\'s create bundle tipped by a wallet that is not its creator is likely only', async () => {
  const create = pumpTx('cr', 'C', 'Y', null, 1e6, { logs: ['Program log: Instruction: Create'], extraKeys: [{ pubkey: 'Y', signer: true }] });
  const txs = { cr: create, w: pumpTx('w', 'W', 'Y', 0, 5e5) };
  const deps = jitoDeps({ q: 'CB' }, { CB: { id: 'CB', slot: 7, tippers: ['W'], txs: ['cr', 'w'] } }, txs);
  const r = await crossTokenBundles({ cands: [{ sig: 'q' }], mint: 'M', isTraced: w => w === 'W', isTrader: w => w === 'C', deps });
  const out = fl(r.links);
  assert.deepEqual(out.map(l => [l.level, l.createOf, l.sameMoment]), [['likely', 'Y', true]]);
  assert.match(out[0].note, /not by C that created token Y/);
});

test('E1: the lookups are shared in turn between cosign transactions, crash sells and other slot sells', async () => {
  const asked = [];
  const deps = jitoDeps({}, {}, {}, asked);
  const cands = [...Array.from({ length: 30 }, (_, i) => ({ sig: 'cos' + i, kind: 'cosign' })), ...Array.from({ length: 10 }, (_, i) => ({ sig: 'slotsell' + i, kind: 'slot_sell' })), ...Array.from({ length: 4 }, (_, i) => ({ sig: 'crash' + i, kind: 'crash_sell' }))];
  const r = await crossTokenBundles({ cands, mint: 'M', isTraced: () => true, deps });
  assert.equal(asked.filter(s => s.startsWith('slotsell')).length, 10);
  assert.equal(asked.filter(s => s.startsWith('crash')).length, 4);
  assert.deepEqual(asked.slice(0, 6), ['cos0', 'slotsell0', 'crash0', 'cos1', 'slotsell1', 'crash1']);
  assert.equal(r.capped, true);
  assert.deepEqual(r.asked, { cosign: 16, slot_sell: 10, crash_sell: 4 });
});

// Section: E3, where an overseller's tokens came from

test('E3: when the first read stops after the first sell, the read goes on from the first sell and finds the transfer', async () => {
  const rows = Array.from({ length: 25 }, (_, i) => sell('SEL', 2000 + i, 1e6, 0.5));
  const xfer = {
    slot: 1500, blockTime: 1500,
    transaction: { signatures: ['xfer'], message: { accountKeys: [{ pubkey: 'G', signer: true }, { pubkey: 'AF', signer: false }, { pubkey: 'AT', signer: false }], instructions: [] } },
    meta: { err: null, fee: 5000, preBalances: [1e9, 0, 0], postBalances: [1e9 - 5000, 0, 0], logMessages: ['Program TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA invoke [1]'], innerInstructions: [],
      preTokenBalances: [{ accountIndex: 1, owner: 'G', mint: 'M', uiTokenAmount: amt(2.5e13) }],
      postTokenBalances: [{ accountIndex: 1, owner: 'G', mint: 'M', uiTokenAmount: amt(0) }, { accountIndex: 2, owner: 'SEL', mint: 'M', uiTokenAmount: amt(2.5e13) }] } };
  // newest first: the 25 sells, then the transfer; a read gives the transactions before its anchor
  const hist = [...rows.slice().reverse().map(r => ({ ...pumpTx(r.sig, 'SEL', 'M', 2e13, 2e13 - 1e12), slot: r.slot, blockTime: r.t })), xfer];
  const deps = { tokenAccountOf: async () => 'ACC', accountHistory: async (acct, { sig, limit }) => { const i = hist.findIndex(t => t.transaction.signatures[0] === sig); const txs = hist.slice(i + 1, i + 1 + limit); return { txs, exhausted: i + 1 + limit >= hist.length }; } };
  const r = await tokenOrigins({ sellers: [{ w: 'SEL', excess: 2.5e7 }], rows, mint: 'M', isTrader: a => a === 'SEL', deps });
  const o = r.origins[0];
  assert.deepEqual(o.hops.map(h => [h.from, h.tok, h.first]), [['G', 2.5e7, 2.5e7]]);
  assert.ok(o.reads <= 30);
  assert.equal(o.complete, false);
  const L = { supply: 1e9, earlyEnd: 100, peak: { t: 1000 }, cliffs: [], rows, wallets: new Map([['SEL', { tokIn: 0, tokOut: 2.5e7 }]]), bursts: [{ start: 2000, end: 2024, afterPeak: true, boughtBack: false, sellers: [{ w: 'SEL', sol: 12.5, usd: 1250, tok: 2.5e7 }] }] };
  const [x] = oversoldOf({ L, groups: [{ id: 'G7', level: 'proven', members: ['G', 'Z'], addresses: ['G', 'Z'] }], origins: r.origins });
  assert.deepEqual([x.source.kind, x.source.from, x.source.group, x.complete], ['group', 'G', 'G7', false]);
});

const oneSeller = (tokOut, tokIn = 0) => ({ supply: 1e9, earlyEnd: 100, peak: { t: 1000 }, cliffs: [], rows: [], wallets: new Map([['SEL', { tokIn, tokOut }]]), bursts: [{ start: 2000, end: 2000, afterPeak: true, boughtBack: false, sellers: [{ w: 'SEL', sol: 5, usd: 500, tok: tokOut }] }] });

test('E3: a known sender that signed its transfer is named (from and sig, kind unknown as the contract has it); a dust sender from a group is not', () => {
  const o = oversoldOf({ L: oneSeller(6.2e6), groups: [], origins: [{ w: 'SEL', hops: [{ from: 'SND', to: 'SEL', tok: 6.2e6, sig: 'kX', hop: 1, signed: true }] }] });
  assert.deepEqual([o[0].source.kind, o[0].source.from, o[0].source.sig], ['unknown', 'SND', 'kX']);
  const groups = [{ id: 'G3', level: 'proven', members: ['GW', 'Q'], addresses: ['GW', 'Q'] }];
  const d = oversoldOf({ L: oneSeller(2e7), groups, origins: [{ w: 'SEL', hops: [{ from: 'BIG', to: 'SEL', tok: 2e7, sig: 'h1', hop: 1, signed: true }, { from: 'GW', to: 'SEL', tok: 20, sig: 'h2', hop: 1, signed: true }] }] });
  assert.deepEqual([d[0].source.kind, d[0].source.from], ['unknown', 'BIG']);
  assert.deepEqual(d[0].source.senders.map(s => s.from), ['BIG', 'GW']);
  // a sender under 10% of the excess is not named
  const u = oversoldOf({ L: oneSeller(2e7), groups: [], origins: [{ w: 'SEL', hops: [{ from: 'SMALL', to: 'SEL', tok: 1e6, sig: 'h3', hop: 1, signed: true }] }] });
  assert.deepEqual([u[0].source.kind, u[0].source.from], ['unknown', null]);
});

test('E3: a buy through another program that the feed did not book cuts the excess', async () => {
  // SEL bought 2,000,000 through a router (no plain transfer, not in its buy rows), then sold it
  const rows = [sell('SEL', 3000, 2e7, 10)];
  const swap = { ...pumpTx('swp', 'SEL', 'M', 0, 2e13), slot: 2000, blockTime: 2000 };
  swap.transaction.message.accountKeys.push({ pubkey: 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4', signer: false });
  swap.meta.logMessages.push('Program JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4 invoke [1]');
  const deps = { tokenAccountOf: async () => 'ACC', accountHistory: async () => ({ txs: [swap], exhausted: true }) };
  const r = await tokenOrigins({ sellers: [{ w: 'SEL', excess: 2e7 }], rows, mint: 'M', deps });
  assert.equal(r.origins[0].swapIn.tok, 2e7);
  assert.deepEqual(oversoldOf({ L: oneSeller(2e7), origins: r.origins }), []);
});

// Section: E6, a helper wallet does not make a sniper

test('E6: a wallet whose launches had only one other buyer each is no sniper; its create bundle tie stays, as likely', async () => {
  const buyTx = (w, mint, slot, sig) => ({ slot, blockTime: slot, transaction: { signatures: [sig], message: { accountKeys: [{ pubkey: w, signer: true }, { pubkey: 'POOL', signer: false }] } },
    meta: { preBalances: [1e9, 0], postBalances: [1e9, 0], preTokenBalances: [], postTokenBalances: [{ accountIndex: 1, owner: w, mint, uiTokenAmount: amt(1000) }] } });
  const own = [buyTx('W', 'T1', 900, 'b1'), buyTx('W', 'T2', 950, 'b2'), buyTx('W', 'T3', 1100, 'b3')];
  const creations = { T1: { slot: 890, creator: 'C1', sig: 'c1' }, T2: { slot: 940, creator: 'C2', sig: 'c2' }, T3: { slot: 1090, creator: 'C3', sig: 'c3' } };
  const history = async (addr, { dir }) => (creations[addr] ? { txs: [buyTx('H', addr, creations[addr].slot + 1, 'h' + addr)] } : { txs: dir === 'before' ? own.filter(t => t.slot < 1000) : own.filter(t => t.slot > 1000) });
  const r = await sniperCheck('W', { sig: 'x', slot: 1000, creator: 'DEV', mint: 'M', deps: { history, findCreation: async m => creations[m] || null } });
  assert.equal(r.sniper, false);
  assert.equal(r.sniperLoose, true);
  const out = applySniperChecks([{ kind: 'bundle', level: 'proven', a: 'DEV', b: 'W', sig: 's', slot: 5, bundle: 'B', createBundle: true, note: 'n' }], new Map([['W', r]]));
  assert.deepEqual([out.links.length, out.links[0].level, out.dropped.sniper], [1, 'likely', 0]);
});

// Section: earlier crash, groups tied only by the moment, the fee recipient

test('earlier crash: a close of 0 is no market cap', () => {
  assert.equal(earlierCrashOf([{ t: 0, mcap: 5000 }, { t: 60, mcap: 0 }, { t: 120, mcap: 90000 }], 180), null);
});

test('a group tied only by bundles that show the same moment is not counted in the label and is named apart', () => {
  const c = caseWith(null);
  const main = c.groups[0];
  main.crashSellers = 2; main.crashSharePct = 40; main.prePeak = undefined;
  const other = { id: 'G2', level: 'likely', sameMomentOnly: true, members: ['P1', 'P2', 'P3', 'P4'], addresses: ['P1', 'P2', 'P3', 'P4'], head: 'P1', headKind: 'link', crashSellers: 4, crashSharePct: 30, trading: { burstSells: [] } };
  c.groups.push(other);
  assert.doesNotMatch(verdictFor(c).label, /another group of tied wallets/);
  const f = writeFindings(c).find(x => x.id === 'other_crash_groups');
  assert.match(f.text, /group G2 \(4 wallets, 4 crash sellers\), whose only ties are Jito bundles/);
  assert.equal(f.numbers.groups, 0);
  // the same group with a real tie is counted
  delete other.sameMomentOnly;
  assert.match(verdictFor(c).label, /; another group of tied wallets had 4 crash sellers$/);
});

test('a fee recipient that is a program account is no claimer: holder rewards instead, and the finding never says claimed', () => {
  const sweep = { onCurve: false, complete: true, txsChecked: 40, feeClaims: [{ sol: 2, time: at(73000), sig: 'F1', signed: false }, { sol: 1.5, time: at(74000), sig: 'F2', signed: false }], holderPayouts: { n: 3, sol: 3.2, firstT: at(73500), lastT: at(75000), sig: 'P1' } };
  const c = caseWith(null);
  c.dev = { addr: 'DEVDEVDEVDEVDEVDEVDEVDEVDEVDEVDEVDEV', feeRecipient: 'PDAPDAPDAPDAPDAPDAPDAPDAPDAPDAPDAPDA', feeRecipientSweep: sweep, feeClaims: [] };
  assert.equal(feeRecipientOf(c), null);
  assert.deepEqual(holderRewardsOf(c), { addr: 'PDAPDAPDAPDAPDAPDAPDAPDAPDAPDAPDAPDA', sol: 3.5, transfers: 2, paidOutSol: 3.2, payouts: 3, firstT: at(73000), complete: true });
  const f = writeFindings(c).find(x => x.id === 'fee_recipient');
  assert.doesNotMatch(f.text, /claimed/);
  assert.match(f.text, /It is a program account, not a wallet: it has no key, so no one signs a claim for it\. It received 3\.5 SOL of creator fees in 2 transfers that other wallets signed/);
  assert.match(f.text, /It paid out 3\.2 SOL to the token's holders in 3 DistributeFeeToHolders transactions\./);
  // a wallet recipient keeps its claims
  sweep.onCurve = true;
  assert.equal(feeRecipientOf(c).claims, 2);
});
