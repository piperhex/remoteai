#!/bin/bash
# Two throwaway identities with the same common name. No access to release secrets.
set -euo pipefail
umask 077
scripts=$(cd "$(dirname "$0")" && pwd)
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
  export MACOS_SIGNING_SHA256
  MACOS_SIGNING_SHA256=$(/usr/bin/openssl x509 -in test.pem -outform der | shasum -a 256 | cut -d' ' -f1)
  fixture_key=$(cat test.pem key.pk8 | /usr/bin/base64)
  rm key.pem test.pem key.pk8
}

build_app() {
  local app=$1 arch=$2 version=$3 contents="$1/Contents"
  local helper="$contents/Helpers/Remote AI Capture.app"
  local runtime="$contents/Resources/resources/remote-desktop/runtime"
  mkdir -p "$contents/MacOS" "$helper/Contents/MacOS" "$runtime"
  cat > "$contents/Info.plist" <<EOF
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>dev.codex.switch</string>
<key>CFBundleExecutable</key><string>csw</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>$version</string>
</dict></plist>
EOF
  xcrun clang -arch "$arch" "$scripts/test-host.c" -o "$contents/MacOS/csw"
  cp "$contents/MacOS/csw" "$contents/MacOS/remoteai-home-migrator"
  cp "$scripts/../../apps/desktop/src-tauri/desktop-video-macos/Info.plist" "$helper/Contents/Info.plist"
  cp universal "$helper/Contents/MacOS/desktop-video-macos"
  cp universal "$runtime/desktop-video-macos"
  cp universal "$runtime/desktop-privacy"
  codesign --force --sign - "$helper"
  codesign --force --sign - "$contents/MacOS/remoteai-home-migrator"
  codesign --force --sign - "$app"
  MACOS_SIGNING_PEM=$fixture_key bash "$scripts/identity.sh" "$app" "$entitlements"
  bash "$scripts/verify.sh" "$app"
}

entitlements="$scripts/../../apps/desktop/src-tauri/Entitlements.plist"
cp "$scripts/../../apps/desktop/src-tauri/resources/remote-desktop/runtime/desktop-video-macos" universal
requirement() { codesign --display -r- "$1" 2>&1 | sed -n 's/^.*designated => //p'; }

fixture_identity
build_app intel.app x86_64 1
build_app update.app x86_64 2
build_app arm.app arm64 2
test "$(shasum -a 256 < intel.app/Contents/MacOS/csw)" != "$(shasum -a 256 < update.app/Contents/MacOS/csw)"
fixture_identity
build_app other.app "$(uname -m)" 2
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
