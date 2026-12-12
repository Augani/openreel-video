import { describe, expect, it } from "vitest";
import { appleSiliconDownload, macDownloadArgs } from "../src/shared/apple-silicon";

describe("native installer recommendation", () => {
  it("offers the matching arm64 build only to translated Macs", () => {
    const args = macDownloadArgs("darwin", true, "2.0.0");
    expect(appleSiliconDownload(["electron", "--openreel-audio-warm", ...args])).toBe(
      "https://github.com/Augani/openreel-video/releases/download/v2.0.0/OpenReel-2.0.0-arm64.dmg",
    );
    expect(macDownloadArgs("darwin", false, "2.0.0")).toEqual([]);
    expect(macDownloadArgs("win32", true, "2.0.0")).toEqual([]);
    expect(appleSiliconDownload([])).toBeUndefined();
  });

  it.each(["2.0.0-beta", "../other", "https://example.org", "2.0.0#fake"])("ignores invalid versions such as %s", version => {
    expect(appleSiliconDownload(macDownloadArgs("darwin", true, version))).toBeUndefined();
  });
});
