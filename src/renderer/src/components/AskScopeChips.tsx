import { useState } from "react";
import type * as Y from "yjs";
import type { DocumentKind, SearchScope } from "../../../core/api";
import { setMindScope } from "../../../shared/mindScope";
import {
  chosenScope,
  hasSearchScope,
  NO_SCOPE,
  resolveNoteConversationScope,
  type ScopeKind,
  splitDocumentMiddle,
} from "../../../shared/searchScope";
import { useConversationFilesEnabled } from "../agentNote";
import { folderWallOf } from "../folders";
import { useLanguage, useT } from "../i18n";
import { useMindScope } from "../keptScope";
import { folderName } from "../linkedFolders";
import { useFolderHoldsDocuments } from "../scopeDocuments";
import { allExamples, useAppStore } from "../store";
import { DocumentLineIcon, FolderLineIcon, RemoveIcon, SearchLineIcon, TagLineIcon } from "./icons";

const MAX_VISIBLE_CHIPS = 3;

interface ScopeChipItem {
  kind: ScopeKind;
  id: string;
  name: string;
  deleted: boolean;
  documentKind?: DocumentKind;
  walled: boolean;
  title: string;
}

function removeFromScope(scope: SearchScope, kind: ScopeKind, id: string): SearchScope | null {
  const next: SearchScope = {
    folderIds: kind === "folder" ? scope.folderIds.filter((each) => each !== id) : scope.folderIds,
    tagIds: kind === "tag" ? scope.tagIds.filter((each) => each !== id) : scope.tagIds,
    documentIds:
      kind === "document" ? scope.documentIds.filter((each) => each !== id) : scope.documentIds,
  };
  return hasSearchScope(next) ? next : null;
}

function useResolvedScopeItems(
  scope: SearchScope,
  walledFolderId: string | null = null,
): ScopeChipItem[] {
  const t = useT();
  const groups = useAppStore((state) => state.library?.groups);
  const diskFolders = useAppStore((state) => state.folders);
  const linkedFolders = useAppStore((state) => state.linkedFolders);
  const tags = useAppStore((state) => state.tags);
  const documents = useAppStore((state) => state.documents);

  const items: ScopeChipItem[] = [];
  for (const id of scope.folderIds) {
    const folder = groups?.find((each) => each.id === id);
    const disk = folder ? undefined : diskFolders.find((each) => each.id === id);
    const linked = folder || disk ? undefined : linkedFolders.find((each) => each.folderId === id);
    const resolvedName = folder?.name ?? disk?.name ?? (linked ? folderName(linked.path) : null);
    const deleted = resolvedName === null;
    const name = resolvedName ?? t("scope.chip.deleted.folder");
    const walled = walledFolderId !== null && id === walledFolderId;
    items.push({
      kind: "folder",
      id,
      name,
      deleted,
      walled,
      title: deleted
        ? t("scope.chip.deleted")
        : walled
          ? t("scope.chip.wall", { name })
          : t("scope.chip.folder", { name }),
    });
  }
  for (const id of scope.tagIds) {
    const tag = tags?.find((each) => each.id === id);
    const deleted = !tag;
    const name = tag?.name ?? t("scope.chip.deleted.tag");
    items.push({
      kind: "tag",
      id,
      name,
      deleted,
      walled: false,
      title: deleted ? t("scope.chip.deleted") : t("scope.chip.tag", { name }),
    });
  }
  for (const id of scope.documentIds) {
    const document = documents.find((each) => each.id === id);
    const deleted = !document;
    const name = document?.name ?? t("scope.chip.deleted.document");
    items.push({
      kind: "document",
      id,
      name,
      deleted,
      documentKind: document?.kind ?? "text",
      walled: false,
      title: deleted ? t("scope.chip.deleted") : t("scope.chip.document", { name }),
    });
  }
  return items;
}

function ScopeIcon({ item }: { item: Pick<ScopeChipItem, "kind" | "documentKind"> }) {
  if (item.kind === "folder") {
    return <FolderLineIcon className="note-ask-chip-icon" aria-hidden="true" />;
  }
  if (item.kind === "tag") {
    return <TagLineIcon className="note-ask-chip-icon" aria-hidden="true" />;
  }
  return (
    <DocumentLineIcon
      kind={item.documentKind ?? "text"}
      className="note-ask-chip-icon"
      aria-hidden="true"
    />
  );
}

/**
 * Individual removable scope chips for Home's ask box (#4275): up to three chips plus a "+N more"
 * pill, kept on one line whenever they fit and wrapping at narrow widths.
 */
export function AskScopeChips({
  scope,
  onChange,
  testIdPrefix,
  walledFolderId = null,
}: {
  scope: SearchScope;
  onChange(next: SearchScope | null): void;
  testIdPrefix: "home-ask-scope" | "note-ask-scope";
  walledFolderId?: string | null;
}) {
  const t = useT();
  const language = useLanguage();
  const [expanded, setExpanded] = useState(false);
  const items = useResolvedScopeItems(scope, walledFolderId);

  if (items.length === 0) return null;
  const hiddenCount = Math.max(0, items.length - MAX_VISIBLE_CHIPS);
  const showingAll = expanded || hiddenCount === 0;
  const visible = showingAll ? items : items.slice(0, MAX_VISIBLE_CHIPS);
  const sep = language === "zh-CN" ? "、" : ", ";
  const hiddenNames = items
    .slice(MAX_VISIBLE_CHIPS)
    .map((each) => each.name)
    .join(sep);

  return (
    <div
      className="ask-scope-chips"
      data-testid={`${testIdPrefix}-chips`}
      data-many={items.length > 2 ? "" : undefined}
    >
      {visible.map((item) => (
        <span
          key={`${item.kind}:${item.id}`}
          data-testid={`${testIdPrefix}-chip`}
          data-scope-kind={item.kind}
          data-scope-id={item.id}
          data-deleted={item.deleted ? "" : undefined}
          data-walled={item.walled ? "" : undefined}
          title={item.title}
          className={`note-ask-input-quote ask-scope-chip ${item.deleted ? "ask-scope-chip--deleted" : ""}`}
        >
          <ScopeIcon item={item} />
          <span className="truncate">{item.name}</span>
          {!item.walled && (
            <button
              type="button"
              data-testid={`${testIdPrefix}-remove`}
              aria-label={t("scope.chip.remove", { name: item.name })}
              title={t("scope.chip.remove", { name: item.name })}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => onChange(removeFromScope(scope, item.kind, item.id))}
              className="scope-chip-remove"
            >
              <RemoveIcon />
            </button>
          )}
        </span>
      ))}
      {hiddenCount > 0 && !expanded && (
        <button
          type="button"
          data-testid={`${testIdPrefix}-more`}
          aria-label={t("scope.chip.moreLabel", { count: hiddenCount })}
          title={hiddenNames}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => setExpanded(true)}
          className="note-ask-input-quote ask-scope-more"
        >
          {t("scope.chip.more", { count: hiddenCount })}
        </button>
      )}
      {hiddenCount > 0 && expanded && (
        <button
          type="button"
          data-testid={`${testIdPrefix}-fewer`}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => setExpanded(false)}
          className="note-ask-input-quote ask-scope-more"
        >
          {t("scope.chip.fewer")}
        </button>
      )}
    </div>
  );
}

/**
 * Compact single-chip summary for a Note's foot (#4275), sitting on the same bottom row as the
 * Note's own chip: one Folder or Document shows its name; several Documents show "N Documents"
 * (with every name in its tooltip). Its × clears the Note's Search scope.
 */
export function NoteScopeChip({
  scope,
  onClear,
  walledFolderId = null,
  allFallback,
}: {
  scope: SearchScope;
  onClear(): void;
  walledFolderId?: string | null;
  allFallback?: { label: string; suffix?: string; title: string };
}) {
  const t = useT();
  const language = useLanguage();
  const items = useResolvedScopeItems(scope, walledFolderId);
  const first = items[0];
  if (!first) {
    if (!allFallback) return null;
    return (
      <span
        data-testid="note-ask-scope-chip"
        data-scope-kind="all"
        data-scope-count={0}
        data-scope-fixed=""
        title={allFallback.title}
        className="note-ask-input-quote note-ask-scope-chip"
      >
        <SearchLineIcon className="note-ask-chip-icon" aria-hidden="true" />
        <span className="note-ask-scope-text">
          <span className="note-ask-scope-name">{allFallback.label}</span>
          {allFallback.suffix && (
            <span className="note-ask-scope-suffix">{allFallback.suffix}</span>
          )}
        </span>
      </span>
    );
  }

  const only = items.length === 1;
  const allDocuments = items.every((each) => each.kind === "document");
  const deletedCount = items.filter((each) => each.deleted).length;
  const allDeleted = deletedCount === items.length;
  const someDeleted = deletedCount > 0 && !allDeleted;
  const sep = language === "zh-CN" ? "、" : ", ";
  const baseLabel = only
    ? first.name
    : allDocuments
      ? t("scope.chip.count.documents", { count: items.length })
      : t("scope.chip.count.items", { count: items.length });
  const label = only
    ? baseLabel
    : allDeleted
      ? t(deletedCount === 1 ? "scope.chip.count.deleted.one" : "scope.chip.count.deleted", {
          count: deletedCount,
        })
      : someDeleted
        ? t(
            deletedCount === 1
              ? "scope.chip.count.withDeleted.one"
              : "scope.chip.count.withDeleted",
            { label: baseLabel, count: deletedCount },
          )
        : baseLabel;
  const tooltip = only ? first.title : items.map((each) => each.name).join(sep);
  const walled = only && first.walled;
  const removeLabel = only ? t("scope.chip.remove", { name: first.name }) : t("scope.chip.clear");

  const fixed = !only;
  const middle =
    only && (first.kind === "document" || first.kind === "folder") && !first.deleted
      ? splitDocumentMiddle(label)
      : null;

  return (
    <span
      data-testid="note-ask-scope-chip"
      data-scope-kind={only ? first.kind : allDocuments ? "documents" : "mixed"}
      data-scope-count={items.length}
      data-scope-fixed={fixed ? "" : undefined}
      data-deleted={allDeleted ? "" : undefined}
      data-has-deleted={someDeleted ? "" : undefined}
      data-walled={walled ? "" : undefined}
      title={tooltip}
      className={`note-ask-input-quote note-ask-scope-chip ${allDeleted ? "ask-scope-chip--deleted" : ""}`}
    >
      <ScopeIcon
        item={allDocuments ? { kind: "document", documentKind: first.documentKind } : first}
      />
      {middle ? (
        <span className="note-ask-scope-text">
          <span className="note-ask-scope-name">{middle.head}</span>
          <span className="note-ask-scope-tail">{middle.tail}</span>
        </span>
      ) : (
        <span className="truncate">{label}</span>
      )}
      {!walled && (
        <button
          type="button"
          data-testid="note-ask-scope-remove"
          aria-label={removeLabel}
          title={removeLabel}
          onMouseDown={(event) => event.preventDefault()}
          onClick={onClear}
          className="scope-chip-remove"
        >
          <RemoveIcon />
        </button>
      )}
    </span>
  );
}

/** Reads a Note's Search scope and wall state for the Note's foot chip (#4275, #4392). */
export function useNoteScopeControl(
  doc: Y.Doc | undefined,
  folderId: string | null | undefined,
  mindId?: string,
) {
  const t = useT();
  const conversationFiles = useConversationFilesEnabled();
  const groups = useAppStore((state) => state.library?.groups);
  const documentWalls = useAppStore((state) => state.library?.documentWalls);
  const documents = useAppStore((state) => state.documents);
  const exampleLinkedFolderId = useAppStore((state) =>
    mindId
      ? (allExamples(state).find((each) => each.mindId === mindId)?.linkedFolderId ?? null)
      : null,
  );
  let ownTranscriptId: string | null = null;
  const exampleDocumentIds: string[] = [];
  if (mindId) {
    for (const each of documents) {
      if (
        each.meetingMindId === mindId &&
        (ownTranscriptId === null || each.id < ownTranscriptId)
      ) {
        ownTranscriptId = each.id;
      }
      if (exampleLinkedFolderId !== null && each.linkedFolderId === exampleLinkedFolderId) {
        exampleDocumentIds.push(each.id);
      }
    }
  }
  const savedScope = useMindScope(doc);
  const folder = folderId ?? null;
  const walledFolderId = folder && groups ? folderWallOf(groups, folder) : null;
  const folderHoldsDocument = useFolderHoldsDocuments(folder);
  const effectiveScope = resolveNoteConversationScope({
    chosen: savedScope,
    folderId: folder,
    folderHoldsDocument,
    walledFolderId,
    ownTranscriptId,
    exampleDocumentIds,
    wallOfFolder: groups ? (id) => folderWallOf(groups, id) : undefined,
    documentWallOf: documentWalls ? (id) => documentWalls[id] ?? null : undefined,
  });
  const leftOutCount = groups?.filter((group) => group.keepInside).length ?? 0;
  const emptyFolderName =
    folder !== null && !folderHoldsDocument && savedScope === null
      ? (groups?.find((group) => group.id === folder)?.name ?? null)
      : null;
  const allBase = t("composer.scope.all");
  const allFull =
    leftOutCount === 0
      ? allBase
      : t(leftOutCount === 1 ? "composer.scope.leftOut.one" : "composer.scope.leftOut", {
          count: leftOutCount,
        });
  const allFallback =
    leftOutCount > 0 && allFull.startsWith(allBase)
      ? { label: allBase, suffix: allFull.slice(allBase.length), title: allFull }
      : {
          label: allFull,
          title:
            leftOutCount > 0
              ? allFull
              : emptyFolderName !== null
                ? t("scope.chip.allEmptyFolder", { folder: emptyFolderName })
                : t("assistant.searchesAll"),
        };
  const onScopeChange = doc
    ? (next: SearchScope | null) => {
        if (next === null) {
          setMindScope(
            doc,
            conversationFiles &&
              folder === null &&
              (ownTranscriptId !== null || exampleDocumentIds.length > 0)
              ? NO_SCOPE
              : chosenScope(NO_SCOPE, folder),
          );
          return;
        }
        setMindScope(doc, chosenScope(next, folder));
      }
    : undefined;
  return {
    scope: conversationFiles ? effectiveScope : savedScope,
    allScopeFallback: conversationFiles ? allFallback : undefined,
    onScopeChange,
    walledFolderId,
  };
}
