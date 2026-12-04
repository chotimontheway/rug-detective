// Trace where transfer-fed wallets got their tokens and who funded them, via public Solana RPC.
import fs from 'fs';
const RPC = 'https://api.mainnet-beta.solana.com';
const [, , dataFile, fedFile, outFile] = process.argv;
const { tok, inf, trades } = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
const fed = JSON.parse(fs.readFileSync(fedFile, 'utf8')).slice(0, 10);
const sleep = ms => new Promise(r => setTimeout(r, ms));
let n = 0;
async function rpc(method, params) {
  for (let i = 0; i < 6; i++) {
    await sleep(250); n++;
    const r = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    if (r.status === 429) { await sleep(2000 * (i + 1)); continue; }
    const j = await r.json();
    if (j.error) { if (String(j.error.message).includes('rate')) { await sleep(2000); continue; } throw new Error(method + ' ' + JSON.stringify(j.error)); }
    return j.result;
  }
  throw new Error('rate limited ' + method);
}
const tx = sig => rpc('getTransaction', [sig, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1 }]);
const t0 = Date.parse(trades.map(t => t.block_timestamp).sort()[0]) / 1000;
const report = [];
for (const w of fed) {
  const buys = trades.filter(t => t.tx_from_address === w && t.kind === 'buy');
  const firstBuy = buys.map(t => t.block_timestamp).sort()[0];
  // all signatures for wallet (fresh wallets have few)
  let sigs = [], before;
  for (let p = 0; p < 5; p++) {
    const s = await rpc('getSignaturesForAddress', [w, { limit: 1000, before }]);
    sigs.push(...s); if (s.length < 1000) break; before = s.at(-1).signature;
  }
  const oldest = sigs.at(-1);
  const rec = { w, totalTx: sigs.length, capped: sigs.length >= 5000, firstSeen: oldest && new Date(oldest.blockTime * 1000).toISOString(), firstBuy, tokenIn: [], funder: null };
  // funder: first tx, who sent SOL
  if (oldest) {
    const t = await tx(oldest.signature);
    const keys = t.transaction.message.accountKeys.map(k => k.pubkey);
    const me = keys.indexOf(w);
    const gain = me >= 0 ? (t.meta.postBalances[me] - t.meta.preBalances[me]) / 1e9 : 0;
    const payer = keys[0];
    rec.funder = { payer, solIn: +gain.toFixed(4), sig: oldest.signature };
  }
  // token inflows during the token's life that are not swaps signed by the wallet
  const life = sigs.filter(s => s.blockTime >= t0 - 120 && s.blockTime <= t0 + 6 * 3600);
  for (const s of life.slice(-60)) {
    const t = await tx(s.signature);
    if (!t || t.meta.err) continue;
    const bal = (arr, owner) => (arr || []).filter(b => b.mint === tok && b.owner === owner).reduce((a, b) => a + (+b.uiTokenAmount.uiAmount || 0), 0);
    const d = bal(t.meta.postTokenBalances, w) - bal(t.meta.preTokenBalances, w);
    if (d <= 0) continue;
    const owners = [...new Set([...(t.meta.preTokenBalances || []), ...(t.meta.postTokenBalances || [])].filter(b => b.mint === tok).map(b => b.owner))];
    const losers = owners.filter(o => o !== w).map(o => ({ o, d: bal(t.meta.postTokenBalances, o) - bal(t.meta.preTokenBalances, o) })).filter(x => x.d < 0);
    const signer = t.transaction.message.accountKeys.find(k => k.signer)?.pubkey;
    const isCgTrade = trades.some(x => x.tx_hash === s.signature);
    rec.tokenIn.push({ time: new Date(s.blockTime * 1000).toISOString(), pct: +(d / 1e7).toFixed(3), signer, from: losers.map(x => x.o), cgSeesTrade: isCgTrade, sig: s.signature });
  }
  report.push(rec);
  console.log(JSON.stringify(rec));
}
fs.writeFileSync(outFile, JSON.stringify(report, null, 1));
console.log('rpc calls', n, 'dev', inf.developer_address);
