# Windows installation

Download the EXE or MSI for your computer's architecture from [Releases](https://github.com/piperhex/remoteai/releases).
Close Remote AI before upgrading. If an upgrade stops during replacement, run the installer again
for the same directory. Keep the installer backup in place until the next attempt completes.

## Optional virtual display driver

Interactive x64 installers select **Install the virtual display driver** by default.
Clear the option to skip it. Declining administrator approval still allows application setup to finish.

Remote AI uses this driver for [tablet displays](remote-desktop.md#tablet-display),
privacy mode and screen-off capture. It keeps the virtual display
disabled until needed and restores the previous layout afterwards. To install it later, enable
**Privacy screen** while the host screen is on. Restart Windows if prompted.

Silent installations skip driver registration by default. For MSI deployments, set
`CSW_INSTALL_DISPLAY_DRIVER=1` to request registration. Windows driver-signing policy still applies.

For access while signed out, see [the optional unattended service](windows-unattended.md).
