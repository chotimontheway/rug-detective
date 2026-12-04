import fs from 'fs';
import { rpc } from './lib.mjs';
const { all } = JSON.parse(fs.readFileSync('sweep.json', 'utf8'));
const inter = [...new Set(all.map(e => e.to))];
let fresh = 0, rows = [];
for (const w of inter) {
  const s = await rpc('getSignaturesForAddress', [w, { limit: 50 }]);
  const n = s.length, first = s.at(-1)?.blockTime;
  if (first >= Date.parse('2026-12-02T17:00:00Z') / 1000) fresh++;
  rows.push([n, new Date(first * 1000).toISOString().slice(5, 19)]);
}
const ns = rows.map(r => r[0]).sort((a, b) => a - b);
console.log('intermediaries', inter.length, 'first seen after 17:00 on 12-02 (fresh):', fresh, 'tx count min/median/max', ns[0], ns[ns.length >> 1], ns.at(-1));
console.log('first seen examples', rows.slice(0, 8).map(r => r[1]).join(' '));
