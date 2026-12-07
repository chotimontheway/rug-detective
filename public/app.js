// Rug Detective web app: home, case file, job progress and the agent page.
// Plain ES modules, no build step. All data comes from /api and is inserted as text, never as HTML.
import { h, txLink, acct, who, extLink, richText, badge, stamp, copyButton, tokenImage, onWidth } from './dom.js';
import * as L from './lib.js';
import { timeline, moneyFlow, sparkline } from './charts.js';

// Link to the demo film; the link stays hidden while this is empty.
const VIDEO_URL = '';

const $app = document.getElementById('app');
const EXAMPLES = [
  ['pup', 'FyGDTJSS1U6F3kgiAxZZAppF1XyzoByg4gTPMcADpump'],
  ['PLATO', 'DpcJdsauLci4kakFX5E5C7bisptCoMVmpch3weJFpump'],
  ['TWIN', 'G5qsRcW6wXui5gj1SRYZ7JsTTzfb4pjCEVuFbsnDpump'],
];
const { fmtNum, fmtSol, fmtUsd, fmtPct } = L;

// API
async function api(path, opts = {}) {
  let r;
  try { r = await fetch(path, opts); }
  catch { throw Object.assign(new Error('The server could not be reached. Check the connection and try again.'), { status: 0 }); }
  const text = await r.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  if (!r.ok) throw Object.assign(new Error((json && json.error) || `The server answered ${r.status}.`), { status: r.status });
  if (json == null) throw Object.assign(new Error('The server sent an answer this page cannot read.'), { status: r.status });
  return opts.raw ? { json, text } : json;
}

// Routing and page lifecycle
let pageToken = 0, rendered = '';
const leaving = [];
const onLeave = fn => leaving.push(fn);
const stale = tk => tk !== pageToken;

function route() {
  rendered = location.pathname + location.search;
  for (const fn of leaving.splice(0)) { try { fn(); } catch { /* page already gone */ } }
  const tk = ++pageToken;
  const p = location.pathname;
  let m;
  let page = 'home';
  if ((m = p.match(/^\/case\/([1-9A-HJ-NP-Za-km-z]{32,44})\/?$/))) { page = 'case'; showCase(m[1], tk); }
  else if ((m = p.match(/^\/job\/([0-9a-fA-F-]{36})\/?$/))) { page = 'job'; showJob(m[1], new URLSearchParams(location.search).get('mint'), tk); }
  else if (/^\/agent\/?$/.test(p)) { page = 'agent'; showAgent(tk); }
  else if (/^\/(index\.html)?$/.test(p)) showHome(tk);
  else { page = 'missing'; notFound(p); }
  document.body.dataset.route = page;
  for (const a of document.querySelectorAll('.site-nav a[data-nav]')) {
    const href = a.getAttribute('href');
    const on = (href === '/agent' && page === 'agent') || (href === '/' && (page === 'home' || page === 'case'));
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
}
function go(path, { replace = false } = {}) {
  history[replace ? 'replaceState' : 'pushState'](null, '', path);
  route();
  window.scrollTo(0, 0);
}
window.addEventListener('popstate', () => { if (location.pathname + location.search !== rendered) route(); });
document.addEventListener('click', e => {
  const a = e.target.closest('a[data-nav]');
  if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  go(a.getAttribute('href'));
});

// Notices and investigations
function notice(text, kind = 'error') {
  document.querySelector('.notice')?.remove();
  const box = h('div', { class: `notice ${kind}`, role: kind === 'error' ? 'alert' : 'status' },
    h('p', {}, text),
    h('button', { type: 'button', class: 'notice-close', 'aria-label': 'Dismiss this message', onclick: () => box.remove() }, 'Close'));
  $app.prepend(box);
  box.scrollIntoView({ block: 'nearest' });
}

async function startInvestigation(raw) {
  const mint = String(raw || '').trim();
  if (!mint) return notice('Paste a Solana token address first.');
  if (!L.isAddress(mint)) return notice('That is not a Solana token address. A token address has 32 to 44 letters and digits.');
  try {
    const r = await api('/api/investigate', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mint }) });
    if (r.status === 'cached') return go(`/case/${mint}`);
    if (r.id) return go(`/job/${r.id}?mint=${encodeURIComponent(r.mint || mint)}`);
    notice('The server did not start an investigation.');
  } catch (err) { notice(err.message); }
}
document.getElementById('top-search').addEventListener('submit', e => {
  e.preventDefault();
  startInvestigation(document.getElementById('top-mint').value);
});

// Agent status (header chip)
let STATUS = null, AGENT = null, agentMissing = false, statusDone = false;
const isDemo = () => !!(STATUS && STATUS.demo);
// panels on the current page that redraw when a slow status answer arrives after the first render
const statusWatchers = new Set();
function watchStatus(fn) { statusWatchers.add(fn); onLeave(() => statusWatchers.delete(fn)); }
function statusChanged() {
  statusDone = true;
  renderChip();
  for (const fn of [...statusWatchers]) { try { fn(); } catch (err) { console.error(err); } }
}
// the status first (fast); the agent log after it, except on the static demo, which has no agent route
let statusArrived = null;
const statusReady = new Promise(resolve => { statusArrived = resolve; }); // the first /api/status answer (or its failure)
async function refreshStatus() {
  try { STATUS = await api('/api/status'); } catch { /* keep the last answer */ }
  statusChanged();
  statusArrived();
  if (isDemo()) agentMissing = true;
  if (agentMissing) return;
  try { const a = await api('/api/agent'); if (a) { AGENT = a; statusChanged(); } }
  catch (err) { if (err.status === 404 || err.status === 405) agentMissing = true; }
}
function renderChip() {
  const chip = document.getElementById('agent-chip');
  if (!chip) return;
  const t = L.agentChipText({ status: STATUS, agent: AGENT, nowSec: Date.now() / 1000 });
  chip.querySelector('.chip-text').textContent = t.text;
  chip.classList.toggle('live', t.live);
  chip.hidden = false;
}

// Shared bits
const loading = text => h('div', { class: 'loading', role: 'status' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), text);
function section(id, title, content, sub) {
  return h('section', { id: `sec-${id}`, class: 'sec', 'aria-labelledby': `h-${id}` },
    h('div', { class: 'sec-head' }, h('h2', { id: `h-${id}`, tabindex: '-1' }, title), sub ? h('p', { class: 'sec-sub' }, sub) : null),
    content);
}
// role tags of a wallet; a traced wallet with no role left says so (it lost its role when the trades sent
// for other wallets were moved to their owners)
function roleTags(roles, relayed) {
  const list = Array.isArray(roles) ? roles.filter(Boolean) : [];
  const out = list.length
    ? list.map(r => h('span', { class: `tag${r === 'relayer' ? ' relayer' : ''}`, title: L.ROLE_HELP[r] || null }, L.roleLabel(r)))
    : [h('span', { class: 'muted no-role', title: L.NO_ROLE_HELP }, L.NO_ROLE_TEXT)];
  const rn = L.relayNote(relayed);
  if (rn) out.push(h('span', { class: 'tag relay-note', title: rn.help }, rn.text));
  // a space between tags, so copied or read-aloud roles never run together
  return out.flatMap((el, i) => (i ? [' ', el] : [el]));
}
// who each address is in a case (dev, funder, group, label), computed once per case object
const ROLES = new WeakMap();
const rolesOf = c => { if (!ROLES.has(c)) ROLES.set(c, L.walletRoles(c)); return ROLES.get(c); };
// smooth scrolling only when the visitor has not asked for reduced motion
const scrollMode = () => (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');
// scroll to a case page section and move the focus to its heading
function goSection(id) {
  const el = document.getElementById(`sec-${id}`);
  if (!el) return;
  el.scrollIntoView({ behavior: scrollMode(), block: 'start' });
  el.querySelector('h1, h2')?.focus({ preventScroll: true });
}
const solscanToken = m => `https://solscan.io/token/${m}`;
const geckoToken = m => `https://www.geckoterminal.com/solana/tokens/${m}`;
function demoNote() {
  return h('div', { class: 'card demo-note' },
    h('p', {}, h('b', {}, 'Public demo. '), 'This site serves the cases the agent has already investigated. A new investigation takes about 4 to 6 minutes with a Helius key (30 to 100 minutes on public RPC), so new investigations, watch mode and the MCP server run on the self-hosted version: ',
      extLink(L.REPO, 'source and setup on GitHub'), '.'));
}

// The stamp a case wears (L.stampInfo): its level, or the neutral tie variant (PROVEN TIE, LIKELY TIE)
// when fewer than 3 of its group sold in the crash. item is a full case file or a case list item.
function caseStamp(item, opts = {}) {
  const s = L.stampInfo(item);
  const el = stamp(s.key, { ...opts, label: s.help });
  if (s.variant) { el.classList.add(`st-${s.variant}`); el.textContent = s.text; }
  return el;
}
// A card's verdict: the headline of the label (L.verdictParts), then its short notes (L.cardNotes: that
// other groups sold in the crash, what a signal or no-group label says of the groups, or a tie's rule).
// The whole label stays in the headline's tooltip and on the case page.
function cardVerdict(item, cls) {
  const text = String((item && item.verdict && item.verdict.label) || '');
  const p = L.verdictParts(text);
  const notes = L.cardNotes(item);
  // the headline ends with a full stop when lines follow it, so it never runs into the first one
  const head = notes.length && p.head && !/[.!?]$/.test(p.head) ? `${p.head}.` : p.head;
  return [h('p', { class: cls, title: p.rest.length ? text : null }, head),
    ...notes.map(line => h('p', { class: 'card-note' }, line))];
}

// a sortable table: sortable headers are buttons with aria-sort and an arrow; the first column sticks
function sortableTable(cols, rows, { page = Infinity, label = 'Table', sticky = true } = {}) {
  let key = null, dir = -1, shown = page;
  const tbody = h('tbody');
  const more = h('div', { class: 'more' });
  const ths = cols.map((col, i) => {
    if (!col.sort) return h('th', { scope: 'col', class: col.num ? 'n' : null }, col.label);
    const arrow = h('span', { class: 'arrow', 'aria-hidden': 'true' }, '↕');
    const btn = h('button', { type: 'button', class: 'sort' }, col.label, arrow);
    btn.addEventListener('click', () => { dir = key === i ? -dir : (col.num ? -1 : 1); key = i; render(); });
    return h('th', { scope: 'col', class: col.num ? 'n' : null, 'aria-sort': 'none' }, btn);
  });
  function render() {
    ths.forEach((th, i) => {
      if (!cols[i].sort) return;
      const on = key === i;
      th.setAttribute('aria-sort', on ? (dir > 0 ? 'ascending' : 'descending') : 'none');
      th.querySelector('.arrow').textContent = on ? (dir > 0 ? '▲' : '▼') : '↕';
    });
    const list = key == null ? rows : rows.slice().sort((a, b) => {
      const x = cols[key].sort(a), y = cols[key].sort(b);
      const ex = x === '' || x == null, ey = y === '' || y == null;
      if (ex !== ey) return ex ? 1 : -1; // empty cells last in both directions
      return (x > y ? 1 : x < y ? -1 : 0) * dir;
    });
    tbody.replaceChildren(...list.slice(0, shown).map(r => h('tr', {}, cols.map((col, j) => h(j === 0 ? 'th' : 'td', { scope: j === 0 ? 'row' : null, class: [col.num ? 'n' : '', col.wrap ? 'wrap' : ''].filter(Boolean).join(' ') || null }, col.cell(r))))));
    const left = list.length - Math.min(shown, list.length);
    more.replaceChildren(left > 0 ? h('button', { class: 'btn ghost', type: 'button', onclick: () => { shown = Infinity; render(); } }, `Show all ${fmtNum(list.length)}`) : '');
  }
  const wrap = h('div', { class: `table-wrap${sticky ? ' sticky-first' : ''}`, role: 'region', 'aria-label': label, tabindex: '0' },
    h('table', {}, h('caption', { class: 'sr-only' }, label), h('thead', {}, h('tr', {}, ths)), tbody));
  // a hint only when the table is wider than its box
  const hint = h('p', { class: 'scroll-hint', hidden: true }, 'Scroll the table sideways to see every column.');
  const fit = () => { hint.hidden = !(wrap.scrollWidth > wrap.clientWidth + 1); };
  render();
  onWidth(wrap, fit);
  wrap.addEventListener('click', () => requestAnimationFrame(fit)); // sorting can change column widths
  more.addEventListener('click', () => requestAnimationFrame(fit));
  return h('div', { class: 'table-block' }, hint, wrap, more);
}

// Home
async function showHome(tk) {
  document.title = 'Rug Detective: an AI agent that investigates Solana token crashes';
  const input = h('input', { id: 'mint', name: 'mint', placeholder: 'Paste a Solana token address', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Solana token address' });
  const form = h('form', { id: 'search', class: 'hero-search', role: 'search', onsubmit: e => { e.preventDefault(); startInvestigation(input.value); } },
    input, h('button', { class: 'btn', type: 'submit' }, 'Investigate'));
  const examples = h('div', { class: 'examples' }, h('span', { class: 'ex-label' }, 'Try a solved case:'),
    EXAMPLES.map(([name, mint]) => h('button', { type: 'button', class: 'chip', 'aria-label': `Fill in the ${name} token address`, onclick: () => { input.value = mint; input.focus(); } }, name)));
  const heroCase = h('aside', { class: 'card hero-case', 'aria-label': 'Featured case file' },
    h('div', { class: 'folder-tab' }, h('span', {}, 'Featured case file')),
    loading('Opening the strongest case on file...'));
  const hero = h('section', { class: 'hero' },
    h('div', { class: 'hero-main' },
      h('p', { class: 'eyebrow' }, 'Solana token forensics'),
      h('h1', {}, 'An AI agent that investigates Solana token crashes and links every wallet tie to its transaction.'),
      h('p', { class: 'lede' }, 'Paste a token address. The agent pulls every trade from the CoinGecko API, traces on Solana who funded the dev, the launch buyers and the dump sellers, follows the SOL back out, and grades only what the transactions prove.'),
      form, examples,
      h('ul', { class: 'proof-points' },
        h('li', {}, h('b', {}, 'Every trade'), ' from the CoinGecko API, including the ones it hides as anomalous'),
        h('li', {}, h('b', {}, 'Every on-chain claim'), ' links to its Solana transaction'),
        h('li', {}, h('b', {}, 'Strict levels:'), ' proven, likely, signal, or no group; a TIE stamp marks tied wallets that are not named as the cause of the crash'))),
    heroCase);
  // the agent's status as a slim strip under the hero
  const agentStrip = h('section', { class: 'agent-strip', 'aria-labelledby': 'ap-title' },
    h('div', { class: 'strip-head' }, h('span', { class: 'pulse', 'aria-hidden': 'true' }), h('h2', { id: 'ap-title' }, 'The agent at work')),
    h('div', { class: 'ap-body' }, loading('Reading the agent log...')));
  const stats = h('section', { class: 'stats', 'aria-label': 'Case statistics' });
  const filters = h('div', { class: 'filters', role: 'group', 'aria-label': 'Filter cases by verdict' });
  const grid = h('div', { class: 'case-grid' }, loading('Loading cases...'));
  // what a tie stamp means, under the heading, once the list holds a tie
  const legend = h('p', { class: 'stamp-legend', hidden: true });
  const demoSlot = h('div', {}, isDemo() ? demoNote() : null);
  watchStatus(() => {
    renderAgentPanel(agentStrip.querySelector('.ap-body'));
    if (isDemo() && !demoSlot.firstChild) demoSlot.append(demoNote());
  });
  $app.replaceChildren(
    hero,
    agentStrip,
    demoSlot,
    stats,
    h('section', { class: 'cases-sec', 'aria-labelledby': 'h-cases' }, h('div', { class: 'sec-head row' }, h('h2', { id: 'h-cases' }, 'Case files'), filters), legend, grid),
    howItWorks());
  renderAgentPanel(agentStrip.querySelector('.ap-body'));
  let list;
  const noHeroCase = () => { heroCase.remove(); hero.classList.add('solo'); };
  try { list = await api('/api/cases'); }
  catch (err) { if (!stale(tk)) { grid.replaceChildren(h('p', { class: 'error' }, err.message)); noHeroCase(); } return; }
  if (stale(tk)) return;
  if (!Array.isArray(list) || !list.length) { grid.replaceChildren(h('p', { class: 'muted' }, 'No cases yet. Paste a token address above.')); noHeroCase(); return; }
  renderStats(stats, list);
  renderGrid(grid, filters, list, legend);
  const top = L.pickFeatured(list);
  if (top) renderHeroCase(heroCase, top, tk, noHeroCase); else noHeroCase();
}

function renderAgentPanel(body) {
  if (!statusDone) return; // keep the loading line until the first status answer
  const now = Date.now() / 1000;
  const watch = (AGENT && AGENT.watch) || (STATUS && STATUS.watch) || null;
  // the green pulse only while watch mode is really on
  body.closest('.agent-strip')?.classList.toggle('idle', !(watch && watch.enabled) || (isDemo() && !AGENT));
  const out = [];
  const row = (k, ...v) => h('div', { class: 'ap-row' }, h('dt', {}, k), h('dd', {}, ...v));
  if (isDemo() && !AGENT) {
    out.push(h('p', { class: 'ap-text' }, 'This public demo serves the cases the agent already investigated. On the self-hosted server, watch mode scans CoinGecko for crashed pump.fun pools on a timer and opens the steepest crash on its own; with an agent wallet set, it also writes each finished case to Solana as a seal.'));
    out.push(h('p', { class: 'ap-links' }, h('a', { href: '/agent', 'data-nav': '' }, 'What the agent does'), ' · ', extLink(L.REPO, 'Run it yourself')));
    return body.replaceChildren(...out);
  }
  if (!watch) {
    out.push(h('p', { class: 'muted ap-text' }, STATUS ? 'Watch mode has not reported yet.' : 'The agent status is not available right now.'));
    out.push(h('p', { class: 'ap-links' }, h('a', { href: '/agent', 'data-nav': '' }, 'Open the agent log')));
    return body.replaceChildren(...out);
  }
  const dl = h('dl', { class: 'ap-list' });
  dl.append(row('Watch mode', watch.enabled ? `on${L.isFiniteNumber(watch.intervalMin) ? `, a scan every ${watch.intervalMin} min` : ''}` : 'off'));
  const last = L.runSummary(L.sortRunsNewest(watch.lastRuns)[0]);
  if (last) {
    dl.append(row('Last scan', `${L.utcStamp(last.t)}${last.t ? ` (${L.agoText(now - last.t)})` : ''}`));
    const counted = L.runCountText(last);
    if (counted) dl.append(row('Pools', counted));
    if (last.opened.length) {
      dl.append(row('Opened', ...last.opened.slice(0, 2).map((o, i) => h('span', { class: 'ap-pick' }, i ? h('br') : null,
        h('b', {}, (o.name || '').replace(/ \/ SOL$/, '') || o.mint || 'a token'),
        o.reason ? `: ${o.reason}` : L.isFiniteNumber(o.change24h) ? `: ${fmtPct(o.change24h)} in 24 h` : ''))));
    } else if (!last.error) dl.append(row('Opened', 'nothing new in that scan'));
    if (last.control) dl.append(row('Control pick', h('b', {}, (last.control.name || '').replace(/ \/ SOL$/, '')), last.control.reason ? `: ${last.control.reason}` : ''));
    if (last.error) dl.append(row('Note', `the scan stopped: ${last.error}`));
  } else dl.append(row('Last scan', 'no scan has run yet'));
  const next = L.nextScanSec(watch, now);
  if (next) dl.append(row('Next scan', `${L.utcStamp(next)}`));
  out.push(dl, h('p', { class: 'ap-links' }, h('a', { href: '/agent', 'data-nav': '' }, 'Open the agent log and its decisions')));
  body.replaceChildren(...out);
}

// counted by the stamp each card wears, the same rule as the filter chips (Pois is "not a crash" in both)
const STAMP_WORD = { proven: 'proven', likely: 'likely', signal: 'signal', none: 'no group', inconclusive: 'inconclusive', notcrash: 'not a crash' };
// how many of a level's cases wear the tie stamp, in words: "7 of them ties", "1 of them a tie"
const tiesText = n => `${fmtNum(n)} of them ${n === 1 ? 'a tie' : 'ties'}`;
function renderStats(box, list) {
  const st = L.caseStats(list);
  const cell = (key, n, label, sub) => h('div', { class: `stat sc-${key}` }, h('span', { class: 'stat-n' }, fmtNum(n)),
    h('span', { class: 'stat-k' }, key !== 'total' && key !== 'watch' ? h('i', { class: `mk mk-${key}`, 'aria-hidden': 'true' }) : null, label),
    sub ? h('span', { class: 'stat-sub' }, sub) : null);
  const keys = L.STAMP_ORDER.filter(k => k !== 'notcrash' || st.byKey.notcrash > 0);
  box.classList.toggle('n8', keys.length === 6);
  box.replaceChildren(
    cell('total', st.total, st.total === 1 ? 'case on file' : 'cases on file'),
    ...keys.map(k => cell(k, st.byKey[k], STAMP_WORD[k], st.ties[k] ? tiesText(st.ties[k]) : null)),
    cell('watch', st.watch, 'found by the agent'));
}

// who opened a case, in words a first-time visitor can read
const sourceText = src => (src === 'watch' ? 'Found by the agent' : src === 'mcp' ? 'Requested through MCP' : 'Requested by a visitor');
// the date a card shows: when the case was first investigated, as on its case page (a list that carries
// investigatedAt), else when the case file was written
const cardDate = c => L.toSec(c.investigatedAt) ?? L.toSec(c.generatedAt);

function caseCard(c) {
  return h('a', { class: 'card case-card', href: `/case/${c.mint}`, 'data-nav': '' },
    h('div', { class: 'cc-top' }, tokenImage(c.image, c.name),
      h('div', { class: 'cc-name' }, h('span', { class: 'name' }, L.maskProfanity(c.name || 'Unknown token')), c.symbol ? h('span', { class: 'sym' }, L.maskProfanity(c.symbol)) : null),
      caseStamp(c, { small: true })),
    cardVerdict(c, 'cc-label'),
    h('p', { class: 'cc-fall' }, L.isFiniteNumber(c.drawdownPct) ? `Fell ${fmtPct(c.drawdownPct)} from a ${fmtUsd(c.peakMcap)} peak` : ''),
    h('p', { class: 'cc-foot' }, sourceText(c.source), cardDate(c) ? ` · ${L.utcDayYear(cardDate(c))}` : ''));
}

// the filters stay by level (the stamp key); a level with ties says how many, and the legend says what
// a tie stamp means, so "Proven (10)" never reads as 10 rugs beside 7 grey PROVEN TIE cards
function renderGrid(grid, filters, list, legend) {
  const keyOf = c => L.verdictKey(c.verdict);
  const keys = ['proven', 'likely', 'signal', 'none', 'inconclusive', 'notcrash'];
  const label = { proven: 'Proven', likely: 'Likely', signal: 'Signal', none: 'No group', inconclusive: 'Inconclusive', notcrash: 'Not a crash' };
  const ties = L.caseStats(list).ties;
  // the grid order (L.sortCases): cases whose group is named as the cause of the crash before the ties
  const sorted = L.sortCases(list);
  if (legend) { legend.textContent = L.STAMP_HELP.tie; legend.hidden = !(ties.proven || ties.likely); }
  let cur = 'all';
  const draw = () => {
    filters.replaceChildren(
      h('button', { type: 'button', 'aria-pressed': String(cur === 'all'), onclick: () => { cur = 'all'; draw(); } }, `All (${list.length})`),
      ...keys.filter(k => list.some(c => keyOf(c) === k)).map(k => h('button', { type: 'button', 'aria-pressed': String(cur === k), title: L.STAMP_HELP[k] || null, onclick: () => { cur = k; draw(); } },
        h('i', { class: `mk mk-${k}`, 'aria-hidden': 'true' }), `${label[k]} (${list.filter(c => keyOf(c) === k).length}${ties[k] ? `, ${fmtNum(ties[k])} ${ties[k] === 1 ? 'tie' : 'ties'}` : ''})`)));
    grid.replaceChildren(...(cur === 'all' ? sorted : sorted.filter(c => keyOf(c) === cur)).map(caseCard));
  };
  draw();
}

// The hero's right column: the strongest case as a small case file, so the first screen shows what the
// agent found (stamp), the crash (sparkline) and exhibits that open their Solana transactions.
async function renderHeroCase(box, item, tk, fail) {
  let c;
  try { c = await api(`/api/cases/${item.mint}`); } catch { if (!stale(tk)) fail(); return; }
  if (stale(tk)) return;
  const t = c.token || {};
  const g = L.operatorGroup(c);
  const nums = [];
  if (g) nums.push(['Operator wallets', fmtNum((g.members || []).length)]);
  // "up to" as a small prefix above the amount, as in the tiles, so the amount never wraps on a phone
  if (g && L.isFiniteNumber(g.totalTakeSol)) nums.push(['Group take', fmtSol(g.totalTakeSol), (L.takeBound(c, g) || {}).word || null]);
  if (L.isFiniteNumber(c.market && c.market.drawdownPct)) nums.push(['Fall from peak', fmtPct(c.market.drawdownPct)]);
  const exhibits = L.heroExhibits(c, 3);
  const peak = c.market && c.market.peak;
  box.replaceChildren(
    h('div', { class: 'folder-tab' }, h('span', {}, 'Featured case file'), h('span', { class: 'tab-src' }, sourceText(c.source))),
    h('div', { class: 'hc-head' }, tokenImage(t.image, t.name),
      h('div', { class: 'hc-id' },
        h('h2', {}, h('a', { href: `/case/${c.mint}`, 'data-nav': '' }, L.maskProfanity(t.name || 'Unknown token')), t.symbol ? h('span', { class: 'sym' }, L.maskProfanity(t.symbol)) : null),
        cardVerdict(c, 'hc-label')),
      caseStamp(c)),
    h('div', { class: 'hc-chart' }, sparkline(c),
      L.isFiniteNumber(c.market && c.market.drawdownPct) && peak && L.isFiniteNumber(peak.mcap)
        ? h('p', { class: 'hc-cap' }, `Market cap from launch to crash: fell ${fmtPct(c.market.drawdownPct)} from a ${fmtUsd(peak.mcap)} peak.`) : null),
    nums.length ? h('dl', { class: 'hc-nums' }, nums.map(([k, v, pre]) => h('div', {}, h('dt', {}, k), h('dd', {}, pre ? h('span', { class: 'hc-pre' }, `${pre} `) : null, v)))) : null,
    exhibits.length ? h('ol', { class: 'hc-exhibits', 'aria-label': 'Exhibits with their Solana transactions' }, exhibits.map(x => h('li', {},
      h('span', { class: 'hc-no', 'aria-hidden': 'true' }, String(x.no)),
      h('span', { class: 'hc-ex' }, h('span', { class: 'sr-only' }, `Exhibit ${x.no}: `), x.f.title || x.f.id, ' ', badge(x.lv)),
      txLink(x.ev.sig, 'transaction')))) : null,
    h('a', { class: 'btn', href: `/case/${c.mint}`, 'data-nav': '' }, 'Open the case file'));
}

function howItWorks() {
  const step = (n, title, text) => h('li', { class: 'card step' }, h('span', { class: 'step-n', 'aria-hidden': 'true' }, String(n)), h('h3', {}, title), h('p', {}, text));
  return h('section', { class: 'how', 'aria-labelledby': 'h-how' },
    h('div', { class: 'sec-head row' }, h('h2', { id: 'h-how' }, 'How the agent works'), extLink(L.README_METHOD, 'Read the full method')),
    h('ol', { class: 'steps' },
      step(1, 'Every trade', 'CoinGecko trades/range with include_anomalous=true, from launch through the crash, so the dump trades CoinGecko hides are counted.'),
      step(2, 'Follow the SOL', 'On Solana: who funded each wallet right before its first buy, through pass-through relays, and where the SOL went after the last sell.'),
      step(3, 'Strict evidence', 'A group is proven only when transactions tie its wallets directly: signed together, one Jito bundle, plain token transfers, a delegate selling for its owner, or relay funding with the SOL sent back. A shared funder alone is never enough.')));
}

// Case
async function showCase(mint, tk) {
  $app.replaceChildren(loading('Opening the case file...'));
  let res;
  try { res = await api(`/api/cases/${mint}`, { raw: true }); }
  catch (err) { if (!stale(tk)) noCase(mint, err); return; }
  if (stale(tk)) return;
  try { renderCase(res.json, res.text, tk); }
  catch (err) {
    console.error(err);
    $app.replaceChildren(h('div', { class: 'card' }, h('p', { class: 'error' }, 'This case file could not be shown.'), h('a', { href: '/', 'data-nav': '' }, 'Back to cases')));
  }
}

// a path the site has no page for: say so (a case or job link with a malformed address or id lands here)
function notFound(p) {
  document.title = 'Page not found | Rug Detective';
  const why = /^\/case\//.test(p) ? 'That case link does not hold a valid Solana token address.'
    : /^\/job\//.test(p) ? 'That investigation link does not hold a valid job id.'
      : 'There is no page at this address.';
  $app.replaceChildren(h('section', { class: 'card empty' },
    h('h1', {}, 'Page not found'),
    h('p', { class: 'muted' }, why),
    h('div', { class: 'actions' }, h('a', { class: 'btn', href: '/', 'data-nav': '' }, 'Back to cases'), h('a', { class: 'btn ghost', href: '/agent', 'data-nav': '' }, 'The agent'))));
}

function noCase(mint, err) {
  document.title = 'No case yet | Rug Detective';
  const body = err.status === 404
    ? [h('h1', {}, 'There is no case for this token yet'), h('p', { class: 'mono mint' }, mint),
      h('p', { class: 'muted' }, 'The agent can investigate it now. With a Helius key a case takes about 4 to 6 minutes (30 to 100 minutes on public RPC).'),
      h('div', { class: 'actions' }, h('button', { class: 'btn', type: 'button', onclick: () => startInvestigation(mint) }, 'Investigate this token'), h('a', { class: 'btn ghost', href: '/', 'data-nav': '' }, 'Back to cases'))]
    : [h('h1', {}, 'This case could not be opened'), h('p', { class: 'error' }, err.message), h('a', { href: '/', 'data-nav': '' }, 'Back to cases')];
  $app.replaceChildren(h('section', { class: 'card empty' }, body));
}

function renderCase(c, raw, tk) {
  const t = c.token || {};
  // the stamp word, not the whole verdict label (a signal label can run to 300 characters), with "tie"
  // when the stamp wears it ("Proven tie"), so a tab or a shared link never says more than the stamp
  const si = L.stampInfo(c);
  const word = `${STAMP_WORD[si.key] || 'case'}${si.variant === 'tie' ? ' tie' : ''}`;
  document.title = `${t.name || 'Token'} (${t.symbol || '?'}): ${word[0].toUpperCase()}${word.slice(1)} | Rug Detective`;
  const findingNo = new Map((c.findings || []).map((f, i) => [f.id, i + 1]));
  const sealSec = h('section', { id: 'sec-seal', class: 'sec', hidden: true, 'aria-labelledby': 'h-seal' });
  const parts = [
    ['verdict', 'Verdict', caseHeader(c)],
    ['seal', 'Seal', sealSec],
    ['memo', 'Memo', memoSection(c, findingNo)],
    ['numbers', 'Key numbers', tilesSection(c)],
    ['timeline', 'Timeline', timelineSection(c)],
    ['findings', 'Evidence', findingsSection(c)],
    ['money', moneyTitle(c), moneySection(c)],
    ['ties', 'Wallet ties', tiesSection(c)],
    ['wallets', 'Wallets', walletsSection(c)],
    ['method', 'Method', methodSection(c)],
  ].filter(p => p[2]);
  const nav = caseNav(parts);
  $app.replaceChildren(h('div', { class: 'case-page' }, nav, h('div', { class: 'case-main' }, parts.map(p => p[2]))));
  watchSections(nav, parts);
  loadSeals(c, raw, sealSec, nav, tk);
  loadDerived(c, tk);
}

function caseNav(parts) {
  const items = parts.map(([id, label]) => h('li', { hidden: id === 'seal' ? true : null, dataset: { sec: id } },
    h('a', { href: `#sec-${id}`, onclick: e => { e.preventDefault(); goSection(id); } }, label)));
  return h('nav', { class: 'case-nav', 'aria-label': 'Sections of this case' }, h('p', { class: 'nav-title' }, 'In this case file'), h('ol', {}, items));
}
function watchSections(nav, parts) {
  if (typeof IntersectionObserver !== 'function') return;
  const io = new IntersectionObserver(entries => {
    for (const e of entries) if (e.isIntersecting) {
      const id = e.target.id.replace(/^sec-/, '');
      for (const li of nav.querySelectorAll('li')) li.classList.toggle('on', li.dataset.sec === id);
    }
  }, { rootMargin: '-25% 0px -65% 0px' });
  for (const [id] of parts) { const el = document.getElementById(`sec-${id}`); if (el) io.observe(el); }
  onLeave(() => io.disconnect());
}

function caseHeader(c) {
  const t = c.token || {}, v = c.verdict || {};
  const key = L.verdictKey(v);
  const inv = L.investigatedAt(c);
  const launchT = c.market && c.market.launchT;
  // "Token created" only when launchT is the creation (v1 files hold the window's first trade there)
  const inWindow = L.isFiniteNumber(launchT) && c.window && launchT >= c.window.from - 600 && launchT <= c.window.to && L.launchKnown(c);
  const meta = [
    L.windowText(c.window),
    inv ? `Investigated ${L.utcFull(inv)}` : null,
    inWindow ? `Token created ${L.utcStampS(launchT)}` : null,
  ].filter(Boolean);
  const notes = [];
  // a tie: one line, in ink, says what its stamp commits to (in place of the level's line and of
  // crashNote, whose count it carries when the label does not say how many sold)
  const tie = L.tieNote(c);
  if (tie) notes.push(h('p', { class: 'verdict-note tie-def' }, tie));
  // a red stamp whose group with the dev had 1 or 2 crash sellers: why it is not a tie
  const share = L.shareNote(c);
  if (share) notes.push(h('p', { class: 'verdict-note crash-note' }, share));
  // the side group that made the most, when it made more than the verdict's group
  const earner = L.sideGroupLine(L.topEarner(c));
  if (earner) notes.push(h('p', { class: 'verdict-note earner' }, earner));
  // the verdict's group sold out before the peak: the full numbers, once, right under the headline
  // (a label clause says it short)
  const pre = L.prePeakNote(c);
  // a fall the crash rules do not count: an earlier crash before a higher peak, or no counted fall at all
  const early = L.earlierCrashNote(c);
  if (early) notes.push(h('p', { class: 'verdict-note' }, early));
  const nce = L.noCrashEventNote(c);
  if (nce) notes.push(h('p', { class: 'verdict-note' }, nce));
  if (v.level === 'inconclusive') {
    const tf = L.traceFailureText(c.dataQuality);
    notes.push(h('p', { class: 'verdict-note' }, `The agent could not finish enough wallet traces to decide${tf ? `: ${tf}` : ''}. The verdict stays open until those traces succeed.`));
  }
  if (v.crashed === false) notes.push(h('p', { class: 'verdict-note' }, `The price did not crash in this window${L.isFiniteNumber(c.market && c.market.drawdownPct) ? ` (its biggest fall from the peak was ${fmtPct(c.market.drawdownPct)})` : ''}, so there is no dump to explain.`));
  if (v.level === 'none' && v.crashed !== false) notes.push(h('p', { class: 'verdict-note' }, 'No group is not a clean bill of health: wallets funded from exchanges or older wallets cannot be linked by funding alone.'));
  // a proven or likely verdict whose group did not sell in the crash says so, next to the stamp
  const cn = tie ? null : L.crashNote(c);
  if (cn) notes.push(h('p', { class: 'verdict-note crash-note' }, cn));
  // what the stamp commits to, in one line
  if (!tie && L.STAMP_HELP[key]) notes.push(h('p', { class: 'verdict-note stamp-def' }, L.STAMP_HELP[key]));
  // the label as a short headline (the first clause, with whether that group sold in the crash) and
  // the other clauses as plain detail lines under it (a signal's burst clause after "In that burst: ")
  const label = v.label || 'No verdict';
  const vp = L.verdictParts(label);
  return h('section', { id: 'sec-verdict', class: 'card case-head', 'aria-labelledby': 'h-verdict' },
    h('div', { class: 'folder-tab' }, h('span', {}, 'Case file'), h('span', { class: 'tab-src' }, sourceText(c.source))),
    h('div', { class: 'token-head' }, tokenImage(t.image, t.name, 'lg'),
      h('div', { class: 'token-id' },
        h('h1', { id: 'h-verdict', tabindex: '-1' }, t.name || 'Unknown token', t.symbol ? h('span', { class: 'sym' }, t.symbol) : null),
        h('div', { class: 'mint-row' }, h('span', { class: 'mono mint' }, c.mint), copyButton(c.mint, 'mint address'),
          h('span', { class: 'mint-links' }, extLink(solscanToken(c.mint), 'Solscan'), extLink(geckoToken(c.mint), 'GeckoTerminal'))))),
    // the stamp sits in a fixed column at the top, so every headline starts at the same place
    h('div', { class: 'verdict' }, h('div', { class: 'verdict-mark' }, caseStamp(c)), h('div', { class: 'verdict-text' },
      h('p', { class: 'verdict-label' }, vp.head),
      pre ? h('p', { class: 'verdict-detail pre-peak' }, richText(pre, rolesOf(c))) : null,
      L.headerDetails(c).map(d => h('p', { class: `verdict-detail${d.lead ? ' burst-line' : ''}` }, d.lead ? h('span', { class: 'vd-lead' }, d.lead) : null, L.withGroupNets(d.text, L.sideGroupNets(c)))),
      notes)),
    sideSummary(c),
    // filled by loadDerived when the server knows other cases that share this case's wallets
    h('div', { class: 'recurring', hidden: true }),
    coverageBlock(c),
    h('ul', { class: 'case-meta' }, meta.map(m => h('li', {}, m))));
}

// The other tied groups that matter (L.sideGroupRows): what each made of the crash selling, what it held
// at launch and its own result. A share of the selling or a profit is not a tie to the dev, and the
// table never calls a group an insider.
function sideSummary(c) {
  const side = L.sideGroupRows(c);
  if (!side.length) return null;
  const hasOp = !!L.operatorGroup(c);
  // the verdict's own group comes first, marked, so its share of the crash selling and its net can be read
  // against the others'
  const own = L.verdictGroupRow(c);
  const rows = own ? [own, ...side] : side;
  // a case file from before the crash shares were written has no values for those two columns: no column
  const shares = rows.some(r => L.isFiniteNumber(r.crashShareAllPct));
  const falls = rows.some(r => r.maxFall);
  // the tie column only when the other groups differ in it; otherwise the note says it once
  const tieSame = side.every(r => !r.devIn);
  const sameTag = r => (r.sameMoment ? [' ', h('span', { class: 'tag same-moment', title: `This group is ${L.SAME_MOMENT_TEXT}.` }, 'same-moment bundles only')] : null);
  const groupCell = r => [r.id || '', ' ', badge(r.level), r.verdict ? [' ', h('span', { class: 'tag verdict-tag' }, "verdict's group")] : null, sameTag(r)];
  const table = sortableTable([
    { label: 'Group', cell: groupCell, sort: r => Number(String(r.id || '').replace(/\D/g, '')) || null },
    { label: 'Wallets', num: true, cell: r => fmtNum(r.size), sort: r => r.size },
    tieSame ? null : { label: 'Tie to the dev', wrap: true, cell: r => (r.verdict ? (r.devIn ? 'includes the dev' : '') : L.sideTieText(r)) },
    shares ? { label: 'Share of all crash selling', num: true, cell: r => fmtPct(r.crashShareAllPct) ?? '', sort: r => r.crashShareAllPct } : null,
    falls ? { label: 'Largest share of one fall', wrap: true, cell: r => (r.maxFall ? h('span', { title: r.maxFall.t ? L.utcStampS(r.maxFall.t) : null }, L.maxFallText(r.maxFall)) : ''), sort: r => (r.maxFall ? r.maxFall.pct : null) } : null,
    { label: 'Held at launch', num: true, cell: r => fmtPct(r.peakEarlyPct) ?? '', sort: r => r.peakEarlyPct },
    // the window is named in the note above the table
    { label: 'Net on its SOL trades', num: true, cell: r => (L.isFiniteNumber(r.netSol) ? L.fmtSolSigned(r.netSol) : ''), sort: r => r.netSol },
  ].filter(Boolean), rows, { label: hasOp ? 'Other tied groups that stand out' : 'Tied groups that stand out' });
  table.classList.add('side-table');
  // on a phone each group is one line instead of a table the reader has to scroll sideways
  const list = h('ul', { class: 'plain side-list' }, rows.map(r => h('li', { class: r.verdict ? 'verdict-row' : null }, L.sideRowText(r), sameTag(r))));
  // the verdict's own row is in the table too, so the note speaks of the other groups only
  const tieNote = tieSame ? ` No proven or likely link joins ${hasOp ? 'the other groups' : 'them'} to the dev among the wallets traced.` : '';
  return h('div', { class: 'side-summary' },
    h('h3', {}, hasOp ? 'Other tied groups that stand out' : 'Tied groups that stand out'),
    h('p', { class: 'note' }, `Listed for 10% or more of all crash selling, 25% or more of a big fall, a net of 20 SOL or more${hasOp ? " above the verdict group's" : ''}, or 10% or more of the supply at launch; nets are on their SOL trades in this window.${tieNote} `,
      h('button', { type: 'button', class: 'linkish', onclick: () => goSection('method') }, 'Method')),
    table, list);
}

// What the crash seller counts may miss: selling by wallets that were not traced, the sellers whose
// funding was not found, and sellers that sold more tokens than they bought
function coverageBlock(c) {
  // sellers whose extra tokens came from a wallet of their own group are explained: one line that opens
  const over = L.oversoldSplit(c);
  const items = [...L.untracedBurstNotes(c), L.fundingFoundNote(c), ...over.other].filter(Boolean);
  if (!items.length && !over.summary) return null;
  const roles = rolesOf(c);
  const folded = over.summary ? h('li', {}, h('details', { class: 'fold' }, h('summary', {}, over.summary),
    h('ul', { class: 'plain' }, over.grouped.map(x => h('li', {}, richText(x, roles)))))) : null;
  return h('div', { class: 'coverage' },
    h('h3', {}, 'What the crash seller counts may miss'),
    h('ul', { class: 'plain' }, items.map(x => h('li', {}, richText(x, roles))), folded));
}

// Derived from the other saved cases by the server (not sealed): the dev wallet or 2 or more group
// wallets of this case seen in other cases. The static demo has no such route, so it is not asked.
async function loadDerived(c, tk) {
  await statusReady;
  if (stale(tk) || isDemo()) return;
  let d;
  try { d = await api(`/api/cases/${c.mint}/derived`); } catch { return; }
  if (stale(tk) || !d) return;
  const chips = L.recurringChips(d.recurring);
  const box = document.querySelector('#sec-verdict .recurring');
  if (!box || !chips.length) return;
  box.replaceChildren(
    h('h3', {}, 'Seen in other cases'),
    h('p', { class: 'rec-chips' }, chips.map(x => h('a', { class: 'chip rec-chip', href: `/case/${x.mint}`, 'data-nav': '' }, x.text))),
    h('p', { class: 'note' }, d.recurringNote || L.RECURRING_NOTE));
  box.hidden = false;
}

// Seal strip
async function loadSeals(c, raw, sec, nav, tk) {
  await statusReady;
  if (stale(tk) || isDemo()) return; // the static demo has no seal routes
  let data;
  try { data = await api(`/api/cases/${c.mint}/seals`); } catch { return; }
  if (stale(tk) || !data || !Array.isArray(data.seals) || !data.seals.length) return;
  const seals = data.seals.filter(x => x && x.sha256);
  if (!seals.length) return;
  const cur = seals.find(x => x.status === 'confirmed' || !x.status) || seals[0];
  const cluster = cur.cluster || data.cluster || 'mainnet-beta';
  const out = h('div', { class: 'verify-out', 'aria-live': 'polite' });
  const ready = cur.sig && (cur.status === 'confirmed' || !cur.status);
  const btn = h('button', { type: 'button', class: 'btn', disabled: ready ? null : true }, 'Verify this page');
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    try { await verifySeal(c, raw, data, cur, out); } finally { btn.disabled = false; }
  });
  const older = seals.filter(x => x !== cur);
  sec.replaceChildren(h('div', { class: 'card seal' },
    h('div', { class: 'seal-head' },
      h('span', { class: 'seal-mark', 'aria-hidden': 'true' }),
      h('div', {},
        h('h2', { id: 'h-seal', tabindex: '-1' }, 'Sealed on Solana'),
        h('p', { class: 'seal-meta' }, [
          cur.status && cur.status !== 'confirmed' ? `Status: ${cur.status}` : null,
          L.isFiniteNumber(cur.slot) ? `slot ${fmtNum(cur.slot)}` : null,
          L.utcFull(L.toSec(cur.blockTime) ?? L.toSec(cur.sealedAt)),
          cluster === 'devnet' ? 'devnet' : null,
          cur.level ? `sealed as ${cur.level}` : null,
        ].filter(Boolean).join(' · ')))),
    h('div', { class: 'seal-actions' },
      cur.sig ? txLink(cur.sig, 'Seal transaction on Solscan', cluster) : null,
      h('a', { href: `/api/seals/${c.mint}/${cur.sha256}`, download: `${c.mint}-${cur.sha256}.json` }, 'Download evidence file'),
      btn),
    h('p', { class: 'seal-hash' }, 'sha256 ', h('span', { class: 'mono hash' }, cur.sha256)),
    out,
    h('p', { class: 'seal-note' }, L.SEAL_DISCLAIMER),
    older.length ? h('details', { class: 'revisions' }, h('summary', {}, `Earlier seals of this case (${older.length})`),
      h('ol', {}, older.map(x => h('li', {},
        h('span', {}, L.isFiniteNumber(x.slot) ? `Slot ${fmtNum(x.slot)}` : 'Slot unknown', ', ', L.utcFull(L.toSec(x.blockTime) ?? L.toSec(x.sealedAt)) || 'time unknown', x.level ? `, ${x.level}` : '', x.status && x.status !== 'confirmed' ? `, ${x.status}` : ''),
        h('span', { class: 'mono hash' }, x.sha256),
        h('span', { class: 'rev-links' }, x.sig ? txLink(x.sig, 'transaction', x.cluster || cluster) : null, ' ', h('a', { href: `/api/seals/${c.mint}/${x.sha256}`, download: `${c.mint}-${x.sha256}.json` }, 'evidence file'),
          ' ', x.sig && (x.status === 'confirmed' || !x.status) ? h('button', { type: 'button', class: 'linkish', onclick: () => verifySeal(c, raw, data, x, out) }, 'verify') : null))))) : null));
  sec.hidden = false;
  nav.querySelector('li[data-sec="seal"]')?.removeAttribute('hidden');
}

async function verifySeal(c, raw, data, seal, out) {
  const cluster = seal.cluster || data.cluster || 'mainnet-beta';
  // the public mainnet RPC refuses web pages (403), so a mainnet seal is read through the site's server
  // without a request that always fails; devnet seals are read straight from Solana
  const direct = L.canReadInBrowser(cluster);
  out.replaceChildren(loading(direct ? 'Reading the seal transaction from Solana...' : "Reading the seal transaction through this site's server..."));
  let read = null, via = 'direct', directError = null;
  if (direct) { try { read = await L.readTxDirect(seal.sig, cluster); } catch (e) { directError = e.message || String(e); } }
  if (!read) {
    try {
      const r = await api(`/api/seal/${seal.sig}`);
      if (!r.memo && r.error) throw new Error(r.error); // not found, or the read failed: nothing to compare
      read = { memo: r.memo, signer: r.signer, slot: r.slot, blockTime: r.blockTime, failed: /failed on chain/i.test(r.error || '') };
      via = 'server';
    } catch (e) {
      out.replaceChildren(h('p', { class: 'verify-bad' }, direct
        ? `The seal transaction could not be read, neither directly from Solana (${directError}) nor through this site's server (${e.message}).`
        : `The seal transaction could not be read through this site's server (${e.message}). Open it on Solscan with the link above, or run node scripts/verify.mjs ${c.mint} from the repository.`));
      return;
    }
  }
  let canon;
  try { canon = await import('/canonical.js'); }
  catch { out.replaceChildren(h('p', { class: 'verify-bad' }, 'This browser could not load the hashing code (/canonical.js), so the page cannot be checked here. Run scripts/verify.mjs from the repository instead.')); return; }
  let pageHash;
  try { pageHash = await canon.sha256Hex(canon.sealedText(JSON.parse(raw))); }
  catch (e) { out.replaceChildren(h('p', { class: 'verify-bad' }, `This page could not be hashed: ${e.message}`)); return; }
  const parsed = canon.parseSealMemo(read.memo);
  const agentWallet = data.agentWallet || (AGENT && AGENT.wallet && AGENT.wallet.address) || null;
  const res = L.compareSeal({ seal, seals: data.seals, read, parsed, pageHash, caseMint: c.mint, agentWallet });
  // through the server only the site vouches for the chain data, so the headline says so
  const head = !res.ok ? 'Does not match. ' : via === 'direct' ? 'Verified. ' : "Matches, as read through this site's server. ";
  const level = (parsed && parsed.level) || seal.level || (c.verdict && c.verdict.level) || '<level>';
  out.replaceChildren(h('div', { class: `verify-result ${res.ok ? 'ok' : 'bad'}${via === 'server' ? ' via-server' : ''}` },
    h('p', { class: 'verify-summary' }, h('span', { class: 'v-icon', 'aria-hidden': 'true' }, res.ok ? '✓' : '✗'), h('b', {}, head), res.summary,
      res.other && res.other.sig ? [' ', txLink(res.other.sig, 'Open that seal', res.other.cluster || cluster)] : null),
    h('p', { class: 'verify-via' }, via === 'direct' ? `Read directly from Solana (${cluster}) by this browser.`
      : direct ? `Read through this site's server, because the direct read from Solana failed (${directError}).`
        : "Read through this site's server: the public Solana mainnet RPC does not answer web pages, so this browser cannot read the chain itself."),
    h('p', { class: 'verify-via' }, 'This page hashes to ', h('span', { class: 'mono hash' }, pageHash), ' (computed in your browser).'),
    via === 'direct' ? null : h('div', { class: 'verify-self' },
      h('p', { class: 'verify-via' }, 'Check it without trusting this site:'),
      h('ul', { class: 'plain' },
        h('li', {}, txLink(seal.sig, 'Open the seal transaction on Solscan', cluster), '. Its memo must begin with ', h('span', { class: 'mono hash' }, `rugdetective/1 ${c.mint} ${level} sha256:${pageHash}`), '.'),
        h('li', {}, 'Or run ', h('span', { class: 'mono cmd' }, `node scripts/verify.mjs ${c.mint} ${location.origin}`), ' from the ', extLink(L.REPO, 'repository'), '; it reads Solana directly.'))),
    h('ul', { class: 'checks' }, res.checks.map(k => h('li', { class: k.ok ? 'pass' : 'fail' }, h('span', { class: 'v-icon', 'aria-hidden': 'true' }, k.ok ? '✓' : '✗'), h('span', {}, k.label, k.detail ? h('span', { class: 'check-detail' }, k.detail) : null)))),
    read.memo ? h('p', { class: 'memo-onchain' }, 'Memo on chain', via === 'server' ? " (as the site's server read it)" : '', ': ', h('span', { class: 'mono' }, read.memo)) : null));
}

// Memo
function memoSection(c, findingNo) {
  const memo = c.memo;
  if (!memo || (!memo.text && !(Array.isArray(memo.sentences) && memo.sentences.length))) return null;
  const titleOf = new Map((c.findings || []).map(f => [f.id, f.title]));
  const chip = id => {
    if (id === 'limits') return !(Array.isArray(c.limits) && c.limits.length) ? null : h('button', { type: 'button', class: 'cite', 'aria-label': 'Go to the limits of the method', onclick: () => jumpTo('limits') }, 'limits');
    const n = findingNo.get(id);
    if (!n) return null;
    return h('button', { type: 'button', class: 'cite', 'aria-label': `Go to exhibit ${n}: ${titleOf.get(id) || id}`, onclick: () => jumpTo(`f-${id}`) }, String(n));
  };
  const roles = rolesOf(c);
  const paras = L.memoParagraphs(memo).map(p => h('p', {}, p.map((sn, i) => [i ? ' ' : '', richText(sn.text, roles), (sn.cites || []).length ? h('span', { class: 'cites' }, citeOrder(sn.cites, findingNo).map(chip)) : null])));
  // a short memo is shown whole; a long one shows its lead paragraph first and the rest one click away,
  // so the timeline comes up sooner
  let body = paras;
  const long = String(memo.text || '').length > MEMO_SHOW_WHOLE;
  if (long && paras.length > 1) {
    const rest = h('div', { class: 'memo-rest', id: 'memo-rest', hidden: true }, paras.slice(1));
    const n = paras.length - 1;
    const btn = h('button', { type: 'button', class: 'linkish memo-more', 'aria-expanded': 'false', 'aria-controls': 'memo-rest' }, `Read the full memo (${n} more paragraph${n === 1 ? '' : 's'})`);
    btn.addEventListener('click', () => { rest.hidden = false; btn.remove(); rest.querySelector('p')?.setAttribute('tabindex', '-1'); rest.querySelector('p')?.focus({ preventScroll: true }); });
    body = [paras[0], rest, btn];
  }
  return section('memo', "Detective's memo", h('div', { class: 'card memo' }, body, h('p', { class: 'memo-foot' }, L.memoFooter(memo))));
}
// memos up to this many characters are shown whole (the template memo stays under it)
const MEMO_SHOW_WHOLE = 1800;
// cited findings in exhibit order, each once
function citeOrder(cites, findingNo) {
  const rank = id => (id === 'limits' ? 1e9 : findingNo.get(id) ?? 1e9 + 1);
  return [...new Set(cites)].sort((a, b) => rank(a) - rank(b));
}
function jumpTo(id) {
  const el = document.getElementById(id);
  if (!el) return;
  el.scrollIntoView({ behavior: scrollMode(), block: 'center' });
  el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash');
  el.focus({ preventScroll: true });
}

// Key numbers
function tilesSection(c) {
  const tiles = L.headlineTiles(c);
  if (!tiles.length) return null;
  return section('numbers', 'Key numbers', h('div', { class: 'tiles' }, tiles.map(t => h('div', { class: `card tile${t.estimate ? ' estimate' : ''}` },
    h('div', { class: 'tile-k' }, h('span', {}, t.label), t.level ? badge(t.level) : null),
    h('div', { class: 'tile-v' }, t.prefix ? h('span', { class: 'tile-pre' }, `${t.prefix} `) : null, t.value),
    t.sub ? h('div', { class: 'tile-s' }, t.sub) : null,
    // a line under the tile (a creator fee recipient the take does not count), its address in full
    t.note ? h('div', { class: 'tile-note' }, richText(t.note, rolesOf(c))) : null))));
}

// Timeline
function timelineSection(c) {
  return section('timeline', 'Timeline', h('div', { class: 'card chart-card' }, timeline(c),
    h('p', { class: 'attribution' }, 'On-chain data powered by ', extLink('https://www.geckoterminal.com', 'GeckoTerminal'), ' through the ', extLink('https://www.coingecko.com/en/api', 'CoinGecko API'), '.')));
}

// Findings
function findingsSection(c) {
  const list = (c.findings || []).filter(Boolean);
  if (!list.length) return null;
  const callout = c.verdict && c.verdict.level === 'inconclusive'
    ? h('div', { class: 'card callout' }, h('p', {}, h('b', {}, 'Inconclusive. '), `The agent could not finish enough wallet traces to decide${L.traceFailureText(c.dataQuality) ? ` (${L.traceFailureText(c.dataQuality)})` : ''}. The findings below are what it could check.`))
    : null;
  const claimed = new Set();
  const findingNo = new Map(list.map((f, i) => [f.id, i + 1]));
  const cards = list.map((f, i) => {
    const cl = cliffFor(c, f, claimed);
    if (cl) claimed.add(cl);
    return findingCard(c, f, i + 1, cl, findingNo);
  });
  // a cliff that no finding describes still gets an exhibit with its sellers
  const extra = ((c.market && c.market.cliffs) || []).filter(cl => cl && L.isFiniteNumber(cl.t) && !claimed.has(cl));
  extra.forEach((cl, j) => cards.push(h('article', { class: 'card finding fl-info', id: `f-cliff-${cl.t}`, tabindex: '-1' },
    h('header', { class: 'finding-head' }, h('span', { class: 'exhibit' }, `Exhibit ${list.length + j + 1}`), badge('info')),
    h('h3', {}, `Market cap fell ${fmtPct(cl.fallPct)} in one minute`),
    cliffBlock(c, cl))));
  return section('findings', 'Evidence', [callout, h('div', { class: 'findings' }, cards)], 'Exhibits link to the Solana transactions and accounts behind them; an exhibit computed from the trade history says where its numbers come from.');
}
function findingCard(c, f, n, cliff, findingNo) {
  const lv = L.displayLevel(f, c);
  const ev = evidenceList(f.evidence);
  const src = ev ? null : L.findingSource(f, c);
  const goText = { wallets: 'Open the wallet table', timeline: 'Open the timeline' };
  return h('article', { class: `card finding fl-${lv}`, id: `f-${f.id}`, tabindex: '-1' },
    h('header', { class: 'finding-head' }, h('span', { class: 'exhibit' }, `Exhibit ${n}`), badge(lv), f.group ? h('span', { class: 'tag' }, `group ${f.group}`) : null),
    h('h3', {}, f.title || f.id),
    // "finding dump_0" in the engine's text reads "exhibit 7" and jumps there
    // a side group the text names carries its own result after its name (not in the exhibit of what the group made)
    f.text ? h('p', { class: 'rich' }, richText(L.withGroupNets(f.text, L.sideGroupNets(c), { skip: f.id === 'group_pnl' ? f.group || null : null }), rolesOf(c), { findingNo, onFinding: id => jumpTo(`f-${id}`) })) : null,
    cliff ? cliffBlock(c, cliff, f.text) : null,
    ev,
    src ? h('div', { class: 'evidence source' }, h('p', { class: 'ev-title' }, 'Source'),
      h('p', { class: 'src-text' }, src.text, src.to && (src.to !== 'wallets' || Object.keys(c.wallets || {}).length) ? [' ', h('button', { type: 'button', class: 'linkish', onclick: () => goSection(src.to) }, goText[src.to] || 'Open it')] : null)) : null);
}
// the market.cliffs entry a cliff finding describes: by its number in the id, its time, or its sell transactions
function cliffFor(c, f, claimed) {
  const cl = ((c.market && c.market.cliffs) || []).filter(x => x && L.isFiniteNumber(x.t) && !claimed.has(x));
  if (!cl.length || !f || !/cliff/i.test(f.id || '')) return null;
  const all = c.market.cliffs;
  const m = /cliff_?(\d+)$/i.exec(f.id);
  if (m && all[+m[1]] && cl.includes(all[+m[1]])) return all[+m[1]];
  const nt = f.numbers && (f.numbers.t ?? f.numbers.time);
  if (L.isFiniteNumber(nt)) { const x = cl.find(y => Math.abs(y.t - nt) <= 60); if (x) return x; }
  const sigs = new Set((f.evidence || []).map(e => e && e.sig).filter(Boolean));
  const bySig = cl.find(y => (y.sellers || []).some(s => (s.sigs || []).some(g => sigs.has(g))));
  return bySig || (cl.length === 1 ? cl[0] : null);
}
// "(4.5 SOL in 6 sells)" for a relayer's sells in one cliff
const relayedAmount = r => {
  const p = [fmtSol(r.sol), L.isFiniteNumber(r.trades) ? `${fmtNum(r.trades)} sell${r.trades === 1 ? '' : 's'}` : null].filter(Boolean);
  return p.length ? ` (${p.join(' in ')})` : '';
};
// a wallet label, with its kind as a tag only when the name does not already say it ("Trading bot ... bot")
const labelCell = l => (l ? [l.name, l.kind && !String(l.name || '').toLowerCase().split(/[^a-z]+/).includes(String(l.kind).toLowerCase()) ? [' ', h('span', { class: `tag kind-${l.kind}` }, l.kind)] : null] : '');
// the minute's summary is left out when the exhibit text above already holds it (findingText)
function cliffBlock(c, cl, findingText) {
  const sellers = Array.isArray(cl.sellers) ? cl.sellers : [];
  const funding = { linked: 'linked to a group', 'not linked': 'not linked', 'no funding found': 'no funding found', 'not traced': 'not traced' };
  // sells sent through a relayer for wallets that are not identified are listed apart, never as a seller
  const relayed = (Array.isArray(cl.relayed) ? cl.relayed : []).filter(r => r && L.isAddress(r.w));
  const roles = rolesOf(c);
  return h('div', { class: 'cliff' },
    h('p', { class: 'cliff-sum' }, `${L.utcStamp(cl.t)}: market cap ${fmtUsd(cl.fromMcap)} to ${fmtUsd(cl.toMcap)} (${fmtPct(cl.fallPct)} in one minute).`, cl.summary && !String(findingText || '').includes(String(cl.summary).trim()) ? ` ${cl.summary}` : ''),
    relayed.length ? h('p', { class: 'cliff-relayed' }, 'Sent through ', relayed.length === 1 ? 'a relayer' : 'relayers', ' for wallets that are not identified (not counted as sellers): ',
      relayed.map((r, i) => [i ? (i === relayed.length - 1 ? ' and ' : ', ') : '', ...who(r.w, roles), relayedAmount(r)]), '.') : null,
    sellers.length ? sortableTable([
      { label: 'Seller', cell: r => acct(r.w) },
      { label: 'SOL', num: true, cell: r => fmtSol(r.sol) ?? '', sort: r => r.sol || 0 },
      { label: 'Tokens', num: true, cell: r => fmtNum(Math.round(r.tok || 0)), sort: r => r.tok || 0 },
      { label: 'Traced', cell: r => (r.traced ? 'yes' : 'no') },
      { label: 'Group', cell: r => r.group || '' },
      { label: 'Label', cell: r => labelCell(r.label) },
      { label: 'Funding', cell: r => funding[r.funding] || r.funding || '' },
      { label: 'Sell', cell: r => (Array.isArray(r.sigs) && r.sigs[0] ? txLink(r.sigs[0], r.sigs.length > 1 ? `first of ${r.sigs.length}` : 'transaction') : '') },
    ], sellers, { label: `Sellers in the minute of ${L.utcStamp(cl.t)}` }) : null);
}
function evidenceList(ev) {
  const items = (ev || []).filter(e => e && (e.sig || e.addr));
  if (!items.length) return null;
  const li = e => h('li', {}, e.sig ? txLink(e.sig, e.label || 'transaction') : [h('span', { class: 'ev-k' }, `${e.label || 'account'}: `), acct(e.addr)]);
  const ul = h('ul', { class: 'evidence-list' }, items.slice(0, 6).map(li));
  const more = items.length > 6 ? h('button', { type: 'button', class: 'linkish', onclick: e => { ul.append(...items.slice(6).map(li)); e.currentTarget.remove(); } }, `Show all ${items.length} links`) : null;
  return h('div', { class: 'evidence' }, h('p', { class: 'ev-title' }, 'On Solana'), ul, more);
}

// Money flow of the group the verdict is about, the other proven or likely groups, and the weak links
const moneyTitle = c => (L.operatorGroup(c) ? 'Money flow' : L.sideGroups(c).length ? 'Groups and shared funders' : 'Shared funders');
function moneySection(c) {
  const g = L.operatorGroup(c);
  const side = L.sideGroups(c);
  const weak = L.weakGroups(c);
  const parts = [];
  const linkGroup = g && L.funderSummary(g).kind === 'link';
  if (g) parts.push(h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('h3', {}, linkGroup ? `How group ${g.id} is tied and what it made` : `The money loop of group ${g.id}`), badge(g.level)), moneyFlow(c, g)));
  if (side.length) parts.push(sideBlock(c, side, !!g));
  // group wallets counted as crash sellers because a wallet of their group sold their tokens in the crash
  const funnels = L.funnelLines(c);
  if (funnels.length) parts.push(h('div', { class: 'card funnels' }, h('h3', {}, 'Crash sellers counted through a token funnel'),
    h('p', { class: 'note' }, 'A group wallet that sent this token to a wallet of its group, which then sold it in the crash, counts as a crash seller of the group.'),
    h('ul', { class: 'plain' }, funnels.map(x => h('li', {}, richText(x, rolesOf(c)))))));
  if (weak.length) parts.push(weakBlock(c, weak, !!g || side.length > 0));
  if (!parts.length) parts.push(h('div', { class: 'card' }, h('p', { class: 'muted' }, Object.keys(c.wallets || {}).length
    ? 'No two traced wallets shared a funding source.'
    : 'No wallets were traced for this case, so shared funders could not be checked.')));
  const sub = !g ? null : linkGroup ? 'How the group’s wallets are tied on chain and what they made trading.' : 'Where the group’s SOL came from, what it made and where it went back.';
  return section('money', moneyTitle(c), parts, sub);
}
// the proven and likely groups the verdict is not about, with how many of each sold in the crash
function sideBlock(c, side, hasMain) {
  const n = side.length;
  const table = sortableTable([
    { label: 'Group', cell: g => [g.id || '', ' ', badge(g.level)], sort: g => Number(String(g.id || '').replace(/\D/g, '')) || null },
    { label: 'Wallets', num: true, cell: g => fmtNum(g.members.length), sort: g => g.members.length },
    { label: 'Sold in the crash', num: true, cell: g => (L.isFiniteNumber(g.crashSellers) ? fmtNum(g.crashSellers) : ''), sort: g => (L.isFiniteNumber(g.crashSellers) ? g.crashSellers : null) },
    { label: 'Net SOL', num: true, cell: g => (g.trading && L.isFiniteNumber(g.trading.netSol) ? L.fmtSolSigned(g.trading.netSol) : ''), sort: g => (g.trading && L.isFiniteNumber(g.trading.netSol) ? g.trading.netSol : null) },
    { label: 'Tied by', wrap: true, cell: g => { const fs = L.funderSummary(g); const ties = L.linkPairs(g.links); return fs.kind === 'funder' ? [`${fmtNum(fs.wallets)} funded by `, acct(g.head), ties.length ? `; ${ties.join('; ')}` : ''] : ties.join('; '); } },
  ], side, { page: 8, label: hasMain ? 'Other groups of tied wallets' : 'Groups of tied wallets' });
  return h('div', { class: 'card side-groups' },
    h('h3', {}, hasMain ? `Other groups of tied wallets (${fmtNum(n)})` : `Groups of tied wallets (${fmtNum(n)})`),
    h('p', { class: 'note' }, hasMain
      ? 'Proven or likely groups that the verdict is not about. A crash seller sold 0.1 SOL or $20 or more at or after the peak, in a burst of selling that was not bought back or in one of the steepest one-minute falls.'
      : 'Wallets tied to each other on chain that the verdict does not name as an operator. A crash seller sold 0.1 SOL or $20 or more at or after the peak, in a burst of selling that was not bought back or in one of the steepest one-minute falls.'),
    table);
}
function weakBlock(c, weak, hasMain) {
  const n = weak.length;
  const table = sortableTable([
    { label: 'Funder', cell: g => acct(g.head) },
    { label: 'Group', cell: g => g.id || '' },
    { label: 'Wallets', num: true, cell: g => fmtNum((g.members || []).length), sort: g => (g.members || []).length },
    // the funder is in the first column, so the reason does not repeat its address
    { label: 'Why it is weak', wrap: true, cell: g => [richText((g.why || []).join('; ').split(`funder ${g.head}`).join('funder'), rolesOf(c)), L.busyTag(g) ? [' ', h('span', { class: 'tag busy' }, L.busyTag(g))] : null] },
    { label: 'Roles', wrap: true, cell: g => Object.entries(g.roleCount || {}).filter(([, v]) => v).map(([k, v]) => h('span', { class: 'tag', title: L.ROLE_HELP[k] || null }, `${L.roleLabel(k)} ${fmtNum(v)}`)).flatMap((el, i) => (i ? [' ', el] : [el])) },
    { label: 'Net SOL', num: true, cell: g => fmtSol(g.totalTakeSol) ?? '', sort: g => g.totalTakeSol || 0 },
  ], weak, { label: 'Weak links: wallets that share a funder' });
  const body = h('div', { class: 'weak-body', hidden: true }, table);
  const word = `weak link${n === 1 ? '' : 's'}`;
  const btn = h('button', { type: 'button', class: 'btn ghost', 'aria-expanded': 'false' }, `Show ${n} ${word}`);
  btn.addEventListener('click', () => {
    const open = body.hidden;
    body.hidden = !open;
    btn.setAttribute('aria-expanded', String(open));
    btn.textContent = `${open ? 'Hide' : 'Show'} ${n} ${word}`;
  });
  return h('div', { class: 'card weak' },
    h('h3', {}, hasMain ? 'Other shared funders (weak links)' : 'Wallets that share a funder (weak links)'),
    h('p', { class: 'note' }, 'Shared funders only, often an exchange or trading app, not evidence of one operator.'),
    btn, body);
}

// How the wallets are tied (v2 links and bundles)
function tiesSection(c) {
  const links = Array.isArray(c.links) ? c.links.filter(x => x && x.kind) : [];
  // a bundle card only for a bundle that ties two wallets: one a link names (links carry their bundle id),
  // or, in files whose links do not name bundles, one with transactions of two or more signers
  const named = new Set(links.filter(x => x.kind === 'bundle' && x.bundle).map(x => x.bundle));
  const ties = b => (named.size ? named.has(b.id) : new Set((b.txs || []).map(t => t && t.signer).filter(Boolean)).size >= 2);
  const allBundles = Array.isArray(c.bundles) ? c.bundles.filter(Boolean) : [];
  const bundles = allBundles.filter(ties);
  const untied = allBundles.length - bundles.length;
  if (!links.length && !bundles.length) return null;
  const blocks = [];
  for (const kind of [...L.LINK_KINDS, ...new Set(links.map(x => x.kind).filter(k => !L.LINK_KINDS.includes(k)))]) {
    const list = links.filter(x => x.kind === kind);
    if (!list.length) continue;
    const tx = L.linkText(kind);
    const roles = rolesOf(c);
    const li = x => h('li', { class: 'tie' },
      h('p', { class: 'tie-text' }, who(x.a, roles), ` ${tx.join} `, who(x.b, roles), tx.tail ? ` ${tx.tail}` : '', tx.dest && L.isAddress(x.dest) ? [' ', ...who(x.dest, roles), ' after selling'] : tx.dest ? ' the same address after selling' : '', '.'),
      h('p', { class: 'tie-meta' }, badge(x.level || 'info'), x.sig ? txLink(x.sig, 'transaction') : null, L.isFiniteNumber(x.t) ? h('span', {}, L.utcStampS(x.t)) : null, L.isFiniteNumber(x.slot) ? h('span', {}, `slot ${fmtNum(x.slot)}`) : null),
      x.note ? h('p', { class: 'tie-note' }, richText(x.note, roles)) : null);
    const ul = h('ul', { class: 'ties' }, list.slice(0, 12).map(li));
    const more = list.length > 12 ? h('button', { type: 'button', class: 'linkish', onclick: e => { ul.append(...list.slice(12).map(li)); e.currentTarget.remove(); } }, `Show all ${list.length}`) : null;
    blocks.push(h('div', { class: 'card tie-block' }, h('h3', {}, tx.head, h('span', { class: 'count' }, String(list.length))), ul, more));
  }
  for (const b of bundles) {
    const txs = (Array.isArray(b.txs) ? b.txs : []).slice().sort((x, y) => (x.index ?? 0) - (y.index ?? 0));
    blocks.push(h('div', { class: 'card tie-block bundle' },
      h('h3', {}, b.source === 'jito' ? 'Jito bundle' : 'Transactions placed next to each other', L.isFiniteNumber(b.slot) ? h('span', { class: 'count' }, `slot ${fmtNum(b.slot)}`) : null),
      b.id ? h('p', { class: 'small' }, 'Bundle id ', h('span', { class: 'mono hash' }, b.id)) : null,
      L.bundleCrossText(b) ? h('p', { class: 'small' }, richText(L.bundleCrossText(b), rolesOf(c))) : null,
      Array.isArray(b.tippers) && b.tippers.length ? h('p', { class: 'small' }, 'Tip paid by ', b.tippers.map((a, i) => [i ? ', ' : '', acct(a)])) : null,
      sortableTable([
        { label: 'Order', num: true, cell: x => fmtNum(x.index) ?? '' },
        { label: 'Signer', cell: x => (x.signer ? acct(x.signer) : '') },
        { label: 'Action', cell: x => h('span', { class: `tag act-${x.action || 'other'}` }, x.action || 'other') },
        { label: 'Transaction', cell: x => (x.sig ? txLink(x.sig, 'open') : '') },
      ], txs, { label: 'Transactions in this bundle, in order', sticky: false })));
  }
  if (untied > 0) blocks.push(h('p', { class: 'note' }, `${fmtNum(untied)} more Jito bundle${untied === 1 ? ' holds' : 's hold'} transactions of traced wallets but give${untied === 1 ? 's' : ''} no link between two wallets (one signer only, or a link the safety checks left out), so ${untied === 1 ? 'it is' : 'they are'} not listed.`));
  return section('ties', 'How the wallets are tied', blocks, 'Links that do not depend on who funded whom: wallets that signed together, landed in one bundle, or moved tokens for each other.');
}

// Wallet table
function walletsSection(c) {
  // opens on the wallets that matter most: the dev, then the operator group by net SOL, then other groups,
  // then every other traced wallet by net SOL, and the linked traders (not traced) last
  const op = L.operatorGroup(c);
  const net = x => (x.trades && L.isFiniteNumber(x.trades.netSol) ? x.trades.netSol : -Infinity);
  const tier = x => (c.dev && x.w === c.dev.addr ? 0 : op && x.group === op.id ? 1 : x.group && (c.groups || []).some(g => g && g.id === x.group && g.level !== 'weak') ? 2 : L.isLinkedOnly(x) ? 4 : 3);
  const all = Object.entries(c.wallets || {}).map(([w, v]) => ({ w, ...(v || {}) })).sort((a, b) => tier(a) - tier(b) || net(b) - net(a) || (a.w < b.w ? -1 : a.w > b.w ? 1 : 0));
  if (!all.length) return null;
  const labels = c.labels || {};
  const roleList = x => (Array.isArray(x.roles) ? x.roles : []);
  // one filter per role present (in the order of ROLE_TEXT, then any other), plus the wallets with no role left
  const NONE = '';
  const roles = [...Object.keys(L.ROLE_TEXT), ...new Set(all.flatMap(roleList).filter(r => !(r in L.ROLE_TEXT)))].filter(r => all.some(x => roleList(x).includes(r)));
  if (all.some(x => !roleList(x).length)) roles.push(NONE);
  const has = (x, r) => (r === NONE ? !roleList(x).length : roleList(x).includes(r));
  let cur = 'all';
  const holder = h('div');
  const filters = h('div', { class: 'filters', role: 'group', 'aria-label': 'Filter wallets by role' });
  const tr = r => r.trades || {};
  const draw = () => {
    filters.replaceChildren(
      h('button', { type: 'button', 'aria-pressed': String(cur === 'all'), onclick: () => { cur = 'all'; draw(); } }, `All (${all.length})`),
      ...roles.map(r => h('button', { type: 'button', 'aria-pressed': String(cur === r), title: r === NONE ? L.NO_ROLE_HELP : L.ROLE_HELP[r] || null, onclick: () => { cur = r; draw(); } }, `${r === NONE ? L.NO_ROLE_TEXT : L.roleLabel(r)} (${all.filter(x => has(x, r)).length})`)));
    const rows = cur === 'all' ? all : all.filter(x => has(x, cur));
    holder.replaceChildren(sortableTable([
      // the columns a reader needs first (group, net SOL, roles) come right after the address
      { label: 'Wallet', cell: r => acct(r.w) },
      { label: 'Group', cell: r => r.group || '', sort: r => (r.group ? Number(String(r.group).replace(/\D/g, '')) || r.group : null) },
      { label: 'Net SOL', num: true, cell: r => (L.isFiniteNumber(tr(r).netSol) ? L.fmtSolSigned(tr(r).netSol) : ''), sort: r => (L.isFiniteNumber(tr(r).netSol) ? tr(r).netSol : null) },
      { label: 'Roles', wrap: true, cell: r => roleTags(r.roles, r.relayed) },
      { label: 'Label', wrap: true, cell: r => labelCell(labels[r.w]), sort: r => (labels[r.w] ? labels[r.w].name : null) },
      { label: 'Buys', num: true, cell: r => fmtNum(tr(r).buys) ?? '', sort: r => (L.isFiniteNumber(tr(r).buys) ? tr(r).buys : null) },
      { label: 'Sells', num: true, cell: r => fmtNum(tr(r).sells) ?? '', sort: r => (L.isFiniteNumber(tr(r).sells) ? tr(r).sells : null) },
      // empty cells sort last in both directions (a wallet with no first buy has no time to sort by)
      { label: 'First buy (UTC)', cell: r => (tr(r).firstBuy ? txLink(tr(r).firstBuy.sig, L.utcStampS(tr(r).firstBuy.t).replace(' UTC', '')) : ''), sort: r => (tr(r).firstBuy && L.isFiniteNumber(tr(r).firstBuy.t) ? tr(r).firstBuy.t : null) },
      { label: 'Funded by', cell: r => fundedCell(r.funding) },
      { label: 'Sent SOL to', cell: r => sentCell(r.sweep) },
    ], rows, { page: 50, label: 'Traced wallets' }));
  };
  draw();
  const tracedN = L.tracedCount(c), linkedN = L.linkedCount(c);
  const sub = `${fmtNum(tracedN)} wallet${tracedN === 1 ? ' was' : 's were'} traced on chain${linkedN ? `, and ${fmtNum(linkedN)} linked trader${linkedN === 1 ? '' : 's'} (tied to them by a proven link, not traced ${linkedN === 1 ? 'itself' : 'themselves'}) ${linkedN === 1 ? 'is' : 'are'} listed with them` : ''}. Sort by any column with the buttons in the header.`;
  return section('wallets', 'Traced wallets', [filters, holder], sub);
}
function fundedCell(f) {
  if (!f) return h('span', { class: 'muted' }, 'not traced');
  if (!f.main) return h('span', { class: 'muted' }, f.fullHistory ? 'no SOL inflow found' : 'older wallet, no recent inflow');
  const m = f.main;
  const relays = Array.isArray(m.relays) ? m.relays.length : 0;
  return h('span', {}, txLink(m.sig, fmtSol(m.sol) || 'transfer'), ' from ', acct(m.source || m.from), relays ? [' ', h('span', { class: 'tag' }, `via ${relays} relay${relays > 1 ? 's' : ''}`)] : null);
}
function sentCell(sw) {
  const o = L.sentSummary(sw);
  if (!o || !o.dest) return '';
  const amount = fmtSol(o.sol) || 'SOL';
  // several transfers to one address: the total and the count, and a link to the first of them
  const many = o.count > 1;
  return h('span', {}, many ? `${amount} in ${fmtNum(o.count)} transfers` : o.sig ? txLink(o.sig, amount) : amount, ' to ', acct(o.dest),
    many && o.sig ? [' (', txLink(o.sig, 'first transfer'), ')'] : null,
    o.relays ? [' ', h('span', { class: 'tag' }, `via ${o.relays} relay${o.relays > 1 ? 's' : ''}`)] : null,
    o.others ? [' ', h('span', { class: 'tag' }, `and ${o.others} other address${o.others > 1 ? 'es' : ''}`)] : null);
}

// Method and data quality
function methodSection(c) {
  const run = L.firstRunText(c.usage);
  // each note only when the case file holds the number it states
  const notes = L.dataQualityNotes(c);
  const traced = L.tracedCount(c);
  const w = c.window && L.isFiniteNumber(c.window.from) && L.isFiniteNumber(c.window.to) ? c.window : null;
  const tradeCount = fmtNum(c.window && c.window.trades);
  const steps = [
    `CoinGecko API: token, pools, launchpad data and ${w ? `${tradeCount ? `all ${tradeCount}` : 'all the'} trades of the ${L.windowHours(w)} h window` : `${tradeCount ? `the ${tradeCount}` : 'the'} trades the case covers`}, with trades/range and include_anomalous=true.`,
    'Ledger: buy or sell is read from the token addresses, SOL only from SOL pairs. A second counts as a dump when at least 5 wallets sold in it, far above the usual busiest seconds, and the price fell at least 20% across it.',
    traced
      ? `Solana RPC: for ${fmtNum(traced)} wallet${traced === 1 ? '' : 's'} (dev, first-slot buyers, biggest launch buyers, dump sellers, top earners, big buyers and a random sample of small wallets) the SOL that arrived right before the first buy is traced back through pass-through relay wallets, and the SOL that left after the last sell is traced forward.`
      : 'Solana RPC: no wallets were traced for this case.',
    'Evidence rules: a link is proven when a transaction ties two wallets directly: they signed the same transaction, landed in one Jito bundle, one signed a plain transfer of this token to the other, one sold tokens for the other as its delegate, three or more sent SOL to the same quiet address in one slot, or the dev named the other to receive its creator fees; funding is proven when wallets were funded through pass-through relays and sent their SOL back to the same source. A link is likely when buys sit right after the create transaction, a wallet sent SOL to another trader, wallets sent SOL to the same address within minutes or traded in the same slots again and again, or funding came through relays, in one burst, or from one ordinary wallet. A group is proven only when proven ties join all of its wallets; otherwise it is likely. A shared funder alone is weak, because exchanges fund many unrelated wallets.',
  ];
  const limits = (Array.isArray(c.limits) ? c.limits : []).filter(x => typeof x === 'string' && x.trim());
  return section('method', 'Method, data and limits', h('div', { class: 'method-grid' },
    h('div', { class: 'card' },
      h('h3', {}, 'How this case was built'),
      h('ol', { class: 'method-steps' }, steps.map(x => h('li', {}, x))),
      h('p', { class: run.recorded ? 'cost' : 'cost muted' }, run.text),
      h('p', {}, extLink(L.README_METHOD, 'The full method in the README'))),
    h('div', { class: 'card' },
      h('h3', {}, 'Data quality'),
      notes.length ? h('ul', { class: 'plain' }, notes.map(x => h('li', {}, richText(x, rolesOf(c))))) : h('p', { class: 'muted' }, 'This case file records no data quality notes.'),
      limits.length ? [h('h3', { id: 'limits', tabindex: '-1' }, 'What this cannot show'),
        h('ul', { class: 'plain' }, limits.map(x => h('li', {}, richText(x, rolesOf(c)))))] : null)));
}

// Job
function showJob(id, mintParam, tk) {
  document.title = 'Investigation in progress | Rug Detective';
  let mint = L.isAddress(mintParam) ? mintParam : null;
  const head = h('h1', {}, 'Investigating');
  const mintLine = h('p', { class: 'mono mint' }, mint || '');
  const wait = h('p', { class: 'wait', 'aria-live': 'polite' }, 'Asking the server about this investigation...');
  const fill = h('div', { class: 'bar-fill' });
  const bar = h('div', { class: 'bar', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': '0', 'aria-label': 'Investigation progress' }, fill);
  const log = h('ol', { class: 'progress-log', 'aria-label': 'Steps so far' });
  const sub = h('p', { class: 'muted' }, 'Each step is a real batch of CoinGecko and Solana calls. You can leave this page: the case file opens on its own token page when it is done.');
  const actions = h('div', { class: 'actions' });
  const tabState = h('span', { class: 'tab-src' }, 'live');
  $app.replaceChildren(h('section', { class: 'card job' }, h('div', { class: 'folder-tab' }, h('span', {}, 'Investigation'), tabState), head, mintLine, wait, bar, sub, log, actions));

  let es = null, timer = null, stopped = false, seen = 0, base = null, pollOnly = typeof EventSource !== 'function', delay = 3000, status = null;
  const stop = () => { stopped = true; clearTimeout(timer); if (es) { es.close(); es = null; } };
  onLeave(stop);
  const setPct = p => { fill.style.width = `${Math.max(2, Math.min(100, p))}%`; bar.setAttribute('aria-valuenow', String(Math.round(p))); };
  const schedule = ms => { if (stopped) return; clearTimeout(timer); timer = setTimeout(load, ms); };

  function addEvent(e) {
    if (!e || typeof e !== 'object') return;
    if (base == null && L.isFiniteNumber(e.t)) base = e.t;
    const pct = L.stageProgress(e);
    if (pct != null) setPct(pct);
    const row = h('li', { class: `row${e.stage === 'error' ? ' error' : ''}`, dataset: { stage: e.stage || '' } },
      h('span', { class: 't' }, `${L.jobElapsed(e.t, base)} s`), h('span', { class: 'stage' }, L.stageName(e.stage)), h('span', { class: 'msg' }, e.message || ''));
    const last = log.lastElementChild;
    if (last && last.dataset.stage === e.stage && L.isFiniteNumber(e.total)) last.replaceWith(row); else log.append(row);
    delay = 3000;
    if (e.stage === 'complete') finish();
    else if (e.stage === 'error') fail(e.message);
    else if (status === 'queued' && e.stage) {
      // a stage arrived, so the job left the queue: say so now and ask the server for its new estimate
      status = 'running';
      wait.textContent = 'Running.';
      schedule(50);
    }
  }
  function applyLog(list) {
    if (!Array.isArray(list)) return;
    for (const e of list.slice(seen)) { if (stopped) break; addEvent(e); }
    seen = Math.max(seen, list.length);
  }
  function showWait(j) {
    status = j.status;
    if (j.status === 'queued') wait.textContent = `Waiting in line: ${j.position > 1 ? `${j.position - 1} ahead` : 'next up'}. Expected to finish in ${L.fmtEta(j.etaSec)}.`;
    else if (j.status === 'running') wait.textContent = `Running. Expected to finish in ${L.fmtEta(j.etaSec)}${L.isFiniteNumber(j.typicalSec) ? `; recent cases took ${L.fmtEta(j.typicalSec)}` : ''}.`;
  }
  async function load() {
    if (stopped) return;
    let j;
    try { j = await api(`/api/jobs/${id}`); }
    catch (err) {
      if (stopped || stale(tk)) return;
      if (err.status === 404) return gone();
      delay = Math.min(30000, delay * 1.6);
      return schedule(delay);
    }
    if (stopped || stale(tk)) return;
    if (j.mint && L.isAddress(j.mint)) { mint = j.mint; mintLine.textContent = mint; }
    if (j.status === 'done') return openCase();
    if (j.status === 'error') return fail(j.error || 'The investigation stopped.');
    if (base == null) base = L.jobBase(j);
    showWait(j);
    applyLog(j.log);
    if (stopped) return;
    if (!pollOnly && !es) openStream();
    if (pollOnly) { delay = Math.min(30000, delay * 1.4); schedule(delay); } else schedule(15000);
  }
  function openStream() {
    try { es = new EventSource(`/api/jobs/${id}/events`); }
    catch { pollOnly = true; return; }
    window.__es = es; // video/render.mjs hooks the stream of the job page
    let idx = 0;
    es.onopen = () => { idx = 0; };
    es.onmessage = ev => {
      idx++;
      if (idx <= seen) return; // a reconnect sends the whole log again
      seen = idx;
      let e;
      try { e = JSON.parse(ev.data); } catch { return; }
      addEvent(e);
    };
    es.onerror = () => {
      if (stopped || !es) return;
      if (es.readyState === 2) { es.close(); es = null; pollOnly = true; delay = 3000; schedule(delay); } // closed for good: poll
    };
  }
  async function openCase() {
    stop();
    setPct(100);
    head.textContent = 'Case ready';
    if (mint) return go(`/case/${mint}`, { replace: true });
    wait.textContent = 'The investigation finished.';
    actions.replaceChildren(h('a', { class: 'btn', href: '/', 'data-nav': '' }, 'Back to cases'));
  }
  function finish() { stop(); setPct(100); head.textContent = 'Case ready'; tabState.textContent = 'done'; wait.textContent = 'Opening the case file...'; setTimeout(() => { if (!stale(tk)) { if (mint) go(`/case/${mint}`, { replace: true }); else load(); } }, 700); }
  function fail(msg) {
    stop();
    document.title = 'Investigation stopped | Rug Detective';
    head.textContent = 'The investigation stopped';
    tabState.textContent = 'stopped';
    wait.textContent = msg || 'The investigation stopped.';
    wait.classList.add('error');
    actions.replaceChildren(h('a', { class: 'btn ghost', href: '/', 'data-nav': '' }, 'Back to cases'));
  }
  async function gone() {
    stop();
    if (mint) {
      try { await api(`/api/cases/${mint}`); if (!stale(tk)) go(`/case/${mint}`, { replace: true }); return; }
      catch { /* no case: say so below */ }
    }
    if (stale(tk)) return;
    document.title = 'Investigation ended | Rug Detective';
    head.textContent = 'This investigation is no longer running';
    tabState.textContent = 'ended';
    wait.textContent = 'The job link has expired, or the server restarted before the job finished.';
    bar.hidden = true; sub.hidden = true;
    // replaceChildren would print a null as the text "null": leave the second link out instead
    const links = [h('a', { class: 'btn', href: '/', 'data-nav': '' }, 'Back to cases')];
    if (mint) links.push(h('a', { class: 'btn ghost', href: `/case/${mint}`, 'data-nav': '' }, 'Open the token page'));
    actions.replaceChildren(...links);
  }
  load();
}

// Agent
async function showAgent(tk) {
  document.title = 'The agent | Rug Detective';
  $app.replaceChildren(loading('Reading the agent log...'));
  await statusReady;
  if (stale(tk)) return;
  const absent = Promise.reject(Object.assign(new Error('Not found'), { status: 404 }));
  absent.catch(() => {});
  const [ag, cs] = await Promise.allSettled([isDemo() || agentMissing ? absent : api('/api/agent'), api('/api/cases')]);
  if (stale(tk)) return;
  const list = cs.status === 'fulfilled' && Array.isArray(cs.value) ? cs.value : [];
  if (ag.status === 'fulfilled' && ag.value) { AGENT = ag.value; renderChip(); return renderAgent(ag.value, list); }
  const err = ag.reason || {};
  if (err.status === 404 || err.status === 405) agentMissing = true;
  renderAgentMissing(err, list);
}

// The MCP server (src/mcp.mjs): its tools, so a visitor sees how Claude or another agent can use this one
const MCP_TOOLS = [
  ['investigate_token', 'run a full investigation of a token and get its findings with transaction links'],
  ['get_case', 'read a saved case'],
  ['list_cases', 'list every saved case with its verdict'],
  ['get_wallet', 'roles, trades, funding trail and exits of one wallet in a case'],
  ['trace_wallet_funding', 'follow the SOL that reached a wallet back through relay wallets to its source'],
  ['verify_case', 'check a case against its seal on Solana'],
  ['agent_log', 'the agent wallet, its seals, the watch runs and their decisions'],
];
function mcpSection() {
  return section('mcp', 'Use the agent from Claude or any MCP client', h('div', { class: 'card mcp' },
    h('p', {}, 'The same agent runs as an MCP server, so Claude Desktop, Claude Code or another agent can call it as a tool. Add it to Claude Code with:'),
    h('p', { class: 'mcp-cmd' }, h('span', { class: 'mono cmd' }, 'claude mcp add rug-detective node /path/to/rug-detective/src/mcp.mjs'), ' ', copyButton('claude mcp add rug-detective node /path/to/rug-detective/src/mcp.mjs', 'command')),
    h('ul', { class: 'mcp-tools' }, MCP_TOOLS.map(([name, what]) => h('li', {}, h('span', { class: 'mono' }, name), `: ${what}`))),
    h('p', { class: 'muted small' }, 'Every answer carries the case findings with their Solana transaction links. ', extLink(L.REPO, 'Setup on GitHub'), '.')),
  'The tools of the self-hosted server (src/mcp.mjs).');
}

const AGENT_NOTE = 'The agent opens the crash with the steepest one-minute fall weighted by volume. Once a day it also opens one random eligible crash as a control, so its picks can be compared with chance. These are counts, not an accuracy score.';

// a = the /api/agent answer, or null where the agent log is not served (the static demo)
function agentIntro(a) {
  const base = 'It watches CoinGecko for crashed pump.fun pools, decides on its own which crash to open, investigates it';
  const seal = !a ? ', and on a server with an agent wallet it writes each finished case to Solana as a seal anyone can check.'
    : a.wallet && a.wallet.address ? ', and writes each finished case to Solana as a seal anyone can check.'
      : ', and can write each finished case to Solana as a seal (sealing is off on this server right now).';
  return h('section', { class: 'agent-intro' },
    h('p', { class: 'eyebrow' }, 'Agent log'),
    h('h1', {}, 'The agent'),
    h('p', { class: 'lede' }, base + seal));
}

// byKey counts the stamp each case wears (as on the home page), so "not a crash" has its own row; ties
// (L.caseStats, from the case list) are the slate end of the proven and likely bars, as the cards show them
function levelBars(byKey, total, watchCount, ties) {
  const keys = L.STAMP_ORDER.filter(k => k !== 'notcrash' || (byKey.notcrash || 0) > 0);
  const max = Math.max(1, ...keys.map(k => byKey[k] || 0));
  const tieOf = k => (ties && ties[k]) || 0;
  const tieParts = ['proven', 'likely'].filter(k => tieOf(k) > 0).map(k => `${fmtNum(tieOf(k))} ${k}`);
  return h('div', { class: 'card' },
    h('ul', { class: 'level-bars' }, keys.map(k => h('li', {},
      h('span', { class: 'lb-name' }, h('i', { class: `mk mk-${k}`, 'aria-hidden': 'true' }), k === 'notcrash' ? 'Not a crash' : L.LEVEL[k].badge),
      h('span', { class: 'lb-track' }, h('span', { class: `lb-fill lf-${k}`, dataset: { w: String((byKey[k] || 0) / max) } },
        tieOf(k) ? h('span', { class: 'lb-tie', dataset: { w: String(tieOf(k) / byKey[k]) } }) : null)),
      h('span', { class: 'lb-n' }, fmtNum(byKey[k] || 0))))),
    h('p', { class: 'muted small' }, `${fmtNum(total)} case${total === 1 ? '' : 's'} on file${watchCount != null ? `, ${fmtNum(watchCount)} found by watch mode` : ''}.`,
      tieParts.length ? ` The slate end of a bar counts the ties (PROVEN TIE, LIKELY TIE: ${tieParts.join(', ')}), groups not named as the cause of the crash.` : ''));
}
function sizeBars(root) { for (const el of root.querySelectorAll('.lb-fill, .lb-tie')) el.style.width = `${Math.round(Number(el.dataset.w) * 100)}%`; }

function renderAgentMissing(err, list) {
  const st = L.caseStats(list);
  const missing = err.status === 404 || err.status === 405;
  const box = h('div', { class: 'agent-page' },
    agentIntro(null),
    h('section', { class: 'card empty' },
      h('h2', {}, missing ? 'The agent log lives on the live server' : 'The agent log could not be loaded'),
      missing
        ? h('p', {}, 'This copy of the site serves saved cases only, so it has no agent wallet, seal feed or scan log. On the self-hosted server the agent scans CoinGecko for crashed pump.fun pools on a timer and opens the steepest crash on its own; with an agent wallet set, it writes each finished case to Solana as a seal.')
        : h('p', { class: 'error' }, err.message || 'Unknown error'),
      h('div', { class: 'actions' }, extLink(L.REPO, 'Source and setup on GitHub'), missing ? null : h('button', { type: 'button', class: 'btn ghost', onclick: () => route() }, 'Try again'))),
    list.length ? section('levels', 'Cases by verdict level', levelBars(st.byKey, st.total, st.watch, st.ties)) : null,
    mcpSection(),
    h('p', { class: 'note' }, AGENT_NOTE));
  $app.replaceChildren(box);
  sizeBars(box);
}

function renderAgent(a, list) {
  const now = Date.now() / 1000;
  const byMint = new Map(list.map(c => [c.mint, c]));
  const wallet = a.wallet;
  const seals = Array.isArray(a.seals) ? a.seals : [];
  const sealedMints = wallet && L.isFiniteNumber(wallet.sealedCases) ? wallet.sealedCases : new Set(seals.map(x => x.mint)).size;
  const partialCount = !(wallet && L.isFiniteNumber(wallet.sealedCases)) && seals.length >= 30;
  const walletCluster = (wallet && wallet.cluster) || (seals[0] && seals[0].cluster) || 'mainnet-beta';
  const watch = a.watch || {};
  const runs = L.sortRunsNewest(watch.lastRuns);
  const next = L.nextScanSec(watch, now);
  const cases = a.cases || L.caseStats(list);
  const byLevel = cases.byLevel || {};

  const walletSec = section('wallet', 'Agent wallet', h('div', { class: 'card wallet-card' }, wallet && wallet.address
    ? [h('p', { class: 'wallet-addr' }, acct(wallet.address), ' ', copyButton(wallet.address, 'agent wallet address')),
      h('dl', { class: 'kv' },
        h('div', {}, h('dt', {}, 'Balance'), h('dd', {}, L.isFiniteNumber(wallet.balanceSol) ? fmtSol(wallet.balanceSol, 4) : 'not available right now')),
        h('div', {}, h('dt', {}, 'Cases sealed'), h('dd', {}, `${fmtNum(sealedMints)}${partialCount ? ' in the latest 30 seals' : ''}`)),
        walletCluster === 'devnet' ? h('div', {}, h('dt', {}, 'Cluster'), h('dd', {}, 'devnet')) : null,
        h('div', {}, h('dt', {}, 'What it signs'), h('dd', {}, 'one SPL Memo transaction per seal'))),
      h('p', {}, extLink(`https://solscan.io/account/${wallet.address}${walletCluster === 'devnet' ? '?cluster=devnet' : ''}`, 'See every transaction of this wallet on Solscan'))]
    : h('p', { class: 'muted' }, 'Sealing is off on this server: no agent wallet is set.')));

  const sealRows = seals.map(x => {
    const known = byMint.get(x.mint);
    return h('li', { class: 'seal-row' },
      // the sealed level; the tie variant comes from the case on file when it still has that level
      h('div', { class: 'sr-top' }, known && known.verdict && known.verdict.level === x.level ? caseStamp(known, { small: true }) : stamp(x.level && L.LEVEL[x.level] ? x.level : 'none', { small: true }),
        h('a', { href: `/case/${x.mint}`, 'data-nav': '', class: 'sr-name' }, x.symbol || (known && known.symbol) || x.mint),
        h('span', { class: 'muted small' }, L.utcFull(L.toSec(x.t)) || '')),
      h('p', { class: 'mono hash' }, x.sha256 || ''),
      h('p', { class: 'sr-links' }, x.sig ? txLink(x.sig, 'Seal transaction', x.cluster) : null, h('a', { href: `/case/${x.mint}`, 'data-nav': '' }, 'Case file')));
  });
  const sealSec = section('seals', 'Seal feed', h('div', { class: 'card' }, seals.length ? h('ol', { class: 'seal-feed' }, sealRows) : h('p', { class: 'muted' }, 'No case has been sealed yet.')), 'Newest first. Each seal is one SPL Memo transaction with the case verdict and the sha256 of its evidence.');

  const runBlocks = runs.map(run => {
    const sm = L.runSummary(run);
    const cands = Array.isArray(run.candidates) ? run.candidates : [];
    const decision = d => h('span', { class: `decision d-${d || 'skip'}` }, d === 'investigate' ? 'Investigate' : d === 'control' ? 'Control' : 'Skip');
    const caseCell = x => {
      const k = byMint.get(x.mint);
      const v = x.verdict || (k && k.verdict) || null;
      return v ? h('a', { href: `/case/${x.mint}`, 'data-nav': '', class: 'case-link' }, caseStamp({ verdict: v }, { small: true })) : '';
    };
    const table = cands.length ? sortableTable([
      // a long pool name is cut with an ellipsis (names only; a mint shown instead stays in full)
      { label: 'Token', cell: x => (x.name ? h('span', { class: 'cell-name', title: x.name }, x.name) : x.mint ? h('span', { class: 'mono addr' }, x.mint) : '') },
      { label: '24 h change', num: true, cell: x => fmtPct(x.change24h) ?? '', sort: x => x.change24h ?? 0 },
      { label: '24 h volume', num: true, cell: x => fmtUsd(x.volume24h) ?? '', sort: x => x.volume24h ?? 0 },
      { label: 'Steepest minute', num: true, cell: x => fmtPct(x.steepestFallPct) ?? '', sort: x => x.steepestFallPct ?? -1 },
      { label: 'Score', num: true, cell: x => (L.isFiniteNumber(x.score) ? fmtNum(x.score, 1) : h('span', { class: 'muted' }, 'not scored')), sort: x => x.score ?? -1 },
      { label: 'Decision', cell: x => decision(x.decision), sort: x => ({ investigate: 2, control: 1 })[x.decision] || 0 },
      { label: 'Reason', wrap: true, cell: x => x.reason || '' },
      { label: 'Case', cell: caseCell },
    ], cands, { page: 10, label: `Candidates of the scan at ${L.utcStamp(sm.t)}` })
      // the same words as the home page's agent strip: "OpenFile: -94% in 24 h"
      : (sm.opened.length ? h('ul', { class: 'plain' }, sm.opened.map(o => h('li', {}, h('a', { href: `/case/${o.mint}`, 'data-nav': '' }, (o.name || '').replace(/ \/ SOL$/, '') || o.mint), o.reason ? `: ${o.reason}` : L.isFiniteNumber(o.change24h) ? `: ${fmtPct(o.change24h)} in 24 h` : ''))) : null);
    return h('li', { class: 'run' },
      h('div', { class: 'run-head' }, h('span', { class: 'run-dot', 'aria-hidden': 'true' }),
        h('h3', {}, L.utcStamp(sm.t) || 'Unknown time'),
        h('span', { class: 'muted small' }, [L.runCountText(sm, 'pools'), sm.opened.length ? `${sm.opened.length} opened` : 'nothing opened', sm.control ? 'one control pick' : null].filter(Boolean).join(', '))),
      sm.error ? h('p', { class: 'error small' }, `The scan stopped: ${sm.error}`) : null,
      sm.formula ? h('p', { class: 'small muted' }, 'Score: ', h('span', { class: 'mono' }, sm.formula)) : null,
      table);
  });
  const watchSec = section('watch', 'Watch mode', [
    h('div', { class: 'card' }, h('dl', { class: 'kv' },
      h('div', {}, h('dt', {}, 'Status'), h('dd', {}, watch.enabled ? 'on' : 'off')),
      L.isFiniteNumber(watch.intervalMin) ? h('div', {}, h('dt', {}, 'Interval'), h('dd', {}, `a scan every ${watch.intervalMin} min`)) : null,
      h('div', {}, h('dt', {}, 'Next scan'), h('dd', {}, next ? `${L.utcFull(next)} (${Math.max(0, Math.round((next - now) / 60))} min from now)` : watch.enabled ? 'not scheduled yet' : 'watch mode is off'))),
    h('p', { class: 'note' }, AGENT_NOTE)),
    runs.length ? h('ol', { class: 'runs' }, runBlocks) : h('p', { class: 'muted' }, 'No scan has run yet.'),
  ], 'Every scan scores the crashed pools it finds and says why each one was opened or skipped.');

  const cr = a.credits || {};
  const meter = (label, used, cap, extra) => {
    const share = L.isFiniteNumber(used) && L.isFiniteNumber(cap) && cap > 0 ? Math.min(1, used / cap) : null;
    return h('div', { class: 'meter' },
      h('div', { class: 'meter-k' }, h('span', {}, label), h('span', { class: 'meter-v' }, L.isFiniteNumber(used) ? `${fmtNum(used)}${L.isFiniteNumber(cap) ? ` of ${fmtNum(cap)}` : ''}` : 'not reported')),
      share != null ? h('div', { class: 'meter-track' }, h('span', { class: 'meter-fill', dataset: { w: String(share) } })) : null,
      extra ? h('p', { class: 'muted small' }, extra) : null);
  };
  // heliusUsed is every Helius credit of the month (watch mode and requests); each cap stops one of them
  const caps = [
    L.isFiniteNumber(cr.manualCap) ? `Requested investigations stop at ${fmtNum(cr.manualCap)} credits` : null,
    L.isFiniteNumber(cr.watchCap) ? `watch mode pauses at ${fmtNum(cr.watchCap)}` : null,
  ].filter(Boolean);
  const capNote = caps.length ? `${caps.join('; ')}.`.replace(/^w/, 'W') : null;
  const creditSec = section('credits', 'Credits used this month', h('div', { class: 'card meters' },
    meter('Helius credits used this month (watch mode and requests)', cr.heliusUsed, cr.manualCap, capNote),
    meter('CoinGecko API calls', cr.cgUsed, cr.cgCap)));

  // from the case list when it loaded (the stamp rule of the home page), else the server's counts
  const listStats = list.length ? L.caseStats(list) : null;
  const levelCounts = listStats ? listStats.byKey : byLevel;
  const levelsSec = section('levels', 'Cases by verdict level', levelBars(levelCounts, list.length || (cases.count ?? 0), listStats ? listStats.watch : null, listStats ? listStats.ties : null));
  const page = h('div', { class: 'agent-page' }, agentIntro(a), walletSec, sealSec, watchSec, mcpSection(), creditSec, levelsSec);
  $app.replaceChildren(page);
  for (const el of page.querySelectorAll('.meter-fill')) el.style.width = `${Math.max(1, Math.round(Number(el.dataset.w) * 100))}%`;
  sizeBars(page);
}

// Start
// the sticky header's real height (it wraps to two rows on mid widths and is static on phones), so
// scroll-padding keeps focused links and section jumps clear of it
(function trackHeader() {
  const head = document.querySelector('.site-head');
  if (!head) return;
  const set = () => {
    const sticky = getComputedStyle(head).position === 'sticky';
    document.documentElement.style.setProperty('--sticky-h', `${sticky ? Math.ceil(head.getBoundingClientRect().height) : 0}px`);
  };
  if (typeof ResizeObserver === 'function') new ResizeObserver(set).observe(head);
  window.addEventListener('resize', set);
  set();
})();
if (VIDEO_URL) for (const el of document.querySelectorAll('[data-video]')) { el.href = VIDEO_URL; el.hidden = false; }
// the first page waits at most 1.2 s for the status; a later answer redraws the chip and the agent panel
refreshStatus();
Promise.race([statusReady, new Promise(resolve => setTimeout(resolve, 1200))]).finally(() => { route(); });
setInterval(refreshStatus, 60000);
