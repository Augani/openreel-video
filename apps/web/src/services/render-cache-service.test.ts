import { expect, it, vi } from "vitest";
import { IdleRenderScheduler } from "@openreel/core";
import { useProjectStore } from "../stores/project-store";
import { useTimelineStore } from "../stores/timeline-store";
import { renderCacheService } from "./render-cache-service";

it("reports zoom and both scroll axes to the idle renderer only while the service is running", async () => {
  useProjectStore.getState().createNewProject("Idle render navigation");
  const timeline = useTimelineStore.getState();
  const moved = vi.spyOn(IdleRenderScheduler.prototype, "notifyViewportChange");
  try {
    // Exercise the in-memory backend. The test environment's IndexedDB stub never fires onsuccess.
    vi.stubGlobal("indexedDB", undefined);
    renderCacheService.ensureStarted();
    await renderCacheService.whenReady();
    moved.mockClear();
    timeline.setScrollX(timeline.scrollX + 100);
    timeline.setScrollY(timeline.scrollY + 40);
    timeline.setZoom(timeline.pixelsPerSecond === 120 ? 80 : 120);
    expect(moved).toHaveBeenCalledTimes(3);

    timeline.setScrollX(timeline.scrollX + 100);
    renderCacheService.dispose();
    timeline.setScrollY(timeline.scrollY + 80);
    expect(moved).toHaveBeenCalledTimes(3);
  } finally {
    moved.mockRestore();
    renderCacheService.dispose();
    vi.unstubAllGlobals();
    useTimelineStore.setState(timeline);
  }
});
