// Step 1: decode every successful tx on the bonding curve, real owners instead of signers.
import fs from 'fs';
import { getTxs, decode, rpcCalls } from './lib.mjs';
const [, , dataFile, sigFile, outFile] = process.argv;
const { tok, trades } = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
const CURVE = '6jHejXneh8ND5qbfJUQZXypMdVosKmoF2VsVgk1CQ15c';
const sigs = JSON.parse(fs.readFileSync(sigFile, 'utf8')).filter(s => !s.err).map(s => s.signature);
const m = await getTxs(sigs, 8, 'curve');
const cgTx = new Set(trades.filter(t => t.pool_address === CURVE).map(t => t.tx_hash));
const rows = [];
for (const s of sigs) { const d = decode(m.get(s), tok); if (d) rows.push({ ...d, inCG: cgTx.has(s) }); }
rows.sort((a, b) => a.slot - b.slot);
console.log('decoded', rows.length, 'missing', sigs.length - rows.length, 'rpc calls', rpcCalls);
// which txs are not in CoinGecko and what they do
const notCG = rows.filter(r => !r.inCG);
const kinds = {};
for (const r of notCG) {
  const owners = Object.keys(r.tokDelta).filter(o => o !== CURVE);
  const k = owners.length === 0 ? 'no token move for a wallet' : (Object.keys(r.tokDelta).includes(CURVE) ? 'swap with curve' : 'token move not via curve');
  (kinds[k] ??= []).push(r);
}
for (const [k, v] of Object.entries(kinds)) console.log('not in CG:', k, v.length, 'examples', v.slice(0, 3).map(r => r.sig).join(' '));
// first and last slots, migration
console.log('first slot', rows[0].slot, new Date(rows[0].time * 1000).toISOString(), 'last', rows.at(-1).slot, new Date(rows.at(-1).time * 1000).toISOString());
fs.writeFileSync(outFile, JSON.stringify(rows));
