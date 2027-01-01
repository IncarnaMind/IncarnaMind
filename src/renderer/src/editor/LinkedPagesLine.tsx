import type { Editor } from "@tiptap/core";
import { useEditorState } from "@tiptap/react";
import { useMemo } from "react";
import { ProblemLine } from "../components/ProblemLine";
import { itemOfTarget } from "../fileCheckStore";
import { useLanguage, useT } from "../i18n";
import { type AppState, useAppStore } from "../store";
import { useWebPages } from "../webPages";
import { linkedPagesOf, pagesNotAdded } from "./linkedPages";

/** The Folder what `targetId` checks is in, where the pages it links to go. */
export function folderOf(state: AppState, targetId: string | null): string | null {
  if (targetId === null) return null;
  const item = itemOfTarget(targetId);
  if (item?.kind !== "file")
    return state.minds.find((each) => each.id === targetId)?.folderId ?? null;
  const { documentId } = item;
  return state.library?.assignments.find((each) => each.documentId === documentId)?.groupId ?? null;
}

/** "Links to 13 web pages not in your Documents · Add…"; nothing once each is added (#5152). */
export function LinkedPagesLine({
  targetId,
  pages,
}: {
  targetId: string;
  pages: readonly string[];
}) {
  const t = useT();
  const language = useLanguage();
  const documents = useAppStore((state) => state.documents);
  const folderId = useAppStore((state) => folderOf(state, targetId));
  const missing = useMemo(() => pagesNotAdded(pages, documents), [pages, documents]);
  if (missing.length === 0) return null;
  return (
    <ProblemLine
      role="status"
      testId="linked-pages"
      className="mind-health-line"
      action={{
        label: t("checks.linkedPages.add"),
        testId: "linked-pages-add",
        onClick: () => useWebPages.getState().openDialog({ addresses: missing, folderId }),
      }}
    >
      {t(missing.length === 1 ? "checks.linkedPages.one" : "checks.linkedPages", {
        count: new Intl.NumberFormat(language).format(missing.length),
      })}
    </ProblemLine>
  );
}

/** The line on a Note's card. */
export function NoteLinkedPagesLine({ editor, mindId }: { editor: Editor; mindId: string }) {
  const doc = useEditorState({ editor, selector: ({ editor: current }) => current.state.doc });
  const pages = useMemo(() => linkedPagesOf(doc), [doc]);
  return <LinkedPagesLine targetId={mindId} pages={pages} />;
}
