// Step 13: follow SOL forward hop by hop from a set of wallets until it converges or hits hubs.
import fs from 'fs';
import { rpc, getTxs, decode, rpcCalls } from './lib.mjs';
const [, , sweepFile, outFile] = process.argv;
const { all } = JSON.parse(fs.readFileSync(sweepFile, 'utf8'));
const hubCache = {};
async function isHub(a) {
  if (a in hubCache) return hubCache[a];
  const p = await rpc('getSignaturesForAddress', [a, { limit: 1000 }]);
  const span = p && p.length === 1000 ? p[0].blockTime - p.at(-1).blockTime : null;
  return hubCache[a] = { hub: span !== null && span < 6 * 3600, n: p?.length || 0, span };
}
async function outflows(w, after) {
  let before, sigs = [];
  for (let p = 0; p < 3; p++) {
    const page = await rpc('getSignaturesForAddress', [w, { limit: 1000, before }]);
    if (!page?.length) break;
    for (const s of page) if (!s.err && s.blockTime >= after) sigs.push(s.signature);
    before = page.at(-1).signature;
    if (page.at(-1).blockTime < after || page.length < 1000) break;
  }
  const m = await getTxs(sigs, 3);
  const res = [];
  for (const s of sigs) {
    const t = m.get(s); if (!t) continue;
    const d = decode(t, ''); if (d.err || !d.signers.includes(w)) continue;
    const tokenTouch = [...(t.meta.preTokenBalances || []), ...(t.meta.postTokenBalances || [])].some(b => b.owner === w);
    if ((d.solDelta[w] || 0) < -0.01 && !tokenTouch) for (const [k, v] of Object.entries(d.solDelta)) if (k !== w && v > 0.005) res.push({ from: w, to: k, sol: +v.toFixed(4), time: d.time, sig: d.sig });
    if (tokenTouch && (d.solDelta[w] || 0) < -0.05) res.push({ from: w, to: 'SWAP/TOKEN', sol: +(-d.solDelta[w]).toFixed(4), time: d.time, sig: d.sig });
  }
  return res;
}
let frontier = new Map(); // wallet -> earliest time it received
for (const e of all) if (!frontier.has(e.to) || frontier.get(e.to) > e.time) frontier.set(e.to, e.time);
const seen = new Set([...new Set(all.map(e => e.from))]);
const hops = [];
for (let hop = 2; hop <= 5 && frontier.size; hop++) {
  const edges = []; const ws = [...frontier.entries()]; let i = 0;
  async function worker() { while (i < ws.length) { const [w, t] = ws[i++]; seen.add(w); try { edges.push(...await outflows(w, t)); } catch (e) { console.error('fail', w); } } }
  await Promise.all(Array.from({ length: 4 }, worker));
  const recv = {};
  for (const e of edges) { const r = recv[e.to] ??= { sol: 0, from: new Set(), t: e.time }; r.sol += e.sol; r.from.add(e.from); r.t = Math.min(r.t, e.time); }
  const list = Object.entries(recv).sort((a, b) => b[1].from.size - a[1].from.size || b[1].sol - a[1].sol);
  const swapSol = recv['SWAP/TOKEN']?.sol || 0;
  console.log(`HOP ${hop}: wallets ${ws.length}, edges ${edges.length}, receivers ${list.length}, SOL moved ${edges.filter(e => e.to !== 'SWAP/TOKEN').reduce((a, e) => a + e.sol, 0).toFixed(1)}, spent on swaps ${swapSol.toFixed(1)}`);
  const next = new Map();
  for (const [k, v] of list.slice(0, 200)) {
    if (k === 'SWAP/TOKEN' || seen.has(k)) continue;
    const h = await isHub(k);
    if (v.from.size >= 2 || list.indexOf(list.find(x => x[0] === k)) < 12) console.log('  ', k, 'from', v.from.size, 'SOL', v.sol.toFixed(2), new Date(v.t * 1000).toISOString().slice(5, 19), h.hub ? `HUB (1000 txs in ${Math.round(h.span / 60)} min)` : `txs ${h.n}`);
    if (!h.hub) next.set(k, v.t);
  }
  hops.push({ hop, edges, recv: list.map(([k, v]) => ({ k, sol: v.sol, from: [...v.from], t: v.t, hub: hubCache[k]?.hub })) });
  frontier = next;
  if (next.size > 150) { console.log('frontier too wide, stop'); break; }
}
fs.writeFileSync(outFile, JSON.stringify({ hops, hubCache }));
console.log('rpc', rpcCalls);
