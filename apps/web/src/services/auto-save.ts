/* global IDBValidKey */
import type { Project } from "@openreel/core";
import { getProjectPreview, type ProjectPreview } from "./project-preview-cache";

interface AutoSaveConfig {
  interval: number;
  maxSlots: number;
  enabled: boolean;
  debounceTime: number;
}

export interface AutoSaveMetadata {
  id: string;
  projectId: string;
  projectName: string;
  timestamp: number;
  slot: number;
  isRecovery: boolean;
  preview?: ProjectPreview;
}

type ProjectSaveRef = Pick<AutoSaveMetadata, "id" | "projectId" | "projectName" | "timestamp">;

interface RecentProjectPage {
  saves: AutoSaveMetadata[];
  hasMore: boolean;
}

export interface RecoverySummary {
  latest: AutoSaveMetadata;
  total: number;
  loadOlder: (offset: number, limit: number) => Promise<AutoSaveMetadata[]>;
}

function metadataFor(record: AutoSaveRecord): AutoSaveMetadata {
  return {
    id: record.id,
    projectId: record.projectId,
    projectName: record.projectName,
    timestamp: record.timestamp,
    slot: record.slot,
    isRecovery: true,
    ...(record.preview ? { preview: record.preview } : {}),
  };
}

interface AutoSaveRecord {
  id: string;
  projectId: string;
  projectName: string;
  timestamp: number;
  slot: number;
  data: string;
  preview?: ProjectPreview;
}

const DEFAULT_CONFIG: AutoSaveConfig = {
  interval: 30000, // 30 seconds
  maxSlots: 3,
  enabled: true,
  debounceTime: 2000, // 2 seconds
};

const AUTO_SAVE_DB_NAME = "openreel-autosave";
const AUTO_SAVE_DB_VERSION = 1;
const AUTO_SAVE_STORE = "autosaves";

export function serializeProjectForAutoSave(project: Project): string {
  const mediaItems = project.mediaLibrary.items.map((item) => ({
    ...item,
    blob: null,
    fileHandle: null,
    waveformData: null,
    thumbnailUrl: item.thumbnailUrl?.startsWith("blob:")
      ? null
      : item.thumbnailUrl,
    filmstripThumbnails: undefined,
  }));

  return JSON.stringify({
    ...project,
    mediaLibrary: {
      ...project.mediaLibrary,
      items: mediaItems,
    },
  });
}

// The active project's keys are usually at the start of a newest-first
// scan. For an older project, cap cursor round trips and read the remaining
// key order in one batch. Neither path deserializes project snapshots.
function keepNewest(
  index: IDBIndex,
  existing: Set<IDBValidKey>,
  count: number,
  write: (keep: Set<IDBValidKey>) => void,
) {
  const keep = new Set<IDBValidKey>();
  const newest = index.openKeyCursor(null, "prev");
  let scanned = 0;
  newest.onsuccess = () => {
    const cursor = newest.result;
    if (cursor && existing.has(cursor.primaryKey)) keep.add(cursor.primaryKey);
    if (keep.size === count) return write(keep);
    if (cursor && ++scanned < 8) return cursor.continue();

    // Older records without a timestamp sort before the dated ones.
    const history = index.getAllKeys();
    history.onsuccess = () => {
      const dated = history.result.filter(key => existing.delete(key));
      const ordered = [...existing, ...dated];
      write(new Set(ordered.slice(-count)));
    };
  };
}

type AutoSaveEventType = "saved" | "restored" | "error" | "recoveryAvailable";
type AutoSaveEventCallback = (data?: unknown) => void;

export class AutoSaveManager {
  private config: AutoSaveConfig;
  private db: IDBDatabase | null = null;
  private initializationPromise: Promise<void> | null = null;
  private savePromise: Promise<void> | null = null;
  private intervalId: ReturnType<typeof setInterval> | null = null;
  private debounceTimeoutId: ReturnType<typeof setTimeout> | null = null;
  private lastSavedData: string = "";
  private lastSaveTime = 0;
  private listeners: Map<AutoSaveEventType, Set<AutoSaveEventCallback>> =
    new Map();

  private pendingProject: Project | null = null;
  private isDirty: boolean = false;
  private dirtyRevision = 0;
  private getProject: (() => Project) | null = null;

  private flushOnHide = (): void => {
    if (this.getProject) this.pendingProject = this.getProject();
    this.requestSave();
  };

  private handleVisibilityChange = (): void => {
    if (document.visibilityState === "hidden") this.flushOnHide();
  };

  constructor(config: Partial<AutoSaveConfig> = {}) {
    this.config = { ...DEFAULT_CONFIG, ...config };
    this.config.maxSlots = Math.max(1, Math.floor(this.config.maxSlots) || 1);
  }

  isInitialized(): boolean {
    return this.db !== null;
  }

  async initialize(): Promise<void> {
    if (this.db) return;
    if (this.initializationPromise) return this.initializationPromise;

    this.initializationPromise = this.openDatabase()
      .then((db) => {
        this.db = db;
        db.onversionchange = () => {
          db.close();
          if (this.db === db) this.db = null;
        };
        db.onclose = () => { if (this.db === db) this.db = null; };
      })
      .catch((error) => {
        console.error("[AutoSave] Failed to initialize:", error);
        this.emit("error", { error, message: "Failed to initialize auto-save" });
      })
      .finally(() => {
        this.initializationPromise = null;
      });
    return this.initializationPromise;
  }

  private async createTransaction(mode: "readonly" | "readwrite"): Promise<IDBTransaction> {
    await this.initialize();
    const db = this.db;
    if (!db) throw new Error("Database not initialized");
    try {
      return db.transaction(AUTO_SAVE_STORE, mode);
    } catch (error) {
      // Safari can close a connection while a file chooser/background tab is open.
      // No transaction began, so reconnecting once cannot repeat a committed write.
      if (!(error instanceof DOMException) || error.name !== "InvalidStateError") throw error;
      if (this.db === db) this.db = null;
      await this.initialize();
      if (!this.db) throw error;
      return this.db.transaction(AUTO_SAVE_STORE, mode);
    }
  }

  private openDatabase(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      if (typeof indexedDB === "undefined") {
        reject(new Error("IndexedDB not supported"));
        return;
      }

      const request = indexedDB.open(AUTO_SAVE_DB_NAME, AUTO_SAVE_DB_VERSION);

      request.onerror = () => {
        reject(
          new Error(
            `Failed to open auto-save database: ${request.error?.message}`,
          ),
        );
      };

      request.onsuccess = () => {
        resolve(request.result);
      };

      request.onupgradeneeded = (event) => {
        const db = (event.target as IDBOpenDBRequest).result;

        if (!db.objectStoreNames.contains(AUTO_SAVE_STORE)) {
          const store = db.createObjectStore(AUTO_SAVE_STORE, {
            keyPath: "id",
          });
          store.createIndex("projectId", "projectId", { unique: false });
          store.createIndex("timestamp", "timestamp", { unique: false });
          store.createIndex("slot", "slot", { unique: false });
        }
      };
    });
  }

  start(getProject: () => Project): void {
    this.stop();
    this.getProject = getProject;
    this.pendingProject = getProject();

    if (!this.config.enabled) {
      return;
    }

    this.requestSave();

    // Set up periodic saves
    this.intervalId = setInterval(() => {
      this.pendingProject = getProject();
      this.requestSave();
    }, this.config.interval);

    if (typeof window !== "undefined") {
      window.addEventListener("pagehide", this.flushOnHide);
      document.addEventListener("visibilitychange", this.handleVisibilityChange);
    }
  }

  stop(): void {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
    if (this.debounceTimeoutId) {
      clearTimeout(this.debounceTimeoutId);
      this.debounceTimeoutId = null;
    }
    if (typeof window !== "undefined") {
      window.removeEventListener("pagehide", this.flushOnHide);
      document.removeEventListener("visibilitychange", this.handleVisibilityChange);
    }
    this.getProject = null;
  }

  markDirty(project?: Project): void {
    // Capture the state that caused this dirty notification. The debounce can
    // fire well before the periodic refresh in start(), so relying on the
    // previous pendingProject would save an older snapshot.
    if (project) {
      this.pendingProject = project;
    } else if (this.getProject) {
      this.pendingProject = this.getProject();
    }
    this.isDirty = true;
    this.dirtyRevision += 1;

    if (!this.config.enabled) return;

    // Debounce the save
    if (this.debounceTimeoutId) {
      clearTimeout(this.debounceTimeoutId);
    }

    this.debounceTimeoutId = setTimeout(() => {
      this.debounceTimeoutId = null;
      this.requestSave();
    }, this.config.debounceTime);
  }

  private requestSave(): void {
    // Background failures are reported by flushPending; explicit forceSave calls
    // keep the rejection so callers cannot report an unsuccessful save as saved.
    void this.saveIfDirty().catch(() => {});
  }

  private async saveIfDirty(force = false): Promise<void> {
    if (!this.config.enabled && !force) return;
    if (this.savePromise) {
      await this.savePromise;
      if (force && this.isDirty) await this.saveIfDirty(true);
      return;
    }

    const pending = this.flushPending(force);
    this.savePromise = pending;
    try {
      await pending;
    } finally {
      this.savePromise = null;
    }
  }

  private async flushPending(force: boolean): Promise<void> {
    try {
      while (this.pendingProject && this.isDirty && (this.config.enabled || force)) {
        const project = this.pendingProject;
        const revision = this.dirtyRevision;
        const data = serializeProjectForAutoSave(project);

        if (data !== this.lastSavedData) {
          await this.save(project, data);
          this.lastSavedData = data;
        } else {
          // Runtime media updates can mark an unchanged authoring snapshot
          // dirty. Tell the UI it is already persisted without rotating a slot.
          this.emit("saved", { projectId: project.id, unchanged: true });
        }

        // Edits arriving while IndexedDB commits must be saved in a subsequent
        // snapshot. Never let an older write mark those newer edits as clean.
        this.isDirty = revision !== this.dirtyRevision;
      }
    } catch (error) {
      console.error("[AutoSave] Save failed:", error);
      this.emit("error", { error, message: "Auto-save failed" });
      throw error;
    }
  }

  private async save(project: Project, data: string): Promise<void> {
    if (!this.db) await this.initialize();
    if (!this.db) {
      throw new Error("Auto-save database not initialized");
    }

    // Consecutive explicit saves can share a millisecond. Preserve their
    // order so the slot number never breaks a tie in place of recency.
    const timestamp = Math.max(Date.now(), this.lastSaveTime + 1);
    const slot = await this.saveRecord({
      projectId: project.id,
      projectName: project.name,
      timestamp,
      data,
      preview: getProjectPreview(project.id, project.modifiedAt) ?? {
        duration: project.timeline.duration,
        modifiedAt: project.modifiedAt,
      },
    });

    this.lastSaveTime = timestamp;
    this.emit("saved", { projectId: project.id, timestamp, slot });
  }

  private async saveRecord(record: Omit<AutoSaveRecord, "id" | "slot">): Promise<number> {
    const limit = this.config.maxSlots;
    const tx = await this.createTransaction("readwrite");
    return new Promise((resolve, reject) => {
      // Pick a slot inside the write transaction. A process-local counter
      // restarts at zero and cannot see edits from another tab or project.
      const store = tx.objectStore(AUTO_SAVE_STORE);
      const keys = store.index("projectId").getAllKeys(record.projectId);
      const prefix = `${record.projectId}-slot-`;
      let slot = 0;
      const write = (keep: Set<IDBValidKey>) => {
        while (keep.has(prefix + slot)) slot++;
        const id = prefix + slot;
        const request = store.put({ ...record, id, slot });
        request.onerror = () => reject(request.error ?? new Error("Auto-save write failed"));
        for (const key of keys.result) {
          if (key !== id && !keep.has(key)) store.delete(key);
        }
      };

      keys.onsuccess = () => {
        if (limit === 1) return write(new Set());
        const existing = new Set(keys.result);
        if (existing.size < limit) return write(existing);

        keepNewest(store.index("timestamp"), existing, limit - 1, write);
      };
      // A successful put is provisional until retention also commits.
      tx.oncomplete = () => resolve(slot);
      tx.onabort = () => reject(tx.error ?? new Error("Auto-save transaction aborted"));
      tx.onerror = () => reject(tx.error ?? new Error("Auto-save transaction failed"));
    });
  }

  // list_projects needs the entire catalog, including the save IDs used by
  // open_project. Select keys and read names in one transaction so another
  // tab can't rotate a slot between selection and retrieval.
  async getLatestProjectSaves(): Promise<ProjectSaveRef[]> {
    const tx = await this.createTransaction("readonly");
    return new Promise((resolve, reject) => {
      const store = tx.objectStore(AUTO_SAVE_STORE);
      const saves: ProjectSaveRef[] = [];
      type Candidate = { id: IDBValidKey; timestamp: number };
      const projects = new Map<IDBValidKey, Candidate>();
      const slots = new Map<IDBValidKey, Candidate>();

      // Every slot of a project points to the same candidate. Start with
      // its first primary key in case none of its saves have a timestamp.
      const byProject = store.index("projectId").openKeyCursor();
      byProject.onsuccess = () => {
        const cursor = byProject.result;
        if (!cursor) return selectLatest();
        let project = projects.get(cursor.key);
        if (!project) {
          project = { id: cursor.primaryKey, timestamp: -Infinity };
          projects.set(cursor.key, project);
        }
        slots.set(cursor.primaryKey, project);
        cursor.continue();
      };

      function selectLatest() {
        if (slots.size === projects.size) return readNames();
        // Finish each scan before the next so the browser can prefetch keys.
        // A forward cursor visits ties in primary-key order, as getAll did.
        const byTime = store.index("timestamp").openKeyCursor();
        byTime.onsuccess = () => {
          const cursor = byTime.result;
          if (!cursor) return readNames();
          const project = slots.get(cursor.primaryKey);
          const timestamp = Number(cursor.key);
          if (project && timestamp > project.timestamp) {
            project.id = cursor.primaryKey;
            project.timestamp = timestamp;
          }
          cursor.continue();
        };
      }

      function readNames() {
        const selected = projects.values();
        function next() {
          const item = selected.next();
          if (item.done) return;
          const read = store.get(item.value.id);
          read.onsuccess = () => {
            const { id, projectId, projectName, timestamp } = read.result;
            saves.push({ id, projectId, projectName, timestamp });
            next();
          };
        }
        // Each value contains the entire timeline. Keep only a small
        // number of reads in flight and drop the data and preview promptly.
        for (let i = 0; i < Math.min(8, projects.size); ++i) next();
      }

      tx.oncomplete = () => resolve(saves.sort((a, b) =>
        (b.timestamp ?? 0) - (a.timestamp ?? 0) || indexedDB.cmp(a.id, b.id),
      ));
      tx.onabort = () => reject(tx.error ?? new Error("Project list scan aborted"));
    });
  }

  // A card needs just the newest save of one project. Keep the scan and all
  // lookups in one transaction so another tab can't rotate a slot between them.
  async getRecentProjectSaves(limit: number): Promise<AutoSaveMetadata[]> {
    return (await this.readRecentProjects(limit)).saves;
  }

  // Pass the active and already displayed projects on each scroll. Each page
  // can then skip their current slots, even if another tab has rotated them.
  getOtherRecentProjects(limit: number, excludeProjectIds: readonly string[]): Promise<RecentProjectPage> {
    return this.readRecentProjects(limit, excludeProjectIds);
  }

  private async readRecentProjects(
    limit: number,
    excludeProjectIds?: readonly string[],
  ): Promise<RecentProjectPage> {
    if (!Number.isInteger(limit) || limit <= 0) return { saves: [], hasMore: false };
    const tx = await this.createTransaction("readonly");
    return new Promise((resolve, reject) => {
      const store = tx.objectStore(AUTO_SAVE_STORE);
      const recent: AutoSaveMetadata[] = [];
      const seen = new Set<IDBValidKey>();
      let hasMore = false;

      function skipProject(projectId: string, advance?: () => void) {
        const slots = store.index("projectId").getAllKeys(projectId);
        slots.onsuccess = () => {
          for (const key of slots.result) seen.add(key);
          advance?.();
        };
      }
      // IndexedDB executes these requests before the first timestamp key.
      excludeProjectIds?.forEach(id => skipProject(id));

      // Each value includes the full timeline. Read one per card and use
      // the project index to skip its other slots without parsing save IDs.
      function readProject(id: IDBValidKey, advance: () => void) {
        // One more distinct key is sufficient to offer another page.
        if (recent.length === limit) {
          hasMore = true;
          return;
        }
        const read = store.get(id);
        read.onsuccess = () => {
          const save = metadataFor(read.result);
          recent.push(save);
          if (recent.length === limit && !excludeProjectIds) return;
          skipProject(save.projectId, advance);
        };
      }

      // The timestamp index omits undated legacy saves. Only look for them
      // if the dated projects didn't fill the list.
      function readUndated() {
        const count = store.count();
        count.onsuccess = () => {
          if (seen.size === count.result) return;
          const all = store.openKeyCursor();
          all.onsuccess = () => {
            const cursor = all.result;
            if (!cursor) return;
            if (seen.has(cursor.primaryKey)) return cursor.continue();
            readProject(cursor.primaryKey, () => cursor.continue());
          };
        };
      }

      const byTime = store.index("timestamp");
      // Later pages can have hundreds of already displayed slots ahead of
      // them. Skip that prefix in one cursor step, in this same transaction.
      const order = excludeProjectIds && excludeProjectIds.length > limit ? byTime.getAllKeys() : null;
      const newest = byTime.openKeyCursor(null, "prev");
      const tied: IDBValidKey[] = [];
      let timestamp: IDBValidKey | undefined;
      function advance() {
        const cursor = newest.result;
        if (!cursor || cursor.key !== timestamp) {
          // A reverse cursor also reverses ties. Pop each group to preserve
          // the original primary-key order within the same millisecond.
          while (tied.length) {
            const id = tied.pop()!;
            if (!seen.has(id)) return readProject(id, advance);
          }
        }
        if (!cursor) return readUndated();
        timestamp = cursor.key;
        tied.push(cursor.primaryKey);
        cursor.continue();
      }
      newest.onsuccess = () => {
        newest.onsuccess = advance;
        if (order && newest.result) {
          const keys = order.result;
          let end = keys.length;
          while (end && seen.has(keys[end - 1])) end--;
          if (end < keys.length) return newest.result.advance(keys.length - end);
        }
        advance();
      };
      tx.oncomplete = () => resolve({ saves: recent, hasMore });
      tx.onabort = () => reject(tx.error ?? new Error("Recent project scan aborted"));
    });
  }

  // Keep the dialog's page order stable across clicks without retaining project
  // data. The timestamp index returns the primary keys, oldest first.
  async getRecoverySummary(): Promise<RecoverySummary | null> {
    const tx = await this.createTransaction("readonly");
    const store = tx.objectStore(AUTO_SAVE_STORE);
    return new Promise((resolve, reject) => {
      const count = store.count();
      const dated = store.index("timestamp").getAllKeys();
      let summary: RecoverySummary | null = null;

      const readLatest = (ids: IDBValidKey[]) => {
        const id = ids.shift();
        if (id === undefined) return;
        const request = store.get(id);
        request.onsuccess = () => {
          summary = this.recoveryPages(metadataFor(request.result), ids);
        };
      };

      dated.onsuccess = () => {
        const ids = dated.result.reverse();
        if (count.result === ids.length) return readLatest(ids);

        // IndexedDB omits undated legacy records from this index.
        const all = store.getAllKeys();
        all.onsuccess = () => {
          const known = new Set(ids);
          readLatest(ids.concat(all.result.filter(id => !known.has(id))));
        };
      };
      tx.oncomplete = () => resolve(summary);
      tx.onabort = () => reject(tx.error ?? new Error("Recovery scan aborted"));
    });
  }

  private recoveryPages(latest: AutoSaveMetadata, ids: IDBValidKey[]): RecoverySummary {
    return {
      latest,
      total: ids.length + 1,
      loadOlder: async (offset, limit) => {
        const page = ids.slice(offset, offset + limit);
        if (!page.length) return [];
        const tx = await this.createTransaction("readonly");
        return new Promise<AutoSaveMetadata[]>((resolve, reject) => {
          const store = tx.objectStore(AUTO_SAVE_STORE);
          const rows: AutoSaveMetadata[] = [];
          for (const id of page) {
            const request = store.get(id);
            request.onsuccess = () => {
              // A second tab may have cleared this project since startup.
              if (request.result) rows.push(metadataFor(request.result));
            };
          }
          tx.oncomplete = () => resolve(rows);
          tx.onabort = () => reject(tx.error ?? new Error("Recovery page aborted"));
        });
      },
    };
  }

  private async getAllSaves(projectId?: string): Promise<AutoSaveRecord[]> {
    const tx = await this.createTransaction("readonly");
    return new Promise((resolve, reject) => {
      if (!this.db) {
        reject(new Error("Database not initialized"));
        return;
      }

      const store = tx.objectStore(AUTO_SAVE_STORE);
      const request = projectId ? store.index("projectId").getAll(projectId) : store.getAll();

      request.onsuccess = () => resolve(request.result);
      request.onerror = () =>
        reject(new Error(`Failed to get saves: ${request.error?.message}`));
    });
  }

  async checkForRecovery(projectId?: string): Promise<AutoSaveMetadata[]> {
    if (!this.db) {
      await this.initialize();
    }

    try {
      const saves = await this.getAllSaves(projectId);
      const metadata = saves.sort((a, b) => b.timestamp - a.timestamp).map(metadataFor);

      if (metadata.length > 0) {
        this.emit("recoveryAvailable", { saves: metadata });
      }

      return metadata;
    } catch (error) {
      console.error("[AutoSave] Failed to check for recovery:", error);
      return [];
    }
  }

  async recover(saveId: string): Promise<Project | null> {
    if (!this.db) {
      await this.initialize();
    }

    try {
      const record = await this.getRecord(saveId);
      if (!record) {
        console.warn(`[AutoSave] No save found with id: ${saveId}`);
        return null;
      }

      const project = JSON.parse(record.data) as Project;

      this.emit("restored", { project, timestamp: record.timestamp });
      return project;
    } catch (error) {
      console.error("[AutoSave] Recovery failed:", error);
      this.emit("error", { error, message: "Failed to recover project" });
      return null;
    }
  }

  private async getRecord(id: string): Promise<AutoSaveRecord | null> {
    const tx = await this.createTransaction("readonly");
    return new Promise((resolve, reject) => {
      if (!this.db) {
        reject(new Error("Database not initialized"));
        return;
      }

      const store = tx.objectStore(AUTO_SAVE_STORE);
      const request = store.get(id);

      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () =>
        reject(new Error(`Failed to get record: ${request.error?.message}`));
    });
  }

  async getMostRecentSave(projectId: string): Promise<AutoSaveMetadata | null> {
    const saves = await this.checkForRecovery(projectId);
    return saves.length > 0 ? saves[0] : null;
  }

  async clearProjectSaves(projectId: string): Promise<void> {
    if (!this.db) return;

    // Keys-only index scan in one transaction: reading every record would
    // copy each project's full JSON snapshot just to learn its id.
    const tx = await this.createTransaction("readwrite");
    await new Promise<void>((resolve, reject) => {
      const store = tx.objectStore(AUTO_SAVE_STORE);
      const keys = store.index("projectId").getAllKeys(projectId);
      keys.onsuccess = () => {
        for (const id of keys.result) store.delete(id);
      };
      keys.onerror = () => reject(keys.error ?? new Error("Failed to list auto-saves"));
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? new Error("Auto-save clear aborted"));
      tx.onerror = () => reject(tx.error ?? new Error("Auto-save clear failed"));
    });
  }

  async clearAllSaves(): Promise<void> {
    if (!this.db) return;

    const tx = await this.createTransaction("readwrite");
    return new Promise((resolve, reject) => {
      const store = tx.objectStore(AUTO_SAVE_STORE);
      const request = store.clear();

      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? new Error("Clearing auto-saves aborted"));
      tx.onerror = () => reject(tx.error ?? new Error("Clearing auto-saves failed"));
      request.onerror = () =>
        reject(new Error(`Failed to clear: ${request.error?.message}`));
    });
  }

  updateConfig(config: Partial<AutoSaveConfig>): void {
    this.config = { ...this.config, ...config };
    this.config.maxSlots = Math.max(1, Math.floor(this.config.maxSlots) || 1);
    if (this.getProject) this.start(this.getProject);
  }

  getConfig(): AutoSaveConfig {
    return { ...this.config };
  }

  on(event: AutoSaveEventType, callback: AutoSaveEventCallback): void {
    if (!this.listeners.has(event)) {
      this.listeners.set(event, new Set());
    }
    this.listeners.get(event)!.add(callback);
  }

  off(event: AutoSaveEventType, callback: AutoSaveEventCallback): void {
    this.listeners.get(event)?.delete(callback);
  }

  private emit(event: AutoSaveEventType, data?: unknown): void {
    this.listeners.get(event)?.forEach((callback) => {
      try {
        callback(data);
      } catch (error) {
        console.error("[AutoSave] Event callback error:", error);
      }
    });
  }

  async forceSave(project: Project): Promise<void> {
    this.pendingProject = project;
    this.isDirty = true;
    this.dirtyRevision += 1;
    await this.saveIfDirty(true);
  }

  /**
   * Whether the given project has edits that have not been persisted to the
   * latest auto-save slot. Returns false for a pristine session (no edits yet)
   * and once the pending edits have been flushed. Used by the desktop
   * unsaved-changes guard on quit/close.
   */
  hasUnsavedChanges(project: Project): boolean {
    if (!this.isDirty) {
      return false;
    }
    return serializeProjectForAutoSave(project) !== this.lastSavedData;
  }

  destroy(): void {
    this.stop();
    if (this.db) {
      this.db.close();
      this.db = null;
    }
    this.listeners.clear();
  }
}

export const autoSaveManager = new AutoSaveManager();

export async function initializeAutoSave(): Promise<void> {
  await autoSaveManager.initialize();
}

export async function checkForRecovery(
  projectId?: string,
): Promise<AutoSaveMetadata[]> {
  return autoSaveManager.checkForRecovery(projectId);
}
