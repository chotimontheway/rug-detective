// Case page charts. Each SVG is sized from its container (1 unit = 1 CSS pixel) and redrawn when the
// container changes width, so text stays readable on a phone. Tooltips work with mouse, touch and keys.
import { h, s, txLink, acct, onWidth } from './dom.js';
import {
  chartEvents, chartViews, timeTicks, niceTicks, fmtUsd, fmtUsdAxis, fmtSol, fmtNum, fmtPct,
  utcStamp, utcStampS, utcHM, burstSellers, burstSpanText, feeUpperBound, feeShareOnly, crashShareText, fmtSolSigned, funderSummary,
} from './lib.js';

// Timeline
export function timeline(c) {
  const S = (c.market && c.market.series) || [];
  const views = chartViews(c);
  if (!views.length) return h('p', { class: 'muted' }, 'There is no minute price data for this case.');
  const events = chartEvents(c);
  const numbered = events.filter(e => e.inWindow);
  const outside = events.filter(e => !e.inWindow);
  const bursts = ((c.market && c.market.bursts) || []).filter(b => b && Number.isFinite(b.start));
  const peak = c.market.peak;

  let cur = 0, width = 0, sel = null; // sel = index into the visible points
  let pts = [], geo = null;
  const wrap = h('div', { class: 'chart-wrap' });
  const tip = h('div', { class: 'tooltip', role: 'status', 'aria-live': 'polite' });
  const toggle = views.length > 1 ? h('div', { class: 'seg', role: 'group', 'aria-label': 'Chart range' }) : null;
  const caption = h('p', { class: 'chart-note' });

  const setView = i => { cur = i; sel = null; renderToggle(); draw(); };
  function renderToggle() {
    if (!toggle) return;
    toggle.replaceChildren(...views.map((v, i) => h('button', { type: 'button', 'aria-pressed': String(i === cur), onclick: () => setView(i) }, v.label)));
  }

  function draw() {
    if (!width) return;
    const v = views[cur];
    const x0 = v.x0, x1 = v.x1;
    pts = S.filter(p => p[0] >= x0 - 60 && p[0] <= x1);
    if (!pts.length) pts = S.slice(0, 1);
    const narrow = width < 560;
    const L = narrow ? 48 : 62, R = 12;
    const iw = Math.max(40, width - L - R);
    const xs = t => L + (t - x0) / (x1 - x0) * iw;
    // event marker rows: each marker goes to the first row where it keeps 20 px from the previous one
    const lastX = [], rowOf = new Map();
    for (const e of numbered) {
      if (e.t < x0 || e.t > x1) continue;
      const x = xs(e.t);
      let r = 0;
      while (lastX[r] != null && x - lastX[r] < 20) r++;
      lastX[r] = x; rowOf.set(e.n, r);
    }
    const rows = Math.max(1, lastX.length);
    const TITLE = 18, ROWH = 20;
    const T = TITLE + rows * ROWH + 6;
    const PH = narrow ? 190 : 250;
    const VG = 16, VH = narrow ? 46 : 62;
    const ticks = timeTicks(x0, x1, iw);
    const XA = ticks.dated ? 36 : 22;
    const H = T + PH + VG + VH + XA;
    const vTop = T + PH + VG;

    const ymax = (Math.max(...pts.map(p => p[1])) || 1) * 1.1;
    const ys = val => T + (1 - val / ymax) * PH;
    const vmax = Math.max(...pts.map(p => p[2] || 0)) || 1;

    const svg = s('svg', { width, height: H, viewBox: `0 0 ${width} ${H}`, class: 'chart', role: 'img', tabindex: '0', 'aria-label': `Market cap and volume per minute, ${utcStamp(x0)} to ${utcStamp(x1)}. Use the left and right arrow keys to read values; the numbered events are listed below the chart.` });
    // y grid and labels
    for (const val of niceTicks(ymax / 1.1, narrow ? 3 : 4)) {
      const y = ys(val);
      svg.append(s('line', { x1: L, x2: width - R, y1: y, y2: y, class: val === 0 ? 'axis' : 'grid' }));
      svg.append(s('text', { x: L - 8, y: y + 4, 'text-anchor': 'end', class: 'tick' }, fmtUsdAxis(val)));
    }
    svg.append(s('text', { x: L, y: 12, class: 'axis-title' }, 'Market cap (USD)'));
    // burst spans, shaded across both panels
    for (const b of bursts) {
      const bx0 = xs(b.start), bx1 = xs((Number.isFinite(b.end) ? b.end : b.start) + 1);
      if (bx1 < L || bx0 > width - R) continue;
      const w = Math.max(5, bx1 - bx0), bx = Math.max(L, Math.min(bx0, width - R - w));
      svg.append(s('rect', { x: bx, y: T, width: w, height: vTop + VH - T, class: 'burst-span' }));
      svg.append(s('rect', { x: bx, y: T, width: w, height: 3, class: 'burst-cap' }));
    }
    // event drop lines and markers
    const markers = [];
    for (const e of numbered) {
      if (!rowOf.has(e.n)) continue;
      const x = xs(e.t), cy = TITLE + rowOf.get(e.n) * ROWH + 10;
      svg.append(s('line', { x1: x, x2: x, y1: cy + 9, y2: vTop + VH, class: 'drop' }));
      const g = s('g', { class: `marker ev-${e.type || 'event'}`, tabindex: '0', role: 'button', 'aria-label': `Event ${e.n}: ${e.label}, ${utcStampS(e.t)}` },
        s('circle', { cx: x, cy, r: 12, class: 'hit' }),
        s('circle', { cx: x, cy, r: 8.5, class: 'dot' }),
        s('text', { x, y: cy + 3.5, 'text-anchor': 'middle', class: 'num' }, String(e.n)));
      const show = () => showEvent(e);
      g.addEventListener('pointerenter', show);
      g.addEventListener('focus', show);
      g.addEventListener('click', show);
      g.addEventListener('blur', hide);
      markers.push(g);
    }
    // market cap line
    const d = pts.map((p, i) => `${i ? 'L' : 'M'}${xs(p[0]).toFixed(1)},${ys(p[1]).toFixed(1)}`).join('');
    svg.append(s('path', { d, class: 'mcap-line' }));
    // the peak, labelled directly (the one extreme worth a label)
    if (peak && Number.isFinite(peak.t) && peak.t >= x0 && peak.t <= x1) {
      const px = xs(peak.t), py = ys(peak.mcap);
      svg.append(s('circle', { cx: px, cy: py, r: 4.5, class: 'peak-dot' }));
      const right = px < width - 130;
      svg.append(s('text', { x: right ? px + 9 : px - 9, y: Math.max(T + 12, py + 4), 'text-anchor': right ? 'start' : 'end', class: 'peak-label' }, `Peak ${fmtUsd(peak.mcap)}`));
    }
    // volume panel: its own small chart and scale, never a second axis on the price chart
    svg.append(s('text', { x: L, y: vTop - 4, class: 'axis-title' }, `Volume per minute, all trades (max ${fmtUsd(vmax)})`));
    svg.append(s('line', { x1: L, x2: width - R, y1: vTop + VH, y2: vTop + VH, class: 'axis' }));
    const perMin = iw / Math.max(1, (x1 - x0) / 60);
    const bw = Math.max(1, perMin > 4 ? perMin - 2 : perMin - 0.5);
    for (const p of pts) {
      const hgt = (p[2] || 0) / vmax * VH;
      if (hgt < 0.4) continue;
      svg.append(s('rect', { x: xs(p[0]), y: vTop + VH - hgt, width: bw, height: hgt, class: 'vol-bar' }));
    }
    // time labels
    for (const tk of ticks.ticks) {
      const x = xs(tk.t);
      if (x < L - 2 || x > width - R + 2) continue;
      const anchor = x < L + 24 ? 'start' : x > width - R - 24 ? 'end' : 'middle';
      svg.append(s('line', { x1: x, x2: x, y1: vTop + VH, y2: vTop + VH + 4, class: 'axis' }));
      svg.append(s('text', { x, y: vTop + VH + 16, 'text-anchor': anchor, class: 'tick' }, tk.label));
      if (tk.sub) svg.append(s('text', { x, y: vTop + VH + 30, 'text-anchor': anchor, class: 'tick sub' }, tk.sub));
    }
    // crosshair and hit layer
    const cross = s('line', { y1: T, y2: vTop + VH, class: 'cross', visibility: 'hidden' });
    const dot = s('circle', { r: 4.5, class: 'cross-dot', visibility: 'hidden' });
    const hit = s('rect', { x: L, y: T, width: iw, height: vTop + VH - T, class: 'hit-area' });
    svg.append(cross, dot, hit, ...markers);
    geo = { xs, ys, L, iw, x0, x1, cross, dot, svg, T, H };

    const nearest = clientX => {
      const r = svg.getBoundingClientRect();
      const t = x0 + ((clientX - r.left) - L) / iw * (x1 - x0);
      let best = 0;
      for (let i = 1; i < pts.length; i++) if (Math.abs(pts[i][0] - t) < Math.abs(pts[best][0] - t)) best = i;
      return best;
    };
    hit.addEventListener('pointermove', ev => { sel = nearest(ev.clientX); showPoint(sel); });
    hit.addEventListener('pointerdown', ev => { sel = nearest(ev.clientX); showPoint(sel); });
    hit.addEventListener('pointerleave', ev => { if (ev.pointerType === 'mouse') hide(); });
    svg.addEventListener('keydown', ev => {
      if (!pts.length) return;
      const step = ev.shiftKey ? 10 : 1;
      if (ev.key === 'ArrowRight') sel = Math.min(pts.length - 1, (sel ?? -1) + step);
      else if (ev.key === 'ArrowLeft') sel = Math.max(0, (sel ?? pts.length) - step);
      else if (ev.key === 'Home') sel = 0;
      else if (ev.key === 'End') sel = pts.length - 1;
      else if (ev.key === 'Escape') { hide(); return; }
      else return;
      ev.preventDefault();
      showPoint(sel);
    });
    svg.addEventListener('blur', ev => { if (!ev.relatedTarget || !svg.contains(ev.relatedTarget)) hide(); });
    wrap.replaceChildren(svg, tip);
    // numbered events this view leaves out (a zoomed view): say so, and how to see them
    const hidden = numbered.filter(e => e.t < x0 || e.t > x1).map(e => e.n);
    const hiddenNote = hidden.length && views.length > 1 ? ` ${hidden.length === 1 ? `Event ${hidden[0]} is` : `Events ${hidden.slice(0, -1).join(', ')} and ${hidden[hidden.length - 1]} are`} outside this view; choose Whole window to see ${hidden.length === 1 ? 'it' : 'them'}, or pick ${hidden.length === 1 ? 'it' : 'one'} in the list below.` : '';
    caption.replaceChildren(ticks.dated ? 'Times are UTC; each label carries its date.' : `Times are UTC, ${ticks.day}.`, ' Market cap is the trade price times the token supply; anomalous trades are left out of the price line and kept in the volume.', hiddenNote);
    if (sel != null && pts[sel]) showPoint(sel);
  }

  function place(x, y) {
    tip.style.display = 'block';
    const tw = tip.offsetWidth, th = tip.offsetHeight;
    let left = x + 14;
    if (left + tw > width - 4) left = x - tw - 14;
    tip.style.left = `${Math.max(4, left)}px`;
    tip.style.top = `${Math.max(4, Math.min(y - th / 2, (geo ? geo.H : 300) - th - 4))}px`;
  }
  function showPoint(i) {
    const p = pts[i];
    if (!p || !geo) return;
    const x = geo.xs(p[0]), y = geo.ys(p[1]);
    geo.cross.setAttribute('x1', x); geo.cross.setAttribute('x2', x); geo.cross.setAttribute('visibility', 'visible');
    geo.dot.setAttribute('cx', x); geo.dot.setAttribute('cy', y); geo.dot.setAttribute('visibility', 'visible');
    const here = numbered.filter(e => e.t >= p[0] && e.t < p[0] + 60);
    tip.replaceChildren(
      h('div', { class: 'tip-time' }, utcStamp(p[0])),
      h('div', {}, h('b', {}, fmtUsd(p[1])), ' market cap'),
      h('div', {}, h('b', {}, fmtUsd(p[2] || 0)), ' volume in this minute'),
      ...here.map(e => h('div', { class: 'tip-ev' }, h('span', { class: 'num' }, String(e.n)), e.label)),
      ...bursts.filter(b => b.start < p[0] + 60 && (Number.isFinite(b.end) ? b.end : b.start) >= p[0]).map(b => h('div', { class: 'tip-ev' }, `Burst of selling: ${fmtNum(burstSellers(b))} wallets within ${burstSpanText(b)}`)));
    place(x, y);
  }
  function showEvent(e) {
    if (!geo) return;
    const x = geo.xs(e.t);
    geo.cross.setAttribute('x1', x); geo.cross.setAttribute('x2', x); geo.cross.setAttribute('visibility', 'visible');
    geo.dot.setAttribute('visibility', 'hidden');
    const p = pts.reduce((best, q) => (Math.abs(q[0] - e.t) < Math.abs(best[0] - e.t) ? q : best), pts[0]);
    tip.replaceChildren(...[
      h('div', { class: 'tip-time' }, utcStampS(e.t)),
      h('div', { class: 'tip-ev' }, h('span', { class: 'num' }, String(e.n)), e.label),
      p ? h('div', {}, h('b', {}, fmtUsd(p[1])), ' market cap that minute') : null].filter(Boolean));
    place(x, geo.T + 20);
  }
  function hide() {
    tip.style.display = 'none';
    if (geo) { geo.cross.setAttribute('visibility', 'hidden'); geo.dot.setAttribute('visibility', 'hidden'); }
  }
  // a list item focuses its event, switching to the whole window when the event is outside the view
  function focusEvent(e) {
    const v = views[cur];
    if ((e.t < v.x0 || e.t > v.x1) && views.length > 1) setView(views.findIndex(x => x.key === 'all'));
    const m = wrap.querySelector(`.marker[aria-label^="Event ${e.n}:"]`);
    if (m) { m.focus({ preventScroll: true }); showEvent(e); wrap.scrollIntoView({ block: 'nearest', behavior: window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); }
  }

  const legend = h('div', { class: 'legend' },
    h('span', {}, h('i', { class: 'key-line' }), 'Market cap'),
    h('span', {}, h('i', { class: 'key-bar' }), 'Volume per minute'),
    bursts.length ? h('span', {}, h('i', { class: 'key-span' }), 'Burst of selling (dump rule)') : null,
    numbered.length ? h('span', {}, h('i', { class: 'key-num' }, '1'), 'Numbered event, listed below') : null);
  const list = numbered.length ? h('ol', { class: 'events', 'aria-label': 'Events on the chart' }, numbered.map(e => h('li', {},
    h('button', { type: 'button', class: 'ev-btn', onclick: () => focusEvent(e), 'aria-label': `Show event ${e.n} on the chart` }, h('span', { class: 'num' }, String(e.n))),
    h('div', { class: 'ev-body' }, h('span', { class: 'ev-time' }, utcStampS(e.t)), ' ', h('span', {}, e.label), e.sig ? h('span', {}, ' ', txLink(e.sig, 'transaction')) : null)))) : null;
  const out = outside.length ? h('p', { class: 'chart-note' }, 'Outside the analysed window: ', outside.map((e, i) => [i ? '; ' : '', `${e.label} at ${utcStamp(e.t)}`]), '.') : null;

  // the chart's table view, built when opened
  const details = h('details', { class: 'table-view' }, h('summary', {}, 'Show the minute data as a table'));
  details.addEventListener('toggle', () => {
    if (!details.open || details.querySelector('table')) return;
    const rows = S.map(p => h('tr', {}, h('td', {}, utcStamp(p[0])), h('td', { class: 'n' }, fmtUsd(p[1])), h('td', { class: 'n' }, fmtUsd(p[2] || 0))));
    details.append(h('div', { class: 'table-wrap tall' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Minute (UTC)'), h('th', { scope: 'col', class: 'n' }, 'Market cap'), h('th', { scope: 'col', class: 'n' }, 'Volume'))), h('tbody', {}, rows))));
  });

  renderToggle();
  const fig = h('figure', { class: 'timeline' }, toggle ? h('div', { class: 'chart-bar' }, toggle) : null, legend, wrap, caption, list, out, details);
  onWidth(wrap, w => { width = w; draw(); });
  return fig;
}

// A small market cap chart for the home page's case file: the default (launch to crash) view, the bursts
// of selling shaded and the peak labelled. Sized from its container like the timeline.
export function sparkline(c, { height = 128 } = {}) {
  const S = (c.market && c.market.series) || [];
  const views = chartViews(c);
  if (!views.length) return null;
  // the home page's small chart tells launch to crash when there is such a view
  const v = views.find(x => x.key === 'focus') || views[0];
  const bursts = ((c.market && c.market.bursts) || []).filter(b => b && Number.isFinite(b.start));
  const peak = c.market.peak;
  const wrap = h('div', { class: 'spark-wrap' });
  onWidth(wrap, W => {
    const pts = S.filter(p => p[0] >= v.x0 - 60 && p[0] <= v.x1);
    if (pts.length < 2) { wrap.replaceChildren(); return; }
    const P = 4, TOP = 22, H = height, BASE = H - 4;
    const ymax = (Math.max(...pts.map(p => p[1])) || 1) * 1.04;
    const xs = t => P + (t - v.x0) / (v.x1 - v.x0) * (W - 2 * P);
    const ys = val => TOP + (1 - val / ymax) * (BASE - TOP);
    const label = peak && Number.isFinite(peak.mcap) ? `Market cap ${utcStamp(v.x0)} to ${utcStamp(v.x1)}: peak ${fmtUsd(peak.mcap)}${Number.isFinite(c.market.drawdownPct) ? `, then a ${fmtPct(c.market.drawdownPct)} fall` : ''}.` : 'Market cap from launch to crash.';
    const svg = s('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, class: 'chart spark', role: 'img', 'aria-label': label });
    for (const b of bursts) {
      const bx0 = xs(b.start), bx1 = xs((Number.isFinite(b.end) ? b.end : b.start) + 1);
      if (bx1 < P || bx0 > W - P) continue;
      const w = Math.max(5, bx1 - bx0);
      svg.append(s('rect', { x: Math.max(P, Math.min(bx0, W - P - w)), y: TOP - 6, width: w, height: BASE - TOP + 6, class: 'burst-span' }));
    }
    svg.append(s('line', { x1: P, x2: W - P, y1: BASE, y2: BASE, class: 'axis' }));
    const line = pts.map((p, i) => `${i ? 'L' : 'M'}${xs(p[0]).toFixed(1)},${ys(p[1]).toFixed(1)}`).join('');
    svg.append(s('path', { d: `${line}L${xs(pts[pts.length - 1][0]).toFixed(1)},${BASE}L${xs(pts[0][0]).toFixed(1)},${BASE}Z`, class: 'spark-area' }));
    svg.append(s('path', { d: line, class: 'mcap-line' }));
    if (peak && Number.isFinite(peak.t) && peak.t >= v.x0 && peak.t <= v.x1) {
      const px = xs(peak.t), py = ys(peak.mcap), right = px < W - 110;
      svg.append(s('circle', { cx: px, cy: py, r: 4, class: 'peak-dot' }));
      svg.append(s('text', { x: right ? px + 8 : px - 8, y: Math.max(13, py - 6), 'text-anchor': right ? 'start' : 'end', class: 'peak-label' }, `Peak ${fmtUsd(peak.mcap)}`));
    }
    wrap.replaceChildren(svg);
  });
  return wrap;
}

// Money flow of a proven or likely group. The wallets are put in one bucket each by the role they were
// traced for (the first that applies): the dump and cliff seller roles cover every burst and steep minute
// of the window, also those before the peak, so that bucket is not the crash seller count, which the box
// states apart (g.crashSellers, the count the verdict and the exhibits use).
const BUCKETS = ['Dev wallet', 'Launch buyers', 'Dump and cliff sellers', 'Other group wallets'];
const BUCKET_HELP = {
  'Dump and cliff sellers': 'Wallets traced for selling in a burst of selling or among the biggest sellers of a steep minute, at any time in the window (before or after the peak). The crash seller count above uses the crash rule.',
  'Launch buyers': 'Wallets traced for buying in the first 3 slots or among the biggest launch buyers, and not for a dump or cliff sell.',
  'Other group wallets': 'Wallets of the group traced for another role (top earner, big buyer, linked trader, small-wallet sample).',
};
function bucketOf(c, w) {
  const r = (c.wallets[w] && c.wallets[w].roles) || [];
  if (r.includes('dev') || (c.dev && c.dev.addr === w)) return 'Dev wallet';
  if (r.includes('dumper') || r.includes('cliff_seller')) return 'Dump and cliff sellers';
  if (r.includes('early') || r.includes('first_slots')) return 'Launch buyers';
  return 'Other group wallets';
}
export function groupBuckets(c, g) {
  const B = Object.fromEntries(BUCKETS.map(k => [k, { wallets: 0, funded: 0, net: 0, returned: 0 }]));
  const own = new Set([g.head, ...(g.addresses || [])]);
  for (const w of g.members || []) {
    const b = B[bucketOf(c, w)], wl = c.wallets[w] || {};
    b.wallets++;
    const m = wl.funding && wl.funding.main;
    if (m && Number.isFinite(m.sol) && (own.has(m.source) || own.has(m.from))) b.funded += m.sol;
    b.net += (wl.trades && wl.trades.netSol) || 0;
  }
  for (const r of g.returned || []) if (r && B[bucketOf(c, r.w)]) B[bucketOf(c, r.w)].returned += r.sol || 0;
  return BUCKETS.filter(k => B[k].wallets).map(k => ({ name: k, ...B[k] }));
}

export function moneyFlow(c, g) {
  const rows = groupBuckets(c, g);
  const tr = g.trading || {};
  const returnedN = (g.returned || []).length;
  const viaRelays = (g.returned || []).filter(r => r && Array.isArray(r.relays) && r.relays.length).length;
  const signed = x => fmtSolSigned(x);
  const upTo = feeUpperBound(c, g);
  // payouts to the fee share address hold no claim of the dev's own, so not the dev's other tokens' fees
  const feeNote = feeShareOnly(c, g) ? "paid out to the address the dev named to receive this token's creator fees; a payout can also hold the fees of other tokens that name it" : "one claim also collects the fees of the dev's other tokens";
  const share = crashShareText(g);

  // a funder group starts at its funder; a group tied by on-chain links has none, so it starts at its ties
  const fs = funderSummary(g);
  const n = (g.members || []).length;
  const linkGroup = !fs || fs.kind === 'link';
  const funder = linkGroup
    ? h('div', { class: 'node node-funder node-ties' },
      h('div', { class: 'node-k' }, 'No shared funder'),
      h('div', { class: 'node-s' }, `The ${fmtNum(n)} wallets are tied by on-chain links:`),
      fs && fs.ties.length ? h('ul', { class: 'tie-list' }, fs.ties.map(t => h('li', {}, t))) : null)
    : h('div', { class: 'node node-funder' },
      h('div', { class: 'node-k' }, 'Funder'),
      acct(g.head),
      Number.isFinite(fs.sol) && fs.sol > 0 ? h('div', { class: 'node-v' }, `${fmtSol(fs.sol)} sent out`) : null,
      h('div', { class: 'node-s' }, `to ${fmtNum(fs.wallets)} of the ${fmtNum(n)} wallets of the group${fs.otherSources ? `, with ${fmtNum(fs.otherSources)} other funder${fs.otherSources === 1 ? '' : 's'}` : ''}`));
  const relayEdge = h('div', { class: 'edge' }, h('span', { class: 'edge-label' }, linkGroup ? 'signed, bundled or transferred together' : fs.relayFunded ? `${fmtNum(fs.relayFunded)} through pass-through relay wallets` : 'direct transfers'));
  const crash = Number.isFinite(g.crashSellers) ? h('div', { class: 'node-v crash-n', title: "A wallet counts as a crash seller when it sold 0.1 SOL or $20 or more at or after the peak, either in a burst of selling that was not bought back or in a one-minute fall of 30% or more among the 3 steepest of the window that sold at least 20% of the SOL of the crash's biggest fall, or when a wallet of its group sold that much of the tokens it sent there in such a fall." }, g.crashSellers ? `${fmtNum(g.crashSellers)} of ${fmtNum(n)} sold in the crash` : `None of the ${fmtNum(n)} sold in the crash`) : null;
  const wallets = h('div', { class: 'node node-wallets' },
    h('div', { class: 'node-k' }, 'Group wallets by role'),
    crash,
    h('ul', { class: 'roles' }, rows.map(r => h('li', { title: BUCKET_HELP[r.name] || null },
      h('span', { class: 'role-name' }, r.name),
      h('span', { class: 'role-n' }, `${fmtNum(r.wallets)} wallet${r.wallets === 1 ? '' : 's'}`),
      // the selling roles count sells at any time; when fewer of the group sold in the crash, say so here
      r.name === 'Dump and cliff sellers' && Number.isFinite(g.crashSellers) && g.crashSellers < r.wallets ? h('span', { class: 'role-sub' }, 'sold in a burst or a steep minute at any time, before or after the peak') : null,
      r.funded ? h('span', { class: 'role-sub' }, linkGroup ? `got ${fmtSol(r.funded)} from group wallets` : `funded ${fmtSol(r.funded)}`) : null,
      r.returned ? h('span', { class: 'role-sub' }, `sent back ${fmtSol(r.returned)}`) : null))));
  const tradeEdge = h('div', { class: 'edge' }, h('span', { class: 'edge-label' }, `traded ${c.token && c.token.symbol ? c.token.symbol : 'the token'}`));
  const market = h('div', { class: 'node node-market' },
    h('div', { class: 'node-k' }, 'Trading result'),
    Number.isFinite(tr.netSol) ? h('div', { class: 'node-v' }, `${signed(tr.netSol)} net`) : null,
    Number.isFinite(tr.solOut) && Number.isFinite(tr.solIn) ? h('div', { class: 'node-s' }, `${fmtSol(tr.solOut)} from sells, ${fmtSol(tr.solIn)} on buys`) : null,
    g.feeSol ? h('div', { class: 'node-s' }, upTo ? `plus up to ${fmtSol(g.feeSol)} of creator fees (${feeNote})` : `plus ${fmtSol(g.feeSol)} of creator fees`) : null,
    Number.isFinite(g.totalTakeSol) ? h('div', { class: 'node-s strong' }, `${upTo ? 'up to ' : ''}${fmtSol(g.totalTakeSol)} in total`) : null,
    share ? h('div', { class: 'node-s' }, `made ${share}`) : null);
  const row = h('div', { class: 'flow-row' }, funder, relayEdge, wallets, tradeEdge, market);
  // the loop back to the funder only when there is a funder; a group tied by links has none to return to
  const label = returnedN
    ? h('p', { class: 'loop-label' }, h('b', {}, Number.isFinite(g.returnedSol) ? fmtSol(g.returnedSol) : 'SOL'), ` sent back to the funder's addresses by ${fmtNum(returnedN)} wallet${returnedN === 1 ? '' : 's'}${viaRelays ? `, ${fmtNum(viaRelays)} of them through relays` : ''}`)
    : linkGroup ? null : h('p', { class: 'loop-label' }, 'No SOL was traced back to the funder.');
  const loop = s('svg', { class: 'loop', 'aria-hidden': 'true' });
  const flow = h('div', { class: 'flow' }, row, label ? h('div', { class: 'loop-row' }, label) : null, returnedN ? loop : null);
  if (returnedN) onResize(flow, () => drawLoop(flow, loop, funder, market, label));
  return h('div', { class: 'money' }, flow, netBars(rows),
    h('p', { class: 'chart-note' }, 'Each wallet is counted once, under the first role it was traced for. Net trading counts SOL-paired trades only; fees and tips are not subtracted. Amounts come from the CoinGecko trades and the traced Solana transfers.'));
}

// any size change (the stacked layout depends on heights too)
function onResize(el, fn) {
  let raf = 0;
  const run = () => { raf = 0; fn(); };
  if (typeof ResizeObserver === 'function') new ResizeObserver(() => { if (!raf) raf = requestAnimationFrame(run); }).observe(el);
  requestAnimationFrame(run);
}

// The return arrow, as an overlay on the flow box: a U under the row on wide screens, a lane on the
// right when the nodes stack. The arrow head points into the funder.
function drawLoop(flow, svg, from, to, label) {
  const fr = flow.getBoundingClientRect(), a = from.getBoundingClientRect(), b = to.getBoundingClientRect(), l = label.getBoundingClientRect();
  const W = Math.round(fr.width), H = Math.round(fr.height);
  svg.replaceChildren();
  if (!W || !H) return;
  svg.setAttribute('width', W); svg.setAttribute('height', H); svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  const r = 10;
  const stacked = b.top > a.bottom - 4;
  let d, head;
  if (!stacked) {
    const yTop = Math.round(Math.max(a.bottom, b.bottom) - fr.top) + 3;
    const yMid = Math.round(l.top + l.height / 2 - fr.top);
    const xa = Math.round(a.left + a.width / 2 - fr.left), xb = Math.round(b.left + b.width / 2 - fr.left);
    d = `M${xb},${yTop} V${yMid - r} Q${xb},${yMid} ${xb - r},${yMid} H${xa + r} Q${xa},${yMid} ${xa},${yMid - r} V${yTop + 6}`;
    head = `M${xa - 6},${yTop + 11} L${xa},${yTop + 1} L${xa + 6},${yTop + 11}`;
  } else {
    const xr = W - 9;
    const ya = Math.round(a.top + Math.min(40, a.height / 2) - fr.top), yb = Math.round(b.top + b.height / 2 - fr.top);
    const xaR = Math.round(a.right - fr.left), xbR = Math.round(b.right - fr.left);
    d = `M${xbR},${yb} H${xr - r} Q${xr},${yb} ${xr},${yb - r} V${ya + r} Q${xr},${ya} ${xr - r},${ya} H${xaR + 6}`;
    head = `M${xaR + 12},${ya - 6} L${xaR + 2},${ya} L${xaR + 12},${ya + 6}`;
  }
  svg.append(s('path', { d, class: 'loop-path' }), s('path', { d: head, class: 'loop-head' }));
}

// net SOL from trading per role: negative values sit left of the zero line
function netBars(rows) {
  const holder = h('div', { class: 'chart-wrap' });
  const box = h('figure', { class: 'netbars' }, h('figcaption', { class: 'fig-title' }, 'Net SOL from trading, per role'), holder);
  onWidth(holder, W => {
    const narrow = W < 560;
    // room on each side for the longest value label ("+3,298.7 SOL" is about 8 px a character in bold 12 px);
    // on a phone the role name goes above its bar, so the bars keep the width the labels leave
    const longest = Math.max(0, ...rows.map(r => String(fmtSolSigned(r.net) || '').length));
    const LBL = narrow ? 0 : 170, PADV = Math.max(narrow ? 56 : 90, longest * 8.2 + 14), rowH = narrow ? 44 : 30, top = narrow ? 16 : 0;
    const vals = rows.map(r => r.net);
    const lo = Math.min(0, ...vals), hi = Math.max(0, ...vals);
    const span = (hi - lo) || 1;
    // a side with no value label (no gain, or no loss) needs no room for one
    const padL = lo < 0 ? PADV : 8, padR = hi > 0 ? PADV : 8;
    const iw = Math.max(40, W - LBL - padL - padR);
    const xs = v => LBL + padL + (v - lo) / span * iw;
    const H = rows.length * rowH + 6;
    const svg = s('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img', 'aria-label': `Net SOL from trading per role: ${rows.map(r => `${r.name} ${fmtSol(r.net)}`).join(', ')}` });
    const z = xs(0);
    rows.forEach((r, i) => {
      const y = i * rowH + 4;
      svg.append(s('text', { x: 0, y: narrow ? y + 11 : y + 15, class: 'row-label' }, r.name));
      const xv = xs(r.net), x = Math.min(z, xv), w = Math.max(2, Math.abs(xv - z));
      svg.append(s('rect', { x, y: y + 3 + top, width: w, height: 16, rx: 3, class: r.net < 0 ? 'bar neg' : 'bar' }, s('title', {}, `${r.name}: ${fmtSol(r.net)} net from trading, ${fmtNum(r.wallets)} wallets`)));
      svg.append(s('text', { x: r.net < 0 ? x - 6 : x + w + 6, y: y + 15 + top, 'text-anchor': r.net < 0 ? 'end' : 'start', class: 'value' }, fmtSolSigned(r.net)));
    });
    // the zero line; on a phone it runs beside the bars only, never through a role name
    if (narrow) rows.forEach((r, i) => svg.append(s('line', { x1: z, x2: z, y1: i * rowH + 4 + top, y2: i * rowH + 4 + top + 22, class: 'axis' })));
    else svg.append(s('line', { x1: z, x2: z, y1: 0, y2: H, class: 'axis' }));
    holder.replaceChildren(svg);
  });
  return box;
}
