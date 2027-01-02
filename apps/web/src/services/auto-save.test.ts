import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IDBCursor, IDBDatabase, IDBFactory, IDBIndex, IDBObjectStore } from "fake-indexeddb";
import type { Project } from "@openreel/core";
import {
  AutoSaveManager,
  serializeProjectForAutoSave,
} from "./auto-save";
import { createEmptyProject } from "../stores/project/project-helpers";
import { cacheProjectPreview } from "./project-preview-cache";

const project = (name: string): Project => ({
  ...createEmptyProject(name),
  id: "project-1",
});

describe("persistent autosave history", () => {
  const tabs: AutoSaveManager[] = [];
  function openTab() {
    const tab = new AutoSaveManager();
    tabs.push(tab);
    return tab;
  }

  beforeEach(() => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    let now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => ++now);
  });

  afterEach(() => {
    for (const tab of tabs.splice(0)) tab.destroy();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("reads only the newest snapshot until an older page is requested", async () => {
    const tab = openTab();
    expect(await tab.getRecoverySummary()).toBeNull();
    for (let n = 0; n < 56; n++) {
      await tab.forceSave({ ...project("Cut " + n), id: "project-" + n });
    }

    const all = vi.spyOn(IDBObjectStore.prototype, "getAll");
    const indexValues = vi.spyOn(IDBIndex.prototype, "getAll");
    const read = vi.spyOn(IDBObjectStore.prototype, "get");
    const summary = (await tab.getRecoverySummary())!;
    expect(summary.total).toBe(56);
    expect(summary.latest.projectName).toBe("Cut 55");
    expect(summary.latest).not.toHaveProperty("data");
    expect(read).toHaveBeenCalledTimes(1);

    const last = await summary.loadOlder(50, 50);
    expect(read).toHaveBeenCalledTimes(6);
    expect(last.map(row => row.projectName)).toEqual(["Cut 4", "Cut 3", "Cut 2", "Cut 1", "Cut 0"]);
    expect((await summary.loadOlder(0, 50))[0].projectName).toBe("Cut 54");
    expect(read).toHaveBeenCalledTimes(56);
    expect(all).not.toHaveBeenCalled();
    expect(indexValues).not.toHaveBeenCalled();
    expect((await tab.recover(last[4].id))?.name).toBe("Cut 0");
  });

  it("keeps undated legacy records and skips slots removed while the dialog was open", async () => {
    const tab = openTab();
    await tab.initialize();
    const db = (tab as unknown as { db: IDBDatabase }).db;
    const legacy = { id: "old", projectId: "old", projectName: "Archive", slot: 0, data: "{}" };
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("autosaves", "readwrite");
      tx.objectStore("autosaves").put(legacy);
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
    expect((await tab.getRecoverySummary())?.latest.projectName).toBe("Archive");
    await tab.forceSave(project("Current"));
    const summary = (await tab.getRecoverySummary())!;
    expect(summary.latest.projectName).toBe("Current");
    expect(summary.total).toBe(2);
    expect((await summary.loadOlder(0, 50))[0].projectName).toBe("Archive");
    await tab.clearProjectSaves("old");
    expect(await summary.loadOlder(0, 50)).toEqual([]);
  });

  it("stops reading history once the requested distinct projects are known", async () => {
    const tab = openTab();
    expect(await tab.getRecentProjectSaves(10)).toEqual([]);
    for (let n = 0; n < 20; n++) {
      for (const version of ["Draft", "Final"]) {
        await tab.forceSave({ ...project(`${version} ${n}`), id: "project-" + n });
      }
    }

    const all = vi.spyOn(IDBObjectStore.prototype, "getAll");
    const indexed = vi.spyOn(IDBIndex.prototype, "getAll");
    const values = vi.spyOn(IDBIndex.prototype, "openCursor");
    const read = vi.spyOn(IDBObjectStore.prototype, "get");
    const steps = vi.spyOn(IDBCursor.prototype, "continue");
    const recent = await tab.getRecentProjectSaves(10);
    expect(recent.map(s => s.projectName)).toEqual(
      Array.from({ length: 10 }, (_, i) => "Final " + (19 - i)),
    );
    expect(recent[0]).not.toHaveProperty("data");
    expect(all).not.toHaveBeenCalled();
    expect(indexed).not.toHaveBeenCalled();
    expect(values).not.toHaveBeenCalled();
    expect(read).toHaveBeenCalledTimes(10);
    expect(steps.mock.calls.length).toBeLessThanOrEqual(20);
    expect((await tab.recover(recent[9].id))?.name).toBe("Final 10");
  });

  it("skips the timestamp scan when each project has only one save", async () => {
    const tab = openTab();
    await tab.forceSave(project("Older"));
    await tab.forceSave({ ...project("Newer"), id: "a-different-project" });
    const index = vi.spyOn(IDBObjectStore.prototype, "index");
    const saves = await tab.getLatestProjectSaves();
    expect(saves.map(s => s.projectName)).toEqual(["Newer", "Older"]);
    expect(index).not.toHaveBeenCalledWith("timestamp");
  });

  it("lists all projects with one snapshot read each and returns usable save IDs after rotation", async () => {
    const tab = openTab();
    expect(await tab.getLatestProjectSaves()).toEqual([]);
    for (let n = 0; n < 13; ++n) {
      for (const cut of ["Assembly", "Rough", "Final"]) {
        await tab.forceSave({ ...project(`${cut} ${n}`), id: "p" + n });
      }
    }
    const all = vi.spyOn(IDBObjectStore.prototype, "getAll");
    const indexed = vi.spyOn(IDBIndex.prototype, "getAll");
    const values = vi.spyOn(IDBIndex.prototype, "openCursor");
    const read = vi.spyOn(IDBObjectStore.prototype, "get");
    const transactions = vi.spyOn(IDBDatabase.prototype, "transaction");
    const saves = await tab.getLatestProjectSaves();
    expect(transactions).toHaveBeenCalledTimes(1);
    expect(transactions).toHaveBeenCalledWith("autosaves", "readonly");
    expect(saves.map(s => s.projectName)).toEqual(
      Array.from({ length: 13 }, (_, i) => "Final " + (12 - i)),
    );
    expect(saves[0]).toEqual({
      id: "p12-slot-2", projectId: "p12", projectName: "Final 12", timestamp: expect.any(Number),
    });
    expect(read).toHaveBeenCalledTimes(13);
    expect(all).not.toHaveBeenCalled();
    expect(indexed).not.toHaveBeenCalled();
    expect(values).not.toHaveBeenCalled();
    expect((await tab.recover(saves[12].id))?.name).toBe("Final 0");

    const other = openTab();
    await other.forceSave({ ...project("Revised"), id: "p0" });
    await other.clearProjectSaves("p12");
    const revised = await tab.getLatestProjectSaves();
    expect(revised).toHaveLength(12);
    expect(revised[0].id).toBe("p0-slot-0");
    expect((await tab.recover(revised[0].id))?.name).toBe("Revised");
  });

  it("rejects an interrupted catalog read and retries with a fresh transaction", async () => {
    const tab = openTab();
    await tab.forceSave(project("First"));
    await tab.forceSave({ ...project("Second"), id: "second" });
    const get = IDBObjectStore.prototype.get;
    vi.spyOn(IDBObjectStore.prototype, "get").mockImplementationOnce(function (this: IDBObjectStore, key) {
      const request = get.call(this, key);
      queueMicrotask(() => this.transaction.abort());
      return request;
    });
    await expect(tab.getLatestProjectSaves()).rejects.toThrow();
    expect((await tab.getLatestProjectSaves()).map(s => s.projectName)).toEqual(["Second", "First"]);
  });

  it("pages other projects without reading the current project, duplicates or the lookahead", async () => {
    const tab = openTab();
    for (let n = 0; n < 22; n++) {
      for (const version of ["Draft", "Cut", "Final"]) {
        await tab.forceSave({ ...project(`${version} ${n}`), id: "p" + n });
      }
    }
    const all = vi.spyOn(IDBObjectStore.prototype, "getAll");
    const indexed = vi.spyOn(IDBIndex.prototype, "getAll");
    const read = vi.spyOn(IDBObjectStore.prototype, "get");
    const steps = vi.spyOn(IDBCursor.prototype, "continue");
    const excluded = ["p21"];
    const first = await tab.getOtherRecentProjects(10, excluded);
    expect(first.hasMore).toBe(true);
    expect(first.saves.map(s => s.projectName)).toEqual(
      Array.from({ length: 10 }, (_, i) => "Final " + (20 - i)),
    );
    expect(read).toHaveBeenCalledTimes(10);
    expect(steps.mock.calls.length).toBeLessThanOrEqual(34);
    expect(first.saves[0]).not.toHaveProperty("data");

    // Another window removes an unseen project and rotates an existing slot.
    const other = openTab();
    await other.initialize();
    await other.clearProjectSaves("p8");
    await other.forceSave({ ...project("Revised 19"), id: "p19" });
    read.mockClear();
    steps.mockClear();
    const second = await tab.getOtherRecentProjects(10, [...excluded, ...first.saves.map(s => s.projectId)]);
    expect(second.hasMore).toBe(false);
    expect(steps.mock.calls.length).toBeLessThanOrEqual(30);
    expect(second.saves.map(s => s.projectId)).toEqual(["p10", "p9", "p7", "p6", "p5", "p4", "p3", "p2", "p1", "p0"]);
    expect(read).toHaveBeenCalledTimes(10);
    expect(all).not.toHaveBeenCalled();
    expect(indexed).not.toHaveBeenCalled();
    expect((await tab.recover(second.saves[9].id))?.name).toBe("Final 0");
    expect((await tab.getOtherRecentProjects(1, excluded)).saves[0].projectName).toBe("Revised 19");
  });

  it("keeps primary-key order across ties and fills spare places with undated saves", async () => {
    const tab = openTab();
    await tab.initialize();
    const db = (tab as unknown as { db: IDBDatabase }).db;
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("autosaves", "readwrite");
      const store = tx.objectStore("autosaves");
      const slot = { slot: 0, data: "{}", timestamp: 42 };
      store.put({ ...slot, id: "z", projectId: "last", projectName: "Last" });
      store.put({ ...slot, id: "a", projectId: "tie", projectName: "First" });
      store.put({ ...slot, id: "b", projectId: "tie", projectName: "Other version" });
      store.put({ ...slot, id: "c", projectId: "new", projectName: "Newest", timestamp: 43 });
      store.put({ id: "aa", projectId: "new", projectName: "Undated", slot: 1, data: "{}" });
      store.put({ id: "old", projectId: "old", projectName: "Archive", slot: 0, data: "{}" });
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });

    expect((await tab.getLatestProjectSaves()).map(s => s.id)).toEqual(["c", "a", "z", "old"]);
    expect((await tab.getRecentProjectSaves(2)).map(s => s.id)).toEqual(["c", "a"]);
    expect((await tab.getRecentProjectSaves(10)).map(s => s.id)).toEqual(["c", "a", "z", "old"]);
    const first = await tab.getOtherRecentProjects(1, ["new"]);
    expect(first.saves.map(s => s.id)).toEqual(["a"]);
    expect(first.hasMore).toBe(true);
    const second = await tab.getOtherRecentProjects(1, ["new", "tie"]);
    expect(second.saves.map(s => s.id)).toEqual(["z"]);
    expect(second.hasMore).toBe(true);
    const last = await tab.getOtherRecentProjects(1, ["new", "tie", "last"]);
    expect(last.saves.map(s => s.id)).toEqual(["old"]);
    expect(last.hasMore).toBe(false);
    expect(await tab.getOtherRecentProjects(1, ["new", "tie", "last", "old"]))
      .toEqual({ saves: [], hasMore: false });
    await tab.clearProjectSaves("new");
    expect((await tab.getRecentProjectSaves(1)).map(s => s.id)).toEqual(["a"]);
    expect(await tab.getRecentProjectSaves(0)).toEqual([]);
  });

  it("uses the project index to check a single project's history", async () => {
    const tab = openTab();
    await tab.forceSave(project("Current"));
    await tab.forceSave({ ...project("Another"), id: "different" });
    const read = vi.spyOn(IDBObjectStore.prototype, "getAll");
    const byProject = vi.spyOn(IDBIndex.prototype, "getAll");
    expect((await tab.checkForRecovery("project-1")).map(s => s.projectName)).toEqual(["Current"]);
    expect(byProject).toHaveBeenCalledWith("project-1");
    expect(read).not.toHaveBeenCalled();
  });

  it("keeps the two most recent versions when a restarted editor saves again", async () => {
    const first = openTab();
    await first.forceSave(project("First"));
    first.destroy();

    const next = openTab();
    const [prior] = await next.checkForRecovery();
    const restored = await next.recover(prior.id);
    expect(restored?.name).toBe("First");
    await next.forceSave({ ...restored!, name: "Second" });
    expect((await next.recover(prior.id))?.name).toBe("First");
    await next.forceSave(project("Third"));
    next.destroy();

    const reopened = openTab();
    await reopened.forceSave(project("Fourth"));
    const versions = await reopened.checkForRecovery();
    expect(versions.map(save => save.projectName)).toEqual(["Fourth", "Third", "Second"]);
    for (const save of versions) expect((await reopened.recover(save.id))?.name).toBe(save.projectName);
  });

  it("rotates each project's slots independently without copying other snapshots", async () => {
    const tab = openTab();
    const reads = vi.spyOn(IDBObjectStore.prototype, "getAll");
    for (const revision of ["A", "B", "C", "D"]) {
      for (const id of ["first", "second", "third"]) {
        await tab.forceSave({ ...project(id + revision), id });
      }
    }
    expect(reads).not.toHaveBeenCalled();
    for (const id of ["first", "second", "third"]) {
      const saves = await tab.checkForRecovery(id);
      expect(saves.map(save => save.projectName)).toEqual([id + "D", id + "C", id + "B"]);
    }
  });

  it("selects distinct slots for overlapping writes from separate tabs", async () => {
    const a = openTab(), b = openTab();
    await Promise.all([a.initialize(), b.initialize()]);
    await a.forceSave(project("Original"));
    await Promise.all([a.forceSave(project("Tab A")), b.forceSave(project("Tab B"))]);
    const versions = await a.checkForRecovery();
    expect(versions.map(save => save.projectName).sort()).toEqual(["Original", "Tab A", "Tab B"]);
    expect(new Set(versions.map(save => save.slot)).size).toBe(3);
  });

  it("keeps rapid saves ordered when the system clock has not advanced", async () => {
    vi.mocked(Date.now).mockReturnValue(12345);
    const tab = openTab();
    for (const name of ["A", "B", "C", "D", "E"]) await tab.forceSave(project(name));
    expect((await tab.checkForRecovery()).map(save => save.projectName)).toEqual(["E", "D", "C"]);
  });

  it("saves a working project without fetching the entire timestamp index", async () => {
    const tab = openTab();
    const allKeys = vi.spyOn(IDBIndex.prototype, "getAllKeys");
    for (const name of ["A", "B", "C", "D", "E"]) await tab.forceSave(project(name));
    expect(allKeys).not.toHaveBeenCalledWith();
    expect((await tab.checkForRecovery()).map(save => save.projectName)).toEqual(["E", "D", "C"]);
  });

  it("finds the oldest slot even after many unrelated projects save", async () => {
    const tab = openTab();
    for (const name of ["A", "B", "C", "D"]) await tab.forceSave(project(name));
    for (let i = 0; i < 20; i++) await tab.forceSave({ ...project("Other"), id: "other-" + i });
    await tab.forceSave(project("E"));
    const saves = await tab.checkForRecovery("project-1");
    expect(saves.map(save => save.projectName)).toEqual(["E", "D", "C"]);
    expect(await tab.checkForRecovery()).toHaveLength(23);
  });

  it("preserves the newest previous save when shrinking the history limit", async () => {
    const tab = openTab();
    for (const name of ["First", "Second", "Third"]) await tab.forceSave(project(name));
    tab.updateConfig({ maxSlots: 2 });
    await tab.forceSave(project("Fourth"));
    expect((await tab.checkForRecovery()).map(save => save.projectName)).toEqual(["Fourth", "Third"]);
    tab.updateConfig({ maxSlots: 1 });
    await tab.forceSave(project("Fifth"));
    expect((await tab.checkForRecovery()).map(save => save.projectName)).toEqual(["Fifth"]);
  });
});

describe("AutoSaveManager", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("saves a real composed thumbnail without changing the authoring snapshot", async () => {
    vi.useFakeTimers();
    const manager = new AutoSaveManager();
    const saveRecord = vi.fn().mockResolvedValue(undefined);
    const internals = manager as unknown as {db: unknown; saveRecord: typeof saveRecord};
    internals.db = {}; internals.saveRecord = saveRecord;
    const latest = {...project("Preview"), id: "preview-project", modifiedAt: 9876};
    const canvas = document.createElement("canvas"); canvas.width = 1920; canvas.height = 1080;
    vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/jpeg;base64,composed");
    cacheProjectPreview(latest, 41, canvas);
    vi.runAllTimers();
    await manager.forceSave(latest);
    expect(saveRecord.mock.calls[0][0].preview).toEqual({duration: 41, modifiedAt: 9876, thumbnailUrl: "data:image/jpeg;base64,composed"});
    expect(JSON.parse(saveRecord.mock.calls[0][0].data)).toEqual(JSON.parse(serializeProjectForAutoSave(latest)));
    await manager.forceSave({...latest, modifiedAt: 9877});
    expect(saveRecord.mock.calls[1][0].preview).not.toHaveProperty("thumbnailUrl");
  });

  it("returns optional preview metadata and keeps legacy snapshots readable without parsing project data", async () => {
    const manager = new AutoSaveManager();
    const preview = {duration: 41, modifiedAt: 3, thumbnailUrl: "data:image/jpeg;base64,frame"};
    const internals = manager as unknown as {db: unknown; getAllSaves: () => Promise<unknown[]>};
    internals.db = {};
    internals.getAllSaves = async () => [
      {id: "old", projectId: "legacy", projectName: "Legacy", timestamp: 1, slot: 0, data: "not parsed for the list"},
      {id: "new", projectId: "current", projectName: "Current", timestamp: 2, slot: 0, data: "not parsed for the list", preview},
    ];
    const records = await manager.checkForRecovery();
    expect(records[0]).toEqual({id: "new", projectId: "current", projectName: "Current", timestamp: 2, slot: 0, isRecovery: true, preview});
    expect(records[1]).not.toHaveProperty("preview");
  });

  it("reopens a closing database before starting the next transaction", async () => {
    const manager = new AutoSaveManager();
    const tx = {} as IDBTransaction;
    const closed = { transaction: vi.fn(() => { throw new DOMException("The database connection is closing", "InvalidStateError"); }) };
    const reopened = { transaction: vi.fn(() => tx) };
    const internals = manager as unknown as { db: unknown; createTransaction(mode: "readonly" | "readwrite"): Promise<IDBTransaction> };
    internals.db = closed;
    const initialize = vi.spyOn(manager, "initialize").mockImplementation(async () => { if (!internals.db) internals.db = reopened; });
    expect(await internals.createTransaction("readwrite")).toBe(tx);
    expect(closed.transaction).toHaveBeenCalledOnce();
    expect(reopened.transaction).toHaveBeenCalledOnce();
    expect(initialize).toHaveBeenCalledTimes(2);
  });

  it("clears a project's saves from a keys-only index scan without reading records", async () => {
    const manager = new AutoSaveManager();
    const deleted: string[] = [];
    const getAll = vi.fn();
    const keysRequest: { result: string[]; onsuccess?: () => void } = { result: ["p-slot-0", "p-slot-1"] };
    const tx: { oncomplete?: () => void } = {};
    const store = {
      getAll,
      delete: (id: string) => { deleted.push(id); },
      index: vi.fn(() => ({ getAllKeys: vi.fn(() => { queueMicrotask(() => { keysRequest.onsuccess?.(); tx.oncomplete?.(); }); return keysRequest; }) })),
    };
    Object.assign(tx, { objectStore: () => store });
    const internals = manager as unknown as { db: unknown; createTransaction: () => Promise<unknown> };
    internals.db = {};
    internals.createTransaction = async () => tx;
    await manager.clearProjectSaves("p");
    expect(deleted).toEqual(["p-slot-0", "p-slot-1"]);
    expect(store.index).toHaveBeenCalledWith("projectId");
    expect(getAll).not.toHaveBeenCalled();
  });

  it("does not reconnect or retry quota errors", async () => {
    const manager = new AutoSaveManager();
    const internals = manager as unknown as { db: unknown; createTransaction(mode: "readonly" | "readwrite"): Promise<IDBTransaction> };
    internals.db = { transaction: vi.fn(() => { throw new DOMException("Storage full", "QuotaExceededError"); }) };
    const initialize = vi.spyOn(manager, "initialize").mockResolvedValue();
    await expect(internals.createTransaction("readwrite")).rejects.toThrow("Storage full");
    expect(initialize).toHaveBeenCalledOnce();
  });

  it("saves the snapshot supplied with the dirty notification", async () => {
    vi.useFakeTimers();
    const manager = new AutoSaveManager({ debounceTime: 10, interval: 30_000 });
    const save = vi.fn().mockResolvedValue(undefined);
    (manager as unknown as { save(value: Project): Promise<void> }).save = save;

    manager.start(() => project("Initial"));
    manager.markDirty(project("Latest text edit"));
    await vi.advanceTimersByTimeAsync(10);

    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Latest text edit" }),
      expect.any(String),
    );
    manager.stop();
  });

  it("saves content changes even when timestamps and item counts are identical", async () => {
    const manager = new AutoSaveManager();
    const save = vi.fn().mockResolvedValue(undefined);
    (manager as unknown as { save(value: Project): Promise<void> }).save = save;
    const initial = project("Initial");

    await manager.forceSave(initial);
    await manager.forceSave({ ...initial, name: "Renamed" });

    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[1][0].name).toBe("Renamed");
  });

  it("settles the save indicator when a dirty notification contains already persisted content", async () => {
    const manager = new AutoSaveManager();
    const saveRecord = vi.fn().mockResolvedValue(undefined);
    const internals = manager as unknown as { db: unknown; saveRecord: typeof saveRecord };
    internals.db = {}; internals.saveRecord = saveRecord;
    const latest = project("Persisted project");
    await manager.forceSave(latest);
    const saved = vi.fn();
    manager.on("saved", saved);
    manager.markDirty({ ...latest });
    await manager.forceSave({ ...latest });
    expect(saveRecord).toHaveBeenCalledTimes(1);
    expect(saved).toHaveBeenCalledWith({ projectId: latest.id, unchanged: true });
    expect(manager.hasUnsavedChanges(latest)).toBe(false);
  });

  it("serializes concurrent saves and retains edits arriving during a write", async () => {
    const manager = new AutoSaveManager();
    let finishFirst!: () => void;
    const firstWrite = new Promise<void>((resolve) => { finishFirst = resolve; });
    const save = vi.fn()
      .mockReturnValueOnce(firstWrite)
      .mockResolvedValue(undefined);
    (manager as unknown as { save(value: Project): Promise<void> }).save = save;
    const first = project("First edit");
    const latest = { ...first, name: "Edit made during save" };

    const savingFirst = manager.forceSave(first);
    const savingLatest = manager.forceSave(latest);
    expect(save).toHaveBeenCalledTimes(1);
    expect(manager.hasUnsavedChanges(latest)).toBe(true);
    finishFirst();
    await Promise.all([savingFirst, savingLatest]);

    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[1][0]).toBe(latest);
    expect(manager.hasUnsavedChanges(latest)).toBe(false);
  });

  it("keeps failed saves dirty and rejects explicit save attempts", async () => {
    const manager = new AutoSaveManager();
    const save = vi.fn()
      .mockRejectedValueOnce(new Error("Storage full"))
      .mockResolvedValue(undefined);
    (manager as unknown as { save(value: Project): Promise<void> }).save = save;
    const latest = project("Unsaved edit");
    const errorListener = vi.fn();
    manager.on("error", errorListener);
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(manager.forceSave(latest)).rejects.toThrow("Storage full");
    expect(manager.hasUnsavedChanges(latest)).toBe(true);
    expect(errorListener).toHaveBeenCalledOnce();
    await manager.forceSave(latest);
    expect(manager.hasUnsavedChanges(latest)).toBe(false);
    consoleError.mockRestore();
  });

  it("honors disabled auto-save while allowing explicit saves", async () => {
    vi.useFakeTimers();
    const manager = new AutoSaveManager({ enabled: false, debounceTime: 10 });
    const save = vi.fn().mockResolvedValue(undefined);
    (manager as unknown as { save(value: Project): Promise<void> }).save = save;
    const latest = project("Manual save");
    manager.start(() => latest);
    manager.markDirty(latest);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(save).not.toHaveBeenCalled();

    await manager.forceSave(latest);
    expect(save).toHaveBeenCalledOnce();
    manager.stop();
  });

  it("flushes pending edits when the page is hidden before the debounce", async () => {
    vi.useFakeTimers();
    const manager = new AutoSaveManager({ debounceTime: 2_000 });
    const save = vi.fn().mockResolvedValue(undefined);
    (manager as unknown as { save(value: Project): Promise<void> }).save = save;
    let latest = project("Initial");
    manager.start(() => latest);
    await Promise.resolve();
    latest = { ...latest, name: "Last edit before switching tabs" };
    manager.markDirty();

    window.dispatchEvent(new Event("pagehide"));
    await vi.advanceTimersByTimeAsync(0);
    expect(save).toHaveBeenCalledOnce();
    expect(save.mock.calls[0][0]).toBe(latest);
    manager.stop();

    manager.markDirty({ ...latest, name: "Stopped session" });
    window.dispatchEvent(new Event("pagehide"));
    await vi.advanceTimersByTimeAsync(0);
    expect(save).toHaveBeenCalledOnce();
    manager.stop();
  });

  it("does not report a successful save until its transaction commits", async () => {
    const manager = new AutoSaveManager();
    const request = { result: "project-1-slot-0", error: null, onerror: null };
    const put = vi.fn(() => request);
    const keys = { result: [], error: null, onsuccess: null as (() => void) | null, onerror: null };
    const tx = {
      error: null as DOMException | null,
      oncomplete: null as (() => void) | null,
      onabort: null as (() => void) | null,
      onerror: null as (() => void) | null,
      objectStore: () => ({
        put,
        index: () => ({ getAllKeys: () => keys }),
      }),
    };
    (manager as unknown as { db: unknown }).db = { transaction: () => tx };
    const saved = vi.fn();
    manager.on("saved", saved);
    const latest = project("Pending commit");
    const saving = manager.forceSave(latest);
    await vi.waitFor(() => expect(tx.oncomplete).toBeTypeOf("function"));
    keys.onsuccess!();
    expect(put).toHaveBeenCalledWith(expect.objectContaining({ id: "project-1-slot-0", slot: 0 }));
    expect(saved).not.toHaveBeenCalled();
    expect(manager.hasUnsavedChanges(latest)).toBe(true);

    tx.oncomplete!();
    await saving;
    expect(saved).toHaveBeenCalledOnce();
    expect(manager.hasUnsavedChanges(latest)).toBe(false);
  });

  it("treats a transaction abort as a failed save even after a successful request", async () => {
    const manager = new AutoSaveManager();
    const keys = { result: [], error: null, onsuccess: null as (() => void) | null };
    const put = vi.fn(() => ({ result: "project-1-slot-0", error: null }));
    const tx = {
      error: new DOMException("Storage full", "QuotaExceededError"),
      oncomplete: null as (() => void) | null,
      onabort: null as (() => void) | null,
      onerror: null as (() => void) | null,
      objectStore: () => ({
        put,
        index: () => ({ getAllKeys: () => keys }),
      }),
    };
    (manager as unknown as { db: unknown }).db = { transaction: () => tx };
    const saved = vi.fn();
    manager.on("saved", saved);
    const latest = project("Failed commit");
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const saving = manager.forceSave(latest);
    await vi.waitFor(() => expect(tx.onabort).toBeTypeOf("function"));
    keys.onsuccess!();
    expect(put).toHaveBeenCalledOnce();
    tx.onabort!();

    await expect(saving).rejects.toThrow("Storage full");
    expect(saved).not.toHaveBeenCalled();
    expect(manager.hasUnsavedChanges(latest)).toBe(true);
    consoleError.mockRestore();
  });

  it("strips runtime-only media payloads from serialized snapshots", () => {
    const source = project("Media project");
    const snapshot: Project = {
      ...source,
      mediaLibrary: {
        items: [
          {
            id: "media-1",
            name: "clip.mp4",
            type: "video",
            fileHandle: {} as FileSystemFileHandle,
            blob: new Blob(["video"], { type: "video/mp4" }),
            metadata: {
              duration: 5,
              width: 1920,
              height: 1080,
              frameRate: 30,
              codec: "h264",
              sampleRate: 48000,
              channels: 2,
              fileSize: 5,
            },
            thumbnailUrl: "blob:stale-thumbnail",
            waveformData: new Float32Array([0.1, 0.2]),
            filmstripThumbnails: [
              { timestamp: 0, url: "blob:stale-filmstrip" },
            ],
            sourceFile: {
              name: "clip.mp4",
              size: 5,
              lastModified: 123,
            },
          },
        ],
      },
    };

    const serialized = JSON.parse(serializeProjectForAutoSave(snapshot)) as {
      mediaLibrary: { items: Array<Record<string, unknown>> };
    };

    expect(serialized.mediaLibrary.items[0]).toMatchObject({
      blob: null,
      fileHandle: null,
      waveformData: null,
      thumbnailUrl: null,
      sourceFile: {
        name: "clip.mp4",
        size: 5,
        lastModified: 123,
      },
    });
    expect(serialized.mediaLibrary.items[0]).not.toHaveProperty(
      "filmstripThumbnails",
    );
  });
});
