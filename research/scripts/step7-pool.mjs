// Step 7: what happened to the PumpSwap pool at 17:50. Decode every tx on the pool in a window, show reserve moves.
import fs from 'fs';
import { rpc, getTxs, decode, cg } from './lib.mjs';
const [, , dataFile, from, to] = process.argv;
const { tok, trades } = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
const SWAP = '44KhGibwvGSpihoE843PLcLzB6sxCs48pZqb5wXpH1fW', WSOL = 'So11111111111111111111111111111111111111112', SUP = 1e9;
const fromTs = Math.floor(Date.parse(from) / 1000), toTs = Math.floor(Date.parse(to) / 1000);
// page back from newest until before window
let before, sigs = [], pages = 0;
while (pages < 80) {
  const p = await rpc('getSignaturesForAddress', [SWAP, { limit: 1000, before }]); pages++;
  if (!p?.length) break;
  for (const s of p) if (s.blockTime >= fromTs && s.blockTime <= toTs && !s.err) sigs.push(s.signature);
  before = p.at(-1).signature;
  if (p.at(-1).blockTime < fromTs) break;
}
console.log('pages', pages, 'successful sigs in window', sigs.length);
const m = await getTxs(sigs, 8, 'pool');
const cgTx = new Set(trades.map(t => t.tx_hash));
const rows = [];
for (const s of sigs) {
  const t = m.get(s); if (!t) continue;
  const d = decode(t, tok);
  // pool vault balances: token accounts owned by the pool
  const vault = (arr, mint) => (arr || []).filter(b => b.owner === SWAP && b.mint === mint).reduce((a, b) => a + (+b.uiTokenAmount.uiAmount || 0), 0);
  const dTok = vault(t.meta.postTokenBalances, tok) - vault(t.meta.preTokenBalances, tok);
  const dSol = vault(t.meta.postTokenBalances, WSOL) - vault(t.meta.preTokenBalances, WSOL);
  const logs = (t.meta.logMessages || []).filter(l => /Instruction: /.test(l)).map(l => l.replace('Program log: Instruction: ', '')).slice(0, 6);
  rows.push({ sig: s, time: new Date(t.blockTime * 1000).toISOString().slice(11, 19), slot: t.slot, signer: d.signers[0], dTok, dSol, inCG: cgTx.has(s), logs, owners: d.tokDelta });
}
rows.sort((a, b) => a.slot - b.slot);
const notTrades = rows.filter(r => !r.inCG && (Math.abs(r.dSol) > 0.01 || Math.abs(r.dTok) > 1e5));
console.log('txs moving pool reserves that are not CoinGecko trades:', notTrades.length);
for (const r of notTrades.slice(0, 15)) console.log(r.time, r.sig, 'signer', r.signer, 'pool SOL', r.dSol.toFixed(2), 'pool tokens', (r.dTok / SUP * 100).toFixed(2) + '%', 'ix', r.logs.join(','));
const big = [...rows].sort((a, b) => a.dSol - b.dSol).slice(0, 8);
console.log('biggest SOL outflows from the pool in window:');
for (const r of big) console.log(r.time, r.sig, 'signer', r.signer, 'pool SOL', r.dSol.toFixed(2), 'pool tokens', (r.dTok / SUP * 100).toFixed(2) + '%', 'inCG', r.inCG, 'ix', r.logs.join(','), 'token owners', JSON.stringify(Object.fromEntries(Object.entries(r.owners).map(([k, v]) => [k, (v / SUP * 100).toFixed(2) + '%']))));
fs.writeFileSync('pool-window.json', JSON.stringify(rows));
const th = await cg(`/onchain/networks/solana/tokens/${tok}/top_holders?holders=10`);
console.log('current top holders (CoinGecko):', JSON.stringify((th.data?.attributes?.holders || []).map(h => [h.address, h.label, h.percentage + '%'])));
