import { expect, test } from "@playwright/test";
import type { PendingKieAITask } from "../src/stores/kieai-store";
import type { useProjectStore } from "../src/stores/project-store";
import { press, undo } from "./helpers";

interface TestWindow {
  __openreelE2E: { project: typeof useProjectStore };
}

// Exercise the real dynamic import and its retry, without a service worker
// satisfying the request or taking ownership of the network failure.
test.use({ serviceWorkers: "block" });

for (const retry of ["button", "reconnect"] as const) {
  test(`an unavailable generation poller leaves the timeline editable and resumes by ${retry}`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    let providerRequests = 0;
    await page.route(/^https:\/\/(api\.kie\.ai|kieai\.redpandaai\.co)\//, (route) => {
      providerRequests++;
      return route.abort();
    });
    let requests = 0;
    await page.route(/\/KieAIPollerHost(?:-[\w-]+\.js|\.tsx)(?:\?.*)?$/, (route) =>
      ++requests === 1 ? route.abort("failed") : route.continue(),
    );
    // A failed job still needs its placeholder restored. It must never
    // contact a provider or resubmit the original request.
    const task: PendingKieAITask = {
      taskId: "pending-image", mediaId: "target", projectId: "origin",
      suggestedName: "result.png", type: "image", createdAt: Date.now(),
      retries: 10, failed: true, restorePlaceholder: true,
    };
    await page.addInitScript((receipt) => {
      localStorage.setItem("openreel-onboarding-complete", "true");
      localStorage.setItem("openreel-mograph-tour-complete", "true");
      localStorage.setItem("kieai-pending-tasks", JSON.stringify({ version: 0, state: { tasks: [receipt] } }));
    }, task);
    await page.goto("/");
    await page.getByRole("button", { name: "Create Horizontal project" }).click();
    const timeline = page.locator("[data-timeline-ruler]").first();
    await expect(timeline).toBeVisible({ timeout: 60_000 });
    expect(requests).toBe(0);

    await page.evaluate((id) => {
      const store = (window as unknown as TestWindow).__openreelE2E.project;
      store.setState(({ project }) => ({ project: { ...project, id } }));
    }, task.projectId);
    const warning = page.getByRole("status").filter({ hasText: "KieAI could not load." });
    await expect(warning).toBeVisible();
    expect(requests).toBe(1);
    const marker = page.getByTestId("ruler-marker").first();
    await press(page, "m");
    await expect(marker).toBeAttached();
    if (retry === "button") {
      await warning.getByRole("button", { name: "Retry" }).click();
    } else {
      await warning.getByRole("button", { name: "Dismiss" }).click();
      await expect(warning).toBeHidden();
      await page.evaluate(() => window.dispatchEvent(new Event("online")));
    }

    await expect(warning).toBeHidden();
    await expect.poll(() => page.evaluate(() => {
      const store = (window as unknown as TestWindow).__openreelE2E.project;
      return store.getState().project.mediaLibrary.items.map((item) => item.kieaiTaskId);
    })).toEqual([task.taskId]);
    expect(requests).toBe(2);
    await expect(marker).toBeAttached();
    await undo(page);
    await expect(marker).not.toBeAttached();
    await expect(timeline).toBeVisible();
    expect(providerRequests).toBe(0);
    expect(errors).toEqual([]);
  });
}
