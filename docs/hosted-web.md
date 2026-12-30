# Hosted Web access

The desktop app can serve its interface to a browser. The host runs commands, opens project files
and connects to other devices. A browser file picker selects files on the viewing device.
For the independent Web app see [development](development.md#repositories).

## Connect

1. Open the computer's connection settings and enable the web listener. Enable LAN access only
   when another device needs to connect.
2. Open the address shown by Remote AI. Enter the LAN access key when prompted.
3. Keep the computer online and Remote AI running. Project terminals can survive browser disconnects.
   Closing a terminal tab ends that session for all viewers.

The LAN key grants management access to the host. Keep it private. Use a separate local proxy API key
for model requests. Use a trusted network and HTTPS for remote access.

## HTTPS through a local reverse proxy

1. Enable LAN access and obtain the access key from the client.
2. Configure a trusted TLS reverse proxy on the client computer. Proxy the entire site, including
   `/__codex_switch__/`, to the client's HTTP listener. Preserve the public `Host` and browser `Origin`.
   Serve Remote AI on a dedicated public origin.
3. Set `REMOTEAI_WEB_PUBLIC_ORIGIN` to the exact public HTTPS origin before starting the client, e.g.
   `https://remoteai.example.net`. Include a non-default port when used. Paths, credentials, queries,
   fragments and HTTP origins are rejected. Configure a certificate trusted by the browsing devices.
4. Access that HTTPS URL and supply the same LAN access key. All API requests require the key in this
   mode, including requests forwarded from loopback. Forwarding headers never grant authorization.

A local Caddy configuration can forward the site to the desktop listener.

```caddyfile
remoteai.example.net {
    reverse_proxy 127.0.0.1:9999
}
```

Keep the upstream listener private. Allow requests of at least 30 seconds and streaming downloads.
Disable API caching. Forward WebSocket upgrades for `/api/v1/hosted-events` to the same listener.
Preserve `Host` and `Origin`. Use a proxy idle timeout longer than the host's 70-second liveness
window. The host pings every 20 seconds. Send the LAN key in the first subscription frame
when required. Keep it out of URLs, logs and proxy configuration.

The [event connection](client-updates.md) carries GUI updates and terminal output. On reconnect,
the browser restores subscriptions and refreshes state if events are missing. Upgrade the desktop
host before serving the new browser bundle.

HTTP supports manual paste and file selection. Microphone, camera and advanced clipboard features
require a trusted secure origin, browser support and user permission.
