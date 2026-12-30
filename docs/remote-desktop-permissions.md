# Remote desktop permissions on macOS

On the Mac being shared, open **Remote settings → Mac access permissions**.
Allow **Screen Recording** to share the display and **Accessibility** to allow keyboard and pointer
input. View-only sessions need only Screen Recording. Only a user on the Mac can approve a system prompt.

If a viewer reports missing access, check **System Settings → Privacy & Security** on the host.
The host reports permission changes without capturing the screen. Quit and reopen Remote AI if macOS asks,
then choose **Check permissions** or reconnect in the viewer.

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

## Repair after an update

If permissions appear enabled but capture fails, first check for sleep, a locked screen and pending
system prompts. In the host's permissions panel, use **Repair** for the affected permission only.
This clears the selected grant. Approve it again in System Settings, save your work and restart
Remote AI. A remote viewer cannot reset permissions on the Mac.
