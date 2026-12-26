# xlsx-viewer

This private Remote AI workspace builds the spreadsheet editor used by Discover. The browser entry is
[src/editor.tsx](src/editor.tsx). Its React binding, Web Component, workbook model, calculation engine,
OOXML readers and writers, and ribbon are compiled from the source tree in this package.

## Source and redistribution

The pinned upstream is [ChristopherVR/ooxml at 5c3f467](https://github.com/ChristopherVR/ooxml/tree/5c3f4679af5e9db3f513748c191b3885b686f2c5).
[upstream.json](upstream.json) records the complete commit, versions, file count and tree digest.
The React viewer is 2.3.1, the XLSX core is 2.1.0, ooxml-core is 2.20.0 and ooxml-ui is 2.18.0.

- `upstream/viewers/xlsx/packages` contains the XLSX viewer and framework binding sources.
- `upstream/src/core/xlsx` contains the workbook, calculation, formula, file and editing modules.
- `upstream/src/ui/src` and the other `upstream/src/core` modules supply the corresponding local UI
  and shared runtime, including the document, chart and drawing code the spreadsheet modules use.

This is a source import of the spreadsheet project. Unrelated applications, sample files, test datasets,
publishing tools and upstream build outputs are outside the runtime import. The upstream files retain
their original bytes. Remote AI changes live in `src/`, `scripts/` and the workspace configuration.
The license is [Apache-2.0](upstream/LICENSE). Preserve [NOTICE](upstream/NOTICE),
[viewer notices](upstream/viewers/xlsx/NOTICE), [UI notices](upstream/src/ui/NOTICE),
[third-party notices](upstream/src/core/THIRD-PARTY-LICENSES) and
[provenance](upstream/PROVENANCE.md). The build embeds licensing information in the distributed script.

## Reproduce a build

Use Node 22.3 or newer within the project's supported Node 22 line. Run these commands at the repository root.

```sh
git submodule update --init shared packages/i18n
npm ci
npm run check -w xlsx-viewer
npm run build -w xlsx-viewer
npx playwright install chromium
npm test -w xlsx-viewer
```

The check hashes the sorted paths and Git blob IDs of the complete import. To verify against a separate local
checkout containing the recorded commit, run
`node packages/xlsx-viewer/scripts/verify-upstream.mjs /path/to/ooxml`. To independently reproduce the import,
run `node packages/xlsx-viewer/scripts/import-upstream.mjs /path/to/ooxml /path/to/new-directory` with a
clean checkout of the recorded commit. This follows the local TypeScript dependency graph and checks
the new tree against the Git objects and the recorded digest. When deliberately updating the source,
review the licenses, dependencies and local imports, update the revision and versions, then pass that checkout
and `--record` to the verification script after reviewing and replacing the imported files.
Recording also verifies every file against the Git objects.

[tsconfig.json](tsconfig.json) maps the upstream module names to local TypeScript. The esbuild step verifies
that the actual compilation includes the formula engine, readers, writers, UI and bindings. It rejects
registry copies of the editor. Ordinary supporting libraries are pinned by the root lockfile.
The standalone output is `dist/editor.js`. The Desktop Vite plugin builds a separate, content-hashed asset.
The host requests it when the workbook list opens. The script contains all lazy modules and uses in-page calculation.
The sandbox disables remote scripts, fonts and network requests.

[The build adapter](scripts/editor-adaptations.mjs) applies small, checked changes in memory to the upstream UI.
The function dialog owns inserting the call so confirming arguments cannot start a second empty formula.
It prefers an exact function name in search and uses the editor's translations for completion hints.
On older WebKit versions the formula bar uses the fixed-position menu and skips the unsupported
`:popover-open` selector when it closes, so pressing Enter still commits the formula.
The [row height adapter](scripts/row-height-adaptations.mjs) uses the same line measurements for edits,
the ribbon and divider double-clicks. It also connects touch and mouse resizing to the edit session.
The build fails when an insertion point changes. Run the editor and ribbon tests when updating these hooks.

## Consumer snapshots

Run `npm run export:web` and `npm run export:native` from the parent after changing the editor or shared
protocol. They compile the same sources and record the resulting digest and the upstream revision in each
consumer's `vendor/source-lock.json`. Web serves the asset under its own base URL. Native reads the embedded
asset into a WebView with a per-document script nonce. Standalone consumer builds use their exported snapshot.
Never edit a generated file by hand. See [workbooks](../../docs/workbooks.md) for the host behavior and tests.
