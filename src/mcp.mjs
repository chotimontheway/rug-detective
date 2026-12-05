#!/usr/bin/env node
// MCP server (stdio): lets any MCP client (Claude Desktop, Claude Code, other agents) run
// investigations and read cases. Add it with: claude mcp add rug-detective -- node src/mcp.mjs
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { investigate, loadCase, listCases } from './engine/investigate.mjs';
import { traceFunding } from './engine/trace.mjs';
import { isAddress } from './util.mjs';

const text = t => ({ content: [{ type: 'text', text: t }] });
const fail = t => ({ content: [{ type: 'text', text: t }], isError: true });
const solscan = sig => `https://solscan.io/tx/${sig}`;

export function caseSummary(c) {
  const lines = [
    `${c.token.name} (${c.token.symbol}) ${c.mint}`,
    `Verdict: ${c.verdict.label} [${c.verdict.level}]`,
    `Peak market cap $${Math.round(c.market.peak.mcap)}; fell ${c.market.drawdownPct?.toFixed(1)}% from the peak. Trades analysed: ${c.window.trades} over ${c.window.hours} h.`,
    '',
    'Findings (each with on-chain evidence):',
  ];
  for (const f of c.findings) {
    lines.push(`- [${f.level}] ${f.title}: ${f.text}`);
    for (const e of f.evidence.slice(0, 4)) lines.push(`    ${e.label}: ${e.sig ? solscan(e.sig) : e.addr}`);
  }
  lines.push('', 'Limits:', ...c.limits.map(l => `- ${l}`));
  lines.push('', `Data: CoinGecko API (on-chain trades, anomalous trades included) and Solana RPC. Case generated ${c.generatedAt}.`);
  return lines.join('\n');
}

const server = new McpServer({ name: 'rug-detective', version: '1.0.0' });

server.registerTool('investigate_token', {
  title: 'Investigate a Solana token',
  description: 'Run a full on-chain investigation of a Solana token (pump.fun and others): pulls every trade from the CoinGecko API, traces who funded the dev, launch buyers and dump sellers through relay wallets on Solana RPC, follows the money after the dump, and returns findings graded proven, likely or context, each with transaction links. Takes a few minutes on a fresh token; returns the saved case instantly unless refresh is true.',
  inputSchema: { mint: z.string().describe('Token mint address'), window_hours: z.number().min(2).max(72).optional().describe('Hours after launch to analyse, default 24'), refresh: z.boolean().optional() },
}, async ({ mint, window_hours, refresh }) => {
  if (!isAddress(mint)) return fail('Not a Solana address.');
  const cached = loadCase(mint);
  if (cached && !refresh) return text(caseSummary(cached));
  try {
    const c = await investigate(mint, { windowHours: window_hours || 24, source: 'mcp', progress: (st, m) => console.error(`[${st}] ${m}`) });
    return text(caseSummary(c));
  } catch (e) { return fail(`Investigation failed: ${e.message}`); }
});

server.registerTool('get_case', {
  title: 'Read a saved case',
  description: 'Return the saved investigation of a token, if there is one.',
  inputSchema: { mint: z.string() },
}, async ({ mint }) => {
  if (!isAddress(mint)) return fail('Not a Solana address.');
  const c = loadCase(mint);
  return c ? text(caseSummary(c)) : fail('No saved case for this token. Use investigate_token.');
});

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
}, async () => text(listCases().map(c => `${c.mint}  ${c.name} (${c.symbol})  ${c.verdict.label} [${c.verdict.level}]  ${c.generatedAt}`).join('\n') || 'No cases yet.'));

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
