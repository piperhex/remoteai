# Remote AI presentations

`@remoteai/ppt` is the private workspace for PowerPoint dependencies, sandbox entry points and builds.
The two browser scripts have separate loading paths. A project file initially uses the small preview.
Editing, new presentations and legacy imports use the editor. Both run offline.

| Entry | Source | Runtime |
| --- | --- | --- |
| Preview | [src/preview.ts](src/preview.ts) | [@aiden0z/pptx-renderer][renderer] 1.4.0 |
| Editor | [src/editor.ts](src/editor.ts) | [pptx-vanilla-viewer][viewer] 4.25.0 with ooxml-core and ooxml-ui 3.5.0 |

[renderer]: https://github.com/aiden0z/pptx-renderer
[viewer]: https://github.com/ChristopherVR/ooxml/blob/main/viewers/pptx/README.md

The exact direct versions live in [package.json](package.json). The root npm lock pins the tarball
integrity and transitive versions. The build embeds license and notice files in each distributed script,
including notices for the preview's bundled libraries. Retain them when distributing either script.

## Build and test

Use the repository's Node 22 toolchain from the root of a checkout with both required submodules.

```sh
git submodule update --init shared packages/i18n
npm ci
npm run check -w @remoteai/ppt
npm run build -w @remoteai/ppt
npx playwright install chromium
npm test -w @remoteai/ppt
```

The outputs are `dist/preview.js` and `dist/editor.js`. The desktop Vite plugin emits content-hashed
scripts under `assets/office/`. After editing this package or its shared protocol, run
`npm run export:native` and `npm run export:web` for initialized clients. Each standalone checkout
uses `vendor/packages/ppt/{preview,editor}.txt` and records versions and SHA-256 digests in
`vendor/source-lock.json`. Native reads these assets through Expo. Regenerate the surrounding
WebView pages with `npm --prefix apps/native run generate:assets` after changing shared host code.

## Host contract

The host opens a sandboxed frame, transfers the file over a private message port and validates
[responses](../../shared/file-preview/office/presentationProtocol.ts). An empty input creates a blank deck.
The editor plays embedded clips from local blob URLs and keeps the original media bytes when saving.
External media, fonts and collaboration are disabled. Only the host chooses the save destination.
The editor commits any active text box before producing a snapshot. A save acknowledgement is valid
only for the corresponding revision. A later edit stays dirty while a remote write is in flight.

The project browser can write an editable `.pptx` with version checking. Imported `.ppt` files, attachments
outside the project, protected or read-only files, SSH sources and older hosts use a `.pptx` copy.
The input limit is 64 MiB. Legacy conversion can simplify tables, fonts or unsupported Office features.
The [legacy slide adapter](src/legacySlide.mjs) preserves an adjacent, zero-area picture filename as
alternative text. Its build hook checks the pinned writer's insertion point. Review that hook, licenses
and the round-trip fixtures whenever the dependencies change.

## Library and editing

The library keeps independent copies for each account in IndexedDB on Desktop and Web, and SQLite
on Native. **Save** updates the library entry. **Save a copy** exports the slides and leaves any
unsaved edits in place. A stale write is rejected so the user can export their changes separately.

The phone and sidebar layouts use the same [compact controls](src/compact/controls.ts).
When upgrading the viewer, check the build hooks, text editing, media controls, slide navigation
and unsaved edits across layout changes.

## Integration checks

Run the following from `apps/desktop` with Web and Native checked out and their generated snapshots current.

```sh
npx playwright test --config scripts/playwright.library.config.ts library-presentations --workers=1
npx playwright test --config scripts/playwright.chat.config.ts presentation-links.pw.ts
npx playwright test --config scripts/playwright.file-preview.config.ts project-browser-presentation.pw.ts
npx playwright test --config scripts/playwright.file-preview.config.ts project-presentation-webview.pw.ts
```

The WebView test also uses Playwright WebKit. The independent Android fixture lives in
`apps/native/e2e/PresentationFixture.tsx` and uses a separate application ID.
