# macOS release signing

The [release workflow](../.github/workflows/release.yml) signs Intel and Apple Silicon builds with
the same certificate. Stable identifiers help macOS recognize existing permissions after an update.

| Application | Identifier |
| --- | --- |
| Remote AI | `dev.codex.switch` |
| Bundled video host | `dev.codex.switch.desktop-video-host` |
| [Independent recorder](remote-desktop-permissions.md#independent-screen-recording) | `dev.codex.switch.desktop-video` |

The certificate is self-signed. Apple Developer ID distribution and notarization are separate.
Gatekeeper and system privacy settings still apply.

## Release and key handling

Use a version tag for both the workflow reference and the tag input on a manual run.
The protected `macos-release-signing` environment accepts release tags. Only the signing job
receives `REMOTEAI_MACOS_SIGNING_PEM`. Keep the private key out of the repository and build logs.

Check [certificate metadata](../scripts/macos-signing/certificate.json) before rotation.
Coordinate the certificate fingerprints, signing secret and recorder update across both architectures.
Users may need to grant permission again after a signing identity change.

The [signing checks](../.github/workflows/macos-signing.yml) verify package signatures and recorder identity.
For an upgrade check, compare `codesign -d -r- "/Applications/Remote AI.app"` before and after the update.
Confirm the permission in System Settings and open a remote session in each recording mode.
