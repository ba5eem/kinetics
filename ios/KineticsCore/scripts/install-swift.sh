#!/usr/bin/env bash
# Downloads, verifies and only then extracts the pinned Swift toolchain (P08-R01, #183).
#
#   scripts/install-swift.sh <destination> [env-file]
#
# The archive and its detached signature are downloaded to a temporary directory (never piped into tar). Both
# checks must pass before extraction: the archive's SHA-256 equals SWIFT_SHA256, and gpgv verifies the swift.org
# signature with the committed public key, whose fingerprint must equal SWIFT_SIGNING_KEY_FINGERPRINT. The
# toolchain is extracted into a temporary directory and moved into <destination> only after that, with a
# .verified file naming the digest. On any failure nothing is left at <destination>.
set -euo pipefail

dest="${1:?usage: install-swift.sh <destination> [env-file]}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
env_file="${2:-$here/toolchain/swift-toolchain.env}"
key_file="${SWIFT_SIGNING_KEY_FILE:-$here/toolchain/swift-6.x-release-signing-key.asc}"
# shellcheck disable=SC1090
source "$env_file"

fail() { echo "install-swift: $*" >&2; exit 1; }
[[ "$SWIFT_SHA256" =~ ^[0-9a-f]{64}$ ]] || fail "SWIFT_SHA256 is not a SHA-256 digest"
[[ "$SWIFT_SIGNING_KEY_FINGERPRINT" =~ ^[0-9A-F]{40}$ ]] || fail "SWIFT_SIGNING_KEY_FINGERPRINT is not a fingerprint"
[[ -e "$dest" ]] && fail "$dest already exists; refusing to install over it"

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
export GNUPGHOME="$work/gnupg"
mkdir -m 700 "$GNUPGHOME"

curl -fsSL --retry 3 -o "$work/swift.tar.gz" "$SWIFT_URL"
curl -fsSL --retry 3 -o "$work/swift.tar.gz.sig" "$SWIFT_URL.sig"

actual="$(sha256sum "$work/swift.tar.gz" | cut -d' ' -f1)"
[[ "$actual" == "$SWIFT_SHA256" ]] || fail "SHA-256 mismatch: expected $SWIFT_SHA256, got $actual"

# Only the pinned key may be in the keyring gpgv uses.
gpg --batch --quiet --import "$key_file" 2>/dev/null
fingerprints="$(gpg --batch --with-colons --list-keys | awk -F: '/^fpr/ {print $10}' | sort -u)"
grep -qx "$SWIFT_SIGNING_KEY_FINGERPRINT" <<<"$fingerprints" || fail "the key file does not hold the pinned key"
gpg --batch --quiet --export "$SWIFT_SIGNING_KEY_FINGERPRINT" > "$work/key.gpg"
gpgv --keyring "$work/key.gpg" "$work/swift.tar.gz.sig" "$work/swift.tar.gz" 2>"$work/gpgv.log" \
  || { cat "$work/gpgv.log" >&2; fail "signature verification failed"; }

mkdir "$work/root"
tar xzf "$work/swift.tar.gz" -C "$work/root" --strip-components=1 --no-same-owner
echo "$SWIFT_SHA256" > "$work/root/.verified"
mkdir -p "$(dirname "$dest")"
mv "$work/root" "$dest"
echo "install-swift: Swift $SWIFT_VERSION verified ($SWIFT_SHA256) and installed in $dest"
