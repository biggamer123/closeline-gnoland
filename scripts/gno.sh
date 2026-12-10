#!/usr/bin/env bash
# Helpers for calling the Closeline realms with gnokey, using the keys in keys/.
#   NETWORK=local|onyx (default local)
#   call <key> <realm: feed|closeline> <Func> [args...]
#   send <key> <to-address> <amount-ugnot>
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NS="g1cme0uz73ppf59x8ndfzys94z4aqg5fv20j7lc7"
case "${NETWORK:-local}" in
  local) REMOTE="127.0.0.1:26657"; CHAINID="dev" ;;
  onyx)  REMOTE="https://rpc.onyx.testnets.gno.land:443"; CHAINID="onyx-1" ;;
  *) echo "unknown NETWORK" >&2; exit 1 ;;
esac
GAS_FEE="${GAS_FEE:-100000ugnot}"
GAS_WANTED="${GAS_WANTED:-60000000}"
KEYS="$ROOT/keys/gnokey"

call() {
  local key="$1" realm="$2" fn="$3"; shift 3
  local args=()
  for a in "$@"; do args+=(-args "$a"); done
  gnokey maketx call -pkgpath "gno.land/r/$NS/$realm" -func "$fn" "${args[@]}" \
    -gas-fee "$GAS_FEE" -gas-wanted "$GAS_WANTED" -max-deposit "${MAX_DEPOSIT:-50000000ugnot}" \
    -broadcast -chainid "$CHAINID" -remote "$REMOTE" -home "$KEYS" -insecure-password-stdin "$key" < "$ROOT/keys/password"
}

send() {
  gnokey maketx send -send "$3" -to "$2" -gas-fee "$GAS_FEE" -gas-wanted 2000000 \
    -broadcast -chainid "$CHAINID" -remote "$REMOTE" -home "$KEYS" -insecure-password-stdin "$1" < "$ROOT/keys/password"
}

addr() { gnokey list -home "$KEYS" | grep " $1 " | grep -o "addr: g1[a-z0-9]*" | cut -d' ' -f2; }
