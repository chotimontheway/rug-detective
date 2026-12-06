// Seals saved cases whose current hash differs from their latest seal (the backfill).
//   node scripts/seal.mjs [--all | <mint> ...] [--dry-run]
// Prints the mint, verdict level, sha256 and seal transaction signature of each case.
import fs from 'node:fs';
import path from 'node:path';
import { dirs } from '../src/config.mjs';
import { isAddress } from '../src/util.mjs';
import { sealCase, retryPending, caseHash, latestSeal, agentWallet, sealingEnabled, sealCluster, storeClusters } from '../src/seal.mjs';

const usage = 'Usage: node scripts/seal.mjs [--all | <mint> ...] [--dry-run]';
const args = process.argv.slice(2);
const dry = args.includes('--dry-run');
const all = args.includes('--all');
const mints = args.filter(a => !a.startsWith('--'));
const unknown = args.filter(a => a.startsWith('--') && !['--dry-run', '--all'].includes(a));
if (unknown.length || (!all && !mints.length) || (all && mints.length)) { console.error(usage); process.exit(1); }
for (const m of mints) if (!isAddress(m)) { console.error(`Not a Solana token address: ${m}`); process.exit(1); }

const list = all ? fs.readdirSync(dirs.cases).filter(f => f.endsWith('.json')).map(f => f.slice(0, -5)).filter(isAddress).sort() : mints;
if (!dry && !sealingEnabled()) { console.error('Sealing is off: SEAL_SECRET is not set (or not valid). Use --dry-run to see what would be sealed.'); process.exit(1); }
console.log(`Agent wallet: ${agentWallet() || '(none, dry run)'}`);
console.log(`Cluster: ${sealCluster()}`);
const otherClusters = storeClusters().filter(c => c !== sealCluster());
if (otherClusters.length) console.log(`Note: this seal folder also holds seals on ${otherClusters.join(', ')}. They are ignored here; keep test seals in their own folder with SEALS_DIR.`);
console.log(`Cases: ${list.length}${dry ? ' (dry run, nothing is sent)' : ''}\n`);
// seals left pending by an earlier run (for example before the wallet was funded) go first; only the
// cases named here are sealed (no sweep over the other saved cases)
if (!dry) { const moved = await retryPending({ sweep: false }); if (moved) console.log(`Moved ${moved} pending seal${moved === 1 ? '' : 's'} forward.\n`); }

let failed = 0, sealed = 0, unchanged = 0, pending = 0;
const pendingNote = e => (!e.error ? 'still pending: sent and waiting for confirmation (retryPending continues it)'
  : e.attempts ? `still pending after ${e.attempts} of 5 attempts: ${e.error}`
    : `still pending, nothing sent yet: ${e.error}${e.nextTryAt ? ` (the server tries again after ${e.nextTryAt})` : ''}`);
for (const mint of list) {
  let c;
  try { c = JSON.parse(fs.readFileSync(path.join(dirs.cases, mint + '.json'), 'utf8')); } catch { console.log(`${mint}\n  no saved case\n`); failed++; continue; }
  const level = (c.verdict && c.verdict.level) || 'unknown';
  const sha = caseHash(c);
  const latest = latestSeal(mint);
  console.log(`${mint}  ${level}`);
  console.log(`  sha256 ${sha}`);
  if (latest && latest.sha256 === sha) {
    // sealCase answers 'unchanged' here, and first rewrites the evidence file if an interrupted write broke it
    const r = dry ? null : await sealCase(c);
    if (r && r.status === 'error') { failed++; console.log(`  error: ${r.error}\n`); continue; }
    if (latest.status === 'pending') pending++; else unchanged++;
    console.log(`  unchanged since the latest seal (${latest.status})${latest.sig ? ' ' + latest.sig : ''}`);
    if (latest.status === 'pending') console.log(`  ${pendingNote(latest)}`);
    console.log('');
    continue;
  }
  if (dry) { console.log(`  would seal${latest ? ' (the latest seal covers ' + latest.sha256 + ')' : ' (first seal)'}\n`); continue; }
  const r = await sealCase(c);
  const e = latestSeal(mint);
  if (r.skipped) { console.log(`  skipped: ${r.skipped}\n`); if (r.skipped !== 'unchanged') failed++; else unchanged++; continue; }
  if (r.status === 'confirmed') sealed++; else if (r.status === 'pending') pending++; else failed++;
  console.log(`  ${r.status}${r.sig ? ' ' + r.sig : ''}`);
  if (e && e.sha256 === sha && r.status === 'confirmed') console.log(`  slot ${e.slot}, fee ${e.fee} lamports, ${e.unitsConsumed ?? '?'} compute units used of ${e.unitLimit ?? '?'} requested, ${e.attempts} attempt${e.attempts === 1 ? '' : 's'}`);
  if (r.status === 'pending' && e && e.sha256 === sha) console.log(`  ${pendingNote(e)}`);
  else if (r.error) console.log(`  error: ${r.error}`);
  console.log('');
}
console.log(`Done: ${sealed} sealed, ${unchanged} unchanged, ${pending ? pending + ' still pending, ' : ''}${failed} failed${dry ? ', dry run' : ''}.`);
// exitCode, not process.exit(): exiting while fetch handles close trips a libuv assertion on Windows
process.exitCode = failed || pending ? 1 : 0;
