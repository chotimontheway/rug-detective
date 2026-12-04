// Put into every page of the real app while the demo film is made (video/render.mjs adds it before
// the app's own scripts run). It draws a camera, a cursor, captions, a highlight and fades over the
// app; it never changes what the app itself shows. On /job/ pages it also stands in for the browser's
// EventSource, so a saved run log (data/pup-run.log) can be replayed at film speed.
(() => {
  if (location.pathname.startsWith('/job/')) {
    window.EventSource = class {
      constructor(url) { this.url = url; this.base = Date.now(); this.onmessage = null; window.__es = this; }
      close() {}
      addEventListener() {}
    };
  }
  // the app's own handler gets the run log's events with their real times
  window.__emit = list => {
    const es = window.__es;
    if (!es || !es.onmessage) return false;
    for (const e of list) es.onmessage({ data: JSON.stringify({ ...e, t: es.base + e.sec * 1000 }) });
    return true;
  };

  const R = e => { if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; };
  const h2 = t => [...document.querySelectorAll('h2')].find(e => e.textContent.startsWith(t));
  // the box around what a block actually holds (a flex row is as wide as the page, its content is not)
  const inner = e => {
    const rs = e ? [...e.children].map(R).filter(r => r && r.w > 0) : [];
    if (!rs.length) return R(e);
    const x = Math.min(...rs.map(r => r.x)), y = Math.min(...rs.map(r => r.y));
    return { x, y, w: Math.max(...rs.map(r => r.x + r.w)) - x, h: Math.max(...rs.map(r => r.y + r.h)) - y };
  };
  // where things are on the page, in page pixels, with the camera at rest
  window.__measure = () => {
    const b = document.body, keep = b.style.transform;
    b.style.transform = 'none';
    const wrap = document.querySelector('.chart-wrap');
    const out = {
      docH: b.offsetHeight,
      mint: R(document.getElementById('mint')),
      go: R(document.querySelector('#search button')),
      brand: R(document.querySelector('.brand')),
      hero: R(document.querySelector('.hero')),
      firstCard: R(document.querySelector('#app .card')),
      head: R(document.querySelector('#app > section.card')),
      tokenHead: inner(document.querySelector('.token-head')),
      verdict: inner(document.querySelector('.verdict')),
      tiles: R(document.querySelector('.grid.tiles')),
      chartToggle: R(wrap?.previousElementSibling),
      chart: R(wrap?.querySelector('svg')),
      findings: [...document.querySelectorAll('.finding')].map(R),
      flowH2: R(h2('Money flow')),
      flow: R(h2('Money flow')?.nextElementSibling),
      walletsH2: R(h2('Traced wallets')),
      wallets: R(h2('Traced wallets')?.nextElementSibling),
      dumpBtn: R([...document.querySelectorAll('.filters button')].find(e => e.textContent.startsWith('dump seller'))),
    };
    b.style.transform = keep;
    return out;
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
    O.cap = css(document.createElement('div'), ov + 'left:50%;bottom:30px;transform:translateX(-50%);width:max-content;max-width:1120px;padding:12px 28px;border-radius:26px;background:rgba(14,14,14,0.93);border:1px solid rgba(255,255,255,0.14);box-shadow:0 12px 40px rgba(0,0,0,0.55);font:600 21px/1.35 system-ui,"Segoe UI",sans-serif;color:#efefef;text-align:center;opacity:0;');
    O.rip = css(document.createElement('div'), ov + 'width:46px;height:46px;margin:-23px 0 0 -23px;border-radius:50%;border:2.5px solid #6aabf1;opacity:0;');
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
    root.append(O.hl, O.cap, O.rip, O.cur, O.fade);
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
    ty = Math.min(0, Math.max(Math.min(0, 720 - docH * s), ty));
    b.style.transform = `translate(${tx.toFixed(2)}px,${ty.toFixed(2)}px) scale(${s.toFixed(4)})`;
    const V = (x, y) => [tx + x * s, ty + y * s];

    if (S.type != null) {
      const i = document.getElementById('mint');
      if (document.activeElement !== i) i.focus({ preventScroll: true });
      if (i.value !== S.type) i.value = S.type;
    }
    if (S.filter) {
      const btn = [...document.querySelectorAll('.filters button')].find(e => e.textContent.startsWith(S.filter));
      if (btn && !btn.classList.contains('on')) btn.click();
    }
    let hoverX = null;
    if (S.hover) {
      const svg = document.querySelector('.chart-wrap svg');
      const r = svg.getBoundingClientRect();
      const vb = 64 + ((S.hover.t - S.hover.x0) / (S.hover.x1 - S.hover.x0)) * (1100 - 64 - 16);
      hoverX = r.left + (vb / 1100) * r.width;
      const hit = [...svg.querySelectorAll('rect')].find(e => e.getAttribute('fill') === 'transparent');
      hit.dispatchEvent(new MouseEvent('mousemove', { clientX: hoverX, clientY: r.top + r.height / 3, bubbles: true }));
    }

    const c = S.cur;
    if (c && c.o > 0) {
      const [vx, vy] = V(c.x ?? 0, c.y ?? 0);
      const x = c.atHover && hoverX != null ? hoverX : vx;
      O.cur.style.left = `${x}px`; O.cur.style.top = `${vy}px`; O.cur.style.opacity = c.o;
      if (c.click != null && c.click < 1) {
        O.rip.style.left = `${x + 1}px`; O.rip.style.top = `${vy + 1}px`;
        O.rip.style.opacity = (1 - c.click).toFixed(3);
        O.rip.style.transform = `scale(${(0.35 + 1.1 * c.click).toFixed(3)})`;
      } else O.rip.style.opacity = 0;
    } else { O.cur.style.opacity = 0; O.rip.style.opacity = 0; }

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

    const hl = S.hl;
    if (hl && hl.o > 0) {
      const pad = 8, [x, y] = V(hl.x - pad, hl.y - pad);
      Object.assign(O.hl.style, { left: `${x}px`, top: `${y}px`, width: `${(hl.w + 2 * pad) * s}px`, height: `${(hl.h + 2 * pad) * s}px`, opacity: 1,
        border: `2px solid rgba(51,140,237,${hl.o})`, boxShadow: `0 0 0 4000px rgba(0,0,0,${(0.42 * hl.o).toFixed(3)}), 0 0 28px rgba(51,140,237,${(0.35 * hl.o).toFixed(3)})` });
    } else O.hl.style.opacity = 0;

    O.fade.style.opacity = S.fade || 0;
    return true;
  };
})();
