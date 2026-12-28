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

## Compact editor

The sidebar and phone editor share [compact controls](src/compact/controls.ts). The viewer owns the
commands and translations. Its bottom bar, Insert picker and notes toolbar use open shadow roots, so
their styles are installed inside those components. Picture sliders use the viewer's field descriptors
to preview a drag on the canvas. The viewer commits one edit on release.

Selected audio and video clips keep the viewer's playback controls. In compact mode their controls
move above the bottom navigation so slide zoom and resize handles cannot reduce the touch targets.
The editor shows the first frame for an empty video cover and preserves authored covers. Check short
taps, long presses and right-click menus after a slide redraw when updating the viewer.

When upgrading the viewer, review the `viewerControls` build hook for sheet refreshes, layer names and
print availability. Recheck focus and unsent comments across keyboard resizes, nested Insert dialogs,
all five bottom buttons and the transition to the wide editor. Run the host checks below before exporting.

## Slide navigation

Roll the wheel down over the preview or the editor canvas to advance, and up to go back. A continuous
trackpad gesture turns one slide. When a slide is taller than the viewport, scroll to the edge and
start a new gesture to turn the page. Modified wheel gestures, text editing and side panels keep their
usual behavior.

Swipe left for the next slide and right for the previous slide. The preview accepts a swipe anywhere
in the document frame, including below the slide. It sends a single step to the same navigation handler
as the toolbar buttons, so the page indicator and the slide opened for editing stay in sync.

In the editor, swipe on the slide background or the surrounding canvas. Objects, text, drawing tools
and slide shows keep their own gestures. If the slide extends beyond the viewport horizontally, drag
to pan and use the arrows to change slides.

## Discovery library

The presentations page shares the workbooks file tree, search and folder controls. Desktop users can
collapse the list from the editor toolbar. Phones show the list and editor one at a time. Each open
document owns its editor session, so resizing or hiding the list preserves the slide and undo history.
The AI assistant opens from the title bar during editing so the bottom controls stay reachable.
The library list retains its floating button.

The library stores files locally for the active account. Desktop and Web use IndexedDB, and Native
uses SQLite. Imports are independent copies. Save writes to the library, converting a legacy import
to `.pptx`. Save a copy exports the current slides without marking the library entry as saved.
When switching files with unsaved edits, users can save, discard or cancel. A stale write from another
window is rejected so the user can export their changes separately.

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
