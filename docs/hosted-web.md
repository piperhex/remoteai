# Hosted Web access

The desktop listener serves the desktop interface to a browser. Browser requests use the serving
Remote AI client as their backend: the client opens terminal, SSH, cloud and remote-device connections.
The independent Web application's direct connection architecture is not used for hosted access.

Hosted pages enforce a same-origin network policy. Terminal/SSH, remote-device RTC and Relay,
chatroom sockets, external artwork and account sign-in are handled by the serving client.
The browser never receives a general-purpose network proxy or a host filesystem path picker.

Enable the web listening port and LAN access in the client's connection settings. Copy its LAN access
key and enter it in the browser. HTTP on a LAN address supports text copying, manual paste, browser
file selection and downloads. The browser's file picker selects files on the browsing device;
terminal paths and project directories belong to the serving client or selected remote computer.

## Built-in browser isolation

Built-in browser documents, extension panels and extension popups do not receive Tauri's application
bridge or plugin initialization scripts. This is a fixed application policy, not a user preference.
Trusted application windows retain native IPC and continue to control browser navigation, screenshots
and remote file/link routing. Website content does not need application IPC for those operations.

The hosted HTML runtime marker takes precedence over native globals when selecting the frontend
transport. This also lets updated hosted pages authenticate over HTTP when opened in an older
Remote AI built-in browser that still injects Tauri globals. Removing the injection itself requires
the updated desktop runtime; publishing updated web assets alone does not replace an installed client.

`apps/desktop/src-tauri/tests/browser_bridge_isolation.rs` runs real WebView2 checks for browser redirects, navigation,
reloads and popups, with a native application window as a control. After a desktop frontend build,
`node apps/desktop/scripts/test-hosted-browser-runtime.mjs` checks the access-key prompt and Agent Hub
in bundled Chromium, including compatibility with old injected globals. The HTTP fixture uses empty
accounts and conversations and does not connect to a remote device.

## HTTPS through a local reverse proxy

Trusted HTTPS enables browser capabilities such as microphone/camera capture, asynchronous clipboard
access, and file-system pickers where the browser supports them. User permission and browser support
are still required. HTTP compatibility does not change browser permission policies.

1. Enable LAN access and obtain the access key from the client.
2. Configure a trusted TLS reverse proxy on the client computer. Proxy the entire site, including
   `/__codex_switch__/`, to the client's HTTP listener. Preserve the public `Host` and browser `Origin`.
   The public origin must be dedicated to Remote AI; do not serve unrelated active content there.
3. Set `REMOTEAI_WEB_PUBLIC_ORIGIN` to the exact public HTTPS origin before starting the client, e.g.
   `https://remoteai.example.net`. Include a non-default port when used. Paths, credentials, queries,
   fragments and HTTP origins are rejected. Configure a certificate trusted by the browsing devices.
4. Access that HTTPS URL and supply the same LAN access key. All API requests require the key in this
   mode, including requests forwarded from loopback. Forwarding headers never grant authorization.

Example Caddy site configuration on the client computer:

```caddyfile
remoteai.example.net {
    reverse_proxy 127.0.0.1:9999
}
```

Use a hostname and certificate appropriate for your network. The example does not provision DNS,
install a trust root, or change the client's listening settings. Keep the HTTP upstream private to
the trusted network/proxy as appropriate. An untrusted certificate is not a substitute for trusted HTTPS.

The proxy must allow long-held API requests (at least 30 seconds), avoid caching API responses and
support streaming downloads. Pass WebSocket upgrades for `/api/v1/hosted-events` to the same listener.
Preserve `Host`, `Origin` and the upgrade handshake. Set proxy idle timeouts above the host's
70-second liveness window. The host sends a ping every 20 seconds. The LAN key goes in the first
subscription frame when required. Keep keys out of URLs, logs and proxy configuration. The browser
rejects cross-origin redirects. Do not strip `Origin` to bypass source checks.

The `gui` channel carries GUI events and private watch results. The `streams` channel delivers
terminal and other stream frames with per-stream cursors. Reconnecting restores subscriptions and
recovers current state after replay gaps. Browser clients never restart periodic HTTP reads after a
disconnect. Upgrade the serving desktop before serving the new browser bundle.
See [client updates](client-updates.md) for the cloud and host interfaces.

## Remaining browser differences

Browsers cannot provide the client's system tray, global OS shortcuts, native window controls or
automatic application updates. HTTP cannot grant access to microphone/camera capture, system
notifications, asynchronous image clipboard or remembered nonextractable vault keys. Use trusted
HTTPS for supported permission-gated browser features. Browser downloads/manual paste remain
available without weakening those restrictions.

Browser tabs may be suspended in the background. Event connections recover using bounded replay.
AgentHub project terminals keep running on the serving computer when a viewer disconnects. Opening
the same project on that computer from desktop, Web or mobile restores its tabs and recent output.
Closing a terminal tab ends that session for all its viewers. The host releases the sessions on exit.

| Capability | LAN HTTP behavior |
| --- | --- |
| Text copy and paste | Text copying works; unavailable clipboard reads open a real paste field. |
| Image clipboard | Uses supported browser clipboard APIs, otherwise offers an explicit download. |
| File import/export | Browser file selection uploads bounded bytes; downloads use expiring, single-use tickets. |
| Conversation packages and skin images | Selected files stay in browser memory until uploaded and are released on cancellation. |
| Terminal and SSH | Authenticated channels run processes and connect from the serving client. |
| Remote desktop | Client-owned RTC; HTTP browsers can decode H264/Opus through MediaSource. |
| Port mappings | Listeners run on the serving computer. Open links in that client's browser. |
| Ordinary website tabs | Open on the client; active external pages are not embedded on the authenticated application's origin. |
| Completion notifications | In-page notifications and thread navigation; system notifications require HTTPS and explicit permission. |
| Dictation | When capture is unavailable, choose an audio file up to 10 MB; clips under two minutes are recommended. |
| QR scanning | When camera capture is unavailable, choose a QR image. |
| Account sign-in | The client opens its own sign-in window/browser; completion events update the hosted page. |

These adaptations do not use the host microphone or clipboard as substitutes for the browsing device.
Download-started feedback does not claim that the browser finished saving a file.
