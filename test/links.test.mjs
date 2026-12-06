import test from 'node:test';
import assert from 'node:assert/strict';
import {
  txRecord, observe, seenRecords, cosignPairs, cosignLink, tokenTransfers, transferLink,
  delegateMoves, confirmDelegates, delegateLinks, findBundles, gradeAdjacent, checkOversells, MIN_TRANSFER_SHARE,
} from '../src/engine/links.mjs';
import { newContext } from '../src/engine/context.mjs';

// Two PLATO (DpcJdsauLci4kakFX5E5C7bisptCoMVmpch3weJFpump) transactions cut from the RPC cache down to
// what txRecord reads: the transaction the creator and two top earners signed together (B1), and the
// buy of E7hh in which it approved GvwY as delegate of its token account (B3).
const PLATO = 'DpcJdsauLci4kakFX5E5C7bisptCoMVmpch3weJFpump';
const CREATOR = '29yFzeBZgxf5zqrAkKXwgZtQehRf4pL8WbV2nRJikbw8';
const GTNB = 'GTnbqqrYg8tv9gsievtfDGxMi9FVGikNu3HiSxb4Wukr';
const GG3S = 'Gg3ska7ScdMZX5nPgsM7wBfprRhNp6cuS2zuG7UFXcDv';
const E7HH = 'E7hhZy9v9v2WwPx72yf8gTYF5AcJoVaSWVuJ31tueN5C';
const GVWY = 'GvwYCrHPd4LGLQTTPw7jb4jtEhA4uNBs4nVS9FwqX2WH';
const COSIGN_TX = {"slot":476690572,"blockTime":1796240680,"transaction":{"signatures":["29Y85Auja5e1n5kPiYzcGZEfBF3EMSyvurBhHpja7wg7dP1XS27Eswa9iAwGYepDCZh4vggDhnxW6sjK9AyDevtw"],"message":{"accountKeys":[{"pubkey":"29yFzeBZgxf5zqrAkKXwgZtQehRf4pL8WbV2nRJikbw8","signer":true},{"pubkey":"GTnbqqrYg8tv9gsievtfDGxMi9FVGikNu3HiSxb4Wukr","signer":true},{"pubkey":"Gg3ska7ScdMZX5nPgsM7wBfprRhNp6cuS2zuG7UFXcDv","signer":true},{"pubkey":"moonXwpKwoVkMegt5Bc776cSW793X1irL5hHV1vJ3JA","signer":false}],"instructions":[]}},"meta":{"preTokenBalances":[],"postTokenBalances":[],"innerInstructions":[],"logMessages":["Program 11111111111111111111111111111111 invoke [1]","Program 11111111111111111111111111111111 invoke [1]","Program J7pourVwqP1VtRNBiFNqbdGxwkx7ta2LHAURURRRJqmd invoke [1]","Program 11111111111111111111111111111111 invoke [1]"]}};
const APPROVE_TX = {"slot":476692928,"blockTime":1796241187,"transaction":{"signatures":["3nzpvmo9Rph1bBTaiqpwsMtS1GjnWsAnB6uvdVrR1NfD3oKRwZoU2LN9sZoPjfdXcGDUW3fyFoELxXVr29aRPtX6"],"message":{"accountKeys":[{"pubkey":"E7hhZy9v9v2WwPx72yf8gTYF5AcJoVaSWVuJ31tueN5C","signer":true},{"pubkey":"5YxQFdt3Tr9zJLvkFccqXVUwhdTWJQc1fFg2YPbxvxeD","signer":false},{"pubkey":"6JKvgywimptLNsapocTcxtVtBbsNqNhm6uuWJ8HmrEka","signer":false},{"pubkey":"6rbj5af8dsjkDfXBkXpXuH8CFCNrZ9SLJsd8xUaNdbaj","signer":false},{"pubkey":"9viyFqR4w9j4SCGFeELXymajyJmXYHrKab8rpRmtU9yq","signer":false},{"pubkey":"ADaUMid9yfUytqMBgopwjb2DTLSokTSzL1zt6iGPaS49","signer":false},{"pubkey":"BTEkjm4dBDp4jDkGfXLUhttFLokxMXA1cj1s8xDEMQcM","signer":false},{"pubkey":"EAN7utdjyxhKVaqA69DRyxW5ffBhnidRZfifmfhwUgPm","signer":false},{"pubkey":"EECtNStSqneCNTpgc6nAV3k4snTu6shLUySgJQtrAasC","signer":false},{"pubkey":"11111111111111111111111111111111","signer":false},{"pubkey":"6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P","signer":false},{"pubkey":"L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95","signer":false},{"pubkey":"SysvarC1ock11111111111111111111111111111111","signer":false},{"pubkey":"TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb","signer":false},{"pubkey":"pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ","signer":false},{"pubkey":"4jQi2rgKRcfirzA4S5yeVU7vbPzMc5rKF78ptc9xT5i1","signer":false},{"pubkey":"4wTV1YmiEkRvAtNtsSGPtUrqRYQMe5SKy2uB4Jjaxnjf","signer":false},{"pubkey":"8Wf5TiAheLUqBrKXeYg2JtAFFMWtKdG2BSFgqUcPVwTt","signer":false},{"pubkey":"ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL","signer":false},{"pubkey":"Ce6TQqeHC9p8KetsN6JsjHK7UTZk7nasjjnr7XxXp9F1","signer":false},{"pubkey":"DpcJdsauLci4kakFX5E5C7bisptCoMVmpch3weJFpump","signer":false},{"pubkey":"EmU1uuF2ubcuWXsZqZMFKNzHtKUGPGtubyFj1Q1pjTZb","signer":false}],"instructions":[{"programId":"TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb","parsed":{"type":"approve","info":{"amount":"18446744073709551615","delegate":"GvwYCrHPd4LGLQTTPw7jb4jtEhA4uNBs4nVS9FwqX2WH","owner":"E7hhZy9v9v2WwPx72yf8gTYF5AcJoVaSWVuJ31tueN5C","source":"6JKvgywimptLNsapocTcxtVtBbsNqNhm6uuWJ8HmrEka"}}}]}},"meta":{"preTokenBalances":[{"accountIndex":8,"owner":"BTEkjm4dBDp4jDkGfXLUhttFLokxMXA1cj1s8xDEMQcM","mint":"DpcJdsauLci4kakFX5E5C7bisptCoMVmpch3weJFpump","uiTokenAmount":{"amount":"773659652814310","decimals":6}},{"accountIndex":21,"owner":"29yFzeBZgxf5zqrAkKXwgZtQehRf4pL8WbV2nRJikbw8","mint":"DpcJdsauLci4kakFX5E5C7bisptCoMVmpch3weJFpump","uiTokenAmount":{"amount":"97545454545454","decimals":6}}],"postTokenBalances":[{"accountIndex":2,"owner":"E7hhZy9v9v2WwPx72yf8gTYF5AcJoVaSWVuJ31tueN5C","mint":"DpcJdsauLci4kakFX5E5C7bisptCoMVmpch3weJFpump","uiTokenAmount":{"amount":"46753528763286","decimals":6}},{"accountIndex":8,"owner":"BTEkjm4dBDp4jDkGfXLUhttFLokxMXA1cj1s8xDEMQcM","mint":"DpcJdsauLci4kakFX5E5C7bisptCoMVmpch3weJFpump","uiTokenAmount":{"amount":"726906124051024","decimals":6}},{"accountIndex":21,"owner":"29yFzeBZgxf5zqrAkKXwgZtQehRf4pL8WbV2nRJikbw8","mint":"DpcJdsauLci4kakFX5E5C7bisptCoMVmpch3weJFpump","uiTokenAmount":{"amount":"97545454545454","decimals":6}}],"innerInstructions":[],"logMessages":["Program L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95 invoke [1]","Program L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95 invoke [1]","Program L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95 invoke [1]","Program ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL invoke [1]","Program 6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P invoke [1]","Program TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb invoke [1]","Program 11111111111111111111111111111111 invoke [1]"]}};

// a small synthetic transaction: signers, token balance moves of mint M and the programs it ran
const M = 'MINT';
let n = 0;
function tx({ signers, others = [], tok = [], programs = ['11111111111111111111111111111111'], slot = 100, t = 1000, ixs = [] }) {
  const keys = [...signers.map(k => ({ pubkey: k, signer: true })), ...others.map(k => ({ pubkey: k, signer: false }))];
  const pre = [], post = [];
  tok.forEach(([owner, before, after], i) => {
    keys.push({ pubkey: 'ATA_' + owner, signer: false });
    const idx = keys.length - 1;
    pre.push({ accountIndex: idx, owner, mint: M, uiTokenAmount: { amount: String(before * 1e6), decimals: 6 } });
    post.push({ accountIndex: idx, owner, mint: M, uiTokenAmount: { amount: String(after * 1e6), decimals: 6 } });
  });
  return {
    slot, blockTime: t,
    transaction: { signatures: ['T' + (++n)], message: { accountKeys: keys, instructions: ixs } },
    meta: { preTokenBalances: pre, postTokenBalances: post, innerInstructions: [], logMessages: programs.map(p => `Program ${p} invoke [1]`) },
  };
}
const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const PUMP = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';

// Section: B1 cosign

test('PLATO: the creator and two top earners signed one transaction: three proven cosign links', () => {
  const r = txRecord(COSIGN_TX, PLATO);
  assert.deepEqual(r.signers, [CREATOR, GTNB, GG3S]);
  assert.equal(r.feePayer, CREATOR);
  assert.deepEqual(r.tok, {});
  const traced = new Set([CREATOR, GTNB, GG3S]);
  const pairs = cosignPairs([r], w => traced.has(w));
  assert.equal(pairs.length, 3);
  const links = pairs.map(cosignLink);
  const withCreator = links.find(l => l.a === CREATOR && l.b === GTNB) || links.find(l => l.b === CREATOR && l.a === GTNB);
  assert.equal(withCreator.kind, 'cosign');
  assert.equal(withCreator.level, 'proven');
  assert.equal(withCreator.sig, '29Y85Auja5e1n5kPiYzcGZEfBF3EMSyvurBhHpja7wg7dP1XS27Eswa9iAwGYepDCZh4vggDhnxW6sjK9AyDevtw');
  assert.equal(withCreator.slot, 476690572);
  assert.match(withCreator.note, /\(3 signers in all\); 29yFzeBZgxf5zqrAkKXwgZtQehRf4pL8WbV2nRJikbw8 paid its fee/);
  for (const l of links) for (const k of ['kind', 'level', 'a', 'b', 'sig', 'slot', 't', 'note']) assert.ok(l[k] != null, k);
  // only traced wallets are linked: with GTnb alone traced there is no pair
  assert.equal(cosignPairs([r], w => w === GTNB).length, 0);
});

test('observe keeps one record per signature and drops transactions with nothing for the link rules', () => {
  const ctx = newContext(PLATO);
  observe(ctx, COSIGN_TX);
  observe(ctx, COSIGN_TX);
  observe(ctx, tx({ signers: ['ONE'] }));
  assert.equal(ctx.seen.size, 2);
  assert.equal(seenRecords(ctx).length, 1);
  // two transactions signed by the same pair count once, with the count
  const a = txRecord(tx({ signers: ['P', 'Q'], slot: 5 }), M), b = txRecord(tx({ signers: ['Q', 'P'], slot: 6 }), M);
  const p = cosignPairs([a, b], () => true);
  assert.equal(p.length, 1);
  assert.equal(p[0].count, 2);
  assert.equal(p[0].slot, 5);
  assert.match(cosignLink(p[0]).note, /They signed 2 transactions together\./);
});

// Section: B3 delegate

test('PLATO: E7hh approved GvwY as delegate in its buy; a GvwY sell of E7hh tokens confirms it', async () => {
  const r = txRecord(APPROVE_TX, PLATO);
  assert.deepEqual(r.approvals, [{ account: '6JKvgywimptLNsapocTcxtVtBbsNqNhm6uuWJ8HmrEka', owner: E7HH, delegate: GVWY }]);
  assert.ok(r.tok[E7HH] > 46.7e6 && r.tok[E7HH] < 46.8e6);
  const dm = delegateMoves([r], w => w === E7HH);
  assert.equal(dm.moves.length, 0); // E7hh signed its own buy
  assert.equal(dm.approvals.length, 1);
  assert.equal(dm.approvals[0].sig, '3nzpvmo9Rph1bBTaiqpwsMtS1GjnWsAnB6uvdVrR1NfD3oKRwZoU2LN9sZoPjfdXcGDUW3fyFoELxXVr29aRPtX6');
  // CoinGecko books the delegate's sell to the delegate (the signer); the transaction shows whose tokens fell
  const sell = tx({ signers: [GVWY], tok: [[E7HH, 46753528.763286, 0], ['CURVE', 0, 46753528.763286]], programs: [PUMP], slot: 476693000, t: 1796241200 });
  const rows = [
    { w: GVWY, side: 'sell', sig: sell.transaction.signatures[0], t: 1796241200, tok: 46753528.76 },
    { w: GVWY, side: 'sell', sig: 'BEFORE', t: 1796240000, tok: 5 }, // before the approval: not read
  ];
  const fetched = [];
  const moves = await confirmDelegates(dm.approvals.map(a => ({ ...a, sig: dm.approvals[0].sig })), rows, { mint: M, fetchTx: async s => { fetched.push(s); return s === sell.transaction.signatures[0] ? sell : null; } });
  assert.deepEqual(fetched, [sell.transaction.signatures[0]]);
  assert.equal(moves.length, 1);
  const [link] = delegateLinks(moves, { supply: 1e9 });
  assert.equal(link.kind, 'delegate');
  assert.equal(link.level, 'proven');
  assert.equal(link.a, GVWY);
  assert.equal(link.b, E7HH);
  assert.equal(link.approveSig, '3nzpvmo9Rph1bBTaiqpwsMtS1GjnWsAnB6uvdVrR1NfD3oKRwZoU2LN9sZoPjfdXcGDUW3fyFoELxXVr29aRPtX6');
  assert.match(link.note, /out of the token account of E7hhZy9v9v2WwPx72yf8gTYF5AcJoVaSWVuJ31tueN5C in 1 transaction that E7hhZy9v9v2WwPx72yf8gTYF5AcJoVaSWVuJ31tueN5C did not sign, after .* approved it as delegate/);
});

test('tokens that left a traced wallet in a transaction it did not sign are a delegate move', () => {
  const r = txRecord(tx({ signers: ['DEL'], tok: [['OWN', 100, 0], ['POOL', 0, 100]], programs: [PUMP] }), M);
  const { moves } = delegateMoves([r], w => w === 'OWN');
  assert.equal(moves.length, 1);
  assert.equal(moves[0].delegate, 'DEL');
  assert.equal(moves[0].tok, 100);
  // the owner signing it is an ordinary sell
  const own = txRecord(tx({ signers: ['OWN'], tok: [['OWN', 100, 0], ['POOL', 0, 100]], programs: [PUMP] }), M);
  assert.equal(delegateMoves([own], w => w === 'OWN').moves.length, 0);
});

// Section: B4 token transfers

test('a plain token transfer signed by a traced sender is a proven link; swaps, dust and unsigned moves are not', () => {
  const supply = 1e9;
  const plain = txRecord(tx({ signers: ['SEND'], tok: [['SEND', 2e6, 0], ['RECV', 0, 2e6]], programs: ['ComputeBudget111111111111111111111111111111', TOKEN] }), M);
  const swap = txRecord(tx({ signers: ['SEND'], tok: [['SEND', 2e6, 0], ['RECV', 0, 2e6]], programs: [TOKEN, PUMP] }), M);
  const dust = txRecord(tx({ signers: ['SEND'], tok: [['SEND', 1000, 0], ['RECV', 0, 1000]], programs: [TOKEN] }), M);
  const unsigned = txRecord(tx({ signers: ['OTHER'], tok: [['SEND', 2e6, 0], ['RECV', 0, 2e6]], programs: [TOKEN] }), M);
  const xs = tokenTransfers([plain, swap, dust, unsigned], { isSender: w => w === 'SEND', supply });
  assert.equal(xs.length, 1);
  assert.equal(xs[0].from, 'SEND');
  assert.equal(xs[0].to, 'RECV');
  const l = transferLink(xs[0], supply, v => String(v));
  assert.equal(l.kind, 'token_transfer');
  assert.equal(l.level, 'proven');
  assert.equal(l.a, 'SEND');
  // the share of the supply as every other text writes it: no trailing zero ("0.2%", never "0.20%")
  assert.match(l.note, /signed a plain transfer of 2000000 tokens \(0\.2% of the supply\) to RECV, with no swap in the transaction\./);
  // the dust floor is a share of the supply
  assert.equal(MIN_TRANSFER_SHARE * supply, 1e5);
  // a sender that is not traced links nobody
  assert.equal(tokenTransfers([plain], { isSender: () => false, supply }).length, 0);
});

// Section: B2 bundles

const rowsOf = list => list.map(([sig, w, side, slot = 500]) => ({ sig, w, side, slot, t: 2000, tok: 1, sol: 1 }));

test('a Jito bundle with the create links every other signer to the creator (proven) and lists the bundle', async () => {
  const creation = { sig: 'CREATE', creator: 'DEV', slot: 500, t: 2000 };
  const rows = rowsOf([['CREATE', 'DEV', 'buy'], ['B1', 'SNIPE1', 'buy'], ['B2', 'SNIPE2', 'buy'], ['LATER', 'X', 'buy', 520]]);
  const asked = [];
  const deps = {
    bundleOfTx: async sig => { asked.push(sig); return sig === 'CREATE' ? { id: 'BUNDLE1' } : { id: null }; },
    bundleById: async id => ({ id, slot: 500, t: 2000, tippers: ['DEV'], txs: ['CREATE', 'B1', 'B2'] }),
    fetchTx: async () => null, blockSignatures: async () => { throw new Error('not needed'); },
  };
  const r = await findBundles({ creation, rows, traced: new Set(['DEV', 'SNIPE1']), firstBuys: [], deps });
  assert.equal(r.createLookup, 'bundle');
  assert.deepEqual(asked, ['CREATE']); // B1 and B2 were covered by the bundle
  assert.equal(r.bundles.length, 1);
  assert.deepEqual(r.bundles[0].txs.map(x => [x.index, x.signer, x.action]), [[0, 'DEV', 'create'], [1, 'SNIPE1', 'buy'], [2, 'SNIPE2', 'buy']]);
  assert.deepEqual(r.bundles[0].tippers, ['DEV']);
  assert.deepEqual(r.links.map(l => [l.kind, l.level, l.a, l.b, l.sig]), [['bundle', 'proven', 'DEV', 'SNIPE1', 'B1'], ['bundle', 'proven', 'DEV', 'SNIPE2', 'B2']]);
  assert.match(r.links[0].note, /Jito bundle BUNDLE1 \(slot 500\) holds the create transaction of DEV at position 1 and the buy transaction of SNIPE1 at position 2; the tip was paid by DEV\./);
});

test('a sandwich bundle (one signer buys and sells around another) links nobody', async () => {
  const creation = { sig: 'CREATE', creator: 'DEV', slot: 500, t: 2000 };
  const rows = rowsOf([['CREATE', 'DEV', 'buy'], ['FRONT', 'MEV', 'buy'], ['VICTIM', 'V', 'buy'], ['BACK', 'MEV', 'sell']]);
  const deps = {
    bundleOfTx: async sig => (sig === 'FRONT' ? { id: 'SW' } : { id: null }),
    bundleById: async id => ({ id, slot: 500, t: 2000, tippers: ['MEV'], txs: ['FRONT', 'VICTIM', 'BACK'] }),
    fetchTx: async () => null, blockSignatures: async () => null,
  };
  const r = await findBundles({ creation, rows, traced: new Set(), deps });
  const sw = r.bundles.find(b => b.id === 'SW');
  assert.equal(sw.sandwich, true);
  assert.equal(r.links.filter(l => l.kind === 'bundle').length, 0);
});

test('with no Jito record, buys right after the create in its block are adjacent (likely) until another tie appears', async () => {
  // QC: slot 477006633, the create at index 12 with the snipers right after it
  const creation = { sig: 'CREATE', creator: 'DEV', slot: 477006633, t: 2000 };
  const rows = rowsOf([['CREATE', 'DEV', 'buy', 477006633], ['A1', 'SNA', 'buy', 477006633], ['A2', 'SNB', 'buy', 477006633], ['A3', 'SNC', 'buy', 477006633]]);
  const list = [...Array.from({ length: 12 }, (_, i) => 'OTHER' + i), 'CREATE', 'A1', 'DEVTX', 'A2', 'NOISE', 'A3'];
  const fetchTx = async sig => ({ transaction: { message: { accountKeys: [{ pubkey: sig === 'DEVTX' ? 'DEV' : 'STRANGER', signer: true }] } } });
  const deps = { bundleOfTx: async () => ({ id: null }), bundleById: async () => null, fetchTx, blockSignatures: async slot => (slot === 477006633 ? list : null) };
  const r = await findBundles({ creation, rows, traced: new Set(['DEV', 'SNA', 'SNB', 'SNC']), deps });
  assert.equal(r.createLookup, 'none');
  const adj = r.bundles.find(b => b.source === 'adjacent');
  assert.equal(adj.id, null);
  assert.deepEqual(adj.txs.map(x => [x.index, x.sig, x.action]), [[12, 'CREATE', 'create'], [13, 'A1', 'buy'], [14, 'DEVTX', 'other'], [15, 'A2', 'buy']]);
  assert.deepEqual(r.links.map(l => [l.kind, l.level, l.a, l.b]), [['adjacent', 'likely', 'DEV', 'SNA'], ['adjacent', 'likely', 'DEV', 'SNB']]);
  assert.match(r.links[0].note, /the create transaction sits at position 13 and the buy of SNA at position 14/);
  // a proven tie of another kind between the same two wallets makes an adjacent link proven; a likely
  // tie does not (two likely ties are not one proven tie)
  const graded = gradeAdjacent([...r.links, { kind: 'cosign', level: 'proven', a: 'SNA', b: 'DEV', sig: 'X' }, { kind: 'lockstep', level: 'likely', a: 'DEV', b: 'SNB', sig: 'Y' }]);
  assert.deepEqual(graded.filter(l => l.kind === 'adjacent').map(l => [l.b, l.level]), [['SNA', 'proven'], ['SNB', 'likely']]);
  assert.ok(graded[0].note.endsWith('The two wallets are also tied by cosign (proven).'));
  assert.deepEqual(gradeAdjacent(r.links).map(l => l.level), ['likely', 'likely']);
});

test('a failed Jito lookup of the create is reported, and the block is not read in its place', async () => {
  const creation = { sig: 'CREATE', creator: 'DEV', slot: 500, t: 2000 };
  let blockRead = false;
  const deps = { bundleOfTx: async () => { throw new Error('down'); }, bundleById: async () => null, fetchTx: async () => null, blockSignatures: async () => { blockRead = true; return []; } };
  const r = await findBundles({ creation, rows: rowsOf([['CREATE', 'DEV', 'buy']]), traced: new Set(), deps });
  assert.equal(r.createLookup, 'failed');
  assert.equal(blockRead, false);
  assert.deepEqual(r.links, []);
});

test('bundle lookups stop at the cap and say so', async () => {
  const creation = { sig: 'CREATE', creator: 'DEV', slot: 500, t: 2000 };
  const rows = rowsOf([['CREATE', 'DEV', 'buy'], ...Array.from({ length: 10 }, (_, i) => ['B' + i, 'W' + i, 'buy'])]);
  let calls = 0;
  const deps = { bundleOfTx: async () => { calls++; return { id: null }; }, bundleById: async () => null, fetchTx: async () => null, blockSignatures: async () => null };
  const r = await findBundles({ creation, rows, traced: new Set(), deps, maxLookups: 4 });
  assert.equal(calls, 4);
  assert.equal(r.lookups, 4);
  assert.match(r.notes.join(' '), /Only the first 4 transactions were checked/);
});

test('PLATO: GvwY sold tokens it never bought; reading its sell shows they were E7hh tokens (delegate)', async () => {
  const sell = tx({ signers: [GVWY], tok: [[E7HH, 46753528.763286, 0], ['CURVE', 0, 46753528.763286]], programs: [PUMP], slot: 476693000, t: 1796241200 });
  const own = tx({ signers: ['FLIP'], tok: [['FLIP', 5e6, 0], ['CURVE', 0, 5e6]], programs: [PUMP], slot: 476693001, t: 1796241300 });
  const wallets = new Map([
    [GVWY, { nSell: 1, tokIn: 0, tokOut: 46753528.76 }],
    ['FLIP', { nSell: 1, tokIn: 0, tokOut: 5e6 }], // tokens it got by transfer: its own sell, no delegate
    ['NORMAL', { nSell: 3, tokIn: 1e6, tokOut: 1e6 }], // sold what it bought: never read
  ]);
  const rows = [
    { w: GVWY, side: 'sell', sig: sell.transaction.signatures[0], t: 1796241200, tok: 46753528.76 },
    { w: 'FLIP', side: 'sell', sig: own.transaction.signatures[0], t: 1796241300, tok: 5e6 },
    { w: 'NORMAL', side: 'sell', sig: 'N1', t: 1796241400, tok: 1e6 },
  ];
  const txs = new Map([[sell.transaction.signatures[0], sell], [own.transaction.signatures[0], own]]);
  const fetched = [];
  const r = await checkOversells({ wallets, rows, isOwner: w => w === E7HH || w === 'FLIP', mint: M, supply: 1e9, fetchTx: async sig => { fetched.push(sig); return txs.get(sig) || null; } });
  assert.deepEqual(fetched, [sell.transaction.signatures[0], own.transaction.signatures[0]]);
  assert.equal(r.read, 2);
  assert.equal(r.moves.length, 1);
  assert.deepEqual([r.moves[0].owner, r.moves[0].delegate], [E7HH, GVWY]);
  assert.equal(delegateLinks(r.moves)[0].a, GVWY);
});

test('in a bundle, the signer of an other transaction (a tip or a service fee) is not linked', async () => {
  const creation = { sig: 'CREATE', creator: 'DEV', slot: 500, t: 2000 };
  const rows = rowsOf([['CREATE', 'DEV', 'buy'], ['B1', 'W1', 'buy']]);
  const deps = {
    bundleOfTx: async sig => (sig === 'B1' ? { id: 'TIPPED' } : { id: null }),
    bundleById: async id => ({ id, slot: 500, t: 2000, tippers: ['SERVICE'], txs: ['B1', 'TIP'] }),
    fetchTx: async () => ({ transaction: { message: { accountKeys: [{ pubkey: 'SERVICE', signer: true }] } } }),
    blockSignatures: async () => null,
  };
  const r = await findBundles({ creation, rows, traced: new Set(['W1']), deps });
  const b = r.bundles.find(x => x.id === 'TIPPED');
  assert.deepEqual(b.txs.map(x => [x.signer, x.action]), [['W1', 'buy'], ['SERVICE', 'other']]);
  assert.equal(r.links.length, 0);
});

test('a wallet that sold more than it bought: the transactions before its first oversell show the token handoff', async () => {
  // OpenFile B4: 7M3Yj handed its bag to FrpMBx, which then sold more than it had bought
  const handoff = tx({ signers: ['7M3Y'], tok: [['7M3Y', 9561665, 0], ['FRPM', 0, 9561665]], programs: [TOKEN], slot: 700, t: 5000 });
  const wallets = new Map([['FRPM', { nSell: 2, tokIn: 16116199, tokOut: 25677872 }]]);
  const rows = [
    { w: 'FRPM', side: 'buy', sig: 'b1', slot: 600, t: 4000, tok: 16116199 },
    { w: 'FRPM', side: 'sell', sig: 's1', slot: 690, t: 4900, tok: 10000000 },
    { w: 'FRPM', side: 'sell', sig: 's2', slot: 710, t: 5100, tok: 15677872 },
  ];
  const asked = [];
  const r = await checkOversells({
    wallets, rows, isOwner: w => w === 'FRPM', mint: M, supply: 1e9, fetchTx: async () => null,
    readBefore: async (w, row) => { asked.push([w, row.sig]); return [handoff]; },
  });
  assert.deepEqual(asked, [['FRPM', 's2']]); // s1 was still within what it had bought
  const xs = tokenTransfers(r.records, { isSender: w => w === '7M3Y', supply: 1e9 });
  assert.deepEqual(xs.map(x => [x.from, x.to]), [['7M3Y', 'FRPM']]);
});

test('the trade transactions of a bundle are read, so a second signer of one buy is seen', async () => {
  // OpenFile B5: one buy signed by 4tFHv and BmZTs right behind the create; CoinGecko names only 4tFHv
  const creation = { sig: 'CREATE', creator: 'DEV', slot: 500, t: 2000 };
  const rows = rowsOf([['CREATE', 'DEV', 'buy'], ['PAIR', '4TFH', 'buy']]);
  const pairTx = tx({ signers: ['4TFH', 'BMZT'], tok: [['4TFH', 0, 3e7], ['BMZT', 0, 2.8e7], ['CURVE', 6e7, 0.2e7]], programs: [PUMP], slot: 500 });
  pairTx.transaction.signatures = ['PAIR'];
  const deps = {
    bundleOfTx: async sig => (sig === 'CREATE' ? { id: 'LAUNCH' } : { id: null }),
    bundleById: async id => ({ id, slot: 500, t: 2000, tippers: ['DEV'], txs: ['CREATE', 'PAIR'] }),
    fetchTx: async sig => (sig === 'PAIR' ? pairTx : null), blockSignatures: async () => null,
  };
  const r = await findBundles({ creation, rows, traced: new Set(['DEV', '4TFH', 'BMZT']), deps, mint: M });
  assert.deepEqual(r.links.map(l => [l.a, l.b]), [['DEV', '4TFH']]);
  const pairs = cosignPairs(r.records, w => w === '4TFH' || w === 'BMZT');
  assert.deepEqual(pairs.map(p => [p.a, p.b, p.sig]), [['4TFH', 'BMZT', 'PAIR']]);
});

// Section: Part 1 audit fixes: gas sponsors, bundle tippers, transfer amounts

import { sponsorCheck, applySponsorChecks, filterLinks } from '../src/engine/links.mjs';
import { busyActivity, busyAll, busyExit } from '../src/engine/analyze.mjs';

// a transaction paid by `payer` that `user` (an existing wallet) also signed, trading `mint`
// (userTok: the user's balance of mint before; a sell when it is above 0)
function paidTx(payer, user, mint, { userSol = 1e9, i = 0, userTok = 0 } = {}) {
  return {
    slot: 1000 + i, blockTime: 5000 + i,
    transaction: { signatures: ['P' + payer + i], message: { accountKeys: [{ pubkey: payer, signer: true }, { pubkey: user, signer: true }, { pubkey: 'ATA' + i, signer: false }] } },
    meta: {
      preBalances: [5e9, userSol, 2e6], postBalances: [5e9 - 5000, userSol, 2e6],
      preTokenBalances: [{ accountIndex: 2, owner: user, mint, uiTokenAmount: { amount: String(userTok), decimals: 6 } }],
      postTokenBalances: [{ accountIndex: 2, owner: user, mint, uiTokenAmount: { amount: userTok ? '0' : '1000000', decimals: 6 } }],
    },
  };
}

test('KNDL: a fee payer that paid for 14 different users trading 14 different tokens is a gas sponsor; its cosign links are dropped', async () => {
  // shaped like HXk447f9G41nqfneZmiXGmcr1HLffLQJ1AoVdEEuBQG9 in its 40 transactions before the KNDL link
  const HX = 'HXk447f9G41nqfneZmiXGmcr1HLffLQJ1AoVdEEuBQG9';
  const txs = Array.from({ length: 29 }, (_, i) => paidTx(HX, 'USER' + (i % 14), 'MINT' + (i % 14), { i }));
  // its history is read on both sides of the link transaction, 40 each way
  const dirs = [];
  const deps = { history: async (addr, o) => { assert.equal(addr, HX); assert.equal(o.limit, 40); dirs.push(o.dir); return { txs: o.dir === 'before' ? txs : [] }; } };
  const r = await sponsorCheck(HX, { sig: 'qm4SS', slot: 477671270, deps, isTrader: w => w === 'USER0' });
  assert.deepEqual(dirs, ['before', 'after']);
  assert.equal(r.sponsor, true);
  assert.equal(r.sponsored, 29);
  assert.equal(r.cosigners, 14);
  assert.equal(r.mints, 14);
  // the three G1 pairs had HXk447 as fee payer: all are dropped and counted
  const pairs = cosignPairs([
    { sig: 'a', slot: 1, t: 1, signers: [HX, 'CcAdsH'], feePayer: HX, tok: {}, programs: [] },
    { sig: 'b', slot: 2, t: 2, signers: [HX, '8QejVd'], feePayer: HX, tok: {}, programs: [] },
    { sig: 'c', slot: 3, t: 3, signers: [HX, '3r8x3C'], feePayer: HX, tok: {}, programs: [] },
  ], () => true);
  assert.deepEqual(pairs.map(p => p.feePayers.map(f => f.addr)), [[HX], [HX], [HX]]);
  const out = applySponsorChecks(pairs.map(cosignLink), pairs, { sponsorOf: a => (a === HX ? r : null) });
  assert.equal(out.links.length, 0);
  assert.deepEqual(out.dropped, { sponsor: 3, sponsorUnchecked: 0 });
  assert.deepEqual(out.sponsors, [HX]);
});

test('an operator fee payer that pays for its own few wallets stays a proven cosign link (Jesus G3, OpenFile G1 shapes)', async () => {
  // shaped like 891KzF in Jesus G3: 9 sponsored transactions, each with the same 2 co-signers that trade this token
  const OP = 'OPERATOR';
  const txs = Array.from({ length: 9 }, (_, i) => paidTx(OP, i % 2 ? 'W1' : 'W2', 'JESUS', { i }));
  const r = await sponsorCheck(OP, { sig: 'x', slot: 1, deps: { history: async () => ({ txs }) }, isTrader: w => w === 'W1' || w === 'W2' });
  assert.equal(r.sponsor, false);
  assert.equal(r.cosigners, 2);
  // many wallets of one operator that all trade this token in one sample: not a sponsor either
  const many = Array.from({ length: 20 }, (_, i) => paidTx(OP, 'OWN' + i, 'QTERM', { i }));
  const r2 = await sponsorCheck(OP, { sig: 'y', slot: 1, deps: { history: async () => ({ txs: many }) }, isTrader: w => w.startsWith('OWN') });
  assert.equal(r2.sponsor, false);
  // throwaway keys with no SOL before the transaction are the payer's own keys, not users
  const fresh = Array.from({ length: 20 }, (_, i) => paidTx('C8DS', 'THROW' + i, 'X' + i, { i, userSol: 0 }));
  const r3 = await sponsorCheck('C8DS', { sig: 'z', slot: 1, deps: { history: async () => ({ txs: fresh }) } });
  assert.equal(r3.sponsored, 0);
  assert.equal(r3.sponsor, false);
  const pairs = [{ a: 'W1', b: 'W2', sig: 's', slot: 1, t: 1, feePayer: OP, signers: [OP, 'W1', 'W2'], count: 1, sigs: ['s'], feePayers: [{ addr: OP, sig: 's', slot: 1 }] }];
  const kept = applySponsorChecks(pairs.map(cosignLink), pairs, { sponsorOf: () => r });
  assert.equal(kept.links.length, 1);
  assert.equal(kept.links[0].level, 'proven');
  // a payer that could not be checked drops the link (counted apart); the creator is never checked
  assert.deepEqual(applySponsorChecks(pairs.map(cosignLink), pairs, { sponsorOf: () => null }).dropped, { sponsor: 0, sponsorUnchecked: 1 });
  assert.equal(applySponsorChecks(pairs.map(cosignLink), pairs, { sponsorOf: () => null, exempt: a => a === OP }).links.length, 1);
});

test('a gasless relayer whose users hold only tokens is a sponsor; a sponsor key new at the link is found by what it paid after', async () => {
  // 30 transactions for 20 users with no SOL, each selling a token it held (probe3 of the code review)
  const RL = 'RELAYER';
  const txs = Array.from({ length: 30 }, (_, i) => paidTx(RL, 'U' + (i % 20), 'T' + (i % 20), { i, userSol: 0, userTok: 5e6 }));
  const r = await sponsorCheck(RL, { sig: 'x', slot: 1, deps: { history: async () => ({ txs }) } });
  assert.deepEqual([r.sponsor, r.sponsored, r.cosigners, r.tokenOnly], [true, 30, 20, 30]);
  // a new sponsor key: nothing before the link, its users after it
  const r2 = await sponsorCheck(RL, { sig: 'x', slot: 1, deps: { history: async (a, o) => ({ txs: o.dir === 'after' ? txs : [] }) } });
  assert.equal(r2.sponsor, true);
  // a transaction read on both sides counts once
  const r3 = await sponsorCheck(RL, { sig: 'x', slot: 1, deps: { history: async () => ({ txs: txs.slice(0, 10) }) } });
  assert.equal(r3.sponsored, 10);
});

test('an operator paymaster serving its own wallets over many launches is no sponsor (probe1 P2)', async () => {
  // 10 of its own wallets, all trading this token, over 5 earlier launches: the trader share decides,
  // however many tokens they traded
  const PM = 'PAYMASTER';
  const txs = Array.from({ length: 20 }, (_, i) => paidTx(PM, 'OWN' + (i % 10), 'LAUNCH' + (i % 5), { i }));
  const r = await sponsorCheck(PM, { sig: 'x', slot: 1, deps: { history: async () => ({ txs }) }, isTrader: w => w.startsWith('OWN') });
  assert.deepEqual([r.sponsor, r.traders, r.cosigners, r.mints], [false, 10, 10, 5]);
  // fewer than half of them trading this token makes it a sponsor
  const r2 = await sponsorCheck(PM, { sig: 'x', slot: 1, deps: { history: async () => ({ txs }) }, isTrader: w => w === 'OWN0' || w === 'OWN1' });
  assert.equal(r2.sponsor, true);
});

test('Blep: a bundle whose tip a busy third party paid is likely only; a bundle its own trader tipped stays proven', () => {
  // bundle 2d8895961fe4f85738709fe694be1d96694425d01d49bb2f61a56e2c905fe585, tipped by Bd5U2X6i78VDxRyszyw1dm2EeXwWbWeeMpxHY6Adyhy5 (1000 transactions in 2,053 s)
  const BD = 'Bd5U2X6i78VDxRyszyw1dm2EeXwWbWeeMpxHY6Adyhy5';
  const l = { kind: 'bundle', level: 'proven', a: 'C3DnKz', b: '3tWyvm', sig: 'B2', slot: 477847031, note: 'Jito bundle.', bundle: '2d88', tippers: [BD], tipAnchor: { sig: 'B0', slot: 477847031 } };
  const own = { ...l, b: 'FteNBU', tippers: ['FteNBU'], sig: 'B3' };
  const act = (addr, sig) => (addr === BD && sig === 'B0' ? { n: 1000, spanSec: 2053, ownShare: 1 } : { n: 10, spanSec: 9e5 });
  const busy = a => a.n >= 1000 && a.spanSec < 6 * 3600;
  const r = filterLinks([l, own], { actOf: act, busy });
  assert.equal(r.downgraded, 1);
  assert.equal(r.links[0].level, 'likely');
  assert.match(r.links[0].note, /But Bd5U2X6i78VDxRyszyw1dm2EeXwWbWeeMpxHY6Adyhy5 was a very busy address at that moment/);
  assert.equal(r.links[1].level, 'proven');
  // a tipper that is a launch sniper, or that could not be checked, also caps the bundle at likely
  assert.equal(filterLinks([l], { actOf: (a, s) => (a === BD ? { n: 5, spanSec: 9e5 } : act(a, s)), busy, isSniper: a => a === BD }).links[0].level, 'likely');
  assert.equal(filterLinks([l], { actOf: (a, s) => (a === BD ? null : act(a, s)), busy }).links[0].level, 'likely');
});

test('QTERM: an exit address is busy by all its transactions, even when it never signs (a pool vault)', () => {
  const l = { kind: 'common_exit', level: 'likely', a: 'A', b: 'B', sig: 's', dest: 'VAULT', destSig: 'd' };
  const act = (addr, sig, what) => (addr === 'VAULT' ? { n: 1000, spanSec: 6, ownShare: 0, ...(what === 'exit' ? { onCurve: false, insideShare: 1 } : {}) } : { n: 10, spanSec: 9e5 });
  // the wallet rule (own transactions only) would keep it
  assert.equal(filterLinks([l], { actOf: act, busy: busyActivity }).links.length, 1);
  // the exit rule counts all of them; a program's vault (off the curve) stays busy whoever sent them
  for (const busyDest of [busyAll, busyExit]) {
    const r = filterLinks([l], { actOf: act, busy: busyActivity, busyDest });
    assert.equal(r.links.length, 0);
    assert.equal(r.dropped.busyExit, 1);
  }
});

test('QROK: an operator sweeping its own wallets into one address does not make that address a busy exit', () => {
  // C8DSPJZUB8J7nVh1E8GCC22ZErk16PhZY13snLfUoYr6 up to slot 477880283: 1000 transactions in 5,157 s, none
  // signed by it; its latest 100 came from 100 traders of QROK
  const l = { kind: 'common_exit', level: 'proven', a: 'A', b: 'B', sig: 's', dest: 'C8DS', destSig: 'd' };
  const base = { n: 1000, spanSec: 5157, ownShare: 0 };
  const act = share => (addr, sig, what) => (addr === 'C8DS' ? { ...base, ...(what === 'exit' ? { onCurve: true, insideShare: share } : {}) } : { n: 10, spanSec: 9e5 });
  assert.equal(filterLinks([l], { actOf: act(1), busy: busyActivity, busyDest: busyExit }).links.length, 1);
  // others' transactions alone keep the pace of 1,000 in 6 hours: an exchange deposit address
  const r = filterLinks([l], { actOf: act(0.5), busy: busyActivity, busyDest: busyExit });
  assert.deepEqual([r.links.length, r.dropped.busyExit], [0, 1]);
  // 1000 in 5,157 s with 80% from the traders: 200 others in 5,157 s, under the pace: not busy
  assert.equal(busyExit({ ...base, onCurve: true, insideShare: 0.8 }), false);
  // senders not read: busy by the count
  assert.equal(busyExit({ ...base, onCurve: true, insideShare: null }), true);
  // the exit rule never applies to a link's own wallets: a receiver paid inside a sell is judged by all
  // its transactions (busyAll), with no sender share
  assert.equal(busyExit({ ...base }), true);
});

test('KNDL: a transfer note gives what the sender sent (its fall), and the first of several transfers apart from the total', () => {
  // 3jtxZW...: CQprwQ and another sender paid 5DTzer 58,548,260 tokens in one transaction; CQprwQ sent 24,492,521.896554
  const r = txRecord(tx({ signers: ['CQprwQ', 'OTHER'], tok: [['CQprwQ', 24492521.896554, 0], ['OTHER', 34055738.103446, 0], ['5DTzer', 0, 58548260]], programs: [TOKEN] }), M);
  const x = tokenTransfers([r], { isSender: w => w === 'CQprwQ', supply: 1e9 });
  assert.equal(x.length, 1);
  assert.ok(Math.abs(x[0].tok - 24492521.896554) < 1e-3);
  assert.match(transferLink(x[0], 1e9, n => String(Math.round(n))).note, /signed a plain transfer of 24492522 tokens \(2\.45% of the supply\) to 5DTzer/);
  // zS4ME8...: 5B52w1 sent 3Yg4yz 18,514,139 tokens, then more: 34,312,770 in 2 transfers
  const t1 = txRecord(tx({ signers: ['5B52w1'], tok: [['5B52w1', 18514139, 0], ['3Yg4yz', 0, 18514139]], programs: [TOKEN], slot: 1 }), M);
  const t2 = txRecord(tx({ signers: ['5B52w1'], tok: [['5B52w1', 15798631, 0], ['3Yg4yz', 0, 15798631]], programs: [TOKEN], slot: 2 }), M);
  const y = tokenTransfers([t1, t2], { isSender: w => w === '5B52w1', supply: 1e9 });
  const note = transferLink(y[0], 1e9, n => String(Math.round(n))).note;
  assert.match(note, /signed 2 plain transfers of this token to 3Yg4yz, with no swap in the transactions, 34312770 tokens \(3\.43% of the supply\) in all; the first sent 18514139 tokens/);
});

// Section: part 2: missed evidence

import { isOnCurve, payments } from '../src/solana.mjs';
import { plainTransfer, sellPayLinks, sellPayCandidates, MIN_TRADE_PAY_SOL, exitLinks, SAME_SLOT_MIN_SOL, MIN_EXIT_SOL } from '../src/engine/links.mjs';

// real addresses: wallets (ed25519 points) and program derived addresses (off the curve)
const W1 = '7cWpF6NeGueFa6JXDrTQmApinoHjyfsh5kaAXDaeoEy8';
const W2 = 'ky2tpr3m3QbU8zae9w5F9JnrA6ko3a5kx14Tdh6SmYp';
const CURVE_PDA = '36y7YZ4bt4faBZXzAX9UQtpjifmsZAKf22TjPytMCmUm';
const POOL_PDA = '5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1';
const SELLER = '2Eg6uAkzYz6rmgyQnWu1HkHKRbVQ1AqdNjZDmfa8jAaf';
const BUYER = '125ZgDsBgfnPAxU9ScHGTWZAuUotK1GG7aayiZ35JU9V';
const FLASHX = 'FLASHX8DrLbgeR8FcfNV1F5krxYcYMUdBkrP1EPBtxB9';
const SYS = '11111111111111111111111111111111';
const WSOL_MINT = 'So11111111111111111111111111111111111111112';
// a transaction with lamports: bal [owner, mint, before, after, account?] in tokens of 6 decimals,
// lamports { key: [before, after] } in SOL (others keep 1 SOL)
let rn = 0;
function rtx({ signers, others = [], bal = [], lamports = {}, programs = [SYS], ixs = [], slot = 100, t = 1000 }) {
  const keys = [...signers.map(k => ({ pubkey: k, signer: true })), ...others.map(k => ({ pubkey: k, signer: false }))];
  const pre = [], post = [];
  bal.forEach(([owner, mint, before, after, acct], i) => {
    keys.push({ pubkey: acct || `ACCT${i}${owner}`, signer: false });
    const idx = keys.length - 1, dec = mint === WSOL_MINT ? 9 : 6;
    if (before != null) pre.push({ accountIndex: idx, owner, mint, uiTokenAmount: { amount: String(Math.round(before * 10 ** dec)), decimals: dec } });
    post.push({ accountIndex: idx, owner, mint, uiTokenAmount: { amount: String(Math.round(after * 10 ** dec)), decimals: dec } });
  });
  const lam = (k, j) => Math.round((lamports[k.pubkey]?.[j] ?? 1) * 1e9);
  return {
    slot, blockTime: t,
    transaction: { signatures: ['R' + (++rn)], message: { accountKeys: keys, instructions: ixs } },
    meta: { preBalances: keys.map(k => lam(k, 0)), postBalances: keys.map(k => lam(k, 1)), preTokenBalances: pre, postTokenBalances: post, innerInstructions: [], logMessages: programs.map(p => `Program ${p} invoke [1]`) },
  };
}

test('isOnCurve tells wallets from program derived addresses, and is null for what is not an address', () => {
  for (const w of [W1, W2, SELLER, BUYER]) assert.equal(isOnCurve(w), true, w);
  for (const p of [CURVE_PDA, POOL_PDA]) assert.equal(isOnCurve(p), false, p);
  assert.equal(isOnCurve('7M3Y'), null);
  assert.equal(isOnCurve(undefined), null);
});

test('Blep: a transfer between two wallets through an app program (FLASHX) is a plain transfer; a PDA receiver or a payout by an account that did not sign is not', () => {
  const supply = 1e9;
  // 3xdtDSY5ipK1VHke6kedMDsPwJpRRe8XfGYjAtXWFQ3dQ6qVjEANofPZzqXQz8oqTRST5Yc5nNu16GgLJM4SPRB6: W1 moved tokens to W2 through FLASHX
  const flash = txRecord(rtx({ signers: [W1], bal: [[W1, M, 2e6, 0], [W2, M, 0, 2e6]], programs: ['ComputeBudget111111111111111111111111111111', FLASHX, TOKEN] }), M);
  assert.equal(flash.walletsOnly, true);
  assert.equal(flash.lost, false);
  assert.equal(plainTransfer(flash), true);
  const xs = tokenTransfers([flash], { isSender: w => w === W1, supply });
  assert.deepEqual(xs.map(x => [x.from, x.to]), [[W1, W2]]);
  // tokens into a bonding curve account (off the curve) are a trade, even with only the token program
  const toCurve = txRecord(rtx({ signers: [W1], bal: [[W1, M, 2e6, 0], [CURVE_PDA, M, 0, 2e6]], programs: [TOKEN] }), M);
  assert.equal(toCurve.walletsOnly, false);
  assert.equal(tokenTransfers([toCurve], { isSender: w => w === W1, supply }).length, 0);
  // a pool paying tokens out to the signer: a swap
  const swap = txRecord(rtx({ signers: [W1], bal: [[POOL_PDA, M, 2e6, 0], [W1, M, 0, 2e6]], lamports: { [W1]: [5, 3] }, programs: [FLASHX, TOKEN] }), M);
  assert.equal(plainTransfer(swap), false);
  // a wallet that did not sign losing SOL beside the move (an escrow paying out) is not a plain transfer
  const escrow = txRecord(rtx({ signers: [W1], others: [W2], bal: [[W1, M, 2e6, 0], [W2, M, 0, 2e6]], lamports: { [W2]: [5, 3] }, programs: [FLASHX, TOKEN] }), M);
  assert.equal(escrow.lost, true);
  assert.equal(tokenTransfers([escrow], { isSender: w => w === W1, supply }).length, 0);
  // fixtures without real addresses keep the program whitelist
  assert.equal(plainTransfer({ programs: [TOKEN], walletsOnly: undefined, lost: false }), true);
  assert.equal(plainTransfer({ programs: [FLASHX], walletsOnly: undefined, lost: false }), false);
});

// QTERM 4woFdiVpfHvEvG3voA9QSHQztHwaeuC2Jk6UJD3mtGboGoEmg4Ex9LZu5MsCAp6nEfPBRWgw4nPvc7ngUK3E5XYZ: in its own
// sell 2Eg6 created a wrapped SOL account owned by 125Zg with createAccountWithSeed and filled it
const sellPayTx = (o = {}) => rtx({
  signers: [SELLER], others: [SYS],
  bal: [[SELLER, M, 5e6, 0], [POOL_PDA, M, 1e8, 1.05e8], [POOL_PDA, WSOL_MINT, 500, 496.5], [BUYER, WSOL_MINT, null, 3.281834207, 'WSOLACCT']],
  lamports: { [SELLER]: [2, 2.1157] },
  programs: [SYS, TOKEN, 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA'],
  ixs: [
    { program: 'system', programId: SYS, parsed: { type: 'createAccountWithSeed', info: { source: SELLER, newAccount: 'WSOLACCT', lamports: 3281834207 } } },
    { program: 'system', programId: SYS, parsed: { type: 'transfer', info: { source: SELLER, destination: `ACCT0${SELLER}`, lamports: 2039280 } } },
  ],
  ...o,
});

test('payments credit a wrapped SOL account to its owner and leave out what the payer sent itself', () => {
  assert.deepEqual(payments(sellPayTx()), [{ from: SELLER, to: BUYER, sol: 3.281834207, wrapped: true }]);
});

test('QTERM: a seller that pays a trader inside its own sell is a likely sol_transfer; transfers, small amounts, cosigners and non-traders are not', () => {
  const r = txRecord(sellPayTx(), M);
  assert.equal(r.lost, true);
  const links = sellPayLinks([r], { isTraced: w => w === SELLER, isTrader: w => w === BUYER });
  assert.equal(links.length, 1);
  assert.deepEqual([links[0].kind, links[0].level, links[0].a, links[0].b, links[0].inSell], ['sol_transfer', 'likely', SELLER, BUYER, true]);
  assert.match(links[0].note, new RegExp(`^In its own sell of this token ${SELLER} paid 3\\.2818 SOL to ${BUYER}, into a wrapped SOL account it created for ${BUYER}\\. ${BUYER} also traded this token\\.`));
  // the receiver must have traded this token
  assert.equal(sellPayLinks([r], { isTraced: w => w === SELLER || w === BUYER, isTrader: () => false }).length, 0);
  // the creator is left out (a launchpad can pay it a fee out of a trade)
  assert.equal(sellPayLinks([r], { isTraced: w => w === SELLER, isTrader: w => w === BUYER, skipTo: w => w === BUYER }).length, 0);
  // a bot-like receiver is left out (QC: 76qPoJfCBecUsX4yzJw4TFiGvFf7CEJknwzfZGmSJsXv, 262 trades, took the proceeds of 3 sellers)
  assert.equal(sellPayLinks([r], { isTraced: w => w === SELLER, isTrader: w => w === BUYER, isBot: w => w === BUYER }).length, 0);
  // below MIN_TRADE_PAY_SOL
  assert.equal(sellPayLinks([r], { isTraced: w => w === SELLER, isTrader: w => w === BUYER, minSol: 3.3 }).length, 0);
  assert.equal(MIN_TRADE_PAY_SOL, 0.5);
  // a receiver that signed too is a cosign, not a payment
  const both = txRecord(sellPayTx({ signers: [SELLER, BUYER] }), M);
  assert.equal(sellPayLinks([both], { isTraced: w => w === SELLER, isTrader: w => w === BUYER }).length, 0);
  // a plain token transfer with a SOL payment beside it is not a sell
  const gift = txRecord(rtx({ signers: [SELLER], bal: [[SELLER, M, 5e6, 0], [W2, M, 0, 5e6]], ixs: [{ program: 'system', programId: SYS, parsed: { type: 'transfer', info: { source: SELLER, destination: BUYER, lamports: 2e9 } } }] }), M);
  assert.equal(sellPayLinks([gift], { isTraced: w => w === SELLER, isTrader: w => w === BUYER }).length, 0);
  // two sells paying the same trader make one link with the count and total
  const two = sellPayLinks([r, txRecord(sellPayTx({ slot: 101 }), M)], { isTraced: w => w === SELLER, isTrader: w => w === BUYER });
  assert.equal(two.length, 1);
  assert.equal(two[0].sigs.length, 2);
  assert.match(two[0].note, /^In 2 of its own sells of this token .* paid 6\.5637 SOL in all to .*; the first paid 3\.2818 SOL, some of it into a wrapped SOL account/);
});

test('the sells read for seller payments: a traced seller in the slot of another traced wallet\'s first buy, in slot order, capped', () => {
  const rows = [
    { sig: 's3', w: 'A', side: 'sell', slot: 30 }, { sig: 's1', w: 'A', side: 'sell', slot: 10 }, { sig: 's1', w: 'A', side: 'sell', slot: 10 },
    { sig: 's2', w: 'X', side: 'sell', slot: 10 }, { sig: 'b1', w: 'B', side: 'buy', slot: 10 }, { sig: 's4', w: 'C', side: 'sell', slot: 20 },
  ];
  const firstBuys = [{ w: 'B', slot: 10 }, { w: 'C', slot: 20 }, { w: 'D', slot: 30 }];
  const traced = w => ['A', 'B', 'C', 'D'].includes(w);
  // s2 is by an untraced seller; s4's seller is the only first buyer in its slot
  assert.deepEqual(sellPayCandidates(rows, { isTraced: traced, firstBuys }), [{ sig: 's1', slot: 10, seller: 'A', buyer: 'B' }, { sig: 's3', slot: 30, seller: 'A', buyer: 'D' }]);
  assert.deepEqual(sellPayCandidates(rows, { isTraced: traced, firstBuys, max: 1 }).map(x => x.sig), ['s1']);
});

test('QROK: three traced wallets paying one address in one slot are proven even when one sent only 0.0543 SOL; the likely rule keeps MIN_EXIT_SOL', () => {
  const out = (sol, slot, t, sig) => ({ to: 'SINK', dest: 'SINK', sol, time: t, sig, slot, destSig: sig, destSlot: slot, destTime: t, relays: [] });
  const sweeps = new Map([
    ['A', { outs: [out(2, 477880280, 5000, 'a1')] }],
    ['B', { outs: [out(1, 477880280, 5000, 'b1')] }],
    ['X', { outs: [out(0.0543, 477880280, 5000, 'x1')] }],
  ]);
  const traced = w => ['A', 'B', 'X', 'Y'].includes(w);
  const links = exitLinks(sweeps, { isTraced: traced });
  assert.deepEqual(links.map(l => [l.a, l.b, l.level, l.sameSlot]), [['A', 'B', 'proven', 3], ['A', 'X', 'proven', 3]]);
  assert.match(links[1].note, /^A and X both sent SOL to SINK after selling \(2 and 0\.0543 SOL\)\. 3 traced wallets sent SOL to that address in the same slot 477880280/);
  assert.equal(SAME_SLOT_MIN_SOL, 0.01);
  // two wallets only: the small transfer gives no likely link (MIN_EXIT_SOL stays for that rule)
  const pair = exitLinks(new Map([['A', sweeps.get('A')], ['X', sweeps.get('X')]]), { isTraced: traced });
  assert.equal(pair.length, 0);
  assert.equal(MIN_EXIT_SOL, 0.1);
  // a transfer under SAME_SLOT_MIN_SOL does not make the third wallet of a slot
  const dust = exitLinks(new Map([['A', sweeps.get('A')], ['B', sweeps.get('B')], ['Y', { outs: [out(0.005, 477880280, 5000, 'y1')] }]]), { isTraced: traced });
  assert.deepEqual(dust.map(l => [l.a, l.b, l.level]), [['A', 'B', 'likely']]);
});

test('QROK dev: many transfers to one trader make one sol_transfer with their total and count', () => {
  const transfers = [1, 2, 3].map(i => ({ sig: 'd' + i, slot: 100 + i, time: 1000 + i, sol: 10 * i }));
  const sweeps = new Map([['DEV', { outs: [{ to: 'T', dest: 'T', sol: 10, time: 1001, sig: 'd1', slot: 101, relays: [], count: 3, totalSol: 60, transfers }] }]]);
  const links = exitLinks(sweeps, { isTraced: w => w === 'DEV', isTrader: w => w === 'T' });
  assert.equal(links.length, 1);
  assert.deepEqual([links[0].kind, links[0].sol, links[0].count, links[0].sigs], ['sol_transfer', 60, 3, ['d1', 'd2', 'd3']]);
  // the count goes with the amount, so "a wallet that also traded this token" follows the receiver
  assert.match(links[0].note, /^After its last sell DEV sent 60 SOL in 3 transfers to T, a wallet that also traded this token\./);
});

test('MURTIN dev: a payment made after the dev created another token says so', () => {
  const sweeps = new Map([['DEV', { outs: [{ to: 'T', dest: 'T', sol: 16.7923, time: 3000, sig: 'p1', slot: 9, relays: [], afterLaunch: { mint: 'NEXTMINT', sig: 'c2', time: 2500 } }] }]]);
  const links = exitLinks(sweeps, { isTraced: w => w === 'DEV', isTrader: w => w === 'T' });
  assert.equal(links.length, 1);
  assert.match(links[0].note, /^After its last sell DEV sent 16\.7923 SOL to T, a wallet that also traded this token\. The transfer came after DEV created another token, NEXTMINT\. One wallet paying another ties them/);
});

test('a receiver paid inside a sell is busy by all its transactions, as an exit address is (a fee wallet never signs)', () => {
  // QC: 9pBuzsHN9tmxRDdTVFXqS7ZBEXScPyxetRBDUMJwW3yU paid 0.5759 SOL to 76qPoJfCBecUsX4yzJw4TFiGvFf7CEJknwzfZGmSJsXv inside its sell
  const pay = { kind: 'sol_transfer', level: 'likely', a: '9pBuzsHN9tmxRDdTVFXqS7ZBEXScPyxetRBDUMJwW3yU', b: '76qPoJfCBecUsX4yzJw4TFiGvFf7CEJknwzfZGmSJsXv', sig: '4GJ8voNtN3dSJx9H7euDmycTn8mNH6KcjSv66qseQw3fAGCm7hNKUbLWQHNAKmC1AhF2Yk4A8rg6YTNS9zsKFnbm', inSell: true };
  const exitPay = { ...pay, inSell: undefined };
  const feeWallet = addr => (addr === pay.b ? { n: 1000, spanSec: 900, ownShare: 0 } : { n: 10, spanSec: 9e5 });
  // a receiver that took 1000 transactions in 15 minutes without signing them: the in-sell payment is
  // dropped (the rules the investigation passes: busyActivity for wallets, busyExit for receivers)
  const r = filterLinks([pay, exitPay], { actOf: feeWallet, busy: busyActivity, busyDest: busyExit });
  assert.equal(r.links.length, 1);
  assert.equal(r.links[0].inSell, undefined);
  assert.equal(r.dropped.busyReceiver, 1);
  // a quiet receiver keeps it
  assert.equal(filterLinks([pay], { actOf: () => ({ n: 40, spanSec: 9e5, ownShare: 0.5 }), busy: busyActivity, busyDest: busyExit }).links.length, 1);
});

test('a token transfer to an address that is neither traced nor a trader must not go to a very busy address', () => {
  // an untraced receiver that signs nothing is never busy by the wallet rule, so it could join
  // unrelated senders into one group: such a receiver (outsider) is judged by all its transactions
  const tt = { kind: 'token_transfer', level: 'proven', a: 'S1', b: 'HUB', sig: 't1', outsider: true };
  const hub = addr => (addr === 'HUB' ? { n: 1000, spanSec: 600, ownShare: 0 } : { n: 10, spanSec: 9e5 });
  const r = filterLinks([tt, { ...tt, outsider: undefined, sig: 't2' }], { actOf: hub, busy: busyActivity, busyDest: busyExit });
  assert.deepEqual(r.links.map(l => l.sig), ['t2']);
  assert.equal(r.dropped.busyReceiver, 1);
});

// part 3 fixes

import { BURN_ADDRESSES, applySniperChecks } from '../src/engine/links.mjs';

test('an over-the-counter swap both sides sign is no plain transfer: the seller got SOL back (probe Q2)', () => {
  const S = '2Eg6uAkzYz6rmgyQnWu1HkHKRbVQ1AqdNjZDmfa8jAaf', MM = '125ZgDsBgfnPAxU9ScHGTWZAuUotK1GG7aayiZ35JU9V';
  const mk = (sellerGain, other = null) => {
    const t = tx({ signers: [S, MM], tok: [[S, 10, 0], [MM, 0, 10]], programs: ['RFQxProgram111111111111111111111111111111'] });
    t.meta.preBalances = [1e9, 50e9, 2e6, 2e6];
    t.meta.postBalances = [1e9 + sellerGain, 50e9 - sellerGain - 5000, 2e6, 2e6];
    if (other) { t.meta.preTokenBalances.push({ accountIndex: 1, owner: other.owner, mint: 'USDC', uiTokenAmount: { amount: String(other.pre), decimals: 6 } }); t.meta.postTokenBalances.push({ accountIndex: 1, owner: other.owner, mint: 'USDC', uiTokenAmount: { amount: String(other.post), decimals: 6 } }); }
    return txRecord(t, M);
  };
  // 4 SOL back to the seller: a swap
  const swap = mk(4e9);
  assert.equal(swap.swapLike, true);
  assert.equal(plainTransfer(swap), false);
  assert.equal(tokenTransfers([swap], { isSender: w => w === S, supply: 1e9 }).length, 0);
  // the market maker paid in another token: a swap too
  assert.equal(mk(0, { owner: MM, pre: 5e6, post: 0 }).swapLike, true);
  // a rent refund of a closed token account (0.002 SOL) is no payment: still a plain transfer
  const plain = mk(2039280);
  assert.equal(plain.swapLike, false);
  assert.equal(plainTransfer(plain), true);
  assert.deepEqual(plain.ownerSol, { [S]: 0.00203928, [MM]: -0.00204428 });
});

test('several senders and receivers in one transaction: each pair is read from the transfer instructions (probe Q3)', () => {
  const xfer = (from, to, n) => ({ programId: TOKEN, parsed: { type: 'transfer', info: { source: 'ATA_' + from, destination: 'ATA_' + to, amount: String(n * 1e6) } } });
  const t = tx({ signers: ['S1', 'S2'], tok: [['S1', 10e6, 0], ['S2', 10e6, 0], ['R1', 0, 10e6], ['R2', 0, 10e6]], programs: [TOKEN], ixs: [xfer('S1', 'R1', 10e6), xfer('S2', 'R2', 10e6)] });
  const r = txRecord(t, M);
  assert.deepEqual(r.xfers, [{ from: 'S1', to: 'R1', tok: 10e6 }, { from: 'S2', to: 'R2', tok: 10e6 }]);
  const x = tokenTransfers([r], { isSender: () => true, supply: 1e9 });
  assert.deepEqual(x.map(e => `${e.from}>${e.to}`), ['S1>R1', 'S2>R2']);
  // a record with no transfer list (read before it existed) gives no pair rather than every pair
  assert.equal(tokenTransfers([{ ...r, xfers: undefined }], { isSender: () => true, supply: 1e9 }).length, 0);
  // one sender: its fall and the receiver's gain are enough
  const one = txRecord(tx({ signers: ['S1'], tok: [['S1', 10e6, 0], ['R1', 0, 10e6]], programs: [TOKEN] }), M);
  assert.equal(tokenTransfers([one], { isSender: () => true, supply: 1e9 }).length, 1);
});

test('tokens sent to a burn address link nobody', () => {
  for (const burn of BURN_ADDRESSES) {
    const r = txRecord(tx({ signers: ['S1'], tok: [['S1', 10e6, 0], [burn, 0, 10e6]], programs: [TOKEN] }), M);
    assert.equal(tokenTransfers([r], { isSender: () => true, supply: 1e9 }).length, 0, burn);
  }
});

test('exits: a pair is linked once per address however many windows they shared (probe Q1); a transfer the receiver signed is no exit (QTERM 3CHeFY)', () => {
  const tr = (w, k) => [0, 3600, 7200].map((t, i) => ({ sig: `${w}${k}${i}`, slot: 100 + t, time: 1000 + t + (w === 'A' ? 0 : 5), sol: 1 }));
  const sw = w => ({ outs: [{ to: 'D', dest: 'D', relays: [], sol: 1, time: 1000, sig: w + 'x0', slot: 100, count: 3, totalSol: 3, transfers: tr(w, 'x') }] });
  const links = exitLinks(new Map([['A', sw('A')], ['B', sw('B')]]), { isTraced: w => w !== 'D', isTrader: () => false, lastSellOf: () => 0 });
  assert.equal(links.length, 1);
  assert.equal(links[0].clusters, 3);
  // QTERM: 8Kqru and gP9r each sent 1 SOL to DHr6 inside one transaction DHr6 signed (a joint buy)
  const joint = w => ({ outs: [{ to: 'DHr6', dest: 'DHr6', relays: [], sol: 1, time: 5000, sig: '3CHeFY', slot: 477655446, toSigned: true }] });
  assert.equal(exitLinks(new Map([['8Kqru', joint('8Kqru')], ['gP9r', joint('gP9r')]]), { isTraced: w => w !== 'DHr6', lastSellOf: () => 0 }).length, 0);
  // nor a payment to a traced wallet that co-signed it (a sol_transfer)
  assert.equal(exitLinks(new Map([['8Kqru', joint('8Kqru')]]), { isTraced: () => true, lastSellOf: () => 0 }).length, 0);
  // in a summed out, only the transfers the receiver did not sign count
  const mixed = w => ({ outs: [{ to: 'D', dest: 'D', relays: [], sol: 1, time: 1000, sig: w + 'm0', slot: 100, count: 2, totalSol: 2, transfers: [{ sig: w + 'm0', slot: 100, time: 1000, sol: 1, toSigned: true }, { sig: w + 'm1', slot: 200, time: 1100, sol: 1 }] }] });
  const ml = exitLinks(new Map([['A', mixed('A')], ['B', mixed('B')]]), { isTraced: w => w !== 'D', lastSellOf: () => 0 });
  assert.equal(ml.length, 1);
  assert.ok(!ml[0].sigs?.some(x => x.endsWith('m0')) && ml[0].sig.endsWith('m1'));
});

test('sell payment candidates past the cap are counted, so the case can say some were not read', () => {
  const rows = [];
  const fb = [];
  for (let i = 0; i < 60; i++) { rows.push({ side: 'sell', w: 'S' + i, sig: 'sell' + i, slot: i }); fb.push({ w: 'B' + i, slot: i }); }
  const stats = {};
  const c = sellPayCandidates(rows, { isTraced: () => true, firstBuys: fb, max: 40, stats });
  assert.equal(c.length, 40);
  assert.equal(stats.total, 60);
});

test('PLATO: a sniper that tipped a create bundle may have put it together; the note does not say it most likely did', () => {
  // bundle 7c638f7ea8aa10526804c5ee16a4628b02c989ff9278ca8900c7a72541d7bdb4: the dev's create, buys by its
  // proven co-signers GTnb and Gg3s, and a tipped buy by the sniper E7hh
  const base = { kind: 'bundle', level: 'proven', createBundle: true, a: CREATOR, sig: 's', slot: 1, bundle: '7c63', note: 'Jito bundle.' };
  const links = [{ ...base, b: E7HH, tipped: true }, { ...base, b: GTNB }, { ...base, b: GG3S }];
  const r = applySniperChecks(links, new Map([[E7HH, { sniper: true }], [GTNB, { sniper: false }], [GG3S, { sniper: false }]]));
  assert.deepEqual([r.dropped.sniper, r.downgraded], [1, 2]);
  for (const l of r.links) {
    assert.equal(l.level, 'likely');
    assert.match(l.note, /so the bundle may have been put together by that sniper around transactions it saw/);
    assert.doesNotMatch(l.note, /most likely/);
  }
});

test('two exits to one address in the same second read "in the same second", never "0 s apart"', () => {
  const out = (sol, slot, t, sig) => ({ to: 'SINK', dest: 'SINK', sol, time: t, sig, slot, destSig: sig, destSlot: slot, destTime: t, relays: [] });
  const traced = w => ['A', 'B'].includes(w);
  const same = exitLinks(new Map([['A', { outs: [out(2, 477880280, 5000, 'a1')] }], ['B', { outs: [out(1, 477880280, 5000, 'b1')] }]]), { isTraced: traced });
  assert.equal(same[0].kind, 'common_exit');
  assert.match(same[0].note, /\(2 and 1 SOL, in the same second\)/);
  assert.doesNotMatch(same[0].note, /0 s apart/);
  const later = exitLinks(new Map([['A', { outs: [out(2, 477880280, 5000, 'a1')] }], ['B', { outs: [out(1, 477880300, 5200, 'b1')] }]]), { isTraced: traced });
  assert.match(later[0].note, /\(2 and 1 SOL, 3 min apart\)/);
});

test('a busy tipper\'s transaction count is written with its thousands separator', () => {
  const BD = 'Bd5U2X6i78VDxRyszyw1dm2EeXwWbWeeMpxHY6Adyhy5';
  const l = { kind: 'bundle', level: 'proven', a: 'C3DnKz', b: '3tWyvm', sig: 'B2', slot: 477847031, note: 'Jito bundle.', bundle: '2d88', tippers: [BD], tipAnchor: { sig: 'B0', slot: 477847031 } };
  const act = (addr, sig) => (addr === BD && sig === 'B0' ? { n: 1000, spanSec: 2053, ownShare: 1 } : { n: 10, spanSec: 9e5 });
  const r = filterLinks([l], { actOf: act, busy: a => a.n >= 1000 && a.spanSec < 6 * 3600 });
  assert.match(r.links[0].note, /a very busy address at that moment \(1,000 transactions in 34 min\)/);
});

test('QTERM: the amounts of two exits follow the address, never a clause about one wallet\'s sells', () => {
  const out = (sol, slot, t, sig) => ({ to: 'SINK', dest: 'SINK', sol, time: t, sig, slot, destSig: sig, destSlot: slot, destTime: t, relays: [] });
  const sweeps = new Map([['A', { outs: [out(9.0657, 100, 5000, 'a1')] }], ['B', { outs: [out(10.176, 101, 5060, 'b1')] }]]);
  const links = exitLinks(sweeps, { isTraced: w => ['A', 'B'].includes(w), lastSellOf: w => (w === 'B' ? null : 0) });
  assert.match(links[0].note, /^A and B both sent SOL to SINK \(9\.0657 and 10\.176 SOL, 60 s apart\); B sold none of this token in the window, together with no other traced wallet within 10 min\./);
  // after their last sells the amounts stay after "after selling"
  const after = exitLinks(sweeps, { isTraced: w => ['A', 'B'].includes(w), lastSellOf: () => 0 });
  assert.match(after[0].note, /^A and B both sent their SOL to SINK after selling \(9\.0657 and 10\.176 SOL, 60 s apart\), together with/);
});
