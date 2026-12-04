import fs from 'fs';
const { tok, inf, trades, pools } = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const SUP = 1e9, pct = x => (x / SUP * 100).toFixed(2) + '%';
// direction from the token's point of view, not the pool's
const T = trades.map(t => {
  const out = t.from_token_address === tok, inn = t.to_token_address === tok;
  return { slot: t.block_number, ts: t.block_timestamp, w: t.tx_from_address, pool: t.pool_address, dex: t.pool_dex,
    buy: inn, tok: inn ? +t.to_token_amount : out ? +t.from_token_amount : 0, usd: +t.volume_in_usd, tx: t.tx_hash };
}).sort((a, b) => a.slot - b.slot);
const byPool = {};
for (const t of T) { byPool[t.pool] ??= { n: 0, usd: 0, dex: t.dex }; byPool[t.pool].n++; byPool[t.pool].usd += t.usd; }
console.log('trades by pool:', JSON.stringify(Object.fromEntries(Object.entries(byPool).map(([k, v]) => [k.slice(0, 6) + ' ' + v.dex, v.n + ' / $' + Math.round(v.usd)]))));
const W = {};
for (const t of T) { const w = W[t.w] ??= { b: 0, s: 0, bu: 0, su: 0, first: t.ts }; if (t.buy) { w.b += t.tok; w.bu += t.usd; } else { w.s += t.tok; w.su += t.usd; } }
const fed = Object.entries(W).filter(([, v]) => v.s - v.b > SUP * 0.001);
console.log('signers that sold over 0.1% more than they bought (corrected):', fed.length, 'extra', pct(fed.reduce((a, [, v]) => a + v.s - v.b, 0)));
// the DScDQ cluster
const cluster = process.argv.slice(3);
for (const c of cluster) {
  const ts = T.filter(t => t.w === c);
  console.log(c.slice(0, 6), ts.map(t => `${t.ts.slice(11, 19)} ${t.buy ? 'B' : 'S'} ${pct(t.tok)} $${t.usd.toFixed(0)} ${t.dex}`).join(' | '));
}
// same-second buyers at 17:20:30
const same = T.filter(t => t.ts === '2026-12-02T17:20:30Z');
console.log('trades at 17:20:30:', same.length, same.map(t => `${t.w.slice(0, 6)} ${t.buy ? 'B' : 'S'} ${pct(t.tok)} $${t.usd.toFixed(0)} ${t.pool.slice(0, 6)}`).join(' | '));
// biggest net profit signers, corrected
const prof = Object.entries(W).map(([k, v]) => ({ k, net: v.su - v.bu, b: v.b, s: v.s, first: v.first })).sort((a, b) => b.net - a.net);
console.log('top profit signers (corrected):');
for (const p of prof.slice(0, 8)) console.log(p.k, '$' + Math.round(p.net), 'bought', pct(p.b), 'sold', pct(p.s), 'first', p.first);
