# Test validation and ownership

## Commit, pull request and release checks

`npm run check:quick` is the pre-commit gate. It checks staged whitespace, shared
boundaries, generated platform translations and translation ownership, desktop
test types, and Rust formatting. It does not compile the application or run Rust
tests. `npm run check` retains build and native validation; `npm run check:rust`
runs the full native checks. `npm run check:behavior` explicitly runs desktop
Vitest behavior tests and the two separate Node suites. Desktop `check` continues
to mean a production build and its build/service checks, not the full Vitest suite.

`desktop-validation.yml` owns desktop behavior tests and release Rust validation.
Source-only pull requests run Vitest's related tests against the PR merge base.
Deleted sources, shared/i18n revisions, dependencies and configuration changes
fall back to the full suite. The two Node test suites run separately from Vitest.
Master and release validation run the complete desktop behavior suite, including
the plugin polling contracts. A production build alone is not a behavior gate.

Release native validation runs once per host: Windows x64, Apple Silicon macOS,
and Linux x64. Ordinary branch/PR pushes retain their existing focused native
workflows; they do not start three new full Rust runs. Process isolation,
single-threaded nextest, doctests, installer checks, the
Linux network fixture and macOS command-capture stress test are retained. Large
request tests remain in the full Rust suite; no slow assertions were removed.

Release packaging depends on successful validation and retains all five target
builds and package verifiers. The shared build-environment action lives under
`scripts/actions/`. Manual Linux-only and Unix-only rebuilds select their matching
host validations. Build tooling comes from the workflow revision while application
sources come from the requested tag, including rebuilds of older tags.

Before release validation, the tag is resolved to its commit SHA. Only a complete,
successful frontend `desktop-validation.yml` push run on this repository's `master`
at that exact SHA is reusable. Running branch validation is awaited for up to one hour.
Missing, failed, cancelled, inaccessible or timed-out evidence causes checks to
run again. PR results never authorize a release. The run summary links the reused
evidence. Native release tests still run once per host even when frontend results
are reused. The API lookup follows GitHub's
[workflow-run API](https://docs.github.com/en/rest/actions/workflow-runs#list-workflow-runs-for-a-workflow).

Web, Shared and Admin integration workflows run on master or pull requests, not
again on release tags. `admin-deployment.yml` alone owns `web-deployment.test.mjs`;
Web still exports and checks its standalone sources and builds its container.
Shared retains host integration and ownership checks. Windows installation and
platform-specific workflows remain independent.

## Browser suite entry points

`playwright.base.ts` supplies common settings. Specialized suites inherit it;
`playwright.chat.config.ts` covers only specs not owned by a specialized suite.
Register every specialized entry point in `playwright.suites.ts`; the audit checks
registry completeness, discovery coverage and deliberate overlaps. Browser launch
safety remains in `scripts/test-browser.mjs`.

Use a canonical configuration plus a filename filter for a focused run, from
`apps/desktop`:

```sh
npx playwright test --config scripts/playwright.cli-gui.config.ts cli-model-send.pw.ts
npx playwright test --config scripts/playwright.lounge.config.ts lounge-group-reads.pw.ts
npx playwright test --config scripts/playwright.browser-suggestions.config.ts browser-address.pw.ts
npx playwright test --config scripts/playwright.project-explorer.config.ts project-picker.pw.ts
```

| Retired configuration | Canonical configuration |
| --- | --- |
| `cli-model-send`, `cli-images`, `cli-history` | `cli-gui` |
| `browser-address` | `browser-suggestions` |
| `group-reads` | `lounge` |
| `project-picker` | `project-explorer` |

The CLI suite retains the history timeout and failure traces/screenshots, using
one Vite server. Workspace sidebar tests defer duplicate terminal, SSH browser
and tab-menu cases to their existing owning suites. The image preview toolbar
deliberately keeps both dev-server and built-preview coverage. Local, remote,
Web and mobile projects inside specialized suites remain intact.

Vitest uses at most two workers to avoid replicating the desktop/shared transform
graph across every logical CPU. Generated build/output directories are excluded
from discovery and frontend watchers. API fixture preparation warms the module
graph before timed scenarios; component fixtures provide missing jsdom browser
APIs and can disable unrelated animations without removing behavior assertions.
The plugin polling contract runs all seven common race
and lifecycle scenarios against both hook implementations; automatic installation,
administrator opt-in and macOS permission scenarios remain separate.
