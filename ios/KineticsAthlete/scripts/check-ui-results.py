#!/usr/bin/env python3
"""Checks that the athlete app's required Simulator walks really ran and passed (audit #217, #234, #237).

xcodebuild can exit 0 when a test was skipped, was filtered out, or never started. This reads the per-test results
(``xcresulttool`` JSON when given, otherwise the ``Test Case '-[...]' passed`` lines of the xcodebuild log), fails
when a REQUIRED test is missing, skipped or failed, lists optional skips separately, and writes a short summary with
the last ``KINETICS-PHASE`` marker and a failure category, so a red run says which step broke without opening the
log. The summary contains test names, outcomes, phases and categories only: no tokens, codes or session ids.

    check-ui-results.py --log build/xcodebuild.log [--xcresult-json results.json] --summary build/result-summary.txt

Exit status: 0 when every required test passed, 1 otherwise.
"""
import argparse
import json
import re
import sys

REQUIRED = [
    "RecordingFlowUITests.testJoinRecordInTheBackgroundAndStopWhenTheSessionEnds",
    "RecordingFlowUITests.testStopSharingWhileWaitingForGPSAndAfterAnInterruptedUpload",
]

CASE = re.compile(r"Test Case '-\[(?:[\w.]+\.)?(\w+) (\w+)\]' (passed|failed|skipped)")
PHASE = re.compile(r"KINETICS-PHASE (.+)")


def from_log(text):
    results = {}
    for cls, name, outcome in CASE.findall(text):
        results[f"{cls}.{name}"] = outcome
    return results


def from_xcresult(doc):
    """Walks ``xcresulttool get test-results tests`` output (testNodes with nodeType/name/result)."""
    results = {}

    def walk(node, cls=None):
        kind = node.get("nodeType", "")
        name = node.get("name", "")
        if kind == "Test Suite":
            cls = name
        if kind == "Test Case":
            short = name.split("(")[0]
            outcome = node.get("result", "").lower()
            outcome = {"expected failure": "passed"}.get(outcome, outcome)
            results[f"{cls}.{short}" if cls else short] = outcome
        for child in node.get("children", []):
            walk(child, cls)

    for node in doc.get("testNodes", []):
        walk(node)
    return results


def category(text, results):
    if "** BUILD FAILED **" in text or (re.search(r"error: .*\.swift", text) and not results):
        return "build"
    if re.search(r"Failed to (launch|activate)|Timed out attempting to launch|Failed to get background assertion", text):
        return "launch-activate timeout"
    if re.search(r"Failed to (get|take) (a )?screenshot|Failed to get matching snapshot|Automation type mismatch", text):
        return "automation-screenshot"
    if any(v == "failed" for v in results.values()):
        return "assertion"
    return "missing or skipped"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--log", required=True)
    ap.add_argument("--xcresult-json")
    ap.add_argument("--summary", required=True)
    args = ap.parse_args()

    try:
        text = open(args.log, encoding="utf-8", errors="replace").read()
    except OSError:
        text = ""
    results = {}
    source = "xcodebuild log"
    if args.xcresult_json:
        try:
            results = from_xcresult(json.load(open(args.xcresult_json)))
            source = "xcresult"
        except (OSError, ValueError):
            results = {}
    if not results:
        results = from_log(text)
        source = "xcodebuild log"

    problems = []
    lines = [f"Source: {source}", "Required walks:"]
    for test in REQUIRED:
        outcome = results.get(test, "missing")
        lines.append(f"  {test}: {outcome}")
        if outcome != "passed":
            problems.append(f"{test} {outcome}")
    optional_skips = sorted(t for t, v in results.items() if v == "skipped" and t not in REQUIRED)
    lines.append("Optional tests skipped: " + (", ".join(optional_skips) if optional_skips else "none"))
    others_failed = sorted(t for t, v in results.items() if v == "failed" and t not in REQUIRED)
    if others_failed:
        problems.extend(f"{t} failed" for t in others_failed)
        lines.append("Other failures: " + ", ".join(others_failed))
    phases = PHASE.findall(text)
    lines.append("Last phase: " + (phases[-1].strip() if phases else "none"))
    lines.append("Result: " + ("passed" if not problems else "FAILED (" + category(text, results) + ")"))
    summary = "\n".join(lines) + "\n"
    with open(args.summary, "w") as f:
        f.write(summary)
    sys.stdout.write(summary)
    return 0 if not problems else 1


if __name__ == "__main__":
    sys.exit(main())
