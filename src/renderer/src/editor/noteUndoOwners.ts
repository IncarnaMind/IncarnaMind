import type { Undoable } from "../undo";

const owners = new WeakMap<Undoable, string>();

/** Marks an `Undoable` on the app's stack as belonging to `mindId` so Note Undo reaches it (#4166). */
export function forNote(mindId: string, change: Undoable): Undoable {
  owners.set(change, mindId);
  return change;
}

export const noteOwnerOf = (change: Undoable): string | undefined => owners.get(change);
