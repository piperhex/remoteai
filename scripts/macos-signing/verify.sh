#!/bin/bash
# Check each slice independently using Apple's native verifier, including after packaging.
set -euo pipefail
app=${1:?Missing application}
pin=${MACOS_SIGNING_SHA256:?Missing expected certificate fingerprint}
directory=$(mktemp -d)
trap 'rm -f "$directory"/leaf*; rmdir "$directory"' EXIT

verify_signed() {
  local path=$1 id=${2:-} requirement
  local arch architectures
  architectures=$(lipo -archs "$3")
  test -n "$architectures"
  for arch in $architectures; do
    rm -f "$directory"/leaf*
    /usr/bin/codesign --display --arch "$arch" --extract-certificates="$directory/leaf" "$path"
    if [[ $(shasum -a 256 "$directory/leaf0" | cut -d' ' -f1) != "$pin" ]]; then
      echo "Incorrect signing identity for $arch in $path" >&2
      exit 1
    fi
    if [[ -n "$id" ]]; then
      requirement=$(codesign --display --arch "$arch" -r- "$path" 2>&1 | sed -n 's/^.*designated => //p')
      local hash
      hash=$(shasum "$directory/leaf0" | cut -d' ' -f1)
      [[ "$requirement" == *"identifier \"$id\""* && "$requirement" != *cdhash* ]]
      printf '%s\n' "$requirement" | grep -qiF "H\"$hash\""
      codesign --verify --strict --arch "$arch" -R "=identifier \"$id\" and certificate leaf = H\"$hash\"" "$path"
    fi
  done
  codesign --verify --strict --all-architectures "$path"
}

helper="$app/Contents/Helpers/Remote AI Capture.app"
binary="$helper/Contents/MacOS/desktop-video-macos"
migrator="$app/Contents/MacOS/remoteai-home-migrator"
runtime="$app/Contents/Resources/resources/remote-desktop/runtime"
lipo "$binary" -verify_arch arm64 x86_64
lipo "$runtime/desktop-video-macos" -verify_arch arm64 x86_64
verify_signed "$runtime/desktop-video-macos" dev.codex.switch.desktop-video-host "$runtime/desktop-video-macos"
verify_signed "$runtime/desktop-privacy" dev.codex.switch.desktop-privacy "$runtime/desktop-privacy"
verify_signed "$helper" dev.codex.switch.desktop-video "$binary"
verify_signed "$migrator" dev.codex.switch.home-migrator "$migrator"
verify_signed "$app" dev.codex.switch "$app/Contents/MacOS/csw"
