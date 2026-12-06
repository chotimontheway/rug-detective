import test from 'node:test';
import assert from 'node:assert/strict';
import { volumeWindow, selectWallets, anchorsFor, sweepTargets, dumpOf } from '../src/engine/select.mjs';
import { seededRandom } from '../src/util.mjs';

// bursts are given as start times; the peak comes before the first one unless set
const L = (migrationT, burstAt, peakT = burstAt == null ? 5000 : [].concat(burstAt)[0] - 100) => ({
  migrationT, peak: { t: peakT }, rows: [],
  bursts: burstAt == null ? [] : [].concat(burstAt).map(start => ({ start, sellers: [] })),
});

test('small-wallet volume is measured from migration to the dump', () => {
  assert.deepEqual(volumeWindow({ launchT: 0, L: L(1000, 4000) }), { activeStart: 1000, activeEnd: 4000 });
});

test('a dump right after migration measures from launch instead', () => {
  assert.deepEqual(volumeWindow({ launchT: 0, L: L(3000, 3001) }), { activeStart: 0, activeEnd: 3001 });
});

test('a stretch under ten minutes even from launch is left empty', () => {
  const w = volumeWindow({ launchT: 0, L: L(300, 301) });
  assert.equal(w.activeEnd - w.activeStart, 0);
});

test('with no dump the hour after the peak is measured', () => {
  assert.deepEqual(volumeWindow({ launchT: 0, L: L(1000, null, 5000) }), { activeStart: 1000, activeEnd: 8600 });
});

test('the dump is the first burst at or after the peak, not the biggest and not one before the peak', () => {
  // bursts at 4000 (before the 5000 peak), 9000 and 12000 (the biggest)
  const l = { migrationT: 1000, peak: { t: 5000 }, rows: [], bursts: [{ start: 4000, sol: 10 }, { start: 9000, sol: 40 }, { start: 12000, sol: 300 }] };
  assert.equal(dumpOf(l).start, 9000);
  assert.deepEqual(volumeWindow({ launchT: 0, L: l }), { activeStart: 1000, activeEnd: 9000 });
  // the ledger's own choice wins when it is given
  assert.equal(dumpOf({ ...l, dump: l.bursts[2] }).start, 12000);
});

test('a crash with only a burst before the peak measures the hour after the peak', () => {
  const l = { migrationT: 1000, peak: { t: 5000 }, rows: [], bursts: [{ start: 4000, sol: 10 }] };
  assert.equal(dumpOf(l), null);
  assert.deepEqual(volumeWindow({ launchT: 0, L: l }), { activeStart: 1000, activeEnd: 8600 });
});

test('the volume stretch stays inside the analysed window (an older token)', () => {
  // created and migrated long before the window, dump inside it
  const l = { migrationT: 100, peak: { t: 50000 }, rows: [], bursts: [{ start: 60000 }] };
  assert.deepEqual(volumeWindow({ launchT: 10, L: l, window: { from: 40000, to: 90000 } }), { activeStart: 40000, activeEnd: 60000 });
});

// a ledger with two traders: B bought in the first slots, S sold in the dump
function ledger({ firstSlot = 100, earlyEnd = 1600 } = {}) {
  const w = (addr, o) => ({ addr, n: 2, nBuy: 1, nSell: 1, tokIn: 1000, tokOut: 1000, solIn: 1, solOut: 2, netSol: 1, botLike: false, first: { t: 1000, slot: 100, sig: addr + '1' }, firstBuy: { t: 1000, slot: 100, sig: addr + '1' }, lastSell: { t: 5000, slot: 900, sig: addr + '2' }, last: { t: 5000, slot: 900, sig: addr + '2' }, ...o });
  const wallets = new Map([['B', w('B')], ['S', w('S', { firstBuy: { t: 2000, slot: 300, sig: 'S1' }, first: { t: 2000, slot: 300, sig: 'S1' } })]]);
  return { wallets, rows: [], firstSlot, earlyEnd, migrationT: null, peak: { t: 4000 }, bursts: [{ start: 5000, sellers: [{ w: 'S', sol: 2, usd: 200 }] }] };
}

test('the creator gets the dev role even when it never traded in the window', () => {
  const sel = selectWallets({ token: { developer: 'FEE' }, launchT: 990, L: ledger(), rnd: seededRandom('x'), dev: 'CREATOR' });
  assert.equal(sel.dev, 'CREATOR');
  assert.ok(sel.roles.get('CREATOR').has('dev'));
  assert.ok(!sel.roles.has('FEE'));
});

test('with the creator unknown nobody becomes the dev: no first-buyer or CoinGecko fallback', () => {
  const sel = selectWallets({ token: { developer: 'B', launchPool: 'P' }, launchT: 990, L: ledger(), rnd: seededRandom('x'), dev: null });
  assert.equal(sel.dev, null);
  for (const r of sel.roles.values()) assert.ok(!r.has('dev'));
  assert.ok(sel.roles.get('B').has('first_slots'));
  assert.ok(sel.roles.get('S').has('dumper'));
});

test('launch roles exist only when the launch is in the window', () => {
  const sel = selectWallets({ token: {}, launchT: 10, L: ledger({ firstSlot: null, earlyEnd: null }), rnd: seededRandom('x'), dev: null });
  for (const r of sel.roles.values()) { assert.ok(!r.has('first_slots')); assert.ok(!r.has('early')); }
});

test('the dev is traced back from the create transaction and its exits are read over the window', () => {
  const l = ledger();
  const create = { sig: 'CREATE', slot: 99, t: 990 };
  assert.deepEqual(anchorsFor(l, 'CREATOR', 'CREATOR', create), { fund: create, sweep: null });
  assert.deepEqual(anchorsFor(l, 'B', 'CREATOR', create).fund, { t: 1000, slot: 100, sig: 'B1' });
  // a dev with no trades still leads the exit traces
  const roles = new Map([['CREATOR', new Set(['dev'])], ['S', new Set(['dumper'])]]);
  assert.deepEqual(sweepTargets(roles, l), ['CREATOR', 'S']);
});
