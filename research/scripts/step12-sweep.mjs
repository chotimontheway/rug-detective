// Step 12: after the dump, where did each dumper send its SOL and tokens? Then one more hop from the collectors.
import fs from 'fs';
import { rpc, getTxs, decode, rpcCalls } from './lib.mjs';
const [, , dumpFile, afterIso, outFile] = process.argv;
const AFTER = Math.floor(Date.parse(afterIso) / 1000);
const dumpers = JSON.parse(fs.readFileSync(dumpFile, 'utf8')).map(d => d.w);
async function outflows(w, after, maxPages = 3) {
  let before, sigs = [];
  for (let p = 0; p < maxPages; p++) {
    const page = await rpc('getSignaturesForAddress', [w, { limit: 1000, before }]);
    if (!page?.length) break;
    for (const s of page) if (!s.err && s.blockTime >= after) sigs.push(s.signature);
    before = page.at(-1).signature;
    if (page.at(-1).blockTime < after || page.length < 1000) break;
  }
  const m = await getTxs(sigs, 4);
  const res = [];
  for (const s of sigs) {
    const t = m.get(s); if (!t) continue;
    const d = decode(t, ''); if (d.err || !d.signers.includes(w) && d.feePayer !== w) continue;
    const touches = [...(t.meta.preTokenBalances || []), ...(t.meta.postTokenBalances || [])].filter(b => b.owner === w);
    const tokenMoved = touches.length && JSON.stringify((t.meta.preTokenBalances || []).filter(b => b.owner === w).map(b => b.uiTokenAmount.amount)) !== JSON.stringify((t.meta.postTokenBalances || []).filter(b => b.owner === w).map(b => b.uiTokenAmount.amount));
    const mine = d.solDelta[w] || 0;
    if (mine < -0.01 && !tokenMoved) {
      for (const [k, v] of Object.entries(d.solDelta)) if (k !== w && v > 0.005) res.push({ from: w, to: k, sol: +v.toFixed(4), time: d.time, sig: d.sig, signer: d.signers[0] });
    }
  }
  return { n: sigs.length, res };
}
const all = [];
let i = 0;
async function worker() {
  while (i < dumpers.length) {
    const w = dumpers[i++];
    try { const o = await outflows(w, AFTER); all.push(...o.res); console.error('sweep', i, w, 'txs after', o.n, 'outflows', o.res.length); } catch (e) { console.error('fail', w, e.message); }
  }
}
await Promise.all(Array.from({ length: 4 }, worker));
// aggregate receivers
const recv = {};
for (const e of all) { const r = recv[e.to] ??= { sol: 0, from: new Set(), first: e.time, last: e.time }; r.sol += e.sol; r.from.add(e.from); r.first = Math.min(r.first, e.time); r.last = Math.max(r.last, e.time); }
const top = Object.entries(recv).sort((a, b) => b[1].from.size - a[1].from.size || b[1].sol - a[1].sol);
console.log('dumpers', dumpers.length, 'outflow edges', all.length, 'distinct receivers', top.length);
for (const [k, v] of top.slice(0, 15)) console.log('RECEIVER', k, 'from', v.from.size, 'dumpers', 'SOL', v.sol.toFixed(2), new Date(v.first * 1000).toISOString().slice(5, 19), '->', new Date(v.last * 1000).toISOString().slice(5, 19));
// second hop for receivers that collected from 3+ dumpers
const hop2 = [];
for (const [k, v] of top.filter(([, v]) => v.from.size >= 3).slice(0, 6)) {
  const o = await outflows(k, v.first, 5);
  const agg = {};
  for (const e of o.res) { agg[e.to] = (agg[e.to] || 0) + e.sol; }
  const s = Object.entries(agg).sort((a, b) => b[1] - a[1]).slice(0, 6);
  console.log('HOP2 from', k, 'txs', o.n, 'sent to:', s.map(([a, b]) => a + ' ' + b.toFixed(2)).join(' | '));
  hop2.push({ collector: k, out: o.res });
}
fs.writeFileSync(outFile, JSON.stringify({ all, hop2 }));
console.log('rpc', rpcCalls);
