import { describe, expect, it, vi, afterEach } from "vitest";
import { localSpeechUrl, requestLocalSpeech } from "./local-speech";

const baseUrl = "http://127.0.0.1:8080/v1";
describe("local speech", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it("accepts only a loopback API base", () => {
    expect(localSpeechUrl(baseUrl + "/")).toBe(baseUrl);
    expect(localSpeechUrl("http://localhost:9090")).toBe("http://localhost:9090/v1");
    expect(localSpeechUrl("http://[::1]:8080")).toBe("http://[::1]:8080/v1");
    for (const other of ["https://example.com/v1", "file:///v1", baseUrl + "/files", baseUrl + "?key=x",
      "http://key@localhost:8080/v1", "http://localhost.example.com"]) {
      expect(() => localSpeechUrl(other)).toThrow();
    }
  });

  it("supports voice names, voice IDs and OpenAI-style lists", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ voices: ["Roy", { name: "Linh", id: "1" }] }))
      .mockResolvedValueOnce(Response.json({ data: [{ voice_id: "Sue" }, null, "Sue"] }));
    vi.stubGlobal("fetch", fetcher);
    const args = { baseUrl, action: "voices" as const };
    expect(await requestLocalSpeech(args)).toEqual({ voices: [{ id: "Roy", name: "Roy" }, { id: "1", name: "Linh" }] });
    expect(await requestLocalSpeech(args)).toEqual({ voices: [{ id: "Sue", name: "Sue" }] });
    expect(fetcher).toHaveBeenCalledWith(baseUrl + "/audio/voices",
      expect.objectContaining({ redirect: "error", credentials: "omit", headers: {} }));
  });

  it("requests WAV with a named voice, optional model and key", async () => {
    const wav = new TextEncoder().encode("RIFF    WAVE" + " ".repeat(64));
    const fetcher = vi.fn().mockResolvedValue(new Response(wav));
    vi.stubGlobal("fetch", fetcher);
    const args = { action: "speech" as const, baseUrl, apiKey: "test-only", voice: "sam", model: "my-tts", input: "Hello" };
    expect(await requestLocalSpeech(args)).toEqual({ wav: wav.buffer });
    const [url, options] = fetcher.mock.calls[0];
    expect(url).toBe(baseUrl + "/audio/speech");
    expect(options).toMatchObject({ redirect: "error", method: "POST", headers: { Authorization: "Bearer test-only" } });
    expect(JSON.parse(options.body)).toEqual({ voice: "sam", model: "my-tts", input: "Hello", response_format: "wav" });
  });

  it("fails closed on an error, HTML, invalid or oversized audio", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(new Response("private error", { status: 403 }))
      .mockResolvedValueOnce(Response.json({ error: "bad" }))
      .mockResolvedValueOnce(new Response(new Uint8Array(1024 * 1024 + 1)));
    vi.stubGlobal("fetch", fetcher);
    const req = { action: "speech" as const, baseUrl, voice: "v", input: "Hello" };
    await expect(requestLocalSpeech(req)).rejects.toThrow("HTTP 403");
    await expect(requestLocalSpeech(req)).rejects.toThrow("WAV");
    await expect(requestLocalSpeech({ action: "voices", baseUrl })).rejects.toThrow("too large");
  });
});
