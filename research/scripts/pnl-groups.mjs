import fs from 'fs';
const { tok, trades } = JSON.parse(fs.readFileSync('pup-all.json', 'utf8'));
const WS = 'So11111111111111111111111111111111111111112';
const T = trades.filter(t => t.from_token_address === WS || t.to_token_address === WS);
const groups = {
  'dev': ['Himcqf2Y1CBLbuMWRJNf9XCC2jPht1YrX9Jw5uvyXh2N'],
  'hub-funded launch and curve wallets (excl dev)': JSON.parse(fs.readFileSync('hubfunded.json', 'utf8')).map(r => r.w).filter(w => w !== 'Himcqf2Y1CBLbuMWRJNf9XCC2jPht1YrX9Jw5uvyXh2N'),
  '58 dumpers': JSON.parse(fs.readFileSync('dumpers58.json', 'utf8')).map(d => d.w),
};
if (fs.existsSync(process.argv[2] || '')) groups['volume wallets linked to hub'] = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const seen = new Set();
for (const [name, ws] of Object.entries(groups)) {
  const S = new Set(ws.filter(w => !seen.has(w))); S.forEach(w => seen.add(w));
  let b = 0, s = 0, n = 0, bt = 0, st = 0;
  for (const t of T) if (S.has(t.tx_from_address)) { n++; if (t.to_token_address === tok) { b += +t.from_token_amount; bt += +t.to_token_amount; } else { s += +t.to_token_amount; st += +t.from_token_amount; } }
  console.log(name.padEnd(48), 'wallets', S.size, 'trades', n, 'SOL in', b.toFixed(1), 'SOL out', s.toFixed(1), 'net', (s - b).toFixed(1), 'SOL', '| tokens bought', (bt / 1e7).toFixed(1) + '%');
}
