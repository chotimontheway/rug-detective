// The MCP server (src/mcp.mjs) on the synthetic contract cases: get_case returns the case summary with
// the notes derived from the case file and the other saved cases that share its wallets, and list_cases
// comes in the home grid's order. It runs as a real stdio server through the SDK's own client.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import * as L from '../public/lib.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const casesDir = path.join(root, 'test', 'fixtures', 'ui-contract');
const cases = Object.fromEntries(fs.readdirSync(casesDir).filter(f => f.endsWith('.json')).map(f => {
  const c = JSON.parse(fs.readFileSync(path.join(casesDir, f), 'utf8'));
  return [c.token.symbol, c];
}));

let client, sealsDir;
test.before(async () => {
  sealsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-mcp-test-'));
  const transport = new StdioClientTransport({
    command: process.execPath, args: ['src/mcp.mjs'], cwd: root, stderr: 'ignore',
    env: { ...process.env, CASES_DIR: casesDir, SEALS_DIR: sealsDir, WATCH: '0', SEAL_SECRET: '' },
  });
  client = new Client({ name: 'rug-detective-test', version: '1.0.0' });
  await client.connect(transport);
});
test.after(async () => {
  if (client) await client.close();
  if (sealsDir) fs.rmSync(sealsDir, { recursive: true, force: true });
});
const call = async (name, args = {}) => {
  const r = await client.callTool({ name, arguments: args });
  return { error: !!r.isError, text: r.content.map(x => x.text).join('\n') };
};

test('get_case adds the derived notes and the recurring wallets, with full addresses', async () => {
  const exit = await call('get_case', { mint: cases.EXIT.mint });
  assert.equal(exit.error, false);
  assert.ok(exit.text.startsWith(`Fixture Exit (EXIT) ${cases.EXIT.mint}\nVerdict: ${cases.EXIT.verdict.label} [proven]`));
  assert.ok(exit.text.includes('\nNotes derived from the case file (not part of the sealed evidence):\n'));
  for (const n of L.derivedNotes(cases.EXIT)) assert.ok(exit.text.includes(`\n- ${n}`), n);
  assert.ok(exit.text.includes(`\nSeen in other saved cases (recurring wallets are not an on-chain tie):\n- the dev wallet is grouped in NOFALL (${cases.NOFALL.mint}), group G2`));
  const repa = await call('get_case', { mint: cases.REPA.mint });
  const shared = cases.REPA.groups[0].members.slice(1, 4);
  assert.ok(repa.text.includes(`\n- also the dev of REPB (${cases.REPB.mint})`));
  assert.ok(repa.text.includes(`\n- 3 wallets of group G1 are also in group G1 of REPB (${cases.REPB.mint}): ${shared.join(', ')}`));
  const sig = await call('get_case', { mint: cases.SIG.mint });
  assert.ok(!sig.text.includes('Seen in other saved cases'), 'one shared wallet is not enough');
  assert.ok(sig.text.includes('- Dev take, outside any group the verdict names: up to 39.02 SOL'));
  const none = await call('get_case', { mint: cases.REPA.groups[0].members[1] });
  assert.equal(none.error, true);
});

test('list_cases comes in the home grid order', async () => {
  const { text } = await call('list_cases');
  assert.deepEqual(text.split('\n').map(line => line.split(/\s+/)[0]), ['REPA', 'QCX', 'EXIT', 'NOFALL', 'SIG', 'REPB'].map(s => cases[s].mint));
  // the same order as the home grid, which sorts the list items with their facts
  const items = Object.values(cases).map(c => ({ mint: c.mint, verdict: c.verdict, generatedAt: c.generatedAt, facts: L.listFacts(c), investigatedAt: L.investigatedAt(c) }));
  assert.deepEqual(text.split('\n').map(line => line.split(/\s+/)[0]), L.sortCases(items).map(x => x.mint));
});
