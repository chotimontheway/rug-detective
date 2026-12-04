// Step 5: group wallets by who funded them, test each group against strict evidence rules,
// estimate how much of the volume came from the group, and write findings that each carry
// the numbers and the transactions behind them.
import { holdingsAt, peakCombinedHolding } from './ledger.mjs';
import { wilson, sum, median, round, iso } from '../util.mjs';

const ROLE_ORDER = ['dev', 'first_slots', 'early', 'dumper', 'top_profit', 'whale'];

class DSU {
  constructor() { this.p = new Map(); }
  find(x) { if (!this.p.has(x)) this.p.set(x, x); let r = x; while (this.p.get(r) !== r) r = this.p.get(r); this.p.set(x, r); return r; }
  union(a, b) { const ra = this.find(a), rb = this.find(b); if (ra !== rb) this.p.set(ra, rb); }
}

export function buildGroups({ roles, funding, sweeps, L, launchT, headActivity = new Map(), devFeeClaims = [] }) {
  const isSampleOnly = w => { const r = roles.get(w); return r && r.size === 1 && r.has('volume_sample'); };
  const dsu = new DSU();
  const investigated = [...roles.keys()].filter(w => !isSampleOnly(w) && funding.get(w));
  for (const w of investigated) {
    const m = funding.get(w).main;
    if (!m) continue;
    dsu.union(w, m.source);
    for (const r of m.relays) dsu.union(w, r.relay);
  }
  const comps = new Map();
  for (const w of investigated) {
    const root = dsu.find(w);
    (comps.get(root) || comps.set(root, []).get(root)).push(w);
  }
  const groups = [];
  for (const members of comps.values()) {
    if (members.length < 2) continue;
    const addrs = new Set(members);
    const srcCount = new Map();
    // a traced wallet can sit in a group only because it funded another traced wallet; it may have
    // no funding of its own, so funding statistics use the funded members only
    const funded = members.filter(w => funding.get(w)?.main);
    for (const w of funded) {
      const m = funding.get(w).main;
      addrs.add(m.source); m.relays.forEach(r => addrs.add(r.relay));
      srcCount.set(m.source, (srcCount.get(m.source) || 0) + 1);
    }
    const head = [...srcCount.entries()].sort((a, b) => b[1] - a[1])[0][0];
    const fundTimes = funded.map(w => funding.get(w).main.time).sort((a, b) => a - b);
    let burst = 0;
    for (let i = 0, j = 0; i < fundTimes.length; i++) { while (fundTimes[i] - fundTimes[j] > 60) j++; burst = Math.max(burst, i - j + 1); }
    const relayFunded = funded.filter(w => funding.get(w).main.relays.length > 0);
    const returned = [];
    for (const w of members) {
      const sw = sweeps.get(w);
      if (!sw) continue;
      for (const o of sw.outs) {
        const hit = addrs.has(o.dest) ? o.dest : o.relays.map(r => r.relay).find(a => addrs.has(a) && !members.includes(a));
        if (hit) { returned.push({ w, sol: o.sol, dest: hit, time: o.time, sig: o.sig, destSig: o.destSig, relays: o.relays }); break; }
      }
    }
    const act = headActivity.get(head) || null;
    const headBusy = !!(act && act.n >= 1000 && act.spanSec < 6 * 3600);
    const devIn = members.some(w => roles.get(w).has('dev'));
    const roleCount = {};
    for (const r of ROLE_ORDER) roleCount[r] = members.filter(w => roles.get(w).has(r)).length;

    // evidence rules (conservative): exchanges fund many wallets directly and do not get the same
    // money back through pass-through relays minutes later. A very busy source (an exchange hot
    // wallet pays out a withdrawal every few seconds) can still look like relays or a funding burst,
    // because people withdraw and forward the same amount to a trading wallet, so with a busy source
    // only the round trip counts.
    let level = 'weak';
    const why = [];
    if (relayFunded.length >= 3 && returned.length >= 3) { level = 'proven'; why.push(`${relayFunded.length} wallets were funded through pass-through relays and ${returned.length} sent their SOL back to the same addresses`); }
    else if (devIn && returned.some(r => roles.get(r.w).has('dev')) && relayFunded.length >= 2) { level = 'proven'; why.push('the dev wallet was funded by this source and sent its SOL back to it'); }
    else if (headBusy) why.push(`the shared source is a very busy address (${act.n} transactions in ${Math.max(1, Math.round(act.spanSec / 60))} min, like an exchange hot wallet); withdrawing from it does not link wallets`);
    else if (relayFunded.length >= 3) { level = 'likely'; why.push(`${relayFunded.length} wallets were funded through pass-through relays from the same source`); }
    else if (burst >= 5) { level = 'likely'; why.push(`${burst} wallets were funded by the same source within 60 seconds`); }
    else if (members.length >= 5 && !headBusy) { level = 'likely'; why.push(`${members.length} wallets were funded by the same ordinary wallet`); }
    else why.push('only a shared funder; that alone can be an exchange or a service');

    // trading results of the group, from CoinGecko trades
    const S = members.map(w => L.wallets.get(w)).filter(Boolean);
    const supply = L.supply;
    const peakEarly = peakCombinedHolding(L.rows, new Set(members), L.earlyEnd);
    let heldAtMigration = null;
    if (L.migrationT) { const H = holdingsAt(L.rows, L.migrationT); heldAtMigration = sum(members, w => Math.max(0, H.get(w) || 0)); }
    const burstSells = L.bursts.map(b => {
      const s = b.sellers.filter(x => addrs.has(x.w));
      return { start: b.start, wallets: s.length, of: b.sellers.length, tok: sum(s, x => x.tok), sol: sum(s, x => x.sol) };
    });
    const feeSol = devIn ? sum(devFeeClaims, c => c.sol) : 0;
    const solIn = sum(S, s => s.solIn), solOut = sum(S, s => s.solOut);
    groups.push({
      head, headActivity: act, headBusy, level, why,
      members: members.sort((a, b) => ROLE_ORDER.findIndex(r => roles.get(a).has(r)) - ROLE_ORDER.findIndex(r => roles.get(b).has(r))),
      addresses: [...addrs],
      roleCount, devIn,
      relayFunded: relayFunded.length, burst,
      fundedBeforeLaunch: funded.filter(w => funding.get(w).main.time < launchT).length,
      firstFunding: fundTimes[0], lastFunding: fundTimes.at(-1),
      medianLagToBuy: median(funded.map(w => funding.get(w).main.lagToBuy)),
      fundedSol: sum(funded, w => funding.get(w).main.sol),
      returned, returnedSol: sum(returned, r => r.sol),
      trading: {
        solIn, solOut, netSol: solOut - solIn,
        peakEarlyPct: peakEarly.tok / supply * 100, peakEarlyT: peakEarly.t,
        heldAtMigrationPct: heldAtMigration != null ? heldAtMigration / supply * 100 : null,
        burstSells,
      },
      feeSol,
      totalTakeSol: solOut - solIn + feeSol,
    });
  }
  const rank = { proven: 3, likely: 2, weak: 1 };
  groups.sort((a, b) => rank[b.level] - rank[a.level] || b.devIn - a.devIn || b.members.length - a.members.length);
  groups.forEach((g, i) => { g.id = 'G' + (i + 1); });
  return groups;
}

// Share of the random small-wallet sample whose funding leads into a proven or likely group.
export function volumeEstimate({ volume, funding, groups, L }) {
  const strong = groups.filter(g => g.level !== 'weak');
  const addrToGroup = new Map();
  for (const g of strong) for (const a of g.addresses) addrToGroup.set(a, g.id);
  const traced = volume.sample.filter(w => funding.get(w));
  const linked = [];
  for (const w of traced) {
    const m = funding.get(w)?.main;
    if (!m) continue;
    const hit = [m.source, ...m.relays.map(r => r.relay)].map(a => addrToGroup.get(a)).find(Boolean);
    if (hit) linked.push({ w, group: hit, sig: m.sig, source: m.source, relays: m.relays.length });
  }
  const N = volume.population.length, n = traced.length, k = linked.length;
  const [lo, hi] = wilson(k, n);
  const inWin = L.rows.filter(r => r.t >= volume.activeStart && r.t < volume.activeEnd);
  const pop = new Set(volume.population);
  const totalUsd = sum(inWin, r => r.usd), popUsd = sum(inWin.filter(r => pop.has(r.w)), r => r.usd);
  return {
    activeStart: volume.activeStart, activeEnd: volume.activeEnd,
    population: N, sampled: n, linked: k,
    sharePct: n ? k / n * 100 : null,
    estimate: n ? Math.round(N * k / n) : null,
    ciLow: Math.round(N * lo), ciHigh: Math.round(N * hi),
    smallWalletVolumePct: totalUsd ? popUsd / totalUsd * 100 : null,
    windowVolumeUsd: totalUsd,
    linkedWallets: linked,
  };
}

const fmtN = x => Number(x).toLocaleString('en-US', { maximumFractionDigits: 2 });
const fmtSol = x => `${fmtN(round(x, x >= 100 ? 1 : 2))} SOL`;
const fmtPct = x => `${round(x, x >= 10 ? 1 : 2)}%`;
const fmtUsd = x => (x >= 1e6 ? `$${round(x / 1e6, 2)}M` : x >= 1e3 ? `$${round(x / 1e3, 1)}k` : `$${round(x, 0)}`);
const hhmmss = t => iso(t).slice(11, 19) + ' UTC';
const dur = s => (s < 120 ? `${Math.round(s)} s` : s < 7200 ? `${Math.round(s / 60)} min` : `${round(s / 3600, 1)} h`);

// Findings: each has a level, a sentence, the numbers it uses, and evidence links.
export function writeFindings(c) {
  const { token, market, groups, dev, volume, dataQuality, solUsdNow } = c;
  const F = [];
  const add = (level, id, title, text, numbers, evidence = []) => F.push({ level, id, title, text, numbers, evidence });
  const main = groups[0] && groups[0].level !== 'weak' ? groups[0] : null;

  if (dev?.funding?.main) {
    const m = dev.funding.main;
    const viaRelay = m.relays.length ? ` through ${m.relays.length} pass-through relay wallet${m.relays.length > 1 ? 's' : ''}` : '';
    add(m.relays.length ? 'proven' : 'info', 'dev_funding', 'Who paid the dev wallet',
      `The dev wallet ${dev.addr} received ${fmtSol(m.sol)} from ${m.source}${viaRelay}, ${dur(Math.max(0, market.launchT - m.time))} before the token was created.`,
      { sol: round(m.sol, 4), relays: m.relays.length, secondsBeforeLaunch: market.launchT - m.time },
      [{ label: 'funding transfer', sig: m.sig }, ...m.relays.map(r => ({ label: 'relay received', sig: r.inSig })), { label: 'funding source', addr: m.source }]);
  }
  if (main) {
    const g = main;
    add(g.level, 'operator_group', `One funding source behind ${fmtN(g.members.length)} trading wallets`,
      `${fmtN(g.members.length)} of the traced wallets were funded by ${g.head}${g.relayFunded ? `, ${fmtN(g.relayFunded)} of them through pass-through relay wallets` : ''}. ${g.fundedBeforeLaunch} were funded before launch${g.burst >= 5 ? `, and ${g.burst} within a single minute` : ''}. Median time from funding to first buy: ${dur(g.medianLagToBuy)}.` +
      `${g.devIn ? ' The dev wallet is one of them.' : ''} Why this level: ${g.why.join('; ')}.`,
      { wallets: g.members.length, relayFunded: g.relayFunded, fundedBeforeLaunch: g.fundedBeforeLaunch, burst: g.burst, medianLagToBuySec: g.medianLagToBuy },
      [{ label: 'funding source', addr: g.head }, ...g.members.slice(0, 6).map(w => ({ label: 'funding of ' + w, sig: c.wallets[w]?.funding?.main?.sig })).filter(e => e.sig)]);
    if (g.trading.peakEarlyPct > 1) add('proven', 'launch_control', 'Supply held at launch',
      `Up to ${hhmmss(market.earlyEnd)} the wallets of this group held as much as ${fmtPct(g.trading.peakEarlyPct)} of the supply at once (net of their own sells, peak at ${hhmmss(g.trading.peakEarlyT)})` +
      (g.trading.heldAtMigrationPct != null ? ` and still held ${fmtPct(g.trading.heldAtMigrationPct)} when the token left the bonding curve.` : '.'),
      { peakEarlyPct: round(g.trading.peakEarlyPct, 2), heldAtMigrationPct: round(g.trading.heldAtMigrationPct, 2) }, []);
  }
  for (const [i, b] of market.bursts.entries()) {
    const gs = main ? main.trading.burstSells[i] : null;
    // the selling itself is a plain fact; it is evidence of coordination only when the group took part
    add(gs && gs.wallets >= 3 ? 'proven' : 'info', 'dump_' + i, b.end === b.start ? `${b.sellers.length} wallets sold in the same second` : `${b.sellers.length} wallets sold within ${b.end - b.start + 1} s`,
      `At ${hhmmss(b.start)} ${b.sellers.length} wallets sold ${fmtPct(b.tok / market.supply * 100)} of the supply for ${fmtSol(b.sol)} ${b.end === b.start ? 'in the same second' : `within ${b.end - b.start + 1} seconds`}` +
      (b.mcapBefore && b.mcapAfter ? `; market cap went from ${fmtUsd(b.mcapBefore)} to ${fmtUsd(b.mcapAfter)}.` : '.') +
      (gs && gs.wallets ? ` ${gs.wallets} of these sellers belong to the funding group above.` : ''),
      { sellers: b.sellers.length, seconds: b.end - b.start + 1, supplyPct: round(b.tok / market.supply * 100, 2), sol: round(b.sol, 1), mcapBefore: round(b.mcapBefore, 0), mcapAfter: round(b.mcapAfter, 0), groupSellers: gs?.wallets || 0 },
      b.sellers.slice(0, 5).map(s => ({ label: 'sell by ' + s.w, sig: s.sigs[0] })));
  }
  if (dataQuality.burstAnomalousTrades > 0) add('info', 'hidden_trades', 'Dump trades hidden by default',
    `CoinGecko marks ${dataQuality.burstAnomalousTrades} of the ${dataQuality.burstTrades} trades in the largest dump as anomalous and leaves them out unless include_anomalous=true is passed. Without them the dump shows ${fmtSol(dataQuality.burstSolWithout)} of selling instead of ${fmtSol(dataQuality.burstSolWith)}. This agent always includes them.`,
    { anomalous: dataQuality.burstAnomalousTrades, trades: dataQuality.burstTrades, solWithout: round(dataQuality.burstSolWithout, 1), solWith: round(dataQuality.burstSolWith, 1) }, []);
  if (dev?.feeClaims?.length) {
    const tot = sum(dev.feeClaims, x => x.sol), firstC = dev.feeClaims[0];
    const lastBurst = market.bursts[0];
    const after = lastBurst && firstC.time >= lastBurst.end ? ` ${dur(firstC.time - lastBurst.end)} after the dump` : '';
    add('proven', 'creator_fees', 'Creator fees claimed',
      `The dev wallet claimed ${fmtSol(tot)} of creator fees ${dev.feeClaims.length > 1 ? `in ${dev.feeClaims.length} claims; the first, ${fmtSol(firstC.sol)}, at` : 'at'} ${hhmmss(firstC.time)}${after}.`,
      { sol: round(tot, 2), claims: dev.feeClaims.length, firstSol: round(firstC.sol, 2) },
      dev.feeClaims.slice(0, 4).map(x => ({ label: 'fee claim', sig: x.sig })));
  }
  if (main && main.returned.length) {
    const r = main.returned;
    add(main.level, 'money_returned', 'Money sent back to the funder',
      `${r.length} wallets of the group sent ${fmtSol(sum(r, x => x.sol))} back to the group's own addresses after selling` +
      `${r.filter(x => x.relays.length).length ? `, ${r.filter(x => x.relays.length).length} of them through pass-through relay wallets` : ''}.`,
      { wallets: r.length, sol: round(sum(r, x => x.sol), 1), viaRelays: r.filter(x => x.relays.length).length },
      r.slice(0, 6).map(x => ({ label: `return from ${x.w}`, sig: x.sig })));
  }
  if (main) {
    const take = main.totalTakeSol;
    add(main.level, 'group_pnl', 'What the group made',
      `Trading result of the group: ${fmtSol(main.trading.solOut)} received from sells against ${fmtSol(main.trading.solIn)} spent on buys, net ${fmtSol(main.trading.netSol)}` +
      (main.feeSol ? `, plus ${fmtSol(main.feeSol)} of creator fees: ${fmtSol(take)} in total` : '') +
      (solUsdNow ? ` (about ${fmtUsd(take * solUsdNow)} at the current SOL price of ${fmtUsd(solUsdNow)}).` : '.') +
      ' Only SOL-paired trades are counted; fees and tips are not subtracted.',
      { solOut: round(main.trading.solOut, 1), solIn: round(main.trading.solIn, 1), netSol: round(main.trading.netSol, 1), feeSol: round(main.feeSol, 1), takeSol: round(take, 1), takeUsd: solUsdNow ? round(take * solUsdNow, 0) : null, solUsd: round(solUsdNow, 2) }, []);
  }
  if (volume && volume.sampled) {
    add(volume.linked ? 'likely' : 'info', 'fake_volume', 'Where the small-wallet volume came from',
      `${fmtN(volume.population)} small wallets (6 trades or fewer) first traded between ${hhmmss(volume.activeStart)} and ${hhmmss(volume.activeEnd)} and made ${fmtPct(volume.smallWalletVolumePct)} of that period's volume. In a random sample of ${volume.sampled}, ${volume.linked} were funded from a proven or likely group: about ${fmtN(volume.estimate)} wallets in total (95% range ${fmtN(volume.ciLow)} to ${fmtN(volume.ciHigh)}).`,
      { population: volume.population, sampled: volume.sampled, linked: volume.linked, estimate: volume.estimate, ciLow: volume.ciLow, ciHigh: volume.ciHigh, smallWalletVolumePct: round(volume.smallWalletVolumePct, 1) },
      volume.linkedWallets.slice(0, 4).map(x => ({ label: 'funding of sampled wallet ' + x.w, sig: x.sig })));
  }
  if (!main) add('info', 'no_group', 'No coordinated funding found',
    'None of the traced wallets share a funding source strongly enough to call them one operator. This is not proof that the token is safe: wallets funded from exchanges or older wallets cannot be linked this way.', {}, []);
  return F;
}

export function verdictFor(c) {
  const main = c.groups[0];
  const crashed = c.market.drawdownPct >= 80;
  if (main && main.level === 'proven' && (main.devIn || main.roleCount.dumper >= 3))
    return { level: 'proven', label: main.devIn ? 'Coordinated rug: the dev and the dumpers are one operator' : 'Coordinated dump by one operator', crashed };
  if (main && main.level === 'proven') return { level: 'proven', label: 'One operator controlled many wallets', crashed };
  if (main && main.level === 'likely') return { level: 'likely', label: 'Likely coordinated insiders', crashed };
  if (crashed && c.market.bursts.length) return { level: 'signal', label: 'Crash with a burst of selling; sellers not linked on chain', crashed };
  return { level: 'none', label: 'No coordinated group found in the wallets checked', crashed };
}
