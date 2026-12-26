import { describe, expect, it } from "vitest";
import type { Submission } from "@openreel/fxpkg";
import app from "../index";
import { getStore } from "./store";
import type { Bindings } from "./types";

// Exercise the R2 store's real index and object reads in memory.
function bucket(): R2Bucket {
  const objects = new Map<string, string>();
  return {
    async put(key: string, value: string) { objects.set(key, value); },
    async get(key: string) {
      const value = objects.get(key);
      return value === undefined ? null : { json: async () => JSON.parse(value) };
    },
  } as unknown as R2Bucket;
}

function submission(id: string, creatorId: string, state: Submission["state"]): Submission {
  return {
    id, creatorId, state, draftId: "draft-" + id, fxpkgUri: "fxpkg/" + id,
    reviewerNotes: "notes for " + id, validatorLog: { id },
    createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z",
  };
}

describe("GET /v1/submissions", () => {
  it("requires an identity", async () => {
    const response = await app.request("/v1/submissions", {}, { ENVIRONMENT: "test" });
    expect(response.status).toBe(401);
  });

  it.each(["memory", "R2"])("lists only the caller's submissions with and without a state filter (%s)", async (backend) => {
    const env = { ENVIRONMENT: "test", ASSETS_BUCKET: backend === "R2" ? bucket() : undefined } as Bindings;
    const store = getStore(env);
    const pending = submission("one", "alice", "human_review");
    const feedback = submission("two", "alice", "creator_feedback");
    const other = submission("three", "bob", "human_review");
    for (const row of [pending, other, feedback]) await store.putSubmission(row);

    async function list(creator: string, query = "") {
      const headers = { "X-User-Id": "account-" + creator, "X-Creator-Id": creator };
      const response = await app.request("/v1/submissions" + query, { headers }, env);
      expect(response.status).toBe(200);
      return response.json();
    }

    expect(await list("alice")).toEqual({ submissions: [pending, feedback] });
    expect(await list("alice", "?state=human_review&creatorId=bob")).toEqual({ submissions: [pending] });
    expect(await list("bob")).toEqual({ submissions: [other] });
    expect(await list("bob", "?state=creator_feedback")).toEqual({ submissions: [] });
    expect(await list("charlie")).toEqual({ submissions: [] });
  });
});
