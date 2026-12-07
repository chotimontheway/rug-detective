// Web app and JSON API. API keys never leave this process; the browser only sees case data.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config, ROOT, dirs } from './config.mjs';
import { isAddress, getUsage } from './util.mjs';
import { listCases, loadCase } from './engine/investigate.mjs';
import { enqueue, getJob, publicJob, queueState, activeJob, restoreJobs } from './jobs.mjs';
import { rpcMode } from './solana.mjs';
import { startWatcher, watchState } from './watch.mjs';
import { listSeals, readSnapshot, readSealTx, retryPending, sealingEnabled, isSignature } from './seal.mjs';
import { agentStatus } from './agent.mjs';
import { listFacts, sortCases, recurringEntry, recurringFor, derivedNotes, investigatedAt, RECURRING_NOTE } from '../public/lib.js';

const PUBLIC = path.join(ROOT, 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.webp': 'image/webp', '.jpg': 'image/jpeg' };
const SECURITY = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'content-security-policy': "default-src 'self'; img-src 'self' data: https://assets.geckoterminal.com https://coin-images.coingecko.com; style-src 'self'; script-src 'self'; connect-src 'self' https://api.mainnet-beta.solana.com https://api.devnet.solana.com",
};

const send = (res, code, body, type = 'application/json') => {
  if (res.headersSent) return res.end();
  res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store', ...SECURITY });
  res.end(type === 'application/json' ? JSON.stringify(body) : body);
};

const safeEqual = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

// Requests that come through the Vercel rewrite arrive under /via/<PROXY_SECRET>/...; only those may
// name the visitor's IP in x-forwarded-for (Vercel overwrites that header, so it cannot be forged
// through Vercel). Anyone who calls this port directly is counted by their own connection address.
function unwrap(pathname) {
  const m = config.proxySecret && pathname.match(/^\/via\/([^/]+)(\/.*)?$/);
  if (m && safeEqual(m[1], config.proxySecret)) return { p: m[2] || '/', proxied: true };
  return { p: pathname, proxied: false };
}
const clientIp = (req, proxied) => (proxied && String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()) || req.socket.remoteAddress || '?';

// A browser on another site must not be able to start investigations with its visitors' IPs:
// POST needs a JSON body (which forces a CORS preflight this server never approves) and, when the
// browser sends an Origin, it must be this site.
function sameSite(req, proxied) {
  const origin = req.headers.origin;
  if (!origin) return true; // curl, scripts and MCP clients send none
  if (config.allowedOrigins.includes(origin)) return true;
  let host;
  try { host = new URL(origin).host; } catch { return false; }
  const own = proxied ? (req.headers['x-forwarded-host'] || req.headers.host) : req.headers.host;
  return host === String(own || '').split(',')[0].trim();
}

// Limits on new investigations. Saved cases cost nothing and are never limited.
const hits = new Map();
const starts = [];
function admit(ip) {
  const now = Date.now();
  while (starts.length && now - starts[0] > 3600e3) starts.shift();
  if (starts.length >= config.perHour) return `The agent takes at most ${config.perHour} new investigations an hour and that many are already in. Saved cases stay open; please try again later.`;
  const list = (hits.get(ip) || []).filter(t => now - t < 3600e3);
  if (list.length >= config.perIpPerHour) { hits.set(ip, list); return `Limit of ${config.perIpPerHour} new investigations per hour reached. Saved cases stay open.`; }
  list.push(now); hits.set(ip, list); starts.push(now);
  return null;
}
setInterval(() => { const now = Date.now(); for (const [ip, list] of hits) if (!list.some(t => now - t < 3600e3)) hits.delete(ip); }, 600e3).unref();

function budgetLeft() {
  const u = getUsage();
  if (u.cg >= config.cgMonthlyCap) return 'This month\'s CoinGecko call budget is used up, so new investigations are paused. Saved cases stay open.';
  if (rpcMode() === 'helius' && u.credits >= config.manualCreditCap) return 'This month\'s Solana RPC credit budget is used up, so new investigations are paused. Saved cases stay open.';
  if (queueState().waiting.length >= config.queueMax) return `${config.queueMax} investigations are already waiting. Please try again in a few minutes.`;
  return null;
}

async function readJson(req) {
  let body = '';
  for await (const chunk of req) { body += chunk; if (body.length > 10_000) throw Object.assign(new Error('Request body too large'), { status: 413 }); }
  try { return body ? JSON.parse(body) : {}; } catch { throw Object.assign(new Error('The request body is not valid JSON'), { status: 400 }); }
}

// /api/seal/:sig reads a transaction from Solana (cached once final); keep one visitor from looping it
const sealReads = new Map();
function sealReadAllowed(ip) {
  const now = Date.now();
  const list = (sealReads.get(ip) || []).filter(t => now - t < 60e3);
  if (list.length >= 30) { sealReads.set(ip, list); return false; }
  list.push(now); sealReads.set(ip, list);
  return true;
}
setInterval(() => { const now = Date.now(); for (const [ip, list] of sealReads) if (!list.some(t => now - t < 60e3)) sealReads.delete(ip); }, 300e3).unref();

let streams = 0;
const MAX_STREAMS = 300;

// What the server derives from the saved case files, next to them and never inside them (a seal hashes
// the case file's bytes, so /api/cases/<mint> stays exactly as on disk): the facts a case card shows
// (public/lib.js listFacts), the notes an agent reads, and each case's wallets for the index of wallets
// that recur across cases. Cached per file by size and modification time.
const derivedCache = new Map();
function derivedOf(mint) {
  if (!isAddress(mint)) return null;
  let st;
  try { st = fs.statSync(path.join(dirs.cases, mint + '.json')); } catch { derivedCache.delete(mint); return null; }
  const key = `${st.size}:${st.mtimeMs}`;
  const hit = derivedCache.get(mint);
  if (hit && hit.key === key) return hit;
  const c = loadCase(mint);
  if (!c) return null;
  let d;
  // when the case was first investigated (its first run), so a card shows the date its case page shows
  const when = investigatedAt(c);
  try { d = { key, facts: listFacts(c), notes: derivedNotes(c), entry: recurringEntry(c), investigatedAt: when }; }
  catch (e) { console.error('derived notes failed for', mint, e && e.message); d = { key, facts: {}, notes: [], entry: recurringEntry(c), investigatedAt: when }; }
  derivedCache.set(mint, d);
  return d;
}
const savedMints = () => { try { return fs.readdirSync(dirs.cases).filter(f => f.endsWith('.json')).map(f => f.slice(0, -5)).filter(isAddress); } catch { return []; } };
// the case list in the home grid's order, each item with the facts its card shows and when the case was
// first investigated (a re-run keeps that date)
function caseList() {
  const list = listCases();
  for (const item of list) {
    const d = derivedOf(item.mint);
    if (d && d.facts && Object.keys(d.facts).length) item.facts = d.facts;
    if (d && Number.isFinite(d.investigatedAt)) item.investigatedAt = d.investigatedAt;
  }
  return sortCases(list);
}
// the derived answer for one case: its notes, and the other saved cases that share its dev wallet or 2 or
// more wallets of one of its proven or likely groups
function derivedAnswer(mint) {
  const d = derivedOf(mint);
  if (!d) return null;
  const entries = savedMints().filter(m => m !== mint).map(m => derivedOf(m)?.entry).filter(Boolean);
  return { mint, sealed: false, about: 'Derived by this server from the saved case files; not part of the sealed evidence.', notes: d.notes, recurring: recurringFor(d.entry, entries), recurringNote: RECURRING_NOTE };
}

async function handle(req, res) {
  let url;
  try { url = new URL(req.url, 'http://x'); } catch { return send(res, 400, { error: 'Bad request' }); }
  const { p, proxied } = unwrap(url.pathname);

  if (p === '/api/status') {
    const u = getUsage();
    return send(res, 200, { rpcMode: rpcMode(), month: u.month, coingeckoCalls: u.cg, coingeckoCap: config.cgMonthlyCap, rpcCalls: u.rpc, heliusCredits: u.credits, queue: queueState(), watch: watchState(), memo: config.anthropicKey ? 'claude' : 'template' });
  }
  if (p === '/api/cases' && req.method === 'GET') return send(res, 200, caseList());
  if (p === '/api/agent' && req.method === 'GET') return send(res, 200, await agentStatus());
  let s = p.match(/^\/api\/cases\/([^/]+)\/derived$/);
  if (s) {
    if (!isAddress(s[1])) return send(res, 400, { error: 'That is not a Solana token address' });
    const d = derivedAnswer(s[1]);
    return d ? send(res, 200, d) : send(res, 404, { error: 'No case for this token yet' });
  }
  s = p.match(/^\/api\/cases\/([^/]+)\/seals$/);
  if (s) {
    if (!isAddress(s[1])) return send(res, 400, { error: 'That is not a Solana token address' });
    return send(res, 200, listSeals(s[1]));
  }
  s = p.match(/^\/api\/seals\/([^/]+)\/([0-9a-f]{64})(?:\.json)?$/);
  if (s) {
    const buf = isAddress(s[1]) ? readSnapshot(s[1], s[2]) : null;
    if (!buf) return send(res, 404, { error: 'No sealed evidence file with this hash' });
    // the exact sealed bytes, never parsed and written again (that would change the hash)
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'public, max-age=31536000, immutable', 'content-disposition': `inline; filename="rug-detective-${s[1]}-${s[2]}.json"`, ...SECURITY });
    return res.end(buf);
  }
  s = p.match(/^\/api\/seal\/([^/]+)$/);
  if (s) {
    if (!isSignature(s[1])) return send(res, 400, { error: 'That is not a Solana transaction signature' });
    if (!sealReadAllowed(clientIp(req, proxied))) return send(res, 429, { error: 'Too many seal checks; please wait a minute' });
    return send(res, 200, await readSealTx(s[1]));
  }
  let m = p.match(/^\/api\/cases\/([^/]+)$/);
  if (m) {
    if (!isAddress(m[1])) return send(res, 400, { error: 'That is not a Solana token address' });
    const c = loadCase(m[1]);
    return c ? send(res, 200, c) : send(res, 404, { error: 'No case for this token yet' });
  }
  if (p === '/api/investigate') {
    if (req.method !== 'POST') return send(res, 405, { error: 'Use POST' });
    if (!/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) return send(res, 415, { error: 'Send the request as JSON' });
    if (!sameSite(req, proxied)) return send(res, 403, { error: 'Investigations can only be started from this site' });
    const body = await readJson(req);
    const mint = String((body && body.mint) || '').trim();
    if (!isAddress(mint)) return send(res, 400, { error: 'That is not a Solana token address' });
    const saved = loadCase(mint);
    const admin = config.adminToken && safeEqual(req.headers['x-admin-token'] || '', config.adminToken);
    // a saved case is only investigated again by the operator, over the same window as before
    if (saved && !(body.refresh && admin)) return send(res, 200, { status: 'cached', mint });
    const active = activeJob(mint);
    if (active) return send(res, 202, publicJob(active));
    if (!admin) {
      const full = budgetLeft();
      if (full) return send(res, 503, { error: full });
      const no = admit(clientIp(req, proxied));
      if (no) return send(res, 429, { error: no });
    }
    const asked = Number(body.hours);
    const hours = Number.isFinite(asked) && asked > 0 ? Math.max(2, Math.min(72, Math.round(asked))) : (saved && saved.window && saved.window.hours) || 24;
    // a refresh without new hours runs the saved window again, so the case stays comparable
    const window = saved && saved.window && !(Number.isFinite(asked) && asked > 0) ? { from: saved.window.from, to: saved.window.to, hours: saved.window.requestedHours || saved.window.hours } : null;
    const job = enqueue(mint, { windowHours: hours, window, source: 'manual' });
    return send(res, 202, publicJob(job));
  }
  m = p.match(/^\/api\/jobs\/([0-9a-f-]{36})(\/events)?$/);
  if (m) {
    const job = getJob(m[1]);
    if (!job) return send(res, 404, { error: 'This job is not known. Jobs are kept for a week after they finish.' });
    if (!m[2]) return send(res, 200, publicJob(job));
    if (streams >= MAX_STREAMS) return send(res, 503, { error: 'Too many open progress streams' });
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no', ...SECURITY });
    const write = e => res.write(`data: ${JSON.stringify(e)}\n\n`);
    job.log.forEach(write);
    if (job.status === 'done' || job.status === 'error') {
      if (job.gone) write({ stage: job.status === 'done' ? 'complete' : 'error', message: job.status === 'done' ? (job.verdict && job.verdict.label) || 'Finished' : job.error || 'The investigation stopped', t: job.finished });
      return res.end();
    }
    streams++;
    const on = e => { write(e); if (e.stage === 'complete' || e.stage === 'error') res.end(); };
    job.ev.on('event', on);
    const ping = setInterval(() => res.write(': ping\n\n'), 15000);
    res.on('close', () => { streams -= 1; job.ev.off('event', on); clearInterval(ping); });
    return;
  }
  if (p.startsWith('/api/')) return send(res, 404, { error: 'Not found' });
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed', 'text/plain');

  // static files; any other path serves the single-page app
  const rel = p === '/' || !path.extname(p) ? 'index.html' : p.slice(1);
  const file = path.normalize(path.join(PUBLIC, rel));
  let st = null;
  try { st = file.startsWith(PUBLIC + path.sep) ? fs.statSync(file) : null; } catch { st = null; }
  if (!st || !st.isFile()) return send(res, 404, 'Not found', 'text/plain');
  res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache', ...SECURITY });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
}

const server = http.createServer((req, res) => {
  handle(req, res).catch(e => {
    if (e && e.status) return send(res, e.status, { error: e.message });
    console.error('request failed:', req.method, req.url && req.url.slice(0, 200), e && e.stack || e);
    send(res, 500, { error: 'Server error' });
  });
});
// a bug in one request must not take the whole server down
process.on('unhandledRejection', e => console.error('unhandled rejection:', e && e.stack || e));

server.listen(config.port, () => {
  console.log(`Rug Detective on http://127.0.0.1:${config.port}  (RPC mode: ${rpcMode()}, memo: ${config.anthropicKey ? 'Claude' : 'template'}${config.watch ? ', watch mode on' : ''}${config.proxySecret ? ', proxy path set' : ''})`);
  if (!config.cgKey) console.log('Warning: COINGECKO_API_KEY is not set; only saved cases can be shown.');
  const back = restoreJobs();
  if (back) console.log(`${back} unfinished investigation(s) put back in line`);
  if (config.watch) startWatcher(enqueue, activeJob);
  if (sealingEnabled()) {
    console.log('Case seals on: every finished case is sealed on Solana by the agent wallet');
    setInterval(() => retryPending().catch(e => console.error('seal retry failed:', e.message)), 600e3).unref();
  }
});
