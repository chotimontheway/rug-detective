// Pure helpers for the Rug Detective page: formatting, chart windows, headline numbers, seal checks.
// No DOM access in this file, so the Node tests (test/ui.test.mjs) import it directly.

export const REPO = 'https://github.com/chotimontheway/rug-detective';
export const README_METHOD = `${REPO}#how-it-works`;
export const MEMO_PROGRAM = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';
export const RPC_URL = { 'mainnet-beta': 'https://api.mainnet-beta.solana.com', devnet: 'https://api.devnet.solana.com' };
export const SEAL_DISCLAIMER = 'A seal proves the evidence was not edited after it was written to Solana. It does not prove the verdict is right.';

const fin = x => typeof x === 'number' && Number.isFinite(x);
export const isFiniteNumber = fin;
const B58 = '1-9A-HJ-NP-Za-km-z';
export const isAddress = s => typeof s === 'string' && new RegExp(`^[${B58}]{32,44}$`).test(s);
export const isSignature = s => typeof s === 'string' && new RegExp(`^[${B58}]{64,90}$`).test(s);

// Numbers. A value that rounds to zero is shown as 0, never as "-0".
const unsignedZero = s => (/^-0(\.0+)?(?![\d.,])/.test(s) ? s.slice(1) : s);
export function fmtNum(x, digits) {
  if (!fin(x)) return null;
  return unsignedZero(x.toLocaleString('en-US', digits == null ? undefined : { maximumFractionDigits: digits, minimumFractionDigits: 0 }));
}
export function fmtUsd(x) {
  if (!fin(x)) return null;
  const a = Math.abs(x);
  const sign = x < 0 && +a.toFixed(a >= 10 ? 0 : 2) > 0 ? '-' : '';
  if (a >= 1e9) return `${sign}$${(a / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `${sign}$${(a / 1e6).toFixed(2)}M`;
  if (a >= 1e3) return `${sign}$${(a / 1e3).toFixed(1)}k`;
  return `${sign}$${a.toFixed(a >= 10 || a === 0 ? 0 : 2)}`;
}
// compact axis labels: one style per axis
export function fmtUsdAxis(x) {
  if (!fin(x)) return '';
  if (x === 0) return '$0';
  if (x >= 1e6) return `$${+(x / 1e6).toFixed(2)}M`;
  if (x >= 1e3) return `$${+(x / 1e3).toFixed(1)}k`;
  return `$${+x.toFixed(2)}`;
}
export function fmtSol(x, digits) {
  if (!fin(x)) return null;
  const d = digits ?? (Math.abs(x) >= 100 ? 1 : 2);
  return `${unsignedZero(x.toLocaleString('en-US', { maximumFractionDigits: d, minimumFractionDigits: 0 }))} SOL`;
}
// a SOL amount with a plus sign when it is above zero after rounding (never "+0 SOL")
export function fmtSolSigned(x, digits) {
  const t = fmtSol(x, digits);
  return t != null && x > 0 && /[1-9]/.test(t) ? `+${t}` : t;
}
export function fmtPct(x, digits) {
  if (!fin(x)) return null;
  const d = digits ?? (Math.abs(x) >= 10 ? 1 : 2);
  return `${+x.toFixed(d)}%`;
}
export function fmtDur(sec) {
  if (!fin(sec)) return null;
  const s = Math.max(0, sec);
  if (s < 120) return `${Math.round(s)} s`;
  if (s < 7200) return `${Math.round(s / 60)} min`;
  if (s < 172800) return `${+(s / 3600).toFixed(1)} h`;
  return `${Math.round(s / 86400)} days`;
}
export function fmtEta(sec) {
  if (!fin(sec) || sec <= 0) return 'any moment now';
  if (sec < 90) return 'about a minute';
  if (sec < 5400) return `about ${Math.round(sec / 60)} minutes`;
  return `about ${+(sec / 3600).toFixed(1)} hours`;
}

// Time (always UTC)
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = n => String(n).padStart(2, '0');
const D = t => new Date(t * 1000);
export const utcHM = t => (fin(t) ? `${pad(D(t).getUTCHours())}:${pad(D(t).getUTCMinutes())}` : null);
export const utcHMS = t => (fin(t) ? `${utcHM(t)}:${pad(D(t).getUTCSeconds())}` : null);
export const utcDay = t => (fin(t) ? `${MON[D(t).getUTCMonth()]} ${D(t).getUTCDate()}` : null);
export const utcDayYear = t => (fin(t) ? `${utcDay(t)}, ${D(t).getUTCFullYear()}` : null);
export const utcStamp = t => (fin(t) ? `${utcDay(t)} ${utcHM(t)} UTC` : null);
export const utcStampS = t => (fin(t) ? `${utcDay(t)} ${utcHMS(t)} UTC` : null);
export const utcFull = t => (fin(t) ? `${utcDayYear(t)} ${utcHM(t)} UTC` : null);
export const utcDayNum = t => Math.floor(t / 86400);
// seconds from an ISO string, a millisecond number or a second number
export function toSec(v) {
  if (fin(v)) return v > 1e11 ? v / 1000 : v;
  if (typeof v === 'string') { const ms = Date.parse(v); return Number.isFinite(ms) ? ms / 1000 : null; }
  return null;
}
// the hours the window really covers: a case investigated soon after launch covers less than it asked for
export function windowHours(w) {
  if (!w) return null;
  if (!fin(w.from) || !fin(w.to)) return fin(w.hours) ? w.hours : null;
  return Math.max(1, Math.round((w.to - w.from) / 3600));
}
export function windowText(w) {
  if (!w || !fin(w.from) || !fin(w.to)) return null;
  const real = windowHours(w);
  const asked = fin(w.hours) && w.hours - real >= 1 ? ` (${w.hours} h asked)` : '';
  return `${real} h window${asked}: ${utcDay(w.from)} ${utcHM(w.from)} to ${utcDay(w.to)} ${utcHM(w.to)} UTC`;
}
export function agoText(sec) {
  if (!fin(sec)) return null;
  if (sec < 60) return 'just now';
  if (sec < 3600) return `${Math.round(sec / 60)} min ago`;
  if (sec < 172800) return `${+(sec / 3600).toFixed(1)} h ago`;
  return `${Math.round(sec / 86400)} days ago`;
}

// Levels
export const LEVEL = {
  proven: { stamp: 'PROVEN', badge: 'Proven', rank: 5 },
  likely: { stamp: 'LIKELY', badge: 'Likely', rank: 4 },
  signal: { stamp: 'SIGNAL', badge: 'Signal', rank: 3 },
  none: { stamp: 'NO GROUP', badge: 'No group', rank: 2 },
  inconclusive: { stamp: 'INCONCLUSIVE', badge: 'Inconclusive', rank: 1 },
};
export const LEVEL_ORDER = ['proven', 'likely', 'signal', 'none', 'inconclusive'];
export const STAMP_TEXT = { proven: 'PROVEN', likely: 'LIKELY', signal: 'SIGNAL', none: 'NO GROUP', inconclusive: 'INCONCLUSIVE', notcrash: 'NOT A CRASH' };
// the rule of the tie variant of a proven or likely stamp (stampVariant), the dev's share included
const TIE_RULE = 'fewer than 3 of them sold in the crash (if the dev is among them, with under 10% of the selling in each fall)';
// what each stamp commits to, as its tooltip and as the line under the verdict
export const STAMP_HELP = {
  proven: 'Proven: transactions tie these wallets to each other, and the group includes the dev, had 3 or more wallets that sold in the crash, or held 10% or more of the supply at launch.',
  likely: 'Likely: funding patterns or weaker on-chain ties link these wallets, and the group includes the dev, had 3 or more wallets that sold in the crash, or held 10% or more of the supply at launch.',
  signal: 'Signal: a lasting burst of selling after the peak, with no group tied strongly enough to name an operator behind it.',
  none: 'No group: no proven or likely group tied to the dev or the crash among the wallets traced.',
  inconclusive: 'Inconclusive: too many wallet traces failed to reach a verdict.',
  notcrash: 'Not a crash: the market cap did not fall 80% or more from its peak in this window.',
  // the tie variant in short, for the home page legend
  tie: `PROVEN TIE, LIKELY TIE: the wallets are tied, but ${TIE_RULE}, so the stamp says who controls them, not who caused the fall.`,
};
// what a tie stamp commits to, in place of its level's line: how the wallets are tied, and why the stamp
// does not name them as the cause of the crash
const TIE_LEAD = {
  proven: 'Proven tie: transactions tie these wallets to each other',
  likely: 'Likely tie: funding patterns or weaker on-chain ties link these wallets',
};
export const TIE_HELP = {
  proven: `${TIE_LEAD.proven}, but ${TIE_RULE}, so the stamp says who controls them, not who caused the fall.`,
  likely: `${TIE_LEAD.likely}, but ${TIE_RULE}, so the stamp says who controls them, not who caused the fall.`,
};
const TIE_HELP_NO_CRASH = {
  proven: `${TIE_LEAD.proven}, but the price did not crash in this window, so the stamp says who controls them, not who caused a fall.`,
  likely: `${TIE_LEAD.likely}, but the price did not crash in this window, so the stamp says who controls them, not who caused a fall.`,
};
export const FINDING_BADGE = { proven: 'Proven', likely: 'Likely', signal: 'Signal', fact: 'On chain', info: 'Info', context: 'Context', weak: 'Weak' };
export const rankOf = item => (LEVEL[item?.verdict?.level] || {}).rank || 0;

// the stamp of a case: NOT A CRASH replaces the weaker labels when the price did not crash
export function verdictKey(v) {
  const lv = LEVEL[v?.level] ? v.level : 'none';
  if (v && v.crashed === false && lv !== 'proven' && lv !== 'likely') return 'notcrash';
  return lv;
}

// Case files before version 2 had no 'fact' level and tagged single on-chain facts (a creator fee
// claim, who paid the dev) 'proven'. Red is only for group level proof, so those show as "On chain".
export function displayLevel(f, c) {
  const lv = (f && f.level) || 'info';
  if ((c && c.version) >= 2) return lv;
  if (lv !== 'proven') return lv;
  if (f.id === 'creator_fees') return 'fact';
  const v = c && c.verdict && c.verdict.level;
  if (v !== 'proven' && v !== 'likely') return 'fact';
  return lv;
}

// Names on the home page
const ROOTS_ANYWHERE = ['fuck', 'shit', 'cunt', 'bitch', 'nigg', 'whore', 'retard', 'wank', 'twat', 'asshole', 'pussy', 'faggot'];
const ROOTS_WORD = ['dick', 'cock', 'fag', 'slut', 'tits', 'cum', 'porn'];
const star = m => m[0] + '*'.repeat(m.length - 1);
export function maskProfanity(name) {
  return String(name ?? '')
    .replace(new RegExp(ROOTS_ANYWHERE.join('|'), 'gi'), star)
    .replace(new RegExp(`\\b(?:${ROOTS_WORD.join('|')})s?\\b`, 'gi'), star);
}

// Case list
export function pickFeatured(list) {
  const items = Array.isArray(list) ? list.filter(Boolean) : [];
  const crashed = items.filter(c => !c.verdict || c.verdict.crashed !== false);
  const pool = crashed.length ? crashed : items;
  return pool.slice().sort((a, b) => rankOf(b) - rankOf(a) || crashSellersOf(b) - crashSellersOf(a) || String(b.generatedAt || '').localeCompare(String(a.generatedAt || '')))[0] || null;
}
// how many group wallets sold in the crash, as the verdict label states it ("... and 66 of them sold in
// the crash"); 0 when the label does not say, so the case with the clearest story leads the home page
export function crashSellersOf(c) {
  const m = String((c && c.verdict && c.verdict.label) || '').match(/\b(\d[\d,]*) of them sold in the crash/);
  return m ? Number(m[1].replace(/,/g, '')) : 0;
}

// Verdict labels are clauses joined by "; ". verdictParts splits one into a short headline and detail
// lines without changing a word: the head is the first clause, plus the next one when it says how many
// of that group sold in the crash ("none of them sold in the crash"), so a proven group is never shown
// without whether it sold. Every other clause becomes a detail line with a capital letter and a full
// stop. A "; " inside parentheses never splits, and a label without one stays whole.
export function labelClauses(label) {
  const s = String(label ?? '');
  const out = [];
  let depth = 0, at = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (ch === ';' && depth === 0 && s[i + 1] === ' ') { out.push(s.slice(at, i)); at = i + 2; i++; }
  }
  out.push(s.slice(at));
  return out.map(x => x.trim()).filter(Boolean);
}
const SOLD_CLAUSE = /^(?:none|one|both|all|\d[\d,]*) of them sold in the crash\b/;
// a capital on the first word only when it is all lowercase letters: an address, a number or a word
// with a capital or a digit in it is left as it is (the engine never starts a clause with a symbol)
const fullStop = t => (/[.!?]$/.test(t) ? t : `${t}.`);
const detailLine = s => fullStop(/^[a-z]{1,31}(?![A-Za-z0-9])/.test(s) ? s[0].toUpperCase() + s.slice(1) : s);
export function verdictParts(label) {
  const clauses = labelClauses(label);
  if (clauses.length <= 1) return { head: String(label ?? '').trim(), rest: [] };
  const n = SOLD_CLAUSE.test(clauses[1]) ? 2 : 1;
  return { head: clauses.slice(0, n).join('; '), rest: clauses.slice(n).map(detailLine) };
}
// The detail lines of the case page. A signal's burst clause says "its 15 sellers", meaning the burst's:
// it keeps its own words after the lead "In that burst: ", so "its" never reads as a group's.
const BURST_CLAUSE = /^(?:group \S+ \((?:proven|likely)\) holds |no link found among its )/;
export function verdictDetails(label) {
  const clauses = labelClauses(label);
  const p = verdictParts(label);
  const raw = clauses.slice(clauses.length - p.rest.length);
  const burst = /^Crash with a burst of selling$/.test(p.head);
  return raw.map((s, i) => (burst && BURST_CLAUSE.test(s) ? { lead: 'In that burst: ', text: fullStop(s) } : { lead: null, text: p.rest[i] }));
}
// The short lines under a card's headline (the case page shows the whole label):
// the clause that other groups of tied wallets sold in the crash, so a tie never reads as if no group
// sold; and under a signal or no-group verdict, what the label says of the groups found. A tie whose
// headline does not say how many of its wallets sold gets the rule its stamp stands for.
const CARD_CLAUSE = /^(?:another group of tied wallets had |\d[\d,]* other groups of tied wallets had |(?:neither|none) of the \d[\d,]* groups of tied wallets is tied to the dev|group \S+ \(\d[\d,]* tied wallets\) is not tied to the dev|no coordinated group found\b)/i;
export function cardNotes(item) {
  const v = (item && item.verdict) || {};
  const label = String(v.label || '');
  const clauses = labelClauses(label);
  const p = verdictParts(label);
  const out = clauses.slice(clauses.length - p.rest.length).filter(s => CARD_CLAUSE.test(s)).map(detailLine);
  if (stampVariant(item) === 'tie' && v.crashed !== false && !/ sold in the crash\b/.test(p.head)) out.unshift('Fewer than 3 of them sold in the crash.');
  return out;
}

// The tie variant of a proven or likely stamp. The level says how strongly the wallets are tied; when
// the group the verdict is about did not cause the crash by the engine's own rules, the stamp reads
// PROVEN TIE or LIKELY TIE in a neutral colour, so a tie is never read as a rug. Not a tie: a
// coordinated rug, a group with 3 or more crash sellers (analyze.mjs CRASH_SELLERS_MIN), and a group
// with the dev whose crash sellers made 10% or more of the selling in a fall (CRASH_SHARE_MIN, the rule
// that makes a proven dev group a coordinated rug). A case that did not crash has no fall to cause.
// A full case file reads the group's counts; a case list item (verdict only) reads its label, which the
// engine words by the same counts: "none of them", "one of them", "2 of them", "all of them" in the
// headline, ", under 10% of the selling" when the dev's group sold less, or the group's supply share at
// launch, which it writes only for a group without the dev and with fewer than 3 crash sellers.
const TIE_CRASH_SELLERS = 3;
const TIE_SHARE_PCT = 10;
const DEV_GROUP = /\bthe dev and (\d[\d,]*) other wallets?\b/i;
export function labelGroupCrashSellers(label) {
  const head = verdictParts(label).head;
  const m = head.match(/\b(none|one|both|all|\d[\d,]*) of (?:them|which) sold in the crash/);
  if (!m) return null;
  if (m[1] === 'none') return 0;
  if (m[1] === 'one') return 1;
  if (m[1] === 'both') return 2;
  if (m[1] !== 'all') return Number(m[1].replace(/,/g, ''));
  const dev = head.match(DEV_GROUP);
  if (dev) return Number(dev[1].replace(/,/g, '')) + 1;
  const n = head.match(/\b(?:controlled|behind) (\d[\d,]*) wallets\b/);
  return n ? Number(n[1].replace(/,/g, '')) : null;
}
export function stampVariant(c) {
  const v = c && c.verdict;
  const key = verdictKey(v);
  if (key !== 'proven' && key !== 'likely') return null;
  const label = String((v && v.label) || '');
  if (/^coordinated rug\b/i.test(label)) return null;
  const head = verdictParts(label).head;
  const g = operatorGroup(c);
  // a case file that crashed: the group's own counts (without a crash the label words it, as on a list)
  if (v.crashed !== false && g && fin(g.crashSellers)) {
    const k = g.crashSellers;
    const share = fin(g.crashSharePct) ? g.crashSharePct : 100;
    if (k >= TIE_CRASH_SELLERS || (k >= 1 && g.devIn && share >= TIE_SHARE_PCT)) return null;
    return 'tie';
  }
  const k = labelGroupCrashSellers(label);
  if (k != null) {
    if (k >= TIE_CRASH_SELLERS || (k >= 1 && DEV_GROUP.test(head) && !/, under 10% of the selling\b/.test(head))) return null;
    return 'tie';
  }
  // no count in the label: a supply share label, a case that did not crash, or the v1 label the engine
  // wrote for a proven group without the dev and with fewer than 3 dumpers
  if (/ held [\d.]+% of the supply at launch\b/.test(head) || v.crashed === false || label === 'One operator controlled many wallets') return 'tie';
  return null;
}
// What a case's stamp shows: the stamp key (by level, as the filters count), the variant, its text and
// its tooltip (the level's definition, or the tie's definition in its place).
export function stampInfo(c) {
  const v = c && c.verdict;
  const key = verdictKey(v);
  const variant = stampVariant(c);
  if (variant === 'tie') return { key, variant, text: `${STAMP_TEXT[key]} TIE`, help: (v.crashed === false ? TIE_HELP_NO_CRASH : TIE_HELP)[key] };
  return { key, variant: null, text: STAMP_TEXT[key], help: STAMP_HELP[key] };
}
// The line under a tie's headline on the case page, in place of the level's line (and of crashNote): the
// tie's rule as it applies to this group ("with under 10% of the selling" only for the dev's group when
// some of it sold), or, when the label does not say how many of the group sold, the group's own count.
export function tieNote(c) {
  const s = stampInfo(c);
  if (s.variant !== 'tie') return null;
  const v = c.verdict || {};
  if (v.crashed === false) return s.help;
  const label = String(v.label || '');
  const lead = TIE_LEAD[s.key];
  const g = operatorGroup(c);
  if (!/ sold in the crash\b/.test(label) && g && fin(g.crashSellers) && Array.isArray(g.members)) {
    const k = g.crashSellers, n = g.members.length;
    const sold = k === 0 ? 'none' : `only ${k === 1 ? 'one' : fmtNum(k)}`;
    return `${lead}, but ${sold} of these ${fmtNum(n)} wallets sold in the crash, so the stamp says who controls them${k ? ' more than' : ', not'} who caused the fall.`;
  }
  const k = g && fin(g.crashSellers) ? g.crashSellers : labelGroupCrashSellers(label);
  const dev = g ? !!g.devIn : DEV_GROUP.test(verdictParts(label).head);
  return `${lead}, but fewer than 3 of them sold in the crash${dev && k >= 1 ? ', with under 10% of the selling in each fall' : ''}, so the stamp says who controls them, not who caused the fall.`;
}
// byLevel counts verdict.level as stored (the server's /api/agent counts the same way); byKey counts
// the stamp each card wears (verdictKey), so a strip built from it agrees with the case filter chips.
export const STAMP_ORDER = [...LEVEL_ORDER, 'notcrash'];
export function caseStats(list) {
  const byLevel = Object.fromEntries(LEVEL_ORDER.map(k => [k, 0]));
  const byKey = Object.fromEntries(STAMP_ORDER.map(k => [k, 0]));
  // how many of each stamp wear the tie variant (PROVEN TIE, LIKELY TIE), so a count never reads as rugs
  const ties = { proven: 0, likely: 0 };
  let watch = 0, notCrash = 0;
  for (const c of Array.isArray(list) ? list : []) {
    if (!c) continue;
    const lv = c.verdict && c.verdict.level;
    if (lv in byLevel) byLevel[lv]++;
    const key = verdictKey(c.verdict);
    byKey[key]++;
    if (key in ties && stampVariant(c) === 'tie') ties[key]++;
    if (c.source === 'watch') watch++;
    if (c.verdict && c.verdict.crashed === false) notCrash++;
  }
  return { total: Array.isArray(list) ? list.length : 0, byLevel, byKey, ties, watch, notCrash };
}

// Wallet roles, in the order the wallet table filters list them. Each role a case file can hold has a
// plain label; ROLE_HELP explains the ones a reader cannot guess from the label.
export const ROLE_TEXT = {
  dev: 'dev', first_slots: 'first 3 slots', early: 'launch buyer', dumper: 'dump seller', cliff_seller: 'cliff seller',
  top_profit: 'top earner', whale: 'big buyer', linked: 'linked trader', relayer: 'trade relayer', volume_sample: 'small-wallet sample',
};
export const ROLE_HELP = {
  dumper: 'Traced for selling in a burst of selling, at any time in the window (before or after the peak).',
  cliff_seller: 'Traced as one of the biggest sellers of a steep one-minute fall, at any time in the window.',
  linked: 'A trader of this token tied by a proven link to a traced wallet; its own funding and exits were not traced.',
  relayer: 'A trade relayer sends trades for other wallets; the trades it sent were booked to the wallets whose tokens moved in them, and it is never counted as a crash seller.',
  volume_sample: 'One of the small wallets picked at random to estimate how many the group funded.',
};
// a traced wallet with no role left: it was traced for a role it lost when the trades sent for other
// wallets were moved to their owners and the roles were chosen again
export const NO_ROLE_TEXT = 'lost its role';
export const NO_ROLE_HELP = 'Traced for a role it lost when the trades one wallet sent for another were moved to their owners and the roles were chosen again.';
export const roleLabel = r => ROLE_TEXT[r] || String(r || '').replace(/_/g, ' ');
// A linked trader is listed with the traced wallets but was not traced itself (its funding and exits
// were not read), so it is not counted as traced.
export const isLinkedOnly = w => !!w && Array.isArray(w.roles) && w.roles.length > 0 && w.roles.every(r => r === 'linked');
export const tracedCount = c => Object.values((c && c.wallets) || {}).filter(w => !isLinkedOnly(w)).length;
export const linkedCount = c => Object.values((c && c.wallets) || {}).filter(isLinkedOnly).length;

// What the trades a wallet sent for others did, for its row in the wallet table (relayed = wallets[w].relayed):
// moved = trades booked to the wallets whose tokens moved, escrow = trades for a program's account that stay
// booked to the sender. Null when neither happened.
export function relayNote(relayed) {
  const r = relayed || {};
  const parts = [];
  const n = (k, one, many) => `${fmtNum(k)} ${k === 1 ? one : many}`;
  if (fin(r.moved) && r.moved > 0) parts.push(`${n(r.moved, 'trade', 'trades')} moved to ${fin(r.owners) && r.owners > 0 && !(r.escrow > 0) ? n(r.owners, 'owner', 'owners') : 'their owners'}`);
  if (fin(r.escrow) && r.escrow > 0) parts.push(`${n(r.escrow, 'trade', 'trades')} for program accounts`);
  if (!parts.length) return null;
  const read = fin(r.read) && fin(r.rows) && r.rows > r.read ? ` (${fmtNum(r.read)} of its ${fmtNum(r.rows)} trades read)` : '';
  return { text: parts.join(', '), help: `Of the trades CoinGecko booked to this wallet${read}: ${parts.join('; ')}. A trade for a program account (such as an order escrow a keeper fills) stays booked to this wallet, as there is no wallet to move it to.` };
}

// Where a wallet sent its SOL, for the wallet table: the address that got the most (outs are in time
// order and group the transfers to one address: count and totalSol when there were several), and how
// many other addresses got some.
export function sentSummary(sweep) {
  const outs = (sweep && Array.isArray(sweep.outs) ? sweep.outs : []).filter(o => o && (o.sig || o.dest || o.to));
  if (!outs.length) return null;
  const total = o => (fin(o.totalSol) ? o.totalSol : fin(o.sol) ? o.sol : 0);
  const o = outs.slice().sort((a, b) => total(b) - total(a))[0];
  const count = fin(o.count) && o.count > 1 ? o.count : 1;
  return { sig: o.sig || null, sol: fin(o.totalSol) ? o.totalSol : fin(o.sol) ? o.sol : null, firstSol: fin(o.sol) ? o.sol : null, count, dest: o.dest || o.to || null, relays: Array.isArray(o.relays) ? o.relays.length : 0, others: outs.length - 1 };
}

// Groups
export const mainGroup = c => (c && Array.isArray(c.groups) ? c.groups.find(g => g && (g.level === 'proven' || g.level === 'likely')) : null) || null;
export const weakGroups = c => (c && Array.isArray(c.groups) ? c.groups.filter(g => g && g.level !== 'proven' && g.level !== 'likely') : []);
export const strongVerdict = c => !!(c && c.verdict && (c.verdict.level === 'proven' || c.verdict.level === 'likely'));
// The group the verdict is about: the case's first proven or likely group, under a proven or likely
// verdict only. Under a signal or no-group verdict no group explains the crash, so none is the operator
// and the tiles and the money flow tell the crash, not a side group (those are listed apart).
export const operatorGroup = c => (strongVerdict(c) ? mainGroup(c) : null);
// the proven and likely groups the verdict is not about, the ones with the most crash sellers first
export function sideGroups(c) {
  const op = operatorGroup(c);
  return (c && Array.isArray(c.groups) ? c.groups : [])
    .filter(g => g && g !== op && (g.level === 'proven' || g.level === 'likely') && Array.isArray(g.members))
    .map((g, i) => ({ g, i }))
    .sort((a, b) => (b.g.crashSellers || 0) - (a.g.crashSellers || 0) || b.g.members.length - a.g.members.length || a.i - b.i)
    .map(x => x.g);
}
// The first box of the money flow. A funder group: the source that funded the most members, how many
// wallets its sources funded (not the size of the group, which also counts wallets tied to them by links)
// and how much SOL they sent. A group tied by on-chain links has no funder: the box lists the ties.
export function funderSummary(g) {
  if (!g) return null;
  const sources = (Array.isArray(g.sources) ? g.sources : []).filter(s => s && isAddress(s.addr));
  if (!isFunderHead(g) || (g.headKind == null && Array.isArray(g.sources) && !sources.length && !(g.fundedSol > 0))) {
    return { kind: 'link', head: g.head || null, ties: linkPairs(g.links) };
  }
  const wallets = sources.length ? sources.reduce((s, x) => s + (fin(x.wallets) ? x.wallets : 0), 0) : (Array.isArray(g.members) ? g.members.length : 0);
  const others = sources.filter(s => s.addr !== g.head).length;
  return { kind: 'funder', head: g.head, wallets, sol: fin(g.fundedSol) ? g.fundedSol : null, relayFunded: fin(g.relayFunded) ? g.relayFunded : 0, otherSources: others };
}
// the links of a group (g.links: count per kind, each link is one pair of wallets) in plain words
const PAIR_TEXT = {
  cosign: ['pair of wallets signed the same transaction', 'pairs of wallets signed the same transaction'],
  bundle: ['pair of wallets in one Jito bundle', 'pairs of wallets in one Jito bundle'],
  adjacent: ['buy placed right after the create transaction', 'buys placed right after the create transaction'],
  delegate: ['wallet sold tokens for another wallet', 'wallets sold tokens for another wallet'],
  token_transfer: ['pair of wallets tied by plain token transfers', 'pairs of wallets tied by plain token transfers'],
  fee_share: ['address named by the dev to receive its creator fees', 'addresses named by the dev to receive its creator fees'],
  common_exit: ['pair of wallets that sent SOL to the same address', 'pairs of wallets that sent SOL to the same address'],
  sol_transfer: ['pair of wallets tied by a SOL transfer', 'pairs of wallets tied by SOL transfers'],
  lockstep: ['pair of wallets that traded in the same slots again and again', 'pairs of wallets that traded in the same slots again and again'],
};
export function linkPairs(links) {
  return LINK_KINDS.filter(k => links && fin(links[k]) && links[k] > 0)
    .concat(Object.keys(links || {}).filter(k => !LINK_KINDS.includes(k) && fin(links[k]) && links[k] > 0))
    .map(k => `${fmtNum(links[k])} ${(PAIR_TEXT[k] || [`${k.replace(/_/g, ' ')} link`, `${k.replace(/_/g, ' ')} links`])[links[k] === 1 ? 0 : 1]}`);
}
// A line under a proven or likely verdict whose label does not say how many of the group sold in the
// crash, when fewer than 3 did: the verdict then says who controls the wallets, not who caused the fall.
export function crashNote(c) {
  const g = operatorGroup(c);
  if (!g || !fin(g.crashSellers) || !Array.isArray(g.members)) return null;
  if (/sold in the crash/.test(String((c.verdict && c.verdict.label) || '')) || g.crashSellers >= 3) return null;
  const n = g.members.length, k = g.crashSellers;
  const of = `of the ${fmtNum(n)} wallets of group ${g.id}`;
  if (k === 0) return `None ${of} sold in the crash: this verdict says who controls these wallets, not who caused the fall.`;
  return `Only ${k === 1 ? 'one' : fmtNum(k)} ${of} sold in the crash: this verdict says who controls these wallets more than who caused the fall.`;
}
// The group's creator fees are an upper bound when the engine says so (group_pnl feeUpperBound): one
// pump.fun claim also collects the fees of the dev's other tokens, so the take is "up to" that sum.
export function feeUpperBound(c, g) {
  if (!g || !(fin(g.feeSol) && g.feeSol > 0)) return false;
  const f = ((c && c.findings) || []).find(x => x && x.id === 'group_pnl' && (!x.group || x.group === g.id));
  return !!(f && f.numbers && f.numbers.feeUpperBound === true);
}
// The group's creator fees are only payouts to the address the dev named at the create to receive all
// of this token's fees (group_pnl feeShareOnly): the dev's own claims are not in them.
export function feeShareOnly(c, g) {
  const f = ((c && c.findings) || []).find(x => x && x.id === 'group_pnl' && (!x.group || x.group === (g && g.id)));
  return !!(f && f.numbers && f.numbers.feeShareOnly === true);
}
// The group's biggest share of the SOL sold in one fall of the crash (a burst or a one-minute fall at or
// after the peak), when its wallets sold in it; null otherwise.
export function crashShareText(g) {
  if (!g || !fin(g.crashSharePct) || !(g.crashSharePct > 0) || !(g.crashSellers > 0)) return null;
  return `${fmtPct(g.crashSharePct)} of the selling (in SOL) in one fall of the crash`;
}
export function busyTag(g) {
  const a = g && g.headActivity;
  if (!g || !g.headBusy || !a || !fin(a.n)) return null;
  return `busy address: ${fmtNum(a.n)} transactions in ${fmtDur(a.spanSec)}`;
}

// Market
export const burstSellers = b => (Array.isArray(b && b.sellers) ? b.sellers.length : fin(b && b.sellers) ? b.sellers : null);
export function burstSpanText(b) {
  if (!b || !fin(b.start)) return null;
  const span = (fin(b.end) ? b.end : b.start) - b.start + 1;
  return span <= 1 ? 'the same second' : `${span} s`;
}
export function biggestBurst(c) {
  const list = ((c && c.market && c.market.bursts) || []).filter(b => b && fin(b.start));
  return list.slice().sort((a, b) => (b.sol || 0) - (a.sol || 0))[0] || null;
}
// The biggest burst of the crash: at or after the peak and not bought back, the bursts the verdict counts.
// A burst before the peak is not the crash, so it never stands for it in a tile.
export function crashBurst(c) {
  const m = (c && c.market) || {};
  const peakT = m.peak && fin(m.peak.t) ? m.peak.t : -Infinity;
  const list = (m.bursts || []).filter(b => b && fin(b.start) && b.afterPeak !== false && b.start >= peakT && !b.boughtBack);
  return list.slice().sort((a, b) => (b.sol || 0) - (a.sol || 0))[0] || null;
}
// The steepest one-minute fall of the crash: a cliff at or after the peak, else the steepest minute of a
// fall the engine described as one stretch (market.fallAfterPeak), else the steepest minute after the peak.
export function crashCliff(c) {
  const m = (c && c.market) || {};
  const cl = (m.cliffs || []).filter(x => x && fin(x.fallPct) && fin(x.t) && x.afterPeak !== false).sort((a, b) => b.fallPct - a.fallPct)[0];
  if (cl) return cl;
  const st = m.fallAfterPeak && m.fallAfterPeak.steepest;
  if (st && fin(st.fallPct) && fin(st.t)) return st;
  const peakT = m.peak && fin(m.peak.t) ? m.peak.t : null;
  return steepestMinuteFall(peakT == null ? m.series : (m.series || []).filter(r => r[0] >= peakT));
}
// steepest close to close fall between two consecutive minutes of the market cap series
export function steepestMinuteFall(series) {
  let best = null;
  const S = Array.isArray(series) ? series : [];
  for (let i = 1; i < S.length; i++) {
    const [t0, a] = S[i - 1], [t1, b] = S[i];
    if (!(a > 0) || !fin(b) || t1 - t0 > 60) continue;
    const fallPct = (a - b) / a * 100;
    if (!best || fallPct > best.fallPct) best = { t: t1, fromMcap: a, toMcap: b, fallPct };
  }
  return best && best.fallPct > 0 ? best : null;
}

// v1 case files set market.launchT to the first trade of the window. That is the token's creation only
// when the window opened at launch: a migration before it shows the token is older (Pois). v2 files
// carry the create transaction's block time (dev.createT).
export function launchKnown(c) {
  const m = (c && c.market) || {};
  if (c && c.dev && fin(c.dev.createT)) return true;
  if (!fin(m.launchT)) return false;
  return !(fin(m.migrationT) && m.migrationT < m.launchT);
}

// Events drawn on the chart: the case's events plus v2 cliffs that have no event of their own.
// Only events inside the analysed window get a number; the rest are listed as outside it.
export function chartEvents(c) {
  const S = (c && c.market && c.market.series) || [];
  const w = (c && c.window) || {};
  const lo = Math.min(fin(w.from) ? w.from : Infinity, S.length ? S[0][0] : Infinity) - 120;
  const hi = Math.max(fin(w.to) ? w.to : -Infinity, S.length ? S[S.length - 1][0] + 60 : -Infinity) + 120;
  const created = launchKnown(c);
  const evs = ((c && c.events) || []).filter(e => e && fin(e.t)).map(e => (e.type === 'launch' && !created ? { ...e, label: 'First trade in the window' } : { ...e }));
  for (const cl of (c && c.market && c.market.cliffs) || []) {
    if (!cl || !fin(cl.t)) continue;
    if (evs.some(e => e.type === 'cliff' && Math.abs(e.t - cl.t) <= 90)) continue;
    evs.push({ type: 'cliff', t: cl.t, label: `Market cap fell ${fmtPct(cl.fallPct)} in one minute` });
  }
  // a crash with no burst and no steep minute after the peak (market.fallAfterPeak) is one long fall: its
  // low gets an event, so the chart and its list show where the crash ended
  const fap = c && c.market && c.market.fallAfterPeak;
  if (fap && fin(fap.toT) && fin(fap.fallPct) && !evs.some(e => e.type === 'low')) {
    const after = fin(fap.fromT) && fap.toT > fap.fromT ? `, ${fmtDur(fap.toT - fap.fromT)} after it` : '';
    evs.push({ type: 'low', t: fap.toT, label: `Lowest market cap after the peak${fin(fap.toMcap) ? `, ${fmtUsd(fap.toMcap)}` : ''}: ${fmtPct(fap.fallPct)} below the peak${after}` });
  }
  evs.sort((a, b) => a.t - b.t);
  let n = 0;
  return evs.map(e => {
    const inWindow = e.t >= lo && e.t <= hi;
    return { ...e, inWindow, n: inWindow ? ++n : null };
  });
}

// When the crash ended: the last burst or steep minute at or after the peak, the first minute below 20%
// of the peak, or the low of a fall the engine described as one stretch, whichever is latest. Null when
// none of these exists.
export function crashEnd(c) {
  const m = (c && c.market) || {};
  if (!m.peak || !fin(m.peak.t)) return null;
  const peakT = m.peak.t;
  const ts = [];
  for (const b of m.bursts || []) if (b && fin(b.start) && b.afterPeak !== false && b.start >= peakT) ts.push(fin(b.end) ? b.end : b.start);
  for (const x of m.cliffs || []) if (x && fin(x.t) && x.afterPeak !== false && x.t >= peakT - 60) ts.push(x.t + 60);
  const below = firstBelow(c, 0.2);
  if (below != null) ts.push(below + 60);
  if (m.fallAfterPeak && fin(m.fallAfterPeak.toT)) ts.push(m.fallAfterPeak.toT + 60);
  return ts.length ? Math.max(...ts) : null;
}

// The chart views, the default first. 'focus' runs from the launch (or the window's first trade) to the
// end of the crash and holds the peak, every burst, the first minute below 20% of the peak and every
// numbered event up to the end of the crash; events long after it (creator fee claims hours later) do
// not stretch it. When the crash is a short moment of a long run-up, 'crash' zooms on the peak and the
// fall and comes first. 'all' is the whole window. A zoomed view that covers most of the window is left out.
const span = (lo, hi, w0, w1, min = 1800) => {
  let a = lo, b = hi;
  if (b - a < min) {
    // at least `min` seconds, moved inward when the key moments sit at an edge of the window
    const mid = (a + b) / 2;
    let x = mid - min / 2, y = mid + min / 2;
    if (x < w0) { y += w0 - x; x = w0; }
    if (y > w1) { x -= y - w1; y = w1; }
    a = Math.max(w0, Math.min(a, x)); b = Math.min(w1, Math.max(b, y));
  }
  return [Math.max(w0, a), Math.min(w1, b)];
};
export function chartViews(c) {
  const m = (c && c.market) || {};
  const S = m.series || [];
  if (S.length < 2) return [];
  const first = S[0][0], last = S[S.length - 1][0] + 60;
  // the whole view reaches every numbered event (one can sit a few seconds before the window opens)
  const events = chartEvents(c).filter(e => e.inWindow);
  const numbered = events.map(e => e.t);
  const w0 = Math.min(fin(c.window && c.window.from) ? Math.min(c.window.from, first) : first, ...numbered);
  const w1 = Math.max(fin(c.window && c.window.to) ? Math.max(c.window.to, last) : last, ...numbered);
  const all = { key: 'all', label: 'Whole window', x0: w0, x1: w1 };
  // no crash: the whole window is the story (nothing fell far), so there is no zoomed view
  if (c.verdict && c.verdict.crashed === false) return [all];
  const end = crashEnd(c);
  const keys = [];
  if (m.peak && fin(m.peak.t)) keys.push(m.peak.t);
  const bursts = (m.bursts || []).filter(b => b && fin(b.start));
  if (bursts.length) keys.push(Math.max(...bursts.map(b => (fin(b.end) ? b.end : b.start))));
  if (end != null) keys.push(end);
  for (const e of events) if (end == null || e.t <= end + 600) keys.push(Math.min(Math.max(e.t, w0), w1));
  const launchIn = fin(m.launchT) && m.launchT >= w0 && m.launchT <= w1;
  const launch = launchIn ? m.launchT : first;
  const lo = Math.min(launch, ...keys), hi = Math.max(launch, ...keys);
  const pad = Math.max(300, (hi - lo) * 0.06);
  const [a, b] = span(Math.max(w0, lo - pad), Math.min(w1, hi + pad), w0, w1);
  const views = [];
  if (b - a < 0.8 * (w1 - w0)) views.push({ key: 'focus', label: launchIn ? 'Launch to crash' : 'Up to the crash', x0: a, x1: b });
  // a short crash after a long run-up: its own view, so the fall is not a few pixels wide
  if (end != null && m.peak && fin(m.peak.t) && end > m.peak.t) {
    const cpad = Math.max(300, (end - m.peak.t) * 0.15);
    const [ca, cb] = span(Math.max(w0, m.peak.t - cpad), Math.min(w1, end + cpad), w0, w1);
    const outer = views.length ? b - a : w1 - w0;
    if (outer > 6 * (cb - ca)) views.unshift({ key: 'crash', label: 'The crash', x0: ca, x1: cb });
  }
  return [...views, all];
}
export function firstBelow(c, share) {
  const m = (c && c.market) || {};
  if (!m.peak || !fin(m.peak.t) || !fin(m.peak.mcap)) return null;
  const p = (m.series || []).find(r => r[0] > m.peak.t && r[1] < m.peak.mcap * share);
  return p ? p[0] : null;
}

const TIME_STEPS = [60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 21600, 43200, 86400, 172800];
// Time axis labels. A view that crosses a UTC day or is longer than 12 h carries the date on every
// label, so no time is ever shown without its day across midnight.
export function timeTicks(x0, x1, width) {
  const maxTicks = Math.max(2, Math.floor((width || 600) / 84));
  const step = TIME_STEPS.find(s => (x1 - x0) / s <= maxTicks) || 172800;
  const dated = utcDayNum(x0) !== utcDayNum(x1) || x1 - x0 > 12 * 3600;
  const ticks = [];
  for (let t = Math.ceil(x0 / step) * step; t <= x1; t += step) ticks.push({ t, label: utcHM(t), sub: dated ? utcDay(t) : null });
  return { ticks, dated, step, day: dated ? null : utcDay(x0) };
}
export function niceTicks(max, n = 4) {
  if (!fin(max) || max <= 0) return [0];
  const raw = max / n, mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map(k => k * mag).find(s => s >= raw) || raw;
  const out = [];
  for (let v = 0; v <= max * 1.0001; v += step) out.push(+v.toPrecision(12));
  return out;
}

// How a group's wallets are tied, for its wallet tile: who funded how many of them, or on-chain links.
export function groupTieText(g) {
  const s = funderSummary(g);
  if (!s) return null;
  if (s.kind === 'link') return 'tied by on-chain links, not by a shared funder';
  const n = Array.isArray(g.members) ? g.members.length : s.wallets;
  const srcN = 1 + (s.otherSources || 0);
  const by = `by ${srcN === 1 ? 'one wallet' : `${fmtNum(srcN)} wallets`}`;
  const count = s.wallets === n && n > 1 ? (n === 2 ? 'both' : 'all') : fmtNum(s.wallets);
  const rest = s.wallets < n ? '; the rest are tied by on-chain links' : '';
  if (s.relayFunded > 0 && s.relayFunded < s.wallets) return `${count} funded ${by}, ${fmtNum(s.relayFunded)} of them through pass-through relays${rest}`;
  return `${count} funded ${s.relayFunded > 0 ? 'through pass-through relays' : 'directly'} ${by}${rest}`;
}

// Headline tiles (audit 33: never a tile without a value)
export function headlineTiles(c) {
  const tiles = [];
  const m = (c && c.market) || {};
  // only the group the verdict is about gets tiles; under a signal or no-group verdict the tiles tell the crash
  const main = operatorGroup(c);
  if (main) {
    const n = Array.isArray(main.members) ? main.members.length : null;
    if (n != null) tiles.push({ key: 'wallets', label: 'Operator wallets', value: fmtNum(n), sub: groupTieText(main), level: main.level });
    if (fin(main.totalTakeSol)) {
      const upTo = feeUpperBound(c, main);
      const usd = fin(c.solUsdNow) ? `${upTo ? 'up to about' : 'about'} ${fmtUsd(main.totalTakeSol * c.solUsdNow)} at the SOL price when investigated` : null;
      const sub = upTo ? `${usd ? `${usd}; ` : ''}the creator fees in it are an upper bound` : usd || 'trading result plus creator fees';
      tiles.push({ key: 'take', label: 'Group take', value: fmtSol(main.totalTakeSol), ...(upTo ? { prefix: 'up to' } : {}), sub });
    }
  }
  if (fin(m.drawdownPct)) {
    const peak = m.peak && fin(m.peak.mcap) ? `from a ${fmtUsd(m.peak.mcap)} peak` : null;
    tiles.push({ key: 'fall', label: 'Fall from peak', value: fmtPct(m.drawdownPct), sub: peak });
  }
  if (!main && m.peak && fin(m.peak.mcap)) tiles.push({ key: 'peak', label: 'Peak market cap', value: fmtUsd(m.peak.mcap), sub: fin(m.peak.t) ? `on ${utcStamp(m.peak.t)}` : null });
  const v = c && c.volume;
  // the share of the random sample funded by the group, scaled up; a sample with no such wallet adds
  // nothing to the headline (its exhibit still says so). sampleSize is the whole random sample and
  // fundingFound the wallets whose funding was found; files from before fundingFound give that count as
  // sampled when it is below sampleSize, and the oldest have sampled only, as the sample size.
  if (main && v && v.sampled > 0 && fin(v.estimate) && v.linked > 0) {
    const fv = ((c && c.findings) || []).find(f => f && f.id === 'fake_volume');
    const size = fin(v.sampleSize) && v.sampleSize > 0 ? v.sampleSize : v.sampled;
    const foundN = fin(v.fundingFound) ? v.fundingFound : fin(v.sampleSize) && v.sampleSize > 0 && fin(v.sampled) && v.sampled < v.sampleSize ? v.sampled : null;
    const found = foundN != null && foundN < size ? ` (funding found for ${fmtNum(foundN)})` : '';
    tiles.push({ key: 'small', label: 'Small wallets funded by the group', value: `~${fmtNum(v.estimate)}`, sub: `${fmtNum(v.linked)} of ${fmtNum(size)} sampled${found}, 95% range ${fmtNum(v.ciLow)} to ${fmtNum(v.ciHigh)}`, level: fv ? displayLevel(fv, c) : null, estimate: true });
  }
  if (!main) {
    const trades = fin(c && c.window && c.window.trades) ? c.window.trades : m.trades;
    if (fin(trades)) tiles.push({ key: 'trades', label: 'Trades in the window', value: fmtNum(trades), sub: fin(m.traders) ? `by ${fmtNum(m.traders)} wallets in ${windowHours(c.window) ?? 24} h` : null });
    const traced = tracedCount(c);
    if (traced) tiles.push({ key: 'traced', label: 'Wallets traced on chain', value: fmtNum(traced), sub: 'dev, launch buyers, sellers, top earners and a random sample' });
  }
  const b = crashBurst(c);
  if (b && burstSellers(b) != null) {
    tiles.push({ key: 'burst', label: 'Biggest burst of selling', value: `${fmtNum(burstSellers(b))} wallets`, sub: [fin(b.sol) ? `sold ${fmtSol(b.sol)}` : null, `within ${burstSpanText(b)}`, `on ${utcStampS(b.start)}`].filter(Boolean).join(' ') });
  } else {
    const cl = crashCliff(c);
    if (cl) tiles.push({ key: 'cliff', label: 'Steepest one-minute fall after the peak', value: fmtPct(cl.fallPct), sub: `${fmtUsd(cl.fromMcap)} to ${fmtUsd(cl.toMcap)} at ${utcStamp(cl.t)}` });
  }
  return tiles.filter(t => t.value != null && t.value !== '');
}

// Up to n exhibits for the home page's case file: the strongest findings that link a Solana transaction,
// the story findings (the group, the dump, the cliffs, the money sent back) first, shown in exhibit order.
const LV_RANK = { proven: 5, likely: 4, signal: 3, fact: 2, info: 1, context: 0 };
export function heroExhibits(c, n = 3) {
  const story = id => (/^(operator_group|money_returned|dump_|cliff_)/.test(id || '') ? 1 : 0);
  // a fall before the peak is not the crash, so it never stands for the case on the home page
  const prePeak = f => /^(dump_|cliff_)/.test(f.id || '') && f.numbers && f.numbers.afterPeak === false;
  return ((c && c.findings) || [])
    .map((f, i) => ({ f, no: i + 1, lv: f ? displayLevel(f, c) : null, ev: f && Array.isArray(f.evidence) ? f.evidence.find(e => e && isSignature(e.sig)) : null }))
    .filter(x => x.f && x.ev && !prePeak(x.f))
    .sort((a, b) => (LV_RANK[b.lv] ?? 0) - (LV_RANK[a.lv] ?? 0) || story(b.f.id) - story(a.f.id) || a.no - b.no)
    .slice(0, n)
    .sort((a, b) => a.no - b.no);
}

// Where an exhibit without a transaction link comes from, so a computed number never looks ungrounded.
// { text, to } where to names the case page section that holds the underlying transactions.
export function findingSource(f, c) {
  if (!f || (Array.isArray(f.evidence) && f.evidence.some(e => e && (e.sig || e.addr)))) return null;
  const n = f.numbers || {};
  const trades = fin(c && c.window && c.window.trades) ? c.window.trades : null;
  const tradesText = trades != null ? `the ${fmtNum(trades)} CoinGecko trades in the window` : 'the CoinGecko trades in the window';
  const traced = tracedCount(c);
  const table = 'The wallet table lists each of those wallets with its first buy, funding and exit transactions on Solana.';
  if (f.id === 'fake_volume' || fin(n.sampled)) {
    return fin(n.sampled) && n.sampled > 0
      ? { text: `An estimate from a random sample of ${fmtNum(n.sampled)} small wallets, each traced on Solana. The sampled wallets are in the wallet table (role: small-wallet sample).`, to: 'wallets' }
      : { text: `Counted from ${tradesText}; no small wallets were sampled for this case.`, to: null };
  }
  if (f.id === 'hidden_trades' || fin(n.anomalous)) return { text: `Counted from ${tradesText}, read with include_anomalous=true, so no single transaction holds this number.`, to: 'timeline' };
  if (f.id === 'no_group') {
    return traced
      ? { text: `Checked across the ${fmtNum(traced)} traced wallets. ${table}`, to: 'wallets' }
      : { text: 'No wallets were traced for this case, so no funding links could be checked.', to: null };
  }
  const lv = displayLevel(f, c);
  const g = f.group ? ((c && c.groups) || []).find(x => x && x.id === f.group) : (lv === 'proven' || lv === 'likely' ? mainGroup(c) : null);
  if (g && Array.isArray(g.members) && g.members.length) {
    const fees = fin(n.feeSol) && n.feeSol > 0 ? ' The creator fees come from the fee claim transactions in their own exhibit.' : '';
    return { text: `Computed from the trades of the ${fmtNum(g.members.length)} wallets of group ${g.id || ''} among ${tradesText}, so no single transaction holds this number. ${table}${fees}`.replace(/ {2,}/g, ' '), to: 'wallets' };
  }
  return { text: `Computed from ${tradesText}${traced ? ` and the ${fmtNum(traced)} traced wallets` : ''}, so no single transaction holds this number.`, to: traced ? 'wallets' : null };
}

// Who an address is in this case, for small chips next to addresses in prose and ties:
// the dev, a group's funder, a label (bot, exchange...) and the group a traced wallet belongs to.
export function walletRoles(c) {
  const out = new Map();
  const add = (a, text, kind, help) => {
    if (!isAddress(a)) return;
    const list = out.get(a) || [];
    if (list.length < 2 && !list.some(x => x.text === text)) list.push(help ? { text, kind, help } : { text, kind });
    out.set(a, list);
  };
  const groups = (c && Array.isArray(c.groups) ? c.groups : []).filter(g => g && g.id);
  const lvOf = id => { const g = groups.find(x => x.id === id); return g && (g.level === 'proven' || g.level === 'likely') ? g.level : 'weak'; };
  if (c && c.dev && c.dev.addr) add(c.dev.addr, 'dev', 'dev');
  // only a head that funded the group is its funder: the head of a group tied by on-chain links is just
  // its dev or its most linked wallet (headKind 'link'), and gets its group chip below like the others
  const funded = new Map();
  for (const g of groups) if (isFunderHead(g)) { add(g.head, lvOf(g.id) === 'weak' ? `shared funder ${g.id}` : `funder of ${g.id}`, `g-${lvOf(g.id)}`); funded.set(g.head, g.id); }
  for (const [a, l] of Object.entries((c && c.labels) || {})) if (l && l.name) add(a, l.name, `kind-${l.kind || 'service'}`);
  // a funder that is also a member of the group it funded already names the group in its funder chip
  for (const [a, w] of Object.entries((c && c.wallets) || {})) if (w && w.group && funded.get(a) !== w.group) add(a, lvOf(w.group) === 'weak' ? `${w.group} (weak)` : w.group, `g-${lvOf(w.group)}`);
  for (const [a, w] of Object.entries((c && c.wallets) || {})) if (w && Array.isArray(w.roles) && w.roles.includes('relayer')) add(a, ROLE_TEXT.relayer, 'kind-relayer', ROLE_HELP.relayer);
  return out;
}
// The head of a group is its funder when the engine says so (headKind 'funder'), or, in case files that
// do not say, when it is a source of the group's funding or no kind is recorded at all (older files).
export function isFunderHead(g) {
  if (!g || !g.head) return false;
  if (g.headKind) return g.headKind === 'funder';
  if (Array.isArray(g.sources)) return !g.sources.length || g.sources.some(s => s && (s.addr === g.head || s === g.head));
  return true;
}

// Method: what the first run cost (audit 31)
export function firstRunText(usage) {
  const f = usage && usage.firstRun;
  if (!f) return { recorded: false, text: 'The cost of the first run was not recorded for this case version.' };
  const when = utcFull(toSec(f.generatedAt));
  const parts = [`${fmtNum(f.coingeckoCalls || 0)} CoinGecko calls`, `${fmtNum(f.rpcCalls || 0)} Solana RPC calls`];
  if (fin(f.heliusCredits)) parts.push(`${fmtNum(f.heliusCredits)} Helius credits`);
  if (fin(f.seconds)) parts.push(`${fmtNum(Math.round(f.seconds))} seconds`);
  return { recorded: true, text: `${when ? `Investigated ${when}` : 'First run'}: ${parts.join(', ')}${f.rpcMode ? ` (${f.rpcMode} RPC)` : ''}.` };
}
export function investigatedAt(c) {
  return toSec(c && c.usage && c.usage.firstRun && c.usage.firstRun.generatedAt) ?? toSec(c && c.generatedAt);
}
// dataQuality counters arrive as a number or as { count, sol }
export function countOf(v) {
  if (fin(v)) return { count: v, sol: null };
  if (v && typeof v === 'object' && fin(v.count)) return { count: v.count, sol: fin(v.sol) ? v.sol : null };
  return null;
}
export function traceFailureText(dq) {
  const t = dq && dq.traceFailures;
  if (!t) return null;
  const parts = [];
  if (t.funding) parts.push(`${fmtNum(t.funding)} funding trace${t.funding === 1 ? '' : 's'} failed`);
  if (t.sweep) parts.push(`${fmtNum(t.sweep)} exit trace${t.sweep === 1 ? '' : 's'} failed`);
  if (t.skipped) parts.push(`${fmtNum(t.skipped)} wallet${t.skipped === 1 ? ' was' : 's were'} skipped`);
  return parts.length ? parts.join(', ') : null;
}

// Ties between wallets (v2 links)
// in the order the case page lists them: the strongest kinds of tie first
export const LINK_KINDS = ['cosign', 'bundle', 'adjacent', 'delegate', 'token_transfer', 'fee_share', 'sol_transfer', 'common_exit', 'lockstep'];
// dest: the sentence names the address both wallets sent their SOL to (link.dest)
export const LINK_TEXT = {
  cosign: { head: 'Signed the same transaction', join: 'and', tail: 'signed the same transaction', symmetric: true },
  bundle: { head: 'In the same Jito bundle', join: 'and', tail: 'are in the same Jito bundle', symmetric: true },
  adjacent: { head: 'Placed next to each other in the same block', join: 'and', tail: 'were placed next to each other in the same block', symmetric: true },
  delegate: { head: 'Sold tokens on behalf of another wallet', join: 'sold tokens on behalf of', tail: '', symmetric: false },
  token_transfer: { head: 'Sent tokens to another wallet', join: 'sent tokens to', tail: '', symmetric: false },
  fee_share: { head: 'Named another wallet to receive the creator fees', join: 'named', tail: 'to receive the creator fees', symmetric: false },
  sol_transfer: { head: 'Sent SOL to another trader of the token', join: 'sent SOL to', tail: '', symmetric: false },
  common_exit: { head: 'Sent their SOL to the same address after selling', join: 'and', tail: 'sent their SOL to', dest: true, symmetric: true },
  lockstep: { head: 'Traded in the same slots on the same side', join: 'and', tail: 'traded this token in the same slots on the same side', symmetric: true },
};
// a link kind the page has no words for yet still gets a plain heading
export const linkText = kind => LINK_TEXT[kind] || { head: `Tied by ${String(kind || 'a link').replace(/_/g, ' ')}`, join: 'and', tail: 'are tied', symmetric: true };

// Data quality notes for the method section, each only when the case file holds the number it states.
// Plain strings: an address in them is shown in full and linked by the page.
export function dataQualityNotes(c) {
  const dq = (c && c.dataQuality) || {};
  const notes = [];
  const pl = (n, one, many) => `${fmtNum(n)} ${n === 1 ? one : many}`;
  if (fin(dq.anomalousTrades) && dq.anomalousTrades > 0) notes.push(`${pl(dq.anomalousTrades, 'trade', 'trades')} that CoinGecko flags as anomalous ${dq.anomalousTrades === 1 ? 'is' : 'are'} included${fin(dq.anomalousSol) && dq.anomalousSol >= 0.005 ? ` (${fmtSol(dq.anomalousSol)})` : ''}; without include_anomalous=true ${dq.anomalousTrades === 1 ? 'it' : 'they'} would be missing.`);
  else if (dq.anomalousTrades === 0) notes.push('No trade in this window was flagged anomalous by CoinGecko.');
  const tf = traceFailureText(dq);
  if (tf) notes.push(`Trace failures: ${tf}.`);
  else if (dq.traceFailures) notes.push('Every selected wallet was traced without a failure.');
  const arb = countOf(dq.arbRowsExcluded);
  if (arb && arb.count) notes.push(`${pl(arb.count, 'arbitrage row was', 'arbitrage rows were')} left out of the selling totals${arb.sol != null ? ` (${fmtSol(arb.sol)})` : ''}.`);
  const routed = countOf(dq.routedRowsNetted);
  if (routed && routed.count) notes.push(`${pl(routed.count, 'routed trade row was', 'routed trade rows were')} netted per transaction and signer, so a multi-hop swap counts once.`);
  if (c && c.window && c.window.truncated) notes.push('The trade history was longer than the call cap allows; later trades in the window are missing.');
  // trades one wallet sent for another (relayed rows)
  const rt = dq.relayedTrades;
  if (rt && ((fin(rt.rows) && rt.rows > 0) || (fin(rt.escrowRows) && rt.escrowRows > 0))) {
    const parts = [];
    if (rt.rows > 0) parts.push(`${pl(rt.rows, 'trade', 'trades')} that one wallet sent for another ${rt.rows === 1 ? 'was' : 'were'} booked to the wallet whose tokens moved in ${rt.rows === 1 ? 'it' : 'them'}, not to the sender`);
    if (rt.escrowRows > 0) parts.push(`${pl(rt.escrowRows, 'trade', 'trades')} for a program's account (such as an order escrow) stay${rt.escrowRows === 1 ? 's' : ''} booked to the sender`);
    if (rt.relayers > 0) parts.push(`${pl(rt.relayers, 'wallet that sends', 'wallets that send')} trades for others ${rt.relayers === 1 ? 'is' : 'are'} marked in the wallet table and never counted as a crash seller`);
    if (rt.roleChanges > 0) parts.push(`the roles were chosen again on the moved trades (${pl(rt.roleChanges, 'traced wallet changed', 'traced wallets changed')} role)`);
    const reads = fin(rt.reads) && rt.reads > 0 ? ` ${pl(rt.reads, 'transaction was', 'transactions were')} read to find trades sent for others${rt.failed > 0 ? `, ${fmtNum(rt.failed)} of the reads failed` : ''}.` : '';
    notes.push(`${parts.map((p, i) => (i ? p : p[0].toUpperCase() + p.slice(1))).join('; ')}.${reads}`);
  }
  const lc = dq.linkChecks || {};
  const sp = lc.sellPays;
  if (sp && fin(sp.candidates) && sp.candidates > 0) notes.push(`${fmtNum(sp.read)} of ${pl(sp.candidates, 'sell', 'sells')} by a traced wallet in the slot of another traced wallet's first buy ${sp.read === 1 ? 'was' : 'were'} read for SOL handed to that buyer inside the sell${sp.failed > 0 ? `; ${fmtNum(sp.failed)} of the reads failed` : ''}.`);
  const es = lc.exitSenders;
  if (es && fin(es.checked) && es.checked > 0) {
    const a = fin(es.addresses) && es.addresses > 0 ? es.addresses : null;
    // "at 30 of the 79 times", "the one time" or "each of the 3 times" (never "1 of the 1 time")
    const read = fin(es.read) ? es.read : 0;
    const when = read < es.checked ? `at ${fmtNum(read)} of the ${pl(es.checked, 'time', 'times')}` : es.checked === 1 ? 'the one time' : `each of the ${fmtNum(es.checked)} times`;
    notes.push(`Who sent the latest transactions of ${a == null ? 'the very busy exit addresses' : a === 1 ? 'a very busy exit address' : `${fmtNum(a)} very busy exit addresses`} was read ${when} wallets sent SOL there, to tell an operator's own sweep address from an exchange${es.failed > 0 ? `; ${fmtNum(es.failed)} of the reads failed` : ''}.`);
  }
  const sf = lc.sharedFunder;
  if (sf && isAddress(sf.addr)) {
    const act = sf.activity && fin(sf.activity.n) ? `${pl(sf.activity.n, 'transaction', 'transactions')}${fin(sf.activity.spanSec) ? ` in ${fmtDur(sf.activity.spanSec)}` : ''}` : null;
    notes.push(`The address that funded the most sampled small wallets, ${sf.addr}, ${act == null ? 'could not be checked for activity' : sf.busy === true ? `made ${act} around then: a very busy address, as an exchange or a service has` : `made ${act} around then, so it is not a busy service address`}.`);
  }
  const ld = dq.linksDropped || {};
  const DROP = [
    ['sponsor', 'signed through a gas sponsor', 'signed through gas sponsors'],
    ['busy', 'with a very busy wallet', 'with a very busy wallet'],
    ['busyExit', 'to a very busy exit address', 'to very busy exit addresses'],
    ['busyReceiver', 'to a very busy receiver', 'to very busy receivers'],
    ['sniper', 'next to a launch sniper', 'next to launch snipers'],
    ['unknown', 'whose wallet activity could not be checked', 'whose wallet activity could not be checked'],
    ['unchecked', 'next to a wallet that could not be checked for sniping', 'next to wallets that could not be checked for sniping'],
    ['sponsorUnchecked', 'whose fee payer could not be checked', 'whose fee payer could not be checked'],
  ];
  const kinds = DROP.filter(([k]) => fin(ld[k]) && ld[k] > 0);
  if (kinds.length) {
    const why = Array.isArray(c && c.limits) && c.limits.length ? '; the limits below say why' : '';
    const total = kinds.reduce((s, [k]) => s + ld[k], 0);
    // one kind: "3 possible links to very busy exit addresses were left out"; several: the total, then each
    if (kinds.length === 1) {
      const [k, one, many] = kinds[0];
      notes.push(`${pl(total, `possible link ${one} was`, `possible links ${many} were`)} left out by the safety checks${why}.`);
    } else notes.push(`${pl(total, 'possible link was', 'possible links were')} left out by the safety checks (${kinds.map(([k, one, many]) => `${fmtNum(ld[k])} ${ld[k] === 1 ? one : many}`).join(', ')})${why}.`);
  }
  return notes;
}

// Memo
// Splits memo.text into paragraphs and puts each cited sentence in the paragraph that holds it.
export function memoParagraphs(memo) {
  if (!memo) return [];
  const sentences = Array.isArray(memo.sentences) ? memo.sentences.filter(s => s && typeof s.text === 'string') : [];
  if (!sentences.length) return String(memo.text || '').split(/\n\s*\n/).map(p => p.trim()).filter(Boolean).map(p => [{ text: p, cites: [] }]);
  const paras = String(memo.text || '').split(/\n\s*\n/);
  if (paras.length < 2) return [sentences];
  const out = paras.map(() => []);
  let at = 0;
  for (const s of sentences) {
    const i = paras.findIndex((p, k) => k >= at && p.includes(s.text.trim()));
    if (i >= 0) at = i;
    out[at].push(s);
  }
  return out.filter(p => p.length);
}
export function memoFooter(memo) {
  if (!memo) return null;
  const n = Array.isArray(memo.sentences) ? memo.sentences.length : 0;
  if (memo.mode === 'claude' && memo.checked === true) return `Written by Claude (${memo.model || 'model not recorded'}); ${n} sentence${n === 1 ? '' : 's'}, each checked against the findings it cites.`;
  // the template memo is the memo every visitor sees: the agent writes it from fixed sentence rules, so
  // no sentence can claim more than its exhibits, and each one passed the same fact check before it was used
  return `Written by the agent from fixed sentence rules: each sentence restates the exhibits numbered after it, and every value, address and time in it was checked against them.${memo.note ? ` ${memo.note}` : ''}`;
}

// Rich text: addresses and signatures inside prose
// A negative dollar amount reads "-$505", never "$-505", and an amount that rounds to zero is never "-0".
export const tidyText = s => String(s ?? '').replace(/\$-(?=\d)/g, () => '-$').replace(/(^|[^\w.,$])-(0(?:\.0+)?)(?=\s)/g, (m, a, b) => a + b);
// Splits prose into text, addresses and signatures. A word counts only as a whole: any letter or digit
// next to it (a "0" too, which base58 does not use) makes it part of a longer word, so a hex Jito bundle
// id is never cut into a false address. A word of hex digits only is a hash or bundle id, not base58.
// findingNo (a Map of finding id to exhibit number) turns "finding dump_0" into a link to that exhibit.
const HEX_ONLY = /^[0-9a-fA-F]+$/;
export function tokenizeRich(text, findingNo) {
  const s = String(text ?? '');
  const re = new RegExp(`(?<![0-9A-Za-z])([${B58}]{64,90}|[${B58}]{32,44})(?![0-9A-Za-z])`, 'g');
  const out = [];
  const pushText = v => {
    if (!v) return;
    if (!findingNo || typeof findingNo.get !== 'function') { out.push({ type: 'text', value: v }); return; }
    const fr = /\bfinding ([a-z][a-z_]*\d*)\b/g;
    let at = 0, f;
    while ((f = fr.exec(v))) {
      const n = findingNo.get(f[1]);
      if (!n) continue;
      if (f.index > at) out.push({ type: 'text', value: v.slice(at, f.index) });
      out.push({ type: 'finding', id: f[1], n });
      at = f.index + f[0].length;
    }
    if (at < v.length) out.push({ type: 'text', value: v.slice(at) });
  };
  let last = 0, m;
  while ((m = re.exec(s))) {
    if (HEX_ONLY.test(m[1])) continue;
    pushText(s.slice(last, m.index));
    out.push({ type: m[1].length >= 64 ? 'sig' : 'addr', value: m[1] });
    last = m.index + m[1].length;
  }
  pushText(s.slice(last));
  // neighbouring text parts (left by a skipped hex word) are joined again
  return out.reduce((acc, p) => {
    const prev = acc[acc.length - 1];
    if (p.type === 'text' && prev && prev.type === 'text') prev.value += p.value; else acc.push({ ...p });
    return acc;
  }, []);
}

// Jobs
export const STAGE_NAME = {
  start: 'Started', token: 'Reading the token', trades: 'Downloading every trade', ledger: 'Building the trade ledger',
  select: 'Choosing wallets to trace', funding: 'Tracing who funded each wallet', sweep: 'Following the SOL out',
  analyze: 'Weighing the evidence', memo: 'Writing the memo', done: 'Saving the case', complete: 'Case ready', error: 'Stopped',
};
export const stageName = s => STAGE_NAME[s] || (s ? String(s).replace(/_/g, ' ') : 'Working');
const STAGE_WEIGHT = { start: 1, token: 2, trades: 10, ledger: 12, select: 14, funding: 60, sweep: 90, analyze: 94, memo: 97, done: 99, complete: 100 };
export function stageProgress(e) {
  if (!e) return null;
  if (fin(e.total) && e.total > 0 && fin(e.done)) {
    if (e.stage === 'funding') return 14 + 46 * Math.min(1, e.done / e.total);
    if (e.stage === 'sweep') return 60 + 30 * Math.min(1, e.done / e.total);
  }
  return STAGE_WEIGHT[e.stage] ?? null;
}
// seconds since the job started, on the server's clock, never negative (audit 34)
export function jobElapsed(eventT, startedMs) {
  if (!fin(eventT) || !fin(startedMs)) return 0;
  return Math.max(0, Math.round((eventT - startedMs) / 1000));
}
export function jobBase(job, log) {
  if (job && fin(job.started)) return job.started;
  const firstT = (log || job && job.log || []).find(e => e && fin(e.t));
  return firstT ? firstT.t : null;
}

// Agent status
export function sortRunsNewest(runs) {
  return (Array.isArray(runs) ? runs : []).filter(Boolean).slice().sort((a, b) => (toSec(b.t) || 0) - (toSec(a.t) || 0));
}
// next watch scan in seconds: nextRunAt when the server reports it, else the last run plus the interval
export function nextScanSec(watch, nowSec) {
  if (!watch || !watch.enabled) return null;
  const n = toSec(watch.nextRunAt);
  if (n != null) return n;
  const last = sortRunsNewest(watch.lastRuns)[0];
  const lt = last && toSec(last.t);
  if (lt == null || !fin(watch.intervalMin)) return null;
  const next = lt + watch.intervalMin * 60;
  return next > (nowSec ?? next) ? next : null;
}
export function agentChipText({ status, agent, nowSec } = {}) {
  if (status && status.demo) return { text: 'Public demo: saved cases', live: false };
  const q = status && status.queue;
  if (q && q.running) {
    const w = Array.isArray(q.waiting) ? q.waiting.length : 0;
    return { text: `Agent investigating now${w ? `, ${w} waiting` : ''}`, live: true };
  }
  const watch = (agent && agent.watch) || (status && status.watch);
  if (watch && watch.enabled) {
    const next = nextScanSec(watch, nowSec);
    return { text: next ? `Agent watching, next scan ${utcHM(next)} UTC` : 'Agent watching for crashes', live: true };
  }
  if (status || agent) return { text: 'Agent on call: watch mode off', live: false };
  return { text: 'Agent', live: false };
}
// the candidate the agent opened in a run, with its reason (v2 runs), or the first queued token (v1 runs).
// found = crashed pools the scan returned; scored = candidates that really got a score (a pool that is
// not a SOL pair, already investigated or past the call budget has score null and is not counted).
export function runSummary(run) {
  if (!run) return null;
  const cands = (Array.isArray(run.candidates) ? run.candidates : []).filter(Boolean);
  const opened = cands.filter(x => x.decision === 'investigate');
  const control = cands.find(x => x.decision === 'control') || null;
  const queued = Array.isArray(run.queued) ? run.queued : [];
  return {
    t: toSec(run.t), found: fin(run.found) ? run.found : cands.length || null,
    candidates: cands.length, scored: cands.length ? cands.filter(x => fin(x.score)).length : null,
    opened: opened.length ? opened : queued.map(q => (typeof q === 'string' ? { mint: q } : q)).filter(Boolean),
    control, error: run.error || null, formula: run.formula || null,
  };
}
// "8 crashed pools found, 6 scored" (or only the part the run reports)
export function runCountText(sm, noun = 'crashed pools') {
  if (!sm) return null;
  const parts = [];
  if (sm.found != null) parts.push(`${fmtNum(sm.found)} ${noun} found`);
  if (sm.scored != null) parts.push(`${fmtNum(sm.scored)} scored`);
  return parts.length ? parts.join(', ') : null;
}

// Seals
// The memo and first signer of a getTransaction (jsonParsed) result.
export function extractMemoFromTx(tx) {
  if (!tx || !tx.transaction) return null;
  const msg = tx.transaction.message || {};
  const keys = Array.isArray(msg.accountKeys) ? msg.accountKeys : [];
  const k0 = keys.find(k => k && typeof k === 'object' && k.signer) || keys[0];
  const signer = k0 == null ? null : typeof k0 === 'string' ? k0 : k0.pubkey || null;
  let memo = null;
  const ixs = [...(msg.instructions || [])];
  for (const inner of (tx.meta && tx.meta.innerInstructions) || []) ixs.push(...(inner.instructions || []));
  for (const ix of ixs) {
    if (ix && (ix.programId === MEMO_PROGRAM || ix.program === 'spl-memo') && typeof ix.parsed === 'string') { memo = ix.parsed; break; }
  }
  if (memo == null) {
    for (const line of (tx.meta && tx.meta.logMessages) || []) {
      const m = String(line).match(/^Program log: Memo \(len \d+\): "(.*)"$/);
      if (m) { try { memo = JSON.parse(`"${m[1]}"`); } catch { memo = m[1]; } break; }
    }
  }
  return { memo, signer, slot: fin(tx.slot) ? tx.slot : null, blockTime: fin(tx.blockTime) ? tx.blockTime : null, failed: !!(tx.meta && tx.meta.err) };
}

// Public RPCs a web page can read from. api.mainnet-beta.solana.com answers 403 "Access forbidden" to
// every request that carries a web page's Origin (checked 2026-12-06; the CORS preflight passes), so a
// mainnet seal is read through the site's server instead of making a request that always fails. To read
// mainnet in the browser, add a keyless RPC with full history that allows browser origins here and to
// connect-src in the Content Security Policy (src/server.mjs and the Vercel build).
export const BROWSER_RPC = { devnet: 'https://api.devnet.solana.com' };
export const canReadInBrowser = cluster => !!BROWSER_RPC[cluster || 'mainnet-beta'];

// Reads a transaction straight from a public Solana RPC (no site server in between).
export async function readTxDirect(sig, cluster = 'mainnet-beta', { fetchImpl = globalThis.fetch, timeoutMs = 12000 } = {}) {
  if (!isSignature(sig)) throw new Error('That is not a transaction signature');
  const url = RPC_URL[cluster] || RPC_URL['mainnet-beta'];
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    const r = await fetchImpl(url, {
      method: 'POST', headers: { 'content-type': 'application/json' }, signal: ctrl ? ctrl.signal : undefined,
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getTransaction', params: [sig, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0, commitment: 'confirmed' }] }),
    });
    // api.mainnet-beta.solana.com answers 403 "Access forbidden" to every request that carries a web page's
    // Origin (checked 2026-12-06; the CORS preflight passes), so on mainnet this read fails in browsers
    if (r.status === 403) throw new Error('the public Solana RPC refuses requests from web pages (403)');
    if (!r.ok) throw new Error(`the Solana RPC answered ${r.status}`);
    const j = await r.json();
    if (j.error) throw new Error(j.error.message || 'Solana RPC error');
    if (!j.result) throw new Error('the transaction was not found on this cluster');
    return extractMemoFromTx(j.result);
  } finally { if (timer) clearTimeout(timer); }
}

export const sealTxUrl = (sig, cluster) => `https://solscan.io/tx/${sig}${cluster === 'devnet' ? '?cluster=devnet' : ''}`;

// Compares what the chain says with the case on the page. parsed = parseSealMemo(read.memo).
export function compareSeal({ seal, seals = [], read, parsed, pageHash, caseMint, agentWallet }) {
  const checks = [];
  if (!parsed) {
    checks.push({ id: 'memo', ok: false, label: 'The memo is a Rug Detective seal', detail: read && read.memo ? `memo found: ${read.memo}` : 'no memo found in the transaction' });
    return { ok: false, kind: 'memo', checks, summary: 'This transaction does not carry a Rug Detective seal, so it cannot vouch for this case.' };
  }
  checks.push({ id: 'memo', ok: true, label: 'The memo is a Rug Detective seal', detail: `version ${parsed.version}, level ${parsed.level}` });
  const mintOk = parsed.mint === caseMint;
  checks.push({ id: 'mint', ok: mintOk, label: 'The seal names this token', detail: mintOk ? parsed.mint : `the seal names ${parsed.mint}` });
  const hashOk = parsed.sha256 === pageHash;
  checks.push({ id: 'hash', ok: hashOk, label: 'The hash in the seal equals the hash of this page', detail: hashOk ? pageHash : `seal ${parsed.sha256}, this page ${pageHash}` });
  const signerOk = !!agentWallet && !!read && read.signer === agentWallet;
  checks.push({ id: 'signer', ok: signerOk, label: "The seal was signed by the agent's wallet", detail: agentWallet ? (signerOk ? agentWallet : `signed by ${read && read.signer ? read.signer : 'unknown'}, agent wallet ${agentWallet}`) : 'the agent wallet is not known to this page' });
  const listOk = !seal || !seal.sha256 || seal.sha256 === parsed.sha256;
  if (!listOk) checks.push({ id: 'list', ok: false, label: "The site's seal list agrees with the chain", detail: `list ${seal.sha256}, chain ${parsed.sha256}` });
  const failedTx = !!(read && read.failed);
  if (failedTx) checks.push({ id: 'landed', ok: false, label: 'The seal transaction succeeded', detail: 'the transaction failed on chain' });
  const ok = mintOk && hashOk && signerOk && listOk && !failedTx;
  const slot = (read && read.slot) ?? (seal && seal.slot);
  const time = (read && read.blockTime) ?? (seal && seal.blockTime);
  if (ok) return { ok, kind: 'match', checks, summary: `This page matches the seal written at slot ${fmtNum(slot)} on ${utcFull(time) || 'an unknown date'}.` };
  if (!mintOk) return { ok, kind: 'mint', checks, summary: `This seal is for another token (${parsed.mint}), not for this case.` };
  // the site's list and the chain disagree: the list is at fault, whatever the page hashes to
  if (!listOk) return { ok, kind: 'list', checks, summary: `The site's seal list says this seal covers ${seal.sha256}, but the chain says ${parsed.sha256}, so the list cannot be trusted.` };
  if (!hashOk) {
    const match = seals.find(s => s && s.sha256 === pageHash && (!seal || s.sig !== seal.sig));
    if (match) {
      const later = !seal || (match.slot || 0) >= (seal.slot || 0);
      return { ok, kind: later ? 'newer' : 'older', checks, other: match,
        summary: later ? `The case was investigated again after this seal; the latest seal is at slot ${fmtNum(match.slot)}, and this page matches that one.` : `This page matches an older seal (slot ${fmtNum(match.slot)}), not this one.` };
    }
    return { ok, kind: 'differs', checks, summary: 'The case on this page differs from what this seal covers: it was changed after the seal was written, or a newer investigation has not been sealed yet.' };
  }
  if (!signerOk) return { ok, kind: 'signer', checks, summary: "The hash matches, but the transaction was not signed by the agent's wallet, so it does not vouch for this case." };
  return { ok, kind: 'other', checks, summary: 'The seal does not match this page; see the checks below.' };
}
