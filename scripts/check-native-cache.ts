import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { cachedHelperMatches, nativeCacheName, trustedArtifact } from "./native-cache.ts";

await test("native cache keys track the build inputs independently of desktop versions", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "rc-native-key-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const inputs = ["main.rs", "Cargo.lock", "nativeCommands.json"].map((name) =>
    join(dir, name),
  );
  for (const file of inputs) {
    writeFileSync(file, "original");
  }

  const env = { ImageOS: "macos15", ImageVersion: "1" };
  const key = nativeCacheName(inputs, "rust", "cargo", env);
  assert.equal(key, nativeCacheName(inputs, "rust", "cargo", { ...env, GITHUB_REF: "v1.2.3" }));
  assert.notEqual(key, nativeCacheName(inputs, "new rust", "cargo", env));
  assert.notEqual(key, nativeCacheName(inputs, "rust", "new cargo", env));
  assert.notEqual(key, nativeCacheName(inputs, "rust", "cargo", { ...env, ImageVersion: "2" }));
  assert.notEqual(key, nativeCacheName(inputs, "rust", "cargo", { ...env, RUSTFLAGS: "-g" }));

  for (const file of inputs) {
    writeFileSync(file, "changed");
    assert.notEqual(key, nativeCacheName(inputs, "rust", "cargo", env));
    writeFileSync(file, "original");
  }
});

await test("only matching artifacts from successful release tag pushes are eligible", () => {
  const run = {
    id: 123,
    head_sha: "a".repeat(40),
    head_branch: "v0.3.24",
    head_repository: { id: 42 },
    path: ".github/workflows/release.yml",
    event: "push",
    conclusion: "success",
  };
  const artifact = {
    id: 99,
    name: "rc-native-key",
    digest: "sha256:" + "b".repeat(64),
    expired: false,
    workflow_run: {
      id: run.id,
      head_sha: run.head_sha,
      repository_id: 42,
      head_repository_id: 42,
    },
  };
  const find = (item = artifact, source = run) =>
    trustedArtifact(artifact.name, 42, [item], [source]);

  assert.equal(find(), artifact);
  assert.equal(find({ ...artifact, name: "rc-native-other" }), undefined);
  assert.equal(find({ ...artifact, expired: true }), undefined);
  assert.equal(find({ ...artifact, digest: "" }), undefined);
  assert.equal(trustedArtifact(artifact.name, 1234, [artifact], [run]), undefined);
  for (const override of [
    { id: 1 },
    { event: "workflow_dispatch" },
    { event: "pull_request" },
    { conclusion: "failure" },
    { head_branch: "main" },
    { head_sha: "c".repeat(40) },
    { head_repository: { id: 1234 } },
    { path: ".github/workflows/ci.yml" },
  ]) {
    assert.equal(find(artifact, { ...run, ...override }), undefined);
  }
});

await test("native cache misses on a missing, truncated or wrong-architecture helper", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "rc-native-arch-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "rc-native");
  const arm = "aarch64-apple-darwin";
  assert.equal(cachedHelperMatches(file, arm), false);
  writeFileSync(file, "bad");
  assert.equal(cachedHelperMatches(file, arm), false);

  const mach = Buffer.alloc(128);
  mach.writeUInt32LE(0xfeedfacf, 0);
  mach.writeUInt32LE(0x100000c, 4);
  writeFileSync(file, mach);
  assert.equal(cachedHelperMatches(file, arm), true);
  assert.equal(cachedHelperMatches(file, "x86_64-apple-darwin"), false);
  assert.equal(cachedHelperMatches(file, "x86_64-pc-windows-msvc"), false);
  assert.equal(cachedHelperMatches(file, "x86_64-unknown-linux-gnu"), false);
});
