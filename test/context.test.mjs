import test from 'node:test';
import assert from 'node:assert/strict';
import { newContext, withContext, currentContext } from '../src/engine/context.mjs';
import * as trace from '../src/engine/trace.mjs';
import { buildGroups } from '../src/engine/analyze.mjs';

const sleep = ms => new Promise(r => setTimeout(r, ms));

test('each investigation gets fresh counters and memo', () => {
  const a = newContext(), b = newContext();
  assert.notEqual(a.usage, b.usage);
  assert.notEqual(a.before3, b.before3);
  assert.deepEqual(a.usage.rpc, { calls: 0, cached: 0, credits: 0, byMethod: {}, fallbacks: 0 });
});

test('two investigations running at once each see only their own context', async () => {
  const a = newContext(), b = newContext();
  const run = (ctx, n, ms) => withContext(ctx, async () => {
    for (let i = 0; i < n; i++) { await sleep(ms); currentContext().usage.rpc.calls++; }
    return currentContext();
  });
  const [ra, rb] = await Promise.all([run(a, 3, 3), run(b, 5, 2)]);
  assert.equal(ra, a);
  assert.equal(rb, b);
  assert.equal(a.usage.rpc.calls, 3);
  assert.equal(b.usage.rpc.calls, 5);
  assert.equal(currentContext(), null);
});

test('the trace module keeps no shared busy list', () => {
  assert.equal('isBusy' in trace, false);
  assert.equal('traceDev' in trace, false);
});

test('groups do not depend on the order the wallets were traced in', () => {
  const fund = (source, relays = [], time = 1000) => ({ main: { source, relays: relays.map(r => ({ relay: r })), sol: 1, time, sig: 's' + source + time, slot: time, lagToBuy: 5 } });
  const entries = [['A', ['early'], fund('H1', ['r1'], 1000)], ['B', ['early'], fund('H1', [], 1001)], ['C', ['dumper'], fund('H2', [], 1002)], ['D', ['dumper'], fund('H2', [], 1003)], ['E', ['whale'], fund('H1', [], 1004)]];
  const L = { rows: [], wallets: new Map(), supply: 1e9, earlyEnd: 2000, migrationT: null, bursts: [] };
  const shape = order => {
    const es = order.map(i => entries[i]);
    const g = buildGroups({ roles: new Map(es.map(([w, r]) => [w, new Set(r)])), funding: new Map(es.map(([w, , f]) => [w, f])), sweeps: new Map(), L, launchT: 1500 });
    return g.map(x => ({ id: x.id, head: x.head, members: [...x.members].sort(), level: x.level, headRef: x.headRef }));
  };
  const first = shape([0, 1, 2, 3, 4]);
  for (const order of [[4, 3, 2, 1, 0], [2, 0, 4, 1, 3], [3, 4, 0, 2, 1]]) assert.deepEqual(shape(order), first);
});
