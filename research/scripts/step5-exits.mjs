// Step 5: how the migration-time holders exited. CoinGecko trades by signer, checked against on-chain balances.
import fs from 'fs';
import { rpc } from './lib.mjs';
const [, , dataFile] = process.argv;
const { tok, trades } = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
const { holders } = JSON.parse(fs.readFileSync('migration-holders.json', 'utf8'));
const SUP = 1e9, pct = x => (x / SUP * 100).toFixed(2) + '%';
const T = trades.map(t => ({ ts: t.block_timestamp, w: t.tx_from_address, buy: t.to_token_address === tok, tok: t.to_token_address === tok ? +t.to_token_amount : t.from_token_address === tok ? +t.from_token_amount : 0, usd: +t.volume_in_usd, pool: t.pool_address, tx: t.tx_hash }));
const PEAK = '2026-12-02T17:38';
let rows = [];
for (const h of holders) {
  const mine = T.filter(t => t.w === h.o);
  const buys = mine.filter(t => t.buy), sells = mine.filter(t => !t.buy);
  const bTok = buys.reduce((a, t) => a + t.tok, 0), sTok = sells.reduce((a, t) => a + t.tok, 0);
  const bUsd = buys.reduce((a, t) => a + t.usd, 0), sUsd = sells.reduce((a, t) => a + t.usd, 0);
  const firstSell = sells.map(t => t.ts).sort()[0], lastSell = sells.map(t => t.ts).sort().at(-1);
  rows.push({ o: h.o, atMig: h.v, bTok, sTok, bUsd, sUsd, net: sUsd - bUsd, firstSell, lastSell, nSell: sells.length });
}
// on-chain current balance for each holder
for (const r of rows) {
  const res = await rpc('getTokenAccountsByOwner', [r.o, { mint: tok }, { encoding: 'jsonParsed' }]);
  r.now = (res?.value || []).reduce((a, x) => a + (+x.account.data.parsed.info.tokenAmount.uiAmount || 0), 0);
  r.unexplained = r.bTok - r.sTok - r.now; // >0: tokens left by transfer (or sold by another signer)
}
const sum = f => rows.reduce((a, r) => a + f(r), 0);
console.log('holders', rows.length, 'held at migration', pct(sum(r => r.atMig)), 'net USD of all their trades $' + Math.round(sum(r => r.net)));
console.log('sold before peak 17:38 (first sell):', rows.filter(r => r.firstSell && r.firstSell < PEAK).length, '| first sell after peak:', rows.filter(r => r.firstSell && r.firstSell >= PEAK).length, '| never sold by own signature:', rows.filter(r => !r.nSell).length);
console.log('still holding now (>0.01%):', rows.filter(r => r.now > SUP * 1e-4).length, 'together', pct(sum(r => r.now)));
const moved = rows.filter(r => r.unexplained > SUP * 0.001);
console.log('holders whose tokens left without their own sell (>0.1%):', moved.length, 'together', pct(moved.reduce((a, r) => a + r.unexplained, 0)));
// timing histogram of first sells, by 2-minute bucket
const hist = {};
for (const r of rows) if (r.firstSell) { const m = r.firstSell.slice(11, 15) + '0'; hist[m] = (hist[m] || 0) + 1; }
console.log('first sell by 10-min bucket:', JSON.stringify(hist));
// same-second exits
const bySec = {};
for (const r of rows) if (r.firstSell) (bySec[r.firstSell] ??= []).push(r.o);
console.log('seconds where 3+ holders made their first sell:', Object.entries(bySec).filter(([, v]) => v.length >= 3).map(([k, v]) => k.slice(11, 19) + ':' + v.length).join(' '));
rows.sort((a, b) => b.net - a.net);
console.log('top 12 by net USD:');
for (const r of rows.slice(0, 12)) console.log(r.o, 'atMig', pct(r.atMig), 'net $' + Math.round(r.net), 'sells', r.nSell, r.firstSell?.slice(11, 19), '->', r.lastSell?.slice(11, 19), 'now', pct(r.now), 'unexplained', pct(r.unexplained));
fs.writeFileSync('exits.json', JSON.stringify(rows));
