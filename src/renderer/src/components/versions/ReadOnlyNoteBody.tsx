import Collaboration from "@tiptap/extension-collaboration";
import { EditorContent, ReactNodeViewRenderer, useEditor } from "@tiptap/react";
import { useEffect, useState } from "react";
import * as Y from "yjs";
import { MIND_CONTENT_FIELD } from "../../../../core/api";
import { figureRunsFor } from "../../../../shared/figureRuns";
import { AnalysisTableView } from "../../editor/AnalysisTableView";
import { CalculatedFigureView } from "../../editor/CalculatedFigureView";
import { CitationView } from "../../editor/CitationView";
import { checklistLabel } from "../../editor/checklistLabel";
import { CitationGlue } from "../../editor/citationGlue";
import { CitationNumbers } from "../../editor/citationNumbers";
import { CopyCitations } from "../../editor/copyCitations";
import { useFastEditorUnmount } from "../../editor/fastEditorUnmount";
import { MissingNumberView, missingNumberWordsNow } from "../../editor/MissingNumberView";
import { InReplyContext, MindIdContext } from "../../editor/mindContext";
import { noteExtensions } from "../../editor/noteSchema";
import { PictureView } from "../../editor/PictureView";
import { useWritingProperties } from "../../mindStyles";
import { useAppStore } from "../../store";

const citationView = ReactNodeViewRenderer(CitationView, {
  as: "span",
  update: ({ oldNode, newNode, oldDecorations, newDecorations, updateProps }) => {
    if (newNode.type !== oldNode.type) return false;
    if (newNode !== oldNode || oldDecorations !== newDecorations) updateProps();
    return true;
  },
});

/** Renders a Note's historical Yjs snapshot read-only using the Note editor's exact schema. */
export function ReadOnlyNoteBody({
  mindId,
  snapshot,
  label,
}: {
  mindId: string;
  snapshot: Uint8Array;
  label: string;
}) {
  const [doc, setDoc] = useState<Y.Doc | null>(null);

  useEffect(() => {
    const next = new Y.Doc();
    Y.applyUpdate(next, snapshot);
    setDoc(next);
    return () => {
      next.destroy();
    };
  }, [snapshot]);

  if (!doc) return null;
  return <ReadOnlyNoteDoc mindId={mindId} doc={doc} label={label} />;
}

function ReadOnlyNoteDoc({ mindId, doc, label }: { mindId: string; doc: Y.Doc; label: string }) {
  const writing = useWritingProperties(mindId);
  const editor = useEditor(
    {
      editable: false,
      shouldRerenderOnTransaction: false,
      enableCoreExtensions: { clipboardTextSerializer: false },
      editorProps: {
        attributes: {
          "data-testid": "version-note-readonly",
          "aria-label": label,
          class: "mind-editor",
        },
      },
      extensions: [
        ...noteExtensions({
          citationView,
          checklistLabel,
          calculatedFigureView: ReactNodeViewRenderer(
            (props) => <CalculatedFigureView {...props} doc={doc} />,
            { as: "span" },
          ),
          missingNumberView: ReactNodeViewRenderer(MissingNumberView, { as: "span" }),
          missingNumberWords: missingNumberWordsNow,
          analysisTableView: ReactNodeViewRenderer(
            (props) => <AnalysisTableView {...props} doc={doc} />,
            { as: "span" },
          ),
          pictureView: ReactNodeViewRenderer(PictureView),
        }),
        CitationGlue,
        CitationNumbers,
        CopyCitations.configure({
          figureRuns: (selected) => figureRunsFor(doc, selected),
          folderId: () =>
            useAppStore.getState().minds.find((each) => each.id === mindId)?.folderId ?? null,
          mindId: () => mindId,
        }),
        Collaboration.configure({
          document: doc,
          field: MIND_CONTENT_FIELD,
        }),
      ],
    },
    [doc, mindId],
  );
  useFastEditorUnmount(editor);

  return (
    <div className="min-h-0 flex-1 overflow-y-auto bg-sheet px-9 py-7" style={writing}>
      <div className="mx-auto max-w-[68ch]">
        <MindIdContext.Provider value={mindId}>
          <InReplyContext.Provider value={false}>
            <EditorContent editor={editor} />
          </InReplyContext.Provider>
        </MindIdContext.Provider>
      </div>
    </div>
  );
}
