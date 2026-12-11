# Closeline on Gno.land

**Binary options without the broker, settled by the realm itself.** Yes-or-no tickets on **GNOT**, Gno.land's own token, and on other real prices (Bitcoin, SOL, gold, FX, the S&P 500, tokenized Nvidia and a pre-IPO OpenAI token) and on volatility itself, traded against pm-AMM pools that live in a Gno realm. After the deadline anyone can call `Settle`: the realm averages the prices in a public price log, applies a published rule, pays every holder and stores a receipt anyone can rebuild.

| | |
|---|---|
| **Try it** | https://closeline-gnoland.vercel.app (Gno.land testnet `onyx-1`, test money, no sign-up). Live since 10 December 2026. |
| **Bot API** | https://closeline-gnoland-bot-production.up.railway.app/health (reporter, rounds, settlement, test GNOT for new players) |
| **The realm** | [`gno.land/r/g1cme0uz73ppf59x8ndfzys94z4aqg5fv20j7lc7/closeline2`](https://onyx.testnets.gno.land/r/g1cme0uz73ppf59x8ndfzys94z4aqg5fv20j7lc7/closeline2) (v2; [v1](https://onyx.testnets.gno.land/r/g1cme0uz73ppf59x8ndfzys94z4aqg5fv20j7lc7/closeline) settles its last markets) |
| **Price log** | [`gno.land/r/g1cme0uz73ppf59x8ndfzys94z4aqg5fv20j7lc7/feed`](https://onyx.testnets.gno.land/r/g1cme0uz73ppf59x8ndfzys94z4aqg5fv20j7lc7/feed) |
| **pm-AMM package** | [`gno.land/p/g1cme0uz73ppf59x8ndfzys94z4aqg5fv20j7lc7/pmamm`](https://onyx.testnets.gno.land/p/g1cme0uz73ppf59x8ndfzys94z4aqg5fv20j7lc7/pmamm) |
| **Code** | https://github.com/biggamer123/closeline-gnoland |
| **Demo video** | _link_ |
| **Built for** | Gnome Tavern hackathon (Gno.land, DoraHacks), November–December 2026 |

> Testnet and test dollars only. Nothing here is real money. Unaudited hackathon prototype.

---

## In 30 seconds

- **A ticket asks one question:** "Will Bitcoin's average price from 3:45 to 4:00 PM New York time on Friday be at or above $95,000?" A YES ticket pays **$1** if yes, a NO ticket pays **$1** if no.
- **The price is the chance.** A 30¢ YES ticket means the market gives it about 30%. **The most you can lose is what you paid.**
- **No broker on the other side.** You trade with a pm-AMM pool held by the Closeline realm. Every winning ticket is backed by a test dollar the realm holds.
- **No one decides the result.** A reporter posts prices to a public price log realm, which only keeps a price that lands within 60 seconds of its own publish time. After the deadline, **anyone can call `Settle`**: the realm averages the prices in the window, checks they cover it, pays every holder in that transaction, and stores a receipt with a SHA-256 fingerprint.
- **Bets on how much, not which way.** *Big move* and *Stays calm* bundle two tickets in one transaction; *volatility markets* settle on realized volatility measured hour by hour from the log.

## Why Gno.land

On Solana, Closeline traded on someone else's pm-AMM program, which lets only a market's creator resolve it, so a bot had to announce every result. Here the whole market is our own Gno code, which changes what can be promised:

| | Closeline on Solana | Closeline on Gno.land |
|---|---|---|
| Who settles | the bot (only the creator can resolve) | **the realm, called by anyone** |
| Where prices live | in the bot's files, fingerprinted on-chain | **in a public price log realm**, checked as they land |
| Leaderboard | an indexer rebuilt from transactions | **kept by the realm** as markets settle |
| Winnings | claimed per market | **paid by the realm in the settle transaction** |
| Reading the state | an RPC client | **every page renders in gnoweb** (`Render`) |

## The intro

Before the app, a long page makes the case with numbers, each with a date and a source:
- **GNOT live:** its on-chain price, 24-hour move, market cap, volatility and the open GNOT markets, read from the realm.
- **The problem, told plainly:** one day of GNOT, a 10x perp against a Closeline ticket.
- **The numbers:** GNOT's volatility, trading activity and supply, and the hackathon's builds.
- **How it compares:** perps, event markets and listed options.
- **Objections answered**, then **every source**.

## What you can do

| Tab | What it does |
|---|---|
| **Markets** | Pick an asset and a level, buy YES or NO with test dollars, cash out early at the current price. Each market shows the pool's price next to the model's fair chance. Winnings arrive automatically when the market settles. |
| **Volatility** | **Big move:** YES above today's price plus NO below it, so it pays if the price ends outside a range either way (like a strangle). **Stays calm:** the opposite pair, paying $2 a pair inside the range and $1 outside. **Volatility markets:** "Will SOL swing at least 60% a year this week?", settled on realized volatility. |
| **Protect** | Insure something you hold against a drop: "below" tickets on levels under today's price, bought in one transaction, like a simple put. |
| **Launch** | Open your own market at any level and whole-hour deadline up to 7 days away, or type it ("SOL above 60 by Friday"). It opens at the fair chance and the realm settles it. |
| **Leaderboard** | Profit per player on settled tickets, straight from the realm's own records. House wallets are left out. |
| **Receipts** | Every settled market group with its prices. **Verify** rebuilds the receipt from the price log in your browser. |

The app makes a test wallet for you in the browser, the bot sends it a little test GNOT for fees, and the realm's `Faucet` gives it $100 of test dollars.

## How it's built

```
gno/p/pmamm        the pm-AMM maths: curve, swaps, liquidity decay, pricing models (pure, importable)
gno/r/feed         the price log: reporters post prices, the realm checks and keeps them, anyone reads them
gno/r/closeline2   v2 markets: the test dollar (GRC20), markets, trading with signed prices and the stale-pool lock,
                   bundles, settlement, receipts, leaderboard, gnoweb pages
gno/r/closeline    v1 markets (no new rounds; its last markets settle by 18 December)
shared/            JavaScript mirror of the pm-AMM and of the settlement rule (for quotes and Verify), pricing, assets
bot/               Node service: reports prices, opens rounds, calls Settle, keeps pools near fair, small web API
app/               Next.js site with a burner wallet; reads the realms directly
```

### The realms

**`r/feed`, the price log.** The reporter posts batches like `BTC|9012345678901|2000000000|1797012345|3` (asset, price×1e8, band×1e8, publish time, source). For each price the realm checks that it:
- was published at most 60 seconds before the block (and not more than 30 seconds after it),
- is newer than the last price kept for that asset (no back-filling),
- has an uncertainty band inside the asset's limit (0.2%, 0.5% or 1% by tier).

Prices are packed into 15 bytes each, in one chunk per asset per six hours, to keep the storage deposit small. Any realm can read them with `Latest(asset)` and `Samples(asset, from, to)`.

**`r/closeline`, the markets.** Each market is a pm-AMM pool with liquidity `L = L0·√(T − t)`. Buying YES with $d mints d YES + d NO; the NO go into the pool and the pool releases YES, so every ticket in existence is half of a complete set backed by one dollar. As liquidity decays, the pool shrinks and the released tickets go to whoever seeded it. Trading stops when the settlement window opens. A 2% fee on the dollar side goes to the pool's seeder.

| Function | Who | What |
|---|---|---|
| `Faucet()` | anyone | $100 of test dollars, once an hour, below $25 |
| `OpenAbove(...)`, `OpenVol(...)` | anyone, with a seed of at least $10 | open a price or volatility market at a chosen starting chance |
| `Buy`, `Sell` | anyone | trade with slippage protection (`minOut`) |
| `BuyBundle(legs, label)` | anyone | several legs in one transaction (Protect, Big move, Stays calm); all or nothing |
| `Settle(id)` | **anyone** | settle the market's whole group by rule v4, pay every holder, store the receipt |
| `MarketsJSON`, `PositionsJSON`, `ReceiptJSON`, `LeaderboardJSON`, ... | read-only | JSON for apps (`vm/qeval`) |
| `Render(path)` | read-only | gnoweb pages: markets, `:m/7`, `:r/3`, `:leaderboard`, `:how` |

The admin can mint house test dollars, mark house wallets and pause trading. It cannot change a price, a result or anyone's tickets.

## Signed prices and the stale-pool lock (v2)

A pool's price only moves when someone trades. After the asset moves, a pool can lag the market until the keeper re-prices it, and a fast trader could buy the side that is now too cheap. In v2 **every order carries the asset's price, signed seconds earlier** by a price signer the admin registered (the bot's ed25519 key, served at `GET /price?asset=`). Before filling, the realm:

1. checks the signature and that the price is at most 90 seconds old;
2. works out the fair chance at that price (the same lognormal model the market opened with);
3. if the pool is more than 5 points from fair, **refuses the one trade that would profit from the gap**: buying the side that is too cheap, or selling the side that is too dear. Every other trade fills, and the trader's own `minOut` range still applies.

House wallets (the keeper) are exempt, since they are what re-prices the pool. A missing, stale, future or forged price is refused (`Buy(id, side, amount, minOut, priceE8, publishTime, sig)`). The signed message is `closeline-price|<chain id>|<asset>|<price×1e8>|<publish time>`, so a quote can't be replayed on another chain. Prices only go on-chain with orders and during settlement windows, so the reporter no longer has to post constantly.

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
3. Realized volatility = √(Σ ln(P_j/P_i)² ÷ years covered) over consecutive boundaries that have prices. **At or above the strike → YES.**
4. Otherwise every ticket pays 50¢.

`Settle` works 90 seconds after the window closes. Since the log refuses prices more than 60 seconds old, no price can be added inside a window once it can be settled. The receipt stores every price used, the window, how it was chosen and a SHA-256 fingerprint of its canonical text (`Receipt.Text()` in `settle.gno`).

**Why an average?** A single price at 4:00:00 PM can be pushed by one trade. A 15-minute average can't be pushed cheaply.

## Fair chance and volatility

Markets open at the chance a lognormal model gives the price of ending at or above the level:

```
chance(ends at or above K) = Φ( (ln(S/K) − σ²τ/2) / (σ√τ) )
```

σ comes from implied volatility where a free index exists (Deribit DVOL for BTC, VIX for VOO, GVZ for gold), otherwise from 30 days of realized moves. Volatility markets open at

```
chance(realized ≥ K) = Φ( (ln(σ/K) − ν²/2) / ν )      ν = 0.35 for a day, 0.25 for a week
```

at three strikes around the expected σ (calmer, usual, wilder). The model only sets the opening price; after that traders set it. A keeper nudges price pools back toward fair when they drift more than 3 points (at most $25 a trade, $150 an hour, never in the last 10 minutes).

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

GNOT is the headline market: the longest ladders (7 levels weekly, 5 daily), daily and weekly volatility strikes, and the first thing the app shows. The reporter posts the mid of Kraken's best bid and ask for GNOT/USD, and settlement averages it over 30 minutes.

Assets whose market closes at night or at weekends get their volatility bets as Big move and Stays calm bundles instead.

## Trust model and limits

**Impossible for anyone:** moving money out of a market's pool, changing a kept price, settling before the window closes, or settling by a different rule. The realm holds the money and runs the rule.

**Still trusted:** the reporter chooses which prices to post. It can't change or back-fill one once posted, every price names its source, and Verify compares the result with Kraken's own prices. Next: several reporters, with the realm taking the median at each time, and prices signed by their source (Pyth Pro's ed25519 signatures can be checked in Gno with `crypto/ed25519`).

**Known limits:** the keeper's model is simple (lognormal, no fat tails); thinly traded tokens (OpenAI, NVDAx) have unstable volatility; one market's storage costs about 1 GNOT of deposit.

## Checking a result yourself

- In the app: **Receipts → Verify** rebuilds the receipt from the price log and checks the fingerprint, the window, that every logged price is in the receipt and nothing else, the coverage, the average and each result. Tick *Tamper demo* to watch a forged copy fail.
- On gnoweb: [`:r/<id>`](https://onyx.testnets.gno.land/r/g1cme0uz73ppf59x8ndfzys94z4aqg5fv20j7lc7/closeline) lists every price used.
- With gnokey: `gnokey query vm/qeval --data 'gno.land/r/g1cme0uz73ppf59x8ndfzys94z4aqg5fv20j7lc7/closeline.ReceiptJSON(1)' -remote https://rpc.onyx.testnets.gno.land:443`

## Tests

`npm test` runs both suites.

- **Gno** (`cd gno && gno test ./p/pmamm/ ./r/feed/ ./r/closeline/`):
  - the pm-AMM matches the reference `@pm-amm/sdk` swap outputs; buying and selling back never makes money; bigger trades get worse prices; trades stay on the curve;
  - the price log refuses stale, future, duplicate and wide-band prices, and only reporters can post;
  - a full market: trades, solvency (every ticket backed, the realm holds every dollar it owes), no trading in the window, no settling early, settlement, payouts, receipt, leaderboard;
  - a gap moves settlement to the next window; four gaps make it void and every ticket pays 50¢;
  - a volatility market settles on realized volatility; a bundle with a bad leg buys nothing;
  - v2: orders with no, stale, future or forged prices are refused; a stale pool refuses the cheap side but fills the other; once the keeper re-prices it, both sides trade.
- **JavaScript** (`node --test shared/test/`): the JS pm-AMM matches the realm's maths and the SDK, the JS rule matches the realm's (including the receipt text byte for byte), pricing and schedules.

## Running it yourself

```bash
# Gno toolchain at the version onyx-1 runs
git clone --branch v1.8.1-rc.1 https://github.com/gnolang/gno && cd gno
go install ./gnovm/cmd/gno ./gno.land/cmd/gnokey && (cd contribs/gnodev && go install .)

npm install
npm test

# a local chain with the three packages, and the bot against it
cd gno && gnodev local -deploy-key g1cme0uz73ppf59x8ndfzys94z4aqg5fv20j7lc7 -add-account <addr>=1000000000000ugnot \
  -paths gno.land/p/g1cme0uz73ppf59x8ndfzys94z4aqg5fv20j7lc7/pmamm,gno.land/r/g1cme0uz73ppf59x8ndfzys94z4aqg5fv20j7lc7/feed,gno.land/r/g1cme0uz73ppf59x8ndfzys94z4aqg5fv20j7lc7/closeline
NETWORK=local ./scripts/setup.sh
NETWORK=local node bot/scripts/open-round.cjs --kind test --assets BTC --minutes 6
NETWORK=local PORT=8787 node bot/scripts/run-bot.cjs
npm run dev -w @closeline/app
```

Keys live in `keys/` (git-ignored); on a server set `ADMIN_MNEMONIC`, `REPORTER_MNEMONIC`, `KEEPER_MNEMONIC` and `GAS_MNEMONIC` instead. `PYTH_API_KEY` (Pyth Pro) is optional.

**Hosting.** The bot runs on Railway with `NETWORK=onyx`, `DATA_DIR=/data` (a volume) and the keys above. Start it with `node bot/scripts/run-bot.cjs` directly (`RAILPACK_START_CMD`), not `npm start`: npm turns the stop signal of a redeploy into an error exit, which Railway reports as a crash. The app runs on Vercel with root directory `app` and the `NEXT_PUBLIC_*` settings in `app/README.md`; redeploy it with `vercel deploy --prod` from the repo root.

## Licence

MIT, see [LICENSE](LICENSE).
