import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { buildInstallerHelper } from "./build-installer-helper.mjs";
import { packagedExecutable } from "./verify-tauri-assets.mjs";
import { verifyWindowsRuntime } from "./verify-windows-runtime.mjs";
import { prepareLinuxAppImage } from "./prepare-linux-appimage.mjs";
import { prepareXServer } from './prepare-x-server.mjs';

if (process.platform === "linux") {
  await prepareLinuxAppImage();
}

if (process.platform === "darwin") {
  // Tauri signs csw before the other binaries in Contents/MacOS. The Intel
  // linker can leave the migrator unsigned, which prevents signing the app.
  const migrator = join(dirname(packagedExecutable), "remoteai-home-migrator");
  if (!lstatSync(migrator).isFile()) throw new Error(`Invalid home migrator: ${migrator}`);
  execFileSync("/usr/bin/codesign", [
    "--force", "--sign", "-", "--identifier", "dev.codex.switch.home-migrator", migrator,
  ], { stdio: "inherit" });
  execFileSync("/usr/bin/codesign", ["--verify", "--strict", "--all-architectures", migrator],
    { stdio: "inherit" });
}

if (process.platform === "win32") {
  await prepareXServer();
  verifyWindowsRuntime(packagedExecutable);
  // MSI still needs its embedded shutdown guard. NSIS calls Windows APIs directly
  // and never embeds or executes this binary.
  const bytes = readFileSync(packagedExecutable);
  const peOffset = bytes.readUInt32LE(0x3c);
  const targets = new Map([
    [0x8664, "x86_64-pc-windows-msvc"],
    [0xaa64, "aarch64-pc-windows-msvc"],
    [0x014c, "i686-pc-windows-msvc"],
  ]);
  const target = targets.get(bytes.readUInt16LE(peOffset + 4));
  if (!target) throw new Error("Unsupported Windows application architecture.");
  buildInstallerHelper({ target });
}
