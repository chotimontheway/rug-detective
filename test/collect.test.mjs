import test from 'node:test';
import assert from 'node:assert/strict';
import { poolsOf, launchPoolOf, chooseWindow, launchpadOf } from '../src/engine/collect.mjs';

// Pool page 1 of Pois (CM65K38bqGePYkNQBjGRRDYMhyxgh9xTQg2HPQTFpump) as CoinGecko lists it: its own
// PumpSwap and Meteora pools, and pump.fun curves of other tokens quoted in Pois ("PATRICK / Pois").
const POIS = 'CM65K38bqGePYkNQBjGRRDYMhyxgh9xTQg2HPQTFpump';
const WSOL = 'So11111111111111111111111111111111111111112';
const pool = (address, dex, created, name, base, quote) => ({
  attributes: { address, pool_created_at: created, reserve_in_usd: '1000', name },
  relationships: { dex: { data: { id: dex } }, base_token: { data: { id: 'solana_' + base } }, quote_token: { data: { id: 'solana_' + quote } } },
});
const POIS_POOLS = { data: [
  pool('3qCiZdvg6GeU9jr3f57het9FDVuKej4zv5ZeJhmDmpXL', 'pumpswap', '2025-09-25T05:26:21Z', 'Pois / SOL', POIS, WSOL),
  pool('Ds9jNxgMP9thE16T3336o812wdEPMFM9sUtQJa27MMGF', 'meteora', '2025-09-25T07:35:45Z', 'Pois / SOL', POIS, WSOL),
  pool('DRx31tngAywXxTYL3Z8cq7oNpTCDFUCZtByx7fAnDtua', 'pump-fun', '2026-11-17T04:43:44Z', 'PATRICK / Pois', 'PatrickMintPlaceholder1111111111111111pump', POIS),
  pool('FPLehcMrBJmkqjugK19eScapxand7ymVTMqEG1pVpHH5', 'pump-fun', '2026-12-01T02:04:59Z', 'PATRICK / Pois', 'PatrickMintPlaceholder1111111111111111pump', POIS),
] };

test('pools keep their base and quote token', () => {
  const list = poolsOf(POIS_POOLS);
  assert.equal(list[0].base, POIS);
  assert.equal(list[0].quote, WSOL);
  assert.equal(list[2].quote, POIS);
});

test("another token's curve quoted in this token is never its launch pool (Pois)", () => {
  const lp = launchPoolOf(poolsOf(POIS_POOLS), POIS);
  assert.equal(lp.address, '3qCiZdvg6GeU9jr3f57het9FDVuKej4zv5ZeJhmDmpXL');
  // only quote pools on the page: no launch pool at all
  assert.equal(launchPoolOf(poolsOf({ data: POIS_POOLS.data.slice(2) }), POIS), null);
});

test("the token's own pump.fun curve comes first when it is listed", () => {
  const own = pool('Curve111111111111111111111111111111111111111', 'pump-fun', '2025-09-24T20:00:00Z', 'Pois / SOL', POIS, WSOL);
  assert.equal(launchPoolOf(poolsOf({ data: [...POIS_POOLS.data, own] }), POIS).address, 'Curve111111111111111111111111111111111111111');
});

test('a saved window is used exactly', () => {
  assert.deepEqual(chooseWindow({ launchT: 5000, window: { from: 100, to: 900 }, now: 99999 }), { from: 100, to: 900, mode: 'saved' });
});

test('a young token is analysed from its creation, an older one over the hours before the request', () => {
  const now = 1_000_000;
  assert.deepEqual(chooseWindow({ launchT: now - 3600, windowHours: 24, now }), { from: now - 3660, to: now - 60, mode: 'launch' });
  assert.deepEqual(chooseWindow({ launchT: now - 30 * 86400, windowHours: 24, now }), { from: now - 60 - 86400, to: now - 60, mode: 'recent' });
  // the creation unknown: the hours before the request
  assert.deepEqual(chooseWindow({ launchT: null, windowHours: 2, now }), { from: now - 60 - 7200, to: now - 60, mode: 'recent' });
});

test('a launchpad completion before the creation is not used, and a note says so', () => {
  const launchT = Date.parse('2025-09-25T04:32:41Z') / 1000;
  const ok = launchpadOf({ completed: true, completed_at: '2025-09-25T05:26:21Z', migrated_destination_pool_address: 'P' }, launchT, 2026);
  assert.equal(ok.launchpad.completedAt, '2025-09-25T05:26:21Z');
  assert.equal(ok.note, null);
  const bad = launchpadOf({ completed: true, completed_at: '2025-09-24T01:00:00Z' }, launchT, 2026);
  assert.equal(bad.launchpad.completedAt, null);
  assert.equal(bad.launchpad.completedAtIgnored, '2025-09-24T01:00:00Z');
  assert.match(bad.note, /completed at Sep 24 2025 01:00:00 UTC, before the token was created at Sep 25 2025 04:32:41 UTC/);
  assert.deepEqual(launchpadOf(null, launchT), { launchpad: null, note: null });
});
