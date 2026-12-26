# macOS release signing

The [release workflow](../.github/workflows/release.yml) uses one long-lived self-signed certificate
for the Intel and Apple Silicon builds. The application identifiers stay fixed across releases.

| Application | Signing identifier | Permission owner |
| --- | --- | --- |
| Remote AI | `dev.codex.switch` | Default recording, Accessibility and Computer Use |
| Bundled video executable | `dev.codex.switch.desktop-video-host` | Runs on behalf of Remote AI |
| Remote AI Capture | `dev.codex.switch.desktop-video` | [Optional independent recording](remote-desktop-permissions.md#independent-screen-recording) |

macOS uses the designated requirement to compare code across versions. The release checks require the
expected identifier and certificate on every architecture. Ad hoc builds can have a different code hash
after every update. Moving from an ad hoc build can trigger a new grant. macOS can still ask again for
other reasons. This certificate provides neither Apple Developer ID distribution nor notarization.
Gatekeeper and system privacy settings still apply. See Apple's
[TN3127](https://developer.apple.com/documentation/technotes/tn3127-inside-code-signing-requirements)
and [TN2206](https://developer.apple.com/library/archive/technotes/tn2206/_index.html).

## Release access

Use the normal version tag push. For a manual build including macOS, select the existing version tag
as both the workflow ref and the `tag` input. For example, a retry of the macOS and Linux jobs for a
draft uses `gh workflow run release.yml --ref vX.Y.Z -f tag=vX.Y.Z -f unix_only=true` with the actual
version substituted twice. A Linux-only rebuild skips the macOS job. A published release requires a
new version for a macOS rebuild.

The GitHub environment `macos-release-signing` accepts only tags matching `v*.*.*`. Administrator bypass
is disabled. Only the two-application signing step in this repository references the environment secret
`REMOTEAI_MACOS_SIGNING_PEM`. It contains a base64-encoded PEM certificate followed by its PKCS#8 key.
GitHub [environment rules](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments)
limit access by ref and job. Review tagged workflow and signing script changes as sensitive code.
Keep write access to version tags restricted to trusted maintainers.

GitHub does not return the stored secret value. No private copy is kept in this repository or installed
on a user's Mac. Deleting or replacing the only copy requires a new identity. Plan a rotation before the
expiry in [certificate.json](../scripts/macos-signing/certificate.json). Coordinate both fingerprint
changes with the environment secret, test both architectures and tell users they may need to grant
access again. A recorder signed with the old key fails the new pin. After quitting Remote AI, move the
old standalone recorder out of its install directory before enabling the new one. Never bypass validation.

## Packaging

1. Each macOS runner embeds the public recorder certificate fingerprint in the host and builds an ad hoc
   Tauri app. The two build jobs receive no macOS signing key. Local builds use the default ad hoc identity.
2. The signing job checks the archives from this run, including version, executable architecture, bundle
   identifiers, embedded fingerprint and matching recorder source revisions. It never launches the inputs.
3. The pinned signing tool receives the identity through standard input. It signs the nested code first,
   then the outer app with its entitlements. The SHA-256 fingerprint identifies the certificate. The
   40-hex fingerprint is used in Apple's native code requirement syntax. No keychain import is needed.
4. Apple's `codesign` verifies each slice before packaging and again inside the extracted update archive
   and the read-only mounted DMG. The existing `TAURI_SIGNING_PRIVATE_KEY` signs the final update archives.
   This separate [updater signature](https://v2.tauri.app/plugin/updater/) protects updates for existing clients.
5. Both DMGs, both update archives and their two signatures go to the matching draft. Publication and
   generation of `latest.json` wait for this job.

## Verification

[macOS signing checks](../.github/workflows/macos-signing.yml) runs without release credentials. It
bundles test hosts with the real universal Swift recorder, signs two versions and both architectures,
checks both packages and tests an authenticated preflight. A different certificate with the same subject
must fail both the code requirement and the recorder connection. The test never requests screen access.

For a manual upgrade check, use a logged-in test Mac with permission to share its display. Install a
signed release, grant Screen Recording and confirm remote viewing. Check `codesign -d -r- "/Applications/Remote AI.app"`
before and after an in-place update. Verify the same requirement, a working first frame and the actual
grant in System Settings. Repeat in independent mode. With unchanged recorder sources, the standalone
copy should keep its file identity. With changed sources, verify the new signed copy, grant and stream.
Repeat on Intel and Apple Silicon. A signature test alone cannot establish the user's consent state.
