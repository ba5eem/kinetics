#!/usr/bin/env bash
# Builds the athlete app and runs its unit and UI tests in the iOS Simulator (CI job "ios-app", P08-M03).
# Needs a Mac with Xcode, XcodeGen, and a Kinetics API on this machine prepared by ui-test-fixture.sh (its
# KEY=value output in the file named by FIXTURE_ENV). Screenshots go to build/screenshots.
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
cd "$here"
: "${FIXTURE_ENV:?set FIXTURE_ENV to the output file of ui-test-fixture.sh}"
set -a; . "$FIXTURE_ENV"; set +a
# Every fixture value is required: a missing one would make the walks that need it fail, never skip (#217, #234).
for v in KINETICS_API KINETICS_TOKEN KINETICS_SESSION KINETICS_CODE KINETICS_SESSION_STOP KINETICS_CODE_STOP; do
  [ -n "${!v:-}" ] || { echo "fixture is missing $v" >&2; exit 1; }
done

xcodegen generate

# The newest available iPhone simulator.
udid="$(xcrun simctl list devices available -j | python3 -c '
import json, sys
d = json.load(sys.stdin)["devices"]
best = None
for runtime, devices in d.items():
    if "iOS" not in runtime: continue
    version = tuple(int(x) for x in runtime.rsplit("iOS-", 1)[1].split("-"))
    for dev in devices:
        if dev["name"].startswith("iPhone") and (best is None or version > best[0]):
            best = (version, dev["udid"], dev["name"])
if best is None: sys.exit("no iPhone simulator available")
print(best[1]); print(best, file=sys.stderr)
')"
xcrun simctl boot "$udid" || true
xcrun simctl bootstatus "$udid" -b
# Movement on the synthetic field (around 37.3349,-122.009), at 4 m/s, about 15 minutes long.
route=()
for lap in 1 2 3 4 5 6; do
  route+=(37.33490,-122.00900 37.33590,-122.00900 37.33590,-122.00840 37.33490,-122.00840)
done
xcrun simctl location "$udid" start --speed=4 --interval=1 "${route[@]}"

rm -rf build/Results.xcresult build/screenshots
mkdir -p build/screenshots
set +e
TEST_RUNNER_KINETICS_API="$KINETICS_API" TEST_RUNNER_KINETICS_CODE="$KINETICS_CODE" \
TEST_RUNNER_KINETICS_TOKEN="$KINETICS_TOKEN" TEST_RUNNER_KINETICS_SESSION="$KINETICS_SESSION" \
TEST_RUNNER_KINETICS_CODE_STOP="$KINETICS_CODE_STOP" TEST_RUNNER_KINETICS_SESSION_STOP="$KINETICS_SESSION_STOP" \
xcodebuild test -project KineticsAthlete.xcodeproj -scheme KineticsAthlete -destination "id=$udid" \
  -resultBundlePath build/Results.xcresult -skipPackagePluginValidation > build/xcodebuild.log 2>&1
status=$?
set -e
grep -E "error:|Test Case|Test Suite|\*\* (BUILD|TEST)|Executed|skipped|KINETICS-PHASE" build/xcodebuild.log | grep -v "^\s*$" | tail -80 || true
# The required walks must have run and passed: xcodebuild's own status does not say that a test was skipped or
# never started (#237). Per-test results come from the result bundle, else from the log.
xcrun xcresulttool get test-results tests --path build/Results.xcresult > build/test-results.json 2>/dev/null \
  || rm -f build/test-results.json
check_args=(--log build/xcodebuild.log --summary build/result-summary.txt)
[ -s build/test-results.json ] && check_args+=(--xcresult-json build/test-results.json)
python3 scripts/check-ui-results.py "${check_args[@]}" || status=1
xcrun xcresulttool export attachments --path build/Results.xcresult --output-path build/screenshots || true
xcrun simctl location "$udid" clear || true
# Diagnostics: the app's own log lines and any crash or hang report of the app.
xcrun simctl spawn "$udid" log show --last 20m --style compact \
  --predicate 'subsystem == "org.cyclebyte.kinetics.athlete"' > build/app.log 2>&1 || true
xcrun simctl spawn "$udid" log show --last 20m --style compact \
  --predicate '(process == "KineticsAthlete" AND messageType >= error) OR (eventMessage CONTAINS "KineticsAthlete" AND (eventMessage CONTAINS[c] "launch" OR eventMessage CONTAINS[c] "terminat" OR eventMessage CONTAINS[c] "watchdog" OR eventMessage CONTAINS[c] "assertion"))' \
  2>&1 | tail -400 > build/system.log || true
mkdir -p build/diagnostics
find "$HOME/Library/Logs/DiagnosticReports" -name 'KineticsAthlete*' -newer build/xcodebuild.log -o -name 'KineticsAthlete*' -mmin -30 2>/dev/null \
  | head -5 | xargs -I{} cp {} build/diagnostics/ 2>/dev/null || true
exit "$status"
