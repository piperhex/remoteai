# Remote desktop

Open **Remote desktop** from Discover or the chat toolbox and select an online computer.
The host controls access to the screen, keyboard and mouse, clipboard, file transfers and sound.
Check those permissions on the host if a control is unavailable.

| Host | Requirements |
| --- | --- |
| Windows | Run Remote AI in a desktop session. [Unattended access](windows-unattended.md) is optional on x64. |
| macOS 13 or later | Run the app in a signed-in session and grant [Screen Recording and Accessibility](remote-desktop-permissions.md) as needed. |
| Linux | Remote desktop hosting is unavailable. |

## Using a session

- Under **Display → Monitor**, select a display. Input and sound follow the active display.
  If a display is disconnected, the viewer returns to the primary display.
- Use automatic quality on variable networks. Lower frame rate or resolution if the connection is slow.
  For troubleshooting, check the actual video path. Chat and video can use different routes.
- View-only access does not permit keyboard or mouse control. For transfers, enable the required
  clipboard and file permissions on the host. Compress folders before copying them.
- **Privacy screen** uses a virtual display on compatible hosts. On Windows, set up the
  [display driver](windows-installers.md) while the physical screen is on.
  Confirm that privacy mode is active before opening sensitive content.
- Close the viewer to release display sessions. Review the host's access settings to prevent future connections.

## Connectivity

Video uses WebRTC directly or through a relay. After a short interruption the viewer attempts to reconnect.
For persistent failures, check the host's login, permissions and device identity.
If the host key changes, verify its fingerprint through a trusted channel before registering it again.
Self-hosted installations need a working [video relay configuration](https://github.com/piperhex/remoteai-admin/blob/main/DESKTOP-RELAY.md)
for networks that cannot connect directly.

## Android display

Open **Discover → Android display** and select the computer connected to the phone.
Use an Android 10 or later device with secondary display support. Review the
[SDK license](https://developer.android.com/studio/terms) and install ADB on the selected computer
from the app or with Android [Platform Tools](https://developer.android.com/tools/releases/platform-tools).

- **USB** requires USB debugging and approval on the unlocked phone.
- **Wireless debugging** requires a trusted private network. Pair using the address, port and code
  from the pairing dialog. Connect using the address and port on the main wireless debugging screen.
  The pairing and connection ports can differ.

Open an app in a tab. Android 12 or later supports the computer's input method in compatible
fields. See [display controls and keyboard settings](android-display.md) for setup.
Close the tab when finished. Revoke debugging access when the computer no longer needs it.

## Port forwarding

Open **Port mapping** on desktop or in the mobile app. Choose a computer and protocol (TCP, UDP or both),
enter the target IP and port, then choose a local port and start the mapping. The target is reached from
the remote computer. A blank IP uses its loopback address. For example, mapping remote port `3000` to
local port `13000` makes the service available at `127.0.0.1:13000` on the viewing device.

Stop the mapping to release the listener. The hosted web interface runs the listener on the serving
computer. The standalone browser client cannot open a local listener.
