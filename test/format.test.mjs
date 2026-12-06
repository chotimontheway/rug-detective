import test from 'node:test';
import assert from 'node:assert/strict';
import { dateTime, stamper, dur, fmtN, fmtSol, fmtPct, fmtUsd, fmtSolSum, solSumDigits } from '../src/engine/format.mjs';

const T = s => Date.parse(s) / 1000;

test('a clock time carries its date, and its year when that differs from the window', () => {
  assert.equal(dateTime(T('2026-12-03T17:50:09Z')), 'Dec 3 17:50:09 UTC');
  assert.equal(dateTime(T('2025-09-25T05:26:21Z'), 2026), 'Sep 25 2025 05:26:21 UTC');
  assert.equal(dateTime(T('2026-09-25T05:26:21Z'), 2026), 'Sep 25 05:26:21 UTC');
});

test('within a one-day window a text names the day once', () => {
  const stamp = stamper({ from: T('2026-12-03T00:10:00Z'), to: T('2026-12-03T23:00:00Z') });
  const t = stamp();
  assert.equal(t(T('2026-12-03T17:50:09Z')), 'Dec 3 17:50:09 UTC');
  assert.equal(t(T('2026-12-03T18:00:00Z')), '18:00:00 UTC');
  // a time on another day always names it
  assert.equal(t(T('2025-09-25T05:26:21Z')), 'Sep 25 2025 05:26:21 UTC');
  // each text starts afresh
  assert.equal(stamp()(T('2026-12-03T18:00:00Z')), 'Dec 3 18:00:00 UTC');
});

test('a window over two days names the day of every time', () => {
  const t = stamper({ from: T('2026-12-03T12:00:00Z'), to: T('2026-12-04T12:00:00Z') })();
  assert.equal(t(T('2026-12-03T17:50:09Z')), 'Dec 3 17:50:09 UTC');
  assert.equal(t(T('2026-12-03T18:00:00Z')), 'Dec 3 18:00:00 UTC');
});

test('durations read in seconds, minutes, hours, then days', () => {
  assert.equal(dur(59), '59 s');
  assert.equal(dur(180), '3 min');
  assert.equal(dur(3 * 3600), '3 h');
  assert.equal(dur(437 * 86400), '437 days');
});

test('amounts never read "-0", and a small amount that is not 0 is not rounded to 0', () => {
  // OpenFile: the group's net result was a few thousandths of a SOL below 0 ("net -0 SOL")
  assert.equal(fmtN(-0.001), '0');
  assert.equal(fmtN(-0), '0');
  assert.equal(fmtN(-1234.5), '-1,234.5');
  assert.equal(fmtSol(-0.0034), '-0.0034 SOL');
  assert.equal(fmtSol(0.000012), '0.000012 SOL');
  assert.equal(fmtSol(0), '0 SOL');
  assert.equal(fmtSol(-8.52), '-8.52 SOL');
  // the 100 SOL step works on the size, whatever the sign
  assert.equal(fmtSol(123.45), '123.5 SOL');
  assert.equal(fmtSol(-150.04), '-150 SOL');
  // QROK: "1 wallet bought for 0 SOL"
  assert.equal(fmtSol(0.0021), '0.0021 SOL');
  assert.equal(fmtPct(0.004), '0.004%');
  assert.equal(fmtPct(0.005), '0.01%');
  assert.equal(fmtPct(-0.0001), '-0.0001%');
  assert.equal(fmtPct(0), '0%');
  assert.equal(fmtPct(-3.2), '-3.2%');
});

test('a dollar amount below 0 puts its sign before the dollar sign, and rounding never reads $1000k', () => {
  // MOOSUZY, KNDL, Hanukkah: "(about $-1884 at the current SOL price of $59)"
  assert.equal(fmtUsd(-1884), '-$1.9k');
  assert.equal(fmtUsd(-505), '-$505');
  assert.equal(fmtUsd(-63), '-$63');
  assert.equal(fmtUsd(-2.5e6), '-$2.5M');
  assert.equal(fmtUsd(0), '$0');
  assert.equal(fmtUsd(0.31), '$0.31');
  assert.equal(fmtUsd(-0.2), '-$0.2');
  assert.equal(fmtUsd(999.6), '$1k');
  assert.equal(fmtUsd(999960), '$1M');
  assert.equal(fmtUsd(1234), '$1.2k');
  assert.equal(fmtUsd(1.5e6), '$1.5M');
});

test('what is left of a sum of equal amounts is float noise and reads 0', () => {
  // OpenFile: 3.98 SOL received against 3.98 SOL spent left -0.000000002 SOL
  assert.equal(fmtSol(3.98 - 3.980000002), '0 SOL');
  assert.equal(fmtSol(-0.0000009), '0 SOL');
  assert.equal(fmtSol(0.000005), '0.000005 SOL');
  assert.equal(fmtPct(-0.0000001), '0%');
  assert.equal(fmtUsd(-0.004), '$0');
  assert.equal(fmtUsd(0.006), '$0.006');
});

test('two SOL amounts and their total are written at one precision, so the parts add up as shown', () => {
  // at 2 decimals 0.69 plus 0.1 would not make 0.78: 3 decimals do
  assert.deepEqual(fmtSolSum(0.685, 0.095), ['0.685 SOL', '0.095 SOL', '0.78 SOL']);
  assert.equal(solSumDigits(0.685, 0.095), 3);
  assert.deepEqual(fmtSolSum(3.4, 1.25, 4.65), ['3.4 SOL', '1.25 SOL', '4.65 SOL']);
  // from 100 SOL one decimal, unless a part would read 0
  assert.deepEqual(fmtSolSum(1588.57, 109.93, 1698.5), ['1,588.6 SOL', '109.9 SOL', '1,698.5 SOL']);
  assert.deepEqual(fmtSolSum(150.04, 0.03), ['150.04 SOL', '0.03 SOL', '150.07 SOL']);
  assert.deepEqual(fmtSolSum(1.5, 0), ['1.5 SOL', '0 SOL', '1.5 SOL']);
  // a negative net keeps its sign and never reads "-0"
  assert.deepEqual(fmtSolSum(-0.4, 0.034), ['-0.4 SOL', '0.03 SOL', '-0.37 SOL']);
  // amounts too small for 4 decimals fall back to fmtSol
  assert.equal(solSumDigits(0.00001, 0.00002), null);
  assert.deepEqual(fmtSolSum(0.00001, 0.00002), ['0.00001 SOL', '0.00002 SOL', '0.00003 SOL']);
});
