import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-watch-test-'));
process.env.SEALS_DIR = path.join(tmp, 'seals');
const { scoreSeries, candleRows, parsePools, watchOnce, nextRunDelay, nextRunAt, lastRuns, crashQuery, candlesPath, FORMULA, CALL_BUDGET } = await import('../src/watch.mjs');
const { agentStatus, LEVELS } = await import('../src/agent.mjs');
const { seededRandom, round } = await import('../src/util.mjs');
const { WSOL, config } = await import('../src/config.mjs');
const { currentContext } = await import('../src/engine/context.mjs');
test.after(() => { try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch (e) { console.error(`could not remove ${tmp}: ${e.code}`); } });

const PUP = 'FyGDTJSS1U6F3kgiAxZZAppF1XyzoByg4gTPMcADpump';
const OPENFILE = 'mz8Z8mcL9CbpiVNMW5q2uuMb4woZpq7jEiRX3qepump';
const QC = '3v1zS9g7Uzt32tTmt6rPcH2abumx6U1S3RdhRGcUpump';
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const caseOf = m => JSON.parse(fs.readFileSync(new URL(`../data/cases/${m}.json`, import.meta.url), 'utf8'));
// the minute series the score test was written against (fixed v1 inputs, not the published cases)
const fixtureOf = m => JSON.parse(fs.readFileSync(new URL(`./fixtures/cases-v1/${m}.json`, import.meta.url), 'utf8'));

test('the score ranks pup above OpenFile above QC on their saved minute series', () => {
  const s = Object.fromEntries([PUP, OPENFILE, QC].map(m => [m, scoreSeries(fixtureOf(m).market.series)]));
  assert.ok(s[PUP].score > s[OPENFILE].score, JSON.stringify(s));
  assert.ok(s[OPENFILE].score > s[QC].score, JSON.stringify(s));
  // the measured values, so a change to the formula shows up here
  assert.deepEqual([round(s[PUP].steepestFallPct, 2), round(s[PUP].volRatio, 1), round(s[PUP].score, 1)], [99.38, 405.6, 259.2]);
  assert.deepEqual([round(s[OPENFILE].steepestFallPct, 2), round(s[OPENFILE].volRatio, 1), round(s[OPENFILE].score, 1)], [47.82, 157.2, 105]);
  assert.deepEqual([round(s[QC].steepestFallPct, 2), round(s[QC].volRatio, 1), round(s[QC].score, 1)], [35.49, 9.6, 34.9]);
});

test('score formula details', () => {
  // 60% fall in one minute on 100 times the median minute volume: 60 x log10(100) = 120
  const rows = [[180, 40, 10], [0, 100, 10], [120, 40, 1000], [60, 100, 10]]; // any order
  const r = scoreSeries(rows);
  assert.equal(round(r.steepestFallPct, 6), 60);
  assert.equal(r.volRatio, 100);
  assert.equal(round(r.score, 6), 120);
  assert.equal(r.fallT, 120);
  assert.equal(scoreSeries([[0, 100, 10], [60, 75, 1000]]).score, 0, 'a 25% fall is under 30%');
  assert.equal(scoreSeries([[0, 100, 10], [60, 50, 10], [120, 50, 10]]).score, 0, 'volume not above the median');
  assert.equal(round(scoreSeries([[0, 100, 10], [60, 70.03, 1000]]).steepestFallPct, 2), 29.97);
  assert.equal(scoreSeries([[0, 100, 5]]), null);
  assert.equal(scoreSeries([]), null);
  assert.equal(scoreSeries([[0, 100, 0], [60, 20, 0]]).volRatio, 0, 'no minute with volume');
  // CoinGecko candles are [t, open, high, low, close, volume]
  assert.deepEqual(candleRows([[60, 1, 2, 0.5, 1.5, 9], 'junk']), [[60, 1.5, 9]]);
  assert.match(FORMULA, /log10/);
  assert.ok(!/[\u2013\u2014]/.test(FORMULA));
});

// a stubbed CoinGecko
const mint = i => `Mint${String(i).padStart(2, '0')}${'x'.repeat(30)}pump`.slice(0, 44).replace(/[0OIl]/g, 'z');
const poolAddr = i => `Pool${String(i).padStart(2, '0')}${'y'.repeat(36)}`.slice(0, 44).replace(/[0OIl]/g, 'q');
function candles({ fall, ratio, n = 21 }) {
  const out = [];
  let close = 1;
  for (let i = 0; i < n; i++) {
    let vol = 10;
    if (i === 10) { close *= 1 - fall / 100; vol = 10 * ratio; }
    out.push([1796300000 + i * 60, close, close, close, close, vol]);
  }
  return out.reverse(); // CoinGecko lists the newest candle first
}
function fakeCg(pools) {
  const calls = [];
  const fetchCg = async p => {
    calls.push(p);
    if (p === crashQuery()) {
      return { data: pools.map(x => ({ attributes: { address: x.pool, name: x.name, pool_created_at: '2026-12-05T01:00:00Z', volume_usd: { h24: String(x.vol || 100000) }, price_change_percentage: { h24: String(x.change || -95) }, reserve_in_usd: String(x.reserve || 5000) }, relationships: { base_token: { data: { id: 'solana_' + x.mint } }, quote_token: { data: { id: 'solana_' + (x.quote || WSOL) } } } })) };
    }
    const x = pools.find(q => p === candlesPath(q.pool));
    if (!x) throw new Error('unexpected path ' + p);
    if (x.error) throw new Error(x.error);
    return { data: { attributes: { ohlcv_list: x.candles || [] } } };
  };
  return { fetchCg, calls };
}
const day = iso => () => Date.parse(iso);
const opts = (extra = {}) => ({ log: () => {}, usage: () => ({ credits: 0 }), creditCap: 600000, maxPerRun: 2, hasCase: () => false, isActive: () => false, ...extra });
let stateN = 0;
const freshState = (content = null) => { const f = path.join(tmp, `watch-${++stateN}.json`); if (content) fs.writeFileSync(f, JSON.stringify(content)); return f; };

const P = {
  big: { i: 1, name: 'BIG / SOL', fall: 99, ratio: 1000 },
  second: { i: 2, name: 'SECOND / SOL', fall: 60, ratio: 100 },
  third: { i: 3, name: 'THIRD / SOL', fall: 50, ratio: 50 },
  fourth: { i: 4, name: 'FOURTH / SOL', fall: 40, ratio: 20 },
  usdc: { i: 5, name: 'USD / USDC', fall: 90, ratio: 900, quote: USDC },
  hasCase: { i: 6, name: 'DONE / SOL', fall: 90, ratio: 900 },
  active: { i: 7, name: 'BUSY / SOL', fall: 90, ratio: 900 },
  tried: { i: 8, name: 'TRIED / SOL', fall: 90, ratio: 900 },
  empty: { i: 9, name: 'EMPTY / SOL', candles: [] },
  small: { i: 10, name: 'SMALL / SOL', fall: 12, ratio: 900 },
  quiet: { i: 11, name: 'QUIET / SOL', fall: 45, ratio: 1 },
  twin: { i: 12, name: 'BIG / SOL (curve)', fall: 70, ratio: 30, sameMintAs: 1 },
  broken: { i: 13, name: 'BROKEN / SOL', error: 'CoinGecko 404: pool not found' },
};
const pools = Object.values(P).map(x => ({ ...x, mint: mint(x.sameMintAs || x.i), pool: poolAddr(x.i), candles: x.candles || (x.fall != null ? candles(x) : undefined) }));
const M = k => mint(P[k].sameMintAs || P[k].i);

test('every candidate gets a decision and a plain reason', async () => {
  const cg = fakeCg(pools);
  const queued = [];
  const stateFile = freshState({ runs: [], tries: { [M('tried')]: 2 } });
  const run = await watchOnce(async (m, o) => { queued.push([m, o]); }, opts({ fetchCg: cg.fetchCg, stateFile, now: day('2026-12-05T10:00:00Z'), hasCase: m => m === M('hasCase'), isActive: m => m === M('active') }));
  assert.equal(run.error, undefined);
  assert.equal(run.formula, FORMULA);
  assert.equal(run.found, pools.length);
  const by = Object.fromEntries(run.candidates.map(c => [c.pool, c]));
  const c = k => by[poolAddr(P[k].i)];
  assert.deepEqual([c('big').decision, c('big').reason], ['investigate', 'picked: 99% one-minute fall, volume 1,000x the median minute']);
  assert.deepEqual([c('big').steepestFallPct, c('big').volRatio, c('big').score], [99, 1000, 297]);
  assert.deepEqual([c('second').decision, c('second').reason], ['investigate', 'picked: 60% one-minute fall, volume 100x the median minute']);
  // the control: one random pick among the other eligible crashes, seeded by the UTC date over the mints in order
  const others = [M('third'), M('fourth')].sort();
  const expected = others[Math.floor(seededRandom('2026-12-05')() * others.length)];
  const control = run.candidates.find(x => x.decision === 'control');
  assert.equal(control.mint, expected);
  assert.equal(control.reason, 'control: random pick among 2 eligible crashes');
  const rest = run.candidates.find(x => (x.mint === M('third') || x.mint === M('fourth')) && x.decision === 'skip');
  assert.equal(rest.reason, 'lower score than SECOND / SOL');
  const skips = {
    usdc: 'not a SOL pair', hasCase: 'already investigated', active: 'investigation in progress', tried: 'tried twice',
    empty: 'no minute data', small: 'steepest minute only 12% (needs 30%)', quiet: 'steepest minute 45%, but its volume was not above the median minute',
    twin: `same token as pool ${poolAddr(1)}, which scored higher`, broken: 'minute data failed: CoinGecko 404: pool not found',
  };
  for (const [k, reason] of Object.entries(skips)) assert.deepEqual([k, c(k).decision, c(k).reason], [k, 'skip', reason]);
  assert.equal(c('small').steepestFallPct, 12);
  assert.equal(c('small').score, 0);
  assert.equal(c('usdc').score, null, 'filtered pools cost no call');
  // fields of the record, picks first
  assert.deepEqual(Object.keys(run.candidates[0]), ['mint', 'name', 'pool', 'change24h', 'volume24h', 'reserveUsd', 'steepestFallPct', 'volRatio', 'score', 'decision', 'reason']);
  assert.deepEqual(run.candidates.slice(0, 3).map(x => x.decision), ['investigate', 'investigate', 'control']);
  assert.equal(c('big').reserveUsd, 5000);
  assert.equal(c('big').change24h, -95);
  // queued: the two picks, then the control, all as watch jobs
  assert.deepEqual(queued.map(q => q[0]), [M('big'), M('second'), expected]);
  assert.ok(queued.every(q => q[1].source === 'watch' && q[1].windowHours === 24));
  assert.deepEqual(run.queued.map(q => q.decision), ['investigate', 'investigate', 'control']);
  // calls: the pool list plus one candle call per pool that passed the first rules
  assert.equal(run.cgCalls, 1 + 9);
  assert.equal(cg.calls.length, 10);
  // the state remembers tries and the control day
  const s = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  assert.equal(s.tries[M('big')], 1);
  assert.equal(s.tries[expected], 1);
  assert.equal(s.controlDay, '2026-12-05');
  assert.equal(s.runs.length, 1);
  assert.equal(lastRuns(10, { stateFile }).length, 1);
});

test('the control pick is deterministic per UTC date and happens at most once a day', async () => {
  const crashes = [1, 2, 3, 4, 5, 6].map(i => ({ i, name: `C${i} / SOL`, mint: mint(i), pool: poolAddr(i), candles: candles({ fall: 30 + i * 5, ratio: 10 * i }) }));
  const picked = async (stateFile, iso, hasCase = () => false) => {
    const run = await watchOnce(async () => {}, opts({ fetchCg: fakeCg(crashes).fetchCg, stateFile, now: day(iso), maxPerRun: 1, hasCase }));
    const c = run.candidates.find(x => x.decision === 'control');
    return c ? c.mint : null;
  };
  // same date, same candidates, fresh state: the same control
  const a = await picked(freshState(), '2026-12-05T01:00:00Z');
  const b = await picked(freshState(), '2026-12-05T23:59:00Z');
  assert.ok(a);
  assert.equal(a, b);
  // a second run on the same UTC day makes no control pick
  const f = freshState();
  const first = await picked(f, '2026-12-05T01:00:00Z');
  assert.ok(first);
  const run2 = await watchOnce(async () => {}, opts({ fetchCg: fakeCg(crashes).fetchCg, stateFile: f, now: day('2026-12-05T13:00:00Z'), maxPerRun: 1 }));
  assert.equal(run2.candidates.filter(x => x.decision === 'control').length, 0);
  assert.ok(run2.candidates.some(x => x.decision === 'investigate'));
  // the next UTC day has a control again
  assert.ok(await picked(f, '2026-12-06T00:05:00Z'));
  // across dates the draw moves between candidates
  const seen = new Set();
  for (let d = 1; d <= 28; d++) seen.add(await picked(freshState(), `2026-11-${String(d).padStart(2, '0')}T12:00:00Z`));
  assert.ok(seen.size >= 3, `controls seen: ${seen.size}`);
  // no eligible crash besides the picks: no control that run, and the day stays open
  const g = freshState();
  const lone = [crashes[0]];
  const solo = await watchOnce(async () => {}, opts({ fetchCg: fakeCg(lone).fetchCg, stateFile: g, now: day('2026-12-07T01:00:00Z'), maxPerRun: 1 }));
  assert.deepEqual(solo.candidates.map(x => x.decision), ['investigate']);
  assert.equal(JSON.parse(fs.readFileSync(g, 'utf8')).controlDay, undefined);
});

test('reasons stay exact at the edges: just under 30%, and equal scores', async () => {
  const edge = [
    { i: 31, name: 'EDGE / SOL', mint: mint(31), pool: poolAddr(31), candles: candles({ fall: 29.97, ratio: 500 }) },
    { i: 32, name: 'TWIN A / SOL', mint: mint(32), pool: poolAddr(32), candles: candles({ fall: 80, ratio: 100 }) },
    { i: 33, name: 'TWIN B / SOL', mint: mint(33), pool: poolAddr(33), candles: candles({ fall: 80, ratio: 100 }) },
  ];
  const run = await watchOnce(async () => {}, opts({ fetchCg: fakeCg(edge).fetchCg, stateFile: freshState({ runs: [], tries: {}, controlDay: '2026-12-05' }), now: day('2026-12-05T10:00:00Z'), maxPerRun: 1 }));
  const by = Object.fromEntries(run.candidates.map(c => [c.name, c]));
  assert.equal(by['EDGE / SOL'].reason, 'steepest minute only 29.9% (needs 30%)');
  const picked = run.candidates.find(c => c.decision === 'investigate');
  const other = run.candidates.find(c => c.name.startsWith('TWIN') && c !== picked);
  assert.equal(other.reason, `same score as ${picked.name}`);
  assert.equal(run.candidates.filter(c => c.decision === 'control').length, 0, 'the day already had its control');
});

test('at most 25 CoinGecko calls per run; the rest are marked', async () => {
  const many = Array.from({ length: 30 }, (_, k) => ({ i: k + 20, name: `M${k} / SOL`, mint: mint(k + 20), pool: poolAddr(k + 20), candles: candles({ fall: 50, ratio: 10 + k }) }));
  const cg = fakeCg(many);
  const run = await watchOnce(async () => {}, opts({ fetchCg: cg.fetchCg, stateFile: freshState(), now: day('2026-12-05T10:00:00Z') }));
  assert.equal(cg.calls.length, CALL_BUDGET);
  assert.equal(run.cgCalls, CALL_BUDGET);
  const unscored = run.candidates.filter(x => x.reason === 'not scored: call budget');
  assert.equal(unscored.length, 30 - (CALL_BUDGET - 1));
  assert.ok(unscored.every(x => x.score === null && x.decision === 'skip'));
  assert.equal(run.candidates.filter(x => x.decision === 'investigate').length, 2);
});

// cg() counts every try of a request in the current context (src/engine/context.mjs); this stand-in does
// the same, so the budget sees retries the way it does with the real client
function retryingCg(pools, { triesPerCall = () => 1, failWith = () => null } = {}) {
  const inner = fakeCg(pools);
  let requests = 0;
  const fetchCg = async p => {
    const n = triesPerCall(p);
    const ctx = currentContext();
    for (let i = 0; i < n; i++) { requests++; if (ctx) ctx.usage.cg.calls++; }
    const err = failWith(p);
    if (err) throw err;
    return inner.fetchCg(p);
  };
  return { fetchCg, requests: () => requests, calls: inner.calls };
}

test('the budget counts real CoinGecko requests, retries included', async () => {
  const many = Array.from({ length: 30 }, (_, k) => ({ i: k + 40, name: `R${k} / SOL`, mint: mint(k + 40), pool: poolAddr(k + 40), candles: candles({ fall: 50, ratio: 10 + k }) }));
  // every candles request fails once (HTTP 500) and then answers: 2 requests per call
  const cg = retryingCg(many, { triesPerCall: p => (p === crashQuery() ? 1 : 2) });
  const run = await watchOnce(async () => {}, opts({ fetchCg: cg.fetchCg, stateFile: freshState(), now: day('2026-12-05T10:00:00Z') }));
  assert.equal(run.cgCalls, cg.requests(), 'the record shows the requests really made');
  assert.ok(cg.requests() <= CALL_BUDGET, `${cg.requests()} requests`);
  // once retries are seen, a call starts only if all 6 of its tries fit: 1 + 2 x 10 = 21, then 4 left
  assert.equal(cg.requests(), 21);
  assert.equal(run.candidates.filter(x => x.score != null).length, 10);
  assert.equal(run.candidates.filter(x => x.reason === 'not scored: call budget').length, 20);
  // a 429 storm: every request is tried 6 times and fails; the first failed call stops the scoring
  const storm = retryingCg(many, { triesPerCall: p => (p === crashQuery() ? 1 : 6), failWith: p => (p === crashQuery() ? null : Object.assign(new Error('CoinGecko request failed after retries: /onchain/networks/solana/pools'), { status: 503 })) });
  const r2 = await watchOnce(async () => {}, opts({ fetchCg: storm.fetchCg, stateFile: freshState(), now: day('2026-12-05T10:00:00Z') }));
  assert.equal(storm.requests(), 7);
  assert.equal(r2.cgCalls, 7);
  assert.equal(r2.candidates.filter(x => /^minute data failed: CoinGecko request failed after retries/.test(x.reason)).length, 1);
  assert.equal(r2.candidates.filter(x => x.reason === 'not scored: CoinGecko kept failing').length, 29);
  assert.equal(r2.queued.length, 0);
  // the monthly cap (CgError 429) stops the scoring with its own reason
  const capped = retryingCg(many, { failWith: p => (p === crashQuery() ? null : Object.assign(new Error('Monthly CoinGecko call cap reached (CG_MONTHLY_CAP)'), { status: 429 })) });
  const r3 = await watchOnce(async () => {}, opts({ fetchCg: capped.fetchCg, stateFile: freshState(), now: day('2026-12-05T10:00:00Z') }));
  assert.equal(r3.candidates.filter(x => x.reason === 'not scored: the monthly CoinGecko cap is reached').length, 29);
  assert.equal(r3.cgCalls, 2);
  // the pool list itself needed retries: the candles calls start only while 6 tries fit
  const slowList = retryingCg(many, { triesPerCall: p => (p === crashQuery() ? 4 : 1) });
  const r4 = await watchOnce(async () => {}, opts({ fetchCg: slowList.fetchCg, stateFile: freshState(), now: day('2026-12-05T10:00:00Z') }));
  assert.equal(r4.cgCalls, slowList.requests());
  assert.equal(slowList.requests(), 20, '4 for the list, then one call at a time while all 6 of its tries fit: 4 + 16 = 20, 5 left');
});

test('the credit cap pauses a run before any call, and runs are kept (last 50)', async () => {
  const cg = fakeCg(pools);
  const stateFile = freshState({ runs: Array.from({ length: 50 }, (_, k) => ({ t: `2026-12-01T00:${String(k).padStart(2, '0')}:00.000Z`, found: 0, queued: [] })), tries: {}, seen: { [PUP]: true } });
  const run = await watchOnce(async () => { throw new Error('must not queue'); }, opts({ fetchCg: cg.fetchCg, stateFile, now: day('2026-12-05T10:00:00Z'), usage: () => ({ credits: 600000 }) }));
  assert.match(run.error, /^paused: 600000 Helius credits/);
  assert.equal(cg.calls.length, 0);
  assert.deepEqual(run.candidates, []);
  const s = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  assert.equal(s.runs.length, 50);
  assert.equal(s.runs.at(-1).t, run.t);
  assert.equal(s.tries[PUP], 1, 'an old seen list counts as one try');
  // a CoinGecko failure is recorded on the run
  const down = await watchOnce(async () => {}, opts({ fetchCg: async () => { throw new Error('CoinGecko 503'); }, stateFile: freshState(), now: day('2026-12-05T10:00:00Z') }));
  assert.equal(down.error, 'CoinGecko 503');
});

test('parsePools keeps every pool with its quote token', () => {
  const j = { data: [{ attributes: { address: poolAddr(1), name: 'A / USDC', pool_created_at: 'x', volume_usd: { h24: '123.5' }, price_change_percentage: { h24: '-91.2' }, reserve_in_usd: '4567.8' }, relationships: { base_token: { data: { id: 'solana_' + mint(1) } }, quote_token: { data: { id: 'solana_' + USDC } } } }, { attributes: {} }] };
  const [a, b] = parsePools(j);
  assert.deepEqual(a, { mint: mint(1), name: 'A / USDC', pool: poolAddr(1), created: 'x', change24h: -91.2, volume24h: 123.5, reserveUsd: 4567.8, quote: USDC });
  assert.equal(b.mint, null);
  assert.deepEqual(parsePools(null), []);
});

test('nextRunDelay waits for what is left of the interval after a restart', () => {
  const every = 30 * 60e3, now = Date.parse('2026-12-05T10:00:00Z');
  assert.equal(nextRunDelay(null, every, now), 5000);
  assert.equal(nextRunDelay('garbage', every, now), 5000);
  assert.equal(nextRunDelay('2026-12-05T09:50:00Z', every, now), 20 * 60e3);
  assert.equal(nextRunDelay('2026-12-05T08:00:00Z', every, now), 5000);
  assert.equal(nextRunDelay('2026-12-05T11:00:00Z', every, now), every, 'a run time in the future waits at most one interval');
});

test('nextRunAt reads a future run time from the state file', () => {
  const now = Date.parse('2026-12-05T10:00:00Z');
  assert.equal(nextRunAt({ stateFile: freshState({ runs: [], nextRunAt: '2026-12-05T10:30:00.000Z' }), now }), '2026-12-05T10:30:00.000Z');
  assert.equal(nextRunAt({ stateFile: freshState({ runs: [], nextRunAt: '2026-12-05T09:30:00.000Z' }), now }), null);
  assert.equal(nextRunAt({ stateFile: freshState(), now }), null);
});

test('agentStatus joins seals, runs and cases and never throws without a wallet', async () => {
  // one confirmed seal for pup in the temporary seals folder
  const sha = 'c'.repeat(64);
  const sig = '2CQFmncUfxrqZkKdmobB8iK9Cawka6Zd3x8wGHBemU7C9ny2W6UUjEzfvT5poZjJz1toDpMRtx67Vwuv6DBzik6W';
  fs.mkdirSync(path.join(process.env.SEALS_DIR, PUP), { recursive: true });
  // the default sealer's cluster (mainnet-beta unless SEAL_CLUSTER says otherwise), plus a seal on another
  // cluster that it must not show
  const cluster = config.sealCluster, elsewhere = cluster === 'devnet' ? 'testnet' : 'devnet';
  fs.writeFileSync(path.join(process.env.SEALS_DIR, PUP, 'index.json'), JSON.stringify({ mint: PUP, seals: [
    { sha256: 'd'.repeat(64), level: 'proven', prev: null, status: 'failed', sig: null, cluster, createdAt: '2026-12-05T09:00:00.000Z', error: 'x' },
    { sha256: sha, level: 'proven', prev: null, status: 'confirmed', sig, slot: 123, blockTime: 1796300000, fee: 5300, cluster, signer: 'AKnL4NNf3DGWZJS6cPknBuEGnVsV4A4m5tgebLHaRSZ9', createdAt: '2026-12-05T09:00:00.000Z', sealedAt: '2026-12-05T09:00:05.000Z' },
    { sha256: 'e'.repeat(64), level: 'likely', prev: null, status: 'confirmed', sig: '3'.repeat(88), slot: 999, blockTime: 1796400000, fee: 5300, cluster: elsewhere, signer: 'AKnL4NNf3DGWZJS6cPknBuEGnVsV4A4m5tgebLHaRSZ9', createdAt: '2026-12-05T10:00:00.000Z', sealedAt: '2026-12-05T10:00:05.000Z' },
  ] }));
  const stateFile = freshState({ runs: [
    { t: '2026-12-03T09:04:37.555Z', found: 17, queued: [{ mint: OPENFILE, name: 'OpenFile / SOL', change24h: -94, volume24h: 262190 }] },
    { t: '2026-12-05T09:30:00.000Z', found: 2, formula: FORMULA, queued: [], candidates: [{ mint: PUP, name: 'pup / SOL', decision: 'skip', reason: 'already investigated' }, { mint: mint(1), name: 'X / SOL', decision: 'skip', reason: 'tried twice' }] },
  ], nextRunAt: '2099-01-01T00:00:00.000Z' });
  // the saved cases, read the way the engine's listCases reads them (the engine is loaded lazily)
  const files = fs.readdirSync(new URL('../data/cases/', import.meta.url)).filter(f => f.endsWith('.json'));
  const listCases = () => files.map(f => { const c = caseOf(f.slice(0, -5)); return { mint: c.mint, name: c.token.name, symbol: c.token.symbol, verdict: c.verdict }; });
  const a = await agentStatus({ stateFile, listCases });
  if (!process.env.SEAL_SECRET) assert.equal(a.wallet, null);
  assert.deepEqual(a.seals, [{ mint: PUP, symbol: 'pup', level: 'proven', sha256: sha, sig, t: new Date(1796300000 * 1000).toISOString(), slot: 123, cluster }]);
  assert.equal(a.watch.nextRunAt, '2099-01-01T00:00:00.000Z');
  assert.equal(typeof a.watch.enabled, 'boolean');
  assert.equal(a.watch.lastRuns.length, 2);
  assert.deepEqual(a.watch.lastRuns[0].candidates, [], 'runs from before the decision log have no candidates');
  const [pupCand, other] = a.watch.lastRuns[1].candidates;
  assert.equal(pupCand.verdict.level, caseOf(PUP).verdict.level);
  assert.equal(other.verdict, null);
  assert.equal(a.cases.count, files.length);
  assert.deepEqual(Object.keys(a.cases.byLevel), LEVELS);
  assert.equal(Object.values(a.cases.byLevel).reduce((x, y) => x + y, 0), a.cases.count);
  assert.equal(a.cases.byLevel.proven, files.filter(f => caseOf(f.slice(0, -5)).verdict.level === 'proven').length);
  for (const k of ['heliusUsed', 'manualCap', 'watchCap', 'cgUsed', 'cgCap']) assert.equal(typeof a.credits[k], 'number', k);
  // a failing case source or a missing state file never makes it throw
  const b = await agentStatus({ stateFile: path.join(tmp, 'missing.json'), listCases: () => { throw new Error('engine down'); } });
  assert.deepEqual([b.cases.count, b.watch.lastRuns, b.seals.length], [0, [], 1]);
  assert.equal(b.seals[0].symbol, null);
  // the default source (the engine's listCases, loaded lazily) also never throws
  const d = await agentStatus({ stateFile });
  assert.equal(typeof d.cases.count, 'number');
});
