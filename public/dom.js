// Small DOM helpers. Every value is inserted as text (textContent or text nodes), never as HTML.
import { tokenizeRich, tidyText, FINDING_BADGE, STAMP_TEXT, STAMP_HELP, sealTxUrl } from './lib.js';

export const SVGNS = 'http://www.w3.org/2000/svg';

export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  append(el, kids);
  return el;
}
export function s(tag, attrs = {}, ...kids) {
  const el = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v);
  }
  append(el, kids);
  return el;
}
function append(el, kids) {
  for (const k of kids.flat(Infinity)) if (k != null && k !== false && k !== '') el.append(k instanceof Node ? k : document.createTextNode(String(k)));
}

const EXT = { target: '_blank', rel: 'noopener noreferrer' };
export const extLink = (href, ...kids) => h('a', { href, ...EXT }, ...kids);
export const txLink = (sig, label, cluster) => h('a', { href: sealTxUrl(sig, cluster), ...EXT, class: 'tx', title: `Transaction ${sig} on Solscan` }, label || 'transaction');
export const acct = (a, label) => h('a', { href: `https://solscan.io/account/${a}`, ...EXT, class: 'mono addr', title: label ? a : `Account ${a} on Solscan` }, label || a);

// small chips that say who an address is in this case (roles = walletRoles(case), a Map)
// each chip follows a space, so a copied or read-aloud address never runs into its chip
export const roleChips = list => (list || []).flatMap(r => [' ', h('span', { class: `role-chip ${r.kind || ''}`, title: r.help || null }, r.text)]);
export const who = (a, roles) => [acct(a), ...roleChips(roles && roles.get(a))];

// prose with every address and signature turned into a Solscan link (addresses in full, mono),
// each address followed by its role chips when roles are given. With findingNo (finding id to exhibit
// number) and onFinding, a "finding dump_0" in the text reads "exhibit 7" and jumps to that exhibit.
// A signature written as "(transfer <sig>)" links with the word as its label ("(transfer)"), so a transfer
// never reads as the sale next to it; a bare signature links as "transaction".
const SIG_WORD = /\((transfer|sale|sell|claim) $/;
export function richText(text, roles, { findingNo, onFinding } = {}) {
  const frag = document.createDocumentFragment();
  const parts = tokenizeRich(text, findingNo);
  parts.forEach((p, i) => {
    const next = parts[i + 1];
    if (p.type === 'text') {
      const v = next && next.type === 'sig' ? p.value.replace(SIG_WORD, '(') : p.value;
      frag.append(document.createTextNode(tidyText(v)));
    } else if (p.type === 'addr') frag.append(...who(p.value, roles));
    else if (p.type === 'finding') frag.append(onFinding ? h('button', { type: 'button', class: 'linkish', onclick: () => onFinding(p.id) }, `exhibit ${p.n}`) : `exhibit ${p.n}`);
    else {
      const prev = parts[i - 1];
      const word = prev && prev.type === 'text' ? (prev.value.match(SIG_WORD) || [])[1] : null;
      frag.append(txLink(p.value, word || 'transaction'));
    }
  });
  return frag;
}

export const badge = (level, text) => h('span', { class: `badge lv-${level}` }, text || FINDING_BADGE[level] || level);
// every stamp says what it commits to in its tooltip
export const stamp = (key, { small = false, label } = {}) => h('span', { class: `stamp st-${key}${small ? ' small' : ''}`, title: label || STAMP_HELP[key] || null }, STAMP_TEXT[key] || String(key).toUpperCase());

export function copyButton(text, what = 'address') {
  const b = h('button', { type: 'button', class: 'copy', 'aria-label': `Copy ${what}` }, 'Copy');
  b.addEventListener('click', async () => {
    let ok = false;
    try { await navigator.clipboard.writeText(text); ok = true; } catch { ok = false; }
    b.textContent = ok ? 'Copied' : 'Select and copy';
    setTimeout(() => { b.textContent = 'Copy'; }, 1400);
  });
  return b;
}

// a token image with a lettered fallback when it is missing or fails to load
export function tokenImage(src, name, size = 'md') {
  const fallback = h('span', { class: `token-img fallback ${size}`, 'aria-hidden': 'true' }, String(name || '?').trim().slice(0, 1).toUpperCase() || '?');
  // only the image hosts the Content Security Policy allows; anything else would log a CSP error
  if (!src || !/^https:\/\/(assets\.geckoterminal\.com|coin-images\.coingecko\.com)\//.test(src)) return fallback;
  const img = h('img', { class: `token-img ${size}`, src, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer', decoding: 'async' });
  img.addEventListener('error', () => img.replaceWith(fallback), { once: true });
  return img;
}

// observe an element's width and call draw(width) once per animation frame when it changes
export function onWidth(el, draw) {
  let last = -1, raf = 0;
  const run = () => { raf = 0; const w = Math.floor(el.clientWidth); if (w > 0 && w !== last) { last = w; draw(w); } };
  if (typeof ResizeObserver === 'function') {
    const ro = new ResizeObserver(() => { if (!raf) raf = requestAnimationFrame(run); });
    ro.observe(el);
  } else window.addEventListener('resize', () => { if (!raf) raf = requestAnimationFrame(run); });
  requestAnimationFrame(run);
}
