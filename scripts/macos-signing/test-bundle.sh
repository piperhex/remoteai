#!/bin/bash
# Exercise Tauri's real macOS bundle layout without compiling or running the full desktop.
set -euo pipefail
root=$(cd "$(dirname "$0")/../../apps/desktop/src-tauri" && pwd)
cli=$1
arch=$2
source=$3
project="$PWD/fixture-$arch/src-tauri"
release="$project/target/$arch-apple-darwin/release"
mkdir -p "$release" "$project/src" "$project/target/desktop-video" "$project/resources/remote-desktop"
cp "$root"/{tauri.conf.json,tauri.macos.conf.json,Entitlements.plist,Info.plist} "$project/"
cp -R "$root/icons" "$root/locales" "$project/"
ditto "$root/target/desktop-video/Remote AI Capture.app" "$project/target/desktop-video/Remote AI Capture.app"
ditto "$source/Contents/Resources/resources/remote-desktop/runtime" "$project/resources/remote-desktop/runtime"
cp "$source/Contents/MacOS/"* "$release/"
cat > "$project/Cargo.toml" <<'TOML'
[package]
name = "csw"
version = "0.0.2"
edition = "2021"
default-run = "csw"

[[bin]]
name = "csw"
path = "src/main.rs"

[[bin]]
name = "remoteai-home-migrator"
path = "src/migrate_home.rs"
TOML
touch "$project/src/main.rs" "$project/src/migrate_home.rs"
(
  cd "$project"
  node "$cli" bundle --ci --target "$arch-apple-darwin" --bundles app --config '{
    "version":"0.0.2",
    "build":{"beforeBundleCommand":null},
    "bundle":{"createUpdaterArtifacts":false,"resources":["resources/remote-desktop/**/*"]}
  }'
)
COPYFILE_DISABLE=1 tar -cf "incoming/macos-$arch.tar" -C "$release/bundle/macos" "Remote AI.app"
