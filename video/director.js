// Put into every page of the real app while the demo film is made (video/render.mjs adds it before
// the app's own scripts run, with window.__film set first). It draws a camera, a cursor, captions, a
// highlight and fades over the app; it never changes how the app draws a page. Three answers of the
// API are completed on their way in, so the local copy shows what the live site shows:
//   /api/status and /api/agent: watch mode on and its interval, the agent wallet and the month's
//     credits, as the live site reported them during the render (the local copy has no wallet key and
//     runs with watch mode off, so it never opens or seals a case while it is filmed);
//   /api/jobs/<id> on a /job/ page: a running job, so the page replays a saved run log
//     (data/pup-run.log) through a stand in for the browser's EventSource at film speed.
// Every page also reads one fixed clock, the moment the film's data was copied (window.__film.clock),
// so times like "20 min ago" and "220 min from now" agree from page to page however long the render takes.
(() => {
  const F = window.__film || {};
  const RealDate = Date, realNow = RealDate.now.bind(RealDate);
  if (Number.isFinite(F.clock)) {
    const FilmDate = class extends RealDate { constructor(...a) { super(...(a.length ? a : [F.clock])); } };
    FilmDate.now = () => F.clock;
    window.Date = FilmDate;
  }
  const jobPage = location.pathname.startsWith('/job/');
  const jobStart = Date.now();
  const realFetch = window.fetch.bind(window);
  const reply = obj => new Response(JSON.stringify(obj), { status: 200, headers: { 'content-type': 'application/json' } });
  window.fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input.url, location.href);
    if (jobPage && /^\/api\/jobs\/[0-9a-fA-F-]{36}$/.test(url.pathname) && F.job) {
      return reply({ id: url.pathname.split('/').pop(), mint: F.job.mint, status: 'running', source: 'manual', error: null, verdict: null, log: [], position: 0, etaSec: F.job.etaSec, typicalSec: null, started: jobStart, finished: null });
    }
    if ((url.pathname === '/api/status' || url.pathname === '/api/agent') && F.live) {
      const r = await realFetch(input, init);
      if (!r.ok) return r;
      const body = await r.json();
      const L = F.live;
      if (body.watch && L.watch) body.watch = { ...body.watch, enabled: L.watch.enabled, intervalMin: L.watch.intervalMin };
      if (url.pathname === '/api/agent') {
        if (!body.wallet && L.wallet) body.wallet = L.wallet;
        if (L.credits) body.credits = { ...body.credits, ...L.credits };
      }
      return reply(body);
    }
    return realFetch(input, init);
  };

  if (jobPage) {
    window.EventSource = class {
      constructor(url) { this.url = url; this.readyState = 1; this.onmessage = null; window.__es = this; }
      close() { this.readyState = 2; }
      addEventListener() {}
    };
  }
  // the app's own handler gets the run log's events with their real times
  window.__emit = list => {
    const es = window.__es;
    if (!es || !es.onmessage) return false;
    for (const e of list) es.onmessage({ data: JSON.stringify({ ...e, t: jobStart + e.sec * 1000 }) });
    return true;
  };

  const q = s => document.querySelector(s);
  const qa = s => [...document.querySelectorAll(s)];
  const R = e => { if (!e) return null; const r = e.getBoundingClientRect(); return r.width || r.height ? { x: r.left, y: r.top, w: r.width, h: r.height } : null; };
  const union = list => {
    const rs = list.filter(Boolean);
    if (!rs.length) return null;
    const x = Math.min(...rs.map(r => r.x)), y = Math.min(...rs.map(r => r.y));
    return { x, y, w: Math.max(...rs.map(r => r.x + r.w)) - x, h: Math.max(...rs.map(r => r.y + r.h)) - y };
  };
  const byText = (sel, re) => qa(sel).find(e => re.test(e.textContent));

  // where things are on the page, in page pixels, with the camera at rest
  window.__measure = () => {
    const b = document.body, keep = b.style.transform;
    b.style.transform = 'none';
    const hit = q('.chart-wrap svg .hit-area');
    const runRows = qa('.runs .run:first-child tbody tr');
    const checks = q('.verify-result .checks');
    const out = {
      docH: b.offsetHeight,
      siteHead: R(q('.site-head')),
      // home
      mint: R(q('#mint')),
      go: R(q('#search button')),
      heroMain: R(q('.hero-main')),
      heroCase: R(q('.hero-case')),
      heroH1: R(q('.hero-main h1')),
      lede: R(q('.hero-main .lede')),
      examples: R(q('.hero-main .examples')),
      points: qa('.hero-main .proof-points li').map(R).filter(Boolean),
      agentStrip: R(q('.agent-strip')),
      stats: R(q('.stats')),
      statWatch: R(q('.stats .sc-watch')),
      apOpened: R(qa('.agent-strip .ap-row').find(r => /^Opened/.test(r.textContent))),
      // job
      job: R(q('.card.job')),
      jobWait: R(q('.card.job .wait')),
      jobBar: R(q('.card.job .bar')),
      jobLog: R(q('.card.job .progress-log')),
      // case file
      verdictCard: R(q('#sec-verdict')),
      stamp: R(q('.verdict-mark .stamp')) || R(q('.verdict-mark')),
      headline: R(q('.verdict-label')),
      details: union(qa('.verdict-detail').map(R)),
      tieNote: R(q('.verdict-note.tie-def')),
      notes: union(qa('.verdict-note').map(R)),
      sideSummary: R(q('#sec-verdict .side-summary')),
      seal: R(q('#sec-seal .card.seal')),
      caseMeta: R(q('#sec-verdict .case-meta')),
      sealHead: R(q('#sec-seal .seal-head')),
      sealBtn: R(q('#sec-seal .seal-actions button')),
      sealHash: R(q('#sec-seal .seal-hash')),
      sealNote: R(q('#sec-seal .seal-note')),
      verifySummary: R(q('.verify-result .verify-summary')),
      // the line with the command to check the page without this site: it names the page's own address
      verifyRun: R(q('.verify-result .verify-self li:last-child')),
      checks: R(checks),
      // the block above the checks: the lines to check a page without this site, one of which names the
      // page's own address in a command
      checksPrev: R(checks && checks.previousElementSibling),
      memoHead: R(q('#sec-memo .sec-head')),
      memo: R(q('#sec-memo .card.memo')),
      memoFoot: R(q('#sec-memo .memo-foot')),
      memoParas: qa('#sec-memo .card.memo p:not(.memo-foot)').map(R).filter(Boolean),
      chartBar: R(q('#sec-timeline .chart-bar')),
      legend: R(q('#sec-timeline .legend')),
      chart: R(q('.chart-wrap svg')),
      hit: hit ? { x: hit.x.baseVal.value, w: hit.width.baseVal.value, y: hit.y.baseVal.value, h: hit.height.baseVal.value } : null,
      findings: Object.fromEntries(qa('.finding').map(e => [e.id.replace(/^f-/, ''), R(e)])),
      findingsHead: R(q('#sec-findings .sec-head')),
      findingLink: Object.fromEntries(qa('.finding').map(e => [e.id.replace(/^f-/, ''), R(e.querySelector('.evidence-list a'))])),
      moneyHead: R(q('#sec-money .sec-head')),
      moneyCard: R(q('#sec-money .card')),
      moneyFlow: R(q('#sec-money .money .flow')),
      // agent page
      intro: R(q('.agent-intro')),
      walletCard: R(q('#sec-wallet .wallet-card')),
      sealsHead: R(q('#sec-seals .sec-head')),
      sealRows: qa('#sec-seals .seal-row').slice(0, 6).map(R),
      watchHead: R(q('#sec-watch .sec-head')),
      watchCard: R(q('#sec-watch .card')),
      watchKv: R(q('#sec-watch .kv')),
      runHead: R(q('.runs .run:first-child .run-head')),
      runRows: runRows.slice(0, 6).map(R),
      investigateRow: R(runRows.find(tr => tr.querySelector('.d-investigate'))),
      controlRow: R(runRows.find(tr => tr.querySelector('.d-control'))),
    };
    b.style.transform = keep;
    return out;
  };

  // clicks Verify this page and waits for the result the app draws: whether it passed and its first line
  window.__verify = () => new Promise(resolve => {
    if (!q('.verify-result')) q('#sec-seal .seal-actions button')?.click();
    const t0 = realNow();
    const look = () => {
      const r = q('.verify-result');
      if (r) return resolve({ ok: r.classList.contains('ok'), summary: (q('.verify-result .verify-summary') || {}).textContent || '' });
      if (realNow() - t0 > 20000) return resolve(null);
      setTimeout(look, 50);
    };
    look();
  });

  // the band at the foot of the frame that holds the captions (video/render.mjs frames every shot above
  // it), and the height of its soft top edge, in CSS pixels of the 1280 by 720 frame
  const BAND = Number.isFinite(F.band) ? F.band : 150, EDGE = 14;
  // the top of the band for this frame: where it should be, or higher, over the glyphs of any line of
  // text that its soft edge would cut in half, so a line at the foot of a shot shows whole or not at all
  const bandTop = () => {
    const T = 720 - BAND;
    let top = T;
    for (let x = 12; x < 1280; x += 32) {
      for (const dy of [1, 5, 9, 13]) {
        const r = document.caretRangeFromPoint(x, T + dy);
        const n = r && r.startContainer;
        if (!n || n.nodeType !== 3 || !n.length) continue;
        const k = Math.min(r.startOffset, n.length - 1);
        r.setStart(n, k); r.setEnd(n, k + 1);
        const g = r.getBoundingClientRect();
        if (!g.height || g.height > 60) continue;
        const gt = g.top + g.height * 0.12, gb = g.bottom - g.height * 0.12;
        if (gb > T + 2 && gt < T + EDGE) top = Math.min(top, gt - EDGE);
      }
    }
    return Math.max(T - 64, top);
  };

  let O = null;
  const css = (e, text) => { e.style.cssText = text; return e; };
  const make = () => {
    const root = document.documentElement;
    root.style.overflow = 'hidden';
    root.style.background = '#0b0b0b';
    document.body.style.transformOrigin = '0 0';
    const ov = 'position:fixed;pointer-events:none;z-index:2147483000;';
    O = {};
    O.hl = css(document.createElement('div'), ov + 'border-radius:14px;opacity:0;');
    // a dark band at the foot of the frame, under the caption, so page text never shows through it; its
    // edge is short (EDGE pixels), and __apply moves it up over a line of text that the edge would cut
    O.scrim = css(document.createElement('div'), ov + `left:0;right:0;bottom:0;top:${720 - BAND}px;background:linear-gradient(to bottom,rgba(11,11,11,0) 0,rgba(11,11,11,0.15) 4px,rgba(11,11,11,0.94) ${EDGE - 3}px,#0b0b0b ${EDGE}px);opacity:0;`);
    O.cap = css(document.createElement('div'), ov + 'left:50%;bottom:30px;transform:translateX(-50%);width:max-content;max-width:1140px;padding:12px 28px;border-radius:26px;background:#121212;border:1px solid rgba(255,255,255,0.16);box-shadow:0 12px 40px rgba(0,0,0,0.6);font:600 22px/1.35 system-ui,"Segoe UI",sans-serif;color:#efefef;text-align:center;opacity:0;');
    // a pressed button darkens for a moment under the cursor
    O.press = css(document.createElement('div'), ov + 'border-radius:8px;background:rgba(0,0,0,0.34);opacity:0;');
    O.rip = css(document.createElement('div'), ov + 'width:46px;height:46px;margin:-23px 0 0 -23px;border-radius:50%;border:3px solid #ffffff;box-shadow:0 0 0 1.5px rgba(0,0,0,0.5),inset 0 0 0 1.5px rgba(0,0,0,0.35);opacity:0;');
    const NS = 'http://www.w3.org/2000/svg';
    O.cur = document.createElementNS(NS, 'svg');
    O.cur.setAttribute('viewBox', '0 0 26 26');
    css(O.cur, ov + 'width:30px;height:30px;margin:-2px 0 0 -3px;opacity:0;filter:drop-shadow(0 3px 6px rgba(0,0,0,0.55));');
    const arrow = document.createElementNS(NS, 'path');
    arrow.setAttribute('d', 'M3 2 L3 20.5 L7.8 16 L11.2 23.6 L14.4 22.2 L11 14.8 L17.6 14.8 Z');
    arrow.setAttribute('fill', '#ffffff');
    arrow.setAttribute('stroke', '#111111');
    arrow.setAttribute('stroke-width', '1.4');
    arrow.setAttribute('stroke-linejoin', 'round');
    O.cur.append(arrow);
    O.fade = css(document.createElement('div'), ov + 'inset:0;background:#0b0b0b;opacity:0;');
    root.append(O.hl, O.press, O.rip, O.cur, O.scrim, O.fade, O.cap); // captions stay over a fade
    O.capText = null;
  };

  window.__apply = S => {
    if (!O) make();
    window.scrollTo(0, 0);
    const b = document.body, docH = b.offsetHeight;
    const cam = S.cam || { fx: 640, fy: 360, s: 1 };
    const s = cam.s;
    let tx = 640 - cam.fx * s, ty = 360 - cam.fy * s;
    tx = Math.min(0, Math.max(1280 - 1280 * s, tx));
    // the camera stays on the page, except that a free camera may look past its foot (a page still
    // growing, whose foot is covered by the band)
    ty = cam.free ? Math.min(0, ty) : Math.min(0, Math.max(Math.min(0, 720 - docH * s), ty));
    b.style.transform = `translate(${tx.toFixed(2)}px,${ty.toFixed(2)}px) scale(${s.toFixed(4)})`;
    const V = (x, y) => [tx + x * s, ty + y * s];

    if (S.type != null) {
      const i = document.getElementById('mint');
      if (document.activeElement !== i) i.focus({ preventScroll: true });
      if (i.value !== S.type) i.value = S.type;
    }
    // a pointer over the timeline at time t: the chart reads the pointer against its own unscaled
    // geometry, so the event carries the unscaled offset and the drawn cursor the scaled one
    let hoverX = null, hoverY = null;
    if (S.hover) {
      const svg = q('.chart-wrap svg'), hit = svg && svg.querySelector('.hit-area');
      if (hit) {
        const r = svg.getBoundingClientRect();
        const L = hit.x.baseVal.value, iw = hit.width.baseVal.value;
        const xs = L + ((S.hover.t - S.hover.x0) / (S.hover.x1 - S.hover.x0)) * iw;
        const ys = hit.y.baseVal.value + hit.height.baseVal.value * 0.45;
        hit.dispatchEvent(new PointerEvent('pointermove', { clientX: r.left + xs, clientY: r.top + ys, bubbles: true, pointerType: 'mouse' }));
        hoverX = r.left + xs * s; hoverY = r.top + ys * s;
      }
    }

    const c = S.cur;
    if (c && c.o > 0) {
      const [vx, vy] = V(c.x ?? 0, c.y ?? 0);
      const x = c.atHover && hoverX != null ? hoverX : vx;
      const y = c.atHover && hoverY != null ? hoverY : vy;
      O.cur.style.left = `${x}px`; O.cur.style.top = `${y}px`; O.cur.style.opacity = c.o;
      if (c.click != null && c.click < 1) {
        O.rip.style.left = `${x + 1}px`; O.rip.style.top = `${y + 1}px`;
        O.rip.style.opacity = (1 - c.click).toFixed(3);
        O.rip.style.transform = `scale(${(0.35 + 1.1 * c.click).toFixed(3)})`;
      } else O.rip.style.opacity = 0;
    } else { O.cur.style.opacity = 0; O.rip.style.opacity = 0; }

    const p = S.press;
    if (p && p.o > 0) {
      const [x, y] = V(p.x, p.y);
      Object.assign(O.press.style, { left: `${x}px`, top: `${y}px`, width: `${p.w * s}px`, height: `${p.h * s}px`, opacity: p.o.toFixed(3) });
    } else O.press.style.opacity = 0;

    const cap = S.cap;
    if (cap && cap.o > 0) {
      const key = `${cap.lead || ''}|${cap.text}`;
      if (O.capText !== key) {
        O.cap.replaceChildren();
        if (cap.lead) { const l = document.createElement('span'); l.textContent = cap.lead + ' '; l.style.color = '#6aabf1'; O.cap.append(l); }
        O.cap.append(cap.text);
        O.capText = key;
      }
      O.cap.style.opacity = cap.o;
      O.cap.style.transform = `translateX(-50%) translateY(${((1 - cap.o) * 10).toFixed(2)}px)`;
    } else O.cap.style.opacity = 0;
    O.scrim.style.opacity = S.scrim ?? 1;
    // S.maskBelow: a page y from which the band covers the page too, for a shot that must end higher
    O.scrim.style.top = `${Math.min(bandTop(), Number.isFinite(S.maskBelow) ? ty + S.maskBelow * s : Infinity)}px`;

    const hl = S.hl;
    if (hl && hl.o > 0) {
      const pad = hl.pad ?? 8, [x, y] = V(hl.x - pad, hl.y - pad);
      Object.assign(O.hl.style, { left: `${x}px`, top: `${y}px`, width: `${(hl.w + 2 * pad) * s}px`, height: `${(hl.h + 2 * pad) * s}px`, opacity: 1,
        border: `2px solid rgba(51,140,237,${hl.o})`, boxShadow: `0 0 0 4000px rgba(0,0,0,${(0.42 * hl.o).toFixed(3)}), 0 0 28px rgba(51,140,237,${(0.35 * hl.o).toFixed(3)})` });
    } else O.hl.style.opacity = 0;

    O.fade.style.opacity = S.fade || 0;
    return true;
  };
})();
