import type { Logger, OwnAiRunner } from "../core/adapters";
import type { ConversationFilesAdapter } from "../core/agents/conversationFilesAdapter";
import { createConversationFilesStore } from "./conversationFiles";

/** Builds the `conversationFilesStore` CoreAdapters field for mirrored Library files (#4392). */
export function createHostConversationFilesAdapters(
  ownAi: OwnAiRunner | undefined,
  conversationsRoot: () => string | null,
  stateFile?: string,
  log?: Logger,
): { conversationFilesStore: ConversationFilesAdapter } {
  return {
    conversationFilesStore: createConversationFilesStore({
      folderOf: (key) => ownAi?.folder?.(key) ?? null,
      conversationsRoot,
      logAmbiguousOrphans: true,
      ...(stateFile && { stateFile }),
      ...(log && { log }),
    }),
  };
}
