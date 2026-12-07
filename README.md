# Rug Detective

**An agent that investigates Solana token crashes, ties wallets together only by on-chain evidence graded proven or likely, links every tie and on-chain fact to its transaction, and seals each case file on Solana.**

**Live site:** https://rug-detective-weld.vercel.app

**Demo video (2 min 48 s):** https://youtu.be/38KrqxjqHns

- **What it does.** Paste a Solana token address. Rug Detective pulls every trade of the token from the CoinGecko API (including the trades CoinGecko hides as anomalous), finds the crash, traces on Solana who paid the dev, the launch buyers and the crash sellers and where their SOL went afterwards, and groups the wallets by on-chain ties. The result is a case file with a verdict, numbered exhibits and a short memo built only from those exhibits.
- **Why it can be checked.** Every tie is graded by fixed rules: proven only for ties made by the wallets' own signed transactions (two wallets signing one transaction, SOL sent out through a relay and back again, a token transfer its sender signed), likely for funding patterns and weaker ties. Every tie and on-chain fact links to its transaction (totals such as a group's trading result or the supply it held are summed from the window's trades), and each case file is sealed on Solana mainnet as a memo transaction that a script with no install and no key can check.
- **It works by itself.** 22 of the 26 saved cases were opened by the agent on its own (`"source": "watch"` in the case file). In watch mode it finds freshly crashed pump.fun pools through CoinGecko, opens the one with the steepest heavy-volume minute, logs why it picked or skipped every pool, and seals the finished case.

"Agent" here means that it picks, investigates and seals cases by itself. Its reasoning is fixed rules, not a language model: no language model runs anywhere in the live pipeline.

Built for the Superteam Long Tail hackathon with CoinGecko, AI Agents track.

## Try it

1. **Open a case.** The pup case: https://rug-detective-weld.vercel.app/case/FyGDTJSS1U6F3kgiAxZZAppF1XyzoByg4gTPMcADpump. Read the verdict and the memo, then open any exhibit: every tie and on-chain fact carries a Solscan link to the transaction behind it.
2. **Check the seal.** On the same page press **Verify this page**: your browser hashes the case and compares it with the seal's memo. For a mainnet seal the page reads that memo through the site's own server, because the public Solana RPC refuses requests from web pages, and the result says so ("Matches, as read through this site's server"). To check without trusting the site, run this from a clone of this repository (no install, no key); it reads the seal transactions straight from Solana:
   ```
   node scripts/verify.mjs FyGDTJSS1U6F3kgiAxZZAppF1XyzoByg4gTPMcADpump https://rug-detective-weld.vercel.app
   ```
3. **Paste a token.** Put any Solana token address in the search box. A saved case opens at once; a new token is queued and investigated live, with progress on screen. The six latest first runs on the live server took 217 s to 367 s ([Cost and limits](#cost-and-limits-of-one-case)).
4. **Watch the agent.** https://rug-detective-weld.vercel.app/agent shows the agent wallet, its seals, its watch runs with every decision, and the credits it used this month.

![The pup case file: PROVEN stamp, the verdict line, the line on the wallets that sold out before the peak, the seal of 2026-12-07 and the memo](docs/screenshots/case-pup.png)

This repository holds the 26 cases investigated up to 2026-12-07 in [`data/cases`](data/cases), as the current engine ([Engine versions](#engine-versions)) re-ran them on 2026-12-07; each file hashes to its latest seal on Solana. The live site keeps adding the cases the agent opens after that, so its count can be higher.

## Contents

- [A real case: pup](#a-real-case-pup)
- [How it works](#how-it-works)
- [Evidence rules](#evidence-rules)
- [On-chain seals](#on-chain-seals)
- [The agent](#the-agent)
- [How the CoinGecko API is used](#how-the-coingecko-api-is-used)
- [How Solana is used](#how-solana-is-used)
- [Setup and run](#setup-and-run)
- [Hosting](#hosting)
- [Cost and limits of one case](#cost-and-limits-of-one-case)
- [What the method cannot show](#what-the-method-cannot-show)
- [Screenshots](#screenshots)
- [Demo film](#demo-film)
- [Project layout](#project-layout)
- [Tests](#tests)
- [Data attribution](#data-attribution)
- [Licence](#licence)

## A real case: pup

pup (`FyGDTJSS1U6F3kgiAxZZAppF1XyzoByg4gTPMcADpump`) was created on pump.fun on 2026-12-02 at 16:59:33 UTC, left the bonding curve at 17:01:57, peaked at a market cap of $769.6k (one-minute close, 17:38) and fell 99.75% to its low. Every number below is in [`data/cases/FyGDTJSS1U6F3kgiAxZZAppF1XyzoByg4gTPMcADpump.json`](data/cases/FyGDTJSS1U6F3kgiAxZZAppF1XyzoByg4gTPMcADpump.json) and on the case page.

**Verdict (proven):** *Coordinated rug: the dev and 228 other wallets are one operator, and 80 of them sold in the crash; 123 of the group's 229 wallets had sold out before the peak, for a net 377.23 SOL on their trades.*

| | |
| :- | :- |
| Operator group (G1) | 229 wallets, the dev wallet among them, graded **proven** |
| How they are tied | 204 were funded by `Df8CJQR7fUTYAQSQwtsgUDs5b6JWNULzwhJJXDCJkdya` through pass-through relay wallets, and 153 sent their SOL back to the same addresses; 25 pairs signed one transaction together |
| Sold in the crash | 80 wallets of the group (crash seller rule below), with 302.8 of the 388.0 SOL counted as crash selling (78.05%); 64 of them sold in the dump second, 268.3 of its 271.1 SOL (99.0%) |
| Supply held | at least 54.4% of the supply at once before the token left the curve, and at least 46.8% when it left |
| Group take | 1,230.5 SOL from sells against 539.6 SOL spent on buys, net 690.9 SOL, plus up to 207.4 SOL of creator fees: up to 898.3 SOL (about $55k at the SOL price of $61 when the case was last written, 2026-12-07) |
| The fall | 99.75% from the peak; in the minute from 17:50:00 the market cap fell 99.4%, from $437.3k to $2.7k |
| Small wallets | of 5,372 small wallets (6 trades or fewer) that first traded between migration and the dump, about 3,671 were funded from a proven or likely group (95% range 2,996 to 4,227, from a random sample of 60; a lower bound) |

The strongest exhibits, numbered as on the case page, with one transaction for each tie and on-chain fact:

- **Exhibit 1. Who paid the dev (proven).** The dev wallet `Himcqf2Y1CBLbuMWRJNf9XCC2jPht1YrX9Jw5uvyXh2N`, which signed the create transaction, received 24.73 SOL from `Df8CJQR7fUTYAQSQwtsgUDs5b6JWNULzwhJJXDCJkdya` through one relay, `5AGyJNNqEeGKGcaKVTgm6Lyhkm9UqiGRv7q9kRmjTs8m`, 93 s before the token was created. Relay to dev: [solscan.io/tx/3ecMcBaKAgrjqtbA34Tpd3tBDY7FLRpAbjvg3JAqjSvedbrAmJeoBwrZ26RiTuu5QxdEz7Bw2HorvX72G9h5rZzr](https://solscan.io/tx/3ecMcBaKAgrjqtbA34Tpd3tBDY7FLRpAbjvg3JAqjSvedbrAmJeoBwrZ26RiTuu5QxdEz7Bw2HorvX72G9h5rZzr)
- **Exhibit 2. The dev's own trades (on chain).** In its create transaction the dev bought 276,979,755 tokens (27.7% of the supply) for 10.44 SOL, then sold all of them in 14 sells, the last 41 s after creation, for a 13.61 SOL profit. Create: [solscan.io/tx/4LoS15q9FjBhgnPyTonMcAXufsw478hQX5HSCRXfd4D8AMb6kGFE7CYb4XWorceNHGuUTNVGTY7kbdBkaPXL8U1s](https://solscan.io/tx/4LoS15q9FjBhgnPyTonMcAXufsw478hQX5HSCRXfd4D8AMb6kGFE7CYb4XWorceNHGuUTNVGTY7kbdBkaPXL8U1s)
- **Exhibit 5. Sold out before the peak (on chain).** 123 of the 229 wallets of group G1 had sold out before the peak at 17:38:00 UTC: each made its last sell before the peak and held under 1% of its own biggest holding at the peak. They received 622.27 SOL from sells against 245.04 SOL spent on buys, a net 377.23 SOL on their own trades; the other 106 wallets of the group netted 313.66 SOL, so the group's net on its trades is 690.89 SOL. The dev wallet is one of the 123. Before the peak the group's wallets sold tokens equal to 141.3% of the supply, counting tokens bought back and sold again. The last of the 123 to sell, `AAGNsWnteTWw36tidJcKjQzWdH3CPoR9cWipU5ZuTwEJ`, sold at 17:37:55 UTC, 5 s before the peak: [solscan.io/tx/5Pvmuwe7MLbpSRUPD5zoSK1fhNokG4xoib3ByuMX9WDJ51Kt7htYNYy11CHPh5EaSMBjParBfqDGzDgyqd6tWB8z](https://solscan.io/tx/5Pvmuwe7MLbpSRUPD5zoSK1fhNokG4xoib3ByuMX9WDJ51Kt7htYNYy11CHPh5EaSMBjParBfqDGzDgyqd6tWB8z)
- **Exhibit 6. Wallets that signed together (proven).** 25 pairs of group wallets signed one transaction together, which only a holder of both keys can do. For example `AAGNsWnteTWw36tidJcKjQzWdH3CPoR9cWipU5ZuTwEJ`, one of the 25 top earners, and `EEEPavWcwPCyGtgUobFoGH6tgMYZySwAMqpd7sWrdcjv` (3 signers in all), 2026-12-02 08:28:10 UTC: [solscan.io/tx/5Kzs8ywxBrNy9sNFnqCwuy29FP7unWpJPTYcMQTAXdhFeKyUUtNuDbYSp1joQbJX7YYYLLofPysEj1v2wk99ZoB5](https://solscan.io/tx/5Kzs8ywxBrNy9sNFnqCwuy29FP7unWpJPTYcMQTAXdhFeKyUUtNuDbYSp1joQbJX7YYYLLofPysEj1v2wk99ZoB5)
- **Exhibit 7. The dump (proven).** At 17:50:09 UTC 68 wallets sold 14.5% of the supply for 271.1 SOL in the same second; the market cap went from $428.1k to $46.5k by the end of that second and stood at $3.5k a minute later. 64 of the 68 sellers belong to group G1. The biggest, `FfuNzXY8PgZN5ysGUw3ZduhNpK3q8a5vKvoRB5wwhikv`, sold 20.74 SOL: [solscan.io/tx/4wzsTRYhE6ncPzic1w7xEcXHhYTNNWCgxCCYJCzvhYSy5gcmED5PnZne98rFdx8cxL9nYPMtC7XpYveHeVq1Mmvo](https://solscan.io/tx/4wzsTRYhE6ncPzic1w7xEcXHhYTNNWCgxCCYJCzvhYSy5gcmED5PnZne98rFdx8cxL9nYPMtC7XpYveHeVq1Mmvo)
- **Exhibit 10. Hidden by default (info).** CoinGecko marks 57 of those 68 trades as anomalous. Without `include_anomalous=true` the dump second shows 28.92 SOL of selling instead of 271.1 SOL.
- **Exhibit 11. Creator fees (on chain).** The dev claimed 207.4 SOL of creator fees in 4 claims; the first, 200.84 SOL, at 17:50:32 UTC, 23 s after the dump: [solscan.io/tx/5h6MnsHEPir2jPjMGkE2VC3tcj6RUyxeGwa2HTGGekjTLg1PKcesfMJ4AyknwuoTxz3aGxjAHETcigfvg5UF1LAS](https://solscan.io/tx/5h6MnsHEPir2jPjMGkE2VC3tcj6RUyxeGwa2HTGGekjTLg1PKcesfMJ4AyknwuoTxz3aGxjAHETcigfvg5UF1LAS)
- **Exhibit 12. Money sent back (proven).** 153 group wallets sent 1,316 SOL back to the wallets that funded them after their last sell, 130 of them through relays. The dev itself sent 247.16 SOL in 5 transfers back to `5AGyJNNqEeGKGcaKVTgm6Lyhkm9UqiGRv7q9kRmjTs8m`, the relay that had paid it; the first, at 17:59:49 UTC: [solscan.io/tx/34g3tgBkojCgYoPeJLDojtypnsYo6Zo2va1aYG6d6GBLo7aFNd7xYp6Dof8sSpMU1NRKtrA1h14u7FZQ6FfBcZMa](https://solscan.io/tx/34g3tgBkojCgYoPeJLDojtypnsYo6Zo2va1aYG6d6GBLo7aFNd7xYp6Dof8sSpMU1NRKtrA1h14u7FZQ6FfBcZMa)

What the agent threw away in the same case, and says so in its limits: 9 pairs of wallets that signed together were not used, because the fee payer of their transactions is a gas sponsor that pays for many unrelated wallets (4 of the 22 fee payers checked); 124 possible links were not used because the address the wallets sent SOL to was very busy when it received it; 4 trades that CoinGecko booked to the wallet that sent them were moved to the wallets whose tokens moved; only 30 of the 213 transactions in which traced wallets signed together or sold in one slot were asked of Jito's bundle records for trades of other tokens (no link came of them). 289 wallets were traced in all.

Not every crash is a rug. Of the 26 saved cases, 3 are "Coordinated rug": pup, QTERM (`SAFEPEaHa339vjPuLPjtZuAv8romUqgJsDJAC5rZWpf`) and maxxxing (`4EtuAKxrk6qbJnmHDc2YAHchLMwjxFtKMfTJS4DaRTjq`). In 14 others the engine proved or found likely that a group of wallets is one operator (the dev's group in 13 of them), but fewer than 3 of its wallets sold in the crash (and, in a group with the dev, under 10% of the selling in each fall), so the page stamps them PROVEN TIE (8) or LIKELY TIE (6) in a neutral colour: the stamp grades the tie, not who caused the fall. Why each is a tie:

- In 10 of the 14 (FAIL, QCAT, Jesus, PLATO, SURVIVE, insane, MURTIN, UP, IR and Blep) no wallet of the group sold in a counted fall of the crash. FAIL (`B9EfojfM1JWTEu5UwcPPYrSzn6Uu6JmowShyr3sFpump`), for example, reads "The dev and 2 other wallets are one operator; none of them sold in the crash; another group of tied wallets had 3 crash sellers".
- In OpenFile and P=3N15 no fall after the peak met the crash rules, and the label says so: "The dev and 2 other wallets are one operator; no fall after the peak met the crash rules, so none of them counts as a crash seller" (OpenFile, `mz8Z8mcL9CbpiVNMW5q2uuMb4woZpq7jEiRX3qepump`).
- In 2FA one wallet of the dev's group sold in the crash, with at most 0.49% of the selling in any one fall: "The dev and 10 other wallets are one operator; one of them sold in the crash, under 10% of the selling in each of its falls; 9 of the group's 11 wallets had sold out before the peak, for a net 19.27 SOL on their trades" (`Hqvn717SjNvrn76t4zWrVDJj28rmt2GkaVpY9gXTpump`).
- Schrödinger's group does not include the dev and had one crash seller; it sets the verdict because it held 10% or more of the supply at launch: "One operator controlled 5 wallets that held 14.8% of the supply at launch; 4 of the group's 5 wallets had sold out before the peak, for a net 26.90 SOL on their trades" (`4D4HLfSVC7HYcCCUHAGtG6QMuqnJyww2BjZP6xRGpump`).

MOOSUZY (`GzheoRy2WDYmQpGeUmzAueawfJ6JxYuShh6yCaEopump`) is PROVEN but not "Coordinated rug": "One operator controlled 3 wallets, and all of them sold in the crash; another group of tied wallets had 5 crash sellers"; the dev is not in that group. QROK, PMC and QC are LIKELY, not a tie: the dev's group had 69, 92 and 2 crash sellers, with up to 99.7%, 97.6% and 32.3% of the selling in one fall, but its ties are only likely, so the label is not "Coordinated rug". PMC (`GviMXQYgpdkTZJix1WDUxyhx8z8BoTMGfwWMis27pump`) reads "Likely one operator: the dev and 93 other wallets; 92 of them sold in the crash; 2 of the group's 94 wallets had sold out before the peak, for a net 5,282.48 SOL on their trades; another group of tied wallets had 20 crash sellers". Those 2 wallets made more than the whole group because the other 92 netted -2,820.52 SOL, so the group's net on its trades is 2,461.95 SOL (in QROK the 2 netted 3,543.32 SOL, the other 69 -1,954.74 SOL, the group 1,588.58 SOL). QROK and PMC share their dev: both were created by `EGGuvXireJ5CVbpBpkAFNFeo3x9yBG16P6ztQGcrYP9n`, and in both the 2 wallets that sold out before the peak are that dev and `Fvg7nexyiy9PtXrEfdrfHX55gzUxnXZC8UbhgtT9sB6e`. PMC was not a pick: watch mode drew it at random as the day's control.

TWIN (`G5qsRcW6wXui5gj1SRYZ7JsTTzfb4pjCEVuFbsnDpump`) fell 98.2% in a burst of selling, but no link was found among its 15 sellers, so it is only a **signal**. KNDL (`3Tyi3RTWCcTReJFiSoeiSJyuZ4YrScET6A5wXmoJpump`) is a signal too: 2 of the 15 sellers in its burst belong to group G2 (likely) and sold 27.99 of the burst's 35.67 SOL (78.5%), one short of the 3 crash sellers the rule needs; the funding of only 2 of the 15 sellers was found, and none of its 5 groups of tied wallets is tied to the dev or had 3 crash sellers. Hanukkah (`Ggec5nKaN6mohmd2XbMai5kijZwp9TG18zTLEkU1nGry`) fell 91.1% without a burst, and none of its 3 groups of tied wallets is tied to the dev or the crash (**no group**); Pois (`CM65K38bqGePYkNQBjGRRDYMhyxgh9xTQg2HPQTFpump`) fell only 33.2%, so the page stamps it **not a crash**.

## How it works

One investigation is a fixed pipeline (`src/engine/investigate.mjs`). The same token and window give the same case when every read succeeds: the wallet sample is seeded by the mint and every capped read follows a fixed order, so a second run reads the same transactions. An RPC read that fails is not cached, and the case lists what it could not check (`limits`, `dataQuality`).

1. **Collect (CoinGecko).** Token, pools and launchpad data, the create transaction from Solana, then every trade in the window with `trades/range` and `include_anomalous=true` (`src/engine/collect.mjs`). The window runs from 60 s before the create for the hours asked for (24 by default, 2 to 72 allowed), or to a minute before the request when that comes first; a token older than the window gets the hours asked for up to a minute before the request. The window is cut into slices that grow from launch (borders at 2, 5, 10, 20, 30 minutes and so on up to a day, then one slice a day), paged in parallel (`sliceWindow` in `src/coingecko.mjs`).
2. **Ledger.** Buy or sell is read from the token addresses of each trade; rows against another token are dropped, multi-hop routes are netted, and arbitrage prints keep their token amount but not their SOL (`src/engine/ledger.mjs`). From the trades come the market cap per minute, the peak (one-minute close) and the fall from the peak to the lowest close after it. A fall of 80% or more is a crash.
3. **The crash window.** Three kinds of selling are measured: **bursts** (many wallets selling in the same seconds, the dump rule below), **cliffs** (the 3 steepest one-minute falls of 30% or more, with every net seller in them) and, for a crash with neither, the whole **fall after the peak**. Bursts and cliffs before the peak, bursts that were bought back within 5 to 10 minutes, and small late cliffs ([the 20% floor](#crash-sellers-and-the-dump)) are not the crash.
4. **Select.** A bounded set of wallets to trace (`src/engine/select.mjs`): the dev (the signer of the create transaction), buyers within 3 slots of the launch slot, up to 100 biggest launch buyers (first 10 minutes or until the curve completes), every seller of 0.1 SOL or $20 or more in the counted crash bursts (up to 150), then sellers of 0.1 SOL or $20 or more in the other bursts while the burst sellers number under 70, the 25 top earners, the 15 biggest buyers, up to 20 sellers of the steepest minutes, and a random sample of 60 small wallets (6 trades or fewer) from the busy stretch before the dump, seeded by the mint so the sample can be drawn again.
5. **Trace on Solana** (`src/engine/trace.mjs`). Backward: the SOL that reached each wallet right before its first buy, through up to 3 pass-through relays to the real source. Forward: where SOL went after the last sell, for up to 140 wallets (the dev, burst sellers and top earners first) plus the cliff sellers, through the same kind of relays. For the dev: every transaction from launch through the window, which holds its creator fee claims, fee sharing settings and the money it sent out, and its earlier launches. When CoinGecko names another address as the fee recipient, its fee claims or the fees it received are read too.
6. **Link** (`src/engine/links.mjs`). Ties that do not depend on funding, read from every transaction the traces saw, from Jito's bundle records and from the create block: 9 kinds, listed under [Evidence rules](#evidence-rules). Jito is asked about up to 40 launch transactions (raised once to 80 when candidates are left after the first 40) and about up to 30 transactions in which traced wallets signed together or sold in one slot, for bundles of any pump.fun token. For crash sellers that sold more of the token than they bought, the history of their token accounts is read back to find where the tokens came from. Fee payers of co-signed pairs are checked for gas sponsoring, wallets next to the create for launch sniping, and each address behind a link for how busy it was at that moment.
7. **Re-attribute.** Trades CoinGecko booked to a relayer or gas sponsor are moved to the wallet whose tokens actually moved, trades inside a slot are put in block order where that matters, and the roles are chosen again on the moved trades. Wallets that rank among the dump or cliff sellers only after that are traced like the first ones, up to 30 per case.
8. **Group and grade** (`src/engine/analyze.mjs`). Wallets are joined by funding rules and links into groups, each graded proven, likely or weak. For each group: members, trading result, creator fees, supply held at launch and at migration, crash sellers (with those whose tokens a wallet of the group sold in the crash), the share of each crash fall and of all crash selling, and which members had sold out before the peak. For the case: the dev's take, the fee recipient, the sellers that sold more than they bought, and notes on an earlier crash and on crash bursts whose sellers were mostly not traced.
9. **Write.** Findings (each with a level, a sentence, the numbers it uses and its transactions), the verdict, the limits of this case, and the memo. The case is saved to `data/cases/<mint>.json`, then sealed on Solana.

### Finding levels

| Level | Badge on the page | What it means |
| :- | :- | :- |
| `proven` | Proven | from group grading or a link rule: transactions signed by the wallets themselves tie them (for a token transfer or a fee sharing setting, the sender's signature alone) |
| `likely` | Likely | funding patterns or weaker on-chain ties link the wallets |
| `fact` | On chain | a single on-chain fact: who paid the dev, the dev's own trades, a creator fee claim, the wallets of a group that sold out before the peak |
| `info` | Info | a measurement of the market or of the method: a burst, a cliff, hidden trades, gaps in the traces, no group found |

### Verdict levels

| Verdict | Stamp | When |
| :- | :- | :- |
| `proven` | PROVEN | the case's first group is proven and includes the dev, or had 3 or more crash sellers, or held 10% or more of the supply at launch |
| `likely` | LIKELY | the same, for a likely group |
| `inconclusive` | INCONCLUSIVE | no group sets the verdict and evidence is missing: the creator is unknown, more than 20% of funding or exit traces failed or were skipped, every shared funder's activity is unknown, or a link check could not run (`missingEvidence`) |
| `signal` | SIGNAL | no group sets the verdict, no evidence is missing, and the crash had a lasting burst of selling at or after the peak |
| `none` | NO GROUP | no group sets the verdict, no evidence is missing, and there was no such burst (or no crash) |
| (any of the last three, with a fall under 80%) | NOT A CRASH | the page replaces the stamp when the market cap did not fall 80% or more (`public/lib.js` `verdictKey`) |
| `proven` or `likely`, tie variant | PROVEN TIE, LIKELY TIE | the group sets the verdict, but fewer than 3 of its wallets sold in the crash and, when the dev is in the group, they made under 10% of the selling in each fall; the stamp is drawn in a neutral slate colour instead of red or amber and grades how strongly the wallets are tied, not who caused the fall (`stampVariant` in `public/lib.js`) |

The verdict label is made of clauses joined by "; ". The case page shows the first clause as a short headline (with the next clause when it says how many of that group sold in the crash) and the other clauses as detail lines under it (`verdictParts` and `headerDetails` in `public/lib.js`). The pre-peak clause is shown instead as a fuller line under the headline, with the SOL received and spent and the last sell's transaction. A clause that counts other groups' crash sellers gets their group ids and their share of all crash selling added (`countClauseText`).

Counts over the 26 case files in `data/cases` (2026-12-07), the same as `cases.byLevel` in `/api/agent`: 12 proven, 9 likely, 2 signal, 3 none, 0 inconclusive. As stamps (`stampInfo` and `stampVariant` in `public/lib.js`): 4 PROVEN, 8 PROVEN TIE, 3 LIKELY, 6 LIKELY TIE, 2 SIGNAL, 2 NO GROUP, 1 NOT A CRASH. Why each tie is a tie is listed under [A real case: pup](#a-real-case-pup).

On the page: the home page lists the cases by stamp and, inside a stamp, by what the verdict's group made (the larger of its pre-peak net and its take), then newest first (`sortCases`). A case's date is when it was first investigated (`usage.firstSeen`, kept across re-runs), not when it was last re-run. A PROVEN or LIKELY stamp that is not a tie, whose dev group had only 1 or 2 crash sellers, carries a note that they made 10% or more of the selling in one fall (`shareNote`). Other tied groups that stand out are listed with the verdict in a side table, the verdict's group first, with a tag on groups tied only by same-moment bundles.

### Engine versions

Case files carry a format `version`, and three engines appear in this README:

- **Version 1** made the first runs up to 2026-12-06 10:13 UTC, among them the run in [`data/pup-run.log`](data/pup-run.log); the 13 from 2026-12-04 14:10 UTC on are recorded in `usage.firstRun`.
- **Version 2 before 2026-12-07** wrote `version: 2` from 2026-12-06 and made the first runs of UP, IR, QCAT, maxxxing, insane and PMC (2026-12-06 14:17 to 2026-12-07 02:22 UTC).
- **The current engine** is version 2 with the rules of 2026-12-07 (pre-peak exits, token funnels, cross-token bundles, token origins and the other checks described below); it still writes `version: 2`. It re-ran 8 cases on the server machine, in a separate copy with its own cases folder, between 02:02 and 02:26 UTC on 2026-12-07, and the other 18 on the development machine. The live site and watch mode switched to it at 02:29 UTC, as every case was sealed again (02:27:51 to 02:29:14 UTC).

## Evidence rules

The thresholds below are the constants in the code; the file is named with each rule. The main ones at a glance (the caps on reads are listed once, under [Cost and limits](#cost-and-limits-of-one-case)):

| Rule | Threshold | In the code |
| :- | :- | :- |
| Crash seller | sold 0.1 SOL or $20 or more in a counted fall at or after the peak | `CRASH_SELL_MIN_SOL`, `CRASH_SELL_MIN_USD` (`analyze.mjs`) |
| Counted cliff | a one-minute fall of 30% or more, among the 3 steepest, that sold at least 20% of the SOL of the crash's biggest fall | `CLIFF_MIN_FALL_PCT`, `CLIFF_EVENT_SHARE` (`ledger.mjs`) |
| Group sets the verdict | it includes the dev, or 3 or more of its wallets are crash sellers, or it held 10% or more of the supply at launch | `CRASH_SELLERS_MIN`, `LAUNCH_SHARE_MIN` (`analyze.mjs`) |
| "Coordinated rug" | a proven group with the dev that sold at least 10% of the SOL of one crash fall | `CRASH_SHARE_MIN` (`analyze.mjs`) |
| Sold out before the peak | under 1% of its own biggest holding at the peak; the net goes into the label at 10 SOL or more | `SOLD_OUT_SHARE`, `PRE_PEAK_EXIT_SOL` (`analyze.mjs`) |
| Token transfer link | a signed plain transfer of 0.01% of the supply or more | `MIN_TRANSFER_SHARE` (`links.mjs`) |
| Very busy address | 1,000 or more of its own value-moving transactions within 6 hours | `busyActivity` (`analyze.mjs`) |
| Launch sniper | bought tokens of 3 or more other creators within 150 slots of their creation | `SNIPER_MIN_LAUNCHES`, `SNIPER_LAUNCH_SLOTS` (`links.mjs`) |
| Oversold seller | sold 0.5% of the supply or more beyond what it bought (origins read from 0.1%) | `OVERSOLD_SHARE`, `ORIGIN_EXCESS_SHARE` (`investigate.mjs`) |
| Dev take tile | 1 SOL or more, and the dev is not in the verdict's group | `DEV_TAKE_TILE_MIN`, `devTakeInfo` (`public/lib.js`) |

### Groups and grades (`src/engine/analyze.mjs`)

A **source** (an address that funded traced wallets) gives a tie by these rules, using only the wallets it funded:

| Grade | Rule |
| :- | :- |
| proven | 3 or more wallets funded through pass-through relays **and** 3 or more of them sent their SOL back to the same addresses (the round trip) |
| proven | the dev was funded by the source and sent its SOL back to it, with 2 or more relay funded wallets |
| likely | 3 or more wallets funded through relays; or 5 or more funded within 60 s; or 3 or more funded with the same amount (within 0.1%) within 60 s; or 5 or more funded by one ordinary wallet; or a funder that bought the token in the same slot as 2 or more wallets it funded (1 when the funder is itself a traced wallet); or a funder that is itself a traced trader of this token and not bot-like |
| weak | only a shared funder; an exchange funds many unrelated wallets directly, so this alone proves nothing |

A **very busy** source (1,000 or more of its own successful transactions within the 6 hours before the payment, as an exchange hot wallet or a relayer has, counting only its own transactions that moved value beyond the fee, so a key that sends thousands of empty transactions is not busy; `busyActivity`) and a source whose activity could not be read keep only their relay funded wallets and only the two proven rules above (the round trip); every other rule, weak included, is off for them. Exchanges pay withdrawals straight from hot wallets: they do not route each one through a pass-through wallet that forwards the same amount minutes later, and they do not get the money back after a sell.

A **group is proven** when proven ties alone connect all its members, **likely** when proven and likely ties do, **weak** when only a shared ordinary funder does. Weak ties never attach to a stronger group, and weak groups never set the verdict.

### Links (`src/engine/links.mjs`)

| Link | Level | Rule |
| :- | :- | :- |
| `cosign` | proven | two wallets signed the same transaction |
| `token_transfer` | proven | a wallet signed a plain transfer of this token to another, with no swap in the transaction, of at least 0.01% of the supply (`MIN_TRANSFER_SHARE`); this includes the transfers found by the token origin reads below |
| `delegate` | proven | tokens left a wallet's account in a transaction it did not sign, signed by a delegate it approved |
| `bundle` | proven | transactions landed in one Jito bundle (with the sniper exceptions below), including bundles of trades of other pump.fun tokens (cross-token bundles below) |
| `fee_share` | proven | the creator set pump.fun fee sharing that pays this token's creator fees to another address |
| `adjacent` | likely | a buy placed right after the create transaction in its block, when Jito has no bundle record |
| `sol_transfer` | likely | a traced wallet sent SOL to another wallet that traded this token |
| `common_exit` | likely | two or more traced wallets sent SOL to the same quiet address within 10 minutes; proven when three or more such transfers landed in one slot |
| `lockstep` | likely | two wallets traded this token in the same slots on the same side again and again |

A link counts only when neither wallet was very busy (or unknown) at that moment, and an exit address must have been quiet when it received the SOL. A wallet whose own transactions keep a pace of 1,000 or more in 6 hours, but not when only those that moved value beyond the fee are counted, is not very busy; a proven link with such a wallet is kept as likely only, never proven (`busyLoose`, `busyActivity` and `filterLinks`).

### Rules that keep strangers out

- **Sponsor check on cosigned fee payers.** A gas sponsor signs other people's transactions. Every fee payer of a co-signed pair (except the creator) is checked, up to 30 per case: up to 40 of its transactions before the pair's transaction and up to 40 after are read, and it is a sponsor when it paid for 8 or more transactions that 8 or more distinct co-signers also signed, of whom at most half traded this token. Pairs whose fee payers are all sponsors are dropped; a pair whose payer could not be checked is dropped as unchecked, and that gap counts as missing evidence (`sponsorCheck`, `applySponsorChecks`).
- **Relayed rows re-attributed to their owners.** CoinGecko books a trade to the wallet that sent the transaction. When, in that transaction, the booked wallet's own balance of the token did not move (under 1% of the amount) and exactly one other wallet's balance moved the trade's way by the same amount (within 2%), the trade is moved to that wallet; for a sell, that wallet must also have signed or received the SOL. A row whose owner is a program account (an order escrow a keeper fills) stays with the sender and is listed. Up to 120 transactions are read per case, up to 60 rows per wallet. A wallet at least 90% of whose read rows moved other wallets' tokens, and that is a sponsor or moved them for 2 or more wallets it has no proven tie to, is a relayer: it keeps no trade role and is never a crash seller (`relayRows` in `src/engine/ledger.mjs`, `readRelayRows`, `relayersOf` in `src/engine/investigate.mjs`).
- **Sniper rule.** A launch sniper is a bot that buys other creators' tokens seconds after their creation, so its place in the create bundle or right after the create says nothing about who controls it. Each wallet in the create bundle or right after the create is checked, up to 15 per case: it is a sniper when it bought tokens of 3 or more other creators within 150 slots of their creation and at least one of those launches had 2 or more other buyers. A launch counts only when its creator has no SOL tie to the wallet in the transactions read (one paid the other, or both signed one transaction), is not the dev or an address that funded the dev, and the token had another buyer, so an operator cannot pass for a sniper by buying throwaway launches of its own. A sniper's placement links are dropped. A wallet that would count as a sniper only if those launch tests were left out is not treated as one, but its placement links count as likely only, never proven. A create bundle whose tip a sniper, or such a wallet, paid links its other wallets as likely only; a placement that could not be checked is dropped and counts as missing evidence (`sniperCheck`, `applySniperChecks`, `SNIPER_MIN_LAUNCHES`, `SNIPER_LAUNCH_SLOTS`).
- **Adjacent rule.** A buy right after the create, with only the creator's transactions or other such buys between them, is likely only; it becomes proven only when the same two wallets are also tied by a proven link of another kind (`gradeAdjacent`).
- **Cross-token bundles.** Up to 30 transactions per case are asked of Jito's bundle records, taken in turn from three kinds: transactions that traced wallets signed together, and sells by traced wallets in slots where 2 or more traced wallets sold, split into those inside a counted fall of the crash and the others (`crossTokenBundles`, `MAX_CROSS_LOOKUPS`). In a bundle found, every transaction is read; when 2 or more signers of pump.fun trades of any token in it were traced or traded this token, and one of them was traced, each of them is linked to that traced signer (proven). A bundle in which one signer bought and sold one token is a sandwich and links nobody. A bundle in which one signer bought a token and another sold it, or another creator's create tipped by someone else, links them as likely and same moment only, unless SOL moved between the pair inside the bundle. Links with a launch sniper at either end are dropped, and the tip, busy and sniper checks apply as to any bundle link.
- **Where oversold tokens came from.** Only when the window starts at the launch. Crash sellers that sold 0.1% of the supply or more beyond what they bought, the largest 10, have the history of the token account they sold from read back, 30 reads per seller: 20 on its own token account, up to 10 more there when those did not reach its start and found less than the excess, and any left over on up to 2 senders one hop back that never traded this token (`tokenOrigins`, `ORIGIN_SELLERS`, `ORIGIN_READS`). A buy through another program that the trade feed did not book to the seller cuts the excess. A plain transfer that its sender signed, of at least 0.01% of the supply, into the seller or one hop further back, becomes a proven `token_transfer` link; only the first round of reads adds links, and sellers read later, after trades were moved to their owners, get a source but no link. Every seller of 0.1 SOL or $20 or more in a counted fall (not a relayer, a labelled bot, service, exchange, program or launchpad, or a gas sponsor) that is still 0.5% of the supply or more beyond what it bought is listed as oversold, and a sender is named when it sent at least 10% of the excess (`oversoldOf`, `OVERSOLD_SHARE`, `ORIGIN_NAME_SHARE` in `src/engine/investigate.mjs`). 10 of the 26 cases list oversold sellers.
- **Funding needs a signature.** Only SOL that the sender signed for counts as funding (program payouts such as fee distributions move without one), and only an inflow of at least 0.05 SOL and 10% of the first buy's cost (`inflowTo` in `src/solana.mjs`, `src/engine/trace.mjs`). A relay is a wallet whose transaction right before it pays on is an inflow of the same amount at most 600 s earlier; an address with 3 or more transactions in the 10 seconds before is a hub, never a relay.

### Crash sellers and the dump

- **Dump rule (a burst).** Up to 3 per case. At least 5 net sellers in one of the 30 busiest sell seconds (stretched over up to 5 seconds on either side while each has at least half its selling), selling at least 4 times the usual busiest second (the median of the 100 busiest sell seconds after the very busiest, leaving out the first 10 minutes after launch) and at least 0.5% of all selling, and a price fall of at least 20% from the last trade before it to the end of it. A wallet that bought back 98% of what it sold in those seconds is not a seller. A burst is bought back when the market cap 5 to 10 minutes later stands at or above where it began (`sellBursts` in `src/engine/ledger.mjs`).
- **Crash seller floor.** A wallet counts as a crash seller when it sold 0.1 SOL or $20 or more at or after the peak, either in a burst of selling that was not bought back or in a one-minute fall of 30% or more among the 3 steepest of the window that sold at least 20% of the SOL of the crash's biggest fall, or when a wallet of its group sold that much of the tokens it sent there in such a fall (`CRASH_SELLER_RULE`, `CLIFF_EVENT_PCT`). A relayer's sells are not its own and never count.
- **Late cliffs (the 20% floor).** The biggest fall of the crash is its biggest counted burst or cliff at or after the peak, by SOL sold; a cliff that was later bought back does not set that size. A cliff at or after the peak under 20% of it is reported as selling after the crash, and its sellers are not crash sellers for it (`markCrashCliffs` and `CLIFF_EVENT_SHARE` 0.2 in `src/engine/ledger.mjs`).
- **Token funnels.** A wallet also counts as a crash seller when another wallet of its group sold its tokens in a counted fall, worth 0.1 SOL or $20 or more. Tokens are followed wallet by wallet in time order, pro rata, through every hop inside the group (in A to B to C, both A and B count when C sells), and tokens moved after the sale take no share (`funnelsOf`). In the 26 cases funnels add crash sellers to 10 groups in 9 cases: FAIL's group G2 has 3 crash sellers, 2 of them through funnels, and the G2 groups of Jesus and IR have 4 each, 3 of them through funnels.
- **Crash selling counted once.** Each sell counts once, when its second lies in a counted fall that lists its wallet as a seller (a burst inside a counted cliff minute counts once). A group's crash SOL over the crash SOL of all sellers is its share of all crash selling (`crashTally`): pup's G1 sold 302.8 of 388.0 SOL, 78.05%.
- **When a group counts for the verdict.** The case's first proven or likely group sets the verdict when it includes the dev, or 3 or more of its wallets are crash sellers, or it held 10% or more of the supply at launch (`CRASH_SELLERS_MIN`, `LAUNCH_SHARE_MIN`). Groups are ordered so that the dev's group comes first, then groups that mattered to the token.
- **"Coordinated rug".** The label needs a proven group that includes the dev, at least one crash seller in it, and the group's wallets selling at least 10% of the SOL sold in one of the crash's falls (a burst or a cliff at or after the peak) (`CRASH_SHARE_MIN` and `verdictFor`). Otherwise a proven dev group reads "The dev and N other wallets are one operator", followed by how many of them sold in the crash.
- **No counted fall.** When the case crashed but no burst or cliff after the peak met the crash rules, the sold clause reads "no fall after the peak met the crash rules, so none of them counts as a crash seller" (`NO_CRASH_EVENT_CLAUSE`; OpenFile and P=3N15).
- **Groups tied only by the moment.** A group whose only ties are likely same moment Jito bundle links (a tipper that was busy, even only by the rule before its hardening, or whose activity could not be checked, a back run or sandwich shape, a bundle a sniper may have built) is left out of the label's count of other groups with crash sellers (`sameMomentOnly`). 13 of the 26 cases have such a group.
- **Sold out before the peak.** A wallet of a group had sold out when its last sell came before the peak minute and at the peak it held under 1% of its own biggest holding before then, counting its trades and the token transfers between the group's wallets; or when the whole group held under 1% of its biggest combined holding and every wallet with a negative balance is tied to another wallet of the group by a co-signed transaction or a token transfer. A wallet whose tokens another wallet sold for it (a funnel) never counts as sold out (`prePeakOf`, `SOLD_OUT_SHARE` 0.01). The net is the sold out wallets' result on their own trades of this token. When the verdict group's net is 10 SOL or more, the label adds it after the sold clause (`PRE_PEAK_EXIT_SOL`); 12 of the 26 labels do.
- **Signal wording.** A signal case names up to 2 proven or likely groups that sold in its lasting burst (proven first, then by SOL sold) and says they had "fewer than the 3 crash sellers the rule needs (P% of its SOL)", P being the share of the burst's SOL they sold (`signalTie`).

### Money and coverage notes (`src/engine/analyze.mjs`, `src/engine/investigate.mjs`)

- **Dev take.** The dev's trading result plus its creator fee claims (none when the dev gave all of this token's fees to other addresses at the create) plus the fees paid out to the addresses the dev named in a fee sharing setting (`devTakeOf`). It is "at least" when the dev's trace failed or a fee read stopped early, "up to" when a claim can hold other tokens' fees or a fee share is counted, "about" on the page when both apply, otherwise exact. The page shows it as a Dev take key number only when the dev is not in the verdict's group and the take is 1 SOL or more either way (`devTakeInfo`, `DEV_TAKE_TILE_MIN` in `public/lib.js`); in the 26 cases that is Swan, TWIN and MOOSUZY. When the dev is in the verdict's group its take is inside the group take: pup's dev took up to 220.99 SOL (13.61 SOL on its trades and 207.38 SOL of claims), which is part of G1's take, so the pup page has no Dev take tile.
- **Fee recipient.** When CoinGecko names another wallet as the creator fee recipient, its claims are reported (`feeRecipientOf`). When the recipient is a program account with no key (pump.fun pays such fees out to holders through DistributeFeeToHolders), the case reports what it received and paid out and says that no one signs a claim for it (`holderRewardsOf`). 8 of the 26 cases have such a program account; none has a wallet recipient other than the dev.
- **Earlier crash.** The deepest fall of the one-minute closes from a running high before the peak is noted, with its times, when it was 80% or more (bars with a market cap of 0 or less are skipped); it is not the crash (`earlierCrashOf`, `EARLIER_CRASH_PCT`). P=3N15, Jesus and Hanukkah have one (88.39%, 85.19% and 92.13%).
- **Untraced bursts.** A counted crash burst in which untraced sellers made 25% or more of the SOL is noted; a wallet whose only role is linked (its funding and exits are not traced) counts as untraced (`untracedBurstsOf`, `UNTRACED_BURST_PCT`). None of the 26 cases has one.

## On-chain seals

After a case is written, the agent's own wallet writes one SPL Memo transaction to Solana mainnet (`src/seal.mjs`):

```
rugdetective/1 <mint> <level> sha256:<64 hex> prev:<previous seal signature or ->
```

- **What is hashed.** SHA-256 of the case file as canonical JSON (object keys sorted at every depth, no whitespace) without the three fields that change when a case is re-run with no new evidence: `generatedAt`, `usage` and `memo.usage` (`public/canonical.js`, shared by the server, the command line check and the browser). So the findings, verdict, memo, wallets, links and limits are all covered. The exact sealed bytes are kept and served at `/api/seals/<mint>/<sha256>`.
- **What the transaction holds.** Only SetComputeUnitLimit, SetComputeUnitPrice and the memo; the module has no transfer code. The key comes only from `SEAL_SECRET` on the server.
- **`prev`.** The previous confirmed seal of the same case, so a case investigated again forms a chain.
- **Agent wallet:** `3gNeqra9pRGWCYwXQehFXECzAb7VHPurUvThPt3s1BPZ`, https://solscan.io/account/3gNeqra9pRGWCYwXQehFXECzAb7VHPurUvThPt3s1BPZ
- **Sealed so far:** all 26 cases; `/api/agent` reports `sealedCases: 26` (read 2026-12-07 02:36 UTC; its seal list shows the latest 30 seals). On chain the agent wallet signed 52 seal transactions, read one by one with `getSignaturesForAddress` and `getTransaction`: a first seal for each of the 26 cases (20 between 12:26:10 and 13:09:03 UTC on 2026-12-06, then UP, IR, QCAT and maxxxing later that day and insane and PMC at 02:16:08 and 02:22:17 UTC on 2026-12-07), and a second seal for each, written between 02:27:51 and 02:29:14 UTC on 2026-12-07 after the current engine re-ran every case. Each second seal names the first in its `prev`, and no verdict level changed between the two. Each of the 26 case files in `data/cases` hashes to the value its latest seal carries.
- **pup's seals:** the first, slot 478181098, 2026-12-06 12:26:10 UTC: [solscan.io/tx/2jqjMweaYNBqfbokCCkmFhpXhEJEN8yVDcMQeX76eyFrzWctKMPdC2PXTS9EjVtW7yEgnL5dB2b4djNWX9NnxVep](https://solscan.io/tx/2jqjMweaYNBqfbokCCkmFhpXhEJEN8yVDcMQeX76eyFrzWctKMPdC2PXTS9EjVtW7yEgnL5dB2b4djNWX9NnxVep), memo `rugdetective/1 FyGDTJSS1U6F3kgiAxZZAppF1XyzoByg4gTPMcADpump proven sha256:cc5fb10ff2cca9fb14afff0af8b6671795f786a231a028dae18dc4a09031606c prev:-`. The latest, slot 478417926, 2026-12-07 02:28:48 UTC: [solscan.io/tx/62JD94MrttYgfGHK32Q6cRUW77mzk4VAdcL9ya3eL3TMEwaQnWNiRWV2MFcnAR7AibcH8Kb3wLMFsrmik5gPLXCZ](https://solscan.io/tx/62JD94MrttYgfGHK32Q6cRUW77mzk4VAdcL9ya3eL3TMEwaQnWNiRWV2MFcnAR7AibcH8Kb3wLMFsrmik5gPLXCZ), memo `rugdetective/1 FyGDTJSS1U6F3kgiAxZZAppF1XyzoByg4gTPMcADpump proven sha256:9e29dd48a99c25192990b5a41fa352e8d1d617cf0d3f2f29ae799f213cd4ba7e prev:2jqjMweaYNBqfbokCCkmFhpXhEJEN8yVDcMQeX76eyFrzWctKMPdC2PXTS9EjVtW7yEgnL5dB2b4djNWX9NnxVep`. The case page shows the latest and lists the first under "Earlier seals of this case".
- **Measured fee:** read as `meta.fee` from all 52 seal transactions on chain: 6,532 to 7,247 lamports per seal (5,000 lamports signature fee plus a priority fee), 358,467 lamports (0.000358467 SOL) for all 52. The 26 first seals cost 6,532 to 6,545 lamports each (170,115 in all) and used 65,739 to 66,300 compute units; the 26 seals of 2026-12-07 cost 7,233 to 7,247 lamports each (188,352 in all) and used 96,180 to 96,821 compute units. The units follow the memo's length: the first seals' memos are 143 to 145 bytes (`prev:-`), the second seals' 230 to 232 bytes, because `prev` names the first seal's signature (87 or 88 characters). The priority fee follows the units: the unit limit is the simulated units times 1.15 plus 1,000, at 20,000 micro-lamports a unit (`src/seal.mjs`).

**Check a case yourself.** `scripts/verify.mjs` uses only Node built-ins and `public/canonical.js`, so it runs right after `git clone` with no `npm install` and no key. It reads the case and its seal list from the site, reads every seal transaction straight from `api.mainnet-beta.solana.com` (never through the site), names the network from the RPC's genesis hash, and checks the memo format, the token, the signer, the hash of the case shown and the hash of the stored evidence file:

```
node scripts/verify.mjs FyGDTJSS1U6F3kgiAxZZAppF1XyzoByg4gTPMcADpump https://rug-detective-weld.vercel.app
```

Output of that command on 2026-12-07 (abridged):

```
Seal list from https://rug-detective-weld.vercel.app/api/cases/FyGDTJSS1U6F3kgiAxZZAppF1XyzoByg4gTPMcADpump/seals (2 confirmed seals, cluster mainnet-beta)

Seal 1 of 2 (latest): 62JD94MrttYgfGHK32Q6cRUW77mzk4VAdcL9ya3eL3TMEwaQnWNiRWV2MFcnAR7AibcH8Kb3wLMFsrmik5gPLXCZ
  PASS  transaction found on Solana mainnet-beta in slot 478417926, 2026-12-07 02:28:48 UTC
  PASS  the transaction succeeded
  PASS  memo format: rugdetective/1 FyGDTJSS1U6F3kgiAxZZAppF1XyzoByg4gTPMcADpump proven sha256:9e29dd48a99c25192990b5a41fa352e8d1d617cf0d3f2f29ae799f213cd4ba7e prev:2jqjMweaYNBqfbokCCkmFhpXhEJEN8yVDcMQeX76eyFrzWctKMPdC2PXTS9EjVtW7yEgnL5dB2b4djNWX9NnxVep
  PASS  memo names this token
  PASS  signed by the agent wallet 3gNeqra9pRGWCYwXQehFXECzAb7VHPurUvThPt3s1BPZ
  PASS  memo hash matches the seal list
  PASS  memo hash matches the case shown: sha256:9e29dd48a99c25192990b5a41fa352e8d1d617cf0d3f2f29ae799f213cd4ba7e
  PASS  stored evidence file hashes to the memo hash

Seal 2 of 2: 2jqjMweaYNBqfbokCCkmFhpXhEJEN8yVDcMQeX76eyFrzWctKMPdC2PXTS9EjVtW7yEgnL5dB2b4djNWX9NnxVep
  PASS  transaction found on Solana mainnet-beta in slot 478181098, 2026-12-06 12:26:10 UTC
  PASS  the transaction succeeded
  PASS  memo format: rugdetective/1 FyGDTJSS1U6F3kgiAxZZAppF1XyzoByg4gTPMcADpump proven sha256:cc5fb10ff2cca9fb14afff0af8b6671795f786a231a028dae18dc4a09031606c prev:-
  PASS  memo names this token
  PASS  signed by the agent wallet 3gNeqra9pRGWCYwXQehFXECzAb7VHPurUvThPt3s1BPZ
  PASS  memo hash matches the seal list
  PASS  stored evidence file hashes to the memo hash

Result: PASS. The case is byte for byte the evidence the agent wallet sealed on Solana mainnet-beta in slot 478417926 (2026-12-07 02:28:48 UTC).
```

The first seal's evidence file is still served, so the older version of the case can be checked too; the case shown matches only the latest seal.

The script also takes another RPC and an expected wallet address as options (see its usage line). Without a site URL it checks this folder's `data/cases` against the local seal list in `data/seals`, which only the sealing server has.

A seal proves the evidence was not edited after it was written to Solana. It does not prove the verdict is right.

## The agent

The agent is the server plus four parts: watch mode decides what to investigate, the job queue runs one investigation at a time, the sealer writes each finished case to Solana, and the MCP server lets other agents use it.

### Watch mode (`src/watch.mjs`)

With `WATCH=1` the server runs a scan every `WATCH_INTERVAL_MIN` minutes (default 30; the live server runs every 240, as `/api/status` shows):

1. One CoinGecko megafilter request: pump.fun and PumpSwap pools on Solana created in the last 24 hours, with $50,000 or more of 24 hour volume and a 24 hour price change of minus 80% or worse.
2. Rules that need no data: skip a pool with no token address, a pair that is not against SOL, a token already investigated or in progress, or one tried twice.
3. For each remaining pool, its minute candles (one request each), scored as *steepest one-minute fall (%) times log10(max(1, volume of that minute / median volume of the minutes with trades))*, and 0 when the fall is under 30% (`FORMULA`). A token listed with two pools keeps its best pool.
4. The top `WATCH_MAX_PER_RUN` scores (default 2) are queued. Once per UTC day one more eligible crash is drawn at random as a **control** (seeded by the UTC date, from the candidates sorted by mint, so anyone can repeat the draw), so the agent's picks can be compared with chance.

A run makes at most 25 CoinGecko requests (plus up to 5 retries of the one call during which CoinGecko first fails), and watch mode pauses for the month once `WATCH_CREDIT_CAP` Helius credits are used, leaving room for requests from people.

**Decision log.** Every run is kept (the last 50, in `data/watch.json`) with every candidate pool, its score, its decision (`investigate`, `control` or `skip`) and the reason in plain words. `/api/agent` returns the last 10 runs and the `/agent` page shows them next to the cases they opened. The first live run with a full decision log, at 2026-12-06 14:12:12 UTC, read 20 pools with 17 CoinGecko requests (the pool list and 16 minute series) and decided:

| Decision | Pools | Reason, as logged |
| :- | :- | :- |
| `investigate` | 1 | UP (`E7NF5SXkLybXKQkKFJ97zUtcoE6eBvZYmwbudNL4pump`), score 193.9: `picked: 64.6% one-minute fall, volume 1,008x the median minute` |
| `control` | 1 | IR (`FgW5h66fLCs9zEpga3FGt5Tb6ZeSDRbbJyLH6xhrijNE`): `control: random pick among 14 eligible crashes` |
| `skip` | 13 | `lower score than UP / SOL` |
| `skip` | 1 | `steepest minute 99.9%, but its volume was not above the median minute` |
| `skip` | 2 | `not a SOL pair` |
| `skip` | 2 | `already investigated` (Blep and QROK) |

It picked one of the 15 ranked pools; the code picks the top `WATCH_MAX_PER_RUN` of them, so the live server runs with one pick per run plus the daily control (`/api/status` does not show the setting); each of the 4 runs with a full decision log up to 2026-12-07 02:12 UTC queued one pick. Runs recorded before this version of watch mode list only the token they queued. The latest run when this was written, at 2026-12-07 02:12 UTC, found 20 pools, scored 15, picked insane (`picked: 67.2% one-minute fall, volume 158x the median minute`) and drew PMC as the control (`control: random pick among 13 eligible crashes`).

### Job queue (`src/jobs.mjs`)

One investigation runs at a time (it keeps CoinGecko and RPC use inside their limits); the rest wait in line. The line survives a restart (`data/jobs/state.json`), progress streams to the browser over server-sent events (`/api/jobs/<id>/events`), a finished job's result stays readable for a week (its progress log for an hour), and the waiting estimate is the average of the last 10 runs. When a job finishes, the seal is written in the background and never fails the job. A retry pass runs every 10 minutes: a seal that could not be sent is tried again after 5, 10 and 20 minutes, then every 30 minutes; one that could not be sent for 24 hours, or whose 5 signed transactions did not land, is marked failed, and that case version is tried again after 6 hours (`src/seal.mjs`).

Guards on new investigations (`src/server.mjs`): saved cases are always free; new ones are limited per IP per hour (`INVESTIGATIONS_PER_IP_PER_HOUR`, default 4), for the whole server per hour (`INVESTIGATIONS_PER_HOUR`, default 20) and by the queue length (`QUEUE_MAX`, default 10), and stop at the monthly CoinGecko and Helius caps. A POST must be JSON, and a browser POST must come from the site itself (or an origin in `ALLOWED_ORIGINS`). Re-running a saved case needs `ADMIN_TOKEN`.

### MCP server (`src/mcp.mjs`)

The same agent runs as an MCP server over stdio, so you can drive it from your own Claude app. After `npm install` in a clone, add it to Claude Code with:

```
claude mcp add rug-detective node /absolute/path/to/rug-detective/src/mcp.mjs
```

or to Claude Desktop in `claude_desktop_config.json`:

```json
{ "mcpServers": { "rug-detective": { "command": "node", "args": ["/absolute/path/to/rug-detective/src/mcp.mjs"] } } }
```

| Tool | What it does |
| :- | :- |
| `investigate_token` | runs a full investigation of a token (or returns the saved case) and answers with the verdict, findings and Solscan links |
| `get_case` | the saved case of a token |
| `list_cases` | every saved case with its verdict |
| `get_wallet` | roles, trades, funding trail and exits of one wallet in a case |
| `trace_wallet_funding` | follows the SOL that reached a wallet before a given transaction back through relays to its source |
| `verify_case` | reads the latest seal of a case from Solana and checks it against the case as saved |
| `agent_log` | the agent wallet and its seals, the recent watch runs with every decision, the credits used |

The MCP server reads the keys from the repository's `.env` and the cases from its `data` folder: `get_case`, `list_cases` and `get_wallet` work on the 26 saved cases with no key; `investigate_token` needs `COINGECKO_API_KEY`; `verify_case` needs the local seal list, so on a clone use `scripts/verify.mjs` with the site URL instead.

### No language model in the live pipeline

The live site uses no LLM API key: `/api/status` reports `"memo": "template"`. The verdict and findings come from the fixed rules above, and the case memo is a template built only from the findings' own sentences (`src/memo.mjs`). Each candidate sentence cites the findings it uses and is run through `checkMemo`, which tests numbers, units, times, addresses, signatures and evidence words against exactly those findings; a sentence that fails is shortened or dropped. A test checks that the template memo of every saved case passes the checker (`test/memo.test.mjs`). The lead names the verdict's group, how many of it sold in the crash and, when the case has them, the group's wallets that sold out before the peak; that sentence has a shorter form, without the time, used when the memo would be too long. Optional sentences are added by importance up to 1,600 characters, and a memo of needed sentences alone may reach 1,800 (`TEMPLATE_LIMITS`). The code has an optional path in which Claude writes the memo when `ANTHROPIC_API_KEY` is set, checked the same way with one retry and a fallback to the template; the live site does not use it, and none of the 26 saved memos was written that way (every one has `"mode": "template"`). The case field `memo.checked` refers to that Claude path and stays `false` for a template memo, whose sentences were filtered by the checker as they were assembled.

## How the CoinGecko API is used

All calls go to the CoinGecko Pro API with the key in `COINGECKO_API_KEY` (`src/coingecko.mjs`), through one rate limiter (`CG_RPM`, default 400 a minute), with retries, a monthly cap (`CG_MONTHLY_CAP`, default 450,000) and a disk cache for trade windows that ended more than an hour ago.

| Endpoint | Used for |
| :- | :- |
| `/onchain/networks/solana/tokens/{mint}` | name, decimals, supply, price, launchpad status and migration |
| `/onchain/networks/solana/tokens/{mint}/info` | developer (fee recipient) address, mint and freeze authority, holders |
| `/onchain/networks/solana/tokens/{mint}/pools` | the bonding curve and DEX pools |
| `/onchain/networks/solana/tokens/{mint}/trades/range` with `include_anomalous=true`, 300 a page | every trade of the window: signer, side, amounts, USD and SOL prices, slot, signature |
| `/onchain/simple/networks/solana/token_price/So11111111111111111111111111111111111111112` | the SOL price for USD figures |
| `/onchain/pools/megafilter` | watch mode: crashed pump.fun and PumpSwap pools under 24 hours old |
| `/onchain/networks/solana/pools/{pool}/ohlcv/minute` | watch mode: minute candles to score each candidate |

**Calls per case (measured, `usage.firstRun` in the case files).** A run makes one call per page of trades plus 4 (token, info, pools, SOL price). Of the 19 cases whose first run is recorded, 18 made 33 to 117 CoinGecko calls on that run (median 58 over the 13 version 1 runs). pup's 32,522 trades took 119 trade pages (`window.cgCalls`). PMC's first run made 604 calls: its 177,682 trades hit the cap of 600 trade pages (`window.truncated`, see [Cost and limits](#cost-and-limits-of-one-case)). Opening a saved case on the site makes no CoinGecko or RPC call: the server sends the saved file. Re-running a saved case over its cache makes 4 calls, because finished trade windows come from the cache: 20 of the 26 case files show `usage.coingeckoCalls: 4` (the 18 local re-runs, P=3N15 and SURVIVE), and the other 6 server re-runs show 5 to 7. A watch run adds one megafilter request and one minute series per scored pool (17 requests in the run shown above).

**Why `include_anomalous=true` matters.** In pup's dump second CoinGecko flags 57 of the 68 trades as anomalous and leaves them out by default: that second would show 28.92 SOL of selling instead of 271.1 SOL, and the dump would look like an ordinary sell-off. The agent always includes them, keeps them out of the price line (their prices are outliers) and counts them in volume and flows.

## How Solana is used

CoinGecko attributes a trade to the wallet that sent it and does not cover SOL transfers, signers, fee claims or bundles, so everything about the money itself comes from Solana RPC (`src/solana.mjs`):

| Method | Used for |
| :- | :- |
| `getTransactionsForAddress` (Helius) | full transactions of an address before or after an anchor slot in one call: funding traces, exit traces, the dev's window, activity checks (10 credits a call) |
| `getSignaturesForAddress` | the same without Helius: the signatures right before a first buy (`before`) or after a last sell (`until`) |
| `getTransaction` (jsonParsed) | balance changes, signers, fee payer, program logs (creator fee claims, fee sharing, create) (1 credit) |
| `getBlock` (signatures only) | the real order of trades inside one slot, when it changes how much a group held at once |
| `getBalance` | the agent wallet balance on `/agent` |
| `getLatestBlockhash`, `simulateTransaction`, `sendTransaction`, `getSignatureStatuses`, `getBlockHeight`, `getBlockTime`, `getTransaction` | writing a seal, confirming it and reading it back (`src/seal.mjs`) |
| `getGenesisHash`, `getTransaction` | `scripts/verify.mjs`: which network the RPC serves, and the seal transaction itself |

With `HELIUS_API_KEY` (or any full-history `SOLANA_RPC_URL`) that endpoint answers everything. Without one, `solana-rpc.publicnode.com` is used for `getTransaction` only (it keeps about two days of address history and silently returns fewer signatures) and `api.mainnet-beta.solana.com` for history, with one limiter per method under its limit of about 10 calls per method per 10 seconds. Jito's public bundle API (`bundles.jito.wtf`) says which launch transactions, and which transactions of traced wallets, landed in one bundle. Every transaction and history read is cached on disk, so re-running a case with the same engine costs no new RPC calls.

**Credits per case (measured).** The engine counts Helius credits as 10 per answered `getTransactionsForAddress` call and 1 per other answered call (`src/solana.mjs`; an attempt retried after a rate limit or server error counts as a call but costs no credits); UP's re-run by the current engine on 2026-12-07 made 140 calls of `getTransactionsForAddress` and 26 of `getTransaction`: 140 x 10 + 26 = 1,426 credits (`usage.rpcByMethod`, `usage.heliusCredits`).

- The 13 version 1 first runs (`usage.firstRun`) made 182 to 650 RPC calls (median 518) for 1,800 to 6,450 Helius credits (median 5,140).
- The six latest first runs on the live server, made by version 2 before 2026-12-07: UP (`E7NF5SXkLybXKQkKFJ97zUtcoE6eBvZYmwbudNL4pump`), IR (`FgW5h66fLCs9zEpga3FGt5Tb6ZeSDRbbJyLH6xhrijNE`), QCAT (`Brk2SAbo4gVF7BsjiKyNztVXkZDycfhMHkHmSQu9YfvX`), maxxxing, insane (`6E5fvvGPJUEhFgjz58tEwppXFYTsqaMFoyHXj2FEahhd`) and PMC made 823 to 1,224 RPC calls for 6,945 to 10,744 Helius credits, in 217 s to 367 s (table below).
- The current engine's re-runs of 8 cases on the server machine (those six, P=3N15 and SURVIVE), over the cache of their earlier runs, made 36 to 344 new RPC calls for 141 to 3,404 credits, in 53 s to 162 s (table below).
- Across the 26 case files the current engine reads 313 to 2,559 RPC results per case (median 1,009; `usage.rpcCalls` plus `usage.cached.rpc`), pup being the largest.

Each investigation has a budget of 12,000 RPC calls; wallets past it are skipped and count with the failed traces (more than 20% of them makes a case inconclusive when no group sets the verdict).

## Setup and run

Requires Node.js 20.12 or newer (`process.loadEnvFile`).

```
git clone https://github.com/chotimontheway/rug-detective
cd rug-detective
npm prefix
npm install
cp .env.example .env
npm start
npm test
```

Run npm from the repository folder: `npm prefix` must print that folder. If it prints a parent folder (a home folder with its own `package.json`, for example), `npm install` would install there instead.

`npm start` serves the site and API on http://127.0.0.1:8810. Without `COINGECKO_API_KEY` the server only shows the saved cases. A command line investigation: `node src/cli.mjs <mint>`. Watch mode alone, without the web server: `npm run watch`.

### Environment

Read by `src/config.mjs` from `.env` or the environment. The first group is in `.env.example`; the rest can be added to `.env`.

| Variable | Default | Purpose |
| :- | :- | :- |
| `COINGECKO_API_KEY` | | required for new investigations and watch mode (Analyst plan or above for the on-chain trades endpoints) |
| `HELIUS_API_KEY` | | recommended: a full-history Solana RPC with `getTransactionsForAddress` |
| `SOLANA_RPC_URL` | | any other full-history RPC, used for every method when set |
| `SOLANA_RPC_RPS` | 8 | requests per second to that RPC |
| `PORT` | 8810 | web server port |
| `INVESTIGATIONS_PER_IP_PER_HOUR` | 4 | new investigations per visitor IP per hour |
| `WATCH`, `WATCH_INTERVAL_MIN`, `WATCH_MAX_PER_RUN` | 0, 30, 2 | watch mode on, minutes between runs, cases opened per run |
| `WATCH_CREDIT_CAP` | 600000 | Helius credits a month after which watch mode pauses |
| `CG_MONTHLY_CAP`, `CG_RPM` | 450000, 400 | CoinGecko calls a month and a minute |
| `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL` | | optional Claude memo path; not used on the live site |
| `INVESTIGATIONS_PER_HOUR`, `QUEUE_MAX` | 20, 10 | new investigations per hour for the whole server, and how many may wait |
| `MANUAL_CREDIT_CAP` | 900000 | Helius credits a month after which requested investigations pause |
| `PROXY_SECRET` | | the path secret of the Vercel rewrite (see Hosting); at least 24 letters, digits, `-` or `_` |
| `ALLOWED_ORIGINS` | | other browser origins allowed to start investigations |
| `ADMIN_TOKEN` | | lets the operator re-run a saved case |
| `SEAL_SECRET` | | the agent wallet key; empty means cases are not sealed |
| `SEAL_RPC_URL`, `SEAL_CLUSTER` | main RPC, mainnet-beta | where seals are sent and read |
| `CASES_DIR`, `SEALS_DIR` | `data/cases`, `data/seals` | other folders for test runs |

Keys stay on the server: the browser only ever receives case data.

## Hosting

An investigation runs for minutes and keeps a disk cache, more than a serverless function allows, so the live site is split in two:

- **Server (a small VPS).** `node src/server.mjs` with the keys, `WATCH=1`, `WATCH_INTERVAL_MIN=240` (as `/api/status` shows), `PROXY_SECRET` and `SEAL_SECRET` in `.env`. It runs the investigations, the queue, watch mode, the caches and the sealer. The seal wallet is made on the server with `node scripts/seal-keygen.mjs`, which writes `SEAL_SECRET` into `.env`, prints only the public address and asks for about 0.02 SOL of fees; `node scripts/seal.mjs <mint>` seals saved cases that have no current seal.
- **Front end (Vercel).** With `PROXY_SECRET` set to the server's value, run `scripts/build-demo.mjs` with its `api` option set to the server's base URL, `http://<server>:<port>` (the exact command is in the usage lines at the top of the script). It builds `dist/rug-detective`: the files of `public/` and a `vercel.json` that rewrites every `/api` call to the server under `/via/<secret>/` (the secret is `PROXY_SECRET`). Only requests under that path may name the visitor's IP in `x-forwarded-for`; anyone calling the server port directly is counted by their own address. Then deploy `dist/rug-detective` to Vercel as a production deployment (the deploy command is in the same usage lines).

Without the `api` option the build is a static copy of the saved cases with a small function that opens saved cases and refuses new ones. Either build stops if any file in it holds the value of a key from `.env` or the environment (the proxy secret is allowed only in `vercel.json`, which Vercel does not serve), or anything shaped like a known key.

## Cost and limits of one case

Measured on the live server with Helius ([Engine versions](#engine-versions)). Version 1 made the 13 first runs recorded in `usage.firstRun` in `data/cases` (2026-12-04 to 2026-12-06); the case files were later rebuilt from the cached chain data, last by the current engine on 2026-12-07:

| First run, version 1 | Lowest | Median | Highest |
| :- | :- | :- | :- |
| Trades in the window | 4,981 | 13,991 | 31,436 |
| CoinGecko calls | 33 | 58 | 117 |
| Solana RPC calls | 182 | 518 | 650 |
| Helius credits | 1,800 | 5,140 | 6,450 |
| Time | 53 s | 115 s | 202 s |

The six latest first runs, opened by watch mode on the live server and made by version 2 before 2026-12-07 (`usage.firstRun`; trades from `window.trades`):

| First run | Date (UTC) | Trades in the window | CoinGecko calls | Solana RPC calls | Helius credits | Time |
| :- | :- | :- | :- | :- | :- | :- |
| UP | 2026-12-06 14:17 | 14,601 | 62 | 1,224 | 10,744 | 308 s |
| IR | 2026-12-06 14:21 | 8,568 | 44 | 902 | 7,716 | 228 s |
| QCAT | 2026-12-06 18:15 | 6,578 | 39 | 823 | 6,945 | 217 s |
| maxxxing | 2026-12-06 22:16 | 9,741 | 44 | 903 | 7,502 | 239 s |
| insane | 2026-12-07 02:16 | 6,281 | 34 | 883 | 7,346 | 229 s |
| PMC | 2026-12-07 02:22 | 177,682 | 604 | 1,111 | 10,524 | 367 s |

The current engine's re-runs on the server machine, in a separate copy with its own cases folder, between 02:02 and 02:26 UTC on 2026-12-07, before the live site switched to it at 02:29 UTC; they read over the cache of the earlier runs (`usage` in each case file, the same numbers as the re-run logs). The Jito column counts requests to Jito's bundle API: each transaction lookup, each read of a bundle a lookup found, and each retry is one request, so it can pass the caps on lookups:

| Re-run | New CoinGecko calls (cached trade pages) | New RPC calls (cached reads) | Helius credits | Jito API requests (cached) | Time |
| :- | :- | :- | :- | :- | :- |
| UP | 6 (56) | 166 (1,205) | 1,426 | 82 (60) | 134 s |
| IR | 5 (39) | 43 (951) | 322 | 44 (47) | 59 s |
| P=3N15 | 4 (74) | 42 (1,143) | 141 | 65 (47) | 75 s |
| SURVIVE | 4 (38) | 41 (991) | 275 | 39 (43) | 53 s |
| maxxxing | 6 (38) | 107 (984) | 692 | 97 (57) | 123 s |
| QCAT | 5 (34) | 39 (885) | 264 | 45 (51) | 57 s |
| insane | 6 (28) | 36 (934) | 279 | 45 (55) | 57 s |
| PMC | 7 (597) | 344 (1,034) | 3,404 | 31 (12) | 162 s |

The other 18 cases were re-run by the current engine on the development machine from the cached chain data of their earlier runs; the final pass made no new RPC calls and 4 CoinGecko calls each, in 6 s to 16 s (`usage` in their case files). These re-runs over a cache show what the new checks add, not what a fresh case costs: no fresh case had been run by the current engine on the live server when this was written (2026-12-07 02:36 UTC).

A seal costs 6,532 to 7,247 lamports (all 52 seal transactions, read on chain; details under [On-chain seals](#on-chain-seals)). Opening a saved case: no calls. Re-running it with the same engine over its cache: 4 CoinGecko calls and no RPC calls; a newer engine's re-run adds the reads of its new checks (36 to 344 new RPC calls in the 8 server re-runs above). On public RPC with no Helius key it is much slower: the version 1 run of pup in [`data/pup-run.log`](data/pup-run.log) made 2,333 RPC calls in 812 s with its trade pages already cached, and a version 1 watch run of FAIL on 2026-12-03 made 58 CoinGecko calls and 6,227 RPC calls (539 `getSignaturesForAddress`, 5,688 `getTransaction`) in 1,129 s (from a log kept on the development machine).

Per case the engine reads at most: 600 pages of trades, 12,000 RPC calls, 150 crash burst sellers traced (sellers of other bursts are added only while the burst sellers number under 70), 30 wallets traced late after trades moved, 120 transactions for relayed trades, 30 sponsor checks, 15 sniper checks, 40 Jito lookups of launch transactions (raised once to 80), 30 Jito lookups for cross-token bundles, 10 sellers read for where their tokens came from (30 transactions each), 40 sells for SOL handed to the next buyer, 30 reads of busy exit addresses and 10 blocks for slot order. When a cap cuts a check short, the case file records it (`window.truncated`, `dataQuality`, the limits, or missing evidence).

Caps the 26 case files hit:

- **Trade pages.** PMC's 177,682 trades hit the cap of 600 pages (`window.cgCalls: 600`, `window.truncated: true`), and its limits say: "The trade history was longer than the call cap allows; later trades in the window are missing." Its window runs from 2026-12-06 04:02:42 to 2026-12-07 02:15:06 UTC; its minute series runs from 04:03 to 00:11 UTC and has 4 gaps of more than 30 minutes, the longest from 21:29 to 00:11 UTC. The launch, the peak (05:20 UTC) and the crash are inside the trades read. PMC also hit the 120 relayed trade reads, the 40 sells read for SOL handed on (25 more were not read), and its dev's history was read only up to 2026-12-06 18:18:29 UTC; each has its own line in the limits.
- **Cross-token bundles.** All 26 cases used the 30 lookups (links came of them in QROK, PMC and OpenFile only) and say so in a limits line ("Only 30 of the transactions in which traced wallets signed together or sold in one slot were checked against Jito's bundle records for trades of other tokens.").
- **Launch bundles.** 14 cases needed more than 40 launch lookups; maxxxing used all 80 and its limits say "Only the first 80 transactions were checked against Jito's bundle records."
- No case hit the 150 crash burst sellers (Jesus traced the most burst sellers, 110) or the 30 late traces.

## What the method cannot show

- Wallets funded from an exchange, a bridge or a long-used wallet cannot be linked by funding. An operator who funds every wallet that way, and never co-signs, bundles or sends money back, is graded weak or not found. "No group" is not proof that a token is safe.
- The busy rule errs towards not linking: an operator that routes through an address with 1,000 or more of its own value-moving transactions in 6 hours loses that tie. One that pads an address with empty transactions keeps the tie: a link with that address is kept as likely only, and a funding source padded that way is treated as an ordinary wallet.
- A `token_transfer` or `fee_share` link needs only the sender's signature: a wallet that receives 0.01% of the supply or more from a group wallet in a plain transfer, or that the creator names as a fee recipient, is tied to that group by a proven link without signing anything.
- The hardened sniper rule looks at up to 8 other launches per checked wallet, found in 40 of its transactions before the placement and 40 after, and at the first 8 transactions after each launch's create. A real sniper whose launches in that view had no other buyer, or that the reads found tied to it or to the dev, keeps its placement link as likely, so a bot can still join a likely group.
- Cross-token bundles are asked about 30 transactions per case, and every case used all 30 (pup had 213 candidates). A bundle that ties two wallets through trades of other tokens can be missed.
- A crash seller is counted through a funnel only when the tokens moved from wallet to wallet inside the same group. Tokens that pass through a wallet the case did not group are not followed past it.
- Where oversold tokens came from is read for 10 sellers per case, 30 transactions each; a read that did not reach the start of the account says so (`complete: false`) and a sender under 10% of the excess is not named.
- "Sold out before the peak" counts SOL-paired trades of this token only, and a wallet counts as sold out only when it held under 1% of its own biggest holding at the peak; one that kept 1% or more counts as not sold out, unless the whole group is sold out by the group test above. A net under 10 SOL is not put in the label.
- A group tied only by same moment bundle links is left out of the count of other crash groups, so an operator that ties its wallets only that way is not counted there, though its group is still shown.
- A one-minute cliff under 20% of the crash's biggest fall does not make crash sellers, so an operator's wallets that sold only in such a small late cliff are not counted for the crash.
- When the creator fee recipient is a program account, its payouts go to holders and no claim is signed, so those fees are not counted as anyone's take.
- When the trade history is longer than 600 pages (PMC), the later trades of the window are missing; the case says so in its limits.
- Only a bounded set of wallets is traced (289 in pup). The small-wallet figure is a sample of 60 with a 95% Wilson range, and a lower bound.
- CoinGecko attributes a trade to the wallet that sent it. Relayed trades are moved only where their transaction was read (up to 120 per case).
- Group results count SOL-paired trades only; transaction fees and tips are not subtracted. A pump.fun creator fee claim collects the fees of every token of that creator, so fees are given as "up to".
- When CoinGecko lists no bonding curve pool for a token, its curve trades are missing, and the case says so.
- Labels in `data/addresses.json` (390 addresses: bots, services, launchpads, programs) only name an address and keep labelled bots, services, launchpads and programs out of the launch buyer, big buyer and top earner slots; a label never changes an evidence level.
- The memo checker tests values, words and the roles next to an address, not the full meaning of a sentence (`src/memo.mjs`). Each memo sentence therefore lists the findings it cites, and the page links them.
- Solana tokens that CoinGecko lists only; a window of 2 to 72 hours.

## Screenshots

| | |
| :- | :- |
| ![Home page: the featured pup case with its pre-peak line, the agent's last scan, the counts by stamp and the first row of case files](docs/screenshots/home.png) | ![The pup case: PROVEN verdict with the line on the wallets that sold out before the peak, the seal of 2026-12-07 and the memo](docs/screenshots/case-pup.png) |
| ![Timeline and evidence of the pup case: the crash events on the chart and the first three numbered exhibits with their Solscan links](docs/screenshots/evidence.png) | ![The agent page: the agent wallet with its balance and 26 sealed cases, and the first seals of the seal feed](docs/screenshots/agent.png) |
| ![The QTERM case on a phone: the verdict card with the PROVEN stamp, the pre-peak line, the other groups with crash sellers named, and the side list of tied groups](docs/screenshots/mobile.png) | |

## Demo film

Watch it: https://youtu.be/38KrqxjqHns

`node video/render.mjs` makes the demo film, `dist/video/rug-detective-demo.mp4` (1920 by 1080, 30 frames a second, 2 min 48 s, H.264 with AAC sound). It runs the real app on a local port and films it frame by frame in a headless Chrome or Edge: `video/director.js` moves a camera over the app's pages and draws the cursor and captions, `video/cards.js` draws the title, problem, MCP and closing scenes, and the music is made by code (`video/music.mjs`, no samples) on the same clock (`video/timeline.mjs`, 90 beats a minute, 63 bars). The numbers on screen come from the saved cases and seal files, the watch log, the run log of the pup case (`data/pup-run.log`, replayed faster than it ran), a read of the live site's `/api/agent` and `/api/status`, and real calls to the MCP server. It needs `npm install`, ffmpeg on the PATH, and Chrome or Edge at their usual Windows install paths. The film itself is not stored in this repository (`dist/` is ignored).

## Project layout

```
src/
  config.mjs              settings from .env; keys stay on the server
  coingecko.mjs           CoinGecko client: limiter, retries, monthly cap, cache
  solana.mjs              RPC routing, history around an anchor, decoding, activity checks
  engine/collect.mjs      token, pools, create transaction, trades
  engine/ledger.mjs       ledger, market cap, bursts, cliffs, relayed rows
  engine/select.mjs       which wallets to trace
  engine/trace.mjs        funding and exit traces through relays, the dev's window, fee claims
  engine/links.mjs        the 9 link kinds, sponsor and sniper checks, cross-token bundles, token origins
  engine/jito.mjs         Jito bundle records
  engine/labels.mjs       known address labels (data/addresses.json)
  engine/analyze.mjs      groups, grades, crash sellers, findings, verdict
  engine/investigate.mjs  the pipeline
  engine/context.mjs      per-investigation counters
  engine/format.mjs       number and time formats
  memo.mjs                template memo, checkMemo, optional Claude path
  seal.mjs                case seals on Solana
  agent.mjs               GET /api/agent
  server.mjs              web app and JSON API
  jobs.mjs                job queue with live progress
  watch.mjs               watch mode and its decision log
  mcp.mjs                 MCP server
  cli.mjs                 command line
  util.mjs                limiter, seeded sample, Wilson interval, usage counters
public/
  index.html, style.css   the web app (plain HTML, CSS and JS, no build step)
  app.js                  pages: home, case file, job progress, agent
  dom.js                  DOM helpers (every value inserted as text)
  lib.js                  verdict stamps (tie variant), headlines, formats
  charts.js               case page charts (SVG)
  canonical.js            the sealed bytes, shared by the server, verify.mjs and the browser
scripts/
  verify.mjs              check a case against its seals (no install, no key)
  seal.mjs                seal saved cases
  seal-keygen.mjs         make the agent wallet on the server
  rememo.mjs              rewrite memos from the saved findings (no RPC or CoinGecko calls)
  build-demo.mjs          build the Vercel front end
  test.mjs                run every test
data/cases/               the 26 saved cases
data/addresses.json       known address labels
data/pup-run.log          the run log of a version 1 pup investigation (replayed in the demo film)
research/scripts/         the scripts of the first manual investigation of pup
test/                     unit tests (node:test)
video/                    the demo film
```

## Tests

`npm test` runs every file in `test/` with the built-in Node test runner (`scripts/test.mjs`): 464 tests in 22 files, all passing on 2026-12-07, in about 7 seconds. They cover the ledger and burst rules, wallet selection, traces, every link rule with the sponsor and sniper checks, cross-token bundles and token origins, group grading and the verdict, crash sellers with funnels and the pre-peak exit, the memo checker against every saved case, the canonical hash, the sealer (with a fake RPC), watch mode decisions and the web pages. Sealing tests write only to temporary folders.

## Data attribution

On-chain market data, pools and trades: powered by the [CoinGecko API](https://www.coingecko.com/en/api), on-chain data from [GeckoTerminal](https://www.geckoterminal.com). The site credits it in its footer and next to every case chart, following the [CoinGecko attribution guide](https://brand.coingecko.com/resources/attribution-guide). Transactions, balances, signers and seals: Solana mainnet, read over RPC (Helius on the live server). Bundle records: Jito's public bundle API. Findings describe on-chain behaviour and are not financial advice.

## Licence

MIT, see [LICENSE](LICENSE).
