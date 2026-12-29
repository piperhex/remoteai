# Native SSH integration runner

This isolated Tauri window embeds the production `TerminalPanel`, local and remote
session controllers, SSH adapters, session reader, SFTP browser and native drag adapter. Rust imports the production
SSH IPC, native drop grant recorder and bounded source reader directly. Connections,
file transfers, X11 channels and OS drag events are real. Only account profile
persistence is replaced by a memory store; this runner never starts the account,
desktop service, updater or plugin bridges of the regular application.

The independent identifier is `dev.remoteai.native-ssh-test`. It does not replace
or launch the installed Remote AI application. The unregistered clipboard export
shim only satisfies an unused dependency of the grant recorder; it cannot grant
file access and is not part of the SSH drop path.

## Build

From the repository root in PowerShell:

```powershell
npx tsc --noEmit -p apps/desktop/e2e/native-ssh/tsconfig.json
npx vite build --config apps/desktop/e2e/native-ssh/vite.config.ts
$env:CARGO_TARGET_DIR = "$PWD/apps/desktop/src-tauri/target"
cargo build --locked --manifest-path apps/desktop/e2e/native-ssh/src-tauri/Cargo.toml
```

Using the existing Cargo target shares compiled dependencies without replacing
`csw.exe`. The new executable is `remoteai-native-ssh.exe` in that target's `debug`
directory. Frontend assets are embedded from `.codex-tmp/ssh-native-live/frontend`.

## Run against a disposable SSH server

Write an ignored JSON file, for example `.codex-tmp/ssh-native-live/runner-config.json`:

```json
{
  "name": "WSL native integration",
  "host": "127.0.0.1",
  "port": 22024,
  "username": "your-test-user",
  "privateKey": "temporary private key text",
  "x11": { "display": "127.0.0.1:0" },
  "projectCwd": "/tmp/remoteai-live-ssh/files"
}
```

Use `password` instead of `privateKey` for a password fixture. Optional `passphrase`
is supported. Omit `x11` to test without forwarding. Launch the native executable
with `--config=<absolute JSON path>`. The file is read once and credentials remain
in memory; no cloud account or saved application credentials are used.

Use the production terminal connection menu to select the preset, verify its SSH
fingerprint and connect. In both `local` and `remote` modes:

1. Drag real files from Explorer into the terminal and file browser. Include an
   empty file, a Unicode filename and a file larger than one upload chunk.
2. Verify file bytes on the SSH host and exercise overwrite/rename/cancel.
3. Change the shell directory and browse directories while a partially typed
   command is present. Confirm queued navigation does not alter that command.
4. Start an X11 application from the SSH shell, inspect its actual window, and
   close the SSH terminal to verify the forwarded application disconnects.

The `remote` mode exercises the native host dispatcher through a local adapter. Quit the runner,
stop the disposable SSH server and remove its temporary credentials afterward.
