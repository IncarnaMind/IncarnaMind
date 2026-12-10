import { hasSearchScope, oneFolderOf } from "../../shared/searchScope";
import { ALL_SHARED_ID, type Document, type SearchScope } from "../api";
import type { Database } from "../storage";
import type { AgentNoteFolderParts } from "./access";
import type { AgentNoteSearchScope } from "./noteRequestPrompt";
import {
  liveDocumentsWithTags,
  type NoteScopeOutsideReader,
  noteHasTranscript,
  noteStartResult,
  resolveNoteScopeOutside,
} from "./noteScopeReach";

export interface NoteScopeReaders {
  /** The Note's chosen Search scope (`mindScopeIn`) filtered to `pairingId`'s reach; null when unscoped (#4275). */
  noteSearchScope?: NoteSearchScopeReader;
  noteScopeOutside?: NoteScopeOutsideReader;
}

export { type NoteScopeOutsideReader, noteStartResult };

/**
 * Default Document set for `search` when the AI gave no `folderIds` in a Note conversation
 * whose Note has a chosen Search scope (#4275). Bounded by `allowedIds`; never refuses.
 */
export function defaultNoteSearchScope(
  mindId: string | null,
  folderIds: unknown,
  preferredOf: ((mindId: string) => readonly string[] | null) | undefined,
  allowedIds: () => readonly string[],
): string[] | null {
  if (mindId === null) return null;
  if (folderIds !== undefined && (!Array.isArray(folderIds) || folderIds.length > 0)) return null;
  const preferred = preferredOf?.(mindId) ?? null;
  if (preferred === null) return null;
  const allowed = new Set(allowedIds());
  return [...new Set(preferred)].filter((id) => allowed.has(id));
}

export interface ResolveNoteSearchScopeDeps {
  chosen: SearchScope | null;
  reads(scope: {
    folderIds: readonly string[];
    documentIds: readonly string[];
    tagIds?: readonly string[];
  }): {
    folderIds: string[];
    documentIds: string[];
    tagIds?: string[];
  };
  folders(): readonly { id: string; name: string }[];
  tags(): readonly { id: string; name: string }[];
  documents(ids: readonly string[]): readonly { id: string; name: string }[];
  chosenDocuments?(scope: SearchScope): readonly string[];
  resolveScope?(scope: SearchScope): readonly string[] | null;
  folderParts(folderId: string): AgentNoteFolderParts | null;
  hasTranscript?(): boolean;
}

/**
 * Resolves a Note's chosen Search scope into the named Folders, Documents, Tags, and (for a
 * single Folder) folder parts that `promptOf` includes in each request (#4275).
 */
export function resolveNoteSearchScope(
  deps: ResolveNoteSearchScopeDeps,
): AgentNoteSearchScope | null {
  const { chosen } = deps;
  if (!chosen || !hasSearchScope(chosen)) return null;
  const allowed = deps.reads({
    folderIds: chosen.folderIds,
    documentIds: chosen.documentIds,
    tagIds: chosen.tagIds,
  });
  const folderById = new Map(deps.folders().map((each) => [each.id, each.name]));
  const tagById = new Map(deps.tags().map((each) => [each.id, each.name]));
  const docById = new Map(deps.documents(allowed.documentIds).map((each) => [each.id, each.name]));
  const folders = allowed.folderIds.flatMap((id) => {
    const name = folderById.get(id);
    return name !== undefined ? [{ id, name }] : [];
  });
  const tags = (allowed.tagIds ?? []).flatMap((id) => {
    const name = tagById.get(id);
    return name !== undefined ? [{ id, name }] : [];
  });
  const documents = allowed.documentIds.flatMap((id) => {
    const name = docById.get(id);
    return name !== undefined ? [{ id, name }] : [];
  });
  // Preserve an empty chosen scope object so callers don't fall back to the Note's Folder when every chosen item became unreachable (#4275).
  if (folders.length === 0 && tags.length === 0 && documents.length === 0) {
    let narrowed = false;
    if (deps.hasTranscript?.()) {
      const chosenDocs = deps.chosenDocuments?.(chosen) ?? [];
      if (chosenDocs.length > 0) {
        const resolved = deps.resolveScope ? new Set(deps.resolveScope(chosen) ?? []) : null;
        const inWall = resolved ? chosenDocs.filter((id) => resolved.has(id)) : chosenDocs;
        const readable =
          inWall.length > 0 ? deps.reads({ folderIds: [], documentIds: inWall }).documentIds : [];
        narrowed = chosenDocs.length > readable.length;
      }
    }
    return { folders: [], documents: [], ...(narrowed && { narrowed: true as const }) };
  }
  const singleFolder = oneFolderOf(chosen);
  const folderParts =
    singleFolder && allowed.folderIds.includes(singleFolder)
      ? deps.folderParts(singleFolder)
      : null;
  return {
    folders,
    documents,
    ...(tags.length > 0 && { tags }),
    ...(folderParts && { folderParts }),
  };
}

export type NoteSearchScopeReader = (
  pairingId: string,
  mindId: string,
  startedVersion?: string | null,
  deliveryVerified?: boolean,
) => AgentNoteSearchScope | null;

export function resolvePromptScope(
  readers: {
    noteSearchScope?: NoteSearchScopeReader;
    noteFolderParts?(
      pairingId: string,
      mindId: string,
      startedVersion?: string | null,
      deliveryVerified?: boolean,
    ): AgentNoteFolderParts | null;
  },
  pairingId: string,
  mindId: string,
  grant: { programVersion?(): string | null },
  deliveryVerified: boolean,
  withFolderFallback: boolean,
): {
  searchScope: AgentNoteSearchScope | null;
  folderParts: AgentNoteFolderParts | null;
  disclosureParts: AgentNoteFolderParts | null;
} {
  const startedVersion = grant.programVersion?.();
  const searchScope =
    readers.noteSearchScope?.(pairingId, mindId, startedVersion, deliveryVerified) ?? null;
  const folderParts =
    !withFolderFallback || searchScope
      ? null
      : (readers.noteFolderParts?.(pairingId, mindId, startedVersion, deliveryVerified) ?? null);
  return { searchScope, folderParts, disclosureParts: searchScope?.folderParts ?? folderParts };
}

/** Builds `liveDocuments`, `noteSearchScope` and `noteScopeOutside` callbacks for `createOwnAiConversations` (#4275). */
export function createNoteScopeCallbacks(deps: {
  db: Database;
  readMindScope(mindId: string): SearchScope | null;
  chosenDocuments(scope: SearchScope): readonly string[];
  resolveScope(scope: SearchScope, mindId: string): readonly string[] | null;
  agents: {
    reads(
      pairingId: string,
      scope: {
        folderIds: readonly string[];
        documentIds: readonly string[];
        tagIds?: readonly string[];
      },
      mindId: string,
      opts?: { hosted?: boolean },
    ): { folderIds: string[]; documentIds: string[]; tagIds?: string[] };
    settings(): { pairings: readonly { id: string; folderIds: readonly string[] }[] };
    folderParts(
      pairingId: string,
      folderId: string,
      startedVersion?: string | null,
      deliveryVerified?: boolean,
    ): AgentNoteFolderParts | null;
  };
  library: {
    folders(): readonly { id: string; name: string }[];
    wallOf(folderId: string): string | null;
    folderOfDocument(documentId: string): string | null;
  };
  tags(): readonly { id: string; name: string }[];
  documents(ids: readonly string[]): readonly Document[];
}) {
  const reads = (
    pid: string,
    scope: {
      folderIds: readonly string[];
      documentIds: readonly string[];
      tagIds?: readonly string[];
    },
    mid: string,
  ) => deps.agents.reads(pid, scope, mid, { hosted: true });
  return {
    liveDocuments: (pairingId: string, mindId: string, documentIds: readonly string[]) => {
      const ids =
        documentIds.length === 0
          ? []
          : reads(pairingId, { folderIds: [], documentIds }, mindId).documentIds;
      return classifyLiveDocuments(ids.length > 0 ? deps.documents(ids) : []);
    },
    noteSearchScope: (
      pairingId: string,
      mindId: string,
      startedVersion?: string | null,
      deliveryVerified?: boolean,
    ) =>
      resolveNoteSearchScope({
        chosen: deps.readMindScope(mindId),
        reads: (scope) => reads(pairingId, scope, mindId),
        folders: () => deps.library.folders(),
        tags: deps.tags,
        documents: deps.documents,
        chosenDocuments: deps.chosenDocuments,
        resolveScope: (scope) => deps.resolveScope(scope, mindId),
        folderParts: (folderId) =>
          deps.agents.folderParts(pairingId, folderId, startedVersion, deliveryVerified),
        hasTranscript: () => noteHasTranscript(deps.db, mindId),
      }),
    noteScopeOutside: (pairingId: string, mindId: string) =>
      resolveNoteScopeOutside({
        chosen: deps.readMindScope(mindId),
        reads: (scope) => reads(pairingId, scope, mindId),
        folders: () => deps.library.folders(),
        documents: deps.documents,
        tagDocuments: (tagIds) => liveDocumentsWithTags(deps.db, tagIds),
        sharesAll:
          deps.agents
            .settings()
            .pairings.find((p) => p.id === pairingId)
            ?.folderIds.includes(ALL_SHARED_ID) === true,
        wallOf: (folderId) => (folderId === null ? null : deps.library.wallOf(folderId)),
        folderOfDoc: (docId) => deps.library.folderOfDocument(docId),
      }),
  };
}

/** Splits reachable Documents into readable vs unreadable for a Note conversation's scope (#4275). */
export function classifyLiveDocuments(docs: readonly Document[]): {
  readable: Map<string, { id: string; name: string; contentHash: string }>;
  unreadable: Map<
    string,
    { documentId: string; name: string; reason: "processing" | "failed" | "no-text" }
  >;
} {
  const readable = new Map<string, { id: string; name: string; contentHash: string }>();
  const unreadable = new Map<
    string,
    { documentId: string; name: string; reason: "processing" | "failed" | "no-text" }
  >();
  for (const doc of docs) {
    const isReadable =
      doc.fileStatus !== "missing" &&
      (doc.status === "ready" || doc.status === "embedding" || doc.status === "waiting-for-model");
    if (isReadable) {
      readable.set(doc.id, { id: doc.id, name: doc.name, contentHash: doc.contentHash });
    } else {
      const reason =
        doc.status === "no-text"
          ? "no-text"
          : doc.status === "queued" || doc.status === "extracting"
            ? "processing"
            : "failed";
      unreadable.set(doc.id, { documentId: doc.id, name: doc.name, reason });
    }
  }
  return { readable, unreadable };
}

/** Shapes a Folder's whole-Document part summary for `folderParts` / `noteFolderParts` (#4275). */
export function summarizeFolderParts<TPlan extends { plan: readonly unknown[]; handle: string }>(
  folderId: string,
  name: string,
  documentIds: readonly string[],
  unread: readonly { id: string }[],
  line: string | null,
  countParts: (readIds: string[]) => { plan: TPlan; tokens: number } | { plan: null },
  handOver: (plan: TPlan) => void,
): AgentNoteFolderParts {
  const unreadIds = new Set(unread.map((each) => each.id));
  const readIds = documentIds.filter((id) => !unreadIds.has(id));
  const said: AgentNoteFolderParts = {
    folderId,
    name,
    documents: documentIds.length,
    ...(line !== null && { unread: line, unreadDocumentIds: unread.map((each) => each.id) }),
  };
  if (readIds.length === 0) return said;
  const counted = countParts(readIds);
  if (counted.plan === null || !("tokens" in counted)) return { ...said, tooMuch: true };
  const { plan, tokens } = counted;
  if (plan.plan.length === 0) return said;
  if (plan.plan.length === 1) return { ...said, whole: { parts: 1, tokens } };
  handOver(plan);
  return { ...said, whole: { parts: plan.plan.length, tokens, plan: plan.handle } };
}
