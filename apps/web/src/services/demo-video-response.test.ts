import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { onRequest } from "./demo-video-response";

const bytes = Uint8Array.from({ length: 12 }, (_, i) => i);

async function request(
  range: string | null,
  options: { method?: string; length?: boolean; etag?: string; type?: string; status?: number } = {},
) {
  const method = options.method ?? "GET";
  const headers = new Headers();
  if (range) headers.set("Range", range);
  if (options.etag) headers.set("If-Range", options.etag);
  const source = new Headers({ "Content-Type": options.type ?? "video/mp4", ETag: '"demo"' });
  if (options.length !== false) source.set("Content-Length", String(bytes.length));
  const cancel = vi.fn();
  let cursor = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (cursor === bytes.length) return controller.close();
      controller.enqueue(bytes.slice(cursor, cursor + 3));
      cursor += 3;
    },
    cancel,
  });
  const asset = new Response(method === "HEAD" ? null : stream, {
    headers: source,
    status: options.status ?? 200,
  });
  const input = new Request("https://editor.invalid/demos/vertical.mp4", { method, headers });
  const pending: Promise<void>[] = [];
  const response = await onRequest({
    request: input,
    next: async () => asset,
    waitUntil: (p) => pending.push(p),
  });
  const body = new Uint8Array(await response.arrayBuffer());
  await Promise.all(pending);
  return { asset, body, response, cancel };
}

describe("Pages gallery playback", () => {
  beforeEach(() => {
    // jsdom's Headers is not the implementation used by Node's Request and Response.
    vi.stubGlobal("Headers", new Response().headers.constructor);
    vi.stubGlobal("FixedLengthStream", class extends TransformStream {
      constructor(length: number) {
        let sent = 0;
        super({
          transform(chunk: Uint8Array, controller) {
            sent += chunk.byteLength;
            controller.enqueue(chunk);
          },
          flush() { expect(sent).toBe(length); },
        });
      }
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    ["bytes=0-1", 0, 1],
    ["bytes=2-8", 2, 8],
    ["bytes=6-", 6, 11],
    ["bytes=9-30", 9, 11],
    ["bytes=-3", 9, 11],
    ["bytes=-40", 0, 11],
    ["bytes=0-", 0, 11],
  ] as const)("returns the exact span for %s with and without a known size", async (range, first, last) => {
    for (const length of [true, false]) {
      const { response, body } = await request(range, { length, etag: '"demo"' });
      expect(response.status).toBe(206);
      expect(response.headers.get("Content-Range")).toBe(`bytes ${first}-${last}/12`);
      expect(response.headers.get("Accept-Ranges")).toBe("bytes");
      expect(response.headers.get("ETag")).toBe('"demo"');
      expect(body).toEqual(bytes.slice(first, last + 1));
    }
  });

  it("stops reading after a two-byte browser probe", async () => {
    expect((await request("bytes=0-1")).cancel).toHaveBeenCalledOnce();
  });

  it.each(["bytes=12-", "bytes=7-5", "bytes=-0"])("rejects unsatisfiable %s", async (range) => {
    const { response, body } = await request(range);
    expect(response.status).toBe(416);
    expect(response.headers.get("Content-Range")).toBe("bytes */12");
    expect(body.length).toBe(0);
  });

  it.each([null, "bytes=-", "bytes=1-3,5-7", "other=1-2"])("preserves the full file for %s", async (range) => {
    const { response, body } = await request(range);
    expect(response.status).toBe(200);
    expect(body).toEqual(bytes);
  });

  it("preserves HEAD metadata and ignores stale If-Range validators", async () => {
    const { response, body } = await request("bytes=4-7", { method: "HEAD" });
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Length")).toBe("12");
    expect(body.length).toBe(0);
    expect((await request("bytes=4-7", { etag: '"old"' })).body).toEqual(bytes);
  });

  it("leaves native range responses, errors and non-media assets alone", async () => {
    for (const options of [{ status: 206 }, { status: 404 }, { type: "text/html" }]) {
      const { response, asset } = await request("bytes=0-1", options);
      expect(response).toBe(asset);
    }
  });
});
