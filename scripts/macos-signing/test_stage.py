"""Regression tests for artifacts entering the isolated release job."""

import io
import os
from pathlib import Path
import tarfile
import tempfile
import unittest
from unittest.mock import patch

import stage


class SigningInputs(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.archive = self.root / "fixture.tar"
        self.output = self.root / "stage"

    def archive_entry(self, path, kind=tarfile.REGTYPE):
        with tarfile.open(self.archive, "w") as archive:
            entry = tarfile.TarInfo(path)
            entry.mode = 0o4755
            entry.type = kind
            if kind == tarfile.REGTYPE:
                entry.size = 4
            else:
                entry.linkname = "../outside"
            archive.addfile(entry, io.BytesIO(b"test"))

    def test_only_one_bundle_and_no_links_or_special_files(self):
        self.archive_entry("Remote AI.app/Contents/MacOS/csw")
        contents = stage.unpack(self.archive, self.output)
        binary = contents / "MacOS/csw"
        self.assertEqual(binary.read_bytes(), b"test")
        if os.name == "posix":
            self.assertEqual(binary.stat().st_mode & 0o7777, 0o755)
        for index, path in enumerate(["/Remote AI.app/file", "other.app/file", "Remote AI.app/../outside"]):
            self.archive_entry(path)
            with self.assertRaises(ValueError):
                stage.unpack(self.archive, self.root / f"path{index}")
        for index, kind in enumerate([tarfile.SYMTYPE, tarfile.LNKTYPE, tarfile.FIFOTYPE]):
            self.archive_entry("Remote AI.app/Contents/file", kind)
            with self.assertRaises(ValueError):
                stage.unpack(self.archive, self.root / f"entry{index}")
        self.assertFalse((self.root / "outside").exists())

    def test_non_release_refs_and_different_recorders_stop_before_signing(self):
        output = self.root / "exports"
        with patch.dict(os.environ, RUNNER_TEMP=str(self.root), GITHUB_ENV=str(output), GITHUB_REF_NAME="master"):
            with self.assertRaisesRegex(ValueError, "release tag"):
                stage.stage()
            os.environ["GITHUB_REF_NAME"] = "v1.2.3-beta.0"
            with patch.object(stage, "unpack"), patch.object(stage, "validate", side_effect=["a" * 64, "b" * 64]):
                with self.assertRaisesRegex(ValueError, "different recorder"):
                    stage.stage()
        self.assertFalse(output.exists())

    def test_wrong_version_or_missing_compiled_pin_is_rejected(self):
        (self.root / "MacOS").mkdir()
        (self.root / "MacOS/csw").write_bytes(b"missing pin")
        with patch.object(stage, "check_bundle", return_value="1.2.3"), patch.object(stage, "check_slices"):
            with self.assertRaisesRegex(ValueError, "version"):
                stage.validate(self.root, "arm64", "1.2.4", "a" * 40)
            with self.assertRaisesRegex(ValueError, "certificate pin"):
                stage.validate(self.root, "arm64", "1.2.3", "a" * 40)

    def test_host_architecture_must_match_the_artifact(self):
        with patch.object(stage.subprocess, "check_output", return_value="x86_64\n"):
            with self.assertRaisesRegex(ValueError, "architecture"):
                stage.check_slices(Path("csw"), {"arm64"})


if __name__ == "__main__":
    unittest.main()
