// Autonomous mode with a decision log. Every run asks CoinGecko for new pump.fun / PumpSwap pools that
// lost most of their value in 24 hours, scores every candidate on its steepest one-minute fall weighted
// by that minute's volume, opens the best ones, and once a UTC day opens one random eligible crash as a
// control, so the agent's picks can be compared with chance. Every candidate gets a decision and a plain
// reason in the run record. Runs inside the web server when WATCH=1, or alone with `npm run watch`.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config, dirs, WSOL } from './config.mjs';
import { cg } from './coingecko.mjs';
import { newContext, withContext } from './engine/context.mjs';
import { getUsage, safeMessage, seededRandom, median, round, isAddress } from './util.mjs';

// WATCH_STATE_FILE keeps the decision log of a test run (or the demo film) out of data/watch.json
const defaultStateFile = process.env.WATCH_STATE_FILE ? path.resolve(process.env.WATCH_STATE_FILE) : path.join(config.dataDir, 'watch.json');
// the same file loadCase reads (src/engine/investigate.mjs caseFile), checked without loading the engine
const hasCaseFile = mint => fs.existsSync(path.join(dirs.cases, mint + '.json'));
// A token is tried at most twice: an investigation that failed is tried once more on a later run.
const MAX_TRIES = 2;
export const MIN_FALL_PCT = 30;
// CoinGecko requests one run may make, retries included: the pool list plus the minute candles of each
// scored pool. cg() (src/coingecko.mjs) tries a request up to CG_TRIES times on 429, 5xx and network
// errors and counts every try in the run's context, so the budget is checked against real requests.
// Pools are scored one at a time. While CoinGecko answers every first try, a call starts while one
// request is left; once any call has needed a retry, a call starts only if all of its tries fit, and a
// call that failed after all its tries stops the scoring. So a run makes at most 25 requests, except
// that the one call during which CoinGecko first fails may add up to 5 retries.
export const CALL_BUDGET = 25;
const CG_TRIES = 6;
const KEEP_RUNS = 50;
export const FORMULA = 'score = steepest one-minute fall (%) x log10(max(1, volume of that minute / median volume of the minutes with trades)); 0 when the fall is under 30%';

// The same megafilter query findCrashedPools (src/coingecko.mjs) sends, but every pool is kept here,
// non SOL pairs included, so each one gets a decision and a reason.
export const crashQuery = ({ maxAgeHours = 24, minVolume = 50000, dropPct = 80 } = {}) =>
  `/onchain/pools/megafilter?networks=solana&dexes=pumpswap,pump-fun&pool_created_hour_max=${maxAgeHours}` +
  `&h24_volume_usd_min=${minVolume}&price_change_percentage_min=-100&price_change_percentage_max=-${dropPct}` +
  `&price_change_percentage_duration=24h&sort=h24_trending&include=base_token&page=1`;
export const candlesPath = pool => `/onchain/networks/solana/pools/${pool}/ohlcv/minute?aggregate=1&limit=1000&currency=usd`;

export function parsePools(j) {
  return (j && Array.isArray(j.data) ? j.data : []).map(p => {
    const a = p.attributes || {}, r = p.relationships || {};
    const id = x => (x && x.data && typeof x.data.id === 'string' ? x.data.id.replace(/^solana_/, '') : null);
    return {
      mint: id(r.base_token), name: a.name || null, pool: a.address || null, created: a.pool_created_at || null,
      change24h: +(a.price_change_percentage && a.price_change_percentage.h24) || 0,
      volume24h: +(a.volume_usd && a.volume_usd.h24) || 0,
      reserveUsd: +a.reserve_in_usd || 0,
      quote: id(r.quote_token),
    };
  });
}

// Minute rows [t, close, volume] (any order). Minutes without trades are absent, so the step from one
// row to the next is the move made inside the later minute. Returns null with fewer than two minutes.
export function scoreSeries(rows) {
  const s = (rows || []).filter(r => Array.isArray(r) && Number.isFinite(+r[0]) && Number.isFinite(+r[1]))
    .map(r => [+r[0], +r[1], Number.isFinite(+r[2]) ? +r[2] : 0]).sort((a, b) => a[0] - b[0]);
  if (s.length < 2) return null;
  let fall = 0, at = -1;
  for (let i = 1; i < s.length; i++) {
    const a = s[i - 1][1], b = s[i][1];
    if (a > 0 && b >= 0 && (a - b) / a * 100 > fall) { fall = (a - b) / a * 100; at = i; }
  }
  const med = median(s.map(r => r[2]).filter(v => v > 0));
  const volRatio = at >= 0 && med > 0 ? s[at][2] / med : 0;
  const score = fall < MIN_FALL_PCT ? 0 : fall * Math.log10(Math.max(1, volRatio));
  return { steepestFallPct: fall, volRatio, score, fallT: at >= 0 ? s[at][0] : null, minutes: s.length };
}
// CoinGecko OHLCV rows are [t, open, high, low, close, volume]
export const candleRows = list => (Array.isArray(list) ? list : []).filter(Array.isArray).map(c => [c[0], c[4], c[5]]);

const pct = x => `${round(x, 1)}%`;
const pctDown = x => `${Math.floor(x * 10) / 10}%`; // never shows 29.97 as 30% next to "needs 30%"
const times = x => `${x >= 100 ? Math.round(x).toLocaleString('en-US') : round(x, 1)}x`;
const RANK = { investigate: 0, control: 1, skip: 2 };

function readState(file = defaultStateFile) {
  let s;
  try { s = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { s = {}; }
  s.runs = Array.isArray(s.runs) ? s.runs : [];
  s.tries = s.tries && typeof s.tries === 'object' ? s.tries : {};
  // older state files kept a 'seen' list that never retried; count those as one try
  for (const m of Object.keys(s.seen || {})) if (!(m in s.tries)) s.tries[m] = 1;
  delete s.seen;
  return s;
}
function writeState(file, s) {
  fs.writeFileSync(file + '.tmp', JSON.stringify(s));
  fs.renameSync(file + '.tmp', file);
}

// The next scheduled run: set by startWatcher in this process, else read from the state file (a
// watcher in another process), and only while it is still ahead.
let scheduledAt = null;
export function nextRunAt({ stateFile = defaultStateFile, now = Date.now() } = {}) {
  if (scheduledAt) return new Date(scheduledAt).toISOString();
  const t = Date.parse(readState(stateFile).nextRunAt || '');
  return Number.isFinite(t) && t > now ? new Date(t).toISOString() : null;
}
export const lastRuns = (n = 10, { stateFile = defaultStateFile } = {}) => readState(stateFile).runs.slice(-n);
export const watchState = () => ({ enabled: config.watch, intervalMin: config.watchIntervalMin, nextRunAt: nextRunAt(), lastRuns: lastRuns(5) });

export async function watchOnce(enqueue, {
  isActive = () => false, log = console.error,
  // injection points for tests; the defaults are the real ones
  fetchCg = cg, hasCase = hasCaseFile, now = Date.now, stateFile = defaultStateFile,
  maxPerRun = config.watchMaxPerRun, creditCap = config.watchCreditCap, usage = getUsage,
} = {}) {
  const s = readState(stateFile);
  const t = new Date(now());
  const day = t.toISOString().slice(0, 10);
  const run = { t: t.toISOString(), found: 0, formula: FORMULA, candidates: [], queued: [] };
  let cands = [];
  // CoinGecko requests of this run: cg() adds every try to ctx.usage.cg.calls; `started` counts the calls
  // made (each is at least one request), which is also the count for a fetchCg that keeps no context
  const ctx = newContext();
  let started = 0, retried = false;
  const requests = () => Math.max(started, ctx.usage.cg.calls);
  const fetchCounted = async p => {
    started++;
    try { return await withContext(ctx, () => fetchCg(p)); } finally { if (ctx.usage.cg.calls > started) retried = true; }
  };
  try {
    if (usage().credits >= creditCap) throw new Error(`paused: ${creditCap} Helius credits used this month`);
    const pools = parsePools(await fetchCounted(crashQuery()));
    run.found = pools.length;
    cands = pools.map(p => ({
      mint: p.mint, name: p.name, pool: p.pool, change24h: p.change24h, volume24h: p.volume24h, reserveUsd: p.reserveUsd,
      steepestFallPct: null, volRatio: null, score: null, decision: 'skip', reason: '', quote: p.quote, ok: false, sc: null,
    }));

    // 1. rules that need no data
    for (const c of cands) {
      if (!isAddress(c.mint)) c.reason = 'no token address';
      else if (c.quote !== WSOL) c.reason = 'not a SOL pair';
      else if (hasCase(c.mint)) c.reason = 'already investigated';
      else if (isActive(c.mint)) c.reason = 'investigation in progress';
      else if ((s.tries[c.mint] || 0) >= MAX_TRIES) c.reason = 'tried twice';
      else c.ok = true;
    }

    // 2. minute candles for each remaining pool, one at a time, within the run's request budget
    let stop = null; // why the remaining pools are not scored
    for (const c of cands.filter(x => x.ok)) {
      if (!stop) {
        const left = CALL_BUDGET - requests();
        if (left < 1 || (retried && left < CG_TRIES)) stop = 'not scored: call budget';
      }
      if (stop) { c.ok = false; c.reason = stop; continue; }
      if (!isAddress(c.pool)) { c.ok = false; c.reason = 'no minute data'; continue; }
      let sc;
      try { const j = await fetchCounted(candlesPath(c.pool)); sc = scoreSeries(candleRows(j && j.data && j.data.attributes && j.data.attributes.ohlcv_list)); }
      catch (e) {
        c.ok = false; c.reason = `minute data failed: ${safeMessage(e)}`;
        // no key, the monthly cap, or a request that failed after all its tries: the next pools would fare no better
        const status = e && e.status;
        if (status === 401 || status === 429 || status >= 500) stop = status === 429 ? 'not scored: the monthly CoinGecko cap is reached' : status === 401 ? 'not scored: no CoinGecko key' : 'not scored: CoinGecko kept failing';
        continue;
      }
      if (!sc) { c.ok = false; c.reason = 'no minute data'; continue; }
      c.sc = sc;
      c.steepestFallPct = round(sc.steepestFallPct, 1); c.volRatio = round(sc.volRatio, 1); c.score = round(sc.score, 1);
      if (sc.steepestFallPct < MIN_FALL_PCT) { c.ok = false; c.reason = `steepest minute only ${pctDown(sc.steepestFallPct)} (needs ${MIN_FALL_PCT}%)`; }
      else if (!(sc.score > 0)) { c.ok = false; c.reason = `steepest minute ${pct(sc.steepestFallPct)}, but its volume was not above the median minute`; }
    }

    // 3. decisions: the best scores are opened; a token listed with two pools keeps its best pool
    const ranked = [], byMint = new Map();
    for (const c of cands.filter(x => x.ok).sort((a, b) => b.sc.score - a.sc.score || (a.mint < b.mint ? -1 : 1))) {
      const first = byMint.get(c.mint);
      if (first) { c.ok = false; c.reason = `same token as pool ${first.pool}, which scored ${first.sc.score === c.sc.score ? 'the same' : 'higher'}`; continue; }
      byMint.set(c.mint, c);
      ranked.push(c);
    }
    const picks = ranked.slice(0, Math.max(0, maxPerRun));
    for (const c of picks) { c.decision = 'investigate'; c.reason = `picked: ${pct(c.sc.steepestFallPct)} one-minute fall, volume ${times(c.sc.volRatio)} the median minute`; }
    const rest = ranked.slice(picks.length);
    // once per UTC day, one random pick among the other eligible crashes; seed = the UTC date, drawn
    // from the candidates sorted by mint so anyone can repeat the draw
    let control = null;
    if (rest.length && s.controlDay !== day) {
      const pool = rest.slice().sort((a, b) => (a.mint < b.mint ? -1 : a.mint > b.mint ? 1 : 0));
      control = pool[Math.floor(seededRandom(day)() * pool.length)];
      control.decision = 'control';
      control.reason = `control: random pick among ${pool.length} eligible crash${pool.length === 1 ? '' : 'es'}`;
    }
    const lowest = picks.at(-1);
    for (const c of rest) {
      if (c === control) continue;
      c.reason = !lowest ? 'no investigation slots in this run'
        : `${c.sc.score === lowest.sc.score ? 'same score as' : 'lower score than'} ${lowest.name || lowest.mint}`;
    }

    // 4. queue the picks, then the control
    for (const c of [...picks, ...(control ? [control] : [])]) {
      s.tries[c.mint] = (s.tries[c.mint] || 0) + 1;
      if (c === control) s.controlDay = day;
      run.queued.push({ mint: c.mint, name: c.name, change24h: c.change24h, volume24h: c.volume24h, decision: c.decision });
      await enqueue(c.mint, { windowHours: 24, source: 'watch' });
    }
  } catch (e) { run.error = safeMessage(e); }
  if (started) run.cgCalls = requests();
  run.candidates = cands
    .map((c, i) => ({ c, i }))
    .sort((x, y) => RANK[x.c.decision] - RANK[y.c.decision] || (y.c.score ?? -1) - (x.c.score ?? -1) || x.i - y.i)
    .map(({ c }) => ({ mint: c.mint, name: c.name, pool: c.pool, change24h: c.change24h, volume24h: c.volume24h, reserveUsd: c.reserveUsd, steepestFallPct: c.steepestFallPct, volRatio: c.volRatio, score: c.score, decision: c.decision, reason: c.reason }));
  const fresh = readState(stateFile); // keep a nextRunAt written while this run was busy
  s.nextRunAt = fresh.nextRunAt || s.nextRunAt || null;
  s.runs = [...s.runs, run].slice(-KEEP_RUNS);
  writeState(stateFile, s);
  const scored = run.candidates.filter(c => c.score != null).length;
  log(`[watch] ${run.t} pools ${run.found}, scored ${scored}, queued ${run.queued.length}${run.queued.length ? ' (' + run.queued.map(q => `${q.decision} ${q.mint}`).join(', ') + ')' : ''}${run.error ? ', error ' + run.error : ''}`);
  return run;
}

// After a restart the watcher waits for what is left of its interval instead of running at once.
export function nextRunDelay(lastRunIso, intervalMs, now = Date.now()) {
  const last = Date.parse(lastRunIso || '');
  if (!Number.isFinite(last)) return 5000;
  return Math.max(5000, Math.min(intervalMs, last + intervalMs - now));
}

export function startWatcher(enqueue, isActive, { stateFile = defaultStateFile, firstDelayMs = null, beforeRun = null } = {}) {
  const every = config.watchIntervalMin * 60e3;
  const last = readState(stateFile).runs.at(-1);
  const wait = firstDelayMs ?? nextRunDelay(last && last.t, every);
  let busy = false;
  const schedule = ms => {
    scheduledAt = Date.now() + ms;
    try { const s = readState(stateFile); s.nextRunAt = new Date(scheduledAt).toISOString(); writeState(stateFile, s); } catch (e) { console.error('[watch] could not save the next run time:', e.message); }
    setTimeout(async () => {
      schedule(every); // the next run is due one interval after this one starts
      if (busy) { console.error('[watch] the previous run is still busy; skipping this one'); return; }
      busy = true;
      try {
        if (beforeRun) await beforeRun();
        await watchOnce(enqueue, { isActive, stateFile });
      } catch (e) { console.error('[watch] run failed:', safeMessage(e)); } finally { busy = false; }
    }, ms);
  };
  console.log(`[watch] next run in ${Math.round(wait / 60e3)} min`);
  schedule(wait);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { investigate } = await import('./engine/investigate.mjs');
  const { sealCase, retryPending } = await import('./seal.mjs');
  const runDirect = async (mint, opts) => {
    try {
      const c = await investigate(mint, { ...opts, progress: (s, m) => console.error(`  ${mint} ${s}: ${m}`) });
      console.error(`[watch] ${mint}: ${c.verdict.label}`);
      const sealed = await sealCase(c);
      if (!sealed.skipped) console.error(`[watch] ${mint} seal ${sealed.status}${sealed.sig ? ' ' + sealed.sig : ''}${sealed.error ? ': ' + sealed.error : ''}`);
    } catch (e) { console.error(`[watch] ${mint} failed: ${safeMessage(e)}`); }
  };
  startWatcher(runDirect, () => false, { firstDelayMs: 0, beforeRun: () => retryPending().catch(() => 0) });
}
