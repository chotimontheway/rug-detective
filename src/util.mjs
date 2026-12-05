// Small shared helpers: rate limiting, bounded concurrency, usage counters, statistics.
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.mjs';

export const sleep = ms => new Promise(r => setTimeout(r, ms));
export const iso = t => new Date(t * 1000).toISOString().replace('.000Z', 'Z');
export const isAddress = s => typeof s === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s);

// Error text that is safe to show to visitors: no URLs, no keys, short.
export function safeMessage(e) {
  let m = String((e && e.message) || e || 'Unknown error');
  for (const k of [config.cgKey, config.heliusKey, config.anthropicKey, config.rpcUrl, config.adminToken, config.proxySecret, config.sealSecret, config.sealRpcUrl]) {
    if (k && k.length >= 8) m = m.split(k).join('[hidden]');
  }
  m = m.replace(/https?:\/\/[^\s'"]+/g, '[url]').replace(/((?:api[-_]?)?key|token|secret)=[^\s&'"]+/gi, '$1=[hidden]');
  return m.length > 300 ? m.slice(0, 297) + '...' : m;
}

// Token bucket with a concurrency cap. Rate adapts: halves on a 429, creeps back up on success.
export class Limiter {
  constructor({ rps, concurrency, minRps = 0.3, name = '' }) {
    this.maxRps = rps; this.rps = rps; this.minRps = minRps; this.conc = concurrency; this.name = name;
    this.active = 0; this.queue = []; this.next = 0; this.okStreak = 0;
  }
  async run(fn) {
    await new Promise(res => { this.queue.push(res); this.#pump(); });
    try { return await fn(); } finally { this.active--; this.#pump(); }
  }
  #pump() {
    if (this.timer) return;
    while (this.queue.length && this.active < this.conc) {
      const now = Date.now();
      if (now < this.next) { this.timer = setTimeout(() => { this.timer = null; this.#pump(); }, this.next - now); return; }
      this.next = Math.max(now, this.next) + 1000 / this.rps;
      this.active++;
      this.queue.shift()();
    }
  }
  throttled() { this.rps = Math.max(this.minRps, this.rps / 2); this.okStreak = 0; this.next = Date.now() + 1500; }
  ok() { if (++this.okStreak >= 20 && this.rps < this.maxRps) { this.rps = Math.min(this.maxRps, this.rps * 1.15); this.okStreak = 0; } }
}

// Run fn over items with at most n in flight; keeps input order in the result.
export async function mapLimit(items, n, fn) {
  const out = new Array(items.length); let i = 0;
  async function worker() { while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); } }
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
  return out;
}

// Monthly usage counters (CoinGecko calls, RPC calls, Helius credits), kept in data/usage.json.
const usageFile = path.join(config.dataDir, 'usage.json');
let usage = null;
const month = () => new Date().toISOString().slice(0, 7);
function loadUsage() {
  if (usage && usage.month === month()) return usage;
  try { usage = JSON.parse(fs.readFileSync(usageFile, 'utf8')); } catch { usage = null; }
  if (!usage || usage.month !== month()) usage = { month: month(), cg: 0, rpc: 0, credits: 0 };
  return usage;
}
let saveTimer = null;
export function addUsage(key, n = 1) {
  loadUsage()[key] += n;
  if (!saveTimer) saveTimer = setTimeout(() => { saveTimer = null; fs.writeFileSync(usageFile, JSON.stringify(usage)); }, 2000);
}
export const getUsage = () => ({ ...loadUsage() });

// Wilson score interval for k successes out of n (95%).
export function wilson(k, n, z = 1.96) {
  if (!n) return [0, 0];
  const p = k / n, d = 1 + z * z / n;
  const c = (p + z * z / (2 * n)) / d, h = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d;
  return [Math.max(0, c - h), Math.min(1, c + h)];
}

// Deterministic random numbers from a string seed, so a case can be reproduced exactly.
export function seededRandom(seed) {
  let h = 1779033703 ^ seed.length;
  for (let i = 0; i < seed.length; i++) { h = Math.imul(h ^ seed.charCodeAt(i), 3432918353); h = (h << 13) | (h >>> 19); }
  return () => { h = Math.imul(h ^ (h >>> 16), 2246822507); h = Math.imul(h ^ (h >>> 13), 3266489909); h ^= h >>> 16; return (h >>> 0) / 4294967296; };
}
export function sample(arr, n, rnd) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a.slice(0, n);
}

export const round = (x, d = 2) => (x == null || !isFinite(x) ? x : Math.round(x * 10 ** d) / 10 ** d);
export const sum = (arr, f = x => x) => arr.reduce((a, x) => a + (f(x) || 0), 0);
export function median(arr) { if (!arr.length) return null; const s = arr.slice().sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; }
