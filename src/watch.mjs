// Autonomous mode: every few minutes, ask CoinGecko for new pump.fun / PumpSwap pools that lost
// most of their value, and investigate the ones not seen before. Runs inside the web server when
// WATCH=1, or alone with `npm run watch`.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.mjs';
import { findCrashedPools } from './coingecko.mjs';
import { loadCase } from './engine/investigate.mjs';
import { getUsage, safeMessage } from './util.mjs';

const stateFile = path.join(config.dataDir, 'watch.json');
// A token is tried at most twice: an investigation that failed is tried once more on a later run.
const MAX_TRIES = 2;
function readState() {
  let s;
  try { s = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { s = {}; }
  s.runs = Array.isArray(s.runs) ? s.runs : [];
  s.tries = s.tries && typeof s.tries === 'object' ? s.tries : {};
  // older state files kept a 'seen' list that never retried; count those as one try
  for (const m of Object.keys(s.seen || {})) if (!(m in s.tries)) s.tries[m] = 1;
  delete s.seen;
  return s;
}
export const watchState = () => { const s = readState(); return { enabled: config.watch, intervalMin: config.watchIntervalMin, lastRuns: s.runs.slice(-5) }; };

export async function watchOnce(enqueue, { isActive = () => false, log = console.error } = {}) {
  const s = readState();
  const run = { t: new Date().toISOString(), found: 0, queued: [] };
  try {
    if (getUsage().credits >= config.watchCreditCap) throw new Error(`paused: ${config.watchCreditCap} Helius credits used this month`);
    const pools = await findCrashedPools();
    run.found = pools.length;
    for (const p of pools) {
      if (run.queued.length >= config.watchMaxPerRun) break;
      if (loadCase(p.mint) || isActive(p.mint) || (s.tries[p.mint] || 0) >= MAX_TRIES) continue;
      s.tries[p.mint] = (s.tries[p.mint] || 0) + 1;
      run.queued.push({ mint: p.mint, name: p.name, change24h: p.change24h, volume24h: p.volume24h });
      await enqueue(p.mint, { windowHours: 24, source: 'watch' });
    }
  } catch (e) { run.error = safeMessage(e); }
  s.runs = [...s.runs, run].slice(-50);
  fs.writeFileSync(stateFile + '.tmp', JSON.stringify(s));
  fs.renameSync(stateFile + '.tmp', stateFile);
  log(`[watch] ${run.t} crashed pools found ${run.found}, queued ${run.queued.length}${run.error ? ', error ' + run.error : ''}`);
  return run;
}

// After a restart the watcher waits for what is left of its interval instead of running at once.
export function nextRunDelay(lastRunIso, intervalMs, now = Date.now()) {
  const last = Date.parse(lastRunIso || '');
  if (!Number.isFinite(last)) return 5000;
  return Math.max(5000, Math.min(intervalMs, last + intervalMs - now));
}

export function startWatcher(enqueue, isActive) {
  const every = config.watchIntervalMin * 60e3;
  const tick = () => watchOnce(enqueue, { isActive }).catch(e => console.error('[watch] run failed:', e.message));
  const last = readState().runs.at(-1);
  const wait = nextRunDelay(last && last.t, every);
  console.log(`[watch] next run in ${Math.round(wait / 60e3)} min`);
  setTimeout(() => { tick(); setInterval(tick, every); }, wait);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { investigate } = await import('./engine/investigate.mjs');
  const runDirect = async (mint, opts) => {
    try { const c = await investigate(mint, { ...opts, progress: (s, m) => console.error(`  ${mint.slice(0, 6)} ${s}: ${m}`) }); console.error(`[watch] ${mint}: ${c.verdict.label}`); }
    catch (e) { console.error(`[watch] ${mint} failed: ${e.message}`); }
  };
  await watchOnce(runDirect);
  setInterval(() => watchOnce(runDirect).catch(e => console.error('[watch] run failed:', e.message)), config.watchIntervalMin * 60e3);
}
