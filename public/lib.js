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

// Base58 (the alphabet Solana uses) to bytes; null for a string with any other character.
const B58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function base58Bytes(s) {
  if (typeof s !== 'string' || !s) return null;
  let n = 0n;
  for (const ch of s) {
    const i = B58_ALPHABET.indexOf(ch);
    if (i < 0) return null;
    n = n * 58n + BigInt(i);
  }
  const out = [];
  while (n > 0n) { out.push(Number(n & 255n)); n >>= 8n; }
  for (const ch of s) { if (ch !== '1') break; out.push(0); }
  return Uint8Array.from(out.reverse());
}
// Whether an address is a point on the ed25519 curve, as Solana's PublicKey.isOnCurve tests it. A wallet
// address is on the curve (a private key signs for it); a program derived address is off it, so no
// wallet key controls it. Null when the text is not a 32 byte address.
const ED_P = 2n ** 255n - 19n;
const edMod = a => ((a % ED_P) + ED_P) % ED_P;
const edPow = (b, e) => { let r = 1n; let x = edMod(b); let k = e; while (k > 0n) { if (k & 1n) r = (r * x) % ED_P; x = (x * x) % ED_P; k >>= 1n; } return r; };
const ED_D = edMod(-121665n * edPow(121666n, ED_P - 2n));
export function isOnCurve(addr) {
  const b = base58Bytes(addr);
  if (!b || b.length !== 32) return null;
  let y = 0n;
  for (let i = 31; i >= 0; i -= 1) y = (y << 8n) | BigInt(i === 31 ? b[i] & 0x7f : b[i]);
  y = edMod(y);
  const y2 = (y * y) % ED_P;
  // x squared = (y squared - 1) / (d y squared + 1); the point exists when that is a square mod p
  const x2 = edMod((y2 - 1n) * edPow(ED_D * y2 + 1n, ED_P - 2n));
  return x2 === 0n || edPow(x2, (ED_P - 1n) / 2n) === 1n;
}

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
// a tie is about the crash only: what the group made by selling out before the peak is shown beside it
// (prePeakNote), so a tie never reads as a group that held
const TIE_EXIT = 'When the group sold out before the peak for a net 10 SOL or more, what it made is shown with the verdict.';
// what each stamp commits to, as its tooltip and as the line under the verdict. A group sets the level
// when it includes the dev, had 3 or more crash sellers or held 10% or more of the supply at launch
// (analyze.mjs groupMatters); a signal or no-group case has no such group, whatever its ties.
export const STAMP_HELP = {
  proven: 'Proven: transactions tie these wallets to each other, and the group includes the dev, had 3 or more wallets that sold in the crash, or held 10% or more of the supply at launch.',
  likely: 'Likely: funding patterns or weaker on-chain ties link these wallets, and the group includes the dev, had 3 or more wallets that sold in the crash, or held 10% or more of the supply at launch.',
  signal: 'Signal: a lasting burst of selling after the peak with no tied group behind it (none includes the dev, had 3 or more crash sellers or held 10% or more of the supply at launch).',
  none: 'No group: among the wallets traced, no tied group includes the dev, had 3 or more crash sellers or held 10% or more of the supply at launch.',
  inconclusive: 'Inconclusive: too many wallet traces failed to reach a verdict.',
  notcrash: 'Not a crash: the market cap did not fall 80% or more from its peak in this window.',
  // the tie variant in short, for the home page legend
  tie: `PROVEN TIE, LIKELY TIE: the wallets are tied, but ${TIE_RULE}, so the stamp says who controls them, not who caused the fall. ${TIE_EXIT}`,
};
// what a tie stamp commits to, in place of its level's line: how the wallets are tied, and why the stamp
// does not name them as the cause of the crash
const TIE_LEAD = {
  proven: 'Proven tie: transactions tie these wallets to each other',
  likely: 'Likely tie: funding patterns or weaker on-chain ties link these wallets',
};
export const TIE_HELP = {
  proven: `${TIE_LEAD.proven}, but ${TIE_RULE}, so the stamp says who controls them, not who caused the fall. ${TIE_EXIT}`,
  likely: `${TIE_LEAD.likely}, but ${TIE_RULE}, so the stamp says who controls them, not who caused the fall. ${TIE_EXIT}`,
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
// The order of the home grid and of the server's case list: proven, then likely, cases whose group is
// named as the cause of the crash; then the ties (PROVEN TIE, LIKELY TIE), so a tie never leads the grid
// over a case whose group sold in the crash; then signal, no group, not a crash and inconclusive.
const BUCKET = { proven: [0, 2], likely: [1, 3], signal: [4, 4], none: [5, 5], notcrash: [6, 6], inconclusive: [7, 7] };
export function caseBucket(item) {
  const b = BUCKET[verdictKey(item && item.verdict)] || [8, 8];
  return stampVariant(item) === 'tie' ? b[1] : b[0];
}
// when a case was first investigated (seconds): a list item's investigatedAt (the server sends it), the
// case file's first run, else when the file was written
const whenOf = x => toSec(x && x.investigatedAt) ?? investigatedAt(x) ?? -Infinity;
const newer = (a, b) => whenOf(b) - whenOf(a) || String((b && b.generatedAt) || '').localeCompare(String((a && a.generatedAt) || ''));
// what the verdict's group made: the larger of its net before the peak (when it sold out for 10 SOL or
// more) and its take, from a list item's facts or a case file; null when neither is known
export function caseMoney(x) {
  if (!x) return null;
  const f = x.facts || null;
  const pre = f ? (f.prePeak && fin(f.prePeak.netSol) ? f.prePeak.netSol : null) : (prePeakExit(x) || {}).netSol ?? null;
  const g = f ? null : operatorGroup(x);
  const take = f ? (fin(f.take) ? f.take : null) : g && fin(g.totalTakeSol) ? g.totalTakeSol : null;
  const vals = [pre, take].filter(fin);
  return vals.length ? Math.max(...vals) : null;
}
const richer = (a, b) => (caseMoney(b) ?? -Infinity) - (caseMoney(a) ?? -Infinity);
// in grid order; inside each group of stamps, the verdict group that made the most first (a pre-peak exit
// or a take), then the newest; a new array, the list is not changed
export function sortCases(list) {
  return (Array.isArray(list) ? list.filter(Boolean) : []).slice().sort((a, b) => caseBucket(a) - caseBucket(b) || richer(a, b) || newer(a, b));
}
// The featured case: a case that crashed, never a tie while a case without the tie stamp is there, in
// grid order, with the most crash sellers ("all of them" counted from the group's size), then the newest.
export function pickFeatured(list) {
  const items = Array.isArray(list) ? list.filter(Boolean) : [];
  const crashed = items.filter(c => !c.verdict || c.verdict.crashed !== false);
  let pool = crashed.length ? crashed : items;
  const plain = pool.filter(c => stampVariant(c) !== 'tie');
  if (plain.length) pool = plain;
  return pool.slice().sort((a, b) => caseBucket(a) - caseBucket(b) || crashSellersOf(b) - crashSellersOf(a) || newer(a, b))[0] || null;
}
// how many group wallets sold in the crash, as the verdict label states it ("... and 66 of them sold in
// the crash", "all of them" counted from the group's size); 0 when the label does not say
export function crashSellersOf(c) {
  const k = labelGroupCrashSellers(c && c.verdict && c.verdict.label);
  return fin(k) ? k : 0;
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
// the clause that says how many of the headline's group sold in the crash; in a case that crashed with no
// fall after the peak that the crash rules count, the engine says so in its place (it counts 0)
const NO_CRASH_EVENT = /\bno fall after the peak met the crash rules\b/;
const SOLD_CLAUSE = /^(?:(?:none|one|both|all|\d[\d,]*) of them sold in the crash\b|no fall after the peak met the crash rules\b)/;
// whether a headline says how many of its group sold in the crash (either way)
const soldInHead = head => / sold in the crash\b/.test(head) || NO_CRASH_EVENT.test(head);
// the clause after the sold clause when the group had sold out before the peak (prePeak.netSol of 10 SOL
// or more): "the group's 3 wallets had all sold out before the peak, for a net 72.89 SOL on their trades"
// or "4 of the group's 15 wallets had sold out ...". A detail line, never part of the headline.
export const PRE_PEAK_CLAUSE = /^(?:the group's \d[\d,]* wallets had all sold out before the peak\b|\d[\d,]* of the group's \d[\d,]* wallets had sold out before the peak\b)/i;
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
// The detail lines of the case header: the label's clauses after the headline, but not clause a) when
// the case file holds the numbers behind it, because the header then shows them in full (prePeakNote),
// so the pre-peak exit is said once there
// A count clause ("another group of tied wallets had 4 crash sellers") gets its groups named (countClauseText).
export function headerDetails(c) {
  const list = verdictDetails((c && c.verdict && c.verdict.label) || '');
  const kept = prePeakNote(c) ? list.filter(d => d.lead || !PRE_PEAK_CLAUSE.test(d.text)) : list;
  const others = otherCrashGroups(c);
  return kept.map(d => (!d.lead && countClauseGroups(d.text, others) ? { lead: null, text: countClauseText(d.text, others) } : d));
}
// The short lines under a card's headline (the case page shows the whole label):
// the clause that other groups of tied wallets sold in the crash, so a tie never reads as if no group
// sold; and under a signal or no-group verdict, what the label says of the groups found. A tie whose
// headline does not say how many of its wallets sold gets the rule its stamp stands for.
const CARD_CLAUSE = /^(?:the group's \d[\d,]* wallets had all sold out before the peak\b|\d[\d,]* of the group's \d[\d,]* wallets had sold out before the peak\b|another group of tied wallets had |\d[\d,]* other groups of tied wallets had |(?:neither|none) of the \d[\d,]* groups of tied wallets is tied to the dev|group \S+ \(\d[\d,]* tied wallets\) is not tied to the dev|no coordinated group found\b)/i;
// Then what the label does not say: that the verdict's group sold out before the peak (from the case
// file's prePeak, or a list item's facts, which the server derives from it; never twice when the label
// holds the clause), and one line on the other tied group that stands out most (sideGroupRows).
// The count clause names no group ("another group of tied wallets had 4 crash sellers"): a card adds the
// ids and their share of all crash selling, and leaves the clause out when its one group is the group the
// side line names. Then the group that made the most, when that is not the side line's group (topEarner).
export function cardNotes(item) {
  const v = (item && item.verdict) || {};
  const label = String(v.label || '');
  const clauses = labelClauses(label);
  const p = verdictParts(label);
  const rest = clauses.slice(clauses.length - p.rest.length);
  const full = item && Array.isArray(item.groups);
  const facts = (item && item.facts) || {};
  // a side group the clause names carries its own result (A2)
  const nets = full ? sideGroupNets(item) : facts.nets;
  const side = full ? sideGroupRows(item)[0] : facts.side;
  const others = full ? otherCrashGroups(item) : Array.isArray(facts.otherCrash) ? facts.otherCrash : null;
  const out = [];
  for (const s of rest.filter(x => CARD_CLAUSE.test(x))) {
    const n = countClauseGroups(s, others);
    if (n && n.length === 1 && side && side.id && n[0].id === side.id) continue;
    out.push(n ? countClauseShort(s, n) : withGroupNets(detailLine(s), nets));
  }
  const tieRule = stampVariant(item) === 'tie' && v.crashed !== false && !soldInHead(p.head);
  if (tieRule) out.unshift('Fewer than 3 of them sold in the crash.');
  if (!rest.some(s => PRE_PEAK_CLAUSE.test(s))) {
    const e = full ? prePeakExit(item) : prePeakExitOf(facts.prePeak);
    const clause = prePeakClause(e);
    if (clause) out.splice(tieRule ? 1 : 0, 0, detailLine(clause));
  }
  const line = sideGroupLine(side);
  if (line) out.push(line);
  const top = full ? topEarner(item) : facts.earner;
  if (top && (!side || top.id !== side.id)) { const t = sideGroupLine(top); if (t) out.push(t); }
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
// a one-minute fall counts in the crash at 30% or more (the engine's CRASH_SELLER_RULE)
const CLIFF_MIN_PCT = 30;
const DEV_GROUP = /\bthe dev and (\d[\d,]*) other wallets?\b/i;
export function labelGroupCrashSellers(label) {
  const head = verdictParts(label).head;
  if (NO_CRASH_EVENT.test(head)) return 0;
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
  if (v.crashed === false) return TIE_HELP_NO_CRASH[s.key];
  const label = String(v.label || '');
  const lead = TIE_LEAD[s.key];
  // no fall after the peak met the crash rules, so no wallet could count as a crash seller; when the
  // headline already says so (clause b), the line gives the steepest fall instead of saying it again
  if (noCrashEvent(c)) {
    const st = steepestAfterPeakPct(c);
    if (NO_CRASH_EVENT.test(verdictParts(label).head)) {
      const under = st != null && st < CLIFF_MIN_PCT ? `, under the ${CLIFF_MIN_PCT}% the crash rules need` : '';
      return `${lead}${st != null ? `; the steepest one-minute fall after the peak was ${fmtPct(st)}${under}` : ''}, so the stamp says who controls them, not who caused the fall.`;
    }
    return `${lead}, but no fall after the peak met the crash rules${st != null ? ` (the steepest one-minute fall after it was ${fmtPct(st)})` : ''}, so none of them counts as a crash seller and the stamp says who controls them, not who caused the fall.`;
  }
  const g = operatorGroup(c);
  // the whole group had sold out before the peak (prePeak): that is why none of it sold in the crash
  const e = prePeakExit(c, g);
  if (e && e.soldOut >= e.members && g && g.crashSellers === 0) {
    return `${lead}; ${e.members === 2 ? 'both' : `all ${fmtNum(e.members)}`} had sold out before the peak, so none of them sold in the crash, and the stamp says who controls them, not who caused the fall.`;
  }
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
  const label = String((c.verdict && c.verdict.label) || '');
  if (/sold in the crash/.test(label) || NO_CRASH_EVENT.test(label) || g.crashSellers >= 3) return null;
  const n = g.members.length, k = g.crashSellers;
  const of = `of the ${fmtNum(n)} wallets of group ${g.id}`;
  if (k === 0) return `None ${of} sold in the crash: this verdict says who controls these wallets, not who caused the fall.`;
  return `Only ${k === 1 ? 'one' : fmtNum(k)} ${of} sold in the crash: this verdict says who controls these wallets more than who caused the fall.`;
}
// Why a red stamp whose group with the dev had only 1 or 2 crash sellers is not a tie: those sellers made
// 10% or more of the selling in one fall (the rule stampVariant applies). Null for every other case.
export function shareNote(c) {
  const s = stampInfo(c);
  if (s.variant || (s.key !== 'proven' && s.key !== 'likely')) return null;
  if (/^coordinated rug\b/i.test(String((c.verdict && c.verdict.label) || ''))) return null;
  const g = operatorGroup(c);
  if (!g || !g.devIn || !fin(g.crashSellers) || g.crashSellers < 1 || g.crashSellers >= TIE_CRASH_SELLERS) return null;
  const mf = g.crashMaxFall && fin(g.crashMaxFall.pct) ? g.crashMaxFall : null;
  const pct = mf ? mf.pct : g.crashSharePct;
  if (!fin(pct) || pct < TIE_SHARE_PCT) return null;
  const where = mf && fin(mf.t) ? `the ${fallName(mf)} at ${utcStamp(mf.t)}` : 'one fall of the crash';
  const who = g.crashSellers === 1 ? 'The one wallet of the group that sold in the crash' : `The ${fmtNum(g.crashSellers)} wallets of the group that sold in the crash`;
  return `${who} made ${fmtPct(pct)} of the selling in ${where}; with the dev in the group, 10% or more of the selling in one fall is enough, so the stamp is not a tie.`;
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

// What the case file adds beyond the verdict (groups[].prePeak, crashShareAllPct and crashMaxFall,
// devTake, feeRecipient, market.earlierCrash, dataQuality.untracedBursts, oversold). Each helper reads
// only its own field and returns null or nothing when the field is missing, so an older case file shows
// no note and nothing breaks. None of them changes a level or a stamp, and none calls a group an
// insider: they state what the transactions show.
const nOf = x => (Array.isArray(x) ? x.length : fin(x) ? x : null);
// a SOL amount with exactly 2 decimals and thousands separators, as the engine writes it in a label
const sol2 = x => unsignedZero(x.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const listWords = xs => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
// a span of time with its seconds: "4 min 19 s", "16 h 15 min", "3 days 2 h"
export function fmtGap(sec) {
  if (!fin(sec)) return null;
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `${s} s`;
  if (s < 3600) { const m = Math.floor(s / 60), r = s % 60; return r ? `${m} min ${r} s` : `${m} min`; }
  if (s < 172800) { let h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60); if (m === 60) { h++; m = 0; } return m ? `${h} h ${m} min` : `${h} h`; }
  let d = Math.floor(s / 86400), h = Math.round((s % 86400) / 3600); if (h === 24) { d++; h = 0; }
  return h ? `${d} days ${h} h` : `${d} days`;
}

// A1. The verdict's group sold out before the peak: prePeak counts the group's traced members, the ones
// that sold before the peak and the ones that had sold out by then (soldOut, by their own buys and
// sells), with what the sold-out ones spent and received. Shown when they netted 10 SOL or more, the
// engine's bar for clause a) of the label, under every stamp (a tie, and a red stamp too).
export const PRE_PEAK_MIN_SOL = 10;
function prePeakExitOf(p, g, peakT) {
  if (!p || typeof p !== 'object' || !fin(p.netSol) || p.netSol < PRE_PEAK_MIN_SOL) return null;
  const soldOut = nOf(p.soldOut);
  if (!(soldOut >= 1)) return null;
  const size = g && Array.isArray(g.members) ? g.members.length : null;
  let members = nOf(p.members);
  if (!(members >= soldOut)) members = size != null && size >= soldOut ? size : soldOut;
  const lastSellT = fin(p.lastSellT) ? p.lastSellT : null;
  const before = lastSellT != null && fin(peakT) && peakT > lastSellT ? peakT - lastSellT : fin(p.beforePeakSec) ? p.beforePeakSec : null;
  return {
    id: (g && g.id) || (typeof p.id === 'string' ? p.id : null), level: (g && g.level) || (typeof p.level === 'string' ? p.level : null),
    members, soldOut, solIn: fin(p.solIn) ? p.solIn : null, solOut: fin(p.solOut) ? p.solOut : null, netSol: p.netSol,
    tokPct: fin(p.tokPct) ? p.tokPct : null, lastSellT, lastSellSig: isSignature(p.lastSellSig) ? p.lastSellSig : null, beforePeakSec: before,
  };
}
export function prePeakExit(c, g = operatorGroup(c)) {
  if (!g) return null;
  return prePeakExitOf(g.prePeak, g, c && c.market && c.market.peak && c.market.peak.t);
}
// in the words of the label's clause a), for a card
export function prePeakClause(e) {
  if (!e || !fin(e.netSol) || !fin(e.members) || !fin(e.soldOut)) return null;
  const net = `for a net ${sol2(e.netSol)} SOL on their trades`;
  return e.soldOut >= e.members
    ? `the group's ${fmtNum(e.members)} wallets had all sold out before the peak, ${net}`
    : `${fmtNum(e.soldOut)} of the group's ${fmtNum(e.members)} wallets had sold out before the peak, ${net}`;
}
// the full numbers, once, right under the case headline (and for agents reading the case through MCP):
// the net first, then what was received and spent, the supply sold and the last sell. When only some
// wallets sold out and the rest of the group lost money, the whole group's net follows, so the part
// never reads as bigger than the whole.
export function prePeakNote(c) {
  const g = operatorGroup(c);
  const e = prePeakExit(c, g);
  if (!e) return null;
  const all = e.soldOut >= e.members;
  const of = e.id ? ` of group ${e.id}` : '';
  const money = e.solIn != null && e.solOut != null ? ` (${fmtSol(e.solOut)} received, ${fmtSol(e.solIn)} spent)` : '';
  const net = `for a net +${sol2(e.netSol)} SOL on their own trades of this token${money}`;
  // tokens bought back and sold again can add up to more than the supply: said as an amount equal to it
  const share = e.tokPct == null ? null : e.tokPct > 100 ? `tokens equal to ${fmtPct(e.tokPct)} of the supply, counting tokens bought back and sold again` : `${fmtPct(e.tokPct)} of the supply`;
  const sig = e.lastSellSig ? ` (${e.lastSellSig})` : '';
  const gap = e.beforePeakSec != null ? fmtGap(e.beforePeakSec) : null;
  let text;
  if (all) {
    const last = e.lastSellT == null ? '' : `; the last sell was on ${utcStampS(e.lastSellT)}${sig}`;
    text = `The ${fmtNum(e.members)} wallets${of} had all sold out ${gap ? `${gap} ` : ''}before the peak, ${net}${share ? `, and sold ${share}` : ''}${last}.`;
  } else {
    const last = e.lastSellT == null ? '' : `; the last of them sold on ${utcStampS(e.lastSellT)}${gap ? `, ${gap} before the peak` : ''}${sig}`;
    text = `${fmtNum(e.soldOut)} of the ${fmtNum(e.members)} wallets${of} had sold out before the peak, ${net}${last}.${share ? ` Before the peak, the group's wallets together sold ${share}.` : ''}`;
    const groupNet = g && g.trading && fin(g.trading.netSol) ? g.trading.netSol : null;
    const size = g && Array.isArray(g.members) ? g.members.length : e.members;
    const rest = size - e.soldOut;
    // only when the rest of the group lost a real part of it (a SOL or more, and a tenth of the exit)
    if (groupNet != null && rest > 0 && e.netSol - groupNet >= Math.max(1, e.netSol / 10)) {
      text += ` The group's other ${fmtNum(rest)} wallet${rest === 1 ? '' : 's'} lost ${fmtSol(e.netSol - groupNet)} on ${rest === 1 ? 'its' : 'their'} trades, so the whole group netted ${fmtSolSigned(groupNet)}.`;
    }
  }
  return text;
}

// B6, U4. A case that crashed with no fall after the peak that the crash rules count (no lasting burst
// of selling and no steep minute at or after the peak): no wallet can count as a crash seller.
export function noCrashEvent(c) {
  const v = (c && c.verdict) || {};
  const m = (c && c.market) || {};
  if (v.crashed === false) return false;
  if (NO_CRASH_EVENT.test(String(v.label || ''))) return true;
  if (!(v.crashed === true || (fin(m.drawdownPct) && m.drawdownPct >= 80))) return false;
  if (m.fallAfterPeak && typeof m.fallAfterPeak === 'object') return true;
  return fin(m.crashSol) && m.crashSol === 0;
}
export function steepestAfterPeakPct(c) {
  const m = (c && c.market) || {};
  const st = m.fallAfterPeak && m.fallAfterPeak.steepest;
  if (st && fin(st.fallPct)) return st.fallPct;
  const f = ((c && c.findings) || []).find(x => x && x.id === 'fall_after_peak');
  if (f && f.numbers && fin(f.numbers.steepestFallPct)) return f.numbers.steepestFallPct;
  const peakT = m.peak && fin(m.peak.t) ? m.peak.t : null;
  const s = steepestMinuteFall(peakT == null ? m.series : (m.series || []).filter(r => r[0] >= peakT));
  return s ? s.fallPct : null;
}
// the line for a case that is no tie (a tie says it in its own line, tieNote)
export function noCrashEventNote(c) {
  if (!noCrashEvent(c) || stampVariant(c) === 'tie') return null;
  const st = steepestAfterPeakPct(c);
  return `No fall after the peak met the crash rules${st != null ? ` (the steepest one-minute fall after it was ${fmtPct(st)})` : ''}, so no wallet counts as a crash seller.`;
}

// A2, A3. The proven and likely groups the verdict is not about that matter: 10% or more of all crash
// selling (crashShareAllPct), 25% or more of one fall that itself holds 10% or more of the crash selling
// (crashMaxFall against market.crashSol), a net of 20 SOL or more on its own trades (in the window or
// before the peak) that is more than the verdict group's take (0 without one), or 10% or more of the
// supply held at launch. Rows are plain data (the server sends the first one with a case list item).
// A group tied only by Jito bundles the engine downgraded (a tipper was a very busy address, a launch sniper
// or could not be checked, or one wallet bought and another sold in the bundle): such a bundle shows only
// that the trades were sent at the same moment. Read from the links of the group (the link flag sameMoment
// or busyTipper, or the engine's own note), never from its funders.
const BUSY_TIPPER_NOTE = /\bwas a very busy address at that moment\b|\bthe bundle shows only that these transactions were sent at the same moment\b/;
const busyTipperLink = l => !!l && l.kind === 'bundle' && l.level !== 'proven' && (l.sameMoment === true || l.busyTipper === true || BUSY_TIPPER_NOTE.test(String(l.note || '')));
export function sameMomentOnly(c, g) {
  if (!g || !Array.isArray(g.members) || isFunderHead(g) || (Array.isArray(g.sources) && g.sources.length)) return false;
  const mem = new Set(g.members);
  const links = ((c && c.links) || []).filter(l => l && (l.group ? l.group === g.id : mem.has(l.a) && mem.has(l.b)));
  return links.length > 0 && links.every(busyTipperLink);
}
const maxFallOf = g => {
  const mf = g && g.crashMaxFall && fin(g.crashMaxFall.pct) && g.crashMaxFall.pct > 0 ? g.crashMaxFall : null;
  return mf ? { pct: mf.pct, sol: fin(mf.sol) ? mf.sol : null, groupSol: fin(mf.groupSol) ? mf.groupSol : null, t: fin(mf.t) ? mf.t : null, kind: mf.kind === 'cliff' || mf.kind === 'burst' ? mf.kind : null } : null;
};
export function sideGroupRows(c) {
  const op = operatorGroup(c);
  const opTake = op && fin(op.totalTakeSol) ? op.totalTakeSol : 0;
  const m = (c && c.market) || {};
  const crashAll = fin(m.crashSol) && m.crashSol > 0 ? m.crashSol : null;
  const rows = [];
  for (const g of sideGroups(c)) {
    const tr = g.trading || {};
    const net = fin(tr.netSol) ? tr.netSol : null;
    const pre = g.prePeak && fin(g.prePeak.netSol) ? g.prePeak.netSol : null;
    const all = fin(g.crashShareAllPct) ? g.crashShareAllPct : null;
    const mf = maxFallOf(g);
    const fallOfCrash = mf && fin(mf.sol) && crashAll ? (100 * mf.sol) / crashAll : null;
    const launch = fin(tr.peakEarlyPct) ? tr.peakEarlyPct : null;
    const prePeakMore = pre != null && (net == null || pre > net);
    const made = prePeakMore ? pre : net;
    const why = [];
    if (all != null && all >= 10) why.push('crash');
    if (mf && mf.pct >= 25 && fallOfCrash != null && fallOfCrash >= 10) why.push('fall');
    if (made != null && made >= 20 && made > opTake) why.push('take');
    if (launch != null && launch >= 10) why.push('launch');
    if (!why.length) continue;
    rows.push({
      id: g.id || null, level: g.level, size: g.members.length, devIn: !!g.devIn,
      crashShareAllPct: all, crashSellers: fin(g.crashSellers) ? g.crashSellers : null,
      maxFall: mf, peakEarlyPct: launch, netSol: net, made, madeBeforePeak: prePeakMore, why, opTake: op ? opTake : null,
      sameMoment: sameMomentOnly(c, g),
    });
  }
  // crash selling first (by share of all crash selling), then what a group made, then launch holdings
  const tier = r => (r.why.includes('crash') || r.why.includes('fall') ? 0 : r.why.includes('take') ? 1 : 2);
  const KEY = ['crashShareAllPct', 'made', 'peakEarlyPct'];
  const by = (k, a, b) => (fin(b[k]) ? b[k] : -1e12) - (fin(a[k]) ? a[k] : -1e12);
  return rows.sort((a, b) => tier(a) - tier(b) || by(KEY[tier(a)], a, b) || by('crashShareAllPct', a, b) || by('made', a, b) || by('peakEarlyPct', a, b) || String(a.id).localeCompare(String(b.id)));
}
export const sideTieText = r => (r && r.devIn ? 'includes the dev' : 'not tied to the dev on chain');
const fallName = f => `${fin(f.sol) ? `${fmtSol(f.sol)} ` : ''}${f.kind === 'cliff' ? 'one-minute fall' : f.kind === 'burst' ? 'burst' : 'fall'}`;
// the group's largest share of one counted fall, in words: "52% of one 30.03 SOL burst"
export const maxFallText = f => (f && fin(f.pct) ? `${fmtPct(f.pct)} of one ${fallName(f)}` : null);
// what a same-moment group's tie shows, said once where the group is named
export const SAME_MOMENT_TEXT = "tied only by Jito bundles that show only that the trades were sent at the same moment (a bundling service, a searcher or a bot can put other people's trades into one bundle)";
// one line for a row, with the group's own result after its name (A2): the line a card shows for the
// group that stands out most. A group listed for what it made says it as a fact, with what the verdict's
// group made beside it.
export function sideGroupLine(r) {
  if (!r || !Array.isArray(r.why) || !r.why.length || !fin(r.size)) return null;
  const who = `Group ${r.id || ''} (${r.level}, ${fmtNum(r.size)} wallets, ${sideTieText(r)}${r.sameMoment ? ', tied only by same-moment Jito bundles' : ''})`.replace('Group  (', 'A group (');
  const made = [];
  if (r.why.includes('crash') && fin(r.crashShareAllPct)) made.push(`${fmtPct(r.crashShareAllPct)} of all crash selling`);
  if (r.why.includes('fall') && maxFallText(r.maxFall)) made.push(maxFallText(r.maxFall));
  const facts = [];
  if (made.length) facts.push(`made ${listWords(made)}`);
  if (r.why.includes('launch') && fin(r.peakEarlyPct)) facts.push(`held ${fmtPct(r.peakEarlyPct)} of the supply at launch`);
  const take = r.why.includes('take') && fin(r.made);
  if (take) {
    const than = !fin(r.opTake) ? '' : r.opTake < 0 ? `, while the verdict's group lost ${fmtSol(-r.opTake)}` : `, more than the ${fmtSol(r.opTake)} the verdict's group made`;
    facts.push(`netted ${fmtSolSigned(r.made)} on its SOL trades ${r.madeBeforePeak ? 'before the peak' : 'in this window'}${than}`);
  }
  if (!facts.length) return null;
  const net = !take && fin(r.netSol) ? ` ${groupNetText(r.netSol)}` : '';
  return `${who} ${facts.join(' and ')}${net}.`;
}
// The verdict's own group as a row of the side table, so its share of the crash selling and its net sit
// next to the other groups' (it is marked verdict: true and has no reasons of its own)
export function verdictGroupRow(c) {
  const g = operatorGroup(c);
  if (!g || !Array.isArray(g.members)) return null;
  const tr = g.trading || {};
  return {
    id: g.id || null, level: g.level, size: g.members.length, devIn: !!g.devIn, verdict: true,
    crashShareAllPct: fin(g.crashShareAllPct) ? g.crashShareAllPct : null, crashSellers: fin(g.crashSellers) ? g.crashSellers : null,
    maxFall: maxFallOf(g), peakEarlyPct: fin(tr.peakEarlyPct) ? tr.peakEarlyPct : null, netSol: fin(tr.netSol) ? tr.netSol : null,
    made: null, madeBeforePeak: false, why: [], opTake: null, sameMoment: false,
  };
}
// a row in one line, for the side table on a phone: "G2 proven, 4 wallets: 13.2% of all crash selling,
// 52% of one 30.03 SOL burst, held 0% at launch, net -8.59 SOL on its SOL trades"
export function sideRowText(r) {
  if (!r || !fin(r.size)) return null;
  const parts = [];
  if (fin(r.crashShareAllPct)) parts.push(`${fmtPct(r.crashShareAllPct)} of all crash selling`);
  if (maxFallText(r.maxFall)) parts.push(maxFallText(r.maxFall));
  if (fin(r.peakEarlyPct)) parts.push(`held ${fmtPct(r.peakEarlyPct)} of the supply at launch`);
  if (fin(r.netSol)) parts.push(`net ${fmtSolSigned(r.netSol)} on its SOL trades`);
  const who = `${r.id || 'A group'} ${r.level}, ${fmtNum(r.size)} wallets${r.verdict ? ", the verdict's group" : ''}${r.devIn ? ', includes the dev' : ''}`;
  return `${who}${parts.length ? `: ${parts.join(', ')}` : ''}.`;
}
// The side group that made the most, when it made more than the verdict's group (a row listed for its take)
export function topEarner(c) {
  if (!operatorGroup(c)) return null;
  const rows = sideGroupRows(c).filter(r => r.why.includes('take') && fin(r.made));
  return rows.sort((a, b) => b.made - a.made)[0] || null;
}
// The other proven or likely groups with 3 or more crash sellers, the ones the label's count clause counts
// ("another group of tied wallets had 4 crash sellers", "6 other groups ... each"), in the case's order
export function otherCrashGroups(c) {
  const op = operatorGroup(c);
  if (!op) return [];
  return ((c && c.groups) || [])
    .filter(g => g && g !== op && (g.level === 'proven' || g.level === 'likely') && Array.isArray(g.members) && fin(g.crashSellers) && g.crashSellers >= TIE_CRASH_SELLERS)
    .map(g => ({
      id: g.id || null, level: g.level, size: g.members.length, crashSellers: g.crashSellers,
      funnelSellers: new Set((Array.isArray(g.funnel) ? g.funnel : []).filter(f => f && isAddress(f.from)).map(f => f.from)).size,
      crashShareAllPct: fin(g.crashShareAllPct) ? g.crashShareAllPct : null, sameMoment: sameMomentOnly(c, g),
    }));
}
const COUNT_ONE = /^another group of tied wallets had (\d[\d,]*) crash sellers$/i;
const COUNT_MANY = /^(\d[\d,]*) other groups of tied wallets had 3 or more crash sellers each$/i;
const numIn = s => Number(String(s).replace(/,/g, ''));
// the groups a count clause stands for, when the case file's groups agree with its count; null otherwise
export function countClauseGroups(clause, groups) {
  const s = String(clause ?? '').replace(/\.$/, '');
  if (!Array.isArray(groups) || !groups.length || groups.some(g => !g || !g.id)) return null;
  const one = s.match(COUNT_ONE);
  if (one) return groups.length === 1 && groups[0].crashSellers === numIn(one[1]) ? groups : null;
  const many = s.match(COUNT_MANY);
  if (many) return groups.length === numIn(many[1]) ? groups : null;
  return null;
}
const idList = gs => (gs.length <= 8 ? listWords(gs.map(g => g.id)) : `${gs.slice(0, 7).map(g => g.id).join(', ')} and ${gs.length - 7} more`);
const shareSum = gs => (gs.every(g => fin(g.crashShareAllPct)) ? gs.reduce((s, g) => s + g.crashShareAllPct, 0) : null);
// the clause with its groups named, for the case page: their ids, levels and sizes, their share of all
// crash selling, how many of the sellers count only through a token funnel, and which groups are tied
// only by same-moment bundles
export function countClauseText(clause, groups) {
  const s = detailLine(String(clause ?? '')).replace(/\.$/, '');
  const gs = countClauseGroups(clause, groups);
  if (!gs) return detailLine(s);
  if (gs.length === 1) {
    const g = gs[0];
    const parts = [`${s}: ${g.id}, a ${g.level} group of ${fmtNum(g.size)} wallets${fin(g.crashShareAllPct) ? `, with ${fmtPct(g.crashShareAllPct)} of all crash selling` : ''}`];
    if (g.funnelSellers === 1) parts.push(`one of its ${fmtNum(g.crashSellers)} crash sellers counts only through tokens it sent to a wallet of the group that sold them in the crash`);
    else if (g.funnelSellers > 1) parts.push(`${fmtNum(g.funnelSellers)} of its ${fmtNum(g.crashSellers)} crash sellers count only through tokens they sent to a wallet of the group that sold them in the crash`);
    if (g.sameMoment) parts.push(`it is ${SAME_MOMENT_TEXT}`);
    return `${parts.join('; ')}.`;
  }
  const sum = shareSum(gs);
  const parts = [`${s}: ${idList(gs)}${sum != null ? `, together ${fmtPct(sum)} of all crash selling` : ''}`];
  const fun = gs.reduce((n, g) => n + (g.funnelSellers || 0), 0);
  if (fun > 0) parts.push(`${fun === 1 ? 'one of their crash sellers counts' : `${fmtNum(fun)} of their crash sellers count`} only through tokens sent to a wallet of their group that sold them in the crash`);
  const same = gs.filter(g => g.sameMoment);
  if (same.length) parts.push(`${listWords(same.map(g => g.id))} ${same.length === 1 ? 'is' : 'are'} ${SAME_MOMENT_TEXT}`);
  return `${parts.join('; ')}.`;
}
// the same, short, for a card: "Another group of tied wallets had 5 crash sellers (G3, 16.3% of all crash selling)."
export function countClauseShort(clause, gs) {
  const s = detailLine(String(clause ?? '')).replace(/\.$/, '');
  if (!Array.isArray(gs) || !gs.length) return `${s}.`;
  const sum = shareSum(gs);
  const share = sum == null ? '' : `, ${gs.length === 1 ? '' : 'together '}${fmtPct(sum)} of all crash selling`;
  const same = gs.filter(g => g.sameMoment);
  const tag = !same.length ? '' : gs.length === 1 ? ', tied only by same-moment Jito bundles' : `; ${listWords(same.map(g => g.id))} tied only by same-moment Jito bundles`;
  return `${s} (${idList(gs)}${share}${tag}).`;
}
// A2. A side group named in a line with its level or size ("group G2 (proven, 4 wallets)", "group G1
// (likely)", "group G2 (4 tied wallets)") gets its own result after the name, once per line. Read from
// groups[].trading.netSol of the proven and likely groups the verdict is not about; "on its SOL trades",
// because tokens moved by transfer are not in it.
export const groupNetText = x => (fin(x) ? `(net ${fmtSolSigned(x)} on its SOL trades in this window)` : null);
export function sideGroupNets(c) {
  const out = {};
  for (const g of sideGroups(c)) if (typeof g.id === 'string' && g.trading && fin(g.trading.netSol)) out[g.id] = g.trading.netSol;
  return out;
}
// the net goes inside the bracket that already follows the name: "group G2 (likely, net +12.14 SOL on its
// SOL trades in this window)", never a second bracket after it
const NAMED_GROUP = /\b([Gg]roup (G\d+) \()([^()]*)\)/g;
export function withGroupNets(text, nets, { skip = null } = {}) {
  const s = String(text ?? '');
  if (!nets || typeof nets !== 'object') return s;
  const done = new Set();
  return s.replace(NAMED_GROUP, (m, open, id, inner) => {
    if (/\bnet [+-]?\d/.test(inner) || done.has(id) || id === skip || !Object.hasOwn(nets, id) || !fin(nets[id])) { done.add(id); return m; }
    done.add(id);
    return `${open}${inner}, net ${fmtSolSigned(nets[id])} on its SOL trades in this window)`;
  });
}
// the nets of the side groups a label names, for a case list item
const labelGroupNets = c => {
  const nets = sideGroupNets(c);
  const named = new Set([...String((c && c.verdict && c.verdict.label) || '').matchAll(/\b[Gg]roup (G\d+) \(/g)].map(m => m[1]));
  const out = {};
  for (const id of named) if (Object.hasOwn(nets, id)) out[id] = nets[id];
  return out;
};

// A4, B5. The take a tile shows, and how sure it is. "up to" when the creator fees in it are an upper
// bound (one pump.fun claim also collects the dev's other tokens) or include fee share payouts; "at
// least" when the dev's fee reads stopped before the window ended (later claims are missing); "about"
// when both hold. devTake.bound, when the engine writes it, is taken into account.
export function takeBound(c, g = operatorGroup(c)) {
  if (!g || !fin(g.totalTakeSol)) return null;
  const dev = (c && c.dev) || {};
  const cf = ((c && c.findings) || []).find(x => x && x.id === 'creator_fees');
  const dt = c && c.devTake;
  let upper = feeUpperBound(c, g) || (fin(g.shareFeeSol) && g.shareFeeSol > 0);
  let lower = !!g.devIn && (dev.feeClaimsComplete === false || !!(cf && cf.numbers && cf.numbers.complete === false));
  if (dt && dt.inVerdictGroup === true) {
    if (dt.bound === 'up to' || dt.mixed === true) upper = true;
    if (dt.bound === 'at least' || dt.mixed === true) lower = true;
  }
  const word = upper && lower ? 'about' : upper ? 'up to' : lower ? 'at least' : null;
  const stopT = lower && dev.sweep && fin(dev.sweep.lastTime) ? dev.sweep.lastTime : null;
  return { word, upper, lower, stopT };
}
const BOUND_WORDS = ['up to', 'at least'];
// a dev take smaller than this (either way) gets no tile
export const DEV_TAKE_TILE_MIN = 1;
// the dev's own result when the dev is outside the verdict's group (or there is none): its trades, its
// creator fee claims and the payouts to an address it named to receive the fees
export function devTakeInfo(c) {
  const d = c && c.devTake;
  if (!d || typeof d !== 'object' || d.inVerdictGroup !== false || !fin(d.total)) return null;
  const parts = [];
  if (fin(d.tradingNet) && Math.abs(d.tradingNet) >= 0.005) parts.push(`${fmtSolSigned(d.tradingNet)} on its trades`);
  if (fin(d.claimsSol) && d.claimsSol >= 0.005) parts.push(`${fmtSol(d.claimsSol)} of creator fees it claimed`);
  if (fin(d.feeShareSol) && d.feeShareSol >= 0.005) parts.push(`${fmtSol(d.feeShareSol)} paid to the address it named for its fees`);
  // a dev that neither traded nor took fees gets no tile
  if (!parts.length) return null;
  // mixed: a read was cut short and a claim can hold other tokens' fees, so neither bound holds
  return { total: d.total, bound: d.mixed === true ? 'about' : BOUND_WORDS.includes(d.bound) ? d.bound : null, parts };
}
// A4b. A creator fee recipient the engine read apart from the dev, with no tie to the case's wallets. The
// line says what the claims paid to it, never that it "claimed" (the claims can be signed by a crank,
// and the recipient can be a program account that pays the fees out to holders): an address off the
// ed25519 curve is said to be a program account, not a wallet, and a claim can hold other tokens' fees.
export function feeRecipientLine(c, { group = true } = {}) {
  const f = c && c.feeRecipient;
  if (!f || typeof f !== 'object' || f.tied !== false || !isAddress(f.addr) || !fin(f.sol)) return null;
  const claims = fin(f.claims) && f.claims > 0 ? ` in ${fmtNum(f.claims)} claim${f.claims === 1 ? '' : 's'}` : '';
  const pda = isOnCurve(f.addr) === false ? ', a program account, not a wallet (no private key signs for it)' : '';
  return `Creator fee claims also paid ${f.complete === false ? 'at least ' : ''}${fmtSol(f.sol)}${claims} to the fee recipient ${f.addr}${pda}; one claim can include the fees of other tokens. No tie to ${group ? 'these wallets' : 'the dev'} was found on chain, so it is in no take.`;
}

// B6. An earlier fall of 80% or more (closes from a running high) before the highest close: not the crash
const clock = (t, ref) => (utcDayNum(t) === utcDayNum(ref) ? utcHM(t) : `${utcDay(t)} ${utcHM(t)}`);
export function earlierCrashNote(c) {
  const m = (c && c.market) || {};
  const e = m.earlierCrash;
  if (!e || !fin(e.fallPct) || !fin(e.highT) || !fin(e.lowT)) return null;
  const day = utcDay(e.highT);
  const usd = (x, t) => `${fmtUsd(x) != null ? `${fmtUsd(x)} ` : ''}at ${clock(t, e.highT)}`;
  // the bursts of selling in that fall (bursts before the peak, from just before the high to the low)
  const peakT = m.peak && fin(m.peak.t) ? m.peak.t : Infinity;
  const bursts = (m.bursts || []).filter(b => b && fin(b.start) && fin(b.sol) && b.start < peakT && b.start >= e.highT - 300 && b.start <= e.lowT + 60).sort((a, b) => a.start - b.start);
  const after = bursts.length ? `, after ${bursts.length === 1 ? 'a burst' : 'bursts'} of ${listWords(bursts.map(b => sol2(b.sol)))} SOL at ${listWords(bursts.map(b => utcHMS(b.start)))}` : '';
  const high = fin(m.peak && m.peak.t) ? ` came before the highest close at ${clock(m.peak.t, e.highT)} UTC and` : '';
  return `An earlier fall of ${fmtPct(e.fallPct)} (closes from ${usd(e.highUsd, e.highT)} to ${usd(e.lowUsd, e.lowT)} UTC on ${day}${after})${high} is not counted as the crash.`;
}
// B6. Counted bursts where wallets that were not traced made 25% or more of the SOL sold
export function untracedBurstNotes(c) {
  const list = (((c && c.dataQuality) || {}).untracedBursts || []).filter(b => b && fin(b.untracedSol) && fin(b.sol) && b.sol > 0);
  return list.map(b => {
    const pct = fin(b.pct) ? b.pct : (100 * b.untracedSol) / b.sol;
    const tops = (Array.isArray(b.topUntraced) ? b.topUntraced : b.topUntraced ? [b.topUntraced] : [])
      .map(x => (typeof x === 'string' ? { w: x } : x && { w: x.w || x.addr, sol: x.sol })).filter(x => x && isAddress(x.w));
    const top = tops.length ? `; the biggest of them: ${listWords(tops.slice(0, 3).map(x => `${x.w}${fin(x.sol) ? ` (${fmtSol(x.sol)})` : ''}`))}` : '';
    return `Wallets that were not traced sold ${fmtSol(b.untracedSol).replace(/ SOL$/, '')} of the ${fmtSol(b.sol)} in the burst of selling at ${utcStampS(b.t) || 'an unknown time'} (${fmtPct(pct)})${top}. The crash seller counts cannot speak for them.`;
  });
}
// B6. "funding found for 2 of the 15": what the others' traces read, from funding.priorTxs
export function fundingFoundNote(c) {
  const label = String((c && c.verdict && c.verdict.label) || '');
  const mm = label.match(/\(funding found for (none|\d[\d,]*) of the (\d[\d,]*)\)/);
  if (!mm) return null;
  const k = mm[1] === 'none' ? 0 : Number(mm[1].replace(/,/g, '')), n = Number(mm[2].replace(/,/g, ''));
  if (!(n > k)) return null;
  const m = (c && c.market) || {};
  const peakT = m.peak && fin(m.peak.t) ? m.peak.t : -Infinity;
  const d = (m.bursts || []).find(b => b && fin(b.start) && (b.afterPeak ?? b.start >= peakT) && !b.boughtBack);
  const sellers = d && Array.isArray(d.sellers) ? d.sellers : [];
  const W = (c && c.wallets) || {};
  const others = sellers.filter(s => s && !(W[s.w] && W[s.w].funding && W[s.w].funding.main));
  const lead = `Funding found for ${k === 0 ? 'none' : fmtNum(k)} of the ${fmtNum(n)} sellers in that burst`;
  if (sellers.length !== n || others.length !== n - k) return `${lead}: the others had no funding in the transactions read before their first buy (older funding, or funded in a stablecoin).`;
  const read = others.filter(s => W[s.w] && W[s.w].funding && !W[s.w].funding.fullHistory && fin(W[s.w].funding.priorTxs));
  const whole = others.filter(s => W[s.w] && W[s.w].funding && W[s.w].funding.fullHistory);
  const untraced = others.length - read.length - whole.length;
  const parts = [];
  if (read.length) {
    const tx = read.map(s => W[s.w].funding.priorTxs);
    const mx = Math.max(...tx);
    const span = tx.every(x => x === mx) ? `the ${fmtNum(mx)}` : `up to ${fmtNum(mx)}`;
    parts.push(`${read.length === others.length ? (k === 0 ? 'all of them' : 'the others') : fmtNum(read.length)} had no funding in ${span} transactions read before their first buy (older funding, or funded in a stablecoin)`);
  }
  if (whole.length) parts.push(`${fmtNum(whole.length)} had no SOL funding in their whole history before it (funded in a stablecoin or with tokens)`);
  if (untraced > 0) parts.push(`${fmtNum(untraced)} ${untraced === 1 ? 'was' : 'were'} not traced`);
  return `${lead}: ${parts.join('; ')}.`;
}
// C9. Crash or burst sellers that sold 0.5% of the supply or more beyond what the trade feed booked to them
// as buys in the window. A sender the engine or the case's token transfer links name is given, whatever
// the source kind, with every sender of the same transaction; with none, the line says no plain transfer
// was found and that buys the feed did not book to the seller (a swap through another route) also explain
// it, so it never casts the seller's tokens as suspect.
const GROUP_ID = /^G\d+$/;
function oversoldSources(c, o) {
  const s = o.source || {};
  const sig = isSignature(s.sig) ? s.sig : null;
  const into = ((c && c.links) || []).filter(l => l && l.kind === 'token_transfer' && l.b === o.addr && isAddress(l.a));
  // every sender of the transaction the engine names, or of any plain transfer to the seller when it names none
  const pick = sig ? into.filter(l => l.sig === sig) : isAddress(s.from) ? [] : into;
  const from = [...new Set([...(isAddress(s.from) ? [s.from] : []), ...pick.map(l => l.a)])];
  const W = (c && c.wallets) || {};
  const groupOf = a => (a === s.from && typeof s.group === 'string' && GROUP_ID.test(s.group) ? s.group : W[a] && typeof W[a].group === 'string' && GROUP_ID.test(W[a].group) ? W[a].group : null);
  const groups = from.map(groupOf);
  const oneGroup = groups.length && groups.every(x => x && x === groups[0]) ? groups[0] : null;
  const sigs = sig ? [sig] : [...new Set(pick.map(l => l.sig).filter(isSignature))];
  return { kind: s.kind, from, oneGroup, sigs, groupWord: typeof s.from === 'string' && GROUP_ID.test(s.from) ? s.from : null };
}
function oversoldNote(c, o) {
  const src = oversoldSources(c, o);
  const tx = src.sigs.length === 1 ? ` (transfer ${src.sigs[0]})` : '';
  const head = `${o.addr} sold ${fmtPct(o.pctSupply)} of the supply more than the trade feed booked to it as buys in this window`;
  if (src.from.length) {
    const lb = src.kind === 'launch_buyer' && src.from.length === 1 ? 'launch buyer ' : '';
    const who = src.from.length === 1 ? `${lb}${src.from[0]}${tx}${src.oneGroup ? `, a wallet of group ${src.oneGroup}` : src.kind === 'group' ? ', a wallet of a tied group' : ''}`
      : `${fmtNum(src.from.length)} wallets${src.oneGroup ? ` of group ${src.oneGroup}` : ''}${tx}: ${listWords(src.from)}`;
    return { text: `${head}; it received tokens in a plain transfer from ${who}.`, group: src.oneGroup || (src.kind === 'group' ? 'tied' : null) };
  }
  if (src.groupWord) return { text: `${head}; it received tokens in a plain transfer from a wallet of group ${src.groupWord}${tx}.`, group: src.groupWord };
  return { text: `${head}; no plain transfer of this token to it was found in the transactions read, so the extra tokens may come from buys the trade feed did not book to it.`, group: null };
}
const oversoldList = (c, max) => (Array.isArray(c && c.oversold) ? c.oversold : []).filter(o => o && isAddress(o.addr) && fin(o.pctSupply)).sort((a, b) => b.pctSupply - a.pctSupply).slice(0, max);
export function oversoldNotes(c, max = 5) {
  return oversoldList(c, max).map(o => oversoldNote(c, o).text);
}
// the same notes split for the case page: sellers whose extra tokens came from a wallet of their own
// tied group are explained, so they fold into one summary line; the others are listed
export function oversoldSplit(c, max = 5) {
  const out = { grouped: [], other: [], groups: [] };
  for (const o of oversoldList(c, max)) {
    const n = oversoldNote(c, o);
    const own = n.group && n.group !== 'tied' && W_GROUP(c, o.addr) === n.group;
    if (own) { out.grouped.push(n.text); if (!out.groups.includes(n.group)) out.groups.push(n.group); } else out.other.push(n.text);
  }
  out.summary = out.grouped.length ? `${fmtNum(out.grouped.length)} seller${out.grouped.length === 1 ? '' : 's'} sold more than the trade feed booked to ${out.grouped.length === 1 ? 'it' : 'them'} as buys, with tokens sent by ${out.grouped.length === 1 ? 'a wallet' : 'wallets'} of ${out.grouped.length === 1 ? 'its' : 'their'} own group (${listWords(out.groups)}).` : null;
  return out;
}
const W_GROUP = (c, a) => { const w = c && c.wallets && c.wallets[a]; return w && typeof w.group === 'string' ? w.group : null; };
// B3. Group wallets counted as crash sellers through a token funnel (groups[].funnel): each sent this
// token to a wallet of its group that sold it in the crash. One line per receiving wallet; it counts the
// senders only, and each signature is marked as the transfer, so it never reads as the sale.
export function funnelLines(c) {
  const op = operatorGroup(c);
  const out = [];
  for (const g of c && Array.isArray(c.groups) ? c.groups : []) {
    if (!g || (g.level !== 'proven' && g.level !== 'likely') || !Array.isArray(g.funnel) || !g.funnel.length) continue;
    const by = new Map();
    for (const f of g.funnel) if (f && isAddress(f.from) && isAddress(f.to)) (by.get(f.to) || by.set(f.to, []).get(f.to)).push(f);
    for (const [to, list] of by) {
      const n = new Set(list.map(f => f.from)).size;
      // one transfer for all of them: its signature once, after the lead
      const sigs = [...new Set(list.map(f => (isSignature(f.sig) ? f.sig : null)))];
      const one = list.length > 1 && sigs.length === 1 && sigs[0] ? sigs[0] : null;
      const each = list.map(f => `${f.from} sent ${fin(f.tokens) ? `${fmtNum(Math.round(f.tokens))} tokens` : 'tokens'}${!one && isSignature(f.sig) ? ` (transfer ${f.sig})` : ''}${fin(f.sol) ? `, worth ${fmtSol(f.sol)} at that sale` : ''}`);
      out.push(`In group ${g.id || ''}${g === op ? ", the verdict's group" : ''}, ${fmtNum(n)} wallet${n === 1 ? '' : 's'} sent tokens that ${to} sold in the crash${one ? `, in one transaction (transfer ${one})` : ''}: ${each.join('; ')}.`);
    }
  }
  return out;
}
// a Jito bundle the cross-token search found: it traded another token too (and held its create). The
// search also keeps bundles that traded only this token (otherMint null): no line for those.
export function bundleCrossText(b) {
  if (!b || b.crossToken !== true) return null;
  if (isAddress(b.createOf)) return `This bundle also held the create of another token, ${b.createOf}.`;
  return isAddress(b.otherMint) ? `This bundle also traded another token, ${b.otherMint}.` : null;
}

// The facts a case list item carries for its card (the server derives them from the case file): the
// pre-peak exit of the verdict's group and the side group that stands out most. Plain data.
export function listFacts(c) {
  const out = {};
  const e = prePeakExit(c);
  if (e) out.prePeak = e;
  const side = sideGroupRows(c)[0];
  if (side) out.side = side;
  const top = topEarner(c);
  if (top && (!side || top.id !== side.id)) out.earner = top;
  const nets = labelGroupNets(c);
  if (Object.keys(nets).length) out.nets = nets;
  const others = otherCrashGroups(c);
  if (others.length) out.otherCrash = others;
  // what the verdict's group took, for the order inside a group of stamps (caseMoney)
  const op = operatorGroup(c);
  if (op && fin(op.totalTakeSol)) out.take = op.totalTakeSol;
  return out;
}

// B4. Wallets that recur across the saved cases: the dev wallet, and the members of proven and likely
// groups. Two cases sharing wallets is not an on-chain tie (bots and trading crews recur), so it never
// changes a level; it is shown only for the dev, or for 2 or more shared group wallets.
export const RECURRING_NOTE = 'Recurring wallets are not an on-chain tie.';
export function recurringEntry(c) {
  if (!c || !isAddress(c.mint)) return null;
  const groups = (Array.isArray(c.groups) ? c.groups : []).filter(g => g && (g.level === 'proven' || g.level === 'likely') && Array.isArray(g.members))
    .map(g => ({ id: g.id || null, members: g.members.filter(isAddress) }));
  const t = c.token || {};
  return { mint: c.mint, name: t.name || null, symbol: t.symbol || null, dev: c.dev && isAddress(c.dev.addr) ? c.dev.addr : null, groups };
}
export function recurringFor(entry, entries) {
  const out = { dev: [], devGrouped: [], groups: [] };
  if (!entry) return out;
  for (const o of Array.isArray(entries) ? entries : []) {
    if (!o || o.mint === entry.mint) continue;
    const ref = { mint: o.mint, name: o.name, symbol: o.symbol };
    const sameDev = !!entry.dev && o.dev === entry.dev;
    if (sameDev) out.dev.push(ref);
    const theirs = new Map();
    for (const g of o.groups || []) for (const a of g.members || []) if (!theirs.has(a)) theirs.set(a, g.id);
    if (entry.dev && !sameDev && theirs.has(entry.dev)) out.devGrouped.push({ ...ref, group: theirs.get(entry.dev) });
    for (const g of entry.groups || []) {
      const shared = (g.members || []).filter(a => theirs.has(a) && !(sameDev && a === entry.dev));
      if (shared.length >= 2) out.groups.push({ ...ref, group: g.id, wallets: shared, theirGroups: [...new Set(shared.map(a => theirs.get(a)))].filter(Boolean) });
    }
  }
  out.groups.sort((a, b) => b.wallets.length - a.wallets.length || String(a.group).localeCompare(String(b.group)));
  return out;
}
// the chips, in words: { text, mint } each
export function recurringChips(rec) {
  const r = rec || {};
  const name = x => maskProfanity(x.symbol || x.name || x.mint);
  return [
    ...(r.dev || []).map(x => ({ text: `also the dev of ${name(x)}`, mint: x.mint })),
    ...(r.devGrouped || []).map(x => ({ text: `the dev wallet is grouped in ${name(x)}${x.group ? ` (group ${x.group})` : ''}`, mint: x.mint })),
    ...(r.groups || []).map(x => ({ text: `${fmtNum(x.wallets.length)} wallets of group ${x.group} are also ${theirGroupText(x)}`, mint: x.mint })),
  ];
}
// "in group G3 of MOOSUZY", "in groups G3 and G5 of MOOSUZY", or "grouped in MOOSUZY" when the other case
// does not say which group
export function theirGroupText(x) {
  const name = maskProfanity(x.symbol || x.name || x.mint);
  const gs = (Array.isArray(x.theirGroups) ? x.theirGroups : []).filter(g => typeof g === 'string' && GROUP_ID.test(g));
  return gs.length ? `in group${gs.length === 1 ? '' : 's'} ${listWords(gs)} of ${name}` : `grouped in ${name}`;
}

// Every note above as plain text (full addresses and signatures), for agents: the server's
// /api/cases/<mint>/derived answer and the MCP get_case answer carry them next to the sealed case.
export function derivedNotes(c) {
  const out = [];
  const add = x => { if (x) out.push(x); };
  add(prePeakNote(c));
  const op = operatorGroup(c);
  const tb = takeBound(c, op);
  if (op && tb && tb.word && fin(op.totalTakeSol)) add(`Group take of group ${op.id}: ${tb.word} ${fmtSol(op.totalTakeSol)}${tb.lower && tb.stopT ? `; the dev's creator fee reads stopped at ${utcStampS(tb.stopT)}` : ''}${tb.upper ? '; the creator fees in it are an upper bound' : ''}.`);
  const dt = devTakeInfo(c);
  if (dt) add(`Dev take, outside ${op ? "the verdict's group" : 'any group the verdict names'}: ${dt.bound ? `${dt.bound} ` : ''}${fmtSol(dt.total)}${dt.parts.length ? ` (${dt.parts.join(', ')})` : ''}.`);
  add(feeRecipientLine(c, { group: !!op }));
  // the label's count clause with its groups named, and why a red stamp with 1 or 2 crash sellers is no tie
  const others = otherCrashGroups(c);
  for (const s of labelClauses((c && c.verdict && c.verdict.label) || '')) if (countClauseGroups(s, others)) add(countClauseText(s, others));
  add(shareNote(c));
  add(earlierCrashNote(c));
  if (noCrashEvent(c)) add(noCrashEventNote(c) || tieNote(c));
  for (const r of sideGroupRows(c)) add(sideGroupLine(r));
  for (const x of funnelLines(c)) add(x);
  for (const x of untracedBurstNotes(c)) add(x);
  add(fundingFoundNote(c));
  for (const x of oversoldNotes(c)) add(x);
  return out;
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

// An event label as the page shows it: a claim paid to the creator fee recipient says what the claim paid,
// not that the recipient "claimed" (a crank can sign the claim, and the recipient can be a program account)
const FEE_RECIPIENT_EVENT = /^Fee recipient claimed ([\d.,]+) SOL of creator fees$/;
export const eventLabel = s => (typeof s === 'string' && FEE_RECIPIENT_EVENT.test(s) ? s.replace(FEE_RECIPIENT_EVENT, 'A creator fee claim paid $1 SOL to the fee recipient') : s);
// Events drawn on the chart: the case's events plus v2 cliffs that have no event of their own.
// Only events inside the analysed window get a number; the rest are listed as outside it.
export function chartEvents(c) {
  const S = (c && c.market && c.market.series) || [];
  const w = (c && c.window) || {};
  const lo = Math.min(fin(w.from) ? w.from : Infinity, S.length ? S[0][0] : Infinity) - 120;
  const hi = Math.max(fin(w.to) ? w.to : -Infinity, S.length ? S[S.length - 1][0] + 60 : -Infinity) + 120;
  const created = launchKnown(c);
  const evs = ((c && c.events) || []).filter(e => e && fin(e.t)).map(e => (e.type === 'launch' && !created ? { ...e, label: 'First trade in the window' } : { ...e, label: eventLabel(e.label) }));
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
      const tb = takeBound(c, main) || {};
      // one bound word per number: the dollar amount takes the take's own word ("up to $47"), or "about"
      // for the SOL price conversion when the take has none
      // the SOL price is the one read when the case file was last written, which can be later than the
      // first investigation the page dates the case by
      const priceDay = utcDay(toSec(c.generatedAt));
      const usd = fin(c.solUsdNow) ? `${tb.word || 'about'} ${fmtUsd(main.totalTakeSol * c.solUsdNow)} at the SOL price of ${fmtUsd(c.solUsdNow)}${priceDay ? ` on ${priceDay}` : ''}` : null;
      const stop = tb.stopT != null ? ` at ${utcStamp(tb.stopT)}` : ' early';
      // "about": the split, so the trading part reads as exact and only the fees carry both bounds
      const tr = main.trading && fin(main.trading.netSol) ? main.trading.netSol : null;
      const fees = fin(main.feeSol) ? main.feeSol : tr != null ? main.totalTakeSol - tr : null;
      const split = tr != null && fees != null && fees > 0 ? `${fmtSolSigned(tr)} from trades plus up to ${fmtSol(fees)} of creator fees, which can include the dev's other tokens` : "the fees read can include the dev's other tokens";
      const why = tb.word === 'up to' ? 'the creator fees in it are an upper bound'
        : tb.word === 'at least' ? `the dev's creator fee reads stopped${stop}, so later claims are not in it`
          : tb.word === 'about' ? `${split}; its fee reads stopped${stop}, so later claims are missing` : null;
      const sub = why ? `${usd ? `${usd}; ` : ''}${why}` : usd || 'trading result plus creator fees';
      const note = feeRecipientLine(c, { group: true });
      tiles.push({ key: 'take', label: 'Group take', value: fmtSol(main.totalTakeSol), ...(tb.word ? { prefix: tb.word } : {}), sub, ...(note ? { note } : {}) });
    }
  }
  // B5. The dev's own take when the dev is outside the verdict's group (or the verdict names none); under
  // 1 SOL either way it is noise next to the crash and gets no tile (the derived notes still say it)
  const dtAll = devTakeInfo(c);
  const dt = dtAll && Math.abs(dtAll.total) >= DEV_TAKE_TILE_MIN ? dtAll : null;
  if (dt) {
    const note = !main || !fin(main.totalTakeSol) ? feeRecipientLine(c, { group: false }) : null;
    tiles.push({ key: 'devtake', label: 'Dev take', value: fmtSol(dt.total), ...(dt.bound ? { prefix: dt.bound } : {}), sub: dt.parts.length ? `${dt.parts.join(', ')}; the dev is not in ${main ? "the verdict's group" : 'a group the verdict names'}` : null, ...(note ? { note } : {}) });
  } else if ((!main || !fin(main.totalTakeSol)) && feeRecipientLine(c, { group: false })) {
    tiles.push({ key: 'feerecipient', label: 'Creator fee recipient', value: fmtSol(c.feeRecipient.sol), ...(c.feeRecipient.complete === false ? { prefix: 'at least' } : {}), sub: 'paid to it by creator fee claims; in no take', note: feeRecipientLine(c, { group: false }) });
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
// when the case was first written (usage.firstSeen is kept across re-runs), else its first run, else the file
export function investigatedAt(c) {
  const u = c && c.usage;
  return toSec(u && u.firstSeen) ?? toSec(u && u.firstRun && u.firstRun.generatedAt) ?? toSec(c && c.generatedAt);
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
