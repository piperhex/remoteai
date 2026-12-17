"""Retry only nextest-reported test timeouts once, retaining both attempt reports."""

import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET


def read_results(path):
    root = ET.parse(path).getroot()
    cases = []
    for suite in root.findall("testsuite"):
        for case in suite.findall("testcase"):
            failures = case.findall("failure") + case.findall("error")
            cases.append({
                "binary": suite.attrib["name"], "name": case.attrib["name"],
                "failed": bool(failures), "skipped": case.find("skipped") is not None,
                "timeout": bool(failures) and all(item.get("type") == "test timeout" for item in failures),
            })
    # Setup-script failures appear as errors too; they must never be hidden by a test retry.
    reported = sum(int(suite.get(key, "0")) for suite in root.findall("testsuite") for key in ("failures", "errors"))
    unknown_failure = reported != sum(case["failed"] for case in cases)
    return cases, unknown_failure


def exact_filter(cases):
    def pattern(value):
        return "/^" + re.escape(value).replace("/", r"\/") + "$/"

    return " | ".join(
        f'(binary_id({pattern(case["binary"])}) & test({pattern(case["name"])}))' for case in cases
    )


def active_profile(args):
    for index, arg in enumerate(args):
        if arg in ("--profile", "-P"):
            return args[index + 1]
        if arg.startswith("--profile="):
            return arg.split("=", 1)[1]
    return os.environ.get("NEXTEST_PROFILE", "default")


def remove_options(args, removed, switches=()):
    retained = []
    index = 0
    while index < len(args):
        argument = args[index]
        if argument in removed:
            index += 2
            continue
        if argument not in switches and not any(argument.startswith(flag + "=") for flag in removed):
            retained.append(argument)
        index += 1
    return retained


def retry_arguments(args, cases):
    # Nextest unions repeated -E filters. Replace selection with exact recorded IDs;
    # keep build/ignored/profile options, but never repeat an entire stress run.
    retained = remove_options(args, ("-E", "--filter-expr", "--stress-count", "--stress-duration"))
    return [*retained, "-E", exact_filter(cases)]


def nextest_environment():
    env = os.environ.copy()
    # Rust keeps the spelling of TMPDIR. On macOS /var is an alias for /private/var,
    # so a fixture path can otherwise differ from its canonical project root.
    if sys.platform == "darwin":
        # Preserve the per-user macOS directory even if launchd did not set TMPDIR.
        temp = env.get("TMPDIR") or subprocess.check_output(
            ["/usr/bin/getconf", "DARWIN_USER_TEMP_DIR"], text=True
        ).rstrip("\n")
        env["TMPDIR"] = str(Path(temp).resolve(strict=True))
    return env


def run_attempt(args, directory):
    directory.mkdir(parents=True)
    report = directory / "junit.xml"
    config = directory / "evidence.toml"
    config.write_text(
        f'[profile.{json.dumps(active_profile(args))}.junit]\n'
        f'path = {json.dumps(str(report))}\nstore-failure-output = true\n', encoding="utf-8")
    selected = remove_options(args, ("--retries", "--no-tests"), ("--no-fail-fast", "--fail-fast"))
    command = ["cargo", "nextest", "run", *selected, "--retries", "0", "--no-fail-fast", "--no-tests", "fail",
               "--tool-config-file", f"timeout-retry:{config}"]
    with (directory / "console.log").open("w", encoding="utf-8") as log:
        with subprocess.Popen(command, env=nextest_environment(), stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                              text=True, encoding="utf-8", errors="replace") as child:
            for line in child.stdout:
                print(line, end="", flush=True)
                log.write(line)
                log.flush()
            code = child.wait()
    return code, report


def retry_timeouts(args, directory, initial):
    code, report = initial
    # 100 is nextest's test-failure exit code. Build/setup/interruption failures remain failures.
    if code != 100:
        return code
    cases, unknown_failure = read_results(report)
    timed_out = list({(case["binary"], case["name"]): case for case in cases if case["timeout"]}.values())
    if not timed_out:
        return code
    permanent_failure = unknown_failure or any(case["failed"] and not case["timeout"] for case in cases)
    print(f"Retrying {len(timed_out)} timed-out Rust test(s) once; first attempt is retained.", flush=True)
    retry_code, retry_report = run_attempt(retry_arguments(args, timed_out), directory / "retry")
    retried, retry_unknown = read_results(retry_report)
    passed = {(case["binary"], case["name"]) for case in retried if not case["failed"] and not case["skipped"]}
    recovered = retry_code == 0 and not retry_unknown and all(
        (case["binary"], case["name"]) in passed for case in timed_out)
    summary = {"timedOut": timed_out, "recovered": recovered, "permanentFailure": permanent_failure}
    (directory / "retry-summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    message = f'{"FLAKY: timeout retry passed" if recovered else "Timeout retry failed"} ({len(timed_out)} tests).'
    print(message, flush=True)
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as output:
            output.write(f"\n{message}\n")
    return 0 if recovered and not permanent_failure else 1


def main():
    # Windows redirected streams can default to cp1252. Nextest emits Unicode
    # even for ASCII test names; keep streamed output and saved reports in UTF-8.
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    args = sys.argv[1:]
    if not os.environ.get("CI"):
        return subprocess.call(["cargo", "nextest", "run", *args], env=nextest_environment())
    default = Path(__file__).resolve().parent.parent / ".codex-tmp/ci-tests/rust"
    root = Path(os.environ.get("TEST_DIAGNOSTICS_DIR", default)).resolve()
    root.mkdir(parents=True, exist_ok=True)
    directory = Path(tempfile.mkdtemp(prefix="run-", dir=root))
    print(f"Rust attempt records: {directory}", flush=True)
    return retry_timeouts(args, directory, run_attempt(args, directory / "first"))


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, ValueError, KeyError, ET.ParseError) as error:
        print(f"Timeout retry failed closed: {error}", file=sys.stderr)
        sys.exit(1)
