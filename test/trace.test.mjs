import test from 'node:test';
import assert from 'node:assert/strict';
import { decode, inflowTo, outflowsFrom } from '../src/solana.mjs';

// minimal jsonParsed transaction
function tx({ keys, signers = [keys[0]], pre, post, preTok = [], postTok = [], logs = [] }) {
  return {
    slot: 1, blockTime: 1000,
    transaction: { signatures: ['S1'], message: { accountKeys: keys.map(k => ({ pubkey: k, signer: signers.includes(k) })) } },
    meta: { fee: 5000, preBalances: pre, postBalances: post, preTokenBalances: preTok, postTokenBalances: postTok, logMessages: logs },
  };
}

test('a plain SOL transfer is an inflow for the receiver and an outflow for the sender', () => {
  const d = decode(tx({ keys: ['HUB', 'W', 'Sys'], pre: [10e9, 0, 1], post: [7.999995e9, 2e9, 1] }));
  const inf = inflowTo(d, 'W');
  assert.equal(inf.from, 'HUB');
  assert.equal(inf.sol, 2);
  const outs = outflowsFrom(d, 'HUB');
  assert.equal(outs.length, 1);
  assert.equal(outs[0].to, 'W');
});

test('a swap (token balance change) is not counted as funding', () => {
  const d = decode(tx({
    keys: ['POOL', 'W'], signers: ['POOL'], pre: [10e9, 0], post: [8e9, 2e9],
    preTok: [{ accountIndex: 5, owner: 'W', mint: 'M', uiTokenAmount: { amount: '1000', decimals: 6 } }],
    postTok: [{ accountIndex: 5, owner: 'W', mint: 'M', uiTokenAmount: { amount: '0', decimals: 6 } }],
  }));
  assert.equal(inflowTo(d, 'W'), null);
  assert.equal(d.tokDelta.W, undefined); // mint filter not given
});

test('SOL paid out by a program account that did not sign is not funding', () => {
  // pump.fun DistributeFeeToHolders: a crank signs, a program-derived vault pays many holders
  const d = decode(tx({ keys: ['CRANK', 'VAULT', 'W', 'W2'], signers: ['CRANK'], pre: [1e9, 5e9, 0, 0], post: [0.999995e9, 4.9e9, 0.06e9, 0.04e9], logs: ['Program log: Instruction: DistributeFeeToHolders'] }));
  assert.equal(inflowTo(d, 'W'), null);
  assert.equal(inflowTo(d, 'W2'), null);
});

test('token deltas for a mint are summed per owner', () => {
  const d = decode(tx({
    keys: ['W', 'POOL'], pre: [1e9, 0], post: [0.5e9, 0.5e9],
    preTok: [{ accountIndex: 2, owner: 'W', mint: 'M', uiTokenAmount: { amount: '0', decimals: 6 } }],
    postTok: [{ accountIndex: 2, owner: 'W', mint: 'M', uiTokenAmount: { amount: '2500000', decimals: 6 } }],
  }), 'M');
  assert.equal(d.tokDelta.W, 2.5);
  assert.ok(d.tokChanged.has('W'));
});
