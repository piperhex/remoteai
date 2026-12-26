#!/bin/bash
# The environment secret is mapped only to this release step.
set +x
set -euo pipefail
key=${MACOS_SIGNING_PEM:?Missing release identity}
unset MACOS_SIGNING_PEM
[[ "$GITHUB_REPOSITORY" == piperhex/remoteai && "$GITHUB_REF_TYPE" == tag ]]
[[ "$GITHUB_REF" == "refs/tags/$GITHUB_REF_NAME" ]]
[[ "$GITHUB_WORKFLOW_REF" == "$GITHUB_REPOSITORY/.github/workflows/release.yml@$GITHUB_REF" ]]
[[ "$GITHUB_REF_NAME" =~ ^v[0-9]+\.[0-9]+\.[0-9]+([-+][0-9A-Za-z.-]+)?$ ]]
for arch in aarch64 x64; do
  MACOS_SIGNING_PEM="$key" bash scripts/macos-signing/identity.sh \
    "$RUNNER_TEMP/$arch/Remote AI.app" apps/desktop/src-tauri/Entitlements.plist
done
unset key
