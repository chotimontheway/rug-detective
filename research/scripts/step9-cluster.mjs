// Step 9: cluster target wallets by shared non-hub funders (up to 3 hops) and direct links.
import fs from 'fs';
const [, , fundFile, targetsFile] = process.argv;
const { edges, hubCache } = JSON.parse(fs.readFileSync(fundFile, 'utf8'));
const targets = JSON.parse(fs.readFileSync(targetsFile, 'utf8'));
const exits = fs.existsSync('exits.json') ? JSON.parse(fs.readFileSync('exits.json', 'utf8')) : [];
const mig = JSON.parse(fs.readFileSync('migration-holders.json', 'utf8')).holders;
const DEV = 'Himcqf2Y1CBLbuMWRJNf9XCC2jPht1YrX9Jw5uvyXh2N';
const SUP = 1e9, pct = x => (x / SUP * 100).toFixed(2) + '%', iso = t => new Date(t * 1000).toISOString().replace('T', ' ').slice(0, 19);
const roots = new Set(targets.map(t => t.w));
// parents: to -> [edge]
const par = {};
for (const e of edges) (par[e.to] ??= []).push(e);
// ancestors per root (non-hub path), with hop count
function ancestors(root) {
  const out = new Map(); const q = [[root, 0, []]];
  while (q.length) {
    const [n, d, path] = q.shift();
    for (const e of par[n] || []) {
      if (out.has(e.from) && out.get(e.from).d <= d + 1) continue;
      out.set(e.from, { d: d + 1, hub: e.fromHub, path: [...path, e] });
      if (!e.fromHub && d + 1 < 3) q.push([e.from, d + 1, [...path, e]]);
    }
  }
  return out;
}
const anc = {}; for (const r of roots) anc[r] = ancestors(r);
// funders seen
const funded = Object.values(anc).filter(m => m.size).length;
console.log('targets', roots.size, 'with at least one funding found', funded, 'edges', edges.length);
// union-find on shared non-hub ancestor or direct root-root link
const p = {}; const f = x => (p[x] ??= x) === x ? x : (p[x] = f(p[x])); const u = (a, b) => { p[f(a)] = f(b); };
const sharedBy = {};
for (const r of roots) for (const [a, v] of anc[r]) { if (v.hub) continue; (sharedBy[a] ??= []).push(r); }
for (const [a, rs] of Object.entries(sharedBy)) { if (roots.has(a)) rs.forEach(r => u(r, a)); if (rs.length > 1) rs.forEach(r => u(r, rs[0])); }
const groups = {};
for (const r of roots) (groups[f(r)] ??= []).push(r);
const multi = Object.values(groups).filter(g => g.length > 1).sort((a, b) => b.length - a.length);
const migMap = Object.fromEntries(mig.map(h => [h.o, h.v]));
const exMap = Object.fromEntries(exits.map(x => [x.o, x]));
console.log('clusters with 2+ target wallets:', multi.length, 'wallets in them', multi.reduce((a, g) => a + g.length, 0));
for (const g of multi) {
  const held = g.reduce((a, w) => a + (migMap[w] || 0), 0), net = g.reduce((a, w) => a + (exMap[w]?.net || 0), 0);
  const keys = Object.entries(sharedBy).filter(([a, rs]) => rs.filter(r => g.includes(r)).length > 1).sort((a, b) => b[1].length - a[1].length);
  console.log(`\nCLUSTER size ${g.length}${g.includes(DEV) ? ' INCLUDES DEV' : ''} | held at migration ${pct(held)} | net $${Math.round(net)}`);
  for (const [a, rs] of keys.slice(0, 4)) {
    const amts = rs.map(r => anc[r].get(a)).map(v => v.path.at(-1)).map(e => `${e.sol}SOL@${iso(e.time).slice(5)}`);
    console.log('  shared funder', a, hubCache[a]?.hub ? '(hub)' : '', 'funds', rs.length, 'targets, hops', [...new Set(rs.map(r => anc[r].get(a).d))].join('/'), '| last hop amounts', amts.slice(0, 6).join(' '));
  }
  console.log('  members:', g.join(' '));
}
// shared hubs (weak evidence only)
const hubShare = {};
for (const r of roots) for (const [a, v] of anc[r]) if (v.hub && v.d === 1) (hubShare[a] ??= []).push(r);
console.log('\nhubs funding 2+ targets directly (weak, often an exchange):', JSON.stringify(Object.entries(hubShare).filter(([, v]) => v.length > 1).map(([k, v]) => [k, v.length, hubCache[k]?.span])));
// dev's own funding
console.log('\nDEV inflows:', JSON.stringify((par[DEV] || []).map(e => [e.from, e.sol, iso(e.time), e.fromHub ? 'hub' : ''])));
fs.writeFileSync('clusters.json', JSON.stringify({ multi, sharedBy }));
