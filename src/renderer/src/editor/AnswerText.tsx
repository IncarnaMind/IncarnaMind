import { EditorContent, ReactNodeViewRenderer, useEditor } from "@tiptap/react";
import { useEffect, useRef, useState } from "react";
import * as Y from "yjs";
import type { RetainedFigureAnalysis, UncitedCheck } from "../../../core/api";
import type { NodeJSON } from "../../../shared/blockJson";
import { installFigureRuns, readFigureRunClosure } from "../../../shared/figureRuns";
import { useTableFades } from "../components/useTableFades";
import { useT } from "../i18n";
import { AnalysisTableView } from "./AnalysisTableView";
import { AnswerTableSlots } from "./answerTables";
import { CalculatedFigureView } from "./CalculatedFigureView";
import { CitationView } from "./CitationView";
import { checklistLabel } from "./checklistLabel";
import { CitationGlue, withCitationGlue } from "./citationGlue";
import { CitationNumbers } from "./citationNumbers";
import { CopyCitations } from "./copyCitations";
import { MissingNumberView, missingNumberWordsNow } from "./MissingNumberView";
import {
  type JudgedAnswer,
  JudgedAnswerContext,
  PictureSurfaceContext,
  RegenerateAnswerContext,
} from "./mindContext";
import { noteExtensions } from "./noteSchema";
import { OpenAsTable } from "./OpenAsTable";
import { PictureView } from "./PictureView";
import { UncheckedFigures } from "./uncheckedFigures";
import { setUncitedChecks, UncitedChecks } from "./uncitedChecks";

/** A Citation redraws when it changes, and when its number does (as in a Mind). */
const citationView = ReactNodeViewRenderer(CitationView, {
  as: "span",
  update: ({ oldNode, newNode, oldDecorations, newDecorations, updateProps }) => {
    if (newNode.type !== oldNode.type) return false;
    if (newNode !== oldNode || oldDecorations !== newDecorations) updateProps();
    return true;
  },
});

const NONE: readonly UncitedCheck[] = [];

/** Strips internal OCR-uncertainty brackets (⟦…⟧) an older stored Answer may still hold. */
const withoutScanBrackets = (blocks: readonly NodeJSON[]): NodeJSON[] =>
  blocks.map((node) => ({
    ...node,
    ...(typeof node.text === "string" && /[⟦⟧]/u.test(node.text)
      ? { text: node.text.replace(/[⟦⟧]/gu, "") }
      : {}),
    ...(node.content ? { content: withoutScanBrackets(node.content) } : {}),
  }));

const docOf = (blocks: readonly NodeJSON[]) => ({
  type: "doc",
  content: withCitationGlue(withoutScanBrackets(blocks)),
});

const editorPropsFor = (label: string) => ({
  attributes: {
    "data-testid": "assistant-answer-text",
    "aria-label": label,
    class: "mind-editor assistant-answer-text",
  },
});

/**
 * An Answer's text in the assistant (#201): its Blocks drawn by the note's own
 * schema and node views, read only, with its Citations numbered from 1, each
 * badge holding its check in the line. Text can be selected in it, to copy.
 * While the Answer is written its Blocks
 * are drawn again as they change, and only then. A table wider than the Answer
 * has "Open as a table" as an icon on its corner, greyed out until the Answer is written.
 */
export function AnswerText({
  blocks,
  figureRuns = [],
  label,
  streaming,
  regenerate = null,
  judged = null,
  onOpenTable = null,
  uncited = NONE,
}: {
  blocks: readonly NodeJSON[];
  figureRuns?: readonly RetainedFigureAnalysis[];
  label: string;
  streaming: boolean;
  /** Writes the Answer again; null in a read-only view. */
  regenerate?: (() => void) | null;
  /** The Answer itself, whose sentences are judged and can be checked again; null in a read-only view. */
  judged?: JudgedAnswer | null;
  onOpenTable?: ((table: NodeJSON) => void) | null;
  /** Its sentences with no Citation its judgement found the Passages it read don't back (#3410). */
  uncited?: readonly UncitedCheck[];
}) {
  const t = useT();
  const shown = useRef(JSON.stringify(blocks));
  const receipts = useRef(figureRuns);
  receipts.current = figureRuns;
  // The Analyses its figures came from, where their cards read them as a Note's cards read its own.
  const [runs] = useState(() => new Y.Doc());
  useEffect(() => {
    try {
      installFigureRuns(runs, figureRuns);
    } catch (error) {
      console.error(error);
    }
  }, [runs, figureRuns]);
  useEffect(() => () => runs.destroy(), [runs]);
  const editor = useEditor(
    {
      editable: false,
      enableCoreExtensions: { clipboardTextSerializer: false },
      shouldRerenderOnTransaction: false,
      content: docOf(blocks),
      editorProps: editorPropsFor(label),
      extensions: [
        // A calculated figure shows its marker and card here as in a Note (#2307).
        ...noteExtensions({
          citationView,
          checklistLabel,
          calculatedFigureView: ReactNodeViewRenderer(
            (props) => <CalculatedFigureView {...props} doc={runs} />,
            { as: "span" },
          ),
          missingNumberView: ReactNodeViewRenderer(MissingNumberView, { as: "span" }),
          missingNumberWords: missingNumberWordsNow,
          analysisTableView: ReactNodeViewRenderer(
            (props) => <AnalysisTableView {...props} doc={runs} />,
            { as: "span" },
          ),
          // A plot an Analysis drew is looked at at full size (#2377).
          pictureView: ReactNodeViewRenderer(PictureView),
        }),
        CitationGlue,
        CitationNumbers,
        CopyCitations.configure({
          figureRuns: (selected) => readFigureRunClosure(selected, receipts.current),
        }),
        AnswerTableSlots,
        // A figure an Answer read from a scan's unsure word shows quietly, with a "?" (#535).
        UncheckedFigures,
        UncitedChecks,
      ],
    },
    [],
  );

  const frame = useRef<HTMLDivElement>(null);
  useTableFades(frame, t("answer.table.label"));

  useEffect(() => {
    const next = JSON.stringify(blocks);
    if (next === shown.current || editor.isDestroyed) return;
    shown.current = next;
    editor.commands.setContent(docOf(blocks), { emitUpdate: false });
  }, [editor, blocks]);

  const uncitedKey = JSON.stringify(uncited);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the checks are read again only when their words change.
  useEffect(() => {
    if (!editor.isDestroyed) setUncitedChecks(editor.view, uncited);
  }, [editor, uncitedKey]);

  // When the language changes: relabelled.
  useEffect(() => {
    if (!editor.isDestroyed) editor.setOptions({ editorProps: editorPropsFor(label) });
  }, [editor, label]);

  return (
    // A quote not found offers to write the Answer again, from its Citation's card.
    <RegenerateAnswerContext.Provider value={regenerate}>
      <JudgedAnswerContext.Provider value={judged}>
        <PictureSurfaceContext.Provider value="answer">
          <div ref={frame} className="assistant-answer-frame">
            <EditorContent editor={editor} />
            {onOpenTable && (
              <OpenAsTable
                frame={frame}
                editor={editor}
                streaming={streaming}
                onOpen={onOpenTable}
              />
            )}
          </div>
        </PictureSurfaceContext.Provider>
      </JudgedAnswerContext.Provider>
    </RegenerateAnswerContext.Provider>
  );
}
