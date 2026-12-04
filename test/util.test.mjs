import test from 'node:test';
import assert from 'node:assert/strict';
import { wilson, seededRandom, sample, Limiter } from '../src/util.mjs';
import { sliceWindow } from '../src/coingecko.mjs';

test('Wilson interval matches the textbook value', () => {
  const [lo, hi] = wilson(56, 80);
  assert.ok(Math.abs(lo - 0.5923) < 0.001, lo);
  assert.ok(Math.abs(hi - 0.7894) < 0.001, hi);
  assert.deepEqual(wilson(0, 0), [0, 0]);
});

test('the same seed gives the same sample', () => {
  const a = sample([...Array(100).keys()], 10, seededRandom('mint1'));
  const b = sample([...Array(100).keys()], 10, seededRandom('mint1'));
  const c = sample([...Array(100).keys()], 10, seededRandom('mint2'));
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, c);
});

test('trade window slices cover the range with no gaps or overlaps', () => {
  for (const [from, to] of [[1000, 1000 + 86400], [5000, 5000 + 7200], [0, 3 * 86400 + 17]]) {
    const s = sliceWindow(from, to);
    assert.equal(s[0][0], from);
    assert.equal(s.at(-1)[1], to);
    for (let i = 1; i < s.length; i++) assert.equal(s[i][0], s[i - 1][1] + 1);
  }
});

test('limiter keeps to its rate', async () => {
  const lim = new Limiter({ rps: 20, concurrency: 5 });
  const t0 = Date.now();
  await Promise.all(Array.from({ length: 10 }, () => lim.run(async () => 1)));
  assert.ok(Date.now() - t0 >= 400, 'ten calls at 20 per second take at least 0.45 s');
});
