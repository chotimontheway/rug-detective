// What the agent is doing, for GET /api/agent: its wallet, its latest seals, its watch runs with every
// decision, the month's credits against the caps, and the saved cases by verdict level. Never throws:
// a missing wallet, a failing RPC or an unreadable source turns that field into null (or an empty list).
import { config } from './config.mjs';
import { getUsage } from './util.mjs';
import { agentWallet, walletBalance, recentSeals, sealedCount, sealCluster } from './seal.mjs';
import { lastRuns, nextRunAt } from './watch.mjs';

export const LEVELS = ['proven', 'likely', 'signal', 'none', 'inconclusive'];
const attempt = (fn, fallback) => { try { return fn(); } catch { return fallback; } };
// The wallet balance waits at most this long; a slower read keeps going and fills the cache for the next call.
const BALANCE_WAIT_MS = 2500;
function within(promise, ms) {
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(null), ms);
    if (timer.unref) timer.unref();
    Promise.resolve(promise).then(v => { clearTimeout(timer); resolve(v ?? null); }, () => { clearTimeout(timer); resolve(null); });
  });
}

// listCases() from the engine, loaded on first use so this module never fails to load with it
let engine = null;
async function engineCases() {
  try {
    engine = engine || import('./engine/investigate.mjs');
    return (await engine).listCases();
  } catch (e) { engine = null; throw e; }
}

export async function agentStatus({ stateFile, listCases = engineCases, balanceWaitMs = BALANCE_WAIT_MS } = {}) {
  let cases = [];
  try { cases = await listCases(); } catch { cases = []; }
  if (!Array.isArray(cases)) cases = [];
  const byMint = new Map(cases.filter(c => c && c.mint).map(c => [c.mint, c]));

  let wallet = null;
  const address = attempt(() => agentWallet(), null);
  if (address) {
    const balanceSol = await within(attempt(() => walletBalance(), null), balanceWaitMs);
    wallet = { address, balanceSol, cluster: attempt(() => sealCluster(), null), sealedCases: attempt(() => sealedCount(), null) };
  }

  // newest first across all mints; the level is the one written in that seal's memo
  const seals = attempt(() => recentSeals(30), []).map(s => ({
    mint: s.mint, symbol: byMint.has(s.mint) ? byMint.get(s.mint).symbol : null, level: s.level, sha256: s.sha256, sig: s.sig, t: s.t, slot: s.slot, cluster: s.cluster,
  }));

  // oldest first, like /api/status; each candidate carries its case verdict when a case exists
  const runs = attempt(() => lastRuns(10, stateFile ? { stateFile } : undefined), []).map(r => ({
    ...r,
    candidates: (Array.isArray(r.candidates) ? r.candidates : []).map(c => ({ ...c, verdict: byMint.has(c.mint) ? byMint.get(c.mint).verdict || null : null })),
  }));

  const u = attempt(() => getUsage(), {});
  const byLevel = Object.fromEntries(LEVELS.map(l => [l, 0]));
  for (const c of cases) { const l = c && c.verdict && c.verdict.level; if (l in byLevel) byLevel[l]++; }

  return {
    wallet,
    seals,
    watch: { enabled: config.watch, intervalMin: config.watchIntervalMin, nextRunAt: attempt(() => nextRunAt(stateFile ? { stateFile } : undefined), null), lastRuns: runs },
    credits: { heliusUsed: u.credits ?? null, manualCap: config.manualCreditCap, watchCap: config.watchCreditCap, cgUsed: u.cg ?? null, cgCap: config.cgMonthlyCap },
    cases: { count: cases.length, byLevel },
  };
}
