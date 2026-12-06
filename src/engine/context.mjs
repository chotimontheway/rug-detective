// Per-investigation state. Everything that one case learns while it runs (busy checks, failure
// counts, call counters) lives here and is thrown away when the case is written, so a case never
// depends on which cases ran before it in the same process.
// The context travels with the async work of one investigation (AsyncLocalStorage), so the RPC and
// CoinGecko clients can count calls and cache hits per case even when two cases run at once.
import { AsyncLocalStorage } from 'node:async_hooks';

const store = new AsyncLocalStorage();

export function newContext(mint = null) {
  return {
    mint,
    usage: {
      cg: { calls: 0, cached: 0 },
      rpc: { calls: 0, cached: 0, credits: 0, byMethod: {}, fallbacks: 0 },
      jito: { calls: 0, cached: 0 },
    },
    // `${address}|${anchor signature}` -> promise of the busy check at that anchor
    before3: new Map(),
    // signature -> what the case needs of every transaction the traces read (signers, fee payer,
    // moves of this token, delegate approvals, programs), see links.mjs
    seen: new Map(),
    failures: { funding: 0, sweep: 0, skippedFunding: 0, skippedSweep: 0, activity: 0 },
  };
}

// Run fn with ctx as the current investigation context.
export const withContext = (ctx, fn) => store.run(ctx, fn);
// The context of the investigation this code runs for, or null outside an investigation.
export const currentContext = () => store.getStore() || null;
