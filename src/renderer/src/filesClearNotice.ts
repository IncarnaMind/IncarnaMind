import { TranslatableError } from "../../core/errors";
import { core } from "./core";
import { useAppStore } from "./store";

let installed = false;

/**
 * Surfaces a folder a clear left holding copies, each time a clear says so, through the app's
 * Problem notice (drawn inside an open Settings modal too) (#4392).
 */
export function installFilesClearNotice(): void {
  if (installed) return;
  installed = true;
  core.on("agents.filesClearLeftBehind", ({ path }) => {
    const trimmed = path.trim();
    if (!trimmed) return;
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
}
