import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const workflow = readFileSync(new URL("../.github/workflows/release.yml", import.meta.url), "utf8");
const checks = readFileSync(new URL("../.github/workflows/macos-signing.yml", import.meta.url), "utf8");
const scriptStart = workflow.indexOf("script: |") + "script: |".length;
const script = workflow.slice(scriptStart, workflow.indexOf("\n  release:", scriptStart));
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const createRelease = new AsyncFunction("github", "context", "core", "process", script);
const TAG = "v1.2.3";
const NAME = `Remote AI ${TAG}`;

function fixture(releases = []) {
  const calls = [];
  const outputs = {};
  const repos = {
    listReleases() {},
    async createRelease(input) { calls.push(["create", input]); return { data: { id: 42 } }; },
    async updateRelease(input) { calls.push(["update", input]); },
    async generateReleaseNotes() { return { data: { body: "Generated notes" } }; },
  };
  const github = {
    rest: { repos },
    async paginate(method, input) {
      assert.equal(method, repos.listReleases);
      assert.deepEqual(input, { owner: "owner", repo: "repo", per_page: 100 });
      return releases;
    },
  };
  const core = { info() {}, setOutput(name, value) { outputs[name] = value; } };
  const process = { env: { TAG_NAME: TAG, RELEASE_NAME: NAME, PRERELEASE: "false" } };
  return {
    calls, outputs, github, env: process.env,
    run: () => createRelease(github, { repo: { owner: "owner", repo: "repo" } }, core, process),
  };
}

test("reuses a matching draft without replacing its notes or uploaded assets", async () => {
  const draft = { id: 7, tag_name: TAG, name: NAME, body: "Reviewed notes", draft: true };
  const run = fixture([{ ...draft, id: 6, tag_name: "v1.2.2" }, draft]);
  assert.equal(await run.run(), "7");
  assert.equal(run.outputs.release_draft, "true");
  assert.deepEqual(run.calls, []);
});

test("preserves published release state when rebuilding its artifacts", async () => {
  const run = fixture([{ id: 8, tag_name: TAG, name: NAME, body: "Reviewed notes", draft: false }]);
  assert.equal(await run.run(), "8");
  assert.equal(run.outputs.release_draft, "false");
  assert.deepEqual(run.calls, []);
});

test("a macOS rebuild refuses an already published version before changing any assets", async () => {
  const run = fixture([{ id: 8, tag_name: TAG, draft: false }]);
  run.env.REQUIRE_DRAFT = "true";
  await assert.rejects(run.run(), /published macOS release/);
  assert.deepEqual(run.calls, []);
});

test("creates one draft only when no matching release exists", async () => {
  const run = fixture();
  assert.equal(await run.run(), "42");
  assert.equal(run.outputs.release_draft, "true");
  assert.equal(run.calls.length, 1);
  assert.equal(run.calls[0][0], "create");
  assert.equal(run.calls[0][1].tag_name, TAG);
  assert.equal(run.calls[0][1].draft, true);
});

test("a failed release lookup does not create a duplicate draft", async () => {
  const run = fixture();
  run.github.paginate = async () => { throw new Error("Release lookup failed"); };
  await assert.rejects(run.run(), /Release lookup failed/);
  assert.deepEqual(run.calls, []);
});

test("Coze builds and publishes only in its independent repository", () => {
  assert.doesNotMatch(workflow, /working-directory: apps\/coze|coze-runtime|Check Coze UI/);
});

test("full releases wait for verified Native packages without rebuilding Native", () => {
  const mirror = workflow.slice(workflow.indexOf('\n  native-release-assets:'),
    workflow.indexOf('\n  dream-skin-resources:'));
  assert.match(mirror, /needs: create-release/);
  assert.match(mirror, /!inputs.linux_only && !inputs.unix_only/);
  assert.match(mirror, /ref: \$\{\{ github.workflow_sha \}\}/);
  assert.match(mirror, /node --test scripts\/sync-native-release.test.mjs/);
  assert.match(mirror, /node scripts\/sync-native-release.mjs/);
  assert.match(mirror, /NATIVE_RELEASE_TAG: \$\{\{ inputs.native_tag \}\}/);
  assert.doesNotMatch(mirror, /npm ci|apps\/native|submodules:|build:apk/);
  const publish = workflow.slice(workflow.indexOf('\n  publish-release:'));
  assert.match(publish, /needs:[\s\S]*?- native-release-assets/);
});

test("recorder checks cover every macOS release runner", () => {
  const runners = new Set(Array.from(workflow.matchAll(/"platform":\s*"(macos-[^"]+)"/g), match => match[1]));
  assert.ok(runners.size > 0);
  const tested = checks.split(/\n  [\w-]+:\r?\n/)
    .filter(job => job.includes("run: node scripts/build-desktop-video-macos.mjs"))
    .map(job => job.match(/runs-on:\s*(\S+)/)?.[1]);
  for (const runner of runners) {
    assert.ok(tested.includes(runner), `Missing recorder build on ${runner}`);
  }
});

test("macOS credentials stay in the release environment and out of ordinary builds and tests", () => {
  const secret = "secrets.REMOTEAI_MACOS_SIGNING_PEM";
  const signing = workflow.split("\n  sign-macos:")[1].split("\n  validate:")[0];
  assert.equal(workflow.split(secret).length, 2);
  assert.match(signing, /environment: macos-release-signing/);
  assert.match(signing, /needs: \[create-release, release\]/);
  assert.match(signing, /if: \$\{\{ !inputs.linux_only \}\}/);
  assert.match(workflow, /"\$GITHUB_REF" != "refs\/tags\/\$TAG"/);
  assert.match(workflow, /REQUIRE_DRAFT: \$\{\{ !inputs.linux_only \}\}/);
  const step = signing.split("\n      - ").find(part => part.includes(secret));
  assert.match(step, /run: bash scripts\/macos-signing\/sign-release.sh\s*$/);
  assert.doesNotMatch(step, /uses:|TAURI_SIGNING_PRIVATE_KEY|GH_TOKEN/);
  assert.doesNotMatch(checks, /secrets\.|environment:|gh release/);
  assert.match(checks, /test-identity\.sh/);
  const pins = JSON.parse(readFileSync(new URL("macos-signing/certificate.json", import.meta.url), "utf8"));
  assert.deepEqual(Object.keys(pins).sort(), ["expires", "sha1", "sha256"]);
  assert.match(pins.sha1, /^[a-f0-9]{40}$/);
  assert.match(pins.sha256, /^[a-f0-9]{64}$/);
});

test("only signed macOS packages reach updater generation and release publication", () => {
  const build = workflow.split("\n  release:")[1].split("\n  sign-macos:")[0];
  const signing = workflow.split("\n  sign-macos:")[1].split("\n  validate:")[0];
  assert.match(build, /export REMOTEAI_MACOS_CERT_SHA1="\$pin"/);
  assert.match(build, /--bundles app --config '.*"createUpdaterArtifacts":false/);
  assert.match(build, /name: unsigned-\$\{\{ matrix.name \}\}/);
  assert.match(build, /if: runner\.os != 'macOS'\s+uses: tauri-apps\/tauri-action@/);
  assert.match(signing, /pattern: unsigned-macos-\*/);
  assert.match(signing, /for arch in aarch64 x64/);
  assert.match(signing, /Remote\.AI_\$\{GITHUB_REF_NAME#v\}_macos-\$arch/);
  const updater = readFileSync(new URL("macos-signing/sign-updates.sh", import.meta.url), "utf8");
  assert.match(updater, /signer sign --password '' "\$archive" <\/dev\/null/);
  assert.match(updater, /test -s "\$archive.sig"/);
  const order = ["stage.py", "sign-release.sh", "package.sh", "sign-updates.sh",
    "select(.draft) | .tag_name", "gh release upload"];
  let last = -1;
  for (const step of order) {
    const current = signing.indexOf(step);
    assert.ok(current > last, step);
    last = current;
  }
  assert.match(workflow.split("\n  publish-release:")[1], /needs:[\s\S]*?- sign-macos/);
});
