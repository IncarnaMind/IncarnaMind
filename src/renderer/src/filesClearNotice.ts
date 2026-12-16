import { TranslatableError } from "../../core/errors";
import { core } from "./core";
import { useAppStore } from "./store";

let installed = false;
const reportedPaths = new Set<string>();

/**
 * Surfaces an unverified mirrored-copy folder once per folder per run where the clear was asked
 * for, through the app's Problem notice (drawn inside an open Settings modal too) (#4392).
 */
export function installFilesClearNotice(): void {
  if (installed) return;
  installed = true;
  core.on("agents.filesClearLeftBehind", ({ path }) => {
    const trimmed = path.trim();
    if (!trimmed || reportedPaths.has(trimmed)) return;
    reportedPaths.add(trimmed);
    useAppStore.getState().reportError(
      new TranslatableError({
        key: "agents.activity.filesClearFailed.at",
        values: { path: trimmed },
      }),
    );
  });
}

/** Clears module state between unit tests. */
export function resetFilesClearNoticeForTest(): void {
  installed = false;
  reportedPaths.clear();
}
