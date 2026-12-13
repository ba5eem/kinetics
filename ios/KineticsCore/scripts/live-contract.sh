#!/usr/bin/env bash
# Runs the Swift client against a running Kinetics API (LiveServerTests): first-run setup of a throwaway
# organization, a coach API token, then `swift test --filter LiveServerTests`.
#
#   KINETICS_API=http://127.0.0.1:4000 KINETICS_SETUP_CODE=... ios/KineticsCore/scripts/live-contract.sh
#
# Use a fresh, disposable database: it performs first-run setup and creates sessions. Never point it at a
# server that holds real data. WEB_ORIGIN must be the server's configured web origin (the setup and token
# requests are cookie requests and are checked against it).
set -euo pipefail
API="${KINETICS_API:-http://127.0.0.1:4000}"
ORIGIN="${WEB_ORIGIN:-http://localhost:3000}"
: "${KINETICS_SETUP_CODE:?set KINETICS_SETUP_CODE to the setup code of the server}"
here="$(cd "$(dirname "$0")/.." && pwd)"
jar="$(mktemp)"
trap 'rm -f "$jar"' EXIT
post() { curl -fsS -b "$jar" -c "$jar" -H "Origin: $ORIGIN" -H "Content-Type: application/json" -X POST "$API$1" -d "$2"; }

post /v1/auth/setup "$(printf '{"code":"%s","organizationName":"iOS contract test (synthetic)","username":"ios-contract","displayName":"iOS contract test","password":"ios contract test passphrase only"}' "$KINETICS_SETUP_CODE")" >/dev/null
token="$(post /v1/admin/tokens '{"name":"iOS contract test","role":"coach","expiresInDays":1}' | sed -E 's/.*"secret":"([^"]+)".*/\1/')"
[[ "$token" == kt_* || "$token" == k* ]] || { echo "no token in the answer" >&2; exit 1; }

cd "$here"
KINETICS_LIVE_SERVER="$API" KINETICS_LIVE_TOKEN="$token" swift test --filter LiveServerTests
