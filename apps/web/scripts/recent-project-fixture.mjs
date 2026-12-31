/* global localStorage, indexedDB */
export async function seedProjects(page, count, slots = 3, sizeKiB = 256) {
  await page.evaluate(async ({ count, slots, sizeKiB }) => {
    localStorage.setItem("openreel-onboarding-complete", "true");
    localStorage.setItem("openreel-mograph-tour-complete", "true");
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open("openreel-autosave", 1);
      request.onupgradeneeded = () => {
        const store = request.result.createObjectStore("autosaves", { keyPath: "id" });
        for (const key of ["projectId", "timestamp", "slot"]) store.createIndex(key, key);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    // Synthetic snapshots only. Recent projects reads the envelope and never
    // needs to decode media or restore this timeline to show the project name.
    const clips = Array.from({ length: Math.floor(1200 * sizeKiB / 256) }, (_, i) => ({
      id: "clip-" + i, source: "media-" + (i % 17), startTime: i * 5, duration: 5,
      transform: { x: i % 100, y: 10, rotation: 0, scale: 1 }, effects: [],
    }));
    const data = JSON.stringify({ timeline: { tracks: [{ clips }] } }).padEnd(sizeKiB * 1024, " ");
    if (data.length !== sizeKiB * 1024) throw new Error("Unexpected snapshot size");
    for (let start = 0; start < count; start += 20) {
      await new Promise((resolve, reject) => {
        const tx = db.transaction("autosaves", "readwrite");
        tx.oncomplete = resolve;
        tx.onabort = () => reject(tx.error);
        for (let i = start; i < Math.min(start + 20, count); ++i) {
          const projectId = "project-" + Math.floor(i / slots), slot = i % slots;
          tx.objectStore("autosaves").put({
            id: projectId + "-slot-" + slot, projectId, projectName: "Edit " + i,
            slot, timestamp: 1796418000000 + i, data,
          });
        }
      });
    }
    db.close();
  }, { count, slots, sizeKiB });
}
