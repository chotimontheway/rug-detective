import test from 'node:test';
import assert from 'node:assert/strict';
import { volumeWindow } from '../src/engine/select.mjs';

const L = (migrationT, burstAt, peakT = 5000) => ({ migrationT, bursts: burstAt == null ? [] : [{ start: burstAt }], peak: { t: peakT } });

test('small-wallet volume is measured from migration to the first dump', () => {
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
