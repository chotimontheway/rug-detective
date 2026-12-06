import test from 'node:test';
import assert from 'node:assert/strict';
import { decode, inflowTo, outflowsFrom, creationOf, pageRange, gtfaUnsupported } from '../src/solana.mjs';
import { feeClaimOf, FEE_LOGS } from '../src/engine/trace.mjs';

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

// Two transactions of QC (3v1zS9g7Uzt32tTmt6rPcH2abumx6U1S3RdhRGcUpump) cut from the RPC cache down to
// the fields decode() reads: the create transaction and the dev's first creator fee claim.
const QC = '3v1zS9g7Uzt32tTmt6rPcH2abumx6U1S3RdhRGcUpump';
const QC_DEV = 'H8MNVAcjA9tXwqQhoddNgAqM33DzyKFA2Dvrd63QvuAz';
const QC_CREATE = {"slot":477006633,"blockTime":1796308566,"transaction":{"signatures":["29AoVmC5KEyzbf9wVSdZbhihfjAuuDjTKnLEZ8iSE7pP9Bj2dExX6hR148jUgk9W3paV95renscq3J4Zi8C4sUcs"],"message":{"accountKeys":[{"pubkey":"H8MNVAcjA9tXwqQhoddNgAqM33DzyKFA2Dvrd63QvuAz","signer":true},{"pubkey":"3v1zS9g7Uzt32tTmt6rPcH2abumx6U1S3RdhRGcUpump","signer":true},{"pubkey":"moon7fwyajcVstMoBnVy7UBcTx87SBtNoGGAaH2Cb8V","signer":false},{"pubkey":"3XAQ61o1GBkmazJHvmkb9LFzu16cpwAPxDJb6ezBSS78","signer":false},{"pubkey":"9nLxv5CFrLnSZDW8rYYhWVccU5nwPgFBUFZdr2DEv8aN","signer":false},{"pubkey":"J7D4cjctWEWE5pTupRfzwJuZ3TVwPfk4fJrhmJex8PYD","signer":false},{"pubkey":"HSpWNtWoTfJ5JSFWQJzz59Fj3LC7DJpCYpgAs2Xcx1zg","signer":false},{"pubkey":"8mWdUVmJTEEnMVvNyXF2WCvVNXK8zvnH5qjzMU2zAK9b","signer":false},{"pubkey":"2AiwtN8E5cGi6yDYXnPjGsc8s8w8yTErhrznYGpfioof","signer":false},{"pubkey":"EAN7utdjyxhKVaqA69DRyxW5ffBhnidRZfifmfhwUgPm","signer":false},{"pubkey":"56QzcwAixYFEn2eaHcVVzqJPXisK3ATtLMKp2wV4s3nA","signer":false},{"pubkey":"8iSpW5MGwm1WjJW9ZcV8tzqsRFjN9rpQq7xnqZw4JD1g","signer":false},{"pubkey":"11111111111111111111111111111111","signer":false},{"pubkey":"6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P","signer":false},{"pubkey":"ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL","signer":false},{"pubkey":"8tu4qpqYGb1d5aEzvMT4rP1cQ457WTpgh4kdvv7f1N2E","signer":false},{"pubkey":"uxtoRPdPjRekYmxs1uUqVRZWh38iqonc9KgPuZXPeSY","signer":false},{"pubkey":"MAyhSmzXzV1pTf7LsNkrNwkWKTo4ougAJ1PPg47MD4e","signer":false},{"pubkey":"BwWK17cbHxwWBKZkUYvzxLcNQ1YVyaFezduWbtm2de6s","signer":false},{"pubkey":"Hq2wp8uJ9jCPsYgNHex8RtqdvMPfVGoYwjvF1ATiwn2Y","signer":false},{"pubkey":"pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ","signer":false},{"pubkey":"9M4giFFMxmFGXtc3feFzRai56WbBqehoSeRE5GK7gf7","signer":false},{"pubkey":"TSLvdd1pWpHVjahSpsvCXUbgwsL3JAcvokwaKt1eokM","signer":false},{"pubkey":"4wTV1YmiEkRvAtNtsSGPtUrqRYQMe5SKy2uB4Jjaxnjf","signer":false},{"pubkey":"TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb","signer":false},{"pubkey":"13ec7XdrjF3h3YcqBTFDSReRcUFwbCnJaAQspM4j6DDJ","signer":false},{"pubkey":"Ce6TQqeHC9p8KetsN6JsjHK7UTZk7nasjjnr7XxXp9F1","signer":false},{"pubkey":"So11111111111111111111111111111111111111112","signer":false},{"pubkey":"TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA","signer":false},{"pubkey":"8Wf5TiAheLUqBrKXeYg2JtAFFMWtKdG2BSFgqUcPVwTt","signer":false}]}},"meta":{"preBalances":[1999000000,0,17872157027,0,0,0,0,0,0,767414502,0,0,1,9923759947,3388612899,0,1092828945210,11149834,78225359677825,17016138,6046721,2044202443,1020235882,4089924191,75027702,3104160,168261611,1937890383627,240230698,37292293],"postBalances":[929612320,2656840,17922157027,989351040,1513840,0,0,0,1513840,772105861,3613203,1346200,1,9923759947,3388612899,0,1092838945210,11149834,78225359677825,17016138,6046721,2048893801,1020235882,4089924191,75027702,3104160,168261611,1937890383627,240230698,37292293],"preTokenBalances":[],"postTokenBalances":[{"accountIndex":4,"owner":"3XAQ61o1GBkmazJHvmkb9LFzu16cpwAPxDJb6ezBSS78","mint":"3v1zS9g7Uzt32tTmt6rPcH2abumx6U1S3RdhRGcUpump","uiTokenAmount":{"amount":"965800796879382","decimals":6}},{"accountIndex":8,"owner":"H8MNVAcjA9tXwqQhoddNgAqM33DzyKFA2Dvrd63QvuAz","mint":"3v1zS9g7Uzt32tTmt6rPcH2abumx6U1S3RdhRGcUpump","uiTokenAmount":{"amount":"34199203120618","decimals":6}}],"logMessages":["Program log: Instruction: CreateV2","Program log: Instruction: InitializeMint2","Program log: Instruction: GetAccountDataSize","Program log: Instruction: InitializeImmutableOwner","Program log: Instruction: InitializeAccount3","Program log: Instruction: MintTo","Program log: Instruction: SetAuthority","Program log: Instruction: ExtendAccount","Program log: Instruction: GetAccountDataSize","Program log: Instruction: InitializeImmutableOwner","Program log: Instruction: InitializeAccount3","Program log: Instruction: BuyExactSolIn","Program log: Instruction: GetFeesWithQuoteMint","Program log: Instruction: TransferChecked"]}};
const QC_CLAIM = {"slot":477019038,"blockTime":1796311230,"transaction":{"signatures":["5aLXWiQCQDN4ejNYd84NqYs4YNSjNkXBiwUKMDsjZtDMyAbuaQD38N3fSL626W6QcLb2nmCFb44f3zd6NvC4dU4Z"],"message":{"accountKeys":[{"pubkey":"H8MNVAcjA9tXwqQhoddNgAqM33DzyKFA2Dvrd63QvuAz","signer":true},{"pubkey":"56QzcwAixYFEn2eaHcVVzqJPXisK3ATtLMKp2wV4s3nA","signer":false},{"pubkey":"97VESeN5s5iedYUeAhEkyBNqLAY9Bdx83F3v8fr7wfdP","signer":false},{"pubkey":"AQ1UgBcLQeEMGP5cLp8RBVrJjcV1sVAbwt1pT3K2AeZ4","signer":false},{"pubkey":"ComputeBudget111111111111111111111111111111","signer":false},{"pubkey":"6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P","signer":false},{"pubkey":"11111111111111111111111111111111","signer":false},{"pubkey":"Ce6TQqeHC9p8KetsN6JsjHK7UTZk7nasjjnr7XxXp9F1","signer":false},{"pubkey":"ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL","signer":false},{"pubkey":"7QHVN4bY9wEhAfEbR2Lz1BQqtBcLmm8sfmzW4nYPcv7r","signer":false},{"pubkey":"So11111111111111111111111111111111111111112","signer":false},{"pubkey":"TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA","signer":false},{"pubkey":"pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA","signer":false},{"pubkey":"GS4CU59F31iL7aR2Q8zVS8DRrcRnXX1yjQ66TqNVQnaR","signer":false}]}},"meta":{"preBalances":[829433383,2223035422,0,0,1,9923759947,1,168261611,3388612899,0,1937920563195,240230698,1261734271,4641093],"postBalances":[3050225125,650240,1488440,0,1,9923759947,1,168261611,3388612899,0,1937920563195,240230698,1261734271,4641093],"preTokenBalances":[],"postTokenBalances":[{"accountIndex":2,"owner":"7QHVN4bY9wEhAfEbR2Lz1BQqtBcLmm8sfmzW4nYPcv7r","mint":"So11111111111111111111111111111111111111112","uiTokenAmount":{"amount":"0","decimals":9}}],"logMessages":["Program log: Instruction: CollectCreatorFee","Program log: Instruction: CollectCoinCreatorFee"]}};

test('the create transaction gives the creator, its slot and time (QC)', () => {
  const c = creationOf(QC_CREATE, QC);
  assert.equal(c.creator, QC_DEV);
  assert.equal(c.sig, '29AoVmC5KEyzbf9wVSdZbhihfjAuuDjTKnLEZ8iSE7pP9Bj2dExX6hR148jUgk9W3paV95renscq3J4Zi8C4sUcs');
  assert.equal(c.slot, 477006633);
  assert.equal(c.t, 1796308566);
  assert.equal(c.mintSigned, true);
  assert.equal(c.pump, true, 'created by the pump.fun program');
});

test('a transaction without a create instruction or the mint as signer is not a creation', () => {
  assert.equal(creationOf(QC_CLAIM, QC), null);
});

test('a creator fee claim is the SOL the claimer gained in a fee instruction (QC)', () => {
  const d = decode(QC_CLAIM);
  assert.ok(d.logs.some(l => FEE_LOGS.test(l)));
  const c = feeClaimOf(d, QC_DEV);
  assert.ok(Math.abs(c.sol - 2.220791742) < 1e-6, String(c.sol));
  assert.equal(c.time, 1796311230);
  assert.equal(feeClaimOf(d, 'SomeoneElse'), null);
  // the create transaction is not a claim even though the dev's balance changed
  assert.equal(feeClaimOf(decode(QC_CREATE), QC_DEV), null);
});

// A range is read in pages of 100 up to a cap; complete only when it was read to its end
const pages = list => { let i = 0; return async token => { const p = list[i++]; if (p === undefined) throw new Error('read past the last page'); return p; }; };
const page = (n, next) => ({ data: Array.from({ length: n }, (_, k) => ({ k })), paginationToken: next });

test('a range read to a short page is complete', async () => {
  const r = await pageRange(pages([page(100, 't1'), page(20, 't2')]), { maxPages: 5, limit: 100 });
  assert.equal(r.txs.length, 120);
  assert.equal(r.complete, true);
  assert.equal(r.pages, 2);
});

test('a full page without a next token ends the range', async () => {
  const r = await pageRange(pages([page(100, null)]), { maxPages: 5, limit: 100 });
  assert.equal(r.complete, true);
});

test('a range that hits the page cap is not complete', async () => {
  const r = await pageRange(pages([page(100, 'a'), page(100, 'b'), page(100, 'c')]), { maxPages: 3, limit: 100 });
  assert.equal(r.txs.length, 300);
  assert.equal(r.complete, false);
  assert.equal(r.failed, false);
});

test('a read that breaks off is incomplete and marked failed; a failed first page asks for the fallback', async () => {
  const r = await pageRange(pages([page(100, 'a'), null]), { maxPages: 5, limit: 100 });
  assert.equal(r.complete, false);
  assert.equal(r.failed, true);
  assert.equal(await pageRange(pages([null]), { maxPages: 5, limit: 100 }), null);
});

test('only a definite unsupported-method answer turns getTransactionsForAddress off', () => {
  assert.equal(gtfaUnsupported(Object.assign(new Error('helius getTransactionsForAddress: Method not found'), { code: -32601 })), true);
  assert.equal(gtfaUnsupported(new Error('helius getTransactionsForAddress: this method requires a paid plan')), true);
  // a timeout, rate limit or server error is a failure of that one call
  assert.equal(gtfaUnsupported(new Error('helius getTransactionsForAddress: failed after retries')), false);
  assert.equal(gtfaUnsupported(Object.assign(new Error('helius getTransactionsForAddress: Internal error'), { code: -32603 })), false);
  assert.equal(gtfaUnsupported(new Error('unexpected result shape')), false);
});

// Section: Part 1 audit fixes: multi-signer outflows, fee vault payouts, full history

import { historyResult } from '../src/solana.mjs';

const sysTransfer = (source, destination, lamports) => ({ program: 'system', programId: '11111111111111111111111111111111', parsed: { type: 'transfer', info: { source, destination, lamports } } });

test('QTERM G8: in a swap six wallets paid into, each signer sent only its own transfer, not the pool vault\'s whole gain', () => {
  // 3CHeFYWBQLETGamYgv8BfhHg5VMr7bA8axb89dPYZX2SGD1FcUsFKKukhgLN4BoSVDUbDUBmh82WkV17AhpBKDPL, cut down
  const DH = 'DHr6UAXDTjY7rwdqWZy6c6mPWzeHs94btnbbNQ3v1qRr', GP = 'gP9rFwXWk6imyzeCQ3HGFjSUam1H7aMrmrUBJU46PwH', K8 = '8KqruPiEAxr8prTSVkP14XG95WAVwpgey1nndpZEY4wW';
  const VAULT = '5qk7fzUy9SYi2oHBDHXvmPuLNaxCvkjMck1g1c1dq9NK', POOL = 'B5EwJVDuAauzUEEdwvbuXzbFFgEYnUqqS37TUM1c4PQA';
  const t = tx({ keys: [DH, GP, K8, VAULT], signers: [DH, GP, K8], pre: [254e9, 44e9, 42e9, 7638e9], post: [254e9 - 10.0026e9, 43e9, 41e9, 7638e9 + 12.0001e9],
    preTok: [{ accountIndex: 3, owner: POOL, mint: 'So11111111111111111111111111111111111111112', uiTokenAmount: { amount: '7638000000000', decimals: 9 } }],
    postTok: [{ accountIndex: 3, owner: POOL, mint: 'So11111111111111111111111111111111111111112', uiTokenAmount: { amount: '7650000100000', decimals: 9 } }] });
  t.transaction.message.instructions = [sysTransfer(K8, DH, 1e9), sysTransfer(GP, DH, 1e9)];
  const d = decode(t);
  assert.deepEqual(outflowsFrom(d, K8).map(o => [o.to, o.sol]), [[DH, 1]]);
  assert.deepEqual(outflowsFrom(d, GP).map(o => [o.to, o.sol]), [[DH, 1]]);
  assert.equal(d.owners[VAULT], POOL);
  // a single payer still sends to every account that gained, and a token account counts as its owner
  const one = decode(tx({ keys: ['W', 'WSOLACC'], pre: [5e9, 2e6], post: [3e9 - 5000, 2.002e9],
    preTok: [{ accountIndex: 1, owner: 'OWNER', mint: 'So11111111111111111111111111111111111111112', uiTokenAmount: { amount: '0', decimals: 9 } }],
    postTok: [{ accountIndex: 1, owner: 'OWNER', mint: 'So11111111111111111111111111111111111111112', uiTokenAmount: { amount: '2000000000', decimals: 9 } }] }));
  assert.deepEqual(outflowsFrom(one, 'W').map(o => [o.to, o.sol]), [['OWNER', 2]]);
});

test('QROK: a creator fee collect is what the fee vaults paid out, also when the dev passed it on in the same transaction', () => {
  // 5cq1AaQAiSK2Emk8ATpbosycNqLeupBQ2YD1422eZ2qK92w4aEPH7zCcHGt5Wtn97TTf9mi128wmPjQY9wrGy21U, cut down
  const DEV = 'EGGuvXireJ5CVbpBpkAFNFeo3x9yBG16P6ztQGcrYP9n', C8 = 'C8DSPJZUB8J7nVh1E8GCC22ZErk16PhZY13snLfUoYr6';
  const V1 = '4XFo1bL16b79r6KGdb36AT2dZYEiQB7Zb35DnDz6VTGU', V2 = 'GfHoWfzKb5YVvg2vduSjj3QQ74roLMJau2pG9Mh8sj4r', AUTH = '4hZGnBPKjva6byAKSmygnB4JbpFb1bmv2aYYpnWwPUeX';
  const t = tx({ keys: [DEV, V1, C8, V2], pre: [9995000, 95297389290, 0, 255666318], post: [9995000 + 17793359, 95297389290 - 95295900850, 95533118569, 255666318 - 255016078],
    preTok: [{ accountIndex: 1, owner: AUTH, mint: 'So11111111111111111111111111111111111111112', uiTokenAmount: { amount: '95295900850', decimals: 9 } }],
    postTok: [{ accountIndex: 1, owner: AUTH, mint: 'So11111111111111111111111111111111111111112', uiTokenAmount: { amount: '0', decimals: 9 } }],
    logs: ['Program log: Instruction: CollectCreatorFee', 'Program log: Instruction: CollectCoinCreatorFee'] });
  t.transaction.message.instructions = [sysTransfer(DEV, C8, 95533118569)];
  const c = feeClaimOf(decode(t), DEV);
  // the claim is the dev's gain plus what it sent on (the 5000 lamport fee aside), up to the vaults' payout
  assert.ok(Math.abs(c.sol - 95.550916928) < 1e-5, String(c.sol));
  assert.ok(Math.abs(c.paidOut - 95.550916928) < 1e-6);
  assert.ok(Math.abs(c.kept - 0.017793359) < 1e-9);
  assert.deepEqual(c.forwarded.map(f => [f.to, Math.round(f.sol * 1e9)]), [[C8, 95533118569]]);
  // without the transfer out, the claim stays what the dev gained (a payout to others is not the dev's)
  const t2 = structuredClone(t); t2.transaction.message.instructions = [];
  assert.ok(Math.abs(feeClaimOf(decode(t2), DEV).sol - 0.017793359) < 1e-9);
  // a fee distribution the dev signed pays every shareholder: only the dev's gain is its claim
  const t3 = structuredClone(t); t3.meta.logMessages = ['Program log: Instruction: DistributeCreatorFees'];
  assert.ok(Math.abs(feeClaimOf(decode(t3), DEV).sol - 0.017793359) < 1e-9);
});

test('QTERM dev: a read that reached the end but holds 8 of 10 earlier transactions is not the full history', () => {
  const txs = Array.from({ length: 8 }, (_, i) => ({ i }));
  assert.deepEqual([historyResult(txs, true, 10).exhausted, historyResult(txs, true, 10).ended], [false, true]);
  assert.equal(historyResult(txs, true, 8).exhausted, true);
  assert.equal(historyResult(txs, false, 12).exhausted, false);
});

// Section: part 2: outflows by address, the dev's earlier launches

import { followOuts, MAX_OUT_TRANSFERS, createArgs, launchOf, launchesBefore, base58Encode, DEV_BEFORE_PAGES } from '../src/engine/trace.mjs';

test('QROK dev: outflows are grouped by address; 109 transfers to one address are one out with their count and total', async () => {
  const C8DS = 'C8DSPJZUB8J7nVh1E8GCC22ZErk16PhZY13snLfUoYr6';
  const outs = [];
  for (let i = 0; i < 109; i++) outs.push({ to: C8DS, sol: i === 50 ? 40 : 31.0001, time: 2000 + i, sig: 'c' + String(i).padStart(3, '0'), slot: 500 + i });
  outs.push({ to: 'BIG1', sol: 200, time: 1500, sig: 'b1', slot: 400 }, { to: 'BIG2', sol: 150, time: 1600, sig: 'b2', slot: 410 }, { to: 'SMALL', sol: 0.04, time: 1700, sig: 's1', slot: 420 });
  const asked = [];
  const downstream = async o => { asked.push(o.sig); return { dest: o.to, relays: [], destSig: o.sig, destSlot: o.slot, destTime: o.time }; };
  const res = await followOuts(outs, {}, null, { downstream });
  // the three addresses that got the most, in time order; each followed once, from its largest transfer
  assert.deepEqual(res.map(o => o.to), ['BIG1', 'BIG2', C8DS]);
  assert.deepEqual(asked.sort(), ['b1', 'b2', 'c050']);
  const c = res[2];
  assert.equal(c.count, 109);
  assert.equal(Math.round(c.totalSol * 1000) / 1000, Math.round((108 * 31.0001 + 40) * 1000) / 1000);
  assert.deepEqual([c.sig, c.sol, c.time, c.lastTime, c.dest, c.relays.length], ['c000', 31.0001, 2000, 2108, C8DS, 0]);
  assert.equal(c.transfers.length, 109);
  assert.ok(MAX_OUT_TRANSFERS >= 109);
  // a single transfer stays as it was
  assert.equal(res[0].count, undefined);
  assert.equal(res[0].sol, 200);
  // a transfer that went on through a relay is that transfer, with the relay walk
  const relayed = await followOuts([{ to: 'R', sol: 5, time: 10, sig: 'r1', slot: 1 }, { to: 'R', sol: 1, time: 20, sig: 'r2', slot: 2 }], {}, null,
    { downstream: async o => ({ dest: 'END', relays: [{ relay: 'R' }], destSig: 'e1', destSlot: 3, destTime: 30 }) });
  assert.deepEqual(relayed.map(o => [o.sig, o.dest, o.count]), [['r1', 'END', undefined]]);
});

// pump.fun create arguments: discriminator, then name, symbol and uri as u32 length-prefixed strings
const createData = (name, symbol, disc = '181ec828051c0777') => {
  const str = s => { const b = Buffer.from(s, 'utf8'); const n = Buffer.alloc(4); n.writeUInt32LE(b.length); return Buffer.concat([n, b]); };
  return base58Encode(Buffer.concat([Buffer.from(disc, 'hex'), str(name), str(symbol), str('https://ipfs.io/ipfs/x')]));
};

test('the name and ticker of a pump.fun create are read from its instruction', () => {
  assert.deepEqual(createArgs(createData('Quantum Grok', 'QROK')), { name: 'Quantum Grok', symbol: 'QROK' });
  assert.deepEqual(createArgs(createData('Blep', 'BLEP', 'd6904cec5f8b31b4')), { name: 'Blep', symbol: 'BLEP' });
  assert.equal(createArgs(createData('Quantum Grok', 'QROK', '0000000000000000')), null);
  assert.equal(createArgs('not base58 0OIl'), null);
  const keys = [['DEV', true], ['NEWMINT', true], ['6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P', false]].map(([pubkey, signer]) => ({ pubkey, signer }));
  const t = { slot: 5, blockTime: 50, transaction: { signatures: ['cr'], message: { accountKeys: keys, instructions: [{ programId: '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P', data: createData('Quantum Grok', 'QROK') }] } }, meta: { logMessages: ['Program log: Instruction: Create'] } };
  assert.deepEqual(launchOf(t, 'DEV'), { mint: 'NEWMINT', sig: 'cr', slot: 5, time: 50, name: 'Quantum Grok', symbol: 'QROK' });
});

test('QROK: the dev\'s launches before the create come from one bounded read of its earlier history, oldest first', async () => {
  const keys = mint => [['DEV', true], [mint, true], ['6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P', false]].map(([pubkey, signer]) => ({ pubkey, signer }));
  const create = (mint, sym, t) => ({ slot: t, blockTime: t, transaction: { signatures: ['c' + mint], message: { accountKeys: keys(mint), instructions: [{ programId: '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P', data: createData(sym, sym) }] } }, meta: { logMessages: ['Program log: Instruction: Create'] } });
  const plain = { slot: 7, blockTime: 7, transaction: { signatures: ['p'], message: { accountKeys: [{ pubkey: 'DEV', signer: true }] } }, meta: { logMessages: [] } };
  let asked = null;
  const historyBefore = async (w, o) => { asked = [w, o]; return { txs: [create('M3', 'QROK', 300), plain, create('M1', 'AAA', 100), create('LATE', 'X', 999)], complete: true, pages: 1 }; };
  const r = await launchesBefore('DEV', { sig: 'CREATE', slot: 400, t: 400 }, { deps: { historyBefore } });
  assert.deepEqual(asked, ['DEV', { sig: 'CREATE', slot: 400, maxPages: DEV_BEFORE_PAGES, limit: 100 }]);
  assert.equal(DEV_BEFORE_PAGES, 10);
  assert.deepEqual(r.creates.map(c => [c.mint, c.symbol]), [['M1', 'AAA'], ['M3', 'QROK']]);
  assert.deepEqual([r.txsRead, r.complete, r.pages], [4, true, 1]);
});

import { nextLaunch } from '../src/engine/trace.mjs';
test('QROK dev: what it sent after launching its next token is summed apart from what it sent before', async () => {
  const creates = [{ mint: 'NEXT2', sig: 'n2', time: 900 }, { mint: 'THIS', sig: 't', time: 100 }, { mint: 'NEXT1', sig: 'n1', time: 700 }];
  assert.deepEqual(nextLaunch(creates, 'THIS'), { mint: 'NEXT1', sig: 'n1', time: 700 });
  assert.equal(nextLaunch([{ mint: 'THIS', sig: 't', time: 100 }], 'THIS'), null);
  assert.equal(nextLaunch([], 'THIS'), null);
  // 109 transfers to C8DS during the sells, 76 after the next launch: two outs to the same address
  const outs = [];
  for (let i = 0; i < 109; i++) outs.push({ to: 'C8DS', sol: 31, time: 1000 + i, sig: 'a' + String(i).padStart(3, '0'), slot: 10 + i });
  for (let i = 0; i < 76; i++) outs.push({ to: 'C8DS', sol: 24, time: 5000 + i, sig: 'b' + String(i).padStart(3, '0'), slot: 500 + i });
  const res = await followOuts(outs, {}, null, { downstream: async o => ({ dest: o.to, relays: [], destSig: o.sig, destSlot: o.slot, destTime: o.time }) }, { split: { time: 4000, sig: 'n1', mint: 'NEXT1' } });
  assert.deepEqual(res.map(o => [o.to, o.count, o.totalSol, o.afterLaunch?.mint ?? null]), [['C8DS', 109, 109 * 31, null], ['C8DS', 76, 76 * 24, 'NEXT1']]);
});

// part 3 fixes

test('QTERM 3CHeFY: a transfer to a wallet that signed the same transaction is marked toSigned', () => {
  const DH = 'DHr6UAXDTjY7rwdqWZy6c6mPWzeHs94btnbbNQ3v1qRr', K8 = '8KqruPiEAxr8prTSVkP14XG95WAVwpgey1nndpZEY4wW', GP = 'gP9rFwXWk6imyzeCQ3HGFjSUam1H7aMrmrUBJU46PwH';
  const t = tx({ keys: [DH, GP, K8, 'OUT'], signers: [DH, GP, K8], pre: [254e9, 44e9, 42e9, 0], post: [254e9 + 1.5e9, 43e9, 41e9, 0.5e9] });
  t.transaction.message.instructions = [sysTransfer(K8, DH, 1e9), sysTransfer(GP, DH, 1e9), sysTransfer(DH, 'OUT', 0.5e9)];
  const d = decode(t);
  assert.deepEqual(outflowsFrom(d, K8).map(o => [o.to, o.toSigned]), [[DH, true]]);
  // a receiver that did not sign is a plain out
  const plain = decode(tx({ keys: [K8, 'OUT'], pre: [42e9, 0], post: [41e9 - 5000, 1e9] }));
  assert.deepEqual(outflowsFrom(plain, K8).map(o => [o.to, o.toSigned]), [['OUT', undefined]]);
});

test('followOuts keeps toSigned on outs and transfers, and says when the transfer list was cut', async () => {
  const outs = Array.from({ length: MAX_OUT_TRANSFERS + 5 }, (_, i) => ({ to: 'D', sol: 1, time: 100 + i, sig: 'd' + String(i).padStart(3, '0'), slot: 10 + i, ...(i === 0 ? { toSigned: true } : {}) }));
  outs.push({ to: 'S', sol: 2, time: 50, sig: 's1', slot: 5, toSigned: true });
  const res = await followOuts(outs, {}, null, { downstream: async o => ({ dest: o.to, relays: [], destSig: o.sig, destSlot: o.slot, destTime: o.time }) });
  const d = res.find(o => o.to === 'D'), s = res.find(o => o.to === 'S');
  assert.deepEqual([d.count, d.transfers.length, d.transfersCut, d.transfers[0].toSigned, d.transfers[1].toSigned], [MAX_OUT_TRANSFERS + 5, MAX_OUT_TRANSFERS, true, true, undefined]);
  assert.equal(s.toSigned, true);
  // a list that fits is not marked
  const small = await followOuts(outs.slice(0, 3), {}, null, { downstream: async o => ({ dest: o.to, relays: [], destSig: o.sig, destSlot: o.slot, destTime: o.time }) });
  assert.equal(small[0].transfersCut, undefined);
});

test('a Jito tip paid out of a collect is no fee passed on', () => {
  // the QROK collect, with a 0.02 SOL tip to a Jito tip account beside the forward to C8DS
  const DEV = 'EGGuvXireJ5CVbpBpkAFNFeo3x9yBG16P6ztQGcrYP9n', C8 = 'C8DSPJZUB8J7nVh1E8GCC22ZErk16PhZY13snLfUoYr6', TIP = '96gYZGLnJYVFmbjzopPSU6QiEV5fGqZNyN9nmNhvrZU5';
  const V1 = '4XFo1bL16b79r6KGdb36AT2dZYEiQB7Zb35DnDz6VTGU', AUTH = '4hZGnBPKjva6byAKSmygnB4JbpFb1bmv2aYYpnWwPUeX';
  const t = tx({ keys: [DEV, V1, C8, TIP], pre: [9995000, 95297389290, 0, 1e9], post: [9995000 + 17793359 - 20000000, 95297389290 - 95295900850, 95533118569 - 20000000, 1e9 + 20000000],
    preTok: [{ accountIndex: 1, owner: AUTH, mint: 'So11111111111111111111111111111111111111112', uiTokenAmount: { amount: '95295900850', decimals: 9 } }],
    postTok: [{ accountIndex: 1, owner: AUTH, mint: 'So11111111111111111111111111111111111111112', uiTokenAmount: { amount: '0', decimals: 9 } }],
    logs: ['Program log: Instruction: CollectCreatorFee'] });
  t.transaction.message.instructions = [sysTransfer(DEV, C8, 95513118569), sysTransfer(DEV, TIP, 20000000)];
  const c = feeClaimOf(decode(t), DEV);
  assert.deepEqual(c.forwarded.map(f => f.to), [C8]);
});
