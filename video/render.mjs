// Makes the demo film: dist/video/rug-detective-demo.mp4 (1920 by 1080, 30 frames a second, 2 min 48 s,
// H.264 with AAC sound at -14 LUFS).
//
//   node video/render.mjs [data=<folder>]                   the whole film
//   node video/render.mjs stills=3,15,40 [data=<folder>]    pictures of those seconds and one sheet of
//                                                           them all, in dist/video/stills
// (each option may also be written as a flag with two leading hyphens and its value after a space)
//
// data names a folder with cases/, seals/ and watch.json (default: data). The film's own copy of the
// app serves that folder (CASES_DIR, SEALS_DIR, WATCH_STATE_FILE), so with a copy of the live server's
// files every page shows what the live site shows.
//
// How: the film is the real app, run on a local port of its own with watch mode off, filmed frame by
// frame in a browser with no window (Chrome or Edge). video/director.js moves a camera over the app's
// pages and draws the cursor and captions; the title, problem, MCP and closing scenes are drawn by
// video/cards.js. Every number on screen comes from the case files, the seal files, the watch log, the
// saved run log of the pup case (data/pup-run.log, replayed faster than it ran), a read of the live
// site's /api/agent and /api/status (the agent wallet, watch mode and the month's credits, which the
// local copy cannot know), and real calls to the MCP server; the fixed texts (the site's line, its
// address, its footer, the hackathon, the MCP setup line) are read from public/index.html, public/lib.js
// and README.md. "Verify this page" is really clicked; its seal transaction is read from public Solana
// mainnet once before filming and kept in the seal folder's cache, as the server keeps it. The music
// (video/music.mjs) runs on the same clock (video/timeline.mjs). Needs ffmpeg on the PATH.

import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { FPS, FRAMES, SCENES, MOMENTS, DURATION, cueFrame } from './timeline.mjs';
import { renderMusic } from './music.mjs';
import * as L from '../public/lib.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'dist', 'video');
const tmp = path.join(out, 'tmp');
const LOUDNESS = -14; // LUFS, integrated
const PEAK_LIMIT = 0.79; // the limiter's first ceiling in sample values (-2 dBFS); lowered if the AAC goes over TRUE_PEAK
const TRUE_PEAK = -1; // dBTP, the most the AAC in the film may reach
const PUP = 'FyGDTJSS1U6F3kgiAxZZAppF1XyzoByg4gTPMcADpump';
const PLATO = 'DpcJdsauLci4kakFX5E5C7bisptCoMVmpch3weJFpump';
const TWIN = 'G5qsRcW6wXui5gj1SRYZ7JsTTzfb4pjCEVuFbsnDpump';

const args = process.argv.slice(2);
// an option as name=value, or as a flag (one or two leading hyphens) followed by its value
const flag = name => {
  const i = args.findIndex(a => a.replace(/^-+/, '').split('=')[0] === name);
  if (i < 0) return null;
  return args[i].includes('=') ? args[i].slice(args[i].indexOf('=') + 1) : (args[i + 1] ?? '');
};
const stills = flag('stills')?.split(',').map(Number).filter(n => Number.isFinite(n) && n >= 0) ?? null;
const dataDir = path.resolve(root, flag('data') || 'data');
const casesDir = path.join(dataDir, 'cases'), sealsDir = path.join(dataDir, 'seals'), watchFile = path.join(dataDir, 'watch.json');
const appEnv = { CASES_DIR: casesDir, SEALS_DIR: sealsDir, WATCH_STATE_FILE: watchFile };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ffmpeg = list => { const r = spawnSync('ffmpeg', ['-hide_banner', '-nostats', ...list], { encoding: 'utf8', maxBuffer: 1 << 28 }); if (r.error) throw new Error(`ffmpeg did not start: ${r.error.message}`); return r; };
fs.mkdirSync(tmp, { recursive: true });
const t0 = Date.now();

// The fixed texts, read from the site's own files and the README, so the film says what they say
const need = (m, what) => { if (!m) throw new Error(`the film could not find ${what}`); return m; };
const unhtml = s => s.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ');
const indexHtml = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
// "Rug Detective: an AI agent that investigates Solana token crashes"
const siteLine = unhtml(need(indexHtml.match(/<title>([^<]+)<\/title>/), 'the title of public/index.html')[1]).replace(/^Rug Detective:\s*/, '');
const LIVE = new URL(need(indexHtml.match(/<meta property="og:url" content="([^"]+)"/), 'the og:url of public/index.html')[1]).host;
const REPO = L.REPO.replace(/^https?:\/\//, '');
// "Every on-chain claim links to its Solana transaction."
const claimLine = need(unhtml(need(indexHtml.match(/<meta name="twitter:description" content="([^"]+)"/), 'the twitter:description of public/index.html')[1]).match(/^[^.]+\./), 'a sentence in the twitter:description')[0];
// the site's footer line, word for word, with its links in bold
const footHtml = need(indexHtml.match(/<p class="foot-attrib">([\s\S]*?)<\/p>/), 'the footer line of public/index.html')[1];
const footParts = [];
{
  let last = 0;
  for (const m of footHtml.matchAll(/<a [^>]*>([^<]*)<\/a>/g)) {
    if (m.index > last) footParts.push([unhtml(footHtml.slice(last, m.index))]);
    footParts.push([unhtml(m[1]), true]);
    last = m.index + m[0].length;
  }
  if (last < footHtml.length) footParts.push([unhtml(footHtml.slice(last))]);
}
const mcpAdd = need(readme.match(/^claude mcp add .+$/m), 'the claude mcp add line in README.md')[0].trim();
const builtFor = need(readme.match(/^Built for the (.+?)\.\s*$/m), 'the "Built for the" line in README.md')[1];
const verifyClone = /`verify_case` needs the local seal list, so on a clone use `scripts\/verify\.mjs` with the site URL instead/.test(readme);
if (!verifyClone) console.log('note: README.md no longer says how verify_case works on a clone; the MCP card leaves that line out');

// The data on screen
const readCase = m => JSON.parse(fs.readFileSync(path.join(casesDir, `${m}.json`), 'utf8'));
const allCases = fs.readdirSync(casesDir).filter(f => f.endsWith('.json')).map(f => { try { return JSON.parse(fs.readFileSync(path.join(casesDir, f), 'utf8')); } catch { return null; } }).filter(Boolean);
const pup = readCase(PUP), plato = readCase(PLATO), twin = readCase(TWIN);
const G = L.operatorGroup(pup);
const pre = L.prePeakExit(pup);
const finding = (c, id) => c.findings.find(f => f.id === id) || null;
const nums = (c, id) => (finding(c, id) || {}).numbers || {};
const burstOf = c => (c.market.bursts || []).reduce((a, b) => (!a || b.sol > a.sol ? b : a), null);
const burst = burstOf(pup);
const dump = nums(pup, 'dump_0');
const devPaid = nums(pup, 'dev_funding');
const cosign = nums(pup, 'link_cosign');
const hidden = nums(pup, 'hidden_trades');
const minuteOf = t => Math.floor(t / 60) * 60;
// the one-minute fall that holds the burst of selling (the chart's tooltip shows it at that minute)
const cliff = pup.findings.filter(f => /^cliff_/.test(f.id)).map(f => f.numbers).find(n => n && n.t === minuteOf(burst.start)) || null;
const inSeconds = n => (n === 1 ? 'in one second' : `within ${n} seconds`);
const sameSecond = n => (n === 1 ? 'in the same second' : `within ${n} seconds`);
const sol2 = x => x.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const launchT = pup.market.launchT, peak = pup.market.peak;
const view = L.chartViews(pup)[0];
const PG = L.operatorGroup(plato);
const twinBurst = burstOf(twin);
// the agent page's own note on its control pick (public/app.js)
const appJs = fs.readFileSync(path.join(root, 'public', 'app.js'), 'utf8');
const controlLine = need((need(appJs.match(/const AGENT_NOTE = '([^']+)'/), 'the agent note in public/app.js')[1]).match(/Once a day it also opens one random eligible crash as a control/), 'the control pick in the agent note')[0];
// the tie's own words: what the stamp says and what it does not
const tieMeaning = (L.tieNote(plato) || '').match(/the stamp says who controls them, not who caused the fall/);

// The claims the captions put in words of their own, checked against the data, so a later case file
// that no longer bears one out stops the render instead of reaching the screen
const claim = (ok, what) => { if (!ok) throw new Error(`a caption of the film no longer holds: ${what}`); };
// "Before launch, the group's funder paid the dev ..."
const devSource = ((finding(pup, 'dev_funding') || {}).evidence || []).find(e => e.label === 'funding source');
claim(devPaid.secondsBeforeLaunch > 0 && G && G.devIn && devSource && devSource.addr === G.head, "the group's funder paid the dev before launch");
// "N of the M had sold out before the peak": the count is over the whole verdict group, the dev included
claim(pre && pre.id === G.id && pre.members === G.members.length, 'the exits before the peak are counted over the verdict group');
// the tie scene: a tie stamp, its group with no crash seller, and the stamp's own words
claim(L.stampInfo(plato).variant === 'tie' && tieMeaning && PG && PG.crashSellers === 0, `${plato.token.symbol} is a tie whose wallets did not sell in the crash`);
// "No link found among its N sellers.", as the case's own label says it
const twinNoLink = (twin.verdict.label || '').match(/no link found among its (\d+) sellers/);
claim(twinNoLink && +twinNoLink[1] === twinBurst.sellers.length, `${twin.token.symbol} found no link among its burst sellers`);
// "... opens a crash itself": cases the watch opened on its own
claim(allCases.some(c => c.source === 'watch'), 'the agent opened cases on its own');
// the chart's second line: the fall of the one minute that holds the burst
claim(cliff && Number.isFinite(cliff.fallPct), 'the minute of the burst has a measured fall');

// the sealed cases in the seal folder, and the wallet that signed them
const sealIndex = m => { try { return JSON.parse(fs.readFileSync(path.join(sealsDir, m, 'index.json'), 'utf8')); } catch { return null; } };
const sealedMints = fs.existsSync(sealsDir) ? fs.readdirSync(sealsDir).filter(m => (sealIndex(m)?.seals || []).some(s => s.status === 'confirmed' && (s.cluster || 'mainnet-beta') === 'mainnet-beta')) : [];
const sealSigner = sealedMints.map(m => sealIndex(m).seals.filter(s => s.status === 'confirmed').at(-1).signer).find(Boolean) || null;
// "Each seal holds the verdict level and evidence hash."
claim(sealedMints.length && sealedMints.every(m => { const x = sealIndex(m).seals.filter(s => s.status === 'confirmed').at(-1); return x.level && /^[0-9a-f]{64}$/.test(x.sha256); }), 'each seal records a verdict level and an evidence hash');

// The one clock every page reads: when the film's data was copied (the watch log's file time), and
// never before the newest event in it, so each page shows what the live site showed at that moment
const filmClock = (() => {
  let t = 0;
  try { t = fs.statSync(watchFile).mtimeMs; } catch { /* no watch log */ }
  try { for (const r of JSON.parse(fs.readFileSync(watchFile, 'utf8')).runs || []) t = Math.max(t, Date.parse(r.t) || 0); } catch { /* no runs */ }
  for (const m of sealedMints) for (const x of sealIndex(m).seals) if (Number.isFinite(x.blockTime)) t = Math.max(t, x.blockTime * 1000);
  return Math.round(t || Date.now());
})();
console.log(`the pages read the clock as ${new Date(filmClock).toISOString()}`);

// the run log of the pup case, with the frame each line shows up at. It was made by an earlier engine,
// and its last line ("done") carries that engine's verdict label, so the replay stops before it.
const runLog = fs.readFileSync(path.join(root, 'data', 'pup-run.log'), 'utf8');
const runEvents = [];
for (const line of runLog.split('\n')) {
  const m = line.match(/^\[\s*(\d+)s\] (\w+)\s+(.*)$/);
  if (!m) continue;
  const e = { sec: +m[1], stage: m[2], message: m[3].trim() };
  if (e.stage === 'done') break;
  const n = e.message.match(/(\d+) of (\d+)/);
  if (n && (e.stage === 'funding' || e.stage === 'sweep')) { e.done = +n[1]; e.total = +n[2]; }
  runEvents.push(e);
}
const runUsage = JSON.parse((runLog.match(/^Usage: (\{.*\})$/m) || [null, '{}'])[1]);
const runSec = runUsage.seconds ?? runEvents.at(-1).sec;
{
  // the first steps one by one, then the rest at film speed, all inside the scene's two bars
  const first = [12, 22, 32, 42, 52];
  const lastSec = runEvents.at(-1).sec;
  let prev = null;
  runEvents.forEach((e, i) => {
    let f = i < first.length ? first[i] : Math.round(60 + ((e.sec - 2) / (lastSec - 2)) * 70);
    if (prev) f = Math.max(f, prev.frame + (prev.stage === e.stage ? 1 : 4));
    e.frame = f;
    prev = e;
  });
  if (runEvents.at(-1).frame > 150) throw new Error(`the replayed run log ends at frame ${runEvents.at(-1).frame} of its scene, past 150`);
}

// What the live site reports that a local copy cannot know: its agent wallet (the key stays on the
// live server), that watch mode is on and how often it runs, and the month's credits. Read once per
// render; without an answer the wallet comes from the seal files and the interval from the watch log.
async function liveFacts() {
  const get = async p => { const r = await fetch(`https://${LIVE}${p}`, { signal: AbortSignal.timeout(20000) }); if (!r.ok) throw new Error(`${p} answered ${r.status}`); return r.json(); };
  let agent = null, status = null;
  try { [agent, status] = await Promise.all([get('/api/agent'), get('/api/status')]); } catch (e) { console.log(`the live site could not be read (${e.message}); the agent wallet comes from the seal files`); }
  const runs = (() => { try { return JSON.parse(fs.readFileSync(watchFile, 'utf8')).runs || []; } catch { return []; } })();
  const gaps = runs.slice(-6).map(r => Date.parse(r.t)).map((t, i, a) => (i ? (t - a[i - 1]) / 60e3 : null)).filter(Number.isFinite);
  const logged = gaps.length ? Math.round(gaps.sort((a, b) => a - b)[Math.floor(gaps.length / 2)]) : null;
  const w = (agent && agent.watch) || (status && status.watch) || null;
  const wallet = agent && agent.wallet && agent.wallet.address ? agent.wallet : null;
  if (wallet && sealSigner && wallet.address !== sealSigner) console.log(`note: the live agent wallet ${wallet.address} is not the signer of the film's seals ${sealSigner}`);
  if (wallet && Number.isFinite(wallet.sealedCases) && wallet.sealedCases !== sealedMints.length) console.log(`note: the live site lists ${wallet.sealedCases} sealed cases, the film data ${sealedMints.length}; the film shows ${sealedMints.length}`);
  return {
    watch: { enabled: w ? !!w.enabled : runs.length > 0, intervalMin: w && Number.isFinite(w.intervalMin) ? w.intervalMin : logged },
    wallet: { address: wallet ? wallet.address : sealSigner, balanceSol: wallet && Number.isFinite(wallet.balanceSol) ? wallet.balanceSol : null, cluster: (wallet && wallet.cluster) || 'mainnet-beta', sealedCases: sealedMints.length },
    credits: agent && agent.credits ? { heliusUsed: agent.credits.heliusUsed, cgUsed: agent.credits.cgUsed } : null,
    read: !!agent,
  };
}

// The pup seal transaction, read from public Solana mainnet (no key) and kept in the seal folder's
// cache in the form the server keeps it (src/seal.mjs sealFacts), so the server answers the Verify click
// from the cache and the film's copy makes no counted RPC call.
async function warmSealCache(mint) {
  const idx = sealIndex(mint);
  const seal = idx && idx.seals.filter(s => s.status === 'confirmed' && s.sig).at(-1);
  if (!seal) throw new Error(`${mint} has no confirmed seal in ${sealsDir}`);
  const file = path.join(sealsDir, 'tx', seal.cluster || 'mainnet-beta', `${seal.sig}.json`);
  if (fs.existsSync(file)) return;
  Object.assign(process.env, appEnv);
  const { sealFacts } = await import('../src/seal.mjs');
  const r = await fetch('https://api.mainnet-beta.solana.com', { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(30000),
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getTransaction', params: [seal.sig, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1, commitment: 'finalized' }] }) });
  const j = await r.json();
  if (!j.result) throw new Error(`the seal transaction of ${mint} could not be read: ${JSON.stringify(j.error || j).slice(0, 200)}`);
  const facts = sealFacts(j.result);
  if (facts.signer !== seal.signer || !String(facts.memo).includes(seal.sha256)) throw new Error(`the seal transaction of ${mint} does not match its seal file`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(facts));
  console.log(`read the seal transaction of ${mint} from Solana mainnet (slot ${facts.slot})`);
}

async function mcpTranscript() {
  const client = new Client({ name: 'rug-detective-demo-film', version: '3.0.0' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(root, 'src', 'mcp.mjs')], cwd: root, stderr: 'ignore', env: { ...process.env, ...appEnv } }));
  try {
    const tools = (await client.listTools()).tools.map(t => t.name);
    const text = r => r.content.map(c => c.text).join('\n');
    const getCase = await client.callTool({ name: 'get_case', arguments: { mint: PUP } });
    const verify = await client.callTool({ name: 'verify_case', arguments: { mint: PUP } });
    if (getCase.isError || verify.isError) throw new Error(`the MCP server answered with an error: ${text(getCase.isError ? getCase : verify).slice(0, 200)}`);
    return { tools, getCase: text(getCase), verify: JSON.parse(text(verify)) };
  } finally { await client.close(); }
}

await warmSealCache(PUP);
const [live, mcp] = await Promise.all([liveFacts(), mcpTranscript()]);
if (!mcp.verify.ok) throw new Error(`verify_case did not pass: ${mcp.verify.summary}`);
const every = (iv => (!Number.isFinite(iv) ? null : iv % 60 === 0 ? (iv === 60 ? 'hour' : `${iv / 60} hours`) : `${iv} minutes`))(live.watch.intervalMin);
if (!every) throw new Error('the watch interval is not known');

// the real answers of the MCP calls, cut to what a terminal can show in a few seconds
const mcpLines = [];
{
  const lines = mcp.getCase.split('\n');
  // the findings in the answer, and how many of them list a Solana transaction (the indented lines
  // under a finding are its evidence: a transaction link or an address)
  const blocks = [];
  let inBlock = false;
  for (const l of lines) {
    if (l.startsWith('- [')) { blocks.push([]); inBlock = true; } else if (inBlock && /^\s+\S/.test(l)) blocks.at(-1).push(l); else inBlock = false;
  }
  const nFindings = blocks.length, withTx = blocks.filter(b => b.some(l => l.includes('https://solscan.io/tx/'))).length;
  const v = mcp.verify;
  const allTrue = Object.values(v.checks).every(Boolean);
  mcpLines.push(
    { cls: 'c', text: `# add it to Claude Code, as the README says: ${mcpAdd}`, gap: 6 },
    { cls: 'c', text: `# ${mcp.tools.length} tools: ${mcp.tools.join(', ')}`, gap: 10 },
    { type: true, cls: 'p', text: `> get_case {"mint": "${PUP}"}` },
    ...lines.slice(0, 3).map(l => ({ text: l, cls: l.startsWith('Verdict:') ? 'lv' : null, gap: 5 })),
    { cls: 'c', text: `# answer abridged: then its ${nFindings} findings, ${withTx === nFindings ? 'each' : withTx} with Solana transaction links`, gap: 12 },
    { type: true, cls: 'p', text: `> verify_case {"mint": "${PUP}"}` },
    { text: `"ok": ${v.ok},`, cls: v.ok ? 'ok' : 'lv', mark: v.ok, gap: 5 },
    { text: `"summary": ${JSON.stringify(v.summary)},`, gap: 5 },
    { text: `"checks": ${JSON.stringify(v.checks).replace(/,/g, ', ').replace(/:/g, ': ')},`, cls: allTrue ? 'ok' : 'lv', gap: 5 },
    { text: `"note": ${JSON.stringify(v.note)}`, mark: true, gap: 5 },
    { cls: 'c', text: `# answer abridged: 4 of its ${Object.keys(v).length} fields`, gap: 5 },
    ...(verifyClone ? [{ cls: 'c', text: '# verify_case needs the local seal list; on a clone, use scripts/verify.mjs with the site URL' }] : []),
  );
}

const stampText = c => L.stampInfo(c).text;
const day = L.utcDayYear(launchT);
const cardsData = {
  title: { tag: siteLine[0].toUpperCase() + siteLine.slice(1) },
  problem: {
    cue: cueFrame('problem'),
    line1: `${pup.token.name} launched on ${pup.token.isPump ? 'pump.fun' : 'Solana'} at ${L.utcHM(launchT)} UTC and reached a ${L.fmtUsd(peak.mcap)} market cap in ${Math.round((peak.t - launchT) / 60)} minutes.`,
    line2a: `At ${L.utcHMS(burst.start)} UTC,`,
    line2b: `${dump.sellers} wallets sold ${sameSecond(dump.seconds)}.`,
    series: pup.market.series.filter(p => p[0] <= burst.start + 900).map(p => [p[0], p[1]]),
    peakT: peak.t,
    peakMcap: peak.mcap,
    peakLabel: `${L.fmtUsd(peak.mcap)} peak`,
    dumpT: burst.start,
    dumpLabel: `${L.fmtUsd(dump.mcapBefore)} to ${L.fmtUsd(dump.mcapAfter)}`,
    questions: ['Who paid the dev?', 'Who sold together?', 'Where did the SOL go?'],
  },
  mcp: {
    title: 'Any MCP client can drive it',
    sub: 'Claude Code, Claude Desktop or another agent can call the same tools. These are real calls through the MCP SDK, made while this film was rendered.',
    barTitle: 'rug-detective', barSub: 'MCP server, src/mcp.mjs over stdio',
    start: 30, typeSpeed: 3,
    lines: mcpLines,
  },
  outro: {
    tag: claimLine,
    links: [['Live site', LIVE], ['Code', REPO], ['Built for', builtFor, true]],
    foot: footParts,
  },
};

// Motion helpers
const clamp01 = x => Math.min(1, Math.max(0, x));
const ease = x => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
const ramp = (f, a, b) => ease(clamp01((f - a) / (b - a)));
const mix = (a, b, p) => (typeof a === 'number' ? a + (b - a) * p : Object.fromEntries(Object.keys(a).map(k => [k, a[k] + (b[k] - a[k]) * p])));
// keyframes eased one to the next; two keys one frame apart make a cut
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
const pressAt = (f, box, at) => (box ? { ...box, o: during(f, at, at + 12, 3) } : null);
// fades: in at a scene's start, out at its end, a dip to black where the film moves to another page (a
// length of 0 is a hard cut, as between the scenes on the same case page)
const fades = (lf, n, inF = 8, outF = 8) => clamp01((inF ? 1 - ramp(lf, 0, inF) : 0) + (outF ? ramp(lf, n - outF, n) : 0));
const union = (...rs) => {
  rs = rs.flat().filter(Boolean);
  if (!rs.length) return null;
  const x = Math.min(...rs.map(r => r.x)), y = Math.min(...rs.map(r => r.y));
  return { x, y, w: Math.max(...rs.map(r => r.x + r.w)) - x, h: Math.max(...rs.map(r => r.y + r.h)) - y };
};
// The camera. The frame is 1280 by 720 CSS pixels; its lowest BAND pixels hold the caption on a dark
// band, so a framed block ends above them and page text never sits under a caption.
const BAND = 150;
const USABLE = 720 - BAND;
// a camera at scale s with page y `top` at the top edge of the frame
const frameTop = (fx, top, s) => ({ fx, fy: top + 360 / s, s });
// a camera at scale s with page y `bottom` just above the band (or `band` pixels from the foot)
const frameBottom = (fx, bottom, s, band = BAND) => ({ fx, fy: bottom - (360 - band) / s, s });
const drift = (c, k) => ({ ...c, s: c.s * k });
// the page y halfway down the gap between a box and the next one under it, where a frame edge cuts no text
const gapY = (above, below) => (above && below ? (above.y + above.h + below.y) / 2 : below ? below.y - 8 : above.y + above.h + 8);
const CS = 1.24; // the scale of the case page shots: the content column fills the frame

// What each app scene shows, frame by frame
const build = {
  home: H => {
    // the agent's strip and the case counts under it, then the address box with the hero zoomed so far
    // that the featured case on its right stays out of frame
    const strip = union(H.agentStrip, H.stats);
    const sA = Math.min(1.2, (1280 - 60) / strip.w);
    const a0 = frameTop(strip.x + strip.w / 2, gapY(union(H.heroMain, H.heroCase), H.agentStrip), sA);
    const sH = 1280 / (H.heroCase.x - 12);
    const heroTop = gapY(H.heroH1, H.lede), hero = frameTop(640 / sH, heroTop, sH);
    // a point that would run past the band shows whole or not at all: the band covers it from the gap
    // above it
    const cut = (H.points || []).findIndex(p => p.y + p.h > heroTop + (USABLE - 4) / sH);
    const heroMask = cut > 0 ? gapY(H.points[cut - 1], H.points[cut]) : null;
    const inX = H.mint.x + 150, inY = H.mint.y + H.mint.h / 2, goX = H.go.x + H.go.w / 2, goY = H.go.y + H.go.h / 2;
    const { pasteFocus: fo, pastePaste: pa, pasteClick: cl } = MOMENTS;
    // a hard cut from the strip to the address box on the bar, then the cursor comes in
    return {
      paste: lf => ({
        cam: keys(lf, [[0, drift(a0, 1.02)], [159, a0], [160, hero], [319, drift(hero, 1.01)]]),
        hl: hlAt(lf, [[12, 156, H.agentStrip]]),
        cur: { ...keys(lf, [[184, { x: inX + 170, y: inY + 66 }], [fo, { x: inX, y: inY + 4 }], [pa + 8, { x: inX + 10, y: inY + 6 }], [cl - 8, { x: goX, y: goY + 3 }]]), o: ramp(lf, 184, 194) * (1 - ramp(lf, 292, 304)), click: clickAt(lf, [fo, cl]) },
        press: pressAt(lf, H.go, cl),
        type: lf >= pa ? PUP : lf >= fo ? '' : null,
        maskBelow: lf >= 160 ? heroMask : null,
        cap: capAt(lf, [
          [10, 154, `every ${every} it scans CoinGecko and opens a crash itself.`, 'The agent:'],
          [168, 300, `${pup.token.name} crashed on ${day}.`, 'Or paste any address.'],
        ]),
        fade: fades(lf, 320, 10, 16),
      }),
    };
  },
  // J.cards: the box of the job card after each line of the run log (measured before filming). The
  // frame holds the progress bar and the steps only: its top is under the job's status line, whose
  // estimate belongs to the earlier engine's run, so the bar and every step stay in frame as it grows.
  job: J => {
    const top = gapY(J.jobWait, J.jobBar);
    const last = J.cards.at(-1);
    const s = Math.min(1.35, (1280 - 40) / last.w, (USABLE - 10) / (last.y + last.h - top));
    const cam = { ...frameTop(last.x + last.w / 2, top, s), free: true };
    // the page's foot (its footer line) moves down as the card grows: the band covers the page from just
    // under the card
    const shown = lf => runEvents.filter(e => e.frame <= lf).length;
    return {
      progress: lf => ({
        cam: { ...keys(lf, [[0, cam], [159, drift(cam, 1.01)]]), free: true },
        maskBelow: (r => r.y + r.h + 10)(J.cards[Math.min(shown(lf), J.cards.length - 1)]),
        cap: capAt(lf, [[10, 152, 'A saved run of an earlier engine, replayed fast.']]),
        fade: fades(lf, 160, 10, 12),
      }),
    };
  },
  // M: the case page as it opens; A: the same page after Verify this page (measured once before
  // filming, then the page is opened again, so the button is clicked on camera)
  pup: (M, A) => {
    const S = {};
    const F = id => M.findings[id];
    const colX = M.verdictCard.x + M.verdictCard.w / 2;
    const headBottom = M.siteHead ? M.siteHead.y + M.siteHead.h : 0;

    // the verdict: the stamp and the headline, then the line on the group's exits before the peak
    const v0 = frameTop(colX, Math.max(headBottom + 8, M.verdictCard.y - 26), 1.25);
    const n = G.members.length;
    S.verdict = lf => ({
      cam: keys(lf, [[0, drift(v0, 1.025)], [120, v0], [319, drift(v0, 0.995)]]),
      hl: hlAt(lf, [[26, 158, union(M.stamp, M.headline)], [160, 316, M.details]]),
      cap: capAt(lf, [
        [24, 154, G.devIn ? `transactions tie the dev to ${n - 1} other wallets.` : `transactions tie ${n} wallets to one operator.`, `${stampText(pup)}:`],
        [160, 312, `${pre.soldOut} of the ${pre.members} had sold out before the peak, for a net ${sol2(pre.netSol)} SOL.`],
      ]),
      fade: fades(lf, 320, 14, 0),
    });

    // the chart: the pointer rests on the launch minute (so the tooltip shows the same minute as the
    // caption), then on the peak, then waits on the minute before the dump and steps onto the dump
    // minute on the cue frame itself (the tooltip follows the nearest minute); framed from the gap
    // above the legend (under the range toggle) to the foot of the chart
    const cTop = M.legend ? gapY(M.chartBar, M.legend) : M.chart.y - 12;
    const c1 = frameTop(colX, cTop, Math.min(1.25, (USABLE - 20) / (M.chart.y + M.chart.h - cTop)));
    const cue = cueFrame('chart');
    S.chart = lf => ({
      cam: keys(lf, [[0, drift(c1, 1.015)], [399, c1]]),
      hover: lf >= 36 ? { t: keys(lf, [[36, minuteOf(launchT)], [76, minuteOf(launchT)], [122, peak.t], [200, peak.t], [cue - 8, minuteOf(burst.start) - 40], [cue - 1, minuteOf(burst.start) - 40], [cue, minuteOf(burst.start)], [cue + 12, burst.start]]), x0: view.x0, x1: view.x1 } : null,
      cur: { atHover: true, o: ramp(lf, 36, 48) * (1 - ramp(lf, 384, 398)) },
      cap: capAt(lf, [
        [14, 198, `Launched ${L.utcHM(launchT)} UTC, peak ${L.fmtUsd(peak.mcap)} at ${L.utcHM(peak.t)}.`],
        [cue - 1, 396, `${L.utcHMS(burst.start)} UTC: ${dump.sellers} wallets sell ${inSeconds(dump.seconds)}; in that minute it falls ${L.fmtPct(cliff.fallPct)}.`],
      ]),
      fade: fades(lf, 400, 0, 0),
    });

    // four exhibits, one shot each, cut on the beat; each caption starts when its shot is on screen
    const shown = ['dev_funding', 'link_cosign', 'dump_0', 'hidden_trades'];
    // each with its top edge 16 page pixels above the exhibit (the first with the section's heading),
    // so the highlight's outline (8 pixels out) is whole at the top; an exhibit taller than the frame
    // above the band is shown smaller, so its outline is whole at the foot too. The slow push in keeps
    // the top edge where it is and stops before the foot of the exhibit would reach the band.
    const order = Object.keys(M.findings);
    const shots = shown.map(id => {
      const top = order.indexOf(id) === 0 ? M.findingsHead.y - 16 : F(id).y - 16;
      const room = (USABLE - 6) / (F(id).y + F(id).h + 12 - top);
      const s = Math.min(CS, room);
      return [frameTop(colX, top, s), frameTop(colX, top, Math.min(s * 1.012, room))];
    });
    const SHOT = 140;
    S.findings = lf => {
      const k = Math.min(shown.length - 1, Math.floor(lf / SHOT)), a = k * SHOT;
      return {
        cam: mix(shots[k][0], shots[k][1], clamp01((lf - a) / SHOT)),
        hl: { ...F(shown[k]), o: ramp(lf, 4, 14) * (1 - ramp(lf, 546, 556)) },
        cap: capAt(lf, [
          [8, 134, `Before launch, the group's funder paid the dev ${L.fmtSol(devPaid.sol)}.`],
          [SHOT + 8, SHOT + 134, `${cosign.links} pairs of group wallets signed one transaction together.`],
          [2 * SHOT + 8, 2 * SHOT + 134, `${dump.groupSellers} of the ${dump.sellers} dump sellers are in the group.`],
          [3 * SHOT + 8, 3 * SHOT + 134, `CoinGecko hides ${hidden.anomalous} of the ${hidden.trades} trades in that burst by default.`],
        ]),
        fade: fades(lf, 560, 0, 0),
      };
    };

    // the money loop: the funder and the wallets it paid, then the line of the SOL sent back
    const flow = M.moneyFlow || M.moneyCard;
    // the second shot from the gap under the section's heading when the whole loop fits above the band
    const flowEnd = flow.y + flow.h + 10, gap2 = gapY(M.moneyHead, M.moneyCard);
    const fl1 = frameTop(colX, M.moneyHead.y - 18, CS), fl2 = frameTop(colX, flowEnd - gap2 <= USABLE / CS ? gap2 : flowEnd - USABLE / CS, CS);
    S.flow = lf => ({
      cam: keys(lf, [[0, fl1], [116, fl1], [148, fl2], [239, drift(fl2, 1.008)]]),
      cap: capAt(lf, [
        [12, 116, `The funder sent ${L.fmtSol(G.fundedSol)} out to ${G.fundedWallets} wallets.`],
        [150, 234, `${G.returned.length} of them sent ${L.fmtSol(G.returnedSol)} back.`],
      ]),
      fade: fades(lf, 240, 0, 0),
    });

    // the memo from its top, then its foot
    // the foot of the memo above the band, with the top of the frame in the gap above a paragraph
    const memoEnd = M.memo.y + M.memo.h + 10;
    const paraTop = (M.memoParas || []).map((p, i, a) => gapY(a[i - 1] || null, p)).filter(y => memoEnd - y <= USABLE / CS)[0];
    const m0 = frameTop(colX, M.memoHead.y - 16, CS), m1 = paraTop != null ? frameTop(colX, paraTop, CS) : frameBottom(colX, memoEnd, CS);
    const template = pup.memo && pup.memo.mode === 'template';
    S.memo = lf => ({
      cam: keys(lf, [[0, m0], [140, m0], [188, m1], [319, drift(m1, 1.008)]]),
      hl: hlAt(lf, [[192, 316, M.memoFoot]]),
      cap: capAt(lf, template
        ? [[12, 146, 'is built from fixed sentence rules, not a language model.', 'The memo'], [192, 314, 'Every value in it is checked against the exhibits it cites.']]
        : [[12, 314, 'is checked against the exhibits it cites.', 'The memo']]),
      fade: fades(lf, 320, 0, 0),
    });

    // the seal: the panel at the scale where the column fills the frame's width, the top edge in the gap
    // under the verdict's last note. Once the Verify result is up, the band covers the page from just
    // above its line with the command to check the page without this site (that line names the film's
    // own local address), so it never shows. Then a cut on the bar to the checks, the top of the frame
    // just under that same line, with a slim highlight whose outline stays inside the frame.
    const above = M.notes || M.details;
    const top1 = above.y + above.h + 4;
    const sS = Math.min(1.32, (1280 - 8) / A.seal.w);
    const runMask = A.verifyRun.y - 7;
    if (top1 > M.caseMeta.y - 3 || A.verifySummary.y + A.verifySummary.h > runMask - 40 || top1 + USABLE / sS < runMask) throw new Error(`the seal shot does not fit: from page y ${top1.toFixed(0)} at scale ${sS.toFixed(3)}`);
    const s1 = frameTop(colX, top1, sS), s1end = frameTop(colX, top1, sS * 1.006);
    const top2 = A.checksPrev.y + A.checksPrev.h + 1;
    const s2 = frameTop(colX, top2, CS), s2end = frameTop(colX, top2, CS * 1.01);
    const b = M.sealBtn, { sealClick, sealResult } = MOMENTS;
    S.seal = lf => ({
      cam: keys(lf, [[0, s1], [319, s1end], [320, s2], [479, s2end]]),
      maskBelow: lf >= sealResult && lf < 320 ? runMask : null,
      cur: { ...keys(lf, [[56, { x: b.x + b.w / 2 + 230, y: b.y + 110 }], [134, { x: b.x + b.w / 2, y: b.y + b.h / 2 + 3 }]]), o: ramp(lf, 56, 68) * (1 - ramp(lf, 178, 192)), click: clickAt(lf, [sealClick]) },
      press: pressAt(lf, b, sealClick),
      hl: hlAt(lf, [[14, 144, union(M.sealHead, M.sealHash)], [sealResult + 2, 316, A.verifySummary], [322, 400, { ...A.checks, pad: 4 }], [400, 478, A.sealNote]]),
      cap: capAt(lf, [
        [12, 140, "The agent wallet wrote this case's evidence hash to Solana."],
        [sealResult + 6, 314, "The page's hash matches the seal, read through the server."],
        [328, 476, 'Proof of no edit after sealing, not of the verdict.'],
      ]),
      fade: fades(lf, 480, 0, 14),
    });
    return S;
  },
  plato: P => {
    const colX = P.verdictCard.x + P.verdictCard.w / 2;
    const headBottom = P.siteHead ? P.siteHead.y + P.siteHead.h : 0;
    // the verdict card only: its seal line ("sealed as proven", the level the seal records) stays out
    const p0 = frameTop(colX, Math.max(headBottom + 8, P.verdictCard.y - 26), 1.25);
    const n = PG.members.length - 1;
    return {
      plato: lf => ({
        cam: keys(lf, [[0, drift(p0, 1.025)], [120, p0], [319, drift(p0, 0.995)]]),
        hl: hlAt(lf, [[16, 180, union(P.stamp, P.headline)], [182, 318, P.tieNote]]),
        cap: capAt(lf, [
          [14, 176, `The ${PG.devIn ? 'dev and ' : ''}${n} other wallets are tied; none sold in the crash.`, `${plato.token.symbol} fell ${L.fmtPct(plato.market.drawdownPct)}.`],
          [184, 316, `${tieMeaning[0][0].toUpperCase()}${tieMeaning[0].slice(1)}.`],
        ]),
        fade: fades(lf, 320, 14, 14),
      }),
    };
  },
  twin: T => {
    const colX = T.verdictCard.x + T.verdictCard.w / 2;
    const headBottom = T.siteHead ? T.siteHead.y + T.siteHead.h : 0;
    const t0c = frameTop(colX, Math.max(headBottom + 8, T.verdictCard.y - 26), 1.25);
    return {
      twin: lf => ({
        cam: keys(lf, [[0, drift(t0c, 1.025)], [100, t0c], [239, drift(t0c, 0.995)]]),
        hl: hlAt(lf, [[16, 132, union(T.stamp, T.headline, T.details)], [134, 236, T.notes]]),
        cap: capAt(lf, [
          [14, 128, `No link found among its ${twinBurst.sellers.length} sellers.`, `${twin.token.symbol} fell ${L.fmtPct(twin.market.drawdownPct)}.`],
          [134, 234, 'It grades only what transactions prove.'],
        ]),
        fade: fades(lf, 240, 14, 14),
      }),
    };
  },
  agent: A => {
    const headBottom = A.siteHead ? A.siteHead.y + A.siteHead.h : 0;
    // each block from the gap above it, at the scale where the 1120 pixel column fills the frame
    const sAg = Math.min(1.2, (1280 - 60) / A.walletCard.w), fxA = A.walletCard.x + A.walletCard.w / 2;
    const rows = A.sealRows.slice(0, 3);
    const a0 = frameTop(fxA, Math.max(headBottom + 6, A.intro.y - 20), sAg);
    const a1 = frameTop(fxA, gapY(A.walletCard, A.sealsHead), sAg);
    const a2 = frameTop(fxA, A.watchHead.y - 22, sAg);
    const a3 = frameTop(fxA, A.runHead.y - 22, sAg);
    const total = allCases.length, sealed = live.wallet.sealedCases;
    return {
      agent: lf => ({
        cam: keys(lf, [[0, drift(a0, 1.02)], [146, a0], [178, a1], [299, drift(a1, 1.008)], [300, a2], [418, drift(a2, 1.008)], [446, a3], [719, drift(a3, 1.012)]]),
        hl: hlAt(lf, [[18, 150, A.walletCard], [180, 296, union(rows.slice(0, 2))], [304, 420, A.watchKv], [448, 560, A.investigateRow], ...(A.controlRow ? [[564, 716, A.controlRow]] : [])]),
        cap: capAt(lf, [
          [16, 144, `Its Solana wallet has sealed ${sealed === total ? 'all ' : ''}${sealed} cases.`, 'The agent.'],
          [182, 292, 'Each seal holds the verdict level and evidence hash.'],
          [304, 414, `Every ${every} it scores crashed pools from CoinGecko.`],
          [450, 556, 'It logs why each pool was opened or skipped.'],
          ...(A.controlRow ? [[568, 712, `${controlLine}.`]] : []),
        ]),
        fade: fades(lf, 720, 14, 14),
      }),
    };
  },
};
const PAGE = { title: 'cards', problem: 'cards', paste: 'home', progress: 'job', verdict: 'pup', chart: 'pup', findings: 'pup', flow: 'pup', memo: 'pup', seal: 'pup', plato: 'plato', twin: 'twin', agent: 'agent', mcp: 'cards', outro: 'cards' };

// Servers and the browser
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

// the app itself, on a port of its own, serving the film's data with watch mode off (it opens and seals
// nothing while it is filmed)
const appPort = await freePort();
const app = spawn(process.execPath, [path.join(root, 'src', 'server.mjs')], { cwd: root, env: { ...process.env, ...appEnv, PORT: String(appPort), WATCH: '0' }, stdio: 'ignore' });
const appBase = `http://127.0.0.1:${appPort}`;

const exe = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find(p => fs.existsSync(p));
if (!exe) throw new Error('Neither Chrome nor Edge was found on this computer.');
const profile = path.join(tmp, `browser-${process.pid}`);
fs.rmSync(profile, { recursive: true, force: true });
const port = await freePort();
const browser = spawn(exe, ['--headless=new', '--disable-gpu', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', '--window-size=1280,720', '--force-device-scale-factor=1.5', '--force-color-profile=srgb', 'about:blank'], { stdio: 'ignore' });

let ended = false;
async function end() {
  if (ended) return;
  ended = true;
  browser.kill();
  app.kill();
  server.close();
  await sleep(800);
  for (let i = 0; i < 10; i++) { try { fs.rmSync(profile, { recursive: true, force: true }); break; } catch { await sleep(500); } }
  if (fs.existsSync(profile)) console.log(`the browser profile could not be removed: ${profile}`);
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
  const dl = await send('Browser.setDownloadBehavior', { behavior: 'deny' });
  if (dl.error) await send('Page.setDownloadBehavior', { behavior: 'deny' });
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1.5, mobile: false });
  const film = { live: { watch: live.watch, wallet: live.wallet, credits: live.credits }, job: { mint: PUP, etaSec: runSec }, clock: filmClock, band: BAND };
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__film = ${JSON.stringify(film)};\n${fs.readFileSync(path.join(root, 'video', 'director.js'), 'utf8')}` });

  async function open(url, ready) {
    await send('Page.navigate', { url });
    let ok = false;
    for (let i = 0; i < 300 && !ok; i++) { ok = await run(`location.href === ${JSON.stringify(url)} && document.readyState !== 'loading' && (${ready})`).catch(() => false); if (!ok) await sleep(100); }
    if (!ok) throw new Error(`${url} did not get ready`);
    await run(`Promise.race([document.fonts.ready.then(() => Promise.all([...document.images].map(i => i.complete ? 0 : new Promise(r => { i.onload = i.onerror = r; })))), new Promise(r => setTimeout(r, 8000))]).then(() => true)`);
    await sleep(500);
  }
  const JOB = crypto.randomUUID();
  const watching = "/watching/.test((document.querySelector('#agent-chip') || {}).textContent || '')";
  const caseReady = `!!document.querySelector('.finding') && !document.querySelector('#sec-seal[hidden]') && ${watching}`;
  const URLS = { home: '/', job: `/job/${JOB}?mint=${PUP}`, pup: `/case/${PUP}`, plato: `/case/${PLATO}`, twin: `/case/${TWIN}`, agent: '/agent' };
  const READY = {
    home: `!!document.querySelector('.hero-case .hc-exhibits') && !!document.querySelector('.case-card') && !!document.querySelector('.agent-strip .ap-list') && !!document.querySelector('.stats .sc-watch') && ${watching}`,
    job: '!!(window.__es && window.__es.onmessage)',
    pup: caseReady, plato: caseReady, twin: caseReady,
    agent: `!!document.querySelector('.seal-feed') && !!document.querySelector('.wallet-card .wallet-addr') && !!document.querySelector('.runs .run tbody tr') && ${watching}`,
  };
  let page = null, states = null, emitted = 0, verified = false;
  // the seal captions say the page matches its seal: the result the app drew must say so too
  const checkVerify = r => {
    if (!r) throw new Error('Verify this page showed no result');
    if (!r.ok || !/^\W*Matches, as read through this site's server\./.test(r.summary)) throw new Error(`Verify this page did not match as the captions say: ${r.summary.slice(0, 200)}`);
  };
  // each caption and the frames it is readable on, to check its reading speed
  const shown = new Map();
  async function enter(key) {
    if (page === key) return;
    page = key;
    emitted = 0;
    verified = false;
    if (key === 'cards') {
      await open(`${cardsBase}/video/cards.html`, 'window.__ready === true');
      await run(`window.__data = ${JSON.stringify(cardsData)}; true`);
      return;
    }
    await open(appBase + URLS[key], READY[key]);
    const before = await run('window.__measure()');
    let after = null;
    if (key === 'job') {
      // the whole run log once, to learn how the card grows line by line; then the page again, empty
      before.cards = [before.job];
      for (const { frame: _, ...e } of runEvents) {
        await run(`window.__emit([${JSON.stringify(e)}])`);
        before.cards.push((await run('window.__measure()')).job);
      }
    }
    if (key === 'pup') {
      // the page with the Verify result, to frame the seal shots; then the page again, unverified
      checkVerify(await run('window.__verify()'));
      await sleep(300);
      after = await run('window.__measure()');
      if (!after.verifySummary || !after.checks) throw new Error('the Verify result could not be measured');
    }
    if (key === 'job' || key === 'pup') {
      await run('window.__stale = true');
      await open(appBase + URLS[key], `${READY[key]} && !window.__stale`);
    }
    states = build[key](before, after);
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
    // Verify this page is really clicked at its moment
    if (sc.id === 'seal' && !verified && lf >= MOMENTS.sealResult) {
      checkVerify(await run('window.__verify()'));
      verified = true;
      await sleep(300);
    }
    const st = states[sc.id](lf);
    if (st.cap && st.cap.o > 0) { const k = `${st.cap.lead ? st.cap.lead + ' ' : ''}${st.cap.text}`; const c = shown.get(k) || { first: f, last: f }; c.last = f; shown.set(k, c); }
    return run(`window.__apply(${JSON.stringify(st)})`);
  }

  if (stills) {
    const dir = path.join(out, 'stills');
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    const wanted = [...new Set(stills.map(s => Math.min(FRAMES - 1, Math.round(s * FPS))))].sort((a, b) => a - b);
    let n = 0;
    for (const f of wanted) {
      await frame(f);
      await sleep(150);
      fs.writeFileSync(path.join(dir, `s_${String(++n).padStart(3, '0')}.png`), await shot());
      console.log(`  ${(f / FPS).toFixed(2)} s  ${sceneAt(f).id} +${f - sceneAt(f).firstFrame}`);
    }
    const cols = Math.min(4, wanted.length);
    ffmpeg(['-v', 'error', '-y', '-i', path.join(dir, 's_%03d.png'), '-vf', `scale=640:360,tile=${cols}x${Math.ceil(wanted.length / cols)}:padding=6:color=0x222222`, '-frames:v', '1', path.join(dir, 'sheet.png')]);
    console.log(`${wanted.length} pictures and sheet.png in ${dir}`);
  } else {
    // the sound first: the music at -14 LUFS integrated under a limiter, measured and set again until
    // it lands within 0.2 LU; then encoded to AAC and measured again, because the encoder raises the
    // true peak, with the ceiling lowered until the AAC itself stays at TRUE_PEAK or under. The film
    // carries that AAC as it is.
    const wav = path.join(out, 'music.wav'), master = path.join(tmp, 'master.wav'), coded = path.join(tmp, 'master.m4a');
    fs.writeFileSync(wav, renderMusic());
    const measure = file => {
      const e = ffmpeg(['-i', file, '-af', 'ebur128=peak=true', '-f', 'null', '-']).stderr;
      const sum = e.slice(e.lastIndexOf('Summary:'));
      return { i: Number((sum.match(/I:\s+(-?[\d.]+) LUFS/) || [])[1]), tp: Number((sum.match(/Peak:\s+(-?[\d.]+) dBFS/) || [])[1]) };
    };
    let gain = LOUDNESS - measure(wav).i, ceiling = PEAK_LIMIT, heard = null, aac = null;
    for (let round = 0; round < 6; round++) {
      for (let k = 0; k < 5; k++) {
        ffmpeg(['-v', 'error', '-y', '-i', wav, '-af', `volume=${gain.toFixed(3)}dB,alimiter=limit=${ceiling.toFixed(4)}:level=false:attack=1:release=60,aresample=48000`, '-c:a', 'pcm_s24le', master]);
        heard = measure(master);
        if (Math.abs(heard.i - LOUDNESS) <= 0.2) break;
        gain += LOUDNESS - heard.i;
      }
      ffmpeg(['-v', 'error', '-y', '-i', master, '-c:a', 'aac', '-b:a', '256k', '-ar', '48000', coded]);
      aac = measure(coded);
      if (aac.tp <= TRUE_PEAK) break;
      ceiling *= 10 ** ((TRUE_PEAK - 0.2 - aac.tp) / 20);
    }
    const dB = v => (20 * Math.log10(v)).toFixed(1);
    console.log(`sound: ${heard.i} LUFS and true peak ${heard.tp} dBTP before AAC, ${aac.i} LUFS and ${aac.tp} dBTP after (music moved by ${gain.toFixed(1)} dB, limiter ceiling ${dB(ceiling)} dBFS)`);
    if (!(aac.tp <= TRUE_PEAK)) throw new Error(`the AAC sound peaks at ${aac.tp} dBTP, over ${TRUE_PEAK}`);
    const mp4 = path.join(out, 'rug-detective-demo.mp4');
    const packer = spawn('ffmpeg',
      // prettier-ignore
      ['-hide_banner', '-loglevel', 'error', '-y',
        '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'png', '-i', '-',
        '-i', coded,
        // setparams tags the frames as BT.709; without it ffmpeg leaves primaries and transfer unknown
        '-vf', 'scale=1920:1080:flags=lanczos,scale=in_range=pc:out_range=tv:out_color_matrix=bt709,format=yuv420p,setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv',
        '-c:v', 'libx264', '-preset', 'slow', '-crf', '17', '-profile:v', 'high', '-g', String(FPS * 2),
        '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
        '-c:a', 'copy',
        '-movflags', '+faststart', '-shortest', mp4],
      { stdio: ['pipe', 'inherit', 'inherit'] });
    const packed = new Promise((ok, no) => packer.on('exit', code => (code === 0 ? ok() : no(new Error(`ffmpeg ended with ${code}`)))));
    const tf = Date.now();
    for (let f = 0; f < FRAMES; f++) {
      await frame(f);
      const png = await shot();
      if (f === 0) { const w = png.readUInt32BE(16), h = png.readUInt32BE(20); if (w !== 1920 || h !== 1080) console.log(`frames are ${w} by ${h}; ffmpeg scales them to 1920 by 1080`); }
      if (!packer.stdin.write(png)) await new Promise(r => packer.stdin.once('drain', r));
      if (f % 300 === 299) console.log(`  ${f + 1} of ${FRAMES} frames, ${((Date.now() - tf) / 1000).toFixed(0)} s`);
    }
    packer.stdin.end();
    await packed;
    const fin = measure(mp4);
    console.log(`wrote ${mp4} (${(fs.statSync(mp4).size / 1e6).toFixed(1)} MB, ${DURATION.toFixed(2)} s): ${fin.i} LUFS, true peak ${fin.tp} dBTP; ${((Date.now() - t0) / 1000).toFixed(0)} s in all`);
  }
  // reading speed of every caption that was shown (in stills mode, of the frames that were made)
  const rates = [...shown].map(([k, c]) => ({ k, rate: k.length / ((c.last - c.first + 1) / FPS) }));
  if (!stills) {
    const fast = rates.filter(c => c.rate > 15);
    console.log(fast.length ? `captions over 15 characters a second: ${fast.map(c => `${c.rate.toFixed(1)} "${c.k}"`).join('; ')}` : `all ${shown.size} captions read at 15 characters a second or less`);
  }
  if (thrown.length) console.log(`the pages reported: ${[...new Set(thrown)].slice(0, 4).join(' | ')}`);
} finally {
  await end();
}
