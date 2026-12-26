import type { Document } from "../../core/api";
import { core } from "./core";

let preloadRegistered: (() => Promise<unknown>) | null = null;

/** Registers `App.tsx`'s lazy `Workspace` loader so `store.ts` can await it without pulling renderer bundles into node typecheck. */
export function registerWorkspacePreloader(loader: () => Promise<unknown>): void {
  preloadRegistered = loader;
}

export function awaitWorkspacePreload(): Promise<void> {
  if (!preloadRegistered) return Promise.resolve();
  return preloadRegistered().then(
    () => undefined,
    () => undefined,
  );
}

const EXTRACTING_STATES: ReadonlySet<Document["status"]> = new Set(["queued", "extracting"]);

/**
 * Waits briefly for a newly created example folder's Documents to finish extracting so the
 * example Note's Citations are already checked and numbered before first paint (#5269).
 */
export async function waitForExampleDocuments(
  linkedFolderId: string | null | undefined,
  timeoutMs = 2500,
): Promise<void> {
  if (!linkedFolderId) return;
  const initial = await core.listDocuments({ linkedFolderId }).catch(() => []);
  const pending = new Set(
    initial.filter((doc) => EXTRACTING_STATES.has(doc.status)).map((doc) => doc.id),
  );
  if (pending.size === 0) return;
  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      stop();
      resolve();
    };
    const stop = core.on("document.status", (doc) => {
      if (!pending.has(doc.id)) return;
      if (!EXTRACTING_STATES.has(doc.status)) {
        pending.delete(doc.id);
        if (pending.size === 0) finish();
      }
    });
    const timer = setTimeout(finish, timeoutMs);
    void core
      .listDocuments({ linkedFolderId })
      .then((latest) => {
        for (const doc of latest) {
          if (!EXTRACTING_STATES.has(doc.status)) pending.delete(doc.id);
        }
        if (pending.size === 0) finish();
      })
      .catch(() => undefined);
  });
}
