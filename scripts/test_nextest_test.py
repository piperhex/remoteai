"""Exercise the timeout-only retry wrapper with a small, dependency-free Rust crate."""

import json
import os
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
import unittest

SCRIPT = Path(__file__).resolve().with_name("test-nextest.py")
FIXTURE = SCRIPT.parent / "testing/fixtures/timeout-retry"
ROOT = Path.cwd() / ".codex-tmp/ci-tests/nextest-retry-verification"
WRAPPER = runpy.run_path(str(SCRIPT))


class NextestRetryTests(unittest.TestCase):
    def run_fixture(self, expression, ci=True):
        ROOT.mkdir(parents=True, exist_ok=True)
        directory = Path(tempfile.mkdtemp(prefix="run-", dir=ROOT))
        state = directory / "state"
        state.mkdir()
        env = {**os.environ, "CI": "true" if ci else "", "GITHUB_STEP_SUMMARY": "", "RETRY_FIXTURE_STATE": str(state),
               # Reproduce Windows hosted runners' redirected ANSI streams on every OS.
               "PYTHONIOENCODING": "cp1252", "PYTHONUTF8": "0",
               "TEST_DIAGNOSTICS_DIR": str(directory / "reports"),
               "CARGO_TARGET_DIR": str(ROOT.parent.parent / "nextest-retry-fixture-target")}
        result = subprocess.run(
            [sys.executable, str(SCRIPT), "--manifest-path", str(FIXTURE / "Cargo.toml"),
             "--config-file", str(FIXTURE / "nextest.toml"), "--test-threads", "1", "--no-fail-fast",
             "--no-tests", "fail", "-E", expression],
            env=env, capture_output=True, encoding="utf-8", errors="replace", timeout=90)
        (directory / "verification.log").write_text(result.stdout + result.stderr, encoding="utf-8")
        counts = {path.name: len(path.read_text().splitlines()) for path in state.iterdir()}
        return result, directory, counts

    def test_timeout_recovers_without_repeating_success_and_preserves_output(self):
        result, directory, counts = self.run_fixture("test(timeout_once) | test(passes)")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("\u2500", result.stdout, "Unicode nextest output must survive redirected ANSI streams")
        self.assertEqual(counts, {"timeout_once": 2, "passes": 1})
        report = next((directory / "reports").iterdir())
        first = (report / "first/junit.xml").read_text(encoding="utf-8")
        self.assertIn('type="test timeout"', first)
        self.assertIn("first timeout diagnostic", first)
        self.assertTrue(json.loads((report / "retry-summary.json").read_text())["recovered"])

    def test_persistent_timeout_stops_after_one_retry_and_assertions_stay_single(self):
        result, _, counts = self.run_fixture("test(persistent_timeout) | test(assertion_failure) | test(passes)")
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(counts, {"persistent_timeout": 2, "assertion_failure": 1, "passes": 1})

    def test_recovered_timeout_cannot_hide_an_assertion(self):
        result, _, counts = self.run_fixture("test(timeout_once) | test(assertion_failure)")
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(counts, {"timeout_once": 2, "assertion_failure": 1})

    def test_local_run_does_not_retry(self):
        result, _, counts = self.run_fixture("test(timeout_once)", ci=False)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(counts, {"timeout_once": 1})

    def test_retry_replaces_union_filters_and_stress_count_with_exact_selection(self):
        args = ["--locked", "-E", "all()", "--filter-expr=all()", "--stress-count", "20"]
        cases = [{"binary": "crate::tests", "name": "tests::timeout_once"}]
        selected = WRAPPER["retry_arguments"](args, cases)
        self.assertEqual(selected, ["--locked", "-E",
                         "(binary_id(/^crate::tests$/) & test(/^tests::timeout_once$/))"])

    def test_missing_report_fails_closed(self):
        with self.assertRaises(FileNotFoundError):
            WRAPPER["read_results"](ROOT / "does-not-exist.xml")


if __name__ == "__main__":
    unittest.main()
