import fs from 'fs';
const { edges } = JSON.parse(fs.readFileSync('funding1.json', 'utf8'));
const targets = JSON.parse(fs.readFileSync('targets1.json', 'utf8'));
const mig = Object.fromEntries(JSON.parse(fs.readFileSync('migration-holders.json', 'utf8')).holders.map(h => [h.o, h.v]));
const exits = Object.fromEntries(JSON.parse(fs.readFileSync('exits.json', 'utf8')).map(x => [x.o, x]));
const H = 'Df8CJQR7fUTYAQSQwtsgUDs5b6JWNULzwhJJXDCJkdya', LAUNCH = Date.parse('2026-12-02T16:59:33Z') / 1000, DEV = 'Himcqf2Y1CBLbuMWRJNf9XCC2jPht1YrX9Jw5uvyXh2N';
const SUP = 1e9, pct = x => (x / SUP * 100).toFixed(2) + '%';
const hubToMid = edges.filter(e => e.from === H);
const midToRoot = edges.filter(e => e.depth === 1);
// for each root: the last pass-through funding (hub->mid->root) before its first buy
const rows = [];
for (const t of targets) {
  const legs = [];
  for (const b of midToRoot.filter(e => e.to === t.w)) {
    const a = hubToMid.filter(e => e.to === b.from && e.time <= b.time && b.time - e.time <= 30).sort((x, y) => y.time - x.time)[0];
    if (a) legs.push({ mid: b.from, sol: b.sol, hubSol: a.sol, delay: b.time - a.time, t: b.time });
  }
  if (!legs.length) continue;
  legs.sort((x, y) => y.t - x.t);
  rows.push({ w: t.w, last: legs[0], n: legs.length, held: mig[t.w] || 0, net: exits[t.w]?.net || 0 });
}
console.log('targets', targets.length, 'funded hub -> pass-through -> wallet:', rows.length);
const rel = rows.map(r => r.last.t - LAUNCH).sort((a, b) => a - b);
const bucket = s => s < -86400 ? 'over 1 day before' : s < -3600 ? '1h to 1 day before' : s < -600 ? '10 to 60 min before' : s < -120 ? '2 to 10 min before' : s < 0 ? 'last 2 min before launch' : 'after launch';
const hist = {}; for (const s of rel) hist[bucket(s)] = (hist[bucket(s)] || 0) + 1;
console.log('last funding relative to launch:', JSON.stringify(hist));
const near = rows.filter(r => r.last.t >= LAUNCH - 120 && r.last.t < LAUNCH);
const nt = near.map(r => r.last.t).sort(); 
console.log('funded in the last 2 minutes:', near.length, 'between', new Date(nt[0] * 1000).toISOString().slice(11, 19), 'and', new Date(nt.at(-1) * 1000).toISOString().slice(11, 19), '| includes dev:', near.some(r => r.w === DEV));
console.log('  they held at migration', pct(near.reduce((a, r) => a + r.held, 0)), '| their net from trading $' + Math.round(near.reduce((a, r) => a + r.net, 0)));
const d = rows.map(r => r.last.delay); const same = rows.filter(r => Math.abs(r.last.sol - r.last.hubSol) < 0.001).length;
console.log('pass-through delay seconds min/median/max', Math.min(...d), d.sort((a, b) => a - b)[d.length >> 1], Math.max(...d), '| forwarded the exact same amount:', same, '/', rows.length);
const mids = new Set(rows.map(r => r.last.mid)); console.log('distinct pass-through wallets', mids.size);
const allHeld = rows.reduce((a, r) => a + r.held, 0); console.log('all hub-funded targets held at migration', pct(allHeld), 'net $' + Math.round(rows.reduce((a, r) => a + r.net, 0)));
const s = {}; for (const r of near) { const k = new Date(r.last.t * 1000).toISOString().slice(11, 19); s[k] = (s[k] || 0) + 1; } console.log('per second:', JSON.stringify(s));
fs.writeFileSync('hubfunded.json', JSON.stringify(rows));
