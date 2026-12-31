# Remote AI

[简体中文](README.md) · [English](README_EN.md) · Русский

[Скачать приложение](https://github.com/piperhex/remoteai/releases) · [Сайт](https://piperhex.github.io/remoteai/) · [Веб-версия](https://codex.onepiper.cloud/web/)

Remote AI — среда разработки с поддержкой Codex, Claude и Gemini. В Agent Hub можно работать с проектом,
просматривать вывод команд и изменения файлов, а затем продолжать работу с телефона или из браузера.

## Начало работы

1. Установите и запустите приложение на компьютере. Следуйте подсказкам на главной странице, чтобы установить Codex и выбрать аккаунт или настроить провайдера моделей.
2. Откройте **Agent Hub**, выберите папку проекта и опишите задачу. Следите за ходом работы, подтверждайте запросы на доступ и проверяйте изменения файлов.
3. Для удалённой работы оставьте Remote AI запущенным на компьютере с доступом к сети. На телефоне или в веб-версии войдите в тот же облачный аккаунт и выберите этот компьютер.

![Новый чат с Codex в Agent Hub](docs/assets/codex-switch-codex-gui.png)

<details>
<summary>Другие скриншоты</summary>

| Плагины | Браузер |
| :---: | :---: |
| ![Плагины](docs/assets/codex-switch-skills.png) | ![Браузер](docs/assets/remoteai-browser.png) |

| Аккаунты | Провайдеры |
| :---: | :---: |
| ![Аккаунты](docs/assets/codex-switch-dashboard.png) | ![Провайдеры](docs/assets/codex-switch-providers.png) |

| Темы Codex | Обзор |
| :---: | :---: |
| ![Темы Codex](docs/assets/codex-switch-dream-skin.png) | ![Обзор](docs/assets/remoteai-discovery.png) |

| Чаты | Расход токенов |
| :---: | :---: |
| ![Чаты](docs/assets/codex-switch-conversations.png) | ![Расход токенов](docs/assets/codex-switch-token-usage.png) |

| Двухфакторная аутентификация | Загрузки |
| :---: | :---: |
| ![Двухфакторная аутентификация](docs/assets/codex-switch-two-factor.png) | ![Загрузки](docs/assets/remoteai-downloads.png) |

| Индикатор расхода | Питомец |
| :---: | :---: |
| <img src="docs/assets/codex-switch-floating-usage.png" alt="Индикатор расхода" width="98"> <img src="docs/assets/codex-switch-floating-usage-expanded.png" alt="Индикатор расхода" width="220"> | ![Питомец](docs/assets/remoteai-pet.png) |

</details>

## Возможности и данные

- **Аккаунты и модели.** Импортируйте `auth.json`, переключайтесь между аккаунтами и проверяйте лимиты и [стоимость токенов](docs/token-cost-presets.md). Для работы со сторонним провайдером во внешнем клиенте Codex запустите локальный прокси. Адрес по умолчанию — `127.0.0.1:15722`.
- **Удалённый доступ.** [Мобильный чат](docs/mobile-chat.md) и [удалённый рабочий стол](docs/remote-desktop.md) подключаются к выбранному компьютеру. Можно также [запустить локальную веб-версию](docs/hosted-web.md). Ключ доступа к ней даёт права администратора. Для запросов к моделям используйте отдельный ключ API прокси.
- **Автоматизация.** [Computer Use](docs/computer-use-plugin.md) позволяет управлять приложениями. [Вебхуки](docs/webhooks.md) принимают результаты проверки кода и управляют чатами. Передавайте ключи только доверенным приложениям.

Резервная копия `.cs` содержит учётные данные аккаунтов и ключи провайдеров.
При облачной синхронизации они передаются на настроенный сервер. Храните копии в безопасном месте и используйте только доверенные серверы.

## Запуск из исходного кода

Установите Node.js версии 22.3 или выше, npm, Rust и [системные зависимости Tauri 2](https://v2.tauri.app/start/prerequisites/).
В корне репозитория выполните следующие команды.

```sh
git submodule update --init shared packages/i18n
npm ci
npm run dev:app
```

Команда `npm run dev` открывает в браузере демоверсию с тестовыми данными.
Команда `npm run build:app` создаёт установочные пакеты для компьютера.

[Agent Hub](docs/codex-gui.md) · [Установка в Linux](docs/linux.md) · [Архитектура](docs/architecture.md) · [Разработка](docs/development.md) · [Участие в проекте](CONTRIBUTING.md)

## Лицензия

Remote AI распространяется по [лицензии Apache 2.0](LICENSE). Проект разработан независимо и не связан с OpenAI.
