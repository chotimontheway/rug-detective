// Step 11: the 17:50 dump. Per-second pool outflow, CoinGecko coverage, the same-second sellers and how they got their tokens.
import fs from 'fs';
const [, , dataFile] = process.argv;
const { tok, trades } = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
const rows = JSON.parse(fs.readFileSync('pool-window.json', 'utf8'));
const SUP = 1e9, pct = x => (x / SUP * 100).toFixed(2) + '%';
const bySec = {};
for (const r of rows) {
  const s = bySec[r.time] ??= { n: 0, sells: 0, solOut: 0, solOutNotCG: 0, sellsNotCG: 0, tokIn: 0 };
  s.n++;
  if (r.dSol < 0) { s.sells++; s.solOut += -r.dSol; s.tokIn += r.dTok; if (!r.inCG) { s.solOutNotCG += -r.dSol; s.sellsNotCG++; } }
}
console.log('second | txs | sells | SOL out of pool | of which not in CoinGecko | sells not in CG | tokens sold');
for (const [k, v] of Object.entries(bySec).sort()) if (v.solOut > 5) console.log(k, v.n, v.sells, v.solOut.toFixed(1), v.solOutNotCG.toFixed(1), v.sellsNotCG, pct(v.tokIn));
const tot = rows.filter(r => r.dSol < 0).reduce((a, r) => a + -r.dSol, 0), totNot = rows.filter(r => r.dSol < 0 && !r.inCG).reduce((a, r) => a + -r.dSol, 0);
console.log('window SOL out', tot.toFixed(1), 'not in CoinGecko', totNot.toFixed(1), (totNot / tot * 100).toFixed(1) + '%');
// the key second
const KEY = process.argv[3] || '17:50:09';
const dumpers = rows.filter(r => r.time === KEY && r.dSol < -1).sort((a, b) => a.dSol - b.dSol);
console.log(`\nsellers at ${KEY} taking more than 1 SOL:`, dumpers.length, 'SOL', dumpers.reduce((a, r) => a - r.dSol, 0).toFixed(1), 'tokens', pct(dumpers.reduce((a, r) => a + r.dTok, 0)));
// order inside the slot
const slots = [...new Set(dumpers.map(r => r.slot))];
console.log('slots used:', slots.join(','));
// how did each dumper get tokens? CoinGecko buys by the same signer
const out = [];
for (const r of dumpers) {
  const w = r.signer;
  const buys = trades.filter(t => t.tx_from_address === w && t.to_token_address === tok);
  const bTok = buys.reduce((a, t) => a + +t.to_token_amount, 0), bUsd = buys.reduce((a, t) => a + +t.volume_in_usd, 0);
  const first = buys.map(t => t.block_timestamp).sort()[0];
  out.push({ w, sol: -r.dSol, sold: r.dTok, inCG: r.inCG, cgBuys: buys.length, bTok, bUsd, firstBuy: first, sig: r.sig });
  console.log(w, 'got', (-r.dSol).toFixed(2), 'SOL for', pct(r.dTok), r.inCG ? 'inCG' : 'NOT in CG', '| CG buys', buys.length, pct(bTok), '$' + Math.round(bUsd), 'first buy', first?.slice(11, 19) || 'none');
}
fs.writeFileSync('dumpers.json', JSON.stringify(out));
