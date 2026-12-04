import fs from 'fs';
const { inf, trades } = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const SUP = 1e9;
const T = trades.map(t => {
  const buy = t.kind === 'buy';
  return { slot: t.block_number, ts: t.block_timestamp, w: t.tx_from_address, buy,
    tok: +(buy ? t.to_token_amount : t.from_token_amount), usd: +t.volume_in_usd,
    px: +(buy ? t.price_to_in_usd : t.price_from_in_usd), dex: t.pool_dex, tx: t.tx_hash };
}).sort((a, b) => a.slot - b.slot);
const pct = x => (x / SUP * 100).toFixed(2) + '%';

const dev = T.filter(t => t.w === inf.developer_address);
console.log('dev trades:', dev.map(t => `${t.ts} ${t.buy ? 'B' : 'S'} ${pct(t.tok)} $${t.usd.toFixed(0)} ${t.dex}`).join(' | '));

const from = process.argv[3], to = process.argv[4];
const crash = T.filter(t => t.ts >= from && t.ts < to && !t.buy).sort((a, b) => b.usd - a.usd);
console.log(`sells ${from} to ${to}:`, crash.length);
for (const t of crash.slice(0, 10)) console.log(t.ts, t.w, pct(t.tok), '$' + t.usd.toFixed(0), 'px', t.px.toExponential(2), t.dex, t.tx.slice(0, 20));

const W = {};
for (const t of T) {
  if (!W[t.w]) W[t.w] = { b: 0, s: 0, su: 0, bu: 0 };
  const w = W[t.w];
  if (t.buy) { w.b += t.tok; w.bu += t.usd; } else { w.s += t.tok; w.su += t.usd; }
}
const fed = Object.entries(W).filter(([, v]) => v.s - v.b > SUP * 0.001).sort((a, b) => (b[1].s - b[1].b) - (a[1].s - a[1].b));
const extra = fed.reduce((a, [, v]) => a + v.s - v.b, 0);
console.log('wallets that sold over 0.1% more than they bought:', fed.length, 'extra supply sold', pct(extra), 'their sell usd', Math.round(fed.reduce((a, [, v]) => a + v.su, 0)));
for (const [k, v] of fed.slice(0, 10)) console.log(k, 'extra', pct(v.s - v.b), 'sold $' + Math.round(v.su), 'bought $' + Math.round(v.bu));

console.log('biggest sells overall:');
for (const t of T.filter(t => !t.buy).sort((a, b) => b.usd - a.usd).slice(0, 8)) console.log(t.ts, t.w, pct(t.tok), '$' + t.usd.toFixed(0), t.dex);
fs.writeFileSync(process.argv[5], JSON.stringify(fed.slice(0, 15).map(([k]) => k)));
