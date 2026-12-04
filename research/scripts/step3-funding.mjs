// Step 3: multi-hop SOL funding trail for target wallets; stop at hubs (exchanges, services, busy bots).
import fs from 'fs';
import { rpc, getTx, decode, sleep, rpcCalls } from './lib.mjs';
const [, , targetsFile, outFile] = process.argv;
const targets = JSON.parse(fs.readFileSync(targetsFile, 'utf8')); // [{w, t}] t = unix time of first buy
const MAX_DEPTH = +process.env.DEPTH || 3;
const hubCache = {}, edges = [], visited = new Map();

async function sigsBefore(addr, T, wantRecent = 30) {
  // page back until we pass T, keep the most recent sigs before T plus the oldest ones overall
  let before, pages = 0, kept = [], oldest = null, exhausted = false;
  while (pages < 12) {
    const page = await rpc('getSignaturesForAddress', [addr, { limit: 1000, before }]); pages++;
    if (!page || !page.length) { exhausted = true; break; }
    for (const s of page) if (s.blockTime <= T && !s.err) kept.push(s);
    oldest = page.at(-1);
    before = oldest.signature;
    if (page.length < 1000) { exhausted = true; break; }
    if (kept.length >= wantRecent) break;
  }
  const recent = kept.slice(0, wantRecent);
  let first = [];
  if (exhausted && kept.length > wantRecent) first = kept.slice(-4);
  return { sigs: [...recent, ...first], exhausted, pages, total: pages * 1000 };
}

async function isHub(addr) {
  if (addr in hubCache) return hubCache[addr];
  const page = await rpc('getSignaturesForAddress', [addr, { limit: 1000 }]);
  let hub = false, span = null;
  if (page && page.length === 1000) { span = page[0].blockTime - page.at(-1).blockTime; hub = span < 6 * 3600; }
  hubCache[addr] = { hub, span, n: page?.length ?? 0 };
  return hubCache[addr];
}

async function inflows(w, T) {
  const { sigs, exhausted } = await sigsBefore(w, T);
  const res = [];
  for (const s of sigs) {
    const d = decode(await getTx(s.signature), '');
    if (!d || d.err) continue;
    const gain = d.solDelta[w] || 0;
    if (gain < 0.005 || d.signers.includes(w)) continue;
    const t = await getTx(s.signature);
    const touchedTokens = (t.meta.postTokenBalances || []).some(b => b.owner === w) || (t.meta.preTokenBalances || []).some(b => b.owner === w);
    if (touchedTokens) continue; // a swap or token transfer, not a funding
    const senders = Object.entries(d.solDelta).filter(([k, v]) => v < -0.004 && k !== w).sort((a, b) => a[1] - b[1]);
    if (!senders.length) continue;
    res.push({ from: senders[0][0], to: w, sol: +gain.toFixed(4), time: d.time, sig: d.sig, signer: d.signers[0] });
  }
  return { res, exhausted };
}

async function trace(w, T, depth, root) {
  const key = w + ':' + depth;
  if (visited.has(w) && visited.get(w) <= depth) return;
  visited.set(w, depth);
  const { res } = await inflows(w, T);
  for (const e of res) {
    const h = await isHub(e.from);
    edges.push({ ...e, depth, root, fromHub: h.hub, fromSpan: h.span });
    if (!h.hub && depth < MAX_DEPTH) await trace(e.from, e.time, depth + 1, root);
  }
}

let i = 0;
async function worker() {
  while (i < targets.length) {
    const { w, t } = targets[i++];
    try { await trace(w, t, 1, w); } catch (e) { console.error('fail', w, e.message); }
    console.error('done', i, '/', targets.length, 'edges', edges.length, 'rpc', rpcCalls);
  }
}
await Promise.all(Array.from({ length: 5 }, worker));
fs.writeFileSync(outFile, JSON.stringify({ edges, hubCache }));
console.log('edges', edges.length, 'hubs', Object.values(hubCache).filter(h => h.hub).length, 'rpc', rpcCalls);
