import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { canonicalJson, sealView, sealedText, sha256Hex, sealMemo, parseSealMemo, SEAL_PREFIX } from '../public/canonical.js';

const PUP = 'FyGDTJSS1U6F3kgiAxZZAppF1XyzoByg4gTPMcADpump';
const pup = JSON.parse(fs.readFileSync(new URL(`./fixtures/cases-v1/${PUP}.json`, import.meta.url), 'utf8'));
const hash = c => crypto.createHash('sha256').update(sealedText(c), 'utf8').digest('hex');
const clone = x => JSON.parse(JSON.stringify(x));

// rebuilds every object with its keys in reverse order (arrays keep their order)
function reverseKeys(v) {
  if (Array.isArray(v)) return v.map(reverseKeys);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).reverse().map(k => [k, reverseKeys(v[k])]));
  return v;
}

test('canonical JSON sorts keys at every depth and keeps arrays in order', () => {
  assert.equal(canonicalJson({ b: 1, a: { d: [3, 1, 2], c: null } }), '{"a":{"c":null,"d":[3,1,2]},"b":1}');
  // UTF-16 code unit order: upper case before lower case, and astral characters (surrogates) after U+E000
  assert.equal(canonicalJson({ a: 1, B: 2, '\uE000': 3, '\u{1F600}': 4, '': 5 }), '{"":5,"B":2,"a":1,"\u{1F600}":4,"\uE000":3}');
  // strings and numbers exactly as JSON.stringify writes them; undefined members dropped
  const odd = { s: 'line\n"quote" \u2028 \ud800', n: [1e21, 1.5e-7, -0, 0.1 + 0.2], u: undefined, f: () => 1, arr: [undefined, () => 1] };
  assert.equal(canonicalJson(odd), `{"arr":[null,null],"n":${JSON.stringify(odd.n)},"s":${JSON.stringify(odd.s)}}`);
  assert.equal(canonicalJson(NaN), 'null');
  assert.equal(canonicalJson('x'), '"x"');
});

test('key order does not change the seal hash', () => {
  const flipped = reverseKeys(pup);
  assert.notEqual(JSON.stringify(flipped).slice(0, 50), JSON.stringify(pup).slice(0, 50), 'the test really reorders keys');
  assert.equal(hash(flipped), hash(pup));
});

test('volatile fields (generatedAt, usage, memo.usage) do not change the hash', () => {
  const base = hash(pup);
  const c = clone(pup);
  c.generatedAt = '2030-01-01T00:00:00.000Z';
  c.usage = { coingeckoCalls: 999, rpcCalls: 1, cached: { cg: 5, rpc: 6 }, firstRun: { seconds: 3 } };
  c.memo = { ...c.memo, usage: { input_tokens: 123, output_tokens: 456 } };
  assert.equal(hash(c), base);
  delete c.usage; delete c.generatedAt;
  assert.equal(hash(c), base);
  // sealView drops exactly those fields and leaves the input alone
  const v = sealView(c);
  assert.equal('usage' in v.memo, false);
  assert.ok(c.memo.usage, 'the input object is not modified');
  assert.equal(sealView({ a: 1, memo: null }).memo, null);
});

test('any other change changes the hash', () => {
  const base = hash(pup);
  const edits = [
    c => { c.verdict.level = 'likely'; },
    c => { c.verdict.label += '.'; },
    c => { c.market.peak.mcap += 1; },
    c => { c.market.series[10][1] = c.market.series[10][1] + 0.000001; },
    c => { c.market.series.reverse(); },
    c => { c.findings.pop(); },
    c => { c.memo.text += ' '; },
    c => { c.memo.model = 'x'; },
    c => { c.extra = null; },
    c => { c.token.name = c.token.name.toUpperCase(); },
  ];
  const seen = new Set([base]);
  for (const edit of edits) {
    const c = clone(pup);
    edit(c);
    const h = hash(c);
    assert.notEqual(h, base, edit.toString());
    seen.add(h);
  }
  assert.equal(seen.size, edits.length + 1);
});

test('a JSON round trip keeps the hash, and sha256Hex matches node:crypto', async () => {
  const text = JSON.stringify(pup, null, 2);
  assert.equal(hash(JSON.parse(text)), hash(pup));
  assert.equal(await sha256Hex(sealedText(pup)), hash(pup));
  // non ASCII text is hashed as UTF-8
  const s = 'Pois \u00E9\u4E2D\u{1F680}';
  assert.equal(await sha256Hex(s), crypto.createHash('sha256').update(s, 'utf8').digest('hex'));
});

test('sealMemo and parseSealMemo round trip', () => {
  const sha = 'a'.repeat(64);
  const sig = '2CQFmncUfxrqZkKdmobB8iK9Cawka6Zd3x8wGHBemU7C9ny2W6UUjEzfvT5poZjJz1toDpMRtx67Vwuv6DBzik6W';
  for (const level of ['proven', 'likely', 'signal', 'none', 'inconclusive']) {
    for (const prev of [null, '-', sig]) {
      const memo = sealMemo({ mint: PUP, level, sha256: sha, prev });
      assert.ok(memo.startsWith(SEAL_PREFIX + ' '));
      assert.deepEqual(parseSealMemo(memo), { version: 1, mint: PUP, level, sha256: sha, prev: prev && prev !== '-' ? prev : null });
    }
  }
  assert.equal(sealMemo({ mint: PUP, level: 'none', sha256: sha }), `rugdetective/1 ${PUP} none sha256:${sha} prev:-`);
});

test('malformed memos are rejected', () => {
  const sha = 'b'.repeat(64);
  const good = `rugdetective/1 ${PUP} proven sha256:${sha} prev:-`;
  assert.ok(parseSealMemo(good));
  const bad = [
    '', null, undefined, 42,
    good.replace('rugdetective/1', 'rugdetective/2'),
    good.replace('rugdetective/1', 'RugDetective/1'),
    good.replace(PUP, PUP.slice(0, 31)),                 // too short for an address
    good.replace(PUP, PUP.replace('F', '0')),            // 0 is not base58
    good.replace(PUP, PUP.replace('y', 'l')),            // l is not base58
    good.replace('proven', 'Proven'),
    good.replace('proven', 'proven1'),
    good.replace('proven ', ''),
    good.replace(sha, sha.toUpperCase()),
    good.replace(sha, sha.slice(1)),
    good.replace(sha, sha + 'b'),
    good.replace('sha256:', 'sha1:'),
    good.replace(' prev:-', ''),
    good.replace('prev:-', 'prev:'),
    good.replace('prev:-', 'prev:abc'),                  // too short for a signature
    good.replace('prev:-', 'prev:' + '1'.repeat(91)),    // too long
    good + ' extra',
    good.replace(' proven ', '  proven '),
    'x' + good,
  ];
  for (const m of bad) assert.equal(parseSealMemo(m), null, String(m));
});
