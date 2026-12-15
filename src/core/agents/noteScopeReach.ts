import { hasSearchScope } from "../../shared/searchScope";
import type { AgentPairing, NoteScopeOutside, SearchScope } from "../api";
import { noteTranscripts } from "../meetings/oneItem";
import type { Database } from "../storage";

export type NoteScopeOutsideReader = (pairingId: string, mindId: string) => NoteScopeOutside | null;

export const noteStartResult = <K extends "started" | "sent">(
  kind: K,
  pairing: AgentPairing,
  conversationId: string,
  turnId: string,
  model: string | null,
  outside?: NoteScopeOutside | null,
) => ({ kind, pairing, conversationId, turnId, model, ...(outside && { scopeOutside: outside }) });

/** Live Tag ids among `wantedTags` that appear on at least one Document in `readable` (#4275). */
export function readableTagIds(
  db: Database,
  wantedTags: readonly string[] | undefined,
  shareTagNames: boolean,
  readable: ReadonlySet<string>,
): string[] {
  if (!wantedTags?.length || !shareTagNames || readable.size === 0) return [];
  const rows = db.all<{ tag_id: string }>(
    `SELECT DISTINCT dt.tag_id FROM document_tags dt
     JOIN tags t ON t.id = dt.tag_id AND t.deleted_at IS NULL
     WHERE dt.deleted_at IS NULL
       AND dt.tag_id IN (SELECT value FROM json_each(?))
       AND dt.document_id IN (SELECT value FROM json_each(?))`,
    [JSON.stringify(wantedTags), JSON.stringify([...readable])],
  );
  const allowed = new Set(rows.map((row) => row.tag_id));
  return wantedTags.filter((id) => allowed.has(id));
}

/** Live Document ids carrying any of `tagIds`. */
export function liveDocumentsWithTags(db: Database, tagIds: readonly string[]): string[] {
  if (tagIds.length === 0) return [];
  return db
    .all<{ document_id: string }>(
      `SELECT DISTINCT dt.document_id FROM document_tags dt
       JOIN documents d ON d.id = dt.document_id AND d.deleted_at IS NULL
       WHERE dt.deleted_at IS NULL AND dt.tag_id IN (SELECT value FROM json_each(?))`,
      [JSON.stringify(tagIds)],
    )
    .map((row) => row.document_id);
}

/** Whether `mindId` has a live meeting Transcript, queried on demand for one Note (#4292). */
export function noteHasTranscript(db: Database, mindId: string): boolean {
  return (
    db.get<{ ok: number }>(
      "SELECT 1 AS ok FROM documents WHERE meeting_mind_id = ? AND deleted_at IS NULL LIMIT 1",
      [mindId],
    ) !== undefined
  );
}

/** Resolves a Note's default search Documents: its chosen Search scope plus its own meeting Transcript (#4275). */
export function noteDefaultSearchDocuments(
  db: Database,
  mindId: string,
  chosen: SearchScope | null,
  resolveScope: (scope: SearchScope, mindId: string) => readonly string[] | null,
): string[] | null {
  if (!chosen || !hasSearchScope(chosen)) return null;
  const resolved = resolveScope(chosen, mindId) ?? [];
  const ownTranscripts = noteTranscripts(db)
    .filter((each) => each.mindId === mindId)
    .map((each) => each.documentId);
  return ownTranscripts.length > 0 ? [...new Set([...resolved, ...ownTranscripts])] : [...resolved];
}

export interface ResolveNoteScopeOutsideDeps {
  chosen: SearchScope | null;
  reads(scope: {
    folderIds: readonly string[];
    documentIds: readonly string[];
    tagIds?: readonly string[];
  }): {
    folderIds: string[];
    documentIds: string[];
  };
  folders(): readonly { id: string; name: string }[];
  documents(ids: readonly string[]): readonly { id: string }[];
  tagDocuments(tagIds: readonly string[]): readonly string[];
  sharesAll: boolean;
  wallOf(folderId: string | null): string | null;
  folderOfDoc(documentId: string): string | null;
}

/**
 * Reports whether a Note's chosen Search scope is wholly or partly outside the asked AI's reach,
 * naming the unreached kind (`folder` / `document` / `documents`) and whether a work wall blocks
 * an AI that was given All (#4275).
 */
export function resolveNoteScopeOutside(
  deps: ResolveNoteScopeOutsideDeps,
): NoteScopeOutside | null {
  const { chosen } = deps;
  if (!chosen || !hasSearchScope(chosen)) return null;
  const liveFolderIds = new Set(deps.folders().map((each) => each.id));
  const wantedFolders = chosen.folderIds.filter((id) => liveFolderIds.has(id));
  const wantedDocs = deps.documents(chosen.documentIds).map((each) => each.id);
  const tagDocs = chosen.tagIds.length > 0 ? deps.tagDocuments(chosen.tagIds) : [];
  const allDocs = [...new Set([...wantedDocs, ...tagDocs])];
  if (wantedFolders.length === 0 && allDocs.length === 0) return null;
  const allowed = deps.reads({ folderIds: wantedFolders, documentIds: allDocs });
  const allowedFolders = new Set(allowed.folderIds);
  const allowedDocs = new Set(allowed.documentIds);
  const outsideFolders = wantedFolders.filter((id) => !allowedFolders.has(id));
  if (outsideFolders.length > 0) {
    const walled = deps.sharesAll && outsideFolders.every((id) => deps.wallOf(id) !== null);
    return { target: "folder", ...(walled && { walled: true }) };
  }
  const outsideDocs = allDocs.filter((id) => !allowedDocs.has(id));
  if (outsideDocs.length > 0) {
    const walled =
      deps.sharesAll && outsideDocs.every((id) => deps.wallOf(deps.folderOfDoc(id)) !== null);
    return {
      target: outsideDocs.length === 1 ? "document" : "documents",
      ...(walled && { walled: true }),
    };
  }
  return null;
}

/**
 * Resolves the effective Search scope for a Note conversation request: explicit turn scope, saved
 * Note scope, lent example Documents, the Note's own Folder when it holds a readable Document, or
 * its own meeting Transcript (#4275, #4392). Shared by `ownAiConversations` and `conversationFiles`.
 */
export function createResolveAskScope(deps: {
  db: Database;
  readMindScope(mindId: string): SearchScope | null;
  resolveScope(scope: SearchScope, mindId: string): readonly string[] | null;
  exampleDocumentsOf(mindId: string): readonly string[] | null | undefined;
  folderOfMind(mindId: string): string | null;
  folderDocuments(pairingId: string, folderIds: readonly string[], mindId: string): string[];
}) {
  return (
    pairingId: string,
    mindId: string,
    explicitScope?: SearchScope,
  ): { documentIds: string[]; explicit: boolean } | null => {
    const heldTranscripts = noteTranscripts(deps.db);
    const otherTranscriptIds = new Set(
      heldTranscripts.filter((each) => each.mindId !== mindId).map((each) => each.documentId),
    );
    const excludeOtherTranscripts = (
      ids: readonly string[],
      explicitDocIds?: readonly string[],
    ) => {
      const explicitlyNamed = explicitDocIds ? new Set(explicitDocIds) : null;
      return ids.filter((id) => !otherTranscriptIds.has(id) || explicitlyNamed?.has(id) === true);
    };
    if (explicitScope && hasSearchScope(explicitScope)) {
      return {
        documentIds: excludeOtherTranscripts(
          deps.resolveScope(explicitScope, mindId) ?? [],
          explicitScope.documentIds,
        ),
        explicit: true,
      };
    }
    const chosen = deps.readMindScope(mindId);
    if (chosen !== null) {
      return hasSearchScope(chosen)
        ? {
            documentIds: excludeOtherTranscripts(
              deps.resolveScope(chosen, mindId) ?? [],
              chosen.documentIds,
            ),
            explicit: true,
          }
        : null;
    }
    const exampleDocs = deps.exampleDocumentsOf(mindId);
    if (exampleDocs && exampleDocs.length > 0) {
      return { documentIds: [...exampleDocs], explicit: false };
    }
    const folderId = deps.folderOfMind(mindId);
    if (folderId !== null) {
      const inFolder = excludeOtherTranscripts(deps.folderDocuments(pairingId, [folderId], mindId));
      if (inFolder.length > 0) return { documentIds: inFolder, explicit: false };
    }
    const ownTranscript = heldTranscripts.find((each) => each.mindId === mindId)?.documentId;
    if (ownTranscript) return { documentIds: [ownTranscript], explicit: false };
    return null;
  };
}
