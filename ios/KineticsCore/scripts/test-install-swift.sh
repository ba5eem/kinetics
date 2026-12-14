#!/usr/bin/env bash
# Self-test for scripts/install-swift.sh with a disposable fixture (P08-R01, #183): a tiny archive signed by a
# throwaway key. A wrong digest, a bad signature or an unpinned key must fail before extraction and leave nothing
# at the destination; the correct fixture must install. Needs curl, gpg, gpgv, tar, sha256sum. No network.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
export GNUPGHOME="$work/fixture-gnupg"
mkdir -m 700 "$GNUPGHOME"

gpg --batch --quiet --pinentry-mode loopback --passphrase '' \
  --quick-gen-key "Kinetics install-swift fixture <fixture@example.invalid>" ed25519 sign never 2>/dev/null
fpr="$(gpg --batch --with-colons --list-keys 2>/dev/null | awk -F: '/^fpr/ {print $10; exit}')"
gpg --batch --armor --export "$fpr" > "$work/fixture-key.asc"

mkdir -p "$work/src/swift-fixture/usr/bin"
printf '#!/bin/sh\necho fixture\n' > "$work/src/swift-fixture/usr/bin/swift"
chmod +x "$work/src/swift-fixture/usr/bin/swift"
tar czf "$work/swift.tar.gz" -C "$work/src" swift-fixture
gpg --batch --quiet --pinentry-mode loopback --passphrase '' --detach-sign -o "$work/swift.tar.gz.sig" "$work/swift.tar.gz"
good="$(sha256sum "$work/swift.tar.gz" | cut -d' ' -f1)"

env_for() { # digest fingerprint url
  printf 'SWIFT_VERSION=fixture\nSWIFT_PLATFORM=fixture\nSWIFT_URL=%s\nSWIFT_SHA256=%s\nSWIFT_SIGNING_KEY_FINGERPRINT=%s\n' \
    "$3" "$1" "$2" > "$work/env"
}
run() { SWIFT_SIGNING_KEY_FILE="$work/fixture-key.asc" "$here/install-swift.sh" "$work/dest" "$work/env"; }
expect_failure() { # name, message
  if run >"$work/out" 2>&1; then echo "FAIL $1: installed"; exit 1; fi
  grep -q "$2" "$work/out" || { echo "FAIL $1: unexpected output"; cat "$work/out"; exit 1; }
  [[ ! -e "$work/dest" ]] || { echo "FAIL $1: something was left at the destination"; exit 1; }
  echo "ok   $1"
}

env_for "$(printf '0%.0s' {1..64})" "$fpr" "file://$work/swift.tar.gz"
expect_failure "wrong digest fails before extraction" "SHA-256 mismatch"

env_for "$good" "52BB7E3DE28A71BE22EC05FFEF80A866B47A981F" "file://$work/swift.tar.gz"
expect_failure "a key other than the pinned one is refused" "does not hold the pinned key"

cp "$work/swift.tar.gz" "$work/tampered.tar.gz"; printf 'x' >> "$work/tampered.tar.gz"
cp "$work/swift.tar.gz.sig" "$work/tampered.tar.gz.sig"
env_for "$(sha256sum "$work/tampered.tar.gz" | cut -d' ' -f1)" "$fpr" "file://$work/tampered.tar.gz"
expect_failure "a matching digest with a bad signature fails" "signature verification failed"

env_for "$good" "$fpr" "file://$work/swift.tar.gz"
run >"$work/out" 2>&1 || { echo "FAIL the verified fixture did not install"; cat "$work/out"; exit 1; }
[[ -x "$work/dest/usr/bin/swift" && "$(cat "$work/dest/.verified")" == "$good" ]] || { echo "FAIL install layout"; cat "$work/out"; find "$work/dest"; exit 1; }
echo "ok   the verified fixture installs, with its digest recorded"
