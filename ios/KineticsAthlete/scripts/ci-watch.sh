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

rm -rf build/WatchResults.xcresult build/WatchWorkout.xcresult build/watch-screenshots build/watch-workout-screenshots
mkdir -p build/watch-screenshots
set +e
dest="id=$udid"
common=(-project KineticsAthlete.xcodeproj -scheme KineticsWatch -destination "$dest" -skipPackagePluginValidation)
xcodebuild build-for-testing "${common[@]}" > build/watch-xcodebuild.log 2>&1
status=$?
if [ "$status" -eq 0 ]; then
  # Required: the app builds, opens and shows its words.
  xcodebuild test-without-building "${common[@]}" -resultBundlePath build/WatchResults.xcresult \
    -only-testing:KineticsWatchUITests/WatchWorkoutUITests/testTheAppOpensWithItsWords >> build/watch-xcodebuild.log 2>&1
  status=$?
  # Reported, not required: a real workout session in the Simulator. It needs HealthKit's permission sheet, which
  # the watchOS Simulator showed in some CI runs and not in others (P08-M07 record).
  xcodebuild test-without-building "${common[@]}" -resultBundlePath build/WatchWorkout.xcresult \
    -only-testing:KineticsWatchUITests/WatchWorkoutUITests/testAWorkoutStartsMeasuresAndStops > build/watch-workout.log 2>&1
  echo "workout test exit status: $?" | tee build/watch-workout-status.txt
fi
set -e
grep -E "error:|Test Case|\*\* (BUILD|TEST)|Executed" build/watch-xcodebuild.log | tail -30 || true
grep -E "error:|Test Case|permission buttons|watch status after|Executed" build/watch-workout.log | tail -20 || true
xcrun xcresulttool export attachments --path build/WatchResults.xcresult --output-path build/watch-screenshots || true
mkdir -p build/watch-workout-screenshots
xcrun xcresulttool export attachments --path build/WatchWorkout.xcresult --output-path build/watch-workout-screenshots || true
xcrun simctl spawn "$udid" log show --last 30m --style compact \
  --predicate 'subsystem == "org.cyclebyte.kinetics.watch" OR (process == "KineticsWatch" AND messageType >= error)' > build/watch-app.log 2>&1 || true
exit "$status"
