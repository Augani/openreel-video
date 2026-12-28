import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

it("links the selected installers to their exact public release", () => {
  const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const script = fileURLToPath(new URL("../scripts/build-manifest.mjs", import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), "openreel-downloads-"));
  try {
    const platforms = {
      macArm64: "arm64.dmg",
      macX64: "x64.dmg",
      win64: "x64.exe",
      linuxAppImage: "x86_64.AppImage",
      linuxDeb: "amd64.deb",
    };
    for (const suffix of [...Object.values(platforms), "alpha.1-arm64.dmg"]) {
      writeFileSync(join(dir, `OpenReel-${version}-${suffix}`), "fixture");
    }
    const output = join(dir, "manifest.json");
    execFileSync(process.execPath, [script, dir, output]);
    const manifest = JSON.parse(readFileSync(output, "utf8"));
    const base = `https://github.com/Augani/openreel-video/releases/download/v${version}`;
    expect(manifest.baseUrl).toBe(base);
    expect(Object.keys(manifest.downloads).sort()).toEqual(Object.keys(platforms).sort());
    for (const [platform, suffix] of Object.entries(platforms)) {
      const file = `OpenReel-${version}-${suffix}`;
      expect(manifest.downloads[platform]).toEqual({ file, url: `${base}/${file}`, size: 7 });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
