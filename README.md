# Closeline on Gno.land

[![test](https://github.com/biggamer123/closeline-gnoland/actions/workflows/test.yml/badge.svg)](https://github.com/biggamer123/closeline-gnoland/actions/workflows/test.yml)

**On-chain binary markets on GNOT and real prices, with settlement anyone can trigger and verify.**

Closeline is a Gno-native binary-market application. You buy YES or NO tickets on questions like "Will GNOT's average price be at or above $0.045 on Friday at 4 PM?" Each ticket pays $1 if it's right, the price is the chance, and the most you can lose is what you paid. Market state, the pm-AMM pools, positions and settlement live in Gno realms. A signed price feed supplies observations, and after each deadline anyone can call `Settle`. The realm then applies a published rule, pays every holder in the same transaction and stores a receipt anyone can rebuild. This is a testnet prototype, and trust in the price reporter is an explicit assumption (see [Trust model](#trust-model)).

| | |
|---|---|
| **Live app** | https://closeline-gnoland.vercel.app (Gno.land testnet `onyx-1`, test money, no sign-up or wallet extension) |
| **Markets realm (v2)** | [`gno.land/r/g1cme0uz73ppf59x8ndfzys94z4aqg5fv20j7lc7/closeline2`](https://onyx.testnets.gno.land/r/g1cme0uz73ppf59x8ndfzys94z4aqg5fv20j7lc7/closeline2) |
| **Price log realm** | [`gno.land/r/g1cme0uz73ppf59x8ndfzys94z4aqg5fv20j7lc7/feed`](https://onyx.testnets.gno.land/r/g1cme0uz73ppf59x8ndfzys94z4aqg5fv20j7lc7/feed) |
| **pm-AMM package** | [`gno.land/p/g1cme0uz73ppf59x8ndfzys94z4aqg5fv20j7lc7/pmamm`](https://onyx.testnets.gno.land/p/g1cme0uz73ppf59x8ndfzys94z4aqg5fv20j7lc7/pmamm) |
| **Bot API** | https://closeline-gnoland-bot-production.up.railway.app/health |
| **Code** | https://github.com/biggamer123/closeline-gnoland |
| **Built for** | Gnome Tavern hackathon (Gno.land, DoraHacks), November–December 2026 |

> Testnet and test dollars only. Nothing here is real money. Unaudited hackathon prototype.

## What's new here

1. **Settlement is a realm function anyone can call.** After a deadline, `Settle` averages the prices in a public price log over the settlement window and checks they cover it. It then pays every holder in the same transaction and stores a receipt with every price used and a SHA-256 fingerprint. No key decides a result.
2. **Every order carries a signed, fresh price, and the realm refuses to trade on a stale pool.** The realm verifies the ed25519 signature and the price's age. It refuses only the trade that would profit from a pool that has drifted more than 5 points from the fair chance at that price.
3. **A pm-AMM in Gno, plus volatility bets.** The pm-AMM is the market maker whose curve prices like a digital option, with liquidity shrinking as the deadline nears. It's an importable package, matched against the reference SDK. On top of it: price tickets on 9 assets led by GNOT, volatility markets settled on realized volatility, and Big move, Stays calm and Protect bundles bought atomically.

## Judge in 3 minutes

1. **Open the [live app](https://closeline-gnoland.vercel.app).** A test wallet is made in your browser and funded automatically: test GNOT for fees from the bot, then $100 of test dollars from the realm's `Faucet`. The header shows the Onyx testnet badge and your balance.
2. **Pick a GNOT market** ("Trade GNOT free" in the hero). Open *Rules and settlement* to read the exact rule. The *Live price* line shows the signed price the next order will carry, and how old it is.
3. **Buy $5 of YES or NO.** The quote shows the tickets, the average price, the 2% fee, the payout and the most you can lose. Once it fills, follow *View transaction*. The position appears under *Your tickets*, where *Cash out* sells it back.
4. **Inspect the realm:** [markets and pools](https://onyx.testnets.gno.land/r/g1cme0uz73ppf59x8ndfzys94z4aqg5fv20j7lc7/closeline2), [one market](https://onyx.testnets.gno.land/r/g1cme0uz73ppf59x8ndfzys94z4aqg5fv20j7lc7/closeline2:m/1), [how settlement works](https://onyx.testnets.gno.land/r/g1cme0uz73ppf59x8ndfzys94z4aqg5fv20j7lc7/closeline2:how), and the [price log](https://onyx.testnets.gno.land/r/g1cme0uz73ppf59x8ndfzys94z4aqg5fv20j7lc7/feed).
5. **Verify a settled market:** *Receipts → Verify* rebuilds the receipt from the price log in your browser and checks every step. Tick *Tamper demo* to watch a forged copy fail.

## Architecture

```mermaid
flowchart LR
  subgraph offchain["Off-chain (trusted operator)"]
    APP["Web app<br/>burner wallet, quotes"]
    BOT["Bot<br/>reporter · price signer (ed25519)<br/>keeper · round opener · settle caller"]
    SRC["Price sources<br/>Pyth · Kraken · Jupiter · Nasdaq"]
  end
  subgraph gno["Gno.land onyx-1 (authoritative state)"]
    MK["r/.../closeline2<br/>markets · pools · positions · test dollar<br/>signed-price check · settlement · receipts"]
    FEED["r/.../feed<br/>price log"]
    AMM["p/.../pmamm<br/>pm-AMM maths"]
  end
  SRC -->|read| BOT
  APP -->|"GET /price (signed quote)"| BOT
  APP ==>|"Buy / Sell / BuyBundle tx<br/>(carries signed price)"| MK
  BOT ==>|"Post tx (prices)"| FEED
  BOT ==>|"Settle / Open / keeper Buy tx"| MK
  MK -.->|reads| FEED
  MK -.->|imports| AMM
  APP -.->|"query (MarketsJSON, ReceiptJSON, SamplesJSON)"| MK
  APP -.->|query| FEED
```

Thick arrows are transactions; dotted arrows are reads or imports.

**On-chain, authoritative state:** market terms, pools, positions, test-dollar balances, the price log, registered price signers, settlement results, receipts and the leaderboard.

**Off-chain:** the UI, fetching and signing prices, the keeper and calling `Settle` on time. Anyone else could call `Settle` too.

### Lifecycle of a market

1. **Open:** the house (or anyone, with a $10+ seed) calls `OpenAbove` or `OpenVol`. The pool starts at the model's fair chance.
2. **Trade:** each order brings a price signed seconds earlier. The realm checks it and the stale-pool band, then fills on the pm-AMM curve within the trader's `minOut`.
3. **Feed:** during the settlement window the reporter posts prices every 20 seconds. The log keeps a price only if it lands within 60 seconds of its publish time and is newer than the last one.
4. **Settle:** 90 seconds after the window closes, anyone calls `Settle`. The realm averages the window's prices, applies the coverage check and fallbacks, pays every holder and stores the receipt.
5. **Verify:** the app or anyone rebuilds the receipt from the log and compares the SHA-256 fingerprint.

## Trust model

| | |
|---|---|
| **Impossible for anyone, admin included** | moving money out of a market's pool; changing, back-filling or deleting a kept price; settling before the window closes or by a different rule; changing anyone's tickets |
| **Trusted** | the **reporter** chooses which prices to post, and the **price signer** (the same operator) signs order prices. A compromised signer could sign a false price. That could unlock a stale pool for one side within the band rules, but it can't change a settlement, which reads only the log. |
| **Checked by the realm** | price age (60 s for the log, 90 s for orders), no future timestamps, strictly increasing publish times per asset, uncertainty bands per asset (its tier's, or its own for GNOT), coverage of the settlement window (no gap over 2 minutes), signature validity |
| **Admin powers** | list assets and reporters, register price signers, mark house wallets, mint house test dollars, pause new trades. It can't settle differently, move pool money or edit prices. |
| **Claims we don't make** | "fully trustless" or "decentralized oracle". The accurate claim is **on-chain verifiable settlement from a signed, publicly logged feed**. |

**Roadmap to less trust:** several reporters with the realm taking the median at each time. Prices signed by their source, since Pyth Pro's ed25519 signatures can be checked in Gno with `crypto/ed25519`. A dispute window before payouts.

### Invariants (tested)

- **Solvency:** every YES and every NO ticket in existence (pool plus holders) equals the market's complete sets, and the realm holds at least what it owes across open markets. Payouts can never exceed the market's sets plus fees.
- **Rounding** always favours the pool: outputs are floored and reserves stay on or above the curve.
- **Settlement** is deterministic and once only: a settled market can't settle again, and every market in a group gets the same answer from the same receipt.
- **No payout without coverage:** a window with a gap moves to the next full window. If four fail, every ticket pays 50¢, which conserves funds because each complete set pays $1.
- **Bundles are atomic:** one bad leg means nothing is bought.
- **Parity:** the JavaScript pm-AMM and settlement rule match the Gno code. The receipt text is rebuilt byte for byte; swap outputs match the reference SDK to about 6 significant figures.

### Failure modes

| What fails | What happens |
|---|---|
| Price feed stops in a window | settlement moves to the next full window, then void (50¢ a ticket) |
| Bot or signer offline | no signed quotes, so new orders are refused ("prices unavailable"); open positions and settlement are unaffected, since anyone can call `Settle` |
| Stale pool | the profitable side is refused until the keeper re-prices it |
| Official Onyx RPC down (it goes quiet for minutes to an hour at a time: [gnolang/gno#6604](https://github.com/gnolang/gno/issues/6604)) | the bot and app switch to a community RPC for the same `onyx-1` chain (AviaOne), after checking its chain id and that it is keeping up, and switch back once the official RPC answers; the app's badge reads "backup RPC" meanwhile. Transactions are signed before they are sent, so an RPC can delay one but not change it, and every trade still lands on `onyx-1` and shows on gnoweb. A transaction is never re-sent automatically ([`shared/rpc.js`](shared/rpc.js)) |
| Onyx chain outage | the app shows loading or errors; nothing settles until the chain is back, and the rule still applies afterwards |
| Thin liquidity | liquidity shrinks as the deadline nears, so late large trades move the price a lot; every trade has a `minOut` |
| Malformed input | the realm panics with a plain message, and the transaction changes nothing |

## Settlement rule (version 4, run by the realm)

**Price markets ("above")**
1. The window is the last 15, 30 or 60 minutes before the deadline (by tier). Trading stops when it opens.
2. A price counts if its own publish time is inside the window.
3. The counted prices must cover the window: at least 3, and no gap longer than 2 minutes (a quarter of the window for short test markets), counting the window's start and end.
4. The result is their plain average: **at or above the level → YES**, otherwise NO.
5. If the scheduled window has a gap, the first of the next four full windows after the deadline that passes the same check is used.
6. If none does, every ticket pays 50¢.

**Volatility markets**
1. One boundary price every hour from the start to the deadline, each the average of the prices published in the 5 minutes before the hour.
2. The first and last boundaries, and at least 90% of all of them, must have prices.
3. Realized volatility = √(Σ ln(P_j/P_i)² ÷ years covered), over consecutive boundaries that have prices. **At or above the strike → YES.**
4. Otherwise every ticket pays 50¢.

`Settle` works 90 seconds after the window closes. Since the log refuses prices more than 60 seconds old, no price can be added inside a window once it can be settled. The receipt's canonical text is `Receipt.Text()` in `settle.gno`.

## Signed prices and the stale-pool lock

`Buy(id, side, amount, minOut, priceE8, publishTime, sig)`, `Sell(...)` and `BuyBundle(legs, label, priceE8, publishTime, sig)` carry the asset's price signed over the message `closeline-price|<chain id>|<asset>|<price×1e8>|<publish time>`. Including the chain id means a quote can't be replayed elsewhere. The realm:

1. checks the signature against the registered signers, and that the price is at most 90 seconds old and not from the future;
2. computes the fair chance at that price (the lognormal model the market opened with, using its stored volatility);
3. if the pool is more than 5 points from fair, refuses buying the side that is too cheap or selling the side that is too dear. Everything else fills.

House wallets (the keeper) are exempt, since they re-price the pool. Volatility markets only need a valid, fresh price.

## Pricing

Markets open at the lognormal chance of ending at or above the level:

```
chance(ends at or above K) = Φ( (ln(S/K) − σ²τ/2) / (σ√τ) )
```

σ is implied volatility where a free index exists (Deribit DVOL for BTC, VIX for VOO, GVZ for gold), otherwise 30-day realized. Volatility markets open at `Φ((ln(σ/K) − ν²/2)/ν)`, with ν = 0.35 for a day and 0.25 for a week, at three strikes around σ. The model only sets the opening price; traders set it after that. The keeper nudges price pools back toward fair when they drift more than 5 points (at most 6 trades and $150 an hour, never in the last 10 minutes).

## Assets

| Asset | Price sources (in order) | Tier | Volatility markets |
|---|---|---|---|
| **GNOT** (Gno.land) | Kraken GNOT/USD, mid of the best bid and ask | B | daily, weekly |
| SOL | Pyth on-chain → Pyth Pro → Kraken | A | weekly |
| BTC | Pyth on-chain → Pyth Pro → Kraken | A | daily, weekly |
| VOO (S&P 500 fund) | Pyth Pro → Nasdaq last sale (US hours) | A | none (closes nightly) |
| Gold | Pyth on-chain → Pyth Pro | A | none (closes weekends) |
| EUR/USD | Pyth on-chain → Pyth Pro → Kraken | A | none (closes weekends) |
| JUP | Pyth on-chain → Kraken | B | weekly |
| NVDAx (tokenized Nvidia) | Jupiter | B | none (home market closes) |
| OpenAI (PreStocks pre-IPO token) | Jupiter | C | weekly |

Tiers set the settlement window (15, 30 or 60 minutes), the allowed opening chances and the widest accepted uncertainty band. GNOT has its own band limit of 2.5% instead of tier B's 0.5%: Kraken's GNOT/USD book can thin out (on 13 Dec the half-spread ran 0.95–1.86%), and at 0.5% GNOT prices and new GNOT rounds stopped. Settlement averages the mid over the whole window, so a wider spread makes GNOT's result less precise but doesn't push it either way.

Gas: every `Settle` and price post is first simulated (free) and sent with the gas it used plus a margin, since fees are paid on the limit and a call that runs out of gas still pays. A failed `Settle` backs off (1, 2, 4 … 30 minutes).

## What you can do in the app

| Tab | What it does |
|---|---|
| **Markets** | Buy YES or NO on any level, cash out early. Each market shows its status, its live signed price, the pool's price next to the model's fair chance, and its exact rule. Winnings arrive automatically at settlement. |
| **Volatility** | **Big move** (YES above + NO below: pays if the price ends outside a range), **Stays calm** (the opposite pair), and volatility markets settled on realized volatility. |
| **Protect** | "Below" tickets on levels under today's price, bought in one transaction, like a simple put. Not a guaranteed hedge: it pays on the settlement average at the deadline. |
| **Launch** | Open a market at any level and whole-hour deadline up to 7 days away. It opens at the fair chance, and the realm settles it. |
| **Leaderboard** | Testnet ranking by realized profit on settled tickets, kept by the realm. House wallets are left out. |
| **Receipts** | Every settled market group, with *Verify*. |

## Code

```
gno/p/pmamm        pm-AMM maths: curve, swaps, liquidity decay, pricing models (pure, importable)
gno/r/feed         price log: reporters post prices, the realm checks and keeps them, anyone reads them
gno/r/closeline2   markets (v2): test dollar (GRC20), pools, trading with signed prices, bundles,
                   settlement, receipts, leaderboard, gnoweb pages
gno/r/closeline    markets (v1): no new rounds; its last markets settle by 18 December
shared/            JavaScript mirror of the pm-AMM and of rule v4 (quotes, Verify), pricing, assets
bot/               reporter, price signer (/price), round opener, keeper, settle caller, web API
app/               Next.js site with a burner wallet; reads the realms directly
```

## Tests

`npm test` runs everything; CI runs it on every push (`.github/workflows/test.yml`).

| Suite | What it proves |
|---|---|
| `gno test ./p/pmamm/` | swap outputs match the reference `@pm-amm/sdk`; buying and selling back never makes money; bigger trades get worse prices; trades stay on the curve |
| `gno test ./r/feed/` | the log refuses stale, future, duplicate and wide-band prices; only reporters post; samples cross chunk boundaries correctly |
| `gno test ./r/closeline2/` | a full market: trades, solvency, no trading in the window, no settling early, settlement, payouts, receipt, leaderboard; a gap moves to the next window and four gaps make it void; a volatility market settles on realized volatility; bundles are atomic; orders with no, stale, future or forged prices are refused; a stale pool refuses the cheap side and reopens once re-priced |
| `node --test "shared/test/*.test.js"` | the JS pm-AMM and rule match the realm's (receipt text byte for byte), pricing, schedules; the RPC pool moves to the backup on a timeout or 502, skips endpoints on the wrong chain or behind, returns to the official RPC, and never re-sends a transaction |
| `node --test "bot/test/*.test.cjs"` | the keeper re-prices GNOT pools first, keeps a low wallet for GNOT, pauses when it can't pay, and a failed trade ends its pass instead of retrying every market |

## Known limitations

- **Single operator:** one reporter and one price signer are trusted (see [Trust model](#trust-model)).
- **Backup RPC:** while the official RPC is down, the app's reads come from a community RPC. It can't forge a transaction or change a settlement, but it could show stale or wrong numbers until the official RPC is back.
- **Testnet economics:** test dollars, house-seeded pools and thin liquidity. One market locks about 1 GNOT of storage deposit.
- **Simple model:** the opening prices and the keeper use a lognormal model with no fat tails. Thinly traded tokens (OpenAI, NVDAx) have unstable volatility.
- **VOO after 14 Dec:** once the Pyth Pro trial key ends, it trades only during US market hours (Nasdaq source).

## Run it yourself

```bash
# Gno toolchain at the version onyx-1 runs
git clone --branch v1.8.1-rc.1 https://github.com/gnolang/gno && cd gno
go install ./gnovm/cmd/gno ./gno.land/cmd/gnokey && (cd contribs/gnodev && go install .)

npm install
npm test

# a local chain with the packages, and the bot against it
cd gno && gnodev local -deploy-key g1cme0uz73ppf59x8ndfzys94z4aqg5fv20j7lc7 -add-account <addr>=1000000000000ugnot \
  -paths gno.land/p/g1cme0uz73ppf59x8ndfzys94z4aqg5fv20j7lc7/pmamm,gno.land/r/g1cme0uz73ppf59x8ndfzys94z4aqg5fv20j7lc7/feed,gno.land/r/g1cme0uz73ppf59x8ndfzys94z4aqg5fv20j7lc7/closeline2
NETWORK=local PORT=8787 node bot/scripts/run-bot.cjs
npm run dev -w @closeline/app
```

Versions: Node 20+ (24 used), Gno `v1.8.1-rc.1` (what onyx-1 runs). Settings are in `.env.example` and `app/README.md`. Keys live in `keys/` (git-ignored); on a server, set `ADMIN_MNEMONIC`, `REPORTER_MNEMONIC`, `KEEPER_MNEMONIC`, `GAS_MNEMONIC` and `SIGNER_KEY` instead.

**Hosting:** the bot runs on Railway (`NETWORK=onyx`, `DATA_DIR=/data` on a volume, started with `node bot/scripts/run-bot.cjs` directly rather than `npm start`, whose stop signal looks like a crash). The app runs on Vercel with root directory `app`.

## Licence

MIT, see [LICENSE](LICENSE).
