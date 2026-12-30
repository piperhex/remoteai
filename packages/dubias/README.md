# Offline model fingerprints

Remote AI uses the challenge templates and scoring core of [Dubias Rust SDK 0.4.0](https://github.com/Ikaleio/dubias/tree/103600fbfaab6fc03487810d52a11ab918a3ee0b/sdk/rust)
under the [MIT license](LICENSE). This local fork omits the HTTP client, credential handling, live sampler,
cache and updater. The application sends isolated challenges to the selected model and scores only its replies.
Rankings cover models in the bundled reference bank. A high score cannot establish which model served a request.

The detector and model list come from `data/` in the same upstream commit. To reproduce the assets, run
`node packages/dubias/scripts/import-data.mjs <dubias-checkout>/data` from the repository root.
The importer verifies both inputs and keeps only the metadata needed for scoring. The application verifies
the embedded metadata and decompressed parameters before probing a model. Updates require reviewing the
upstream source, data hashes and conformance fixtures together.

Run `cargo test --locked --manifest-path packages/dubias/Cargo.toml` to check the embedded detector against
the upstream `scored-claude-haiku-4.5` case and invalid inputs.
