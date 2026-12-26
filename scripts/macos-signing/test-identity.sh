#!/bin/bash
# Two throwaway identities with the same common name. No access to release secrets.
set -euo pipefail
umask 077
[[ ${GITHUB_ACTIONS:-} == true && ${SIGNING_RUNNER:-} == github-hosted && ${RUNNER_OS:-} == macOS ]]
scripts=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d "${RUNNER_TEMP:?}/identity-test.XXXXXXXX")
trap 'bash "$scripts/identity.sh" remove; rm -rf "$work"' EXIT
cd "$work"
export GITHUB_ENV="$work/fixture.env"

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
  export MACOS_SIGNING_PASSWORD
  MACOS_SIGNING_PASSWORD=$(/usr/bin/openssl rand -hex 24)
  /usr/bin/openssl pkcs12 -export -inkey key.pem -in test.pem -out test.p12 \
    -keypbe PBE-SHA1-3DES -certpbe PBE-SHA1-3DES -macalg sha1 -passout env:MACOS_SIGNING_PASSWORD
  export MACOS_SIGNING_SHA256 MACOS_SIGNING_P12
  MACOS_SIGNING_SHA256=$(/usr/bin/openssl x509 -in test.pem -outform der | shasum -a 256 | cut -d' ' -f1)
  MACOS_SIGNING_P12=$(/usr/bin/base64 -i test.p12)
  rm key.pem test.pem test.p12
  bash "$scripts/identity.sh" install
  unset MACOS_SIGNING_PASSWORD MACOS_SIGNING_P12
  identity=$(tail -1 "$GITHUB_ENV" | cut -d= -f2)
}

build_app() {
  local app=$1 arch=$2 version=$3 contents="$1/Contents"
  local helper="$contents/Helpers/Remote AI Capture.app"
  mkdir -p "$contents/MacOS" "$helper/Contents/MacOS"
  for spec in "$contents" "$helper/Contents"; do
    local id=dev.codex.switch exe=csw
    if [[ "$spec" != "$contents" ]]; then id=dev.codex.switch.desktop-video; exe=desktop-video-macos; fi
    cat > "$spec/Info.plist" <<EOF
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>$id</string>
<key>CFBundleExecutable</key><string>$exe</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>$version</string>
</dict></plist>
EOF
  done
  local migrator="$contents/MacOS/remoteai-home-migrator"
  echo "int main(void) { return $version; }" | xcrun clang -arch "$arch" -x c - -o "$contents/MacOS/csw"
  cp "$contents/MacOS/csw" "$migrator"
  echo 'int main(void) { return 0; }' | xcrun clang -arch arm64 -arch x86_64 -x c - \
    -o "$helper/Contents/MacOS/desktop-video-macos"
  for item in "$helper" "$migrator" "$app"; do
    codesign --force --options runtime -s "$identity" "$item"
  done
}

requirement() { codesign --display -r- "$1" 2>&1 | sed -n 's/^.*designated => //p'; }
fixture_identity
build_app intel.app x86_64 1
build_app update.app x86_64 2
build_app arm.app arm64 2
bash "$scripts/identity.sh" remove
for app in intel.app update.app arm.app; do bash "$scripts/verify.sh" "$app"; done
test "$(shasum -a 256 < intel.app/Contents/MacOS/csw)" != "$(shasum -a 256 < update.app/Contents/MacOS/csw)"
fixture_identity
build_app other.app x86_64 2
bash "$scripts/identity.sh" remove
bash "$scripts/verify.sh" other.app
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
echo "Verified both app identities across versions and architectures without installed certificates."
