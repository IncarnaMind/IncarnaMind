import { useEffect, useState } from "react";
import type { ClaimCheckScope, SearchScope } from "../../core/api";
import type { MessageKey } from "../../shared/i18n";
import { type ScopeKind, scopeName } from "../../shared/searchScope";
import { core } from "./core";
import { useT } from "./i18n";
import { DELETED_NAMES, type ScopeLibrary, scopeCounts } from "./scope";
import { type AppState, useAppStore } from "./store";

/** The Library as the window holds it, for what reads Folders, filings and walls. */
export const libraryOf = (state: AppState): ScopeLibrary => ({
  folders: state.folders,
  groups: state.library?.groups,
  tags: state.tags,
  documents: state.documents,
  assignments: state.library?.assignments,
  documentWalls: state.library?.documentWalls,
  minds: state.minds,
});

export const useFolderHoldsDocuments = (folderId: string | null): boolean =>
  useAppStore(
    (state) => folderId !== null && (scopeCounts(libraryOf(state)).get(folderId) ?? 0) > 0,
  );

/** As `useFolderHoldsDocuments`, read now: a Question asked outside React searches the same. */
export const folderHoldsDocumentsNow = (folderId: string | null): boolean =>
  folderId !== null && (scopeCounts(libraryOf(useAppStore.getState())).get(folderId) ?? 0) > 0;

/**
 * Whether a Search scope holds no Document that can be searched now (#748):
 * false for none (every Document), and until the core has answered. Asked
 * again when Documents come or change.
 */
export function useScopeEmpty(scope: SearchScope | null): boolean {
  return useScopeDocumentCount(scope, { everyDocument: false }) === 0;
}

/**
 * How many Documents a Search scope holds that can be searched now; null scope: every Document,
 * unless `everyDocument` is false. Null until the core has answered, or for a scope not asked
 * about. Asked again when Documents come or change.
 */
export function useScopeDocumentCount(
  scope: SearchScope | null,
  { everyDocument = true }: { everyDocument?: boolean } = {},
): number | null {
  // Kept with the scope it counts: another scope's count is never this one's while it is asked.
  const [counted, setCounted] = useState<{ wanted: string; count: number | null } | null>(null);
  const wanted = scope ? JSON.stringify(scope) : everyDocument ? "null" : null;
  const state = useAppStore((store) =>
    [
      ...store.documents.map((each) => `${each.id}:${each.status}:${each.fileStatus}`),
      // A Folder or Tag deleted, or a Document moved into one, changes what the scope holds.
      ...store.folders.map((each) => each.id),
      ...(store.library?.groups ?? []).map((each) => each.id),
      ...store.tags.map((each) => each.id),
      ...store.documents.map((each) => `${each.id}:${each.tags.length}:${each.folderId}`),
    ].join("|"),
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: `state` is when to ask again.
  useEffect(() => {
    if (wanted === null) {
      setCounted(null);
      return;
    }
    let current = true;
    core
      .countScopeDocuments(JSON.parse(wanted) as SearchScope | null)
      .then((count) => {
        if (current) setCounted({ wanted, count });
      })
      .catch((error: unknown) => {
        console.warn("Couldn't count the Documents of a Search scope.", error);
        if (current) setCounted({ wanted, count: null });
      });
    return () => {
      current = false;
    };
  }, [wanted, state]);
  return counted !== null && counted.wanted === wanted ? counted.count : null;
}

/**
 * For the Check of a Note with no Search scope of its own, asked while `shown`: the AI that runs it
 * and how many Documents it may search, when fewer than every Document (#4292). Asked again when
 * Documents or what the AI was given change.
 */
export function useCheckReach(
  mindId: string,
  shown: boolean,
): { agent: string; documents: number } | null {
  const [reach, setReach] = useState<{ agent: string; documents: number } | null>(null);
  const [asked, setAsked] = useState(0);
  const documents = useAppStore((store) =>
    store.documents.map((each) => `${each.id}:${each.status}:${each.fileStatus}`).join("|"),
  );
  useEffect(() => core.on("agents.changed", () => setAsked((each) => each + 1)), []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `documents` and `asked` are when to ask again.
  useEffect(() => {
    if (!shown) {
      setReach(null);
      return;
    }
    let current = true;
    core
      .checkReach(mindId)
      .then((found) => {
        if (current) setReach(found);
      })
      .catch((error: unknown) => {
        console.warn("Couldn't read what the AI that checks this Note may search.", error);
        if (current) setReach(null);
      });
    return () => {
      current = false;
    };
  }, [mindId, shown, documents, asked]);
  return reach;
}

/**
 * A Search scope as a check's card names it: its first Folder, Tag or Document as named now
 * (`deleted` since: its kind's deleted name), and how many more it names; null for every Document.
 */
export function useScopeName(
  scope: SearchScope | null,
): { name: string; more: number; kind: ScopeKind; deleted: boolean } | null {
  const t = useT();
  const folders = useAppStore((state) => state.folders);
  const groups = useAppStore((state) => state.library?.groups);
  const deletedGroups = useAppStore((state) => state.library?.deletedGroups);
  const tags = useAppStore((state) => state.tags);
  const documents = useAppStore((state) => state.documents);
  if (!scope) return null;
  const named = scopeName(scope, (kind, id) => {
    const found =
      kind === "folder"
        ? [...folders, ...(groups ?? []), ...(deletedGroups ?? [])].find((each) => each.id === id)
        : kind === "tag"
          ? tags.find((each) => each.id === id)
          : documents.find((each) => each.id === id);
    return found?.name ?? null;
  });
  return (
    named && {
      name: named.name ?? t(DELETED_NAMES[named.kind]),
      more: named.more,
      kind: named.kind,
      deleted: named.name === null,
    }
  );
}

/** The chosen Documents a landed check couldn't search, as one line under its scope (#4292). */
export function useNotReadLine(scope: ClaimCheckScope): string | null {
  const t = useT();
  const documents = useAppStore((state) => state.documents);
  if (!scope.chosen || !scope.searched) return null;
  const searched = new Set(scope.searched.documentIds);
  const left = scope.chosen.documentIds.filter((id) => !searched.has(id));
  const first = left[0];
  if (first === undefined) return null;
  const name =
    documents.find((each) => each.id === first)?.name ?? t("scope.chip.deleted.document");
  return left.length === 1
    ? t("claim.checkedIn.notRead", { name })
    : t("claim.checkedIn.notRead.more", { name, count: left.length - 1, total: left.length });
}

const GONE: Record<ScopeKind, MessageKey> = {
  folder: "checks.problem.scope.gone.folder",
  tag: "checks.problem.scope.gone.tag",
  document: "checks.problem.scope.gone.document",
};

/**
 * Why a check found nothing to check against in the Search scope the User set for the Mind:
 * the one item it names was deleted, it holds no Documents, or only the file the Mind was made from.
 */
export function useEmptyScopeLine(
  chosen: { scope: SearchScope; onlyLeftOut: boolean } | null,
): string | null {
  const t = useT();
  const named = useScopeName(chosen?.scope ?? null);
  if (!chosen || !named) return null;
  if (named.deleted && named.more === 0) return t(GONE[named.kind]);
  const why = chosen.onlyLeftOut ? "ownFile" : "empty";
  return named.more > 0
    ? t(`checks.problem.scope.${why}.more`, {
        scope: named.name,
        count: named.more,
        total: named.more + 1,
      })
    : t(`checks.problem.scope.${why}`, { scope: named.name });
}
