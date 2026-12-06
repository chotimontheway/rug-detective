// Jito bundle explorer (bundles.jito.wtf, no key). Gentle: one request per second at most, and every
// answer is cached on disk under data/cache/jito, so a re-run asks nothing. "Bundle not found" is
// cached only for transactions older than an hour (the explorer can lag a fresh block); a failed
// request throws and is never cached.
import fs from 'node:fs';
import path from 'node:path';
import { dirs } from '../config.mjs';
import { Limiter, sleep } from '../util.mjs';
import { currentContext } from './context.mjs';

const BASE = 'https://bundles.jito.wtf/api/v1/bundles';
// the eight tip accounts a Jito bundle pays its tip to (docs.jito.wtf, low latency transaction send)
export const JITO_TIP_ACCOUNTS = new Set([
  '96gYZGLnJYVFmbjzopPSU6QiEV5fGqZNyN9nmNhvrZU5', 'HFqU5x63VTqvQss8hp11i4wVV8bD44PvwucfZ2bU7gRe',
  'Cw8CFyM9FkoMi7K7Crf6HNQqf4uEMzpKw6QNghXLvLkY', 'ADaUMid9yfUytqMBgopwjb2DTLSokTSzL1zt6iGPaS49',
  'DfXygSm4jCyNCybVYYK6DwvWqjKee8pbDmJGcLWNDXjh', 'ADuUkR4vqLUMWXxW9gh6D6L8pMSawimctcNZ5pGwDcEt',
  'DttWaMuVvTiduZRnguLF7jNxTgiMBZ1hyAumKUiL2KRL', '3AVi9Tg9Uo68tJfuvoKvqKNWKkC5wPdSSdeBnizKZ6jT',
]);
const dir = path.join(dirs.cache, 'jito');
fs.mkdirSync(dir, { recursive: true });
const lim = new Limiter({ rps: 1, concurrency: 1, minRps: 0.2 });
const file = name => path.join(dir, name.replace(/[^A-Za-z0-9]/g, '') + '.json');
const read = name => { try { return JSON.parse(fs.readFileSync(file(name), 'utf8')); } catch { return null; } };
const write = (name, v) => fs.writeFileSync(file(name), JSON.stringify(v));
const usage = () => currentContext()?.usage?.jito || null;

async function get(url) {
  for (let i = 0; i < 4; i++) {
    const res = await lim.run(async () => {
      const u = usage(); if (u) u.calls++;
      try {
        const r = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(20000) });
        if (r.status === 429) return { throttled: true };
        if (r.status >= 500) return { retry: true };
        const text = await r.text();
        let body = null;
        try { body = JSON.parse(text); } catch { body = null; }
        return { status: r.status, body };
      } catch { return { retry: true }; }
    });
    if (res.throttled) { lim.throttled(); await sleep(2000 * (i + 1)); continue; }
    if (res.retry) { await sleep(1000 * (i + 1)); continue; }
    lim.ok();
    return res;
  }
  throw new Error('the Jito bundle explorer did not answer');
}

// The bundle id of a transaction: { id } or { id: null } when the transaction landed in no bundle.
export async function bundleOfTx(sig, t = null, { now = Math.floor(Date.now() / 1000) } = {}) {
  const key = 'tx-' + sig;
  const c = read(key);
  if (c) { const u = usage(); if (u) u.cached++; return c; }
  const r = await get(`${BASE}/transaction/${sig}`);
  let out;
  if (r.status === 200 && Array.isArray(r.body) && r.body[0]?.bundle_id) out = { id: r.body[0].bundle_id };
  else if (r.status === 404 || (r.status === 200 && Array.isArray(r.body) && !r.body.length) || /not found/i.test(r.body?.error || '')) out = { id: null };
  else throw new Error(`the Jito bundle explorer answered ${r.status}`);
  if (out.id || (t != null && now - t > 3600)) write(key, out);
  return out;
}

// A bundle: { id, slot, t, tippers, txs: [signature in bundle order], blockIndex }.
export async function bundleById(id) {
  const key = 'b-' + id;
  const c = read(key);
  if (c) { const u = usage(); if (u) u.cached++; return c; }
  const r = await get(`${BASE}/bundle/${id}`);
  const b = Array.isArray(r.body) ? r.body[0] : r.body;
  if (r.status !== 200 || !b || !Array.isArray(b.txSignatures)) throw new Error(`the Jito bundle explorer answered ${r.status} for a bundle`);
  const out = {
    id: b.bundleId || id, slot: b.slot ?? null, t: b.timestamp ? Math.floor(Date.parse(b.timestamp) / 1000) : null,
    tippers: Array.isArray(b.tippers) ? b.tippers : [], txs: b.txSignatures, blockIndex: b.blockIndex ?? null,
  };
  write(key, out);
  return out;
}
