import { expect, test } from "@playwright/test";
import { FIXTURE_PATH } from "./global-setup";
import { importInput } from "./helpers";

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
    const api = (window as any).__openreelE2E;
    api.aiConnection.getState().configure({ provider: "compatible", model: "fixture", baseUrl: "https://fixture.invalid/v1" });
    // Hold the real importer at its entry point. No timers or network speed assumptions.
    const importMedia = api.project.getState().importMedia;
    const gate = new Promise<void>(resolve => window.addEventListener("resume-import", () => resolve(), { once: true }));
    api.project.setState({ importMedia: async (...args: unknown[]) => { await gate; return importMedia(...args); } });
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
