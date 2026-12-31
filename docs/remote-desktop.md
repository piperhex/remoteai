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

## Tablet display

Use an Android tablet or phone as an extra monitor. On the computer, allow remote desktop
access and control, and leave privacy mode off.

- **macOS 13 or later** — Sign in to the desktop, unlock it and allow Remote AI to record
  the screen and use Accessibility. Keep the session unlocked while using the extra display.
- **Windows x64** — Install the [virtual display driver](windows-installers.md) and enable
  the [desktop service](windows-unattended.md).

1. Sign in to the same account on both devices and keep Remote AI open on the tablet.
2. On a computer, open **Discover → Tablet display**. Choose the computer to extend and the Android device.
   **LAN only** sends video directly over a shared local network. For **USB only**, install ADB on the
   selected computer under **Discover → Connect a phone**, attach the data cable to that computer and
   approve USB debugging on Android. **Prefer USB** uses the local network when the cable is unavailable.
3. Select a display mode and click **Connect display**. Drag a window onto the new monitor.
   The tablet receives the picture automatically. No pairing code is needed.

The highest supported mode is selected by default. Check **Current refresh rate** to see what
Android actually allows. On a compatible Xiaomi Pad 7 Pro, a temporary 144 Hz option can appear
on the computer during USB playback. Higher refresh rates consume more power. Use **End session**
on either device to release the extra monitor.

## Android display

To open phone apps on your computer, choose **Discover → Connect a phone** and select the
computer connected to the phone.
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
