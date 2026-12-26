// Pages may serve the entire static file even when the browser requests a
// single range. Limit this handler to the two MP4 routes in functions/demos.
interface DemoRequest {
  request: Request;
  next(): Promise<Response>;
  waitUntil(work: Promise<void>): void;
}

// Workers derives Content-Length from the response body, ignoring a header
// set by hand. Stream just the requested span with backpressure.
declare const FixedLengthStream: new (length: number) => TransformStream<Uint8Array, Uint8Array>;

async function copyRange(
  body: ReadableStream<Uint8Array>,
  output: WritableStream<Uint8Array>,
  from: number,
  to: number,
) {
  const reader = body.getReader();
  const writer = output.getWriter();
  let offset = 0;
  try {
    while (offset <= to) {
      const { value, done } = await reader.read();
      if (done) throw new Error("Incomplete demo video");
      const next = offset + value.length;
      if (next > from) {
        await writer.write(value.subarray(Math.max(from - offset, 0), to - offset + 1));
      }
      offset = next;
    }
    await writer.close();
  } catch (error) {
    await writer.abort(error).catch(() => undefined);
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

export async function onRequest(context: DemoRequest): Promise<Response> {
  const { request } = context;
  const asset = await context.next();
  if (
    !["GET", "HEAD"].includes(request.method) ||
    asset.status !== 200 ||
    asset.headers.get("Content-Type")?.split(";")[0] !== "video/mp4" ||
    asset.headers.has("Content-Encoding")
  ) return asset;

  const headers = new Headers(asset.headers);
  headers.set("Accept-Ranges", "bytes");
  const range = /^bytes=(\d*)-(\d*)$/i.exec(request.headers.get("Range") ?? "");
  const validator = request.headers.get("If-Range");
  if (
    request.method !== "GET" || !asset.body || !range || !(range[1] || range[2]) ||
    (validator && (validator.startsWith("W/") || validator !== headers.get("ETag")))
  ) return new Response(asset.body, { headers });

  // Some Pages responses omit the length. Only in that case do we need to
  // measure the asset before reporting its complete size in Content-Range.
  const length = Number(headers.get("Content-Length"));
  const buffer = Number.isSafeInteger(length) && length > 0 ? null : await asset.arrayBuffer();
  const size = buffer?.byteLength ?? length;
  const from = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
  const to = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
  headers.delete("Content-Length");
  if (from > to || from >= size) {
    if (!buffer) context.waitUntil(asset.body.cancel());
    headers.set("Content-Range", `bytes */${size}`);
    return new Response(null, { status: 416, headers });
  }

  headers.set("Content-Range", `bytes ${from}-${to}/${size}`);
  const init = { headers, status: 206 };
  if (buffer) return new Response(new Uint8Array(buffer, from, to - from + 1), init);
  if (from === 0 && to === size - 1) return new Response(asset.body, init);
  const span = new FixedLengthStream(to - from + 1);
  context.waitUntil(copyRange(asset.body, span.writable, from, to));
  return new Response(span.readable, init);
}
