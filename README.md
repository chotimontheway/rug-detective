# Rug Detective

**An agent that investigates Solana token crashes and shows who was behind them, with a transaction for every claim.**

Paste a token address. Rug Detective pulls every trade from the CoinGecko API, including the trades CoinGecko hides by default, traces on Solana who paid for the dev wallet, the launch buyers and the dump sellers, follows the SOL back out after the crash, and reports only what the chain proves. Each finding carries its evidence level (proven, likely, context) and links to the transactions behind it. It can also run on its own: in watch mode it finds new pump.fun tokens that just crashed and opens a case for each.

Built for the Long Tail hackathon (AI Agents track).

**Live demo:** https://rug-detective-weld.vercel.app (paste any Solana token address; a fresh investigation takes about 2 minutes, saved cases open at once; watch mode runs there every 4 hours and adds the crashed tokens it finds to the home page)

| | |
|---|---|
| ![Case overview: verdict, key numbers and the market cap chart with numbered events](docs/screenshots/case-overview.png) | ![Findings, each with its evidence level and transaction links](docs/screenshots/findings.png) |
| ![Money flow of the operator group: SOL funded, earned and sent back per wallet role](docs/screenshots/money-flow.png) | ![Home page with two shipped cases: a proven rug and a crash with no linked operator](docs/screenshots/home.png) |

## A real case: pup

pup (`FyGDTJSS1U6F3kgiAxZZAppF1XyzoByg4gTPMcADpump`) launched on pump.fun on 2026-12-02 at 16:59:33 UTC, reached a $770k market cap at 17:38 and lost 99.8% at 17:50:09. From the mint address alone, the agent found:

- The dev wallet `Himcqf2Y1CBLbuMWRJNf9XCC2jPht1YrX9Jw5uvyXh2N` was paid 24.73 SOL by `Df8CJQR7fUTYAQSQwtsgUDs5b6JWNULzwhJJXDCJkdya` through one pass-through relay, 93 s before it created the token.
- 174 of the 272 traced wallets were funded by the same address, every one through a relay, 60 of them within a single minute before launch. Net of their own sells they held up to 54% of the supply at once before the token left the bonding curve.
- At 17:50:09, 75 wallets sold 15.2% of the supply for 298.3 SOL in the same second; 64 of them belong to the group. CoinGecko flags 58 of those 86 sells as anomalous, so they only appear with `include_anomalous=true`.
- 23 s later the dev claimed 200.8 SOL of creator fees (207.4 SOL in 4 claims).
- 127 group wallets sent 1,206.8 SOL back to the group's addresses, all through relays.
- Group result: 651.8 SOL net from trading plus 207.4 SOL of creator fees, 859.2 SOL in total.
- In a random sample of 60 small wallets active before the dump, 48 were funded by the same operator: about 4,329 of 5,411 such wallets (95% range 3,691 to 4,771). Most of the "organic" volume was the operator trading with itself.

The second shipped case shows the other side. PLATO (`DpcJdsauLci4kakFX5E5C7bisptCoMVmpch3weJFpump`) also fell 95.6% from its peak, but as a slow slide, not a dump: no second meets the dump rule, most traced wallets paid with SOL they already held, and the biggest shared funder is a very busy service address. The agent reports "No coordinated group found in the wallets checked" and says what it could not check. It does not call every crash a rug.

The pup case was first traced by hand (scripts in `research/scripts`). The agent reproduces the manual figures (dev net +13.6 SOL from trading, 88 launch buyers +172 SOL) and goes further: 24 of the 25 top earners of the token belong to the same group.

The sell bursts were also recounted straight from each pool's transactions on chain, without CoinGecko (`research/scripts/check-burst.mjs`): OpenFile 36 sellers, 8.38% of supply, 31.5 SOL (agent: 36, 8.38%, 31.3 SOL); TWIN 6.48% of supply, 42.5 SOL (agent: 6.55%, 42.8 SOL); FAILCoin 3.57%, 31.5 SOL (agent: 3.74%, 33.0 SOL). Seller counts differ by a few (TWIN 20 against 23, FAILCoin 12 against 16) where a trading bot signs trades for its users, because CoinGecko counts the signer.

## How it works

1. **Collect** (CoinGecko API). Token, pools and launchpad data, then every trade from launch through the window (24 h by default) with `trades/range` and `include_anomalous=true`. The window is cut into slices that grow from launch (2 min, 5 min, 10 min ... 24 h) and paged in parallel, because the first minutes hold most of the trades.
2. **Ledger**. Buy or sell is read from the token addresses of each trade (not the `kind` field, which flips when the token is the quote side), SOL is counted only on SOL pairs, and a second counts as a dump when at least 5 wallets sold in it, the selling was at least 4 times the median of the next 100 busiest sell seconds, and the price fell at least 20% across it. The thresholds are relative because wash trading can make total volume huge, and the price condition keeps out the busy sell seconds of a launch, when bots sell into a rising price.
3. **Select**. A bounded set of wallets to trace: the dev, buyers in the first 3 slots, the 100 biggest launch buyers, up to 70 dump sellers, the 25 top earners, the 15 biggest buyers, and a random sample of 60 small wallets (6 trades or fewer) from the busy stretch before the dump. The sample is seeded by the mint address, so a case can be reproduced exactly.
4. **Trace funding** (Solana RPC). For each wallet, the SOL that arrived right before its first buy, found by asking for the signatures just before the buy's own signature. If the sender is a pass-through wallet (its transaction just before is an inflow of the same amount, at most 10 minutes earlier), it is a relay and the trace continues through it (up to 3 hops) to the real source. Relays may be fresh or reused; addresses with 3 or more transactions in the 10 seconds before are hubs or services and are never treated as relays.
5. **Trace the exit**. After each seller's last sell, where the SOL went, through the same kind of relays. For the dev wallet: every transaction after launch, including pump.fun creator fee claims.
6. **Group and grade**. Wallets are grouped by funding source, then each group is graded by fixed rules (below). The group's trading result, creator fees, supply share at launch and at migration, and its share of each dump are computed from the CoinGecko trades.
7. **Estimate fake volume**. The share of the random small-wallet sample whose funding leads into a proven or likely group, scaled to all small wallets, with a 95% Wilson interval.
8. **Write**. Findings with numbers and evidence links, a verdict, a list of what the method cannot show, and a memo. With an Anthropic key the memo is written by Claude from the findings only; a validator checks that every number in it appears in the findings, retries once, and falls back to the template memo otherwise.

### Evidence rules

| Level | Rule |
|---|---|
| Proven | at least 3 wallets funded through pass-through relays **and** at least 3 that sent their SOL back to the same addresses after selling; or the dev wallet funded by the source and sending its SOL back to it, with at least 2 relay-funded members |
| Likely | at least 3 wallets funded through relays from one source, or at least 5 funded by one source within 60 seconds, or at least 5 funded by one ordinary wallet; none of these count when the source is very busy (1,000 transactions in under 6 hours, like an exchange hot wallet) |
| Weak | only a shared funder. Exchanges fund many unrelated wallets directly, so this alone proves nothing |

Exchanges pay withdrawals straight from hot wallets; they do not route each one through a pass-through wallet that forwards the exact amount minutes later, and they do not get the same money back from those wallets after a sell. That round trip is what "proven" requires.

Only SOL the sender signed for counts as funding. Program accounts pay out without a signature of their own: pump.fun's `DistributeFeeToHolders` pays dozens of holders of another token in one batch, and those payouts first made the watch mode call Moo Suzy (`GzheoRy2WDYmQpGeUmzAueawfJ6JxYuShh6yCaEopump`) "likely coordinated". With the rule the group is gone and the case reads as a sell burst with unlinked sellers. The next watch case, QC (`3v1zS9g7Uzt32tTmt6rPcH2abumx6U1S3RdhRGcUpump`), showed the second trap: its "source" held 424,311 SOL and paid a withdrawal every few seconds, and people who withdraw and forward the same amount to a trading wallet look like relays. So a busy source now links wallets only through the round trip. pup kept its verdict (its money came back to the same addresses), and so did the other cases.

## How the CoinGecko API is used

| Endpoint | Use |
|---|---|
| `/onchain/networks/solana/tokens/{mint}` | name, decimals, supply, price, launchpad status and migration |
| `/onchain/networks/solana/tokens/{mint}/info` | developer address, mint and freeze authority, holders |
| `/onchain/networks/solana/tokens/{mint}/pools` | the bonding curve pool (launch time) and the DEX pools |
| `/onchain/networks/solana/tokens/{mint}/trades/range` with `include_anomalous=true` | every trade of the window: signer, side, amounts, USD and SOL prices, slot, signature |
| `/onchain/simple/networks/solana/token_price/{WSOL}` | current SOL price for USD figures |
| `/onchain/pools/megafilter` | watch mode: new pump.fun and PumpSwap pools that lost 80% or more in 24 h |

Why `include_anomalous=true` matters: on pup, CoinGecko flags 58 of the 86 sells in the dump second as anomalous and leaves them out by default. Without them that second shows 55.91 SOL of selling instead of 298.3 SOL, the dump looks like a normal sell-off and the case falls apart. The agent always includes them, keeps them out of the price line (their prices are outliers) and counts them in volume and flows.

The case page credits the data source next to the chart, following the [CoinGecko attribution guide](https://brand.coingecko.com/resources/attribution-guide).

## How Solana is used

CoinGecko attributes a trade to the wallet that signed it and does not cover SOL transfers, creator fee claims or migrations, so everything about the money itself comes from Solana RPC:

- `getSignaturesForAddress` with `before` set to the first buy's signature: the transactions right before a buy, without paging through the wallet's whole history; with `until` set to the last sell: the transactions right after it.
- `getTransaction` (jsonParsed, `maxSupportedTransactionVersion: 1`): SOL and token balance changes of each account, signers, and program logs (`CollectCreatorFee`, `CollectCoinCreatorFee` for pump.fun creator fees).
- With a Helius key, `getTransactionsForAddress` (full transactions, filtered by slot and status) returns the transactions before or after an anchor in one call; if it fails the agent falls back to the two standard methods. The live demo runs this way.

Endpoints are chosen by what they answer correctly. `solana-rpc.publicnode.com` keeps only about two days of address history and silently returns fewer signatures than exist, so it is used for `getTransaction` only. `api.mainnet-beta.solana.com` has full history but allows about 10 calls per method per 10 seconds (its `x-ratelimit-method-limit` header), so each method gets its own limiter. Every transaction and every history lookup is cached on disk; re-running a case costs no RPC calls.

## Agent modes

- **Web app** (`npm start`): paste an address, watch the investigation step by step, read the case.
- **Watch mode** (`WATCH=1`): every 30 minutes (live demo: every 4 hours) it asks CoinGecko for crashed new pools and investigates up to 2 new ones per run (live demo: 1), on its own. It pauses for the month once `WATCH_CREDIT_CAP` Helius credits are used, so requests from people always have room.
- **MCP server** (`npm run mcp`): tools `investigate_token`, `get_case`, `get_wallet`, `list_cases`, `trace_wallet_funding` for Claude Desktop, Claude Code or any MCP client:
  ```
  claude mcp add rug-detective -- node /path/to/rug-detective/src/mcp.mjs
  ```
- **CLI**: `npm run investigate -- <mint> [--hours 24]`.

## Setup

Requires Node.js 20.12 or newer.

```
git clone <this repo>
cd rug-detective
npm install
cp .env.example .env      # then fill in COINGECKO_API_KEY (and HELIUS_API_KEY if you have one)
npm start                 # http://127.0.0.1:8810
npm test
```

| Variable | Needed | Purpose |
|---|---|---|
| `COINGECKO_API_KEY` | yes | CoinGecko API key, Analyst plan or above (on-chain trades endpoints) |
| `HELIUS_API_KEY` or `SOLANA_RPC_URL` | recommended | a full-history Solana RPC; without it the public endpoints are used (slow) |
| `ANTHROPIC_API_KEY` | no | memo written by Claude (`claude-opus-5-5`), checked against the findings |
| `WATCH` | no | `1` turns on watch mode in the web server |

Keys are read on the server only and never sent to the browser. The web app limits new investigations per IP per hour (`INVESTIGATIONS_PER_IP_PER_HOUR`), runs one investigation at a time, and stops CoinGecko calls at `CG_MONTHLY_CAP`.

## Hosting the live demo

An investigation runs about 2 minutes with a Helius key (30 to 100 minutes on public RPC) and keeps a disk cache, more than a serverless function allows. So the live demo is split: Vercel serves the front end and passes every `/api` call to the Node server running on a small VPS, where the investigations, the queue and the caches live.

```
# on the server
PORT=3000 TRUST_PROXY=1 node src/server.mjs

# the front end, with /api sent to that server
node scripts/build-demo.mjs --api http://YOUR_SERVER:3000
npx vercel deploy dist/rug-detective --prod
```

Without `--api` the build is a static copy of the saved cases with no backend. Neither build packs a key; the build stops if any file in it looks like one. `TRUST_PROXY=1` makes the per-IP limit read the visitor's address that Vercel forwards.

## Demo film

`node video/render.mjs` films the real app, frame by frame in a headless Chrome, and writes `dist/video/rug-detective-demo.mp4` (1920 by 1080, 2 min 24 s) with music made by code (`video/music.mjs`). Every number on screen comes from the saved cases, the run log of the pup case, the CoinGecko megafilter and a real call to the MCP server. `--stills 5,40,90` writes pictures of chosen seconds instead. Needs ffmpeg and Chrome or Edge.

## Cost and limits of one case

Measured on tokens the agent had never seen: PLATO (`DpcJdsauLci4kakFX5E5C7bisptCoMVmpch3weJFpump`, 15,802 trades, 224 wallets traced) on public RPC, and TWIN (`G5qsRcW6wXui5gj1SRYZ7JsTTzfb4pjCEVuFbsnDpump`, 14,236 trades, 200 wallets traced) on public RPC and with a free Helius key:

| | CoinGecko API | Solana RPC | Time |
|---|---|---|---|
| Fresh token, public RPC (PLATO) | 67 calls (63 of them for trades) | about 7,200 calls: 640 address history lookups and 6,524 transactions | 28 min |
| Fresh token, public RPC (TWIN, on the VPS) | 58 calls | 12,000 calls (the per-case budget; 6 wallet traces skipped) | 99 min |
| Fresh token, Helius free plan (TWIN) | 62 calls | 616 `getTransactionsForAddress` calls, 6,110 credits | 2 min 13 s |
| Same token again | 0 to 6 calls (finished trade windows are cached) | only what is not cached yet | seconds to a few minutes |

What sets the pace is public Solana RPC, not CoinGecko: `api.mainnet-beta.solana.com` allows about one history lookup per second. CoinGecko's Analyst plan (500 calls a minute, 500,000 a month) covers thousands of cases a month; the app keeps itself under 400 calls a minute and stops at `CG_MONTHLY_CAP`. A free Helius plan (10 requests a second, 1M credits a month) covers about 160 fresh cases a month at the TWIN rate. Both TWIN runs reached the same findings and verdict.

Guards: one investigation at a time (others queue), a per-IP hourly limit, an RPC budget of 12,000 calls per case (wallets past it are skipped and the case says so), and disk caches for every transaction, history lookup and finished trade window.

## What the method cannot show

- Wallets funded from an exchange, a bridge or a long-used wallet cannot be linked by funding. Such groups are graded weak or not reported.
- CoinGecko attributes a trade to its signer; tokens bought for another wallet count for the signer.
- Only a bounded set of wallets is traced; the small-wallet figure is a sample estimate with its 95% range.
- Group results count SOL-paired trades only; transaction fees and tips are not subtracted.
- A busy funding source is labelled by its activity, not by name; no address labels are used.

## Project layout

```
src/
  config.mjs, util.mjs          settings, rate limiter, statistics
  coingecko.mjs                 CoinGecko client: limiter, retries, monthly cap, cache
  solana.mjs                    RPC routing, history around an anchor, decoding
  engine/collect.mjs            token, pools, trades
  engine/ledger.mjs             ledger, market cap series, dump bursts
  engine/select.mjs             which wallets to trace
  engine/trace.mjs              funding and exit traces through pass-through relays, creator fees
  engine/analyze.mjs            groups, evidence rules, volume estimate, findings, verdict
  engine/investigate.mjs        the pipeline
  memo.mjs                      template memo, Claude memo with number check
  server.mjs, jobs.mjs          web app, API, job queue with live progress
  watch.mjs                     autonomous watch mode
  mcp.mjs                       MCP server
  cli.mjs                       command line
public/                         the web app (plain HTML, CSS, JS)
scripts/build-demo.mjs          the static demo for Vercel
video/                          the demo film: timeline, music, title cards, camera over the app
data/cases/                     saved cases (pup, PLATO and the cases watch mode opened)
research/scripts/               the exploratory scripts of the first manual investigation
test/                           unit tests (node --test)
```

## Data attribution

On-chain market data: [GeckoTerminal](https://www.geckoterminal.com) via the [CoinGecko API](https://www.coingecko.com/en/api). Transactions: Solana mainnet RPC. Findings describe on-chain behaviour and are not financial advice.

## License

MIT
