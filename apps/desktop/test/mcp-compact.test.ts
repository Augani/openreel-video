import { describe, expect, it, vi } from "vitest";
import { compactPoster } from "../src/mcp-shim/compact";
import type { JsonRpcMessage } from "../src/main/mcp/core";

const call = (name: string, args: object) => ({ id: 7, method: "tools/call", params: { name, arguments: args } });
describe("compact MCP shim", () => {
  it("advertises two tools and looks up exact schemas with a single catalogue read", async () => {
    const tool = { name: "inspect_frames", description: "Review shots", inputSchema: { type: "object" } };
    const upstream = vi.fn(async () => ({ result: { tools: [tool] } }));
    const post = compactPoster(upstream);
    expect(await post({ id: 2, method: "tools/list" })).toMatchObject({ result: { tools: [
      { name: "search_editor_tools" }, { name: "run_editor_tool", annotations: { destructiveHint: true } },
    ] } });
    expect(await post(call("search_editor_tools", { query: "shots" }))).toMatchObject({ result: { structuredContent: { total: 1 } } });
    expect(await post(call("search_editor_tools", { query: "inspect_frames" }))).toMatchObject({ result: { structuredContent: tool } });
    expect(upstream).toHaveBeenCalledTimes(1);
  });
  it("forwards the actual name and preserves image blocks and policy refusals", async () => {
    const upstream = vi.fn(async (message: JsonRpcMessage) => message.params?.name === "inspect_frames"
      ? { result: { content: [{ type: "image", data: "abc" }] } }
      : { result: { isError: true, content: [{ type: "text", text: "CONFIRMATION_REQUIRED" }] } });
    const post = compactPoster(upstream);
    const run = (name: string, argumentsJson: string) => post(call("run_editor_tool", { name, argumentsJson }));
    expect(await run("inspect_frames", '{"times":[1]}')).toMatchObject({ result: { content: [{ type: "image" }] } });
    expect(upstream).toHaveBeenCalledWith(call("inspect_frames", { times: [1] }));
    expect(await run("remove_clip", "{}")).toMatchObject({ result: { isError: true } });
    for (const invalid of ["false", "oops", "[1]"]) expect(await run("remove_clip", invalid)).toMatchObject({ result: { isError: true } });
    expect(upstream).toHaveBeenCalledTimes(2);
  });
});
