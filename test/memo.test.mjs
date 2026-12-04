import test from 'node:test';
import assert from 'node:assert/strict';
import { numbersIn, ungroundedNumbers, templateMemo } from '../src/memo.mjs';

test('numbers with separators, decimals and k/M suffixes are read', () => {
  const v = numbersIn('It made 1,234.5 SOL, peaked at $892k and $1.2M, 64.92% of supply').map(x => x.v);
  assert.deepEqual(v, [1234.5, 892000, 1200000, 64.92]);
});

test('wallet addresses and signatures are not read as numbers', () => {
  const v = numbersIn('Funded by Df8CJQR7fUTYAQSQwtsgUDs5b6JWNULzwhJJXDCJkdya with 24.73 SOL').map(x => x.v);
  assert.deepEqual(v, [24.73]);
});

test('a memo number not in the facts is flagged', () => {
  const facts = { findings: [{ text: 'The group made 486.2 SOL from 90 wallets, 64.92% of supply.' }] };
  assert.deepEqual(ungroundedNumbers('90 wallets made 486.2 SOL and held 64.92%.', facts), []);
  assert.deepEqual(ungroundedNumbers('90 wallets made 486 SOL.', facts), []); // rounding of a fact is fine
  assert.deepEqual(ungroundedNumbers('90 wallets made 520 SOL, about $36,000.', facts), ['520', '36,000']);
});

test('template memo takes the first sentence of the key findings', () => {
  const c = {
    token: { name: 'pup', symbol: 'pup' }, verdict: { label: 'Coordinated rug' },
    findings: [
      { id: 'operator_group', text: '174 wallets were funded by one source. Why this level: relays.' },
      { id: 'hidden_trades', text: 'Not in the memo.' },
      { id: 'dump_0', text: 'At 17:50:09 UTC 75 wallets sold 15.2% of the supply for 298.3 SOL. 64 of them are in the group.' },
    ],
    limits: ['Exchange-funded wallets cannot be linked.'],
  };
  assert.equal(templateMemo(c), 'pup (pup): Coordinated rug. 174 wallets were funded by one source.\n\nAt 17:50:09 UTC 75 wallets sold 15.2% of the supply for 298.3 SOL.\n\nWhat this cannot show: Exchange-funded wallets cannot be linked.');
});
