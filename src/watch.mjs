// Autonomous mode: every few minutes, ask CoinGecko for new pump.fun / PumpSwap pools that lost
// most of their value, and investigate the ones not seen before. Runs inside the web server when
// WATCH=1, or alone with `npm run watch`.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.mjs';
import { findCrashedPools } from './coingecko.mjs';
import { loadCase } from './engine/investigate.mjs';
import { getUsage } from './util.mjs';

const stateFile = path.join(config.dataDir, 'watch.json');
const readState = () => { try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { return { seen: {}, runs: [] }; } };
export const watchState = () => { const s = readState(); return { enabled: config.watch, intervalMin: config.watchIntervalMin, lastRuns: s.runs.slice(-5) }; };

export async function watchOnce(enqueue, log = console.error) {
  const s = readState();
  const run = { t: new Date().toISOString(), found: 0, queued: [] };
  try {
    if (getUsage().credits >= config.watchCreditCap) throw new Error(`paused: ${config.watchCreditCap} Helius credits used this month`);
    const pools = await findCrashedPools();
    run.found = pools.length;
    for (const p of pools) {
      if (run.queued.length >= config.watchMaxPerRun) break;
      if (s.seen[p.mint] || loadCase(p.mint)) continue;
      s.seen[p.mint] = run.t;
      run.queued.push({ mint: p.mint, name: p.name, change24h: p.change24h, volume24h: p.volume24h });
      await enqueue(p.mint, { windowHours: 24, source: 'watch' });
    }
  } catch (e) { run.error = e.message; }
  s.runs = [...s.runs, run].slice(-50);
  fs.writeFileSync(stateFile, JSON.stringify(s));
  log(`[watch] ${run.t} crashed pools found ${run.found}, queued ${run.queued.length}${run.error ? ', error ' + run.error : ''}`);
  return run;
}

export function startWatcher(enqueue) {
  const tick = () => watchOnce(enqueue).catch(() => {});
  setTimeout(tick, 5000);
  return setInterval(tick, config.watchIntervalMin * 60e3);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { investigate } = await import('./engine/investigate.mjs');
  const runDirect = async (mint, opts) => {
    try { const c = await investigate(mint, { ...opts, progress: (s, m) => console.error(`  ${mint.slice(0, 6)} ${s}: ${m}`) }); console.error(`[watch] ${mint}: ${c.verdict.label}`); }
    catch (e) { console.error(`[watch] ${mint} failed: ${e.message}`); }
  };
  await watchOnce(runDirect);
  setInterval(() => watchOnce(runDirect), config.watchIntervalMin * 60e3);
}
