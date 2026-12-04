// Step 4: which tokens did this dev create? Wallet PnL token list, then token info developer_address for each.
import fs from 'fs';
import { cg, sleep } from './lib.mjs';
const DEV = process.argv[2];
let all = [], page = 1;
while (page < 20) {
  const r = await cg(`/onchain/wallets/${DEV}/pnl?networks=solana&per_page=100&page=${page}`);
  const ts = r.data?.attributes?.token_stats || [];
  all.push(...ts); if (ts.length < 100) break; page++;
}
console.log('tokens traded by dev:', all.length);
const created = [];
for (const t of all) {
  if (t.symbol === 'SOL' || t.address.startsWith('So111')) continue;
  const r = await cg(`/onchain/networks/solana/tokens/${t.address}/info`);
  const a = r.data?.attributes;
  if (a?.developer_address === DEV) created.push({ address: t.address, symbol: t.symbol, realized: +t.realized_pnl_usd, buyUsd: +t.total_buy_usd, sellUsd: +t.total_sell_usd, buys: t.total_buy_count, sells: t.total_sell_count, holders: a.holders?.count, gt: a.gt_score });
  await sleep(130);
}
console.log('tokens whose developer_address is the dev:', created.length);
// fetch pool creation time and current liquidity for each created token
for (const c of created) {
  const r = await cg(`/onchain/networks/solana/tokens/${c.address}/pools?page=1`);
  const ps = (r.data || []).map(p => ({ created: p.attributes.pool_created_at, liq: +p.attributes.reserve_in_usd, dex: p.relationships.dex.data.id }));
  ps.sort((a, b) => a.created < b.created ? -1 : 1);
  c.launched = ps[0]?.created; c.liqNow = Math.round(ps.reduce((a, p) => a + p.liq, 0)); c.migrated = ps.some(p => p.dex === 'pumpswap');
  await sleep(130);
}
created.sort((a, b) => (a.launched < b.launched ? -1 : 1));
for (const c of created) console.log(c.launched, c.symbol, c.address, 'dev pnl $' + Math.round(c.realized), 'buy $' + Math.round(c.buyUsd), 'sell $' + Math.round(c.sellUsd), 'b/s', c.buys + '/' + c.sells, 'migrated', c.migrated, 'liq now $' + c.liqNow, 'holders', c.holders);
const tot = created.reduce((a, c) => a + c.realized, 0);
console.log('sum dev realized on own tokens $' + Math.round(tot));
fs.writeFileSync('dev-created.json', JSON.stringify(created));
