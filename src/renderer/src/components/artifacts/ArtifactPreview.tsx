// Adapted from Orca (https://github.com/stablyai/orca, commit 4ecbd2556f), Copyright (c) 2026 Lovecast Inc., MIT License.
import "katex/dist/katex.min.css";
import Collaboration from "@tiptap/extension-collaboration";
import { EditorContent, ReactNodeViewRenderer, useEditor } from "@tiptap/react";
import { useEffect, useState } from "react";
import type * as Y from "yjs";
import { type AiOutput, MIND_CONTENT_FIELD } from "../../../../core/api";
import { formatBytes } from "../../../../shared/bytes";
import { AnalysisTableView } from "../../editor/AnalysisTableView";
import { CalculatedFigureView } from "../../editor/CalculatedFigureView";
import { CitationView } from "../../editor/CitationView";
import { checklistLabel } from "../../editor/checklistLabel";
import { CitationGlue } from "../../editor/citationGlue";
import { CitationNumbers } from "../../editor/citationNumbers";
import { MissingNumberView, missingNumberWordsNow } from "../../editor/MissingNumberView";
import { InReplyContext, MindIdContext } from "../../editor/mindContext";
import { noteExtensions } from "../../editor/noteSchema";
import { PictureView } from "../../editor/PictureView";
import { useT } from "../../i18n";
import { openMindCopy } from "../../mindCopies";
import { useWritingProperties } from "../../mindStyles";
import { useAppStore } from "../../store";
import { CanvasSandbox } from "../canvases/CanvasSandbox";
import { ArtifactKindIcon, OpenLineIcon } from "../icons";
import { ProblemLine } from "../ProblemLine";
import { useTabPlace } from "../tabs/tabItems";
import { buttonStyle } from "../ui";
import { artifactFileFormatLabel, artifactName } from "./artifact-display-labels";
import { canOpenArtifact, openArtifact } from "./artifact-open";

const citationView = ReactNodeViewRenderer(CitationView, {
  as: "span",
  update: ({ oldNode, newNode, oldDecorations, newDecorations, updateProps }) => {
    if (newNode.type !== oldNode.type) return false;
    if (newNode !== oldNode || oldDecorations !== newDecorations) updateProps();
    return true;
  },
});

export function ArtifactPreview({ item, onOpened }: { item: AiOutput; onOpened?: () => void }) {
  const place = useTabPlace();
  if (item.kind === "note") {
    return <NotePreview item={item} />;
  }
  if (item.kind === "canvas" && item.canvas) {
    return (
      <div
        data-testid="artifact-preview-canvas"
        className="flex min-h-0 min-w-0 flex-1 flex-col bg-sheet"
      >
        <CanvasSandbox
          key={item.canvas.canvasId}
          canvasId={item.canvas.canvasId}
          groupId={place?.groupId}
          testId="artifact-canvas-sandbox"
        />
      </div>
    );
  }
  return <FilePreview item={item} onOpened={onOpened} />;
}

function NotePreview({ item }: { item: AiOutput }) {
  const t = useT();
  const mindId = item.note?.mindId ?? "";
  const [doc, setDoc] = useState<Y.Doc | null>(null);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    setDoc(null);
    setUnavailable(false);
    if (item.deleted || mindId === "") return;
    let active = true;
    const close = openMindCopy(
      mindId,
      (opened) => {
        if (!active) return;
        if (!opened.doc) setUnavailable(true);
        else setDoc(opened.doc);
      },
      () => {
        if (active) setUnavailable(true);
      },
    );
    return () => {
      active = false;
      close();
    };
  }, [mindId, item.deleted]);

  if (item.deleted || mindId === "") {
    return (
      <div
        data-testid="artifact-preview-note-deleted"
        className="flex min-h-0 flex-1 flex-col items-center justify-center bg-sheet p-6 text-center"
      >
        <p className="text-ui text-ink-meta">{t("artifacts.deleted.note")}</p>
      </div>
    );
  }
  if (unavailable) {
    return (
      <div className="flex min-h-0 flex-1 flex-col bg-sheet p-6">
        <ProblemLine role="status" testId="artifact-preview-note-unavailable">
          {t("artifacts.preview.unavailable")}
        </ProblemLine>
      </div>
    );
  }
  if (!doc) {
    return (
      <div
        data-testid="artifact-preview-note-loading"
        className="flex min-h-0 flex-1 flex-col bg-sheet p-6"
      />
    );
  }
  return (
    <NoteReadOnlyEditor key={mindId} mindId={mindId} doc={doc} title={artifactName(item, t)} />
  );
}

function NoteReadOnlyEditor({ mindId, doc, title }: { mindId: string; doc: Y.Doc; title: string }) {
  const t = useT();
  const writing = useWritingProperties(mindId);
  const editor = useEditor(
    {
      editable: false,
      shouldRerenderOnTransaction: false,
      editorProps: {
        attributes: {
          "data-testid": "artifact-note-editor",
          "aria-label": t("artifacts.preview.noteLabel", { title }),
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
        Collaboration.configure({
          document: doc,
          field: MIND_CONTENT_FIELD,
        }),
      ],
    },
    [doc, mindId],
  );

  return (
    <MindIdContext.Provider value={mindId}>
      <InReplyContext.Provider value={true}>
        <div
          data-testid="artifact-preview-note"
          className="thin-scrollbar min-h-0 flex-1 overflow-y-auto bg-sheet px-8 py-6"
          style={writing}
        >
          <div className="mx-auto max-w-[680px]">
            <h1 className="mb-4 font-sans text-title font-semibold text-ink">{title}</h1>
            <EditorContent editor={editor} />
          </div>
        </div>
      </InReplyContext.Provider>
    </MindIdContext.Provider>
  );
}

function FilePreview({ item, onOpened }: { item: AiOutput; onOpened?: () => void }) {
  const t = useT();
  const liveDocument = useAppStore((state) =>
    item.file?.documentId
      ? state.documents.find((each) => each.id === item.file?.documentId)
      : undefined,
  );
  const name = liveDocument?.name || artifactName(item, t);
  const kindLabel = artifactFileFormatLabel(item, t);
  const sizeBytes = liveDocument?.size ?? item.file?.size ?? 0;
  const sizeLabel = sizeBytes > 0 ? formatBytes(sizeBytes, t) : null;
  const openable = canOpenArtifact(item);

  return (
    <div
      data-testid="artifact-preview-file"
      className="flex min-h-0 flex-1 flex-col items-center justify-center bg-sheet p-8 text-center"
    >
      <div className="flex w-full max-w-sm flex-col items-center gap-3 rounded-lg border border-rule bg-frame px-6 py-7">
        <span
          aria-hidden="true"
          className="inline-flex size-10 items-center justify-center rounded-md border border-rule bg-sheet text-ink-secondary"
        >
          <ArtifactKindIcon kind={item.kind} fileKind={item.file?.fileKind} data-size="18" />
        </span>
        <div className="min-w-0 max-w-full space-y-1">
          <p data-testid="artifact-file-name" title={name} className="truncate text-ui text-ink">
            {name}
          </p>
          <p data-testid="artifact-file-meta" className="text-small text-ink-meta">
            {[kindLabel, sizeLabel].filter(Boolean).join(" · ")}
          </p>
        </div>
        {item.deleted ? (
          <p data-testid="artifact-file-deleted" className="text-small text-ink-meta">
            {t("artifacts.deleted.file")}
          </p>
        ) : (
          <button
            type="button"
            data-testid="artifact-file-open"
            disabled={!openable}
            onClick={() => {
              if (!openable) return;
              openArtifact(item);
              onOpened?.();
            }}
            className={buttonStyle("primary", "md")}
          >
            <OpenLineIcon />
            <span>{t("artifacts.openInLibrary")}</span>
          </button>
        )}
      </div>
    </div>
  );
}
