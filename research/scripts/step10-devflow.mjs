// Step 10: where the dev's SOL went (pure transfers out) from launch until now, and transfers in before launch.
import fs from 'fs';
import { rpc, getTxs, decode, rpcCalls } from './lib.mjs';
const DEV = process.argv[2], LAUNCH = Math.floor(Date.parse(process.argv[3]) / 1000);
let before, sigs = [], pages = 0, reached = false;
while (pages < 15) {
  const p = await rpc('getSignaturesForAddress', [DEV, { limit: 1000, before }]); pages++;
  if (!p?.length) break;
  for (const s of p) if (!s.err && s.blockTime >= LAUNCH - 3 * 86400) sigs.push(s);
  before = p.at(-1).signature;
  if (p.at(-1).blockTime < LAUNCH - 3 * 86400) { reached = true; break; }
  if (p.length < 1000) { reached = true; break; }
}
console.log('dev sigs from 3 days before launch to now:', sigs.length, 'pages', pages, 'reached start', reached);
const m = await getTxs(sigs.map(s => s.signature), 8, 'dev');
const outs = [], ins = [];
for (const s of sigs) {
  const t = m.get(s.signature); if (!t) continue;
  const d = decode(t, '');
  const touchesTokens = [...(t.meta.preTokenBalances || []), ...(t.meta.postTokenBalances || [])].some(b => b.owner === DEV);
  if (touchesTokens) continue;
  const me = d.solDelta[DEV] || 0;
  if (me < -0.02 && d.signers.includes(DEV)) {
    for (const [k, v] of Object.entries(d.solDelta)) if (k !== DEV && v > 0.01) outs.push({ to: k, sol: +v.toFixed(4), time: new Date(d.time * 1000).toISOString(), sig: d.sig });
  } else if (me > 0.01 && !d.signers.includes(DEV)) {
    const from = Object.entries(d.solDelta).filter(([k, v]) => k !== DEV && v < -0.01).sort((a, b) => a[1] - b[1])[0]?.[0];
    ins.push({ from, sol: +me.toFixed(4), time: new Date(d.time * 1000).toISOString(), sig: d.sig });
  }
}
console.log('pure SOL transfers OUT of dev:', outs.length);
for (const o of outs) console.log(' OUT', o.time, o.to, o.sol, o.sig);
console.log('pure SOL transfers IN to dev:', ins.length);
for (const o of ins) console.log(' IN ', o.time, o.from, o.sol, o.sig);
fs.writeFileSync('devflow.json', JSON.stringify({ outs, ins }));
console.log('rpc', rpcCalls);
