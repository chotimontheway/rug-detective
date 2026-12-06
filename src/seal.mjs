// Case seals. After a case is written, the agent writes one SPL Memo transaction from its own wallet
// with the verdict level and the sha256 of the case evidence (public/canonical.js says which bytes),
// so anyone can check later that the evidence shown was not edited after that slot.
//
// The wallet signs only these memo transactions: the one message this file can build is
// [SetComputeUnitLimit, SetComputeUnitPrice, Memo], and there is no transfer code anywhere. The key
// comes only from SEAL_SECRET (through src/config.mjs), stays inside a closure, and is never logged,
// returned or written. Without SEAL_SECRET sealing is off.
//
// Storage, one folder per mint under dirs.seals (data/seals unless SEALS_DIR is set):
//   <mint>/<sha256>.json        exactly the sealed bytes; written whole (tmp file, then rename) and never
//                               changed again once it holds those bytes
//   <mint>/index.json           { mint, seals: [entry] } oldest first, written atomically
//   tx/<cluster>/<sig>.json     finalized seal transactions of the agent read back from the chain (cache)
// Every entry names its cluster, and a sealer only sees the entries of its own cluster, so a devnet test
// in the same folder can never stand in for a mainnet seal.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config, dirs } from './config.mjs';
import { isAddress, safeMessage, sleep as realSleep, addUsage } from './util.mjs';
import { sealedText, sealMemo, parseSealMemo } from '../public/canonical.js';

export const MEMO_PROGRAM = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';
export const COMPUTE_BUDGET_PROGRAM = 'ComputeBudget111111111111111111111111111111';
// a seal is failed after this many signed transactions were handed to the network without landing
export const MAX_ATTEMPTS = 5;
const BASE_FEE = 5000;            // lamports per signature
// The memo program measured on devnet and mainnet (December 2026): about 66,000 compute units for a first
// seal (145 byte memo) and 97,000 with a previous seal named (232 bytes).
const PROBE_UNITS = 200_000;      // unit limit of the simulation run that measures what the memo needs
const FALLBACK_UNITS = 150_000;   // used only if a simulation reports no unit count
const UNIT_PRICE = 20_000;        // micro-lamports per unit on the first attempt (doubles per attempt)
const MAX_UNIT_PRICE = 400_000;
// A lock is held while its process lives and keeps touching it (every loop and before every send). Only a
// dead holder, or one silent for 30 minutes (hung, or its pid reused), loses it.
const LOCK_SILENT_MS = 30 * 60e3;
// When nothing could be sent (no blockhash, a failed simulation, no SOL), the next try waits 5, 10, 20,
// then 30 minutes (and every 30 minutes after that); a seal that could not be sent for 24 hours is failed.
const BACKOFF_MS = 5 * 60e3;
const MAX_BACKOFF_MS = 30 * 60e3;
const SEND_WINDOW_MS = 24 * 3600e3;
// retryPending also seals saved cases whose current version has no live seal, a few per pass, and only
// while the wallet holds more than one fee; a version whose seal failed is tried again after 6 hours
const SWEEP_MAX = 5;
const SWEEP_MIN_SOL = 0.0001;
const SWEEP_COOLDOWN_MS = 6 * 3600e3;
// GET /api/seal: unknown transactions are remembered for 2 minutes, and chain reads are limited to
// one a second (bursts of 5) across all visitors
const NOT_FOUND_MS = 2 * 60e3;
const READS_PER_SEC = 1, READ_BURST = 5;
const PUBLIC_RPC = { 'mainnet-beta': 'https://api.mainnet-beta.solana.com', devnet: 'https://api.devnet.solana.com', testnet: 'https://api.testnet.solana.com' };

export const sha256 = data => crypto.createHash('sha256').update(data).digest('hex');
export const caseHash = c => sha256(Buffer.from(sealedText(c), 'utf8'));
export const isSha = s => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);
export const isSignature = s => typeof s === 'string' && /^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(s) && base58Decode(s).length === 64;
const iso = ms => new Date(ms).toISOString();

// base58 (Bitcoin alphabet, as Solana uses)
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const ALPHA = new Map([...ALPHABET].map((c, i) => [c, BigInt(i)]));
export function base58Encode(bytes) {
  const b = Uint8Array.from(bytes);
  let n = 0n;
  for (const x of b) n = (n << 8n) | BigInt(x);
  let s = '';
  while (n > 0n) { s = ALPHABET[Number(n % 58n)] + s; n /= 58n; }
  for (let i = 0; i < b.length && b[i] === 0; i++) s = '1' + s;
  return s;
}
export function base58Decode(str) {
  if (typeof str !== 'string') throw new Error('not base58 text');
  let n = 0n;
  for (const ch of str) {
    const v = ALPHA.get(ch);
    if (v === undefined) throw new Error('not base58 text');
    n = n * 58n + v;
  }
  const out = [];
  while (n > 0n) { out.push(Number(n & 0xffn)); n >>= 8n; }
  for (let i = 0; i < str.length && str[i] === '1'; i++) out.push(0);
  return Buffer.from(out.reverse());
}

// ed25519 keys with node:crypto
const PKCS8_ED25519 = Buffer.from('302e020100300506032b657004220420', 'hex');
const privateKeyFromSeed = seed => crypto.createPrivateKey({ key: Buffer.concat([PKCS8_ED25519, seed]), format: 'der', type: 'pkcs8' });
const publicKeyOf = key => Buffer.from(crypto.createPublicKey(key).export({ format: 'der', type: 'spki' }).subarray(-32));
export const publicKeyFromSeed = seed => publicKeyOf(privateKeyFromSeed(Buffer.from(seed)));

// A signer from SEAL_SECRET: base58 of the 64 byte Solana secret key (seed, then public key) or the
// Solana CLI JSON array of the same 64 numbers. The public key is derived from the seed and must equal
// the last 32 bytes. The key stays in this closure; error text never repeats the input.
export function makeSigner(secretText) {
  const text = String(secretText || '').trim();
  let bytes;
  if (text.startsWith('[')) {
    let arr;
    try { arr = JSON.parse(text); } catch { throw new Error('SEAL_SECRET is not a valid JSON array'); }
    if (!Array.isArray(arr) || !arr.every(x => Number.isInteger(x) && x >= 0 && x <= 255)) throw new Error('SEAL_SECRET is not an array of bytes');
    bytes = Buffer.from(arr);
  } else {
    try { bytes = base58Decode(text); } catch { throw new Error('SEAL_SECRET is not valid base58'); }
  }
  if (bytes.length !== 64) throw new Error(`SEAL_SECRET must hold 64 bytes (seed and public key), not ${bytes.length}`);
  const key = privateKeyFromSeed(bytes.subarray(0, 32));
  const publicKey = publicKeyOf(key);
  if (!publicKey.equals(bytes.subarray(32))) { bytes.fill(0); throw new Error('SEAL_SECRET: the public key does not match the seed'); }
  bytes.fill(0);
  const address = base58Encode(publicKey);
  return Object.freeze({
    address,
    publicKey: Buffer.from(publicKey),
    sign: message => crypto.sign(null, Buffer.from(message), key),
    toJSON: () => ({ address }),
  });
}

// the seal transaction, built by hand
function compactU16(n) {
  const out = [];
  for (;;) {
    const b = n & 0x7f;
    n >>>= 7;
    if (n) out.push(b | 0x80); else { out.push(b); return Buffer.from(out); }
  }
}
const key32 = (k, what) => {
  const b = Buffer.isBuffer(k) || k instanceof Uint8Array ? Buffer.from(k) : base58Decode(k);
  if (b.length !== 32) throw new Error(`${what} is not 32 bytes`);
  return b;
};

// Legacy message: account keys [payer (signer, writable), ComputeBudget (read only), Memo (read only)],
// then SetComputeUnitLimit, SetComputeUnitPrice and the memo instruction (accounts [payer]).
export function sealMessage({ payer, blockhash, unitLimit, unitPrice, memo }) {
  if (!Number.isInteger(unitLimit) || unitLimit <= 0 || unitLimit > 1_400_000) throw new Error('bad compute unit limit');
  if (!Number.isInteger(unitPrice) || unitPrice < 0) throw new Error('bad compute unit price');
  const memoBytes = Buffer.from(String(memo), 'utf8');
  const limit = Buffer.alloc(5); limit[0] = 2; limit.writeUInt32LE(unitLimit, 1);
  const price = Buffer.alloc(9); price[0] = 3; price.writeBigUInt64LE(BigInt(unitPrice), 1);
  const ix = (program, accounts, data) => Buffer.concat([Buffer.from([program]), compactU16(accounts.length), Buffer.from(accounts), compactU16(data.length), data]);
  return Buffer.concat([
    Buffer.from([1, 0, 2]), // one signature, no read-only signer, two read-only programs
    compactU16(3), key32(payer, 'payer'), key32(COMPUTE_BUDGET_PROGRAM, 'program'), key32(MEMO_PROGRAM, 'program'),
    key32(blockhash, 'blockhash'),
    compactU16(3),
    ix(1, [], limit),
    ix(1, [], price),
    ix(2, [0], memoBytes),
  ]);
}
export const wireTransaction = (signature, message) => Buffer.concat([compactU16(1), Buffer.from(signature), Buffer.from(message)]);

export function buildSealTx(signer, { blockhash, unitLimit, unitPrice, memo }) {
  const message = sealMessage({ payer: signer.publicKey, blockhash, unitLimit, unitPrice, memo });
  const signature = signer.sign(message);
  const wire = wireTransaction(signature, message);
  if (wire.length > 1232) throw new Error('the seal transaction is larger than a Solana packet');
  return { sig: base58Encode(signature), base64: wire.toString('base64'), bytes: wire.length };
}
// The transaction the simulation runs: the same message with an all-zero signature. simulateTransaction
// is called with sigVerify false, so it measures the compute units, but no node would ever accept this
// copy for broadcast, so the probe can never land as a second seal.
export function probeSealTx(payer, { blockhash, unitPrice, memo }) {
  return wireTransaction(Buffer.alloc(64), sealMessage({ payer, blockhash, unitLimit: PROBE_UNITS, unitPrice, memo })).toString('base64');
}
export const feeLamports = (unitLimit, unitPrice) => BASE_FEE + Math.ceil(unitLimit * unitPrice / 1e6);

// JSON-RPC
export class RpcError extends Error {
  // transport: the request may or may not have reached the node (network error, timeout, 5xx, or a refusal
  // that came after an earlier try of the same request was lost on the way back)
  constructor(msg, { transport = false, code = null } = {}) { super(msg); this.transport = transport; this.code = code; }
}

export function makeRpc(url, { timeoutMs = 20000, retries = 2, sleep = realSleep, count = true } = {}) {
  const helius = /helius-rpc\.com/.test(url);
  return async function rpc(method, params) {
    // maybeSent: an earlier try may have reached a node before its answer was lost. A node that refuses
    // the retry (a lagging node behind a load balancer says "Blockhash not found", for example) does not
    // prove the first try had no effect, so that refusal is reported as a transport error too.
    let last = null, maybeSent = false;
    for (let i = 0; i <= retries; i++) {
      if (i) await sleep(1000 * i);
      let r;
      try {
        r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(timeoutMs) });
      } catch (e) { last = new RpcError(`${method}: ${e && e.name === 'TimeoutError' ? 'timed out' : 'network error'}`, { transport: true }); maybeSent = true; continue; }
      if (count) { addUsage('rpc'); if (helius) addUsage('credits', 1); }
      if (r.status === 429) { last = new RpcError(`${method}: HTTP 429`, { transport: true }); continue; }
      if (r.status >= 500) { last = new RpcError(`${method}: HTTP ${r.status}`, { transport: true }); maybeSent = true; continue; }
      let body;
      try { body = await r.json(); } catch { last = new RpcError(`${method}: the answer was not JSON (HTTP ${r.status})`, { transport: true }); maybeSent = true; continue; }
      if (body && body.error) {
        const msg = String(body.error.message || 'error');
        if (body.error.code === 429 || /rate limit|too many requests/i.test(msg)) { last = new RpcError(`${method}: rate limited`, { transport: true }); continue; }
        throw new RpcError(`${method}: ${msg}`, { code: body.error.code, transport: maybeSent });
      }
      return body ? body.result : null;
    }
    throw last;
  };
}

export function sealRpcUrl() {
  if (config.sealRpcUrl) return config.sealRpcUrl;
  if (config.sealCluster !== 'mainnet-beta') return PUBLIC_RPC[config.sealCluster] || PUBLIC_RPC.devnet;
  if (config.heliusKey) return `https://mainnet.helius-rpc.com/?api-key=${config.heliusKey}`;
  return config.rpcUrl || PUBLIC_RPC['mainnet-beta'];
}

// reading a seal transaction
function memoFromLogs(logs) {
  for (const line of logs || []) {
    const m = /^Program log: Memo \(len \d+\): "(.*)"$/.exec(String(line));
    if (m) return m[1].replace(/\\u\{([0-9a-f]+)\}/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/\\(["\\'])/g, '$1').replace(/\\n/g, '\n').replace(/\\t/g, '\t').replace(/\\r/g, '\r');
  }
  return null;
}

// The facts a seal check needs from a getTransaction result (jsonParsed or json encoding).
export function sealFacts(tx) {
  const msg = (tx && tx.transaction && tx.transaction.message) || {};
  const keys = (msg.accountKeys || []).map(k => (typeof k === 'string' ? { pubkey: k } : k || {}));
  const signerKey = keys.find(k => k.signer === true) || keys[0] || null;
  let memo = null;
  for (const ix of msg.instructions || []) {
    const pid = ix.programId || (Number.isInteger(ix.programIdIndex) && keys[ix.programIdIndex] ? keys[ix.programIdIndex].pubkey : null);
    if (pid !== MEMO_PROGRAM && ix.program !== 'spl-memo') continue;
    if (typeof ix.parsed === 'string') { memo = ix.parsed; break; }
    if (typeof ix.data === 'string') { try { memo = base58Decode(ix.data).toString('utf8'); break; } catch { /* fall back to the log line */ } }
  }
  if (memo == null) memo = memoFromLogs(tx && tx.meta && tx.meta.logMessages);
  return {
    memo,
    signer: signerKey ? signerKey.pubkey || null : null,
    slot: tx && Number.isFinite(tx.slot) ? tx.slot : null,
    blockTime: tx && Number.isFinite(tx.blockTime) ? tx.blockTime : null,
    err: (tx && tx.meta && tx.meta.err) || null,
    fee: tx && tx.meta && Number.isFinite(tx.meta.fee) ? tx.meta.fee : null,
  };
}

const errText = e => (typeof e === 'string' ? e : JSON.stringify(e));
// an unfunded fee payer: AccountNotFound on older nodes, InvalidAccountForFee on Agave 4.x, and in words
// "This account may not be used to pay transaction fees" from a preflight (both seen on devnet)
const NO_SOL = /AccountNotFound|InvalidAccountForFee|InsufficientFunds|no record of a prior credit|may not be used to pay transaction fees/i;
const NO_SOL_TEXT = 'the agent wallet has no SOL for the fee (fund it with about 0.02 SOL)';
const ALREADY_LANDED = /already been processed|AlreadyProcessed/i;
function simError(value) {
  const e = errText(value.err);
  return NO_SOL.test(e + ' ' + (value.logs || []).join(' ')) ? NO_SOL_TEXT : `simulation failed: ${e}`;
}

// this process's lock ids, shared by every sealer in it (a lock file with our own pid is stale only when
// no sealer here still holds it)
const activeLocks = new Set();
// thrown when this process no longer holds the mint's lock, or the entry changed on disk under it: the
// operation stops without writing or sending anything more
class LockLost extends Error {}

// the sealer
export function createSealer({
  secret = '', rpc = null, rpcUrl = PUBLIC_RPC['mainnet-beta'], cluster = 'mainnet-beta',
  dir = dirs.seals, casesDir = dirs.cases, sleep = realSleep, now = Date.now,
  confirmMs = 90e3, retryMs = 60e3, pollMs = 2000, rebroadcastMs = 10e3, lockWaitMs = 150e3,
  unitPrice = UNIT_PRICE, log = console.error,
} = {}) {
  let signer = null, keyError = null;
  if (secret) {
    try { signer = makeSigner(secret); } catch (e) { keyError = safeMessage(e); log(`[seal] sealing is off: ${keyError}`); }
  }
  // sending and confirming; the wallet balance for the status panel (short, no retry, so a stalled RPC
  // never holds GET /api/agent); seal reads for GET /api/seal (shorter than sending)
  const call = rpc || makeRpc(rpcUrl, { sleep });
  const quickCall = rpc || makeRpc(rpcUrl, { sleep, timeoutMs: 3000, retries: 0 });
  const readCall = rpc || makeRpc(rpcUrl, { sleep, timeoutMs: 8000, retries: 1 });
  const txDir = path.join(dir, 'tx', cluster);
  const onCluster = s => !!s && (s.cluster || 'mainnet-beta') === cluster;

  // files
  const mintDir = mint => path.join(dir, mint);
  const indexFile = mint => path.join(mintDir(mint), 'index.json');
  function readIndex(mint) {
    try {
      const j = JSON.parse(fs.readFileSync(indexFile(mint), 'utf8'));
      if (j && Array.isArray(j.seals)) return { mint, seals: j.seals };
    } catch { /* no seals yet */ }
    return { mint, seals: [] };
  }
  // write to a tmp file (flushed to disk), then rename it over the target, so a reader or a crash never
  // sees half a file
  function writeAtomic(file, data) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    try {
      const fd = fs.openSync(tmp, 'w');
      try { fs.writeFileSync(fd, data); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    } catch (e) { try { fs.unlinkSync(tmp); } catch { /* gone */ } throw e; }
    for (let i = 0; ; i++) {
      try { fs.renameSync(tmp, file); return; } catch (e) {
        // Windows refuses a rename while another process has the target open; try again shortly
        if (i >= 5 || !['EPERM', 'EACCES', 'EBUSY'].includes(e.code)) { try { fs.unlinkSync(tmp); } catch { /* gone */ } throw e; }
        const until = Date.now() + 50 * (i + 1); while (Date.now() < until) { /* brief wait */ }
      }
    }
  }
  const writeIndex = (mint, idx) => { writeAtomic(indexFile(mint), JSON.stringify({ mint, seals: idx.seals }, null, 1)); remember(idx); };
  const snapshotFile = (mint, sha) => {
    if (!isAddress(mint) || !isSha(sha)) return null;
    const f = path.resolve(dir, mint, sha + '.json');
    return f.startsWith(path.resolve(dir) + path.sep) ? f : null;
  };
  // The snapshot holds exactly the bytes whose sha256 is its name. One that already does is never touched.
  // A missing one, or one left broken by an interrupted write (it then hashes to something else, so it is
  // not the sealed bytes), is written whole from the case. Throws, and so stops the seal, when the file on
  // disk still does not hash to its name afterwards.
  function writeSnapshot(mint, sha, bytes) {
    const f = snapshotFile(mint, sha);
    if (!f) throw new Error('bad snapshot path');
    if (sha256(bytes) !== sha) throw new Error('the snapshot bytes do not match their hash');
    let have = null;
    try { have = fs.readFileSync(f); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (have && sha256(have) === sha) return 'kept';
    writeAtomic(f, bytes);
    if (sha256(fs.readFileSync(f)) !== sha) throw new Error('the evidence snapshot could not be written');
    return have ? 'repaired' : 'written';
  }
  const listMints = () => {
    try { return fs.readdirSync(dir, { withFileTypes: true }).filter(d => d.isDirectory() && isAddress(d.name)).map(d => d.name); } catch { return []; }
  };
  const latestLive = idx => [...idx.seals].reverse().find(s => onCluster(s) && (s.status === 'pending' || s.status === 'confirmed')) || null;
  const latestConfirmed = idx => [...idx.seals].reverse().find(s => onCluster(s) && s.status === 'confirmed') || null;
  function readCase(mint) {
    if (!isAddress(mint)) return null;
    try { return JSON.parse(fs.readFileSync(path.join(casesDir, mint + '.json'), 'utf8')); } catch { return null; }
  }

  // the signatures of this agent's seals on this cluster (GET /api/seal answers only these)
  let known = null, knownAt = 0;
  function remember(idx) {
    if (!known) return;
    for (const s of idx.seals) {
      if (!onCluster(s)) continue;
      if (s.sig) known.add(s.sig);
      for (const t of s.tried || []) known.add(t);
    }
  }
  function isKnownSig(sig) {
    if (known && known.has(sig)) return true;
    // seals written by another process (scripts/seal.mjs) are picked up by a fresh scan, at most every 15 s
    if (known && Date.now() - knownAt < 15e3) return false;
    known = new Set(); knownAt = Date.now();
    for (const m of listMints()) remember(readIndex(m));
    return known.has(sig);
  }

  // One operation per mint at a time: in this process (a promise chain) and across processes (a lock
  // file holding { pid, id }). The holder touches the file while it works; see LOCK_SILENT_MS.
  const chains = new Map();
  const held = new Map(); // mint -> { file, id } while this sealer holds the mint's lock
  const pidAlive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
  function staleLock(file, text) {
    let st;
    try { st = fs.statSync(file); } catch (e) { return e.code !== 'ENOENT'; }
    const silent = Date.now() - st.mtimeMs;
    let j = null;
    try { j = JSON.parse(text); } catch { /* being written this moment, or broken */ }
    if (!j || !Number.isInteger(j.pid)) return silent > 10e3;
    if (j.pid === process.pid) return !activeLocks.has(j.id);
    if (!pidAlive(j.pid)) return true;
    return silent > LOCK_SILENT_MS;
  }
  async function takeFileLock(mint, waitMs) {
    const file = path.join(mintDir(mint), '.lock');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const until = now() + waitMs;
    for (;;) {
      const id = crypto.randomBytes(8).toString('hex');
      try {
        const fd = fs.openSync(file, 'wx');
        try { fs.writeSync(fd, JSON.stringify({ pid: process.pid, id, t: Date.now() })); } finally { fs.closeSync(fd); }
        activeLocks.add(id);
        return { file, id };
      } catch (e) {
        if (e.code !== 'EEXIST') throw e;
        let text = null;
        try { text = fs.readFileSync(file, 'utf8'); } catch { continue; } // released meanwhile
        if (staleLock(file, text)) {
          // remove it only if it is still the same stale lock (not one taken by someone else meanwhile)
          let again = null;
          try { again = fs.readFileSync(file, 'utf8'); } catch { continue; }
          if (again === text) { try { fs.unlinkSync(file); } catch { /* taken by someone else */ } }
          continue;
        }
        if (now() >= until) return null;
        await sleep(500);
      }
    }
  }
  // true while this sealer still holds the mint's lock; touches the lock file so others see it is alive
  function holdsLock(mint) {
    const h = held.get(mint);
    if (!h) return false;
    try {
      const j = JSON.parse(fs.readFileSync(h.file, 'utf8'));
      if (j.id !== h.id || j.pid !== process.pid) return false;
      const t = new Date();
      fs.utimesSync(h.file, t, t);
      return true;
    } catch { return false; }
  }
  const mustHold = mint => { if (!holdsLock(mint)) throw new LockLost('another process took over this seal'); };
  async function withLock(mint, fn, waitMs) {
    if (waitMs === 0 && chains.has(mint)) return null;
    const before = chains.get(mint) || Promise.resolve();
    let release;
    const mine = new Promise(r => { release = r; });
    const tail = before.then(() => mine);
    chains.set(mint, tail);
    await before;
    try {
      const lock = await takeFileLock(mint, waitMs);
      if (!lock) return null;
      held.set(mint, lock);
      try { return await fn(); } finally {
        held.delete(mint);
        activeLocks.delete(lock.id);
        // remove the file only while it is still ours
        try { if (JSON.parse(fs.readFileSync(lock.file, 'utf8')).id === lock.id) fs.unlinkSync(lock.file); } catch { /* already gone */ }
      }
    } finally {
      release();
      if (chains.get(mint) === tail) chains.delete(mint);
    }
  }

  // chain steps
  const statusOf = async sig => {
    const r = await call('getSignatureStatuses', [[sig], { searchTransactionHistory: true }]);
    return (r && Array.isArray(r.value) && r.value[0]) || null;
  };
  const landed = st => st && (st.confirmationStatus === 'confirmed' || st.confirmationStatus === 'finalized');

  async function markConfirmed(entry, st) {
    const tx = await call('getTransaction', [entry.sig, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1, commitment: 'confirmed' }]).catch(() => null);
    const f = tx ? sealFacts(tx) : null;
    entry.status = 'confirmed';
    entry.slot = (f && f.slot) || st.slot || null;
    entry.blockTime = (f && f.blockTime) || (entry.slot ? await call('getBlockTime', [entry.slot]).catch(() => null) : null) || null;
    if (f && f.fee != null) entry.fee = f.fee;
    entry.sealedAt = iso(now());
    delete entry.tx; delete entry.error; delete entry.nextTryAt;
  }

  function retire(entry, reason) {
    if (entry.sig) entry.tried = [...(entry.tried || []), entry.sig];
    entry.sig = null;
    delete entry.tx;
    entry.error = reason;
  }

  // The entry as saved must still be the one in memory before anything is sent for it.
  function sameOnDisk(mint, entry) {
    const disk = readIndex(mint).seals.find(s => onCluster(s) && s.sha256 === entry.sha256 && s.createdAt === entry.createdAt);
    if (!disk || disk.status !== 'pending' || (disk.attempts || 0) !== (entry.attempts || 0) || (disk.sig || null) !== (entry.sig || null)) {
      throw new LockLost('the seal entry changed on disk; another process is working on it');
    }
  }

  // Builds, signs and sends one seal transaction for the entry. An attempt is counted only when a signed
  // transaction is handed to the network. The signature is saved before sending, so a crash after sending
  // can never lead to a blind second send.
  async function send(mint, entry, save) {
    entry.signer = signer.address;
    const price = Math.min(MAX_UNIT_PRICE, unitPrice * 2 ** (entry.attempts || 0));
    const memo = sealMemo({ mint, level: entry.level, sha256: entry.sha256, prev: entry.prev });
    const bh = await call('getLatestBlockhash', [{ commitment: 'confirmed' }]);
    const { blockhash, lastValidBlockHeight } = (bh && bh.value) || {};
    if (!blockhash || !Number.isFinite(lastValidBlockHeight)) throw new Error('no recent blockhash from the RPC');
    const sim = await call('simulateTransaction', [probeSealTx(signer.publicKey, { blockhash, unitPrice: price, memo }), { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed' }]);
    const value = (sim && sim.value) || {};
    if (value.err) throw new Error(simError(value));
    const used = Number(value.unitsConsumed);
    const unitLimit = used > 0 ? Math.min(PROBE_UNITS, Math.ceil(used * 1.15) + 1000) : FALLBACK_UNITS;
    const tx = buildSealTx(signer, { blockhash, unitLimit, unitPrice: price, memo });
    mustHold(mint);
    sameOnDisk(mint, entry);
    entry.attempts = (entry.attempts || 0) + 1;
    Object.assign(entry, { sig: tx.sig, tx: tx.base64, lastValidBlockHeight, unitsConsumed: used > 0 ? used : null, unitLimit, unitPrice: price, fee: feeLamports(unitLimit, price) });
    delete entry.nextTryAt;
    save();
    try {
      await call('sendTransaction', [tx.base64, { encoding: 'base64', skipPreflight: false, preflightCommitment: 'confirmed' }]);
    } catch (e) {
      // The node answered with an error, so preflight failed and the transaction was never broadcast,
      // unless the answer says an earlier try of this same request already landed it, or an earlier try
      // was lost on the way back (makeRpc then reports the refusal as a transport error).
      if (!e.transport && !ALREADY_LANDED.test(e.message)) { retire(entry, safeMessage(e)); if (NO_SOL.test(e.message)) throw new Error(NO_SOL_TEXT); }
      throw e;
    }
  }

  // One look at the transaction in flight: 'done' (confirmed), 'wait' (it may still land), or 'replace'
  // (it can never land; the entry is retired). A transaction is only replaced once its blockhash has
  // expired and a last status check still finds nothing, because only then can it never land.
  async function inFlight(entry) {
    const st = await statusOf(entry.sig);
    if (landed(st) && !st.err) { await markConfirmed(entry, st); return 'done'; }
    if (landed(st)) { retire(entry, `the transaction failed on chain: ${errText(st.err)}`); return 'replace'; }
    if (st) return 'wait'; // processed, not confirmed yet
    const height = await call('getBlockHeight', [{ commitment: 'confirmed' }]);
    if (!(height > entry.lastValidBlockHeight)) return 'wait';
    if (await statusOf(entry.sig)) return 'wait'; // it landed after all; the next pass reads it
    retire(entry, 'the blockhash expired before the transaction was confirmed');
    return 'replace';
  }

  // Drives one pending entry until it is confirmed, failed, or the deadline passes (then it stays
  // pending for retryPending). Throws LockLost when another process took over.
  async function settle(mint, idx, entry, deadline) {
    const save = () => { mustHold(mint); writeIndex(mint, idx); };
    let lastBroadcast = now(), sends = 0;
    while (entry.status === 'pending') {
      mustHold(mint);
      if (entry.sig) {
        let step;
        try { step = await inFlight(entry); } catch (e) { step = 'wait'; entry.error = safeMessage(e); } // a passing RPC error: look again shortly
        if (step === 'done') { save(); return; }
        if (step === 'wait') {
          if (now() >= deadline) { save(); return; }
          if (entry.tx && now() - lastBroadcast >= rebroadcastMs) {
            lastBroadcast = now();
            mustHold(mint);
            await call('sendTransaction', [entry.tx, { encoding: 'base64', skipPreflight: true, maxRetries: 0 }]).catch(() => null);
          }
          await sleep(pollMs);
          continue;
        }
        save();
      }
      if (entry.superseded) { entry.status = 'failed'; entry.error = 'a newer version of the case was sealed instead'; save(); return; }
      if ((entry.attempts || 0) >= MAX_ATTEMPTS) { entry.status = 'failed'; entry.error = `not sealed after ${MAX_ATTEMPTS} attempts: ${entry.error || 'unknown error'}`; save(); return; }
      if (now() - Date.parse(entry.createdAt) > SEND_WINDOW_MS) { entry.status = 'failed'; entry.error = `not sealed within 24 hours: ${entry.error || 'unknown error'}`; save(); return; }
      if (now() >= deadline) return;
      const before = entry.attempts || 0;
      try {
        sends++;
        await send(mint, entry, save);
        lastBroadcast = now();
      } catch (e) {
        if (e instanceof LockLost) throw e;
        entry.error = safeMessage(e);
        if (entry.sig) { save(); continue; } // unknown whether it was broadcast: keep checking that signature
        if ((entry.attempts || 0) === before) {
          // nothing was sent (no blockhash, a failed simulation, no SOL): no attempt used; wait longer each time
          entry.failures = (entry.failures || 0) + 1;
          entry.nextTryAt = iso(now() + Math.min(MAX_BACKOFF_MS, BACKOFF_MS * 2 ** (entry.failures - 1)));
        }
        save();
        if ((entry.attempts || 0) >= MAX_ATTEMPTS) continue; // the loop marks it failed now
        // a wallet without SOL will not fix itself in seconds; anything else gets one more try now
        if (/no SOL/.test(entry.error) || sends >= 2 || now() + 20e3 > deadline) return;
        await sleep(3000);
      }
    }
  }

  const lockLostResult = (sha, e) => ({ status: 'error', sha256: sha, error: e.message });

  // exported operations
  async function sealCase(c) {
    let sha = null;
    try {
      if (!signer) return { skipped: keyError ? 'bad key' : 'no key' };
      const mint = c && c.mint;
      if (!isAddress(mint)) return { skipped: 'not a case' };
      const bytes = Buffer.from(sealedText(c), 'utf8');
      sha = sha256(bytes);
      const level = c.verdict && /^[a-z]{1,24}$/.test(c.verdict.level) ? c.verdict.level : 'unknown';
      const out = await withLock(mint, async () => {
        const idx = readIndex(mint);
        const latest = latestLive(idx);
        if (latest && latest.sha256 === sha) {
          writeSnapshot(mint, sha, bytes); // repairs a snapshot an interrupted write left broken
          return { skipped: 'unchanged', sha256: sha, status: latest.status, ...(latest.sig ? { sig: latest.sig } : {}) };
        }
        writeSnapshot(mint, sha, bytes);
        // an older version still waiting is not sent any more (one already in flight may still land)
        for (const s of idx.seals) if (onCluster(s) && s.status === 'pending') s.superseded = true;
        const prev = latestConfirmed(idx);
        const entry = {
          sha256: sha, level, prev: prev ? prev.sig : null, status: 'pending', sig: null, slot: null, blockTime: null,
          fee: null, cluster, signer: signer.address, createdAt: iso(now()), sealedAt: null, attempts: 0,
        };
        idx.seals.push(entry);
        writeIndex(mint, idx);
        try { await settle(mint, idx, entry, now() + confirmMs); } catch (e) {
          if (e instanceof LockLost) { log(`[seal] ${mint} stopped: ${e.message}`); return lockLostResult(sha, e); }
          throw e;
        }
        log(`[seal] ${mint} ${entry.status}${entry.sig ? ' ' + entry.sig : ''}${entry.status !== 'confirmed' && entry.error ? ': ' + entry.error : ''}`);
        return { sha256: sha, status: entry.status, ...(entry.sig ? { sig: entry.sig } : {}), ...(entry.status !== 'confirmed' && entry.error ? { error: entry.error } : {}) };
      }, lockWaitMs);
      return out || { skipped: 'busy', sha256: sha };
    } catch (e) {
      return { status: 'error', ...(sha ? { sha256: sha } : {}), error: safeMessage(e) };
    }
  }

  // Saved cases whose current version has no live seal on this cluster: never sealed (sealing was off,
  // the server restarted before the seal began, the lock was busy), sealed versions that changed since
  // (a new memo, a re-run from the command line), or a failed seal 6 hours ago. At most SWEEP_MAX a pass.
  const hashes = new Map(); // mint -> { mtimeMs, size, sha } so unchanged case files are not hashed again
  async function sweepCases() {
    let mints;
    try { mints = fs.readdirSync(casesDir).filter(f => f.endsWith('.json')).map(f => f.slice(0, -5)).filter(isAddress).sort(); } catch { return 0; }
    if (!mints.length) return 0;
    const sol = await walletBalance();
    if (!(sol >= SWEEP_MIN_SOL)) return 0; // no SOL (or no answer): nothing could be sent anyway
    let n = 0;
    for (const mint of mints) {
      if (n >= SWEEP_MAX) break;
      const file = path.join(casesDir, mint + '.json');
      let st;
      try { st = fs.statSync(file); } catch { continue; }
      let h = hashes.get(mint), c = null;
      if (!h || h.mtimeMs !== st.mtimeMs || h.size !== st.size) {
        c = readCase(mint);
        if (!c || c.mint !== mint) continue;
        h = { mtimeMs: st.mtimeMs, size: st.size, sha: caseHash(c) };
        hashes.set(mint, h);
        await new Promise(r => setImmediate(r)); // big cases: let the server answer requests in between
      }
      const idx = readIndex(mint);
      const live = latestLive(idx);
      if (live && live.sha256 === h.sha) continue;
      const lastTry = [...idx.seals].reverse().find(s => onCluster(s) && s.sha256 === h.sha);
      if (lastTry && lastTry.status === 'failed' && now() - Date.parse(lastTry.createdAt) < SWEEP_COOLDOWN_MS) continue;
      c = c || readCase(mint);
      if (!c || caseHash(c) !== h.sha) continue; // changed while we looked; the next pass takes it
      const r = await sealCase(c);
      if (!r.skipped) { n++; log(`[seal] sweep ${mint} ${r.status}${r.sig ? ' ' + r.sig : ''}${r.error ? ': ' + r.error : ''}`); }
    }
    return n;
  }

  let retrying = false;
  async function retryPending({ sweep = true } = {}) {
    if (!signer || retrying) return 0;
    retrying = true;
    let moved = 0;
    try {
      for (const mint of listMints()) {
        const n = await withLock(mint, async () => {
          const idx = readIndex(mint);
          let k = 0;
          for (const entry of idx.seals) {
            if (entry.status !== 'pending' || !onCluster(entry)) continue;
            // nothing sent yet and still waiting out its backoff (a minute of slack for the 10 minute timer)
            if (!entry.sig && entry.nextTryAt && Date.parse(entry.nextTryAt) > now() + 60e3) continue;
            const before = `${entry.status}|${entry.sig}|${entry.attempts}|${entry.failures}`;
            try { await settle(mint, idx, entry, now() + retryMs); } catch (e) {
              if (e instanceof LockLost) { log(`[seal] retry of ${mint} stopped: ${e.message}`); return k; }
              entry.error = safeMessage(e);
              if (holdsLock(mint)) writeIndex(mint, idx);
            }
            if (`${entry.status}|${entry.sig}|${entry.attempts}|${entry.failures}` !== before) k++;
          }
          return k;
        }, 0).catch(e => { log(`[seal] retry of ${mint} failed: ${safeMessage(e)}`); return 0; });
        moved += n || 0;
      }
      if (sweep) moved += await sweepCases().catch(e => { log(`[seal] sweep failed: ${safeMessage(e)}`); return 0; });
    } finally { retrying = false; }
    return moved;
  }

  const walletOf = idx => { const s = [...idx.seals].reverse().find(x => onCluster(x) && x.signer); return s ? s.signer : null; };
  const agentWallet = () => (signer ? signer.address : null);

  function listSeals(mint, { all = false } = {}) {
    const idx = isAddress(mint) ? readIndex(mint) : { seals: [] };
    return {
      agentWallet: agentWallet() || walletOf(idx),
      cluster,
      seals: idx.seals.filter(s => onCluster(s) && (all || s.status === 'confirmed')).reverse().map(s => ({
        sha256: s.sha256, sig: s.sig || null, slot: s.slot ?? null, blockTime: s.blockTime ?? null, level: s.level,
        prev: s.prev || null, sealedAt: s.sealedAt || null, status: s.status, ...(all && s.error ? { error: s.error } : {}),
      })),
    };
  }

  // Confirmed seals across all mints, newest first.
  function recentSeals(limit = 30) {
    const out = [];
    for (const mint of listMints()) {
      for (const s of readIndex(mint).seals) {
        if (!onCluster(s) || s.status !== 'confirmed' || !s.sig) continue;
        const ms = s.blockTime ? s.blockTime * 1000 : Date.parse(s.sealedAt || '') || 0;
        out.push({ mint, level: s.level, sha256: s.sha256, sig: s.sig, t: ms ? iso(ms) : null, slot: s.slot ?? null, cluster, ms });
      }
    }
    return out.sort((a, b) => b.ms - a.ms).slice(0, limit).map(({ ms, ...s }) => s);
  }
  const sealedCount = () => listMints().filter(m => latestConfirmed(readIndex(m))).length;
  // the clusters named by the entries in this seal folder (scripts/seal.mjs warns about other clusters)
  function storeClusters() {
    const out = new Set();
    for (const m of listMints()) for (const s of readIndex(m).seals) out.add(s.cluster || 'mainnet-beta');
    return [...out].sort();
  }

  function readSnapshot(mint, sha) {
    const f = snapshotFile(mint, sha);
    if (!f) return null;
    try { return fs.readFileSync(f); } catch { return null; }
  }
  const latestSeal = mint => (isAddress(mint) ? latestLive(readIndex(mint)) : null);

  // The balance, cached 60 s, failures included (as null). Concurrent callers share one read.
  let balance = null, balanceRead = null;
  function walletBalance() {
    if (!signer) return Promise.resolve(null);
    if (balance && now() - balance.at < 60e3) return Promise.resolve(balance.sol);
    if (!balanceRead) {
      balanceRead = (async () => {
        let sol = null;
        try {
          const r = await quickCall('getBalance', [signer.address, { commitment: 'confirmed' }]);
          sol = r && Number.isFinite(r.value) ? r.value / 1e9 : null;
        } catch { sol = null; }
        balance = { at: now(), sol };
        return sol;
      })().finally(() => { balanceRead = null; });
    }
    return balanceRead;
  }

  // GET /api/seal/:sig. Answers only signatures of this agent's own seals on this cluster (anything else
  // costs no RPC call). Chain reads share one budget (READS_PER_SEC); finalized seal transactions signed
  // by the agent wallet are cached on disk, and a transaction the chain does not know is remembered for
  // NOT_FOUND_MS.
  const notFound = new Map();
  const bucket = { tokens: READ_BURST, at: now() };
  function takeReadToken() {
    const t = now();
    bucket.tokens = Math.min(READ_BURST, bucket.tokens + (t - bucket.at) / 1000 * READS_PER_SEC);
    bucket.at = t;
    if (bucket.tokens < 1) return false;
    bucket.tokens -= 1;
    return true;
  }
  async function readSealTx(sig) {
    const base = { ok: false, memo: null, signer: null, slot: null, blockTime: null, mint: null, level: null, sha256: null, prev: null, agentWallet: agentWallet(), signerIsAgent: null, storedMatch: false, cluster };
    try {
      if (!isSignature(sig)) return { ...base, error: 'That is not a transaction signature' };
      const cacheFile = path.join(txDir, sig + '.json');
      let facts = null;
      try { facts = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); } catch { /* not cached */ }
      if (!facts) {
        if (!isKnownSig(sig)) return { ...base, error: `That transaction is not a seal of this agent on ${cluster}` };
        const miss = notFound.get(sig);
        if (miss && miss > now()) return { ...base, error: `Transaction not found on ${cluster}` };
        if (!takeReadToken()) return { ...base, error: 'Too many seal checks right now; please try again in a minute' };
        const opts = c => [sig, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1, commitment: c }];
        let tx = await readCall('getTransaction', opts('finalized'));
        const finalized = !!tx;
        if (!tx) tx = await readCall('getTransaction', opts('confirmed'));
        if (!tx) {
          if (notFound.size > 1000) notFound.clear();
          notFound.set(sig, now() + NOT_FOUND_MS);
          return { ...base, error: `Transaction not found on ${cluster}` };
        }
        notFound.delete(sig);
        facts = sealFacts(tx);
        const m = parseSealMemo(facts.memo);
        const signedBy = agentWallet() || (m ? walletOf(readIndex(m.mint)) : null);
        if (finalized && m && signedBy && facts.signer === signedBy) writeAtomic(cacheFile, JSON.stringify(facts));
      }
      const memo = parseSealMemo(facts.memo);
      const wallet = agentWallet() || (memo ? walletOf(readIndex(memo.mint)) : null);
      const signerIsAgent = wallet ? facts.signer === wallet : null;
      let storedMatch = false;
      if (memo) { const snap = readSnapshot(memo.mint, memo.sha256); storedMatch = !!snap && sha256(snap) === memo.sha256; }
      const ok = !facts.err && !!memo && signerIsAgent === true;
      const why = facts.err ? 'The transaction failed on chain' : !memo ? 'The transaction has no Rug Detective seal memo' : signerIsAgent === false ? 'The signer is not the agent wallet' : signerIsAgent === null ? 'No agent wallet is known here to compare the signer with' : null;
      return {
        ...base, ok, memo: facts.memo, signer: facts.signer, slot: facts.slot, blockTime: facts.blockTime,
        mint: memo ? memo.mint : null, level: memo ? memo.level : null, sha256: memo ? memo.sha256 : null, prev: memo ? memo.prev : null,
        agentWallet: wallet, signerIsAgent, storedMatch, ...(why ? { error: why } : {}),
      };
    } catch (e) {
      return { ...base, error: safeMessage(e) };
    }
  }

  // For the MCP tool verify_case: the latest confirmed seal on this cluster read back from the chain,
  // compared with the stored snapshot and with the case as it is now.
  async function verifyCase(mint) {
    if (!isAddress(mint)) return { ok: false, mint, error: 'That is not a Solana token address' };
    const c = readCase(mint);
    const idx = readIndex(mint);
    const latest = latestConfirmed(idx);
    const currentHash = c ? caseHash(c) : null;
    const report = {
      mint, cluster, agentWallet: agentWallet() || walletOf(idx), caseFound: !!c,
      currentHash, confirmedSeals: idx.seals.filter(s => onCluster(s) && s.status === 'confirmed').length,
      pendingSeals: idx.seals.filter(s => onCluster(s) && s.status === 'pending').length,
    };
    if (!latest) return { ...report, ok: false, summary: c ? `This case has no confirmed seal on Solana ${cluster} yet.` : 'There is no case for this token.' };
    const chain = await readSealTx(latest.sig);
    const snap = readSnapshot(mint, latest.sha256);
    const snapshotHash = snap ? sha256(snap) : null;
    const checks = {
      transactionRead: chain.memo != null || chain.signer != null,
      memoValid: !!chain.sha256,
      memoMint: chain.mint === mint,
      signerIsAgent: chain.signerIsAgent === true,
      memoMatchesIndex: chain.sha256 === latest.sha256,
      snapshotMatchesMemo: !!snapshotHash && snapshotHash === chain.sha256,
      currentCaseMatchesMemo: !!currentHash && currentHash === chain.sha256,
    };
    const ok = Object.values(checks).every(Boolean);
    const when = chain.blockTime ? iso(chain.blockTime * 1000).replace('.000Z', 'Z') : 'an unknown time';
    const summary = ok
      ? `The case is byte for byte the evidence sealed on Solana ${cluster} in slot ${chain.slot} (${when}) by the agent wallet ${chain.signer}.`
      : !checks.transactionRead ? `The seal transaction could not be read from ${cluster}${chain.error ? ': ' + chain.error : ''}.`
        : !checks.memoValid ? 'The seal transaction does not carry a valid Rug Detective memo.'
          : !checks.signerIsAgent ? `The seal was signed by ${chain.signer}, not by the agent wallet.`
            : !checks.memoMint ? 'The seal memo names a different token.'
              : !c && checks.snapshotMatchesMemo ? 'There is no saved case for this token here; the sealed snapshot is intact.'
              : !checks.currentCaseMatchesMemo && checks.snapshotMatchesMemo ? 'The case changed after the latest seal; the sealed snapshot is intact and the new version is not sealed yet.'
                : 'The stored evidence does not match the hash written on chain.';
    return {
      ...report, ok, summary, snapshotHash, checks,
      latest: { sig: latest.sig, sha256: latest.sha256, level: latest.level, slot: latest.slot, blockTime: latest.blockTime, sealedAt: latest.sealedAt },
      chain: { memo: chain.memo, signer: chain.signer, slot: chain.slot, blockTime: chain.blockTime, level: chain.level, sha256: chain.sha256, prev: chain.prev, error: chain.error || null },
      note: 'A seal proves the evidence was not edited after it was written to Solana. It does not prove the verdict is right.',
    };
  }

  return { sealCase, retryPending, listSeals, recentSeals, sealedCount, storeClusters, readSnapshot, readSealTx, agentWallet, walletBalance, verifyCase, latestSeal, cluster, enabled: !!signer };
}

// the agent's own sealer, from config
let agent = null;
const sealer = () => agent || (agent = createSealer({ secret: config.sealSecret, rpcUrl: sealRpcUrl(), cluster: config.sealCluster, dir: dirs.seals, casesDir: dirs.cases }));

export const sealingEnabled = () => sealer().enabled;
export const sealCase = c => sealer().sealCase(c);
export const retryPending = opts => sealer().retryPending(opts);
export const listSeals = (mint, opts) => sealer().listSeals(mint, opts);
export const recentSeals = limit => sealer().recentSeals(limit);
export const sealedCount = () => sealer().sealedCount();
export const storeClusters = () => sealer().storeClusters();
export const readSnapshot = (mint, sha) => sealer().readSnapshot(mint, sha);
export const readSealTx = sig => sealer().readSealTx(sig);
export const agentWallet = () => sealer().agentWallet();
export const walletBalance = () => sealer().walletBalance();
export const verifyCase = mint => sealer().verifyCase(mint);
export const latestSeal = mint => sealer().latestSeal(mint);
export const sealCluster = () => sealer().cluster;
