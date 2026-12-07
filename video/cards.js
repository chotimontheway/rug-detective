// Draws any frame of the text scenes of the demo film: window.__scene(id, frame, frames).
// video/render.mjs puts the real data in window.__data first (numbers from the saved cases, texts read
// from the site's own files and the answers of real MCP tool calls), so nothing here is typed in by hand.
(() => {
  const S = document.getElementById('stage');
  const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
  const ease = x => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
  const ramp = (f, a, b) => ease(clamp((f - a) / (b - a)));
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const show = (e, o, dy = 16) => { e.style.opacity = o; e.style.transform = `translateY(${((1 - o) * dy).toFixed(2)}px)`; };
  const SVG = 'http://www.w3.org/2000/svg';
  const svg = (tag, attrs = {}) => { const e = document.createElementNS(SVG, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
  // the site's mark (public/index.html): a lens over a falling price line
  const logo = size => {
    const s = svg('svg', { viewBox: '0 0 32 32', width: size, height: size, class: 'logo' });
    s.append(svg('rect', { width: 32, height: 32, rx: 8, fill: '#191919' }),
      svg('circle', { cx: 13.5, cy: 13.5, r: 8.2, fill: '#0b0b0b', stroke: '#338ced', 'stroke-width': 2.6 }),
      svg('polyline', { points: '8.6,15.2 11,12.6 13.2,13.9 15.6,8.9 18.1,16.8', fill: 'none', stroke: '#ff6b6b', 'stroke-width': 1.9, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }),
      svg('path', { d: 'M19.8 19.8 L26 26', stroke: '#338ced', 'stroke-width': 3.4, 'stroke-linecap': 'round' }));
    return s;
  };
  let built = null, E = {};
  const curtain = (f, n, inF = 14, outF = 16) => { E.curtain.style.opacity = clamp(1 - ramp(f, 0, inF) + ramp(f, n - outF, n)); };

  const build = {
    title() {
      const D = window.__data.title;
      E.glow = el('div', 'glow'); E.grid = el('div', 'gridbg');
      const c = el('div', 'center');
      E.logo = logo(92); E.name = el('div', 'name', 'Rug Detective');
      E.tag = el('div', 'tag', D.tag);
      c.append(E.logo, E.name, E.tag);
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
      E.peakLabel.textContent = D.peakLabel;
      E.dumpLabel = el('div'); E.dumpLabel.style.cssText = 'position:absolute;font-size:20px;font-weight:650;color:#dc3c3d';
      E.dumpLabel.textContent = D.dumpLabel;
      E.qs = el('div', 'questions');
      E.qEls = D.questions.map(q => { const e = el('div', 'q', q); E.qs.append(e); return e; });
      E.curtain = el('div', 'curtain');
      S.append(E.grid, st, E.spark, E.peakLabel, E.dumpLabel, E.qs, E.curtain);
    },
    mcp() {
      const D = window.__data.mcp;
      E.grid = el('div', 'gridbg');
      E.t = el('div', 'mcp-title', D.title); E.s = el('div', 'mcp-sub', D.sub);
      E.term = el('div', 'panel');
      const bar = el('div', 'bar'); bar.append(el('i'), el('i'), el('i'), el('b', null, D.barTitle), ` ${D.barSub}`);
      E.box = el('div', 'term-box');
      E.term.append(bar, E.box);
      E.curtain = el('div', 'curtain');
      S.append(E.grid, E.t, E.s, E.term, E.curtain);
    },
    outro() {
      const D = window.__data.outro;
      E.glow = el('div', 'glow'); E.grid = el('div', 'gridbg');
      const c = el('div', 'center');
      E.logo = logo(80); E.name = el('div', 'name', 'Rug Detective');
      E.tag = el('div', 'tag', D.tag);
      E.links = el('div', 'links');
      E.linkEls = D.links.map(([k, v, small]) => { const a = el('div', 'k', k), b = el('div', small ? 'v small' : 'v', v); E.links.append(a, b); return [a, b]; });
      c.append(E.logo, E.name, E.tag, E.links);
      E.foot = el('div', 'foot');
      for (const [text, bold] of D.foot) E.foot.append(bold ? el('b', null, text) : text);
      E.curtain = el('div', 'curtain');
      S.append(E.glow, E.grid, c, E.foot, E.curtain);
    },
  };

  const draw = {
    // one bar: the mark, the name and the site's one line, then straight on to the crash
    title(f, n) {
      E.glow.style.opacity = ramp(f, 0, 30);
      E.grid.style.opacity = ramp(f, 0, 36) * 0.9;
      show(E.logo, ramp(f, 0, 16), 20); E.logo.style.transform += ` scale(${0.88 + 0.12 * ramp(f, 0, 20)})`;
      show(E.name, ramp(f, 4, 20), 18);
      show(E.tag, ramp(f, 10, 28), 12);
      S.style.transform = `scale(${1 + 0.02 * (f / n)})`;
      curtain(f, n, 1, 12);
    },
    problem(f, n) {
      const D = window.__data.problem;
      const cue = D.cue;
      S.style.transform = 'none';
      E.grid.style.opacity = 0.7;
      show(E.l1, ramp(f, 4, 24));
      show(E.l2, ramp(f, cue - 2, cue + 14));
      // the market cap line is drawn as time passes: launch to a minute before the dump by 10 frames
      // before the cue, the dump itself at the cue
      const pts = D.series;
      const t0 = pts[0][0], t1 = pts.at(-1)[0];
      const X = t => ((t - t0) / (t1 - t0)) * 1060, Y = v => 246 - (v / (D.peakMcap * 1.08)) * 236;
      let tNow;
      if (f < cue - 10) tNow = t0 + (D.dumpT - 60 - t0) * ramp(f, 6, cue - 10);
      else if (f < cue) tNow = D.dumpT - 60;
      else tNow = D.dumpT - 60 + (t1 - (D.dumpT - 60)) * clamp((f - cue) / 24);
      const vis = pts.filter(p => p[0] <= tNow);
      if (vis.length > 1) {
        const d = vis.map((p, i) => `${i ? 'L' : 'M'}${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`).join('');
        E.path.setAttribute('d', d);
        E.area.setAttribute('d', `${d}L${X(vis.at(-1)[0]).toFixed(1)},249L${X(vis[0][0]).toFixed(1)},249Z`);
      } else { E.path.setAttribute('d', ''); E.area.setAttribute('d', ''); }
      const passedPeak = tNow >= D.peakT;
      E.peakDot.setAttribute('cx', X(D.peakT)); E.peakDot.setAttribute('cy', Y(D.peakMcap));
      E.peakDot.style.opacity = passedPeak ? 1 : 0;
      const box = E.spark.getBoundingClientRect();
      E.peakLabel.style.left = `${box.left + (X(D.peakT) / 1060) * box.width + 12}px`;
      E.peakLabel.style.top = `${box.top + (Y(D.peakMcap) / 250) * box.height - 14}px`;
      E.peakLabel.style.opacity = passedPeak ? ramp(f, cue - 30, cue - 18) : 0;
      const dx = X(D.dumpT);
      E.dumpLine.setAttribute('x1', dx); E.dumpLine.setAttribute('x2', dx);
      E.dumpLine.style.opacity = ramp(f, cue, cue + 6);
      E.dumpLabel.style.left = `${box.left + (dx / 1060) * box.width + 12}px`;
      E.dumpLabel.style.top = `${box.top + box.height * 0.55}px`;
      E.dumpLabel.style.opacity = ramp(f, cue + 4, cue + 16);
      E.qEls.forEach((q, i) => show(q, ramp(f, cue + 44 + i * 14, cue + 62 + i * 14), 14));
      curtain(f, n, 10, 14);
    },
    mcp(f, n) {
      const D = window.__data.mcp;
      E.grid.style.opacity = 0.6;
      show(E.t, ramp(f, 4, 24)); show(E.s, ramp(f, 10, 32));
      show(E.term, ramp(f, 14, 36), 20);
      // commands are typed, the lines of each answer arrive one by one; once the last line is in, the
      // lines that carry the result are marked
      const out = [];
      let clock = D.start;
      for (const line of D.lines) {
        if (line.type) {
          const span = line.text.length / D.typeSpeed;
          const chars = Math.floor(clamp((f - clock) / span) * line.text.length);
          if (f >= clock) out.push({ cls: line.cls, text: line.text.slice(0, chars) + (chars < line.text.length ? '█' : '') });
          clock += span + (line.after ?? 8);
        } else {
          if (f >= clock) out.push(line);
          clock += line.gap ?? 4;
        }
      }
      const mark = ramp(f, clock + 6, clock + 20);
      E.box.replaceChildren(...out.map(l => {
        const e = el('div', `ln${l.cls ? ' ' + l.cls : ''}`, l.text || ' ');
        if (l.mark) e.style.background = `rgba(76,195,138,${(0.16 * mark).toFixed(3)})`;
        return e;
      }));
      // a terminal: it fills from the top and scrolls once it is full
      E.box.scrollTop = E.box.scrollHeight;
      curtain(f, n, 12, 14);
    },
    // the links show at once and stay up for the whole scene
    outro(f, n) {
      E.glow.style.opacity = ramp(f, 0, 30);
      E.grid.style.opacity = ramp(f, 0, 40) * 0.9;
      show(E.logo, ramp(f, 0, 16), 16); show(E.name, ramp(f, 3, 20), 14); show(E.tag, ramp(f, 8, 26), 12);
      E.linkEls.forEach(([a, b], i) => { const o = ramp(f, 12 + i * 5, 30 + i * 5); show(a, o, 10); show(b, o, 10); });
      show(E.foot, ramp(f, 30, 50), 8);
      S.style.transform = `scale(${1 + 0.02 * (f / n)})`;
      curtain(f, n, 10, 22);
    },
  };

  window.__scene = (id, f, n) => {
    if (built !== id) { S.replaceChildren(); S.style.transform = 'none'; E = {}; build[id](); built = id; }
    draw[id](f, n);
  };
  window.__ready = true;
})();
