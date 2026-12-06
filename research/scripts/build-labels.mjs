// Builds data/addresses.json: the known addresses the engine labels (see src/engine/labels.mjs).
//   node research/scripts/build-labels.mjs <cases dir> [<cases dir> ...]
// Two sources:
// - DOCS below: public programs and accounts whose role was checked in their own documentation
//   (source 'docs', with the page it was checked on);
// - the saved cases in the given folders (a mint found twice counts once, the first folder wins):
//   every wallet that traded in the case's saved window (its CoinGecko trades, read from the cache)
//   and every funder of a traced wallet, with the busy flag the case measured for it. A wallet that
//   trades in BOT_MIN_CASES or more unrelated cases is a bot; a funder in SERVICE_MIN_CASES or more
//   that met the busy rule is a service (source 'cases'). A creator of any case is never labelled.
// The trades come from the CoinGecko cache when the windows are final; the script prints how many
// calls were made and how many were served from the cache.
import fs from 'node:fs';
import path from 'node:path';
import { getTradesRange, cgStats } from '../../src/coingecko.mjs';
import { buildLedger } from '../../src/engine/ledger.mjs';
import { deriveLabels, LABELS_FILE, LABEL_KINDS } from '../../src/engine/labels.mjs';
import { withContext, newContext } from '../../src/engine/context.mjs';

const JITO = 'https://docs.jito.wtf/lowlatencytxnsend/';
const PUMP_IDL = 'https://github.com/pump-fun/pump-public-docs/tree/main/idl';
const PUMP_README = 'https://github.com/pump-fun/pump-public-docs';
const DOCS = {
  // Jito's eight tip payment accounts (a tip to one of them pays the block engine for a bundle)
  ...Object.fromEntries([
    '96gYZGLnJYVFmbjzopPSU6QiEV5fGqZNyN9nmNhvrZU5', 'HFqU5x63VTqvQss8hp11i4wVV8bD44PvwucfZ2bU7gRe', 'Cw8CFyM9FkoMi7K7Crf6HNQqf4uEMzpKw6QNghXLvLkY',
    'ADaUMid9yfUytqMBgopwjb2DTLSokTSzL1zt6iGPaS49', 'DfXygSm4jCyNCybVYYK6DwvWqjKee8pbDmJGcLWNDXjh', 'ADuUkR4vqLUMWXxW9gh6D6L8pMSawimctcNZ5pGwDcEt',
    'DttWaMuVvTiduZRnguLF7jNxTgiMBZ1hyAumKUiL2KRL', '3AVi9Tg9Uo68tJfuvoKvqKNWKkC5wPdSSdeBnizKZ6jT',
  ].map(a => [a, { name: 'Jito tip account', kind: 'program', source: 'docs', url: JITO }])),
  '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P': { name: 'pump.fun bonding curve program', kind: 'launchpad', source: 'docs', url: PUMP_IDL },
  'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA': { name: 'PumpSwap AMM program (pump.fun)', kind: 'program', source: 'docs', url: PUMP_IDL },
  'pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ': { name: 'pump.fun fee program', kind: 'program', source: 'docs', url: PUMP_IDL },
  'strmRqUCoQUgGUan5YhzUZa6KqdzwX5L6FpUxfmKg5m': { name: 'Streamflow token lock and vesting program', kind: 'program', source: 'docs', url: 'https://github.com/streamflow-finance/js-sdk/blob/master/packages/stream/solana/constants.ts' },
  // pump.fun's protocol fee recipients (the fee of every bonding curve and PumpSwap trade goes to one)
  ...Object.fromEntries([
    '2aSWZ3QXsNLVVBr1UB1HxSw7sqMRR2pv2qa5ohsTi5Gp', 'DrcDxWxLi3i7Yd7cTyCyd44DE7pwS9BvFxSsPx1c7XTv', 'EAN7utdjyxhKVaqA69DRyxW5ffBhnidRZfifmfhwUgPm',
    'Fso3Ggq2Um1pQT6Uzq8wDicgRh62vANYZUT8uqJd2fXh', 'BWNNnhN6id5j71h5wfkzmXjnV2fgF9zA61FqGJJjnakw', 'Eh7hTLi6iMbT55jAEYVgtN5QaSb6z9Ytzwxs2LGG5qg4',
    '3Mqk6qHEj7r3TFNFYjCP85a5venbp2mefYQTSKVVchBC', 'A3cm36KqisUXVTSRCK6VQ7kvXLene4gsbQedhcd5MujQ',
  ].map(a => [a, { name: 'pump.fun protocol fee recipient', kind: 'launchpad', source: 'docs', url: PUMP_README }])),
};

async function main() {
  const dirs = process.argv.slice(2);
  if (!dirs.length) { console.error('usage: node research/scripts/build-labels.mjs <cases dir> [<cases dir> ...]'); process.exit(2); }
  const byMint = new Map();
  for (const d of dirs) {
    for (const f of fs.readdirSync(d).filter(x => x.endsWith('.json')).sort()) {
      let c;
      try { c = JSON.parse(fs.readFileSync(path.join(d, f), 'utf8')); } catch { continue; }
      if (c?.mint && c.window?.from && c.window?.to && !byMint.has(c.mint)) byMint.set(c.mint, c);
    }
  }
  const cases = [], devs = new Set();
  for (const c of byMint.values()) {
    const dev = c.dev?.addr || null;
    if (dev) devs.add(dev);
    let traders = [];
    try {
      const { trades } = await withContext(newContext(c.mint), () => getTradesRange(c.mint, c.window.from, c.window.to));
      const L = buildLedger({ token: { mint: c.mint, supplyAtLaunch: c.token?.supplyAtLaunch || 1e9, launchPool: c.token?.launchPool || null, launchpad: c.token?.launchpad || null }, launchT: c.market?.launchT ?? null, trades });
      traders = [...L.wallets.keys()];
    } catch (e) { console.error(`${c.mint}: trades not read (${e.message}); traced wallets used instead`); traders = Object.keys(c.wallets || {}); }
    const act = c.addressActivity || {};
    const funders = new Map();
    for (const w of Object.values(c.wallets || {})) {
      const m = w?.funding?.main;
      if (!m) continue;
      for (const a of [m.source, ...(m.relays || []).map(r => r.relay)]) {
        const x = act[a];
        if (!funders.has(a)) funders.set(a, { addr: a, busy: !!x?.busy, activity: x ? { n: x.n, spanSec: x.spanSec } : null });
      }
    }
    for (const b of c.busyFunders || []) if (b.activity?.busy) funders.set(b.addr, { addr: b.addr, busy: true, activity: { n: b.activity.n, spanSec: b.activity.spanSec } });
    cases.push({ mint: c.mint, dev, traders, funders: [...funders.values()] });
    console.log(`${c.mint} ${(c.token?.symbol || '').padEnd(10)} traders ${String(traders.length).padStart(6)}  funders ${funders.size}`);
  }
  const derived = deriveLabels(cases, { keep: new Set([...devs, ...Object.keys(DOCS)]) });
  const addresses = {};
  for (const [a, v] of Object.entries(DOCS)) if (a && LABEL_KINDS.includes(v.kind)) addresses[a] = v;
  for (const [a, v] of Object.entries(derived.addresses)) if (!addresses[a]) addresses[a] = v;
  const sorted = Object.fromEntries(Object.entries(addresses).sort((x, y) => (x[0] < y[0] ? -1 : 1)));
  const out = {
    note: 'Known addresses. source docs: checked in the program\'s or service\'s own documentation (url). source cases: derived from saved cases by research/scripts/build-labels.mjs (a wallet trading in 5 or more unrelated cases is a bot; a funder in 3 or more cases that met the busy rule is a service). A label names an address and never changes an evidence level.',
    casesChecked: derived.casesChecked,
    builtAt: new Date().toISOString(),
    addresses: sorted,
  };
  fs.writeFileSync(LABELS_FILE, JSON.stringify(out, null, 1) + '\n');
  const kinds = {};
  for (const v of Object.values(sorted)) kinds[`${v.source}:${v.kind}`] = (kinds[`${v.source}:${v.kind}`] || 0) + 1;
  console.log(`wrote ${LABELS_FILE}: ${Object.keys(sorted).length} addresses ${JSON.stringify(kinds)}; ${derived.casesChecked} cases checked (one per creator)`);
  console.log(`CoinGecko: ${cgStats.calls} calls, ${cgStats.cached} from the cache`);
  for (const [a, v] of Object.entries(derived.addresses)) console.log(`  ${a} ${v.kind} ${v.name}`);
}
main().catch(e => { console.error(e); process.exit(1); });
