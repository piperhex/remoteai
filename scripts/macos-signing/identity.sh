#!/bin/bash
# Temporary signing identity for disposable GitHub-hosted macOS runners only.
set +x
set -euo pipefail
umask 077

if [[ ${GITHUB_ACTIONS:-} != true || ${SIGNING_RUNNER:-} != github-hosted || ${RUNNER_OS:-} != macOS ]]; then
  echo "Signing requires a disposable GitHub-hosted macOS runner." >&2
  exit 1
fi

state="${RUNNER_TEMP:?}/remoteai-code-signing"
keychain="$state/release.keychain-db"
cert="$state/public.cer"
system=/Library/Keychains/System.keychain

remove_identity() {
  [[ -d "$state" ]] || return 0
  local failed=0
  if [[ -f "$state/trusted" ]]; then
    sudo -n /usr/bin/security remove-trusted-cert -d "$cert" || failed=1
    sudo -n /usr/bin/security delete-certificate -Z "$(cat "$state/id")" "$system" || failed=1
  fi
  if [[ -f "$state/search" ]]; then
    local paths=() path
    while IFS= read -r path; do paths+=("$path"); done < "$state/search"
    security list-keychains -d user -s "${paths[@]}" || failed=1
  fi
  if [[ -f "$keychain" ]]; then security delete-keychain "$keychain" || failed=1; fi
  rm -f "$state/identity.p12" "$state/search" "$state/trusted" "$state/id" "$cert"
  rmdir "$state" || failed=1
  return "$failed"
}

install_identity() {
  local encoded=${MACOS_SIGNING_P12:?Missing signing identity}
  local password=${MACOS_SIGNING_PASSWORD:?Missing signing password}
  unset MACOS_SIGNING_P12 MACOS_SIGNING_PASSWORD
  [[ ${MACOS_SIGNING_SHA256:-} =~ ^[a-f0-9]{64}$ ]] || { echo "Missing public certificate pin" >&2; exit 1; }
  mkdir "$state"
  trap remove_identity EXIT
  local pass identity
  pass=$(/usr/bin/openssl rand -hex 32)
  printf '%s' "$encoded" | /usr/bin/base64 -D > "$state/identity.p12"
  security list-keychains -d user | sed -E 's/^[[:space:]]*"//;s/"$//' > "$state/search"
  security create-keychain -p "$pass" "$keychain"
  security set-keychain-settings -lut 10800 "$keychain"
  security unlock-keychain -p "$pass" "$keychain"
  security import "$state/identity.p12" -f pkcs12 -k "$keychain" -P "$password" -T /usr/bin/codesign
  rm "$state/identity.p12"
  security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$pass" "$keychain" >/dev/null
  security find-certificate -p "$keychain" | /usr/bin/openssl x509 -outform der > "$cert"
  if [[ $(shasum -a 256 "$cert" | cut -d' ' -f1) != "$MACOS_SIGNING_SHA256" ]]; then
    echo "Unexpected macOS signing certificate" >&2
    exit 1
  fi
  # codesign selects a keychain identity by SHA-1. The independent pin above uses SHA-256.
  identity=$(shasum "$cert" | cut -d' ' -f1 | tr '[:lower:]' '[:upper:]')
  printf '%s' "$identity" > "$state/id"
  security list-keychains -d user -s "$keychain"
  # Trust only the public leaf for code signing, never for SSL or as a general-purpose CA.
  sudo -n /usr/bin/security add-trusted-cert -d -r trustRoot -p codeSign -k "$system" "$cert"
  touch "$state/trusted"
  security find-identity -v -p codesigning "$keychain" | grep -F "$identity"
  printf 'APPLE_SIGNING_IDENTITY=%s\n' "$identity" >> "${GITHUB_ENV:?}"
  trap - EXIT
}

case "${1:-}" in
  install) install_identity ;;
  remove) remove_identity ;;
  *) exit 2 ;;
esac
