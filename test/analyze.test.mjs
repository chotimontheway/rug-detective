import test from 'node:test';
import assert from 'node:assert/strict';
import { buildGroups, volumeEstimate, writeFindings, verdictFor, missingEvidence } from '../src/engine/analyze.mjs';

const L = { rows: [], wallets: new Map(), supply: 1e9, earlyEnd: 2000, migrationT: null, bursts: [] };
const fund = (source, relays = [], time = 1000) => ({ main: { source, relays: relays.map(r => ({ relay: r })), sol: 1, time, sig: 's', lagToBuy: 5 } });
const roles = ws => new Map(ws.map(([w, r]) => [w, new Set(r)]));

test('relay funding plus money sent back to the same source is proven', () => {
  const R = roles([['A', ['early']], ['B', ['early']], ['C', ['dumper']], ['D', ['dumper']]]);
  const funding = new Map([['A', fund('HUB', ['r1'])], ['B', fund('HUB', ['r2'])], ['C', fund('HUB', ['r3'])], ['D', fund('HUB', ['r4'])]]);
  const back = w => ({ outs: [{ dest: 'HUB', relays: [{ relay: 'x' + w }], sol: 2, time: 3000, sig: 'o' + w }] });
  const sweeps = new Map(['A', 'B', 'C'].map(w => [w, back(w)]));
  const g = buildGroups({ roles: R, funding, sweeps, L, launchT: 1500 });
  assert.equal(g.length, 1);
  assert.equal(g[0].level, 'proven');
  assert.equal(g[0].head, 'HUB');
  assert.equal(g[0].returned.length, 3);
  assert.equal(g[0].fundedBeforeLaunch, 4);
});

test('a shared busy funder links nobody (it can be an exchange)', () => {
  const R = roles([['A', ['early']], ['B', ['early']], ['C', ['early']]]);
  const funding = new Map([['A', fund('CEX', [], 100)], ['B', fund('CEX', [], 900)], ['C', fund('CEX', [], 5000)]]);
  const headActivity = new Map([['CEX', { n: 1000, spanSec: 60 }]]);
  assert.deepEqual(buildGroups({ roles: R, funding, sweeps: new Map(), L, launchT: 1500, headActivity }), []);
  // the same funder, quiet, is a weak shared funder
  const g = buildGroups({ roles: R, funding, sweeps: new Map(), L, launchT: 1500, activity: new Map([['CEX', { n: 30, spanSec: 86400 }]]) });
  assert.equal(g[0].level, 'weak');
  assert.equal(g[0].members.length, 3);
});

test('many wallets funded in the same minute by a quiet source are likely coordinated', () => {
  const ws = ['A', 'B', 'C', 'D', 'E'];
  const R = roles(ws.map(w => [w, ['early']]));
  const funding = new Map(ws.map((w, i) => [w, fund('SRC', [], 1000 + i * 5)]));
  const headActivity = new Map([['SRC', { n: 40, spanSec: 86400 }]]);
  const g = buildGroups({ roles: R, funding, sweeps: new Map(), L, launchT: 1500, headActivity });
  assert.equal(g[0].level, 'likely');
  assert.equal(g[0].burst, 5);
});

test('withdrawals from a very busy source, even forwarded through relays, link nobody', () => {
  // an exchange hot wallet: people withdraw and forward the same amount to a trading wallet
  const ws = ['A', 'B', 'C', 'D', 'E'];
  const R = roles(ws.map(w => [w, ['early']]));
  const funding = new Map(ws.map((w, i) => [w, fund('CEX', ['r' + i], 1000 + i * 5)]));
  const headActivity = new Map([['CEX', { n: 1000, spanSec: 4447 }]]);
  assert.deepEqual(buildGroups({ roles: R, funding, sweeps: new Map(), L, launchT: 1500, headActivity }), []);
});

test('the small-wallet estimate is a lower bound over the whole sample: a wallet with no funder found counts as not linked', () => {
  const groups = [{ id: 'G1', level: 'proven', addresses: ['HUB', 'A'] }];
  const funding = new Map([['v1', fund('HUB', ['q'])], ['v2', fund('ELSE')], ['v3', fund('ELSE', ['A'])], ['v4', { main: null }]]);
  const v = volumeEstimate({ volume: { activeStart: 0, activeEnd: 10, population: ['v1', 'v2', 'v3', 'v4', 'v5', 'v6', 'v7', 'v8'], sample: ['v1', 'v2', 'v3', 'v4'] }, funding, groups, L: { rows: [] } });
  assert.equal(v.sampleSize, 4);
  assert.equal(v.fundingFound, 3);
  // 2 of the 4 sampled (not 2 of the 3 whose funder was found): 4 of the 8, never 5
  assert.equal(v.sampled, 4);
  assert.equal(v.rangeBase, 4);
  assert.equal(v.linked, 2);
  assert.equal(v.estimate, 4);
  assert.equal(v.sharePct, 50);
  assert.equal(v.testable, true);
  // none linked: no bound, the range is over the wallets whose funder was found
  const none = volumeEstimate({ volume: { activeStart: 0, activeEnd: 10, population: ['v1', 'v2', 'v3', 'v4', 'v5', 'v6', 'v7', 'v8'], sample: ['v1', 'v2', 'v3', 'v4'] }, funding, groups: [{ id: 'G1', level: 'proven', addresses: ['ZZZ'] }], L: { rows: [] } });
  assert.deepEqual([none.linked, none.estimate, none.rangeBase, none.sampled], [0, 0, 3, 4]);
});

test('with no proven or likely group the small-wallet share is not testable', () => {
  const funding = new Map([['v1', fund('HUB')], ['v2', { main: null }]]);
  const v = volumeEstimate({ volume: { activeStart: 0, activeEnd: 10, population: ['v1', 'v2', 'v3'], sample: ['v1', 'v2'] }, funding, groups: [{ id: 'G1', level: 'weak', addresses: ['HUB'] }], L: { rows: [] } });
  assert.equal(v.testable, false);
  assert.equal(v.fundingFound, 1);
  assert.equal(v.linked, null);
  assert.equal(v.estimate, null);
  assert.equal(v.ciLow, null);
});

test('a traced wallet with no funding of its own can still join a group as a funder', () => {
  // OLD has no inflow before its buy but paid A and B; it must not crash the grouping
  const R = roles([['OLD', ['early']], ['A', ['early']], ['B', ['early']]]);
  const funding = new Map([['OLD', { main: null }], ['A', fund('OLD')], ['B', fund('OLD')]]);
  const g = buildGroups({ roles: R, funding, sweeps: new Map(), L, launchT: 1500, activity: new Map([['OLD', { n: 12, spanSec: 9e5 }]]) });
  assert.equal(g.length, 1);
  assert.equal(g[0].members.length, 3);
  assert.equal(g[0].head, 'OLD');
  assert.equal(g[0].fundedBeforeLaunch, 2);
});

test('a source whose activity could not be checked is not an ordinary wallet: it links nobody', () => {
  const ws = ['A', 'B', 'C', 'D', 'E'];
  const R = roles(ws.map(w => [w, ['early']]));
  const funding = new Map(ws.map((w, i) => [w, fund('SRC', ['r' + i], 1000 + i * 5)]));
  // the lookup failed (null), or was never made (missing)
  for (const headActivity of [new Map([['SRC', null]]), new Map()]) {
    assert.deepEqual(buildGroups({ roles: R, funding, sweeps: new Map(), L, launchT: 1500, headActivity }), []);
  }
  // checked and quiet, the same funding is likely (5 relay funded wallets)
  const g = buildGroups({ roles: R, funding, sweeps: new Map(), L, launchT: 1500, activity: new Map([['SRC', { n: 50, spanSec: 86400 }]]) });
  assert.equal(g[0].level, 'likely');
  assert.equal(g[0].headBusy, false);
});

test('the round trip still proves a group whose source activity is unknown', () => {
  const R = roles([['A', ['early']], ['B', ['early']], ['C', ['dumper']]]);
  const funding = new Map([['A', fund('HUB', ['r1'])], ['B', fund('HUB', ['r2'])], ['C', fund('HUB', ['r3'])]]);
  const back = w => ({ outs: [{ dest: 'HUB', relays: [], sol: 2, time: 3000, sig: 'o' + w }] });
  const g = buildGroups({ roles: R, funding, sweeps: new Map(['A', 'B', 'C'].map(w => [w, back(w)])), L, launchT: 1500, headActivity: new Map([['HUB', null]]) });
  assert.equal(g[0].level, 'proven');
});

test('a head is measured at its earliest funding transfer, and ties go to the first address', () => {
  const R = roles([['A', ['early']], ['B', ['early']]]);
  const funding = new Map([['A', { main: { source: 'Y', relays: [], sol: 1, time: 900, sig: 'sa', slot: 9, lagToBuy: 5 } }], ['B', { main: { source: 'X', relays: [{ relay: 'A' }], sol: 1, time: 800, sig: 'sb', slot: 8, sourceSig: 'sx', sourceSlot: 7, sourceTime: 700, lagToBuy: 5 } }]]);
  // B was paid through A, itself a traced wallet: A is B's funder, and A must be checked first
  assert.deepEqual(buildGroups({ roles: R, funding, sweeps: new Map(), L, launchT: 1500 }), []);
  const g = buildGroups({ roles: R, funding, sweeps: new Map(), L, launchT: 1500, activity: new Map([['A', { n: 5, spanSec: 9e5 }]]) });
  assert.equal(g[0].head, 'A');
  assert.equal(g[0].level, 'weak');
  assert.deepEqual(g[0].members, ['A', 'B']);
  // two quiet funders of two wallets each: the head is the one measured first; ties go to the first address
  const R2 = roles([['P', ['early']], ['Q', ['early']]]);
  const f2 = new Map([['P', { main: { source: 'X', relays: [], sol: 1, time: 800, sig: 'sb', slot: 8, sourceSig: 'sx', sourceSlot: 7, sourceTime: 700, lagToBuy: 5 } }], ['Q', { main: { source: 'X', relays: [], sol: 1, time: 900, sig: 'sq', slot: 9, lagToBuy: 5 } }]]);
  const g2 = buildGroups({ roles: R2, funding: f2, sweeps: new Map(), L, launchT: 1500, activity: new Map([['X', { n: 5, spanSec: 9e5 }]]) });
  assert.equal(g2[0].head, 'X');
  assert.deepEqual(g2[0].headRef, { sig: 'sx', slot: 7, t: 700 });
});

// Section: findings and verdict
const DAY = Date.parse('2026-12-03T00:00:00Z') / 1000;
const hms = s => { const [h, m, x] = s.split(':').map(Number); return DAY + h * 3600 + m * 60 + x; };
const burst = (start, afterPeak, o = {}) => ({ start, end: start, sellers: [1, 2, 3, 4, 5].map(i => ({ w: 'S' + i, tok: 1e6, sol: 2, usd: 200, sigs: ['sig' + i] })), tok: 5e6, sol: 10, usd: 1000, mcapBefore: 50000, mcapAfter: 20000, afterSource: 'minute_after', afterLagSec: null, afterPeak, trades: 5, anomalousTrades: 0, anomalousSol: 0, ...o });
function kase(o = {}) {
  return {
    token: { mint: 'M', developer: 'DEV' },
    window: { from: hms('00:00:00'), to: hms('23:00:00'), hours: 23 },
    market: { launchT: hms('00:01:00'), launchSource: 'create_tx', supply: 1e9, earlyEnd: hms('00:11:00'), peak: { t: hms('18:00:00'), mcap: 9e4 }, drawdownPct: 90, bursts: [] },
    groups: [],
    dev: { addr: 'DEV', how: 'create_signer', createSig: 'CREATE', createT: hms('00:01:00'), feeRecipient: 'DEV', funding: null, feeClaims: [], feeClaimsComplete: true, sweep: { complete: true, lastTime: hms('22:00:00'), txsChecked: 40 } },
    volume: null,
    dataQuality: { burstAnomalousTrades: 0, traceFailures: { funding: 0, sweep: 0, skipped: 0, skippedFunding: 0, skippedSweep: 0, selected: 50, candidateHeads: 2, unknownHeads: 0 } },
    wallets: {}, solUsdNow: 100, limits: [],
    ...o,
  };
}
const find = (c, id) => writeFindings(c).find(f => f.id === id);

test('times in finding texts carry their date; within one UTC day only the first does', () => {
  const c = kase({ market: { ...kase().market, bursts: [burst(hms('17:50:09'), false), burst(hms('18:20:00'), true)] } });
  const pre = find(c, 'dump_0'), dump = find(c, 'dump_1');
  assert.match(pre.text, /^At Dec 3 17:50:09 UTC /);
  assert.match(pre.text, /before the peak market cap at 18:00:00 UTC, so it is not the crash/);
  assert.match(dump.text, /^At Dec 3 18:20:00 UTC /);
  assert.doesNotMatch(dump.text, /before the peak/);
  // a window over two days: every time names its day
  const c2 = kase({ window: { from: hms('12:00:00'), to: hms('12:00:00') + 86400 }, market: { ...kase().market, bursts: [burst(hms('17:50:09'), false)] } });
  assert.match(find(c2, 'dump_0').text, /At Dec 3 17:50:09 UTC .* peak market cap at Dec 3 18:00:00 UTC/);
});

test('a dump judged by the next trade says how long after it came', () => {
  const c = kase({ market: { ...kase().market, bursts: [burst(hms('18:20:00'), true, { afterSource: 'next_trade', afterLagSec: 180 })] } });
  assert.match(find(c, 'dump_0').text, /at the next ordinary trade, 3 min later\./);
});

test('creator fees read to the end are a total; a cut-off read says at least', () => {
  const claims = [{ sol: 2.22, time: hms('01:00:30'), sig: 'c1' }, { sol: 0.5, time: hms('02:00:00'), sig: 'c2' }];
  const full = find(kase({ dev: { ...kase().dev, feeClaims: claims } }), 'creator_fees');
  assert.match(full.text, /claimed 2\.72 SOL of creator fees in 2 claims; the first, 2\.22 SOL, at Dec 3 01:00:30 UTC/);
  assert.equal(full.numbers.complete, true);
  const cut = find(kase({ dev: { ...kase().dev, feeClaims: claims, feeClaimsComplete: false, sweep: { complete: false, lastTime: hms('09:15:00') } } }), 'creator_fees');
  assert.match(cut.text, /claimed at least 2\.72 SOL of creator fees in 2 or more claims/);
  assert.match(cut.text, /read up to 09:15:00 UTC/);
  assert.equal(cut.numbers.complete, false);
});

test('a pump.fun fee claim says it can hold fees of the creator\'s other tokens', () => {
  const claims = [{ sol: 0.15, time: hms('01:58:01'), sig: 'c1' }];
  const pump = find(kase({ token: { mint: 'M', developer: 'DEV', isPump: true }, dev: { ...kase().dev, feeClaims: claims } }), 'creator_fees');
  assert.match(pump.text, /claimed 0\.15 SOL of creator fees at Dec 3 01:58:01 UTC\. On pump\.fun one claim collects the creator fees of every token that names the wallet as its creator/);
  const other = find(kase({ dev: { ...kase().dev, feeClaims: claims } }), 'creator_fees');
  assert.doesNotMatch(other.text, /pump\.fun/);
  const dev = { ...kase().dev, feeRecipient: 'FEE', feeRecipientSweep: { complete: true, txsChecked: 12, lastTime: hms('20:00:00'), feeClaims: [{ sol: 1.5, time: hms('19:00:00'), sig: 'f1' }] } };
  assert.match(find(kase({ token: { mint: 'M', developer: 'FEE', isPump: true }, dev }), 'fee_recipient').text, /On pump\.fun one claim collects/);
});

test('a fee recipient other than the creator gets its own finding', () => {
  const dev = { ...kase().dev, feeRecipient: 'FEE', feeRecipientSweep: { complete: true, txsChecked: 12, lastTime: hms('20:00:00'), feeClaims: [{ sol: 1.5, time: hms('19:00:00'), sig: 'f1' }] } };
  const f = find(kase({ dev }), 'fee_recipient');
  assert.match(f.text, /CoinGecko lists FEE as the creator fee recipient, a different wallet from the creator DEV/);
  assert.match(f.text, /claimed 1\.5 SOL/);
  assert.equal(find(kase(), 'fee_recipient'), undefined);
});

test('an older token states its creation date as a fact', () => {
  const c = kase({ market: { ...kase().market, launchT: Date.parse('2025-09-25T05:10:00Z') / 1000, earlyEnd: null } });
  const f = find(c, 'created_before_window');
  assert.equal(f.level, 'fact');
  assert.match(f.text, /^The token was created on Sep 25 2025 05:10:00 UTC by DEV, \d+ days before the analysed window, which runs from Dec 3 00:00:00 UTC to 23:00:00 UTC\./);
});

test('without the creator the case is inconclusive and says why', () => {
  const c = kase({ dev: null, market: { ...kase().market, bursts: [burst(hms('18:20:00'), true)] } });
  assert.deepEqual(missingEvidence(c), ["the token's creator could not be identified"]);
  const v = verdictFor(c);
  assert.equal(v.level, 'inconclusive');
  assert.equal(v.label, "Inconclusive: the token's creator could not be identified");
  assert.ok(find(c, 'dev_unknown'));
  assert.match(find(c, 'no_group').text, /the check is incomplete/);
});

test('more than a fifth of the traces failing makes the case inconclusive; a fifth does not', () => {
  const tf = n => ({ ...kase().dataQuality, traceFailures: { ...kase().dataQuality.traceFailures, funding: n - 2, skippedFunding: 2 } });
  assert.equal(verdictFor(kase({ dataQuality: tf(10) })).level, 'none');
  const v = verdictFor(kase({ dataQuality: tf(11) }));
  assert.equal(v.level, 'inconclusive');
  assert.equal(v.label, 'Inconclusive: 11 of 50 wallet traces failed or were skipped');
  assert.ok(find(kase({ dataQuality: tf(11) }), 'trace_gaps'));
});

test('when every shared funder is unknown the case is inconclusive', () => {
  const dq = { ...kase().dataQuality, traceFailures: { ...kase().dataQuality.traceFailures, candidateHeads: 2, unknownHeads: 2 } };
  assert.equal(verdictFor(kase({ dataQuality: dq })).label, 'Inconclusive: the activity of all 2 shared funders could not be checked');
});

test('a proven group stays proven even when some evidence is missing', () => {
  const g = { level: 'proven', devIn: true, members: ['DEV', 'A', 'B'], crashSellers: 2, roleCount: { dumper: 4 } };
  const v = verdictFor(kase({ dev: null, groups: [g] }));
  assert.equal(v.level, 'proven');
  assert.equal(v.label, 'Coordinated rug: the dev and 2 other wallets are one operator, and 2 of them sold in the crash');
});

test('only a burst at or after the peak makes a crash a signal', () => {
  const pre = kase({ market: { ...kase().market, bursts: [burst(hms('17:50:09'), false)] } });
  const v = verdictFor(pre);
  assert.equal(v.level, 'none');
  assert.equal(v.label, 'Crash without a lasting burst of selling after the peak; no coordinated group found in the wallets checked');
  const post = kase({ market: { ...kase().market, bursts: [burst(hms('17:50:09'), false), burst(hms('18:20:00'), true)] } });
  assert.equal(verdictFor(post).level, 'signal');
  assert.equal(verdictFor(post).label, 'Crash with a burst of selling; no link found among its 5 sellers (funding found for none of the 5)');
  // a burst after the peak that was bought back within 10 minutes is not the crash either
  const back = kase({ market: { ...kase().market, bursts: [burst(hms('18:20:00'), true, { boughtBack: true, mcapLater: 60000 })] } });
  assert.equal(verdictFor(back).level, 'none');
  assert.match(find(back, 'dump_0').text, /the selling was bought back, so this is not counted as the dump/);
});

test('the small-wallet finding says not testable when there is no group to test against', () => {
  const volume = { activeStart: hms('01:00:00'), activeEnd: hms('03:00:00'), population: 127, sampleSize: 60, fundingFound: 10, sampled: 10, testable: false, linked: null, estimate: null, ciLow: null, ciHigh: null, smallWalletVolumePct: 12.5, linkedWallets: [] };
  const f = find(kase({ volume }), 'fake_volume');
  assert.match(f.text, /Funding was found for 10 of 60 randomly sampled wallets, but with no proven or likely group there is nothing to test them against, so the share is not testable\./);
  assert.match(f.text, /between Dec 3 01:00:00 UTC and 03:00:00 UTC/);
});

// Section: Stage B: links in groups, levels per source, findings at the group's level
const quiet = (...addrs) => new Map(addrs.map(a => [a, { n: 20, spanSec: 9e5 }]));
const link = (kind, a, b, level = 'proven', sig = 'L' + kind + a + b) => ({ kind, level, a, b, sig, slot: 10, t: 900, note: `${kind} ${a} ${b}` });

test('two wallets that signed one transaction are a proven group with a link head and no funder', () => {
  const R = roles([['DEV', ['dev']], ['A', ['top_profit']], ['B', ['early']]]);
  const g = buildGroups({ roles: R, funding: new Map(), L, launchT: 1500, links: [link('cosign', 'DEV', 'A')] });
  assert.equal(g.length, 1);
  assert.equal(g[0].level, 'proven');
  assert.deepEqual(g[0].members, ['DEV', 'A']);
  assert.equal(g[0].head, 'DEV');
  assert.equal(g[0].headKind, 'link');
  assert.deepEqual(g[0].links, { cosign: 1, bundle: 0, adjacent: 0, delegate: 0, token_transfer: 0, fee_share: 0, common_exit: 0, sol_transfer: 0, lockstep: 0 });
  assert.deepEqual(g[0].sources, []);
  assert.match(g[0].why.join('; '), /1 pair of wallets signed the same transaction/);
});

test('a group joined by a likely link is likely, and its proven part is the core', () => {
  const R = roles([['A', ['early']], ['B', ['early']], ['C', ['early']]]);
  const g = buildGroups({ roles: R, funding: new Map(), L, launchT: 1500, links: [link('cosign', 'A', 'B'), link('adjacent', 'B', 'C', 'likely')] });
  assert.equal(g[0].level, 'likely');
  assert.deepEqual(g[0].core, ['A', 'B']);
  assert.match(g[0].why.join('; '), /the tie between 2 of them is proven/);
  // a likely link alone between two wallets makes a likely group without a core
  const g2 = buildGroups({ roles: R, funding: new Map(), L, launchT: 1500, links: [link('adjacent', 'B', 'C', 'likely')] });
  assert.equal(g2[0].level, 'likely');
  assert.equal(g2[0].core, null);
});

test('a busy source links nobody, but the wallets it funded through relays that sent SOL back are proven', () => {
  const R = roles([['A', ['early']], ['B', ['early']], ['C', ['dumper']], ['D', ['early']]]);
  const funding = new Map([['A', fund('HOT', ['r1'])], ['B', fund('HOT', ['r2'])], ['C', fund('HOT', ['r3'])], ['D', fund('HOT')]]);
  const back = w => ({ outs: [{ dest: 'HOT', relays: [], sol: 2, time: 3000, sig: 'o' + w }] });
  const busy = new Map([['HOT', { n: 1000, spanSec: 600 }]]);
  const g = buildGroups({ roles: R, funding, sweeps: new Map(['A', 'B', 'C'].map(w => [w, back(w)])), L, launchT: 1500, activity: busy });
  assert.equal(g.length, 1);
  assert.equal(g[0].level, 'proven');
  assert.deepEqual([...g[0].members].sort(), ['A', 'B', 'C']); // D, paid straight from the busy source, is not tied
  assert.equal(g[0].sources[0].busy, true);
  // without the SOL sent back the busy source ties nobody
  assert.deepEqual(buildGroups({ roles: R, funding, sweeps: new Map(), L, launchT: 1500, activity: busy }), []);
});

test('a sampled wallet joins a group through a link or as a funder, never on its own', () => {
  const R = roles([['A', ['early']], ['S', ['volume_sample']], ['T', ['volume_sample']], ['U', ['volume_sample']]]);
  const g = buildGroups({ roles: R, funding: new Map([['T', fund('Q')], ['U', fund('Q')]]), L, launchT: 1500, activity: quiet('Q'), links: [link('token_transfer', 'S', 'A')] });
  assert.equal(g.length, 1);
  assert.deepEqual([...g[0].members].sort(), ['A', 'S']);
  assert.equal(g[0].links.token_transfer, 1);
  // a sampled funder of a traced wallet is part of the grouping (B4: FrpMBx funded by a sampled wallet)
  const R2 = roles([['A', ['dumper']], ['B', ['dumper']], ['F', ['volume_sample']]]);
  const g2 = buildGroups({ roles: R2, funding: new Map([['A', fund('F')], ['B', fund('F')]]), L, launchT: 1500, activity: quiet('F') });
  assert.deepEqual([...g2[0].members].sort(), ['A', 'B', 'F']);
});

test('a funder that bought in the same slot as two wallets it funded is likely, and the head says it bought', () => {
  const R = roles([['A', ['early']], ['B', ['early']]]);
  const Lb = { ...L, wallets: new Map([['X', { firstBuy: { slot: 77, sig: 'bx' } }], ['A', { firstBuy: { slot: 77 } }], ['B', { firstBuy: { slot: 77 } }]]) };
  const funding = new Map([['A', fund('X', [], 100)], ['B', fund('X', [], 5000)]]);
  const g = buildGroups({ roles: R, funding, L: Lb, launchT: 1500, activity: quiet('X') });
  assert.equal(g[0].level, 'likely');
  assert.equal(g[0].head, 'X');
  assert.match(g[0].why[0], /the funder X bought this token itself, in the same slot as 2 of the wallets it funded/);
  assert.equal(g[0].sources[0].buySlot, 77);
  assert.equal(g[0].sources[0].boughtSameSlot, 2);
});

test('three wallets paid the same amount within a minute by one quiet wallet are likely; different amounts are weak', () => {
  const R = roles([['A', ['early']], ['B', ['early']], ['C', ['early']]]);
  const same = new Map(['A', 'B', 'C'].map((w, i) => [w, fund('Q', [], 1000 + i * 10)]));
  assert.equal(buildGroups({ roles: R, funding: same, L, launchT: 1500, activity: quiet('Q') })[0].level, 'likely');
  const diff = new Map(['A', 'B', 'C'].map((w, i) => [w, { main: { ...fund('Q', [], 1000 + i * 10).main, sol: 1 + i } }]));
  assert.equal(buildGroups({ roles: R, funding: diff, L, launchT: 1500, activity: quiet('Q') })[0].level, 'weak');
});

test('a weak shared funder never attaches wallets to a stronger group', () => {
  const R = roles([['A', ['early']], ['B', ['early']], ['C', ['early']], ['D', ['early']]]);
  const funding = new Map([['A', fund('Q', [], 100)], ['C', fund('Q', [], 900)]]);
  const g = buildGroups({ roles: R, funding, L, launchT: 1500, activity: quiet('Q'), links: [link('cosign', 'A', 'B')] });
  assert.equal(g.length, 1);
  assert.deepEqual(g[0].members, ['A', 'B']);
  // with two wallets left over, they form their own weak group
  const f2 = new Map([['A', fund('Q', [], 100)], ['C', fund('Q', [], 900)], ['D', fund('Q', [], 2000)]]);
  const g2 = buildGroups({ roles: R, funding: f2, L, launchT: 1500, activity: quiet('Q'), links: [link('cosign', 'A', 'B')] });
  assert.deepEqual(g2.map(x => [x.level, x.members.join(',')]), [['proven', 'A,B'], ['weak', 'C,D']]);
});

const grp = (o = {}) => ({
  id: 'G1', head: 'HUB', headKind: 'funder', level: 'likely', why: ['5 wallets were funded by HUB within 60 seconds'],
  members: ['S1', 'S2', 'S3', 'S4', 'S5'], addresses: ['HUB', 'S1', 'S2', 'S3', 'S4', 'S5'], devIn: false,
  roleCount: { dumper: 5 }, links: { cosign: 0, bundle: 0, adjacent: 0, delegate: 0, token_transfer: 0 }, core: null,
  sources: [{ addr: 'HUB', level: 'likely', wallets: 5, relayFunded: 0, returned: 0, burst: 5, sameAmount: 5, busy: false, buySlot: null, boughtSameSlot: null }],
  relayFunded: 0, burst: 5, fundedBeforeLaunch: 5, medianLagToBuy: 60, returned: [], feeSol: 0, totalTakeSol: 1,
  trading: { solIn: 1, solOut: 2, netSol: 1, peakEarlyPct: 12, peakEarlyT: hms('00:05:00'), heldAtMigrationPct: null, burstSells: [{ wallets: 5 }] },
  ...o,
});

test('findings about a likely group carry its level, never a hard coded proven', () => {
  const c = kase({ groups: [grp()], market: { ...kase().market, bursts: [burst(hms('18:20:00'), true)] } });
  const F = writeFindings(c);
  const by = id => F.find(f => f.id === id);
  assert.equal(by('operator_group').level, 'likely');
  assert.equal(by('launch_control').level, 'likely');
  assert.equal(by('dump_0').level, 'likely');
  assert.equal(by('group_pnl').level, 'likely');
  for (const id of ['operator_group', 'launch_control', 'dump_0', 'group_pnl']) assert.equal(by(id).group, 'G1');
  assert.match(by('dump_0').text, /5 of these sellers belong to group G1\./);
  assert.match(by('group_pnl').text, /wallets outside the group that the same funder paid .* are not netted/);
  assert.equal(verdictFor(c).level, 'likely');
});

test('a link group names its links, its head is a wallet, and each kind of link gets a finding', () => {
  const g = grp({ level: 'proven', head: 'DEV', headKind: 'link', members: ['DEV', 'A'], addresses: ['A', 'DEV'], devIn: true, crashSellers: 1, sources: [], why: ['1 pair of wallets signed the same transaction'], links: { cosign: 1, bundle: 0, adjacent: 0, delegate: 0, token_transfer: 0 }, fundedBeforeLaunch: null, medianLagToBuy: null, burst: 0 });
  const links = [{ ...link('cosign', 'DEV', 'A'), group: 'G1' }, { ...link('token_transfer', 'A', 'OUT'), group: null }];
  const c = kase({ groups: [g], links });
  const F = writeFindings(c);
  const op = F.find(f => f.id === 'operator_group');
  assert.equal(op.title, '2 wallets tied on chain');
  assert.match(op.text, /^The 2 wallets of group G1 are tied to each other on chain, not through a shared funder\. On-chain links between them: 1 pair of wallets that signed one transaction together\. The dev wallet is one of them\./);
  assert.doesNotMatch(op.text, /Median time/);
  assert.deepEqual(op.evidence.map(e => e.label), ['dev wallet', 'signed together: DEV and A']);
  const cos = F.find(f => f.id === 'link_cosign');
  assert.equal(cos.level, 'proven');
  assert.equal(cos.group, 'G1');
  assert.match(cos.text, /^Found on chain: 1 pair of wallets that signed one transaction together\. cosign DEV A It joins wallets of group G1\.$/);
  const tt = F.find(f => f.id === 'link_token_transfer');
  assert.equal(tt.group, undefined);
  assert.equal(tt.evidence[0].sig, 'Ltoken_transferAOUT');
  assert.equal(verdictFor(c).label, 'Coordinated rug: the dev and 1 other wallet are one operator, and one of them sold in the crash');
  // a group without the dev decides the verdict only when it mattered to the token
  const aside = verdictFor(kase({ groups: [{ ...g, devIn: false, material: false, crashSellers: 0 }] }));
  assert.equal(aside.level, 'none');
  // the group found is named, and never beside "no coordinated group found"
  assert.equal(aside.label, 'Crash without a burst of selling; group G1 (2 tied wallets) is not tied to the dev or the crash');
  const crashG = { ...g, devIn: false, material: true, crashSellers: 3, members: ['A', 'B', 'C', 'D'] };
  assert.deepEqual(verdictFor(kase({ groups: [crashG] })), { level: 'proven', label: 'One operator controlled 4 wallets, and 3 of them sold in the crash', crashed: true });
  const launchG = { ...crashG, crashSellers: 0, trading: { ...g.trading, peakEarlyPct: 12 } };
  assert.equal(verdictFor(kase({ groups: [launchG] })).label, 'One operator controlled 4 wallets that held 12% of the supply at launch');
  assert.equal(verdictFor(kase({ groups: [{ ...crashG, level: 'likely' }] })).label, 'Likely one operator behind 4 wallets, 3 of which sold in the crash');
});

test('the dev funding is a fact unless the dev is in a group, and a busy payer is named as such', () => {
  const funding = { main: { source: 'CEX', relays: [], sol: 2, time: hms('00:00:00'), sig: 'df' } };
  const dev = { ...kase().dev, funding, fundingActivity: [{ addr: 'CEX', n: 1000, spanSec: 4440, busy: true }] };
  const f = find(kase({ dev }), 'dev_funding');
  assert.equal(f.level, 'fact');
  assert.match(f.text, /received 2 SOL from CEX, 60 s before the token was created\. CEX was a very busy address when it paid \(1,000 transactions in 74 min\), like an exchange or a payment service, so this payment ties the dev to no other wallet\.$/);
  assert.equal(f.numbers.busyFunderWallets, 1);
  const inGroup = find(kase({ dev, groups: [grp({ devIn: true, level: 'proven' })] }), 'dev_funding');
  assert.equal(inGroup.level, 'proven');
  assert.equal(inGroup.group, 'G1');
  assert.match(inGroup.text, /The dev wallet belongs to group G1 \(proven\)\./);
});

test('no group: the finding says what was tested and names the busy funders that link nobody', () => {
  const c = kase({ busyFunders: [{ addr: 'CEX', wallets: 7, activity: { n: 1000, spanSec: 600, busy: true } }], dataQuality: { ...kase().dataQuality, jitoLookups: 3 } });
  const f = find(c, 'no_group');
  assert.equal(f.title, 'No coordinated group found');
  assert.match(f.text, /^None of the traced wallets signed a transaction together, landed in one Jito bundle or were placed right after the create transaction, sold or moved tokens for each other, sent their SOL to each other or to the same quiet address after selling, traded in the same slots again and again, or share a funding source that meets the rules/);
  assert.match(f.text, /1 shared funding address was a very busy address \(an exchange or a service pays many people\) and links nobody: CEX \(7 traced wallets, 1,000 transactions in 10 min\)\./);
  assert.equal(f.numbers.busyFunderWallets, 1);
  // without a Jito check the bundle part is not claimed
  assert.doesNotMatch(find(kase(), 'no_group').text, /Jito/);
});

test('the dev group comes first, then groups of 3 or more, then lone pairs', () => {
  const R = roles([['DEV', ['dev']], ['S1', ['first_slots']], ['P', ['early']], ['Q', ['early']]]);
  const links = [link('adjacent', 'DEV', 'S1', 'likely'), link('token_transfer', 'P', 'Q')];
  const g = buildGroups({ roles: R, funding: new Map(), L, launchT: 1500, links });
  assert.deepEqual(g.map(x => [x.id, x.level, x.members.join(',')]), [['G1', 'likely', 'DEV,S1'], ['G2', 'proven', 'P,Q']]);
});

test('a likely dev group comes before a proven group of others', () => {
  const R = roles([['DEV', ['dev']], ['S1', ['first_slots']], ['P', ['early']], ['Q', ['early']], ['X', ['early']]]);
  const links = [link('adjacent', 'DEV', 'S1', 'likely'), link('cosign', 'P', 'Q'), link('cosign', 'Q', 'X')];
  const g = buildGroups({ roles: R, funding: new Map(), L, launchT: 1500, links });
  assert.deepEqual(g.map(x => [x.level, x.devIn]), [['likely', true], ['proven', false]]);
});

// Section: Part 1 audit fixes: held at migration, crash seller count, labels naming every group

import { crashSellersOf, busyAll } from '../src/engine/analyze.mjs';

test('Blep: tokens passed between members are not counted twice in what the group held at migration', () => {
  // 7cWpF6 bought 81,367,200 tokens and passed them to 3tWyvm (not in CoinGecko's rows), which sold them
  const R = roles([['7cWpF6', ['early']], ['3tWyvm', ['early']]]);
  const rows = [
    { t: 1600, slot: 1, sig: 'b', w: '7cWpF6', side: 'buy', tok: 81367200, sol: 3 },
    { t: 1700, slot: 2, sig: 's', w: '3tWyvm', side: 'sell', tok: 81367200, sol: 3 },
  ];
  const LL = { ...L, rows, migrationT: 1800, earlyEnd: 1800, wallets: new Map(), bursts: [], cliffs: [] };
  const g = buildGroups({ roles: R, funding: new Map(), L: LL, launchT: 1500, links: [link('cosign', '7cWpF6', '3tWyvm')] });
  // the sum over the group is 0, never 8.1% + 0 (the tokens counted twice); but one member's own trades
  // still hold some, so what the group held is not known: no figure, never a measured 0%
  assert.equal(g[0].trading.heldAtMigrationPct, null);
  assert.equal(g[0].trading.heldAtMigrationUnclear, true);
  assert.ok(Math.abs(g[0].trading.peakEarlyPct - 8.13672) < 1e-6);
});

test('Blep: a group that sold all it bought before migration is not said to still hold at least 0%', () => {
  const g = grp({ id: 'G1', level: 'likely', trading: { solIn: 1, solOut: 1, netSol: 0, peakEarlyPct: 30.26, peakEarlyT: hms('00:02:00'), heldAtMigrationPct: 0, burstSells: [] } });
  const f = find(kase({ groups: [g] }), 'launch_control');
  assert.match(f.text, /held at least 30\.3% of the supply at once .*, but by their own buys and sells held none of it when the token left the bonding curve\./);
  assert.doesNotMatch(f.text, /still held at least 0%/);
  const g2 = grp({ id: 'G1', level: 'likely', trading: { solIn: 1, solOut: 1, netSol: 0, peakEarlyPct: 93.81, peakEarlyT: hms('00:02:00'), heldAtMigrationPct: 79.31, burstSells: [] } });
  assert.match(find(kase({ groups: [g2] }), 'launch_control').text, /and still held at least 79\.3% when the token left the bonding curve\./);
});

test('QTERM: one crash seller count everywhere: every net seller of a cliff after the peak counts, not only its ten biggest', () => {
  const sellers = Array.from({ length: 14 }, (_, i) => ({ w: 'S' + i, tok: 1, sol: 14 - i, usd: 1, sigs: ['x' + i] }));
  const LL = { bursts: [], cliffs: [{ t: 2000, afterPeak: true, sellers }, { t: 900, afterPeak: false, sellers: [{ w: 'PRE', sol: 1 }] }], peak: { t: 1000 } };
  const members = new Set(['S1', 'S3', 'S11', 'S12', 'S13', 'PRE']);
  assert.deepEqual([...crashSellersOf(LL, members)].sort(), ['S1', 'S11', 'S12', 'S13', 'S3']);
});

test('KNDL: the label names a likely group holding the two biggest burst sellers, and no_group never contradicts other groups', () => {
  const b = burst(hms('18:20:00'), true, { sellers: [
    { w: 'HPaxPj', tok: 1, sol: 14.56, usd: 1, sigs: ['h'] }, { w: 'A98sX7', tok: 1, sol: 13.44, usd: 1, sigs: ['a'] },
    ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13].map(i => ({ w: 'X' + i, tok: 1, sol: 0.59, usd: 1, sigs: ['x' + i] }))], sol: 35.67 });
  const g = (id, level, members, crash, bs) => grp({ id, level, members, addresses: members, crashSellers: crash, material: false, sources: [], roleCount: {}, links: { token_transfer: 1 },
    trading: { solIn: 1, solOut: 1, netSol: 0, peakEarlyPct: 0.1, peakEarlyT: null, heldAtMigrationPct: null, burstSells: [bs] } });
  const groups = [g('G1', 'proven', ['2Aaou1', '7H2EEM'], 1, { wallets: 0, sol: 0 }), g('G2', 'proven', ['3Yg4yz', '5B52w1'], 0, { wallets: 0, sol: 0 }),
    g('G3', 'likely', ['A98sX7', 'HPaxPj'], 2, { wallets: 2, sol: 28.0 })];
  const c = kase({ groups, market: { ...kase().market, bursts: [b] } });
  const v = verdictFor(c);
  assert.equal(v.level, 'signal');
  // short: the rule in full is in the burst's finding
  assert.match(v.label, /group G3 \(likely\) holds 2 of its 15 sellers, with 28 of its 35\.67 SOL, fewer than the 3 crash sellers the rule needs \(78\.5% of its SOL\) \(funding found for none of the 15\)/);
  assert.doesNotMatch(v.label, /no link found among its/);
  // the groups found are never set beside "no coordinated group found"
  assert.match(v.label, /; none of the 3 groups of tied wallets is tied to the dev, and each had fewer than 3 crash sellers$/);
  assert.doesNotMatch(v.label, /no coordinated group found/);
  const ng = find(c, 'no_group');
  // the groups come first, so "Apart from those groups" points back to them
  assert.match(ng.text, /^Groups G1 \(proven, 2 wallets\), G2 \(proven, 2 wallets\) and G3 \(likely, 2 wallets\) are tied on chain/);
  assert.match(ng.text, /1 wallet of group G1 and 2 wallets of group G3 sold in the crash\. Apart from those groups, none of the traced wallets /);
  // the burst the signal names states the label's own words as a sentence
  assert.match(find(c, 'dump_0').text, /Group G3 \(likely\) holds 2 of these 15 sellers, with 28 SOL of the 35\.67 SOL, fewer than the 3 crash sellers the rule needs \(78\.5% of the burst's SOL\); funding was found for none of the 15\.$/);
  assert.doesNotMatch(find(c, 'dump_0').text, /belong to group G3 \(likely\)\./);
  assert.equal(find(c, 'dump_0').numbers.fundingFoundSellers, 0);
  // with no group holding a burst seller the label still says so
  const c2 = kase({ groups: [], market: { ...kase().market, bursts: [b] } });
  assert.match(verdictFor(c2).label, /no link found among its 15 sellers/);
});

test('bundle counts say pairs of wallets, since each bundle link ties two wallets', () => {
  const c = kase({ groups: [grp({ links: { bundle: 4 }, why: ['4 pairs of wallets landed in one Jito bundle'] })], links: [1, 2, 3, 4].map(i => ({ ...link('bundle', 'A', 'B' + i), group: 'G1' })) });
  assert.match(find(c, 'link_bundle').text, /Found on chain: 4 pairs of wallets in one Jito bundle\./);
  assert.match(find(c, 'operator_group').text, /4 pairs of wallets in one Jito bundle/);
});

test('QROK: the create buy read from the chain and a fee claim passed on in the same transaction are both said', () => {
  const DEV = 'EGGuvXireJ5CVbpBpkAFNFeo3x9yBG16P6ztQGcrYP9n', C8 = 'C8DSPJZUB8J7nVh1E8GCC22ZErk16PhZY13snLfUoYr6';
  const dev = { ...kase().dev, addr: DEV, createSig: '3TRe', createBuy: { sig: '3TRe', tok: 793100000, sol: 86.075433807, source: 'chain' },
    trades: { n: 2, tokIn: 793100000, tokOut: 793100000, solIn: 86.075433807, solOut: 3384.7486, netSol: 3298.67, sells: 182, firstBuy: { sig: '3TRe', t: hms('00:01:00') }, lastSell: { sig: 'ls', t: hms('00:10:00') } },
    feeClaims: [{ sol: 95.550916928, time: hms('01:00:00'), sig: '5cq1', paidOut: 95.550916928, kept: 0.017793359, forwarded: [{ to: C8, sol: 95.533118569 }] }] };
  const c = kase({ dev, token: { mint: 'M', developer: DEV, isPump: true } });
  const dt = find(c, 'dev_trades').text;
  assert.match(dt, /bought 793,100,000 tokens \(79\.3% of the supply\) for 86\.08 SOL, starting in its create transaction/);
  assert.match(dt, /CoinGecko lists no trade for its create transaction; the buy in it, 793,100,000 tokens \(79\.3% of the supply\) for 86\.08 SOL including fees, is read from the chain\./);
  const cf = find(c, 'creator_fees');
  assert.match(cf.text, /claimed 95\.55 SOL of creator fees/);
  assert.match(cf.text, /the fee vaults paid out 95\.55 SOL, and in the same transaction the dev wallet sent 95\.53 SOL to C8DSPJZUB8J7nVh1E8GCC22ZErk16PhZY13snLfUoYr6, keeping 0\.02 SOL/);
  assert.match(cf.text, /part of it can come from other tokens/);
});

test('QROK: in creator_fees the first time of the text names its day, the claims passed on after it do not', () => {
  const C8 = 'C8DSPJZUB8J7nVh1E8GCC22ZErk16PhZY13snLfUoYr6';
  const claims = [
    { sol: 95.550916928, time: hms('18:42:00'), sig: '5cq1', paidOut: 95.550916928, kept: 0.017793359, forwarded: [{ to: C8, sol: 95.533118569 }] },
    { sol: 14.38, time: hms('18:53:49'), sig: '5cq2', paidOut: 14.38, kept: 0.001, forwarded: [{ to: C8, sol: 14.379 }] },
  ];
  const dev = { ...kase().dev, feeClaims: claims, feeClaimsComplete: false, sweep: { complete: false, lastTime: hms('19:19:44') } };
  const t = find(kase({ dev, market: { ...kase().market, bursts: [burst(hms('18:36:00'), true)] } }), 'creator_fees').text;
  assert.match(t, /^The dev wallet claimed at least 109\.9 SOL of creator fees in 2 or more claims; the first, 95\.55 SOL, at Dec 3 18:42:00 UTC, 6 min after the crash\. The dev wallet's transactions were read up to 19:19:44 UTC;/);
  assert.match(t, / In the claim at 18:42:00 UTC the fee vaults paid out 95\.55 SOL,.* In the claim at 18:53:49 UTC the fee vaults paid out 14\.38 SOL,/);
  assert.equal((t.match(/Dec 3/g) || []).length, 1);
});

test('busyAll counts every transaction of an address, signed or not', () => {
  assert.equal(busyAll({ n: 1000, spanSec: 6, ownShare: 0 }), true);
  assert.equal(busyAll({ n: 999, spanSec: 6 }), false);
  assert.equal(busyAll({ n: 1000, spanSec: 7 * 3600 }), false);
});

// Section: part 2: missed evidence

test('Blep: a traced wallet that traded this token and funded other traders makes a likely group, as a sol_transfer would', () => {
  const C3 = 'C3DnKz3ZUDRF3664r5XoVsuaYmx5zenVzQez3rjCDwf3', W92 = '92XEuaWSjXWBsHHYWgEsHweozYqFNKMyYFyMh58qdeej', BF = 'BfKHhnkVSzPCdY8fyW4RayqDr7FZXRVLRUHtr3kvAhe1';
  const LW = { ...L, wallets: new Map([[C3, { firstBuy: { slot: 50 } }], [W92, { firstBuy: { slot: 60 } }], [BF, { firstBuy: { slot: 70 } }]]) };
  const funding = new Map([[W92, fund(C3)], [BF, fund(C3)], [C3, fund('ELSEWHERE')]]);
  const R = roles([[C3, ['dumper']], [W92, ['dumper']], [BF, ['early']]]);
  const g = buildGroups({ roles: R, funding, L: LW, launchT: 1500, activity: quiet(C3) });
  assert.equal(g.length, 1);
  assert.equal(g[0].level, 'likely');
  assert.deepEqual([...g[0].members].sort(), [BF, C3, W92].sort());
  assert.ok(g[0].why.some(w => w.startsWith(`2 wallets were funded by ${C3}, a traced wallet that also traded this token`)), g[0].why.join(' | '));
  // one funded wallet is enough, as for one payment between two traders
  const one = buildGroups({ roles: roles([[C3, ['dumper']], [W92, ['dumper']]]), funding: new Map([[W92, fund(C3)]]), L: LW, launchT: 1500, activity: quiet(C3) });
  assert.equal(one[0].level, 'likely');
  // a funder that traded but is not traced stays a weak shared funder
  const R2 = roles([[W92, ['dumper']], [BF, ['early']]]);
  assert.ok(!buildGroups({ roles: R2, funding, L: LW, launchT: 1500, activity: quiet(C3) }).some(x => x.level !== 'weak'));
  // a funder that did not trade this token is not this rule
  const LX = { ...L, wallets: new Map([[W92, { firstBuy: { slot: 60 } }], [BF, { firstBuy: { slot: 70 } }]]) };
  assert.ok(!buildGroups({ roles: R, funding, L: LX, launchT: 1500, activity: quiet(C3) }).some(x => x.level !== 'weak'));
  // nor is a funder that is bot-like by its own turnover (QC: 76qPoJfCBecUsX4yzJw4TFiGvFf7CEJknwzfZGmSJsXv, 262 trades)
  const LB = { ...L, wallets: new Map([[C3, { firstBuy: { slot: 50 }, botLike: true }], [W92, { firstBuy: { slot: 60 } }], [BF, { firstBuy: { slot: 70 } }]]) };
  assert.ok(!buildGroups({ roles: R, funding, L: LB, launchT: 1500, activity: quiet(C3) }).some(x => x.level !== 'weak'));
});

test('SOL sent back in several transfers to the funder counts their total, from the first one', () => {
  const R = roles([['A', ['early']], ['B', ['early']], ['C', ['dumper']]]);
  const funding = new Map([['A', fund('HUB', ['r1'])], ['B', fund('HUB', ['r2'])], ['C', fund('HUB', ['r3'])]]);
  const back = w => ({ outs: [{ to: 'HUB', dest: 'HUB', relays: [], sol: 1, time: 3000, sig: 'o1' + w, count: 2, totalSol: 3, transfers: [{ sig: 'o1' + w, time: 3000, sol: 1 }, { sig: 'o2' + w, time: 3100, sol: 2 }] }] });
  const g = buildGroups({ roles: R, funding, sweeps: new Map(['A', 'B', 'C'].map(w => [w, back(w)])), L, launchT: 1500 });
  assert.equal(g[0].level, 'proven');
  assert.deepEqual(g[0].returned.map(r => [r.w, r.sol, r.count, r.sig, r.time]), [['A', 3, 2, 'o1A', 3000], ['B', 3, 2, 'o1B', 3000], ['C', 3, 2, 'o1C', 3000]]);
});

test('QROK: one unlabelled address that funded most of the volume sample is estimated on its own, never joined to a group', () => {
  const population = Array.from({ length: 100 }, (_, i) => 'v' + i);
  const sample = population.slice(0, 10);
  const funding = new Map([...sample.slice(0, 6).map(w => [w, fund('VB')]), ...sample.slice(6, 8).map(w => [w, fund('HUB')])]);
  const groups = [{ id: 'G1', level: 'likely', addresses: ['HUB', 'A'] }];
  const volume = { activeStart: 0, activeEnd: 10, population, sample };
  const v = volumeEstimate({ volume, funding, groups, L: { rows: [] } });
  assert.equal(v.linked, 2);
  // 2 of the 10 sampled: 20 of the 100 (the 2 wallets with no funder found count as not linked)
  assert.equal(v.estimate, 20);
  // over the whole sample of 10: 6 of 10, so 60 of 100 (a lower bound: the 2 wallets with no funder
  // found count as not funded by VB)
  assert.deepEqual([v.sharedFunder.addr, v.sharedFunder.wallets, v.sharedFunder.of, v.sharedFunder.found, v.sharedFunder.estimate], ['VB', 6, 10, 8, 60]);
  assert.ok(v.sharedFunder.ciLow < 60 && v.sharedFunder.ciHigh > 60);
  // a labelled address (an exchange, a service) is not named this way
  assert.equal(volumeEstimate({ volume, funding, groups, L: { rows: [] }, labels: { VB: { name: 'Exchange', kind: 'exchange' } } }).sharedFunder, null);
  // the group's own funder is already counted as linked
  assert.equal(volumeEstimate({ volume, funding, groups: [{ id: 'G1', level: 'likely', addresses: ['VB'] }], L: { rows: [] } }).sharedFunder, null);
  // fewer than SHARED_FUNDER_MIN wallets
  const few = new Map([...sample.slice(0, 4).map(w => [w, fund('VB')])]);
  assert.equal(volumeEstimate({ volume, funding: few, groups, L: { rows: [] } }).sharedFunder, null);
  // an address the caller found busy (or could not check) is not named either
  assert.equal(volumeEstimate({ volume, funding, groups, L: { rows: [] }, funderOk: a => a !== 'VB' }).sharedFunder, null);
  // its earliest funding is the moment its activity is checked
  assert.deepEqual(v.sharedFunder.anchor, { sig: 's', slot: null });
  // the finding names it, with its own estimate
  const f = writeFindings({ token: { mint: 'M' }, window: { from: 0, to: 100, hours: 1 }, market: { launchT: 0, supply: 1e9, earlyEnd: 10, peak: { t: 5 }, drawdownPct: 90, bursts: [], cliffs: [] }, groups: [], links: [], dev: null, volume: v, dataQuality: { traceFailures: { funding: 0, sweep: 0, skipped: 0, selected: 10 } }, wallets: {}, limits: [] }).find(x => x.id === 'fake_volume');
  // "about K (95% range lo to hi), a lower bound": no floor above the bottom of its own range
  assert.match(f.text, /One address, VB, funded 6 of the 10 sampled wallets: about 60 small wallets in total \(95% range \d+ to \d+\), a lower bound, because a sampled wallet whose funder was not found counts as not funded by it\. It carries no known label, was not a very busy address when it paid, and is not in a proven or likely group of this case, so these wallets are not counted as a group's\./);
  assert.doesNotMatch(f.text, /at least about/);
  assert.equal(f.numbers.sharedFunderWallets, 6);
});

// Section: part 3 fixes

import { crashShareOf, describeCliffs, devVaultMix, CRASH_SHARE_MIN } from '../src/engine/analyze.mjs';

test('2FA: one dev group member selling 0.2125 SOL of a 43.37 SOL minute is no "Coordinated rug"; a tiny seller is no crash seller', () => {
  const B = 'BCsc5Z7oPbYW9rEfbrjvJ7uk63WqsLCF8L9Lu4oAQLvq';
  const others = Array.from({ length: 46 }, (_, i) => ({ w: 'X' + i, sol: (43.37 - 0.2125) / 46, usd: 10, tok: 1 }));
  const LL = { bursts: [], cliffs: [{ t: 2000, afterPeak: true, sellers: [{ w: B, sol: 0.2125, usd: 30, tok: 352757 }, ...others] }], peak: { t: 1000 } };
  const set = new Set([B, 'DUST']);
  assert.deepEqual([...crashSellersOf(LL, set)], [B]);
  assert.ok(crashShareOf(LL, set) < 1);
  // a seller under 0.1 SOL and $20 is not a crash seller (probe P7)
  LL.cliffs[0].sellers.push({ w: 'DUST', sol: 0.005, usd: 1, tok: 1 });
  assert.deepEqual([...crashSellersOf(LL, set)], [B]);
  // a relayer's sells are not its own
  assert.deepEqual([...crashSellersOf(LL, set, { exclude: w => w === B })], []);
  const g = grp({ id: 'G1', level: 'proven', devIn: true, members: ['DEV', ...Array.from({ length: 10 }, (_, i) => 'M' + i)], crashSellers: 1, crashSharePct: 0.49, material: true });
  const v = verdictFor(kase({ groups: [g] }));
  assert.equal(v.level, 'proven');
  // a proven tie whose wallets barely sold in the crash says so, so it never reads as a proven dump
  assert.equal(v.label, 'The dev and 10 other wallets are one operator; one of them sold in the crash, under 10% of the selling in each of its falls');
  assert.equal(verdictFor(kase({ groups: [{ ...g, crashSellers: 0, crashSharePct: 0 }] })).label, 'The dev and 10 other wallets are one operator; none of them sold in the crash');
  // no crash: nothing on crash sellers
  assert.equal(verdictFor(kase({ groups: [{ ...g, crashSellers: 0, crashSharePct: 0 }], market: { ...kase().market, drawdownPct: 40 } })).label, 'The dev and 10 other wallets are one operator');
  assert.equal(verdictFor(kase({ groups: [{ ...g, level: 'likely', crashSellers: 0, crashSharePct: 0 }] })).label, 'Likely one operator: the dev and 10 other wallets; none of them sold in the crash');
  const g2 = { ...g, crashSharePct: CRASH_SHARE_MIN };
  assert.match(verdictFor(kase({ groups: [g2] })).label, /^Coordinated rug: the dev and 10 other wallets are one operator, and one of them sold in the crash$/);
});

test('pairs left out because their fee payer could not be checked for sponsoring make a case with no group inconclusive', () => {
  const c = kase({ dataQuality: { ...kase().dataQuality, linksDropped: { sponsorUnchecked: 2 } }, market: { ...kase().market, bursts: [burst(hms('18:20:00'), true)] } });
  assert.ok(missingEvidence(c).some(x => /2 pairs of wallets that signed together could not be used because the fee payer/.test(x)));
  assert.equal(verdictFor(c).level, 'inconclusive');
});

test('PLATO: SOL the dev sent its funder after launching its next token is no money returned', () => {
  // the dev's 63 transfers (6.594 SOL) to CMGxmW came after it created another token: afterLaunch
  const R = roles([['DEV', ['dev']], ['A', ['early']], ['B', ['early']]]);
  const funding = new Map([['DEV', fund('CMGX', ['r0'])], ['A', fund('CMGX', ['r1'])], ['B', fund('CMGX', ['r2'])]]);
  const out = (w, o = {}) => ({ outs: [{ to: 'CMGX', dest: 'CMGX', relays: [], sol: 0.10426, time: 3000, sig: 'o' + w, count: 63, totalSol: 6.594, transfers: [{ sig: 'o' + w, time: 3000, sol: 0.10426 }], ...o }] });
  const g = buildGroups({ roles: R, funding, sweeps: new Map([['DEV', out('DEV', { afterLaunch: { mint: 'NEXT', sig: 'BNQ6', time: 2999 } })]]), L, launchT: 1500, activity: quiet('CMGX') });
  assert.deepEqual(g[0].returned, []);
  // a cut transfer list still counts what it does not list (count and totalSol cover every transfer)
  const cut = buildGroups({ roles: R, funding, sweeps: new Map([['A', out('A', { transfersCut: true, count: 3, totalSol: 0.5, transfers: [{ sig: 'oA', time: 3000, sol: 0.1 }, { sig: 'oA2', time: 3001, sol: 0.1 }] })]]), L, launchT: 1500, activity: quiet('CMGX') });
  const r = cut[0].returned.find(x => x.w === 'A');
  assert.ok(r && Math.abs(r.sol - 0.5) < 1e-9, JSON.stringify(cut[0].returned));
});

test('creator fees: a fee the claim tool takes is a payment out of the claim; passed on is capped by the claim (QTERM, probe P1)', () => {
  const AFG = 'AFG34BAzGGmBwMLKqVUqjQuR9J1TDmfcjAWUpWbct6yT';
  // QTERM 2eocGV: 10.165809689 paid out, 9.911259292 kept, 0.254145242 (2.5%) to AFG34B
  const qterm = [{ sol: 10.165809689, time: hms('01:00:00'), sig: '2eoc', paidOut: 10.165809689, kept: 9.911259292, forwarded: [{ to: AFG, sol: 0.254145242 }] }];
  const f = find(kase({ dev: { ...kase().dev, feeClaims: qterm } }), 'creator_fees');
  assert.match(f.text, new RegExp(`the dev wallet paid 0\\.25 SOL to ${AFG} in the same transaction, 2\\.5% of the 10\\.17 SOL claimed, and kept 9\\.91 SOL\\.`));
  assert.doesNotMatch(f.text, /passed on/);
  assert.equal(f.numbers.passedOnSol, undefined);
  assert.ok(Math.abs(f.numbers.paidOutOfClaimsSol - 0.2541) < 1e-9);
  assert.ok(f.evidence.some(e => e.label === 'paid out of the claim to' && e.addr === AFG));
  // probe P1: a 0.5 SOL claim and 50 SOL of the dev's own sent in the same transaction
  const p1 = [{ sol: 0.5, time: hms('01:00:00'), sig: 'p1', paidOut: 0.5, kept: -49.5, forwarded: [{ to: 'OTHER', sol: 50 }] }];
  const f2 = find(kase({ dev: { ...kase().dev, feeClaims: p1 } }), 'creator_fees');
  assert.match(f2.text, /sent 50 SOL to OTHER, more than the claim, so it also spent SOL of its own\./);
  assert.equal(f2.numbers.passedOnSol, 0.5);
});

test('QROK: a pump.fun claim that can hold other tokens\' fees is booked as "up to" in the group take; launches after the last claim do not count', () => {
  const claims = [{ sol: 95.55, time: hms('18:42:00'), sig: 'c1' }, { sol: 14.38, time: hms('18:53:00'), sig: 'c2' }];
  const launches = [{ mint: 'A', time: hms('17:10:00') }, { mint: 'B', time: hms('18:00:00') }, { mint: '3kQM', time: hms('19:13:00') }];
  const dev = { ...kase().dev, feeClaims: claims, launches, launchesRead: { complete: false, txs: 999 } };
  const c = kase({ dev, token: { mint: 'M', developer: 'DEV', isPump: true }, groups: [grp({ id: 'G1', level: 'likely', devIn: true, feeSol: 109.93, totalTakeSol: 1698.5, trading: { solIn: 1, solOut: 1589.57, netSol: 1588.57, peakEarlyPct: 1, peakEarlyT: null, heldAtMigrationPct: null, burstSells: [] } })] });
  assert.deepEqual(devVaultMix(c), { others: 2, complete: false, mixed: true });
  const cf = find(c, 'creator_fees');
  assert.match(cf.text, /the dev created 2 other pump\.fun tokens before its last claim in the transactions read, and possibly older ones, and their fees go to the same vault\./);
  const pnl = find(c, 'group_pnl');
  assert.match(pnl.text, /plus up to 109\.9 SOL of creator fees \(one pump\.fun claim also collects the fees of the dev's other tokens\): up to 1,698\.5 SOL in total/);
  assert.equal(pnl.numbers.feeUpperBound, true);
  // a dev with no other launch before its last claim and a history read to its start: a plain total
  const solo = kase({ dev: { ...dev, launches: [launches[2]], launchesRead: { complete: true } }, token: { mint: 'M', developer: 'DEV', isPump: true }, groups: c.groups });
  assert.deepEqual(devVaultMix(solo), { others: 0, complete: true, mixed: false });
  assert.match(find(solo, 'group_pnl').text, /, plus 109\.9 SOL of creator fees: 1,698\.5 SOL in total/);
});

test('QROK: the peak at launch and what was held at migration use the same cut; a missing curve or an unclear sum gives no held figure', () => {
  // the create buy (chain row) and the migration in one second; a buy on the new pool in that second
  // came after the migration and counts in neither
  const R = roles([['DEV', ['dev']], ['F', ['early']]]);
  const rows = [
    { t: 1800, slot: 1, sig: 'create', w: 'DEV', side: 'buy', tok: 793100000, sol: 86, source: 'chain' },
    { t: 1800, slot: 1, sig: 'fvg7', w: 'F', side: 'buy', tok: 145000000, sol: 300, pool: 'PUMPSWAP' },
  ];
  // (the early stretch ends at the migration when it comes within 10 minutes of the launch)
  const LL = { ...L, rows, migrationT: 1800, earlyEnd: 1800, curvePool: null, wallets: new Map(), bursts: [], cliffs: [] };
  const g = buildGroups({ roles: R, funding: new Map(), L: LL, launchT: 1800, links: [link('cosign', 'DEV', 'F')] });
  assert.ok(Math.abs(g[0].trading.peakEarlyPct - 79.31) < 1e-9, String(g[0].trading.peakEarlyPct));
  assert.ok(Math.abs(g[0].trading.heldAtMigrationPct - 79.31) < 1e-9);
  // the curve pool is missing and the curve lasted: no held figure
  const miss = buildGroups({ roles: R, funding: new Map(), L: { ...LL, curveMissing: true }, launchT: 1800, links: [link('cosign', 'DEV', 'F')] });
  assert.equal(miss[0].trading.heldAtMigrationPct, null);
  // A still holds 10%, B sold 12% it got by transfer: the sum is 0 but A held some: unclear
  const R2 = roles([['A', ['early']], ['B', ['early']]]);
  const rows2 = [{ t: 1600, slot: 1, sig: 'a', w: 'A', side: 'buy', tok: 1e8, sol: 1 }, { t: 1700, slot: 2, sig: 'b', w: 'B', side: 'sell', tok: 1.2e8, sol: 1 }];
  const un = buildGroups({ roles: R2, funding: new Map(), L: { ...L, rows: rows2, migrationT: 1800, earlyEnd: 1800, wallets: new Map(), bursts: [], cliffs: [] }, launchT: 1500, links: [link('cosign', 'A', 'B')] });
  assert.equal(un[0].trading.heldAtMigrationPct, null);
  assert.equal(un[0].trading.heldAtMigrationUnclear, true);
  const f = find(kase({ groups: [grp({ trading: { ...un[0].trading, peakEarlyPct: 10, peakEarlyT: hms('00:05:00'), burstSells: [] } })] }), 'launch_control');
  assert.match(f.text, /What they held when the token left the bonding curve is not known/);
  assert.doesNotMatch(f.text, /held none of it/);
  assert.equal(f.numbers.heldAtMigrationPct, null);
});

test('Hanukkah: a relayer or a gas sponsor that paid two traced wallets makes no likely group', () => {
  const FH = 'FHpcNSe6tb2n15bAdq4BkeYWGyZKFD7yLYrH92ng7wCT';
  const LW = { ...L, wallets: new Map([[FH, { firstBuy: { slot: 50 } }], ['W1', { firstBuy: { slot: 60 } }], ['W2', { firstBuy: { slot: 70 } }]]) };
  const R = roles([[FH, ['relayer']], ['W1', ['dumper']], ['W2', ['dumper']]]);
  const funding = new Map([['W1', fund(FH)], ['W2', fund(FH)]]);
  assert.ok(buildGroups({ roles: R, funding, L: LW, launchT: 1500, activity: quiet(FH) }).some(x => x.level === 'likely'));
  assert.ok(!buildGroups({ roles: R, funding, L: LW, launchT: 1500, activity: quiet(FH), noStar: a => a === FH }).some(x => x.level !== 'weak'));
});

test('Blep: a relayer in a fall is listed apart, never as the biggest seller, and its sells are not a group\'s', () => {
  const FH = 'FHpcNSe6tb2n15bAdq4BkeYWGyZKFD7yLYrH92ng7wCT';
  const cl = { t: 2000, fromT: 1940, fromMcap: 1e5, toMcap: 5e4, fallPct: 50, afterPeak: true, sellersTotal: 4, trades: 81, sol: 154.7, tok: 3e7, usd: 1, buyers: 0, buySol: 0, usualUsd: 1, timesUsual: 1, burst: null,
    sellers: [{ w: FH, sol: 17.64, tok: 1e7, usd: 1, sigs: Array.from({ length: 78 }, (_, i) => 'f' + i) }, { w: 'S2', sol: 9, tok: 1e6, usd: 1, sigs: ['s2'] }, { w: 'S3', sol: 0.05, tok: 1, usd: 5, sigs: ['s3'] }, { w: 'S4', sol: 3, tok: 1, usd: 1, sigs: ['s4'] }] };
  const groups = [{ id: 'G1', level: 'proven', members: [FH, 'S3', 'S4'], addresses: [FH, 'S3', 'S4'] }];
  const [d] = describeCliffs({ cliffs: [cl], groups, relayers: new Set([FH]) });
  assert.deepEqual(d.relayed, [{ w: FH, sol: 17.64, tok: 1e7, trades: 78 }]);
  assert.deepEqual(d.sellers.map(s => s.w), ['S2', 'S3', 'S4']);
  assert.deepEqual([d.groupSellers.G1, d.groupBigSellers.G1], [2, 1]);
  const f = find(kase({ market: { ...kase().market, cliffs: [d] }, groups: [] }), 'cliff_0');
  assert.match(f.text, new RegExp(`One of the sellers, ${FH}, is a relayer that sends trades for other wallets: 17\\.64 SOL of these sells \\(78 sells\\) went through it for wallets that are not identified, so it is not counted among the biggest sellers below\\.`));
  assert.match(f.text, /The biggest seller of its own tokens, S2, sold 9 SOL/);
  assert.match(f.text, /2 sellers in that minute belong to group G1 \(1 of them for 0\.1 SOL or \$20 or more\)\./);
  assert.equal(f.numbers.relayedSol, 17.64);
  // two relayers in one fall take the plural
  const two = { ...cl, sellers: [...cl.sellers, { w: 'R2', sol: 1, tok: 1, usd: 1, sigs: ['r2'] }] };
  const [d2] = describeCliffs({ cliffs: [two], groups, relayers: new Set([FH, 'R2']) });
  const f2 = find(kase({ market: { ...kase().market, cliffs: [d2] }, groups: [] }), 'cliff_0');
  assert.match(f2.text, new RegExp(`${FH} and R2 are relayers that send trades for other wallets: 18\\.64 SOL of these sells \\(79 sells\\) went through them for wallets that are not identified, so they are not counted among the biggest sellers below\\.`));
});

test('Schrodinger: with no group holding 2 sellers of a fall, the number of group sellers still matches the sentence', () => {
  const cl = { t: 2000, fromT: 1940, fromMcap: 1e5, toMcap: 5e4, fallPct: 50, afterPeak: true, sellersTotal: 2, trades: 2, sol: 10, tok: 2, usd: 1, buyers: 0, buySol: 0, usualUsd: 1, timesUsual: 1, burst: null,
    sellers: [{ w: 'G', sol: 6, tok: 1, usd: 1, sigs: ['g'] }, { w: 'O', sol: 4, tok: 1, usd: 1, sigs: ['o'] }] };
  const [d] = describeCliffs({ cliffs: [cl], groups: [{ id: 'G1', level: 'proven', members: ['G', 'Z'], addresses: ['G', 'Z'] }] });
  const f = find(kase({ market: { ...kase().market, cliffs: [d] } }), 'cliff_0');
  assert.match(f.text, /1 of the 2 biggest sellers belongs to group G1 \(proven\)/);
  assert.equal(f.numbers.groupSellers, 1);
});

test('PLATO: a relayer among the sellers of a burst is said to sell for wallets that are not identified', () => {
  const FH = 'FHpcNSe6tb2n15bAdq4BkeYWGyZKFD7yLYrH92ng7wCT';
  const b = burst(hms('18:20:00'), true, { sellers: [{ w: FH, tok: 4446739, sol: 2.38, usd: 1, sigs: ['q', '6', '2'] }, ...[1, 2, 3, 4].map(i => ({ w: 'S' + i, tok: 1e6, sol: 2, usd: 200, sigs: ['s' + i] }))] });
  const c = kase({ market: { ...kase().market, bursts: [b] }, wallets: { [FH]: { roles: ['relayer'] } } });
  assert.match(find(c, 'dump_0').text, new RegExp(`One of the sellers, ${FH}, is a relayer that sends trades for other wallets: 2\\.38 SOL of these sells went through it for wallets that are not identified, so it is not a seller of its own tokens here\\.`));
});

// Finding and label texts: numbers that read right, sentences that agree with each other
import { orderLinks, signalTie, CRASH_SELLER_RULE } from '../src/engine/analyze.mjs';

test('operator_group says how many of its wallets sold in the crash, also with the dev in it and when none did, with the rule', () => {
  // FAIL, Jesus, PLATO, OpenFile: the dev is in the group, and the count was left out
  const dev0 = find(kase({ groups: [grp({ devIn: true, level: 'proven', members: ['DEV', 'A', 'B'], crashSellers: 0 })] }), 'operator_group');
  assert.match(dev0.text, new RegExp(`The dev wallet is one of them\\. None of the 3 wallets of the group sold in the crash\\. ${CRASH_SELLER_RULE.replace(/[.$()]/g, '\\$&')} Why this level:`));
  assert.equal(dev0.numbers.crashSellerWallets, 0);
  assert.match(CRASH_SELLER_RULE, /^A wallet counts as a crash seller when it sold 0\.1 SOL or \$20 or more at or after the peak, either in a burst of selling that was not bought back or in a one-minute fall of 30% or more among the 3 steepest of the window that sold at least 20% of the SOL of the crash's biggest fall, or when a wallet of its group sold that much of the tokens it sent there in such a fall\.$/);
  // the same count the verdict uses (QTERM: 9 of them sold in the crash)
  const g9 = grp({ devIn: true, level: 'proven', members: ['DEV', ...Array.from({ length: 15 }, (_, i) => 'W' + i)], crashSellers: 9, crashSharePct: 50 });
  const c9 = kase({ groups: [g9] });
  assert.match(find(c9, 'operator_group').text, /The dev wallet is one of them\. 9 wallets of the group sold in the crash\. A wallet counts as a crash seller/);
  assert.match(verdictFor(c9).label, /and 9 of them sold in the crash$/);
  // the memo's own sentence ("1 wallet of the group sold in the crash.") is still a whole sentence of the finding
  assert.match(find(kase({ groups: [grp({ level: 'proven', crashSellers: 1, material: true })] }), 'operator_group').text, /(?:^|\. )1 wallet of the group sold in the crash\. /);
  // no crash and no crash seller: no count
  const calm = kase({ market: { ...kase().market, drawdownPct: 40 }, groups: [grp({ devIn: true, level: 'proven', crashSellers: 0 })] });
  assert.doesNotMatch(find(calm, 'operator_group').text, /sold in the crash/);
});

test('with the launch outside the window, no group sentence claims what a group held at launch', () => {
  // KNDL, Hanukkah: created before the window, so the launch share was never measured
  const market = { ...kase().market, launchT: hms('00:00:00') - 86400, earlyEnd: null };
  const side = (id, members, crash) => grp({ id, members, addresses: members, crashSellers: crash, material: false, roleCount: {}, sources: [], links: { token_transfer: 1 }, fundedBeforeLaunch: null,
    trading: { solIn: 1, solOut: 1, netSol: 0, peakEarlyPct: 0, peakEarlyT: null, heldAtMigrationPct: null, burstSells: [] } });
  const one = find(kase({ market, groups: [side('G1', ['A', 'B'], 1)] }), 'no_group').text;
  assert.match(one, /^Group G1 \(likely, 2 wallets\) is tied on chain, but it does not include the dev and fewer than 3 of its wallets sold in the crash, so it does not meet the rules for a group behind the token's fall; what it held at launch is not known, because the token was created before the analysed window\./);
  assert.doesNotMatch(one, /10% of the supply at launch/);
  const two = find(kase({ market, groups: [side('G1', ['A', 'B'], 1), side('G2', ['C', 'D'], 0)] }), 'no_group').text;
  assert.match(two, /^Groups G1 \(likely, 2 wallets\) and G2 \(likely, 2 wallets\) are tied on chain, but none of them includes the dev or has 3 or more wallets that sold in the crash, so they do not meet the rules for a group behind the token's fall; what they held at launch is not known, because the token was created before the analysed window\./);
  // with the launch in the window the share is stated as before
  assert.match(find(kase({ groups: [side('G1', ['A', 'B'], 1)] }), 'no_group').text, /and it held under 10% of the supply at launch, so it does not meet the rules for a group behind the token's fall\./);
});

test('counts and times read right: one sell, a sell in the create second, none or one funded before launch', () => {
  const trades = (sells, lastT) => ({ n: sells + 1, tokIn: 145340941, tokOut: 9e7, solIn: 8.12, solOut: 5.23, netSol: -2.89, sells, firstBuy: { sig: 'CREATE', t: hms('00:01:00') }, lastSell: { sig: 'ls', t: lastT } });
  // MOOSUZY: "in 1 sell, the last 0 s after the token was created"
  const moo = find(kase({ dev: { ...kase().dev, trades: trades(1, hms('00:01:00')) } }), 'dev_trades').text;
  // tokens bought and not sold: the loss on the trades is not final, and the text says so
  assert.match(moo, /for 5\.23 SOL in 1 sell, in the same second as the token was created: its sell brought back 2\.89 SOL less than its buys cost, with 55,340,941 of the tokens it bought \(5\.53% of the supply\) not sold in the window\./);
  assert.doesNotMatch(moo, /\blost\b/);
  // all sold: a plain loss
  const allSold = { ...trades(1, hms('00:06:00')), tokOut: 145340941 };
  assert.match(find(kase({ dev: { ...kase().dev, trades: allSold } }), 'dev_trades').text, /: it lost 2\.89 SOL on these trades\./);
  // one buy, in the create transaction: never "starting in"
  assert.match(find(kase({ dev: { ...kase().dev, createSig: 'CREATE', trades: { ...allSold, buys: 1 } } }), 'dev_trades').text, /for 8\.12 SOL in its create transaction and sold/);
  assert.match(find(kase({ dev: { ...kase().dev, createSig: 'CREATE', trades: { ...allSold, buys: 3 } } }), 'dev_trades').text, /for 8\.12 SOL, starting in its create transaction, and sold/);
  assert.match(find(kase({ dev: { ...kase().dev, trades: trades(1, hms('00:06:00')) } }), 'dev_trades').text, /in 1 sell, 5 min after the token was created:/);
  assert.match(find(kase({ dev: { ...kase().dev, trades: trades(4, hms('00:06:00')) } }), 'dev_trades').text, /in 4 sells, the last 5 min after the token was created:/);
  // dev funding in the create second
  const dev = { ...kase().dev, funding: { main: { source: 'P', relays: [], sol: 2, time: hms('00:01:00'), sig: 'df' } } };
  assert.match(find(kase({ dev }), 'dev_funding').text, /received 2 SOL from P, in the same second as the token was created\./);
  // QC "0 were funded before launch", Jesus "1 were funded before launch"
  assert.match(find(kase({ groups: [grp({ fundedBeforeLaunch: 0, burst: 0 })] }), 'operator_group').text, / None was funded before launch\./);
  assert.match(find(kase({ groups: [grp({ fundedBeforeLaunch: 0, burst: 61 })] }), 'operator_group').text, / None was funded before launch, and 61 were funded within a single minute\./);
  assert.match(find(kase({ groups: [grp({ fundedBeforeLaunch: 1, burst: 0 })] }), 'operator_group').text, / 1 was funded before launch\./);
  assert.match(find(kase({ groups: [grp({ fundedBeforeLaunch: 41, burst: 39 })] }), 'operator_group').text, / 41 were funded before launch, and 39 within a single minute\./);
});

test('several busy payers of the dev each carry their own count', () => {
  // MOOSUZY: "A and B were very busy addresses when they paid (X and Y)"
  const funding = { main: { source: 'iGdF', relays: [{ relay: 'BmFd' }], sol: 2.91, time: hms('00:00:00'), sig: 'df' } };
  const dev = { ...kase().dev, funding, fundingActivity: [{ addr: 'BmFd', n: 1000, spanSec: 10800, ownShare: 0.73, busy: true }, { addr: 'iGdF', n: 1000, spanSec: 7920, ownShare: 0.63, busy: true }] };
  // MOOSUZY: the wallet that paid the dev directly was very busy: it is named as the payer, and the hop
  // the trace followed back out of it is given as unreliable
  assert.match(find(kase({ dev }), 'dev_funding').text, /received 2\.91 SOL from BmFd, [^.]*\. BmFd was a very busy address when it paid \(1,000 transactions in 3 h, 73% of them signed by it\), like an exchange or a payment service, so this payment ties the dev to no other wallet\. The trace followed the same amount back to iGdF, also a very busy address, but a pass-through hop out of a very busy address is not reliable\.$/);
  // a busy source behind a quiet relay and another busy address: each carries its own count
  const dev2 = { ...dev, funding: { main: { ...funding.main, relays: [{ relay: 'Q' }] } }, fundingActivity: [{ addr: 'Q', n: 3, spanSec: 100, busy: false }, { addr: 'iGdF', n: 1000, spanSec: 7920, ownShare: 0.63, busy: true }, { addr: 'BmFd', n: 1000, spanSec: 10800, ownShare: 0.73, busy: true }] };
  assert.match(find(kase({ dev: dev2 }), 'dev_funding').text, / iGdF \(1,000 transactions in 2\.2 h, 63% of them signed by it\) and BmFd \(1,000 transactions in 3 h, 73% of them signed by it\) were very busy addresses when they paid, like an exchange or a payment service, so this payment ties the dev to no other wallet\.$/);
});

test('a loss in dollars reads "-$1.9k", and a net result of a few thousandths of a SOL is not "-0 SOL"', () => {
  const g = grp({ level: 'proven', trading: { ...grp().trading, solIn: 98.29, solOut: 66.49, netSol: -31.8 }, totalTakeSol: -31.8 });
  const pnl = find(kase({ groups: [g], solUsdNow: 59.24 }), 'group_pnl').text;
  assert.match(pnl, /net -31\.8 SOL \(about -\$1\.9k at the current SOL price of \$59\)\./);
  const tiny = grp({ level: 'proven', trading: { ...grp().trading, solIn: 3.9834, solOut: 3.98, netSol: -0.0034 }, totalTakeSol: -0.0034 });
  assert.match(find(kase({ groups: [tiny], solUsdNow: 59 }), 'group_pnl').text, /net -0\.0034 SOL \(about -\$0\.2 at the current SOL price of \$59\)\./);
});

test('a sample with no wallet funded by a group gives the range, not "about 0 wallets"', () => {
  const volume = { activeStart: hms('01:00:00'), activeEnd: hms('03:00:00'), population: 1200, sampleSize: 60, fundingFound: 9, sampled: 9, testable: true, linked: 0, estimate: 0, ciLow: 0, ciHigh: 332, smallWalletVolumePct: 12.5, linkedWallets: [] };
  const f = find(kase({ volume, groups: [grp({ material: false, roleCount: {} })] }), 'fake_volume');
  assert.match(f.text, /In a random sample of 60, funding was found for 9, and none of those was funded from a proven or likely group; if the wallets whose funder was not found are like them, the 95% range for all 1,200 small wallets is 0 to 332 such wallets\. Wallets whose funder was not found are not counted\.$/);
  assert.doesNotMatch(f.text, /about 0 wallets/);
  assert.equal(f.level, 'info');
  // one linked wallet takes the singular
  const one = find(kase({ volume: { ...volume, linked: 1, estimate: 133, ciLow: 23, ciHigh: 700 }, groups: [grp()] }), 'fake_volume');
  assert.match(one.text, /and 1 of those was funded from a proven or likely group: about 133 of the 1,200 small wallets \(95% range 23 to 700\)\. Wallets whose funder was not found are not counted as funded by a group, so this is a lower bound\.$/);
  assert.doesNotMatch(one.text, /at least about/);
});

test('the biggest sellers of a fall: "both were traced", "no funding was found", and one sentence for two groups', () => {
  const cl = (sellers) => ({ t: 2000, fromT: 1940, fromMcap: 1e5, toMcap: 5e4, fallPct: 50, afterPeak: true, sellersTotal: sellers.length, trades: sellers.length, sol: 10, tok: 2, usd: 1, buyers: 0, buySol: 0, usualUsd: 1, timesUsual: 1, burst: null,
    sellers: sellers.map(w => ({ w, sol: 1, tok: 1, usd: 1, sigs: [w] })) });
  const nofund = new Map([['A', { main: null }], ['B', { main: null }]]);
  assert.equal(describeCliffs({ cliffs: [cl(['A', 'B'])], traced: new Set(['A', 'B']), funding: nofund })[0].summary, 'None of the 2 biggest sellers belongs to a proven or likely group; both were traced, but no funding was found for either.');
  const fund2 = new Map([['A', fund('P')], ['B', fund('Q')]]);
  assert.equal(describeCliffs({ cliffs: [cl(['A', 'B'])], traced: new Set(['A', 'B']), funding: fund2 })[0].summary, 'None of the 2 biggest sellers belongs to a proven or likely group; both were traced, and funding was found for both.');
  const five = ['A', 'B', 'C', 'D', 'E'];
  assert.equal(describeCliffs({ cliffs: [cl(five)], traced: new Set(five), funding: new Map(five.map(w => [w, { main: null }])) })[0].summary, 'None of the 5 biggest sellers belongs to a proven or likely group; all 5 were traced, but no funding was found for any of them.');
  // KNDL: "1 of the 5 biggest sellers belongs to group G1 (proven) and 1 of the 5 biggest sellers belongs to group G3 (proven)"
  const groups = [{ id: 'G1', level: 'proven', members: ['A', 'Z'], addresses: ['A', 'Z'] }, { id: 'G3', level: 'proven', members: ['B', 'Y'], addresses: ['B', 'Y'] }];
  assert.match(describeCliffs({ cliffs: [cl(five)], groups, traced: new Set(five), funding: new Map(five.map(w => [w, fund('P')])) })[0].summary, /^1 of the 5 biggest sellers belongs to group G1 \(proven\) and 1 to group G3 \(proven\); all 5 were traced, and funding was found for all of them\.$/);
});

test('money sent back by one wallet says "its last sell"', () => {
  const r = (w, afterSell, relays = []) => ({ w, sol: 2, sig: 'r' + w, afterSell, relays });
  const one = find(kase({ groups: [grp({ level: 'proven', returned: [r('S1', true, ['x'])] })] }), 'money_returned').text;
  assert.equal(one, '1 wallet of the group sent 2 SOL back to the wallets that funded it (its own funding source or relay, or a funding source of the group) after its last sell, through pass-through relay wallets.');
  const all = find(kase({ groups: [grp({ level: 'proven', returned: [r('S1', true), r('S2', true)] })] }), 'money_returned').text;
  assert.match(all, /funded them \(their own funding source or relay, or a funding source of the group\) after their last sell\.$/);
  const mixed = find(kase({ groups: [grp({ level: 'proven', returned: [r('S1', true, ['x']), r('S2', true, ['y']), r('S3', false)] })] }), 'money_returned').text;
  assert.match(mixed, /, each after its last sell, except one wallet that sold none of this token in the window, 2 of the 3 through pass-through relay wallets\.$/);
});

test('TWIN: the burst a signal names carries the label\'s statement, also when no group holds a seller', () => {
  const c = kase({ market: { ...kase().market, bursts: [burst(hms('18:20:00'), true)] } });
  const v = verdictFor(c);
  assert.equal(v.label, 'Crash with a burst of selling; no link found among its 5 sellers (funding found for none of the 5)');
  const d = find(c, 'dump_0');
  assert.match(d.text, /No link was found among these sellers: none of them belongs to a proven or likely group, and funding was found for none of the 5\.$/);
  assert.equal(d.numbers.fundingFoundSellers, 0);
  // funding found for some of them, in both
  const w = { S1: { funding: { main: { source: 'P' } } }, S2: { funding: { main: { source: 'Q' } } } };
  const c2 = kase({ market: c.market, wallets: w });
  assert.match(verdictFor(c2).label, /\(funding found for 2 of the 5\)$/);
  assert.match(find(c2, 'dump_0').text, /and funding was found for 2 of the 5\.$/);
  // a burst before the peak, or one that was bought back, carries no such statement
  const pre = kase({ market: { ...kase().market, bursts: [burst(hms('17:20:00'), false), burst(hms('18:20:00'), true)] } });
  assert.doesNotMatch(find(pre, 'dump_0').text, /No link was found/);
  assert.match(find(pre, 'dump_1').text, /No link was found among these sellers/);
  // a group that matters sets the verdict, and the burst keeps its own group sentence
  assert.doesNotMatch(find(kase({ groups: [grp()], market: c.market }), 'dump_0').text, /No link was found|fewer than the 3 crash sellers/);
});

test('a group with 3 or more sellers in the signal burst says how many sold the crash seller amount', () => {
  const b = burst(hms('18:20:00'), true, { sellers: [
    { w: 'A', tok: 1, sol: 3, usd: 300, sigs: ['a'] }, { w: 'B', tok: 1, sol: 0.05, usd: 5, sigs: ['b'] }, { w: 'C', tok: 1, sol: 0.04, usd: 4, sigs: ['c'] },
    { w: 'D', tok: 1, sol: 2, usd: 200, sigs: ['d'] }, { w: 'E', tok: 1, sol: 2, usd: 200, sigs: ['e'] }], sol: 7.09 });
  const g = grp({ members: ['A', 'B', 'C'], addresses: ['A', 'B', 'C'], material: false, roleCount: {}, crashSellers: 1, trading: { ...grp().trading, peakEarlyPct: 1, burstSells: [{ wallets: 3, sol: 3.09 }] } });
  const c = kase({ groups: [g], market: { ...kase().market, bursts: [b] } });
  const s = signalTie(c);
  assert.match(s.label, /^group G1 \(likely\) holds 3 of its 5 sellers \(1 of them for 0\.1 SOL or \$20 or more\), with 3\.09 of its 7\.09 SOL, fewer than the 3 crash sellers the rule needs \(43\.6% of its SOL\) \(funding found for none of the 5\)$/);
  assert.match(find(c, 'dump_0').text, /Group G1 \(likely\) holds 3 of these 5 sellers \(1 of them for 0\.1 SOL or \$20 or more\), with 3\.09 SOL of the 7\.09 SOL, fewer than the 3 crash sellers the rule needs \(43\.6% of the burst's SOL\); funding was found for none of the 5\.$/);
  // the only group found is the one the signal names: only that it is not tied to the dev is added
  assert.equal(verdictFor(c).label, `Crash with a burst of selling; ${s.label}; it is not tied to the dev`);
});

test('OpenFile: a crash with no burst and no cliff after the peak gets one info finding on the fall', () => {
  const fall = { t: hms('12:35:00'), fromT: hms('12:34:00'), toT: hms('22:30:00'), endT: hms('22:30:59'), seconds: hms('22:30:00') - hms('12:34:00'),
    fromMcap: 120000, toMcap: 4200, fallPct: 96.5, afterPeak: true,
    sellers: [{ w: 'BIG', sol: 12.5, tok: 3e7, usd: 1500, sigs: ['sb'], traced: true, group: 'G1', label: null, funding: 'not linked' }, { w: 'S2', sol: 5, tok: 1e7, usd: 600, sigs: ['s2'], traced: false, group: null, label: null, funding: 'not traced' }],
    sellersTotal: 140, trades: 400, sol: 50, tok: 3e8, usd: 6000, buyers: 90, buyTrades: 210, buySol: 30, netSellers: 61, roundTrips: 79, busiestSecond: null, usualUsd: 0, timesUsual: null, burst: null,
    groupSellers: { G1: 1 }, groupBigSellers: { G1: 1 }, tie: { level: 'info', group: null, links: 0 },
    summary: '1 of the 2 biggest sellers belongs to group G1 (proven); 1 of the 2 was traced, and funding was found for it.',
    steepest: { t: hms('16:28:00'), fromMcap: 30000, toMcap: 21210, fallPct: 29.3 } };
  const c = kase({ market: { ...kase().market, peak: { t: hms('12:34:00'), mcap: 120000 }, drawdownPct: 96.5, fallAfterPeak: fall }, groups: [grp({ devIn: true, level: 'proven', crashSellers: 0 })] });
  const f = find(c, 'fall_after_peak');
  assert.equal(f.level, 'info');
  assert.equal(f.title, 'Market cap fell 96.5% after its peak');
  assert.equal(f.text, 'From its peak at Dec 3 12:34:00 UTC the market cap fell 96.5% in 9.9 h, from $120k to $4.2k at 22:30:00 UTC (one-minute closes). ' +
    // over hours the same wallets trade both ways: gross totals, then the sellers that did not buy back
    'In that time 140 wallets sold for 50 SOL in 400 sells, and 90 wallets bought for 30 SOL in 210 buys; 61 of the sellers did not buy back what they sold. Of the 61 sellers that did not buy back, the biggest, BIG, sold 12.5 SOL (25% of all selling in that time). ' +
    '1 of the 2 biggest sellers belongs to group G1 (proven); 1 of the 2 was traced, and funding was found for it. The steepest one-minute fall in that time was 29.3%, from $30k to $21.2k in the minute from 16:28:00 UTC. ' +
    'No lasting burst of selling and none of the 3 steepest one-minute falls of 30% or more came at or after the peak: no fall after the peak met the crash rules, so no wallet counts as a crash seller.');
  assert.deepEqual(f.evidence.map(e => e.sig), ['sb', 's2']);
  assert.equal(f.numbers.crashSellerWallets, 0);
  assert.deepEqual([f.numbers.sellers, f.numbers.sellTrades, f.numbers.buyTrades, f.numbers.netSellers], [140, 400, 210, 61]);
  // the group's own count agrees: none of its wallets sold in the crash
  assert.match(find(c, 'operator_group').text, /None of the 5 wallets of the group sold in the crash\./);
  // no fall finding without the measured fall
  assert.equal(find(kase(), 'fall_after_peak'), undefined);
});

test('no_group names the links outside every group in the sentence that says none was found', () => {
  // KNDL: 3 transfers of SOL from a traced wallet to traders that were not traced
  const loose = ['O1', 'O2', 'O3'].map(o => ({ ...link('sol_transfer', 'W1', o, 'likely'), group: null }));
  const side = grp({ material: false, roleCount: {}, crashSellers: 0, members: ['A', 'B'], addresses: ['A', 'B'], sources: [] });
  const c = kase({ groups: [side], links: loose, wallets: { W1: {}, A: {}, B: {} } });
  const ng = find(c, 'no_group');
  assert.match(ng.text, /Apart from that group, none of the traced wallets signed a transaction together, [^.]*\(3 or more wallets funded through pass-through relays, 5 or more funded within a minute or by one ordinary wallet, 3 or more funded with the same amount within a minute\); the 3 other links found all tie a traced wallet to a wallet outside the traced set \(see the link findings\), which makes no group of two traced wallets\. /);
  assert.equal(ng.numbers.linksOutsideGroups, 3);
  assert.equal((ng.text.match(/outside the traced set/g) || []).length, 1);
  // with no group at all, and one link: "the only link found ties"
  const one = find(kase({ links: loose.slice(0, 1), wallets: { W1: {} } }), 'no_group');
  assert.match(one.text, /^None of the traced wallets [^;]*; the only link found ties a traced wallet to a wallet outside the traced set \(see the link findings\), which makes no group of two traced wallets\./);
  // a link between two traced wallets that are in no group together is not said to leave the traced set
  const both = find(kase({ links: [{ ...link('cosign', 'W1', 'W2'), group: null }], wallets: { W1: {}, W2: {} } }), 'no_group');
  assert.match(both.text, /; the only link found joins traced wallets that are in no group together \(see the link findings\)\./);
  assert.doesNotMatch(both.text, /outside the traced set/);
});

test('a link finding shows the main group\'s links first (the dev\'s first), then the other groups in order', () => {
  // KNDL token transfers: G4 came first; PLATO cosign: G6 came first; MURTIN sol transfer: G13 came first
  const L4 = { ...link('token_transfer', 'D1', 'D2'), group: 'G4', note: 'Note G4.' };
  const L2 = { ...link('token_transfer', 'C1', 'C2'), group: 'G2', note: 'Note G2.' };
  const L1 = { ...link('token_transfer', 'A1', 'A2'), group: 'G1', note: 'Note G1.' };
  const LD = { ...link('token_transfer', 'DEV', 'A1'), group: 'G1', note: 'Note dev.' };
  const L13 = { ...link('token_transfer', 'E1', 'E2'), group: 'G13', note: 'Note G13.' };
  const LO = { ...link('token_transfer', 'X1', 'OUT'), group: null, note: 'Note outside.' };
  const ls = [LO, L13, L4, L2, L1, LD];
  assert.deepEqual(orderLinks(ls, { mainId: 'G1', devAddr: 'DEV' }).map(l => l.note), ['Note dev.', 'Note G1.', 'Note G2.', 'Note G4.', 'Note G13.', 'Note outside.']);
  // without a main group: by group number, links outside groups last
  assert.deepEqual(orderLinks([LO, L13, L4, L2], {}).map(l => l.note), ['Note G2.', 'Note G4.', 'Note G13.', 'Note outside.']);
  const g = grp({ level: 'proven', devIn: true, members: ['DEV', 'A1', 'A2'], addresses: ['DEV', 'A1', 'A2'], links: { token_transfer: 2 } });
  const f = find(kase({ groups: [g], links: ls }), 'link_token_transfer');
  // a link is a pair of wallets; "5 of the 6" after the sentence on the 3 links not shown
  assert.match(f.text, /^Found on chain: 6 pairs of wallets tied by plain token transfers\. Note dev\. Note G1\. Note G2\. 3 more links of this kind are listed in the case\. 5 of the 6 join wallets of group G1, group G2, group G4 and group G13\.$/);
  assert.deepEqual(f.evidence.slice(0, 3).map(e => e.sig), [LD.sig, L1.sig, L2.sig]);
});

// Section: polish: wording that says only what the data shows

import { dedupeSentences, feesAllShared } from '../src/engine/analyze.mjs';

test('a sentence that an earlier link note holds is not written again', () => {
  assert.deepEqual(dedupeSentences(['A rule. First.', 'A rule. Second.', 'A rule.']), ['A rule. First.', 'Second.']);
});

test('fees count as all shared only when fee shares made at or before the create add up to 100%', () => {
  assert.equal(feesAllShared({ feeShares: [{ bps: 10000, time: 100 }], createT: 100 }), true);
  assert.equal(feesAllShared({ feeShares: [{ bps: 5000, time: 90 }, { bps: 5000, time: 100 }], createT: 100 }), true);
  // set after the create: the dev's vault got this token's fees until then
  assert.equal(feesAllShared({ feeShares: [{ bps: 10000, time: 200 }], createT: 100 }), false);
  assert.equal(feesAllShared({ feeShares: [{ bps: 5000, time: 90 }], createT: 100 }), false);
  assert.equal(feesAllShared({ feeShares: [], createT: 100 }), false);
});

test('among groups that did not matter, the one with the most crash sellers comes first', () => {
  // two proven pairs; only C sold in the crash: C and D are the group nearer the crash
  const R = roles([['A', ['early']], ['B', ['early']], ['C', ['early']], ['D', ['early']]]);
  const links = [{ kind: 'cosign', level: 'proven', a: 'A', b: 'B', sig: 'c1' }, { kind: 'cosign', level: 'proven', a: 'C', b: 'D', sig: 'c2' }];
  const L2 = { rows: [], supply: 1e9, earlyEnd: null, wallets: new Map(), peak: { t: 100 }, bursts: [{ start: 500, end: 500, afterPeak: true, sellers: [{ w: 'C', sol: 1, usd: 100 }, { w: 'Z', sol: 1, usd: 100 }] }] };
  const g = buildGroups({ roles: R, funding: new Map(), sweeps: new Map(), L: L2, launchT: 50, links });
  assert.deepEqual(g.map(x => [x.id, x.members.slice().sort().join(''), x.crashSellers, x.material]), [['G1', 'CD', 1, false], ['G2', 'AB', 0, false]]);
  // with no crash seller the order is as before
  assert.deepEqual(buildGroups({ roles: R, funding: new Map(), sweeps: new Map(), L: { ...L2, bursts: [] }, launchT: 50, links }).map(x => x.members.slice().sort().join('')), ['AB', 'CD']);
});

test('other groups with 3 or more crash sellers are named beside the main group, in an info finding', () => {
  const main = grp({ level: 'proven', devIn: true, members: ['DEV', 'S1', 'S2', 'S3', 'S4'], addresses: ['HUB', 'DEV', 'S1', 'S2', 'S3', 'S4'], crashSellers: 0 });
  const quiet = { ...grp().trading, burstSells: [{ wallets: 0 }] };
  const g2 = grp({ id: 'G2', head: 'H2', level: 'likely', members: ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7'], addresses: ['H2', 'A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7'], crashSellers: 7, crashSharePct: 12.34, trading: quiet });
  const g3 = grp({ id: 'G3', head: 'B1', headKind: 'wallet', level: 'proven', members: ['B1', 'B2', 'B3', 'B4'], addresses: ['B1', 'B2', 'B3', 'B4'], crashSellers: 3, crashSharePct: 4, trading: quiet });
  const f = find(kase({ groups: [main, g2, g3] }), 'other_crash_groups');
  assert.equal(f.level, 'info');
  assert.equal(f.title, 'Other groups sold in the crash');
  assert.match(f.text, /^Besides group G1, 2 other groups of tied wallets had 3 or more wallets that sold in the crash: group G2 \(likely, 7 wallets\), all 7, with up to 12\.3% of the selling in one fall of the crash and group G3 \(proven, 4 wallets\), 3 of them, with up to 4% of the selling in one fall of the crash\. None of them includes the dev, and no proven or likely tie joins them to group G1\. A wallet counts as a crash seller /);
  assert.deepEqual(f.numbers, { groups: 2, crashSellerWallets: 10, wallets: 11 });
  assert.deepEqual(f.evidence, [{ label: 'funding source of group G2', addr: 'H2' }, { label: 'wallet of group G3', addr: 'B1' }]);
  const one = find(kase({ groups: [main, g2] }), 'other_crash_groups');
  assert.equal(one.title, 'Another group sold in the crash');
  assert.match(one.text, /\. It does not include the dev, and no proven or likely tie joins it to group G1\./);
  assert.equal(one.group, 'G2');
  // fewer than 3 crash sellers: not named
  assert.equal(find(kase({ groups: [main, { ...g3, crashSellers: 2 }] }), 'other_crash_groups'), undefined);
  // the label says so too, so the main group never reads as the only one in the crash
  assert.equal(verdictFor(kase({ groups: [main, g2, g3] })).label, 'The dev and 4 other wallets are one operator; none of them sold in the crash; 2 other groups of tied wallets had 3 or more crash sellers each');
  assert.equal(verdictFor(kase({ groups: [main, g2] })).label, 'The dev and 4 other wallets are one operator; none of them sold in the crash; another group of tied wallets had 7 crash sellers');
  assert.equal(verdictFor(kase({ groups: [main, { ...g3, crashSellers: 2 }] })).label, 'The dev and 4 other wallets are one operator; none of them sold in the crash');
  // without a crash nothing is said of crash sellers
  assert.equal(verdictFor(kase({ groups: [main, g2], market: { ...kase().market, drawdownPct: 40 } })).label, 'The dev and 4 other wallets are one operator');
});

test('operator group: one funder of every wallet, links between members apart from links to addresses not traced', () => {
  const g = grp({ links: { cosign: 1, token_transfer: 2 }, memberLinks: { cosign: 1 } });
  const ls = [{ ...link('token_transfer', 'S1', 'OUT1'), group: 'G1' }, { ...link('cosign', 'S1', 'S2', 'likely'), group: 'G1' }, { ...link('token_transfer', 'S2', 'OUT2'), group: 'G1' }];
  const f = find(kase({ groups: [g], links: ls }), 'operator_group');
  assert.match(f.text, /^All 5 wallets in this group were funded by HUB\./);
  // the only link between members is likely, and is marked so; the other two reach outside the traced set
  assert.match(f.text, /On-chain links between them: 1 pair of wallets that signed one transaction together \(likely\)\. 2 more links tie them to addresses of the group that were not traced: 2 pairs of wallets tied by plain token transfers\./);
  // the link between members comes first in the evidence
  assert.equal(f.evidence[1].sig, ls[1].sig);
  // a funder that is itself a member, and a lag measured on one wallet
  const g2 = grp({ sources: [{ addr: 'S1', level: 'likely', wallets: 4, relayFunded: 4, returned: 0, burst: 0, sameAmount: 0, busy: false, buySlot: 77, boughtSameSlot: 2 }], fundedWallets: 1, medianLagToBuy: 30 });
  const t2 = find(kase({ groups: [g2] }), 'operator_group').text;
  assert.match(t2, /^Of the 5 wallets in this group, 4 were funded by S1 \(all through pass-through relay wallets\)\. The funder S1, itself a wallet of the group, bought this token too \(first buy in slot 77\), in the same slot as 2 of the wallets it funded\./);
  assert.doesNotMatch(t2, /which an exchange or a payment service does not do/);
  assert.match(t2, /Time from funding to first buy: 30 s \(1 wallet\)\./);
  assert.doesNotMatch(t2, /Median time/);
});

test('launch control: what the group held when the curve ended can be more than its peak in the launch period', () => {
  const g = grp({ trading: { ...grp().trading, peakEarlyPct: 12, heldAtMigrationPct: 20 } });
  const f = find(kase({ groups: [g], market: { ...kase().market, migrationT: hms('00:40:00') } }), 'launch_control');
  assert.match(f.text, /held at least 12% of the supply at once \(net of their own sells, peak at 00:05:00 UTC\) and held at least 20% at 00:40:00 UTC, when the token left the bonding curve\./);
  assert.doesNotMatch(f.text, /still held/);
});

test('creator fees: one claim of a cut-short read is one claim, and a later burst is named after the claim', () => {
  const dev = { ...kase().dev, feeClaims: [{ sol: 0.37, time: hms('19:31:00'), sig: 'fc' }], feeClaimsComplete: false, sweep: { complete: false, lastTime: hms('21:00:00'), txsChecked: 40 } };
  const f = find(kase({ dev, market: { ...kase().market, bursts: [burst(hms('18:20:00'), true), burst(hms('20:00:00'), true)] } }), 'creator_fees');
  assert.match(f.text, /^The dev wallet claimed 0\.37 SOL of creator fees at Dec 3 19:31:00 UTC, 71 min after the crash \(the burst of selling at 18:20:00 UTC\) and 29 min before the burst of selling at 20:00:00 UTC\. The dev wallet's transactions were read up to 21:00:00 UTC; later claims in the window are not counted\./);
  assert.doesNotMatch(f.text, /or more claims/);
});

test('group take: fees the dev named another address to receive at the create are that address\'s payouts, and the parts add up', () => {
  const g = grp({ level: 'proven', devIn: true, members: ['DEV', 'S1'], addresses: ['DEV', 'S1'], feeSol: 1.25, devFeeSol: 0, shareFeeSol: 1.25, totalTakeSol: 4.65, trading: { ...grp().trading, netSol: 3.4, solIn: 1, solOut: 4.4 } });
  const c = kase({ token: { mint: 'M', developer: 'DEV', isPump: true }, groups: [g], dev: { ...kase().dev, feeShares: [{ addr: 'SH', bps: 10000, time: hms('00:01:00'), sig: 'fs', claims: [{ sol: 1.25, time: hms('03:00:00'), sig: 'p1' }], complete: true }] } });
  const f = find(c, 'group_pnl');
  assert.match(f.text, /net 3\.4 SOL, plus up to 1\.25 SOL of creator fees paid out to SH, the address the dev named at the create to receive all of this token's creator fees \(a payout can also hold the fees of other tokens that name it\); the dev's own claims hold none of this token's fees and are not counted: up to 4\.65 SOL in total/);
  // numbers at the text's own decimals
  assert.equal(f.numbers.netSol, 3.4);
  assert.equal(f.numbers.feeSol, 1.25);
  assert.equal(f.numbers.takeSol, 4.65);
  assert.equal(f.numbers.feeShareOnly, true);
  assert.equal(f.numbers.feeUpperBound, true);
});

test('a bundle is a launch bundle only when every one of its links landed in the create slot', () => {
  const bl = [{ ...link('bundle', 'A', 'B'), slot: 10 }, { ...link('bundle', 'A', 'C'), slot: 10 }];
  assert.equal(find(kase({ links: bl, dev: { ...kase().dev, createSlot: 10 } }), 'link_bundle').title, 'Launch transactions in one Jito bundle');
  assert.equal(find(kase({ links: bl, dev: { ...kase().dev, createSlot: 9 } }), 'link_bundle').title, 'Transactions in one Jito bundle');
});

test('a burst of one second says "that second", a longer one "the same seconds"', () => {
  const one = find(kase({ market: { ...kase().market, bursts: [burst(hms('18:20:00'), true, { buyers: 2, buySol: 1 })] } }), 'dump_0').text;
  assert.match(one, /\. In that second 2 wallets bought for 1 SOL\./);
  const four = find(kase({ market: { ...kase().market, bursts: [burst(hms('18:20:00'), true, { end: hms('18:20:03'), buyers: 2, buySol: 1 })] } }), 'dump_0').text;
  assert.match(four, /\. In the same seconds 2 wallets bought for 1 SOL\./);
});

test('a steep minute names every burst it overlaps and the wallets that bought back what they sold', () => {
  const cliff = (o = {}) => ({
    t: hms('18:20:00'), fromT: hms('18:19:00'), fromMcap: 100000, toMcap: 31000, fallPct: 69, afterPeak: true,
    sellersTotal: 6, trades: 9, sol: 40, tok: 3e7, usd: 4000, buyers: 2, buySol: 1, buyTok: 1e5, roundTrips: 1,
    busiestSecond: { t: hms('18:20:02'), usd: 900, sellers: 1 }, usualUsd: 541, timesUsual: 1.6636, burst: 0, bursts: [0, 1],
    sellers: ['BIG', 'G2', 'G3', 'X1', 'X2', 'X3'].map((w, i) => ({ w, sol: 30 - i * 5, tok: 1e7 - i * 1e6, usd: 3000 - i * 400, sigs: ['s' + w] })),
    ...o,
  });
  const cl = describeCliffs({ cliffs: [cliff()] });
  assert.deepEqual(cl[0].bursts, [0, 1]);
  const before = burst(hms('18:19:50'), true, { end: hms('18:20:05') }), inside = burst(hms('18:20:30'), true, { end: hms('18:20:31') });
  const t = find(kase({ market: { ...kase().market, bursts: [before, inside], cliffs: cl } }), 'cliff_0').text;
  assert.match(t, /\. 1 wallet that bought back what it sold in that minute is counted among the buyers, not the sellers\./);
  // the burst inside the minute first, then the one that began before it; no finding id in the text
  assert.match(t, /This minute holds the burst of selling at 18:20:30 UTC and the one at 18:19:50 UTC, which began 10 s before the minute\.$/);
  assert.doesNotMatch(t, /\(finding dump_\d+\)/);
  const after = burst(hms('18:20:50'), true, { end: hms('18:21:10') });
  const t2 = find(kase({ market: { ...kase().market, bursts: [inside, after], cliffs: describeCliffs({ cliffs: [cliff({ roundTrips: 2 })] }) } }), 'cliff_0').text;
  assert.match(t2, /\. 2 wallets that bought back what they sold in that minute are counted among the buyers, not the sellers\./);
  assert.match(t2, /the one at 18:20:50 UTC, which ran on past the minute\.$/);
  // all of the biggest sellers in one group: "All 5", "Both", "The biggest seller"
  const allG = [{ id: 'G1', level: 'likely', members: ['BIG', 'G2', 'G3', 'X1', 'X2'], addresses: ['BIG', 'G2', 'G3', 'X1', 'X2'] }];
  assert.match(describeCliffs({ cliffs: [cliff()], groups: allG })[0].summary, /^All 5 biggest sellers belong to group G1 \(likely\);/);
  assert.match(describeCliffs({ cliffs: [cliff({ sellers: cliff().sellers.slice(0, 2) })], groups: allG })[0].summary, /^Both biggest sellers belong to group G1 \(likely\);/);
  assert.match(describeCliffs({ cliffs: [cliff({ sellers: cliff().sellers.slice(0, 1) })], groups: allG })[0].summary, /^The biggest seller belongs to group G1 \(likely\); it was not traced\./);
});
