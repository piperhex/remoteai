#!/bin/bash
# The existing unencrypted updater key still requires an explicit empty password on a headless runner.
set +x
set -euo pipefail
cli=$1
packages=$2
for arch in aarch64 x64; do
  archives=("$packages"/*_macos-"$arch".app.tar.gz)
  test "${#archives[@]}" -eq 1
  archive=${archives[0]}
  test -s "$archive"
  node "$cli" signer sign --password '' "$archive" </dev/null >/dev/null
  test -s "$archive.sig"
done
