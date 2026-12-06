import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// keep every seal of this test out of data/seals
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-seal-test-'));
process.env.SEALS_DIR = path.join(tmp, 'default-seals');
const seal = await import('../src/seal.mjs');
const { sealedText, parseSealMemo, sealMemo } = await import('../public/canonical.js');
const { base58Encode, base58Decode, makeSigner, publicKeyFromSeed, buildSealTx, sealMessage, createSealer, RpcError, MEMO_PROGRAM, COMPUTE_BUDGET_PROGRAM } = seal;
// Windows can hold a file a moment after a child process ends (or an antivirus scan opens it): retry, and
// never let the cleanup fail the run
test.after(() => { try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch (e) { console.error(`could not remove ${tmp}: ${e.code}`); } });
// end a child process and wait until it is gone
const stop = async child => { if (child.exitCode === null && child.signalCode === null) { const gone = new Promise(r => child.once('exit', r)); child.kill(); await gone; } };

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PUP = 'FyGDTJSS1U6F3kgiAxZZAppF1XyzoByg4gTPMcADpump';

// Golden vectors made once with @solana/web3.js 1.99.0 (Keypair.fromSeed, Transaction with
// ComputeBudgetProgram.setComputeUnitLimit, setComputeUnitPrice and a Memo instruction, tx.sign,
// tx.serialize) in a scratch folder outside this repo. The key is an obviously fake test key:
// the seed is 32 bytes of 0x01.
const G = {
  publicKey: 'AKnL4NNf3DGWZJS6cPknBuEGnVsV4A4m5tgebLHaRSZ9',
  secretBase58: '2AXDGYSE4f2sz7tvMMzyHvUfcoJmxudvdhBcmiUSo6iuCXagjUCKEQF21awZnUGxmwD4m9vGXuC3qieHXJQHAcT',
  secretJson: '[1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,138,136,227,221,116,9,241,149,253,82,219,45,60,186,93,114,202,103,9,191,29,148,18,27,243,116,136,1,180,15,111,92]',
  blockhash: 'Cs8KY3PiWrCMAytMsBRQo8EdGbticVtdvufLnb2UhXh',
  rfc8032PublicKeyBase58: 'FVen3X669xLzsi6N2V91DoiyzHzg1uAgqiT8jZ9nS96Z',
  vectors: [
    {
      memo: 'rugdetective/1 FyGDTJSS1U6F3kgiAxZZAppF1XyzoByg4gTPMcADpump proven sha256:0c137e47ca69794f600ee48af717c2dded23ee29265d2ca9e887c0c4f3f15045 prev:-',
      units: 23456, microLamports: 20000,
      messageBase64: 'AQACA4qI4910CfGV/VLbLTy6XXLKZwm/HZQSG/N0iAG0D29cAwZGb+UhFzL/7K26csOb57yM5bvF9xJrLEObOkAAAAAFSlNamSkhBk0k6HFg2jh8fDW13bySu4HkH6hAQQVEjQMKERgfJi00O0JJUFdeZWxzeoGIj5adpKuyucDHztXcAwEABQKgWwAAAQAJAyBOAAAAAAAAAgEAkQFydWdkZXRlY3RpdmUvMSBGeUdEVEpTUzFVNkYza2dpQXhaWkFwcEYxWHl6b0J5ZzRnVFBNY0FEcHVtcCBwcm92ZW4gc2hhMjU2OjBjMTM3ZTQ3Y2E2OTc5NGY2MDBlZTQ4YWY3MTdjMmRkZWQyM2VlMjkyNjVkMmNhOWU4ODdjMGM0ZjNmMTUwNDUgcHJldjot',
      txBase64: 'ATvZRvLdAm523rlzMO6YwBEr+PWP8LaKYHHEDv1YNKTR/hmM49RH1KChzRIyR6Iom7K62gJdekd4WoR6ymJK3AMBAAIDiojj3XQJ8ZX9UtstPLpdcspnCb8dlBIb83SIAbQPb1wDBkZv5SEXMv/srbpyw5vnvIzlu8X3EmssQ5s6QAAAAAVKU1qZKSEGTSTocWDaOHx8NbXdvJK7geQfqEBBBUSNAwoRGB8mLTQ7QklQV15lbHN6gYiPlp2kq7K5wMfO1dwDAQAFAqBbAAABAAkDIE4AAAAAAAACAQCRAXJ1Z2RldGVjdGl2ZS8xIEZ5R0RUSlNTMVU2RjNrZ2lBeFpaQXBwRjFYeXpvQnlnNGdUUE1jQURwdW1wIHByb3ZlbiBzaGEyNTY6MGMxMzdlNDdjYTY5Nzk0ZjYwMGVlNDhhZjcxN2MyZGRlZDIzZWUyOTI2NWQyY2E5ZTg4N2MwYzRmM2YxNTA0NSBwcmV2Oi0=',
    },
    {
      memo: 'rugdetective/1 FyGDTJSS1U6F3kgiAxZZAppF1XyzoByg4gTPMcADpump likely sha256:0c137e47ca69794f600ee48af717c2dded23ee29265d2ca9e887c0c4f3f15045 prev:2CQFmncUfxrqZkKdmobB8iK9Cawka6Zd3x8wGHBemU7C9ny2W6UUjEzfvT5poZjJz1toDpMRtx67Vwuv6DBzik6W',
      units: 31000, microLamports: 160000,
      messageBase64: 'AQACA4qI4910CfGV/VLbLTy6XXLKZwm/HZQSG/N0iAG0D29cAwZGb+UhFzL/7K26csOb57yM5bvF9xJrLEObOkAAAAAFSlNamSkhBk0k6HFg2jh8fDW13bySu4HkH6hAQQVEjQMKERgfJi00O0JJUFdeZWxzeoGIj5adpKuyucDHztXcAwEABQIYeQAAAQAJAwBxAgAAAAAAAgEA6AFydWdkZXRlY3RpdmUvMSBGeUdEVEpTUzFVNkYza2dpQXhaWkFwcEYxWHl6b0J5ZzRnVFBNY0FEcHVtcCBsaWtlbHkgc2hhMjU2OjBjMTM3ZTQ3Y2E2OTc5NGY2MDBlZTQ4YWY3MTdjMmRkZWQyM2VlMjkyNjVkMmNhOWU4ODdjMGM0ZjNmMTUwNDUgcHJldjoyQ1FGbW5jVWZ4cnFaa0tkbW9iQjhpSzlDYXdrYTZaZDN4OHdHSEJlbVU3QzlueTJXNlVVakV6ZnZUNXBvWmpKejF0b0RwTVJ0eDY3Vnd1djZEQnppazZX',
      txBase64: 'AeFgVJyY37/8AuphGrsWeW8wOsh52upnl3o3eQZsK4qT6Wpm3vRptdgnaBMaH8ZVp5jwj/Gw70hQUd63xfSZ8AcBAAIDiojj3XQJ8ZX9UtstPLpdcspnCb8dlBIb83SIAbQPb1wDBkZv5SEXMv/srbpyw5vnvIzlu8X3EmssQ5s6QAAAAAVKU1qZKSEGTSTocWDaOHx8NbXdvJK7geQfqEBBBUSNAwoRGB8mLTQ7QklQV15lbHN6gYiPlp2kq7K5wMfO1dwDAQAFAhh5AAABAAkDAHECAAAAAAACAQDoAXJ1Z2RldGVjdGl2ZS8xIEZ5R0RUSlNTMVU2RjNrZ2lBeFpaQXBwRjFYeXpvQnlnNGdUUE1jQURwdW1wIGxpa2VseSBzaGEyNTY6MGMxMzdlNDdjYTY5Nzk0ZjYwMGVlNDhhZjcxN2MyZGRlZDIzZWUyOTI2NWQyY2E5ZTg4N2MwYzRmM2YxNTA0NSBwcmV2OjJDUUZtbmNVZnhycVprS2Rtb2JCOGlLOUNhd2thNlpkM3g4d0dIQmVtVTdDOW55Mlc2VVVqRXpmdlQ1cG9aakp6MXRvRHBNUnR4NjdWd3V2NkRCemlrNlc=',
    },
  ],
};

// helpers: an independent transaction decoder and a fake chain
function readCompact(buf, o) { let n = 0, shift = 0, b; do { b = buf[o++]; n |= (b & 0x7f) << shift; shift += 7; } while (b & 0x80); return [n, o]; }
function decodeTx(b64) {
  const buf = Buffer.from(b64, 'base64');
  let [nsig, o] = readCompact(buf, 0);
  assert.equal(nsig, 1);
  const signature = buf.subarray(o, o + 64); o += 64;
  const message = buf.subarray(o);
  let p = 3, n;
  [n, p] = readCompact(message, p);
  const keys = []; for (let i = 0; i < n; i++) { keys.push(base58Encode(message.subarray(p, p + 32))); p += 32; }
  const blockhash = base58Encode(message.subarray(p, p + 32)); p += 32;
  [n, p] = readCompact(message, p);
  const ixs = [];
  for (let i = 0; i < n; i++) {
    const program = message[p++];
    let na, nd;
    [na, p] = readCompact(message, p); const accounts = [...message.subarray(p, p + na)]; p += na;
    [nd, p] = readCompact(message, p); const data = message.subarray(p, p + nd); p += nd;
    ixs.push({ program, accounts, data });
  }
  assert.equal(p, message.length, 'no trailing bytes');
  return { sig: base58Encode(signature), signature, message, header: [...message.subarray(0, 3)], keys, blockhash, ixs, memo: ixs[2].data.toString('utf8'), unitLimit: ixs[0].data.readUInt32LE(1), unitPrice: Number(ixs[1].data.readBigUInt64LE(1)) };
}
const SPKI = Buffer.from('302a300506032b6570032100', 'hex');
const verifySig = (tx, addr) => crypto.verify(null, tx.message, crypto.createPublicKey({ key: Buffer.concat([SPKI, base58Decode(addr)]), format: 'der', type: 'spki' }), tx.signature);

// A chain in memory: a block every 400 ms, blockhashes valid for 150 blocks, transactions visible
// 1.2 s after they are sent unless `drop(n)` says the n-th distinct transaction is lost.
// The options live in `o` (returned as chain.o), so a test can change them on the way: chain.o.simErr = null
// funds an empty wallet, for example.
function fakeChain(opts = {}) {
  const o = { drop: () => false, simErr: null, units: 7123, sendError: () => null, finalized: true, statusErrors: 0, balance: 20_000_000, hooks: {}, ...opts };
  const t0 = Date.parse('2026-12-05T12:00:00Z');
  let clock = t0;
  const height = () => 5000 + Math.floor((clock - t0) / 400);
  const st = { calls: [], sends: [], unique: new Map(), landed: new Map(), blockhashes: 0, lastValid: [], probes: [] };
  const parsedTx = l => ({
    slot: l.slot, blockTime: Math.floor(l.visibleAt / 1000), version: 'legacy',
    meta: { err: null, fee: 5000 + Math.ceil(l.tx.unitLimit * l.tx.unitPrice / 1e6), logMessages: [`Program log: Memo (len ${Buffer.byteLength(l.tx.memo)}): "${l.tx.memo}"`] },
    transaction: {
      signatures: [l.tx.sig],
      message: {
        accountKeys: [{ pubkey: l.tx.keys[0], signer: true, writable: true, source: 'transaction' }, { pubkey: COMPUTE_BUDGET_PROGRAM, signer: false, writable: false, source: 'transaction' }, { pubkey: MEMO_PROGRAM, signer: false, writable: false, source: 'transaction' }],
        instructions: [{ programId: COMPUTE_BUDGET_PROGRAM, accounts: [], data: 'x', stackHeight: null }, { programId: COMPUTE_BUDGET_PROGRAM, accounts: [], data: 'y', stackHeight: null }, { parsed: l.tx.memo, program: 'spl-memo', programId: MEMO_PROGRAM, stackHeight: null }],
        recentBlockhash: l.tx.blockhash,
      },
    },
  });
  async function rpc(method, params) {
    st.calls.push(method);
    if (o.hooks[method]) await o.hooks[method](params);
    switch (method) {
      case 'getLatestBlockhash': {
        st.blockhashes++;
        const lastValidBlockHeight = height() + 150;
        st.lastValid.push(lastValidBlockHeight);
        return { context: { slot: height() }, value: { blockhash: base58Encode(crypto.createHash('sha256').update('blockhash ' + st.blockhashes).digest()), lastValidBlockHeight } };
      }
      case 'simulateTransaction': {
        const tx = decodeTx(params[0]);
        assert.equal(params[1].sigVerify, false);
        st.probes.push(tx);
        return { context: { slot: height() }, value: { err: o.simErr, logs: [], unitsConsumed: o.simErr ? 0 : o.units, probe: tx.unitLimit } };
      }
      case 'sendTransaction': {
        const tx = decodeTx(params[0]);
        st.sends.push({ ...tx, at: clock, height: height(), skipPreflight: !!params[1].skipPreflight });
        if (!st.unique.has(tx.sig)) {
          const n = st.unique.size + 1;
          st.unique.set(tx.sig, { ...tx, at: clock, height: height(), n });
          const err = o.sendError(n);
          if (err && !err.transport && !err.landed) throw err; // rejected by preflight: never broadcast
          if (!o.drop(n)) st.landed.set(tx.sig, { slot: 900000 + n, visibleAt: clock + 1200, tx });
          if (err) throw err; // broadcast, but the answer was lost
        }
        return tx.sig;
      }
      case 'getSignatureStatuses': {
        if (o.statusErrors > 0) { o.statusErrors--; throw new RpcError('getSignatureStatuses: HTTP 503', { transport: true }); }
        const l = st.landed.get(params[0][0]);
        return { context: { slot: height() }, value: [l && clock >= l.visibleAt ? { slot: l.slot, confirmations: null, err: null, status: { Ok: null }, confirmationStatus: 'confirmed' } : null] };
      }
      case 'getBlockHeight': return height();
      case 'getTransaction': {
        const l = st.landed.get(params[0]);
        if (!l || clock < l.visibleAt) return null;
        if (params[1].commitment === 'finalized' && !o.finalized) return null;
        return parsedTx(l);
      }
      case 'getBlockTime': return Math.floor(clock / 1000);
      case 'getBalance': return { context: { slot: height() }, value: o.balance };
      case 'getGenesisHash': return 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG'; // devnet
      default: throw new Error('unexpected RPC method ' + method);
    }
  }
  return { rpc, sleep: async ms => { clock += ms; }, now: () => clock, st, height, o };
}

let dirN = 0;
function sealer(chain, extra = {}) {
  const dir = path.join(tmp, 'seals-' + ++dirN);
  const casesDir = path.join(tmp, 'cases-' + dirN);
  fs.mkdirSync(casesDir, { recursive: true });
  const s = createSealer({ secret: G.secretBase58, rpc: chain.rpc, sleep: chain.sleep, now: chain.now, cluster: 'devnet', dir, casesDir, log: () => {}, ...extra });
  return Object.assign(s, { dir, casesDir });
}
const makeCase = (over = {}) => ({
  version: 2, mint: PUP, source: 'manual', generatedAt: '2026-12-05T10:00:00.000Z',
  token: { mint: PUP, name: 'pup', symbol: 'pup' },
  market: { peak: { mcap: 69000 }, series: [[1, 2, 3], [4, 5, 6]] },
  findings: [{ id: 'F1', level: 'proven', title: 'A finding', text: 'Plain words.' }],
  verdict: { level: 'proven', label: 'Coordinated rug', crashed: true },
  usage: { coingeckoCalls: 5 }, memo: { mode: 'template', text: 'Memo.', usage: { input_tokens: 1 } },
  ...over,
});
const sha = c => crypto.createHash('sha256').update(sealedText(c), 'utf8').digest('hex');
const index = s => JSON.parse(fs.readFileSync(path.join(s.dir, PUP, 'index.json'), 'utf8'));

// base58, keys, transaction bytes
test('base58 matches the standard vectors and round trips', () => {
  const vectors = [['', ''], ['61', '2g'], ['626262', 'a3gV'], ['636363', 'aPEr'], ['516b6fcd0f', 'ABnLTmg'], ['bf4f89001e670274dd', '3SEo3LWLoPntC'], ['572e4794', '3EFU7m'], ['ecac89cad93923c02321', 'EJDM8drfXA6uyA'], ['10c8511e', 'Rt5zm'], ['00000000000000000000', '1111111111'], ['00eb15231dfceb60925886b67d065299925915aeb172c06647', '1NS17iag9jJgTHD1VXjvLCEnZuQ3rJDE9L']];
  for (const [hex, b58] of vectors) {
    assert.equal(base58Encode(Buffer.from(hex, 'hex')), b58);
    assert.equal(base58Decode(b58).toString('hex'), hex);
  }
  for (let i = 0; i < 200; i++) {
    const b = crypto.randomBytes(i % 70);
    if (i % 3 === 0 && b.length) b[0] = 0;
    assert.deepEqual(base58Decode(base58Encode(b)), b);
  }
  assert.throws(() => base58Decode('0OIl'));
  assert.equal(base58Encode(base58Decode(MEMO_PROGRAM)), MEMO_PROGRAM);
  assert.equal(base58Decode(COMPUTE_BUDGET_PROGRAM).length, 32);
});

test('secret parsing in both forms and public key derivation match known vectors', () => {
  // RFC 8032 section 7.1, test 1
  const seed = Buffer.from('9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60', 'hex');
  const pub = publicKeyFromSeed(seed);
  assert.equal(pub.toString('hex'), 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a');
  assert.equal(base58Encode(pub), G.rfc8032PublicKeyBase58);
  const rfc = makeSigner(base58Encode(Buffer.concat([seed, pub])));
  assert.equal(rfc.sign(Buffer.alloc(0)).toString('hex'), 'e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b');
  // the fake test key in base58 and in the Solana CLI JSON form
  for (const form of [G.secretBase58, G.secretJson, `  ${G.secretBase58}\n`]) {
    const s = makeSigner(form);
    assert.equal(s.address, G.publicKey);
    assert.equal(base58Encode(s.publicKey), G.publicKey);
    assert.equal(JSON.stringify(s), JSON.stringify({ address: G.publicKey }), 'serializing a signer shows only the address');
  }
  // a public key that does not belong to the seed, wrong lengths and junk are refused without echoing the input
  const mismatched = base58Encode(Buffer.concat([Buffer.alloc(32, 1), pub]));
  const junk = [mismatched, base58Encode(Buffer.alloc(32, 1)), '[1,2,3]', '[1,2,x]', 'not base58 0OIl', JSON.stringify(Array(64).fill(256))];
  for (const bad of junk) {
    let err = null;
    try { makeSigner(bad); } catch (e) { err = e; }
    assert.ok(err, bad.slice(0, 12));
    assert.ok(!err.message.includes(bad) && !err.message.includes(bad.slice(0, 20)), err.message);
  }
  assert.throws(() => makeSigner(mismatched), /does not match/);
});

test('the seal transaction bytes equal the @solana/web3.js golden vectors', () => {
  const signer = makeSigner(G.secretBase58);
  for (const v of G.vectors) {
    const msg = sealMessage({ payer: signer.publicKey, blockhash: G.blockhash, unitLimit: v.units, unitPrice: v.microLamports, memo: v.memo });
    assert.equal(msg.toString('base64'), v.messageBase64);
    const tx = buildSealTx(signer, { blockhash: G.blockhash, unitLimit: v.units, unitPrice: v.microLamports, memo: v.memo });
    assert.equal(tx.base64, v.txBase64);
    const d = decodeTx(tx.base64);
    assert.deepEqual(d.header, [1, 0, 2]);
    assert.deepEqual(d.keys, [G.publicKey, COMPUTE_BUDGET_PROGRAM, MEMO_PROGRAM]);
    assert.deepEqual(d.ixs.map(i => [i.program, i.accounts]), [[1, []], [1, []], [2, [0]]]);
    assert.equal(d.memo, v.memo);
    assert.ok(verifySig(d, G.publicKey));
  }
  assert.equal(seal.feeLamports(23456, 20000), 5000 + 470);
});

// sealing against a fake chain
test('sealing off: no key means nothing is written, a bad key is refused without echoing it', async () => {
  const chain = fakeChain();
  const off = sealer(chain, { secret: '' });
  assert.deepEqual(await off.sealCase(makeCase()), { skipped: 'no key' });
  assert.equal(fs.existsSync(off.dir), false);
  assert.equal(off.agentWallet(), null);
  assert.equal(await off.retryPending(), 0);
  assert.equal(chain.st.calls.length, 0);
  const logs = [];
  const badKey = 'xxNotAKey0OIl';
  const bad = sealer(chain, { secret: badKey, log: m => logs.push(m) });
  assert.deepEqual(await bad.sealCase(makeCase()), { skipped: 'bad key' });
  assert.ok(logs.length && logs.every(l => !l.includes(badKey)));
  assert.equal(fs.existsSync(bad.dir), false);
});

test('sealCase writes the snapshot once, confirms, and skips an unchanged case', async () => {
  const chain = fakeChain();
  const s = sealer(chain);
  const c = makeCase();
  const r = await s.sealCase(c);
  assert.equal(r.status, 'confirmed');
  assert.equal(r.sha256, sha(c));
  assert.ok(seal.isSignature(r.sig));
  const snapFile = path.join(s.dir, PUP, r.sha256 + '.json');
  assert.equal(fs.readFileSync(snapFile, 'utf8'), sealedText(c));
  const e = index(s).seals[0];
  assert.equal(index(s).mint, PUP);
  assert.equal(e.status, 'confirmed');
  assert.equal(e.prev, null);
  assert.equal(e.level, 'proven');
  assert.equal(e.cluster, 'devnet');
  assert.equal(e.signer, G.publicKey);
  assert.equal(e.attempts, 1);
  assert.equal(e.slot, 900001);
  assert.ok(Number.isFinite(e.blockTime) && e.sealedAt && e.createdAt);
  assert.equal(e.unitsConsumed, 7123);
  assert.equal(e.unitLimit, Math.ceil(7123 * 1.15) + 1000);
  assert.equal(e.fee, 5000 + Math.ceil(e.unitLimit * 20000 / 1e6));
  assert.equal(e.tx, undefined, 'the signed transaction is dropped once confirmed');
  const sent = [...chain.st.unique.values()][0];
  assert.equal(sent.memo, sealMemo({ mint: PUP, level: 'proven', sha256: r.sha256, prev: null }));
  assert.equal(sent.unitPrice, 20000);
  assert.ok(verifySig(sent, G.publicKey));

  // unchanged evidence, or only the volatile fields changed: skipped, nothing sent, snapshot untouched
  const again = await s.sealCase(makeCase());
  assert.equal(again.skipped, 'unchanged');
  const volatile = await s.sealCase(makeCase({ generatedAt: '2027-01-01T00:00:00.000Z', usage: { coingeckoCalls: 99 }, memo: { mode: 'template', text: 'Memo.', usage: { input_tokens: 7 } } }));
  assert.equal(volatile.skipped, 'unchanged');
  assert.equal(chain.st.unique.size, 1);
  assert.equal(index(s).seals.length, 1);

  // a snapshot that holds the sealed bytes is never written again
  const old = new Date('2026-01-01T00:00:00Z');
  fs.utimesSync(snapFile, old, old);
  assert.equal((await s.sealCase(c)).skipped, 'unchanged');
  const idx = index(s); idx.seals[0].status = 'failed';
  fs.writeFileSync(path.join(s.dir, PUP, 'index.json'), JSON.stringify(idx));
  assert.equal((await s.sealCase(c)).status, 'confirmed');
  assert.equal(fs.statSync(snapFile).mtimeMs, old.getTime(), 'the intact snapshot was not touched');

  // one left broken by an interrupted write (it no longer hashes to its name) is written whole again,
  // also when the case is unchanged since its seal
  fs.writeFileSync(snapFile, sealedText(c).slice(0, 40));
  assert.equal((await s.sealCase(c)).skipped, 'unchanged');
  assert.equal(fs.readFileSync(snapFile, 'utf8'), sealedText(c));
  assert.deepEqual(fs.readdirSync(path.join(s.dir, PUP)).filter(f => f.endsWith('.tmp')), [], 'no tmp file left');
});

test('a broken snapshot found before the first seal is repaired before the seal is sent', async () => {
  const chain = fakeChain();
  const s = sealer(chain);
  const c = makeCase({ findings: [{ id: 'F9', level: 'likely', title: 'Big', text: 'x'.repeat(50000) }] });
  const snapFile = path.join(s.dir, PUP, sha(c) + '.json');
  fs.mkdirSync(path.dirname(snapFile), { recursive: true });
  fs.writeFileSync(snapFile, sealedText(c).slice(0, 4096)); // what a crash during the first write leaves
  let atSend = null;
  chain.o.hooks.sendTransaction = () => { atSend = sha(c) === crypto.createHash('sha256').update(fs.readFileSync(snapFile)).digest('hex'); };
  const r = await s.sealCase(c);
  assert.equal(r.status, 'confirmed');
  assert.equal(atSend, true, 'the snapshot held the sealed bytes before the transaction went out');
  assert.equal(fs.readFileSync(snapFile, 'utf8'), sealedText(c));
});

test('a second version chains prev to the first seal', async () => {
  const chain = fakeChain();
  const s = sealer(chain);
  const a = await s.sealCase(makeCase());
  const b = await s.sealCase(makeCase({ verdict: { level: 'likely', label: 'Likely coordinated', crashed: true } }));
  assert.equal(b.status, 'confirmed');
  assert.notEqual(a.sha256, b.sha256);
  const [e1, e2] = index(s).seals;
  assert.equal(e2.prev, e1.sig);
  const memo = parseSealMemo(chain.st.unique.get(b.sig).memo);
  assert.deepEqual(memo, { version: 1, mint: PUP, level: 'likely', sha256: b.sha256, prev: a.sig });
  const list = s.listSeals(PUP);
  assert.equal(list.agentWallet, G.publicKey);
  assert.equal(list.cluster, 'devnet');
  assert.deepEqual(list.seals.map(x => x.sha256), [b.sha256, a.sha256], 'newest first');
  assert.deepEqual(Object.keys(list.seals[0]).sort(), ['blockTime', 'level', 'prev', 'sealedAt', 'sha256', 'sig', 'slot', 'status']);
  assert.deepEqual(s.recentSeals(30).map(x => x.sig), [b.sig, a.sig]);
  assert.equal(s.sealedCount(), 1);
  assert.equal(s.latestSeal(PUP).sha256, b.sha256);
});

test('an expired blockhash is replaced only after it expired and a last status check finds nothing', async () => {
  const chain = fakeChain({ drop: n => n === 1 });
  const s = sealer(chain);
  const r = await s.sealCase(makeCase());
  assert.equal(r.status, 'confirmed');
  const [first, second] = [...chain.st.unique.values()];
  assert.equal(chain.st.unique.size, 2);
  assert.equal(r.sig, second.sig);
  assert.notEqual(first.blockhash, second.blockhash);
  assert.ok(second.height > chain.st.lastValid[0], `resent at height ${second.height}, first valid until ${chain.st.lastValid[0]}`);
  assert.ok(chain.st.sends.some(x => x.sig === first.sig && x.skipPreflight), 'the first transaction was rebroadcast while it was valid');
  assert.equal(second.unitPrice, 40000, 'the price doubles on a new attempt');
  const e = index(s).seals[0];
  assert.equal(e.attempts, 2);
  assert.deepEqual(e.tried, [first.sig]);
  assert.equal(e.fee, 5000 + Math.ceil(e.unitLimit * 40000 / 1e6));
});

test('a seal that never lands is marked failed after 5 attempts', async () => {
  const chain = fakeChain({ drop: () => true });
  const s = sealer(chain, { retryMs: 90e3 });
  const r = await s.sealCase(makeCase());
  assert.equal(r.status, 'pending');
  let moved = 0;
  for (let i = 0; i < 12 && index(s).seals[0].status === 'pending'; i++) moved += await s.retryPending();
  const e = index(s).seals[0];
  assert.equal(e.status, 'failed');
  assert.match(e.error, /^not sealed after 5 attempts: the blockhash expired/);
  assert.equal(chain.st.unique.size, 5);
  assert.deepEqual([...chain.st.unique.values()].map(t => t.unitPrice), [20000, 40000, 80000, 160000, 320000]);
  assert.ok(moved >= 3, `moved ${moved}`);
  assert.equal(await s.retryPending(), 0, 'nothing pending any more');
  assert.equal(s.listSeals(PUP).seals.length, 0, 'failed seals are not listed by default');
  assert.equal(s.listSeals(PUP, { all: true }).seals[0].status, 'failed');
});

test('a wallet without SOL sends nothing and uses no attempt; it backs off and fails only after 24 hours', async () => {
  const chain = fakeChain({ simErr: 'AccountNotFound' });
  const s = sealer(chain);
  const r = await s.sealCase(makeCase());
  assert.equal(r.status, 'pending');
  assert.match(r.error, /no SOL/);
  const e0 = index(s).seals[0];
  assert.deepEqual([e0.attempts, e0.failures], [0, 1]);
  assert.equal(Date.parse(e0.nextTryAt) - Date.parse(e0.createdAt), 5 * 60e3, 'the next try waits 5 minutes');
  assert.equal(chain.st.probes.length, 1, 'no second try within the same call');
  // the server's 10 minute timer for 30 hours: tries only when due, waiting 5, 10, 20, then 30 minutes
  const tries = [];
  for (let i = 0; i < 180 && index(s).seals[0].status === 'pending'; i++) {
    await chain.sleep(10 * 60e3);
    const n = chain.st.probes.length;
    await s.retryPending();
    if (chain.st.probes.length > n) tries.push(Math.round((chain.now() - Date.parse(e0.createdAt)) / 60e3));
  }
  const e = index(s).seals[0];
  assert.equal(e.status, 'failed');
  assert.match(e.error, /^not sealed within 24 hours: the agent wallet has no SOL/);
  assert.equal(e.attempts, 0);
  assert.equal(chain.st.sends.length, 0, 'nothing was ever sent');
  assert.deepEqual(tries.slice(0, 6), [10, 20, 40, 70, 100, 130], 'minutes after the first try');
  assert.equal(tries.length, 49, 'tries in 24 hours: 10, 20, 40, then every 30 minutes up to 1420');
  assert.equal(tries.at(-1), 1420);
  // Agave 4.x (devnet, December 2026) reports an unfunded fee payer as InvalidAccountForFee
  const agave = fakeChain({ simErr: 'InvalidAccountForFee' });
  const s2 = sealer(agave);
  const r2 = await s2.sealCase(makeCase());
  assert.match(r2.error, /no SOL/);
  assert.equal(index(s2).seals[0].attempts, 0);
});

test('an RPC outage uses no attempt, and the seal goes out by itself once the RPC is back', async () => {
  let down = true;
  const chain = fakeChain();
  chain.o.hooks.getLatestBlockhash = () => { if (down) throw new RpcError('getLatestBlockhash: network error', { transport: true }); };
  const s = sealer(chain);
  const r = await s.sealCase(makeCase());
  assert.equal(r.status, 'pending');
  assert.deepEqual([index(s).seals[0].attempts, index(s).seals[0].failures], [0, 2], 'two quick tries, nothing sent');
  for (let i = 0; i < 3; i++) { await chain.sleep(10 * 60e3); await s.retryPending(); }
  assert.equal(index(s).seals[0].status, 'pending');
  assert.equal(index(s).seals[0].attempts, 0);
  down = false;
  for (let i = 0; i < 12 && index(s).seals[0].status === 'pending'; i++) { await chain.sleep(10 * 60e3); await s.retryPending(); }
  const e = index(s).seals[0];
  assert.equal(e.status, 'confirmed');
  assert.equal(e.attempts, 1);
  assert.equal(chain.st.unique.size, 1);
  assert.equal(e.nextTryAt, undefined);
});

test('retryPending seals saved cases that have no live seal of their current version, a few per pass', async () => {
  const chain = fakeChain();
  const s = sealer(chain);
  const write = (mint, c) => fs.writeFileSync(path.join(s.casesDir, mint + '.json'), JSON.stringify(c));
  const mints = Array.from({ length: 7 }, (_, i) => base58Encode(crypto.createHash('sha256').update('mint ' + i).digest()));
  for (const m of mints) write(m, makeCase({ mint: m, token: { mint: m, name: 'T', symbol: 'T' } }));
  write(PUP, makeCase());
  await s.sealCase(makeCase()); // pup is sealed already
  const sealedNow = () => [...mints, PUP].filter(m => s.latestSeal(m) && s.latestSeal(m).status === 'confirmed').length;
  // an empty wallet: no sweep at all
  chain.o.balance = 0;
  await chain.sleep(61e3);
  assert.equal(await s.retryPending(), 0);
  assert.equal(sealedNow(), 1);
  // funded: 5 a pass, then the rest
  chain.o.balance = 20_000_000;
  await chain.sleep(61e3);
  assert.equal(await s.retryPending(), 5);
  assert.equal(sealedNow(), 6);
  assert.equal(await s.retryPending(), 2);
  assert.equal(sealedNow(), 8);
  assert.equal(await s.retryPending(), 0, 'everything is sealed');
  // scripts/seal.mjs asks for no sweep
  write(mints[0], makeCase({ mint: mints[0], token: { mint: mints[0], name: 'T', symbol: 'T' }, verdict: { level: 'likely', label: 'New memo', crashed: true } }));
  assert.equal(await s.retryPending({ sweep: false }), 0);
  // a case rewritten after its seal (a new memo, a run from the command line) is sealed again, chained to the old seal
  const old = s.latestSeal(mints[0]);
  assert.equal(await s.retryPending(), 1);
  const now = s.latestSeal(mints[0]);
  assert.notEqual(now.sha256, old.sha256);
  assert.equal(now.prev, old.sig);
  assert.equal(now.level, 'likely');
  // a version whose seal failed waits 6 hours before the sweep tries it again
  const idxFile = path.join(s.dir, mints[1], 'index.json');
  const idx = JSON.parse(fs.readFileSync(idxFile, 'utf8'));
  idx.seals.at(-1).status = 'failed'; idx.seals.at(-1).createdAt = new Date(chain.now()).toISOString();
  fs.writeFileSync(idxFile, JSON.stringify(idx));
  assert.equal(await s.retryPending(), 0);
  await chain.sleep(6 * 3600e3 + 1000);
  assert.equal(await s.retryPending(), 1);
  assert.equal(s.latestSeal(mints[1]).status, 'confirmed');
});

test('preflight rejection clears the signature; a lost or "already processed" answer keeps checking the same signature', async () => {
  const rejected = fakeChain({ sendError: n => (n === 1 ? new RpcError('sendTransaction: Transaction simulation failed: Blockhash not found') : null) });
  const s1 = sealer(rejected);
  const r1 = await s1.sealCase(makeCase());
  assert.equal(r1.status, 'confirmed');
  assert.equal(index(s1).seals[0].attempts, 2);
  assert.equal(index(s1).seals[0].tried.length, 1);

  const lost = fakeChain({ sendError: n => (n === 1 ? new RpcError('sendTransaction: timed out', { transport: true }) : null) });
  const s2 = sealer(lost);
  const r2 = await s2.sealCase(makeCase());
  assert.equal(r2.status, 'confirmed');
  assert.equal(lost.st.unique.size, 1, 'no second transaction while the first could still land');
  assert.equal(index(s2).seals[0].attempts, 1);

  // a retried request whose first try already landed the transaction: the node says so through preflight
  const already = Object.assign(new RpcError('sendTransaction: Transaction simulation failed: This transaction has already been processed', { code: -32002 }), { landed: true });
  const twice = fakeChain({ sendError: n => (n === 1 ? already : null) });
  const s3 = sealer(twice);
  const r3 = await s3.sealCase(makeCase());
  assert.equal(r3.status, 'confirmed');
  assert.equal(twice.st.unique.size, 1, 'the landed transaction is not replaced');
  assert.equal(r3.sig, [...twice.st.unique.keys()][0]);
  assert.equal(index(s3).seals[0].attempts, 1);
  assert.equal(index(s3).seals[0].tried, undefined);
});

test('passing RPC errors while polling do not end the wait', async () => {
  const chain = fakeChain({ statusErrors: 3 });
  const s = sealer(chain);
  const r = await s.sealCase(makeCase());
  assert.equal(r.status, 'confirmed');
  assert.equal(chain.st.unique.size, 1);
  assert.equal(index(s).seals[0].error, undefined, 'a confirmed entry carries no error');
});

test('an older version still pending is superseded by a newer one', async () => {
  const chain = fakeChain({ drop: n => n <= 2 });
  const s = sealer(chain, { confirmMs: 10e3, retryMs: 90e3 });
  const a = await s.sealCase(makeCase());
  assert.equal(a.status, 'pending');
  const b = await s.sealCase(makeCase({ verdict: { level: 'signal', label: 'Signal', crashed: true } }));
  assert.equal(b.status, 'pending');
  for (let i = 0; i < 6 && index(s).seals.some(x => x.status === 'pending'); i++) await s.retryPending();
  const [ea, eb] = index(s).seals;
  assert.equal(ea.status, 'failed');
  assert.equal(ea.error, 'a newer version of the case was sealed instead');
  assert.equal(eb.status, 'confirmed');
  assert.equal(eb.prev, null);
});

test('two seals of the same case at once send one transaction', async () => {
  const chain = fakeChain();
  const s = sealer(chain);
  const [x, y] = await Promise.all([s.sealCase(makeCase()), s.sealCase(makeCase())]);
  assert.deepEqual([x.skipped || x.status, y.skipped || y.status].sort(), ['confirmed', 'unchanged']);
  assert.equal(chain.st.unique.size, 1);
  assert.equal(fs.existsSync(path.join(s.dir, PUP, '.lock')), false, 'the lock file is removed');
});

test('readSnapshot returns the sealed bytes and rejects path tricks', async () => {
  const chain = fakeChain();
  const s = sealer(chain);
  const c = makeCase();
  const { sha256: h } = await s.sealCase(c);
  assert.equal(s.readSnapshot(PUP, h).toString('utf8'), sealedText(c));
  fs.writeFileSync(path.join(tmp, 'secret.json'), 'outside');
  const tricks = [
    ['../' + PUP, h], [PUP, '../index'], [PUP, '..\\index'], [PUP, h.toUpperCase()], [PUP, h.slice(1)], [PUP, h + '/../x'],
    ['..', h], ['tx', h], [PUP + '/..', h], [PUP + '\\..', h], [null, null], [PUP, 'index'], [PUP, '../../secret'],
    [PUP, ('..' + path.sep).repeat(4) + 'secret'], ['/etc/passwd', h], ['C:\\Windows', h], [PUP, undefined],
  ];
  for (const [m, x] of tricks) assert.equal(s.readSnapshot(m, x), null, `${m} ${x}`);
  assert.equal(s.readSnapshot(PUP, 'f'.repeat(64)), null, 'unknown hash');
});

test('readSealTx reads the memo, checks the signer and the stored snapshot, and caches finalized results', async () => {
  const chain = fakeChain();
  const s = sealer(chain);
  const c = makeCase();
  const { sig, sha256: h } = await s.sealCase(c);
  const n0 = chain.st.calls.length;
  const r = await s.readSealTx(sig);
  assert.equal(r.ok, true);
  assert.equal(r.memo, sealMemo({ mint: PUP, level: 'proven', sha256: h, prev: null }));
  assert.deepEqual([r.mint, r.level, r.sha256, r.prev, r.signer, r.agentWallet, r.signerIsAgent, r.storedMatch, r.cluster, r.slot], [PUP, 'proven', h, null, G.publicKey, G.publicKey, true, true, 'devnet', 900001]);
  assert.ok(fs.existsSync(path.join(s.dir, 'tx', 'devnet', sig + '.json')), 'finalized result cached, under its cluster');
  const n1 = chain.st.calls.length;
  assert.equal(n1 - n0, 1, 'one getTransaction call');
  const again = await s.readSealTx(sig);
  assert.equal(chain.st.calls.length, n1, 'served from the cache');
  assert.equal(again.ok, true);
  // a snapshot that no longer hashes to the memo hash
  fs.writeFileSync(path.join(s.dir, PUP, h + '.json'), 'edited');
  assert.equal((await s.readSealTx(sig)).storedMatch, false);
  // bad input never reaches the RPC, and neither does a signature that is not one of this agent's seals
  const n2 = chain.st.calls.length;
  for (const bad of ['abc', '../../x', '0'.repeat(88), null, sig + 'x'.repeat(10)]) assert.equal((await s.readSealTx(bad)).ok, false);
  const strangers = Array.from({ length: 20 }, () => base58Encode(crypto.randomBytes(64)));
  for (const x of strangers) {
    const u = await s.readSealTx(x);
    assert.equal(u.ok, false);
    assert.equal(u.error, 'That transaction is not a seal of this agent on devnet');
  }
  assert.equal(chain.st.calls.length, n2, 'no RPC call for any of them');
  assert.deepEqual(fs.readdirSync(path.join(s.dir, 'tx', 'devnet')), [sig + '.json'], 'nothing cached for them');
  // another wallet reading the same seal (from the same folder) does not call it its own, and does not cache it
  const otherKey = base58Encode(Buffer.concat([Buffer.alloc(32, 2), publicKeyFromSeed(Buffer.alloc(32, 2))]));
  const other = createSealer({ secret: otherKey, rpc: chain.rpc, cluster: 'devnet', dir: s.dir, log: () => {} });
  const o = await other.readSealTx(sig);
  assert.equal(o.signerIsAgent, false);
  assert.equal(o.ok, false);
  const copy = path.join(tmp, 'other-copy');
  fs.mkdirSync(path.join(copy, PUP), { recursive: true });
  fs.copyFileSync(path.join(s.dir, PUP, 'index.json'), path.join(copy, PUP, 'index.json'));
  const other2 = createSealer({ secret: otherKey, rpc: chain.rpc, cluster: 'devnet', dir: copy, log: () => {} });
  assert.equal((await other2.readSealTx(sig)).signerIsAgent, false);
  assert.equal(fs.existsSync(path.join(copy, 'tx', 'devnet', sig + '.json')), false, 'a transaction not signed by this agent is not cached');
  // a confirmed but not yet finalized transaction is not cached
  const young = fakeChain({ finalized: false });
  const sy = sealer(young);
  const ry = await sy.sealCase(makeCase());
  assert.equal((await sy.readSealTx(ry.sig)).ok, true);
  assert.equal(fs.existsSync(path.join(sy.dir, 'tx', 'devnet', ry.sig + '.json')), false);
});

test('readSealTx remembers a seal the chain does not know for 2 minutes and limits chain reads for everyone', async () => {
  const chain = fakeChain();
  const s = sealer(chain);
  await s.sealCase(makeCase());
  // seal signatures in the index that never landed (as after a crash), so every read finds nothing
  const idxFile = path.join(s.dir, PUP, 'index.json');
  const idx = JSON.parse(fs.readFileSync(idxFile, 'utf8'));
  const ghosts = Array.from({ length: 7 }, () => base58Encode(crypto.randomBytes(64)));
  idx.seals[0].tried = ghosts;
  fs.writeFileSync(idxFile, JSON.stringify(idx));
  const reads = () => chain.st.calls.filter(m => m === 'getTransaction').length;
  const r0 = reads();
  assert.match((await s.readSealTx(ghosts[0])).error, /^Transaction not found on devnet$/);
  assert.equal(reads() - r0, 2, 'finalized, then confirmed');
  for (let i = 0; i < 5; i++) assert.match((await s.readSealTx(ghosts[0])).error, /not found/);
  assert.equal(reads() - r0, 2, 'remembered: no more reads');
  await chain.sleep(2 * 60e3 + 1);
  await s.readSealTx(ghosts[0]);
  assert.equal(reads() - r0, 4, 'read again after 2 minutes');
  // the bucket refilled to 5 in those 2 minutes and that read took one: 4 more reads now, then wait
  const answers = [];
  for (const g of ghosts.slice(1)) answers.push((await s.readSealTx(g)).error);
  assert.deepEqual(answers, [...Array(4).fill('Transaction not found on devnet'), ...Array(2).fill('Too many seal checks right now; please try again in a minute')]);
  assert.equal(reads() - r0, 4 + 8, 'no chain read for the refused ones');
  // one read a second comes back
  await chain.sleep(1000);
  assert.equal((await s.readSealTx(ghosts[5])).error, 'Transaction not found on devnet');
  assert.match((await s.readSealTx(ghosts[6])).error, /Too many seal checks/);
});

test('a refusal after a lost answer never leads to a second transaction (makeRpc, through fetch)', async () => {
  // the first sendTransaction is broadcast but its answer is lost; the retry reaches a lagging node that
  // answers "Blockhash not found"
  let clock = Date.parse('2026-12-06T00:00:00Z');
  const t0 = clock;
  const height = () => 5000 + Math.floor((clock - t0) / 400);
  const landed = new Map();
  let sendRequests = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const { method, params } = JSON.parse(init.body);
    const ok = result => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result }), { status: 200 });
    switch (method) {
      case 'getLatestBlockhash': return ok({ context: { slot: 1 }, value: { blockhash: base58Encode(crypto.randomBytes(32)), lastValidBlockHeight: height() + 150 } });
      case 'simulateTransaction': return ok({ context: { slot: 1 }, value: { err: null, logs: [], unitsConsumed: 66000 } });
      case 'sendTransaction': {
        sendRequests++;
        const s = base58Encode(Buffer.from(params[0], 'base64').subarray(1, 65));
        if (sendRequests === 1) { landed.set(s, { at: clock + 1200, slot: 777 }); throw new TypeError('fetch failed'); }
        if (sendRequests === 2) return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32002, message: 'Transaction simulation failed: Blockhash not found' } }), { status: 200 });
        if (!landed.has(s)) landed.set(s, { at: clock + 1200, slot: 778 + landed.size });
        return ok(s);
      }
      case 'getSignatureStatuses': { const l = landed.get(params[0][0]); return ok({ context: { slot: 1 }, value: [l && clock >= l.at ? { slot: l.slot, err: null, confirmationStatus: 'confirmed' } : null] }); }
      case 'getBlockHeight': return ok(height());
      case 'getTransaction': return ok(null);
      case 'getBlockTime': return ok(Math.floor(clock / 1000));
      default: throw new Error('unexpected ' + method);
    }
  };
  try {
    const sleep = async ms => { clock += ms; };
    const rpc = seal.makeRpc('http://stub.invalid/', { sleep, count: false });
    const dir = path.join(tmp, 'seals-fetch');
    const s = createSealer({ secret: G.secretBase58, rpc, sleep, now: () => clock, cluster: 'devnet', dir, casesDir: dir, log: () => {} });
    const r = await s.sealCase(makeCase());
    clock += 5000;
    assert.equal(r.status, 'confirmed');
    assert.equal([...landed.values()].filter(l => clock >= l.at).length, 1, 'exactly one seal transaction landed');
    const e = JSON.parse(fs.readFileSync(path.join(dir, PUP, 'index.json'), 'utf8')).seals[0];
    assert.equal(e.attempts, 1);
    assert.equal(e.tried, undefined);
    assert.equal(e.slot, 777);
  } finally { globalThis.fetch = realFetch; }
});

test('makeRpc reports a refusal as a transport error only when an earlier try may have reached a node', async () => {
  const realFetch = globalThis.fetch;
  const answers = [];
  globalThis.fetch = async () => { const a = answers.shift(); if (a instanceof Error) throw a; return a; };
  const err = msg => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32002, message: msg } }), { status: 200 });
  const rpc = seal.makeRpc('http://stub.invalid/', { sleep: async () => {}, count: false });
  const fails = async () => { try { await rpc('sendTransaction', []); } catch (e) { return e; } return null; };
  try {
    answers.push(err('Blockhash not found'));
    assert.equal((await fails()).transport, false, 'a refusal on the first try: never broadcast');
    answers.push(new TypeError('fetch failed'), err('Blockhash not found'));
    assert.equal((await fails()).transport, true, 'after a lost answer');
    answers.push(new Response('bad gateway', { status: 502 }), err('Blockhash not found'));
    assert.equal((await fails()).transport, true, 'after a 5xx');
    answers.push(new Response('slow down', { status: 429 }), err('Blockhash not found'));
    assert.equal((await fails()).transport, false, 'a 429 was not processed');
  } finally { globalThis.fetch = realFetch; }
});

test('the simulation runs an unsigned copy that could never be broadcast', async () => {
  const chain = fakeChain();
  const s = sealer(chain);
  const r = await s.sealCase(makeCase());
  assert.equal(r.status, 'confirmed');
  assert.equal(chain.st.probes.length, 1);
  const probe = chain.st.probes[0], sent = [...chain.st.unique.values()][0];
  assert.ok(probe.signature.every(b => b === 0), 'all-zero signature');
  assert.equal(verifySig(probe, G.publicKey), false);
  assert.equal(probe.unitLimit, 200000);
  assert.equal(probe.memo, sent.memo);
  assert.ok(verifySig(sent, G.publicKey), 'only the transaction sent is signed');
});

test('the cluster is part of a seal: a devnet seal in the same folder never stands in for mainnet', async () => {
  const dir = path.join(tmp, 'seals-clusters');
  const casesDir = path.join(tmp, 'cases-clusters');
  fs.mkdirSync(casesDir, { recursive: true });
  const dev = fakeChain(), main = fakeChain({ units: 9001 }); // different units, so a different transaction
  const devnet = createSealer({ secret: G.secretBase58, rpc: dev.rpc, sleep: dev.sleep, now: dev.now, cluster: 'devnet', dir, casesDir, log: () => {} });
  const mainnet = createSealer({ secret: G.secretBase58, rpc: main.rpc, sleep: main.sleep, now: main.now, cluster: 'mainnet-beta', dir, casesDir, log: () => {} });
  const c = makeCase();
  fs.writeFileSync(path.join(casesDir, PUP + '.json'), JSON.stringify(c));
  const d = await devnet.sealCase(c);
  assert.equal(d.status, 'confirmed');
  assert.equal(mainnet.latestSeal(PUP), null);
  assert.deepEqual(mainnet.listSeals(PUP), { agentWallet: G.publicKey, cluster: 'mainnet-beta', seals: [] });
  assert.deepEqual([mainnet.recentSeals().length, mainnet.sealedCount()], [0, 0]);
  assert.match((await mainnet.verifyCase(PUP)).summary, /no confirmed seal on Solana mainnet-beta/);
  const m = await mainnet.sealCase(c);
  assert.equal(m.status, 'confirmed', 'not skipped as unchanged');
  assert.notEqual(m.sig, d.sig);
  assert.equal(main.st.unique.size, 1);
  const entries = JSON.parse(fs.readFileSync(path.join(dir, PUP, 'index.json'), 'utf8')).seals;
  assert.deepEqual(entries.map(e => [e.cluster, e.prev]), [['devnet', null], ['mainnet-beta', null]], 'the mainnet seal does not name the devnet one as prev');
  assert.deepEqual(mainnet.listSeals(PUP).seals.map(x => x.sig), [m.sig]);
  assert.deepEqual(devnet.listSeals(PUP).seals.map(x => x.sig), [d.sig]);
  assert.equal((await mainnet.verifyCase(PUP)).ok, true);
  assert.equal((await devnet.verifyCase(PUP)).ok, true);
  assert.deepEqual(mainnet.storeClusters(), ['devnet', 'mainnet-beta']);
  assert.ok(fs.existsSync(path.join(dir, 'tx', 'mainnet-beta', m.sig + '.json')) && fs.existsSync(path.join(dir, 'tx', 'devnet', d.sig + '.json')));
  // a devnet signature asked of the mainnet sealer is not one of its seals
  assert.match((await mainnet.readSealTx(d.sig)).error, /not a seal of this agent on mainnet-beta/);
});

test('the lock: a live holder keeps it whatever its age, a silent or dead one loses it, and a holder that lost it stops', async () => {
  const holder = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
  try {
    const chain = fakeChain();
    const s = sealer(chain, { lockWaitMs: 1000 });
    const lock = path.join(s.dir, PUP, '.lock');
    fs.mkdirSync(path.dirname(lock), { recursive: true });
    const plant = (pid, ageMs) => { fs.writeFileSync(lock, JSON.stringify({ pid, id: 'other', t: Date.now() - ageMs })); const t = new Date(Date.now() - ageMs); fs.utimesSync(lock, t, t); };
    // alive and 6 minutes since it last touched the lock (a slow RPC call): still held
    plant(holder.pid, 6 * 60e3);
    assert.equal((await s.sealCase(makeCase())).skipped, 'busy');
    assert.equal(chain.st.unique.size, 0);
    // alive but silent for 31 minutes (hung, or its pid reused): taken over
    plant(holder.pid, 31 * 60e3);
    assert.equal((await s.sealCase(makeCase())).status, 'confirmed');
    // a dead holder: taken over at once
    plant(999999999, 1000); // no such process (a real exited pid could be reused by now)
    assert.equal((await s.sealCase(makeCase({ findings: [] }))).status, 'confirmed');
    assert.equal(fs.existsSync(lock), false);

    // the holder touches the lock while it works: here the lock looks an hour old when the blockhash is
    // asked for, and fresh again when the transaction goes out
    const beat = fakeChain();
    const s2 = sealer(beat);
    const lock2 = path.join(s2.dir, PUP, '.lock');
    let ageAtSend = null;
    beat.o.hooks.getLatestBlockhash = () => { const t = new Date(Date.now() - 3600e3); fs.utimesSync(lock2, t, t); };
    beat.o.hooks.sendTransaction = () => { ageAtSend = Date.now() - fs.statSync(lock2).mtimeMs; };
    assert.equal((await s2.sealCase(makeCase())).status, 'confirmed');
    assert.ok(ageAtSend !== null && ageAtSend < 5000, `lock age at send ${ageAtSend} ms`);

    // another process took the lock while this one waited on the RPC: nothing is sent, the index is left alone
    const stolen = fakeChain();
    const s3 = sealer(stolen);
    const lock3 = path.join(s3.dir, PUP, '.lock');
    stolen.o.hooks.simulateTransaction = () => { fs.writeFileSync(lock3, JSON.stringify({ pid: holder.pid, id: 'thief', t: Date.now() })); };
    const r3 = await s3.sealCase(makeCase());
    assert.equal(r3.status, 'error');
    assert.match(r3.error, /another process took over this seal/);
    assert.equal(stolen.st.sends.length, 0);
    assert.equal(JSON.parse(fs.readFileSync(lock3, 'utf8')).id, 'thief', "the other process's lock is not removed");
    assert.deepEqual(index(s3).seals.map(e => [e.status, e.attempts, e.sig]), [['pending', 0, null]]);
  } finally { await stop(holder); }
});

test('two processes on one seal: the second waits while the first is alive and working', async () => {
  // the child seals and holds its first sendTransaction until we say so; we age its lock as a slow RPC would
  const dir = path.join(tmp, 'seals-two-procs');
  const casesDir = path.join(tmp, 'cases-two-procs');
  fs.mkdirSync(casesDir, { recursive: true });
  const childCode = `
    const fs = await import('node:fs'); const path = await import('node:path');
    const S = await import(${JSON.stringify(new URL('../src/seal.mjs', import.meta.url).href)});
    const dir = ${JSON.stringify(dir)};
    let sent = 0;
    const rpc = async (m, p) => {
      if (m === 'getLatestBlockhash') return { value: { blockhash: S.base58Encode(Buffer.alloc(32, 3)), lastValidBlockHeight: 250 } };
      if (m === 'simulateTransaction') return { value: { err: null, unitsConsumed: 66000 } };
      if (m === 'sendTransaction') { sent++; console.log('SENT'); while (!fs.existsSync(path.join(dir, 'go'))) await new Promise(r => setTimeout(r, 20)); return 'x'; }
      if (m === 'getSignatureStatuses') return { value: [{ slot: 8, err: null, confirmationStatus: 'confirmed' }] };
      if (m === 'getTransaction') return null;
      if (m === 'getBlockTime') return 1;
      if (m === 'getBlockHeight') return 100;
      throw new Error(m);
    };
    const s = S.createSealer({ secret: ${JSON.stringify(G.secretBase58)}, rpc, dir, casesDir: dir, pollMs: 20, log: () => {} });
    const r = await s.sealCase(${JSON.stringify(makeCase())});
    console.log('DONE ' + r.status + ' ' + sent);`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', childCode], { stdio: ['ignore', 'pipe', 'inherit'] });
  let outText = '';
  child.stdout.on('data', d => { outText += d; });
  try {
    for (let i = 0; i < 1500 && !/SENT/.test(outText); i++) await new Promise(r => setTimeout(r, 20));
    assert.match(outText, /SENT/);
    const lock = path.join(dir, PUP, '.lock');
    const t = new Date(Date.now() - 6 * 60e3); fs.utimesSync(lock, t, t);
    const chain = fakeChain({ drop: () => false });
    const parent = createSealer({ secret: G.secretBase58, rpc: chain.rpc, sleep: chain.sleep, now: chain.now, cluster: 'mainnet-beta', dir, casesDir, lockWaitMs: 2000, log: () => {} });
    assert.equal(await parent.retryPending(), 0, 'the pending entry is left to its live holder');
    assert.equal((await parent.sealCase(makeCase())).skipped, 'busy');
    assert.equal(chain.st.sends.length, 0, 'the parent sent nothing');
    fs.writeFileSync(path.join(dir, 'go'), '1');
    await new Promise(r => child.on('exit', r));
    assert.match(outText, /DONE confirmed 1/);
    const e = JSON.parse(fs.readFileSync(path.join(dir, PUP, 'index.json'), 'utf8')).seals;
    assert.deepEqual(e.map(x => [x.status, x.attempts]), [['confirmed', 1]]);
  } finally { await stop(child); }
});

test('verifyCase compares the chain memo, the snapshot and the current case', async () => {
  const chain = fakeChain();
  const s = sealer(chain);
  const c = makeCase();
  const caseFile = path.join(s.casesDir, PUP + '.json');
  fs.writeFileSync(caseFile, JSON.stringify(c, null, 2));
  assert.equal((await s.verifyCase(PUP)).ok, false, 'not sealed yet');
  await s.sealCase(c);
  const v = await s.verifyCase(PUP);
  assert.equal(v.ok, true, v.summary);
  assert.ok(Object.values(v.checks).every(Boolean));
  assert.equal(v.currentHash, sha(c));
  assert.equal(v.snapshotHash, sha(c));
  assert.equal(v.chain.sha256, sha(c));
  assert.match(v.summary, /byte for byte/);
  fs.writeFileSync(caseFile, JSON.stringify(makeCase({ findings: [] })));
  const changed = await s.verifyCase(PUP);
  assert.equal(changed.ok, false);
  assert.equal(changed.checks.currentCaseMatchesMemo, false);
  assert.equal(changed.checks.snapshotMatchesMemo, true);
  assert.match(changed.summary, /changed after the latest seal/);
  assert.equal((await s.verifyCase('not-a-mint')).ok, false);
});

// fetch for scripts/verify.mjs: JSON-RPC answered by the fake chain, GET routes for the site
const stubFetch = (chain, routes = {}) => async (url, init = {}) => {
  if (init.method === 'POST') {
    const b = JSON.parse(init.body);
    // an RPC whose URL names mainnet says it serves mainnet-beta
    if (b.method === 'getGenesisHash' && /mainnet/.test(url)) return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d' }), { status: 200 });
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: await chain.rpc(b.method, b.params) }), { status: 200 });
  }
  if (url in routes) { const v = routes[url]; return new Response(typeof v === 'string' || Buffer.isBuffer(v) ? v : JSON.stringify(v), { status: 200 }); }
  return new Response('{"error":"Not found"}', { status: 404 });
};

test('scripts/verify.mjs passes a sealed case and fails on any difference', async () => {
  const { verifySeals } = await import('../scripts/verify.mjs');
  const chain = fakeChain();
  const s = sealer(chain);
  const a = makeCase();
  const b = makeCase({ verdict: { level: 'likely', label: 'Likely coordinated', crashed: true } });
  await s.sealCase(a);
  const sb = await s.sealCase(b);
  const caseFile = path.join(s.casesDir, PUP + '.json');
  fs.writeFileSync(caseFile, JSON.stringify(b, null, 2));
  const run = async (extra = {}) => {
    const lines = [];
    const r = await verifySeals(PUP, { casesDir: s.casesDir, sealsDir: s.dir, fetch: stubFetch(chain, extra.routes), out: l => lines.push(l), sleep: async () => {}, ...extra });
    return { ...r, text: lines.join('\n') };
  };
  // local files: both seals check out on chain, the latest matches the case
  const ok = await run();
  assert.equal(ok.ok, true, ok.text);
  assert.match(ok.text, /Result: PASS/);
  assert.match(ok.text, new RegExp(`memo hash matches the case shown: sha256:${sb.sha256}`));
  assert.match(ok.text, /signed by the agent wallet AKnL4NNf3DGWZJS6cPknBuEGnVsV4A4m5tgebLHaRSZ9/);
  assert.match(ok.text, /Agent wallet {3}AKnL4NNf3DGWZJS6cPknBuEGnVsV4A4m5tgebLHaRSZ9 \(from the seal list/);
  assert.match(ok.text, /Solana RPC {5}api\.devnet\.solana\.com \(Solana devnet\), read directly/, 'the RPC follows the cluster of the seals');
  assert.match(ok.text, /Result: PASS\. The case is byte for byte the evidence the agent wallet sealed on Solana devnet in slot \d+/);
  assert.match(ok.text, /Warning {8}Solana devnet is a test network/);
  assert.match(ok.text, /PASS {2}transaction found on Solana devnet in slot/);
  assert.equal(ok.network, 'devnet');
  assert.equal(ok.seals.length, 2);
  assert.ok(ok.seals.every(x => x.ok));
  assert.ok(!/[\u2013\u2014]/.test(ok.text));
  // the case was edited after the seal
  fs.writeFileSync(caseFile, JSON.stringify({ ...b, findings: [] }));
  const edited = await run();
  assert.equal(edited.ok, false);
  assert.match(edited.text, /FAIL {2}the case shown hashes to sha256:/);
  fs.writeFileSync(caseFile, JSON.stringify(b));
  // another expected wallet
  const other = await run({ wallet: G.rfc8032PublicKeyBase58 });
  assert.equal(other.ok, false);
  assert.match(other.text, /not by the agent wallet FVen3X669xLzsi6N2V91DoiyzHzg1uAgqiT8jZ9nS96Z/);
  // a stored evidence file that was changed
  const snap = path.join(s.dir, PUP, sb.sha256 + '.json');
  const keep = fs.readFileSync(snap);
  fs.writeFileSync(snap, 'edited');
  assert.match((await run()).text, /FAIL {2}stored evidence file at .* hashes to sha256:/);
  fs.writeFileSync(snap, keep);
  // the same check through a site: case, seal list and evidence files over HTTP, the chain read directly
  const site = 'https://example.test';
  const routes = {
    [`${site}/api/cases/${PUP}`]: b,
    [`${site}/api/cases/${PUP}/seals`]: s.listSeals(PUP),
    [`${site}/api/seals/${PUP}/${sb.sha256}`]: s.readSnapshot(PUP, sb.sha256),
  };
  const viaSite = await run({ site, routes, casesDir: '/nonexistent', sealsDir: '/nonexistent' });
  assert.equal(viaSite.ok, true, viaSite.text);
  assert.match(viaSite.text, /read directly, not through the site/);
  assert.match(viaSite.text, /info {2}no stored evidence file at https:\/\/example\.test\/api\/seals\//, 'the older evidence file is not served here');
  // no seals, or a seal list that lies about the hash
  const none = await run({ site, routes: { [`${site}/api/cases/${PUP}`]: b }, casesDir: '/nonexistent', sealsDir: '/nonexistent' });
  assert.equal(none.ok, false);
  assert.match(none.text, /no confirmed seal/);
  // an RPC of another network than the seal list's: a plain FAIL that names both, and no lookups
  const wrongNet = await run({ site, routes, rpc: 'https://api.mainnet-beta.solana.com', casesDir: '/nonexistent', sealsDir: '/nonexistent' });
  assert.equal(wrongNet.ok, false);
  assert.match(wrongNet.text, /FAIL {2}the seal list is for Solana devnet, but api\.mainnet-beta\.solana\.com serves mainnet-beta; pass --rpc with a devnet RPC/);
  assert.ok(!/transaction not found/.test(wrongNet.text), wrongNet.text);
  // local files with --rpc: the network that RPC serves picks the seals; a lookup names the endpoint asked
  const missing = await run({ rpc: 'https://rpc.example.test/devnet', fetch: async (url, init = {}) => {
    if (init.method !== 'POST') return new Response('{}', { status: 404 });
    const b = JSON.parse(init.body);
    const result = b.method === 'getGenesisHash' ? 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG' : null;
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result }), { status: 200 });
  } });
  assert.equal(missing.ok, false);
  assert.match(missing.text, /FAIL {2}transaction not found at rpc\.example\.test \(Solana devnet\)/);
  const lie = s.listSeals(PUP); lie.seals[0].sha256 = 'e'.repeat(64);
  const lying = await run({ site, routes: { ...routes, [`${site}/api/cases/${PUP}/seals`]: lie }, casesDir: '/nonexistent', sealsDir: '/nonexistent' });
  assert.equal(lying.ok, false);
  assert.match(lying.text, /the seal list says sha256:e{64} but the memo says/);
});

test('walletBalance is cached for 60 seconds', async () => {
  const chain = fakeChain();
  const s = sealer(chain);
  assert.equal(await s.walletBalance(), 0.02);
  assert.equal(await s.walletBalance(), 0.02);
  assert.equal(chain.st.calls.filter(m => m === 'getBalance').length, 1);
  await chain.sleep(61e3);
  await s.walletBalance();
  assert.equal(chain.st.calls.filter(m => m === 'getBalance').length, 2);
  assert.equal(s.agentWallet(), G.publicKey);
  // concurrent callers share one read; a failed read is cached too (as null)
  const down = fakeChain();
  let release;
  down.o.hooks.getBalance = () => new Promise((_, reject) => { release = () => reject(new RpcError('getBalance: timed out', { transport: true })); });
  const s2 = sealer(down);
  const many = [s2.walletBalance(), s2.walletBalance(), s2.walletBalance()];
  await new Promise(r => setImmediate(r));
  release();
  assert.deepEqual(await Promise.all(many), [null, null, null]);
  assert.equal(await s2.walletBalance(), null);
  assert.equal(down.st.calls.filter(m => m === 'getBalance').length, 1, 'one read for four calls');
});

test('a stalled seal RPC holds a balance read for at most 3 seconds, once a minute', async () => {
  // an RPC that accepts connections and never answers
  const sockets = [];
  const hang = net.createServer(sock => { sockets.push(sock); sock.on('error', () => {}); }).listen(0, '127.0.0.1');
  await new Promise(r => hang.on('listening', r));
  try {
    const s = createSealer({ secret: G.secretBase58, rpcUrl: `http://127.0.0.1:${hang.address().port}/`, cluster: 'devnet', dir: path.join(tmp, 'seals-hang'), log: () => {} });
    const t0 = Date.now();
    assert.equal(await s.walletBalance(), null);
    const first = Date.now() - t0;
    assert.ok(first >= 2500 && first < 10000, `first read took ${first} ms`);
    const t1 = Date.now();
    assert.equal(await s.walletBalance(), null);
    assert.ok(Date.now() - t1 < 100, 'the failure is cached');
    assert.equal(sockets.length, 1, 'one connection, no retry');
  } finally { for (const x of sockets) x.destroy(); hang.close(); }
});

test('seal-keygen writes a valid key to the env file, prints only the address, and refuses a second key', () => {
  const env = { ...process.env };
  delete env.SEAL_SECRET;
  const file = path.join(tmp, 'keygen', '.env');
  const run = (extraEnv = {}, f = file) => spawnSync(process.execPath, ['scripts/seal-keygen.mjs', '--env', f], { cwd: ROOT, env: { ...env, ...extraEnv }, encoding: 'utf8' });
  const r = run();
  assert.equal(r.status, 0, r.stderr);
  const text = fs.readFileSync(file, 'utf8');
  const secret = /^SEAL_SECRET=([1-9A-HJ-NP-Za-km-z]+)$/m.exec(text)[1];
  const signer = makeSigner(secret);
  assert.match(r.stdout, new RegExp(`Agent seal wallet: ${signer.address}\\n`));
  assert.match(r.stdout, /0\.02 SOL/);
  assert.ok(!r.stdout.includes(secret) && !r.stderr.includes(secret), 'the secret is never printed');
  assert.equal(r.stdout.trim().split('\n').length, 2);
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const twice = run();
  assert.equal(twice.status, 1);
  assert.match(twice.stderr, /already set/);
  assert.equal(fs.readFileSync(file, 'utf8'), text, 'the file is left alone');
  // refuses when the environment has a key; fills an empty SEAL_SECRET= line in place
  const other = path.join(tmp, 'keygen', 'other.env');
  fs.writeFileSync(other, 'PORT=8810\nSEAL_SECRET=\nWATCH=0');
  assert.equal(run({ SEAL_SECRET: 'x' }, other).status, 1);
  const filled = run({}, other);
  assert.equal(filled.status, 0, filled.stderr);
  const lines = fs.readFileSync(other, 'utf8').split('\n');
  assert.equal(lines[0], 'PORT=8810');
  assert.match(lines[1], /^SEAL_SECRET=[1-9A-HJ-NP-Za-km-z]{80,90}$/);
  assert.equal(lines[2], 'WATCH=0');
  assert.equal(lines.filter(l => l.startsWith('SEAL_SECRET=')).length, 1);
  if (process.platform !== 'win32') assert.equal(fs.statSync(other).mode & 0o777, 0o600, 'a file holding the key is owner only');
  // the new file cannot replace the old one: nothing holding the new key is left behind
  const stuckDir = path.join(tmp, 'keygen-stuck');
  fs.mkdirSync(stuckDir);
  const stuck = path.join(stuckDir, 'stuck.env');
  fs.writeFileSync(stuck, 'PORT=8810\n');
  const root = typeof process.getuid === 'function' && process.getuid() === 0;
  if (!root) {
    // Windows refuses to rename over a read-only file; elsewhere a read-only folder refuses the new file
    if (process.platform === 'win32') fs.chmodSync(stuck, 0o444); else fs.chmodSync(stuckDir, 0o555);
    try {
      const failed = run({}, stuck);
      assert.equal(failed.status, 1);
      assert.match(failed.stderr, /^Could not write .*stuck\.env \((EPERM|EACCES)\)\. It was left as it was, and no wallet was made\./);
      assert.deepEqual(fs.readdirSync(stuckDir), ['stuck.env'], 'no tmp file left');
      assert.equal(fs.readFileSync(stuck, 'utf8'), 'PORT=8810\n');
      assert.ok(!/SEAL_SECRET=\S/.test(failed.stdout + failed.stderr));
    } finally { fs.chmodSync(stuckDir, 0o755); fs.chmodSync(stuck, 0o644); }
  }
});

test('the default sealer is off without SEAL_SECRET and its storage follows SEALS_DIR', async () => {
  assert.equal(seal.sealingEnabled(), process.env.SEAL_SECRET ? true : false);
  if (!process.env.SEAL_SECRET) {
    assert.deepEqual(await seal.sealCase(makeCase()), { skipped: 'no key' });
    assert.equal(seal.agentWallet(), null);
    assert.equal(await seal.walletBalance(), null);
  }
  assert.deepEqual(seal.listSeals(PUP).seals, []);
  assert.equal(seal.readSnapshot(PUP, 'a'.repeat(64)), null);
  assert.equal(fs.existsSync(path.join(ROOT, 'data', 'seals', PUP)), false, 'no test seal in data/seals');
});
