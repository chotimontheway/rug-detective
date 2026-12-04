import { rpc, getTxs, decode } from './lib.mjs';
const W = process.argv[2], AFTER = Date.parse(process.argv[3]) / 1000;
const sigs = (await rpc('getSignaturesForAddress', [W, { limit: 100 }])).filter(s => !s.err && s.blockTime >= AFTER).map(s => s.signature);
const m = await getTxs(sigs, 3);
for (const s of [...sigs].reverse()) { const d = decode(m.get(s), ''); const me = d.solDelta[W] || 0; if (Math.abs(me) > 0.01) console.log(new Date(d.time * 1000).toISOString().slice(5, 19), W.slice(0, 6), me.toFixed(4), 'counterparties', JSON.stringify(Object.entries(d.solDelta).filter(([k, v]) => k !== W && Math.abs(v) > 0.01).map(([k, v]) => [k, +v.toFixed(4)]))); }
