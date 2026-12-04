// Rug Detective front end. All data comes from /api; every value is inserted as text, never as HTML.
const $app = document.getElementById('app');
const SVGNS = 'http://www.w3.org/2000/svg';

function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v; // CSSOM, allowed by the page's CSP (style attributes are not)
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) el.append(k instanceof Node ? k : String(k));
  return el;
}
function s(tag, attrs = {}, ...kids) {
  const el = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) el.setAttribute(k, v);
  for (const k of kids.flat()) if (k != null) el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  return el;
}
const api = async (p, opts) => { const r = await fetch(p, opts); const j = await r.json().catch(() => ({})); if (!r.ok) throw Object.assign(new Error(j.error || r.statusText), { status: r.status }); return j; };

// ---------- formatting ----------
const fmtUsd = x => x == null ? 'n/a' : x >= 1e6 ? `$${(x / 1e6).toFixed(2)}M` : x >= 1e3 ? `$${(x / 1e3).toFixed(x >= 1e5 ? 0 : 1)}k` : `$${x.toFixed(0)}`;
const fmtSol = x => x == null ? 'n/a' : `${x.toLocaleString('en-US', { maximumFractionDigits: Math.abs(x) >= 100 ? 1 : 2 })} SOL`;
const fmtPct = x => x == null ? 'n/a' : `${x.toFixed(x >= 10 ? 1 : 2)}%`;
const fmtNum = x => x == null ? 'n/a' : x.toLocaleString('en-US');
const utc = t => new Date(t * 1000).toISOString().slice(11, 19);
const utcDate = t => new Date(t * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
const dur = x => x == null ? 'n/a' : x < 120 ? `${Math.round(x)} s` : x < 7200 ? `${Math.round(x / 60)} min` : `${(x / 3600).toFixed(1)} h`;
const txLink = (sig, label) => h('a', { href: `https://solscan.io/tx/${sig}`, target: '_blank', rel: 'noopener' }, label || sig);
const acct = (a, label) => h('a', { href: `https://solscan.io/account/${a}`, target: '_blank', rel: 'noopener', class: 'mono' }, label || a);
const LEVEL_TEXT = { proven: 'Proven', likely: 'Likely', signal: 'Signal', none: 'No group found', info: 'Context', weak: 'Weak' };
const badge = (level, text) => h('span', { class: `badge lv-${level}` }, text || LEVEL_TEXT[level] || level);
const copyBtn = text => h('button', { class: 'copy', type: 'button', onclick: e => { navigator.clipboard?.writeText(text); e.target.textContent = 'copied'; setTimeout(() => (e.target.textContent = 'copy'), 1200); } }, 'copy');
const ROLE_TEXT = { dev: 'dev', first_slots: 'first 3 slots', early: 'launch buyer', dumper: 'dump seller', top_profit: 'top earner', whale: 'big buyer', volume_sample: 'volume sample' };

// ---------- routing ----------
function route() {
  const p = location.pathname;
  const m = p.match(/^\/case\/([1-9A-HJ-NP-Za-km-z]{32,44})$/);
  const j = p.match(/^\/job\/([0-9a-f-]{36})$/);
  if (m) return showCase(m[1]);
  if (j) return showJob(j[1]);
  return showHome();
}
function go(path) { history.pushState(null, '', path); route(); window.scrollTo(0, 0); }
window.addEventListener('popstate', route);
document.addEventListener('click', e => {
  const a = e.target.closest('a[data-nav]');
  if (a && !e.metaKey && !e.ctrlKey) { e.preventDefault(); go(a.getAttribute('href')); }
});

document.getElementById('search').addEventListener('submit', async e => {
  e.preventDefault();
  const mint = document.getElementById('mint').value.trim();
  if (!mint) return;
  await startInvestigation(mint);
});

async function startInvestigation(mint, refresh = false) {
  try {
    const r = await api('/api/investigate', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mint, refresh }) });
    if (r.status === 'cached') go(`/case/${mint}`);
    else go(`/job/${r.id}`);
  } catch (err) {
    $app.replaceChildren(h('div', { class: 'card' }, h('p', { class: 'error' }, err.message), h('a', { href: '/', 'data-nav': '' }, 'Back to cases')));
  }
}

// The public demo (scripts/build-demo.mjs) serves saved cases only; its status says so.
let DEMO = null;
async function refreshStatus() {
  try {
    const st = await api('/api/status');
    if (st.demo) { DEMO = st; document.getElementById('status').textContent = 'Public demo · saved cases'; return; }
    const q = st.queue.running ? `investigating 1, ${st.queue.waiting.length} waiting` : 'idle';
    document.getElementById('status').textContent = `RPC: ${st.rpcMode} · memo: ${st.memo} · ${q}${st.watch.enabled ? ' · watch mode on' : ''}`;
  } catch { /* status is optional */ }
}

// ---------- home ----------
async function showHome() {
  document.title = 'Rug Detective: on-chain investigations of Solana token crashes';
  $app.replaceChildren(
    h('section', { class: 'hero' },
      h('div', {},
        h('h1', {}, 'Who was really behind that crash?'),
        h('p', { class: 'muted' }, 'Paste a Solana token address. The agent pulls every trade from the CoinGecko API (including the trades CoinGecko hides as anomalous), traces on Solana who funded the dev, the launch buyers and the dump sellers, follows the money back out, and reports only what the transactions prove, each claim with its evidence.')),
      h('div', { class: 'grid how' },
        h('div', { class: 'card' }, h('h3', {}, h('span', { class: 'num' }, '1'), 'Every trade'), h('p', { class: 'muted small' }, 'CoinGecko trades/range with include_anomalous=true, from launch through the crash.')),
        h('div', { class: 'card' }, h('h3', {}, h('span', { class: 'num' }, '2'), 'Follow the SOL'), h('p', { class: 'muted small' }, 'Funding before the first buy and transfers after the last sell, through pass-through relay wallets, on Solana RPC.')),
        h('div', { class: 'card' }, h('h3', {}, h('span', { class: 'num' }, '3'), 'Strict evidence'), h('p', { class: 'muted small' }, 'A group is "proven" only when wallets were funded through relays and sent their SOL back to the same source.')))),
    h('div', { id: 'demo-note' }),
    h('h2', {}, 'Cases'),
    h('div', { id: 'cases', class: 'grid cases' }, h('p', { class: 'muted' }, 'Loading cases...')));
  try {
    const list = await api('/api/cases');
    const box = document.getElementById('cases');
    if (!list.length) return box.replaceChildren(h('p', { class: 'muted' }, 'No cases yet. Paste a token address above.'));
    box.replaceChildren(...list.map(c => h('a', { class: 'card case-card', href: `/case/${c.mint}`, 'data-nav': '' },
      c.image ? h('img', { src: c.image, alt: '' }) : h('img', { alt: '' }),
      h('div', {},
        h('div', { class: 'name' }, `${c.name} (${c.symbol})`),
        h('div', { style: 'margin:4px 0' }, badge(c.verdict.level, c.verdict.label)),
        h('div', { class: 'muted small' }, `Peak ${fmtUsd(c.peakMcap)}, fell ${fmtPct(c.drawdownPct)} · ${c.source === 'watch' ? 'found by watch mode' : 'requested'} · ${c.generatedAt.slice(0, 16).replace('T', ' ')} UTC`)))));
  } catch (err) { document.getElementById('cases').replaceChildren(h('p', { class: 'error' }, err.message)); }
}

// ---------- job progress ----------
function showJob(id) {
  const log = h('div', { class: 'progress' });
  const bar = h('div');
  const head = h('h1', {}, 'Investigating...');
  const sub = h('p', { class: 'muted' }, 'Each step below is a real batch of API calls; you can leave this page and come back to the case later.');
  const wait = h('p', { class: 'wait' });
  $app.replaceChildren(h('div', { class: 'card' }, head, wait, sub, h('div', { class: 'bar' }, bar), log));
  // the server knows how long recent cases took and how many are ahead of this one
  const mins = s => s < 90 ? 'about a minute' : `about ${Math.round(s / 60)} minutes`;
  const poll = () => api(`/api/jobs/${id}`).then(j => {
    if (j.status === 'queued') wait.textContent = `Waiting in line: ${j.position === 1 ? 'next up' : `${j.position - 1} ahead`}. Expected to finish in ${mins(j.etaSec)}.`;
    else if (j.status === 'running') wait.textContent = `Expected to finish in ${mins(j.etaSec)} (a case usually takes ${mins(j.typicalSec)}).`;
    else { wait.textContent = ''; return; }
    timer = setTimeout(poll, 15000);
  }).catch(() => { timer = setTimeout(poll, 15000); });
  let timer = null;
  poll();
  const started = Date.now();
  const weights = { token: 2, trades: 10, ledger: 12, select: 14, funding: 60, sweep: 90, analyze: 94, memo: 97, done: 100, complete: 100 };
  const es = new EventSource(`/api/jobs/${id}/events`);
  // after a reconnect the server sends the whole log again: skip what was already shown
  let seen = 0, idx = 0;
  es.onopen = () => { idx = 0; };
  es.onmessage = ev => {
    if (++idx <= seen) return;
    seen = idx;
    const e = JSON.parse(ev.data);
    let pct = weights[e.stage] ?? null;
    if (e.total && (e.stage === 'funding' || e.stage === 'sweep')) pct = (e.stage === 'funding' ? 14 + 46 * e.done / e.total : 60 + 30 * e.done / e.total);
    if (pct != null) bar.style.width = pct + '%';
    const last = log.lastElementChild;
    const row = h('div', { class: 'row' + (e.stage === 'error' ? ' error' : '') }, h('span', { class: 't' }, `${Math.round((e.t - started) / 1000)}s`), h('span', {}, e.message));
    if (last && last.dataset.stage === e.stage && e.total) last.replaceWith(row); else log.append(row);
    row.dataset.stage = e.stage;
    if (e.stage === 'complete' || e.stage === 'error') { clearTimeout(timer); wait.textContent = ''; }
    if (e.stage === 'complete') { es.close(); api(`/api/jobs/${id}`).then(j => go(`/case/${j.mint}`)); }
    if (e.stage === 'error') { es.close(); head.textContent = 'The investigation stopped'; }
  };
  es.onerror = () => { /* the browser reconnects on its own */ };
}

// ---------- case ----------
async function showCase(mint) {
  $app.replaceChildren(h('p', { class: 'muted' }, 'Loading case...'));
  let c;
  try { c = await api(`/api/cases/${mint}`); }
  catch (err) {
    return $app.replaceChildren(h('div', { class: 'card' }, h('p', {}, err.status === 404 ? 'There is no case for this token yet.' : err.message), h('button', { class: 'btn', onclick: () => startInvestigation(mint) }, 'Investigate this token')));
  }
  document.title = `${c.token.name} (${c.token.symbol}): ${c.verdict.label} | Rug Detective`;
  const main = c.groups[0] && c.groups[0].level !== 'weak' ? c.groups[0] : null;
  const take = main ? main.totalTakeSol : null;
  const t = c.token;

  $app.replaceChildren(...[
    h('section', { class: 'card' },
      h('div', { class: 'token-head' },
        t.image ? h('img', { src: t.image, alt: '' }) : null,
        h('div', {},
          h('h1', {}, `${t.name} (${t.symbol})`),
          h('div', { class: 'small muted' }, h('span', { class: 'mono' }, c.mint), copyBtn(c.mint), ' · ', h('a', { href: `https://www.geckoterminal.com/solana/tokens/${c.mint}`, target: '_blank', rel: 'noopener' }, 'GeckoTerminal'), ' · ', h('a', { href: `https://solscan.io/token/${c.mint}`, target: '_blank', rel: 'noopener' }, 'Solscan')))),
      h('div', { class: 'verdict' }, badge(c.verdict.level), h('span', { class: 'label' }, c.verdict.label)),
      h('p', { class: 'muted small', style: 'margin:8px 0 0' }, `Launched ${utcDate(c.market.launchT)}. Window analysed: ${c.window.hours} h, ${fmtNum(c.window.trades)} trades by ${fmtNum(c.market.traders)} wallets. Case generated ${c.generatedAt.slice(0, 16).replace('T', ' ')} UTC.`)),
    h('div', { class: 'grid tiles', style: 'margin-top:12px' },
      tile('Peak market cap', fmtUsd(c.market.peak.mcap), `at ${utc(c.market.peak.t)} UTC`),
      tile('Fall from peak', fmtPct(c.market.drawdownPct), `low ${fmtUsd(c.market.lowAfterPeak.mcap)}`),
      tile('Operator wallets', main ? fmtNum(main.members.length) : 'none', main ? `${main.relayFunded} funded via relays` : 'no strong group'),
      tile('Group take', take != null ? fmtSol(take) : 'n/a', take != null && c.solUsdNow ? `about ${fmtUsd(take * c.solUsdNow)} now` : 'trades plus creator fees'),
      tile('Small-wallet volume', c.volume?.sampled ? `${fmtNum(c.volume.estimate)} linked` : 'n/a', c.volume?.sampled ? `of ${fmtNum(c.volume.population)} wallets, 95% range ${fmtNum(c.volume.ciLow)} to ${fmtNum(c.volume.ciHigh)}` : '')),
    h('h2', {}, 'Market cap and key moments'),
    h('div', { class: 'card' }, marketChart(c), h('div', { class: 'attribution' }, 'On-chain data powered by ', h('a', { href: 'https://www.geckoterminal.com', target: '_blank', rel: 'noopener' }, 'GeckoTerminal'), ' via the ', h('a', { href: 'https://www.coingecko.com/en/api', target: '_blank', rel: 'noopener' }, 'CoinGecko API'), '. Market cap = trade price × launch supply; anomalous trades are left out of the price line and kept in volume.')),
    memoBlock(c),
    h('h2', {}, 'Findings'),
    h('div', { class: 'findings' }, c.findings.map(findingCard)),
    main ? h('h2', {}, `Money flow of group ${main.id}`) : null,
    main ? h('div', { class: 'card' }, flowChart(c, main)) : null,
    h('h2', {}, 'Wallet groups'),
    groupsTable(c),
    h('h2', {}, 'Traced wallets'),
    walletsTable(c),
    h('h2', {}, 'Method, data and limits'),
    methodBlock(c),
    DEMO ? null : h('p', { style: 'margin-top:20px' }, h('button', { class: 'btn ghost', onclick: () => startInvestigation(c.mint, true) }, 'Run this investigation again')),
  ].filter(Boolean));
}

const tile = (k, v, sub) => h('div', { class: 'card tile' }, h('div', { class: 'k' }, k), h('div', { class: 'v' }, v), sub ? h('div', { class: 's' }, sub) : null);

function memoBlock(c) {
  if (!c.memo?.text) return null;
  return h('section', {}, h('h2', {}, 'Case memo'),
    h('div', { class: 'card memo' }, c.memo.text.split(/\n\s*\n/).map(p => h('p', {}, p)),
      h('div', { class: 'memo-note' }, c.memo.mode === 'claude' ? `Written by ${c.memo.model} from the findings below; every number was checked against them.` : `Assembled from the findings below${c.memo.note ? ` (${c.memo.note})` : ''}.`)));
}

function findingCard(f) {
  return h('div', { class: 'card finding' },
    h('div', { class: 'head' }, badge(f.level), h('h3', {}, f.title)),
    h('p', {}, f.text),
    f.evidence?.length ? h('div', { class: 'evidence' }, h('span', { class: 'muted' }, 'Evidence:'), f.evidence.map(e => e.sig ? txLink(e.sig, e.label) : e.addr ? h('a', { href: `https://solscan.io/account/${e.addr}`, target: '_blank', rel: 'noopener' }, e.label) : null)) : null);
}

// ---------- market cap chart (one axis; volume in its own small chart below) ----------
// Two views: launch to crash (default) and the whole window. Event markers sit in as many rows as
// needed so close events never overlap; the numbered list below the chart names them all.
function marketChart(c) {
  const series = c.market.series;
  if (!series.length) return h('p', { class: 'muted' }, 'No price data.');
  const start = Math.min(c.market.launchT, ...c.events.map(e => e.t)) - 180;
  const end = series.at(-1)[0] + 60;
  // the crash: the last dump, or with no dump the first minute after the peak below 20% of it
  const broke = series.find(p => p[0] > c.market.peak.t && p[1] < c.market.peak.mcap * 0.2);
  const keyEnd = c.market.bursts.length ? Math.max(...c.market.bursts.map(b => b.end)) : (broke ? broke[0] : c.market.peak.t);
  const focusEnd = Math.min(end, keyEnd + Math.max(900, (keyEnd - start) * 0.25));
  const views = [{ label: 'Launch to crash', x0: start, x1: focusEnd }, { label: 'Whole window', x0: start, x1: end }];
  const wrap = h('div', { class: 'chart-wrap' });
  const toggle = h('div', { class: 'filters' });
  let cur = 0;
  const draw = () => {
    toggle.replaceChildren(...views.map((v, i) => h('button', { type: 'button', class: i === cur ? 'on' : '', onclick: () => { cur = i; draw(); } }, v.label)));
    wrap.replaceChildren(...drawMarket(c, views[cur].x0, views[cur].x1));
  };
  draw();
  const list = h('ol', { class: 'events' }, c.events.map((e, i) => h('li', {}, h('span', { class: 'num' }, String(i + 1)), h('span', {}, h('span', { class: 'muted' }, `${utc(e.t)} UTC `), e.sig ? txLink(e.sig, e.label) : e.label))));
  return h('div', {}, focusEnd < end - 600 ? toggle : null, wrap, list);
}
function drawMarket(c, x0, x1) {
  const pts = c.market.series.filter(p => p[0] >= x0 - 60 && p[0] <= x1);
  const W = 1100, H = 320, VH = 90, L = 64, R = 16, B = 26;
  const xs = t => L + (t - x0) / (x1 - x0) * (W - L - R);
  // marker rows: each event goes to the first row where it keeps 17 px from the previous chip
  const lastX = [], rowOf = new Map();
  c.events.forEach((e, i) => {
    if (e.t < x0 || e.t > x1) return;
    const x = xs(e.t); let r = 0;
    while (lastX[r] != null && x - lastX[r] < 17) r++;
    lastX[r] = x; rowOf.set(i, r);
  });
  const T = 16 + Math.max(1, lastX.length) * 15;
  const ymax = Math.max(...pts.map(p => p[1])) * 1.08 || 1;
  const ys = v => T + (1 - v / ymax) * (H - T - B);
  const svg = s('svg', { viewBox: `0 0 ${W} ${H + VH + 20}`, width: '100%', role: 'img', 'aria-label': 'Market cap over time with key events' });
  for (const v of niceTicks(ymax, 4)) {
    svg.append(s('line', { x1: L, x2: W - R, y1: ys(v), y2: ys(v), stroke: v === 0 ? 'var(--axis)' : 'var(--grid)', 'stroke-width': 1 }));
    svg.append(s('text', { x: L - 8, y: ys(v) + 4, 'text-anchor': 'end' }, fmtUsd(v)));
  }
  const step = niceTimeStep((x1 - x0) / 7);
  for (let t = Math.ceil(x0 / step) * step; t <= x1; t += step) svg.append(s('text', { x: xs(t), y: H - 8, 'text-anchor': 'middle' }, utc(t).slice(0, 5)));
  for (const [i, row] of rowOf) {
    const x = xs(c.events[i].t), cy = 10 + row * 15;
    svg.append(s('line', { x1: x, x2: x, y1: cy + 7, y2: H - B, stroke: 'var(--axis)', 'stroke-dasharray': '3 3' }));
    svg.append(s('circle', { cx: x, cy, r: 7, fill: 'var(--surface-2)', stroke: 'var(--ink-2)' }));
    svg.append(s('text', { x, y: cy + 3.5, 'text-anchor': 'middle', class: 'ink', 'font-size': 9 }, String(i + 1)));
  }
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${xs(p[0]).toFixed(1)},${ys(p[1]).toFixed(1)}`).join('');
  svg.append(s('path', { d, fill: 'none', stroke: 'var(--s1)', 'stroke-width': 2, 'stroke-linejoin': 'round' }));
  // volume mini chart
  const vmax = Math.max(...pts.map(p => p[2])) || 1;
  const vy0 = H + 14, vH = VH - 10;
  svg.append(s('text', { x: L - 8, y: vy0 + 10, 'text-anchor': 'end' }, fmtUsd(vmax)));
  svg.append(s('text', { x: L, y: vy0 - 2 }, 'Volume per minute (all trades)'));
  svg.append(s('line', { x1: L, x2: W - R, y1: vy0 + vH, y2: vy0 + vH, stroke: 'var(--axis)' }));
  const bw = Math.max(1, (W - L - R) / ((x1 - x0) / 60) - 1);
  for (const p of pts) { const hgt = p[2] / vmax * vH; if (hgt > 0.3) svg.append(s('rect', { x: xs(p[0]), y: vy0 + vH - hgt, width: bw, height: hgt, fill: 'var(--s1)', opacity: 0.55 })); }
  // hover layer: crosshair and tooltip
  const cross = s('line', { y1: T, y2: H - B, stroke: 'var(--ink-2)', visibility: 'hidden' });
  const dot = s('circle', { r: 4.5, fill: 'var(--s1)', stroke: 'var(--surface)', 'stroke-width': 2, visibility: 'hidden' });
  const hit = s('rect', { x: L, y: 0, width: W - L - R, height: H + VH, fill: 'transparent' });
  svg.append(cross, dot, hit);
  const tip = h('div', { class: 'tooltip' });
  hit.addEventListener('mousemove', ev => {
    const r = svg.getBoundingClientRect();
    const t = x0 + ((ev.clientX - r.left) / r.width * W - L) / (W - L - R) * (x1 - x0);
    let best = pts[0]; for (const p of pts) if (Math.abs(p[0] - t) < Math.abs(best[0] - t)) best = p;
    const x = xs(best[0]);
    cross.setAttribute('x1', x); cross.setAttribute('x2', x); cross.setAttribute('visibility', 'visible');
    dot.setAttribute('cx', x); dot.setAttribute('cy', ys(best[1])); dot.setAttribute('visibility', 'visible');
    tip.replaceChildren(h('b', {}, `${utc(best[0]).slice(0, 5)} UTC`), h('br'), `Market cap ${fmtUsd(best[1])}`, h('br'), `Volume ${fmtUsd(best[2])}`);
    tip.style.display = 'block';
    const px = x / W * r.width;
    tip.style.left = Math.min(px + 12, r.width - 170) + 'px';
    tip.style.top = (ys(best[1]) / (H + VH + 20) * r.height + 8) + 'px';
  });
  hit.addEventListener('mouseleave', () => { tip.style.display = 'none'; cross.setAttribute('visibility', 'hidden'); dot.setAttribute('visibility', 'hidden'); });
  return [svg, tip];
}
function niceTicks(max, n) {
  const raw = max / n, mag = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= raw);
  const out = []; for (let v = 0; v <= max; v += step) out.push(v); return out;
}
function niceTimeStep(sec) { return [60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 21600, 43200, 86400].find(s => s >= sec) || 86400; }

// ---------- money flow: grouped bars per wallet role ----------
function flowChart(c, g) {
  const bucketOf = w => { const r = c.wallets[w]?.roles || []; return r.includes('dev') ? 'Dev wallet' : r.includes('dumper') ? 'Dump sellers' : (r.includes('early') || r.includes('first_slots')) ? 'Launch buyers' : 'Other group wallets'; };
  const order = ['Dev wallet', 'Launch buyers', 'Dump sellers', 'Other group wallets'];
  const B = Object.fromEntries(order.map(k => [k, { wallets: 0, funded: 0, net: 0, returned: 0 }]));
  for (const w of g.members) {
    const b = B[bucketOf(w)], wl = c.wallets[w];
    b.wallets++; b.funded += wl?.funding?.main?.sol || 0; b.net += wl?.trades?.netSol || 0;
  }
  for (const r of g.returned) B[bucketOf(r.w)].returned += r.sol;
  if (g.devIn) B['Dev wallet'].net += g.feeSol;
  const rows = order.filter(k => B[k].wallets);
  const measures = [['funded', 'SOL received from the funder', 'var(--s1)'], ['net', 'Net SOL from trading (plus creator fees for the dev)', 'var(--s2)'], ['returned', 'SOL sent back to the funder', 'var(--s3)']];
  const max = Math.max(1, ...rows.flatMap(k => measures.map(m => Math.abs(B[k][m[0]]))));
  const W = 1100, rowH = 74, L = 170, R = 150, svgH = rows.length * rowH + 10;
  const svg = s('svg', { viewBox: `0 0 ${W} ${svgH}`, width: '100%', role: 'img', 'aria-label': 'SOL funded, earned and returned per wallet role' });
  const x0 = L + (W - L - R) * 0.0, sx = v => Math.abs(v) / max * (W - L - R);
  rows.forEach((k, i) => {
    const y = i * rowH + 8;
    svg.append(s('text', { x: 0, y: y + 22, class: 'ink', 'font-size': 13 }, k));
    svg.append(s('text', { x: 0, y: y + 40 }, `${B[k].wallets} wallet${B[k].wallets > 1 ? 's' : ''}`));
    measures.forEach(([key, , color], j) => {
      const v = B[k][key], bw = Math.max(2, sx(v)), by = y + j * 20;
      svg.append(s('rect', { x: x0, y: by, width: bw, height: 16, rx: 4, fill: color, opacity: v < 0 ? 0.45 : 1 }));
      svg.append(s('text', { x: x0 + bw + 6, y: by + 12, class: 'ink' }, `${v < 0 ? 'minus ' : ''}${fmtSol(Math.abs(v))}`));
    });
  });
  svg.append(s('line', { x1: x0, x2: x0, y1: 0, y2: svgH, stroke: 'var(--axis)' }));
  return h('div', {},
    h('div', { class: 'legend' }, measures.map(([, label, color]) => h('span', {}, h('i', { style: `background:${color}` }), label))),
    svg,
    h('p', { class: 'muted small' }, `Funder: `, acct(g.head), g.headActivity ? ` (${fmtNum(g.headActivity.n)} transactions in the ${dur(g.headActivity.spanSec)} before it first funded the group${g.headBusy ? ', a very busy address' : ''})` : '', `. Net trading counts SOL-paired trades only.`));
}

// ---------- tables ----------
function sortableTable(cols, rows, { page = Infinity } = {}) {
  let key = null, dir = -1, shown = page;
  const tbody = h('tbody');
  const more = h('div', { class: 'more' });
  const render = () => {
    const r = key == null ? rows : rows.slice().sort((a, b) => { const x = cols[key].sort(a), y = cols[key].sort(b); return (x > y ? 1 : x < y ? -1 : 0) * dir; });
    tbody.replaceChildren(...r.slice(0, shown).map(row => h('tr', {}, cols.map(c => h('td', { class: c.num ? 'n' : null }, c.cell(row))))));
    const left = r.length - Math.min(shown, r.length);
    more.replaceChildren(left > 0 ? h('button', { class: 'btn ghost', type: 'button', onclick: () => { shown += page; render(); } }, `Show ${Math.min(page, left)} more (${left} not shown)`) : '');
  };
  const thead = h('thead', {}, h('tr', {}, cols.map((c, i) => h('th', { class: c.num ? 'n' : null, onclick: c.sort ? () => { dir = key === i ? -dir : -1; key = i; render(); } : null }, c.label))));
  render();
  return h('div', {}, h('div', { class: 'table-wrap' }, h('table', {}, thead, tbody)), more);
}

function groupsTable(c) {
  if (!c.groups.length) return h('p', { class: 'muted' }, 'No two traced wallets shared a funding source.');
  return sortableTable([
    { label: 'Group', cell: g => g.id },
    { label: 'Evidence', cell: g => badge(g.level), sort: g => g.level },
    { label: 'Funding source', cell: g => acct(g.head) },
    { label: 'Wallets', num: true, cell: g => fmtNum(g.members.length), sort: g => g.members.length },
    { label: 'Roles', cell: g => Object.entries(g.roleCount).filter(([, v]) => v).map(([k, v]) => h('span', { class: 'tag' }, `${ROLE_TEXT[k]} ${v}`)) },
    { label: 'Via relays', num: true, cell: g => fmtNum(g.relayFunded), sort: g => g.relayFunded },
    { label: 'Sent back', num: true, cell: g => fmtNum(g.returned.length), sort: g => g.returned.length },
    { label: 'Net SOL', num: true, cell: g => fmtSol(g.totalTakeSol), sort: g => g.totalTakeSol },
  ], c.groups);
}

function walletsTable(c) {
  const all = Object.entries(c.wallets).map(([w, v]) => ({ w, ...v }));
  const roles = ['all', ...Object.keys(ROLE_TEXT).filter(r => all.some(x => x.roles.includes(r)))];
  let current = 'all';
  const holder = h('div');
  const filters = h('div', { class: 'filters' });
  const draw = () => {
    filters.replaceChildren(...roles.map(r => h('button', { class: r === current ? 'on' : '', type: 'button', onclick: () => { current = r; draw(); } }, r === 'all' ? `All (${all.length})` : `${ROLE_TEXT[r]} (${all.filter(x => x.roles.includes(r)).length})`)));
    const rows = current === 'all' ? all : all.filter(x => x.roles.includes(current));
    holder.replaceChildren(sortableTable([
      { label: 'Wallet', cell: r => acct(r.w) },
      { label: 'Roles', cell: r => r.roles.map(x => h('span', { class: 'tag' }, ROLE_TEXT[x])) },
      { label: 'Group', cell: r => r.group || '', sort: r => r.group || '' },
      { label: 'First buy', cell: r => r.trades.firstBuy ? txLink(r.trades.firstBuy.sig, utc(r.trades.firstBuy.t)) : '', sort: r => r.trades.firstBuy?.t || 0 },
      { label: 'SOL spent', num: true, cell: r => fmtSol(r.trades.solIn), sort: r => r.trades.solIn },
      { label: 'SOL received', num: true, cell: r => fmtSol(r.trades.solOut), sort: r => r.trades.solOut },
      { label: 'Funded by', cell: r => fundedCell(r.funding) },
      { label: 'Funded before buy', num: true, cell: r => r.funding?.main ? dur(r.funding.main.lagToBuy) : '', sort: r => r.funding?.main?.lagToBuy ?? 1e12 },
      { label: 'Sent SOL to', cell: r => sentCell(r.sweep) },
    ], rows, { page: 40 }));
  };
  draw();
  return h('div', {}, filters, holder);
}
function fundedCell(f) {
  if (!f) return h('span', { class: 'muted' }, 'not traced');
  if (!f.main) return h('span', { class: 'muted' }, f.fullHistory ? 'no SOL inflow found' : 'older wallet, no recent inflow');
  const m = f.main;
  return h('span', {}, txLink(m.sig, fmtSol(m.sol)), ' from ', acct(m.source), m.relays.length ? h('span', { class: 'tag', title: m.relays.map(r => r.relay).join(' > ') }, `via ${m.relays.length} relay${m.relays.length > 1 ? 's' : ''}`) : null);
}
function sentCell(sw) {
  if (!sw || !sw.outs?.length) return '';
  const o = sw.outs[0];
  return h('span', {}, txLink(o.sig, fmtSol(o.sol)), ' to ', acct(o.dest), o.relays.length ? h('span', { class: 'tag' }, `via ${o.relays.length} relay${o.relays.length > 1 ? 's' : ''}`) : null);
}

function methodBlock(c) {
  const dq = c.dataQuality, u = c.usage;
  return h('div', { class: 'grid', style: 'gap:12px' },
    h('div', { class: 'card small' },
      h('h3', {}, 'How this case was built'),
      h('p', { class: 'muted' }, `1. CoinGecko API: token, pools, launchpad info and all ${fmtNum(c.window.trades)} trades from launch for ${c.window.hours} h (trades/range with include_anomalous=true; ${fmtNum(dq.anomalousTrades)} trades are flagged anomalous and would be missing otherwise).`),
      h('p', { class: 'muted' }, `2. Ledger: buy or sell is read from the token addresses, SOL only from SOL pairs; a second counts as a dump when at least 5 wallets sold in it, far above the usual busiest seconds, and the price fell at least 20% across it.`),
      h('p', { class: 'muted' }, `3. Solana RPC: for ${fmtNum(Object.keys(c.wallets).length)} wallets (dev, first-slot buyers, biggest launch buyers, dump sellers, top earners, biggest buyers and a random sample of small wallets) the SOL that arrived right before the first buy is traced back through pass-through relay wallets (a wallet that received the same amount minutes before passing it on), and the SOL that left after the last sell is traced forward the same way.`),
      h('p', { class: 'muted' }, `4. Evidence rules: "proven" needs at least 3 wallets funded through relays and at least 3 that sent SOL back to the same addresses (or the dev funded by the source and sending its SOL back). "Likely" needs relays, a funding burst, or many wallets funded by one ordinary wallet. A shared funder alone is "weak", because exchanges fund many unrelated wallets.`),
      h('p', { class: 'muted' }, `This run: ${fmtNum(u.coingeckoCalls)} CoinGecko calls, ${fmtNum(u.rpcCalls)} RPC calls (${u.rpcMode} mode), ${dur(u.seconds)}. Re-running a case reuses cached transactions.`)),
    h('div', { class: 'card small' }, h('h3', {}, 'What this cannot show'), h('ul', { class: 'limits' }, c.limits.map(l => h('li', {}, l)))));
}

function demoNote() {
  const box = document.getElementById('demo-note');
  if (!box || !DEMO) return;
  box.replaceChildren(h('div', { class: 'card demo-note' },
    h('b', {}, 'Public demo. '),
    'This site serves cases the agent has already investigated. A new token takes 10 to 30 minutes of CoinGecko and Solana RPC work, so new investigations, watch mode and the MCP server run on the self-hosted version: ',
    h('a', { href: DEMO.repo, target: '_blank', rel: 'noopener' }, 'source and setup on GitHub'), '.'));
}
refreshStatus().then(() => { route(); setInterval(refreshStatus, 20000); });
new MutationObserver(demoNote).observe($app, { childList: true });
