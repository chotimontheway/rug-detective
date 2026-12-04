// Step 17: are the post-migration volume wallets funded by the operator hub? Sample result and volume estimate.
import fs from 'fs';
const H = 'Df8CJQR7fUTYAQSQwtsgUDs5b6JWNULzwhJJXDCJkdya';
const { edges, hubCache } = JSON.parse(fs.readFileSync('funding-vol.json', 'utf8'));
const sample = JSON.parse(fs.readFileSync('vol-sample.json', 'utf8'));
const byRoot = {};
for (const e of edges) (byRoot[e.root] ??= []).push(e);
const res = sample.map(s => {
  const es = byRoot[s.w] || [];
  const d1 = es.filter(e => e.depth === 1);
  const direct = d1.some(e => e.from === H);
  const pass = d1.some(e => es.some(x => x.from === H && x.to === e.from && e.time >= x.time && e.time - x.time <= 5 && Math.abs(x.sol - e.sol) < 0.001));
  const anyHub = es.some(e => e.from === H);
  return { ...s, found: es.length > 0, linked: direct || pass, anyHub, funders: [...new Set(d1.map(e => e.from))] };
});
for (const g of [['small (6 trades or fewer, random)', r => !r.big], ['top 20 by volume', r => r.big]]) {
  const rs = res.filter(g[1]);
  const vol = rs.reduce((a, r) => a + r.usd, 0), lv = rs.filter(r => r.linked).reduce((a, r) => a + r.usd, 0);
  console.log(g[0], 'n', rs.length, '| funding found', rs.filter(r => r.found).length, '| linked to hub by pass-through or direct', rs.filter(r => r.linked).length, '| hub anywhere in 2 hops', rs.filter(r => r.anyHub).length, '| volume linked', (lv / (vol || 1) * 100).toFixed(1) + '%');
}
// what funds the unlinked ones: top funders
const f = {};
for (const r of res.filter(r => !r.linked)) for (const x of r.funders) f[x] = (f[x] || 0) + 1;
console.log('top funders of unlinked wallets:', JSON.stringify(Object.entries(f).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, v]) => [k, v, hubCache[k]?.hub ? 'hub' : ''])));
fs.writeFileSync('vol-linked.json', JSON.stringify(res.filter(r => r.linked).map(r => r.w)));
