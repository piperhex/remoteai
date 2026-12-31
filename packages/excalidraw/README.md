# Remote AI Excalidraw

This private workspace builds the drawing board from the source in this directory. The
[upstream manifest](upstream.json) pins [Excalidraw v0.18.1](https://github.com/excalidraw/excalidraw/tree/a2ec2889babf7d2295469c6d90ebe77fae57df84).
`upstream/` contains the upstream MIT license, TypeScript configuration and the complete
`packages/` tree, including the React editor, renderer, math, utilities, fonts and translations.
The hosted Excalidraw application and its services are outside this integration.

## Build

Initialize the required submodules and run `npm ci` at the repository root. Then run

```sh
npm run verify:upstream -w @remoteai/excalidraw
npm run build -w @remoteai/excalidraw
```

The build resolves the editor's public entry from `upstream/packages/excalidraw/index.tsx`.
It checks the build graph for the local editor, renderer, math and utilities and rejects a
registry copy of these packages. The output in `dist/editor.js` is a self-contained classic
script with React, styles, fonts, font notices and language resources. Keep build output out
of this source package. Desktop builds it directly. Regenerate the independently versioned
Web and Native dependencies with `npm run export:web` and `npm run export:native` at the parent root.
Each export records the upstream pin and the generated bundle's SHA-256 digest.

## Integration

Keep host adaptations in `src/`. The bridge accepts an initial scene, theme and locale.
After initialization it only sends changed scenes, editor lifecycle events and save requests.
The editor has no account credentials, device networking or API client. The host manages
persistence and transfer. See [Files and sync](../../docs/architecture.md#files-and-sync) for the storage contract.

## Updating the source

1. Review a pinned upstream checkout and update the tag and full commit in `upstream.json`.
2. Extract the exact paths listed under `includes` from that revision into a clean
   `upstream/` directory. Use Git blob bytes without platform newline conversion.
3. From the parent root, run
   `node packages/excalidraw/scripts/verify-upstream.mjs <upstream-checkout> --record`.
   This checks the complete file list and each Git blob before recording the aggregate hash.
   Omit `--record` to verify both the checkout and the existing manifest.
4. Review dependency and license changes, refresh the parent lockfile, rebuild and regenerate
   both application snapshots. Rerun the browser and physical device tests before publishing.
