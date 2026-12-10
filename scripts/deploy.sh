#!/usr/bin/env bash
# Deploys the three packages, in dependency order, from the admin (deployer) key.
#   NETWORK=onyx ./scripts/deploy.sh
# Each package locks a storage deposit of 100 ugnot per byte (a few GNOT in all).
set -euo pipefail
source "$(dirname "$0")/gno.sh"

deploy() {
  local dir="$1" path="$2"
  echo "deploying $path"
  gnokey maketx addpkg -pkgpath "$path" -pkgdir "$ROOT/gno/$dir" \
    -gas-fee 300000ugnot -gas-wanted 300000000 -max-deposit 30000000ugnot \
    -broadcast -chainid "$CHAINID" -remote "$REMOTE" -home "$KEYS" -insecure-password-stdin admin < "$ROOT/keys/password" \
    | grep -E "OK|GAS USED|STORAGE DELTA|TOTAL TX COST|ERROR|error" || true
}

deploy p/pmamm "gno.land/p/$NS/pmamm"
deploy r/feed "gno.land/r/$NS/feed"
deploy r/closeline "gno.land/r/$NS/closeline"
