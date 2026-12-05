// Adapted from Orca (https://github.com/stablyai/orca, commit 4ecbd2556f), Copyright (c) 2026 Lovecast Inc., MIT License.
import "katex/dist/katex.min.css";
import Collaboration from "@tiptap/extension-collaboration";
import { EditorContent, ReactNodeViewRenderer, useEditor } from "@tiptap/react";
import { useEffect, useRef, useState } from "react";
import * as Y from "yjs";
import { type AiOutput, type AiOutputVersion, MIND_CONTENT_FIELD } from "../../../../core/api";
import { formatBytes } from "../../../../shared/bytes";
import { core } from "../../core";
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
import { artifactFileFormatLabel, artifactVersionName } from "./artifact-display-labels";
import { canOpenArtifact, openArtifact } from "./artifact-open";

const citationView = ReactNodeViewRenderer(CitationView, {
  as: "span",
  update: ({ oldNode, newNode, oldDecorations, newDecorations, updateProps }) => {
    if (newNode.type !== oldNode.type) return false;
    if (newNode !== oldNode || oldDecorations !== newDecorations) updateProps();
    return true;
  },
});

export function ArtifactPreview({
  item,
  version,
  onOpened,
}: {
  item: AiOutput;
  version: AiOutputVersion | null;
  onOpened?: () => void;
}) {
  const place = useTabPlace();
  if (item.kind === "note") {
    return <NotePreview item={item} version={version} />;
  }
  const canvasId = version?.canvas?.canvasId ?? item.canvas?.canvasId;
  if (item.kind === "canvas" && canvasId) {
    const versionNumber = version?.canvas?.versionNumber ?? item.canvas?.version;
    return (
      <div
        data-testid="artifact-preview-canvas"
        className="flex min-h-0 min-w-0 flex-1 flex-col bg-sheet"
      >
        <CanvasSandbox
          key={`${canvasId}:${versionNumber ?? "latest"}`}
          canvasId={canvasId}
          version={versionNumber}
          titleOverride={version?.name}
          groupId={place?.groupId}
          testId="artifact-canvas-sandbox"
        />
      </div>
    );
  }
  return <FilePreview item={item} version={version} onOpened={onOpened} />;
}

function NotePreview({ item, version }: { item: AiOutput; version: AiOutputVersion | null }) {
  const t = useT();
  const note = version?.note ?? item.note;
  const mindId = note?.mindId ?? "";
  const latestVersion = item.versions.at(-1)?.version ?? 1;
  const useSnapshot = Boolean(
    version &&
      version.version < latestVersion &&
      version.note?.hasSnapshot &&
      typeof core.readAiOutputNoteSnapshot === "function",
  );
  const versionId = version?.id ?? "";
  const [loaded, setLoaded] = useState<{ key: string; doc: Y.Doc } | null>(null);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    setLoaded(null);
    setUnavailable(false);
    if (item.deleted || mindId === "") return;
    let active = true;
    let ownedDoc: Y.Doc | null = null;
    let closeLive: (() => void) | null = null;

    const loadLive = (key: string) => {
      closeLive = openMindCopy(
        mindId,
        (opened) => {
          if (!active) return;
          if (!opened.doc) setUnavailable(true);
          else setLoaded({ key, doc: opened.doc });
        },
        () => {
          if (active) setUnavailable(true);
        },
      );
    };

    if (useSnapshot && versionId !== "") {
      void core
        .readAiOutputNoteSnapshot(versionId)
        .then((bytes) => {
          if (!active) return;
          if (!bytes) {
            loadLive(`live:${mindId}:${versionId}`);
            return;
          }
          const snapshotDoc = new Y.Doc();
          Y.applyUpdate(snapshotDoc, bytes);
          ownedDoc = snapshotDoc;
          setLoaded({ key: `snap:${versionId}`, doc: snapshotDoc });
        })
        .catch(() => {
          if (active) loadLive(`live:${mindId}:${versionId}`);
        });
    } else {
      loadLive(`live:${mindId}:${versionId}`);
    }

    return () => {
      active = false;
      closeLive?.();
      ownedDoc?.destroy();
    };
  }, [mindId, item.deleted, useSnapshot, versionId]);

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
  if (!loaded) {
    return (
      <div
        data-testid="artifact-preview-note-loading"
        className="flex min-h-0 flex-1 flex-col bg-sheet p-6"
      />
    );
  }
  return (
    <NoteReadOnlyEditor
      key={loaded.key}
      mindId={mindId}
      doc={loaded.doc}
      title={artifactVersionName(item, version, t)}
      focusBlockId={note?.firstBlockId ?? null}
    />
  );
}

function NoteReadOnlyEditor({
  mindId,
  doc,
  title,
  focusBlockId,
}: {
  mindId: string;
  doc: Y.Doc;
  title: string;
  focusBlockId: string | null;
}) {
  const t = useT();
  const writing = useWritingProperties(mindId);
  const scrollerRef = useRef<HTMLDivElement>(null);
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

  useEffect(() => {
    const container = scrollerRef.current;
    if (!container || !editor) return;
    const frame = requestAnimationFrame(() => {
      const target =
        (focusBlockId
          ? container.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(focusBlockId)}"]`)
          : null) ??
        container.querySelector<HTMLElement>("ins.proposal-insert, del.proposal-delete");
      target?.scrollIntoView({ block: "nearest" });
    });
    return () => cancelAnimationFrame(frame);
  }, [editor, focusBlockId]);

  return (
    <MindIdContext.Provider value={mindId}>
      <InReplyContext.Provider value={true}>
        <div
          ref={scrollerRef}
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

function FilePreview({
  item,
  version,
  onOpened,
}: {
  item: AiOutput;
  version: AiOutputVersion | null;
  onOpened?: () => void;
}) {
  const t = useT();
  const file = version?.file ?? item.file;
  const documentId = file?.documentId ?? item.file?.documentId ?? null;
  const liveDocument = useAppStore((state) =>
    documentId ? state.documents.find((each) => each.id === documentId) : undefined,
  );
  const name = liveDocument?.name || artifactVersionName(item, version, t);
  const kindLabel = artifactFileFormatLabel(item, t);
  const versionSize = version?.file?.size;
  const sizeBytes =
    typeof versionSize === "number" && versionSize > 0
      ? versionSize
      : (liveDocument?.size ?? item.file?.size ?? 0);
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
          <ArtifactKindIcon kind={item.kind} fileKind={file?.fileKind} data-size="18" />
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
              openArtifact(item, version);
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
