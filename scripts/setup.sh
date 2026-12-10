#!/usr/bin/env bash
# One-time setup after deploying: list the assets, allow the reporter, mark house wallets
# and give the house test dollars to open markets with.
set -euo pipefail
source "$(dirname "$0")/gno.sh"
REPORTER=$(addr reporter); KEEPER=$(addr keeper); GAS=$(addr gas); ADMIN=$(addr admin)

# id, name, widest band (ppm): tier A 2000, tier B 5000, tier C 10000
while IFS=, read -r id name band; do
  call admin feed AddAsset "$id" "$name" "$band" >/dev/null && echo "listed $id"
done <<'LIST'
SOL,Solana,2000
VOO,VOO (S&P 500 fund),2000
BTC,Bitcoin,2000
XAU,Gold,2000
EURUSD,EUR/USD,2000
JUP,Jupiter,5000
NVDAX,NVDAx (tokenized Nvidia),5000
OPENAI,OpenAI (PreStocks pre-IPO token),10000
LIST
call admin feed SetReporter "$REPORTER" true >/dev/null && echo "reporter $REPORTER"
call admin closeline SetHouse "$KEEPER" true >/dev/null && echo "house: keeper $KEEPER"
call admin closeline SetHouse "$GAS" true >/dev/null && echo "house: gas $GAS"
call admin closeline MintHouse "$ADMIN" "${HOUSE_DOLLARS:-100000}000000" >/dev/null && echo "minted house dollars to $ADMIN"
call admin closeline MintHouse "$KEEPER" 20000000000 >/dev/null && echo "minted keeper dollars to $KEEPER"
