import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("cloud service defaults", () => {
  it("uses only the working media share service in a public build", async () => {
    vi.stubEnv("DEV", false);
    vi.stubEnv("VITE_OPENREEL_CLOUD_URL", "");
    delete process.env.VITE_OPENREEL_CLOUD_URL;
    vi.stubEnv("VITE_OPENREEL_E2E", "");
    const config = await import("./api-endpoints");
    expect(config.OPENREEL_CLOUD_URL).toBe("");
    expect(config.SHARE_API_URL).toBe("https://openreel-3pq.pages.dev/api");
  });

  it.each(["", "/relative", "file:///local", "https://example.test/api", "https://user@example.test"])(
    "keeps invalid cloud origins disabled (%s)", async (value) => {
      vi.stubEnv("VITE_OPENREEL_CLOUD_URL", value);
      expect((await import("./api-endpoints")).OPENREEL_CLOUD_URL).toBe("");
    },
  );

  it("accepts an explicit self-hosted server independently of media shares", async () => {
    vi.stubEnv("DEV", false);
    vi.stubEnv("VITE_OPENREEL_CLOUD_URL", " https://cloud.example.test/ ");
    const config = await import("./api-endpoints");
    expect(config.OPENREEL_CLOUD_URL).toBe("https://cloud.example.test");
    expect(config.SHARE_API_URL).toBe("https://openreel-3pq.pages.dev/api");
  });
});
