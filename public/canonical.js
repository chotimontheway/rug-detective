// What a case seal covers. Shared by the server (src/seal.mjs), the command line check
// (scripts/verify.mjs) and the browser (the Verify button), so all three hash the same bytes.
// No DOM or Node imports: it runs unchanged in both.

export const SEAL_PREFIX = 'rugdetective/1';

// JSON with object keys sorted (UTF-16 code unit order) at every depth and no whitespace. Strings and
// numbers are written exactly as JSON.stringify writes them; undefined members are left out.
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') {
    const s = JSON.stringify(value);
    return s === undefined ? 'null' : s;
  }
  if (typeof value.toJSON === 'function') return canonicalJson(value.toJSON());
  if (Array.isArray(value)) return '[' + value.map(v => (v === undefined || typeof v === 'function' || typeof v === 'symbol' ? 'null' : canonicalJson(v))).join(',') + ']';
  const keys = Object.keys(value).filter(k => value[k] !== undefined && typeof value[k] !== 'function' && typeof value[k] !== 'symbol').sort();
  return '{' + keys.map(k => JSON.stringify(k) + ':' + canonicalJson(value[k])).join(',') + '}';
}

// The case without the fields that change when a case is rendered again with no new evidence.
export function sealView(c) {
  const v = JSON.parse(JSON.stringify(c));
  delete v.generatedAt;
  delete v.usage;
  if (v.memo && typeof v.memo === 'object') delete v.memo.usage;
  return v;
}

// The bytes a seal covers, as text (hash them as UTF-8).
export const sealedText = c => canonicalJson(sealView(c));

// SHA-256 as lowercase hex, with Web Crypto (browsers on https or localhost, and Node 20+).
export async function sha256Hex(text) {
  const subtle = globalThis.crypto && globalThis.crypto.subtle;
  if (!subtle) throw new Error('This browser cannot compute SHA-256 here (Web Crypto needs an https page)');
  const d = await subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(d), b => b.toString(16).padStart(2, '0')).join('');
}

// The memo text written on chain: "rugdetective/1 <mint> <level> sha256:<64 hex> prev:<signature or ->"
export function sealMemo({ mint, level, sha256, prev }) {
  return `${SEAL_PREFIX} ${mint} ${level} sha256:${sha256} prev:${prev || '-'}`;
}

export function parseSealMemo(text) {
  const m = String(text || '').trim().match(/^rugdetective\/1 ([1-9A-HJ-NP-Za-km-z]{32,44}) ([a-z]+) sha256:([0-9a-f]{64}) prev:([1-9A-HJ-NP-Za-km-z]{64,90}|-)$/);
  return m ? { version: 1, mint: m[1], level: m[2], sha256: m[3], prev: m[4] === '-' ? null : m[4] } : null;
}
