# Windows installation

Download the EXE or MSI for your computer's architecture from [Releases](https://github.com/piperhex/remoteai/releases).
Close Remote AI before upgrading. If an upgrade stops during replacement, run the installer again
for the same directory. Keep the installer backup in place until the next attempt completes.

## Optional virtual display driver

Interactive x64 installers select **Install the virtual display driver** by default.
Clear the option to skip it. Declining administrator approval still allows application setup to finish.

Remote AI uses this driver for privacy mode and screen-off capture. It keeps the virtual display
disabled until needed and restores the previous layout afterwards. To install it later, enable
**Privacy screen** while the host screen is on. Restart Windows if prompted.

Silent installations skip driver registration by default. For MSI deployments, set
`CSW_INSTALL_DISPLAY_DRIVER=1` to request registration. Windows driver-signing policy still applies.

## Unattended access

On Windows x64, sign in and enable **Unattended access** in the remote desktop permission settings.
Approve the administrator prompt. A self-hosted backend requires HTTPS, WSS and
`DESKTOP_SERVICE_ENABLED=true`. Check the viewing, input and clipboard permissions on the host.

The `CodexSwitchRemoteDesktop` service runs as LocalSystem and links the selected Windows user to the
cloud account. It supports remote desktop while the app is closed. Chat and project access still require
a signed-in user running Remote AI.

**Signing out or uninstalling the app leaves the service active.** Before changing accounts or
uninstalling, choose **Disable and uninstall** on the host. If the host is unavailable, revoke
unattended access from the device menu on the phone or Web, then uninstall the service on the host.
