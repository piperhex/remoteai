# Remote AI

[简体中文](README.md) · English · [Русский](README_RU.md)

[Download](https://github.com/piperhex/remoteai/releases) · [Website](https://piperhex.github.io/remoteai/) · [Web app](https://codex.onepiper.cloud/web/)

Remote AI is a coding workspace for Codex, Claude and Gemini. Use Agent Hub to work on a project,
review commands and file changes, and continue the same task from a phone or browser.

## Get started

1. Install the desktop app. Follow the prompts on the home page to install Codex and select an account or configure a model provider.
2. Open **Agent Hub**, choose a project folder and describe your task. Review progress, permission requests and file changes as you go.
3. For remote access, leave Remote AI running on the computer and keep it online. Sign in to the same cloud account on your phone or the web app and select that computer.

![A new Codex conversation in Agent Hub](docs/assets/codex-switch-codex-gui.png)

<details>
<summary>More screenshots</summary>

| Plugins | Browser |
| :---: | :---: |
| ![Plugins](docs/assets/codex-switch-skills.png) | ![Browser](docs/assets/remoteai-browser.png) |

| Accounts | Providers |
| :---: | :---: |
| ![Accounts](docs/assets/codex-switch-dashboard.png) | ![Providers](docs/assets/codex-switch-providers.png) |

| Codex themes | Discover |
| :---: | :---: |
| ![Codex themes](docs/assets/codex-switch-dream-skin.png) | ![Discover](docs/assets/remoteai-discovery.png) |

| Conversations | Token usage |
| :---: | :---: |
| ![Conversations](docs/assets/codex-switch-conversations.png) | ![Token usage](docs/assets/codex-switch-token-usage.png) |

| Two-factor authentication | Downloads |
| :---: | :---: |
| ![Two-factor authentication](docs/assets/codex-switch-two-factor.png) | ![Downloads](docs/assets/remoteai-downloads.png) |

| Usage widget | Desktop pet |
| :---: | :---: |
| <img src="docs/assets/codex-switch-floating-usage.png" alt="Usage widget" width="98"> <img src="docs/assets/codex-switch-floating-usage-expanded.png" alt="Usage widget" width="220"> | ![Desktop pet](docs/assets/remoteai-pet.png) |

</details>

## Features and data

- **Accounts and models.** Import `auth.json`, switch accounts, and check quotas and [token costs](docs/token-cost-presets.md). To use a third-party provider with an external Codex client, start the local proxy. Its default address is `127.0.0.1:15722`.
- **Remote access.** [Mobile chat](docs/mobile-chat.md) and [remote desktop](docs/remote-desktop.md) connect to the selected computer. You can also [host the web interface locally](docs/hosted-web.md). The web access key grants administrative access. Use a separate proxy API key for model requests.
- **Automation.** [Computer Use](docs/computer-use-plugin.md) can interact with desktop apps. [Webhooks](docs/webhooks.md) can receive reviews and control conversations. Share their keys only with trusted apps.

A `.cs` backup contains account and provider credentials. Cloud sync sends full credentials to the configured server.
Protect backups and connect only to servers you trust.

## Run from source

Install Node.js 22.3+, npm, Rust and the [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/).
Run these commands at the repository root.

```sh
git submodule update --init shared packages/i18n
npm ci
npm run dev:app
```

Use `npm run dev` for a browser preview with demo data and `npm run build:app` to build desktop installers.

[Agent Hub](docs/codex-gui.md) · [Linux installation](docs/linux.md) · [Architecture](docs/architecture.md) · [Development](docs/development.md) · [Contributing](CONTRIBUTING.md)

## License

Remote AI is licensed under the [Apache License 2.0](LICENSE). This independent project is unaffiliated with OpenAI and is not endorsed by it.
