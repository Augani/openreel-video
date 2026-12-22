import { describe, expect, it, vi } from "vitest";
import { proxyArgsSchema } from "../src/shared/ipc-contract";
import { proxyAnchors } from "../src/main/sidecar/proxy-anchors";

const jpeg = Buffer.concat([Buffer.from([255, 216]), Buffer.from("\r\n--ffmpeg\r\n"), Buffer.from([255, 217])]);
const part = Buffer.concat([
  Buffer.from(`--ffmpeg\r\nContent-type: image/jpeg\r\nContent-length: ${jpeg.length}\r\n\r\n`), jpeg, Buffer.from("\r\n"),
]);

describe("proxy anchors", () => {
  it("accepts any stream split and sends only the JPEG bytes", () => {
    for (let i = 0; i <= part.length; i++) {
      const send = vi.fn();
      const { push } = proxyAnchors(30, send);
      push(part.subarray(0, i));
      push(Buffer.concat([part.subarray(i), part]));
      expect(send.mock.calls.map(([time, bytes]) => [time, Buffer.from(bytes)])).toEqual([[0, jpeg], [0.5, jpeg]]);
    }
  });

  it("spreads a bounded number of thumbnails over long sources", () => {
    const send = vi.fn();
    const { args, push } = proxyAnchors(120, send);
    expect(args.join(" ")).toContain("fps=1000/800");
    expect(args.slice(-3)).toEqual(["-f", "mpjpeg", "pipe:1"]);
    for (let i = 0; i < 200; i++) push(part);
    expect(send).toHaveBeenCalledTimes(150);
    expect(send.mock.calls[149][0]).toBe(119.2);
  });

  it("gives up without throwing or retaining unbounded input on invalid data or a closed editor", () => {
    for (const data of [Buffer.alloc(1024), Buffer.from("Content-length: 999999\r\n\r\n"), Buffer.from("Content-length: 4\r\n\r\nxxxx")]) {
      const send = vi.fn();
      const { push } = proxyAnchors(30, send);
      push(data);
      push(part);
      expect(send).not.toHaveBeenCalled();
    }
    const closed = vi.fn(() => { throw new Error("frame gone"); });
    const { push } = proxyAnchors(30, closed);
    push(part);
    push(part);
    expect(closed).toHaveBeenCalledOnce();
  });

  it("validates the optional subscription without changing standard proxy requests", () => {
    const request = { srcPath: "input.mov", preset: "medium" };
    expect(proxyArgsSchema.parse(request)).toEqual(request);
    const id = "c885d9d6-8db6-4b42-9379-0ef4cc047871";
    expect(proxyArgsSchema.safeParse({ ...request, jobId: id, anchorDuration: 3.5 }).success).toBe(true);
    for (const duration of [-1, 0, Infinity, ";bad"]) {
      expect(proxyArgsSchema.safeParse({ ...request, jobId: id, anchorDuration: duration }).success).toBe(false);
    }
    expect(proxyArgsSchema.safeParse({ ...request, jobId: "bad", anchorDuration: 3 }).success).toBe(false);
  });
});
