import { describe, expect, it, vi } from "vitest";
import { collectProxyFragments, proxyFragments } from "../src/main/sidecar/proxy-fragments";
import { buildProxyArgs } from "../src/main/sidecar/media-job";

function box(name: string, size = 12) {
  const data = Buffer.alloc(size, 0x19);
  data.writeUInt32BE(size);
  data.write(name, 4, "latin1");
  return data;
}
const header = Buffer.concat([box("ftyp"), box("moov")]);
const frame = Buffer.concat([box("moof"), box("mdat", 35)]);
const first = Buffer.concat([header, frame]);

describe("preview video fragments", () => {
  it("only forwards whole groups, with the initialization header exactly once", () => {
    const all = Buffer.concat([first, frame, frame.subarray(0, -1)]);
    for (let i = 0; i <= all.length; i++) {
      const received: Buffer[] = [];
      const push = collectProxyFragments(part => received.push(Buffer.from(part)));
      push(all.subarray(0, i));
      push(all.subarray(i));
      expect(received).toEqual([first, frame]);
    }
  });

  it("handles byte-by-byte delivery and guards the aggregate count", () => {
    const send = vi.fn();
    const push = collectProxyFragments(send);
    for (const byte of first) push(Buffer.of(byte));
    expect(Buffer.from(send.mock.calls[0][0])).toEqual(first);
    for (let i = 1; i < 179; i++) expect(push(frame)).toBe(true);
    expect(push(frame)).toBe(false);
    expect(push(frame)).toBe(false);
    expect(send).toHaveBeenCalledTimes(180);
  });

  it("stops before accepting a box beyond the remaining byte budget", () => {
    const send = vi.fn();
    const push = collectProxyFragments(send);
    const size = box("mdat");
    size.writeUInt32BE(12 * 1024 * 1024 - first.length);
    expect(push(first)).toBe(true);
    expect(push(box("moof"))).toBe(true);
    expect(push(size)).toBe(false);
    expect(send).toHaveBeenCalledOnce();
  });

  it("stops on unexpected box order, truncated headers, unsafe lengths or a closed editor", () => {
    for (const bad of [
      box("mdat"), box("uuid"),
      ...[0, 1, 7, 8, 12 * 1024 * 1024 + 1, 0xffffffff].map(n => {
        const data = box("ftyp");
        data.writeUInt32BE(n);
        return data;
      }),
    ]) {
      const send = vi.fn();
      const push = collectProxyFragments(send);
      push(bad);
      push(first);
      expect(send).not.toHaveBeenCalled();
    }
    const send = vi.fn(() => { throw new Error("detached"); });
    const push = collectProxyFragments(send);
    push(Buffer.concat([first, frame]));
    push(frame);
    expect(send).toHaveBeenCalledOnce();
  });

  it.skipIf(process.platform === "win32")("keeps input and directory names out of tee syntax", () => {
    const source = "/tmp/phone|'[extra]:\\.mov";
    const dir = "/tmp/[extra]|root";
    const name = "openreel-06595bca-5fb9-491f-9bf5-ee7ecb5a5e6a.mp4";
    const path = dir + "/" + name;
    const job = proxyFragments(source, path, vi.fn())!;
    const args = buildProxyArgs(source, path, "medium", "libx264", false, job);
    expect(job.cwd).toBe(dir);
    expect(args[args.indexOf("-i") + 1]).toBe(source);
    expect(args.at(-1)).toBe(job.output);
    expect(job.output.split("|")).toHaveLength(2);
    expect(job.output).toContain("]" + name + "|");
    expect(job.output).not.toContain(dir);
    expect(job.output).not.toContain(source);
    expect(args.join(" ")).toContain("-fps_mode vfr");
    for (const invalid of ["a.mp4", path + "|out.mp4", path.replace("06595bca", "[extra]|")]) {
      expect(proxyFragments(source, invalid, vi.fn())).toBeUndefined();
    }
    expect(proxyFragments("camera.mov", path, vi.fn())).toBeUndefined();
  });
});
