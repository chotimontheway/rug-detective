// Draws any frame of the text scenes of the demo film: window.__scene(id, frame, frames).
// video/render.mjs puts the real data in window.__data first (numbers from the saved cases, the
// watch mode log and a real MCP tool call), so nothing here is typed in by hand.
(() => {
  const S = document.getElementById('stage');
  const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
  const ease = x => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
  const ramp = (f, a, b) => ease(clamp((f - a) / (b - a)));
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const show = (e, o, dy = 16) => { e.style.opacity = o; e.style.transform = `translateY(${((1 - o) * dy).toFixed(2)}px)`; };
  const fmtUsd = x => (x >= 1e6 ? `$${(x / 1e6).toFixed(2)}M` : x >= 1e3 ? `$${(x / 1e3).toFixed(x >= 1e5 ? 0 : 1)}k` : `$${x.toFixed(0)}`);
  const SVG = 'http://www.w3.org/2000/svg';
  const svg = (tag, attrs = {}) => { const e = document.createElementNS(SVG, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
  const logo = size => {
    const s = svg('svg', { viewBox: '0 0 32 32', width: size, height: size, class: 'logo' });
    s.append(svg('rect', { width: 32, height: 32, rx: 8, fill: '#191919' }), svg('circle', { cx: 14, cy: 14, r: 7, fill: 'none', stroke: '#338ced', 'stroke-width': 3 }), svg('path', { d: 'M19 19l7 7', stroke: '#338ced', 'stroke-width': 3, 'stroke-linecap': 'round' }));
    return s;
  };
  let built = null, E = {};
  const curtain = (f, n, inF = 14, outF = 16) => { E.curtain.style.opacity = clamp(1 - ramp(f, 0, inF) + ramp(f, n - outF, n)); };

  const build = {
    title() {
      const D = window.__data;
      E.glow = el('div', 'glow'); E.grid = el('div', 'gridbg');
      const c = el('div', 'center');
      E.logo = logo(92); E.name = el('div', 'name', 'Rug Detective');
      E.tag = el('div', 'tag', D.title.tag);
      E.chips = el('div', 'chips');
      E.chipEls = D.title.chips.map(([b, t]) => { const ch = el('div', 'chip'); ch.append(el('b', null, b), ` ${t}`); E.chips.append(ch); return ch; });
      c.append(E.logo, E.name, E.tag, E.chips);
      E.curtain = el('div', 'curtain');
      S.append(E.glow, E.grid, c, E.curtain);
    },
    problem() {
      const D = window.__data.problem;
      E.grid = el('div', 'gridbg');
      const st = el('div', 'story');
      E.l1 = el('div', 'line'); E.l1.textContent = D.line1;
      E.l2 = el('div', 'line'); E.l2.append(D.line2a, ' '); E.l2.append(el('span', 'em', D.line2b));
      st.append(E.l1, E.l2);
      E.spark = svg('svg', { class: 'spark', viewBox: '0 0 1060 250', preserveAspectRatio: 'none' });
      const defs = svg('defs'); const g = svg('linearGradient', { id: 'ga', x1: 0, y1: 0, x2: 0, y2: 1 });
      g.append(svg('stop', { offset: '0', 'stop-color': '#338ced', 'stop-opacity': '0.35' }), svg('stop', { offset: '1', 'stop-color': '#338ced', 'stop-opacity': '0' }));
      defs.append(g); E.spark.append(defs);
      E.base = svg('line', { x1: 0, x2: 1060, y1: 249, y2: 249, stroke: '#474747' });
      E.area = svg('path', { fill: 'url(#ga)' });
      E.path = svg('path', { fill: 'none', stroke: '#338ced', 'stroke-width': 3, 'stroke-linejoin': 'round' });
      E.dumpLine = svg('line', { y1: 0, y2: 250, stroke: '#dc3c3d', 'stroke-width': 2, 'stroke-dasharray': '5 5' });
      E.peakDot = svg('circle', { r: 6, fill: '#338ced', stroke: '#0b0b0b', 'stroke-width': 3 });
      E.spark.append(E.base, E.area, E.path, E.dumpLine, E.peakDot);
      E.peakLabel = el('div'); E.peakLabel.style.cssText = 'position:absolute;font-size:20px;font-weight:650;color:#efefef';
      E.peakLabel.textContent = `${fmtUsd(D.peakMcap)} peak`;
      E.dumpLabel = el('div'); E.dumpLabel.style.cssText = 'position:absolute;font-size:20px;font-weight:650;color:#dc3c3d';
      E.dumpLabel.textContent = D.dumpLabel;
      E.qs = el('div', 'questions');
      E.qEls = D.questions.map(q => { const e = el('div', 'q', q); E.qs.append(e); return e; });
      E.curtain = el('div', 'curtain');
      S.append(E.grid, st, E.spark, E.peakLabel, E.dumpLabel, E.qs, E.curtain);
    },
    agent() {
      const D = window.__data.agent;
      E.grid = el('div', 'gridbg');
      E.t = el('div', 'agent-title', D.title); E.s = el('div', 'agent-sub', D.sub);
      E.watch = el('div', 'panel watch');
      E.watch.append(el('h3', null, 'Watch mode'), el('div', 'sub', D.watchSub));
      E.rows = D.rows.map(r => {
        const row = el('div', 'row'); row.append(el('span', 'nm', r.name), el('span', 'ch', `${r.change.toFixed(1)}%`));
        const b = el('span', 'badge'); b.style.opacity = 0; row.append(b); E.watch.append(row); row.badge = b; row.data = r; return row;
      });
      E.term = el('div', 'panel term');
      E.term.append(el('h3', null, 'MCP server'), el('div', 'sub', D.termSub));
      const box = el('div'); box.style.cssText = 'position:absolute;left:0;right:0;top:86px;bottom:0;display:flex;flex-direction:column;justify-content:flex-end;overflow:hidden';
      E.pre = el('pre'); box.append(E.pre); E.term.append(box);
      E.curtain = el('div', 'curtain');
      S.append(E.grid, E.t, E.s, E.watch, E.term, E.curtain);
    },
    outro() {
      const D = window.__data.outro;
      E.glow = el('div', 'glow'); E.grid = el('div', 'gridbg');
      const c = el('div', 'center');
      E.logo = logo(80); E.name = el('div', 'name', 'Rug Detective');
      E.tag = el('div', 'tag', D.tag);
      E.links = el('div', 'links');
      E.linkEls = D.links.map(([k, v]) => { const a = el('div', 'k', k), b = el('div', 'v', v); E.links.append(a, b); return [a, b]; });
      c.append(E.logo, E.name, E.tag, E.links);
      E.foot = el('div', 'foot'); E.foot.append(el('b', null, 'On-chain data powered by GeckoTerminal via the CoinGecko API.'), ` ${D.foot}`);
      E.curtain = el('div', 'curtain');
      S.append(E.glow, E.grid, c, E.foot, E.curtain);
    },
  };

  const draw = {
    title(f, n) {
      E.glow.style.opacity = ramp(f, 0, 50);
      E.grid.style.opacity = ramp(f, 0, 60) * 0.9;
      show(E.logo, ramp(f, 6, 36), 24); E.logo.style.transform += ` scale(${0.85 + 0.15 * ramp(f, 6, 40)})`;
      show(E.name, ramp(f, 18, 50), 22);
      show(E.tag, ramp(f, 42, 76), 16);
      E.chipEls.forEach((c, i) => show(c, ramp(f, 76 + i * 10, 104 + i * 10), 12));
      // a slow push in over the whole card
      S.style.transform = `scale(${1 + 0.03 * (f / n)})`;
      curtain(f, n, 1, 18);
    },
    problem(f, n) {
      const D = window.__data.problem;
      S.style.transform = 'none';
      E.grid.style.opacity = 0.7;
      show(E.l1, ramp(f, 8, 38));
      show(E.l2, ramp(f, 158, 176));
      // the market cap line is drawn as time passes: launch to just before the dump by frame 150,
      // the dump itself at the cue (frame 160)
      const pts = D.series;
      const t0 = pts[0][0], t1 = pts.at(-1)[0];
      const X = t => ((t - t0) / (t1 - t0)) * 1060, Y = v => 246 - (v / (D.peakMcap * 1.08)) * 236;
      let tNow;
      if (f < 150) tNow = t0 + (D.dumpT - 60 - t0) * ramp(f, 12, 150);
      else if (f < 160) tNow = D.dumpT - 60;
      else tNow = D.dumpT - 60 + (t1 - (D.dumpT - 60)) * clamp((f - 160) / 30);
      const vis = pts.filter(p => p[0] <= tNow);
      if (vis.length > 1) {
        const d = vis.map((p, i) => `${i ? 'L' : 'M'}${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`).join('');
        E.path.setAttribute('d', d);
        E.area.setAttribute('d', `${d}L${X(vis.at(-1)[0]).toFixed(1)},249L${X(vis[0][0]).toFixed(1)},249Z`);
      }
      const passedPeak = tNow >= D.peakT;
      E.peakDot.setAttribute('cx', X(D.peakT)); E.peakDot.setAttribute('cy', Y(D.peakMcap));
      E.peakDot.style.opacity = passedPeak ? 1 : 0;
      const box = E.spark.getBoundingClientRect();
      E.peakLabel.style.left = `${box.left + (X(D.peakT) / 1060) * box.width + 12}px`;
      E.peakLabel.style.top = `${box.top + (Y(D.peakMcap) / 250) * box.height - 14}px`;
      E.peakLabel.style.opacity = passedPeak ? ramp(f, 100, 120) : 0;
      const dx = X(D.dumpT);
      E.dumpLine.setAttribute('x1', dx); E.dumpLine.setAttribute('x2', dx);
      E.dumpLine.style.opacity = ramp(f, 160, 166);
      E.dumpLabel.style.left = `${box.left + (dx / 1060) * box.width + 12}px`;
      E.dumpLabel.style.top = `${box.top + box.height * 0.55}px`;
      E.dumpLabel.style.opacity = ramp(f, 164, 176);
      E.qEls.forEach((q, i) => show(q, ramp(f, 214 + i * 18, 236 + i * 18), 14));
      curtain(f, n, 14, 16);
    },
    agent(f, n) {
      const D = window.__data.agent;
      E.grid.style.opacity = 0.6;
      show(E.t, ramp(f, 6, 30)); show(E.s, ramp(f, 14, 38));
      show(E.watch, ramp(f, 18, 46), 20); show(E.term, ramp(f, 26, 54), 20);
      E.rows.forEach((r, i) => {
        show(r, ramp(f, 50 + i * 10, 66 + i * 10), 8);
        const d = r.data;
        if (d.verdict) {
          const opened = f >= 150 + i * 6, judged = f >= 230 + i * 6;
          const known = judged || d.verdict.instant; // a case asked for by hand was not opened by watch mode
          r.badge.textContent = known ? d.verdict.label : 'case opened';
          r.badge.style.color = known ? d.verdict.color : '#6aabf1';
          r.badge.style.opacity = opened ? ramp(f, 150 + i * 6, 164 + i * 6) : 0;
        }
      });
      // the terminal: commands are typed, output lines arrive one by one
      const out = [];
      let clock = 60;
      for (const line of D.term) {
        if (line.type) {
          const chars = Math.floor(clamp((f - clock) / (line.text.length / 1.6)) * line.text.length);
          if (f >= clock) out.push({ cls: line.cls, text: line.text.slice(0, chars) + (chars < line.text.length ? '█' : '') });
          clock += line.text.length / 1.6 + 14;
        } else {
          if (f >= clock) out.push(line);
          clock += line.gap ?? 5;
        }
      }
      E.pre.replaceChildren(...out.map(l => el('div', `ln${l.cls ? ' ' + l.cls : ''}`, l.text || ' ')));
      curtain(f, n, 14, 16);
    },
    outro(f, n) {
      E.glow.style.opacity = ramp(f, 0, 40);
      E.grid.style.opacity = ramp(f, 0, 50) * 0.9;
      show(E.logo, ramp(f, 4, 30), 20); show(E.name, ramp(f, 12, 40), 18); show(E.tag, ramp(f, 30, 60), 14);
      E.linkEls.forEach(([a, b], i) => { const o = ramp(f, 56 + i * 14, 80 + i * 14); show(a, o, 10); show(b, o, 10); });
      show(E.foot, ramp(f, 110, 140), 8);
      S.style.transform = `scale(${1 + 0.025 * (f / n)})`;
      curtain(f, n, 14, 46);
    },
  };

  window.__scene = (id, f, n) => {
    if (built !== id) { S.replaceChildren(); S.style.transform = 'none'; E = {}; build[id](); built = id; }
    draw[id](f, n);
  };
  window.__ready = true;
})();
