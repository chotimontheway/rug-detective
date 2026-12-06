// Step 1: what the token is, when and by whom it was created, and every trade in the window.
// The creation comes from the chain (the mint's first transaction), not from pool order: CoinGecko's
// pool list also holds other tokens' curves quoted in this token, and an old token's own curve may
// not be on its first page at all.
import { getToken, getTokenInfo, getTokenPools, getTradesRange, getSolPrice } from '../coingecko.mjs';
import { findCreation } from '../solana.mjs';
import { dateTime } from './format.mjs';

const toUnix = s => Math.floor(Date.parse(s) / 1000);
const idOf = x => (x ? String(x).replace(/^solana_/, '') : null);

export function poolsOf(pools) {
  return (pools?.data || []).map(p => ({
    address: p.attributes.address,
    dex: p.relationships?.dex?.data?.id || '',
    created: p.attributes.pool_created_at,
    reserveUsd: +p.attributes.reserve_in_usd || 0,
    name: p.attributes.name,
    base: idOf(p.relationships?.base_token?.data?.id),
    quote: idOf(p.relationships?.quote_token?.data?.id),
  }));
}

// The token's own launch pool: the oldest pool whose base token is this mint, a pump.fun curve
// first. A pool where the mint is only the quote (another token priced in this one) never counts.
export function launchPoolOf(poolList, mint) {
  const own = poolList.filter(p => p.base === mint).sort((x, y) => (x.created < y.created ? -1 : x.created > y.created ? 1 : 0));
  return own.find(p => p.dex === 'pump-fun') || own[0] || null;
}

// The analysed window. A saved window is used exactly. A token created within the last windowHours
// is analysed from its creation; an older one (or one whose creation is unknown) over the
// windowHours that end at the request time.
export function chooseWindow({ launchT, windowHours = 24, window = null, now = Math.floor(Date.now() / 1000) }) {
  if (window && Number.isFinite(+window.from) && Number.isFinite(+window.to) && +window.to > +window.from) return { from: +window.from, to: +window.to, mode: 'saved' };
  const H = windowHours * 3600;
  if (launchT != null && now - launchT <= H) return { from: launchT - 60, to: Math.min(launchT + H, now - 60), mode: 'launch' };
  return { from: now - 60 - H, to: now - 60, mode: 'recent' };
}

// CoinGecko's launchpad record, checked against the creation: a curve cannot complete before the
// token exists, so such a completion time is not used (and a note says so). Returns { launchpad, note }.
export function launchpadOf(lp, launchT, refYear = null) {
  if (!lp) return { launchpad: null, note: null };
  const launchpad = { completed: !!lp.completed, completedAt: lp.completed_at || null, migratedPool: lp.migrated_destination_pool_address || null };
  if (launchpad.completedAt && launchT != null && toUnix(launchpad.completedAt) < launchT) {
    return {
      launchpad: { ...launchpad, completedAt: null, completedAtIgnored: lp.completed_at },
      note: `CoinGecko's launchpad record says the bonding curve completed at ${dateTime(toUnix(lp.completed_at), refYear)}, before the token was created at ${dateTime(launchT, refYear)}; that completion time is not used.`,
    };
  }
  return { launchpad, note: null };
}

export async function collect(mint, { windowHours = 24, window = null, progress = () => {}, now = Math.floor(Date.now() / 1000) } = {}) {
  progress('token', 'Reading token, pools and launchpad data from CoinGecko');
  const notFound = e => { if (e.status === 404) throw new Error('CoinGecko knows no Solana token at this address. Paste the token (mint) address, not a pool or wallet address.'); throw e; };
  const [tok, info, pools] = await Promise.all([getToken(mint).catch(notFound), getTokenInfo(mint).catch(() => null), getTokenPools(mint).catch(notFound)]);
  const a = tok?.data?.attributes;
  if (!a) throw new Error('CoinGecko has no on-chain data for this token on Solana');
  const ia = info?.data?.attributes || {};
  const poolList = poolsOf(pools);
  if (!poolList.length) throw new Error('No pools found for this token');
  const launchPool = launchPoolOf(poolList, mint);
  const lp = a.launchpad_details || ia.launchpad_details || null;
  const notes = [];

  progress('creation', 'Finding the transaction that created the token');
  let creation = null, creationRead = true;
  try { creation = await findCreation(mint); } catch { creationRead = false; }
  let launchT = null, launchSource = null;
  if (creation) { launchT = creation.t; launchSource = 'create_tx'; }
  else {
    if (launchPool) { launchT = toUnix(launchPool.created); launchSource = 'pool'; }
    notes.push(`${creationRead ? 'No create transaction was found in the token\'s on-chain history' : 'The token\'s on-chain history could not be read'}, so ` +
      (launchPool ? `its launch time is taken from the creation of its first own pool (${launchPool.address}).` : 'its launch time is unknown.'));
  }
  const isPump = !!creation?.pump || launchPool?.dex === 'pump-fun' || /pump$/.test(mint);

  const w = chooseWindow({ launchT, windowHours, window, now });
  const { launchpad, note: lpNote } = launchpadOf(lp, launchT, new Date(w.to * 1000).getUTCFullYear());
  if (lpNote) notes.push(lpNote);
  const launchInWindow = launchT != null && launchT >= w.from && launchT <= w.to;
  progress('trades', 'Pulling every trade from CoinGecko (anomalous trades included)');
  const { trades, calls, truncated } = await getTradesRange(mint, w.from, w.to);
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
      // CoinGecko's developer address: on pump.fun the creator fee recipient, usually the creator
      developer: ia.developer_address || null,
      mintAuthority: ia.mint_authority ?? null, freezeAuthority: ia.freeze_authority ?? null,
      holders: ia.holders || null, gtScore: ia.gt_score ?? null,
      launchpad,
      pools: poolList,
      launchPool: launchPool ? launchPool.address : null,
    },
    creation, launchT, launchSource, launchInWindow,
    window: { from: w.from, to: w.to, hours: Math.round((w.to - w.from) / 360) / 10, requestedHours: (window && window.hours) || windowHours, mode: w.mode, startsAtLaunch: launchInWindow, trades: trades.length, cgCalls: calls, truncated },
    trades,
    solUsdNow: solUsd,
    notes,
  };
}
