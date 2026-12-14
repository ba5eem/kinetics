#!/usr/bin/env bash
# Prepares a throwaway Kinetics API for the app's UI tests (P08-M03): first-run setup of a test organization, a
# coach API token, and two SYNTHETIC sessions with one invitation each (the second one is for the Stop-sharing walk,
# audit #217/#234, so that the two required walks never share a participant). The iOS Simulator only records into synthetic
# sessions (its locations are simulated), so nothing here is anyone's real data.
#
#   KINETICS_API=http://127.0.0.1:4000 KINETICS_SETUP_CODE=... ios/KineticsAthlete/scripts/ui-test-fixture.sh
#
# Prints KEY=value lines (API, token, session id, invitation code) for the test runner. Use a fresh, disposable
# database only: it performs first-run setup.
set -euo pipefail
API="${KINETICS_API:-http://127.0.0.1:4000}"
ORIGIN="${WEB_ORIGIN:-http://localhost:3000}"
: "${KINETICS_SETUP_CODE:?set KINETICS_SETUP_CODE to the setup code of the server}"
jar="$(mktemp)"
trap 'rm -f "$jar"' EXIT
post() { curl -fsS -b "$jar" -c "$jar" -H "Origin: $ORIGIN" -H "Content-Type: application/json" -X POST "$API$1" -d "$2"; }
json() { node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const v=JSON.parse(s)[process.argv[1]];if(v===undefined)process.exit(1);console.log(v)})' "$1"; }

post /v1/auth/setup "$(printf '{"code":"%s","organizationName":"Simulator test school (synthetic)","username":"ios-ui","displayName":"iOS UI test","password":"ios ui test passphrase only"}' "$KINETICS_SETUP_CODE")" >/dev/null
token="$(post /v1/admin/tokens '{"name":"iOS UI test","role":"coach","expiresInDays":1}' | json secret)"
coach() { curl -fsS -H "Authorization: Bearer $token" -H "Content-Type: application/json" -X POST "$API$1" -d "$2"; }
session="$(coach /v1/sessions '{"name":"Simulator practice (synthetic)","synthetic":true,"purpose":"synthetic_demo","field":{"originLat":37.3349,"originLon":-122.009,"bearingDeg":0}}' | json id)"
code="$(coach "/v1/sessions/$session/enrollments" '{"kind":"invite","ttlMinutes":60,"participant":{"label":"Sim Tester","marker":"7"}}' | json code)"
session_stop="$(coach /v1/sessions '{"name":"Simulator stop practice (synthetic)","synthetic":true,"purpose":"synthetic_demo","field":{"originLat":37.3349,"originLon":-122.009,"bearingDeg":0}}' | json id)"
code_stop="$(coach "/v1/sessions/$session_stop/enrollments" '{"kind":"invite","ttlMinutes":60,"participant":{"label":"Sim Stopper","marker":"8"}}' | json code)"
echo "KINETICS_API=$API"
echo "KINETICS_TOKEN=$token"
echo "KINETICS_SESSION=$session"
echo "KINETICS_CODE=$code"
echo "KINETICS_SESSION_STOP=$session_stop"
echo "KINETICS_CODE_STOP=$code_stop"
