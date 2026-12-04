// The investigation pipeline. Deterministic: the same token and window give the same case.
import fs from 'node:fs';
import path from 'node:path';
import { dirs } from '../config.mjs';
import { collect } from './collect.mjs';
import { buildLedger } from './ledger.mjs';
import { selectWallets, anchorsFor, sweepTargets } from './select.mjs';
import { traceFunding, traceSweep, traceDev } from './trace.mjs';
import { buildGroups, volumeEstimate, writeFindings, verdictFor } from './analyze.mjs';
import { activity, rpcStats, rpcMode } from '../solana.mjs';
import { cgStats } from '../coingecko.mjs';
import { writeMemo } from '../memo.mjs';
import { mapLimit, seededRandom, round, sum } from '../util.mjs';

export const CASE_VERSION = 1;
export const caseFile = mint => path.join(dirs.cases, mint + '.json');
export function loadCase(mint) { try { return JSON.parse(fs.readFileSync(caseFile(mint), 'utf8')); } catch { return null; } }
// strongest evidence first, then newest
const RANK = { proven: 4, likely: 3, signal: 2, none: 1 };
const byStrength = (a, b) => (RANK[b.verdict.level] || 0) - (RANK[a.verdict.level] || 0) || (a.generatedAt < b.generatedAt ? 1 : -1);
export function listCases() {
  return fs.readdirSync(dirs.cases).filter(f => f.endsWith('.json')).map(f => {
    try {
      const c = JSON.parse(fs.readFileSync(path.join(dirs.cases, f), 'utf8'));
      return { mint: c.mint, name: c.token.name, symbol: c.token.symbol, image: c.token.image, verdict: c.verdict, generatedAt: c.generatedAt, peakMcap: c.market.peak.mcap, drawdownPct: c.market.drawdownPct, source: c.source || 'manual' };
    } catch { return null; }
  }).filter(Boolean).sort(byStrength);
}

export async function investigate(mint, { windowHours = 24, progress = () => {}, source = 'manual', rpcBudget = 12000 } = {}) {
  const started = Date.now();
  const cg0 = cgStats.calls, rpc0 = rpcStats.calls, cr0 = rpcStats.credits, m0 = { ...rpcStats.byMethod };
  const limits = [];

  const data = await collect(mint, { windowHours, progress });
  const { token, launchT } = data;
  progress('ledger', 'Building the trade ledger');
  const L = buildLedger(data);
  if (data.window.truncated) limits.push('The trade history was longer than the call cap allows; later trades in the window are missing.');

  const sel = selectWallets({ token, launchT, L, rnd: seededRandom(mint) });
  const wallets = [...sel.roles.keys()];
  const has = r => wallets.some(w => sel.roles.get(w).has(r));
  const kinds = [['dev', 'dev'], ['early', 'launch buyers'], ['dumper', 'dump sellers'], ['top_profit', 'top earners'], ['whale', 'big buyers']].filter(([r]) => has(r)).map(([, t]) => t);
  progress('select', `Tracing ${wallets.length} wallets: ${kinds.join(', ')} and a random sample of ${sel.volume.sample.length} small wallets`);

  // backward funding traces
  const funding = new Map();
  let done = 0, skipped = 0, failed = 0;
  await mapLimit(wallets, 8, async w => {
    if (rpcStats.calls - rpc0 > rpcBudget) { skipped++; return; }
    try { funding.set(w, await traceFunding(w, anchorsFor(L, w).fund)); }
    catch (e) { failed++; }
    if (++done % 10 === 0 || done === wallets.length) progress('funding', `Funding traced for ${done} of ${wallets.length} wallets`, { done, total: wallets.length });
  });

  // how busy each shared funding source was at the time (an exchange hot wallet is very busy)
  const srcCount = new Map();
  for (const f of funding.values()) if (f.main) srcCount.set(f.main.source, (srcCount.get(f.main.source) || []).concat(f.main));
  const heads = [...srcCount.entries()].filter(([, v]) => v.length >= 2).sort((a, b) => b[1].length - a[1].length).slice(0, 12);
  const headActivity = new Map();
  await mapLimit(heads, 4, async ([src, list]) => {
    const ref = list.sort((a, b) => a.time - b.time)[0];
    try { headActivity.set(src, await activity(src, { sig: ref.sourceSig || ref.sig, slot: ref.sourceSlot || ref.slot })); } catch { /* unknown activity */ }
  });

  // forward traces after the last sell, and the dev wallet's whole activity after launch
  const targets = sweepTargets(sel.roles, L);
  const sweeps = new Map();
  done = 0;
  await mapLimit(targets, 8, async w => {
    if (rpcStats.calls - rpc0 > rpcBudget) { skipped++; return; }
    try {
      const a = anchorsFor(L, w);
      sweeps.set(w, w === sel.dev ? await traceDev(w, a.fund) : await traceSweep(w, a.sweep));
    } catch (e) { failed++; }
    if (++done % 10 === 0 || done === targets.length) progress('sweep', `Followed the money out of ${done} of ${targets.length} wallets`, { done, total: targets.length });
  });
  if (skipped) limits.push(`${skipped} wallet traces were skipped because the RPC budget for one case (${rpcBudget} calls) ran out.`);
  if (failed) limits.push(`${failed} wallet traces failed after retries (RPC errors) and are left out.`);

  progress('analyze', 'Grouping wallets and testing the evidence');
  const devFeeClaims = sel.dev ? (sweeps.get(sel.dev)?.feeClaims || []) : [];
  const groups = buildGroups({ roles: sel.roles, funding, sweeps, L, launchT, headActivity, devFeeClaims });
  const volume = volumeEstimate({ volume: sel.volume, funding, groups, L });
  const top = L.bursts[0];
  const dataQuality = {
    anomalousTrades: L.anomalous.trades, anomalousSol: L.anomalous.sol,
    burstTrades: top?.trades || 0, burstAnomalousTrades: top?.anomalousTrades || 0,
    burstSolWith: top?.sol || 0, burstSolWithout: top ? top.sol - top.anomalousSol : 0,
  };

  const groupOf = new Map();
  for (const g of groups) for (const w of g.members) groupOf.set(w, g.id);
  const W = {};
  for (const w of wallets) {
    const s = L.wallets.get(w);
    W[w] = {
      roles: [...sel.roles.get(w)],
      group: groupOf.get(w) || null,
      trades: { n: s.n, buys: s.nBuy, sells: s.nSell, tokIn: round(s.tokIn, 0), tokOut: round(s.tokOut, 0), solIn: round(s.solIn, 4), solOut: round(s.solOut, 4), netSol: round(s.netSol, 4), firstBuy: s.firstBuy, lastSell: s.lastSell, botLike: s.botLike },
      funding: funding.get(w) || null,
      sweep: sweeps.get(w) || null,
    };
  }

  const events = [{ type: 'launch', t: launchT, label: 'Token created' }];
  if (L.migrationT) events.push({ type: 'migration', t: L.migrationT, label: 'Left the bonding curve' });
  events.push({ type: 'peak', t: L.peak.t, label: 'Peak market cap' });
  for (const b of L.bursts) events.push({ type: 'dump', t: b.start, label: b.end === b.start ? `${b.sellers.length} wallets sold in the same second` : `${b.sellers.length} wallets sold within ${b.end - b.start + 1} s` });
  // chart only the claims that matter: the largest three, and none under 0.5 SOL
  const bigClaims = devFeeClaims.slice().sort((a, b) => b.sol - a.sol).slice(0, 3).filter((c, i) => i === 0 || c.sol >= 0.5);
  for (const c of bigClaims) events.push({ type: 'fee', t: c.time, label: `Dev claimed ${round(c.sol, 2)} SOL of creator fees`, sig: c.sig });
  const main = groups[0];
  if (main && main.level !== 'weak') {
    events.push({ type: 'funding', t: main.firstFunding, label: `Group funding starts (${main.members.length} wallets)` });
    const firstRet = main.returned.map(r => r.time).sort((a, b) => a - b)[0];
    if (firstRet) events.push({ type: 'return', t: firstRet, label: 'SOL starts flowing back to the funder' });
  }
  events.sort((a, b) => a.t - b.t);

  const c = {
    version: CASE_VERSION, mint, source,
    generatedAt: new Date().toISOString(),
    token, window: data.window, solUsdNow: data.solUsdNow,
    market: {
      launchT, migrationT: L.migrationT, earlyEnd: L.earlyEnd, supply: L.supply,
      peak: L.peak, last: L.last, lowAfterPeak: L.lowAfterPeak, drawdownPct: L.drawdownPct,
      series: L.series.map(b => [b.t, round(b.mcap, 0), round(b.vol, 0)]),
      bursts: L.bursts.map(b => ({ ...b, sellers: b.sellers.map(s => ({ w: s.w, tok: round(s.tok, 0), sol: round(s.sol, 4), usd: round(s.usd, 2), sigs: s.sigs.slice(0, 3) })) })),
      traders: L.wallets.size, trades: L.rows.length,
    },
    dev: sel.dev ? { addr: sel.dev, funding: funding.get(sel.dev) || null, feeClaims: devFeeClaims, sweep: sweeps.get(sel.dev) || null, trades: W[sel.dev]?.trades } : null,
    groups: groups.map(g => ({ ...g, returned: g.returned.slice(0, 200) })),
    volume, dataQuality, events, wallets: W,
    limits,
  };
  c.findings = writeFindings(c);
  c.verdict = verdictFor(c);
  c.limits.push(
    'Wallets funded from exchanges, bridges or long-used wallets cannot be linked by funding; such links are reported as weak or not at all.',
    'CoinGecko attributes a trade to the wallet that signed it; tokens bought for another wallet are counted for the signer.',
    `Only ${wallets.length} wallets were traced on chain (selection rules in the method section); the small-wallet figure is a sample estimate with its 95% range.`,
  );
  const byMethod = Object.fromEntries(Object.entries(rpcStats.byMethod).map(([k, v]) => [k, v - (m0[k] || 0)]).filter(([, v]) => v > 0));
  c.usage = { coingeckoCalls: cgStats.calls - cg0, rpcCalls: rpcStats.calls - rpc0, rpcByMethod: byMethod, heliusCredits: rpcStats.credits - cr0, rpcMode: rpcMode(), seconds: Math.round((Date.now() - started) / 1000) };
  progress('memo', 'Writing the case memo');
  c.memo = await writeMemo(c).catch(e => ({ mode: 'error', text: '', error: e.message }));
  fs.writeFileSync(caseFile(mint), JSON.stringify(c));
  progress('done', `Case written: ${c.verdict.label}`);
  return c;
}
