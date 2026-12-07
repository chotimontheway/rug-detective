// WATCH_STATE_FILE: watch mode reads its decision log from that file when it is set, and from
// data/watch.json when it is not. Each case runs in a child process, because the file is chosen when
// src/watch.mjs is loaded. Nothing here writes to data/.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-watch-state-'));
test.after(() => { try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch (e) { console.error(`could not remove ${tmp}: ${e.code}`); } });

// what src/watch.mjs reports in a fresh process with this environment
const childScript = path.join(tmp, 'read-watch.mjs');
fs.writeFileSync(childScript, `const w = await import(${JSON.stringify(new URL('../src/watch.mjs', import.meta.url).href)});
console.log(JSON.stringify({ runs: w.lastRuns(50), next: w.nextRunAt({ now: Date.parse('2026-12-06T15:00:00Z') }) }));
`);
function readInChild(env) {
  const r = spawnSync(process.execPath, [childScript], { cwd: root, env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout.trim().split('\n').at(-1));
}
const baseEnv = () => { const e = { ...process.env, SEALS_DIR: path.join(tmp, 'seals') }; delete e.WATCH_STATE_FILE; return e; };

test('WATCH_STATE_FILE points watch mode at another decision log, and data/watch.json stays the default', () => {
  const file = path.join(tmp, 'watch.json');
  const state = { runs: [{ t: '2026-12-06T14:12:12.663Z', found: 2, candidates: [{ mint: 'E7NF5SXkLybXKQkKFJ97zUtcoE6eBvZYmwbudNL4pump', decision: 'investigate', reason: 'picked' }] }], tries: {}, nextRunAt: '2026-12-06T18:12:12.662Z' };
  fs.writeFileSync(file, JSON.stringify(state));
  const dataFile = path.join(root, 'data', 'watch.json');
  const before = fs.existsSync(dataFile) ? fs.readFileSync(dataFile) : null;

  const other = readInChild({ ...baseEnv(), WATCH_STATE_FILE: file });
  assert.deepEqual(other.runs, state.runs);
  assert.equal(other.next, '2026-12-06T18:12:12.662Z');

  // without the variable: the runs of data/watch.json (none when that file does not exist)
  let expected = [];
  try { const s = JSON.parse(fs.readFileSync(dataFile, 'utf8')); expected = Array.isArray(s.runs) ? s.runs.slice(-50) : []; } catch { expected = []; }
  assert.deepEqual(readInChild(baseEnv()).runs, expected);

  // reading never writes either file
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), state);
  assert.deepEqual(fs.existsSync(dataFile) ? fs.readFileSync(dataFile) : null, before);
});
