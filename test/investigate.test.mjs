import test from 'node:test';
import assert from 'node:assert/strict';
import { firstRunOf, firstSeenOf, loadCase, CASE_VERSION } from '../src/engine/investigate.mjs';
import { investigatedAt } from '../public/lib.js';

const usage = (rpc, cached, o = {}) => ({ coingeckoCalls: 30, rpcCalls: rpc, heliusCredits: rpc * 10, seconds: 200, rpcMode: 'helius', cached: { cg: 0, rpc: cached }, ...o });

test('cases are written as version 2', () => {
  assert.equal(CASE_VERSION, 2);
});

test('the first run cost is copied forward from the saved case', () => {
  const firstRun = { coingeckoCalls: 120, rpcCalls: 2400, heliusCredits: 24000, seconds: 900, rpcMode: 'helius', generatedAt: '2026-12-02T18:00:00.000Z' };
  assert.deepEqual(firstRunOf({ usage: { firstRun } }, usage(5, 900), '2026-12-05T00:00:00.000Z'), firstRun);
});

test('a version 1 case that made real calls gives its own usage as the first run', () => {
  const prev = { generatedAt: '2026-12-03T10:00:00.000Z', usage: { coingeckoCalls: 140, rpcCalls: 3100, heliusCredits: 31000, seconds: 1200, rpcMode: 'helius' } };
  assert.deepEqual(firstRunOf(prev, usage(10, 2000), 'now'), { coingeckoCalls: 140, rpcCalls: 3100, heliusCredits: 31000, seconds: 1200, rpcMode: 'helius', generatedAt: '2026-12-03T10:00:00.000Z' });
});

test('a re-render over a warm cache is not a first run; a brand new case is', () => {
  const rerendered = { generatedAt: 'x', usage: { coingeckoCalls: 5, rpcCalls: 0, heliusCredits: 0, seconds: 5, rpcMode: 'helius' } };
  assert.equal(firstRunOf(rerendered, usage(792, 1102), 'now'), null);
  assert.equal(firstRunOf(null, usage(0, 0), 'now'), null);
  assert.equal(firstRunOf(null, usage(1500, 2600), 'now').rpcCalls, 1500);
});

test('a case is only loaded for a valid token address', () => {
  assert.equal(loadCase('../../etc/passwd'), null);
  assert.equal(loadCase('not-an-address'), null);
});

// relayed-trade reads: what is read never depends on the disk cache, and the cap counts every read
test('relayed-trade reads: sells first, then every sell of a wallet found relaying, then its rows in turn; the cap counts cached reads', async () => {
  const { readRelayRows } = await import('../src/engine/investigate.mjs');
  // R relays: its row r1 (already read by the case) moved O's tokens. S is found relaying by reading its
  // first crash sell s1 (O2's tokens, O2 signed). Q never relays.
  const rows = new Map([
    ['R', [{ w: 'R', sig: 'r1', side: 'buy', tok: 100, sol: 1 }, { w: 'R', sig: 'r2', side: 'buy', tok: 50, sol: 3 }, { w: 'R', sig: 'r3', side: 'sell', tok: 70, sol: 2 }, { w: 'R', sig: 'r4', side: 'sell', tok: 20, sol: 0.1 }]],
    ['S', [{ w: 'S', sig: 's1', side: 'sell', tok: 40, sol: 4 }, { w: 'S', sig: 's3', side: 'sell', tok: 5, sol: 0.5 }]],
    ['Q', [{ w: 'Q', sig: 'q1', side: 'buy', tok: 10, sol: 0.5 }]],
  ]);
  const chain = sig => (sig === 's1' ? { sig, tok: { O2: -40 }, signers: ['O2'] } : { sig, tok: {} });
  const sellsOf = new Map([['R', ['r3', 'r4']], ['S', ['s1', 's3']], ['Q', ['q9']]]);
  // disk: transactions on disk from an earlier run; a cached read returns the same record as the
  // network and still counts as a read
  const run = async ({ disk = new Set(), ...o } = {}) => {
    const recMap = new Map([['r1', { sig: 'r1', tok: { O: 100 } }]]), order = [], net = [];
    const res = await readRelayRows({ rowsOf: rows, recMap, sellSigs: ['s1', 'r3'], sellsOf, getRecord: async sig => { order.push(sig); if (!disk.has(sig)) net.push(sig); return chain(sig); }, ...o });
    return { order, net, res };
  };
  const cold = await run(), warm = await run({ disk: new Set(['s1', 'r3', 'r4', 's3', 'r2']) });
  // the crash sells s1 and r3; every other crash sell of R and S (r4, s3); then R's rows biggest first
  // (r2; r1 is known), S's rows are all read by then; Q's sell q9 is never read
  assert.deepEqual(cold.order, ['s1', 'r3', 'r4', 's3', 'r2']);
  assert.deepEqual(cold.res, { reads: 5, failed: 0, capped: false, budget: false, cut: false });
  // a warm cache reads the very same transactions, and counts them all, though none hit the network
  assert.deepEqual(warm.order, cold.order);
  assert.deepEqual(warm.res, cold.res);
  assert.deepEqual(warm.net, []);
  // the cap stops at the same place, cached or not: S's other sell is not read
  const c3 = await run({ max: 3 }), w3 = await run({ max: 3, disk: new Set(['s1', 'r3', 'r4']) });
  assert.deepEqual(c3.order, ['s1', 'r3', 'r4']);
  assert.deepEqual(w3.order, c3.order);
  assert.deepEqual([w3.res.capped, w3.res.budget, w3.res.cut], [true, false, true]);
  // rows past the per-wallet limit stay unread, and cut says so
  const p0 = await run({ perWallet: 0 });
  assert.deepEqual(p0.order, ['s1', 'r3', 'r4', 's3']);
  assert.deepEqual([p0.res.capped, p0.res.cut], [false, true]);
  // the RPC budget stopping the reads is not the cap
  let calls = 0;
  const b2 = await run({ stop: () => calls++ >= 2 });
  assert.deepEqual([b2.res.reads, b2.res.capped, b2.res.budget], [2, false, true]);
  // a sponsor's crash sells and rows are read even when none of them was read before
  const recMap = new Map([['r1', { sig: 'r1', tok: { O: 100 } }]]), order = [];
  await readRelayRows({ rowsOf: rows, recMap, isSponsor: w => w === 'Q', sellsOf, getRecord: async sig => { order.push(sig); return null; } });
  assert.deepEqual(order, ['q9', 'r3', 'r4', 'q1', 'r2']);
});

test('a relayer is a sponsor or a wallet that sent trades for 2 or more wallets it has no proven tie to, and 90% of its read rows were not its own', async () => {
  const { relayersOf } = await import('../src/engine/investigate.mjs');
  const info = new Map([
    // Blep FHpc: 20 rows read, all moved, to many owners
    ['FHpc', { read: 20, moved: 20, escrow: 0, owners: new Set(['O1', 'O2', 'O3']) }],
    // QC 3ofk: an operator fee payer whose only moved row went to its proven co-signer
    ['3ofk', { read: 1, moved: 1, escrow: 0, owners: new Set(['8FEz']) }],
    // a wallet half of whose read rows were its own trades
    ['MIX', { read: 10, moved: 5, escrow: 0, owners: new Set(['O4', 'O5']) }],
    // KNDL 64fc: a keeper whose rows moved order escrows (programs' accounts), none to a wallet
    ['64fc', { read: 42, moved: 0, escrow: 42, owners: new Set(Array.from({ length: 42 }, (_, i) => 'PDA' + i)) }],
    // a sampled wallet is never given the role
    ['SAMPLE', { read: 3, moved: 3, escrow: 0, owners: new Set(['O6', 'O7']) }],
    // a gas sponsor with one owner
    ['SP', { read: 2, moved: 2, escrow: 0, owners: new Set(['O8']) }],
  ]);
  const r = relayersOf(info, { eligible: w => w !== 'SAMPLE', isSponsor: w => w === 'SP', tied: (w, o) => w === '3ofk' && o === '8FEz' });
  assert.deepEqual([...r].sort(), ['64fc', 'FHpc', 'SP']);
});

test('KNDL: after trades move, roles are chosen again: a net loser is no top earner; a sampled wallet takes no new role', async () => {
  const { reselectRoles } = await import('../src/engine/investigate.mjs');
  // B5Rtbv took a 12.99 SOL buy CoinGecko had booked to a relayer and is now a net loser; HANcj stays a
  // top earner; GAIN (an early buyer) now ranks among the top earners; SMP (sampled) would rank as a
  // dump seller; NEW was not traced; FHpc is a relayer
  const roles = new Map([
    ['DEV', new Set(['dev'])],
    ['B5Rt', new Set(['dumper', 'top_profit'])],
    ['HANc', new Set(['top_profit'])],
    ['GAIN', new Set(['early'])],
    ['SMP', new Set(['volume_sample'])],
    ['FHpc', new Set(['cliff_seller'])],
  ]);
  const fresh = new Map([
    ['B5Rt', new Set(['dumper'])],
    ['HANc', new Set(['top_profit'])],
    ['GAIN', new Set(['early', 'top_profit'])],
    ['SMP', new Set(['dumper'])],
    ['NEW', new Set(['top_profit'])],
    ['FHpc', new Set(['cliff_seller', 'dumper'])],
  ]);
  const r = reselectRoles(roles, fresh, new Set(['FHpc']));
  assert.deepEqual([...roles.get('B5Rt')], ['dumper']);
  assert.deepEqual([...roles.get('HANc')], ['top_profit']);
  assert.deepEqual([...roles.get('GAIN')], ['early', 'top_profit']);
  assert.deepEqual([...roles.get('SMP')], ['volume_sample']);
  assert.deepEqual([...roles.get('FHpc')], ['relayer']);
  assert.deepEqual([...roles.get('DEV')], ['dev']);
  assert.deepEqual(r.changes, [
    { w: 'B5Rt', lost: ['top_profit'], gained: [] },
    { w: 'GAIN', lost: [], gained: ['top_profit'] },
    { w: 'FHpc', lost: ['cliff_seller'], gained: [] },
  ]);
  // SMP and NEW rank there but were not traced for it
  assert.equal(r.untracedRanked, 2);
});

test('a role that is not a rank is kept while the wallet still meets its test, whatever the caps of the selection', async () => {
  const { reselectRoles } = await import('../src/engine/investigate.mjs');
  // EARLY was pushed out of the 100 biggest launch buyers by owners whose buys moved, but it still
  // bought in the first minutes; TOP is no longer among the top earners (a rank); CL no longer sold in a
  // fall; a relayer loses its roles whatever keep says
  const roles = new Map([['EARLY', new Set(['early'])], ['TOP', new Set(['top_profit'])], ['CL', new Set(['cliff_seller'])], ['RL', new Set(['dumper'])]]);
  // (the investigation's keep has no test for ranks: top earners and big buyers follow the fresh ranking)
  const keep = (w, role) => (w === 'EARLY' && role === 'early') || (w === 'RL' && role === 'dumper');
  const r = reselectRoles(roles, new Map(), new Set(['RL']), { keep });
  assert.deepEqual([...roles.get('EARLY')], ['early']);
  assert.deepEqual([...roles.get('CL')], []);
  assert.deepEqual([...roles.get('RL')], ['relayer']);
  assert.deepEqual([...roles.get('TOP')], []);
  assert.deepEqual(r.changes.map(x => x.w), ['TOP', 'CL', 'RL']);
});

test('pup: one busy exit address checked at many moments is counted as one address in the limits line', async () => {
  const { exitSendersLimit, MAX_EXIT_SENDER_READS } = await import('../src/engine/investigate.mjs');
  assert.equal(exitSendersLimit({ checked: 3, read: 3, failed: 0, capped: false, budget: false }), null);
  // pup: Df8CJQR7fUTYAQSQwtsgUDs5b6JWNULzwhJJXDCJkdya received SOL at 79 moments; 30 were read
  assert.equal(exitSendersLimit({ checked: 79, read: MAX_EXIT_SENDER_READS, failed: 0, capped: true, budget: false, addresses: 1, unreadAddresses: 1 }),
    'Who sent the latest transactions of a very busy exit address could not be read at 49 of the times wallets sent SOL to it (only 30 reads are made), so the links of those transfers were dropped as exits to a busy address.');
  assert.equal(exitSendersLimit({ checked: 5, read: 5, failed: 1, capped: false, budget: false, addresses: 4, unreadAddresses: 1 }),
    'Who sent the latest transactions of a very busy exit address could not be read at one of the times wallets sent SOL to it (RPC errors), so the links of those transfers were dropped as exits to a busy address.');
  assert.match(exitSendersLimit({ checked: 40, read: 30, failed: 2, capped: true, budget: false, addresses: 6, unreadAddresses: 3 }),
    /^Who sent the latest transactions of 3 very busy exit addresses could not be read at 12 of the times wallets sent SOL to them \(RPC errors, and only 30 reads are made\)/);
});

test('OpenFile: a crash with no lasting burst and no cliff after the peak is described as one fall; any of them stops it', async () => {
  const { fallOfCrash } = await import('../src/engine/investigate.mjs');
  const r = (t, w, side, tok, sol, sig) => ({ t, w, side, tok, sol, usd: sol * 100, solUsd: 100, sig, arb: false });
  const L = {
    rows: [r(1090, 'A', 'sell', 10, 3, 'a1'), r(1130, 'B', 'sell', 5, 1, 'b1'), r(1150, 'C', 'buy', 2, 0.5, 'c1')],
    series: [{ t: 1020, mcap: 100 }, { t: 1080, mcap: 50 }, { t: 1140, mcap: 10 }],
    peak: { t: 1020, mcap: 100 }, lowAfterPeak: { t: 1140, mcap: 10 }, drawdownPct: 90,
    bursts: [], cliffs: [{ t: 500, afterPeak: false }],
  };
  const groups = [{ id: 'G1', level: 'proven', members: ['A', 'DEV'], addresses: ['A', 'DEV'] }];
  const f = fallOfCrash(L, { groups, funding: new Map([['A', { main: null }]]), traced: new Set(['A']), labels: {}, links: [], relayers: new Set() });
  assert.deepEqual([f.fromT, f.toT, f.seconds, f.fallPct, f.sellersTotal, f.sol, f.buyers, f.buyTrades, f.netSellers], [1020, 1140, 120, 90, 2, 4, 1, 1, 2]);
  assert.deepEqual(f.sellers.map(s => [s.w, s.group, s.funding]), [['A', 'G1', 'no funding found'], ['B', null, 'not traced']]);
  assert.equal(f.summary, '1 of the 2 biggest sellers belongs to group G1 (proven); 1 of the 2 was traced, but no funding was found for it.');
  assert.deepEqual(f.steepest, { t: 1140, fromMcap: 50, toMcap: 10, fallPct: 80 });
  // a cliff at or after the peak, a lasting burst after it, or no crash: no such fall
  assert.equal(fallOfCrash({ ...L, cliffs: [{ t: 1140, afterPeak: true }] }, { groups }), null);
  assert.equal(fallOfCrash({ ...L, bursts: [{ start: 1100, afterPeak: true, boughtBack: false }] }, { groups }), null);
  assert.equal(fallOfCrash({ ...L, drawdownPct: 60 }, { groups }), null);
  // a burst after the peak that was bought back does not stop it
  assert.ok(fallOfCrash({ ...L, bursts: [{ start: 1100, afterPeak: true, boughtBack: true }] }, { groups, funding: new Map(), traced: new Set() }));
});

test('firstSeen is kept across re-runs and the page dates a case by it', () => {
  assert.equal(firstSeenOf({ usage: { firstSeen: '2026-12-03T08:51:10.784Z' }, generatedAt: '2026-12-06T12:00:00Z' }, null, '2026-12-07T00:00:00Z'), '2026-12-03T08:51:10.784Z');
  assert.equal(firstSeenOf({ usage: { firstRun: { generatedAt: '2026-12-04T14:10:25Z' } }, generatedAt: '2026-12-06T12:00:00Z' }, { generatedAt: '2026-12-04T14:10:25Z' }, 'now'), '2026-12-04T14:10:25Z');
  assert.equal(firstSeenOf({ usage: {}, generatedAt: '2026-12-06T12:00:00Z' }, null, '2026-12-07T00:00:00Z'), '2026-12-06T12:00:00Z');
  assert.equal(firstSeenOf(null, null, '2026-12-07T00:00:00Z'), '2026-12-07T00:00:00Z');
  const c = { generatedAt: '2026-12-07T01:00:00Z', usage: { firstSeen: '2026-12-03T08:51:10Z', firstRun: null } };
  assert.equal(investigatedAt(c), Date.parse('2026-12-03T08:51:10Z') / 1000);
  assert.equal(investigatedAt({ generatedAt: '2026-12-07T01:00:00Z', usage: { firstRun: { generatedAt: '2026-12-04T00:00:00Z' } } }), Date.parse('2026-12-04T00:00:00Z') / 1000);
});
