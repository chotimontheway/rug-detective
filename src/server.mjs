// Web app and JSON API. API keys never leave this process; the browser only sees case data.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { config, ROOT } from './config.mjs';
import { isAddress, getUsage } from './util.mjs';
import { listCases, loadCase } from './engine/investigate.mjs';
import { enqueue, getJob, publicJob, queueState } from './jobs.mjs';
import { rpcMode } from './solana.mjs';
import { startWatcher, watchState } from './watch.mjs';

const PUBLIC = path.join(ROOT, 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json' };
const SECURITY = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'content-security-policy': "default-src 'self'; img-src 'self' data: https://assets.geckoterminal.com https://coin-images.coingecko.com; style-src 'self'; script-src 'self'; connect-src 'self'",
};

const send = (res, code, body, type = 'application/json') => {
  res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store', ...SECURITY });
  res.end(type === 'application/json' ? JSON.stringify(body) : body);
};

// new investigations per IP per hour (cached cases cost nothing and are not limited)
const hits = new Map();
function allow(ip) {
  const now = Date.now(), list = (hits.get(ip) || []).filter(t => now - t < 3600e3);
  if (list.length >= config.perIpPerHour) { hits.set(ip, list); return false; }
  list.push(now); hits.set(ip, list); return true;
}
const clientIp = req => (process.env.TRUST_PROXY === '1' ? String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() : '') || req.socket.remoteAddress || '?';

async function readJson(req) {
  let body = '';
  for await (const chunk of req) { body += chunk; if (body.length > 10_000) throw new Error('body too large'); }
  return body ? JSON.parse(body) : {};
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  try {
    if (p === '/api/status') {
      const u = getUsage();
      return send(res, 200, { rpcMode: rpcMode(), month: u.month, coingeckoCalls: u.cg, coingeckoCap: config.cgMonthlyCap, rpcCalls: u.rpc, heliusCredits: u.credits, queue: queueState(), watch: watchState(), memo: config.anthropicKey ? 'claude' : 'template' });
    }
    if (p === '/api/cases' && req.method === 'GET') return send(res, 200, listCases());
    let m = p.match(/^\/api\/cases\/([1-9A-HJ-NP-Za-km-z]{32,44})$/);
    if (m) { const c = loadCase(m[1]); return c ? send(res, 200, c) : send(res, 404, { error: 'No case for this token yet' }); }
    if (p === '/api/investigate' && req.method === 'POST') {
      const body = await readJson(req);
      const mint = String(body.mint || '').trim();
      if (!isAddress(mint)) return send(res, 400, { error: 'That is not a Solana token address' });
      const hours = Math.max(2, Math.min(72, +body.hours || 24));
      if (loadCase(mint) && !body.refresh) return send(res, 200, { status: 'cached', mint });
      if (!allow(clientIp(req))) return send(res, 429, { error: `Limit of ${config.perIpPerHour} new investigations per hour reached. Saved cases stay available.` });
      const job = enqueue(mint, { windowHours: hours, source: 'manual' });
      return send(res, 202, publicJob(job));
    }
    m = p.match(/^\/api\/jobs\/([0-9a-f-]{36})(\/events)?$/);
    if (m) {
      const job = getJob(m[1]);
      if (!job) return send(res, 404, { error: 'Unknown job' });
      if (!m[2]) return send(res, 200, publicJob(job));
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', ...SECURITY });
      const write = e => res.write(`data: ${JSON.stringify(e)}\n\n`);
      job.log.forEach(write);
      if (job.status === 'done' || job.status === 'error') return res.end();
      const on = e => { write(e); if (e.stage === 'complete' || e.stage === 'error') res.end(); };
      job.ev.on('event', on);
      const ping = setInterval(() => res.write(': ping\n\n'), 15000);
      req.on('close', () => { job.ev.off('event', on); clearInterval(ping); });
      return;
    }
    if (p.startsWith('/api/')) return send(res, 404, { error: 'Not found' });

    // static files; any other path serves the single-page app
    const rel = p === '/' || !path.extname(p) ? 'index.html' : p.slice(1);
    const file = path.normalize(path.join(PUBLIC, rel));
    if (!file.startsWith(PUBLIC) || !fs.existsSync(file)) return send(res, 404, 'Not found', 'text/plain');
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache', ...SECURITY });
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    send(res, 500, { error: 'Server error' });
  }
});

server.listen(config.port, () => {
  console.log(`Rug Detective on http://127.0.0.1:${config.port}  (RPC mode: ${rpcMode()}, memo: ${config.anthropicKey ? 'Claude' : 'template'}${config.watch ? ', watch mode on' : ''})`);
  if (!config.cgKey) console.log('Warning: COINGECKO_API_KEY is not set; only saved cases can be shown.');
  if (config.watch) startWatcher(enqueue);
});
