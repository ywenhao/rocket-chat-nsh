import assert from "node:assert/strict";
import test from "node:test";
import { checkInstaller, installers } from "./installer-artifacts.ts";

await test("the release includes one copy of each installer outside the update feed", () => {
  const names = ["linux-x64", "windows-x64", "macos-arm64", "macos-x64"].flatMap(installers);
  assert.deepEqual(names, [
    "rocket-chat-nsh-linux-x64.flatpak",
    "rocket-chat-nsh-linux-x64.snap",
    "rocket-chat-nsh-windows-x64-setup.exe",
    "rocket-chat-nsh-windows-x64.msi",
    "rocket-chat-nsh-macos-arm64.dmg",
    "rocket-chat-nsh-macos-x64.dmg",
  ]);
  assert.throws(() => installers("unknown"));
});

await test("a checksum alone cannot turn a renamed archive into an installer", () => {
  for (const [extension, magic] of Object.entries({
    flatpak: "666c617470616b00",
    snap: "68737173",
    exe: "4d5a",
    msi: "d0cf11e0a1b11ae1",
    dmg: "6b6f6c79",
  })) {
    const data = Buffer.alloc(4096);
    const name = "test." + extension;
    data.write(magic, extension === "dmg" ? data.length - 512 : 0, "hex");
    checkInstaller(name, data);
    assert.throws(() => checkInstaller(name, data.subarray(0, 120)));
    assert.throws(() => checkInstaller(name, data.fill(0)));
  }
  assert.throws(() => checkInstaller("unexpected.zip", Buffer.alloc(4096)));
});
