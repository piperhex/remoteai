"""Check both artifacts without running their contents or accessing a signing key."""

import json
import mmap
import os
from pathlib import Path, PurePosixPath
import plistlib
import re
import shutil
import subprocess
import tarfile

BUNDLE = "Remote AI.app"
HELPER = "Helpers/Remote AI Capture.app"
RUNTIME = "Resources/resources/remote-desktop/runtime"
ARCHITECTURES = {"aarch64": ("macos-aarch64.tar", "arm64"), "x64": ("macos-x86_64.tar", "x86_64")}


def unpack(archive, destination):
    # Only plain directories and regular files belong here. Never restore owners, links or special bits.
    destination.mkdir(mode=0o700)
    with tarfile.open(archive, mode="r:") as source:
        for member in source:
            relative = PurePosixPath(member.name)
            if relative.parts[:1] != (BUNDLE,) or ".." in relative.parts:
                raise ValueError("Unexpected path in macOS build archive")
            path = destination / relative
            if member.isdir():
                path.mkdir(parents=True, exist_ok=True)
                continue
            if not member.isfile():
                raise ValueError("Unsupported entry in macOS build archive")
            path.parent.mkdir(parents=True, exist_ok=True)
            with source.extractfile(member) as data, path.open("xb") as output:
                shutil.copyfileobj(data, output)
            path.chmod(0o755 if member.mode & 0o111 else 0o644)
    return destination / BUNDLE / "Contents"


def check_bundle(contents, identifier, executable):
    info = plistlib.loads((contents / "Info.plist").read_bytes())
    if info["CFBundleIdentifier"] != identifier or info["CFBundleExecutable"] != executable:
        raise ValueError("Unexpected macOS application identity")
    subprocess.run(["/usr/bin/codesign", "--verify", "--strict", "--all-architectures", contents.parent], check=True)
    return info["CFBundleShortVersionString"]


def check_slices(path, expected):
    actual = subprocess.check_output(["/usr/bin/lipo", "-archs", path], text=True).split()
    if set(actual) != expected or not os.access(path, os.X_OK):
        raise ValueError(f"Wrong architecture or missing execute permission on {path.name}")


def validate(contents, arch, version, pin):
    if check_bundle(contents, "dev.codex.switch", "csw") != version:
        raise ValueError("Application version does not match the release tag")
    host = contents / "MacOS/csw"
    check_slices(host, {arch})
    check_slices(contents / "MacOS/remoteai-home-migrator", {arch})
    with host.open("rb") as binary, mmap.mmap(binary.fileno(), 0, access=mmap.ACCESS_READ) as data:
        if data.find(pin.encode("ascii")) < 0:
            raise ValueError("The application lacks the expected recorder certificate pin")
    helper = contents / HELPER / "Contents"
    check_bundle(helper, "dev.codex.switch.desktop-video", "desktop-video-macos")
    for executable in (helper / "MacOS/desktop-video-macos", contents / RUNTIME / "desktop-video-macos",
                       contents / RUNTIME / "desktop-privacy"):
        check_slices(executable, {"arm64", "x86_64"})
    revision = (helper / "Resources/source.sha256").read_text(encoding="ascii")
    if not re.fullmatch("[a-f0-9]{64}", revision):
        raise ValueError("Invalid recorder source revision")
    return revision


def stage():
    directory = Path(os.environ["RUNNER_TEMP"])
    version = os.environ["GITHUB_REF_NAME"]
    if not re.fullmatch(r"v[0-9]+\.[0-9]+\.[0-9]+(?:[+-][0-9A-Za-z.-]+)?", version):
        raise ValueError("Expected a release tag")
    pins = json.loads(Path(__file__).with_name("certificate.json").read_text(encoding="utf-8"))
    if not re.fullmatch("[a-f0-9]{40}", pins["sha1"]) or not re.fullmatch("[a-f0-9]{64}", pins["sha256"]):
        raise ValueError("Invalid release certificate fingerprints")
    revisions = set()
    for name, (archive, arch) in ARCHITECTURES.items():
        contents = unpack(directory / "incoming" / archive, directory / name)
        revisions.add(validate(contents, arch, version[1:], pins["sha1"]))
    if len(revisions) != 1:
        raise ValueError("The two builds contain different recorder revisions")
    (directory / "packages").mkdir()
    with open(os.environ["GITHUB_ENV"], "a", encoding="utf-8") as environment:
        environment.write(f"MACOS_SIGNING_SHA256={pins['sha256']}\n")
        environment.write(f"REMOTEAI_MACOS_CERT_SHA1={pins['sha1']}\n")


if __name__ == "__main__":
    stage()
