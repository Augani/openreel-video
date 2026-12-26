/**
 * Import batches picked while another batch is still importing.
 *
 * The Import media picker (and a drop) can deliver a second batch while the first one is still being
 * read, probed and added to the project. That batch must wait its turn, not be discarded: the file
 * input is cleared as soon as the change handler returns, so a dropped batch is the user's files
 * silently never arriving.
 */

export interface PendingImportBatch<Owner> {
  owner: Owner;
  files: readonly File[];
}

/** Hold a batch until the running one finishes. Empty batches are ignored. */
export function enqueueImportBatch<Owner>(pending: PendingImportBatch<Owner>[], owner: Owner, files: readonly File[]): void {
  if (files.length) pending.push({ owner, files });
}

/** The next batch whose editing session is still the live one; batches of a replaced project are dropped. */
export function takeNextImportBatch<Owner>(pending: PendingImportBatch<Owner>[], isLive: (owner: Owner) => boolean): PendingImportBatch<Owner> | null {
  while (pending.length) {
    const next = pending.shift()!;
    if (isLive(next.owner)) return next;
  }
  return null;
}

// A project can be reopened with the same ID but a different action executor.
// Keep the wait local to that editor session, including adjacent queued batches.
const importing = new WeakMap<object, {
  pending: number;
  success: boolean;
  done: Promise<boolean>;
  resolve: (ok: boolean) => void;
}>();

export function beginMediaBatch(executor: object): (ok: boolean) => void {
  let batch = importing.get(executor);
  if (!batch) {
    let resolve!: (ok: boolean) => void;
    const done = new Promise<boolean>((finish) => { resolve = finish; });
    batch = { pending: 0, success: true, done, resolve };
    importing.set(executor, batch);
  }
  batch.pending++;
  return (ok) => {
    batch.success &&= ok;
    if (--batch.pending === 0) {
      importing.delete(executor);
      batch.resolve(batch.success);
    }
  };
}

export function pendingMediaBatch(executor: object): Promise<boolean> | undefined {
  return importing.get(executor)?.done;
}
