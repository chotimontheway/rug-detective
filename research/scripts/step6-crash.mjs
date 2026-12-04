// Step 6: price path on the PumpSwap pool (CoinGecko minute OHLCV) and who sold in each falling phase.
import fs from 'fs';
import { cg } from './lib.mjs';
const [, , dataFile] = process.argv;
const { tok, trades } = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
const SWAP = '44KhGibwvGSpihoE843PLcLzB6sxCs48pZqb5wXpH1fW', SUP = 1e9, pct = x => (x / SUP * 100).toFixed(2) + '%';
const r = await cg(`/onchain/networks/solana/pools/${SWAP}/ohlcv/minute?aggregate=1&limit=1000&currency=usd&token=base&before_timestamp=${Math.floor(Date.parse('2026-12-02T19:00:00Z') / 1000)}`);
const c = (r.data?.attributes?.ohlcv_list || []).map(x => ({ t: new Date(x[0] * 1000).toISOString().slice(11, 16), o: x[1], h: x[2], l: x[3], cl: x[4], v: x[5] })).reverse();
const mc = p => Math.round(p * SUP / 1000) + 'k';
console.log('minutes', c.length, 'first', c[0]?.t, 'last', c.at(-1)?.t);
const peak = c.reduce((a, b) => b.h > a.h ? b : a);
console.log('peak minute', peak.t, 'high mcap $' + mc(peak.h));
for (const x of c) if (x.t >= '17:30' && x.t <= '18:05') console.log(x.t, 'mcap open', mc(x.o), 'low', mc(x.l), 'close', mc(x.cl), 'vol $' + Math.round(x.v));
// sells on the swap pool between peak and 18:00, grouped by signer
const T = trades.filter(t => t.pool_address === SWAP && t.from_token_address === tok && t.block_timestamp >= '2026-12-02T17:38' && t.block_timestamp < '2026-12-02T18:00');
const by = {};
for (const t of T) { const w = by[t.tx_from_address] ??= { tok: 0, usd: 0, n: 0, first: t.block_timestamp }; w.tok += +t.from_token_amount; w.usd += +t.volume_in_usd; w.n++; if (t.block_timestamp < w.first) w.first = t.block_timestamp; }
const arr = Object.entries(by).sort((a, b) => b[1].usd - a[1].usd);
const tot = arr.reduce((a, [, v]) => a + v.usd, 0);
console.log('sells 17:38 to 18:00:', T.length, 'sellers', arr.length, 'USD $' + Math.round(tot), 'top 10 sellers share', (arr.slice(0, 10).reduce((a, [, v]) => a + v.usd, 0) / tot * 100).toFixed(1) + '%');
for (const [w, v] of arr.slice(0, 10)) console.log(w, '$' + Math.round(v.usd), pct(v.tok), 'sells', v.n, 'first', v.first.slice(11, 19));
const buys = trades.filter(t => t.pool_address === SWAP && t.to_token_address === tok && t.block_timestamp >= '2026-12-02T17:38' && t.block_timestamp < '2026-12-02T18:00');
console.log('buys same window:', buys.length, 'USD $' + Math.round(buys.reduce((a, t) => a + +t.volume_in_usd, 0)));
