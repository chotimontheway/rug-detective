// Independent chain check of a dump burst: every successful tx touching the pool in a time window,
// decoded from raw balances (not from CoinGecko). Needs HELIUS_API_KEY in the env file.
// Usage: SPAN=<burst seconds> node research/scripts/check-burst.mjs .env <pool> <mint> <dump time - 3> <dump time + 15>
const [envFile, pool, mint, t0, t1] = process.argv.slice(2);
process.loadEnvFile(envFile);
const url = 'https://mainnet.helius-rpc.com/?api-key=' + process.env.HELIUS_API_KEY;
const rpc = async (m, p) => { const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: m, params: p }) }); const j = await r.json(); if (j.error) throw new Error(JSON.stringify(j.error)); return j.result; };
const WSOL = 'So11111111111111111111111111111111111111112';
let token, all = [];
do {
  const r = await rpc('getTransactionsForAddress', [pool, { transactionDetails: 'full', encoding: 'jsonParsed', maxSupportedTransactionVersion: 1, sortOrder: 'asc', limit: 100, paginationToken: token, filters: { status: 'succeeded', blockTime: { gte: +t0, lte: +t1 } } }]);
  all.push(...r.data); token = r.paginationToken;
} while (token);
const sells = [], buys = [];
for (const t of all) {
  const signer = t.transaction.message.accountKeys.find(k => k.signer).pubkey;
  const d = {};
  const pre = new Map((t.meta.preTokenBalances || []).map(b => [b.accountIndex, b]));
  for (const b of t.meta.postTokenBalances || []) pre.has(b.accountIndex) || pre.set(b.accountIndex, { ...b, uiTokenAmount: { amount: '0', decimals: b.uiTokenAmount.decimals } });
  for (const [i, b] of pre) {
    const post = (t.meta.postTokenBalances || []).find(x => x.accountIndex === i);
    const delta = ((post ? +post.uiTokenAmount.amount : 0) - +b.uiTokenAmount.amount) / 10 ** b.uiTokenAmount.decimals;
    if (b.owner === pool) d[b.mint] = (d[b.mint] || 0) + delta;
  }
  // pool gains tokens and loses SOL: a sell
  if ((d[mint] || 0) > 0) sells.push({ t: t.blockTime, signer, tokens: d[mint], sol: -(d[WSOL] || 0), sig: t.transaction.signatures[0] });
  else if ((d[mint] || 0) < 0) buys.push({ t: t.blockTime, signer, tokens: -d[mint], sol: d[WSOL] || 0 });
}
const bySec = {};
for (const s of sells) bySec[s.t] = (bySec[s.t] || 0) + 1;
console.log('txs', all.length, 'sells', sells.length, 'buys', buys.length);
console.log('sells per second', bySec);
const w = sells.filter(s => s.t >= +t0 + 3 && s.t <= +t0 + 2 + +(process.env.SPAN || 3));
console.log('in the burst: signers', new Set(w.map(s => s.signer)).size, 'tokens', w.reduce((a, s) => a + s.tokens, 0).toFixed(0), 'SOL', w.reduce((a, s) => a + s.sol, 0).toFixed(2));
console.log('sigs', JSON.stringify(w.map(s => s.sig.slice(0, 8))));
