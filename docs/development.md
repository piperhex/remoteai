# Development and Debugging

## Desktop setup

Use Node.js 22.3 or later, npm, stable Rust and the [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/).
Run these commands from the repository root.

```sh
git submodule update --init shared packages/i18n
npm ci
npm run dev:app
```

- **Windows** requires Visual Studio 2022 C++ tools, Windows SDK 10.0.26100.0 and CMake 3.20 or later.
  Include C++ CMake tools for Windows or put CMake and CTest on PATH. Release builds also require 7-Zip.
- **macOS** requires Xcode. See [release signing](macos-signing.md) for distribution.
- **Linux** needs WebKitGTK, AppIndicator and screen capture development headers. On Ubuntu 24.04 run

```sh
sudo apt update
sudo apt install libwebkit2gtk-4.1-dev build-essential curl wget file libxdo-dev libssl-dev \
  libappindicator3-dev librsvg2-dev patchelf xdg-utils pkg-config libclang-dev libxcb1-dev \
  libxrandr-dev libdbus-1-dev libpipewire-0.3-dev libwayland-dev libegl-dev
```

For Ubuntu 22.04 use the pinned PipeWire SDK in [the release workflow](../.github/workflows/release.yml).
For installed packages and headless servers see [Linux setup](linux.md).

## Commands

| Command | Purpose |
| --- | --- |
| `npm run dev` | Preview the desktop UI in a browser with demo data |
| `npm run dev:app` | Run the native desktop app with real local data |
| `npm run build:desktop` | Type-check and build the desktop frontend |
| `npm run build:app` | Build desktop installers for the current platform |
| `npm run check:quick` | Run pre-commit checks, including desktop test types and Rust formatting |
| `npm run check` | Check the parent workspaces and desktop Rust code |
| `npm run check:i18n` | Check translation ownership and generated resources |

For desktop tests that import Web fixtures, initialize `apps/web` and run `npm ci --prefix apps/web`.
Use the project's [Playwright setup](browser-tests.md). For account tests, point `CODEX_HOME` at a
temporary directory outside the checkout. Use disposable credentials and review
[proxy diagnostics](proxy-websockets.md#interrupted-replies) before sharing.
Open DevTools with Ctrl+Shift+I on Windows/Linux or Command+Option+I on macOS.

## Repositories

Always check out the revisions pinned by the parent. Initialize an optional repository with
`git submodule update --init <path>`. Run `npm ci --prefix <path>` for its npm dependencies.

| Path | Responsibility | Commands from the parent |
| --- | --- | --- |
| `shared` | Common components, protocols and platform adapters | `npm run check:boundaries` |
| `packages/i18n` | Translations and generated platform resources | `npm run generate:i18n`, `npm run check:i18n` |
| `apps/web` | [Browser client](https://github.com/piperhex/remoteai-web) | `npm run dev:web`, `npm run check:web`, `npm run build:web` |
| `apps/native` | [Android and iOS](native-submodule.md) | `npm --prefix apps/native start` |
| `apps/admin` | Go API, migrations and deployment | `npm run dev:backend`, `npm run check:backend` |
| `apps/admin-ui` | Management console | `npm run dev:admin`, `npm run check:admin` |
| `apps/coze` | [Coze editor and runtime](https://github.com/piperhex/remoteai-coze) | `npm --prefix apps/coze run check` |

Applications import shared code. Keep platform integrations in their hosts and translations in
`packages/i18n`. Push verified child commits before updating parent references. Refresh generated
dependencies with `npm run export:web`, `npm run export:native` or `npm run export:admin-ui`.
Review source locks and run each consumer's checks. Never edit generated snapshots by hand.

For the API, use the Go version in `apps/admin/go.mod`. Configure PostgreSQL and Redis using
`apps/admin/.env.example` as a template for `apps/admin/.env`. Start the backend and admin UI in
separate terminals. The console at `http://127.0.0.1:1421/admin.html` proxies to port 8080.
Follow [the backend deployment guide](https://github.com/piperhex/remoteai-admin/blob/main/DEPLOYMENT.md)
for service configuration and migrations.

Web builds use `apps/web` as the Docker context. Its standalone commands read dependencies from
`vendor/` and reconstruct `.workspace/`. Preserve the existing `web` service, gateway alias,
`CODEX_WEB_IMAGE` and `ADMIN_GO_KONG_NETWORK` when changing deployment configuration.

For client and server integration, see [event channels and compatibility](client-updates.md)
and [hosted HTTPS configuration](hosted-web.md#https-through-a-local-reverse-proxy).
See [Android display](android-display.md#dependencies-and-tests) for the ADB helper and device tests.

## Editors and releases

Desktop builds the [drawing editor](../packages/excalidraw/README.md) from pinned source.
Desktop, Web and Native install Mind Elixir from a published archive. To change the editor,
initialize `packages/mind-elixir`, run `npm ci` and `npm run check` there, then follow the
[release guide](https://github.com/piperhex/remoteai-mindmap#release). Verify the archive checksum
and update the URL and lockfile in each consumer with `npm install`.

Desktop loads the signed Coze runtime pinned in `shared/coze/runtime.json`. Update that file after
all platform packages are published and run `node scripts/check-coze-release.mjs`.

From a clean checkout, `npm run release` and `npm run release-beta` update desktop versions, commit,
tag and push. Check [update signing](in-app-updater.md) before publishing.
[Native releases](native-submodule.md) and the [website](../apps/website/README.md) have separate workflows.
