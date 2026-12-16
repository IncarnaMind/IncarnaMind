import type * as Y from "yjs";
import type { SearchScope } from "../../../../core/api";
import { setMindScope } from "../../../../shared/mindScope";
import {
  chosenScope,
  NO_SCOPE,
  resolveNoteConversationScope,
} from "../../../../shared/searchScope";
import { useConversationFilesEnabled } from "../../agentNote";
import { folderWallOf } from "../../folders";
import { useT } from "../../i18n";
import { useMindScope } from "../../keptScope";
import { useFolderHoldsDocuments } from "../../scopeDocuments";
import { allExamples, useAppStore } from "../../store";
import { splitLeftOutSuffix } from "./noteAskUnderFloor";

export interface AllScopeFallback {
  label: string;
  suffix?: string;
  suffixNoun?: string;
  suffixAfter?: string;
  title: string;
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
  const allShort =
    leftOutCount > 0 ? t("composer.scope.leftOut.short", { count: leftOutCount }) : allBase;
  const allFallback: AllScopeFallback =
    leftOutCount > 0 && allFull.startsWith(allBase)
      ? {
          label: allBase,
          ...splitLeftOutSuffix(
            allFull.slice(allBase.length),
            allShort.startsWith(allBase) ? allShort.slice(allBase.length) : "",
          ),
          title: allFull,
        }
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
