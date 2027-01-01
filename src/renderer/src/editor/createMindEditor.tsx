import type { ComputePositionConfig } from "@floating-ui/dom";
import { Editor, Extension } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import {
  DragHandlePlugin,
  defaultComputePositionConfig,
  dragHandlePluginDefaultKey,
  normalizeNestedOptions,
} from "@tiptap/extension-drag-handle";
import { Focus, Placeholder } from "@tiptap/extensions";
import { ReactNodeViewRenderer } from "@tiptap/react";
import * as Y from "yjs";
import {
  ANSWER_BLOCK,
  BLOCK_ID_ATTRIBUTE,
  MIND_CONTENT_FIELD,
  NOTE_TAB_NODE,
} from "../../../core/api";
import { writingTime } from "../../../shared/blockTimes";
import { figureRunsFor } from "../../../shared/figureRuns";
import { shortcutLabel } from "../commands/keymap";
import { citationNumbersShown } from "../commands/page";
import { meetingTemplateSlashItems } from "../components/meetings/MeetingTemplatePicker";
import { core } from "../core";
import { drawnCommentIds } from "../earlierComments";
import { translateNow } from "../i18n";
import { fillNextIn, fillStateIn } from "../meetingFillSteps";
import { useMeetings } from "../meetings";
import { isWritingIn } from "../mindStatus";
import { writingAsAsked } from "../ownAiInNote";
import { useAppStore } from "../store";
import { askForSuggestion, describeSuggestion } from "../suggestions";
import { hasWallOutsideFolder } from "../walls";
import { AnalysisTableView } from "./AnalysisTableView";
import { AnswerView } from "./AnswerView";
import { AppliedEditLine } from "./appliedEditLine";
import { BlockCommands } from "./blockCommands";
import { BlockOrigins } from "./blockOrigins";
import { CalculatedFigureView } from "./CalculatedFigureView";
import { ChartView } from "./ChartView";
import { CitationView } from "./CitationView";
import { CodeBlockView } from "./CodeBlockView";
import { comparisonCellView } from "./ComparisonCellView";
import { ComparisonRowView } from "./ComparisonRowView";
import { ComparisonTableView } from "./ComparisonTableView";
import { checklistLabel } from "./checklistLabel";
import { CitationClusters } from "./citationClusters";
import { CitationNumbers } from "./citationNumbers";
import { CitedWords } from "./citedWords";
import { ClaimChecks } from "./claimChecks";
import { commentDecorations } from "./commentSchema";
import { CopyCitations } from "./copyCitations";
import { DocumentChipView } from "./DocumentChipView";
import { DocumentChipKeys } from "./documentChipKeys";
import { isEmptyMind, isTitleLine } from "./EndHint";
import { footnoteView } from "./FootnoteView";
import { FigureEvidence } from "./figureEvidence";
import { FindInMind } from "./findInMind";
import { FootnoteKeys } from "./footnoteSchema";
import { HeldSelection } from "./heldSelection";
import { InlineImageView } from "./InlineImageView";
import { ListKeys } from "./listKeys";
import { MathEditing } from "./MathEditor";
import { MissingNumberView, missingNumberWordsNow } from "./MissingNumberView";
import { MarkdownPaste } from "./markdownPaste";
import { MeetingFillPlace } from "./meetingFillPlace";
import { MeetingNotes } from "./meetingNotes";
import type { MindEditorHost } from "./mindEditorHost";
import { MyNotes, MyNotesHistory } from "./myNotes";
import { NoteKeymap } from "./noteKeymap";
import { noteExtensions } from "./noteSchema";
import { NoteTabs } from "./noteTabs";
import { NoteUndoKeys } from "./noteUndoKeys";
import { pageBreakView } from "./PageBreakView";
import { PictureView } from "./PictureView";
import { PageCaret } from "./pageCaret";
import { PagePaste } from "./pagePaste";
import { Pictures } from "./pictures";
import { ProposalReview } from "./proposalReview";
import { ProposalRewrites } from "./proposalRewrites";
import { QuestionView } from "./QuestionView";
import { QuestionCommands } from "./questionCommands";
import { QuestionFold } from "./questionFold";
import { ReviewPick } from "./reviewPick";
import { ScopePicker } from "./ScopePicker";
import { SlashMenu } from "./SlashMenu";
import { ShiftClickSelection } from "./shiftClickSelection";
import { citeWhileWritingItems, noteSlashItems } from "./slashItems";
import { deckSlides, SlideBreaks } from "./slideBreaks";
import { StreamedDraft } from "./streamedDraft";
import { Suggestions } from "./suggestions";
import { TableOfContentsView } from "./TableOfContentsView";
import { TableKeys } from "./tableCommands";
import { TableResize } from "./tableResize";
import { TitleLine } from "./titleLine";
import { SmartTypography } from "./typography";
import { UncheckedFigures } from "./uncheckedFigures";
import { wordAtomView, wordBlockView } from "./WordAtomView";
import { WordMarkerKeys } from "./wordMarkerKeys";
import { WordPaste } from "./wordPaste";
import { WritingPlace } from "./writingPlace";

export type { DragHandleHost, MindEditorHost } from "./mindEditorHost";

const HANDLE_POSITION: ComputePositionConfig = { placement: "left", middleware: [] };

export const editorPropsFor = (label: string, emptyFormula: string) => ({
  attributes: {
    "data-testid": "mind-editor",
    "aria-label": label,
    class: "mind-editor",
    // Shown in a formula that has no LaTeX yet (see styles.css).
    style: `--empty-formula: ${JSON.stringify(emptyFormula)}`,
  },
  // The cursor scrolled into view stays clear of the bar of changes at the Mind's top (ProposalBars).
  scrollMargin: { top: 48, right: 5, bottom: 5, left: 5 },
});

/**
 * A Citation redraws when it changes, and when an edit renumbers it (its
 * number comes in a decoration, see `CitationNumbers`), not on every edit.
 */
export const citationView = ReactNodeViewRenderer(CitationView, {
  as: "span",
  update: ({ oldNode, newNode, oldDecorations, newDecorations, updateProps }) => {
    if (newNode.type !== oldNode.type) return false;
    if (newNode !== oldNode || oldDecorations !== newDecorations) updateProps();
    return true;
  },
});

const chartEvents: Parameters<typeof ReactNodeViewRenderer>[1] = {
  stopEvent: ({ event }) => {
    const target = event.target;
    if (!(target instanceof Element) || !target.closest("[data-chart-ui]")) return false;
    if (event.type.startsWith("drag") || event.type === "drop") return false;
    if (event.type === "copy" || event.type === "cut" || event.type === "paste") return false;
    const undo =
      event instanceof KeyboardEvent &&
      (event.metaKey || event.ctrlKey) &&
      /^[zy]$/i.test(event.key) &&
      !(target instanceof HTMLInputElement);
    return !undo;
  },
};

const isPictureControl = ({ event }: { event: Event }) => {
  const target = event.target;
  return (
    target instanceof Element &&
    (target.closest("[data-picture-alt]") !== null ||
      target.closest("[data-picture-resize]") !== null)
  );
};

const pictureView = ReactNodeViewRenderer(PictureView, {
  stopEvent: isPictureControl,
});

const inlineImageView = ReactNodeViewRenderer(InlineImageView, {
  as: "span",
  stopEvent: isPictureControl,
});

const comparisonStopEvent = ({ event }: { event: Event }) => {
  const target = event.target;
  if (!(target instanceof Element) || !target.closest("[data-comparison-ui]")) return false;
  if (event.type.startsWith("drag") || event.type === "drop") return false;
  const undo =
    event instanceof KeyboardEvent &&
    (event.metaKey || event.ctrlKey) &&
    /^[zy]$/i.test(event.key) &&
    !(target instanceof HTMLInputElement);
  return !undo;
};

const codeBlockView = ReactNodeViewRenderer(CodeBlockView);
const questionView = ReactNodeViewRenderer(QuestionView);
const answerView = ReactNodeViewRenderer(AnswerView);
const missingNumberView = ReactNodeViewRenderer(MissingNumberView, { as: "span" });
const documentChipView = ReactNodeViewRenderer(DocumentChipView, { as: "span" });
const tableOfContentsView = ReactNodeViewRenderer(TableOfContentsView);

const comparisonViews = {
  table: ReactNodeViewRenderer(ComparisonTableView, { stopEvent: comparisonStopEvent }),
  row: ReactNodeViewRenderer(ComparisonRowView, { stopEvent: comparisonStopEvent }),
  cell: comparisonCellView,
};

const MODIFIER_KEYS: ReadonlySet<string> = new Set(["Alt", "Control", "Meta", "Shift"]);

function blockDragHandleExtension(host: MindEditorHost) {
  return Extension.create({
    name: "blockDragHandle",
    addProseMirrorPlugins() {
      if (typeof document === "undefined") return [];
      const element = document.createElement("div");
      element.className = "block-handle";
      element.style.visibility = "hidden";
      element.style.position = "absolute";
      element.dataset.dragging = "false";
      host.dragHandleElement = element;
      const { plugin } = DragHandlePlugin({
        editor: this.editor,
        element,
        pluginKey: dragHandlePluginDefaultKey,
        computePositionConfig: { ...defaultComputePositionConfig, ...HANDLE_POSITION },
        nestedOptions: normalizeNestedOptions(false),
        getReferencedVirtualElement: () => host.dragHandle?.getReferencedVirtualElement() ?? null,
        onNodeChange: (data) => host.dragHandle?.onNodeChange(data),
      });
      // Tiptap hides the handle at any key, so the copy key pressed before a drag took it away.
      const events = plugin.props.handleDOMEvents;
      const hideAtKey = events?.keydown;
      if (events && hideAtKey)
        events.keydown = (view, event) =>
          !MODIFIER_KEYS.has(event.key) && hideAtKey.call(plugin, view, event);
      return [plugin];
    },
  });
}

export interface CreateMindEditorOptions {
  mindId: string;
  doc: Y.Doc;
  readOnly: boolean;
  editable: boolean;
  history: Y.UndoManager | null;
  host: MindEditorHost;
}

function hasMissingBlockIds(doc: Y.Doc): boolean {
  const fragment = doc.getXmlFragment(MIND_CONTENT_FIELD);
  if (fragment.length === 0) return true;
  for (const child of fragment.toArray()) {
    if (child instanceof Y.XmlElement && !child.getAttribute(BLOCK_ID_ATTRIBUTE)) return true;
  }
  return false;
}

/** Builds a Note's Tiptap `Editor` wired to `host` so it can be kept across tab switches (#3188). */
export function createMindEditor({
  mindId,
  doc,
  readOnly,
  editable,
  history,
  host,
}: CreateMindEditorOptions): Editor {
  const element = typeof document !== "undefined" ? document.createElement("div") : undefined;
  const editor = new Editor({
    element,
    editable,
    // CopyCitations owns plain-text serialization from the sanitized slice so Tiptap's core
    // serializer never bypasses `transformCopied` by reading raw `editor.state.doc` (#4059).
    enableCoreExtensions: { clipboardTextSerializer: false },
    editorProps: editorPropsFor(host.appliedLabel, host.appliedEmptyFormula),
    extensions: [
      ...noteExtensions({
        checklistLabel,
        onEditMath: (pos) => host.onEditMath(pos),
        codeBlockView,
        questionView,
        answerView,
        citationView,
        underWall: () => {
          const state = useAppStore.getState();
          const folderId = state.minds.find((each) => each.id === mindId)?.folderId ?? null;
          return hasWallOutsideFolder(state.library ?? null, folderId);
        },
        calculatedFigureView: ReactNodeViewRenderer(
          (props) => <CalculatedFigureView {...props} doc={doc} />,
          { as: "span" },
        ),
        missingNumberView,
        missingNumberWords: missingNumberWordsNow,
        analysisTableView: ReactNodeViewRenderer(
          (props) => <AnalysisTableView {...props} doc={doc} />,
          { as: "span" },
        ),
        footnoteView: footnoteView(() => host.footnoteLabel),
        documentChipView,
        comparisonViews,
        chartView: ReactNodeViewRenderer(
          (props) => <ChartView {...props} doc={doc} />,
          chartEvents,
        ),
        wordAtomView,
        wordBlockView,
        pageBreakView,
        tableOfContentsView,
        pictureView,
        inlineImageView,
      }),
      CitationNumbers.configure({
        form: () => host.form,
        live: () => host.live,
      }),
      CitedWords.configure({ numbersShown: citationNumbersShown }),
      Pictures,
      CitationClusters,
      ClaimChecks.configure({ context: () => host.initialClaimContext }),
      commentDecorations(() => drawnCommentIds(doc)),
      UncheckedFigures,
      SlideBreaks.configure({
        slides: () => (doc ? deckSlides(doc) : null),
        label: (n) => translateNow("verify.slide", { n }),
      }),
      CopyCitations.configure({
        figureRuns: (selected) => (doc ? figureRunsFor(doc, selected) : []),
        folderId: () =>
          useAppStore.getState().minds.find((each) => each.id === mindId)?.folderId ?? null,
        mindId: () => mindId,
      }),
      FootnoteKeys,
      DocumentChipKeys,
      WordMarkerKeys,
      ListKeys,
      MeetingFillPlace,
      MeetingNotes.configure({
        mindId,
        doc,
        time: () =>
          writingTime(
            useMeetings.getState().meetings.find((each) => each.mindId === mindId),
            Date.now(),
          ),
      }),
      Collaboration.configure({
        document: doc,
        field: MIND_CONTENT_FIELD,
        ...(history && { yUndoOptions: { undoManager: history } }),
      }),
      NoteUndoKeys,
      NoteTabs.configure({ mindId }),
      MyNotes,
      MyNotesHistory.configure({
        fillNext: fillNextIn,
        fillState: fillStateIn,
        tell: (said) => host.tellMyNotes(said),
      }),
      FigureEvidence.configure({ doc }),
      BlockOrigins.configure({ doc }),
      Placeholder.configure({
        placeholder: ({ editor: current, node, pos }) => {
          const first = current.state.doc.firstChild;
          const titleAt = first?.type.name === NOTE_TAB_NODE ? first.nodeSize : 0;
          if (pos === titleAt && isTitleLine(node)) return host.placeholder.title;
          if (isEmptyMind(current.state.doc)) return "";
          const before = current.state.doc.resolve(pos).nodeBefore;
          return before?.type.name === ANSWER_BLOCK ? "" : host.placeholder.body;
        },
      }),
      Focus.configure({ className: "has-focus", mode: "shallowest" }),
      TitleLine,
      WordPaste,
      PagePaste,
      MarkdownPaste,
      SmartTypography,
      SlashMenu.configure({
        items: (place) => {
          const { skills: all, settings } = useAppStore.getState();
          const language = settings?.language ?? "en";
          const writing = citeWhileWritingItems(
            translateNow("editor.slash.citeHint"),
            (current, range) => host.onCite({ editor: current, from: range.from, to: range.to }),
          );
          if (place === "question") return [];
          const meeting = useMeetings.getState().meetings.find((item) => item.mindId === mindId);
          const templates = meetingTemplateSlashItems(meeting, all, language);
          return [...writing, ...noteSlashItems, ...templates];
        },
      }),
      ScopePicker,
      MathEditing.configure({ onEdit: (pos, visit) => host.onEditMath(pos, visit) }),
      BlockCommands,
      FindInMind,
      HeldSelection,
      ShiftClickSelection,
      PageCaret,
      TableKeys,
      TableResize,
      NoteKeymap,
      QuestionCommands,
      QuestionFold.configure({ mindId }),
      ProposalReview.configure({
        translate: translateNow,
        asked: (_current, request) => writingAsAsked(doc, mindId, request),
      }),
      ReviewPick,
      ProposalRewrites.configure({ translate: translateNow }),
      AppliedEditLine.configure({
        translate: translateNow,
        undoKeys: () => shortcutLabel("edit.undo"),
      }),
      WritingPlace,
      StreamedDraft.configure({ mindId, doc }),
      Suggestions.configure({
        request: (request) => askForSuggestion(mindId, request),
        cancel: (requestId) =>
          void core.cancelSuggestion(requestId).catch(useAppStore.getState().reportError),
        accepted: (suggestionId, characters) =>
          void core
            .acceptSuggestion({ suggestionId, characters })
            .catch(useAppStore.getState().reportError),
        busy: () => isWritingIn(mindId),
        describe: describeSuggestion,
        reportError: (error) => useAppStore.getState().reportError(error),
      }),
      ...(!readOnly ? [blockDragHandleExtension(host)] : []),
    ],
  });
  // `ySyncPlugin` runs `_forceRerender` inside `createView` before its `update` hook exists, so
  // initial IDs added by `UniqueID` are not written to Yjs until the next state update; flushing
  // here keeps `EditorContent`'s `registerPlugin` from wiping them on an empty Note (#3188).
  if (!readOnly && hasMissingBlockIds(doc)) editor.view.updateState(editor.state);
  return editor;
}
