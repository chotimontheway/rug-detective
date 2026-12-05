#!/usr/bin/env node
// Usage: node src/cli.mjs <token mint> [--hours 24]
import { investigate } from './engine/investigate.mjs';
import { isAddress } from './util.mjs';

const args = process.argv.slice(2);
const hi = args.indexOf('--hours');
const hours = hi >= 0 ? Number(args[hi + 1]) : 24;
const mint = args.find((a, i) => !a.startsWith('--') && (hi < 0 || i !== hi + 1));
if (!isAddress(mint) || !Number.isFinite(hours) || hours < 2 || hours > 72) { console.error('Usage: node src/cli.mjs <token mint> [--hours 24]   (hours from 2 to 72)'); process.exit(1); }

const t0 = Date.now();
const c = await investigate(mint, {
  windowHours: hours,
  progress: (stage, msg) => console.error(`[${((Date.now() - t0) / 1000).toFixed(0).padStart(4)}s] ${stage.padEnd(8)} ${msg}`),
});
console.log(`\n${c.token.name} (${c.token.symbol})  ${c.mint}`);
console.log(`VERDICT: ${c.verdict.label} [${c.verdict.level}]\n`);
for (const f of c.findings) console.log(`- [${f.level}] ${f.title}: ${f.text}\n`);
console.log('Usage:', JSON.stringify(c.usage));
