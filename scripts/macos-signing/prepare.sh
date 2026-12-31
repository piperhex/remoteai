#!/bin/bash
set -euo pipefail
umask 077
version=0.29.0
name="apple-codesign-$version-macos-universal"
url="https://github.com/indygreg/apple-platform-rs/releases/download/apple-codesign%2F$version/$name.tar.gz"
sha=d98372d5524226ccf9dc0eda03d4e4f5826182dabb2fc3f2bd303ed9113a748d
directory=$(mktemp -d "${RUNNER_TEMP:?}/signer.XXXXXXXX")
cd "$directory"
curl --fail --silent --show-error --location --retry 3 --max-time 180 "$url" -o signer.tar.gz
echo "$sha  signer.tar.gz" | shasum -a 256 -c -
tar -xzf signer.tar.gz --strip-components 1 "$name/rcodesign"
./rcodesign --version
echo "RCODESIGN=$directory/rcodesign" >> "${GITHUB_ENV:?}"
