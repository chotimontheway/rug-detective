import fs from 'fs';
const { tok, trades } = JSON.parse(fs.readFileSync('pup-all.json', 'utf8'));
const dumpers = JSON.parse(fs.readFileSync('dumpers.json', 'utf8'));
const D = new Set(dumpers.map(d => d.w));
const SUP = 1e9, pct = x => (x / SUP * 100).toFixed(2) + '%';
const WS='So11111111111111111111111111111111111111112';const all = trades.filter(t => t.from_token_address === WS || t.to_token_address === WS).map(t => ({ ts: t.block_timestamp, w: t.tx_from_address, buy: t.to_token_address === tok, tok: t.to_token_address === tok ? +t.to_token_amount : +t.from_token_amount, sol: t.to_token_address === tok ? +t.from_token_amount : +t.to_token_amount, usd: +t.volume_in_usd, d: D.has(t.tx_from_address) }));
const mine = all.filter(t => t.d);
const bS = mine.filter(t => t.buy).reduce((a, t) => a + t.sol, 0), sS = mine.filter(t => !t.buy).reduce((a, t) => a + t.sol, 0);
const bT = mine.filter(t => t.buy).reduce((a, t) => a + t.tok, 0), sT = mine.filter(t => !t.buy).reduce((a, t) => a + t.tok, 0);
console.log('59 dumpers, all trades:', mine.length, '| bought', pct(bT), bS.toFixed(1), 'SOL | sold', pct(sT), sS.toFixed(1), 'SOL | net', (sS - bS).toFixed(1), 'SOL ($' + Math.round((sS - bS) * 70.65) + ')');
// phases
const ph = [['16:59', '17:03', 'launch'], ['17:03', '17:23', 'accumulate'], ['17:23', '17:36', 'quiet'], ['17:36', '17:39', 'peak'], ['17:39', '17:50:09', 'before dump'], ['17:50:09', '17:51', 'dump'], ['17:51', '23:59', 'after']];
for (const [a, b, n] of ph) {
  const w = x => x.ts.slice(11, 19) >= a && x.ts.slice(11, 19) < b;
  const m = mine.filter(w), o = all.filter(w);
  const mb = m.filter(t => t.buy).reduce((s, t) => s + t.sol, 0), ms = m.filter(t => !t.buy).reduce((s, t) => s + t.sol, 0);
  const ob = o.filter(t => t.buy).reduce((s, t) => s + t.sol, 0), os = o.filter(t => !t.buy).reduce((s, t) => s + t.sol, 0);
  console.log(n.padEnd(12), 'dumpers buy', mb.toFixed(1), 'sell', ms.toFixed(1), 'SOL | everyone buy', ob.toFixed(1), 'sell', os.toFixed(1), '| dumpers share of buys', (mb / (ob || 1) * 100).toFixed(1) + '%', 'of sells', (ms / (os || 1) * 100).toFixed(1) + '%');
}
// who held what right before the dump: cumulative tokens of dumpers vs supply outside pool
let held = 0; for (const t of mine) if (t.ts < '2026-12-02T17:50:09') held += t.buy ? t.tok : -t.tok;
console.log('dumpers holding right before 17:50:09:', pct(held));
