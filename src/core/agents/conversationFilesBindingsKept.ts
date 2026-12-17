import type { ConversationFilesTarget } from "./conversationFilesAdapter";
import {
  type ConversationBindingsMap,
  mergeConversationBindings,
  updateDocumentBindings,
} from "./conversationFilesPaths";
import type { ConversationFileEntry } from "./conversationFilesPlan";

/**
 * Each conversation's path bindings and reserved paths across its layouts, so a path once bound to
 * a Document never goes to another while the app runs (#4392).
 */
export function createKeptBindings() {
  const bindingsByConv = new Map<string, ConversationBindingsMap>();
  const reservedByConv = new Map<string, Set<string>>();
  return {
    /** What a new layout of the conversation starts from: kept bindings and those on disk. */
    before(conversationId: string, target: ConversationFilesTarget | null | undefined) {
      const merged = mergeConversationBindings(
        bindingsByConv.get(conversationId),
        target?.bindings,
      );
      const reserved = new Set<string>(reservedByConv.get(conversationId) ?? []);
      for (const path of target?.reservedPaths ?? []) reserved.add(path);
      return {
        merged,
        reserved,
        reservedPaths: reserved.size > 0 ? [...reserved] : undefined,
        next: (entries: readonly ConversationFileEntry[]) =>
          updateDocumentBindings(merged, entries),
      };
    },
    keep(conversationId: string, next: ConversationBindingsMap, reserved: ReadonlySet<string>) {
      bindingsByConv.set(conversationId, next);
      if (reserved.size > 0) reservedByConv.set(conversationId, new Set(reserved));
    },
    forget(conversationId: string) {
      bindingsByConv.delete(conversationId);
      reservedByConv.delete(conversationId);
    },
    forgetAll() {
      bindingsByConv.clear();
      reservedByConv.clear();
    },
  };
}
