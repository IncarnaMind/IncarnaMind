import { create } from "zustand";
import type { MindCheckEarly } from "../../core/api";
import { core } from "./core";

/**
 * By Note: the sentences its Check this Note run checks before it marks them (#1624), drawn as
 * checking in the margin. They live in the window only; the Note's own marks come once the run
 * has named every claim.
 */
export const useEarlyChecks = create<{ byMind: Readonly<Record<string, MindCheckEarly>> }>()(
  () => ({ byMind: {} }),
);

export function heardEarlyCheck(event: MindCheckEarly): void {
  useEarlyChecks.setState(({ byMind }) => {
    const next = { ...byMind };
    if (event.sentences.length > 0) next[event.mindId] = event;
    else delete next[event.mindId];
    return { byMind: next };
  });
}

/** Seeds live checking marks on window hydration without overwriting a live event already received (#4036). */
export function hydrateEarlyCheck(event: MindCheckEarly): void {
  if (event.sentences.length === 0) return;
  useEarlyChecks.setState(({ byMind }) => {
    if (byMind[event.mindId]) return { byMind };
    return { byMind: { ...byMind, [event.mindId]: event } };
  });
}

core.on("mindCheck.early", heardEarlyCheck);
