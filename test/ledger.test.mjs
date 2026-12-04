import test from 'node:test';
import assert from 'node:assert/strict';
import { normalize, walletStats, sellBursts, holdingsAt } from '../src/engine/ledger.mjs';

const MINT = 'MintAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAApump';
const WSOL = 'So11111111111111111111111111111111111111112';
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const trade = (o) => ({
  pool_address: 'P1', pool_dex: 'pumpswap', block_number: 100, block_timestamp: '2026-12-02T17:00:00Z', tx_hash: 'sig' + Math.random(),
  tx_from_address: 'W1', kind: 'buy', from_token_address: WSOL, to_token_address: MINT, from_token_amount: '1', to_token_amount: '1000',
  price_from_in_usd: '70', price_to_in_usd: '0.07', volume_in_usd: '70', is_anomalous: false, ...o,
});

test('buy or sell comes from the token addresses, not the kind field', () => {
  // CoinGecko says "buy" from the pool's point of view, but the wallet gave away the token
  const rows = normalize([trade({ kind: 'buy', from_token_address: MINT, to_token_address: WSOL, from_token_amount: '500', to_token_amount: '0.5', price_from_in_usd: '0.07', price_to_in_usd: '70' })], MINT);
  assert.equal(rows[0].side, 'sell');
  assert.equal(rows[0].tok, 500);
  assert.equal(rows[0].sol, 0.5);
});

test('SOL is counted only on SOL pairs', () => {
  const rows = normalize([trade({ from_token_address: USDC, from_token_amount: '70' })], MINT);
  assert.equal(rows[0].side, 'buy');
  assert.equal(rows[0].sol, null);
});

test('trades that do not involve the token are ignored', () => {
  assert.equal(normalize([trade({ to_token_address: USDC })], MINT).length, 0);
});

test('wallet totals and net SOL', () => {
  const rows = normalize([
    trade({ tx_from_address: 'A', from_token_amount: '2', to_token_amount: '1000', block_number: 1 }),
    trade({ tx_from_address: 'A', from_token_address: MINT, to_token_address: WSOL, from_token_amount: '1000', to_token_amount: '5', price_from_in_usd: '0.35', price_to_in_usd: '70', block_number: 2, block_timestamp: '2026-12-02T17:10:00Z' }),
  ], MINT);
  const w = walletStats(rows).get('A');
  assert.equal(w.solIn, 2);
  assert.equal(w.solOut, 5);
  assert.equal(w.netSol, 3);
  assert.equal(w.firstBuy.slot, 1);
  assert.equal(w.lastSell.slot, 2);
});

// 50 ordinary buys and small sells, then 12 wallets selling in one second, then a trade at priceAfter
function dumpScenario(priceAfter) {
  const raw = [];
  for (let i = 0; i < 50; i++) {
    const ts = `2026-12-02T17:${String(10 + (i % 30)).padStart(2, '0')}:${String(i).padStart(2, '0')}Z`;
    raw.push(trade({ tx_from_address: 'B' + i, block_number: i * 2, block_timestamp: ts, price_to_in_usd: '0.28' }));
    raw.push(trade({ tx_from_address: 'S' + i, from_token_address: MINT, to_token_address: WSOL, from_token_amount: '10', to_token_amount: '0.04', price_from_in_usd: '0.28', price_to_in_usd: '70', volume_in_usd: '2.8', block_number: i * 2 + 1, block_timestamp: ts }));
  }
  for (let i = 0; i < 12; i++) raw.push(trade({ tx_from_address: 'D' + i, from_token_address: MINT, to_token_address: WSOL, from_token_amount: '1000', to_token_amount: '4', price_from_in_usd: '0.28', price_to_in_usd: '70', volume_in_usd: '280', block_number: 900, block_timestamp: '2026-12-02T17:50:09Z' }));
  raw.push(trade({ tx_from_address: 'X', to_token_amount: '100', price_to_in_usd: String(priceAfter), block_number: 950, block_timestamp: '2026-12-02T17:50:30Z' }));
  return normalize(raw, MINT);
}

test('a second where many wallets sell together and the price breaks is a burst', () => {
  const b = sellBursts(dumpScenario(0.01));
  assert.equal(b.length, 1);
  assert.equal(b[0].sellers.length, 12);
  assert.equal(b[0].sol, 48);
});

test('heavy selling into a rising price is not a dump', () => {
  assert.equal(sellBursts(dumpScenario(0.35)).length, 0);
});

test('holdings at a time follow buys minus sells', () => {
  const rows = normalize([
    trade({ tx_from_address: 'A', to_token_amount: '1000', block_timestamp: '2026-12-02T17:00:00Z' }),
    trade({ tx_from_address: 'A', from_token_address: MINT, to_token_address: WSOL, from_token_amount: '400', to_token_amount: '1', block_number: 101, block_timestamp: '2026-12-02T17:05:00Z' }),
  ], MINT);
  assert.equal(holdingsAt(rows, Date.parse('2026-12-02T17:01:00Z') / 1000).get('A'), 1000);
  assert.equal(holdingsAt(rows, Date.parse('2026-12-02T17:06:00Z') / 1000).get('A'), 600);
});
