import fs from 'fs';
const { tok, trades } = JSON.parse(fs.readFileSync('pup-all.json', 'utf8'));
const dumpers = JSON.parse(fs.readFileSync('dumpers.json', 'utf8'));
const D = new Set(dumpers.map(d => d.w));
const SUP = 1e9, pct = x => (x / SUP * 100).toFixed(2) + '%';
const T = trades.filter(t => D.has(t.tx_from_address)).map(t => ({ ts: t.block_timestamp, w: t.tx_from_address, buy: t.to_token_address === tok, tok: t.to_token_address === tok ? +t.to_token_amount : +t.from_token_amount, sol: t.to_token_address === tok ? +t.from_token_amount : +t.to_token_amount, usd: +t.volume_in_usd, anom: t.is_anomalous, tx: t.tx_hash }));
const rpcSell = new Set(dumpers.map(d => d.sig));
const cgHas = T.filter(t => rpcSell.has(t.tx));
console.log('59 dumper sells found in CoinGecko with include_anomalous:', cgHas.length, 'flagged anomalous', cgHas.filter(t => t.anom).length);
const buys = T.filter(t => t.buy), sells = T.filter(t => !t.buy);
const cost = buys.reduce((a, t) => a + t.sol, 0), costUsd = buys.reduce((a, t) => a + t.usd, 0);
const proc = dumpers.reduce((a, d) => a + d.sol, 0);
console.log('buys', buys.length, 'tokens', pct(buys.reduce((a, t) => a + t.tok, 0)), 'cost', cost.toFixed(1), 'SOL $' + Math.round(costUsd), '| proceeds from on-chain dump sells', proc.toFixed(1), 'SOL | other sells by them', sells.filter(t => !rpcSell.has(t.tx)).length);
const bm = {}; for (const b of buys) { const m = b.ts.slice(11, 16); bm[m] = (bm[m] || 0) + 1; }
console.log('buys by minute', JSON.stringify(Object.fromEntries(Object.entries(bm).sort())));
const first = {}; for (const b of buys) if (!first[b.w] || b.ts < first[b.w]) first[b.w] = b.ts;
const f = Object.values(first).sort(); console.log('first buy range', f[0], f.at(-1));
const sz = {}; for (const b of buys) { const k = b.sol.toFixed(1); sz[k] = (sz[k] || 0) + 1; } console.log('SOL per buy histogram', JSON.stringify(Object.entries(sz).sort((a, b) => +a[0] - +b[0])));
// same-second buys among dumpers
const bs = {}; for (const b of buys) (bs[b.ts] ??= new Set()).add(b.w);
console.log('seconds with 2+ dumpers buying:', Object.values(bs).filter(s => s.size >= 2).length, 'of', Object.keys(bs).length, 'buy seconds');
const solPx = trades.find(t => t.block_timestamp >= '2026-12-02T17:50:09' && t.to_token_address === 'So11111111111111111111111111111111111111112');
console.log('SOL price at dump', solPx && (+solPx.price_to_in_usd).toFixed(2));
fs.writeFileSync('dumper-first.json', JSON.stringify(dumpers.map(d => ({ w: d.w, t: Math.floor(Date.parse(first[d.w]) / 1000) }))));
