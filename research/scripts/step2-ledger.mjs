// Step 2: launch-phase ledger by real owner, migration snapshot, signer vs recipient.
import fs from 'fs';
const [, , launchFile, dataFile] = process.argv;
const rows = JSON.parse(fs.readFileSync(launchFile, 'utf8'));
const { inf } = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
const CURVE = '6jHejXneh8ND5qbfJUQZXypMdVosKmoF2VsVgk1CQ15c', SWAP = '44KhGibwvGSpihoE843PLcLzB6sxCs48pZqb5wXpH1fW';
const SUP = 1e9, pct = x => (x / SUP * 100).toFixed(2) + '%', iso = t => new Date(t * 1000).toISOString().slice(11, 19);
const DEV = inf.developer_address;

// interesting txs: token moves not via curve, swap missed by CG
for (const r of rows.filter(r => !r.inCG && Object.keys(r.tokDelta).length)) {
  console.log('NOT-IN-CG', iso(r.time), r.sig, 'signers', r.signers.join(','), 'tok', JSON.stringify(Object.fromEntries(Object.entries(r.tokDelta).map(([k, v]) => [k, pct(v)]))));
}
// migration: biggest negative curve delta
const mig = rows.filter(r => (r.tokDelta[CURVE] || 0) < -SUP * 0.05).sort((a, b) => a.tokDelta[CURVE] - b.tokDelta[CURVE]);
for (const r of mig.slice(0, 3)) console.log('BIG CURVE OUT', iso(r.time), r.sig, JSON.stringify(Object.fromEntries(Object.entries(r.tokDelta).map(([k, v]) => [k, pct(v)]))));

// running balances per owner over the launch phase
const bal = {}, firstIn = {}, viaOther = {};
let recipientNotSigner = 0, swaps = 0;
for (const r of rows) {
  for (const [o, d] of Object.entries(r.tokDelta)) {
    bal[o] = (bal[o] || 0) + d;
    if (d > 0 && !firstIn[o]) firstIn[o] = { slot: r.slot, time: r.time, sig: r.sig, signer: r.signers[0] };
    if (o !== CURVE && d > 0 && !r.signers.includes(o)) { (viaOther[o] ??= []).push({ signer: r.signers[0], amt: d, sig: r.sig }); }
  }
  if (r.tokDelta[CURVE]) { swaps++; const recips = Object.keys(r.tokDelta).filter(o => o !== CURVE); if (recips.some(o => !r.signers.includes(o))) recipientNotSigner++; }
}
console.log('curve swaps', swaps, 'where a token owner is not the signer:', recipientNotSigner);
const s0 = rows[0].slot;
// snapshot just before migration
const migSlot = mig[0]?.slot ?? Infinity;
const snap = {};
for (const r of rows) { if (r.slot >= migSlot) break; for (const [o, d] of Object.entries(r.tokDelta)) snap[o] = (snap[o] || 0) + d; }
const holders = Object.entries(snap).filter(([o, v]) => o !== CURVE && v > SUP * 0.003).sort((a, b) => b[1] - a[1]);
console.log('holders over 0.3% just before migration:', holders.length, 'together', pct(holders.reduce((a, [, v]) => a + v, 0)));
for (const [o, v] of holders.slice(0, 25)) {
  const f = firstIn[o]; const via = viaOther[o];
  console.log(o, pct(v), 'first in slot +' + (f.slot - s0), iso(f.time), f.signer === o ? 'self' : 'SIGNED BY ' + f.signer, via ? 'received-from-other-signer x' + via.length : '', o === DEV ? 'DEV' : '');
}
fs.writeFileSync('migration-holders.json', JSON.stringify({ migSlot, holders: holders.map(([o, v]) => ({ o, v, first: firstIn[o] })) }));
