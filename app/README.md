# Closeline app (Gno.land)

The Next.js site for Closeline on Gno.land: a long intro led by GNOT, then the app (markets, volatility, Protect, Launch, leaderboard, receipts). It reads the realms directly over Gno RPC and signs trades with a burner wallet kept in the browser (testnet only).

```bash
npm install            # from the repo root
npm run dev -w @closeline/app
```

Settings (`app/.env.local`):

| Variable | Default | What it is |
|---|---|---|
| `NEXT_PUBLIC_GNO_RPC` | `https://rpc.onyx.testnets.gno.land:443` | Gno RPC, tried first |
| `NEXT_PUBLIC_GNO_RPCS` | official, then `https://rpc.onyx-1.gno.aviaone.com:443` on onyx-1 | the whole RPC list, comma separated; later ones are used only while earlier ones are down |
| `NEXT_PUBLIC_GNO_CHAIN_ID` | `onyx-1` | chain id |
| `NEXT_PUBLIC_GNOWEB` | `https://onyx.testnets.gno.land` | gnoweb, for links to the realm's pages |
| `NEXT_PUBLIC_BOT_URL` | `http://localhost:8787` | the Closeline bot (launch, chance history, test GNOT for new players) |
