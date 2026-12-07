// Rules added after the second engine review: launch snipers next to the create, the link activity
// filter, own transactions in the busy rule, common exits per slot, exit timing, delegate sells moved
// to their owner before bursts are read, creator fees paid in WSOL, missing link checks in the
// verdict, returns only to a wallet's own funders, and route netting.
import test from 'node:test';
import assert from 'node:assert/strict';
import { sniperCheck, applySniperChecks, filterLinks, exitLinks, gradeAdjacent } from '../src/engine/links.mjs';
import { busyActivity, buildGroups, missingEvidence, verdictFor, writeFindings } from '../src/engine/analyze.mjs';
import { normalize, buildLedger, reattribute, netRoutes } from '../src/engine/ledger.mjs';
import { decode } from '../src/solana.mjs';
import { feeClaimOf } from '../src/engine/trace.mjs';

// Section: launch snipers

// a transaction signed by w in which its balance of `mint` rose
const buyTx = (w, mint, slot, sig) => ({
  slot, blockTime: slot, transaction: { signatures: [sig], message: { accountKeys: [{ pubkey: w, signer: true }, { pubkey: 'POOL', signer: false }] } },
  meta: { preTokenBalances: [], postTokenBalances: [{ accountIndex: 1, owner: w, mint, uiTokenAmount: { amount: '1000', decimals: 6 } }] },
});
// a token's first transactions (asked by the hardened rule, E6) show two other buyers unless noBuyers
// (a sniper needs a launch with 2 or more other buyers: one helper wallet is not enough)
const depsFor = (txs, creations) => {
  const asked = [];
  return {
    asked,
    history: async (addr, { dir }) => (creations[addr]
      ? { txs: creations[addr].noBuyers ? [] : [buyTx('OTHER', addr, creations[addr].slot + 1, 'o' + addr), buyTx('OTHER2', addr, creations[addr].slot + 2, 'p' + addr)] }
      : { txs: dir === 'before' ? txs.filter(t => t.slot < 1000) : txs.filter(t => t.slot > 1000) }),
    findCreation: async mint => { asked.push(mint); return creations[mint] ? { sig: 'c' + mint, ...creations[mint] } : null; },
  };
};

test('a wallet that buys three other creators\' tokens within a minute of their creation is a launch sniper', async () => {
  const txs = [buyTx('SN', 'T1', 900, 'b1'), buyTx('SN', 'T2', 950, 'b2'), buyTx('SN', 'T3', 1100, 'b3'), buyTx('SN', 'T4', 1300, 'b4')];
  const deps = depsFor(txs, { T1: { slot: 890, creator: 'C1' }, T2: { slot: 950, creator: 'C2' }, T3: { slot: 1060, creator: 'C3' }, T4: { slot: 1290, creator: 'C4' } });
  const r = await sniperCheck('SN', { sig: 'x', slot: 1000, creator: 'DEV', mint: 'M', deps });
  assert.equal(r.sniper, true);
  assert.deepEqual(r.launches.map(l => [l.mint, l.slots]), [['T2', 0], ['T1', 10], ['T3', 40]]);
  // nearest in time first (ties by mint), and it stops once three launches are found: T4 is never asked
  assert.deepEqual(deps.asked, ['T2', 'T1', 'T3']);
});

test('buys of the same creator\'s other launches, or of old tokens, do not make a sniper', async () => {
  const txs = [buyTx('B', 'O1', 900, 'b1'), buyTx('B', 'O2', 950, 'b2'), buyTx('B', 'OLD', 990, 'b3'), buyTx('B', 'SELF', 1010, 'b4')];
  const deps = depsFor(txs, { O1: { slot: 890, creator: 'DEV' }, O2: { slot: 949, creator: 'DEV' }, OLD: { slot: 10, creator: 'C9' }, SELF: { slot: 1005, creator: 'B' } });
  const r = await sniperCheck('B', { sig: 'x', slot: 1000, creator: 'DEV', mint: 'M', deps });
  assert.equal(r.sniper, false);
  assert.equal(r.launches.length, 0);
  // wrapped SOL and this token itself are never candidates
  const r2 = await sniperCheck('B', { sig: 'x', slot: 1000, creator: 'DEV', mint: 'M', deps: depsFor([buyTx('B', 'So11111111111111111111111111111111111111112', 900, 'w'), buyTx('B', 'M', 950, 'm')], {}) });
  assert.equal(r2.buys, 0);
});

test('three launch buys of one other creator do not make a sniper: they count as one creator (FAIL)', async () => {
  // FAIL's bundle buyers bought three launches of J5367 in their create slots: an operator's buyer wallets
  const txs = [buyTx('W', 'L1', 900, 'b1'), buyTx('W', 'L2', 950, 'b2'), buyTx('W', 'L3', 1100, 'b3'), buyTx('W', 'L4', 1200, 'b4')];
  const deps = depsFor(txs, { L1: { slot: 900, creator: 'J5' }, L2: { slot: 950, creator: 'J5' }, L3: { slot: 1100, creator: 'J5' }, L4: { slot: 1200, creator: 'C2' } });
  const r = await sniperCheck('W', { sig: 'x', slot: 1000, creator: 'DEV', mint: 'M', deps });
  assert.equal(r.sniper, false);
  assert.equal(r.creators, 2);
  assert.equal(r.launches.length, 4);
  // it keeps looking past the third launch while fewer than three creators are found
  assert.deepEqual(deps.asked, ['L2', 'L1', 'L3', 'L4']);
});

test('a sniper that paid the tip of the create bundle is dropped and the bundle links the others as likely only (PLATO)', () => {
  const bundle = (b, extra = {}) => ({ kind: 'bundle', level: 'proven', a: 'DEV', b, sig: 's' + b, slot: 5, bundle: 'B1', createBundle: true, note: 'Jito bundle B1.', ...extra });
  const links = [bundle('GTNB'), bundle('GG3S'), bundle('E7HH', { tipped: true }), { kind: 'adjacent', level: 'likely', a: 'DEV', b: 'ADJ', sig: 'sa', slot: 5, note: 'adj' },
    { kind: 'bundle', level: 'proven', a: 'P', b: 'Q', sig: 'sq', slot: 9, bundle: 'B2', note: 'not a create bundle' }];
  const checks = new Map([['GTNB', { sniper: false }], ['GG3S', { sniper: false }], ['E7HH', { sniper: true }], ['ADJ', null]]);
  const r = applySniperChecks(links, checks);
  assert.deepEqual(r.links.map(l => [l.b, l.level]), [['GTNB', 'likely'], ['GG3S', 'likely'], ['Q', 'proven']]);
  assert.deepEqual(r.dropped, { sniper: 1, unchecked: 1 });
  assert.match(r.links[0].note, /But E7HH is a launch sniper/);
  // a sniper that did not pay the tip is dropped, and the bundle's other links stay proven
  const r2 = applySniperChecks([bundle('GTNB'), bundle('E7HH')], new Map([['GTNB', { sniper: false }], ['E7HH', { sniper: true }]]));
  assert.deepEqual(r2.links.map(l => [l.b, l.level]), [['GTNB', 'proven']]);
});

// Section: which links count

test('a link counts only when neither wallet was busy or unknown; the creator is not checked; an exit address must be quiet', () => {
  const act = new Map([['A|s1', { n: 10, spanSec: 9e5 }], ['B|s1', { n: 10, spanSec: 9e5 }], ['A|s2', { n: 1000, spanSec: 600 }], ['C|s2', { n: 3, spanSec: 100 }],
    ['C|s3', { n: 3, spanSec: 100 }], ['D|s3', { n: 3, spanSec: 100 }], ['X|d4', { n: 5, spanSec: 1e5 }], ['Y|d4', { n: 1000, spanSec: 60 }]]);
  const links = [
    { kind: 'cosign', a: 'A', b: 'B', sig: 's1' },
    { kind: 'cosign', a: 'A', b: 'C', sig: 's2' }, // A was busy at s2
    { kind: 'cosign', a: 'C', b: 'D', sig: 's3' },
    { kind: 'cosign', a: 'C', b: 'E', sig: 's3' }, // E unknown
    { kind: 'cosign', a: 'DEV', b: 'D', sig: 's3' }, // the creator is not checked
    { kind: 'common_exit', a: 'C', b: 'D', sig: 's3', dest: 'Y', destSig: 'd4' }, // the exit address was busy
  ];
  const r = filterLinks(links, { actOf: (a, s) => act.get(`${a}|${s}`) ?? null, busy: busyActivity, exempt: a => a === 'DEV' });
  assert.deepEqual(r.links.map(l => `${l.a}-${l.b}`), ['A-B', 'C-D', 'DEV-D']);
  // a busy wallet and a busy exit address are counted apart (their limits lines differ)
  assert.deepEqual(r.dropped, { busy: 1, unknown: 1, busyExit: 1, busyReceiver: 0 });
});

test('the busy rule counts the address\'s own transactions (Jesus: 7E4iMy was named in other wallets\' transactions)', () => {
  // 1000 successful transactions in 5 hours, only 1 of the latest 100 signed by the address
  assert.equal(busyActivity({ n: 1000, spanSec: 18000, ownShare: 0.01 }), false);
  // the same share in 3 minutes is 10 of its own in 3 minutes, a pace of 1,200 per 6 hours: busy
  assert.equal(busyActivity({ n: 1000, spanSec: 180, ownShare: 0.01 }), true);
  // an exchange hot wallet: 1000 in an hour, 30% of them its own withdrawals
  assert.equal(busyActivity({ n: 1000, spanSec: 3600, ownShare: 0.3 }), true);
  // a relayer signs everything
  assert.equal(busyActivity({ n: 1000, spanSec: 20000, ownShare: 1 }), true);
  // without a signer count, the count alone decides; fewer than 1000 or over 6 hours is never busy
  assert.equal(busyActivity({ n: 1000, spanSec: 600 }), true);
  assert.equal(busyActivity({ n: 999, spanSec: 10, ownShare: 1 }), false);
  assert.equal(busyActivity({ n: 1000, spanSec: 6 * 3600, ownShare: 1 }), false);
});

// Section: exits

const out = (w, dest, slot, time, sol = 1) => [w, { outs: [{ to: dest, dest, sol, time, sig: 's' + w + time, slot, destSig: 'd' + w + time, destSlot: slot, destTime: time, relays: [] }] }];

test('common exit: three wallets into one address in one slot are proven even when an earlier sender opened the cluster', () => {
  const links = exitLinks(new Map([out('A', 'SINK', 100, 1000), out('B', 'SINK', 105, 1002), out('C', 'SINK', 105, 1002), out('D', 'SINK', 105, 1002)]), { isTraced: w => 'ABCD'.includes(w) });
  assert.deepEqual(links.map(l => `${l.a}-${l.b}:${l.level}`), ['B-C:proven', 'B-D:proven', 'A-B:likely']);
  assert.match(links[0].note, /3 traced wallets sent SOL to that address in the same slot 105/);
});

test('common exit: a cluster spans at most 10 minutes from its first transfer, it does not chain', () => {
  const links = exitLinks(new Map([out('A', 'SINK', 1, 0), out('B', 'SINK', 2, 500), out('C', 'SINK', 3, 1000), out('D', 'SINK', 4, 1050)]), { isTraced: w => 'ABCD'.includes(w) });
  assert.deepEqual(links.map(l => `${l.a}-${l.b}:${l.level}`), ['A-B:likely', 'C-D:likely']);
});

test('an outflow of the dev before its last sell, or with no sell, is described as such', () => {
  const sweeps = new Map([out('DEV', 'T', 7, 1000, 18), out('NOS', 'T', 8, 2000, 2), out('W', 'T', 9, 3000, 1)]);
  const last = { DEV: 1816, NOS: null, W: 2900 };
  const links = exitLinks(sweeps, { isTraced: () => false, isTrader: a => a === 'T', lastSellOf: w => last[w] });
  const note = w => links.find(l => l.a === w).note;
  assert.match(note('DEV'), /^14 min before its last sell, DEV sent 18 SOL to T/);
  assert.match(note('NOS'), /^NOS, which sold none of this token in the window, sent 2 SOL to T/);
  assert.match(note('W'), /^After its last sell W sent 1 SOL to T/);
  assert.deepEqual(links.map(l => [l.a, l.timing]), [['DEV', 'before'], ['NOS', 'nosell'], ['W', 'after']]);
});

test('an adjacent placement plus a likely tie stays likely; plus a proven tie it is proven', () => {
  const adj = { kind: 'adjacent', level: 'likely', a: 'DEV', b: 'X', sig: 's1', note: 'adj.' };
  assert.equal(gradeAdjacent([adj, { kind: 'lockstep', level: 'likely', a: 'DEV', b: 'X', sig: 's2' }])[0].level, 'likely');
  assert.equal(gradeAdjacent([adj, { kind: 'common_exit', level: 'likely', a: 'X', b: 'DEV', sig: 's3' }])[0].level, 'likely');
  assert.equal(gradeAdjacent([adj, { kind: 'token_transfer', level: 'proven', a: 'X', b: 'DEV', sig: 's4' }])[0].level, 'proven');
});

// Section: delegate sells move to the owner before bursts are read

const MINT = 'MintAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAApump';
const WSOL = 'So11111111111111111111111111111111111111112';
const T0 = Date.parse('2026-12-02T17:00:00Z') / 1000;
const ts = s => new Date((T0 + s) * 1000).toISOString().replace('.000', '');
let n = 0;
const trade = o => ({ pool_address: 'P1', pool_dex: 'pumpswap', block_number: 100, block_timestamp: ts(0), tx_hash: 'sig' + (n++), tx_from_address: 'W1', kind: 'buy', from_token_address: WSOL, to_token_address: MINT, from_token_amount: '1', to_token_amount: '1000', price_from_in_usd: '70', price_to_in_usd: '0.07', volume_in_usd: '70', is_anomalous: false, ...o });
const buyAt = (w, s, price, o = {}) => trade({ tx_from_address: w, block_number: 1000 + s, block_timestamp: ts(s), price_to_in_usd: String(price), volume_in_usd: String(price * 1000), ...o });
const sellAt = (w, s, price, tok = 10, o = {}) => trade({ tx_from_address: w, from_token_address: MINT, to_token_address: WSOL, from_token_amount: String(tok), to_token_amount: String(tok * price / 70), price_from_in_usd: String(price), price_to_in_usd: '70', volume_in_usd: String(tok * price), block_number: 1000 + s, block_timestamp: ts(s), ...o });

test('a delegate sale inside the dump counts for the owner: the owner becomes a seller of the burst', () => {
  const raw = [];
  for (let s = 0; s < 1800; s += 20) { raw.push(buyAt('B' + s, s, 0.2)); raw.push(sellAt('S' + s, s + 5, 0.2)); }
  for (let i = 0; i < 8; i++) raw.push(sellAt('Z' + i, 1805, 0.2 * (1 - i * 0.1), 1000, i === 0 ? { tx_hash: 'DELEGATED' } : {}));
  raw.push(buyAt('X', 1830, 0.05));
  for (let s = 1860; s < 2400; s += 30) raw.push(buyAt('Y' + s, s, 0.05));
  const L = buildLedger({ token: { mint: MINT, supplyAtLaunch: 1e9, launchPool: 'P1', launchpad: null }, launchT: T0, trades: raw });
  assert.equal(L.bursts.length, 1);
  assert.ok(L.bursts[0].sellers.some(s => s.w === 'Z0'));
  const moved = reattribute(L, [{ sig: 'DELEGATED', delegate: 'Z0', owner: 'OWNER', tok: 1000 }], { launchT: T0 });
  assert.equal(moved.length, 1);
  assert.deepEqual(L.bursts[0].sellers.filter(s => s.w === 'OWNER' || s.w === 'Z0').map(s => s.w), ['OWNER']);
  assert.equal(L.dump, L.bursts[0]);
  assert.equal(L.wallets.get('OWNER').tokOut, 1000);
  assert.equal(L.wallets.has('Z0'), false);
  assert.equal(L.rows.find(r => r.sig === 'DELEGATED').signer, 'Z0');
});

// Section: creator fees paid in wrapped SOL

test('a creator fee paid in WSOL inside another wallet\'s buy is a fee claim (FAIL fee recipient)', () => {
  const R = 'RECIPIENT';
  const t = {
    slot: 9, blockTime: 99,
    transaction: { signatures: ['2zJju'], message: { accountKeys: [{ pubkey: 'BUYER', signer: true }, { pubkey: R, signer: false }, { pubkey: 'ATA', signer: false }] } },
    meta: {
      preBalances: [5e9, 1e9, 0], postBalances: [4e9, 1e9, 2039280],
      preTokenBalances: [], postTokenBalances: [{ accountIndex: 2, owner: R, mint: WSOL, uiTokenAmount: { amount: '285663539', decimals: 9 } }],
      logMessages: ['Program log: Instruction: BuyExactQuoteInV2', 'Program log: Instruction: CollectCoinCreatorFee'],
    },
  };
  const c = feeClaimOf(decode(t), R);
  assert.equal(c.sol, 0.285663539);
  assert.equal(c.wsol, 0.285663539);
  // without a fee instruction it is not a claim
  assert.equal(feeClaimOf(decode({ ...t, meta: { ...t.meta, logMessages: ['Program log: Instruction: Buy'] } }), R), null);
});

// Section: missing link checks decide nothing

const DAY = Date.parse('2026-12-02T00:00:00Z') / 1000;
const kase = (dq = {}) => ({
  token: { mint: 'M' }, window: { from: DAY, to: DAY + 80000 },
  market: { launchT: DAY + 60, supply: 1e9, peak: { t: DAY + 600 }, drawdownPct: 95, bursts: [{ start: DAY + 900, end: DAY + 900, afterPeak: true, sellers: [{ w: 'S1', sigs: ['x'] }], tok: 1, sol: 1 }], cliffs: [] },
  groups: [], links: [], wallets: {}, limits: [],
  dev: { addr: 'DEV', createSig: 'C', createT: DAY + 60, feeRecipient: 'DEV', feeClaims: [], sweep: { complete: true } },
  dataQuality: { burstAnomalousTrades: 0, traceFailures: { funding: 0, sweep: 0, skipped: 0, skippedFunding: 0, skippedSweep: 0, selected: 40, traced: 40, sweepTargets: 30, candidateHeads: 0, unknownHeads: 0 }, ...dq },
});

test('links left out because a wallet could not be checked make a case with no group inconclusive', () => {
  const c = kase({ linksDropped: { busy: 0, unknown: 61 }, linkChecks: { activity: { lookups: 120, failed: 120, skipped: 0 } } });
  assert.deepEqual(missingEvidence(c), ['61 possible links could not be used because the activity of a wallet behind them could not be checked']);
  assert.equal(verdictFor(c).level, 'inconclusive');
  const F = writeFindings(c);
  assert.match(F.find(f => f.id === 'trace_gaps').text, /61 possible links could not be used/);
  assert.equal(F.find(f => f.id === 'no_group').title, 'No coordinated group found in what could be checked');
  // without failures the same case is a signal
  assert.equal(verdictFor(kase({ linksDropped: { busy: 3, unknown: 0 } })).level, 'signal');
});

test('failed exit traces, skipped link checks and failed reads are missing evidence too', () => {
  const tf = { ...kase().dataQuality.traceFailures, sweep: 30 };
  assert.match(missingEvidence(kase({ traceFailures: tf })).join(), /30 of 30 traces of money sent out failed or were skipped/);
  assert.match(missingEvidence(kase({ linkChecks: { skipped: true } })).join(), /checks for links between wallets were skipped/);
  assert.match(missingEvidence(kase({ linkChecks: { oversell: { ran: false } } })).join(), /delegate and token transfer checks could not run/);
  assert.match(missingEvidence(kase({ linkChecks: { oversell: { ran: true, read: 40, failed: 10 } } })).join(), /10 of 40 reads for the delegate and token transfer checks failed/);
  // one failed read of forty is reported, but decides nothing
  const few = kase({ linkChecks: { oversell: { ran: true, read: 40, failed: 1 } } });
  assert.deepEqual(missingEvidence(few), []);
  assert.match(writeFindings(few).find(f => f.id === 'trace_gaps').text, /1 of 40 reads for the delegate and token transfer checks failed/);
  assert.match(missingEvidence(kase({ linkChecks: { bundles: { lookups: 5, failed: 1, create: 'failed' } } })).join(), /Jito's record of the create transaction could not be read/);
  assert.match(missingEvidence(kase({ linksDropped: { busy: 0, unknown: 0, unchecked: 2 } })).join(), /2 launch placements .* could not be checked for a launch sniper/);
});

test('"no group" names only the checks that ran', () => {
  const tf = { ...kase().dataQuality.traceFailures, sweep: 10, skippedSweep: 20 };
  const text = writeFindings(kase({ traceFailures: tf, linkChecks: { oversell: { ran: false } } })).find(f => f.id === 'no_group').text;
  assert.doesNotMatch(text, /sold or moved tokens for each other/);
  assert.doesNotMatch(text, /sent their SOL to each other/);
  assert.match(text, /signed a transaction together, traded in the same slots again and again, or share a funding source/);
});

test('a launch sniper next to the create is named in an info finding, with its launch buys as evidence', () => {
  const c = { ...kase(), snipers: [{ addr: 'E7HH', where: 'bundle', tipped: true, bundle: 'B1', sig: 's', buysSeen: 9, txsRead: 80,
    launches: [{ mint: 'T1', creator: 'C1', slots: 0, sig: 'l1' }, { mint: 'T2', creator: 'C2', slots: 3, sig: 'l2' }, { mint: 'T3', creator: 'C3', slots: 12, sig: 'l3' }] }] };
  const f = writeFindings(c).find(x => x.id === 'launch_snipers');
  assert.equal(f.level, 'info');
  assert.match(f.text, /^E7HH was in the create bundle and paid its tip; in the transactions read around its buy it bought 3 tokens of 3 other creators 0, 3 and 12 slots after their creation \(T1, T2 and T3\)\./);
  assert.deepEqual(f.numbers, { snipers: 1, launchBuyTrades: 3 });
  assert.deepEqual(f.evidence.map(e => e.sig), ['l1', 'l2', 'l3']);
});

// Section: money sent back goes to the wallet's own funders

test('money returned: only to a wallet\'s own funder after its last sell; a payment to a member that never funded it is not a return', () => {
  const R = new Map([['DEV', new Set(['dev'])], ['E', new Set(['early'])], ['F', new Set(['early'])]]);
  const funding = new Map([['E', { main: { source: 'Z', relays: [], sol: 1, time: 100, sig: 'fe' } }], ['F', { main: { source: 'DEV', relays: [], sol: 1, time: 100, sig: 'ff' } }]]);
  const links = [{ kind: 'cosign', level: 'proven', a: 'DEV', b: 'E', sig: 'c1' }, { kind: 'cosign', level: 'proven', a: 'DEV', b: 'F', sig: 'c2' }];
  const o = (dest, time, sig) => ({ dest, to: dest, sol: 2, time, sig, relays: [] });
  const sweeps = new Map([['DEV', { outs: [o('E', 5000, 'dev-to-e')] }], ['F', { outs: [o('DEV', 3000, 'early-back'), o('DEV', 4500, 'back')] }]]);
  const L = { rows: [], supply: 1e9, earlyEnd: null, bursts: [], wallets: new Map([['F', { lastSell: { t: 4000 } }], ['DEV', { lastSell: { t: 4800 } }]]) };
  const g = buildGroups({ roles: R, funding, sweeps, L, launchT: 50, links });
  assert.equal(g.length, 1);
  assert.deepEqual(g[0].returned.map(r => [r.w, r.dest, r.sig]), [['F', 'DEV', 'back']]);
});

// Section: routes

test('route legs that cancel are netted; legs that do not cancel stay a buy and a sell', () => {
  const rows = [
    { sig: 'r1', w: 'A', side: 'buy', tok: 100, usd: 10 }, { sig: 'r1', w: 'A', side: 'sell', tok: 100, usd: 0, arb: true },
    { sig: 'r2', w: 'B', side: 'buy', tok: 100, usd: 10 }, { sig: 'r2', w: 'B', side: 'sell', tok: 50, usd: 5 },
  ];
  const st = netRoutes(rows);
  assert.deepEqual(st, { txs: 1, rows: 2 });
  assert.deepEqual(rows.map(r => !!r.routed), [true, true, false, false]);
});
