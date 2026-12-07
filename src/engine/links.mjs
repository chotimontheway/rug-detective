// Ties between wallets that do not depend on who funded whom. Every transaction a trace reads is
// remembered (see observe) with what these rules need: its signers and fee payer, how this token
// moved between owners, delegate approvals on this token's accounts, and the programs it ran.
//   cosign          two wallets signed the same transaction (one may have paid its fee): only the
//                   holder of both keys can do that. Proven. The investigation uses pairs in which one
//                   wallet is traced and the other traced or a trader of this token.
//   token_transfer  a wallet signed a plain transfer of this token to another wallet, with no swap
//                   program in the transaction. Proven. The investigation uses transfers in which one
//                   of the two is traced and the sender traded this token or is traced.
//   delegate        tokens left a traced wallet's account in a transaction it did not sign, signed by a
//                   delegate it had approved: the delegate sold or moved them for it. Proven.
//   bundle          transactions that landed in one Jito bundle (sent as one unit by one party that
//                   held every signed transaction), see findBundles. Proven, except that a launch
//                   sniper (see sniperCheck) is never linked by the create bundle, and a create bundle
//                   whose tip a sniper paid links its other wallets as likely only.
//   adjacent        buys placed right after the create transaction in its block, with no other
//                   transaction between them, when Jito has no record. Likely; a launch sniper is
//                   never linked this way.
//   sol_transfer    a traced wallet sent SOL to another wallet that traded this token (for most
//                   wallets after their last sell; the note says when). Likely.
//   common_exit     two or more traced wallets sent SOL to the same quiet address within 10 minutes
//                   of the first such transfer. Likely; proven between wallets whose transfers landed
//                   in one slot with those of at least one more (three or more in one slot).
//   lockstep        two wallets traded this token in the same slots on the same side again and again.
//                   Likely.
//   fee_share       the creator signed a pump.fun fee sharing update paying this token's creator fees
//                   to another address. Proven.
// Every link is { kind, level, a, b, sig, slot, t, note }.
import { getTx, isOnCurve, payments, systemTransfers } from '../solana.mjs';
import { STABLES } from './ledger.mjs';
import { dur, fmtN, fmtPct } from './format.mjs';

export const TRANSFER_PROGRAMS = new Set([
  '11111111111111111111111111111111', // System
  'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', // SPL Token
  'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb', // Token-2022
  'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL', // Associated Token Account
  'ComputeBudget111111111111111111111111111111',
  'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr', // Memo
  'Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo', // Memo (v1)
  'L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95', // Lighthouse (wallet balance assertions)
]);
const TOKEN_PROGRAMS = new Set(['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb', 'spl-token', 'spl-token-2022']);
// a transfer below this share of the supply is not used (dust and airdrop spam)
export const MIN_TRANSFER_SHARE = 1e-4;
// SOL a sender of tokens may get back in a plain transfer: the rent of a token account it closed
export const SWAP_SOL = 0.005;
const WSOL = 'So11111111111111111111111111111111111111112';
// addresses that tokens are sent to in order to burn them: nobody holds their key (the incinerator and
// the System program's address both pass as points on the curve)
export const BURN_ADDRESSES = new Set(['1nc1nerator11111111111111111111111111111111', '11111111111111111111111111111111']);
// tokens that are money, not a token being traded: wrapped SOL and dollar stablecoins
const NOT_LAUNCHES = new Set(['So11111111111111111111111111111111111111112', ...STABLES]);

const byOrder = (x, y) => (x.slot - y.slot) || (x.sig < y.sig ? -1 : x.sig > y.sig ? 1 : 0);
const pairKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);

// What the link rules need of one transaction, or null when it holds nothing for them (a single
// signer, no move of this token, no approval on its accounts).
export function txRecord(t, mint) {
  if (!t?.transaction?.message) return null;
  const msg = t.transaction.message;
  const keys = msg.accountKeys.map(k => k.pubkey ?? k);
  const signers = msg.accountKeys.filter(k => k.signer).map(k => k.pubkey ?? k);
  const tok = {}, accounts = {};
  if (mint) {
    const bal = new Map();
    for (const b of t.meta?.preTokenBalances || []) if (b.mint === mint) bal.set(b.accountIndex, { owner: b.owner, pre: +b.uiTokenAmount.amount, post: 0, dec: b.uiTokenAmount.decimals });
    for (const b of t.meta?.postTokenBalances || []) {
      if (b.mint !== mint) continue;
      const x = bal.get(b.accountIndex) || { owner: b.owner, pre: 0, dec: b.uiTokenAmount.decimals };
      x.post = +b.uiTokenAmount.amount; bal.set(b.accountIndex, x);
    }
    for (const [i, x] of bal) {
      accounts[keys[i]] = x.owner;
      const d = (x.post - x.pre) / 10 ** (x.dec ?? 6);
      if (Math.abs(d) > 1e-9 && x.owner) tok[x.owner] = (tok[x.owner] || 0) + d;
    }
  }
  const ixs = [...(msg.instructions || []), ...(t.meta?.innerInstructions || []).flatMap(g => g.instructions || [])];
  const approvals = [];
  for (const i of ixs) {
    const p = i.parsed;
    if (!p || typeof p !== 'object' || !/^approve(Checked)?$/.test(p.type || '') || !(TOKEN_PROGRAMS.has(i.programId) || TOKEN_PROGRAMS.has(i.program))) continue;
    const info = p.info || {};
    const owner = info.owner || info.multisigOwner || null;
    if (!info.delegate || !owner) continue;
    if (!(accounts[info.source] || info.mint === mint)) continue;
    approvals.push({ account: info.source, owner, delegate: info.delegate });
  }
  const hasTok = Object.keys(tok).length > 0;
  if (signers.length < 2 && !hasTok && !approvals.length) return null;
  // the parsed transfers of this token between owners (xfers: [{ from, to, tok }], summed per pair),
  // which tell who paid whom when several owners sent and several received in one transaction
  const dec = [...(t.meta?.postTokenBalances || []), ...(t.meta?.preTokenBalances || [])].find(b => b.mint === mint)?.uiTokenAmount?.decimals ?? 6;
  const xf = new Map();
  for (const i of ixs) {
    const p = i.parsed;
    if (!p || typeof p !== 'object' || !/^transfer(Checked)?$/.test(p.type || '') || !(TOKEN_PROGRAMS.has(i.programId) || TOKEN_PROGRAMS.has(i.program))) continue;
    const info = p.info || {};
    const from = accounts[info.source], to = accounts[info.destination];
    if (!from || !to || from === to || (info.mint && info.mint !== mint)) continue;
    const raw = +(info.tokenAmount?.amount ?? info.amount ?? 0);
    if (!(raw > 0)) continue;
    const k = `${from}|${to}`;
    xf.set(k, { from, to, tok: (xf.get(k)?.tok || 0) + raw / 10 ** dec });
  }
  const programs = new Set();
  for (const l of t.meta?.logMessages || []) { const m = /^Program (\w+) invoke \[\d+\]$/.exec(l); if (m) programs.add(m[1]); }
  if (!programs.size) for (const i of ixs) if (i.programId) programs.add(i.programId);
  // whether a pool or a bonding curve took part in this token's moves (see tokenTransfers): every owner
  // whose balance of this token changed is a wallet (walletsOnly: an address on the curve, never a
  // program derived address such as a pool's or a curve's), and none of them that did not sign gave
  // anything up (lost: lost tokens of any mint or SOL, which only a program or a delegate can make an
  // owner do without its signature)
  const owners = Object.keys(tok);
  const curve = owners.map(isOnCurve);
  const walletsOnly = curve.includes(null) ? undefined : curve.every(Boolean);
  const fell = new Set();
  const all = new Map();
  for (const b of t.meta?.preTokenBalances || []) all.set(b.accountIndex, { owner: b.owner, pre: +b.uiTokenAmount.amount, post: 0 });
  for (const b of t.meta?.postTokenBalances || []) { const x = all.get(b.accountIndex) || { owner: b.owner, pre: 0 }; x.post = +b.uiTokenAmount.amount; all.set(b.accountIndex, x); }
  for (const x of all.values()) if (x.owner && x.post < x.pre) fell.add(x.owner);
  const pre = t.meta?.preBalances || [], post = t.meta?.postBalances || [];
  keys.forEach((k, i) => { if ((post[i] ?? 0) < (pre[i] ?? 0) - 1000) fell.add(k); });
  const lost = owners.some(o => !signers.includes(o) && fell.has(o));
  // whether the tokens were paid for (swapLike): a sender of this token got SOL (native or wrapped,
  // more than SWAP_SOL, which a closed token account's rent refund stays under) or another token, or a
  // receiver gave up another token. Both sides can sign an over-the-counter swap, so a transfer whose
  // owners are all wallets that signed is still not a plain transfer when something came back for it.
  const solOf = {}, otherUp = new Set(), otherDown = new Set();
  keys.forEach((k, i) => { const d = ((post[i] ?? 0) - (pre[i] ?? 0)) / 1e9; if (d) solOf[k] = (solOf[k] || 0) + d; });
  const every = new Map();
  for (const b of t.meta?.preTokenBalances || []) every.set(b.accountIndex, { owner: b.owner, mint: b.mint, pre: +b.uiTokenAmount.amount, post: 0, dec: b.uiTokenAmount.decimals });
  for (const b of t.meta?.postTokenBalances || []) { const x = every.get(b.accountIndex) || { owner: b.owner, mint: b.mint, pre: 0, dec: b.uiTokenAmount.decimals }; x.post = +b.uiTokenAmount.amount; every.set(b.accountIndex, x); }
  for (const x of every.values()) {
    if (!x.owner || x.mint === mint || x.pre === x.post) continue;
    if (x.mint === WSOL) solOf[x.owner] = (solOf[x.owner] || 0) + (x.post - x.pre) / 1e9;
    else (x.post > x.pre ? otherUp : otherDown).add(x.owner);
  }
  const senders = owners.filter(o => tok[o] < 0), receivers = owners.filter(o => tok[o] > 0);
  const swapLike = senders.some(o => (solOf[o] || 0) > SWAP_SOL || otherUp.has(o)) || receivers.some(o => otherDown.has(o));
  // the SOL (native and wrapped) each owner of this token's moves gained or lost (ownerSol)
  const ownerSol = Object.fromEntries(owners.map(o => [o, solOf[o] || 0]));
  return { sig: t.transaction.signatures[0], slot: t.slot, t: t.blockTime, signers, feePayer: keys[0], tok, programs: [...programs], approvals, walletsOnly, lost, swapLike, xfers: [...xf.values()], ownerSol, pays: payments(t) };
}

// Remember a transaction a trace read (once per signature per investigation).
export function observe(ctx, t) {
  if (!ctx?.seen || !t?.transaction) return;
  const sig = t.transaction.signatures?.[0];
  if (!sig || ctx.seen.has(sig)) return;
  ctx.seen.set(sig, txRecord(t, ctx.mint));
}
export const seenRecords = ctx => [...(ctx?.seen?.values() || [])].filter(Boolean).sort(byOrder);

// Pairs of nodes that signed the same transaction: one entry per pair, at its first transaction, with
// how many transactions the pair signed together, and the distinct fee payers of those transactions
// (feePayers: [{ addr, sig, slot }] at the first transaction each paid for, up to 3).
export function cosignPairs(records, isNode) {
  const out = new Map();
  for (const r of records) {
    if (r.signers.length < 2) continue;
    const nodes = [...new Set(r.signers.filter(isNode))].sort();
    for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
      const k = pairKey(nodes[i], nodes[j]);
      const e = out.get(k);
      if (e) {
        e.count++; if (e.sigs.length < 10) e.sigs.push(r.sig);
        if (r.feePayer && e.feePayers.length < 3 && !e.feePayers.some(f => f.addr === r.feePayer)) e.feePayers.push({ addr: r.feePayer, sig: r.sig, slot: r.slot });
        continue;
      }
      out.set(k, { a: nodes[i], b: nodes[j], sig: r.sig, slot: r.slot, t: r.t, feePayer: r.feePayer, signers: r.signers, count: 1, sigs: [r.sig], feePayers: r.feePayer ? [{ addr: r.feePayer, sig: r.sig, slot: r.slot }] : [] });
    }
  }
  return [...out.values()];
}

// Section: gas sponsors and relayers

// A wallet app or trading service can pay the fee of its users' transactions: its key signs as fee
// payer next to the user's key, so the two "signed together" although they belong to different people.
// sponsorCheck reads the fee payer's transactions before and after the link (up to `limit` each way:
// a sponsor key that is new at the link still shows its users after it) and counts those it paid for
// that a user also signed (sponsored). A user is a co-signer that held SOL before the transaction, or
// that held tokens before it: a gasless relayer's users hold only tokens (tokenOnly counts them),
// while a key with neither (a new keypair, a mint) is a throwaway key of the payer itself and does not
// count. It counts the distinct co-signers, the tokens they traded in them (mints, other than wrapped
// SOL and dollar stablecoins, for information) and how many of them traded this token (traders, by
// isTrader). An operator that pays for its own wallets pays for a few wallets that trade this token; a
// sponsor pays for many different wallets that mostly trade other tokens. A sponsor: at least
// SPONSOR_MIN_TXS sponsored transactions with at least SPONSOR_MIN_COSIGNERS distinct co-signers, of
// whom at most SPONSOR_TRADER_SHARE traded this token (however many tokens they traded: an operator's
// paymaster can serve its own wallets over many launches). A failed read throws (the payer stays
// unknown). deps: { history(addr, { dir, sig, slot, limit }) -> { txs } }
export const SPONSOR_LIMIT = 40;
export const SPONSOR_MIN_TXS = 8;
export const SPONSOR_MIN_COSIGNERS = 8;
export const SPONSOR_TRADER_SHARE = 0.5;
export async function sponsorCheck(payer, { sig, slot, deps, isTrader = () => false, limit = SPONSOR_LIMIT }) {
  const before = await deps.history(payer, { dir: 'before', sig, slot, limit });
  const after = await deps.history(payer, { dir: 'after', sig, slot, limit });
  const txs = [...new Map([...(before?.txs || []), ...(after?.txs || [])].filter(t => t?.transaction?.message).map(t => [t.transaction.signatures?.[0], t])).values()];
  let paid = 0, sponsored = 0, tokenOnly = 0;
  const cos = new Map(), mints = new Set();
  for (const t of txs) {
    const msg = t.transaction.message;
    const keys = msg.accountKeys.map(k => k.pubkey ?? k);
    if (keys[0] !== payer) continue;
    paid++;
    const signers = msg.accountKeys.filter(k => k.signer).map(k => k.pubkey ?? k);
    const pre = t.meta?.preBalances || [];
    const bal = new Map();
    for (const b of t.meta?.preTokenBalances || []) bal.set(b.accountIndex, { o: b.owner, m: b.mint, pre: +b.uiTokenAmount.amount, post: 0 });
    for (const b of t.meta?.postTokenBalances || []) { const x = bal.get(b.accountIndex) || { o: b.owner, m: b.mint, pre: 0 }; x.post = +b.uiTokenAmount.amount; bal.set(b.accountIndex, x); }
    const held = new Set([...bal.values()].filter(x => x.pre > 0 && x.o).map(x => x.o));
    const isMint = new Set([...bal.values()].map(x => x.m));
    const hadSol = s => (pre[keys.indexOf(s)] || 0) > 0;
    const others = signers.filter(s => s !== payer && !isMint.has(s) && (hadSol(s) || held.has(s)));
    if (!others.length) continue;
    sponsored++;
    for (const s of others) { cos.set(s, (cos.get(s) || 0) + 1); if (!hadSol(s)) tokenOnly++; }
    for (const x of bal.values()) if (x.pre !== x.post && !NOT_LAUNCHES.has(x.m) && others.includes(x.o)) mints.add(x.m);
  }
  const cosigners = [...cos.keys()];
  const traders = cosigners.filter(isTrader).length;
  const sponsor = sponsored >= SPONSOR_MIN_TXS && cosigners.length >= SPONSOR_MIN_COSIGNERS && traders <= SPONSOR_TRADER_SHARE * cosigners.length;
  return { sponsor, sample: txs.length, paid, sponsored, cosigners: cosigners.length, traders, mints: mints.size, tokenOnly };
}

// Cosign links whose transactions were all paid for by a sponsor (sponsorOf(addr) -> sponsorCheck
// result, or null when the payer could not be checked; the creator is never checked) are dropped:
// dropped.sponsor counts them, dropped.sponsorUnchecked the links whose payer could not be checked
// (a link is kept when any of its payers is checked and not a sponsor). pairs: from cosignPairs,
// in the same order as links. Returns { links, dropped, sponsors: [addr] }.
export function applySponsorChecks(links, pairs, { sponsorOf, exempt = () => false }) {
  const out = [], sponsors = new Set();
  const dropped = { sponsor: 0, sponsorUnchecked: 0 };
  links.forEach((l, i) => {
    const payers = (pairs[i]?.feePayers || []).map(f => f.addr);
    if (!payers.length || payers.some(exempt)) { out.push(l); return; }
    const res = payers.map(sponsorOf);
    if (res.some(r => r && !r.sponsor)) { out.push(l); return; }
    if (res.every(r => r?.sponsor)) { dropped.sponsor++; payers.forEach(a => sponsors.add(a)); return; }
    dropped.sponsorUnchecked++;
  });
  return { links: out, dropped, sponsors: [...sponsors].sort() };
}

export function cosignLink(p) {
  const payer = p.feePayer === p.a ? p.a : p.feePayer === p.b ? p.b : null;
  const more = p.count > 1 ? ` They signed ${p.count} transactions together.` : '';
  const others = p.signers.length > 2 ? ` (${p.signers.length} signers in all)` : '';
  return {
    kind: 'cosign', level: 'proven', a: p.a, b: p.b, sig: p.sig, slot: p.slot, t: p.t,
    note: `${p.a} and ${p.b} both signed this transaction${others}${payer ? `; ${payer} paid its fee` : ''}. Only a holder of both keys can sign one transaction with both.${more}`,
    sigs: p.sigs || [p.sig],
  };
}

// Plain transfers of this token signed by the sender (a node): no swap in the transaction, the sender's
// balance falls and another owner's rises by at least MIN_TRANSFER_SHARE of the supply. One entry per
// sender and receiver, at the first transfer (first: what it moved), with the total moved (tok). What a
// sender moved is its own fall, capped by the receiver's rise; when several senders and several
// receivers moved in one transaction, who paid whom is read from its parsed transfer instructions
// (xfers), and without them the transaction is not used. A burn address is never a receiver.
// No swap: no pool or bonding curve took part in this token's moves. Every owner whose balance of this
// token changed must be a wallet, not a program derived address (a pool's or a curve's token accounts
// belong to one), none that did not sign may have given anything up (a pool pays out SOL or another
// token for what it takes in), and nothing may have come back for the tokens (swapLike: an
// over-the-counter swap that both sides sign). A trading bot's program can then carry a plain
// transfer. A record read before these fields existed (walletsOnly undefined) counts only when every
// program it ran is a plain transfer program (TRANSFER_PROGRAMS).
export const plainTransfer = r => {
  if (r.walletsOnly === false || r.lost === true || r.swapLike === true) return false;
  if (r.walletsOnly === true && r.lost === false) return true;
  return r.programs.every(p => TRANSFER_PROGRAMS.has(p));
};
export function tokenTransfers(records, { isSender, supply = 1e9, minShare = MIN_TRANSFER_SHARE }) {
  const out = new Map();
  for (const r of records) {
    const owners = Object.keys(r.tok || {});
    if (owners.length < 2 || !plainTransfer(r)) continue;
    const senders = owners.filter(o => r.tok[o] < 0 && r.signers.includes(o) && isSender(o)).sort();
    const receivers = owners.filter(o => r.tok[o] >= minShare * supply && !BURN_ADDRESSES.has(o)).sort();
    const many = owners.filter(o => r.tok[o] < 0).length > 1 && owners.filter(o => r.tok[o] > 0).length > 1;
    if (many && !Array.isArray(r.xfers)) continue;
    for (const s of senders) for (const to of receivers) {
      if (to === s) continue;
      const moved = many ? Math.min(-r.tok[s], r.tok[to], r.xfers.filter(x => x.from === s && x.to === to).reduce((a, x) => a + x.tok, 0))
        : Math.min(-r.tok[s], r.tok[to]);
      if (!(moved >= minShare * supply)) continue;
      const k = `${s}|${to}`;
      const e = out.get(k);
      const one = { tok: moved, t: r.t ?? null, sig: r.sig };
      if (e) {
        e.count++; e.tok += moved; e.transfers.push(one);
        // the first transfer of the pair is the earliest one, whatever order the records came in
        if (r.t != null && (e.t == null || r.t < e.t)) Object.assign(e, { first: moved, sig: r.sig, slot: r.slot, t: r.t });
        continue;
      }
      out.set(k, { from: s, to, tok: moved, first: moved, sig: r.sig, slot: r.slot, t: r.t, count: 1, transfers: [one] });
    }
  }
  for (const e of out.values()) e.transfers.sort((a, b) => (a.t ?? 0) - (b.t ?? 0));
  return [...out.values()];
}

export function transferLink(x, supply = 1e9, fmt = n => String(Math.round(n))) {
  const pct = n => `${fmtPct(n / supply * 100)} of the supply`;
  const first = x.first ?? x.tok;
  return {
    kind: 'token_transfer', level: 'proven', a: x.from, b: x.to, sig: x.sig, slot: x.slot, t: x.t,
    note: x.count > 1
      ? `${x.from} signed ${x.count} plain transfers of this token to ${x.to}, with no swap in the transactions, ${fmt(x.tok)} tokens (${pct(x.tok)}) in all; the first sent ${fmt(first)} tokens (${pct(first)}).`
      : `${x.from} signed a plain transfer of ${fmt(first)} tokens (${pct(first)}) to ${x.to}, with no swap in the transaction.`,
    tok: x.tok,
    // each transfer with its time, so a transfer after a sale is not counted in it (see funnelsOf)
    ...(Array.isArray(x.transfers) && x.transfers.length > 1 ? { transfers: x.transfers.slice(0, 100) } : {}),
  };
}

// Section: SOL paid inside a sell

// A seller can hand SOL to another wallet inside its own sell of this token: by a System transfer, or by
// creating and filling a wrapped SOL account owned by that wallet, which the wallet's buy spends right
// after. The exit traces (outflowsFrom) leave out transactions in which the wallet traded, because a
// trade also pays fees, tips and the curve, so these payments are read from the records instead
// (record.pays, see payments in solana.mjs). A sol_transfer link (likely, as for any payment between
// two wallets): the payer sold this token in the transaction (its balance of it fell), paid at least
// minSol to the receiver, and the receiver did not sign it (that would be a cosign); the receiver is a
// trader of this token and one of the two is traced. skipTo(addr): receivers left out (the creator:
// a launchpad can pay the creator a fee out of a trade); isBot(addr): a receiver that is bot-like by its
// own turnover is left out too (a trading service's wallet takes payments out of many users' trades).
// One link per payer and receiver, at the first such payment, with the count and total.
export const MIN_TRADE_PAY_SOL = 0.5;
export function sellPayLinks(records, { isTraced, isTrader = () => false, skipTo = () => false, isBot = () => false, minSol = MIN_TRADE_PAY_SOL }) {
  const by = new Map();
  for (const r of records) {
    for (const p of r.pays || []) {
      // a sell: the payer's balance of this token fell and an account that did not sign paid out (the
      // pool or curve), so a plain transfer of tokens with a SOL payment beside it is not one
      if (!(r.tok?.[p.from] < 0) || r.lost === false || r.signers.includes(p.to) || !(p.sol >= minSol) || skipTo(p.to)) continue;
      // the receiver traded this token (the note says so), and one of the two is traced
      if (!isTrader(p.to) || isBot(p.to) || !(isTraced(p.from) || isTraced(p.to))) continue;
      const k = `${p.from}|${p.to}`;
      const e = by.get(k);
      if (e) { e.count++; e.sol += p.sol; e.wrapped ||= p.wrapped; if (e.sigs.length < 10) e.sigs.push(r.sig); continue; }
      by.set(k, { from: p.from, to: p.to, sol: p.sol, first: p.sol, wrapped: p.wrapped, sig: r.sig, slot: r.slot, t: r.t, count: 1, sigs: [r.sig] });
    }
  }
  return [...by.values()].sort(byOrder).map(e => ({
    kind: 'sol_transfer', level: 'likely', a: e.from, b: e.to, sig: e.sig, slot: e.slot, t: e.t, sol: e.sol, inSell: true, sigs: e.sigs,
    note: (e.count > 1
      ? `In ${e.count} of its own sells of this token ${e.from} paid ${round4(e.sol)} SOL in all to ${e.to}; the first paid ${round4(e.first)} SOL`
      : `In its own sell of this token ${e.from} paid ${round4(e.sol)} SOL to ${e.to}`) +
      `${e.wrapped ? `, ${e.count > 1 ? 'some of it ' : ''}into a wrapped SOL account it created for ${e.to}` : ''}. ${e.to} also traded this token. One wallet paying another ties them, but alone does not prove one owner.`,
  }));
}

// The sells worth reading for sellPayLinks: a sell by a traced wallet in the slot of another traced
// wallet's first buy (a seller handing the next wallet its SOL lands right before that wallet's buy).
// Returns [{ sig, slot, seller, buyer }] in slot order, one per sell, at most max; stats.total gets how
// many there were before the cap.
export function sellPayCandidates(rows, { isTraced, firstBuys, max = 40, stats = {} }) {
  const buysAt = new Map();
  for (const f of firstBuys) if (f && isTraced(f.w)) (buysAt.get(f.slot) || buysAt.set(f.slot, []).get(f.slot)).push(f.w);
  const out = new Map();
  for (const r of rows) {
    if (r.side !== 'sell' || !isTraced(r.w) || out.has(r.sig)) continue;
    const buyer = (buysAt.get(r.slot) || []).filter(w => w !== r.w).sort()[0];
    if (buyer) out.set(r.sig, { sig: r.sig, slot: r.slot, seller: r.w, buyer });
  }
  stats.total = out.size;
  return [...out.values()].sort((a, b) => a.slot - b.slot || (a.sig < b.sig ? -1 : 1)).slice(0, max);
}

// Tokens that left a node's account in a transaction the node did not sign: the signer moved them as
// its delegate. Also every approval a node gave on this token's accounts (approvals), which the
// investigation checks against the delegate's own sells.
export function delegateMoves(records, isOwner) {
  const moves = [], approvals = [];
  for (const r of records) {
    for (const a of r.approvals || []) if (isOwner(a.owner) && a.delegate !== a.owner) approvals.push({ ...a, sig: r.sig, slot: r.slot, t: r.t });
    for (const [o, d] of Object.entries(r.tok || {})) {
      if (d >= 0 || !isOwner(o) || r.signers.includes(o)) continue;
      const approved = (r.approvals || []).find(a => a.owner === o)?.delegate;
      const signer = approved && r.signers.includes(approved) ? approved : r.signers.length === 1 ? r.signers[0] : r.feePayer;
      if (!signer || signer === o) continue;
      moves.push({ owner: o, delegate: signer, tok: -d, sig: r.sig, slot: r.slot, t: r.t });
    }
  }
  return { moves, approvals };
}

// Wallets that sold more of this token than they bought (CoinGecko books a trade to its signer). The
// extra tokens came either from another wallet's account, sold by this wallet as its delegate, or
// from a transfer. Both are read: the first sells (a sell in which a traced wallet's tokens fell
// without its signature is a delegate move), and the transactions right before the first sell that
// went past what the wallet had bought (where a token transfer to it shows up). Returns
// { moves, records, read } with the records of every transaction read, for the other link rules.
// readBefore(w, row) -> [transaction] lists the wallet's transactions before that sell. The largest
// oversellers are read: up to maxTraced that isTraced accepts and up to maxOther others (a delegate
// is usually not traced itself). failed counts the reads that failed (a failed read finds nothing).
export async function checkOversells({ wallets, rows, isOwner, mint, supply = 1e9, fetchTx = getTx, readBefore = null, isTraced = () => false, maxTraced = 10, maxOther = 6, perWallet = 2 }) {
  const all = [...wallets.entries()]
    .map(([w, x]) => ({ w, extra: (x.tokOut || 0) - (x.tokIn || 0), x }))
    .filter(e => e.x.nSell > 0 && e.extra > Math.max(MIN_TRANSFER_SHARE * supply, 0.05 * (e.x.tokIn || 0)))
    .sort((a, b) => b.extra - a.extra || (a.w < b.w ? -1 : 1));
  const excess = [...all.filter(e => isTraced(e.w)).slice(0, maxTraced), ...all.filter(e => !isTraced(e.w)).slice(0, maxOther)];
  const moves = [], records = [];
  let read = 0, failed = 0;
  for (const { w } of excess) {
    const own = rows.filter(r => r.w === w).sort((a, b) => a.t - b.t || (a.side === b.side ? 0 : a.side === 'buy' ? -1 : 1) || (a.sig < b.sig ? -1 : a.sig > b.sig ? 1 : 0));
    const sells = own.filter(r => r.side === 'sell');
    const sigs = [...new Set(sells.map(r => r.sig))].slice(0, perWallet);
    for (const sig of sigs) {
      let t = null;
      try { t = await fetchTx(sig); } catch { t = null; failed++; }
      read++;
      const rec = t ? txRecord(t, mint) : null;
      if (!rec) continue;
      records.push(rec);
      for (const m of delegateMoves([rec], isOwner).moves) if (m.delegate === w) moves.push(m);
    }
    if (!readBefore) continue;
    // the first sell past the tokens bought so far
    let bal = 0, over = null;
    for (const r of own) { bal += r.side === 'buy' ? r.tok : -r.tok; if (r.side === 'sell' && bal < -Math.max(MIN_TRANSFER_SHARE * supply, 1)) { over = r; break; } }
    if (!over) continue;
    let txs = [];
    try { txs = (await readBefore(w, over)) || []; } catch { txs = []; failed++; }
    read++;
    for (const t of txs) { const rec = txRecord(t, mint); if (rec) records.push(rec); }
  }
  return { moves, records, read, failed };
}

// Confirm approvals on chain: the delegate's own sells after the approval (CoinGecko books them to
// the delegate, the signer) are read, and a sell counts when the owner's tokens fell in it. Returns
// the confirmed moves { owner, delegate, tok, sig, slot, t, rowSig, approveSig }. stats.read and
// stats.failed count the reads and the failed ones.
export async function confirmDelegates(approvals, rows, { fetchTx = getTx, mint, max = 5, stats = { read: 0, failed: 0 } } = {}) {
  const out = [];
  const done = new Set();
  for (const a of approvals.slice().sort(byOrder)) {
    const k = `${a.owner}|${a.delegate}`;
    if (done.has(k)) continue;
    done.add(k);
    const sells = rows.filter(r => r.w === a.delegate && r.side === 'sell' && r.t >= a.t).slice(0, max);
    const seen = new Set();
    for (const row of sells) {
      if (seen.has(row.sig)) continue;
      seen.add(row.sig);
      let t;
      stats.read++;
      try { t = await fetchTx(row.sig); } catch { t = null; stats.failed++; }
      const rec = t ? txRecord(t, mint) : null;
      const fell = rec ? -(rec.tok[a.owner] || 0) : 0;
      if (rec && fell > 0 && rec.signers.includes(a.delegate) && !rec.signers.includes(a.owner)) {
        out.push({ owner: a.owner, delegate: a.delegate, tok: fell, sig: rec.sig, slot: rec.slot, t: rec.t, approveSig: a.sig });
      }
    }
  }
  return out;
}

export function delegateLinks(moves, { supply = 1e9, fmt = n => String(Math.round(n)) } = {}) {
  const by = new Map();
  for (const m of moves.slice().sort(byOrder)) {
    const k = `${m.delegate}|${m.owner}`;
    const e = by.get(k);
    if (e) { if (!e.sigs.includes(m.sig)) { e.sigs.push(m.sig); e.tok += m.tok; } e.approveSig ||= m.approveSig; continue; }
    by.set(k, { ...m, sigs: [m.sig] });
  }
  return [...by.values()].map(e => ({
    kind: 'delegate', level: 'proven', a: e.delegate, b: e.owner, sig: e.sig, slot: e.slot, t: e.t,
    note: `${e.delegate} moved ${fmt(e.tok)} tokens (${fmtPct(e.tok / supply * 100)} of the supply) out of the token account of ${e.owner} in ${e.sigs.length} transaction${e.sigs.length > 1 ? 's' : ''} that ${e.owner} did not sign` +
      (e.approveSig ? `, after ${e.owner} approved it as delegate in transaction ${e.approveSig}` : '') + '. Only the owner or a delegate the owner approved can move tokens from an account.',
    tok: e.tok, sigs: e.sigs, approveSig: e.approveSig || null,
  }));
}

// Section: bundles

// Launch bundles. Asks Jito for the bundle of the create transaction, of the other buys in the create
// slot, and of first buys that traced wallets made in the same slot as another traced wallet (up to
// maxLookups questions). For each bundle found, every transaction gets its signer and action, and
// the distinct signers are linked (proven). A bundle in which one signer both buys and sells is a
// sandwich (the middle transactions may be other people's) and links nobody. When Jito has no record
// of the create transaction, the create block's ordered signatures are read: buys placed right after
// the create with no other transaction between them (transactions of the creator or of those buyers
// do not break the run) are linked to the creator (adjacent, likely).
// The trade transactions of each bundle are read too (up to maxFetch), so that a second signer of one
// of them (CoinGecko names one wallet per trade) reaches the cosign rule: records holds them.
// Links from a bundle that holds the create carry createBundle, and tipped when their wallet paid the
// bundle's tip, so the investigation can check them for launch snipers (see sniperCheck). failed
// counts lookups and reads that failed.
// deps: { bundleOfTx(sig, t) -> { id } | { id: null }, bundleById(id), fetchTx(sig), blockSignatures(slot) }
// When the first maxLookups questions are used up and candidates are left, the cap is raised once to
// raiseTo (raised: true in the result).
export const JITO_LOOKUPS = 40;
export const JITO_LOOKUPS_RAISED = 80;
export async function findBundles({ creation, rows, traced, firstBuys = [], deps, mint = null, maxLookups = JITO_LOOKUPS, raiseTo = maxLookups, maxAdjacent = 15, maxFetch = 60 }) {
  const bundles = [], links = [], notes = [], records = [];
  let fetchedTrades = 0, failed = 0;
  const bySig = new Map();
  for (const r of rows) (bySig.get(r.sig) || bySig.set(r.sig, []).get(r.sig)).push(r);
  const createSig = creation?.sig || null;
  const actionOf = async sig => {
    if (sig === createSig) return { signer: creation.creator, action: 'create' };
    const rs = bySig.get(sig);
    if (rs?.length) {
      const sides = new Set(rs.map(r => r.side));
      if (mint && fetchedTrades < maxFetch) {
        fetchedTrades++;
        let t = null;
        try { t = await deps.fetchTx(sig); } catch { t = null; failed++; }
        const rec = t ? txRecord(t, mint) : null;
        if (rec) records.push(rec);
      }
      return { signer: rs[0].w, action: sides.size === 1 ? [...sides][0] : 'other' };
    }
    let t = null;
    try { t = await deps.fetchTx(sig); } catch { t = null; failed++; }
    if (!t) return { signer: null, action: 'other' };
    const signer = (t.transaction.message.accountKeys.find(k => k.signer)?.pubkey) ?? null;
    return { signer, action: 'other' };
  };

  // candidates, strongest first: the create, the create slot's buys, then same-slot first buys
  const cands = [];
  const push = (sig, t) => { if (sig && !cands.some(c => c.sig === sig)) cands.push({ sig, t }); };
  if (createSig) push(createSig, creation.t);
  if (creation) rows.filter(r => r.slot === creation.slot && r.side === 'buy').map(r => r.sig).sort().forEach(s => push(s, creation.t));
  const slotCount = new Map();
  for (const f of firstBuys) slotCount.set(f.slot, (slotCount.get(f.slot) || 0) + 1);
  firstBuys.filter(f => slotCount.get(f.slot) >= 2).sort(byOrder).forEach(f => push(f.sig, f.t));

  const covered = new Set();
  let lookups = 0, createLookup = null, cap = maxLookups, raised = false;
  for (const c of cands) {
    if (covered.has(c.sig)) continue;
    if (lookups >= cap && cap < raiseTo) { cap = raiseTo; raised = true; }
    if (lookups >= cap) { notes.push(`Only the first ${cap} transactions were checked against Jito's bundle records.`); break; }
    lookups++;
    let found;
    try { found = await deps.bundleOfTx(c.sig, c.t); } catch { found = undefined; failed++; }
    if (c.sig === createSig) createLookup = found === undefined ? 'failed' : found.id ? 'bundle' : 'none';
    if (!found?.id) continue;
    let b;
    try { b = await deps.bundleById(found.id); } catch { b = null; failed++; }
    if (!b || !Array.isArray(b.txs)) continue;
    b.txs.forEach(s => covered.add(s));
    const txs = [];
    for (const [index, sig] of b.txs.entries()) txs.push({ sig, index, ...(await actionOf(sig)) });
    const bySigner = new Map();
    for (const x of txs) if (x.signer) (bySigner.get(x.signer) || bySigner.set(x.signer, []).get(x.signer)).push(x);
    const sandwich = [...bySigner.values()].some(xs => xs.some(x => x.action === 'buy') && xs.some(x => x.action === 'sell'));
    bundles.push({ id: b.id, source: 'jito', slot: b.slot, tippers: b.tippers || [], txs, ...(sandwich ? { sandwich: true } : {}) });
    if (sandwich) continue;
    // only signers of this token's trades (or of the create) are linked: an 'other' transaction is
    // often the tip or fee transfer of a trading bot or a bundling service that serves many people
    const traders = [...bySigner.keys()].filter(s => bySigner.get(s).some(x => x.action !== 'other'));
    const anchor = txs.find(x => x.action === 'create')?.signer || traders[0];
    const first = s => bySigner.get(s).find(x => x.action !== 'other');
    const signers = traders;
    const createBundle = txs.some(x => x.action === 'create');
    for (const s of signers) {
      if (s === anchor) continue;
      const x = first(s), y = first(anchor);
      links.push({
        kind: 'bundle', level: 'proven', a: anchor, b: s, sig: x.sig, slot: b.slot, t: b.t ?? c.t ?? null,
        note: `Jito bundle ${b.id} (slot ${b.slot}) holds the ${y.action} transaction of ${anchor} at position ${y.index + 1} and the ${x.action} transaction of ${s} at position ${x.index + 1}` +
          ((b.tippers || []).length ? `; the tip was paid by ${b.tippers.join(', ')}` : '') + '. A bundle is sent as one unit by one party holding every signed transaction in it.',
        bundle: b.id, ...(createBundle ? { createBundle: true } : {}), ...((b.tippers || []).includes(s) ? { tipped: true } : {}),
        tippers: (b.tippers || []).slice(), tipAnchor: { sig: b.txs[0], slot: b.slot },
      });
    }
  }

  // no Jito record of the create: the transactions placed right after it in its block
  if (createSig && createLookup === 'none' && deps.blockSignatures) {
    let list = null;
    try { list = await deps.blockSignatures(creation.slot); } catch { list = null; }
    const i = list ? list.indexOf(createSig) : -1;
    if (i < 0) notes.push(list ? 'The create transaction was not found in its block\'s signature list.' : 'The create block could not be read, so the order of its transactions is unknown.');
    else {
      const run = [{ sig: createSig, index: i, signer: creation.creator, action: 'create' }];
      const inRun = new Set([creation.creator]);
      let fetched = 0;
      for (let j = i + 1; j < list.length && run.filter(x => x.action === 'buy').length < maxAdjacent; j++) {
        const sig = list[j];
        const rs = bySig.get(sig);
        if (rs?.length) {
          if (!rs.every(r => r.side === 'buy')) break;
          run.push({ sig, index: j, signer: rs[0].w, action: 'buy' });
          inRun.add(rs[0].w);
          continue;
        }
        if (fetched >= 3) break;
        fetched++;
        const x = await actionOf(sig);
        if (!x.signer || !inRun.has(x.signer)) break;
        run.push({ sig, index: j, ...x });
      }
      const buys = run.filter(x => x.action === 'buy' && x.signer !== creation.creator);
      if (buys.length) {
        bundles.push({ id: null, source: 'adjacent', slot: creation.slot, tippers: [], txs: run });
        const linked = new Set();
        for (const x of buys) {
          if (linked.has(x.signer)) continue;
          linked.add(x.signer);
          links.push({
            kind: 'adjacent', level: 'likely', a: creation.creator, b: x.signer, sig: x.sig, slot: creation.slot, t: creation.t,
            note: `In block ${creation.slot} the create transaction sits at position ${i + 1} and the buy of ${x.signer} at position ${x.index + 1}, with only the creator's transactions and other such buys between them. Jito has no record of a bundle, so this placement alone is likely, not proven.`,
          });
        }
      }
    }
  }
  return { bundles, links, lookups, createLookup, notes, records, failed, ...(raised ? { raised: true } : {}) };
}

// An adjacent placement becomes proven only when the same two wallets are also tied by a proven link of
// another kind (a likely link, or a shared funder, added to a likely placement is still likely: two
// likely ties do not make one proven tie).
export function gradeAdjacent(links) {
  const other = new Map();
  for (const l of links) if (l.kind !== 'adjacent' && l.level === 'proven') { const k = pairKey(l.a, l.b); (other.get(k) || other.set(k, []).get(k)).push(l.kind); }
  return links.map(l => {
    if (l.kind !== 'adjacent') return l;
    const kinds = [...new Set(other.get(pairKey(l.a, l.b)) || [])];
    if (kinds.length) return { ...l, level: 'proven', note: `${l.note} The two wallets are also tied by ${kinds.join(' and ')} (proven).` };
    return l;
  });
}

// Section: launch snipers

// A launch sniper is a bot that buys new tokens in the first seconds after their creation, whoever
// created them. It lands in the creator's block right after the create, and it can wrap a creator's
// create transaction, seen before it landed, in a Jito bundle of its own, paying the tip itself. So
// its place in the create bundle, or right after the create, says nothing about who controls it.
// sniperCheck reads the wallet's transactions before and after its buy of this token (up to `limit`
// each way), takes the other tokens it bought (its balance of a token rose in a transaction it
// signed), and asks when each was created, nearest in time first and at most maxLookups: a buy within
// launchSlots slots of the creation of a token made by another creator (neither this token's creator
// nor the wallet) is a launch buy. With launch buys of minLaunches or more different creators the
// wallet is a launch sniper. A wallet whose launch buys are all of one or two creators is not one: it
// can be the buyer wallet of an operator that launches tokens from several creator wallets (FAIL's
// bundle buyers bought three launches of one other creator, each in its create slot).
// Hardened (E6): a launch buy counts only when the launch's creator has no SOL tie to the wallet in the
// transactions read (one paid the other, or both signed one transaction) and is not one of tiedTo (the
// dev and the addresses that funded it), and the token had other buyers (a transaction right after
// its create, signed by neither the wallet nor its creator, in which the signer's balance of it rose;
// one read of the token's first transactions per launch). An operator can launch throwaway tokens
// from wallets it funds and buy them alone to look like a sniper, or with one helper wallet of its own
// beside it: so otherBuyers counts the distinct other buyers, and the wallet is a sniper only when at
// least one of its counted launches had 2 or more of them. sniperLoose: the wallet meets the rule
// without these tests; a link kept only because of them is likely, never proven.
// deps: { history(addr, { dir, sig, slot, limit }) -> { txs }, findCreation(mint) -> { slot, creator } | null }
// Returns { sniper, sniperLoose, creators, looseCreators, launches: [{ mint, creator, createSlot, buySlot,
// slots, sig, tied, otherBuyers }], lookups, txs, buys }. A failed read of the wallet's history throws:
// the caller treats the wallet as not checked; a failed read of a launch's first transactions leaves
// that launch out of the hardened count.
export const SNIPER_LAUNCH_SLOTS = 150;
export const SNIPER_MIN_LAUNCHES = 3;
export async function sniperCheck(w, { sig, slot, creator, mint, deps, limit = 40, maxLookups = 8, launchSlots = SNIPER_LAUNCH_SLOTS, minLaunches = SNIPER_MIN_LAUNCHES, tiedTo = new Set() }) {
  const before = await deps.history(w, { dir: 'before', sig, slot, limit });
  const after = await deps.history(w, { dir: 'after', sig, slot, limit });
  const txs = [...(before?.txs || []), ...(after?.txs || [])];
  const buys = new Map();
  for (const t of txs) {
    const msg = t?.transaction?.message;
    if (!msg || !msg.accountKeys.some(k => (k.pubkey ?? k) === w && k.signer)) continue;
    const pre = new Map();
    for (const x of t.meta?.preTokenBalances || []) if (x.owner === w) pre.set(x.accountIndex, +x.uiTokenAmount.amount);
    for (const x of t.meta?.postTokenBalances || []) {
      if (x.owner !== w || x.mint === mint || NOT_LAUNCHES.has(x.mint)) continue;
      if (!(+x.uiTokenAmount.amount > (pre.get(x.accountIndex) || 0))) continue;
      const e = buys.get(x.mint);
      if (!e || t.slot < e.slot) buys.set(x.mint, { mint: x.mint, slot: t.slot, sig: t.transaction.signatures[0] });
    }
  }
  const cands = [...buys.values()].sort((x, y) => Math.abs(x.slot - slot) - Math.abs(y.slot - slot) || (x.mint < y.mint ? -1 : 1));
  // a SOL tie between the wallet and another address in the transactions read
  const solTie = a => txs.some(t => {
    const keys = (t?.transaction?.message?.accountKeys || []).map(k => k.pubkey ?? k);
    const ia = keys.indexOf(w), ib = keys.indexOf(a);
    if (ia < 0 || ib < 0) return false;
    const sg = t.transaction.message.accountKeys;
    if (sg[ia]?.signer && sg[ib]?.signer) return true;
    const pre = t.meta?.preBalances || [], post = t.meta?.postBalances || [];
    const da = (post[ia] ?? 0) - (pre[ia] ?? 0), db = (post[ib] ?? 0) - (pre[ib] ?? 0);
    return (da < 0 && db > 0) || (da > 0 && db < 0);
  });
  const otherBuyersOf = async (m, cr) => {
    if (!deps.history || !cr.sig) return null;
    let h;
    try { h = await deps.history(m, { dir: 'after', sig: cr.sig, slot: cr.slot, limit: 8 }); } catch { return null; }
    const others = new Set();
    for (const t of h?.txs || []) {
      const p = (t?.transaction?.message?.accountKeys || []).find(k => k.signer);
      const signer = p ? (p.pubkey ?? p) : null;
      if (!signer || signer === w || signer === cr.creator) continue;
      const pre = (t.meta?.preTokenBalances || []).filter(b => b.owner === signer && b.mint === m).reduce((x, b) => x + +b.uiTokenAmount.amount, 0);
      const post = (t.meta?.postTokenBalances || []).filter(b => b.owner === signer && b.mint === m).reduce((x, b) => x + +b.uiTokenAmount.amount, 0);
      if (post > pre) others.add(signer);
    }
    return others.size;
  };
  const launches = [];
  const creators = new Set(), loose = new Set();
  let lookups = 0;
  for (const c of cands) {
    if (creators.size >= minLaunches || lookups >= maxLookups) break;
    lookups++;
    const cr = await deps.findCreation(c.mint);
    if (!cr || cr.creator === creator || cr.creator === w) continue;
    const d = c.slot - cr.slot;
    if (!(d >= 0 && d <= launchSlots)) continue;
    loose.add(cr.creator);
    const tied = tiedTo.has(cr.creator) || solTie(cr.creator);
    const otherBuyers = tied ? null : await otherBuyersOf(c.mint, cr);
    launches.push({ mint: c.mint, creator: cr.creator, createSlot: cr.slot, buySlot: c.slot, slots: d, sig: c.sig, tied, otherBuyers });
    if (!tied && otherBuyers >= 1) creators.add(cr.creator);
  }
  const crowded = launches.some(l => !l.tied && l.otherBuyers >= 2);
  return { sniper: creators.size >= minLaunches && crowded, sniperLoose: loose.size >= minLaunches, creators: creators.size, looseCreators: loose.size, launches, lookups, txs: txs.length, buys: buys.size };
}

// What the sniper checks change: a launch sniper's create bundle and adjacent links are dropped; when a
// sniper paid the tip of a create bundle, that bundle may have been put together by the sniper around
// transactions it saw, so the bundle's other links are likely only. checks: Map addr -> sniperCheck
// result, or null when the check could not be made (those links are dropped as unchecked).
// Returns { links, dropped: { sniper, unchecked }, downgraded }.
export function applySniperChecks(links, checks) {
  const isSniper = a => checks.get(a)?.sniper === true;
  // a sniper by the rule before its hardening (E6): its placements are kept, as likely only
  const looseOnly = a => !isSniper(a) && checks.get(a)?.sniperLoose === true;
  const tipSniper = a => isSniper(a) || looseOnly(a);
  const wrapped = new Set(links.filter(l => l.kind === 'bundle' && l.createBundle && l.tipped && tipSniper(l.b)).map(l => l.bundle));
  const sniperOf = new Map(links.filter(l => l.kind === 'bundle' && wrapped.has(l.bundle) && l.tipped && tipSniper(l.b)).map(l => [l.bundle, l.b]));
  const out = [];
  const dropped = { sniper: 0, unchecked: 0 };
  let downgraded = 0, hardened = 0;
  for (const l of links) {
    const checked = (l.kind === 'bundle' && l.createBundle) || l.kind === 'adjacent';
    if (!checked) { out.push(l); continue; }
    if (checks.has(l.b) && checks.get(l.b) == null) { dropped.unchecked++; continue; }
    if (isSniper(l.b)) { dropped.sniper++; continue; }
    if (looseOnly(l.b) && l.level === 'proven') {
      hardened++;
      out.push({ ...l, level: 'likely', note: `${l.note} ${l.b} bought other creators' tokens within a minute of their creation, but those launches were tied to it or to the dev, or had no other buyers, so it is not counted as a launch sniper; this placement is likely only.` });
      continue;
    }
    if (l.kind === 'bundle' && wrapped.has(l.bundle) && l.level === 'proven') {
      downgraded++;
      out.push({ ...l, level: 'likely', sameMoment: true, note: `${l.note} But ${sniperOf.get(l.bundle)} is a launch sniper that buys other creators' tokens within a minute of their creation, so the bundle may have been put together by that sniper around transactions it saw; it shows only that these transactions were sent at the same moment.` });
      continue;
    }
    out.push(l);
  }
  return { links: out, dropped, downgraded, hardened };
}

// Section: which links count

// A link counts only when neither of its wallets was very busy (busy(act) true) or unknown at that
// moment (a relayer or a service signs for many people): actOf(addr, sig) gives the activity measured
// at the link's transaction, or null when it could not be checked. exempt(addr): a wallet that is not
// checked (the creator: whoever holds its key launched the token, however busy that key is). A
// common_exit link also needs its exit address quiet when it received, by busyDest (an exit address
// is busy by every transaction it took part in, signed or not: a pool's vault never signs; actOf is
// asked with a third argument 'exit' so the caller can add who sent those transactions), and so does
// the receiver of SOL paid inside a sell (inSell, see sellPayLinks: a bot's or an app's fee wallet
// takes payments out of everyone's trades and never signs them) and the receiver of a token transfer
// that is neither traced nor a trader of this token (outsider: an address many people send tokens to,
// which signs nothing, must not join them).
// A bundle whose tip was paid by another wallet than the two it links is at most likely when that
// tipper was very busy, could not be checked, or is a launch sniper (isSniper): a bundling service or
// a bot puts other people's transactions into one bundle (downgraded counts them; the tipper is
// checked at the bundle's first transaction, l.tipAnchor). Returns { links, dropped, downgraded }:
// dropped.busy counts links one of whose wallets was busy, busyExit those whose exit address was,
// busyReceiver those whose receiver was.
// busyLoose(act): the busy rule before its hardening (E6); a link whose wallet is busy by it but not by
// busy is kept as likely only (hardened counts them), and a tipper busy by it still downgrades.
export function filterLinks(links, { actOf, busy, busyDest = busy, exempt = () => false, isSniper = () => false, busyLoose = busy }) {
  const dropped = { busy: 0, unknown: 0, busyExit: 0, busyReceiver: 0 };
  const quiet = { n: 0, spanSec: null };
  let downgraded = 0, hardened = 0;
  const kept = [];
  for (const l0 of links) {
    let l = l0;
    const xa = exempt(l.a) ? quiet : actOf(l.a, l.sig), xb = exempt(l.b) ? quiet : actOf(l.b, l.sig);
    if (xa == null || xb == null) { dropped.unknown++; continue; }
    if (busy(xa) || busy(xb)) { dropped.busy++; continue; }
    const loose = [[l.a, xa], [l.b, xb]].filter(([, x]) => busyLoose(x));
    if (loose.length && l.level === 'proven') {
      hardened++;
      l = { ...l, level: 'likely', note: `${l.note} ${listOf(loose.map(([a, x]) => `${a} made ${fmtN(x.n)} transactions in ${dur(x.spanSec)}`))}, but most of ${loose.length === 1 ? 'its own' : 'their own'} moved no value beyond the fee, so ${loose.length === 1 ? 'it is' : 'they are'} not counted as very busy; this link is likely only.` };
    }
    if ((l.inSell || l.outsider) && busyDest(xb)) { dropped.busyReceiver++; continue; }
    if (l.kind === 'common_exit') {
      const xd = actOf(l.dest, l.destSig, 'exit');
      if (xd == null) { dropped.unknown++; continue; }
      if (busyDest(xd)) { dropped.busyExit++; continue; }
    }
    if (l.kind === 'bundle' && l.level === 'proven' && l.tipAnchor) {
      const why = [];
      for (const tp of l.tippers || []) {
        if (tp === l.a || tp === l.b || exempt(tp)) continue;
        const xt = actOf(tp, l.tipAnchor.sig);
        if (isSniper(tp)) why.push(`${tp} is a launch sniper that buys other creators' tokens within a minute of their creation`);
        else if (xt == null) why.push(`the activity of ${tp} could not be checked`);
        else if (busy(xt) || busyLoose(xt)) why.push(`${tp} was a very busy address at that moment (${fmtN(xt.n)} transactions in ${dur(xt.spanSec)})`);
      }
      if (why.length) {
        downgraded++;
        kept.push({ ...l, level: 'likely', sameMoment: true, note: `${l.note} But ${why.join(', and ')}: a bundling service or a bot can put other people's transactions into one bundle, so the bundle shows only that these transactions were sent at the same moment.` });
        continue;
      }
    }
    kept.push(l);
  }
  return { links: kept, dropped, downgraded, hardened };
}
const listOf = xs => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);

// Section: exits, trading in step, fee shares

// Where traced wallets sent their SOL. sweeps: Map w -> traceSweep result (or the dev's traceRange
// result), whose outs are { to, sol, time, sig, slot, dest, destSig, destSlot, destTime, relays }; an
// out that sums several transfers to one address (see followOuts) also has count, totalSol and
// transfers [{ sig, slot, time, sol }]; an out made after the wallet created another token has
// afterLaunch ({ mint, sig, time }), which the note names.
// lastSellOf(w): the time of w's last sell of this token, null when it sold none in the window; a
// sweep starts at the last sell, but the dev's range covers the whole window, so each note says when
// the transfer came (left out, the transfer is taken to follow the last sell).
// - sol_transfer: a wallet sent at least minSol in all (straight or through relays) to another wallet
//   that traded this token or is traced. Likely: one wallet paying another is a tie, not proof of one
//   owner.
// - common_exit: two or more traced wallets sent SOL to the same address (one that did not trade this
//   token) within `window` seconds of the first such transfer, each transfer at least minSol. Likely;
//   proven between the wallets whose transfers landed in one slot when three or more did (three or more
//   transfers from different wallets into one address in one slot need one party holding every key, so
//   there a transfer of sameSlotMinSol or more counts): each is linked to the first of its slot, and the
//   first of each slot to the first sender overall (likely). The address must not be a busy one (an
//   exchange hot wallet takes deposits from everyone): each link carries dest, destSig and destSlot so
//   the investigation can check it; skip(addr) leaves addresses out. A pair is linked once per address
//   (the first time; clusters counts how many windows they shared). A transfer the receiver itself
//   signed (toSigned) is no exit and no sol_transfer: the sender and the receiver signed one
//   transaction, a joint buy or a payment between co-signers, which the cosign rule reads.
export const EXIT_WINDOW = 600;
export const MIN_EXIT_SOL = 0.1;
export const SAME_SLOT_MIN_SOL = 0.01;
// how far apart two transfers came: "in the same second", "12 s apart", "3 min apart"
export const apart = sec => (sec < 1 ? 'in the same second' : `${dur(sec)} apart`);

export function exitLinks(sweeps, { isTraced, isTrader = () => false, skip = () => false, window = EXIT_WINDOW, minSol = MIN_EXIT_SOL, sameSlotMinSol = SAME_SLOT_MIN_SOL, lastSellOf = () => undefined } = {}) {
  const links = [];
  const byDest = new Map();
  // when a transfer came, against the sender's last sell: 'after', 'before' (with how long), 'nosell'
  const timing = (w, time) => {
    const ls = lastSellOf(w);
    if (ls === undefined) return { at: 'after' };
    if (ls === null) return { at: 'nosell' };
    return time >= ls ? { at: 'after' } : { at: 'before', sec: ls - time };
  };
  const lead = (w, tm, many) => (tm.at === 'after' ? `After its last sell ${w}` : tm.at === 'before' ? `${many ? 'Starting ' : ''}${dur(tm.sec)} before its last sell, ${w}` : `${w}, which sold none of this token in the window,`);
  let order = 0;
  for (const [w, sw] of [...sweeps.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    for (const o of sw?.outs || []) {
      const dest = o.dest || o.to;
      if (!dest || dest === w || skip(dest)) continue;
      const relayed = (o.relays || []).length > 0;
      const many = !relayed && Array.isArray(o.transfers) && o.transfers.length > 1;
      // transfers the receiver signed are left out (see toSigned above)
      const signedTo = many ? o.transfers.filter(p => p.toSigned) : o.toSigned ? [o] : [];
      const total = (many ? (o.totalSol ?? o.sol) : o.sol) - signedTo.reduce((a, p) => a + (p.sol || 0), 0);
      const n = (many ? (o.count ?? o.transfers.length) : 1) - signedTo.length;
      const via = relayed ? ` through ${o.relays.length} relay wallet${o.relays.length > 1 ? 's' : ''}` : '';
      if (isTraced(dest) || isTrader(dest)) {
        if (n < 1 || !(total >= minSol)) continue;
        const tm = timing(w, o.time);
        links.push({ kind: 'sol_transfer', level: 'likely', a: w, b: dest, sig: o.sig, slot: o.slot ?? null, t: o.time,
          note: `${lead(w, tm, n > 1)} sent ${round4(total)} SOL${n > 1 ? ` in ${n} transfers` : ''} to ${dest}${via}, a wallet that also traded this token.${o.afterLaunch ? ` ${n > 1 ? 'These transfers' : 'The transfer'} came after ${w} created another token, ${o.afterLaunch.mint}.` : ''} One wallet paying another ties them, but alone does not prove one owner.`,
          sol: total, timing: tm.at, ...(via ? { destSig: o.destSig } : {}), ...(n > 1 ? { sigs: o.transfers.slice(0, 10).map(p => p.sig), count: n } : {}) });
        continue;
      }
      // one event per transfer into the address (a relayed out is one transfer that reached it later)
      const parts = many ? o.transfers.map(p => ({ sig: p.sig, slot: p.slot ?? null, t: p.time, sol: p.sol, destSig: p.sig, destSlot: p.slot ?? null, destTime: p.time, toSigned: !!p.toSigned }))
        : [{ sig: o.sig, slot: o.slot ?? null, t: o.time, sol: o.sol, destSig: o.destSig || o.sig, destSlot: o.destSlot ?? o.slot ?? null, destTime: o.destTime ?? o.time, toSigned: !!o.toSigned }];
      for (const p of parts) {
        if (!(p.sol >= sameSlotMinSol) || p.toSigned) continue;
        (byDest.get(dest) || byDest.set(dest, []).get(dest)).push({ w, ...p, tm: timing(w, p.t), big: p.sol >= minSol, i: order++ });
      }
    }
  }
  const whenText = (x, y) => {
    const odd = [x, y].filter(e => e.tm.at !== 'after');
    const verb = x.big && y.big ? 'both sent their SOL to' : 'both sent SOL to';
    if (!odd.length) return { verb, tail: ' after selling' };
    return { verb: 'both sent SOL to', tail: `; ${odd.map(e => (e.tm.at === 'before' ? `the transfer of ${e.w} came ${dur(e.tm.sec)} before its last sell` : `${e.w} sold none of this token in the window`)).join(', and ')}` };
  };
  // the amounts go right after the address, so they never read as the amounts of a clause about one
  // wallet's sells ("; X sold none of this token in the window (2 and 3 SOL)")
  const sentTo = (wt, dest, amounts) => (wt.tail.startsWith(';') ? `${wt.verb} ${dest} (${amounts})${wt.tail}` : `${wt.verb} ${dest}${wt.tail} (${amounts})`);
  const byTime = (a, b) => a.destTime - b.destTime || (a.destSlot ?? 0) - (b.destSlot ?? 0) || (a.w < b.w ? -1 : a.w > b.w ? 1 : 0) || a.i - b.i;
  for (const [dest, all] of [...byDest.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    if (new Set(all.map(e => e.w)).size < 2) continue;
    all.sort(byTime);
    const evs = all.filter(e => e.big);
    // slots that received transfers from three or more traced wallets: the first transfer of each wallet
    // in the slot, the wallets with a transfer of minSol or more first
    const bySlot = new Map();
    for (const e of all) {
      if (e.destSlot == null) continue;
      const m = bySlot.get(e.destSlot) || bySlot.set(e.destSlot, new Map()).get(e.destSlot);
      if (!m.has(e.w)) m.set(e.w, e);
    }
    const slotGroups = [...bySlot.entries()].filter(([, m]) => m.size >= 3).sort((a, b) => a[0] - b[0])
      .map(([slot, m]) => ({ slot, list: [...m.values()].sort((a, b) => (b.big - a.big) || byTime(a, b)) }));
    // clusters of the transfers of minSol or more: no more than `window` seconds after the cluster's first one
    const clusters = [];
    for (const e of evs) { const c = clusters.at(-1); if (c && e.destTime - c[0].destTime <= window) c.push(e); else clusters.push([e]); }
    const proven = new Set();
    // likely links of this address, once per pair (k -> link, with how many clusters the pair shared)
    const likelyOf = new Map();
    for (const { slot, list } of slotGroups) {
      const head = list[0];
      const senders = new Set(all.filter(e => Math.abs(e.destTime - head.destTime) <= window).map(e => e.w)).size;
      for (const e of list.slice(1)) {
        const k = pairKey(head.w, e.w);
        if (proven.has(k)) continue;
        proven.add(k);
        const wt = whenText(head, e);
        links.push({ kind: 'common_exit', level: 'proven', a: head.w, b: e.w, sig: e.sig, slot: e.slot, t: e.t,
          note: `${head.w} and ${e.w} ${sentTo(wt, dest, `${round4(head.sol)} and ${round4(e.sol)} SOL`)}. ${list.length} traced wallets sent SOL to that address in the same slot ${slot}, which needs one party holding every key.`,
          dest, destSig: e.destSig, destSlot: slot, anchorSig: head.sig, senders, sameSlot: list.length });
      }
    }
    for (const c of clusters) {
      const first = new Map();
      for (const e of c) if (!first.has(e.w)) first.set(e.w, e);
      const xs = [...first.values()];
      if (xs.length < 2) continue;
      // wallets already tied in one slot inside this cluster's time span, with the first of their slot
      const done = new Set(), together = new Set();
      const t0 = c[0].destTime, t1 = c.at(-1).destTime;
      for (const g of slotGroups) {
        if (!(g.list[0].destTime >= t0 && g.list[0].destTime <= t1 && c.some(e => e.destSlot === g.slot))) continue;
        for (const e of g.list.slice(1)) { done.add(pairKey(g.list[0].w, e.w)); together.add(e.w); }
      }
      const anchor = xs[0];
      for (const e of xs.slice(1)) {
        if (together.has(e.w)) continue;
        const k = pairKey(anchor.w, e.w);
        if (done.has(k) || proven.has(k)) continue;
        done.add(k);
        if (likelyOf.has(k)) { likelyOf.get(k).clusters++; continue; }
        const wt = whenText(anchor, e);
        const l = { kind: 'common_exit', level: 'likely', a: anchor.w, b: e.w, sig: e.sig, slot: e.slot, t: e.t,
          note: `${anchor.w} and ${e.w} ${sentTo(wt, dest, `${round4(anchor.sol)} and ${round4(e.sol)} SOL, ${apart(Math.abs(e.destTime - anchor.destTime))}`)}, together with ${xs.length - 2 > 0 ? `${xs.length - 2} other traced wallet${xs.length - 2 > 1 ? 's' : ''}` : 'no other traced wallet'} within ${dur(window)}. The address is not a busy one, so this is not an exchange taking deposits from many people.`,
          dest, destSig: e.destSig, destSlot: e.destSlot, anchorSig: anchor.sig, senders: xs.length, clusters: 1 };
        likelyOf.set(k, l);
        links.push(l);
      }
    }
  }
  return links;
}
const round4 = x => Math.round(x * 1e4) / 1e4;

// lockstep: two wallets that traded this token in the same slots, on the same side, again and again:
// at least `min` shared trade slots, covering at least `share` of the trade slots of each. A tool that
// trades several wallets at once does that; copy traders usually land a slot or more after the wallet
// they follow. Likely. Only pairs with a traced wallet count, and wallets that exclude(w) accepts
// (bot-like, labelled) never do.
export const LOCKSTEP_MIN = 8;
export const LOCKSTEP_SHARE = 0.8;
export function lockstepPairs(rows, { isTraced, exclude = () => false, min = LOCKSTEP_MIN, share = LOCKSTEP_SHARE } = {}) {
  const ev = new Map();
  for (const r of rows) {
    const k = `${r.slot}|${r.side}`;
    let m = ev.get(r.w);
    if (!m) ev.set(r.w, m = new Map());
    if (!m.has(k)) m.set(k, r);
  }
  const ok = w => ev.get(w).size >= min && !exclude(w);
  const bySlot = new Map();
  for (const w of ev.keys()) { if (!ok(w)) continue; for (const k of ev.get(w).keys()) (bySlot.get(k) || bySlot.set(k, []).get(k)).push(w); }
  const out = [], done = new Set();
  for (const a of [...ev.keys()].filter(w => isTraced(w) && ok(w)).sort()) {
    const ma = ev.get(a);
    const cnt = new Map();
    for (const k of ma.keys()) for (const b of bySlot.get(k) || []) if (b !== a) cnt.set(b, (cnt.get(b) || 0) + 1);
    for (const [b, n] of [...cnt.entries()].sort((x, y) => (x[0] < y[0] ? -1 : 1))) {
      const mb = ev.get(b);
      if (n < min || n < share * Math.max(ma.size, mb.size)) continue;
      const key = a < b ? `${a}|${b}` : `${b}|${a}`;
      if (done.has(key)) continue;
      done.add(key);
      const [x, y] = a < b ? [a, b] : [b, a];
      const mx = ev.get(x), my = ev.get(y);
      const shared = [...mx.keys()].filter(k => my.has(k)).map(k => mx.get(k)).sort((p, q) => p.slot - q.slot || (p.sig < q.sig ? -1 : 1));
      const f = shared[0];
      out.push({ kind: 'lockstep', level: 'likely', a: x, b: y, sig: f.sig, slot: f.slot, t: f.t, shared: n, na: mx.size, nb: my.size,
        note: `${x} and ${y} traded this token in the same slots on the same side ${n} times: ${n} of the ${mx.size} trade slots of ${x} and ${n} of the ${my.size} of ${y}. A tool that trades several wallets at once does this; copy traders usually land a slot or more later.` });
    }
  }
  return out;
}

// pump.fun fee sharing: the creator signed a configuration that pays a share of this token's creator
// fees to another address. Proven: only the creator's key can sign it, and it sends the creator's own
// income to that address. shares: [{ addr, bps, sig, slot, time }] from feeSharesOf (trace.mjs).
export function feeShareLinks(dev, shares) {
  const by = new Map();
  for (const s of shares) if (s.addr !== dev && s.bps > 0) by.set(s.addr, s); // the latest setting wins
  return [...by.values()].map(s => ({
    kind: 'fee_share', level: 'proven', a: dev, b: s.addr, sig: s.sig, slot: s.slot, t: s.time, bps: s.bps,
    note: `${dev} signed a pump.fun fee sharing update that pays ${s.bps / 100}% of this token's creator fees to ${s.addr}. Only the creator's key can sign it.`,
  }));
}

// Section: bundles of trades of any pump.fun token (cross-token)

// The pump.fun bonding curve program and the PumpSwap pool program: a transaction that runs either of
// them is a pump.fun trade or create, of this token or any other.
export const PUMP_PROGRAMS = new Set(['6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P', 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA']);
const CREATE_IX = /^Program log: Instruction: Create(?:V2)?$/;
// What a transaction did on pump.fun: { signer, action: 'create' | 'buy' | 'sell', mint } for its first
// signer (the fee payer), or null when it ran no pump.fun program or moved no token of its signer. A
// create names the mint it created (a signer of the create whose token balance appears in it).
export function pumpTrade(t) {
  const msg = t?.transaction?.message;
  if (!msg || t.meta?.err) return null;
  const logs = t.meta?.logMessages || [];
  const ran = logs.some(l => { const m = /^Program (\w+) invoke \[\d+\]$/.exec(l); return m && PUMP_PROGRAMS.has(m[1]); }) ||
    msg.accountKeys.some(k => PUMP_PROGRAMS.has(k.pubkey ?? k));
  if (!ran) return null;
  const signers = msg.accountKeys.filter(k => k.signer).map(k => k.pubkey ?? k);
  const signer = signers[0] || null;
  if (!signer) return null;
  const post = t.meta?.postTokenBalances || [], pre = t.meta?.preTokenBalances || [];
  if (logs.some(l => CREATE_IX.test(l))) {
    const created = signers.find(s => s !== signer && post.some(b => b.mint === s)) || post.find(b => !pre.some(p => p.mint === b.mint) && !NOT_LAUNCHES.has(b.mint))?.mint || null;
    if (created) return { signer, action: 'create', mint: created };
  }
  // the signer's own change of each token other than SOL and dollar stablecoins
  const ch = new Map();
  for (const b of pre) if (b.owner === signer && !NOT_LAUNCHES.has(b.mint)) ch.set(b.mint, (ch.get(b.mint) || 0) - +b.uiTokenAmount.amount);
  for (const b of post) if (b.owner === signer && !NOT_LAUNCHES.has(b.mint)) ch.set(b.mint, (ch.get(b.mint) || 0) + +b.uiTokenAmount.amount);
  const moved = [...ch.entries()].filter(([, d]) => d !== 0).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]) || (a[0] < b[0] ? -1 : 1))[0];
  if (!moved) return null;
  return { signer, action: moved[1] > 0 ? 'buy' : 'sell', mint: moved[0] };
}

// Jito bundles of transactions the case already holds, of any token: the cosign transactions already
// read, and the sells of slots where 2 or more traced wallets sold this token (cands, in that order,
// [{ sig, t }]), up to maxLookups questions; a transaction already in a bundle found is not asked
// again (covered). In each bundle found, every transaction is read and is a trade when it ran a
// pump.fun program (pumpTrade): a buy, a sell or a create of any pump.fun token. The signers of 2 or
// more distinct trade transactions are linked (proven), as in findBundles: a bundle in which one signer
// both bought and sold one token is a sandwich and links nobody, and only signers that are traced
// (isTraced) or traded this token (isTrader) are linked, each pair with at least one traced wallet. The
// bundles keep crossToken: true, otherMint (a token other than this one traded in it, or null) and
// createOf (the token whose create it holds, when that is another token). The tip checks, the busy
// checks and the sniper checks of the investigation apply to the links as to any bundle link.
// deps: { bundleOfTx(sig, t), bundleById(id), fetchTx(sig) }. Returns { bundles, links, lookups,
// candidates, capped, reads, failed }.
export const MAX_CROSS_LOOKUPS = 30;
export async function crossTokenBundles({ cands, mint, isTraced, isTrader = () => false, deps, covered = new Set(), maxLookups = MAX_CROSS_LOOKUPS }) {
  const bundles = [], links = [];
  const seen = new Set(covered), ids = new Set();
  let lookups = 0, reads = 0, failed = 0, capped = false;
  const list = [];
  for (const c of cands) if (c?.sig && !list.some(x => x.sig === c.sig)) list.push(c);
  // the lookups are shared between the kinds of candidates (cand.kind: cosign transactions, sells in a
  // counted crash event, other slot sells), taken in turn, so one kind never uses them all; inside a
  // kind, candidates with first: true come first, then the given order
  const kinds = [...new Set(list.map(c => c.kind ?? ''))];
  const queues = kinds.map(k => list.filter(c => (c.kind ?? '') === k).map((c, i) => ({ c, i })).sort((x, y) => (y.c.first === true) - (x.c.first === true) || x.i - y.i).map(x => x.c));
  const order = [];
  for (let i = 0; queues.some(q => i < q.length); i++) for (const q of queues) if (i < q.length) order.push(q[i]);
  const asked = {};
  for (const c of order) {
    if (seen.has(c.sig)) continue;
    if (lookups >= maxLookups) { capped = true; break; }
    asked[c.kind ?? 'other'] = (asked[c.kind ?? 'other'] || 0) + 1;
    lookups++;
    let found;
    try { found = await deps.bundleOfTx(c.sig, c.t); } catch { found = undefined; failed++; }
    seen.add(c.sig);
    if (!found?.id || ids.has(found.id)) continue;
    ids.add(found.id);
    let b;
    try { b = await deps.bundleById(found.id); } catch { b = null; failed++; }
    if (!b || !Array.isArray(b.txs)) continue;
    b.txs.forEach(s => seen.add(s));
    const txs = [];
    for (const [index, sig] of b.txs.entries()) {
      let t = null;
      reads++;
      try { t = await deps.fetchTx(sig); } catch { t = null; failed++; }
      const p = t ? pumpTrade(t) : null;
      const signer = p?.signer || (t?.transaction?.message?.accountKeys?.find(k => k.signer)?.pubkey ?? null);
      txs.push({ sig, index, signer, action: p ? p.action : 'other', ...(p ? { mint: p.mint } : {}), pays: t ? systemTransfers(t) : [] });
    }
    // SOL moved between two signers inside the bundle (a System transfer): the pair is tied by money,
    // not only by the moment
    const pairs = new Set(txs.flatMap(x => (x.pays || []).flatMap(q => [`${q.from}|${q.to}`, `${q.to}|${q.from}`])));
    const paid = (a, b2) => pairs.has(`${a}|${b2}`);
    for (const x of txs) delete x.pays;
    const trades = txs.filter(x => x.action !== 'other' && x.signer);
    const bySigner = new Map();
    for (const x of trades) (bySigner.get(x.signer) || bySigner.set(x.signer, []).get(x.signer)).push(x);
    const relevant = [...bySigner.keys()].filter(s => isTraced(s) || isTrader(s));
    if (relevant.length < 2 || !relevant.some(isTraced)) continue;
    const sandwich = [...bySigner.values()].some(xs => xs.some(x => x.action === 'buy' && xs.some(y => y.action === 'sell' && y.mint === x.mint)));
    const otherMint = trades.find(x => x.mint && x.mint !== mint)?.mint || null;
    const createOf = trades.find(x => x.action === 'create' && x.mint && x.mint !== mint)?.mint || null;
    bundles.push({ id: b.id, source: 'jito', slot: b.slot, tippers: b.tippers || [], txs, crossToken: true, otherMint, ...(createOf ? { createOf } : {}), ...(sandwich ? { sandwich: true } : {}) });
    if (sandwich || trades.length < 2) continue;
    // one token bought by one signer and sold by another in the bundle: a searcher can put other
    // people's trades around its own (a sandwich run from two wallets, a back-run behind a victim's
    // sell), so the bundle shows only the moment
    const opposite = trades.some(x => x.action === 'buy' && trades.some(y => y.action === 'sell' && y.mint === x.mint && y.signer !== x.signer));
    // another token's create in the bundle, tipped by a wallet that is not its creator: a launch sniper
    // can wrap another creator's create in its own bundle
    const creator = createOf ? trades.find(x => x.action === 'create' && x.mint === createOf)?.signer || null : null;
    const wrappedCreate = !!createOf && (b.tippers || []).length > 0 && !(b.tippers || []).includes(creator);
    const anchor = relevant.find(isTraced);
    const y = bySigner.get(anchor)[0];
    const what = x => `pump.fun ${x.action} of ${x.mint === mint ? 'this token' : `token ${x.mint}`}`;
    for (const s of relevant) {
      if (s === anchor) continue;
      const x = bySigner.get(s)[0];
      const moneyTie = paid(anchor, s);
      const weak = (opposite || wrappedCreate) && !moneyTie;
      const but = !weak ? '' : opposite
        ? ` But in this bundle one wallet bought a token and another wallet sold it: a searcher can put other people's trades around its own, so the bundle shows only that these transactions were sent at the same moment.`
        : ` But the tip was paid by ${b.tippers.join(', ')}, not by ${creator || 'the creator'} that created token ${createOf}: a launch sniper can put another creator's create transaction into its own bundle, so the bundle shows only that these transactions were sent at the same moment.`;
      links.push({
        kind: 'bundle', level: weak ? 'likely' : 'proven', a: anchor, b: s, sig: x.sig, slot: b.slot, t: b.t ?? c.t ?? null,
        note: `Jito bundle ${b.id} (slot ${b.slot}) holds the ${what(y)} by ${anchor} at position ${y.index + 1} and the ${what(x)} by ${s} at position ${x.index + 1}` +
          ((b.tippers || []).length ? `; the tip was paid by ${b.tippers.join(', ')}` : '') + '. A bundle is sent as one unit by one party holding every signed transaction in it.' +
          (createOf ? ` The bundle holds the create transaction of token ${createOf}.` : '') + but,
        bundle: b.id, crossToken: true, otherMint, ...(createOf ? { createOf } : {}), ...((b.tippers || []).includes(s) ? { tipped: true } : {}),
        ...(weak ? { sameMoment: true } : {}),
        tippers: (b.tippers || []).slice(), tipAnchor: { sig: b.txs[0], slot: b.slot },
      });
    }
  }
  return { bundles, links, lookups, candidates: list.filter(c => !covered.has(c.sig)).length, capped, reads, failed, asked };
}

// Section: where the tokens of a seller that sold more than it bought came from

// The plain transfers of this token into `to` in the given records, summed per sender (no floor per
// transfer): Map sender -> { tok, sig (the first), slot, t, signed (the sender signed every one) }.
// A transfer in a swap (swapLike) or one a program made (not plainTransfer) is not counted.
export function inflowsBySender(records, to) {
  const out = new Map();
  for (const r of records.slice().sort(byOrder)) {
    if (!r?.tok || !(r.tok[to] > 0) || !plainTransfer(r)) continue;
    const senders = Object.keys(r.tok).filter(o => o !== to && r.tok[o] < 0);
    const many = senders.length > 1 && Object.keys(r.tok).filter(o => r.tok[o] > 0).length > 1;
    for (const s of senders) {
      const moved = many && Array.isArray(r.xfers) ? Math.min(-r.tok[s], r.tok[to], r.xfers.filter(x => x.from === s && x.to === to).reduce((a, x) => a + x.tok, 0)) : Math.min(-r.tok[s], r.tok[to]);
      if (!(moved > 0)) continue;
      const e = out.get(s);
      const signed = r.signers.includes(s);
      if (e) { e.tok += moved; e.count++; e.signed = e.signed && signed; continue; }
      out.set(s, { from: s, to, tok: moved, first: moved, count: 1, sig: r.sig, slot: r.slot, t: r.t, signed });
    }
  }
  return out;
}

// Sellers that sold more of this token than they bought: the history of the token account each sold
// from is read back from its last sell (up to readsPerSeller transactions in all: firstHop of them on
// the seller's own account; when that read did not reach the start of the account and what it found
// is under the excess, up to secondRead more, read on from where it stopped when it reached the first
// sell, else from the first sell; the rest on the accounts of up to 2 senders that never traded this
// token, one hop further back), and the plain transfers into it are summed per sender. A buy of this
// token through another program (a swap the trade feed did not book to the seller: its signature is
// not among the seller's buy rows) is counted apart in swapIn, so it is never read as a transfer and
// it cuts the excess (see oversoldOf). Returns per seller { w, excess, hops: [{ from, to, tok, first,
// sig, slot, t, signed, hop, trader }], swapIn: { tok, n, sig } | null, reads, complete } and the
// records read. complete: the reads on the seller's own account reached its start with no gap. deps:
// { tokenAccountOf(w, row) -> address | null (the account w sold from in that sell),
// accountHistory(account, { sig, slot, limit }) -> { txs, exhausted } }. isTrader(addr): the address
// traded this token (a trading sender is not followed further).
export const ORIGIN_READS = 30;
export const ORIGIN_FIRST_HOP = 20;
export const ORIGIN_SECOND_READ = 10;
export async function tokenOrigins({ sellers, rows, mint, isTrader = () => false, deps, readsPerSeller = ORIGIN_READS, firstHop = ORIGIN_FIRST_HOP, secondRead = ORIGIN_SECOND_READ }) {
  const out = [], records = [];
  let failed = 0;
  for (const s of sellers) {
    const own = rows.filter(r => r.w === s.w && r.side === 'sell').sort((a, b) => b.t - a.t || (b.slot ?? 0) - (a.slot ?? 0));
    const booked = new Set(rows.filter(r => r.w === s.w && r.side === 'buy').map(r => r.sig));
    const last = own[0];
    const res = { w: s.w, excess: s.excess, hops: [], swapIn: null, reads: 0, complete: false };
    out.push(res);
    if (!last) continue;
    const seenSigs = new Set();
    const acctOf = new Map();
    const readInto = async (owner, anchorRow, limit, hop) => {
      let acct = acctOf.get(owner) ?? null;
      if (!acctOf.has(owner)) {
        try { acct = await deps.tokenAccountOf(owner, anchorRow); } catch { acct = null; failed++; }
        acctOf.set(owner, acct);
      }
      if (!acct || limit <= 0) return { found: new Map(), exhausted: false, oldest: null, sigs: new Set() };
      let h = null;
      try { h = await deps.accountHistory(acct, { sig: anchorRow.sig, slot: anchorRow.slot, limit }); } catch { h = null; failed++; }
      const txs = h?.txs || [];
      res.reads += txs.length;
      const sigs = new Set(txs.map(t => t?.transaction?.signatures?.[0]).filter(Boolean));
      const recs = txs.map(t => txRecord(t, mint)).filter(Boolean).filter(r => !seenSigs.has(`${owner}|${r.sig}`));
      for (const r of recs) seenSigs.add(`${owner}|${r.sig}`);
      records.push(...recs);
      const found = inflowsBySender(recs, owner);
      for (const x of found.values()) res.hops.push({ from: x.from, to: owner, tok: x.tok, first: x.first, sig: x.sig, slot: x.slot, t: x.t, signed: x.signed, count: x.count, hop, trader: isTrader(x.from) });
      if (hop === 1) {
        // the seller's balance rose in a transaction that is no plain transfer and no buy the feed booked
        // to it: a buy through another program
        for (const r of recs) {
          if (!(r.tok?.[owner] > 0) || plainTransfer(r) || booked.has(r.sig)) continue;
          res.swapIn = res.swapIn || { tok: 0, n: 0, sig: r.sig };
          res.swapIn.tok += r.tok[owner]; res.swapIn.n++;
        }
      }
      const o = txs.at(-1);
      return { found, exhausted: !!h?.exhausted, oldest: o ? { sig: o.transaction?.signatures?.[0], slot: o.slot } : null, sigs };
    };
    const first = await readInto(s.w, last, Math.min(firstHop, readsPerSeller), 1);
    res.complete = first.exhausted;
    const foundTok = () => res.hops.filter(h => h.hop === 1).reduce((a, h) => a + h.tok, 0) + (res.swapIn?.tok || 0);
    if (!first.exhausted && foundTok() < (s.excess || 0) && readsPerSeller - res.reads > 0 && secondRead > 0) {
      const firstSell = own.at(-1);
      const reached = first.sigs.has(firstSell.sig);
      const anchor = reached && first.oldest?.sig ? { sig: first.oldest.sig, slot: first.oldest.slot, w: s.w } : firstSell;
      const second = await readInto(s.w, anchor, Math.min(secondRead, readsPerSeller - res.reads), 1);
      res.complete = !!(second.exhausted && reached);
    }
    // the senders that never traded this token, biggest first: whose tokens they passed on
    const firstHops = new Map();
    for (const h of res.hops) if (h.hop === 1) { const e = firstHops.get(h.from); if (!e || h.tok > e.tok) firstHops.set(h.from, h); }
    const quiet = [...firstHops.values()].filter(x => !isTrader(x.from)).sort((a, b) => b.tok - a.tok || (a.from < b.from ? -1 : 1)).slice(0, 2);
    let left = readsPerSeller - res.reads;
    for (const [i, q] of quiet.entries()) {
      if (left <= 0) break;
      const per = Math.max(1, Math.floor(left / (quiet.length - i)));
      await readInto(q.from, { sig: q.sig, slot: q.slot, w: q.from }, per, 2);
      left = readsPerSeller - res.reads;
    }
  }
  return { origins: out, records, failed };
}
