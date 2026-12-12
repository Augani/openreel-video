import type { JsonRpcMessage, McpToolDef } from "../main/mcp/core";

type Poster = (message: JsonRpcMessage) => Promise<unknown>;
const tools: McpToolDef[] = [
  {
    name: "search_editor_tools",
    description: "Search all OpenReel tools by words. Returns ranked names, summaries and safety flags. Search an exact name for its full inputSchema. Use offset to page. Empty query browses all.",
    inputSchema: {
      type: "object", properties: { query: { type: "string", maxLength: 200 }, offset: { type: "integer", minimum: 0 } },
      required: ["query"], additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "run_editor_tool",
    description: "Call one OpenReel tool by exact name with argumentsJson containing a JSON object matching its inputSchema. This can edit, delete, import or export. Respect the user's scope and the tool's safety flags.",
    inputSchema: {
      type: "object", properties: { name: { type: "string" }, argumentsJson: { type: "string" } },
      required: ["name", "argumentsJson"], additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  },
];

function search(catalog: McpToolDef[], query: string, offset: number) {
  const exact = catalog.find(tool => tool.name === query);
  if (exact) return exact;
  const words = query.toLowerCase().split(/[\s_-]+/).filter(Boolean);
  const matches = catalog.map(tool => {
    const name = tool.name.split("_");
    const description = (tool.title + " " + tool.description).toLowerCase();
    const score = words.reduce((n, word) => n + (name.includes(word) ? 10 : tool.name.includes(word) ? 5 : description.includes(word) ? 1 : 0), 0);
    return { tool, score };
  }).filter(entry => !words.length || entry.score).sort((a, b) => b.score - a.score);
  return {
    total: matches.length, offset,
    tools: matches.slice(offset, offset + 12).map(({ tool }) => ({
      name: tool.name, description: tool.description.slice(0, 160), readOnly: tool.annotations?.readOnlyHint,
      destructive: tool.annotations?.destructiveHint, expensive: tool._meta?.["openreel/expensive"],
    })),
  };
}

/** An opt-in two-function interface for small context windows. Forward the
 * original tool name to the server so all confirmation and path checks run. */
export function compactPoster(post: Poster): Poster {
  let cache: McpToolDef[] | undefined;
  return async message => {
    const { id, method, params } = message;
    const reply = (result: unknown) => ({ jsonrpc: "2.0", id, result });
    const error = (text: string) => reply({ isError: true, content: [{ type: "text", text }] });
    if (method === "initialize") {
      cache = undefined;
      const response = await post(message) as { result?: { instructions?: string } } | null;
      if (response?.result) response.result.instructions = [
        "Use search_editor_tools to find names, then search the exact name for its schema.",
        "Use run_editor_tool with that name and JSON-encoded arguments. Start with get_app_state.",
        "Inspect edits with inspect_frames. A confirmation refusal must be resolved by the user.",
      ].join(" ");
      return response;
    }
    if (method === "tools/list") return reply({ tools });
    if (method !== "tools/call") return post(message);
    const args = params?.arguments as Record<string, unknown> | undefined;
    if (params?.name === "search_editor_tools") {
      const query = args?.query, offset = args?.offset ?? 0;
      if (typeof query !== "string" || query.length > 200 || typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0) {
        return error("Provide a short search query and a non-negative integer offset.");
      }
      if (!cache) {
        const response = await post({ jsonrpc: "2.0", id, method: "tools/list" }) as { result?: { tools?: McpToolDef[] } };
        if (!Array.isArray(response?.result?.tools)) return response;
        cache = response.result.tools;
      }
      const data = search(cache, query.trim(), offset);
      return reply({ content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data });
    }
    if (params?.name !== "run_editor_tool" || typeof args?.name !== "string" || typeof args.argumentsJson !== "string") {
      return error("Use search_editor_tools or run_editor_tool with name and argumentsJson.");
    }
    let parsed: unknown;
    try { parsed = JSON.parse(args.argumentsJson); } catch { return error("Invalid argumentsJson."); }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return error("argumentsJson must encode an object.");
    return post({ ...message, params: { name: args.name, arguments: parsed } });
  };
}
