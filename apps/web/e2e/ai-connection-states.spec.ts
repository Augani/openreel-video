import { expect, test } from "@playwright/test";
import type { useChatStore } from "../src/stores/chat-store";
import type { useAIConnectionStore } from "../src/stores/ai-connection-store";
import type { useProjectStore } from "../src/stores/project-store";
import type { useSettingsStore } from "../src/stores/settings-store";
import { FIXTURE_PATH } from "./global-setup";
import { importInput } from "./helpers";

interface AgentWindow {
  __openreelE2E: {
    aiConnection: typeof useAIConnectionStore;
    chat: typeof useChatStore;
    project: typeof useProjectStore;
    settings: typeof useSettingsStore;
  };
}

/**
 * AI surfaces must tell the truth about their connection: with nothing connected the assistant
 * and the Generate panel say so, grey the status dot and disable what cannot work. A stale
 * "configured" list (key never stored in this browser) must not make Generate look ready.
 */
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    try {
      localStorage.setItem("openreel-onboarding-complete", "true");
      localStorage.setItem("openreel-mograph-tour-complete", "true");
      // A stale list: claims a KieAI key exists although secure storage holds none.
      localStorage.setItem("openreel-settings", JSON.stringify({ state: { configuredServices: ["kie-ai"] }, version: 7 }));
    } catch {
      /* storage unavailable */
    }
  });
  await page.goto("/");
  await page.getByRole("button", { name: /Horizontal/ }).click();
  await page.locator('canvas[aria-label^="Program frame"]').waitFor({ timeout: 60_000 });
});

test("assistant header and composer reflect that no model is connected", async ({ page }) => {
  await page.getByRole("button", { name: "AI Editor chat" }).first().click();
  const pill = page.getByRole("button", { name: "No model connected" });
  await expect(pill).toBeVisible();
  await expect(pill.locator(".workspace-status-dot")).not.toHaveClass(/is-ready/);
  await expect(page.getByRole("button", { name: "Add captions" })).toBeDisabled();
  await page.getByLabel("AI edit request").fill("Add captions");
  const send = page.getByRole("button", { name: "Send" });
  await expect(send).toBeDisabled();
  await expect(send).toHaveAttribute("title", "Connect a model to send");
});

test("Generate does not trust a stale key list and explains the disabled button", async ({ page }) => {
  await page.getByRole("button", { name: "AI Generate" }).first().click();
  await page.getByLabel("Generation prompt").fill("Aerial shot of a market at golden hour");
  const trigger = page.getByRole("button", { name: "Generation model and settings" });
  await expect(trigger).toContainText("Add a key to generate");
  await expect(trigger.locator(".workspace-status-dot")).not.toHaveClass(/is-ready/);
  await expect(page.getByRole("button", { name: /^Generate \d variations?$/ })).toBeDisabled();
  await expect(page.getByText("Add your KieAI API key to generate.")).toBeVisible();
  for (const style of ["Cinematic", "Photo", "Documentary", "Illustration"]) {
    await expect(page.getByRole("button", { name: style, exact: true }).locator("svg")).toHaveCount(1);
  }
});

test("a first AI edit waits for an import, supports Stop and sends the draft once", async ({ page }) => {
  await page.evaluate(() => {
    const api = (window as unknown as AgentWindow).__openreelE2E;
    api.aiConnection.getState().configure({ provider: "compatible", model: "fixture", baseUrl: "https://fixture.invalid/v1" });
    // Hold the real importer at its entry point. No timers or network speed assumptions.
    const importMedia = api.project.getState().importMedia;
    const gate = new Promise<void>(resolve => window.addEventListener("resume-import", () => resolve(), { once: true }));
    api.project.setState({ importMedia: async (...args: Parameters<typeof importMedia>) => { await gate; return importMedia(...args); } });
  });
  let requests = 0;
  let files: string[] = [];
  await page.route("https://fixture.invalid/v1/chat/completions", async route => {
    const { messages } = route.request().postDataJSON();
    if (++requests === 2) files = JSON.parse(messages.at(-1).content).data.map((item: { name: string }) => item.name);
    const message = requests === 1 ? { role: "assistant", content: null, tool_calls: [{
      id: "media", type: "function", function: { name: "list_media", arguments: "{}" },
    }] } : { role: "assistant", content: "Media checked." };
    await route.fulfill({ json: { choices: [{ message, finish_reason: requests === 1 ? "tool_calls" : "stop" }] } });
  });

  await importInput(page).setInputFiles(FIXTURE_PATH);
  await expect(page.getByText(/Importing three-scenes\.mp4/)).toBeVisible();
  await page.getByRole("button", { name: "AI Editor chat" }).first().click();
  const draft = page.getByLabel("AI edit request");
  const waiting = page.getByText("Waiting for media imports…");
  await draft.fill("Check the imported video.");
  await draft.press("Enter");
  await expect(waiting).toBeVisible();
  await page.locator(".workspace-chat-composer").getByRole("button", { name: "Stop", exact: true }).click();
  await expect(waiting).toBeHidden();
  await expect(draft).toHaveValue("Check the imported video.");

  await draft.press("Enter");
  await draft.press("Enter");
  await expect(waiting).toBeVisible();
  expect(requests).toBe(0);
  await page.evaluate(() => window.dispatchEvent(new Event("resume-import")));
  await expect(page.getByText("Media checked.", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(draft).toHaveValue("");
  expect(files).toEqual(["three-scenes.mp4"]);
  expect(requests).toBe(2);
});

test("a long edit waits for explicit approval, supports discard, and commits once", async ({ page }) => {
  await page.evaluate(() => {
    const api = (window as unknown as AgentWindow).__openreelE2E;
    api.aiConnection.getState().configure({ provider: "compatible", model: "fixture", baseUrl: "https://fixture.invalid/v1" });
    api.settings.setState({ agentAutoConfirm: true });
  });
  const markers = () => page.evaluate(() =>
    (window as unknown as AgentWindow).__openreelE2E.project.getState().project.timeline.markers.map(m => m.label));
  const original = await markers();
  let steps = 0;
  let finished = 0;
  await page.route("https://fixture.invalid/v1/chat/completions", async route => {
    const { messages } = route.request().postDataJSON();
    steps++;
    const first = steps === 1;
    const done = steps === 13;
    if (done) finished = messages.filter((m: { role: string }) => m.role === "tool").length;
    const message = done ? { role: "assistant", content: "Sequence complete." } : {
      role: "assistant", content: null, tool_calls: [{
        id: "step" + steps, type: "function",
        function: first
          ? { name: "add_marker", arguments: JSON.stringify({ time: 0, label: "Cut here", color: "#ff0033" }) }
          : { name: "list_tracks", arguments: "{}" },
      }],
    };
    await route.fulfill({ json: { choices: [{ message, finish_reason: done ? "stop" : "tool_calls" }] } });
  });

  await page.getByRole("button", { name: "AI Editor chat" }).first().click();
  const input = page.getByLabel("AI edit request");
  const prompt = page.getByRole("region", { name: "Draft paused" });
  for (const decision of ["Discard draft", "Continue editing"]) {
    steps = 0;
    await input.fill("Place one marker, then check every track.");
    await input.press("Enter");
    await expect(prompt).toBeVisible({ timeout: 30_000 });
    await expect(prompt).toContainText("12 model steps");
    await expect(prompt).toContainText("provider may charge");
    await expect(prompt.getByRole("img")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Add marker Draft", exact: true })).toBeVisible();
    expect(await markers()).toEqual(original);
    expect(steps).toBe(12);
    await prompt.getByRole("button", { name: decision }).click();
    await expect(prompt).toBeHidden();
    if (decision === "Discard draft") {
      await expect(page.getByText("Cancelled. Pending edits were discarded.", { exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "Add marker Discarded", exact: true }).first()).toBeVisible();
      expect(steps).toBe(12);
      expect(await markers()).toEqual(original);
    }
  }
  await expect(page.getByText("Sequence complete.", { exact: true })).toBeVisible();
  expect(steps).toBe(13);
  expect(finished).toBe(12);
  expect(await markers()).toEqual([...original, "Cut here"]);
  const undo = page.getByRole("button", { name: /Undo all edits in the last AI turn/i });
  await undo.click();
  await expect(undo).toBeDisabled();
  expect(await markers()).toEqual(original);

  // A same-ID reload replaces the executor without changing the chat route.
  steps = 0;
  await input.fill("Check the timeline again.");
  await input.press("Enter");
  await expect(prompt).toBeVisible();
  await page.evaluate(() => {
    const { project } = (window as unknown as AgentWindow).__openreelE2E;
    project.getState().loadProject(project.getState().getFullProject());
  });
  await expect.poll(() => page.evaluate(() =>
    (window as unknown as AgentWindow).__openreelE2E.chat.getState().status)).toBe("idle");
  await expect(prompt).toBeHidden();
  expect(steps).toBe(12);
  expect(await markers()).toEqual(original);
});
