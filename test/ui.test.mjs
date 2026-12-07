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
import { verdictFor, CRASH_SELLERS_MIN, CRASH_SHARE_MIN } from '../src/engine/analyze.mjs';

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
  for (const k of Object.keys(L.STAMP_TEXT)) assert.ok(L.STAMP_HELP[k] && !/[\u2013\u2014]/.test(L.STAMP_HELP[k]), `stamp ${k} has no definition`);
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
  // one bound word per number: "up to $100.6k", never "up to about"
  assert.match(take.sub, /^up to \$100\.\d+k at the SOL price of \$59; the creator fees in it are an upper bound$/);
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

// The 20 sealed cases in data/cases, by mint (their symbols in the comments of the lists below).
const SEALED = {
  '2ep7xnDcxQ59zoFtdYKZ8GBjnjo8SxqubYetYSn7pump': 'Swan', '3Tyi3RTWCcTReJFiSoeiSJyuZ4YrScET6A5wXmoJpump': 'KNDL',
  '3v1zS9g7Uzt32tTmt6rPcH2abumx6U1S3RdhRGcUpump': 'QC', '4D4HLfSVC7HYcCCUHAGtG6QMuqnJyww2BjZP6xRGpump': 'Schrodinger',
  'AY4YmeRncieZCeBnUXxDm4CgL5hp5vKtZ6RzDZNAmanX': 'MURTIN', 'B9EfojfM1JWTEu5UwcPPYrSzn6Uu6JmowShyr3sFpump': 'FAIL',
  'BokbeXrEGkcCvr7nZm1Ve2hmH9rMdCt7x5JpkFoTpump': 'P=3N15', 'CM65K38bqGePYkNQBjGRRDYMhyxgh9xTQg2HPQTFpump': 'Pois',
  'DCVewg5k2np9mcgHqk9uCpQtH4D35nhgjYBzoaCnpump': 'Jesus', 'DpcJdsauLci4kakFX5E5C7bisptCoMVmpch3weJFpump': 'PLATO',
  'DQYyeTngpqipsEme4WEx2TxVWtqoZLmumm4K2XHmpump': 'QROK', 'FyGDTJSS1U6F3kgiAxZZAppF1XyzoByg4gTPMcADpump': 'pup',
  'G5qsRcW6wXui5gj1SRYZ7JsTTzfb4pjCEVuFbsnDpump': 'TWIN', 'GBQFgn3aJSmsG78wd1JYhhe5Nu2AdLiJqXQYeZeipump': 'Blep',
  'Ggec5nKaN6mohmd2XbMai5kijZwp9TG18zTLEkU1nGry': 'Hanukkah', 'GzheoRy2WDYmQpGeUmzAueawfJ6JxYuShh6yCaEopump': 'MOOSUZY',
  'Hqvn717SjNvrn76t4zWrVDJj28rmt2GkaVpY9gXTpump': '2FA', 'HtAJygwwbzgND8MQLAmYo9Z1pJEqvV9fLXotnSW2RPEK': 'SURVIVE',
  'mz8Z8mcL9CbpiVNMW5q2uuMb4woZpq7jEiRX3qepump': 'OpenFile', 'SAFEPEaHa339vjPuLPjtZuAv8romUqgJsDJAC5rZWpf': 'QTERM',
  'E7NF5SXkLybXKQkKFJ97zUtcoE6eBvZYmwbudNL4pump': 'UP', 'FgW5h66fLCs9zEpga3FGt5Tb6ZeSDRbbJyLH6xhrijNE': 'IR',
  'Brk2SAbo4gVF7BsjiKyNztVXkZDycfhMHkHmSQu9YfvX': 'QCAT', '4EtuAKxrk6qbJnmHDc2YAHchLMwjxFtKMfTJS4DaRTjq': 'maxxxing',
  '6E5fvvGPJUEhFgjz58tEwppXFYTsqaMFoyHXj2FEahhd': 'insane', 'GviMXQYgpdkTZJix1WDUxyhx8z8BoTMGfwWMis27pump': 'PMC',
};
const sealedCases = () => savedCases().filter(c => SEALED[c.mint]);
// the sold clause, or in its place clause b) when no fall after the peak met the crash rules (it counts 0)
const SOLD = /^(?:(?:none|one|both|all|\d[\d,]*) of them sold in the crash\b|no fall after the peak met the crash rules\b)/;
const balanced = s => { let d = 0; for (const ch of s) { if (ch === '(') d++; else if (ch === ')' && (d -= 1) < 0) return false; } return d === 0; };

test('verdict headline: the parts rejoin to the label word for word, never cut inside parentheses, a sold clause stays with its group', () => {
  const cases = sealedCases();
  assert.ok(cases.length > 0, 'no sealed case found in the cases folder');
  const long = [];
  for (const c of cases) {
    const label = c.verdict.label, name = SEALED[c.mint];
    const p = L.verdictParts(label);
    // the same words in the same order: only the "; " joins, a capital after them and a final full stop differ
    const back = [p.head, ...p.rest.map(r => r.replace(/\.$/, ''))].join('; ');
    assert.equal(back.length, label.length, `${name}: the parts do not rejoin to the label`);
    for (let i = 0; i < back.length; i++) {
      if (back[i] === label[i]) continue;
      assert.ok(back.slice(i - 2, i) === '; ' && back[i] === label[i].toUpperCase(), `${name}: the parts change "${label.slice(i, i + 20)}"`);
    }
    for (const r of p.rest) assert.match(r, /^[A-Z0-9].*\.$/, `${name}: detail line "${r}" needs a capital and a full stop`);
    for (const part of [p.head, ...p.rest]) assert.ok(balanced(part), `${name}: "${part}" is cut inside parentheses`);
    // a group that is named in the headline always carries whether it sold in the crash
    const clauses = L.labelClauses(label);
    if (clauses.length > 1 && SOLD.test(clauses[1])) assert.ok(p.head.endsWith(clauses[1]), `${name}: the sold clause left its group`);
    if (!label.includes('; ')) assert.deepEqual(p, { head: label, rest: [] }, `${name}: a label with no "; " stays whole`);
    // a head stays short unless it is the first clause alone or with its sold clause (nothing left to move)
    const hc = L.labelClauses(p.head);
    assert.ok(p.head.length <= 110 || hc.length === 1 || (hc.length === 2 && SOLD.test(hc[1])), `${name}: head of ${p.head.length} characters`);
    if (p.head.length > 110) long.push(name);
  }
  if (cases.length === Object.keys(SEALED).length) assert.deepEqual(long.sort(), ['2FA', 'OpenFile', 'P=3N15'], 'only 2FA (its sold clause carries a share), OpenFile and P=3N15 (no counted fall after the peak) have a head over 110 characters');
  const kndl = L.verdictParts(cases.find(c => SEALED[c.mint] === 'KNDL')?.verdict.label);
  if (kndl.head) {
    assert.equal(kndl.head, 'Crash with a burst of selling');
    assert.equal(kndl.rest.length, 2);
    assert.match(kndl.rest[0], /^Group G\d+ \(likely\) holds 2 of its 15 sellers, .*\(funding found for 2 of the 15\)\.$/);
  }
  // made up labels: a "; " in parentheses never splits, a sold clause joins its head, no label at all is empty
  assert.deepEqual(L.verdictParts('Crash with a burst of selling; group G1 (likely; 2 wallets) holds 2 sellers; none of the 3 groups is tied to the dev'),
    { head: 'Crash with a burst of selling', rest: ['Group G1 (likely; 2 wallets) holds 2 sellers.', 'None of the 3 groups is tied to the dev.'] });
  assert.deepEqual(L.verdictParts('The dev and 4 other wallets are one operator; all of them sold in the crash; another group of tied wallets had 5 crash sellers'),
    { head: 'The dev and 4 other wallets are one operator; all of them sold in the crash', rest: ['Another group of tied wallets had 5 crash sellers.'] });
  assert.deepEqual(L.verdictParts(null), { head: '', rest: [] });
  assert.deepEqual(L.verdictParts('Coordinated rug: the dev and 228 other wallets are one operator, and 80 of them sold in the crash').rest, []);
});

test('tie stamp: a proven or likely group not named as the cause of the crash wears PROVEN TIE or LIKELY TIE, from the case file and from the list', () => {
  const cases = sealedCases();
  const tie = cases.filter(c => L.stampVariant(c) === 'tie').map(c => SEALED[c.mint]).sort();
  if (cases.length === Object.keys(SEALED).length) {
    // QC is no tie: 2 of its dev's group sold in the crash with 32% of the selling in one fall
    assert.deepEqual(tie, ['2FA', 'Blep', 'FAIL', 'IR', 'Jesus', 'MURTIN', 'OpenFile', 'P=3N15', 'PLATO', 'QCAT', 'SURVIVE', 'Schrodinger', 'UP', 'insane'].sort());
  }
  for (const c of cases) {
    const name = SEALED[c.mint];
    // a case list item carries the verdict only: its label gives the same variant as the group in the case file
    assert.equal(L.stampVariant({ verdict: c.verdict }), L.stampVariant(c), `${name}: the list and the case file disagree`);
    const g = L.operatorGroup(c);
    if (L.stampVariant(c) === 'tie') {
      assert.ok(g && g.crashSellers < 3 && !/^Coordinated rug/.test(c.verdict.label), `${name}: tie without a quiet group`);
      assert.ok(!(g.devIn && g.crashSellers >= 1 && g.crashSharePct >= 10), `${name}: a tie whose dev group made 10% or more of a fall's selling`);
    }
    // the level stays the level: filters and counts are unchanged, only the stamp text, colour and help differ
    const s = L.stampInfo(c);
    assert.equal(s.key, L.verdictKey(c.verdict));
    assert.equal(s.text, s.variant ? `${L.STAMP_TEXT[s.key]} TIE` : L.STAMP_TEXT[s.key]);
    assert.equal(s.help, s.variant ? L.TIE_HELP[s.key] : L.STAMP_HELP[s.key]);
    // the tie's line on the case page: in place of crashNote, and for every tie
    const tn = L.tieNote(c);
    assert.equal(!!tn, s.variant === 'tie', `${name}: tie line`);
    // a case that crashed with no counted fall after the peak says so in place of how many sold
    if (tn) assert.match(tn, /^(Proven|Likely) tie: .*(?: sold in the crash.*, so| sold in the crash, and| counts as a crash seller and|; the steepest one-minute fall after the peak was [\d.]+%(?:, under the 30% the crash rules need)?, so) the stamp says who controls them( more than|, not) who caused the fall\.$/);
    // (when the headline already says so, the line gives the steepest fall instead of saying it twice)
    if (tn && L.noCrashEvent(c)) assert.match(tn, /(?:, but no fall after the peak met the crash rules \(the steepest one-minute fall after it was [\d.]+%\), so none of them counts as a crash seller and|; the steepest one-minute fall after the peak was [\d.]+%(?:, under the 30% the crash rules need)?, so) the stamp says who controls them, not who caused the fall\.$/, `${name}: no counted fall`);
  }
  const by = n => cases.find(c => SEALED[c.mint] === n);
  if (by('QC')) assert.equal(L.stampInfo(by('QC')).text, 'LIKELY');
  if (by('2FA')) assert.match(L.tieNote(by('2FA')), /but fewer than 3 of them sold in the crash, with under 10% of the selling in each fall, so/);
  if (by('FAIL')) assert.equal(L.tieNote(by('FAIL')), 'Proven tie: transactions tie these wallets to each other, but fewer than 3 of them sold in the crash, so the stamp says who controls them, not who caused the fall.');
  if (by('P=3N15')) assert.equal(L.tieNote(by('P=3N15')), 'Likely tie: funding patterns or weaker on-chain ties link these wallets; the steepest one-minute fall after the peak was 27.3%, under the 30% the crash rules need, so the stamp says who controls them, not who caused the fall.');
  if (by('Schrodinger')) assert.equal(L.tieNote(by('Schrodinger')), 'Proven tie: transactions tie these wallets to each other, but only one of these 5 wallets sold in the crash, so the stamp says who controls them more than who caused the fall.');
  // the label rules on their own
  const v = (level, label, crashed = true) => ({ verdict: { level, label, crashed } });
  assert.equal(L.stampVariant(v('proven', 'Coordinated rug: the dev and 5 other wallets are one operator, and one of them sold in the crash')), null);
  assert.equal(L.stampVariant(v('proven', 'coordinated rug: the dev and 5 other wallets are one operator, and one of them sold in the crash')), null);
  assert.equal(L.stampVariant(v('proven', 'The dev and 1 other wallet are one operator; both of them sold in the crash, under 10% of the selling in each of its falls')), 'tie');
  assert.equal(L.stampVariant(v('likely', 'Likely one operator: the dev and 14 other wallets; 2 of them sold in the crash')), null, 'the dev group made 10% or more of a fall');
  assert.equal(L.stampVariant(v('likely', 'Likely one operator: the dev and 14 other wallets; 2 of them sold in the crash, under 10% of the selling in each of its falls')), 'tie');
  assert.equal(L.stampVariant(v('proven', 'The dev and 2 other wallets are one operator; all of them sold in the crash')), null);
  assert.equal(L.stampVariant(v('likely', 'Likely one operator behind 6 wallets, 4 of which sold in the crash')), null);
  assert.equal(L.stampVariant(v('likely', 'Likely one operator behind 6 wallets that held 12.5% of the supply at launch')), 'tie');
  assert.equal(L.stampVariant(v('proven', 'The dev and 2 other wallets are one operator', false)), 'tie');
  assert.equal(L.stampVariant(v('proven', 'One operator controlled many wallets')), 'tie', 'the v1 label for a group without the dev and with fewer than 3 dumpers');
  assert.equal(L.stampVariant(v('proven', 'Coordinated rug: the dev and the dumpers are one operator')), null);
  assert.equal(L.stampVariant(v('signal', 'Crash with a burst of selling; none of them sold in the crash')), null);
  assert.equal(L.stampVariant(v('none', 'No coordinated group found in the wallets checked', false)), null);
  assert.equal(L.stampVariant(v('proven', 'A label this page cannot read')), null);
  // "The dev" at the start of the label counts the dev too
  assert.equal(L.labelGroupCrashSellers('The dev and 2 other wallets are one operator; all of them sold in the crash, under 10% of the selling in each of its falls'), 3);
  assert.equal(L.labelGroupCrashSellers('Likely one operator: the dev and 1 other wallet; both of them sold in the crash'), 2);
  assert.equal(L.labelGroupCrashSellers('Likely one operator behind 6 wallets, all of which sold in the crash'), 6);
  // the group in the case file wins over the label
  const g = { id: 'G1', level: 'proven', members: ['a', 'b', 'c', 'd'], crashSellers: 3 };
  assert.equal(L.stampVariant({ ...v('proven', 'One operator controlled 4 wallets that held 11% of the supply at launch'), groups: [g] }), null);
  assert.equal(L.stampVariant({ ...v('proven', 'One operator controlled 4 wallets that held 11% of the supply at launch'), groups: [{ ...g, crashSellers: 2 }] }), 'tie');
  assert.equal(L.stampVariant({ ...v('likely', 'Likely one operator: the dev and 3 other wallets; 2 of them sold in the crash'), groups: [{ ...g, level: 'likely', devIn: true, crashSellers: 2, crashSharePct: 40 }] }), null);
  assert.equal(L.stampVariant({ ...v('likely', 'x'), groups: [{ ...g, level: 'likely', devIn: true, crashSellers: 2, crashSharePct: 4 }] }), 'tie');
  assert.equal(L.stampVariant({ ...v('likely', 'x'), groups: [{ ...g, level: 'likely', devIn: true, crashSellers: 1 }] }), null, 'no share on file counts as 100%, as in the engine');
  // the help says what a tie commits to, in place of the level's line
  assert.match(L.STAMP_HELP.tie, /^PROVEN TIE, LIKELY TIE: the wallets are tied, but fewer than 3 of them sold in the crash \(if the dev is among them, with under 10% of the selling in each fall\)/);
  assert.match(L.stampInfo(v('proven', 'The dev and 2 other wallets are one operator', false)).help, /^Proven tie: .*the price did not crash in this window/);
});

test('tie stamp: the case file and the list agree on every verdict the engine can write', () => {
  assert.equal(CRASH_SELLERS_MIN, 3);
  assert.equal(CRASH_SHARE_MIN, 10);
  const ids = n => Array.from({ length: n }, (_, i) => `w${i}`);
  let n = 0, ties = 0;
  for (const level of ['proven', 'likely']) for (const devIn of [true, false]) for (const size of [2, 3, 6]) {
    for (const crash of [...new Set([0, 1, 2, 3, size])].filter(k => k <= size)) for (const share of [null, 0.5, 9.9, 10, 40]) {
      for (const crashed of [true, false]) for (const launchPct of [0, 14.8]) for (const other of [0, 4]) {
        const main = { id: 'G1', level, devIn, members: ids(size), crashSellers: crash, crashSharePct: share, material: true, trading: { peakEarlyPct: launchPct } };
        const groups = [main, ...(other ? [{ id: 'G2', level: 'proven', members: ids(5), crashSellers: other }] : [])];
        const c = { groups, market: { drawdownPct: crashed ? 95 : 50, bursts: [], peak: { t: 0 } }, dataQuality: {} };
        const verdict = verdictFor(c);
        assert.ok(verdict.level === level, 'a material group sets the level');
        const file = L.stampVariant({ verdict, groups }), item = L.stampVariant({ verdict });
        assert.equal(item, file, `list and case file disagree on "${verdict.label}" (crashed ${crashed}, share ${share})`);
        // the rule: no coordinated rug, fewer than 3 crash sellers, and a dev group that sold made under 10%
        const rug = /^Coordinated rug/.test(verdict.label);
        const quiet = crash < 3 && !(devIn && crash >= 1 && (share ?? 100) >= 10);
        if (crashed) assert.equal(file === 'tie', !rug && quiet, `"${verdict.label}" (share ${share})`);
        else assert.equal(file === 'tie', !rug && !/\b(\d+|all|both) of (them|which) sold in the crash/.test(verdict.label));
        n++; if (file === 'tie') ties++;
      }
    }
  }
  assert.ok(n > 1000 && ties > 100 && ties < n, `${ties} ties of ${n}`);
});

test('verdict details and card notes: a burst clause keeps its own words after "In that burst", cards keep what other groups did', () => {
  const kndl = 'Crash with a burst of selling; group G1 (likely) holds 2 of its 15 sellers, with 27.99 of its 35.67 SOL, too few to explain the crash (funding found for 2 of the 15); none of the 5 groups of tied wallets is tied to the dev, and each had fewer than 3 crash sellers';
  assert.deepEqual(L.verdictDetails(kndl), [
    { lead: 'In that burst: ', text: 'group G1 (likely) holds 2 of its 15 sellers, with 27.99 of its 35.67 SOL, too few to explain the crash (funding found for 2 of the 15).' },
    { lead: null, text: 'None of the 5 groups of tied wallets is tied to the dev, and each had fewer than 3 crash sellers.' }]);
  assert.deepEqual(L.verdictDetails('Crash with a burst of selling; no link found among its 15 sellers (funding found for none of the 15)').map(d => d.lead + d.text),
    ['In that burst: no link found among its 15 sellers (funding found for none of the 15).']);
  // outside a signal no lead; the lines are verdictParts' own
  const jesus = 'The dev and 2 other wallets are one operator; none of them sold in the crash; 3 other groups of tied wallets had 3 or more crash sellers each';
  assert.deepEqual(L.verdictDetails(jesus), [{ lead: null, text: '3 other groups of tied wallets had 3 or more crash sellers each.' }]);
  assert.deepEqual(L.verdictDetails('No coordinated group found in the wallets checked'), []);
  const item = (level, label, crashed = true) => ({ verdict: { level, label, crashed } });
  // cards: the other groups' clause stays on a tie card, a signal or no-group card says what the groups did
  assert.deepEqual(L.cardNotes(item('proven', jesus)), ['3 other groups of tied wallets had 3 or more crash sellers each.']);
  assert.deepEqual(L.cardNotes(item('likely', 'Likely one operator: the dev and 5 other wallets; none of them sold in the crash; another group of tied wallets had 4 crash sellers')), ['Another group of tied wallets had 4 crash sellers.']);
  assert.deepEqual(L.cardNotes(item('signal', kndl)), ['None of the 5 groups of tied wallets is tied to the dev, and each had fewer than 3 crash sellers.']);
  assert.deepEqual(L.cardNotes(item('none', 'Crash without a burst of selling; none of the 3 groups of tied wallets is tied to the dev or the crash')), ['None of the 3 groups of tied wallets is tied to the dev or the crash.']);
  assert.deepEqual(L.cardNotes(item('none', 'Crash without a burst of selling; group G2 (4 tied wallets) is not tied to the dev or the crash')), ['Group G2 (4 tied wallets) is not tied to the dev or the crash.']);
  assert.deepEqual(L.cardNotes(item('none', 'Crash without a burst of selling; no coordinated group found in the wallets checked')), ['No coordinated group found in the wallets checked.']);
  assert.deepEqual(L.cardNotes(item('signal', 'Crash with a burst of selling; group G1 (likely) holds 2 of its 15 sellers, with 1 of its 9 SOL, too few to explain the crash (funding found for 2 of the 15); it is not tied to the dev')), []);
  // a tie whose headline does not say how many sold gets its rule; one that says it gets nothing more
  assert.deepEqual(L.cardNotes(item('proven', 'One operator controlled 5 wallets that held 14.8% of the supply at launch')), ['Fewer than 3 of them sold in the crash.']);
  assert.deepEqual(L.cardNotes(item('proven', 'The dev and 2 other wallets are one operator; none of them sold in the crash')), []);
  assert.deepEqual(L.cardNotes(item('proven', 'The dev and 2 other wallets are one operator', false)), []);
  assert.deepEqual(L.cardNotes(item('proven', 'Coordinated rug: the dev and 228 other wallets are one operator, and 80 of them sold in the crash')), []);
  assert.deepEqual(L.cardNotes(null), []);
  // every sealed case: card notes are the label's own clauses or the tie rule
  for (const c of sealedCases()) {
    const raw = L.labelClauses(c.verdict.label).map(x => x.toLowerCase());
    for (const note of L.cardNotes({ verdict: c.verdict })) assert.ok(note === 'Fewer than 3 of them sold in the crash.' || raw.includes(note.replace(/\.$/, '').toLowerCase()), `${SEALED[c.mint]}: card note "${note}"`);
  }
});

test('stats split the ties out of the proven and likely counts', () => {
  const v = (level, label, crashed = true) => ({ verdict: { level, label, crashed } });
  const st = L.caseStats([
    v('proven', 'Coordinated rug: the dev and 5 other wallets are one operator, and 4 of them sold in the crash'),
    v('proven', 'The dev and 2 other wallets are one operator; none of them sold in the crash'),
    v('likely', 'Likely one operator: the dev and 14 other wallets; 2 of them sold in the crash'),
    v('likely', 'Likely one operator: the dev and 8 other wallets; none of them sold in the crash'),
    v('none', 'No coordinated group found in the wallets checked', false),
  ]);
  assert.deepEqual(st.ties, { proven: 1, likely: 1 });
  assert.equal(st.byKey.proven, 2);
  assert.equal(st.byKey.likely, 2);
  const all = L.caseStats(sealedCases().map(c => ({ verdict: c.verdict })));
  if (sealedCases().length === Object.keys(SEALED).length) assert.deepEqual(all.ties, { proven: 8, likely: 6 });
});

test('page wiring: every case stamp goes through caseStamp, cards and the case header use the headline helpers', () => {
  const app = fs.readFileSync(path.join(root, 'public', 'app.js'), 'utf8').replace(/\r\n/g, '\n');
  // the plain stamp() is called only inside caseStamp and in the seal feed's fallback for a case not on file
  const plain = app.split('\n').filter(line => /(^|[^.\w])stamp\(/.test(line) && !/^\s*\/\//.test(line));
  assert.equal(plain.length, 2, plain.join('\n'));
  assert.ok(plain.some(line => /const el = stamp\(s\.key/.test(line)), 'caseStamp wraps stamp()');
  assert.ok(plain.some(line => /caseStamp\(known, \{ small: true \}\) : stamp\(/.test(line)), 'the seal feed falls back to stamp() only for a case not on file');
  const body = name => {
    const i = app.indexOf(`function ${name}(`), j = app.indexOf('\n}\n', i);
    assert.ok(i >= 0 && j > i, `${name} is missing`);
    return app.slice(i, j);
  };
  assert.match(body('caseCard'), /caseStamp\(c, \{ small: true \}\)/);
  assert.match(body('caseCard'), /cardVerdict\(c, 'cc-label'\)/);
  assert.match(body('renderHeroCase'), /caseStamp\(c\)/);
  assert.match(body('renderHeroCase'), /cardVerdict\(c, 'hc-label'\)/);
  assert.match(body('cardVerdict'), /L\.verdictParts\(/);
  assert.match(body('cardVerdict'), /L\.cardNotes\(/);
  assert.match(body('caseHeader'), /caseStamp\(c\)/);
  assert.match(body('caseHeader'), /verdict-detail/);
  // the detail lines through headerDetails (verdictDetails without clause a) when the numbers are shown)
  assert.match(body('caseHeader'), /L\.headerDetails\(c\)/);
  assert.match(body('caseHeader'), /L\.tieNote\(c\)/);
  assert.match(body('renderAgent'), /caseStamp\(\{ verdict: v \}, \{ small: true \}\)/);
  assert.match(body('renderCase'), /L\.stampInfo\(c\)/);
  assert.match(body('renderGrid'), /L\.STAMP_HELP\.tie/);
  // no card shows the whole label as its headline
  assert.ok(!/class: 'cc-label' \}, c\.verdict/.test(app) && !/h\('p', \{ class: 'cc-label'/.test(app));
});

// The UI batch: the engine batch's contract fields (groups[].prePeak, crashSol, crashShareAllPct,
// crashMaxFall, devTake, feeRecipient, market.crashSol and earlierCrash, dataQuality.untracedBursts,
// oversold, bundles[].crossToken), the label clauses a), b) and c), the side group summary, the grid
// order and the recurring wallets index. test/fixtures/ui-contract holds small made up cases that carry
// every field; the saved cases (older files) must show none of the notes whose field they lack.
const contractDir = path.join(root, 'test', 'fixtures', 'ui-contract');
const contract = () => Object.fromEntries(fs.readdirSync(contractDir).filter(f => f.endsWith('.json')).map(f => { const c = readJson(path.join(contractDir, f)); return [c.token.symbol, c]; }));
const v1Cases = () => fs.readdirSync(path.join(root, 'test', 'fixtures', 'cases-v1')).filter(f => f.endsWith('.json')).map(f => readJson(path.join(root, 'test', 'fixtures', 'cases-v1', f)));
const asItem = c => JSON.parse(JSON.stringify({ mint: c.mint, verdict: c.verdict, generatedAt: c.generatedAt, facts: L.listFacts(c) }));
const NO_GROUP_BLAME = /\b(insiders?|rug(ged)?|dump(ed|ing)?)\b/i;

test('label clauses a), b) and c): a) is a detail line, b) joins the headline and counts 0 crash sellers, c) keeps "In that burst"', () => {
  const v = (level, label, crashed = true) => ({ verdict: { level, label, crashed } });
  const a = "The dev and 2 other wallets are one operator; none of them sold in the crash; the group's 3 wallets had all sold out before the peak, for a net 72.89 SOL on their trades; 2 other groups of tied wallets had 3 or more crash sellers each";
  assert.deepEqual(L.verdictParts(a), { head: 'The dev and 2 other wallets are one operator; none of them sold in the crash',
    rest: ["The group's 3 wallets had all sold out before the peak, for a net 72.89 SOL on their trades.", '2 other groups of tied wallets had 3 or more crash sellers each.'] });
  assert.equal(L.labelGroupCrashSellers(a), 0);
  assert.equal(L.stampVariant(v('proven', a)), 'tie');
  assert.deepEqual(L.cardNotes(v('proven', a)), ["The group's 3 wallets had all sold out before the peak, for a net 72.89 SOL on their trades.", '2 other groups of tied wallets had 3 or more crash sellers each.']);
  const part = "Likely one operator: the dev and 14 other wallets; 2 of them sold in the crash, under 10% of the selling in each of its falls; 4 of the group's 15 wallets had sold out before the peak, for a net 1,080.91 SOL on their trades";
  assert.deepEqual(L.verdictParts(part).rest, ["4 of the group's 15 wallets had sold out before the peak, for a net 1,080.91 SOL on their trades."]);
  assert.equal(L.labelGroupCrashSellers(part), 2);
  assert.equal(L.stampVariant(v('likely', part)), 'tie');
  assert.deepEqual(L.cardNotes(v('likely', part)), ["4 of the group's 15 wallets had sold out before the peak, for a net 1,080.91 SOL on their trades."]);
  assert.ok(L.PRE_PEAK_CLAUSE.test(L.labelClauses(part)[2]));
  // b): no fall after the peak met the crash rules; it says how many sold (none), so no tie rule line
  const b = 'Likely one operator: the dev and 1 other wallet; no fall after the peak met the crash rules, so none of them counts as a crash seller';
  assert.deepEqual(L.verdictParts(b), { head: b, rest: [] });
  assert.equal(L.labelGroupCrashSellers(b), 0);
  assert.equal(L.stampVariant(v('likely', b)), 'tie');
  assert.equal(L.stampVariant(v('proven', 'The dev and 2 other wallets are one operator; no fall after the peak met the crash rules, so none of them counts as a crash seller')), 'tie');
  assert.deepEqual(L.cardNotes(v('likely', b)), []);
  assert.equal(L.crashNote({ ...v('likely', b), groups: [{ id: 'G1', level: 'likely', members: ['a', 'b'], crashSellers: 0 }] }), null);
  assert.equal(L.crashSellersOf(v('likely', b)), 0);
  const ba = `${b}; the group's 2 wallets had all sold out before the peak, for a net 12.00 SOL on their trades`;
  assert.deepEqual(L.verdictParts(ba), { head: b, rest: ["The group's 2 wallets had all sold out before the peak, for a net 12.00 SOL on their trades."] });
  // c): the KNDL style signal clause in its new words keeps its lead and its parentheses
  const c = 'Crash with a burst of selling; group G1 (likely) holds 2 of its 15 sellers, with 27.99 of its 35.67 SOL, fewer than the 3 crash sellers the rule needs (78.47% of its SOL) (funding found for 2 of the 15); none of the 5 groups of tied wallets is tied to the dev, and each had fewer than 3 crash sellers';
  assert.deepEqual(L.verdictDetails(c), [
    { lead: 'In that burst: ', text: 'group G1 (likely) holds 2 of its 15 sellers, with 27.99 of its 35.67 SOL, fewer than the 3 crash sellers the rule needs (78.47% of its SOL) (funding found for 2 of the 15).' },
    { lead: null, text: 'None of the 5 groups of tied wallets is tied to the dev, and each had fewer than 3 crash sellers.' }]);
  assert.equal(L.verdictParts(c).head, 'Crash with a burst of selling');
  assert.equal(L.stampVariant(v('signal', c)), null);
  assert.deepEqual(L.cardNotes(v('signal', c)), ['None of the 5 groups of tied wallets is tied to the dev, and each had fewer than 3 crash sellers.']);
  // the old words still parse: KNDL's "too few to explain the crash" and the v1 fixture labels
  const kndl = 'Crash with a burst of selling; group G1 (likely) holds 2 of its 15 sellers, with 27.99 of its 35.67 SOL, too few to explain the crash (funding found for 2 of the 15); none of the 5 groups of tied wallets is tied to the dev, and each had fewer than 3 crash sellers';
  assert.equal(L.verdictDetails(kndl)[0].lead, 'In that burst: ');
  for (const old of v1Cases()) {
    const p = L.verdictParts(old.verdict.label);
    assert.ok(p.head && [p.head, ...p.rest].every(balanced), old.token.symbol);
    assert.equal(L.stampInfo(old).text, L.STAMP_TEXT[L.verdictKey(old.verdict)], `${old.token.symbol}: a v1 label wears its plain stamp`);
    assert.deepEqual(L.cardNotes(old), [], `${old.token.symbol}: no card note`);
    assert.deepEqual(L.derivedNotes(old), [], `${old.token.symbol}: no derived note`);
  }
});

test('pre-peak exit (A1): the numbers once in the case header, the clause on the card, a red stamp too, never twice', () => {
  const fx = contract();
  const exit = fx.EXIT, g = exit.groups[0];
  // the net first, then received and spent, the supply sold and the last sell
  assert.equal(L.prePeakNote(exit), `The 3 wallets of group G1 had all sold out 4 min 19 s before the peak, for a net +72.89 SOL on their own trades of this token (80.91 SOL received, 8.02 SOL spent), and sold 25.1% of the supply; the last sell was on Dec 2 19:56:41 UTC (${g.prePeak.lastSellSig}).`);
  // the card clause is the label's clause a) word for word
  assert.equal(L.prePeakClause(L.prePeakExit(exit)), L.labelClauses(exit.verdict.label)[2]);
  const cards = L.cardNotes(exit);
  assert.equal(cards.filter(n => /sold out before the peak/.test(n)).length, 1, 'the clause shows once');
  assert.deepEqual(L.cardNotes(asItem(exit)), cards, 'the list item reads the same as the case file');
  // an older label without clause a): the card adds it from prePeak, after the tie rule when there is one
  const older = { ...exit, verdict: { ...exit.verdict, label: 'The dev and 2 other wallets are one operator; none of them sold in the crash; 2 other groups of tied wallets had 3 or more crash sellers each' } };
  assert.deepEqual(L.cardNotes(older), cards);
  assert.deepEqual(L.cardNotes(asItem(older)), cards);
  const quiet = { ...exit, verdict: { ...exit.verdict, label: 'One operator controlled 3 wallets that held 25.1% of the supply at launch' } };
  assert.deepEqual(L.cardNotes(quiet).slice(0, 2), ['Fewer than 3 of them sold in the crash.', "The group's 3 wallets had all sold out before the peak, for a net 72.89 SOL on their trades."]);
  // QC style: a red LIKELY keeps its stamp and gains the note
  const red = fx.QCX;
  assert.equal(L.stampInfo(red).text, 'LIKELY');
  assert.deepEqual(L.cardNotes(red), ["4 of the group's 15 wallets had sold out before the peak, for a net 80.91 SOL on their trades."]);
  assert.equal(L.prePeakNote(red), `4 of the 15 wallets of group G1 had sold out before the peak, for a net +80.91 SOL on their own trades of this token (93.21 SOL received, 12.3 SOL spent); the last of them sold on Dec 2 18:58:55 UTC, 1 h 2 min before the peak (${red.groups[0].prePeak.lastSellSig}). Before the peak, the group's wallets together sold 11.2% of the supply.`);
  assert.deepEqual(L.cardNotes(asItem(red)), L.cardNotes(red));
  // under 10 SOL, no prePeak, a signal: nothing
  assert.equal(L.prePeakExit(fx.NOFALL), null, 'a net of 2.2 SOL is under the bar');
  assert.equal(L.prePeakNote({ ...exit, groups: exit.groups.map(({ prePeak, ...x }) => x) }), null);
  assert.equal(L.prePeakNote(fx.SIG), null);
  assert.equal(L.prePeakClause(null), null);
  assert.equal(L.PRE_PEAK_MIN_SOL, 10);
  assert.equal(L.fmtGap(259), '4 min 19 s');
  assert.equal(L.fmtGap(58500), '16 h 15 min');
  assert.equal(L.fmtGap(266400), '3 days 2 h');
  // the tie legend and help say what the group made before the fall is shown
  for (const help of [L.STAMP_HELP.tie, L.TIE_HELP.proven, L.TIE_HELP.likely]) assert.match(help, /When the group sold out before the peak for a net 10 SOL or more, what it made is shown with the verdict\.$/);
});

test('side group summary (A2, A3): the other proven or likely groups that matter, with their net, never called insiders', () => {
  const fx = contract();
  const exit = fx.EXIT;
  const rows = L.sideGroupRows(exit);
  assert.deepEqual(rows.map(r => [r.id, r.why]), [['G2', ['crash', 'fall']], ['G4', ['launch']]], 'G3 made 4.1% of the crash selling and 12% of one fall, and lost money');
  assert.equal(L.sideGroupLine(rows[0]), 'Group G2 (proven, 4 wallets, not tied to the dev on chain) made 13.2% of all crash selling and 52% of one 30.03 SOL burst (net -8.59 SOL on its SOL trades in this window).');
  assert.equal(L.sideGroupLine(rows[1]), 'Group G4 (proven, 2 wallets, not tied to the dev on chain) held 15.6% of the supply at launch (net +7.27 SOL on its SOL trades in this window).');
  assert.equal(L.cardNotes(exit).at(-1), L.sideGroupLine(rows[0]), 'the card shows the one that stands out most');
  assert.equal(L.maxFallText({ pct: 32.1, sol: 40, kind: 'cliff' }), '32.1% of one 40 SOL one-minute fall');
  assert.equal(L.sideTieText(rows[0]), 'not tied to the dev on chain');
  // a group that netted more than the verdict's group (and 20 SOL or more); less than it is not listed
  const rich = { ...exit, groups: exit.groups.map(x => (x.id === 'G4' ? { ...x, trading: { ...x.trading, netSol: 80, peakEarlyPct: 0 } } : x)) };
  assert.equal(L.sideGroupLine(L.sideGroupRows(rich).find(r => r.id === 'G4')), "Group G4 (proven, 2 wallets, not tied to the dev on chain) netted +80 SOL on its SOL trades in this window, more than the 73.57 SOL the verdict's group made.");
  const poor = { ...exit, groups: exit.groups.map(x => (x.id === 'G4' ? { ...x, trading: { ...x.trading, netSol: 50, peakEarlyPct: 0 } } : x)) };
  assert.deepEqual(L.sideGroupRows(poor).map(r => r.id), ['G2']);
  // no verdict group: a take of 20 SOL or more is enough
  assert.deepEqual(L.sideGroupRows(fx.SIG).map(r => r.id), ['G1', 'G2']);
  assert.equal(L.sideGroupLine(L.sideGroupRows(fx.SIG)[1]), 'Group G2 (proven, 2 wallets, not tied to the dev on chain) netted +40.85 SOL on its SOL trades in this window.');
  assert.equal(L.sideGroupLine(L.sideGroupRows(fx.NOFALL)[0]), 'Group G2 (proven, 8 wallets, not tied to the dev on chain) held 20.7% of the supply at launch and netted +131.6 SOL on its SOL trades in this window, more than the 2.36 SOL the verdict\'s group made.');
  assert.deepEqual(L.sideGroupRows({ verdict: { level: 'none', label: 'x' } }), []);
  assert.equal(L.sideGroupLine(null), null);
  // A2: a side group named in a line carries its net after its name, once; the verdict's group does not
  const nets = L.sideGroupNets(exit);
  assert.deepEqual(nets, { G2: -8.59, G3: -29.16, G4: 7.27 });
  const text = exit.findings.find(f => f.id === 'other_crash_groups').text;
  const shown = L.withGroupNets(text, nets);
  assert.match(shown, /group G2 \(proven, 4 wallets, net -8\.59 SOL on its SOL trades in this window\), all 4, /);
  assert.match(shown, /group G3 \(likely, 3 wallets, net -29\.16 SOL on its SOL trades in this window\), all 3, /);
  assert.equal(L.withGroupNets(shown, nets), shown, 'never twice');
  assert.equal(L.withGroupNets('the wallets of group G1 (proven) sold', nets), 'the wallets of group G1 (proven) sold');
  assert.equal(L.withGroupNets('group G2 (proven) and group G2 (proven)', nets), 'group G2 (proven, net -8.59 SOL on its SOL trades in this window) and group G2 (proven)');
  assert.equal(L.withGroupNets('group G2 (proven)', nets, { skip: 'G2' }), 'group G2 (proven)');
  assert.equal(L.withGroupNets(null, nets), '');
  // in a card note from the label, from the case file or from the list item's facts
  const none = { verdict: { level: 'none', label: 'Crash without a burst of selling; group G2 (4 tied wallets) is not tied to the dev or the crash', crashed: true } };
  assert.deepEqual(L.cardNotes({ ...none, facts: { nets: { G2: -8.59 } } }), ['Group G2 (4 tied wallets, net -8.59 SOL on its SOL trades in this window) is not tied to the dev or the crash.']);
  assert.deepEqual(L.cardNotes(none), ['Group G2 (4 tied wallets) is not tied to the dev or the crash.']);
  assert.deepEqual(L.listFacts(fx.SIG).nets, { G1: 12.14 });
  // none of these lines blames a group the transactions do not tie to the crash
  for (const c of [...Object.values(fx), ...allCases()]) {
    for (const r of L.sideGroupRows(c)) {
      const line = L.sideGroupLine(r);
      assert.ok(line && !NO_GROUP_BLAME.test(line) && !/undefined|NaN|null/.test(line), `${c.token.symbol}: ${line}`);
      assert.ok(r.devIn || line.includes('not tied to the dev on chain'));
    }
  }
});

test('takes (A4, B5): "at least", "up to" or "about"; the fee recipient not counted; a dev take when the dev is outside the verdict group', () => {
  const fx = contract();
  const tile = (c, key) => L.headlineTiles(c).find(t => t.key === key);
  const exit = tile(fx.EXIT, 'take');
  assert.equal(exit.prefix, 'at least');
  assert.equal(exit.value, '73.57 SOL');
  assert.equal(exit.sub, "at least $4.4k at the SOL price of $60 on Dec 6; the dev's creator fee reads stopped at Dec 2 21:01 UTC, so later claims are not in it");
  assert.equal(exit.note, `Creator fee claims also paid 58.92 SOL in 3 claims to the fee recipient ${fx.EXIT.feeRecipient.addr}; one claim can include the fees of other tokens. No tie to these wallets was found on chain, so it is in no take.`);
  const red = tile(fx.QCX, 'take');
  assert.equal(red.prefix, 'about');
  // "about": the trading part is exact, the fees carry both bounds, so the line splits them
  assert.equal(red.sub, "about $5.3k at the SOL price of $60 on Dec 6; +80.91 SOL from trades plus up to 7.71 SOL of creator fees, which can include the dev's other tokens; its fee reads stopped at Dec 2 21:31 UTC, so later claims are missing");
  assert.equal(red.note, `Creator fee claims also paid at least 22.25 SOL in 2 claims to the fee recipient ${fx.QCX.feeRecipient.addr}; one claim can include the fees of other tokens. No tie to these wallets was found on chain, so it is in no take.`);
  assert.equal(tile(fx.NOFALL, 'take').prefix, 'up to');
  assert.equal(tile(fx.REPA, 'take').prefix, undefined, 'an exact take has no word');
  // B5: TWIN style, the dev in no group the verdict names
  const sig = tile(fx.SIG, 'devtake');
  assert.deepEqual({ label: sig.label, prefix: sig.prefix, value: sig.value, sub: sig.sub }, { label: 'Dev take', prefix: 'up to', value: '39.02 SOL', sub: '+7.49 SOL on its trades, 31.53 SOL paid to the address it named for its fees; the dev is not in a group the verdict names' });
  assert.equal(tile(fx.SIG, 'take'), undefined);
  assert.equal(tile(fx.EXIT, 'devtake'), undefined, 'the dev is in the verdict group: its take is in the group take');
  assert.equal(L.devTakeInfo({ devTake: { tradingNet: 0, claimsSol: 0, feeShareSol: 0, total: 0, bound: 'exact', inVerdictGroup: false } }), null, 'a dev that neither traded nor took fees gets no tile');
  // a fee recipient with no take tile to sit under gets its own tile
  const lone = { ...fx.SIG, devTake: undefined, feeRecipient: { addr: fx.EXIT.feeRecipient.addr, sol: 10.46, claims: 1, firstT: null, complete: true, tied: false } };
  assert.deepEqual(tile(lone, 'feerecipient'), { key: 'feerecipient', label: 'Creator fee recipient', value: '10.46 SOL', sub: 'paid to it by creator fee claims; in no take', note: `Creator fee claims also paid 10.46 SOL in 1 claim to the fee recipient ${fx.EXIT.feeRecipient.addr}; one claim can include the fees of other tokens. No tie to the dev was found on chain, so it is in no take.` });
  assert.equal(L.feeRecipientLine({ feeRecipient: { ...lone.feeRecipient, tied: true } }), null, 'only a recipient the engine found no tie for');
  // the derived notes for agents carry the same words
  assert.ok(L.derivedNotes(fx.SIG).includes('Dev take, outside any group the verdict names: up to 39.02 SOL (+7.49 SOL on its trades, 31.53 SOL paid to the address it named for its fees).'));
  assert.ok(L.derivedNotes(fx.EXIT).includes("Group take of group G1: at least 73.57 SOL; the dev's creator fee reads stopped at Dec 2 21:01:00 UTC."));
  // every tile of every case has plain values
  for (const c of [...Object.values(fx), ...allCases(), ...v1Cases()]) {
    for (const t of L.headlineTiles(c)) assert.ok(![t.value, t.sub, t.note, t.prefix].some(x => /undefined|NaN/.test(String(x ?? ''))), `${c.token.symbol}: tile ${t.key}`);
  }
});

test('grid order (A5): proven, likely, proven tie, likely tie, signal, no group, not a crash, inconclusive; the featured case is no tie while another case is there', () => {
  const v = (level, label, crashed = true, generatedAt = '2026-12-01T00:00:00Z') => ({ verdict: { level, label, crashed }, generatedAt });
  const list = [
    v('signal', 'Crash with a burst of selling; no link found among its 15 sellers (funding found for none of the 15)'),
    v('proven', 'The dev and 2 other wallets are one operator; none of them sold in the crash'),
    v('none', 'No coordinated group found in the wallets checked', false),
    v('likely', 'Likely one operator: the dev and 14 other wallets; 2 of them sold in the crash'),
    v('inconclusive', 'Too many wallet traces failed'),
    v('likely', 'Likely one operator: the dev and 8 other wallets; no fall after the peak met the crash rules, so none of them counts as a crash seller'),
    v('none', 'Crash without a burst of selling; no coordinated group found in the wallets checked'),
    v('proven', 'Coordinated rug: the dev and 5 other wallets are one operator, and 4 of them sold in the crash'),
  ];
  const sorted = L.sortCases(list);
  assert.deepEqual(sorted.map(L.caseBucket), [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(sorted.map(x => L.stampInfo(x).text), ['PROVEN', 'LIKELY', 'PROVEN TIE', 'LIKELY TIE', 'SIGNAL', 'NO GROUP', 'NOT A CRASH', 'INCONCLUSIVE']);
  assert.equal(list[0].verdict.level, 'signal', 'the list itself is not changed');
  const newest = L.sortCases([v('proven', 'One operator controlled many wallets', true, '2026-12-01'), v('proven', 'One operator controlled 5 wallets that held 14.8% of the supply at launch', true, '2026-12-05')]);
  assert.equal(newest[0].generatedAt, '2026-12-05', 'newest first in a bucket');
  // the featured case: never a tie while a case without the tie stamp is there, "all of them" counted
  const all = { mint: 'ALL', ...v('likely', 'Likely one operator behind 6 wallets, all of which sold in the crash') };
  const some = { mint: 'SOME', ...v('likely', 'Likely one operator: the dev and 70 other wallets; 4 of them sold in the crash') };
  assert.equal(L.crashSellersOf(all), 6);
  assert.equal(L.pickFeatured([some, all]).mint, 'ALL');
  assert.equal(L.pickFeatured([{ ...all, mint: 'ALL3', verdict: { ...all.verdict, label: 'Likely one operator behind 3 wallets, all of which sold in the crash' } }, some]).mint, 'SOME');
  const tie = { mint: 'TIE', ...v('proven', 'The dev and 2 other wallets are one operator; none of them sold in the crash') };
  const signal = { mint: 'SIG', ...list[0] };
  assert.equal(L.pickFeatured([tie, signal]).mint, 'SIG');
  assert.equal(L.pickFeatured([tie, { mint: 'NC', ...list[2] }]).mint, 'TIE', 'a case that did not crash is not featured while one crashed');
  assert.equal(L.pickFeatured([]), null);
  // the saved cases: a tie is never featured while a case without the tie stamp crashed
  const saved = allCases().map(c => ({ mint: c.mint, verdict: c.verdict, generatedAt: c.generatedAt }));
  const f = L.pickFeatured(saved);
  if (saved.some(c => c.verdict.crashed !== false && L.stampVariant(c) !== 'tie')) assert.notEqual(L.stampVariant(f), 'tie');
  // the server sends the list in this order and app.js sorts it again (the static demo builds its own list)
  assert.match(fs.readFileSync(path.join(root, 'src', 'server.mjs'), 'utf8'), /sortCases\(/);
  assert.match(fs.readFileSync(path.join(root, 'public', 'app.js'), 'utf8'), /L\.sortCases\(list\)/);
});

test('stamp help (A6): SIGNAL and NO GROUP say which tied group would have set the level', () => {
  assert.equal(L.STAMP_HELP.signal, 'Signal: a lasting burst of selling after the peak with no tied group behind it (none includes the dev, had 3 or more crash sellers or held 10% or more of the supply at launch).');
  assert.equal(L.STAMP_HELP.none, 'No group: among the wallets traced, no tied group includes the dev, had 3 or more crash sellers or held 10% or more of the supply at launch.');
  assert.equal(L.stampInfo({ verdict: { level: 'signal', label: 'Crash with a burst of selling', crashed: true } }).help, L.STAMP_HELP.signal);
});

test('coverage notes (B6, C9): an earlier crash, no counted fall, untraced selling, funding not found, oversold sellers, cross-token bundles', () => {
  const fx = contract();
  assert.equal(L.earlierCrashNote(fx.NOFALL), 'An earlier fall of 88.4% (closes from $82.4k at 07:08 to $9.6k at 07:12 UTC on Dec 5, after bursts of 124.84 and 131.51 SOL at 07:06:37 and 07:06:44) came before the highest close at 07:18 UTC and is not counted as the crash.');
  assert.equal(L.noCrashEvent(fx.NOFALL), true);
  assert.equal(L.noCrashEventNote(fx.NOFALL), null, 'a tie says it in its own line');
  // the headline already says no fall met the crash rules (clause b): the tie line gives the steepest fall
  assert.equal(L.tieNote(fx.NOFALL), 'Likely tie: funding patterns or weaker on-chain ties link these wallets; the steepest one-minute fall after the peak was 27.3%, under the 30% the crash rules need, so the stamp says who controls them, not who caused the fall.');
  const olderLabel = { ...fx.NOFALL, verdict: { ...fx.NOFALL.verdict, label: 'Likely one operator: the dev and 1 other wallet' } };
  assert.equal(L.tieNote(olderLabel), 'Likely tie: funding patterns or weaker on-chain ties link these wallets, but no fall after the peak met the crash rules (the steepest one-minute fall after it was 27.3%), so none of them counts as a crash seller and the stamp says who controls them, not who caused the fall.');
  const plain = { ...fx.NOFALL, verdict: { level: 'none', label: 'Crash without a burst of selling; none of the 2 groups of tied wallets is tied to the dev or the crash', crashed: true } };
  assert.equal(L.noCrashEventNote(plain), 'No fall after the peak met the crash rules (the steepest one-minute fall after it was 27.3%), so no wallet counts as a crash seller.');
  assert.equal(L.noCrashEvent(fx.EXIT), false);
  const sig = fx.SIG;
  assert.deepEqual(L.untracedBurstNotes(sig), [`Wallets that were not traced sold 9.61 of the 35.67 SOL in the burst of selling at Dec 3 14:20:00 UTC (26.9%); the biggest of them: ${sig.dataQuality.untracedBursts[0].topUntraced.w} (4.2 SOL). The crash seller counts cannot speak for them.`]);
  assert.equal(L.fundingFoundNote(sig), 'Funding found for 2 of the 15 sellers in that burst: 9 had no funding in the 30 transactions read before their first buy (older funding, or funded in a stablecoin); 4 were not traced.');
  const [o1, o2] = sig.oversold;
  // the feed's buys, not "bought": a swap the feed did not book to the wallet is not a buy it missed
  const feed = 'more than the trade feed booked to it as buys in this window';
  const noTransfer = 'no plain transfer of this token to it was found in the transactions read, so the extra tokens may come from buys the trade feed did not book to it.';
  assert.deepEqual(L.oversoldNotes(sig), [
    `${o1.addr} sold 3.25% of the supply ${feed}; ${noTransfer}`,
    `${o2.addr} sold 1.95% of the supply ${feed}; it received tokens in a plain transfer from launch buyer ${o2.source.from} (transfer ${o2.source.sig}).`]);
  assert.deepEqual(L.oversoldNotes({ oversold: [{ ...o1, source: { kind: 'group', from: o2.source.from, sig: null } }] }), [`${o1.addr} sold 3.25% of the supply ${feed}; it received tokens in a plain transfer from ${o2.source.from}, a wallet of a tied group.`]);
  assert.deepEqual(L.oversoldNotes({ oversold: [{ ...o1, source: { kind: 'launch_buyer', from: null, sig: null } }] }), [`${o1.addr} sold 3.25% of the supply ${feed}; ${noTransfer}`], 'no sender, no claim');
  // a sender of a kind the UI does not know is still named (the FAIL case), and no note says "unexplained"
  assert.deepEqual(L.oversoldNotes({ oversold: [{ ...o1, source: { kind: 'other', from: o2.source.from, sig: o2.source.sig } }] }), [`${o1.addr} sold 3.25% of the supply ${feed}; it received tokens in a plain transfer from ${o2.source.from} (transfer ${o2.source.sig}).`]);
  for (const c of [...Object.values(fx), ...allCases()]) for (const n of L.oversoldNotes(c)) assert.ok(!/unexplained/.test(n), n);
  assert.equal(L.bundleCrossText(sig.bundles[0]), `This bundle also traded another token, ${sig.bundles[0].otherMint}.`);
  assert.equal(L.bundleCrossText(fx.QCX.bundles[0]), `This bundle also held the create of another token, ${fx.QCX.bundles[0].createOf}.`);
  assert.equal(L.bundleCrossText({ crossToken: false }), null);
  // every note keeps full addresses and signatures, and an older file shows none of the notes it has no field for
  for (const c of [...Object.values(fx), ...allCases(), ...v1Cases()]) {
    const notes = L.derivedNotes(c);
    for (const n of notes) {
      assert.ok(!/undefined|NaN|\bnull\b|\[object/.test(n), `${c.token.symbol}: ${n}`);
      assert.ok(!/[\u2013\u2014]|-{2}/.test(n), `${c.token.symbol}: a dash in ${n}`);
      assert.ok(!/\.\.\.|\u2026/.test(n), `${c.token.symbol}: a shortened value in ${n}`);
    }
    if (!c.market.earlierCrash) assert.equal(L.earlierCrashNote(c), null);
    if (!(c.dataQuality && c.dataQuality.untracedBursts)) assert.deepEqual(L.untracedBurstNotes(c), []);
    if (!c.oversold) assert.deepEqual(L.oversoldNotes(c), []);
    if (!c.feeRecipient) assert.equal(L.feeRecipientLine(c), null);
    if (!c.devTake) assert.equal(L.devTakeInfo(c), null);
    if (!(c.groups || []).some(g => g.prePeak)) assert.equal(L.prePeakNote(c), null);
  }
});

test('recurring wallets (B4): the dev or 2 or more group wallets in another case, never a tie', () => {
  const fx = contract();
  const entries = Object.values(fx).map(L.recurringEntry);
  const of = sym => L.recurringFor(L.recurringEntry(fx[sym]), entries);
  const repa = of('REPA');
  assert.deepEqual(repa.dev.map(x => x.symbol), ['REPB']);
  assert.deepEqual(repa.groups.map(x => [x.symbol, x.group, x.wallets.length, x.theirGroups]), [['REPB', 'G1', 3, ['G1']]], 'the dev is counted as the dev, not as a shared wallet');
  assert.deepEqual(L.recurringChips(repa).map(x => x.text), ['also the dev of REPB', '3 wallets of group G1 are also in group G1 of REPB']);
  assert.ok(L.recurringChips(repa).every(x => x.mint === fx.REPB.mint));
  // EXIT's dev is a member of NOFALL's group G2; NOFALL shares 1 wallet with EXIT, below the 2 a chip needs
  assert.deepEqual(L.recurringChips(of('EXIT')).map(x => x.text), ['the dev wallet is grouped in NOFALL (group G2)']);
  assert.deepEqual(L.recurringChips(of('NOFALL')), []);
  // SIG's group G3 holds 1 wallet of REPA's group: no chip either way
  assert.deepEqual(L.recurringChips(of('SIG')), []);
  assert.equal(L.RECURRING_NOTE, 'Recurring wallets are not an on-chain tie.');
  assert.equal(L.recurringEntry(null), null);
  assert.deepEqual(L.recurringFor(null, entries), { dev: [], devGrouped: [], groups: [] });
  // the saved cases: MURTIN and IR share the dev and 4 group wallets (when both are in the cases folder)
  const saved = savedCases();
  const se = saved.map(L.recurringEntry);
  const murtin = saved.find(c => c.mint === 'AY4YmeRncieZCeBnUXxDm4CgL5hp5vKtZ6RzDZNAmanX');
  const ir = saved.find(c => c.mint === 'FgW5h66fLCs9zEpga3FGt5Tb6ZeSDRbbJyLH6xhrijNE');
  if (murtin && ir) {
    const rec = L.recurringFor(L.recurringEntry(murtin), se);
    assert.deepEqual(rec.dev.map(x => x.mint), [ir.mint]);
    const shared = rec.groups.find(x => x.mint === ir.mint);
    assert.deepEqual(shared.wallets.slice().sort(), ['6tDt8TLFoSjVruNF6qHva6MjeWrCtqdYQpXWfPAKxALd', 'AbNUHfB92PL4QtNYCLBoLGaaC6N2Uee3NQo3um2Z53Lx', 'BatoJyE6rC6SZ3bsYTNep1S8Vyv2y8UFVuv8cr7NJuAw', 'E99cVNQPHiffzMTUxEaCA7zN5Wu5CS6HN5F6FixfG2yv']);
    assert.ok(L.recurringChips(rec).some(x => x.text === 'also the dev of IR'));
    assert.equal(murtin.dev.addr, 'bwamJzztZsepfkteWRChggmXuiiCQvpLqPietdNfSXa');
  }
  // a chip never changes a stamp
  for (const c of saved) assert.equal(L.stampInfo(c).text, L.stampInfo({ ...c, recurring: L.recurringFor(L.recurringEntry(c), se) }).text);
});

test('page wiring of the UI batch: the case header, the side summary, the coverage block and the derived chips', () => {
  const app = fs.readFileSync(path.join(root, 'public', 'app.js'), 'utf8').replace(/\r\n/g, '\n');
  const body = name => { const i = app.indexOf(`function ${name}(`), j = app.indexOf('\n}\n', i); assert.ok(i >= 0 && j > i, `${name} is missing`); return app.slice(i, j); };
  assert.match(body('caseHeader'), /L\.prePeakNote\(c\)/);
  assert.match(body('caseHeader'), /L\.earlierCrashNote\(c\)/);
  assert.match(body('caseHeader'), /L\.noCrashEventNote\(c\)/);
  assert.match(body('caseHeader'), /sideSummary\(c\)/);
  assert.match(body('caseHeader'), /coverageBlock\(c\)/);
  assert.match(body('caseHeader'), /L\.withGroupNets\(d\.text, L\.sideGroupNets\(c\)\)/);
  assert.match(body('sideSummary'), /L\.sideGroupRows\(c\)/);
  assert.match(body('coverageBlock'), /L\.untracedBurstNotes\(c\)/);
  assert.match(body('coverageBlock'), /L\.fundingFoundNote\(c\)/);
  assert.match(body('coverageBlock'), /L\.oversoldSplit\(c\)/);
  assert.match(body('caseHeader'), /L\.shareNote\(c\)/);
  assert.match(body('caseHeader'), /L\.sideGroupLine\(L\.topEarner\(c\)\)/);
  assert.match(body('sideSummary'), /L\.verdictGroupRow\(c\)/);
  assert.match(body('sideSummary'), /L\.sideRowText\(r\)/);
  assert.match(body('loadDerived'), /\/api\/cases\/\$\{c\.mint\}\/derived/);
  assert.match(body('loadDerived'), /L\.recurringChips\(/);
  assert.match(body('loadDerived'), /L\.RECURRING_NOTE/);
  assert.match(body('findingCard'), /L\.withGroupNets\(f\.text/);
  assert.match(body('renderCase'), /loadDerived\(c, tk\)/);
  // no table or heading of the batch calls a group an insider
  assert.ok(!/insider/i.test(body('sideSummary')) && !/insider/i.test(body('coverageBlock')));
});

test('the case header says the pre-peak exit once; funnels, a mixed dev take and an oversold sender from a group', () => {
  const fx = contract();
  const exit = fx.EXIT;
  // the label holds clause a) and the case file the numbers: the header keeps the numbers, not the clause
  // the count clause names its groups and their share of all crash selling
  assert.deepEqual(L.headerDetails(exit), [{ lead: null, text: '2 other groups of tied wallets had 3 or more crash sellers each: G2 and G3, together 17.3% of all crash selling.' }]);
  assert.equal(L.verdictDetails(exit.verdict.label).length, 2);
  // without the numbers (an older case file), the clause stays as a detail line
  const bare = { ...exit, groups: exit.groups.map(({ prePeak, ...x }) => x) };
  assert.deepEqual(L.headerDetails(bare), [
    { lead: null, text: "The group's 3 wallets had all sold out before the peak, for a net 72.89 SOL on their trades." },
    { lead: null, text: '2 other groups of tied wallets had 3 or more crash sellers each: G2 and G3, together 17.3% of all crash selling.' }]);
  assert.deepEqual(L.headerDetails({}), []);
  // B3: group wallets counted as crash sellers through a token funnel, one line per receiving wallet
  const [a, b, d] = exit.groups[1].members;
  const sig = exit.groups[0].prePeak.lastSellSig;
  const fun = { ...exit, groups: exit.groups.map(x => (x.id === 'G2' ? { ...x, funnel: [{ from: a, to: d, tokens: 2134024, sol: 3.86, sig }, { from: b, to: d, tokens: 1000, sol: 0.12, sig: null }] } : x)) };
  // the senders are counted (not the seller), and each signature is marked as the transfer
  assert.deepEqual(L.funnelLines(fun), [`In group G2, 2 wallets sent tokens that ${d} sold in the crash: ${a} sent 2,134,024 tokens (transfer ${sig}), worth 3.86 SOL at that sale; ${b} sent 1,000 tokens, worth 0.12 SOL at that sale.`]);
  // one transfer for every sender: its signature once, after the lead
  const one = { ...exit, groups: exit.groups.map(x => (x.id === 'G2' ? { ...x, funnel: [{ from: a, to: d, tokens: 2134024, sol: 3.86, sig }, { from: b, to: d, tokens: 1000, sol: 0.12, sig }] } : x)) };
  assert.deepEqual(L.funnelLines(one), [`In group G2, 2 wallets sent tokens that ${d} sold in the crash, in one transaction (transfer ${sig}): ${a} sent 2,134,024 tokens, worth 3.86 SOL at that sale; ${b} sent 1,000 tokens, worth 0.12 SOL at that sale.`]);
  assert.ok(L.derivedNotes(fun).includes(L.funnelLines(fun)[0]));
  assert.deepEqual(L.funnelLines(exit), [], 'no funnel, no line');
  // a dev take whose read was cut short and whose claims can hold other tokens' fees reads "about"
  const sigCase = fx.SIG;
  assert.equal(L.devTakeInfo({ ...sigCase, devTake: { ...sigCase.devTake, bound: 'at least', mixed: true } }).bound, 'about');
  assert.equal(L.takeBound({ ...exit, devTake: { ...exit.devTake, bound: 'at least', mixed: true } }).word, 'about');
  // C9: a sender in a tied group is named with its group
  const over = { ...sigCase, oversold: [{ addr: a, pctSupply: 0.8, sold: 9, bought: 1, source: { kind: 'group', from: b, sig, group: 'G2' } }] };
  assert.deepEqual(L.oversoldNotes(over), [`${a} sold 0.8% of the supply more than the trade feed booked to it as buys in this window; it received tokens in a plain transfer from ${b} (transfer ${sig}), a wallet of group G2.`]);
  // a seller whose tokens came from its own group is explained: folded under one summary line
  const ownGroup = { ...over, wallets: { ...over.wallets, [a]: { ...(over.wallets[a] || {}), group: 'G2' } } };
  const split = L.oversoldSplit(ownGroup);
  assert.deepEqual(split.grouped, L.oversoldNotes(over));
  assert.deepEqual(split.other, []);
  assert.equal(split.summary, '1 seller sold more than the trade feed booked to it as buys, with tokens sent by a wallet of its own group (G2).');
  assert.equal(L.oversoldSplit(over).summary, null, "a seller outside the sender's group stays a plain line");
  const app = fs.readFileSync(path.join(root, 'public', 'app.js'), 'utf8');
  assert.match(app, /L\.headerDetails\(c\)\.map/);
  assert.match(app, /L\.funnelLines\(c\)/);
});

test('review fixes of the UI track: fee recipient, count clauses, same-moment groups, the verdict row, the top earner, share and tie notes, order and chips', () => {
  const fx = contract();
  const exit = fx.EXIT;
  // a wallet is on the ed25519 curve; a program derived address is not, so no private key signs for it
  for (const a of ['29yFzeBZgxf5zqrAkKXwgZtQehRf4pL8WbV2nRJikbw8', 'EK1cX3cPExvYTNkUommoZyZLaJ4zFJ7HiQJpkH2YrN4e', 'HckQ93Xqjjo8mwt5pNPWvyCTZXQZ858rvzmm7ZRrZg9t', '11111111111111111111111111111111']) assert.equal(L.isOnCurve(a), true, a);
  for (const a of ['Ds6tXMhrWG85e2Ynkkj2NT1an9KEhE13V1PeVMv93ApS', '9CXbokvj9vH2uir4veJfEL9FXRYhvhp7jaor76N111Zp', '2Nt9j33RrSiCoRMkvHhNuXJhYDNBuJNzT2ptvspsdaWT', '8a7cWpf4sjP5tvHA73yxVATxrVk7bEYTpKorcoEwdruK', '6cFKnbtUtKPNqDkqRdvWZ1BikZv19v94yqCZP7EBzenJ']) assert.equal(L.isOnCurve(a), false, a);
  assert.equal(L.isOnCurve('not an address'), null);
  assert.equal(L.isOnCurve(null), null);
  // a fee recipient: what the claims paid to it, a program account said to be one, never "claimed"
  const pdaCase = { ...exit, feeRecipient: { addr: 'Ds6tXMhrWG85e2Ynkkj2NT1an9KEhE13V1PeVMv93ApS', sol: 12.5, claims: 4, complete: true, tied: false } };
  assert.equal(L.feeRecipientLine(pdaCase), 'Creator fee claims also paid 12.5 SOL in 4 claims to the fee recipient Ds6tXMhrWG85e2Ynkkj2NT1an9KEhE13V1PeVMv93ApS, a program account, not a wallet (no private key signs for it); one claim can include the fees of other tokens. No tie to these wallets was found on chain, so it is in no take.');
  const walletCase = { ...exit, feeRecipient: { ...pdaCase.feeRecipient, addr: '29yFzeBZgxf5zqrAkKXwgZtQehRf4pL8WbV2nRJikbw8' } };
  assert.ok(!/program account/.test(L.feeRecipientLine(walletCase)));
  for (const c of [pdaCase, walletCase, fx.EXIT, fx.QCX]) assert.ok(!/\bclaimed\b|Not counted/.test(L.feeRecipientLine(c)));
  assert.equal(L.eventLabel('Fee recipient claimed 10.46 SOL of creator fees'), 'A creator fee claim paid 10.46 SOL to the fee recipient');
  assert.equal(L.eventLabel('Dev claimed 2.1 SOL of creator fees'), 'Dev claimed 2.1 SOL of creator fees');
  // count clauses get their groups named only when the case file's groups agree with the count
  const others = L.otherCrashGroups(exit);
  assert.deepEqual(others.map(g => [g.id, g.crashSellers, g.crashShareAllPct]), [['G2', 4, 13.2], ['G3', 3, 4.1]]);
  const many = '2 other groups of tied wallets had 3 or more crash sellers each';
  const one = 'another group of tied wallets had 4 crash sellers';
  assert.deepEqual(L.countClauseGroups(many, others).map(g => g.id), ['G2', 'G3']);
  assert.equal(L.countClauseGroups('3 other groups of tied wallets had 3 or more crash sellers each', others), null, 'a count that disagrees names no group');
  assert.equal(L.countClauseGroups(one, others), null);
  const g2 = [{ ...others[0], funnelSellers: 2, sameMoment: true }];
  assert.deepEqual(L.countClauseGroups(one, g2), g2);
  assert.equal(L.countClauseGroups('another group of tied wallets had 5 crash sellers', g2), null);
  assert.equal(L.countClauseText(one, g2), `Another group of tied wallets had 4 crash sellers: G2, a proven group of 4 wallets, with 13.2% of all crash selling; 2 of its 4 crash sellers count only through tokens they sent to a wallet of the group that sold them in the crash; it is ${L.SAME_MOMENT_TEXT}.`);
  assert.equal(L.countClauseText(one, [{ ...g2[0], funnelSellers: 1, sameMoment: false }]), 'Another group of tied wallets had 4 crash sellers: G2, a proven group of 4 wallets, with 13.2% of all crash selling; one of its 4 crash sellers counts only through tokens it sent to a wallet of the group that sold them in the crash.');
  assert.equal(L.countClauseShort(one, g2), 'Another group of tied wallets had 4 crash sellers (G2, 13.2% of all crash selling, tied only by same-moment Jito bundles).');
  const two = [others[0], { ...others[1], funnelSellers: 3, sameMoment: true }];
  assert.equal(L.countClauseText(many, two), `2 other groups of tied wallets had 3 or more crash sellers each: G2 and G3, together 17.3% of all crash selling; 3 of their crash sellers count only through tokens sent to a wallet of their group that sold them in the crash; G3 is ${L.SAME_MOMENT_TEXT}.`);
  assert.equal(L.countClauseShort(many, two), '2 other groups of tied wallets had 3 or more crash sellers each (G2 and G3, together 17.3% of all crash selling; G3 tied only by same-moment Jito bundles).');
  // the card leaves out a count clause whose one group is the group its side line names; the header keeps it
  const label1 = `${L.labelClauses(exit.verdict.label).slice(0, 3).join('; ')}; ${one}`;
  const oneOther = { ...exit, verdict: { ...exit.verdict, label: label1 }, groups: exit.groups.map(g => (g.id === 'G3' ? { ...g, crashSellers: 2 } : g)) };
  assert.ok(!L.cardNotes(oneOther).some(n => /^Another group of tied wallets/.test(n)));
  assert.ok(L.cardNotes(oneOther).some(n => /^Group G2 \(proven, 4 wallets/.test(n)));
  assert.equal(L.headerDetails(oneOther).at(-1).text, 'Another group of tied wallets had 4 crash sellers: G2, a proven group of 4 wallets, with 13.2% of all crash selling.');
  // a group tied only by downgraded Jito bundles: same moment only, said where the group is named
  const g2full = exit.groups.find(g => g.id === 'G2');
  const [a, b] = g2full.members;
  const busy = { kind: 'bundle', level: 'likely', a, b, note: `In one Jito bundle. But ${b} was a very busy address at that moment (1,200 transactions in 1 h): a bundling service or a bot can put other people's transactions into one bundle, so the bundle shows only that these transactions were sent at the same moment.` };
  const withLinks = links => ({ ...exit, links });
  assert.equal(L.sameMomentOnly(withLinks([busy]), g2full), true);
  assert.equal(L.sameMomentOnly(withLinks([{ kind: 'bundle', level: 'likely', a, b, sameMoment: true }]), g2full), true, 'the engine flag');
  assert.equal(L.sameMomentOnly(withLinks([busy, { kind: 'funding', level: 'proven', a, b, note: 'funded' }]), g2full), false);
  assert.equal(L.sameMomentOnly(withLinks([{ ...busy, note: 'In one Jito bundle.' }]), g2full), false);
  assert.equal(L.sameMomentOnly(withLinks([{ ...busy, level: 'proven' }]), g2full), false);
  assert.equal(L.sameMomentOnly(withLinks([]), g2full), false, 'no link, no claim');
  assert.equal(L.sameMomentOnly(withLinks([busy]), { ...g2full, sources: [b] }), false, 'a group with a funder is not tied only by bundles');
  const sm = withLinks([busy]);
  assert.equal(L.sideGroupRows(sm)[0].sameMoment, true);
  assert.match(L.sideGroupLine(L.sideGroupRows(sm)[0]), /^Group G2 \(proven, 4 wallets, not tied to the dev on chain, tied only by same-moment Jito bundles\) /);
  assert.equal(L.otherCrashGroups(sm)[0].sameMoment, true);
  // the verdict's own group as a row of the side table, and every row in one line for a phone
  assert.equal(L.sideRowText(L.verdictGroupRow(exit)), "G1 proven, 3 wallets, the verdict's group, includes the dev: 0% of all crash selling, held 25.1% of the supply at launch, net +72.89 SOL on its SOL trades.");
  assert.deepEqual(L.sideGroupRows(exit).map(L.sideRowText), [
    'G2 proven, 4 wallets: 13.2% of all crash selling, 52% of one 30.03 SOL burst, held 0% of the supply at launch, net -8.59 SOL on its SOL trades.',
    'G4 proven, 2 wallets: 0% of all crash selling, held 15.6% of the supply at launch, net +7.27 SOL on its SOL trades.']);
  assert.equal(L.verdictGroupRow({}), null);
  // the group that made more than the verdict's group is named on the card too, from a list item as well
  const rich = { ...exit, groups: exit.groups.map(x => (x.id === 'G4' ? { ...x, trading: { ...x.trading, netSol: 80, peakEarlyPct: 0 } } : x)) };
  assert.equal(L.topEarner(exit), null);
  assert.equal(L.topEarner(rich).id, 'G4');
  assert.ok(L.cardNotes(rich).includes(L.sideGroupLine(L.topEarner(rich))));
  assert.deepEqual(L.cardNotes({ verdict: rich.verdict, facts: L.listFacts(rich) }), L.cardNotes(rich), 'a list item reads the same lines');
  // why a red stamp whose dev group had 2 crash sellers is not a tie
  assert.equal(L.shareNote(fx.QCX), 'The 2 wallets of the group that sold in the crash made 32.1% of the selling in the 40 SOL one-minute fall at Dec 2 20:12 UTC; with the dev in the group, 10% or more of the selling in one fall is enough, so the stamp is not a tie.');
  for (const k of ['NOFALL', 'EXIT', 'REPA', 'SIG', 'REPB']) assert.equal(L.shareNote(fx[k]), null, k);
  // a tie whose whole group sold out before the peak says that is why none of it sold in the crash
  assert.equal(L.tieNote(exit), 'Proven tie: transactions tie these wallets to each other; all 3 had sold out before the peak, so none of them sold in the crash, and the stamp says who controls them, not who caused the fall.');
  // a bracket that already holds a net gets no second one
  assert.equal(L.withGroupNets('group G2 (likely, net +1 SOL)', { G2: -8.59 }), 'group G2 (likely, net +1 SOL)');
  // grid order inside a stamp: the verdict group that made the most first, then the first investigation
  const item = (mint, take, when) => ({ mint, verdict: exit.verdict, facts: { take }, investigatedAt: when });
  assert.deepEqual(L.sortCases([item('A', 10, '2026-12-03'), item('B', 50, '2026-12-01'), item('C', null, '2026-12-04'), item('D', 10, '2026-12-05')]).map(x => x.mint), ['B', 'D', 'A', 'C']);
  assert.equal(L.caseMoney({ facts: { prePeak: { netSol: 72.89 }, take: 73.57 } }), 73.57);
  assert.equal(L.caseMoney(exit), 73.57);
  assert.equal(L.caseMoney({}), null);
  const rerun = { mint: 'R', verdict: exit.verdict, generatedAt: '2026-12-06T00:00:00Z', usage: { firstRun: { generatedAt: '2026-12-01T00:00:00Z' } } };
  const fresh = { mint: 'F', verdict: exit.verdict, generatedAt: '2026-12-03T00:00:00Z' };
  assert.deepEqual(L.sortCases([rerun, fresh]).map(x => x.mint), ['F', 'R'], 'a re-run does not make a case new');
  // a dev take under 1 SOL either way gets no tile
  const sig = fx.SIG;
  assert.ok(L.headlineTiles(sig).some(t => t.key === 'devtake'));
  assert.ok(!L.headlineTiles({ ...sig, devTake: { ...sig.devTake, total: 0.4 } }).some(t => t.key === 'devtake'));
  assert.ok(!L.headlineTiles({ ...sig, devTake: { ...sig.devTake, total: -0.99 } }).some(t => t.key === 'devtake'));
  // a recurring chip names the other case's group
  assert.equal(L.theirGroupText({ symbol: 'MOOSUZY', theirGroups: ['G3'] }), 'in group G3 of MOOSUZY');
  assert.equal(L.theirGroupText({ symbol: 'MOOSUZY', theirGroups: ['G3', 'G5'] }), 'in groups G3 and G5 of MOOSUZY');
  assert.equal(L.theirGroupText({ symbol: 'MOOSUZY' }), 'grouped in MOOSUZY');
  // the new lines keep the house rules: no dash, and no blame word for a group
  const lines = [L.feeRecipientLine(pdaCase), L.countClauseText(many, two), L.countClauseShort(many, two), L.countClauseText(one, g2), L.shareNote(fx.QCX), L.tieNote(exit), L.tieNote(fx.NOFALL),
    ...L.sideGroupRows(rich).map(L.sideRowText), L.sideRowText(L.verdictGroupRow(exit)), L.sideGroupLine(L.topEarner(rich)), L.SAME_MOMENT_TEXT];
  for (const n of lines) {
    assert.ok(typeof n === 'string' && !/undefined|NaN|\bnull\b/.test(n), String(n));
    assert.ok(!/[\u2013\u2014]|-{2}/.test(n), n);
    assert.ok(!/\b(insider|rug|dump)/i.test(n), n);
  }
});
