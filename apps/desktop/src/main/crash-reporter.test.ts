import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: { getVersion: () => "test" } }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("desktop error reporting", () => {
  it.each([undefined, "", "  "])("keeps reports local when the endpoint is %s", async (value) => {
    vi.stubEnv("OPENREEL_CRASH_ENDPOINT", value ?? "");
    if (value === undefined) delete process.env.OPENREEL_CRASH_ENDPOINT;
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    const { reportError } = await import("./crash-reporter");
    reportError({ type: "error", source: "main", message: "Sample failure" });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("sends to an explicit collector without following redirects", async () => {
    const url = "https://collector.example.test/crash";
    vi.stubEnv("OPENREEL_CRASH_ENDPOINT", url);
    const fetcher = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", fetcher);
    const { reportError } = await import("./crash-reporter");
    reportError({ type: "error", source: "main", message: "Sample failure" });
    expect(fetcher).toHaveBeenCalledOnce();
    expect(fetcher).toHaveBeenCalledWith(url, expect.objectContaining({
      method: "POST",
      redirect: "error",
      body: expect.stringContaining("Sample failure"),
    }));
  });
});
