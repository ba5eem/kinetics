#!/usr/bin/env bash
# Builds the Apple Watch app and runs its UI test in the watchOS Simulator (CI job "watch-app", P08-M07).
# Needs a Mac with Xcode and XcodeGen. Workout mirroring to the iPhone does not run in the Simulator (Apple), so
# this checks the watch's own workout only. Screenshots go to build/watch-screenshots.
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
cd "$here"
xcodegen generate

# The newest available Apple Watch simulator.
udid="$(xcrun simctl list devices available -j | python3 -c '
import json, sys
d = json.load(sys.stdin)["devices"]
best = None
for runtime, devices in d.items():
    if "watchOS" not in runtime: continue
    version = tuple(int(x) for x in runtime.rsplit("watchOS-", 1)[1].split("-"))
    for dev in devices:
        if dev["name"].startswith("Apple Watch") and (best is None or version > best[0]):
            best = (version, dev["udid"], dev["name"])
if best is None: sys.exit("no Apple Watch simulator available")
print(best[1]); print(best, file=sys.stderr)
')"
xcrun simctl boot "$udid" || true
xcrun simctl bootstatus "$udid" -b

rm -rf build/WatchResults.xcresult build/watch-screenshots
mkdir -p build/watch-screenshots
set +e
xcodebuild test -project KineticsAthlete.xcodeproj -scheme KineticsWatch -destination "id=$udid" \
  -resultBundlePath build/WatchResults.xcresult -skipPackagePluginValidation > build/watch-xcodebuild.log 2>&1
status=$?
set -e
grep -E "error:|Test Case|Test Suite|\*\* (BUILD|TEST)|Executed|skipped|permission buttons|watch status after" build/watch-xcodebuild.log | tail -60 || true
xcrun xcresulttool export attachments --path build/WatchResults.xcresult --output-path build/watch-screenshots || true
xcrun simctl spawn "$udid" log show --last 20m --style compact \
  --predicate 'subsystem == "org.cyclebyte.kinetics.watch" OR (process == "KineticsWatch" AND messageType >= error)' > build/watch-app.log 2>&1 || true
exit "$status"
