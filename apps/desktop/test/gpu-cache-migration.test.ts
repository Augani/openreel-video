import { vi } from "vitest";
import path from "node:path";
import { tmpdir } from "node:os";
import { mkdirSync, writeFileSync, existsSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync } from "node:fs";

let userDataDir = "";
let appVersion = "1.0.0-alpha.3";

vi.mock("electron", () => ({
  app: {
    getPath: (name: string) => {
      if (name !== "userData") throw new Error(`unexpected path: ${name}`);
      return userDataDir;
    },
    getVersion: () => appVersion,
  },
}));

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { migrateGpuCacheOnUpgrade, sweepRetiredCaches } from "../src/main/gpu-cache-migration";

const MARKER = ".openreel-build";

function seedDir(name: string): void {
  mkdirSync(path.join(userDataDir, name), { recursive: true });
  writeFileSync(path.join(userDataDir, name, "blob.bin"), "cache-data");
}

describe("gpu cache migration", () => {
  beforeEach(() => {
    userDataDir = path.join(tmpdir(), `orel-gpucache-${process.pid}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(userDataDir, { recursive: true });
  });
  afterEach(() => {
    rmSync(userDataDir, { recursive: true, force: true });
  });

  const CACHE_DIRS = ["GPUCache", "DawnCache", "DawnGraphiteCache", "DawnWebGPUCache", "Code Cache"];

  it("clears regenerable caches on version change but preserves user data", () => {
    for (const d of CACHE_DIRS) seedDir(d);
    for (const d of ["IndexedDB", "Local Storage", "Cookies"]) seedDir(d);
    writeFileSync(path.join(userDataDir, MARKER), "1.0.0-alpha.2");
    appVersion = "1.0.0-alpha.3";

    migrateGpuCacheOnUpgrade();

    for (const d of CACHE_DIRS) {
      expect(existsSync(path.join(userDataDir, d))).toBe(false);
    }
    for (const d of ["IndexedDB", "Local Storage", "Cookies"]) {
      expect(existsSync(path.join(userDataDir, d))).toBe(true);
    }
    expect(readFileSync(path.join(userDataDir, MARKER), "utf8")).toBe("1.0.0-alpha.3");
  });

  it("does nothing when the version is unchanged", () => {
    seedDir("GPUCache");
    writeFileSync(path.join(userDataDir, MARKER), "1.0.0-alpha.3");
    appVersion = "1.0.0-alpha.3";

    migrateGpuCacheOnUpgrade();

    expect(existsSync(path.join(userDataDir, "GPUCache"))).toBe(true);
  });

  it("retires caches before ready and finishes an interrupted cleanup without touching new caches", async () => {
    seedDir("Code Cache/js");
    seedDir("GPUCache");
    seedDir("IndexedDB");
    writeFileSync(path.join(userDataDir, MARKER), "2.0.2");
    appVersion = "2.0.3";
    migrateGpuCacheOnUpgrade();
    const retired = readdirSync(userDataDir).filter((name) => name.startsWith(".openreel-retired-cache-"));
    expect(retired).toHaveLength(2);
    expect(retired.some((name) => existsSync(path.join(userDataDir, name, "js", "blob.bin")))).toBe(true);
    expect(existsSync(path.join(userDataDir, "Code Cache"))).toBe(false);

    seedDir("Code Cache/js");
    seedDir("GPUCache");
    seedDir(".openreel-retired-cache-not-a-cache");
    migrateGpuCacheOnUpgrade(); // next launch, after Chromium has created fresh caches
    await sweepRetiredCaches();
    for (const name of retired) expect(existsSync(path.join(userDataDir, name))).toBe(false);
    for (const name of ["Code Cache/js", "GPUCache", "IndexedDB", ".openreel-retired-cache-not-a-cache"]) {
      expect(readFileSync(path.join(userDataDir, name, "blob.bin"), "utf8")).toBe("cache-data");
    }
  });

  it("does not follow a link while sweeping retired caches", async () => {
    seedDir("Projects");
    const link = path.join(userDataDir, ".openreel-retired-cache-f70c5748-a435-45a3-8384-40608b140ef4");
    symlinkSync(path.join(userDataDir, "Projects"), link, "junction");
    await sweepRetiredCaches();
    expect(readFileSync(path.join(link, "blob.bin"), "utf8")).toBe("cache-data");
  });

  it("writes the marker on first run without clearing anything", () => {
    seedDir("GPUCache");
    appVersion = "1.0.0-alpha.3";

    migrateGpuCacheOnUpgrade();

    expect(existsSync(path.join(userDataDir, MARKER))).toBe(true);
    expect(readFileSync(path.join(userDataDir, MARKER), "utf8")).toBe("1.0.0-alpha.3");
    expect(existsSync(path.join(userDataDir, "GPUCache"))).toBe(true);
  });

  it("repairs a corrupt marker (a directory) into a valid file", () => {
    mkdirSync(path.join(userDataDir, MARKER), { recursive: true });
    appVersion = "1.0.0-alpha.3";
    expect(() => migrateGpuCacheOnUpgrade()).not.toThrow();
    expect(statSync(path.join(userDataDir, MARKER)).isFile()).toBe(true);
    expect(readFileSync(path.join(userDataDir, MARKER), "utf8")).toBe("1.0.0-alpha.3");
  });
});
