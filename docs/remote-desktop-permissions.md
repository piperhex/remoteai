# Mac permission requests during remote desktop startup

Opening an authenticated remote desktop now requests a missing macOS grant on the host.
Screen Recording is requested first; Accessibility is requested only when remote control is enabled.
Automatic requests are limited to once per permission per application run, including concurrent retries.
The existing local **Remote settings → Mac access permissions** buttons can still request access explicitly.
macOS owns consent and may require the user to enable the grant in System Settings or restart Remote AI.

Only capture startup requests access. Status and input permission checks remain read-only.
Disabled remote desktop, invalid display requests and expired grants are rejected before requesting access.
The system request runs on a blocking worker without delaying the opening RPC or holding a capture/settings lock.
Permission refusals do not attempt the compatibility capture fallback.

Viewers display the missing permission, replace the reconnect button with **Check permissions** and
subscribe to `remoteDesktop / permissions` over the authenticated session. The host checks every three
seconds without opening capture and pushes changes. The viewer reads once if subscriptions are unavailable.
Going offline suspends the subscription until signaling reconnects. Closing the viewer,
switching hosts or retrying cancels the old wait and ignores late results. When the required permission changes
or all grants are available, the viewer starts one new connection. A view-only host does not require Accessibility.

The read-only `remoteDesktop / permissions` RPC is available only to a registered, unexpired peer.
Old hosts without that action keep the existing permission instructions and manual reconnect option.
Deploying only the server cannot add host prompts: install an updated Mac client and update the viewing client.

Regression coverage includes prompt deduplication, host authentication and policy, permission sequencing,
slow/late checks, disconnects, older hosts, cancellation, native iOS/Android copy and Web narrow/wide layouts.
A real logged-in Mac is required to verify the OS dialog and restart behavior; Windows tests cannot validate TCC UI.

## Independent Screen Recording

By default, Remote AI keeps using the main app's Screen Recording grant. No existing grant is copied
or reset when updating. A signed release can optionally keep remote desktop recording separate from
changes to the main app. Only enable this on the Mac being shared, after installing a release with
the [stable signing identity](macos-signing.md). Development builds lack the release identity.

Quit Remote AI fully. In Terminal on that Mac, run the following command and reopen Remote AI.

```sh
defaults write dev.codex.switch IndependentScreenCapture -bool true
```

Open **Remote settings → Mac access permissions**. Request Screen Recording and allow **Remote AI Capture**
in System Settings. If macOS asks for a restart, quit and reopen the app. Accessibility and Computer Use
remain with **Remote AI**. View-only remote desktop does not require Accessibility. Viewers cannot
switch the host's recording mode or transfer a grant. Denying one mode never starts the other.

To return to the original mode, quit Remote AI fully, run the following command and reopen the app.

```sh
defaults write dev.codex.switch IndependentScreenCapture -bool false
```

Switching modes leaves both grants intact. You can revoke an unused grant in System Settings.
When the independent mode first checks permission, the host verifies the signed recorder and places
it in `~/Library/Application Support/dev.codex.switch/ScreenCapture/Remote AI Capture.app`. A nested app
inside Remote AI can still be attributed to its parent by macOS. The separate location and Launch Services
give the recorder its own identity. It only accepts an authenticated Remote AI host with the same
certificate under the current user account. The host reuses a valid copy while its source revision is
unchanged. A changed recorder is verified in staging before an atomic replacement.

## Repair after an app update or rename

Mac access permissions offers a separate repair action for Screen Recording and Accessibility, even when
the system reports the permission as enabled. Local confirmation explains that the chosen grant will be
cleared and must be enabled again. The host runs `/usr/bin/tccutil reset ScreenCapture dev.codex.switch`
in the default mode. Independent mode targets `dev.codex.switch.desktop-video` for Screen Recording.
An Accessibility reset always targets `dev.codex.switch`. The app then requests consent and opens System Settings.
The app never resets permissions on installation, startup, status checks or a remote request. The repair command
is restricted to the main desktop window and accepts only the two permission enum values.

A successful reset is remembered for the rest of the host process. The selected permission remains unavailable
to capture and input checks until restart, because macOS preflight APIs may still return a cached grant.
The settings page asks the user to reauthorize, save their work, and explicitly restart the app. Repeated
repair calls in that process reopen Settings without clearing newly granted consent. If opening Settings
fails after a successful reset, the UI preserves restart guidance and asks the user to open Settings manually.

For manual verification on a logged-in Mac, install an older build, grant both permissions, then update
or install the renamed app. Try remote viewing and control. Repair only Screen Recording, confirm that
Accessibility is not reset, reauthorize the current app and restart. Repeat for Accessibility and check
that view-only access still works without that permission. Also verify cancel, closing/reopening settings,
and Web narrow/wide and native clients waiting during repair. Remove obsolete entries in System Settings
and add the current app if the old name persists. Automatic updates preserve the existing app bundle path;
manual DMG installation can leave a separately named older app in Applications.

The first update from an ad hoc build may require a new grant. Subsequent releases use stable application
identifiers and one self-signed certificate. macOS still controls permission prompts. If access is
already enabled but video times out, check for a locked or sleeping display, pending system dialogs
and capture startup errors before resetting any permission.

Native and Web viewers also show the Mac repair instructions when first-frame capture or capture startup
timeouts persist after automatic retries, including when the preflight permission check reports access.
