// The server's case routes on the synthetic contract cases (test/fixtures/ui-contract): the list in the
// home grid's order with the facts each card shows, the derived answer next to a case (its notes and the
// other cases that share its wallets), and the case itself exactly as saved, so the seal still matches.
// The server runs on a free port with its seals in a temp folder, no watch mode and no seal wallet.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as L from '../public/lib.js';
import { sealedText, sha256Hex } from '../public/canonical.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const casesDir = path.join(root, 'test', 'fixtures', 'ui-contract');
const cases = Object.fromEntries(fs.readdirSync(casesDir).filter(f => f.endsWith('.json')).map(f => {
  const c = JSON.parse(fs.readFileSync(path.join(casesDir, f), 'utf8'));
  return [c.token.symbol, c];
}));

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.on('error', reject);
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

let child, base, sealsDir;
test.before(async () => {
  const port = await freePort();
  sealsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-server-test-'));
  // SEAL_SECRET is set empty on purpose: the .env loader keeps a variable that is already set
  child = spawn(process.execPath, ['src/server.mjs'], {
    cwd: root,
    env: { ...process.env, PORT: String(port), CASES_DIR: casesDir, SEALS_DIR: sealsDir, WATCH: '0', SEAL_SECRET: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.resume();
  child.stderr.resume();
  base = `http://127.0.0.1:${port}`;
  const until = Date.now() + 20000;
  for (;;) {
    try { const r = await fetch(`${base}/api/cases`); if (r.ok) break; } catch { /* not up yet */ }
    if (child.exitCode != null) throw new Error(`the server exited with ${child.exitCode}`);
    if (Date.now() > until) throw new Error('the server did not start');
    await new Promise(r => setTimeout(r, 150));
  }
});
test.after(() => {
  if (child && child.exitCode == null) child.kill();
  if (sealsDir) fs.rmSync(sealsDir, { recursive: true, force: true });
});
const get = async p => { const r = await fetch(base + p); return { status: r.status, body: await r.json() }; };

test('the case list comes in the home grid order with the facts each card shows', async () => {
  const { status, body } = await get('/api/cases');
  assert.equal(status, 200);
  assert.deepEqual(body.map(x => x.symbol), ['REPA', 'QCX', 'EXIT', 'NOFALL', 'SIG', 'REPB']);
  assert.deepEqual(body.map(L.caseBucket), [0, 1, 2, 3, 4, 6]);
  const exit = body.find(x => x.symbol === 'EXIT');
  assert.equal(exit.facts.prePeak.netSol, 72.89);
  assert.equal(exit.facts.side.id, 'G2');
  assert.equal(exit.groups, undefined, 'a list item stays small');
  // the card reads the same from the list as from the case file
  assert.deepEqual(L.cardNotes(exit), L.cardNotes(cases.EXIT));
  assert.deepEqual(L.cardNotes(body.find(x => x.symbol === 'QCX')), ["4 of the group's 15 wallets had sold out before the peak, for a net 80.91 SOL on their trades."]);
  assert.deepEqual(body.find(x => x.symbol === 'SIG').facts.nets, { G1: 12.14 });
  assert.equal(body.find(x => x.symbol === 'REPB').facts, undefined, 'nothing to add, no facts');
  // the first investigation dates a case in the grid, not a later re-run; the card names the count clause's groups
  for (const x of body) assert.equal(x.investigatedAt, L.investigatedAt(cases[x.symbol]), x.symbol);
  assert.deepEqual(exit.facts.otherCrash.map(g => g.id), ['G2', 'G3']);
  assert.equal(exit.facts.take, 73.57);
});

test('the derived answer: notes and recurring wallets next to the case, marked as not sealed', async () => {
  const repa = await get(`/api/cases/${cases.REPA.mint}/derived`);
  assert.equal(repa.status, 200);
  assert.equal(repa.body.sealed, false);
  assert.equal(repa.body.recurringNote, 'Recurring wallets are not an on-chain tie.');
  assert.deepEqual(repa.body.recurring.dev.map(x => x.mint), [cases.REPB.mint]);
  assert.deepEqual(repa.body.recurring.groups.map(x => [x.mint, x.group, x.wallets.length]), [[cases.REPB.mint, 'G1', 3]]);
  assert.deepEqual(L.recurringChips(repa.body.recurring).map(x => x.text), ['also the dev of REPB', '3 wallets of group G1 are also in group G1 of REPB']);
  const exit = await get(`/api/cases/${cases.EXIT.mint}/derived`);
  assert.deepEqual(exit.body.notes, L.derivedNotes(cases.EXIT));
  assert.equal(exit.body.notes[0], L.prePeakNote(cases.EXIT));
  assert.deepEqual(L.recurringChips(exit.body.recurring).map(x => x.text), ['the dev wallet is grouped in NOFALL (group G2)']);
  const sig = await get(`/api/cases/${cases.SIG.mint}/derived`);
  assert.deepEqual(L.recurringChips(sig.body.recurring), [], 'one shared wallet is not enough');
  // a token with no case, and a path that is not an address
  assert.equal((await get(`/api/cases/${cases.REPA.groups[0].members[1]}/derived`)).status, 404);
  assert.equal((await get('/api/cases/not-an-address/derived')).status, 400);
});

test('the case route still sends the case exactly as saved, so the seal hash is unchanged', async () => {
  for (const c of Object.values(cases)) {
    const { status, body } = await get(`/api/cases/${c.mint}`);
    assert.equal(status, 200);
    assert.deepEqual(body, c, `${c.token.symbol}: the case changed on its way out`);
    assert.equal(await sha256Hex(sealedText(body)), await sha256Hex(sealedText(c)));
    assert.equal(body.facts, undefined);
    assert.equal(body.recurring, undefined);
  }
});
