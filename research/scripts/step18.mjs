import fs from 'fs';
const { tok, trades } = JSON.parse(fs.readFileSync('pup-all.json', 'utf8'));
const WS = 'So11111111111111111111111111111111111111112', SW = '44KhGibwvGSpihoE843PLcLzB6sxCs48pZqb5wXpH1fW';
const ex = new Set([...JSON.parse(fs.readFileSync('dumpers.json', 'utf8')).map(d => d.w), ...JSON.parse(fs.readFileSync('migration-holders.json', 'utf8')).holders.map(h => h.o), 'Himcqf2Y1CBLbuMWRJNf9XCC2jPht1YrX9Jw5uvyXh2N']);
const W = {};
for (const t of trades) { if (t.pool_address !== SW || t.block_timestamp < '2026-12-02T17:02' || t.block_timestamp > '2026-12-02T17:50') continue; const w = W[t.tx_from_address] ??= { n: 0, usd: 0 }; w.n++; w.usd += +t.volume_in_usd; }
const all = Object.entries(W).filter(([k]) => !ex.has(k));
const small = all.filter(([, w]) => w.n <= 6), totVol = all.reduce((a, [, w]) => a + w.usd, 0), smallVol = small.reduce((a, [, w]) => a + w.usd, 0);
const p = 56 / 80, se = Math.sqrt(p * (1 - p) / 80);
console.log('window 17:02-17:50, other signers', all.length, 'volume $' + Math.round(totVol), '| small signers', small.length, 'their volume $' + Math.round(smallVol), (smallVol / totVol * 100).toFixed(1) + '%');
console.log('estimated operator wallets among small signers:', Math.round(small.length * p), '(95% range', Math.round(small.length * (p - 1.96 * se)), 'to', Math.round(small.length * (p + 1.96 * se)) + ')');
// sample P&L of linked wallets (SOL legs, all time)
const linked = new Set(JSON.parse(fs.readFileSync('vol-linked.json', 'utf8')));
let b = 0, s = 0, n = 0;
for (const t of trades) { if (!linked.has(t.tx_from_address)) continue; if (t.to_token_address === tok && t.from_token_address === WS) { b += +t.from_token_amount; n++; } else if (t.from_token_address === tok && t.to_token_address === WS) { s += +t.to_token_amount; n++; } }
console.log('linked sample wallets', linked.size, 'trades', n, 'SOL in', b.toFixed(2), 'out', s.toFixed(2), 'net', (s - b).toFixed(2), 'SOL, per wallet', ((s - b) / linked.size).toFixed(3));
// all traders overall: net by group to find who lost
const groupOf = w => ex.has(w) ? 'operator (dev, curve, dumpers)' : linked.has(w) ? 'sampled operator volume wallets' : 'everyone else';
const G = {};
for (const t of trades) { const g = G[groupOf(t.tx_from_address)] ??= { b: 0, s: 0 }; if (t.to_token_address === tok && t.from_token_address === WS) g.b += +t.from_token_amount; else if (t.from_token_address === tok && t.to_token_address === WS) g.s += +t.to_token_amount; }
for (const [k, v] of Object.entries(G)) console.log(k.padEnd(34), 'SOL in', v.b.toFixed(1), 'out', v.s.toFixed(1), 'net', (v.s - v.b).toFixed(1));
