# v2.4.5 release validation — 2026-11-29

This record compares the first release after the CI/test cleanup with published
desktop v2.4.3 (`edaba201cbe84d233bd3068aa1c1c7f8587a280b`).
Desktop **v2.4.5** and Native **v2.4.2** are published stable releases. All required
release jobs passed, and downloaded assets were verified. Desktop publication was
at **2026-11-29 12:16:54 UTC (20:16:54 Asia/Shanghai)**, on the first workflow attempt.
Only completed runs and downloaded reports count as observed results.

## Release inventory

| Unit | Baseline and decision | Source / verification |
| --- | --- | --- |
| Desktop | v2.4.3 → [v2.4.5 published](https://github.com/piperhex/remoteai/releases/tag/v2.4.5) | `51c2bccb923e08c586865156c7882493fae8aa38`; v2.4.4 remains a superseded draft. |
| Native | [v2.4.2 published](https://github.com/piperhex/remoteai-native/releases/tag/v2.4.2) | `8cc25bf6ca3c074f6df6a4a052064782cca169b9`; refreshed Shared snapshot through `export:native`. |
| i18n | Reuse [i18n-v0.1.51](https://github.com/piperhex/remoteai-i18n/releases/tag/i18n-v0.1.51) | HEAD equals published tag `7779c2384e618d0f48c726944c68e92b3fe89875`; downloaded archive SHA256 matches SHA256SUMS. |
| Coze | Reuse [coze-v0.2.6](https://github.com/piperhex/remoteai-coze/releases/tag/coze-v0.2.6) | Post-tag changes only move test configuration; runtime/build inputs unchanged. Parent pin verification passed. |
| CUA | Reuse [cua-v0.37.0-remoteai.4](https://github.com/piperhex/remoteai/releases/tag/cua-v0.37.0-remoteai.4) | Package, workflow and runtime verification script unchanged from tag; manifest, upstream provenance and source inventory checked. |
| Shared | Source only | Pushed/pinned `8319b5428e7945d4738338f7207ef72877be9213`. |
| Dream Skin | Reuse [unchanged resource pack](https://github.com/piperhex/remoteai/releases/tag/dream-skin-096e346f8924e390214d081b16774840) | Inputs unchanged; archive MD5 `096e346f8924e390214d081b16774840` and SHA256 verified; both release reuse jobs passed. |
| Website | Existing Pages publication | [Run 46254613343](https://github.com/piperhex/remoteai/actions/runs/46254613343) passed at the desktop release SHA. |

Admin, Admin UI and Web publication/deployment are excluded. Web sources are
initialized only where existing desktop parity tests require them.

## Changes being evaluated

- `e133e3156`: move full release Rust validation out of the packaging matrix and
  run it once on each of three native hosts; retain all five package targets,
  installation checks, slow request cases and macOS stress coverage.
- Add explicit full frontend behavior validation and exact-SHA branch reuse.
  Remove tag-triggered repeats of Web/Shared/Admin integration, and give the
  deployment workflow sole ownership of `web-deployment.test.mjs`.
- Change pre-commit to `check:quick` while preserving the full manual/CI checks.
  Consolidate six Playwright entry points (73 configurations to 67) and audit
  their ownership; keep deliberate platform/server differences. Share seven
  polling/race scenarios while still running them against both hook implementations.
- `998e2361a`: retry only runner-classified per-test timeouts once in CI and keep
  first-attempt evidence; ordinary assertion results remain failures. Local runs
  default to zero retries. `51c2bccb9` fixes Windows console encoding for this wrapper.

The Playwright ownership audit is distinct from executing every desktop browser
suite. This release record lists only the suites actually observed; it does not
claim a fresh run of all desktop Playwright configurations.

## What the baseline actually spent

[v2.4.3 run 45993504704](https://github.com/piperhex/remoteai/actions/runs/45993504704)
recorded these nextest full-suite durations, excluding compilation and packaging:

| Packaging job | Native host | Passing tests | Test seconds |
| --- | --- | ---: | ---: |
| Windows x64 | Windows x64 | 3,000 | 906.814 |
| Windows ARM64 | Windows x64 | 3,000 | 944.772 |
| macOS ARM64 | Apple Silicon | 2,869 | 564.706 |
| macOS x64 | Apple Silicon | 2,869 | 566.597 |
| Linux x64 | Linux x64 | 2,700 | 423.704 |

Removing the ARM64 Windows and x64 macOS duplicate executions would remove
1,511.369 seconds (25.189 runner minutes) at those baseline timings. This is a
baseline estimate, not a measured reduction in the new release's wall-clock time.
The old macOS jobs also repeated the 20-iteration command-capture stress run.

The complete baseline release occupied 19,115 summed job-seconds (318.583 runner
minutes), and trigger-to-publication was 77m 10s (11:48:46 to 13:05:56 UTC on
2026-11-27). This excludes separate branch and companion workflows. The new
workflow adds full frontend behavior coverage; total timings therefore measure
different coverage and cache states as well as deduplication.

## Issues caught before tagging desktop

- [Desktop run 46244246288](https://github.com/piperhex/remoteai/actions/runs/46244246288)
  failed during test type checking: eight existing cross-application test files
  imported Web sources but the new frontend job initialized only Shared/i18n.
  `ed32bcc54` initializes the pinned Web sources for that job and adds an orchestration guard.
  This was a configuration failure, so timeout retry correctly did not apply.
- [Fixed desktop run 46247350165](https://github.com/piperhex/remoteai/actions/runs/46247350165)
  at `ed32bcc54` passed: 777 Vitest files / 4,966 cases in 549.80 seconds,
  plus 12/12 separate Node cases. There were no first-failure/recovery journal
  entries from application cases. Orchestration checks passed 28 cases with one
  optional full-browser policy fixture skipped; that fixture passed locally earlier.
- [Release-source branch validation 46251525644](https://github.com/piperhex/remoteai/actions/runs/46251525644)
  at `77195f2b930a7f84695b565e44f464f2cdd2566a` passed all 777 files / 4,966
  cases in 325.27 seconds, again with no application timeout retries. The six
  companion workflows (i18n, Shared, Web/Desktop, deployment configuration, website
  and Windows installer regression) also passed. The difference from 549.80 seconds
  is not attributed to the version-only commit; runner/cache variability matters.
- Local release orchestration/metadata checks: 34/34 passed; desktop test type checking passed.
- Native: 278 test files / 1,542 cases passed; generated-assets check, TypeScript,
  i18n ownership/platform checks, 1,206 dependency hashes, version validator and
  Android/iOS JavaScript exports passed. Android version code is 20400299.
- Native's independent repository still starts both branch CI and tag release
  builds for the same SHA. After the release's own checks passed, the redundant
  [branch run 46247261923](https://github.com/piperhex/remoteai-native/actions/runs/46247261923)
  was cancelled; the full [release run 46247265541](https://github.com/piperhex/remoteai-native/actions/runs/46247265541)
  completed successfully. This is an operational cancellation, not a permanent workflow fix.
- Native Android workflow artifact downloaded and checked locally with the repository
  APK verifier: all four ABIs contain 25 native libraries. `RemoteAI-android-v2.4.2.apk`
  is 262,684,587 bytes, SHA256
  `58e53177ce75e319f581edb4780813f8c4a4823b5e5df4d1aaa87601b43681d5`.
  This hash matches the published source and desktop mirror asset digests.
  Android `aapt` confirms package `com.codexswitch.mobile`, version 2.4.2 and
  version code 20400299 (previous: 20400199). `apksigner verify` passes and the
  certificate matches v2.4.1: SHA256
  `fac61745dc0903786fb9ede62a962b399f7348f0bb6f899b8332667591033b9c`.
  This retains the repository's existing Android Debug certificate; this task
  does not change the signing identity or claim a new production certificate.
- Native iOS archive downloaded: Info.plist identifies `com.codexswitch.mobile`,
  version 2.4.2 and iPhoneOS. SHA256 is
  `e61bb59ce9a7815e93130d5f18226882ad10896dba597edfcb724b4f5ee9bea5`.
  It remains an unsigned application archive.
- Native release ID `462272395` was published at 2026-11-29 10:43:58 UTC after
  all release jobs passed. Both downloaded artifacts match the published asset
  sizes, GitHub SHA256 digests and source `SHA256SUMS`.
  Release trigger to publication took 79m 19s. The iOS job took 4,558 seconds,
  including 2,592 seconds preparing Pods/native libraries and 1,435 seconds for
  Xcode. The preceding release spent 1,418 and 1,679 seconds in those two steps.
  Native timings are separate from desktop test deduplication.

## Retry evidence

- [Computer Use run 46244246310](https://github.com/piperhex/remoteai/actions/runs/46244246310),
  macOS ARM64 and Intel each passed 106 focused cases plus the pinned archive
  verification on their first attempts. Downloaded artifacts contain first-run console logs and JUnit.
- Website run 46244246355: 11/11 browser cases passed in 30.987 seconds;
  first-run browser results and events retained. No timeout retry occurred.
- Controlled verification before release: actual Vitest/Playwright timeout fixtures
  confirmed one retry, preserved first errors and non-retry of assertions; the browser
  fixture retained its initial trace/screenshot. Six actual nextest fixture checks passed.
- These controlled failures are policy tests, not recovered application defects.
  Artifact retention is 14 days. Whole-job timeouts, compiler errors, plain cargo test,
  doctests and ordinary assertion failures do not qualify for per-test retries.

## Superseded v2.4.4 attempt

[Release run 46253820008](https://github.com/piperhex/remoteai/actions/runs/46253820008)
uses tag v2.4.4 at `77195f2b930a7f84695b565e44f464f2cdd2566a`.
Draft release ID is `462273107`. It remains unpublished and is marked superseded.

- The source job explicitly logs reuse of [branch run 46251525644](https://github.com/piperhex/remoteai/actions/runs/46251525644)
  for that exact SHA. The release frontend job is skipped, as intended.
  The reused frontend job took 459 seconds (7.65 runner minutes); its already
  completed work was not repeated during the release.
- Exactly three full Rust validation jobs start: Windows x64, macOS ARM64 and
  Linux x64. All five packaging targets remain gated on successful validation.
  The Windows timeout policy self-check fails before the real Rust suite starts:
  Python uses cp1252 for redirected output and cannot print nextest's Unicode
  separator. This is an infrastructure-wrapper bug, not an application test timeout.
- The `native-test-attempts-windows-x64` artifact preserves each self-check's first
  console output and `verification.log`, including the encoding exception. Thus
  evidence remains available even when the validation wrapper itself fails.
- The fix explicitly configures stdout/stderr as UTF-8. All six local nextest
  regression checks then pass while forcing `PYTHONIOENCODING=cp1252` and
  `PYTHONUTF8=0`; release/orchestration checks pass 11/11. No retry limit or failure
  classification is relaxed.
- Reviewing the completed macOS job also exposed a policy-fixture timing failure:
  its assertion case took 664ms with a global 300ms timeout. Nextest correctly
  reported `test timeout`, so the wrapper retried it and the fixture's attempt-count
  assertion failed. Downloaded first/retry JUnit and console output preserve this.
  Test-only follow-up `f83231bbe` gives ordinary fixtures five seconds and limits 300ms to
  the two intentional timeout fixtures. A deliberate 600ms assertion delay guards
  against recurrence. All six fixture checks, formatting and Clippy passed locally.
  This follow-up is after the immutable v2.4.5 tag; it does not change application
  artifacts, application timeouts or retry classification. The original v2.4.5
  policy checks passed on Windows, macOS and Linux without rerunning jobs.
- This abandoned release workflow occupied 1,250 summed job-seconds (20m 50s)
  before cancellation, with 8m 26s from trigger to final run update. These are
  additional costs, not savings; they exclude companion workflows and the separate
  Native release. No claim of a net wall-clock improvement includes this failed attempt.
- The remaining task-owned v2.4.4 release, Computer Use and connectivity runs were
  cancelled after diagnosing the deterministic failure. Tag/source and draft
  assets are preserved. No desktop v2.4.4 assets were published.
- Dream Skin resource publication/reuse job passes.
- Native mirroring passes. Downloaded `native-release.json` pins release ID
  462272395 / v2.4.2; original filenames, sizes and SHA256 values match the
  published Native source assets and `native-SHA256SUMS`.

## v2.4.5 release

[Release run 46254619980](https://github.com/piperhex/remoteai/actions/runs/46254619980)
uses `51c2bccb923e08c586865156c7882493fae8aa38`. Published release ID is `462278627`.
The exact-SHA branch validation is
[run 46254613355](https://github.com/piperhex/remoteai/actions/runs/46254613355).

- Frontend: 777 files / 4,966 tests pass in 336.74 seconds, plus 12/12 Node tests.
  The complete frontend job takes 475 seconds. Its downloaded artifact has only
  deliberate policy-fixture failures; no application first-failure/recovery journal
  exists, and the application log has no recovery markers. Orchestration checks:
  28 pass, one optional full-browser fixture skipped (verified locally earlier).
- The release logs exact-SHA reuse and skips its frontend job. However, its source
  job spends 498 seconds waiting/checking, and Rust jobs depend on that job.
  Reuse avoids another frontend execution but does not establish a net runner-minute
  saving here: waiting itself occupies a runner and delays Rust start. v2.4.4 reused
  an already-completed result with a 12-second source job. Future improvements can
  decouple native validation from the frontend wait or avoid active runner polling.
  All five package jobs also wait for the complete native matrix, so faster hosts
  cannot start packaging as soon as their own validation finishes. The release's
  critical path differs from the baseline; removing test executions does not
  automatically reduce elapsed publication time by their summed durations.
- Shared, i18n, Web/Desktop, deployment configuration, Windows installer regression
  and website workflows pass at the release SHA. Native connectivity run
  [46254619919](https://github.com/piperhex/remoteai/actions/runs/46254619919) passes
  on Windows, macOS and Linux.
- Linux native validation passes 2,701 nextest cases (19 excluded/ignored) in
  365.162 seconds, with zero failures and no retry directory. Test compilation
  takes 6m 27s; the full check step, including doctest compilation, is 14m 15s.
  Downloaded [first-attempt reports](https://github.com/piperhex/remoteai/actions/runs/46254619980/artifacts/15308460952)
  agree with the completed job log.
- Windows native validation passes 3,002 cases (47 excluded/ignored) in 683.089
  seconds with no failures or retries. The check step takes 22m 05s including
  compilation, doctests and installer-helper/fixture checks; those checks pass too.
  The real hosted Windows policy self-check passes all six forced-ANSI cases.
  [Windows reports](https://github.com/piperhex/remoteai/actions/runs/46254619980/artifacts/15308706235)
  preserve the deliberate self-test failures separately from the application run.
- macOS native validation passes 2,870 cases (20 excluded/ignored) in 499.100
  seconds, with no failures or retries. The check step takes 24m 40s, including
  11m 02s test compilation and 4m 40s doctest compilation. Its separately retained
  stress run passes all 20 iterations in 82.378s after 2m 38s recompilation.
  [macOS reports](https://github.com/piperhex/remoteai/actions/runs/46254619980/artifacts/15309066669)
  preserve both first attempts; no retry directory exists for either application run.
- All three native jobs pass before the five packaging jobs start. Full-suite
  nextest execution changes from five runs / 14,438 passes to three runs / 8,573
  passes; summing one run per host increases from 8,569 to 8,573 cases. The measured
  full-suite time sum is 1,547.351s (25.789 minutes), versus 3,406.593s (56.777 minutes)
  in v2.4.3. Of the 30.987-minute observed difference, only the baseline duplicate
  executions (25.189 minutes) directly quantify removed work. The rest also reflects
  runner variability and changed test inputs; it is not attributed solely to this change.
- [Computer Use run 46254619950](https://github.com/piperhex/remoteai/actions/runs/46254619950)
  passes on ARM64 and Intel macOS: each runs 106 focused cases and one pinned CUA
  archive case. Downloaded JUnit reports have zero failures and no retry summaries.
  Focused-suite test time is 7.042s / 14.402s; archive verification 6.935s / 7.717s.
- Post-tag fixture-only follow-up `f83231bbe` passes its normal pre-commit gate,
  all six local nextest policy cases, fixture formatting and Clippy. Its
  [branch desktop validation](https://github.com/piperhex/remoteai/actions/runs/46256095523),
  i18n and website workflows pass. It is recorded separately from the release SHA.

The duplicate Computer Use branch run 46254613295 was cancelled in favor of the
same-SHA tag run 46254619950. Native and Computer Use branch/tag scheduling still
have duplicate entry points; these cancellations are not permanent workflow fixes.

## Final publication and artifact verification

- All 13 executed release jobs passed; the redundant frontend job was correctly
  skipped. No job was rerun. The remote annotated tag resolves to
  `51c2bccb923e08c586865156c7882493fae8aa38`, matching the workflow source.
- Release `462278627` is published, non-draft, non-prerelease and the desktop
  repository's latest release. It contains 23 assets: 18 desktop packages/signatures,
  `latest.json`, and four Native mirror files.
- Downloaded all 19 desktop-related files and matched their sizes and SHA256 to
  GitHub's asset digests. Verified all eight updater signatures cryptographically
  against the public key shipped in the tagged Tauri configuration.
- Recreated the updater manifest with the repository generator and compared its
  version, publication date and all 13 platform entries. Each signature and URL
  matches the intended asset. Re-rendered download links match the release body,
  and release notes compare against published v2.4.3, not the superseded draft.
- Both macOS app archives contain version 2.4.5, identifier `dev.codex.switch`,
  and main executable Mach-O CPU types matching ARM64/x64. The Debian control
  archive identifies `remote-ai` version 2.4.5 / amd64. Windows MSI databases
  report ProductVersion 2.4.5 and templates `x64;0` / `Arm64;0`.
- Windows x64's packaged unattended-service verifier passes, including its seven
  verifier regression cases. Windows ARM64 is cross-compiled and its binaries are
  checked for external VC runtime imports; the x64-host service runtime verifier
  is skipped for ARM64. No native Windows ARM64 device execution is claimed.
- Linux AppImage execute permissions and startup pass in CI; its visible window
  remains stable for five seconds. All five targets pass embedded frontend asset
  verification. macOS package generation and helper checks pass.
- Native mirror manifest pins published Native v2.4.2 / release `462272395`.
  Original APK/iOS filenames, sizes and SHA256 values match the verified source
  release and `native-SHA256SUMS`. The iOS archive remains unsigned.
- Final Coze pin validation and Dream Skin resource reuse pass. No independent
  i18n, Coze, CUA or Dream Skin rebuild was needed; their verified inputs were unchanged.

[Machine-readable asset hashes and verification results](release-validation-v2.4.5.json)
retain the downloaded byte sizes, digests, package metadata, source SHA and run IDs.

## Timing outcome

| Measurement | Published v2.4.3 | Published v2.4.5 |
| --- | ---: | ---: |
| Full Rust executions | 5 | 3 |
| Full Rust test time, summed | 56.777 min | 25.789 min |
| Successful release workflow job time, summed | 318.583 min | 247.417 min |
| Trigger to publication | 77m 10s | 82m 04s |

The successful workflow's summed job duration is 71m 10s lower, but publication
is **4m 54s slower**. These are observations from one run, not a controlled benchmark
or billing calculation. Reuse waits 8m 18s on a runner, native validation precedes
all packaging, and compilation remains a major cost. The five packaging jobs retain
their existing cache keys. Removing duplicate tests demonstrably removes work;
it did not shorten this release's elapsed publication time.

| v2.4.5 packaging job | Whole job | Main release compilation |
| --- | ---: | ---: |
| Windows x64 | 37m 51s | 24m 52s |
| Windows ARM64 | 39m 20s | 28m 16s |
| macOS ARM64 | 33m 40s | 26m 22s |
| macOS x64 | 30m 42s | 25m 23s |
| Linux x64 | 18m 02s | 12m 36s |

Summed job time is unweighted and excludes queueing, separate branch/companion
workflows and the independent Native release. The reused exact-SHA branch validation
adds 483 job-seconds outside the release workflow. The abandoned v2.4.4 release
adds another 1,250 job-seconds; both costs are excluded from the successful-run table.
Other preflight/follow-up runs are linked above and are not claimed as cost savings.

## Scope and workspace review

No physical Android/iOS installation or fresh desktop interactive smoke test was
performed locally. CI package/startup checks are described above; they do not imply
manual verification of every screen or all desktop Playwright suites. Test evidence
artifacts retain first failures and retry results for 14 days (this release's native
reports expire on 2026-12-13). No application timeout retry occurred in the full
frontend/native suites or Computer Use runs observed for this release.

The active-conversation query found only this project conversation. The current
checkout and its initialized submodules were clean before adding this report.
An additional read-only review found 45 registered historical worktrees: 16 clean,
24 with old changes, and five missing directories. Their staging and files were
preserved. The local full inventory is `.codex-tmp/release-worktree-review.json`.

| Conversation/task | Files | Completed work | Remaining work or uncertainties | Verification | Reason not committed and next steps |
| --- | --- | --- | --- | --- | --- |
| Historical verification/export worktrees; original conversation mapping unknown | 24 dirty worktrees and five missing directories; full paths and status entries in the local inventory | Read-only status inventory | Old source copies, generated files, staged edits and deletion states cannot be reliably matched to original task completion | No reliable per-conversation verification evidence recovered | Preserve original state; associate each worktree with its original conversation before cleanup or committing. None is included in this release/report commit. |
