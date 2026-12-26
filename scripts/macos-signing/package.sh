#!/bin/bash
# Package only a verified, already signed .app. No signing material is needed here.
set -euo pipefail
export COPYFILE_DISABLE=1
scripts=$(cd "$(dirname "$0")" && pwd)
app=${1:?Missing signed app}
output=${2:?Missing output stem}
[[ ${app##*/} == "Remote AI.app" && "$output" == /* ]]
work=$(mktemp -d)
mount="$work/volume"

cleanup() {
  if [[ -f "$work/attached" ]]; then
    hdiutil detach "$mount" -quiet || return 1
  fi
  rm -rf "$work"
}
trap cleanup EXIT

bash "$scripts/verify.sh" "$app"
tar -czf "$output.app.tar.gz" -C "$(dirname "$app")" "Remote AI.app"
mkdir "$work/updater"
tar -xzf "$output.app.tar.gz" -C "$work/updater"
bash "$scripts/verify.sh" "$work/updater/Remote AI.app"
mkdir "$work/image"
ditto "$app" "$work/image/Remote AI.app"
ln -s /Applications "$work/image/Applications"
if [[ -f "$app/Contents/Resources/icon.icns" ]]; then
  cp "$app/Contents/Resources/icon.icns" "$work/image/.VolumeIcon.icns"
  xcrun SetFile -a C "$work/image"
fi
hdiutil create -quiet -volname "Remote AI" -srcfolder "$work/image" -fs HFS+ -format UDZO "$output.dmg"
hdiutil verify -quiet "$output.dmg"
hdiutil attach -quiet -nobrowse -readonly -noautoopen -mountpoint "$mount" "$output.dmg"
touch "$work/attached"
test "$(readlink "$mount/Applications")" = /Applications
bash "$scripts/verify.sh" "$mount/Remote AI.app"
