#!/bin/bash
# Use only the pinned signing tool. Neither the release key nor a trust entry goes into a keychain.
set +x
set -euo pipefail
umask 077
key=${MACOS_SIGNING_PEM:?Missing macOS signing identity}
unset MACOS_SIGNING_PEM
app=${1:?Missing application}
pin=${MACOS_SIGNING_SHA256:?Missing certificate pin}
signer=${RCODESIGN:?Missing signing tool}

identity() {
  printf '%s' "$key" | /usr/bin/base64 -D
}

fingerprint() {
  identity | /usr/bin/openssl x509 -outform der | shasum -a "$1" | cut -d' ' -f1
}
if [[ "$(fingerprint 256)" != "$pin" || "$(fingerprint 1)" != "${REMOTEAI_MACOS_CERT_SHA1:?Missing host pin}" ]]; then
  echo "Unexpected macOS signing certificate" >&2
  exit 1
fi

sign() {
  # Disable ambient rcodesign configuration, remote signing and timestamp service requests.
  identity | env -i PATH=/usr/bin:/bin "$signer" -C /dev/null sign --pem-file /dev/stdin \
    --timestamp-url none --code-signature-flags runtime "$@"
}

contents="$app/Contents"
runtime="$contents/Resources/resources/remote-desktop/runtime"
service="$contents/Helpers/Remote AI Capture.app"
sign --binary-identifier dev.codex.switch.desktop-video-host "$runtime/desktop-video-macos"
sign --binary-identifier dev.codex.switch.desktop-privacy "$runtime/desktop-privacy"
sign --binary-identifier dev.codex.switch.home-migrator "$contents/MacOS/remoteai-home-migrator"
sign "$service"
sign --shallow --exclude 'Contents/MacOS/remoteai-home-migrator' \
  --entitlements-xml-file "${2:?Missing entitlements}" "$app"
unset key
