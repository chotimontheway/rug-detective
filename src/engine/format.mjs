// Formatting for finding texts and limits: amounts, durations and clock times. Every clock time in
// a text carries its date ("Dec 3 17:50:09 UTC"; the year only when it differs from the window's).
// When the whole window lies within one UTC day, a text names that day once and its later times on
// that day are written without it. Events and stored fields keep unix times.
import { round, iso } from '../util.mjs';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const day = t => Math.floor(t / 86400);

// Amounts never read "-0" or round a small non-zero amount to 0: an amount below the last decimal
// shown keeps two significant digits ("0.0035 SOL", "0.0012%", "$0.31"). What is left of a sum of
// equal amounts is float noise, not an amount: below a millionth of a SOL (a fee is 0.000005 SOL), a
// millionth of a percent or half a cent it reads 0. A negative dollar amount puts its sign before the
// dollar sign ("-$505").
const noNegZero = s => (/^-0(?:\.0*)?$/.test(s) ? s.slice(1) : s);
const fmtFine = (x, digits) => noNegZero(Number(x).toLocaleString('en-US', { maximumFractionDigits: digits }));
const noise = (x, below) => (Math.abs(x) < below ? 0 : x);
const tiny = (x, below) => x !== 0 && Math.abs(x) < below;
const sig2 = x => fmtFine(Number(Number(x).toPrecision(2)), 12);
export const fmtN = x => fmtFine(x, 2);
export const fmtSol = x => {
  const v = noise(Number(x), 1e-6);
  return `${tiny(v, 0.005) ? sig2(v) : fmtN(round(v, Math.abs(v) >= 100 ? 1 : 2))} SOL`;
};
export const fmtPct = x => {
  const v = noise(Number(x), 1e-6);
  return `${tiny(v, 0.005) ? sig2(v) : noNegZero(String(round(v, Math.abs(v) >= 10 ? 1 : 2)))}%`;
};
export const fmtUsd = x => {
  const v = noise(Number(x), 0.005), a = Math.abs(v);
  const body = a >= 999950 ? `${round(a / 1e6, 2)}M` : a >= 999.5 ? `${round(a / 1e3, 1)}k` : tiny(a, 1) ? sig2(a) : `${round(a, 0)}`;
  return `${v < 0 ? '-' : ''}$${body}`;
};
// Two SOL amounts and their total at one precision, so the parts add up to the total as shown ("net
// 0.685 SOL, plus 0.095 SOL: 0.78 SOL", never "0.69 plus 0.1: 0.78"): the fewest decimals (from what
// fmtSol shows, up to 4) at which the rounded parts sum to the rounded total; fmtSol's own when none does.
// solSumDigits gives that number of decimals (null when none does), for numbers{} to match the text.
export function solSumDigits(a, b, total = a + b) {
  const vals = [a, b, total].map(x => noise(Number(x), 1e-6));
  const start = Math.max(...vals.map(Math.abs)) >= 100 ? 1 : 2;
  for (let d = start; d <= 4; d++) {
    const [ra, rb, rt] = vals.map(x => round(x, d));
    if (Math.abs(ra + rb - rt) < 0.5 * 10 ** -d && vals.every(x => x === 0 || round(x, d) !== 0)) return d;
  }
  return null;
}
export function fmtSolSum(a, b, total = a + b) {
  const d = solSumDigits(a, b, total);
  return [a, b, total].map(x => (d == null ? fmtSol(x) : `${fmtFine(round(noise(Number(x), 1e-6), d), d)} SOL`));
}
export const dur = s => (s < 120 ? `${Math.round(s)} s` : s < 7200 ? `${Math.round(s / 60)} min` : s < 3 * 86400 ? `${round(s / 3600, 1)} h` : `${Math.round(s / 86400)} days`);

// "Dec 3 17:50:09 UTC", with the year when it is not refYear
export function dateTime(t, refYear = null) {
  const d = new Date(t * 1000), y = d.getUTCFullYear();
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}${refYear != null && y !== refYear ? ' ' + y : ''} ${iso(t).slice(11, 19)} UTC`;
}

// stamper(window)() gives a fresh time formatter for one text.
export function stamper(window) {
  const refYear = window && window.to ? new Date(window.to * 1000).getUTCFullYear() : null;
  const oneDay = !!(window && window.from != null && window.to != null && day(window.from) === day(window.to));
  return () => {
    let named = false;
    return t => {
      if (oneDay && day(t) === day(window.from)) {
        if (named) return `${iso(t).slice(11, 19)} UTC`;
        named = true;
      }
      return dateTime(t, refYear);
    };
  };
}
