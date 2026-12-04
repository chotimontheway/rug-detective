import test from 'node:test';
import assert from 'node:assert/strict';
import { buildGroups, volumeEstimate } from '../src/engine/analyze.mjs';

const L = { rows: [], wallets: new Map(), supply: 1e9, earlyEnd: 2000, migrationT: null, bursts: [] };
const fund = (source, relays = [], time = 1000) => ({ main: { source, relays: relays.map(r => ({ relay: r })), sol: 1, time, sig: 's', lagToBuy: 5 } });
const roles = ws => new Map(ws.map(([w, r]) => [w, new Set(r)]));

test('relay funding plus money sent back to the same source is proven', () => {
  const R = roles([['A', ['early']], ['B', ['early']], ['C', ['dumper']], ['D', ['dumper']]]);
  const funding = new Map([['A', fund('HUB', ['r1'])], ['B', fund('HUB', ['r2'])], ['C', fund('HUB', ['r3'])], ['D', fund('HUB', ['r4'])]]);
  const back = w => ({ outs: [{ dest: 'HUB', relays: [{ relay: 'x' + w }], sol: 2, time: 3000, sig: 'o' + w }] });
  const sweeps = new Map(['A', 'B', 'C'].map(w => [w, back(w)]));
  const g = buildGroups({ roles: R, funding, sweeps, L, launchT: 1500 });
  assert.equal(g.length, 1);
  assert.equal(g[0].level, 'proven');
  assert.equal(g[0].head, 'HUB');
  assert.equal(g[0].returned.length, 3);
  assert.equal(g[0].fundedBeforeLaunch, 4);
});

test('a shared busy funder alone stays weak (it can be an exchange)', () => {
  const R = roles([['A', ['early']], ['B', ['early']], ['C', ['early']]]);
  const funding = new Map([['A', fund('CEX', [], 100)], ['B', fund('CEX', [], 900)], ['C', fund('CEX', [], 5000)]]);
  const headActivity = new Map([['CEX', { n: 1000, spanSec: 60 }]]);
  const g = buildGroups({ roles: R, funding, sweeps: new Map(), L, launchT: 1500, headActivity });
  assert.equal(g[0].level, 'weak');
});

test('many wallets funded in the same minute by a quiet source are likely coordinated', () => {
  const ws = ['A', 'B', 'C', 'D', 'E'];
  const R = roles(ws.map(w => [w, ['early']]));
  const funding = new Map(ws.map((w, i) => [w, fund('SRC', [], 1000 + i * 5)]));
  const headActivity = new Map([['SRC', { n: 40, spanSec: 86400 }]]);
  const g = buildGroups({ roles: R, funding, sweeps: new Map(), L, launchT: 1500, headActivity });
  assert.equal(g[0].level, 'likely');
  assert.equal(g[0].burst, 5);
});

test('withdrawals from a very busy source, even forwarded through relays, stay weak', () => {
  // an exchange hot wallet: people withdraw and forward the same amount to a trading wallet
  const ws = ['A', 'B', 'C', 'D', 'E'];
  const R = roles(ws.map(w => [w, ['early']]));
  const funding = new Map(ws.map((w, i) => [w, fund('CEX', ['r' + i], 1000 + i * 5)]));
  const headActivity = new Map([['CEX', { n: 1000, spanSec: 4447 }]]);
  const g = buildGroups({ roles: R, funding, sweeps: new Map(), L, launchT: 1500, headActivity });
  assert.equal(g[0].level, 'weak');
  assert.equal(g[0].headBusy, true);
});

test('volume sample counts wallets whose funding leads into a strong group', () => {
  const groups = [{ id: 'G1', level: 'proven', addresses: ['HUB', 'A'] }];
  const funding = new Map([['v1', fund('HUB', ['q'])], ['v2', fund('ELSE')], ['v3', fund('ELSE', ['A'])], ['v4', { main: null }]]);
  const v = volumeEstimate({ volume: { activeStart: 0, activeEnd: 10, population: ['v1', 'v2', 'v3', 'v4', 'v5', 'v6', 'v7', 'v8'], sample: ['v1', 'v2', 'v3', 'v4'] }, funding, groups, L: { rows: [] } });
  assert.equal(v.sampled, 4);
  assert.equal(v.linked, 2);
  assert.equal(v.estimate, 4);
});

test('a traced wallet with no funding of its own can still join a group as a funder', () => {
  // OLD has no inflow before its buy but paid A and B; it must not crash the grouping
  const R = roles([['OLD', ['early']], ['A', ['early']], ['B', ['early']]]);
  const funding = new Map([['OLD', { main: null }], ['A', fund('OLD')], ['B', fund('OLD')]]);
  const g = buildGroups({ roles: R, funding, sweeps: new Map(), L, launchT: 1500 });
  assert.equal(g.length, 1);
  assert.equal(g[0].members.length, 3);
  assert.equal(g[0].head, 'OLD');
  assert.equal(g[0].fundedBeforeLaunch, 2);
});
