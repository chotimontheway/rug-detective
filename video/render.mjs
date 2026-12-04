// Makes the demo film: dist/video/rug-detective-demo.mp4 (1920 by 1080, 30 frames a second, 2 min 24 s,
// H.264 with AAC sound).
//
//   node video/render.mjs                   the whole film
//   node video/render.mjs --stills 3,15,40  pictures of those seconds and one sheet of them all, in
//                                           dist/video/stills (for looking before a full run)
//
// How: the film is the real app, run on a local port of its own, filmed frame by frame in a browser
// with no window (Chrome or Edge). video/director.js moves a camera over the app's pages and draws the
// cursor and captions; the title, problem, agent and closing scenes are drawn by video/cards.js.
// Every number on screen comes from the saved cases, the run log of the pup case (data/pup-run.log,
// replayed faster than it ran), the CoinGecko megafilter and a real call to the MCP server.
// The music (video/music.mjs) runs on the same clock (video/timeline.mjs). Needs ffmpeg on the PATH.

import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { FPS, FRAMES, SCENES, MOMENTS } from './timeline.mjs';
import { renderMusic } from './music.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'dist', 'video');
const tmp = path.join(out, 'tmp');
const LOUDNESS = -14; // LUFS
const PUP = 'FyGDTJSS1U6F3kgiAxZZAppF1XyzoByg4gTPMcADpump';
const PLATO = 'DpcJdsauLci4kakFX5E5C7bisptCoMVmpch3weJFpump';
const LIVE = 'rug-detective-weld.vercel.app';
const REPO = 'github.com/chotimontheway/rug-detective';

const args = process.argv.slice(2);
const flag = name => { const i = args.indexOf(name); return i < 0 ? null : (args[i + 1] ?? ''); };
const stills = flag('--stills')?.split(',').map(Number).filter(n => Number.isFinite(n) && n >= 0) ?? null;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ffmpeg = list => { const r = spawnSync('ffmpeg', ['-hide_banner', '-nostats', ...list], { encoding: 'utf8', maxBuffer: 1 << 28 }); if (r.error) throw new Error(`ffmpeg did not start: ${r.error.message}`); return r; };
fs.mkdirSync(tmp, { recursive: true });

// ------------------------------------------------------------------ formatting, as the app does it
const fmtUsd = x => (x >= 1e6 ? `$${(x / 1e6).toFixed(2)}M` : x >= 1e3 ? `$${(x / 1e3).toFixed(x >= 1e5 ? 0 : 1)}k` : `$${x.toFixed(0)}`);
const fmtSol = x => `${x.toLocaleString('en-US', { maximumFractionDigits: Math.abs(x) >= 100 ? 1 : 2 })} SOL`;
const utc = t => new Date(t * 1000).toISOString().slice(11, 19);
const hhmm = t => utc(t).slice(0, 5);
const day = t => { const d = new Date(t * 1000); return `${d.getUTCDate()} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()]} ${d.getUTCFullYear()}`; };

// ------------------------------------------------------------------ the data on screen
const readCase = m => JSON.parse(fs.readFileSync(path.join(root, 'data', 'cases', `${m}.json`), 'utf8'));
const caseOf = m => { try { return readCase(m); } catch { return null; } };
const pup = readCase(PUP), plato = readCase(PLATO);
const g = pup.groups[0];
const burst = pup.market.bursts.reduce((a, b) => (b.sol > a.sol ? b : a));
const take = g.totalTakeSol;
const devIn = g.members.includes(pup.dev.addr);
const fee = pup.events.find(e => /^Dev claimed/.test(e.label));
const feeSol = fee.label.match(/([\d.,]+) SOL/)[1];
const returnedSol = g.returned.reduce((a, r) => a + r.sol, 0);
const sellersInGroup = burst.sellers.filter(s => g.members.includes(s.w)).length;
const supplyPct = (burst.tok / pup.market.supply) * 100;
const dq = pup.dataQuality;
const devText = pup.findings.find(f => f.id === 'dev_funding').text;
const devSol = devText.match(/received ([\d.]+) SOL/)[1];
const devLag = devText.match(/(\d+) s before the token was created/)[1];
const traced = Object.keys(pup.wallets).length;

// the chart's "launch to crash" view, as public/app.js works it out
const X0 = Math.min(pup.market.launchT, ...pup.events.map(e => e.t)) - 180;
const xEnd = pup.market.series.at(-1)[0] + 60;
const keyEnd = Math.max(...pup.market.bursts.map(b => b.end));
const X1 = Math.min(xEnd, keyEnd + Math.max(900, (keyEnd - X0) * 0.25));

// the run log of the pup case, with the frame each line shows up at
const runEvents = [];
for (const line of fs.readFileSync(path.join(root, 'data', 'pup-run.log'), 'utf8').split('\n')) {
  const m = line.match(/^\[\s*(\d+)s\] (\w+)\s+(.*)$/);
  if (!m) continue;
  const e = { sec: +m[1], stage: m[2], message: m[3].trim() };
  const n = e.message.match(/(\d+) of (\d+)/);
  if (n && (e.stage === 'funding' || e.stage === 'sweep')) { e.done = +n[1]; e.total = +n[2]; }
  runEvents.push(e);
  if (e.stage === 'done') break;
}
const runSec = runEvents.at(-1).sec;
{
  const first = [24, 40, 60, 78, 96];
  let prev = null;
  runEvents.forEach((e, i) => {
    let f = i < first.length ? first[i] : Math.round(110 + ((e.sec - 2) / (runSec - 2)) * 170);
    if (prev) f = Math.max(f, prev.frame + (prev.stage === e.stage ? 2 : 8));
    e.frame = f;
    prev = e;
  });
}

async function crashedPools() {
  const file = path.join(tmp, 'pools.json');
  if (fs.existsSync(file) && Date.now() - fs.statSync(file).mtimeMs < 6 * 3600e3) return JSON.parse(fs.readFileSync(file, 'utf8'));
  try {
    const { findCrashedPools } = await import('../src/coingecko.mjs');
    const list = await findCrashedPools();
    fs.writeFileSync(file, JSON.stringify(list));
    return list;
  } catch (e) {
    console.log(`the megafilter could not be read (${e.message}); the watch panel shows watch mode's own finds only`);
    return [];
  }
}

async function mcpTranscript() {
  const client = new Client({ name: 'rug-detective-demo-film', version: '1.0.0' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(root, 'src', 'mcp.mjs')], cwd: root, stderr: 'ignore' }));
  try {
    const tools = (await client.listTools()).tools.map(t => t.name);
    const r = await client.callTool({ name: 'get_case', arguments: { mint: PUP } });
    return { tools, text: r.content.map(c => c.text).join('\n') };
  } finally { await client.close(); }
}

const LV = { proven: ['proven group', '#dc3c3d'], likely: ['likely group', '#f18a59'], signal: ['signal only', '#fbb315'], none: ['no group found', '#efefef'] };
const [pools, mcp] = await Promise.all([crashedPools(), mcpTranscript()]);
let watch = { runs: [] };
try { watch = JSON.parse(fs.readFileSync(path.join(root, 'data', 'watch.json'), 'utf8')); } catch { /* watch mode has not run */ }
const rows = [];
{
  const seen = new Set();
  const queued = watch.runs.flatMap(r => r.queued || []).reverse();
  for (const p of [...queued, ...pools]) {
    if (!p.mint || seen.has(p.mint) || rows.length >= 8) continue;
    seen.add(p.mint);
    const c = caseOf(p.mint);
    rows.push({ name: String(p.name || p.mint).replace(/ \/ SOL$/, ''), change: Number(p.change24h) || 0, verdict: c ? { label: LV[c.verdict.level][0], color: LV[c.verdict.level][1], instant: c.source !== 'watch' } : null });
  }
}
const mcpLines = mcp.text.split('\n');
// the tool's real answer, one row per line as a terminal cut to its width shows it: the head, every
// finding, and the first evidence link of the first three findings
const termOutput = [];
{
  let finding = -1, links = 0;
  for (const l of mcpLines) {
    if (l === 'Limits:') break;
    if (l.startsWith('- [')) { finding++; links = 0; }
    if (l.startsWith('    ')) { if (finding >= 3 || links++ > 0) continue; }
    termOutput.push(l);
  }
  while (termOutput.at(-1) === '') termOutput.pop();
}
const cardsData = {
  title: {
    tag: 'An AI agent that investigates Solana token crashes, with a transaction behind every claim.',
    chips: [['CoinGecko API', 'every trade'], ['Solana RPC', 'who funded whom'], ['MCP', 'for any agent']],
  },
  problem: {
    line1: `${pup.token.name} launched on pump.fun at ${hhmm(pup.market.launchT)} UTC and reached a ${fmtUsd(pup.market.peak.mcap)} market cap in ${Math.round((pup.market.peak.t - pup.market.launchT) / 60)} minutes.`,
    line2a: `At ${utc(burst.start)} UTC it lost`,
    line2b: `${Math.floor(burst.priceFallPct)}% of its value in one second.`,
    series: pup.market.series.filter(p => p[0] <= burst.start + 900).map(p => [p[0], p[1]]),
    peakT: pup.market.peak.t,
    peakMcap: pup.market.peak.mcap,
    dumpT: burst.start,
    dumpLabel: `${fmtUsd(burst.mcapBefore)} to ${fmtUsd(burst.mcapAfter)}`,
    questions: ['Who paid the dev?', 'Who sold together?', 'Where did the money go?'],
  },
  agent: {
    title: 'It also works on its own',
    sub: 'Watch mode opens cases by itself, and the MCP server gives any agent the same tools.',
    watchSub: 'CoinGecko megafilter: pump.fun and PumpSwap pools under 24 h old, down 80% or more',
    termSub: 'Claude Code, Claude Desktop or any MCP client',
    rows,
    term: [
      { type: true, cls: 'p', text: '$ claude mcp add rug-detective -- node src/mcp.mjs' },
      { text: '', gap: 4 },
      { text: `# tools: ${mcp.tools.join(', ')}`, cls: 'c', gap: 12 },
      { type: true, cls: 'p', text: `> get_case {"mint": "${PUP}"}` },
      ...termOutput.map(l => ({ text: l, cls: l.startsWith('Verdict:') ? 'lv' : l.startsWith('    ') ? 'c' : null, gap: 6 })),
    ],
  },
  outro: {
    tag: 'Every claim links to the transaction that proves it.',
    links: [['Live demo', LIVE], ['Code', REPO], ['Built for', 'Long Tail hackathon, AI Agents track']],
    foot: 'Transactions verified on Solana RPC.',
  },
};

// ------------------------------------------------------------------ motion helpers
const clamp01 = x => Math.min(1, Math.max(0, x));
const ease = x => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
const ramp = (f, a, b) => ease(clamp01((f - a) / (b - a)));
const lin = (f, a, b) => clamp01((f - a) / (b - a));
const mix = (a, b, p) => (typeof a === 'number' ? a + (b - a) * p : Object.fromEntries(Object.keys(a).map(k => [k, a[k] + (b[k] - a[k]) * p])));
const keys = (f, list) => {
  if (f <= list[0][0]) return list[0][1];
  for (let i = 1; i < list.length; i++) if (f <= list[i][0]) return mix(list[i - 1][1], list[i][1], ease((f - list[i - 1][0]) / (list[i][0] - list[i - 1][0])));
  return list.at(-1)[1];
};
const during = (f, a, b, fade = 12) => ramp(f, a, a + fade) * (1 - ramp(f, b - fade, b));
const pick = (f, items) => items.find(it => f >= it[0] && f < it[1]) || null;
const capAt = (f, items) => { const it = pick(f, items); return it ? { text: it[2], lead: it[3] || '', o: during(f, it[0], it[1]) } : null; };
const hlAt = (f, items) => { const it = pick(f, items); return it && it[2] ? { ...it[2], o: during(f, it[0], it[1], 10) } : null; };
const clickAt = (f, at) => { const c = at.filter(a => a <= f).at(-1); return c != null && f - c < 16 ? (f - c) / 16 : null; };
const union = (...rs) => {
  rs = rs.filter(Boolean);
  const x = Math.min(...rs.map(r => r.x)), y = Math.min(...rs.map(r => r.y));
  return { x, y, w: Math.max(...rs.map(r => r.x + r.w)) - x, h: Math.max(...rs.map(r => r.y + r.h)) - y };
};
// a camera that frames a box above the caption; a box too tall to fit is shown from its top
const fit = (r, { pad = 36, maxS = 1.12, minS = 1, below = 96 } = {}) => {
  const s = Math.max(minS, Math.min(maxS, (1280 - 2 * pad) / r.w, (720 - 2 * pad - below) / r.h));
  const fits = r.h * s <= 720 - 2 * pad - below + 1;
  return { fx: r.x + r.w / 2, fy: fits ? r.y + r.h / 2 + below / 2 / s : r.y + (360 - pad) / s, s };
};
const REST = { fx: 640, fy: 360, s: 1 };

// ------------------------------------------------------------------ what each app scene shows, frame by frame
const build = {
  home: H => ({
    paste: lf => {
      const zoom = fit(union(H.brand, H.mint, H.go), { pad: 20, maxS: 1.45, below: 0 });
      const inX = H.mint.x + 46, inY = H.mint.y + H.mint.h / 2, goX = H.go.x + H.go.w / 2, goY = H.go.y + H.go.h / 2;
      const n = Math.round(PUP.length * lin(lf, MOMENTS.pasteTyping[0], MOMENTS.pasteTyping[1]));
      return {
        cam: keys(lf, [[0, REST], [34, REST], [76, zoom]]),
        cur: { ...keys(lf, [[14, { x: 860, y: 330 }], [46, { x: inX, y: inY + 3 }], [62, { x: inX, y: inY + 3 }], [92, { x: inX + 30, y: inY + 40 }], [176, { x: inX + 30, y: inY + 40 }], [208, { x: goX, y: goY + 3 }]]), o: ramp(lf, 10, 22), click: clickAt(lf, [46, MOMENTS.pasteClick]) },
        type: lf >= 46 ? PUP.slice(0, n) : null,
        cap: capAt(lf, [[22, 228, `${pup.token.name}, a pump.fun token that launched and crashed on ${day(pup.market.launchT)}.`, 'Paste a token address.']]),
        fade: clamp01(1 - ramp(lf, 0, 10) + ramp(lf, 228, 240)),
      };
    },
  }),
  job: () => ({
    progress: lf => ({
      cam: keys(lf, [[0, { fx: 640, fy: 0, s: 1.08 }], [320, { fx: 640, fy: 0, s: 1.13 }]]),
      cap: capAt(lf, [[18, 306, `${runSec} s on public Solana RPC: every trade, then who funded each wallet.`, 'A real run, sped up.']]),
      fade: clamp01(1 - ramp(lf, 0, 12) + ramp(lf, 306, 320)),
    }),
  }),
  pup: M => {
    const S = {}, end = {};
    const F = id => M.findings[pup.findings.findIndex(f => f.id === id)];
    const v0 = fit(union(M.tokenHead, M.verdict), { pad: 70, maxS: 1.3 });
    const v1 = fit(union(M.head, M.tiles), { pad: 30, maxS: 1.1 });
    S.verdict = lf => ({
      cam: keys(lf, [[0, v0], [150, { ...v0, s: v0.s * 0.97 }], [236, v1]]),
      hl: hlAt(lf, [[34, 148, M.verdict], [178, 308, M.tiles]]),
      cap: capAt(lf, [
        [30, 158, devIn ? `The dev wallet and ${g.members.length - 1} other wallets that traded it share one funder.` : `${g.members.length} wallets that traded it share one funder.`, 'Proven.'],
        [170, 318, `Together they took ${fmtSol(take)}, about ${fmtUsd(take * pup.solUsdNow)}, from trading and creator fees.`],
      ]),
      fade: 1 - ramp(lf, 0, 14),
    });
    end.verdict = S.verdict(319).cam;
    const c1 = fit(union(M.chartToggle, M.chart), { pad: 24, maxS: 1, below: 90 });
    S.chart = lf => ({
      cam: keys(lf, [[0, end.verdict], [64, c1]]),
      hover: lf >= 70 ? { t: keys(lf, [[70, pup.market.launchT + 60], [196, pup.market.peak.t], [240, burst.start]]), x0: X0, x1: X1 } : null,
      cur: { atHover: true, y: M.chart.y + M.chart.h * 0.56, o: ramp(lf, 70, 84) * (1 - ramp(lf, 380, 398)) },
      cap: capAt(lf, [
        [16, 236, `Launched at ${hhmm(pup.market.launchT)} UTC, peak ${fmtUsd(pup.market.peak.mcap)} at ${hhmm(pup.market.peak.t)}.`],
        [242, 400, `${utc(burst.start)} UTC: ${burst.sellers.length} wallets sell in the same second, ${fmtUsd(burst.mcapBefore)} to ${fmtUsd(burst.mcapAfter)}.`],
      ]),
    });
    end.chart = S.chart(399).cam;
    const f1 = fit(union(F('dev_funding'), F('operator_group'), F('launch_control')), { pad: 30 });
    const f2 = fit(union(F('dump_0'), F('hidden_trades')), { pad: 30 });
    const f3 = fit(union(F('creator_fees'), F('money_returned'), F('group_pnl')), { pad: 30 });
    S.findings = lf => ({
      cam: keys(lf, [[0, end.chart], [56, f1], [213, f1], [263, f2], [426, f2], [476, f3]]),
      hl: hlAt(lf, [[50, 126, F('dev_funding')], [128, 208, F('operator_group')], [262, 336, F('dump_0')], [338, 422, F('hidden_trades')], [474, 556, F('creator_fees')], [558, 636, union(F('money_returned'), F('group_pnl'))]]),
      cap: capAt(lf, [
        [44, 128, `The dev got ${devSol} SOL from the group's funder via a relay, ${devLag} s before launch.`],
        [128, 210, g.relayFunded === g.members.length ? `${g.members.length} wallets, all funded by that one source through relay wallets.` : `${g.relayFunded} of ${g.members.length} wallets were funded by that source through relay wallets.`],
        [256, 338, `${burst.sellers.length} wallets dumped ${supplyPct.toFixed(1)}% of the supply in one second; ${sellersInGroup} are in the group.`],
        [338, 424, `${dq.burstAnomalousTrades} of the ${dq.burstTrades} dump trades are flagged anomalous; without them it looks ${(dq.burstSolWith / dq.burstSolWithout).toFixed(1)}x smaller.`],
        [468, 558, `${fee.t - burst.end} s after the dump, the dev claimed ${feeSol} SOL of creator fees.`],
        [558, 640, `${g.returned.length} wallets sent ${fmtSol(returnedSol)} back to the funder's addresses.`],
      ]),
    });
    end.findings = S.findings(639).cam;
    const fl = fit(union(M.flowH2, M.flow), { pad: 30, maxS: 1.1 });
    S.flow = lf => ({
      cam: keys(lf, [[0, end.findings], [60, fl], [320, { ...fl, s: fl.s * 1.03 }]]),
      cap: capAt(lf, [[40, 318, 'SOL each role got from the funder, made from trading, and sent back.', 'Money flow.']]),
    });
    end.flow = S.flow(319).cam;
    const w1 = fit(union(M.walletsH2, M.wallets), { pad: 30, maxS: 1, below: 96 });
    const b = M.dumpBtn;
    S.wallets = lf => ({
      cam: keys(lf, [[0, end.flow], [48, w1]]),
      cur: { ...keys(lf, [[22, { x: b.x + 300, y: b.y + 150 }], [58, { x: b.x + b.w / 2, y: b.y + b.h / 2 + 3 }]]), o: ramp(lf, 18, 30) * (1 - ramp(lf, 200, 220)), click: clickAt(lf, [MOMENTS.walletsClick]) },
      filter: lf >= MOMENTS.walletsClick ? 'dump seller' : null,
      cap: capAt(lf, [[18, 228, `${traced} traced wallets, each with its funding transaction and where its SOL went.`]]),
      fade: ramp(lf, 226, 240),
    });
    return S;
  },
  plato: P => {
    const ng = P.findings[plato.findings.findIndex(f => f.id === 'no_group')];
    const p0 = fit(union(P.head, P.tiles), { pad: 30, maxS: 1.1 });
    const p1 = fit(ng, { pad: 40, maxS: 1.15 });
    return {
      plato: lf => ({
        cam: keys(lf, [[0, { ...p0, s: p0.s * 1.04 }], [150, p0], [206, p1]]),
        hl: hlAt(lf, [[30, 148, P.verdict], [214, 306, ng]]),
        cap: capAt(lf, [
          [22, 162, `${plato.token.name} fell ${plato.market.drawdownPct.toFixed(1)}% from its peak.`, 'Not every crash is a rug.'],
          [168, 306, `No shared funding in ${Object.keys(plato.wallets).length} traced wallets, so the case claims none.`],
        ]),
        fade: clamp01(1 - ramp(lf, 0, 14) + ramp(lf, 306, 320)),
      }),
    };
  },
};
const PAGE = { title: 'cards', problem: 'cards', paste: 'home', progress: 'job', verdict: 'pup', chart: 'pup', findings: 'pup', flow: 'pup', wallets: 'pup', plato: 'plato', agent: 'cards', outro: 'cards' };

// ------------------------------------------------------------------ servers and the browser
const freePort = () => new Promise(r => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
const cardsDir = path.join(root, 'video') + path.sep;
const server = http.createServer((req, res) => {
  const file = path.join(root, path.normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^([/\\])+/, ''));
  if (req.method !== 'GET' || !file.startsWith(cardsDir) || !TYPES[path.extname(file)] || !fs.existsSync(file)) return void res.writeHead(404).end('Not found');
  res.writeHead(200, { 'content-type': TYPES[path.extname(file)], 'cache-control': 'no-store' });
  fs.createReadStream(file).pipe(res);
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const cardsBase = `http://127.0.0.1:${server.address().port}`;

// the app itself, on a port of its own, serving the saved cases (no watch mode, no jobs)
const appPort = await freePort();
const app = spawn(process.execPath, [path.join(root, 'src', 'server.mjs')], { cwd: root, env: { ...process.env, PORT: String(appPort), WATCH: '0' }, stdio: 'ignore' });
const appBase = `http://127.0.0.1:${appPort}`;

const exe = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find(p => fs.existsSync(p));
if (!exe) throw new Error('Neither Chrome nor Edge was found on this computer.');
const profile = path.join(tmp, 'browser');
fs.rmSync(profile, { recursive: true, force: true });
const port = await freePort();
const browser = spawn(exe, ['--headless=new', '--disable-gpu', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--hide-scrollbars', '--window-size=1280,720', '--force-device-scale-factor=1.5', '--force-color-profile=srgb', 'about:blank'], { stdio: 'ignore' });

let ended = false;
async function end() {
  if (ended) return;
  ended = true;
  browser.kill();
  app.kill();
  server.close();
  await sleep(700);
  for (let i = 0; i < 6; i++) { try { fs.rmSync(profile, { recursive: true, force: true }); break; } catch { await sleep(500); } }
}

try {
  for (let i = 0; i < 100; i++) { try { if ((await fetch(`${appBase}/api/status`)).ok) break; } catch { /* starting */ } await sleep(200); }
  let target = null;
  for (let i = 0; i < 80 && !target; i++) { try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === 'page'); } catch { await sleep(250); } }
  if (!target) throw new Error('The browser did not start.');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((ok, no) => ((ws.onopen = ok), (ws.onerror = no)));
  let ids = 0;
  const waiting = new Map();
  const thrown = [];
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id && waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); }
    else if (m.method === 'Runtime.exceptionThrown') thrown.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
  };
  const send = (method, params = {}) => new Promise(r => { const id = ++ids; waiting.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
  const run = async expression => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? JSON.stringify(r.result.exceptionDetails));
    return r.result?.result?.value;
  };
  const shot = async () => Buffer.from((await send('Page.captureScreenshot', { format: 'png', optimizeForSpeed: true })).result.data, 'base64');

  await send('Runtime.enable');
  await send('Page.enable');
  await send('Page.setBypassCSP', { enabled: true });
  await send('Browser.setDownloadBehavior', { behavior: 'deny' });
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1.5, mobile: false });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: fs.readFileSync(path.join(root, 'video', 'director.js'), 'utf8') });

  async function open(url, ready) {
    await send('Page.navigate', { url });
    let ok = false;
    for (let i = 0; i < 300 && !ok; i++) { ok = await run(`location.href === ${JSON.stringify(url)} && document.readyState !== 'loading' && (${ready})`).catch(() => false); if (!ok) await sleep(100); }
    if (!ok) throw new Error(`${url} did not get ready`);
    await run(`Promise.race([document.fonts.ready.then(() => Promise.all([...document.images].map(i => i.complete ? 0 : new Promise(r => { i.onload = i.onerror = r; })))), new Promise(r => setTimeout(r, 8000))]).then(() => true)`);
    await sleep(350);
  }
  const JOB = crypto.randomUUID();
  let page = null, states = null, emitted = 0;
  async function enter(key) {
    if (page === key) return;
    page = key;
    emitted = 0;
    if (key === 'cards') {
      await open(`${cardsBase}/video/cards.html`, 'window.__ready === true');
      await run(`window.__data = ${JSON.stringify(cardsData)}; true`);
      return;
    }
    const url = { home: '/', job: `/job/${JOB}`, pup: `/case/${PUP}`, plato: `/case/${PLATO}` }[key];
    const ready = { home: "!!document.querySelector('.case-card')", job: '!!(window.__es && window.__es.onmessage)', pup: "!!document.querySelector('.finding')", plato: "!!document.querySelector('.finding')" }[key];
    await open(appBase + url, ready);
    states = build[key](await run('window.__measure()'));
  }
  const sceneAt = f => SCENES.findLast(s => s.firstFrame <= f);
  async function frame(f) {
    const sc = sceneAt(f), lf = f - sc.firstFrame;
    await enter(PAGE[sc.id]);
    if (PAGE[sc.id] === 'cards') return run(`window.__scene(${JSON.stringify(sc.id)}, ${lf}, ${sc.frames}); true`);
    if (sc.id === 'progress') {
      const due = runEvents.filter(e => e.frame <= lf).slice(emitted);
      if (due.length) { await run(`window.__emit(${JSON.stringify(due.map(({ frame: _, ...e }) => e))})`); emitted += due.length; }
    }
    return run(`window.__apply(${JSON.stringify(states[sc.id](lf))})`);
  }

  if (stills) {
    const dir = path.join(out, 'stills');
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    const wanted = [...new Set(stills.map(s => Math.min(FRAMES - 1, Math.round(s * FPS))))].sort((a, b) => a - b);
    let n = 0;
    for (const f of wanted) {
      await frame(f);
      await sleep(120);
      fs.writeFileSync(path.join(dir, `s_${String(++n).padStart(3, '0')}.png`), await shot());
      console.log(`  ${(f / FPS).toFixed(2)} s  ${sceneAt(f).id}`);
    }
    const cols = Math.min(4, wanted.length);
    ffmpeg(['-v', 'error', '-y', '-i', path.join(dir, 's_%03d.png'), '-vf', `scale=640:360,tile=${cols}x${Math.ceil(wanted.length / cols)}:padding=6:color=0x222222`, '-frames:v', '1', path.join(dir, 'sheet.png')]);
    console.log(`${wanted.length} pictures and sheet.png in ${dir}`);
  } else {
    const wav = path.join(out, 'music.wav');
    fs.writeFileSync(wav, renderMusic());
    const heard = ffmpeg(['-i', wav, '-af', 'ebur128', '-f', 'null', '-']).stderr.match(/Integrated loudness:\s+I:\s+(-?[\d.]+) LUFS/);
    const gain = heard ? LOUDNESS - Number(heard[1]) : 0;
    const mp4 = path.join(out, 'rug-detective-demo.mp4');
    const packer = spawn('ffmpeg',
      // prettier-ignore
      ['-hide_banner', '-loglevel', 'error', '-y',
        '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'png', '-i', '-',
        '-i', wav,
        '-vf', 'scale=1920:1080:flags=lanczos,scale=in_range=pc:out_range=tv:out_color_matrix=bt709,format=yuv420p',
        '-c:v', 'libx264', '-preset', 'slow', '-crf', '17', '-profile:v', 'high', '-g', String(FPS * 2),
        '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
        '-af', `volume=${gain.toFixed(2)}dB,alimiter=limit=0.84:level=false`,
        '-c:a', 'aac', '-b:a', '256k', '-ar', '48000',
        '-movflags', '+faststart', '-shortest', mp4],
      { stdio: ['pipe', 'inherit', 'inherit'] });
    const packed = new Promise((ok, no) => packer.on('exit', code => (code === 0 ? ok() : no(new Error(`ffmpeg ended with ${code}`)))));
    const t0 = Date.now();
    for (let f = 0; f < FRAMES; f++) {
      await frame(f);
      const png = await shot();
      if (f === 0) { const w = png.readUInt32BE(16), h = png.readUInt32BE(20); if (w !== 1920 || h !== 1080) console.log(`frames are ${w} by ${h}; ffmpeg scales them to 1920 by 1080`); }
      if (!packer.stdin.write(png)) await new Promise(r => packer.stdin.once('drain', r));
      if (f % 300 === 299) console.log(`  ${f + 1} of ${FRAMES} frames, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
    }
    packer.stdin.end();
    await packed;
    console.log(`wrote ${mp4} (${(fs.statSync(mp4).size / 1e6).toFixed(1)} MB), music moved by ${gain.toFixed(1)} dB to ${LOUDNESS} LUFS`);
  }
  if (thrown.length) console.log(`the pages reported: ${[...new Set(thrown)].slice(0, 4).join(' | ')}`);
} finally {
  await end();
}
