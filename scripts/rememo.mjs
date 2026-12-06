// Rewrites the memo of saved cases from the findings already in them: no Solana RPC and no CoinGecko
// calls. With ANTHROPIC_API_KEY set the memo is written by Claude (a dry run calls Claude too, it only
// skips the write); without it the template memo is used.
//
//   node scripts/rememo.mjs [--all | <mint> ...] [--dry-run] [--force]
//
//   --all      every case in the cases folder (CASES_DIR, or data/cases)
//   --dry-run  print what would happen and write nothing
//   --force    write a new memo even when the saved one was written from the same facts
//
// Prints one line per case: mint, mode, checked, sentences, what happened, and the note if any.
// A case file is rewritten whole with JSON.stringify(case), the format investigate.mjs writes, through
// a temporary file and a rename so that a failed write never leaves a broken case behind.
// A new memo that fails the fact check is not saved. Exit code 0 when every case went through, 1 when
// a case could not be read or written or a new memo failed the fact check, 2 for wrong arguments.
import fs from 'node:fs';
import path from 'node:path';
import { dirs } from '../src/config.mjs';
import { isAddress, safeMessage } from '../src/util.mjs';
import { writeMemo, checkMemo, factSheet } from '../src/memo.mjs';

const USAGE = 'usage: node scripts/rememo.mjs [--all | <mint> ...] [--dry-run] [--force]';
const args = process.argv.slice(2);
const flags = new Set(args.filter(a => a.startsWith('-')));
const named = [...new Set(args.filter(a => !a.startsWith('-')))];
const stop = msg => { console.error(`${msg}\n${USAGE}`); process.exit(2); };

if (flags.has('--help') || flags.has('-h')) { console.log(USAGE); process.exit(0); }
for (const f of flags) if (!['--all', '--dry-run', '--force'].includes(f)) stop(`unknown option ${f}`);
const all = flags.has('--all'), dryRun = flags.has('--dry-run'), force = flags.has('--force');
if (all === (named.length > 0)) stop(all ? 'give --all or mints, not both' : 'give --all or one or more mints');
for (const m of named) if (!isAddress(m)) stop(`not a mint address: ${m}`);

const caseFile = mint => path.join(dirs.cases, `${mint}.json`);
const mints = all
  ? fs.readdirSync(dirs.cases).filter(f => f.endsWith('.json')).map(f => f.slice(0, -5)).filter(isAddress).sort()
  : named;
if (!mints.length) { console.error(`no cases in ${dirs.cases}`); process.exit(1); }

function writeCase(file, text) {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch {}
    throw e;
  }
}

let failed = 0;
for (const mint of mints) {
  const file = caseFile(mint);
  let raw, c;
  try {
    raw = fs.readFileSync(file, 'utf8');
    c = JSON.parse(raw);
  } catch (e) {
    failed++;
    console.log(`${mint}  error: ${e.code === 'ENOENT' ? `no saved case in ${dirs.cases}` : `could not read the case (${safeMessage(e)})`}`);
    continue;
  }
  const before = c.memo;
  const memo = await writeMemo(c, force ? {} : { previous: before });
  const reused = memo === before;
  let action;
  // a new memo is saved only if it passes the fact check (a Claude memo passed it already)
  const check = reused || (memo.mode === 'claude' && memo.checked) ? { ok: true } : checkMemo(memo.sentences, factSheet(c));
  if (reused) action = 'reused';
  else if (!check.ok) {
    failed++;
    action = `not written, the new memo fails the fact check (${check.problems.join('; ')})`;
  } else {
    c.memo = memo;
    const out = JSON.stringify(c);
    if (out === raw) action = 'unchanged';
    else if (dryRun) action = 'would write (dry run)';
    else {
      try {
        writeCase(file, out);
        action = 'written';
      } catch (e) {
        failed++;
        action = `not written (${safeMessage(e)})`;
      }
    }
  }
  console.log(`${mint}  mode=${memo.mode}  checked=${memo.checked === true}  sentences=${Array.isArray(memo.sentences) ? memo.sentences.length : 0}  ${action}${memo.note ? `  note: ${memo.note}` : ''}`);
}
process.exit(failed ? 1 : 0);
