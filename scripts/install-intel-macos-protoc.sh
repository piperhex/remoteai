#!/usr/bin/env bash
# Homebrew rebuilds CMake and protobuf on Intel Macs, leaving too little time for desktop tests.
set -euo pipefail

version=36.2
checksum=228cc7add4616cc14ca5e80dee83209d44449a7aee95a914ae748fa374efb078
destination=$(mktemp -d "$RUNNER_TEMP/protoc.XXXXXX")
archive="protoc-$version-osx-x86_64.zip"
cd "$destination"
curl -fsSL --retry 3 --connect-timeout 20 --max-time 300 \
  "https://github.com/protocolbuffers/protobuf/releases/download/v$version/$archive" -o "$archive"
printf '%s  %s\n' "$checksum" "$archive" | shasum -a 256 --check
unzip -q "$archive"
bin/protoc --version
echo "$destination/bin" >> "$GITHUB_PATH"
echo "PROTOC=$destination/bin/protoc" >> "$GITHUB_ENV"
echo "PROTOC_INCLUDE=$destination/include" >> "$GITHUB_ENV"
