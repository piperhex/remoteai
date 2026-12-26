#!/bin/bash
# Two throwaway identities with the same common name. No access to release secrets.
set -euo pipefail
umask 077
scripts=$(cd "$(dirname "$0")" && pwd)
cli=${1:-}
work=$(mktemp -d "${TMPDIR:-/tmp}/identity-test.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
cd "$work"

fixture_identity() {
  cat > cert.conf <<'EOF'
[req]
distinguished_name=dn
x509_extensions=usage
prompt=no
[dn]
CN=Remote AI Signing Test
[usage]
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature
extendedKeyUsage=critical,codeSigning
EOF
  /usr/bin/openssl req -new -x509 -newkey rsa:3072 -nodes -days 1 -sha256 -config cert.conf \
    -keyout key.pem -out test.pem 2>/dev/null
  /usr/bin/openssl pkcs8 -topk8 -nocrypt -in key.pem -out key.pk8
  export MACOS_SIGNING_SHA256 REMOTEAI_MACOS_CERT_SHA1
  MACOS_SIGNING_SHA256=$(/usr/bin/openssl x509 -in test.pem -outform der | shasum -a 256 | cut -d' ' -f1)
  REMOTEAI_MACOS_CERT_SHA1=$(/usr/bin/openssl x509 -in test.pem -outform der | shasum | cut -d' ' -f1)
  fixture_key=$(cat test.pem key.pk8 | /usr/bin/base64)
  rm key.pem test.pem key.pk8
}

build_app() {
  local app=$1 arch=$2 version=$3 contents="$1/Contents"
  local helper="$contents/Helpers/Remote AI Capture.app"
  local runtime="$contents/Resources/resources/remote-desktop/runtime"
  mkdir -p "$contents/MacOS" "$helper/Contents/MacOS" "$helper/Contents/Resources" "$runtime"
  cat > "$contents/Info.plist" <<EOF
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>dev.codex.switch</string>
<key>CFBundleExecutable</key><string>csw</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>$version</string>
<key>CFBundleShortVersionString</key><string>0.0.$version</string>
</dict></plist>
EOF
  xcrun clang -arch "$arch" "-DRECORDER_PIN=\"$REMOTEAI_MACOS_CERT_SHA1\"" \
    "$scripts/test-host.c" -o "$contents/MacOS/csw"
  cp "$contents/MacOS/csw" "$contents/MacOS/remoteai-home-migrator"
  cp "$scripts/../../apps/desktop/src-tauri/desktop-video-macos/Info.plist" "$helper/Contents/Info.plist"
  cp universal "$helper/Contents/MacOS/desktop-video-macos"
  cp universal "$runtime/desktop-video-macos"
  cp universal "$runtime/desktop-privacy"
  shasum -a 256 universal | cut -d' ' -f1 | tr -d '\n' > "$helper/Contents/Resources/source.sha256"
  codesign --force --sign - "$helper"
  codesign --force --sign - "$contents/MacOS/remoteai-home-migrator"
  codesign --force --sign - "$app"
}

sign_fixture() {
  local app=$1
  MACOS_SIGNING_PEM=$fixture_key bash "$scripts/identity.sh" "$app" "$entitlements"
  bash "$scripts/verify.sh" "$app"
}

package_pair() {
  mkdir incoming
  for arch in x86_64 arm64; do
    local suffix=x86_64
    if [[ "$arch" == arm64 ]]; then suffix=aarch64; fi
    build_app "$arch/Remote AI.app" "$arch" 2
    if [[ -n "$cli" ]]; then
      bash "$scripts/test-bundle.sh" "$cli" "$suffix" "$arch/Remote AI.app"
    else
      COPYFILE_DISABLE=1 tar -cf "incoming/macos-$suffix.tar" -C "$arch" "Remote AI.app"
    fi
  done
  # Stage the test pins in a temporary directory. Never read or replace the production identity.
  cp "$scripts/stage.py" .
  printf '{"sha1":"%s","sha256":"%s"}\n' "$REMOTEAI_MACOS_CERT_SHA1" "$MACOS_SIGNING_SHA256" > certificate.json
  GITHUB_ENV="$work/exports" GITHUB_REF_NAME=v0.0.2 RUNNER_TEMP="$work" python3 stage.py
  grep -Fxq "MACOS_SIGNING_SHA256=$MACOS_SIGNING_SHA256" exports
  grep -Fxq "REMOTEAI_MACOS_CERT_SHA1=$REMOTEAI_MACOS_CERT_SHA1" exports
  (
    cd "$scripts/../.."
    # Simulated GitHub metadata is scoped to the offline signing script with a throwaway key.
    GITHUB_REPOSITORY=piperhex/remoteai GITHUB_REF_TYPE=tag GITHUB_REF_NAME=v0.0.2 GITHUB_REF=refs/tags/v0.0.2 \
      GITHUB_WORKFLOW_REF=piperhex/remoteai/.github/workflows/release.yml@refs/tags/v0.0.2 \
      RUNNER_TEMP="$work" MACOS_SIGNING_PEM=$fixture_key bash "$scripts/sign-release.sh"
  )
  for arch in aarch64 x64; do
    local stem="$work/packages/Remote.AI_0.0.2_macos-$arch"
    bash "$scripts/package.sh" "$work/$arch/Remote AI.app" "$stem"
    test -s "$stem.dmg"
    test -s "$stem.app.tar.gz"
  done
  mv "x64/Remote AI.app" update.app
  mv "aarch64/Remote AI.app" arm.app
}

test_updater() {
  node "$cli" signer generate --ci --write-keys "$work/updater.key" >/dev/null
  for archive in "$work"/packages/*.app.tar.gz; do
    TAURI_SIGNING_PRIVATE_KEY=$(cat "$work/updater.key") node "$cli" signer sign "$archive" >/dev/null
    test -s "$archive.sig"
  done
  echo "Signed both final updater archives with a disposable Tauri key."
}

entitlements="$scripts/../../apps/desktop/src-tauri/Entitlements.plist"
cp "$scripts/../../apps/desktop/src-tauri/resources/remote-desktop/runtime/desktop-video-macos" universal
requirement() { codesign --display -r- "$1" 2>&1 | sed -n 's/^.*designated => //p'; }

fixture_identity
build_app intel.app x86_64 1
sign_fixture intel.app
package_pair
if [[ -n "$cli" ]]; then test_updater; fi
test "$(shasum -a 256 < intel.app/Contents/MacOS/csw)" != "$(shasum -a 256 < update.app/Contents/MacOS/csw)"
previous_pin=$MACOS_SIGNING_SHA256
fixture_identity
build_app other.app "$(uname -m)" 2
if MACOS_SIGNING_SHA256=$previous_pin MACOS_SIGNING_PEM=$fixture_key \
    bash "$scripts/identity.sh" other.app "$entitlements"; then
  echo "Unexpected certificate was allowed to sign" >&2
  exit 1
fi
sign_fixture other.app
unset fixture_key
for suffix in "" "/Contents/Helpers/Remote AI Capture.app"; do
  expected=$(requirement "intel.app$suffix")
  test -n "$expected"
  for app in update.app arm.app; do
    test "$(requirement "$app$suffix")" = "$expected"
    codesign --verify --strict --all-architectures -R "=$expected" "$app$suffix"
  done
  if codesign --verify --strict -R "=$expected" "other.app$suffix"; then
    echo "Different certificate accepted" >&2
    exit 1
  fi
done
# TCC attributes a nested app to its containing bundle. Exercise the same external path as the host.
service="$PWD/Remote AI Capture.app"
ditto "update.app/Contents/Helpers/Remote AI Capture.app" "$service"
if [[ $(uname -m) == arm64 ]]; then host=arm.app; else host=intel.app; fi
"$host/Contents/MacOS/csw" "$service" accept
other.app/Contents/MacOS/csw "$service" reject
echo "Verified both app identities across versions and architectures without installed certificates."
