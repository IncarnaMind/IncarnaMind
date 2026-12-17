import type { UndoStack, UndoStep } from "./editorUndo";

const takenOutListeners = new WeakMap<object, Set<(steps: ReadonlySet<UndoStep>) => void>>();

/**
 * Takes steps out of a Note's history, from both of its stacks: ⌘Z and ⇧⌘Z no longer reach them,
 * and what follows them hears it (`onTakenOut`). What is done next is a step of its own.
 */
export function takeOutOfHistory(manager: UndoStack, steps: ReadonlySet<UndoStep>): void {
  if (steps.size === 0) return;
  const without = (stack: UndoStep[]) =>
    stack.splice(0, stack.length, ...stack.filter((step) => !steps.has(step)));
  without(manager.undoStack);
  without(manager.redoStack);
  manager.stopCapturing();
  for (const listener of [...(takenOutListeners.get(manager) ?? [])]) listener(steps);
}

export function onTakenOut(
  manager: UndoStack,
  listener: (steps: ReadonlySet<UndoStep>) => void,
): () => void {
  const listeners = takenOutListeners.get(manager) ?? new Set();
  takenOutListeners.set(manager, listeners);
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
