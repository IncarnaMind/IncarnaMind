/**
 * A file's or a Canvas's check (#4170) held in an editor nobody sees, as a reply's is (`Reply`): the Note's own
 * marks, cards and requests read the checks from it. Its `EditorContent` must be mounted, hidden.
 */
import { ReactNodeViewRenderer, useEditor } from "@tiptap/react";
import { useEffect, useLayoutEffect, useMemo } from "react";
import * as Y from "yjs";
import type { NoteFooting } from "../../../shared/claimChecks";
import { versionsNow } from "../../../shared/readAlike";
import { CitationView } from "../editor/CitationView";
import { checklistLabel } from "../editor/checklistLabel";
import {
  ClaimChecks,
  setClaimContext,
  setClaimEveryResult,
  setClaimInline,
} from "../editor/claimChecks";
import { useFastEditorUnmount } from "../editor/fastEditorUnmount";
import { noteExtensions } from "../editor/noteSchema";
import { useEveryCheckResult } from "../editor/useEveryCheckResult";
import type { FileCheckView } from "../fileCheck";
import { type CheckItem, itemKey } from "../itemCheck";
import { parseCheckDoc } from "../replyDoc";
import { useAppStore } from "../store";
import { useKeptInsideOf } from "../turnWall";

/** What a check is of, and the Folder it reads from. */
export interface CheckPlace {
  item: Extract<CheckItem, { kind: "file" | "canvas" }>;
  folderId: string | null;
}

/** The Folder of a Document, as the Library holds it now. */
export const useDocumentFolder = (documentId: string): string | null =>
  useAppStore(
    (app) =>
      app.library?.assignments.find((each) => each.documentId === documentId)?.groupId ?? null,
  );

const citationView = ReactNodeViewRenderer(CitationView, { as: "span" });
const NO_FOOTING: NoteFooting = new Map();

/**
 * `editable`: for what reads only an editable Note's sentences, as a request to fix them does; the
 * editor is never shown and keeps nothing, so no edit can reach the check.
 */
export function useCheckEditor(file: FileCheckView | null, place: CheckPlace, editable = false) {
  const state = file?.checkDoc.state ?? null;
  const targetId = file?.checkDoc.targetId ?? null;
  const blocks = useMemo(() => {
    if (!state) return null;
    const parsed = parseCheckDoc(state);
    parsed.doc.destroy();
    return parsed.blocks;
  }, [state]);
  const doc = useMemo(() => {
    if (!state) return null;
    const made = new Y.Doc();
    Y.applyUpdate(made, state);
    return made;
  }, [state]);
  useEffect(() => () => doc?.destroy(), [doc]);

  const documents = useAppStore((app) => (app.status.kind === "ready" ? app.documents : null));
  const { folderId } = place;
  const keptInside = useKeptInsideOf();
  const everyResult = useEveryCheckResult(itemKey(place.item));

  const editor = useEditor(
    {
      editable,
      shouldRerenderOnTransaction: false,
      editorProps: { attributes: { role: "presentation" } },
      content: { type: "doc", content: [{ type: "paragraph" }] },
      extensions: [
        ...noteExtensions({ citationView, checklistLabel, uniqueIds: false }),
        ClaimChecks,
      ],
    },
    [],
  );
  useFastEditorUnmount(editor);

  // Before the marks are placed, which read the checks from it.
  useLayoutEffect(() => {
    if (editor.isDestroyed) return;
    const versions = documents === null ? null : versionsNow(documents);
    setClaimInline(editor.view, true);
    setClaimEveryResult(editor.view, everyResult);
    setClaimContext(editor.view, {
      footing: NO_FOOTING,
      versions,
      folderId,
      scope: null,
      keptInside,
    });
    editor.commands.setContent(
      { type: "doc", content: blocks && blocks.length > 0 ? blocks : [{ type: "paragraph" }] },
      { emitUpdate: false },
    );
  }, [editor, blocks, documents, folderId, keptInside, everyResult]);

  return { editor, doc, blocks, targetId, everyResult };
}
