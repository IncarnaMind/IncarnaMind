/**
 * Zero-dependency in-memory holder for the last restricted in-app copy (#4059, R2).
 *
 * Kept separate from `copyCitations.ts` so pure UI components (like `MetaLine`) can clear it on
 * their own clipboard writes without pulling in the editor or app store.
 */

/** Per-copy random HTML attribute used to recognise our own last copy in memory (#4059, R2). */
export const INTERNAL_COPY_MARK_ATTRIBUTE = "data-incarnamind-copy";

export interface InternalCopyRecord {
  view: object;
  noteKey: string | object;
  folderId: string | null;
  sliceJson: unknown;
  mark: string;
  html: string;
  plain: string;
}

let lastInternalCopy: InternalCopyRecord | null = null;

export function getLastInternalCopy(): InternalCopyRecord | null {
  return lastInternalCopy;
}

export function setLastInternalCopy(record: InternalCopyRecord | null): void {
  lastInternalCopy = record;
}

/** Clears any remembered in-app copy when another write overwrites the system clipboard (#4059, R2). */
export function clearLastInternalCopy(): void {
  lastInternalCopy = null;
}
