import type { Logger, OwnAiRunner } from "../core/adapters";
import type { ConversationFilesAdapter } from "../core/agents/conversationFilesAdapter";
import { createConversationFilesStore, isConversationFilesEnabled } from "./conversationFiles";

/**
 * Builds the `conversationFiles` and `conversationFilesStore` CoreAdapters fields (#4392):
 * always wires `conversationFilesStore` so files laid out under a switch-on launch are still
 * removed in a switch-off launch, while setting `conversationFiles: true` only when enabled.
 */
export function createHostConversationFilesAdapters(
  ownAi: OwnAiRunner | undefined,
  conversationsRoot: () => string | null,
  stateFile?: string,
  argv: readonly string[] = process.argv,
  env: Readonly<Record<string, string | undefined>> = process.env,
  log?: Logger,
): { conversationFiles?: true; conversationFilesStore: ConversationFilesAdapter } {
  const enabled = isConversationFilesEnabled(argv, env);
  return {
    ...(enabled && { conversationFiles: true }),
    conversationFilesStore: createConversationFilesStore({
      folderOf: (key) => ownAi?.folder?.(key) ?? null,
      conversationsRoot,
      logAmbiguousOrphans: enabled,
      ...(stateFile && { stateFile }),
      ...(log && { log }),
    }),
  };
}
