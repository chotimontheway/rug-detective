// Step 1: what the token is, when it launched, and every trade in the investigation window.
import { getToken, getTokenInfo, getTokenPools, getTradesRange, getSolPrice } from '../coingecko.mjs';

export async function collect(mint, { windowHours = 24, progress = () => {} } = {}) {
  progress('token', 'Reading token, pools and launchpad data from CoinGecko');
  const notFound = e => { if (e.status === 404) throw new Error('CoinGecko knows no Solana token at this address. Paste the token (mint) address, not a pool or wallet address.'); throw e; };
  const [tok, info, pools] = await Promise.all([getToken(mint).catch(notFound), getTokenInfo(mint).catch(() => null), getTokenPools(mint).catch(notFound)]);
  const a = tok?.data?.attributes;
  if (!a) throw new Error('CoinGecko has no on-chain data for this token on Solana');
  const ia = info?.data?.attributes || {};
  const poolList = (pools?.data || []).map(p => ({
    address: p.attributes.address,
    dex: p.relationships?.dex?.data?.id || '',
    created: p.attributes.pool_created_at,
    reserveUsd: +p.attributes.reserve_in_usd || 0,
    name: p.attributes.name,
  }));
  if (!poolList.length) throw new Error('No pools found for this token');
  const byAge = poolList.slice().sort((x, y) => (x.created < y.created ? -1 : 1));
  const curve = byAge.find(p => p.dex === 'pump-fun');
  const launchPool = curve || byAge[0];
  const launchT = Math.floor(Date.parse(launchPool.created) / 1000);
  const lp = a.launchpad_details || ia.launchpad_details || null;
  const isPump = !!curve || /pump$/.test(mint);

  const now = Math.floor(Date.now() / 1000);
  const from = launchT - 60;
  const to = Math.min(launchT + windowHours * 3600, now - 60);
  progress('trades', 'Pulling every trade from CoinGecko (anomalous trades included)');
  const { trades, calls, truncated } = await getTradesRange(mint, from, to);
  progress('trades', `${trades.length} trades in ${calls} CoinGecko calls${truncated ? ' (capped)' : ''}`);
  const solUsd = await getSolPrice().catch(() => null);

  return {
    token: {
      mint,
      name: a.name, symbol: a.symbol, decimals: a.decimals, image: a.image_url || null,
      supplyNow: +a.normalized_total_supply || null,
      // pump.fun mints exactly 1,000,000,000; later burns shrink the current supply
      supplyAtLaunch: isPump ? 1e9 : (+a.normalized_total_supply || null),
      priceUsd: +a.price_usd || null, fdvUsd: +a.fdv_usd || null,
      isPump,
      developer: ia.developer_address || null,
      mintAuthority: ia.mint_authority ?? null, freezeAuthority: ia.freeze_authority ?? null,
      holders: ia.holders || null, gtScore: ia.gt_score ?? null,
      launchpad: lp ? { completed: !!lp.completed, completedAt: lp.completed_at || null, migratedPool: lp.migrated_destination_pool_address || null } : null,
      pools: poolList,
      launchPool: launchPool.address,
    },
    launchT,
    window: { from, to, hours: windowHours, trades: trades.length, cgCalls: calls, truncated },
    trades,
    solUsdNow: solUsd,
  };
}
