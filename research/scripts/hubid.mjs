import { rpc, getTxs, decode } from './lib.mjs';
const A = process.argv[2];
const info = await rpc('getAccountInfo', [A, { encoding: 'jsonParsed' }]);
console.log('owner program', info?.value?.owner, 'executable', info?.value?.executable, 'lamports', (info?.value?.lamports / 1e9).toFixed(1), 'SOL');
const sigs = (await rpc('getSignaturesForAddress', [A, { limit: 1000 }]));
console.log('latest 1000 sigs span min', ((sigs[0].blockTime - sigs.at(-1).blockTime) / 60).toFixed(1), 'failed', sigs.filter(s => s.err).length);
const sample = sigs.filter(s => !s.err).filter((_, i) => i % 40 === 0).slice(0, 25).map(s => s.signature);
const m = await getTxs(sample, 4);
let ins = 0, outs = 0, progs = {}, memos = 0, dests = new Set(), srcs = new Set();
for (const s of sample) {
  const t = m.get(s); if (!t) continue; const d = decode(t, '');
  for (const p of d.progs) progs[p] = (progs[p] || 0) + 1;
  const me = d.solDelta[A] || 0;
  if (me > 0) { ins++; Object.entries(d.solDelta).filter(([k, v]) => v < 0 && k !== A).forEach(([k]) => srcs.add(k)); }
  if (me < 0) { outs++; Object.entries(d.solDelta).filter(([k, v]) => v > 0 && k !== A).forEach(([k]) => dests.add(k)); }
  if ((t.meta.logMessages || []).some(l => l.includes('Memo'))) memos++;
}
console.log('sample', sample.length, 'SOL in', ins, 'SOL out', outs, 'distinct sources', srcs.size, 'distinct destinations', dests.size, 'with memo', memos);
console.log('programs', JSON.stringify(progs));
