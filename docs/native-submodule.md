# Native development and releases

[remoteai-native](https://github.com/piperhex/remoteai-native) owns Android and iOS dependencies,
tests, builds and versions. Initialize it when working on mobile or running native integration tests.

```sh
git submodule update --init apps/native
npm --prefix apps/native ci
npm --prefix apps/native run check
npm --prefix apps/native test
npm --prefix apps/native run check:i18n
```

Use `npm --prefix apps/native start` for Expo development and `npm run build:apk` for Android.
For shared source changes, commit the source first, then refresh Native's generated dependencies.

```sh
npm run export:native
npm --prefix apps/native install
npm --prefix apps/native run generate:assets
npm --prefix apps/native run generate:i18n
```

Review `apps/native/vendor/source-lock.json` and the lockfile. Recheck Native and both platform exports.
Push the child commit before updating the parent reference. Native pins the published `@remoteai/i18n` archive.

## Distribution

Native `v*` tags publish an APK, unsigned iOS application archive and checksums.
A full desktop release mirrors the latest stable Native artifacts after checking `SHA256SUMS`.
The optional `native_tag` selects a specific stable version. The release records that choice in
`native-release.json` and retains the original file bytes and Native version on retries.

Current Android clients check the Native release feed. Older clients can use the mirrored APK.
Upgrades require the same package ID and signing key and a higher Android `versionCode`.
The backend can cache files at `UPDATE_CACHE_DIR/native` and serve `/native-update-packages`.
Installing the iOS app on a device requires signing and provisioning.
