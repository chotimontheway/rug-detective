// CoinGecko Pro API client: one shared rate limiter, retries, a monthly cap, and a disk cache
// for responses that can no longer change (trade windows that ended more than an hour ago).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config, dirs, WSOL } from './config.mjs';
import { Limiter, sleep, addUsage, getUsage } from './util.mjs';
import { currentContext } from './engine/context.mjs';

const BASE = 'https://pro-api.coingecko.com/api/v3';
const limiter = new Limiter({ rps: config.cgRpm / 60, concurrency: 6, name: 'coingecko' });
export const cgStats = { calls: 0, cached: 0 };
// per-investigation counters (see engine/context.mjs)
const scopeUsage = () => currentContext()?.usage.cg || null;

export class CgError extends Error { constructor(msg, status) { super(msg); this.status = status; } }

export async function cg(p, { cache = false } = {}) {
  if (!config.cgKey) throw new CgError('COINGECKO_API_KEY is not set', 401);
  const file = cache ? path.join(dirs.cg, crypto.createHash('sha1').update(p).digest('hex') + '.json') : null;
  if (file && fs.existsSync(file)) { cgStats.cached++; const u = scopeUsage(); if (u) u.cached++; return JSON.parse(fs.readFileSync(file, 'utf8')); }
  if (getUsage().cg >= config.cgMonthlyCap) throw new CgError('Monthly CoinGecko call cap reached (CG_MONTHLY_CAP)', 429);
  for (let i = 0; i < 6; i++) {
    const res = await limiter.run(async () => {
      cgStats.calls++; addUsage('cg');
      const u = scopeUsage(); if (u) u.calls++;
      try {
        const r = await fetch(BASE + p, { headers: { 'x-cg-pro-api-key': config.cgKey, accept: 'application/json' }, signal: AbortSignal.timeout(30000) });
        const body = await r.json().catch(() => null);
        return { status: r.status, body };
      } catch (e) { return { status: 0, body: null, err: e.message }; }
    });
    if (res.status === 200) { limiter.ok(); if (file) fs.writeFileSync(file, JSON.stringify(res.body)); return res.body; }
    if (res.status === 429) { limiter.throttled(); await sleep(2000 * (i + 1)); continue; }
    if (res.status === 0 || res.status >= 500) { await sleep(1000 * (i + 1)); continue; }
    const msg = res.body?.error || res.body?.errors?.[0]?.title || res.body?.status?.error_message || JSON.stringify(res.body).slice(0, 200);
    throw new CgError(`CoinGecko ${res.status}: ${msg}`, res.status);
  }
  throw new CgError('CoinGecko request failed after retries: ' + p.split('?')[0], 503);
}

const net = 'solana';
export const getToken = mint => cg(`/onchain/networks/${net}/tokens/${mint}`);
export const getTokenInfo = mint => cg(`/onchain/networks/${net}/tokens/${mint}/info`);
export const getTokenPools = mint => cg(`/onchain/networks/${net}/tokens/${mint}/pools?page=1`);
export const getSolPrice = async () => {
  const j = await cg(`/onchain/simple/networks/${net}/token_price/So11111111111111111111111111111111111111112`);
  return +Object.values(j?.data?.attributes?.token_prices || {})[0] || null;
};

// Every trade of a token in [from, to], anomalous ones included (CoinGecko hides them by default,
// and in dumps they are exactly the trades that matter). The window is split into slices that are
// paged in parallel; the cursor of each slice is only valid while every other parameter is unchanged.
// Slices grow geometrically from launch, because trading is densest in the first minutes and
// the pages inside one slice can only be fetched one after another.
export function sliceWindow(from, to) {
  const marks = [0, 120, 300, 600, 1200, 1800, 2700, 3600, 5400, 7200, 10800, 14400, 21600, 32400, 43200, 64800, 86400];
  const edges = [];
  for (const m of marks) if (from + m < to) edges.push(from + m);
  for (let t = from + 86400 * 2; t < to; t += 86400) edges.push(t);
  edges.push(to + 1);
  return edges.slice(0, -1).map((a, i) => [a, edges[i + 1] - 1]);
}

export async function getTradesRange(mint, from, to, { maxCalls = 600, onPage } = {}) {
  const now = Math.floor(Date.now() / 1000);
  let calls = 0, truncated = false;
  const parts = await Promise.all(sliceWindow(from, to).map(async ([a, b]) => {
    if (a > b) return [];
    const out = []; let cursor = null;
    const final = b < now - 3600;
    do {
      if (calls >= maxCalls) { truncated = true; break; }
      calls++;
      const q = `/onchain/networks/${net}/tokens/${mint}/trades/range?from=${a}&to=${b}&per_page=300&include_anomalous=true${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
      const j = await cg(q, { cache: final });
      for (const d of j?.data || []) out.push(d.attributes);
      cursor = j?.meta?.next_cursor || null;
      onPage?.(out.length);
    } while (cursor);
    return out;
  }));
  // de-duplicate (a trade on a slice border can appear twice)
  const seen = new Set(), trades = [];
  for (const t of parts.flat()) {
    const key = t.tx_hash + ':' + t.pool_address + ':' + t.from_token_amount + ':' + t.to_token_amount;
    if (!seen.has(key)) { seen.add(key); trades.push(t); }
  }
  trades.sort((x, y) => x.block_number - y.block_number || (x.block_timestamp < y.block_timestamp ? -1 : 1));
  return { trades, calls, truncated };
}

// Recently created Solana pump.fun / PumpSwap pools that crashed: the watch mode's input.
export async function findCrashedPools({ maxAgeHours = 24, minVolume = 50000, dropPct = 80 } = {}) {
  const q = `/onchain/pools/megafilter?networks=${net}&dexes=pumpswap,pump-fun&pool_created_hour_max=${maxAgeHours}` +
    `&h24_volume_usd_min=${minVolume}&price_change_percentage_min=-100&price_change_percentage_max=-${dropPct}` +
    `&price_change_percentage_duration=24h&sort=h24_trending&include=base_token&page=1`;
  const j = await cg(q);
  return (j?.data || []).map(p => ({
    pool: p.attributes.address,
    name: p.attributes.name,
    created: p.attributes.pool_created_at,
    volume24h: +p.attributes.volume_usd?.h24 || 0,
    change24h: +p.attributes.price_change_percentage?.h24 || 0,
    mint: p.relationships?.base_token?.data?.id?.replace(/^solana_/, ''),
    quote: p.relationships?.quote_token?.data?.id?.replace(/^solana_/, ''),
  })).filter(p => p.mint && p.quote === WSOL); // SOL flows are only measurable on SOL pairs
}
