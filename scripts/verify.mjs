// Checks a Rug Detective case against its seals on Solana. Anyone can run it; it needs no key:
//   node scripts/verify.mjs <mint> [https://rug-detective-weld.vercel.app | --site https://rug-detective-weld.vercel.app]
//                           [--rpc https://api.mainnet-beta.solana.com] [--wallet <agent wallet>]
// The case and the seal list come from the site (or from this folder's data/ without --site). Every seal
// transaction is read from a public Solana RPC directly, never through the site, and the report names the
// network that RPC says it serves (its genesis hash), so a devnet seal can never read as a mainnet proof.
// Only node built-ins and public/canonical.js (the definition of the sealed bytes, shared with the site)
// are used.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { sealedText, parseSealMemo } from '../public/canonical.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MEMO_PROGRAM = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';
export const PUBLIC_RPC = { 'mainnet-beta': 'https://api.mainnet-beta.solana.com', devnet: 'https://api.devnet.solana.com', testnet: 'https://api.testnet.solana.com' };
// which Solana network an RPC serves, from its getGenesisHash answer (read from the three public RPCs, December 2026)
export const GENESIS = {
  '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d': 'mainnet-beta',
  EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG: 'devnet',
  '4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY': 'testnet',
};
const isAddress = s => typeof s === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s);
const isSig = s => typeof s === 'string' && /^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(s);
const isSha = s => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);
const sha256 = b => crypto.createHash('sha256').update(b).digest('hex');
const utc = t => (t ? new Date(t * 1000).toISOString().replace('T', ' ').replace(/\.\d+Z$/, ' UTC') : 'unknown time');
const host = u => { try { return new URL(u).host; } catch { return '?'; } };
const USAGE = 'Usage: node scripts/verify.mjs <mint> [<site URL> | --site https://rug-detective-weld.vercel.app] [--rpc https://api.mainnet-beta.solana.com] [--wallet <agent wallet>]';

// memo and signer of a seal transaction (jsonParsed), with the "Program log: Memo" line as a fallback
function facts(tx) {
  const msg = (tx && tx.transaction && tx.transaction.message) || {};
  const keys = (msg.accountKeys || []).map(k => (typeof k === 'string' ? { pubkey: k } : k || {}));
  const signer = (keys.find(k => k.signer === true) || keys[0] || {}).pubkey || null;
  let memo = null;
  for (const ix of msg.instructions || []) {
    if ((ix.programId === MEMO_PROGRAM || ix.program === 'spl-memo') && typeof ix.parsed === 'string') { memo = ix.parsed; break; }
  }
  if (memo == null) {
    for (const line of (tx && tx.meta && tx.meta.logMessages) || []) {
      const m = /^Program log: Memo \(len \d+\): "(.*)"$/.exec(line);
      if (m) { memo = m[1].replace(/\\(["\\])/g, '$1'); break; }
    }
  }
  return { memo, signer, err: tx && tx.meta ? tx.meta.err : null };
}

// Returns { ok, caseHash, seals } and prints a PASS or FAIL report line by line through `out`.
export async function verifySeals(mint, {
  site = null, rpc = null, wallet = null, fetch = globalThis.fetch, out = console.log,
  casesDir = process.env.CASES_DIR ? path.resolve(process.env.CASES_DIR) : path.join(ROOT, 'data', 'cases'),
  sealsDir = process.env.SEALS_DIR ? path.resolve(process.env.SEALS_DIR) : path.join(ROOT, 'data', 'seals'),
  sleep = ms => new Promise(r => setTimeout(r, ms)),
} = {}) {
  site = site ? site.replace(/\/+$/, '') : null;
  async function get(url, { raw = false } = {}) {
    for (let i = 0; i < 4; i++) {
      if (i) await sleep(1500 * i);
      let r;
      try { r = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(30000) }); } catch { continue; }
      if (r.status === 429 || r.status >= 500) continue;
      if (r.status !== 200) return { status: r.status, body: null };
      const buf = Buffer.from(await r.arrayBuffer());
      if (raw) return { status: 200, body: buf };
      try { return { status: 200, body: JSON.parse(buf.toString('utf8')) }; } catch { return { status: 200, body: null }; }
    }
    return { status: 0, body: null };
  }
  async function call(url, method, params) {
    for (let i = 0; i < 6; i++) {
      if (i) await sleep(2000 * i);
      let body;
      try {
        const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(30000) });
        if (r.status === 429 || r.status >= 500) continue;
        body = await r.json();
      } catch { continue; }
      if (body.error) {
        if (body.error.code === 429 || /rate limit|too many/i.test(body.error.message || '')) continue;
        throw new Error(`${method}: ${body.error.message}`);
      }
      return body.result;
    }
    throw new Error(`${method}: no answer from ${host(url)} after retries`);
  }

  let failed = false;
  const check = (ok, text) => { if (!ok) failed = true; out(`  ${ok ? 'PASS' : 'FAIL'}  ${text}`); return ok; };
  const info = text => out(`  info  ${text}`);

  out('Rug Detective seal check');
  out(`Token          ${mint}`);

  // the case
  let theCase = null, caseFrom;
  if (site) {
    caseFrom = `${site}/api/cases/${mint}`;
    const r = await get(caseFrom);
    theCase = r.status === 200 ? r.body : null;
    if (!theCase) out(`Case           not available from ${caseFrom} (HTTP ${r.status || 'error'})`);
  } else {
    caseFrom = path.join(casesDir, mint + '.json');
    try { theCase = JSON.parse(fs.readFileSync(caseFrom, 'utf8')); } catch { out(`Case           no file at ${caseFrom}`); }
  }
  if (theCase && theCase.mint !== mint) { out(`Case           the case at ${caseFrom} is for another token (${theCase.mint})`); theCase = null; }
  const caseHash = theCase ? sha256(Buffer.from(sealedText(theCase), 'utf8')) : null;
  if (theCase) {
    out(`Case from      ${caseFrom}`);
    out(`Case verdict   ${(theCase.verdict && theCase.verdict.level) || 'unknown'}: ${(theCase.verdict && theCase.verdict.label) || ''}`);
    out(`Case hash      sha256:${caseHash}`);
    out('               (canonical JSON of the case without generatedAt, usage and memo.usage, see public/canonical.js)');
  }

  // the network an RPC serves, or null when it does not say (or names a network not in GENESIS)
  async function networkOf(url) {
    try { return GENESIS[await call(url, 'getGenesisHash', [])] || null; } catch { return null; }
  }
  // with --rpc, the network of that RPC picks the local seals to check
  let rpcNetwork = rpc ? await networkOf(rpc) : null;

  // the seal list (the seals of one network)
  let list = { agentWallet: null, cluster: null, seals: [] }, listFrom, listed = false;
  if (site) {
    listFrom = `${site}/api/cases/${mint}/seals`;
    const r = await get(listFrom);
    if (r.status === 200 && r.body && Array.isArray(r.body.seals)) { list = r.body; listed = true; }
    else out(`Seal list      not available from ${listFrom} (HTTP ${r.status || 'error'})`);
  } else {
    listFrom = path.join(sealsDir, mint, 'index.json');
    try {
      const idx = JSON.parse(fs.readFileSync(listFrom, 'utf8'));
      const entries = Array.isArray(idx.seals) ? idx.seals : [];
      const net = rpcNetwork || process.env.SEAL_CLUSTER || (entries.at(-1) || {}).cluster || 'mainnet-beta';
      const mine = entries.filter(s => (s.cluster || 'mainnet-beta') === net);
      const signed = [...mine].reverse().find(s => s.signer);
      list = { agentWallet: signed ? signed.signer : null, cluster: net, seals: [...mine].reverse() };
      listed = true;
      const others = [...new Set(entries.map(s => s.cluster || 'mainnet-beta'))].filter(x => x !== net);
      if (others.length) out(`Seal list      this folder also holds seals on ${others.join(', ')}; only the ${net} seals are checked`);
    } catch { out(`Seal list      no file at ${listFrom}`); }
  }
  const seals = (list.seals || []).filter(s => (!s.status || s.status === 'confirmed') && isSig(s.sig));
  const cluster = list.cluster || 'mainnet-beta';
  const rpcUrl = rpc || PUBLIC_RPC[cluster] || PUBLIC_RPC['mainnet-beta'];
  if (!rpc) rpcNetwork = await networkOf(rpcUrl);
  // the network named in every lookup and in the result: the one the RPC says it serves
  const network = rpcNetwork || cluster;
  const where = `${host(rpcUrl)} (Solana ${network}${rpcNetwork ? '' : ', as the seal list says; the RPC did not say which network it serves'})`;
  const expected = wallet || (isAddress(list.agentWallet) ? list.agentWallet : null);
  if (listed) out(`Seal list from ${listFrom} (${seals.length} confirmed seal${seals.length === 1 ? '' : 's'}, cluster ${cluster})`);
  out(`Agent wallet   ${expected || 'unknown'}${wallet ? ' (from --wallet)' : expected ? ' (from the seal list; compare it with the address published in the README)' : ''}`);
  out(`Solana RPC     ${where}, read directly${site ? ', not through the site' : ''}`);
  const testNet = network !== 'mainnet-beta';
  if (testNet) out(`Warning        Solana ${network} is a test network. A seal there shows that the check works; only a mainnet-beta seal is a public record.`);
  out('');

  const mismatch = listed && !!rpcNetwork && rpcNetwork !== cluster;
  if (mismatch) { failed = true; out(`FAIL  the seal list is for Solana ${cluster}, but ${host(rpcUrl)} serves ${rpcNetwork}; pass --rpc with a ${cluster} RPC`); }
  if (!theCase) { failed = true; out('FAIL  no case to check'); }
  if (!seals.length) { failed = true; out(`FAIL  this case has no confirmed seal on Solana ${cluster}`); }
  if (!expected) { failed = true; out('FAIL  no agent wallet to compare the signer with (pass --wallet <address>)'); }

  // every seal, newest first
  const results = [];
  for (let i = 0; !mismatch && i < seals.length && i < 25; i++) {
    const s = seals[i];
    const before = failed;
    failed = false;
    out(`Seal ${i + 1} of ${seals.length}${i === 0 ? ' (latest)' : ''}: ${s.sig}`);
    let tx = null;
    try { tx = await call(rpcUrl, 'getTransaction', [s.sig, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1, commitment: 'confirmed' }]); }
    catch (e) { check(false, `could not read the transaction from ${where}: ${e.message}`); }
    let m = null;
    if (tx === null && !failed) check(false, `transaction not found at ${where}`);
    if (tx) {
      check(true, `transaction found on Solana ${network} in slot ${tx.slot}, ${utc(tx.blockTime)}`);
      const f = facts(tx);
      check(!f.err, f.err ? `the transaction failed on chain: ${JSON.stringify(f.err)}` : 'the transaction succeeded');
      m = parseSealMemo(f.memo);
      if (check(!!m, m ? `memo format: ${f.memo}` : `memo is not a Rug Detective seal: ${JSON.stringify(f.memo)}`)) {
        check(m.mint === mint, m.mint === mint ? 'memo names this token' : `memo names another token: ${m.mint}`);
        if (expected) check(f.signer === expected, f.signer === expected ? `signed by the agent wallet ${f.signer}` : `signed by ${f.signer}, not by the agent wallet ${expected}`);
        if (s.sha256) check(s.sha256 === m.sha256, s.sha256 === m.sha256 ? 'memo hash matches the seal list' : `the seal list says sha256:${s.sha256} but the memo says sha256:${m.sha256}`);
        if (i === 0 && caseHash) check(caseHash === m.sha256, caseHash === m.sha256 ? `memo hash matches the case shown: sha256:${caseHash}` : `the case shown hashes to sha256:${caseHash}, the latest seal says sha256:${m.sha256}`);
        // the evidence file stored for this seal, when one is available
        if (isSha(m.sha256)) {
          let snap = null, where;
          if (site) { where = `${site}/api/seals/${mint}/${m.sha256}`; const r = await get(where, { raw: true }); snap = r.status === 200 ? r.body : null; }
          else { where = path.join(sealsDir, mint, m.sha256 + '.json'); try { snap = fs.readFileSync(where); } catch { snap = null; } }
          if (snap) check(sha256(snap) === m.sha256, sha256(snap) === m.sha256 ? 'stored evidence file hashes to the memo hash' : `stored evidence file at ${where} hashes to sha256:${sha256(snap)}`);
          else info(`no stored evidence file at ${where}`);
        }
        const older = seals[i + 1];
        if (m.prev || older) info(m.prev ? `previous seal named in the memo: ${m.prev}${older && older.sig !== m.prev ? ` (the next older seal in the list is ${older.sig})` : ''}` : 'the memo names no previous seal');
      }
    }
    results.push({ sig: s.sig, ok: !failed, slot: tx ? tx.slot : null, blockTime: tx ? tx.blockTime : null, sha256: m ? m.sha256 : null });
    failed = failed || before;
    out('');
    if (i + 1 < seals.length) await sleep(300);
  }

  if (!failed) {
    const r = results[0];
    out(`Result: PASS. The case is byte for byte the evidence the agent wallet sealed on Solana ${network} in slot ${r.slot} (${utc(r.blockTime)}).`);
    if (testNet) out(`This is a ${network} seal: ${network} is a test network, so this is not a mainnet record.`);
  } else {
    out('Result: FAIL. See the lines marked FAIL above.');
  }
  out('A seal proves the evidence was not edited after it was written to Solana. It does not prove the verdict is right.');
  return { ok: !failed, caseHash, cluster, network: rpcNetwork, agentWallet: expected, seals: results };
}

// command line
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const opt = {}, pos = [];
  const bad = msg => { console.error(`${msg}\n${USAGE}`); process.exit(2); };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--site' || a === '--rpc' || a === '--wallet') { if (!args[i + 1]) bad(`${a} needs a value`); opt[a.slice(2)] = args[++i]; }
    else if (a === '--help' || a === '-h') { console.log(USAGE); process.exit(0); }
    else if (a.startsWith('--')) bad(`Unknown option ${a}`);
    else pos.push(a);
  }
  // the site may also follow the mint as a plain URL: node scripts/verify.mjs <mint> https://...
  if (pos.length === 2 && !opt.site && /^https?:\/\//.test(pos[1])) opt.site = pos.pop();
  if (pos.length !== 1 || !isAddress(pos[0])) bad('Give one Solana token address.');
  for (const k of ['site', 'rpc']) if (opt[k] && !/^https?:\/\/\S+$/.test(opt[k])) bad(`--${k} must be an http(s) URL`);
  if (opt.wallet && !isAddress(opt.wallet)) bad('--wallet must be a Solana address');
  const r = await verifySeals(pos[0], { site: opt.site, rpc: opt.rpc, wallet: opt.wallet });
  // exitCode, not process.exit(): exiting while fetch handles close trips a libuv assertion on Windows
  process.exitCode = r.ok ? 0 : 1;
}
