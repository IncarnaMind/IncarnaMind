import { unverifiedFolderPathsOf } from "./conversationFilesAdapter";
import { createConversationFilesCleaner } from "./conversationFilesCleaner";
import { createCoreConversationFilesHooks } from "./conversationFilesHooks";
import { laidOutConversations } from "./conversationFilesLaidOut";
import { type ReachEvents, wireReachWatch } from "./conversationFilesReachWatch";

/** Wires mirrored-file turn hooks, cleaner, and clock helper for `createCore` (#4392). */
export function createCoreConversationFiles(
  deps: Omit<Parameters<typeof createCoreConversationFilesHooks>[0], "nowMs" | "adapters"> & {
    adapters: Parameters<typeof createCoreConversationFilesHooks>[0]["adapters"] & {
      now?(): Date;
    };
    agents: Parameters<typeof createCoreConversationFilesHooks>[0]["agents"] & {
      recordFilesClearFailed(pairingId: string, folderPath?: string): void;
    };
    onClearLeftBehind?: (path: string) => void;
    lifetime: AbortSignal;
    events: ReachEvents;
  },
) {
  const nowMs = () => (deps.adapters.now?.() ?? new Date()).getTime();
  // Told on every clear, so none says all is gone while a folder still holds files of ours (#4392).
  const reportClearLeftBehind = (folderPaths: readonly string[]): void => {
    if (deps.lifetime.aborted) return;
    for (const path of new Set(folderPaths.map((raw) => raw.trim()))) {
      if (path) deps.onClearLeftBehind?.(path);
    }
  };
  const recordClearFailed = (pairingId: string, folderPaths?: readonly string[]): void => {
    if (deps.lifetime.aborted) return;
    const paths = folderPaths && folderPaths.length > 0 ? folderPaths : [undefined];
    try {
      for (const path of paths) deps.agents.recordFilesClearFailed(pairingId, path);
    } catch (error) {
      // Storage that refused the clearing may refuse its record too: a later sweep clears again.
      console.error("A conversation's files that couldn't be cleared weren't recorded.", error);
    }
  };
  const conversationFiles = createCoreConversationFilesHooks({
    ...deps,
    nowMs,
    onClearFailed: (pairingId, error) => {
      const paths = unverifiedFolderPathsOf(error);
      if (pairingId) recordClearFailed(pairingId, paths);
      reportClearLeftBehind(paths);
    },
  });
  const watch = conversationFiles.reachWatch;
  if (watch) {
    wireReachWatch(watch, deps.events, deps.lifetime, () =>
      laidOutConversations(deps.db, deps.adapters.conversationFilesStore, deps.lifetime),
    );
  }
  const conversationFilesClear = createConversationFilesCleaner(
    deps.adapters.conversationFilesStore,
    conversationFiles,
    recordClearFailed,
    reportClearLeftBehind,
  );
  return { conversationFiles, conversationFilesClear, reportClearLeftBehind, nowMs };
}
