// Step 14: with anomalous trades included, size the dump cluster: buy window, sell second, cost and proceeds.
import fs from 'fs';
const { tok, trades } = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const SUP = 1e9, pct = x => (x / SUP * 100).toFixed(2) + '%';
const T = trades.map(t => ({ ts: t.block_timestamp, slot: t.block_number, w: t.tx_from_address, buy: t.to_token_address === tok, tok: t.to_token_address === tok ? +t.to_token_amount : +t.from_token_amount, usd: +t.volume_in_usd, sol: t.to_token_address === tok ? +t.from_token_amount : +t.to_token_amount, anom: t.is_anomalous, pool: t.pool_address }));
console.log('trades', T.length, 'anomalous', T.filter(t => t.anom).length, 'anomalous USD $' + Math.round(T.filter(t => t.anom).reduce((a, t) => a + t.usd, 0)), 'first/last anomalous', T.filter(t => t.anom).map(t => t.ts).sort()[0], T.filter(t => t.anom).map(t => t.ts).sort().at(-1));
const W = {};
for (const t of T) { const w = W[t.w] ??= { buys: [], sells: [] }; (t.buy ? w.buys : w.sells).push(t); }
// cluster rule: every sell inside 17:50:09-17:50:14, every buy between 17:03 and 17:15, at least 2 buys
const inDump = ts => ts >= '2026-12-02T17:50:09' && ts <= '2026-12-02T17:50:14';
const cl = Object.entries(W).filter(([, w]) => w.sells.length && w.sells.every(s => inDump(s.ts)) && w.buys.length >= 2 && w.buys.every(b => b.ts >= '2026-12-02T17:03' && b.ts < '2026-12-02T17:15'));
const sum = (arr, f) => arr.reduce((a, x) => a + f(x), 0);
const cost = sum(cl, ([, w]) => sum(w.buys, b => b.usd)), costSol = sum(cl, ([, w]) => sum(w.buys, b => b.sol));
const procSol = sum(cl, ([, w]) => sum(w.sells, s => s.sol)), procUsd = sum(cl, ([, w]) => sum(w.sells, s => s.usd));
console.log('cluster wallets (buys 17:03-17:15, all sells 17:50:09-17:50:14):', cl.length);
console.log('  bought', pct(sum(cl, ([, w]) => sum(w.buys, b => b.tok))), 'cost', costSol.toFixed(1), 'SOL $' + Math.round(cost), '| sold', pct(sum(cl, ([, w]) => sum(w.sells, s => s.tok))), 'for', procSol.toFixed(1), 'SOL $' + Math.round(procUsd), '| profit', (procSol - costSol).toFixed(1), 'SOL');
const sellSecs = {}; for (const [, w] of cl) for (const s of w.sells) sellSecs[s.ts.slice(11, 19)] = (sellSecs[s.ts.slice(11, 19)] || 0) + 1;
console.log('  sells by second:', JSON.stringify(sellSecs));
const buyMin = {}; for (const [, w] of cl) for (const b of w.buys) { const m = b.ts.slice(11, 16); buyMin[m] = (buyMin[m] || 0) + 1; }
console.log('  buys by minute:', JSON.stringify(buyMin));
const per = cl.map(([, w]) => sum(w.buys, b => b.usd)).sort((a, b) => a - b);
console.log('  cost per wallet USD min/median/max', Math.round(per[0]), Math.round(per[per.length >> 1]), Math.round(per.at(-1)));
const nb = {}; for (const [, w] of cl) nb[w.buys.length] = (nb[w.buys.length] || 0) + 1; console.log('  buys per wallet:', JSON.stringify(nb));
// buy-size fingerprint: SOL per buy
const sizes = {}; for (const [, w] of cl) for (const b of w.buys) { const k = b.sol.toFixed(2); sizes[k] = (sizes[k] || 0) + 1; }
console.log('  most common SOL per buy:', JSON.stringify(Object.entries(sizes).sort((a, b) => b[1] - a[1]).slice(0, 8)));
// all sellers in dump window and whether they are in cluster
const dumpSells = T.filter(t => !t.buy && inDump(t.ts));
const clSet = new Set(cl.map(([k]) => k));
console.log('all sells 17:50:09-17:50:14:', dumpSells.length, 'SOL', sum(dumpSells, s => s.sol).toFixed(1), '| by cluster', dumpSells.filter(s => clSet.has(s.w)).length, 'SOL', sum(dumpSells.filter(s => clSet.has(s.w)), s => s.sol).toFixed(1));
fs.writeFileSync('cluster-dump.json', JSON.stringify(cl.map(([k]) => k)));
