// Step 8: how much of the volume is churn (wallets buying and selling the same amount many times).
import fs from 'fs';
const [, , dataFile] = process.argv;
const { tok, trades } = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
const W = {};
for (const t of trades) {
  const buy = t.to_token_address === tok;
  const amt = buy ? +t.to_token_amount : +t.from_token_amount;
  const w = W[t.tx_from_address] ??= { n: 0, b: 0, s: 0, usd: 0, bu: 0, su: 0, secs: new Set() };
  w.n++; w.usd += +t.volume_in_usd; w.secs.add(t.block_timestamp);
  if (buy) { w.b += amt; w.bu += +t.volume_in_usd; } else { w.s += amt; w.su += +t.volume_in_usd; }
}
const tot = Object.values(W).reduce((a, w) => a + w.usd, 0);
const churn = Object.entries(W).filter(([, w]) => w.n >= 20 && w.b > 0 && Math.abs(w.b - w.s) / Math.max(w.b, w.s) < 0.1);
const churnUsd = churn.reduce((a, [, w]) => a + w.usd, 0);
console.log('total volume $' + Math.round(tot), 'signers', Object.keys(W).length);
console.log('churn signers (20+ trades, bought about what they sold):', churn.length, 'their volume $' + Math.round(churnUsd), (churnUsd / tot * 100).toFixed(1) + '%', 'their net $' + Math.round(churn.reduce((a, [, w]) => a + w.su - w.bu, 0)));
const one = Object.values(W).filter(w => w.n <= 2);
console.log('signers with 1 or 2 trades:', one.length, 'volume share', (one.reduce((a, w) => a + w.usd, 0) / tot * 100).toFixed(1) + '%');
const top = Object.entries(W).sort((a, b) => b[1].usd - a[1].usd).slice(0, 8);
for (const [k, w] of top) console.log(k, 'trades', w.n, 'vol $' + Math.round(w.usd), 'net $' + Math.round(w.su - w.bu), 'buy/sell tokens ratio', (w.b / (w.s || 1)).toFixed(2));
