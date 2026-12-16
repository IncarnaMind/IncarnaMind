import {
  type ConversationBindingsMap,
  type ConversationFileLookup,
  lookupConversationFile,
  lookupHistoricalBinding,
} from "./conversationFilesPaths";
import type { ConversationFilePlan } from "./conversationFilesPlan";

/** A conversation's laid-out files as the sync keeps them between requests. */
export interface SavedConversationFiles {
  plan: ConversationFilePlan;
  libraryDir: string;
  roots: readonly string[];
  bindings: ConversationBindingsMap;
}

/** The file at `rawPath`; with `includeHistorical`, also a Document's earlier version laid out before. */
export function lookupSaved(
  saved: SavedConversationFiles | undefined,
  rawPath: string,
  options?: { readonly allowRelative?: boolean; readonly includeHistorical?: boolean },
): ConversationFileLookup | null {
  if (!saved) return null;
  const live = lookupConversationFile(saved.plan, rawPath, {
    roots: saved.roots,
    allowRelative: options?.allowRelative,
  });
  if (live || !options?.includeHistorical) return live;
  return lookupHistoricalBinding(saved.bindings, saved.libraryDir, rawPath, {
    roots: saved.roots,
    allowRelative: options.allowRelative,
  });
}

/** The laid-out file of a Document's current version, as its path in the conversation's folder. */
export function savedFileOf(
  saved: SavedConversationFiles | undefined,
  documentId: string,
): string | null {
  for (const entry of saved?.plan.byPath.values() ?? []) {
    if (entry.kind === "document" && entry.documentId === documentId) return entry.fullRelPath;
  }
  return null;
}
