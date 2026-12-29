// Installers are additional release assets. The four updater URLs stay unchanged.
export function installers(label: string) {
  const stem = "rocket-chat-nsh-" + label;
  switch (label) {
    case "linux-x64":
      return [stem + ".flatpak", stem + ".snap"];
    case "windows-x64":
      return [stem + "-setup.exe", stem + ".msi"];
    case "macos-x64":
    case "macos-arm64":
      return [stem + ".dmg"];
    default:
      throw new Error("Unsupported installer target " + label);
  }
}

export function checkInstaller(name: string, data: Buffer) {
  const signatures: Record<string, string> = {
    flatpak: "666c617470616b00",
    snap: "68737173",
    exe: "4d5a",
    msi: "d0cf11e0a1b11ae1",
    dmg: "6b6f6c79",
  };
  const suffix = name.split(".").at(-1) ?? "";
  const offset = suffix === "dmg" ? data.length - 512 : 0;
  const signature = signatures[suffix];
  if (
    !signature ||
    data.length < 1024 ||
    data.toString("hex", offset, offset + signature.length / 2) !== signature
  ) {
    throw new Error("Invalid installer format for " + name);
  }
}
