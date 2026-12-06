// Tests for the page logic in public/lib.js (no browser needed) and the v2 UI fixture.
// Exact values are checked against test/ui-fixture-case-v2.json; the saved cases in data/cases (which
// other tools may write again) are only checked for rules that must hold for every case.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as L from '../public/lib.js';
import { sealedText, sha256Hex, sealMemo, parseSealMemo } from '../public/canonical.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const casesDir = process.env.CASES_DIR || path.join(root, 'data', 'cases');
const readJson = f => JSON.parse(fs.readFileSync(f, 'utf8'));
const fixture = () => readJson(path.join(root, 'test', 'ui-fixture-case-v2.json'));
const savedCases = () => (fs.existsSync(casesDir) ? fs.readdirSync(casesDir) : []).filter(f => f.endsWith('.json')).map(f => readJson(path.join(casesDir, f)));
const allCases = () => [fixture(), ...savedCases()];
const AGENT = '5AGyJNNqEeGKGcaKVTgm6Lyhkm9UqiGRv7q9kRmjTs8m';
const SIG1 = '4LoS15q9FjBhgnPyTonMcAXufsw478hQX5HSCRXfd4D8AMb6kGFE7CYb4XWorceNHGuUTNVGTY7kbdBkaPXL8U1s';
const SIG2 = '3uxnpGxBFZY2w9cRSXkwaseJ8wMQ4EezHbstufNqdvJhMMPqe7DifeSLi3LUgsG77Q3woBenLy5z12w2quHPoJr2';

test('profanity is masked on home cards, other names are untouched', () => {
  assert.equal(L.maskProfanity('2 Fucking Apes'), '2 F***ing Apes');
  assert.equal(L.maskProfanity('SHIT COIN'), 'S*** COIN');
  assert.equal(L.maskProfanity('dick'), 'd***');
  assert.equal(L.maskProfanity('Moby Dickens'), 'Moby Dickens');
  assert.equal(L.maskProfanity('pup'), 'pup');
  assert.equal(L.maskProfanity(null), '');
});

test('verdict stamps: NOT A CRASH replaces weak verdicts when the price did not crash', () => {
  assert.equal(L.verdictKey({ level: 'none', crashed: false }), 'notcrash');
  assert.equal(L.verdictKey({ level: 'signal', crashed: false }), 'notcrash');
  assert.equal(L.verdictKey({ level: 'proven', crashed: false }), 'proven');
  assert.equal(L.verdictKey({ level: 'inconclusive', crashed: true }), 'inconclusive');
  assert.equal(L.verdictKey({ level: 'mystery' }), 'none');
  assert.equal(L.verdictKey(null), 'none');
});

test("red is only for group proof: v1 single facts show as 'fact' (On chain)", () => {
  const v1 = verdict => ({ version: 1, verdict: { level: verdict } });
  assert.equal(L.displayLevel({ id: 'creator_fees', level: 'proven' }, v1('proven')), 'fact');
  assert.equal(L.displayLevel({ id: 'dev_funding', level: 'proven' }, v1('signal')), 'fact');
  assert.equal(L.displayLevel({ id: 'dev_funding', level: 'proven' }, v1('none')), 'fact');
  assert.equal(L.displayLevel({ id: 'operator_group', level: 'proven' }, v1('proven')), 'proven');
  assert.equal(L.displayLevel({ id: 'x', level: 'likely' }, v1('none')), 'likely');
  assert.equal(L.displayLevel({ id: 'creator_fees', level: 'fact' }, { version: 2, verdict: { level: 'proven' } }), 'fact');
  assert.equal(L.FINDING_BADGE.fact, 'On chain');
});

test('chart views: the crash view holds the fall, the focus view the run-up and the crash, the whole window every event', () => {
  let checked = 0;
  for (const c of allCases()) {
    const views = L.chartViews(c);
    if (!views.length) continue;
    checked++;
    const m = c.market;
    const w0 = Math.min(c.window.from, m.series[0][0]);
    const w1 = Math.max(c.window.to, m.series.at(-1)[0] + 60);
    const clamp = t => Math.min(Math.max(t, w0), w1);
    const inside = (v, t, what) => assert.ok(clamp(t) >= v.x0 && clamp(t) <= v.x1, `${c.token.symbol}: ${what} at ${t} is outside the ${v.key} view ${v.x0} to ${v.x1}`);
    const below = L.firstBelow(c, 0.2);
    const end = L.crashEnd(c);
    const afterPeak = (m.bursts || []).filter(b => b.afterPeak !== false && b.start >= m.peak.t);
    for (const v of views) {
      inside(v, m.peak.t, 'peak');
      if (below != null) inside(v, below, 'first minute below 20% of the peak');
      for (const b of afterPeak) inside(v, b.end ?? b.start, 'burst after the peak');
      assert.ok(v.x1 - v.x0 >= 1800 || v.x1 - v.x0 >= w1 - w0 - 1, `${c.token.symbol}: ${v.key} view shorter than 30 minutes`);
    }
    const focus = views.find(v => v.key === 'focus');
    if (focus) {
      for (const b of m.bursts || []) inside(focus, b.end ?? b.start, 'burst');
      // events long after the crash (a creator fee claim hours later) stay in the whole window only
      for (const e of L.chartEvents(c)) if (e.n != null && (end == null || e.t <= end + 600)) inside(focus, e.t, `event ${e.n} (${e.type})`);
    }
    const all = views.at(-1);
    assert.equal(all.key, 'all');
    // every numbered event gets its marker in the whole window, even one a few seconds before the window opens
    for (const e of L.chartEvents(c)) if (e.n != null) assert.ok(e.t >= all.x0 && e.t <= all.x1, `${c.token.symbol}: event ${e.n} (${e.type}) is outside the whole window`);
    assert.deepEqual(views.map(v => v.key).filter(k => k !== 'crash' && k !== 'focus' && k !== 'all'), []);
  }
  assert.ok(checked >= 1);
  // a token that did not crash gets the whole window only; edge moments still give a 30 minute view
  const series = Array.from({ length: 300 }, (_, i) => [1000 + i * 60, 100 - i * 0.1]);
  const calm = { window: { from: 1000, to: 1000 + 300 * 60 }, market: { series, peak: { t: 1060, mcap: 100 } }, verdict: { level: 'none', crashed: false } };
  assert.deepEqual(L.chartViews(calm).map(v => v.key), ['all']);
  const edge = { ...calm, verdict: { level: 'none', crashed: true }, market: { ...calm.market, launchT: 1000 } };
  const [focus] = L.chartViews(edge);
  assert.equal(focus.key, 'focus');
  assert.equal(focus.label, 'Launch to crash');
  assert.equal(focus.x0, 1000);
  assert.ok(focus.x1 - focus.x0 >= 1800);
});

test('a short crash after a long run-up gets its own view; a fee claim hours later does not stretch the focus view', () => {
  // 30 h of minutes: a slow climb to a peak at hour 26, a fall of 95% in 20 minutes, a fee claim at hour 29
  const T0 = 1_000_000, H = 3600;
  const series = [];
  for (let t = T0; t < T0 + 30 * H; t += 60) {
    const sinceTop = t - (T0 + 26 * H);
    series.push([t, sinceTop < 0 ? 100 + t / 1e4 - T0 / 1e4 : Math.max(5, 1000 - sinceTop * 0.8)]);
  }
  const peakT = T0 + 26 * H;
  const c = {
    window: { from: T0, to: T0 + 30 * H },
    verdict: { level: 'signal', crashed: true },
    market: { series, launchT: T0, peak: { t: peakT, mcap: 1000 }, bursts: [{ start: peakT + 300, end: peakT + 330, afterPeak: true, sol: 50, sellers: [] }] },
    events: [{ type: 'peak', t: peakT }, { type: 'fee', t: T0 + 29 * H, label: 'creator fee claim' }],
  };
  const views = L.chartViews(c);
  assert.deepEqual(views.map(v => v.key), ['crash', 'all']);
  const [crash] = views;
  assert.equal(crash.label, 'The crash');
  assert.ok(crash.x0 <= peakT && crash.x1 >= L.firstBelow(c, 0.2), 'the crash view runs from before the peak past the first minute below 20%');
  assert.ok(crash.x1 - crash.x0 < 6 * H, 'the crash view is hours, not the whole day');
  assert.ok(crash.x1 < T0 + 29 * H, 'the late fee claim is not in the crash view');
});

test('chart events: cliffs are numbered events, events outside the window get no number', () => {
  const c = fixture();
  const evs = L.chartEvents(c);
  const cliffs = evs.filter(e => e.type === 'cliff');
  assert.equal(cliffs.length, c.market.cliffs.length, 'every cliff is an event, once');
  assert.ok(cliffs.every(e => e.n != null));
  const ns = evs.filter(e => e.n != null).map(e => e.n);
  assert.deepEqual(ns, ns.map((_, i) => i + 1), 'numbers run 1, 2, 3 in time order');
  const outside = L.chartEvents({ window: { from: 1000, to: 5000 }, market: { series: [[1000, 1], [1060, 2]] }, events: [{ type: 'migration', t: 99 }, { type: 'peak', t: 1060 }] });
  assert.equal(outside[0].inWindow, false);
  assert.equal(outside[0].n, null);
  assert.equal(outside[1].n, 1);
  // a fall the engine describes as one stretch marks its lowest point on the chart
  const low = L.chartEvents({ window: { from: 1000, to: 9000 }, market: { series: [[1000, 1], [1060, 100], [5000, 3]], peak: { t: 1060, mcap: 100 }, fallAfterPeak: { fromT: 1060, toT: 5000, toMcap: 3000, fallPct: 97 } }, events: [{ type: 'peak', t: 1060 }] }).find(e => e.type === 'low');
  assert.equal(low.t, 5000);
  assert.equal(low.label, 'Lowest market cap after the peak, $3.0k: 97% below the peak, 66 min after it');
});

test('time labels carry the date across midnight or over 12 h, never HH:MM alone', () => {
  const day = Date.UTC(2026, 11, 3) / 1000;
  const cross = L.timeTicks(day + 22 * 3600, day + 26 * 3600, 900);
  assert.equal(cross.dated, true);
  assert.ok(cross.ticks.length >= 2 && cross.ticks.every(t => t.sub && /^(Dec 3|Dec 4)$/.test(t.sub)));
  const long = L.timeTicks(day + 3600, day + 3600 + 13 * 3600, 900);
  assert.equal(long.dated, true);
  const short = L.timeTicks(day + 3600, day + 5 * 3600, 900);
  assert.equal(short.dated, false);
  assert.equal(short.day, 'Dec 3');
  assert.ok(short.ticks.every(t => t.sub === null));
  const narrow = L.timeTicks(day, day + 6 * 3600, 300);
  const wide = L.timeTicks(day, day + 6 * 3600, 1100);
  assert.ok(narrow.ticks.length < wide.ticks.length, 'fewer ticks on narrow screens');
  assert.ok(narrow.ticks.length <= Math.floor(300 / 84) + 1);
});

test('window line has dates', () => {
  const from = Date.UTC(2026, 11, 3, 17) / 1000;
  assert.equal(L.windowText({ from, to: from + 86400, hours: 24 }), '24 h window: Dec 3 17:00 to Dec 4 17:00 UTC');
  // investigated 16 h after launch: say what the window really covers
  assert.equal(L.windowText({ from, to: from + 57094, hours: 24 }), '16 h window (24 h asked): Dec 3 17:00 to Dec 4 08:51 UTC');
  assert.equal(L.windowHours({ from, to: from + 57094, hours: 24 }), 16);
  assert.equal(L.windowText(null), null);
});

test('headline tiles always have values; the small-wallet tile is a labelled estimate', () => {
  for (const c of allCases()) {
    const tiles = L.headlineTiles(c);
    assert.ok(tiles.length >= 3, `${c.token.symbol}: only ${tiles.length} tiles`);
    for (const t of tiles) {
      assert.ok(t.value && !/^(none|n\/a|null|undefined|NaN)$/i.test(t.value), `${c.token.symbol}: tile ${t.key} has value ${t.value}`);
      if (t.sub != null) assert.ok(!/undefined|null|NaN/.test(t.sub), `${c.token.symbol}: tile ${t.key} sub ${t.sub}`);
    }
    if (!L.operatorGroup(c)) {
      const keys = tiles.map(t => t.key);
      for (const k of ['fall', 'peak', 'trades', 'traced']) assert.ok(keys.includes(k), `${c.token.symbol}: no-group case lacks the ${k} tile`);
      assert.ok(keys.includes('burst') || keys.includes('cliff'), `${c.token.symbol}: no burst or cliff tile`);
    }
  }
  const small = L.headlineTiles(fixture()).find(t => t.key === 'small');
  assert.equal(small.value, '~4,329');
  assert.equal(small.sub, '48 of 60 sampled, 95% range 3,691 to 4,771');
  assert.equal(small.level, 'likely');
  assert.equal(small.estimate, true);
  // the sample is 60 wallets; funding was found for 41 of them; with no linked wallet there is no tile
  const v2 = { ...fixture(), volume: { ...fixture().volume, sampleSize: 60, sampled: 41, linked: 12, estimate: 1083, ciLow: 700, ciHigh: 1500 } };
  assert.equal(L.headlineTiles(v2).find(t => t.key === 'small').sub, '12 of 60 sampled (funding found for 41), 95% range 700 to 1,500');
  // the current engine: sampled is the sample size and fundingFound the wallets whose funding was found
  const v3 = { ...fixture(), volume: { ...fixture().volume, sampleSize: 60, sampled: 60, fundingFound: 44, linked: 41, estimate: 3671, ciLow: 2996, ciHigh: 4227 } };
  assert.equal(L.headlineTiles(v3).find(t => t.key === 'small').sub, '41 of 60 sampled (funding found for 44), 95% range 2,996 to 4,227');
  const none = { ...fixture(), volume: { ...fixture().volume, sampleSize: 60, sampled: 41, linked: 0, estimate: 0, ciLow: 0, ciHigh: 380 } };
  assert.equal(L.headlineTiles(none).find(t => t.key === 'small'), undefined);
});

test('the tiles of a crash show a burst or a fall at or after the peak, never one before it', () => {
  const series = [[1000, 10], [1060, 40], [1120, 12], [1180, 100], [1240, 60], [1300, 5]];
  const c = { window: { from: 1000, to: 1400 }, verdict: { level: 'none', crashed: true }, groups: [], wallets: {},
    market: { series, peak: { t: 1180, mcap: 100 }, bursts: [{ start: 1070, end: 1080, afterPeak: false, sol: 90, sellers: ['a', 'b', 'c'] }], cliffs: [{ t: 1060, afterPeak: false, fallPct: 70, fromMcap: 40, toMcap: 12 }] } };
  assert.equal(L.crashBurst(c), null, 'a burst before the peak is not the crash');
  const cliff = L.crashCliff(c);
  assert.equal(cliff.t, 1300, 'the steepest minute after the peak, not the 70% fall before it');
  assert.ok(cliff.fallPct > 90);
  const tile = L.headlineTiles(c).find(t => t.key === 'cliff');
  assert.equal(tile.label, 'Steepest one-minute fall after the peak');
  assert.ok(!L.headlineTiles(c).some(t => t.key === 'burst'));
  const after = { ...c, market: { ...c.market, bursts: [...c.market.bursts, { start: 1250, end: 1260, afterPeak: true, sol: 20, sellers: ['d'] }, { start: 1270, end: 1271, afterPeak: true, boughtBack: true, sol: 60, sellers: ['e'] }] } };
  assert.equal(L.crashBurst(after).start, 1250, 'the biggest burst after the peak that was not bought back');
  // the steepest minute of a fall the engine described as one stretch, when no cliff is after the peak
  const st = { t: 1240, fromMcap: 100, toMcap: 60, fallPct: 40 };
  assert.equal(L.crashCliff({ ...c, market: { ...c.market, fallAfterPeak: { steepest: st } } }), st);
});

test('method line shows the first run, never the cached re-render', () => {
  const fx = fixture();
  const r = L.firstRunText(fx.usage);
  assert.equal(r.recorded, true);
  assert.equal(r.text, 'Investigated Dec 3, 2026 08:48 UTC: 124 CoinGecko calls, 2,874 Solana RPC calls, 2,874 Helius credits, 131 seconds (helius RPC).');
  const v1 = L.firstRunText({ coingeckoCalls: 5, rpcCalls: 0, seconds: 5 });
  assert.equal(v1.recorded, false);
  assert.equal(v1.text, 'The cost of the first run was not recorded for this case version.');
  assert.equal(L.investigatedAt(fx), Date.parse('2026-12-03T08:48:59.000Z') / 1000);
});

test('data quality counters and trace failures read in plain words', () => {
  assert.deepEqual(L.countOf(3), { count: 3, sol: null });
  assert.deepEqual(L.countOf({ count: 3, sol: 1.84 }), { count: 3, sol: 1.84 });
  assert.equal(L.countOf(undefined), null);
  assert.equal(L.traceFailureText({ traceFailures: { funding: 2, sweep: 1, skipped: 0 } }), '2 funding traces failed, 1 exit trace failed');
  assert.equal(L.traceFailureText({ traceFailures: { funding: 0, sweep: 0, skipped: 0 } }), null);
});

test('weak groups carry a busy tag', () => {
  assert.equal(L.busyTag({ headBusy: true, headActivity: { n: 1000, spanSec: 1934 } }), 'busy address: 1,000 transactions in 32 min');
  assert.equal(L.busyTag({ headBusy: false, headActivity: { n: 5, spanSec: 10 } }), null);
  const fx = fixture();
  assert.equal(L.mainGroup(fx).id, 'G1');
  assert.deepEqual(L.weakGroups(fx).map(g => g.id), ['G2']);
});

test('memo: sentences keep their cites and paragraphs; footer names the writer', () => {
  const fx = fixture();
  const paras = L.memoParagraphs(fx.memo);
  assert.equal(paras.length, 3);
  assert.equal(paras.flat().length, fx.memo.sentences.length);
  assert.deepEqual(paras[1][0].cites, ['dump_0', 'cliff_0']);
  assert.equal(L.memoFooter(fx.memo), `Written by Claude (claude-opus-5-5); ${fx.memo.sentences.length} sentences, each checked against the findings it cites.`);
  const restates = 'Written by the agent from fixed sentence rules: each sentence restates the exhibits numbered after it, and every value, address and time in it was checked against them.';
  assert.equal(L.memoFooter({ mode: 'template', text: 'x', note: 'The checker rejected the draft.' }), `${restates} The checker rejected the draft.`);
  assert.equal(L.memoFooter({ mode: 'claude', checked: false, sentences: [] }), restates);
  assert.doesNotMatch(restates, /template|fallback/i, 'the only memo a visitor sees is not presented as a fallback');
  const v1 = L.memoParagraphs({ mode: 'template', text: 'One.\n\nTwo.' });
  assert.deepEqual(v1.map(p => p[0].text), ['One.', 'Two.']);
});

test('rich text finds full addresses and signatures in prose', () => {
  const parts = L.tokenizeRich(`Funded by ${AGENT} in ${SIG1}.`);
  assert.deepEqual(parts.map(p => p.type), ['text', 'addr', 'text', 'sig', 'text']);
  assert.equal(parts[1].value, AGENT);
  assert.equal(parts[3].value, SIG1);
  // a hex Jito bundle id is one word, never cut into a false address; a signature is 64 to 90 characters
  const BUNDLE = 'c8b5a2f0e1d94c7b3a6f2e8d1c0b9a7f6e5d4c3b2a1f0e9d8c7b6a5f4e3d2c1b';
  assert.deepEqual(L.tokenizeRich(`in Jito bundle ${BUNDLE} at slot 1`).map(p => p.type), ['text']);
  const short = SIG1.slice(0, 66);
  assert.deepEqual(L.tokenizeRich(`see ${short}.`).map(p => p.type), ['text', 'sig', 'text']);
  // with the exhibit numbers, "finding dump_0" reads as a jump to its exhibit
  const ex = L.tokenizeRich('sold in the burst (finding dump_0) and in finding cliff_1.', new Map([['dump_0', 4], ['cliff_1', 6]]));
  assert.deepEqual(ex.filter(p => p.type === 'finding').map(p => [p.id, p.n]), [['dump_0', 4], ['cliff_1', 6]]);
  assert.deepEqual(L.tokenizeRich('a finding dump_0 here').map(p => p.type), ['text'], 'without the numbers the words stay as they are');
  assert.deepEqual(L.tokenizeRich('see finding nope_9', new Map([['dump_0', 4]])).map(p => p.type), ['text'], 'an unknown finding is left as text');
});

test('job elapsed time uses the server clock and is never negative', () => {
  assert.equal(L.jobElapsed(10_000, 4_000), 6);
  assert.equal(L.jobElapsed(4_000, 10_000), 0);
  assert.equal(L.jobElapsed(undefined, 10_000), 0);
  assert.equal(L.jobBase({ started: 123 }), 123);
  assert.equal(L.jobBase({ started: null, log: [{ stage: 'start', t: 77 }] }), 77);
  assert.equal(L.fmtEta(130), 'about 2 minutes');
  assert.equal(L.fmtEta(0), 'any moment now');
});

test('agent chip says when the next scan runs', () => {
  const next = Date.UTC(2026, 11, 5, 14, 0) / 1000;
  assert.deepEqual(L.agentChipText({ status: { demo: true } }), { text: 'Public demo: saved cases', live: false });
  assert.deepEqual(L.agentChipText({ agent: { watch: { enabled: true, nextRunAt: new Date(next * 1000).toISOString() } }, nowSec: next - 600 }), { text: 'Agent watching, next scan 14:00 UTC', live: true });
  assert.deepEqual(L.agentChipText({ status: { watch: { enabled: true, intervalMin: 60, lastRuns: [{ t: (next - 3600) * 1000 }] } }, nowSec: next - 60 }), { text: 'Agent watching, next scan 14:00 UTC', live: true });
  assert.equal(L.agentChipText({ status: { queue: { running: { id: 'x' }, waiting: [1, 2] } } }).text, 'Agent investigating now, 2 waiting');
  assert.equal(L.agentChipText({ status: { watch: { enabled: false } } }).text, 'Agent on call: watch mode off');
});

test('the memo and signer come out of a jsonParsed transaction', () => {
  const memo = `rugdetective/1 FyGDTJSS1U6F3kgiAxZZAppF1XyzoByg4gTPMcADpump proven sha256:${'a'.repeat(64)} prev:-`;
  const tx = {
    slot: 390000000, blockTime: 1796300000,
    meta: { err: null, innerInstructions: [], logMessages: [`Program ${L.MEMO_PROGRAM} invoke [1]`, `Program log: Memo (len ${memo.length}): ${JSON.stringify(memo)}`, `Program ${L.MEMO_PROGRAM} success`] },
    transaction: { signatures: [SIG1], message: { accountKeys: [{ pubkey: AGENT, signer: true, writable: true }, { pubkey: L.MEMO_PROGRAM, signer: false, writable: false }], instructions: [{ program: 'spl-memo', programId: L.MEMO_PROGRAM, parsed: memo, stackHeight: null }] } },
  };
  assert.deepEqual(L.extractMemoFromTx(tx), { memo, signer: AGENT, slot: 390000000, blockTime: 1796300000, failed: false });
  const fromLog = structuredClone(tx);
  fromLog.transaction.message.instructions = [];
  assert.equal(L.extractMemoFromTx(fromLog).memo, memo);
  const failed = structuredClone(tx);
  failed.meta.err = { InstructionError: [0, 'Custom'] };
  assert.equal(L.extractMemoFromTx(failed).failed, true);
  assert.equal(L.extractMemoFromTx(null), null);
});

test('the direct Solana read sends getTransaction to the right cluster', async () => {
  const calls = [];
  const fetchImpl = async (url, opts) => { calls.push({ url, body: JSON.parse(opts.body) }); return { ok: true, json: async () => ({ result: { slot: 5, blockTime: 6, meta: { err: null, logMessages: [] }, transaction: { message: { accountKeys: [AGENT], instructions: [{ programId: L.MEMO_PROGRAM, parsed: 'hi' }] } } } }) }; };
  const r = await L.readTxDirect(SIG1, 'devnet', { fetchImpl });
  assert.equal(calls[0].url, 'https://api.devnet.solana.com');
  assert.equal(calls[0].body.method, 'getTransaction');
  assert.deepEqual(calls[0].body.params, [SIG1, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0, commitment: 'confirmed' }]);
  assert.deepEqual(r, { memo: 'hi', signer: AGENT, slot: 5, blockTime: 6, failed: false });
  await L.readTxDirect(SIG1, undefined, { fetchImpl });
  assert.equal(calls[1].url, 'https://api.mainnet-beta.solana.com');
  await assert.rejects(L.readTxDirect('nope', 'devnet', { fetchImpl }), /not a transaction signature/);
  await assert.rejects(L.readTxDirect(SIG1, 'devnet', { fetchImpl: async () => ({ ok: true, json: async () => ({ result: null }) }) }), /not found/);
  await assert.rejects(L.readTxDirect(SIG1, 'devnet', { fetchImpl: async () => ({ ok: false, status: 429 }) }), /429/);
  assert.equal(L.sealTxUrl(SIG1, 'devnet'), `https://solscan.io/tx/${SIG1}?cluster=devnet`);
  assert.equal(L.sealTxUrl(SIG1, 'mainnet-beta'), `https://solscan.io/tx/${SIG1}`);
});

test('Verify: passes on the sealed case, fails after a one byte change, and says what differs', async () => {
  const fx = fixture();
  const sha = await sha256Hex(sealedText(fx));
  const memo = sealMemo({ mint: fx.mint, level: fx.verdict.level, sha256: sha, prev: null });
  const read = { memo, signer: AGENT, slot: 391234567, blockTime: 1796300000, failed: false };
  const seal = { sha256: sha, sig: SIG1, slot: 391234567, blockTime: 1796300000, level: 'proven', prev: null, status: 'confirmed' };
  const base = { seal, seals: [seal], read, parsed: parseSealMemo(memo), caseMint: fx.mint, agentWallet: AGENT };

  const ok = L.compareSeal({ ...base, pageHash: sha });
  assert.equal(ok.ok, true);
  assert.equal(ok.kind, 'match');
  assert.equal(ok.summary, 'This page matches the seal written at slot 391,234,567 on Dec 3, 2026 12:13 UTC.');

  // re-rendered fields (generatedAt, usage, memo.usage) are outside the seal
  const rerender = structuredClone(fx);
  rerender.generatedAt = '2026-12-06T00:00:00.000Z';
  rerender.usage = { coingeckoCalls: 1 };
  rerender.memo.usage = { input_tokens: 1, output_tokens: 1 };
  assert.equal(await sha256Hex(sealedText(rerender)), sha);

  const raw = JSON.stringify(fx);
  const i = raw.indexOf('"name":"pup"') + 8;
  const edited = JSON.parse(raw.slice(0, i) + 'q' + raw.slice(i + 1));
  assert.equal(edited.token.name, 'qup');
  const sha2 = await sha256Hex(sealedText(edited));
  assert.notEqual(sha2, sha);
  const bad = L.compareSeal({ ...base, pageHash: sha2 });
  assert.equal(bad.ok, false);
  assert.equal(bad.kind, 'differs');
  assert.equal(bad.checks.find(k => k.id === 'hash').ok, false);

  const newer = { sha256: sha2, sig: SIG2, slot: 391300000, status: 'confirmed' };
  const again = L.compareSeal({ ...base, seals: [newer, seal], pageHash: sha2 });
  assert.equal(again.kind, 'newer');
  assert.equal(again.other.sig, SIG2);
  assert.match(again.summary, /^The case was investigated again after this seal; the latest seal is at slot 391,300,000/);

  assert.equal(L.compareSeal({ ...base, pageHash: sha, read: { ...read, signer: SIG2.slice(0, 44) } }).kind, 'signer');
  assert.equal(L.compareSeal({ ...base, pageHash: sha, agentWallet: null }).ok, false);
  const other = sealMemo({ mint: AGENT, level: 'proven', sha256: sha, prev: null });
  assert.equal(L.compareSeal({ ...base, pageHash: sha, read: { ...read, memo: other }, parsed: parseSealMemo(other) }).kind, 'mint');
  assert.equal(L.compareSeal({ ...base, pageHash: sha, read: { ...read, memo: 'gm' }, parsed: parseSealMemo('gm') }).kind, 'memo');
  assert.equal(L.compareSeal({ ...base, pageHash: sha, read: { ...read, failed: true } }).ok, false);
  assert.equal(L.SEAL_DISCLAIMER, 'A seal proves the evidence was not edited after it was written to Solana. It does not prove the verdict is right.');
});

test("Verify: when the site's seal list disagrees with the chain, the list is blamed, not the page", async () => {
  const fx = fixture();
  const sha = await sha256Hex(sealedText(fx));
  const older = 'b'.repeat(64);
  // the chain carries the older memo for the newest seal's signature; the page is unchanged
  const memo = sealMemo({ mint: fx.mint, level: 'proven', sha256: older, prev: null });
  const seal = { sha256: sha, sig: SIG1, slot: 391234567, status: 'confirmed' };
  const res = L.compareSeal({ seal, seals: [seal], read: { memo, signer: AGENT, slot: 391234567, blockTime: 1796300000 }, parsed: parseSealMemo(memo), pageHash: sha, caseMint: fx.mint, agentWallet: AGENT });
  assert.equal(res.ok, false);
  assert.equal(res.kind, 'list');
  assert.equal(res.summary, `The site's seal list says this seal covers ${sha}, but the chain says ${older}, so the list cannot be trusted.`);
  assert.equal(res.checks.find(k => k.id === 'list').ok, false);
  // a wrong token still wins over the list (it is not this case's seal at all)
  const other = sealMemo({ mint: AGENT, level: 'proven', sha256: older, prev: null });
  assert.equal(L.compareSeal({ seal, seals: [seal], read: { memo: other, signer: AGENT }, parsed: parseSealMemo(other), pageHash: sha, caseMint: fx.mint, agentWallet: AGENT }).kind, 'mint');
});

test('the browser reads devnet seals directly; mainnet goes through the server (public RPC answers web pages 403)', () => {
  assert.equal(L.canReadInBrowser('devnet'), true);
  assert.equal(L.canReadInBrowser('mainnet-beta'), false);
  assert.equal(L.canReadInBrowser(undefined), false);
  assert.equal(L.BROWSER_RPC.devnet, 'https://api.devnet.solana.com');
});

test('agent runs: only candidates with a score count as scored', () => {
  const run = { t: '2026-12-05T23:39:00.000Z', found: 8, candidates: [
    { mint: AGENT, name: 'QRL / SOL', score: 327.5, decision: 'investigate', reason: 'picked' },
    { mint: AGENT, name: 'MQIM / SOL', score: 0, decision: 'control', reason: 'control' },
    { mint: AGENT, name: 'A / SOL', score: 12.1, decision: 'skip' },
    { mint: AGENT, name: 'B / SOL', score: 3, decision: 'skip' },
    { mint: AGENT, name: 'C / SOL', score: 1, decision: 'skip' },
    { mint: AGENT, name: 'D / SOL', score: 0.4, decision: 'skip' },
    { mint: AGENT, name: 'USDX / USDC', score: null, decision: 'skip', reason: 'not a SOL pair' },
    { mint: AGENT, name: 'Plato / SOL', score: null, decision: 'skip', reason: 'already investigated' },
  ] };
  const sm = L.runSummary(run);
  assert.equal(sm.found, 8);
  assert.equal(sm.candidates, 8);
  assert.equal(sm.scored, 6);
  assert.equal(sm.opened.length, 1);
  assert.equal(sm.control.name, 'MQIM / SOL');
  assert.equal(L.runCountText(sm), '8 crashed pools found, 6 scored');
  assert.equal(L.runCountText(sm, 'pools'), '8 pools found, 6 scored');
  // a v1 run (no candidates) reports only what it found
  const v1 = L.runSummary({ t: 1796300000, found: 3, queued: [AGENT] });
  assert.equal(v1.scored, null);
  assert.equal(L.runCountText(v1), '3 crashed pools found');
  assert.deepEqual(v1.opened, [{ mint: AGENT }]);
});

test('stats count the stamp each card wears, so the strip agrees with the filter chips', () => {
  const list = [
    { verdict: { level: 'proven', crashed: true }, source: 'watch' },
    { verdict: { level: 'none', crashed: true } },
    { verdict: { level: 'none', crashed: false } },
    { verdict: { level: 'signal', crashed: true } },
  ];
  const st = L.caseStats(list);
  assert.equal(st.byLevel.none, 2, 'byLevel keeps the stored level (as /api/agent counts)');
  assert.equal(st.byKey.none, 1);
  assert.equal(st.byKey.notcrash, 1);
  assert.equal(st.byKey.proven, 1);
  assert.equal(st.watch, 1);
  assert.deepEqual(L.STAMP_ORDER, ['proven', 'likely', 'signal', 'none', 'inconclusive', 'notcrash']);
  for (const k of L.STAMP_ORDER) assert.equal(st.byKey[k], list.filter(c => L.verdictKey(c.verdict) === k).length);
});

test("'Token created' only when launchT is the creation; v1 files with an earlier migration say first trade", () => {
  const pois = { version: 1, window: { from: 1794890564, to: 1794977024 }, market: { launchT: 1794890624, migrationT: 1758777981, series: [[1794890580, 1], [1794890640, 2]] },
    events: [{ type: 'migration', t: 1758777981, label: 'Left the bonding curve' }, { type: 'launch', t: 1794890624, label: 'Token created' }] };
  assert.equal(L.launchKnown(pois), false);
  const ev = L.chartEvents(pois).find(e => e.type === 'launch');
  assert.equal(ev.label, 'First trade in the window');
  const pup = { version: 1, market: { launchT: 1796230773, migrationT: 1796230917 }, events: [{ type: 'launch', t: 1796230773, label: 'Token created' }] };
  assert.equal(L.launchKnown(pup), true);
  assert.equal(L.chartEvents(pup)[0].label, 'Token created');
  assert.equal(L.launchKnown({ dev: { createT: 5 }, market: { launchT: 9, migrationT: 1 } }), true, 'v2 create time wins');
  assert.equal(L.launchKnown({ market: {} }), false);
  for (const c of savedCases()) {
    if (c.market && c.market.migrationT < c.market.launchT) assert.ok(L.chartEvents(c).every(e => e.label !== 'Token created'), `${c.token.symbol}: says Token created after an earlier migration`);
  }
});

test('exhibits without a transaction link say where their numbers come from', () => {
  const fx = fixture();
  const byId = id => fx.findings.find(f => f.id === id);
  assert.equal(L.findingSource(byId('dev_funding'), fx), null, 'linked exhibits need no source line');
  const pnl = L.findingSource(byId('group_pnl'), fx);
  assert.equal(pnl.to, 'wallets');
  assert.match(pnl.text, /^Computed from the trades of the \d[\d,]* wallets of group G1 among the [\d,]+ CoinGecko trades in the window, so no single transaction holds this number\. The wallet table lists/);
  assert.match(pnl.text, /creator fees come from the fee claim transactions/);
  const hidden = L.findingSource(byId('hidden_trades'), fx);
  assert.equal(hidden.to, 'timeline');
  assert.match(hidden.text, /include_anomalous=true/);
  assert.match(L.findingSource({ id: 'fake_volume', numbers: { sampled: 60 } }, fx).text, /random sample of 60 small wallets/);
  assert.equal(L.findingSource({ id: 'no_group', numbers: {} }, { wallets: {} }).text, 'No wallets were traced for this case, so no funding links could be checked.');
  // every exhibit of every case is either linked or explained
  for (const c of allCases()) for (const f of c.findings || []) {
    const linked = (f.evidence || []).some(e => e && (e.sig || e.addr));
    const src = L.findingSource(f, c);
    assert.ok(linked || (src && src.text && !/undefined|null|NaN/.test(src.text)), `${c.token.symbol}: ${f.id} has neither links nor a source`);
  }
});

test('the home case file shows the strongest exhibits that open a transaction, in exhibit order', () => {
  const fx = fixture();
  const ex = L.heroExhibits(fx, 3);
  assert.equal(ex.length, 3);
  assert.ok(ex.every(x => L.isSignature(x.ev.sig) && x.lv === 'proven'));
  assert.deepEqual(ex.map(x => x.no), ex.map(x => x.no).slice().sort((a, b) => a - b));
  assert.ok(ex.some(x => x.f.id === 'operator_group'), 'the group exhibit leads the story');
  assert.deepEqual(L.heroExhibits({ findings: [{ id: 'x', level: 'info', evidence: [{ addr: AGENT }] }] }), [], 'an account link alone is not a transaction');
});

test('role chips name the dev, the funder, labels and group members', () => {
  const fx = fixture();
  const roles = L.walletRoles(fx);
  const g = L.mainGroup(fx);
  assert.deepEqual(roles.get(fx.dev.addr).map(r => r.text).slice(0, 1), ['dev']);
  assert.equal(roles.get(g.head)[0].text, 'funder of G1');
  assert.equal(roles.get(g.head)[0].kind, 'g-proven');
  const [addr, label] = Object.entries(fx.labels)[0];
  assert.ok(roles.get(addr).some(r => r.text === label.name && r.kind === `kind-${label.kind}`));
  const member = g.members.find(m => m !== fx.dev.addr);
  assert.ok(roles.get(member).some(r => r.text === 'G1'));
  assert.ok([...roles.values()].every(list => list.length <= 2));
  const weak = L.weakGroups(fx)[0];
  assert.equal(roles.get(weak.head)[0].text, `shared funder ${weak.id}`);
  // the head of a group tied by on-chain links is not its funder; a funder in its own group names it once
  const A = AGENT, B = 'AVzP2GeRmqGphJsMxWoqjpUifPpCret7LqWhD8NWQK49', D = '3vTyBaUecKjVHzY4LJ64qWi65qwEtVm4VR27JAVaB2mM';
  const linkCase = { dev: { addr: A }, groups: [{ id: 'G1', level: 'proven', head: A, headKind: 'link', members: [A, B] }, { id: 'G2', level: 'likely', head: D, headKind: 'funder', members: [D, B] }], wallets: { [A]: { group: 'G1', roles: ['dev'] }, [B]: { group: 'G1', roles: [] }, [D]: { group: 'G2', roles: [] } } };
  const r2 = L.walletRoles(linkCase);
  assert.deepEqual(r2.get(A).map(r => r.text), ['dev', 'G1']);
  assert.deepEqual(r2.get(D).map(r => r.text), ['funder of G2']);
  assert.equal(L.isFunderHead({ head: A, headKind: 'link' }), false);
  assert.equal(L.isFunderHead({ head: A, sources: [{ addr: B }] }), false, 'an older file: a head that is not among the sources');
});

test('the money flow names a funder only for a funder group, and says how the others are tied', () => {
  const A = AGENT, B = 'AVzP2GeRmqGphJsMxWoqjpUifPpCret7LqWhD8NWQK49';
  const link = { id: 'G1', level: 'proven', head: A, headKind: 'link', sources: [], members: [A, B, 'x'], links: { cosign: 2, bundle: 1, adjacent: 0 } };
  assert.deepEqual(L.funderSummary(link), { kind: 'link', head: A, ties: ['2 pairs of wallets signed the same transaction', '1 pair of wallets in one Jito bundle'] });
  assert.equal(L.groupTieText(link), 'tied by on-chain links, not by a shared funder');
  const fund = { id: 'G1', level: 'proven', head: A, headKind: 'funder', sources: [{ addr: A, wallets: 204 }, { addr: B, wallets: 3 }], fundedSol: 615.02, relayFunded: 204, members: Array.from({ length: 229 }, (_, i) => `w${i}`), links: { cosign: 0 } };
  const fs1 = L.funderSummary(fund);
  assert.equal(fs1.kind, 'funder');
  assert.equal(fs1.wallets, 207, 'the wallets its sources funded, not the size of the group');
  assert.equal(fs1.otherSources, 1);
  assert.equal(L.groupTieText(fund), '207 funded by 2 wallets, 204 of them through pass-through relays; the rest are tied by on-chain links');
  assert.equal(L.groupTieText({ ...fund, sources: [{ addr: A, wallets: 229 }], relayFunded: 0 }), 'all funded directly by one wallet');
  assert.equal(L.groupTieText({ ...fund, sources: [{ addr: A, wallets: 229 }], relayFunded: 229 }), 'all funded through pass-through relays by one wallet');
  assert.deepEqual(L.linkPairs({ fee_share: 1, lockstep: 3, new_kind: 2 }), ['1 address named by the dev to receive its creator fees', '3 pairs of wallets that traded in the same slots again and again', '2 new kind links']);
});

test('the operator group is the group of a proven or likely verdict only; the other strong groups are listed apart', () => {
  const g1 = { id: 'G1', level: 'proven', members: ['a', 'b'], crashSellers: 1 };
  const g2 = { id: 'G2', level: 'likely', members: ['c', 'd', 'e'], crashSellers: 3 };
  const g3 = { id: 'G3', level: 'proven', members: ['f', 'g', 'h', 'i'], crashSellers: 3 };
  const g4 = { id: 'G4', level: 'weak', members: ['j', 'k'], crashSellers: 9 };
  const groups = [g1, g2, g3, g4];
  assert.equal(L.operatorGroup({ verdict: { level: 'proven' }, groups }), g1);
  assert.deepEqual(L.sideGroups({ verdict: { level: 'proven' }, groups }).map(g => g.id), ['G3', 'G2']);
  // under a signal or no-group verdict no group explains the crash: none is the operator, all are side groups
  assert.equal(L.operatorGroup({ verdict: { level: 'signal' }, groups }), null);
  assert.deepEqual(L.sideGroups({ verdict: { level: 'none' }, groups }).map(g => g.id), ['G3', 'G2', 'G1']);
  assert.ok(!L.headlineTiles({ verdict: { level: 'none', crashed: true }, groups, market: {} }).some(t => t.key === 'group' || t.key === 'take'));
});

test('a verdict whose group did not sell in the crash says so under the stamp', () => {
  const g = { id: 'G1', level: 'proven', members: ['a', 'b', 'c', 'd', 'e'], crashSellers: 0 };
  const c = { verdict: { level: 'proven', label: 'Coordinated rug: the dev and 4 other wallets are one operator' }, groups: [g] };
  assert.equal(L.crashNote(c), 'None of the 5 wallets of group G1 sold in the crash: this verdict says who controls these wallets, not who caused the fall.');
  assert.equal(L.crashNote({ ...c, groups: [{ ...g, crashSellers: 1 }] }), 'Only one of the 5 wallets of group G1 sold in the crash: this verdict says who controls these wallets more than who caused the fall.');
  assert.equal(L.crashNote({ ...c, groups: [{ ...g, crashSellers: 3 }] }), null);
  assert.equal(L.crashNote({ ...c, verdict: { ...c.verdict, label: 'The dev and 4 other wallets are one operator; none of them sold in the crash' } }), null, 'a label that already says it needs no note');
  assert.equal(L.crashNote({ ...c, verdict: { level: 'signal', label: 'x' } }), null);
  // every stamp says what it commits to
  for (const k of Object.keys(L.STAMP_TEXT)) assert.ok(L.STAMP_HELP[k] && !/[–—]/.test(L.STAMP_HELP[k]), `stamp ${k} has no definition`);
  assert.match(L.STAMP_HELP.proven, /includes the dev, had 3 or more wallets that sold in the crash, or held 10% or more of the supply at launch/);
});

test('the v2 fixture has every v2 field and stays out of data/cases', () => {
  const fx = fixture();
  assert.equal(fx.version, 2);
  assert.ok(fx.market.cliffs.length >= 1 && fx.market.cliffs.every(cl => cl.sellers.length && cl.summary));
  // the fixture holds the first five kinds; every kind it holds has words on the page
  assert.deepEqual([...new Set(fx.links.map(x => x.kind))].sort(), ['adjacent', 'bundle', 'cosign', 'delegate', 'token_transfer']);
  assert.ok(fx.links.every(x => L.LINK_KINDS.includes(x.kind)));
  assert.ok(fx.links.every(x => L.isAddress(x.a) && L.isAddress(x.b) && L.isSignature(x.sig) && ['proven', 'likely'].includes(x.level)));
  assert.ok(fx.bundles.length && fx.bundles[0].txs.length >= 2);
  assert.ok(Object.values(fx.labels).every(l => ['bot', 'mev', 'service', 'exchange', 'launchpad', 'program'].includes(l.kind)));
  assert.ok(fx.groups.every(g => ['proven', 'likely', 'weak'].includes(g.level) && g.links));
  assert.ok(fx.findings.some(f => f.level === 'fact'));
  const ids = new Set(fx.findings.map(f => f.id));
  assert.ok(fx.memo.sentences.every(s => s.cites.length && s.cites.every(id => ids.has(id) || id === 'limits')));
  assert.ok(fx.usage.firstRun && fx.usage.cached);
  assert.ok(fx.dataQuality.traceFailures);
  assert.equal(fs.existsSync(path.join(casesDir, 'ui-fixture-case-v2.json')), false);
});

test('copy rules: no em or en dashes, no dash placeholders, no dash lines in the UI files', () => {
  const files = ['index.html', 'app.js', 'lib.js', 'dom.js', 'charts.js', 'style.css', 'favicon.svg'].map(f => path.join(root, 'public', f));
  files.push(path.join(root, 'test', 'ui-fixture-case-v2.json'));
  for (const f of files) {
    if (!fs.existsSync(f)) continue;
    const s = fs.readFileSync(f, 'utf8');
    assert.ok(!/[\u2013\u2014]/.test(s), `${path.basename(f)} has an em or en dash`);
    if (f.endsWith('.json')) continue;
    assert.ok(!/(['"`>])--\1?(['"`<])/.test(s), `${path.basename(f)} has a "--" placeholder`);
    for (const line of s.split('\n')) assert.ok(!/^\s*(\/\/|\/\*|\*|<!--)?\s*[-=_~]{3,}\s*(\*\/|-->)?\s*$/.test(line), `${path.basename(f)} has a dash line: ${line}`);
  }
});

test('the home page features the strongest case whose group sold in the crash', () => {
  const v = (level, label) => ({ level, label, crashed: true });
  const list = [
    { mint: 'A', verdict: v('proven', 'Coordinated rug: the dev and 15 other wallets are one operator, and 5 of them sold in the crash'), generatedAt: '2026-12-06T10:00:00Z' },
    { mint: 'B', verdict: v('proven', 'Coordinated rug: the dev and 228 other wallets are one operator, and 66 of them sold in the crash'), generatedAt: '2026-12-01T10:00:00Z' },
    { mint: 'C', verdict: v('proven', 'One operator: the dev and 2 other wallets'), generatedAt: '2026-12-07T10:00:00Z' },
    { mint: 'D', verdict: v('likely', 'Likely one operator: the dev and 70 other wallets, and 90 of them sold in the crash'), generatedAt: '2026-12-08T10:00:00Z' },
  ];
  assert.equal(L.pickFeatured(list).mint, 'B');
  assert.equal(L.crashSellersOf(list[0]), 5);
  assert.equal(L.crashSellersOf(list[2]), 0);
  assert.equal(L.crashSellersOf(null), 0);
});

test('a fall before the peak never stands for the case among the hero exhibits', () => {
  const SIG = '5'.repeat(88);
  const c = { findings: [
    { id: 'cliff_0', level: 'proven', numbers: { afterPeak: false }, evidence: [{ sig: SIG }] },
    { id: 'link_cosign', level: 'proven', evidence: [{ sig: SIG }] },
    { id: 'cliff_1', level: 'proven', numbers: { afterPeak: true }, evidence: [{ sig: SIG }] },
  ] };
  assert.deepEqual(L.heroExhibits(c, 3).map(x => x.f.id), ['link_cosign', 'cliff_1']);
});

test('a value that rounds to zero never shows as "-0", and "+" only goes on a value above zero', () => {
  assert.equal(L.fmtSol(-0.001), '0 SOL');
  assert.equal(L.fmtSol(-0.5), '-0.5 SOL');
  assert.equal(L.fmtNum(-0.2, 0), '0');
  assert.equal(L.fmtUsd(-0.001), '$0.00');
  assert.equal(L.fmtUsd(-505), '-$505');
  assert.equal(L.fmtSolSigned(0.001), '0 SOL');
  assert.equal(L.fmtSolSigned(2.5), '+2.5 SOL');
  assert.equal(L.fmtSolSigned(-3), '-3 SOL');
});

test('every role and link kind in the case files has plain words, and the new engine fields read cleanly', () => {
  const raw = /\b(undefined|NaN|null)\b|[\u2013\u2014]|(^|\s)-{2}(\s|$)/;
  for (const c of allCases()) {
    const sym = c.token && c.token.symbol;
    for (const [w, v] of Object.entries(c.wallets || {})) {
      for (const r of v.roles || []) assert.ok(L.ROLE_TEXT[r], `${sym}: role ${r} of ${w} has no label`);
      const rn = L.relayNote(v.relayed);
      if (rn) assert.ok(!raw.test(rn.text) && !raw.test(rn.help), `${sym}: relay note ${rn.text}`);
      const sent = L.sentSummary(v.sweep);
      if (sent) assert.ok(L.isAddress(sent.dest) && (sent.sol == null || Number.isFinite(sent.sol)) && sent.count >= 1, `${sym}: sent summary of ${w}`);
    }
    for (const g of c.groups || []) for (const k of Object.keys(g.roleCount || {})) assert.ok(L.ROLE_TEXT[k], `${sym}: group role ${k} has no label`);
    for (const x of c.links || []) assert.ok(L.LINK_TEXT[x.kind], `${sym}: link kind ${x.kind} has no words`);
    for (const n of L.dataQualityNotes(c)) assert.ok(!raw.test(n), `${sym}: data quality note "${n}"`);
    const tiles = L.headlineTiles(c);
    for (const t of tiles) assert.ok(!raw.test(`${t.value} ${t.sub || ''}`), `${sym}: tile ${t.key}`);
  }
  assert.equal(L.roleLabel('relayer'), 'trade relayer');
  assert.ok(L.ROLE_HELP.dumper && /before or after the peak/.test(L.ROLE_HELP.dumper), 'the dumper role says it is not only the crash');
  assert.equal(L.roleLabel('linked'), 'linked trader');
  assert.ok(L.ROLE_HELP.relayer && L.NO_ROLE_TEXT && L.NO_ROLE_HELP);
  assert.equal(L.linkText('new_kind').head, 'Tied by new kind');
});

test('trades sent for others: the wallet note counts moved and escrow trades', () => {
  assert.equal(L.relayNote(null), null);
  assert.equal(L.relayNote({ rows: 5, read: 5, moved: 0, movedSol: 0, owners: 0 }), null);
  assert.equal(L.relayNote({ rows: 1073, read: 62, moved: 62, movedSol: 82.8, owners: 40 }).text, '62 trades moved to 40 owners');
  assert.match(L.relayNote({ rows: 1073, read: 62, moved: 62, movedSol: 82.8, owners: 40 }).help, /62 of its 1,073 trades read/);
  assert.equal(L.relayNote({ rows: 70, read: 25, moved: 0, escrow: 25, owners: 25 }).text, '25 trades for program accounts');
  assert.equal(L.relayNote({ rows: 9, read: 9, moved: 1, escrow: 2, owners: 3 }).text, '1 trade moved to their owners, 2 trades for program accounts');
});

test('sent SOL: the address that got the most, with the total and the count of its transfers', () => {
  const A = 'AVzP2GeRmqGphJsMxWoqjpUifPpCret7LqWhD8NWQK49', B = '3vTyBaUecKjVHzY4LJ64qWi65qwEtVm4VR27JAVaB2mM';
  const s = L.sentSummary({ outs: [{ to: B, dest: B, sol: 0.8, sig: SIG2, relays: [] }, { to: A, dest: A, sol: 18, sig: SIG1, relays: [], count: 14, totalSol: 168 }] });
  assert.deepEqual(s, { sig: SIG1, sol: 168, firstSol: 18, count: 14, dest: A, relays: 0, others: 1 });
  const one = L.sentSummary({ outs: [{ to: B, sol: 2, sig: SIG2, dest: A, relays: [{ relay: B }] }] });
  assert.equal(one.count, 1); assert.equal(one.sol, 2); assert.equal(one.dest, A); assert.equal(one.relays, 1);
  assert.equal(L.sentSummary({ outs: [] }), null);
  assert.equal(L.sentSummary(null), null);
});

test('group take: "up to" when the creator fees are an upper bound; the crash share reads in words', () => {
  const g = { id: 'G1', level: 'proven', members: ['a', 'b'], feeSol: 109.9, totalTakeSol: 1698.5, crashSharePct: 99.73, crashSellers: 69 };
  const c = { solUsdNow: 59.24, verdict: { level: 'proven', crashed: true }, groups: [g], market: {}, findings: [{ id: 'group_pnl', group: 'G1', numbers: { feeUpperBound: true } }] };
  assert.equal(L.feeUpperBound(c, g), true);
  const take = L.headlineTiles(c).find(t => t.key === 'take');
  assert.equal(take.value, '1,698.5 SOL');
  assert.equal(take.prefix, 'up to');
  assert.match(take.sub, /^up to about \$100\.\d+k at the SOL price when investigated; the creator fees in it are an upper bound$/);
  assert.equal(L.feeUpperBound({ ...c, findings: [{ id: 'group_pnl', group: 'G1', numbers: {} }] }, g), false);
  assert.equal(L.feeUpperBound(c, { ...g, feeSol: 0 }), false);
  // fees paid out to the fee share address only (OpenFile): not the dev's claims
  assert.equal(L.feeShareOnly(c, g), false);
  assert.equal(L.feeShareOnly({ ...c, findings: [{ id: 'group_pnl', group: 'G1', numbers: { feeUpperBound: true, feeShareOnly: true } }] }, g), true);
  assert.equal(L.crashShareText(g), '99.7% of the selling (in SOL) in one fall of the crash');
  assert.equal(L.crashShareText({ ...g, crashSellers: 0 }), null);
  assert.equal(L.crashShareText({ ...g, crashSharePct: 0 }), null);
});

test('data quality notes cover relayed trades, link checks and the links left out, never passedOnSol', () => {
  const F = '9ejr7Lmzfzk6VZia2rVnVDVCxqaaffxBn2DM9b81wXjr';
  const c = { limits: ['x'], dataQuality: {
    anomalousTrades: 12, anomalousSol: 9.6e-8,
    relayedTrades: { rows: 85, escrowRows: 24, wallets: 3, relayers: 3, reads: 120, failed: 0, capped: true, budget: false, cut: true, roleChanges: 4, untracedRanked: 5 },
    linksDropped: { busy: 0, unknown: 0, busyExit: 3, busyReceiver: 0, sniper: 0, unchecked: 0, sponsor: 64, sponsorUnchecked: 0 },
    linkChecks: { sellPays: { candidates: 41, read: 40, failed: 0, capped: true, budget: false }, exitSenders: { checked: 79, read: 30, failed: 0, capped: true, budget: false, addresses: 1, unreadAddresses: 1 }, sharedFunder: { addr: F, activity: { n: 13, spanSec: 221 }, busy: false } },
  } };
  const notes = L.dataQualityNotes(c);
  assert.equal(notes[0], '12 trades that CoinGecko flags as anomalous are included; without include_anomalous=true they would be missing.', 'a dust total is not shown as 0 SOL');
  assert.ok(notes.includes("85 trades that one wallet sent for another were booked to the wallet whose tokens moved in them, not to the sender; 24 trades for a program's account (such as an order escrow) stay booked to the sender; 3 wallets that send trades for others are marked in the wallet table and never counted as a crash seller; the roles were chosen again on the moved trades (4 traced wallets changed role). 120 transactions were read to find trades sent for others."));
  assert.ok(notes.includes("40 of 41 sells by a traced wallet in the slot of another traced wallet's first buy were read for SOL handed to that buyer inside the sell."));
  assert.ok(notes.includes("Who sent the latest transactions of a very busy exit address was read at 30 of the 79 times wallets sent SOL there, to tell an operator's own sweep address from an exchange."));
  assert.ok(notes.includes(`The address that funded the most sampled small wallets, ${F}, made 13 transactions in 4 min around then, so it is not a busy service address.`));
  assert.ok(notes.includes('67 possible links were left out by the safety checks (64 signed through gas sponsors, 3 to very busy exit addresses); the limits below say why.'));
  const every = L.dataQualityNotes({ limits: [], dataQuality: { linkChecks: { exitSenders: { checked: 4, read: 4, failed: 0, capped: false, budget: false, addresses: 1, unreadAddresses: 0 } } } });
  assert.ok(every.some(n => /was read each of the 4 times wallets sent SOL there/.test(n)), every.join(' | '));
  const one = L.dataQualityNotes({ limits: [], dataQuality: { linksDropped: { busyExit: 3, sponsor: 0 } } });
  assert.deepEqual(one, ['3 possible links to very busy exit addresses were left out by the safety checks.']);
  for (const f of ['app.js', 'lib.js', 'charts.js', 'dom.js']) assert.ok(!fs.readFileSync(path.join(root, 'public', f), 'utf8').includes('passedOnSol'), `${f} still reads passedOnSol`);
});

test('engine prose shows a negative dollar amount as "-$505" and an amount that rounds to zero as 0', () => {
  assert.equal(L.tidyText('net -8.52 SOL (about $-505 at the current SOL price of $59)'), 'net -8.52 SOL (about -$505 at the current SOL price of $59)');
  assert.equal(L.tidyText('net -0 SOL, plus up to 2.18 SOL'), 'net 0 SOL, plus up to 2.18 SOL');
  assert.equal(L.tidyText('a -0.5 SOL loss, block 10-0 x'), 'a -0.5 SOL loss, block 10-0 x');
  assert.equal(L.walletRoles({ wallets: { [AGENT]: { roles: ['relayer'] } } }).get(AGENT)[0].text, 'trade relayer');
});

test('linked traders are listed with the traced wallets but not counted as traced', () => {
  const c = { wallets: { a: { roles: ['linked'] }, b: { roles: ['dev'] }, d: { roles: [] }, e: { roles: ['linked', 'dev'] } } };
  assert.equal(L.tracedCount(c), 3);
  assert.equal(L.linkedCount(c), 1);
  for (const k of allCases()) {
    const t = k.dataQuality && k.dataQuality.traceFailures && k.dataQuality.traceFailures.traced;
    if (Number.isFinite(t) && Object.values(k.wallets || {}).some(w => (w.roles || []).includes('linked'))) assert.equal(L.tracedCount(k), t, `${k.token.symbol}: traced count`);
  }
});
