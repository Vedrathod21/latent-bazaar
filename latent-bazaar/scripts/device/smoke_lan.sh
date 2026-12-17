#!/bin/bash
set -e
BASE="${1:-http://127.0.0.1:8080}"
echo "Smoke against $BASE"
curl -sf "$BASE/health" | head -c 200; echo
curl -sf "$BASE/stream/info"; echo
CID="smoke-$(date +%s)"
DATA=$(printf 'hello-latent-bazaar' | base64 -w0 2>/dev/null || printf 'hello-latent-bazaar' | base64)
curl -sf -X POST "$BASE/stream/put" -H 'Content-Type: application/json' \
  -d "{\"cid\":\"$CID\",\"data_base64\":\"$DATA\"}"
echo
curl -sf "$BASE/stream/get?cid=$CID" | head -c 200; echo
echo "OK"
