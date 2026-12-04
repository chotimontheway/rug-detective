// Slot-0 buyers vs dev: who funded them, and the dev's trading history.
import fs from 'fs';
const RPC = 'https://api.mainnet-beta.solana.com';
const CG = 'https://pro-api.coingecko.com/api/v3', H = { 'x-cg-pro-api-key': process.env.CG };
const { tok, inf, trades } = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function rpc(method, params) {
  for (let i = 0; i < 6; i++) {
    await sleep(250);
    const r = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    if (r.status === 429) { await sleep(2000 * (i + 1)); continue; }
    const j = await r.json();
    if (j.error) { await sleep(1500); continue; }
    return j.result;
  }
  return null;
}
const getTx = s => rpc('getTransaction', [s, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1 }]);
const s0 = Math.min(...trades.map(t => t.block_number));
const slot0 = [...new Set(trades.filter(t => t.block_number <= s0 + 1).map(t => t.tx_from_address))];
console.log('slot 0..1 signers:', slot0.length);
// SOL inflows into a wallet in its oldest N txs: list senders
async function funders(w) {
  let sigs = [], before;
  for (let p = 0; p < 3; p++) { const s = await rpc('getSignaturesForAddress', [w, { limit: 1000, before }]); if (!s) break; sigs.push(...s); if (s.length < 1000) break; before = s.at(-1).signature; }
  const oldest = sigs.slice(-4).reverse();
  const res = [];
  for (const s of oldest) {
    const t = await getTx(s.signature); if (!t) continue;
    const keys = t.transaction.message.accountKeys.map(k => k.pubkey);
    const i = keys.indexOf(w); const gain = i >= 0 ? (t.meta.postBalances[i] - t.meta.preBalances[i]) / 1e9 : 0;
    if (gain > 0.001) {
      const senders = keys.map((k, j) => ({ k, d: (t.meta.postBalances[j] - t.meta.preBalances[j]) / 1e9 })).filter(x => x.d < -0.001 && x.k !== w).map(x => x.k);
      res.push({ time: new Date(s.blockTime * 1000).toISOString(), sol: +gain.toFixed(3), from: senders });
    }
  }
  return { txCount: sigs.length + (sigs.length >= 3000 ? '+' : ''), firstSeen: sigs.length ? new Date(sigs.at(-1).blockTime * 1000).toISOString() : null, inflows: res };
}
for (const w of slot0) {
  const f = await funders(w);
  const isDev = w === inf.developer_address ? ' (DEV)' : '';
  console.log(w + isDev, JSON.stringify(f));
}
const r = await (await fetch(`${CG}/onchain/wallets/${inf.developer_address}/pnl?networks=solana&per_page=20&sort=realized_pnl_usd_desc`, { headers: H })).json();
const a = r.data?.attributes;
console.log('dev pnl: tokens', a?.total_tokens, 'realized', Math.round(a?.total_realized_pnl_usd), 'top:', (a?.token_stats || []).slice(0, 8).map(x => `${x.symbol} ${Math.round(x.realized_pnl_usd)}$ b${x.total_buy_count}/s${x.total_sell_count}`).join(' | '));
