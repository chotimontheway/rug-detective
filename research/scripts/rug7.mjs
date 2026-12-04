// Profile funder wallets: activity rate (exchange hot wallet or personal), and any direct link to the dev.
const RPC = 'https://api.mainnet-beta.solana.com';
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function rpc(method, params) {
  for (let i = 0; i < 6; i++) {
    await sleep(250);
    const r = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    if (r.status === 429) { await sleep(2000 * (i + 1)); continue; }
    const j = await r.json(); if (j.error) { await sleep(1500); continue; } return j.result;
  }
  return null;
}
const [, , dev, ...funders] = process.argv;
for (const f of funders) {
  const s = await rpc('getSignaturesForAddress', [f, { limit: 1000 }]);
  const span = s.length ? (s[0].blockTime - s.at(-1).blockTime) : 0;
  let all = s.length, oldest = s.at(-1), before = oldest?.signature;
  for (let p = 0; p < 4 && s.length === 1000; p++) { const x = await rpc('getSignaturesForAddress', [f, { limit: 1000, before }]); if (!x?.length) break; all += x.length; oldest = x.at(-1); before = oldest.signature; if (x.length < 1000) break; }
  // scan this funder's oldest 25 txs for a SOL inflow (who funded the funder) and any tx touching the dev
  const tail = [];
  let b2; let sigs = [];
  if (all <= 5000) { for (let p = 0; p < 5; p++) { const x = await rpc('getSignaturesForAddress', [f, { limit: 1000, before: b2 }]); if (!x?.length) break; sigs.push(...x); if (x.length < 1000) break; b2 = x.at(-1).signature; } }
  let touchesDev = 0, upstream = [];
  for (const sg of sigs.slice(-25).reverse()) {
    const t = await rpc('getTransaction', [sg.signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1 }]); if (!t) continue;
    const keys = t.transaction.message.accountKeys.map(k => k.pubkey);
    if (keys.includes(dev)) touchesDev++;
    const i = keys.indexOf(f); const gain = i >= 0 ? (t.meta.postBalances[i] - t.meta.preBalances[i]) / 1e9 : 0;
    if (gain > 0.01) upstream.push({ time: new Date(sg.blockTime * 1000).toISOString(), sol: +gain.toFixed(2), from: keys.filter((k, j) => k !== f && t.meta.postBalances[j] < t.meta.preBalances[j] - 1e6) });
  }
  console.log(JSON.stringify({ funder: f, latest1000SpanSec: span, txSeen: all + (all >= 5000 ? '+' : ''), oldestSeen: oldest && new Date(oldest.blockTime * 1000).toISOString(), oldestTxTouchDev: touchesDev, upstream: upstream.slice(0, 4) }));
}
