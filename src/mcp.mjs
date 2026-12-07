#!/usr/bin/env node
// MCP server (stdio): lets any MCP client (Claude Desktop, Claude Code, other agents) run
// investigations and read cases. Add it with: claude mcp add rug-detective node src/mcp.mjs
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { investigate, loadCase, listCases } from './engine/investigate.mjs';
import { traceFunding } from './engine/trace.mjs';
import { isAddress } from './util.mjs';
import { verifyCase } from './seal.mjs';
import { agentStatus } from './agent.mjs';
import { derivedNotes, recurringEntry, recurringFor, recurringChips, sortCases, listFacts, investigatedAt, theirGroupText, RECURRING_NOTE } from '../public/lib.js';

const text = t => ({ content: [{ type: 'text', text: t }] });
const fail = t => ({ content: [{ type: 'text', text: t }], isError: true });
const solscan = sig => `https://solscan.io/tx/${sig}`;

export function caseSummary(c) {
  const lines = [
    `${c.token.name} (${c.token.symbol}) ${c.mint}`,
    `Verdict: ${c.verdict.label} [${c.verdict.level}]`,
    `Peak market cap $${Math.round(c.market.peak.mcap)}; fell ${c.market.drawdownPct?.toFixed(1)}% from the peak. Trades analysed: ${c.window.trades} over ${c.window.hours} h.`,
    '',
    'Findings (with their on-chain evidence where they have it):',
  ];
  for (const f of c.findings) {
    lines.push(`- [${f.level}] ${f.title}: ${f.text}`);
    for (const e of f.evidence.slice(0, 4)) lines.push(`    ${e.label}: ${e.sig ? solscan(e.sig) : e.addr}`);
  }
  lines.push('', 'Limits:', ...c.limits.map(l => `- ${l}`));
  lines.push('', `Data: CoinGecko API (on-chain trades, anomalous trades included) and Solana RPC. Case generated ${c.generatedAt}.`);
  return lines.join('\n');
}

// What the case file says beyond its verdict, and the other saved cases that share its wallets: derived
// next to the sealed case (public/lib.js), never written into it, so the seal still covers the case.
export function derivedSummary(c, cases = []) {
  const lines = [];
  let notes = [];
  try { notes = derivedNotes(c); } catch { notes = []; }
  if (notes.length) lines.push('', 'Notes derived from the case file (not part of the sealed evidence):', ...notes.map(n => `- ${n}`));
  const entry = recurringEntry(c);
  const rec = recurringFor(entry, cases.map(recurringEntry).filter(Boolean));
  const chips = recurringChips(rec);
  if (chips.length) {
    lines.push('', `Seen in other saved cases (${RECURRING_NOTE.replace(/\.$/, '').toLowerCase()}):`);
    for (const x of rec.dev) lines.push(`- also the dev of ${x.symbol || x.name || x.mint} (${x.mint})`);
    for (const x of rec.devGrouped) lines.push(`- the dev wallet is grouped in ${x.symbol || x.name || x.mint} (${x.mint})${x.group ? `, group ${x.group}` : ''}`);
    for (const x of rec.groups) lines.push(`- ${x.wallets.length} wallets of group ${x.group} are also ${theirGroupText(x)} (${x.mint}): ${x.wallets.join(', ')}`);
  }
  return lines.join('\n');
}
// every other saved case, for the index of recurring wallets
const otherCases = mint => listCases().filter(x => x.mint !== mint).map(x => loadCase(x.mint)).filter(Boolean);
// the case list in the home grid's order: each item with the facts its card would show (what the verdict's
// group made orders a group of stamps) and when the case was first investigated
function orderedCases() {
  return sortCases(listCases().map(x => {
    const c = loadCase(x.mint);
    if (!c) return x;
    let facts = {};
    try { facts = listFacts(c); } catch { facts = {}; }
    return { ...x, facts, investigatedAt: investigatedAt(c) };
  }));
}
const fullSummary = c => caseSummary(c) + derivedSummary(c, otherCases(c.mint));

const server = new McpServer({ name: 'rug-detective', version: '1.0.0' });

server.registerTool('investigate_token', {
  title: 'Investigate a Solana token',
  description: 'Run a full on-chain investigation of a Solana token (pump.fun and others): pulls every trade from the CoinGecko API, traces who funded the dev, launch buyers and dump sellers through relay wallets on Solana RPC, follows the money after the dump, and returns findings graded proven, likely, fact or info, with transaction links for every tie and on-chain fact. Takes a few minutes on a fresh token; returns the saved case instantly unless refresh is true.',
  inputSchema: { mint: z.string().describe('Token mint address'), window_hours: z.number().min(2).max(72).optional().describe('Hours after launch to analyse, default 24'), refresh: z.boolean().optional() },
}, async ({ mint, window_hours, refresh }) => {
  if (!isAddress(mint)) return fail('Not a Solana address.');
  const cached = loadCase(mint);
  if (cached && !refresh) return text(fullSummary(cached));
  try {
    const c = await investigate(mint, { windowHours: window_hours || 24, source: 'mcp', progress: (st, m) => console.error(`[${st}] ${m}`) });
    return text(fullSummary(c));
  } catch (e) { return fail(`Investigation failed: ${e.message}`); }
});

server.registerTool('get_case', {
  title: 'Read a saved case',
  description: 'Return the saved investigation of a token, if there is one, with the notes derived from it (what the verdict group made before the peak, other tied groups that stand out, the dev take, coverage) and the other saved cases that share its dev or group wallets.',
  inputSchema: { mint: z.string() },
}, async ({ mint }) => {
  if (!isAddress(mint)) return fail('Not a Solana address.');
  const c = loadCase(mint);
  return c ? text(fullSummary(c)) : fail('No saved case for this token. Use investigate_token.');
});

server.registerTool('verify_case', {
  title: 'Check a case against its seal on Solana',
  description: 'Read the latest seal transaction of a case from Solana and check that the memo, the agent wallet and the evidence hash match the case as saved now.',
  inputSchema: { mint: z.string() },
}, async ({ mint }) => {
  if (!isAddress(mint)) return fail('Not a Solana address.');
  try { return text(JSON.stringify(await verifyCase(mint), null, 1)); } catch (e) { return fail(`Verification failed: ${e.message}`); }
});

server.registerTool('agent_log', {
  title: 'What the agent did on its own',
  description: 'The agent wallet and its seals, the recent watch runs with every candidate crash, its score and the reason it was opened or skipped, and the credits used this month.',
  inputSchema: {},
}, async () => text(JSON.stringify(await agentStatus(), null, 1)));

server.registerTool('get_wallet', {
  title: 'Wallet details inside a case',
  description: 'Roles, trades, funding trail and outgoing transfers of one wallet that a case traced.',
  inputSchema: { mint: z.string(), wallet: z.string() },
}, async ({ mint, wallet }) => {
  if (!isAddress(mint) || !isAddress(wallet)) return fail('Not a Solana address.');
  const c = loadCase(mint);
  if (!c) return fail('No saved case for this token.');
  const w = Object.hasOwn(c.wallets, wallet) ? c.wallets[wallet] : null;
  if (!w) return fail('This wallet was not traced in the case.');
  return text(JSON.stringify({ wallet, ...w }, null, 1));
});

server.registerTool('list_cases', {
  title: 'List saved cases',
  description: 'All saved investigations with their verdicts.',
  inputSchema: {},
}, async () => text(sortCases(listCases()).map(c => `${c.mint}  ${c.name} (${c.symbol})  ${c.verdict.label} [${c.verdict.level}]  ${c.generatedAt}`).join('\n') || 'No cases yet.'));

server.registerTool('trace_wallet_funding', {
  title: 'Trace who funded a wallet',
  description: 'Follow the SOL that reached a wallet right before a given transaction back through pass-through relay wallets to its source.',
  inputSchema: { wallet: z.string(), before_signature: z.string().describe('Signature of the transaction to look before (for example the first buy)'), before_slot: z.number().optional(), before_time: z.number().optional().describe('Unix time of that transaction') },
}, async ({ wallet, before_signature, before_slot, before_time }) => {
  if (!isAddress(wallet)) return fail('Not a Solana address.');
  try {
    const f = await traceFunding(wallet, { sig: before_signature, slot: before_slot, t: before_time || Math.floor(Date.now() / 1000) });
    return text(JSON.stringify(f, null, 1));
  } catch (e) { return fail(e.message); }
});

await server.connect(new StdioServerTransport());
