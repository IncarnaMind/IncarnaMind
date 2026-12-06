import { fingerprintOfMind } from "../../../shared/mindState";
import { OpinionMenu } from "../editor/OpinionMenu";
import { checkOpinion, opinionAt } from "../editor/opinionChecks";
import "katex/dist/katex.min.css";
import type { Editor } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import { Focus, Placeholder } from "@tiptap/extensions";
import { Selection, TextSelection } from "@tiptap/pm/state";
import { EditorContent, ReactNodeViewRenderer, useEditor, useEditorState } from "@tiptap/react";
import {
  absolutePositionToRelativePosition,
  relativePositionToAbsolutePosition,
  ySyncPluginKey,
} from "@tiptap/y-tiptap";
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal, flushSync } from "react-dom";
import type * as Y from "yjs";
import {
  ANSWER_BLOCK,
  type EditPart,
  MIND_CONTENT_FIELD,
  MIND_PROPOSAL_REQUESTS_FIELD,
  NOTE_TAB_NODE,
} from "../../../core/api";
import { writingTime } from "../../../shared/blockTimes";
import type { CitationForm } from "../../../shared/citationStyles";
import type { CitationLive } from "../../../shared/citations";
import type { NoteFooting } from "../../../shared/claimChecks";
import { figureRunsFor } from "../../../shared/figureRuns";
import { footingOfRows } from "../../../shared/figureSchedule";
import { type MessageKey, translate } from "../../../shared/i18n";
import { lengthUnitFor } from "../../../shared/lengthUnits";
import { versionsWithLibrary } from "../../../shared/libraryFacts";
import { mindScopeOf, setMindScope } from "../../../shared/mindScope";
import { chosenScope } from "../../../shared/searchScope";
import { verificationOf } from "../../../shared/verification";
import { takeClosedAgentChange } from "../agentNotes";
import { showClosedAgentLine, syncHeldOutsideProposals } from "../appliedEdits";
import { askedInThisWindow } from "../askedChanges";
import { checkSentences, useChecks } from "../checks";
import {
  citationForm,
  useCitationFormattingFor,
  useMindCitationStyle,
  useMindFormatting,
  useMindStyleChoice,
  useMindTextLanguage,
} from "../citationFormatting";
import { noteHandle, readMindHandle } from "../commands/handles";
import { shortcutLabel } from "../commands/keymap";
import { citationNumbersShown } from "../commands/page";
import { commands } from "../commands/registry";
import { commentIdsOf, commentOnSelection } from "../comments";
import { startCompareDocuments, useComparisons } from "../comparisons";
import { useComposer } from "../composer";
import { useConversations } from "../conversations";
import { core } from "../core";
import { AnalysisTableView } from "../editor/AnalysisTableView";
import { AnswerView } from "../editor/AnswerView";
import { holdsAiText } from "../editor/aiText";
import { AppliedEditLine, appliedLineIn } from "../editor/appliedEditLine";
import { BlockHandle } from "../editor/BlockHandle";
import { BlockCommands } from "../editor/blockCommands";
import { BlockOrigins } from "../editor/blockOrigins";
import { CalculatedFigureView } from "../editor/CalculatedFigureView";
import { ChangeCardsLayer } from "../editor/ChangeCardsLayer";
import { ChartView } from "../editor/ChartView";
import { CheckBadge } from "../editor/CheckBadge";
import { CitationStylePrompt } from "../editor/CitationStylePrompt";
import { CitationView } from "../editor/CitationView";
import { CiteSearch } from "../editor/CiteSearch";
import { CodeBlockView } from "../editor/CodeBlockView";
import { AskedComment, CommentLayer, CommentsButton, DraftComment } from "../editor/CommentLayer";
import { comparisonCellView } from "../editor/ComparisonCellView";
import { ComparisonRowView } from "../editor/ComparisonRowView";
import { ComparisonTableView } from "../editor/ComparisonTableView";
import { ChangeCardMarks } from "../editor/changeCardDecorations";
import { checklistLabel } from "../editor/checklistLabel";
import { useCardPlace } from "../editor/checkPlace";
import { CitationClusters } from "../editor/citationClusters";
import { CitationNumbers, redrawFootnotes, setCitationForm } from "../editor/citationNumbers";
import { CitedWords } from "../editor/citedWords";
import { type CitePlace, offerCite } from "../editor/citeRequest";
import {
  ClaimChecks,
  type ClaimContext,
  figurePlacesOf,
  setClaimContext,
} from "../editor/claimChecks";
import { useClickBelowNote } from "../editor/clickBelowNote";
import { commentDecorations } from "../editor/commentSchema";
import { CopyCitations } from "../editor/copyCitations";
import { DocumentChipView } from "../editor/DocumentChipView";
import { useDefaultStyleNotice } from "../editor/defaultStyleNotice";
import { DocumentChipKeys } from "../editor/documentChipKeys";
import {
  EndHint,
  type HintPlace,
  type HintText,
  isEmptyMind,
  isTitleLine,
} from "../editor/EndHint";
import { selectionForEdit } from "../editor/editSelection";
import { explainSelection } from "../editor/explainSelection";
import { FindBar } from "../editor/FindBar";
import { FootnoteArea } from "../editor/FootnoteArea";
import { FootnotePopover } from "../editor/FootnotePopover";
import { type FootnoteLabel, footnoteView } from "../editor/FootnoteView";
import { FigureEvidence } from "../editor/figureEvidence";
import { FindInMind } from "../editor/findInMind";
import { FootnoteKeys, focusNow } from "../editor/footnoteSchema";
import { HeldSelection } from "../editor/heldSelection";
import { InlineImageView } from "../editor/InlineImageView";
import { drawHistory } from "../editor/keptHistories";
import { LinkBubble } from "../editor/LinkBubble";
import { useLibraryListsVersion } from "../editor/libraryVersion";
import { ListKeys } from "../editor/listKeys";
import { MarginChecks } from "../editor/MarginChecks";
import { MathEditing, MathEditor } from "../editor/MathEditor";
import { MissingNumberView, missingNumberWordsNow } from "../editor/MissingNumberView";
import { MeetingFillPlace } from "../editor/meetingFillPlace";
import { MeetingNotes } from "../editor/meetingNotes";
import {
  CompareSheetSlotContext,
  ComposerDockContext,
  MindIdContext,
  PageSlotsContext,
  SignOffsContext,
  WordPageContext,
} from "../editor/mindContext";
import {
  MyNotes,
  MyNotesHistory,
  type MyNotesStep,
  myNotesEmpty,
  showMyNotes,
} from "../editor/myNotes";
import { NoteOutline } from "../editor/NoteOutline";
import { ListMenu } from "../editor/NumberingMenu";
import { NoteKeymap } from "../editor/noteKeymap";
import { noteExtensions } from "../editor/noteSchema";
import { NoteTabs } from "../editor/noteTabs";
import { NoteUndoKeys } from "../editor/noteUndoKeys";
import { registerMindEditor } from "../editor/openEditors";
import { pageBreakView, relabelBreaks } from "../editor/PageBreakView";
import { PageMenu } from "../editor/PageMenu";
import { PictureView } from "../editor/PictureView";
import { ProposalBars, ProposalControls } from "../editor/ProposalBars";
import { PageCaret } from "../editor/pageCaret";
import { EXPORT_PICTURE_MAX_WIDTH, exportPictureMaxWidth } from "../editor/pictureResize";
import { Pictures } from "../editor/pictures";
import { editorDoc, ProposalReview, relabelProposals } from "../editor/proposalReview";
import { ProposalRewrites } from "../editor/proposalRewrites";
import { QuestionView } from "../editor/QuestionView";
import { askInEditor, QuestionCommands } from "../editor/questionCommands";
import { QuestionFold } from "../editor/questionFold";
import { ReferencesBlock } from "../editor/ReferencesBlock";
import { ReviewFold, ReviewPane } from "../editor/ReviewPane";
import { ReviewPick } from "../editor/reviewPick";
import { ScopePicker } from "../editor/ScopePicker";
import { type SelectionAction, SelectionMenu } from "../editor/SelectionMenu";
import { SlashMenu } from "../editor/SlashMenu";
import { ShiftClickSelection } from "../editor/shiftClickSelection";
import { type CursorAtLeaving, cursorAtLeaving, cursorToKeep } from "../editor/shownSelection";
import { useSignOffs } from "../editor/signOffActions";
import {
  citeWhileWritingItems,
  compareSlashItem,
  noteSlashItems,
  skillSlashItems,
} from "../editor/slashItems";
import { deckSlides, SlideBreaks } from "../editor/slideBreaks";
import { StreamedDraft } from "../editor/streamedDraft";
import { Suggestions } from "../editor/suggestions";
import { TableGridPicker } from "../editor/TableGridPicker";
import { TableMenu } from "../editor/TableMenu";
import { TableOfContentsView } from "../editor/TableOfContentsView";
import { TableKeys } from "../editor/tableCommands";
import { TableResize } from "../editor/tableResize";
import { reviewItemsIn } from "../editor/theirChanges";
import { TitleLine } from "../editor/titleLine";
import { SmartTypography } from "../editor/typography";
import { UncheckedFigures } from "../editor/uncheckedFigures";
import type { EditWithAiField } from "../editor/useEditField";
import { useMenuEditLine } from "../editor/useMenuEditLine";
import { useVerification } from "../editor/useVerification";
import { wordAtomView, wordBlockView } from "../editor/WordAtomView";
import { useCountSettings, WordCount } from "../editor/WordCount";
import { OriginalNotAdded, useWordFile, WordImportProgress } from "../editor/WordOrigin";
import { WordTableFades } from "../editor/WordTableFades";
import { useWordLookStyle } from "../editor/wordLookStyle";
import { WordMarkerKeys } from "../editor/wordMarkerKeys";
import { WordPaste } from "../editor/wordPaste";
import { setWritingPlace, WritingPlace } from "../editor/writingPlace";
import { requestEdit, startEditing, TRANSLATE_LANGUAGES, useEdits } from "../editWithAi";
import { clearFigureRows, publishFigureRows, useFigureSchedule } from "../figures";
import { useFirstOpen } from "../firstOpen";
import { translateNow, useT } from "../i18n";
import { useJudgedNow } from "../judgedNow";
import { useKeptScope, useMindScope } from "../keptScope";
import { markSelectionAsMine } from "../markAsMine";
import { fillNextIn, fillStateIn } from "../meetingFillSteps";
import { useMeetingOf, useMeetings } from "../meetings";
import {
  focusTaken,
  meetingNoteViewFor,
  showMeetingNoteView,
  useMeetingNoteView,
  useMeetingViewFocus,
} from "../meetingViews";
import { openMindCopy } from "../mindCopies";
import { mindExplained, rememberMindExplained } from "../mindExplained";
import { isWritingIn } from "../mindStatus";
import { followMindStyle } from "../mindStyles";
import { useMindTools } from "../mindTools";
import { onMindWriting, writingPartOf, writingPlaceOf } from "../mindWriting";
import { forgetNewMindKeys, takeNewMindKeys } from "../newMindKeys";
import { firstOpenOf } from "../nudges";
import { writingAsAsked } from "../ownAiInNote";
import { hiddenForOwnAiNow, ownAiOnlyNow, useHiddenForOwnAi, useOwnAiOnly } from "../ownAiPanel";
import { holdReviewable, useReviewPanes } from "../reviewPane";
import { holdShownPage } from "../shownPages";
import { skillDescription, skillTitle } from "../skills";
import { useAppStore } from "../store";
import { askForSuggestion, describeSuggestion } from "../suggestions";
import {
  holdTabCopy,
  type NotePlace,
  placeIn,
  rememberPlace,
  type TabCopy,
  tabCopyNow,
} from "../tabCopies";
import { resumeTabCloseFocus, takeContentFocus } from "../tabFocus";
import { useWalls } from "../turnWall";
import { useUndo } from "../undo";
import { hasWallOutsideFolder, keptInsideName, type WallLibrary, wallsOf } from "../walls";
import { forgetReadMind, publishReadMindEmpty } from "./assistant/readMind";
import { CompareSheet } from "./CompareSheet";
import { StartGuide, useIsExample } from "./GettingStarted";
import {
  CircleCheckIcon,
  ExplainIcon,
  ImproveIcon,
  MineLineIcon,
  ShortenIcon,
  TranslateIcon,
} from "./icons";
import { MeetingFillAt } from "./MeetingFillAt";
import { MindNotice } from "./MindNotice";
import { meetingTemplateSlashItems } from "./meetings/MeetingTemplatePicker";
import { NoteAsk, NoteConversationButton } from "./noteAsk/NoteAsk";
import { setNoteMoreFilled } from "./tabs/noteControls";
import { useTabPlace } from "./tabs/tabItems";

const cachedVersions = new WeakMap<
  readonly { id: string; contentHash: string }[],
  Map<string | null, Map<string, string>>
>();

function versionsFor(
  documents: readonly { id: string; contentHash: string }[] | null,
  libraryVersion: string | null,
): Map<string, string> | null {
  if (!documents) return null;
  let byLibrary = cachedVersions.get(documents);
  if (!byLibrary) {
    byLibrary = new Map();
    cachedVersions.set(documents, byLibrary);
  }
  const key = libraryVersion ?? null;
  const known = byLibrary.get(key);
  if (known) return known;
  const versions = versionsWithLibrary(documents, libraryVersion);
  byLibrary.set(key, versions);
  return versions;
}

const cachedKeptInside = new WeakMap<
  WallLibrary,
  Map<string | null, (documentId: string) => string | null>
>();
const NO_WALLS_KEPT = new Map<string | null, (documentId: string) => string | null>();

function keptInsideFor(
  walls: WallLibrary | null,
  folderId: string | null,
): (documentId: string) => string | null {
  const byFolder = walls
    ? (cachedKeptInside.get(walls) ??
      (() => {
        const next = new Map<string | null, (documentId: string) => string | null>();
        cachedKeptInside.set(walls, next);
        return next;
      })())
    : NO_WALLS_KEPT;
  const known = byFolder.get(folderId);
  if (known) return known;
  const fn = (documentId: string) => keptInsideName(walls, documentId, folderId);
  byFolder.set(folderId, fn);
  return fn;
}

function initialClaimContextOf(mindId: string, doc: Y.Doc): ClaimContext {
  const state = useAppStore.getState();
  const documents = state.status.kind === "ready" ? state.documents : null;
  const folderId = state.minds.find((each) => each.id === mindId)?.folderId ?? null;
  return {
    footing: "not-yet-known",
    versions: versionsFor(documents, null),
    folderId,
    scope: mindScopeOf(doc),
    figureContexts: null,
    figurePlaces: null,
    keptInside: keptInsideFor(wallsOf(state), folderId),
    judgedNow: null,
    workbook: verificationOf(doc)?.workbook ?? null,
  };
}

/**
 * Keeps the editor's `ClaimContext` and the shared figure rows up to date in its own component so
 * figure-schedule and judged-now updates never re-render `MindEditorView` or its subtrees (#3943).
 */
function MindCheckContextSync({
  editor,
  mindId,
  doc,
}: {
  editor: Editor;
  mindId: string;
  doc: Y.Doc;
}) {
  const documents = useAppStore((state) =>
    state.status.kind === "ready" ? state.documents : null,
  );
  const folderId = useAppStore(
    (state) => state.minds.find((each) => each.id === mindId)?.folderId ?? null,
  );
  const libraryVersion = useLibraryListsVersion(editor, mindId);
  const versions = useMemo(
    () => versionsFor(documents, libraryVersion),
    [documents, libraryVersion],
  );
  const scope = useMindScope(doc);
  const schedule = useFigureSchedule(mindId, doc, { settleMs: 150, deferInitial: true });
  // The same array while a change leaves the rows as they were, so what is read from them is too.
  const rows = useMemo(
    () => (schedule && schedule.basis === fingerprintOfMind(doc) ? schedule.rows : null),
    [schedule, doc],
  );
  const figureRowsPublisher = useRef<symbol | null>(null);
  if (figureRowsPublisher.current === null) figureRowsPublisher.current = Symbol(mindId);
  useEffect(() => {
    const publisher = figureRowsPublisher.current;
    if (publisher) publishFigureRows(mindId, publisher, rows);
  }, [mindId, rows]);
  useEffect(
    () => () => {
      const publisher = figureRowsPublisher.current;
      if (publisher) clearFigureRows(mindId, publisher);
    },
    [mindId],
  );
  const figureContexts = useMemo(
    () => (rows ? new Map(rows.map((row) => [row.id, row.context ?? ""])) : null),
    [rows],
  );
  // The latest schedule's rows, even one change behind: a total keeps its live footing until the
  // next is read, rather than showing the one stored when its check landed meanwhile (#2998). A
  // schedule that changes no row keeps the footing too, or every check would be read again (#3943).
  const scheduleRows = schedule?.mindId === mindId ? schedule.rows : null;
  const footing = useMemo<NoteFooting>(
    () => (scheduleRows ? footingOfRows(scheduleRows) : "not-yet-known"),
    [scheduleRows],
  );
  const figurePlaces = useMemo(
    () =>
      rows
        ? figurePlacesOf(
            rows.flatMap(({ locator, place }) =>
              locator.kind === "text" && place.table
                ? [
                    {
                      blockId: locator.from.blockId,
                      from: locator.from.offset,
                      to: locator.to.offset,
                    },
                  ]
                : [],
            ),
          )
        : null,
    [rows],
  );
  const judgedNow = useJudgedNow(mindId, doc);
  const workbook = useVerification(doc)?.workbook ?? null;
  const walls = useWalls();
  const keptInside = useMemo(() => keptInsideFor(walls, folderId), [walls, folderId]);
  useEffect(() => {
    if (!editor.isDestroyed)
      setClaimContext(editor.view, {
        footing,
        versions,
        folderId,
        scope,
        figureContexts,
        figurePlaces,
        keptInside,
        judgedNow,
        workbook,
      });
  }, [
    editor,
    footing,
    versions,
    folderId,
    scope,
    figureContexts,
    figurePlaces,
    keptInside,
    judgedNow,
    workbook,
  ]);
  return null;
}

/** The Block at the top of the Note's view, and how far into it the view starts. */
function blockAtTop(editor: Editor, view: HTMLElement): NotePlace["top"] {
  const top = view.getBoundingClientRect().top;
  for (const child of editor.view.dom.children) {
    const box = child.getBoundingClientRect();
    const blockId = child instanceof HTMLElement ? child.dataset.id : undefined;
    if (blockId && box.bottom > top) return { blockId, into: top - box.top };
  }
  return null;
}

const MOVES_THE_VIEW = ["wheel", "pointerdown", "keydown", "touchstart"] as const;

/**
 * Brings the Block the view was at back to its top, and holds it there while Blocks drawn after
 * the text, as an Answer or a table, take their size above it, until the User or the app moves the
 * view. The browser's own anchoring waits meanwhile: it would move the view as well.
 */
function holdBlockAtTop(editor: Editor, view: HTMLElement, top: NonNullable<NotePlace["top"]>) {
  const anchoring = view.style.overflowAnchor;
  view.style.overflowAnchor = "none";
  let held: number | null = null;
  const align = () => {
    if (held !== null && Math.abs(view.scrollTop - held) > 1) {
      stop();
      return;
    }
    const block = [...editor.view.dom.children].find(
      (child) => child instanceof HTMLElement && child.dataset.id === top.blockId,
    );
    if (!block) return;
    view.scrollTop +=
      block.getBoundingClientRect().top - view.getBoundingClientRect().top + top.into;
    held = view.scrollTop;
  };
  const moved = () => {
    if (held !== null && Math.abs(view.scrollTop - held) > 1) stop();
  };
  const resized = new ResizeObserver(align);
  const stop = () => {
    resized.disconnect();
    view.removeEventListener("scroll", moved);
    for (const type of MOVES_THE_VIEW) window.removeEventListener(type, stop, true);
    view.style.overflowAnchor = anchoring;
  };
  align();
  resized.observe(editor.view.dom);
  view.addEventListener("scroll", moved, { passive: true });
  for (const type of MOVES_THE_VIEW) {
    window.addEventListener(type, stop, { capture: true, passive: true });
  }
  return stop;
}

/**
 * A Note shown again in its tab is as the User left it (#3115): the cursor where it was and the
 * view, which putting the cursor back doesn't move; a click on the tab, or a shortcut that showed
 * it, puts the focus there. On the Transcript view the notes don't show, so the focus stays put.
 */
function useTabPlaceKept(editor: Editor, mindId: string, tabId: string | undefined): void {
  useLayoutEffect(() => {
    if (!tabId || editor.isDestroyed) return;
    const scroller = () => editor.view.dom.closest<HTMLElement>(".mind-scroller");
    const binding = ySyncPluginKey.getState(editor.state)?.binding;
    const place = placeIn(tabId, mindId);
    let release: () => void = () => undefined;
    if (place && binding) {
      const at = (position: Y.RelativePosition) =>
        relativePositionToAbsolutePosition(binding.doc, binding.type, position, binding.mapping);
      const anchor = at(place.anchor);
      const head = at(place.head);
      const size = editor.state.doc.content.size;
      if (anchor !== null && head !== null && anchor <= size && head <= size) {
        const { doc } = editor.state;
        const selection = TextSelection.between(doc.resolve(anchor), doc.resolve(head));
        editor.view.dispatch(
          editor.state.tr.setSelection(selection).setMeta("addToHistory", false),
        );
      }
      const shown = scroller();
      if (shown) {
        shown.scrollTop = place.scrollTop;
        if (place.top) release = holdBlockAtTop(editor, shown, place.top);
      }
    }
    const stopFocus = takeContentFocus(tabId, () => {
      if (!editor.isDestroyed && meetingNoteViewFor(tabId, mindId) !== "transcript") {
        editor.view.focus();
      }
    });
    let left: CursorAtLeaving | null = null;
    const leaving = () => {
      left = cursorAtLeaving(editor);
    };
    editor.view.dom.addEventListener("focusout", leaving);
    return () => {
      stopFocus();
      release();
      editor.view.dom.removeEventListener("focusout", leaving);
      const bound = editor.isDestroyed ? null : ySyncPluginKey.getState(editor.state)?.binding;
      if (!bound) return;
      const relative = (position: number) =>
        absolutePositionToRelativePosition(position, bound.type, bound.mapping);
      const { anchor, head } = cursorToKeep(editor, left);
      const view = scroller();
      rememberPlace(tabId, mindId, {
        anchor: relative(anchor),
        head: relative(head),
        scrollTop: view?.scrollTop ?? 0,
        top: view ? blockAtTop(editor, view) : null,
      });
    };
  }, [editor, mindId, tabId]);
}

/** Stands in for the hint's button in its translated words, which are split around it. */
const ASK = "\uE000";

/**
 * A local copy of the Mind's Yjs document, kept in step with the core's
 * (../mindCopies), and its Undo history. Null until the state has arrived. In a
 * tab, the tab keeps both while it is open (../tabCopies), so the editor drawn
 * when the Note shows again has them at once, its history whole (#3115).
 *
 * A Mind the core opens read-only (a newer version wrote it) is only a copy to
 * look at: the editor's binding deletes what its schema doesn't know from the
 * copy, and nothing is ever sent from it.
 */
function useMindDocument(
  mindId: string,
  tabId: string | undefined,
  whenUnavailable: () => void,
): TabCopy | null {
  const [opened, setOpened] = useState<TabCopy | null>(() =>
    tabId ? tabCopyNow(tabId, mindId) : null,
  );
  const reportError = useAppStore((state) => state.reportError);

  useEffect(() => {
    const failed = (error: unknown) => {
      // A copy that can't open means no editor will come to take a new Mind's keys.
      whenUnavailable();
      reportError(error);
    };
    if (tabId) return holdTabCopy(tabId, mindId, setOpened, failed);
    const close = openMindCopy(mindId, (copy) => setOpened({ copy, history: null }), failed);
    return () => {
      close();
      setOpened(null);
    };
  }, [mindId, tabId, reportError, whenUnavailable]);

  return opened;
}

const MY_NOTES_SAID = {
  fillUndo: "meetings.mine.fillUndo",
  fillRedo: "meetings.mine.fillRedo",
  undidHidden: "meetings.mine.undidHidden",
  redidHidden: "meetings.mine.redidHidden",
} as const satisfies Record<MyNotesStep, MessageKey>;

/** The open Mind's Blocks, edited with Tiptap and saved through the core as they change. */
export function MindEditor({ mindId }: { mindId: string }) {
  const opened = useMindDocument(mindId, useTabPlace()?.tabId, forgetNewMindKeys);
  // A copy to look at only has no editor either: the keys held for it go back where they were.
  useEffect(() => {
    if (opened && !opened.copy.doc) forgetNewMindKeys();
  }, [opened]);
  // Its tab closed, or another shown, before its editor was drawn: no editor comes to take the
  // keys, and the Minds the User left must not stay uneditable.
  useEffect(
    () => () => {
      if (useAppStore.getState().bodyToFocus === mindId) forgetNewMindKeys();
    },
    [mindId],
  );
  if (!opened) return null;
  if (!opened.copy.doc) return <MindNotice kind="update" />;
  return (
    <MindEditorView
      mindId={mindId}
      doc={opened.copy.doc}
      readOnly={opened.copy.access === "read-only"}
      history={opened.history}
    />
  );
}

const editorPropsFor = (label: string, emptyFormula: string) => ({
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
const citationView = ReactNodeViewRenderer(CitationView, {
  as: "span",
  update: ({ oldNode, newNode, oldDecorations, newDecorations, updateProps }) => {
    if (newNode.type !== oldNode.type) return false;
    if (newNode !== oldNode || oldDecorations !== newDecorations) updateProps();
    return true;
  },
});

/**
 * A chart takes its own pointer and keys (its menus, its values' focus and
 * cards), so the editor doesn't select or type over it; a press on its edge
 * still selects it as a Block, and ⌘Z / ⌘⇧Z reach the editor's undo from it.
 */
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

/**
 * A picture pasted into the Note (#1937): it takes its own pointer over the
 * alt text's line and corner resize handles, so the editor doesn't type into
 * or drag-select over them; the picture itself is the editor's to select and
 * drag like any Block.
 */
const pictureView = ReactNodeViewRenderer(PictureView, {
  stopEvent: isPictureControl,
});

const inlineImageView = ReactNodeViewRenderer(InlineImageView, {
  as: "span",
  stopEvent: isPictureControl,
});

/**
 * A comparison table (#98): its title line, heading row and "+ Question" take
 * their own pointer and keys, so the editor doesn't select or type over them;
 * its cells are content the editor draws, never typed in.
 */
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

const comparisonViews = {
  table: ReactNodeViewRenderer(ComparisonTableView, { stopEvent: comparisonStopEvent }),
  // A row's head takes its own pointer and keys: its menu, Open, Delete and its drag.
  row: ReactNodeViewRenderer(ComparisonRowView, { stopEvent: comparisonStopEvent }),
  cell: comparisonCellView,
};

/**
 * Notes (see `noteExtensions`), Questions and Answers in the Mind's Yjs
 * document, with the slash menu, the "@" picker of a Question's Search scope,
 * the drag handle, the formatting menu, the table menu, smart typography, the LaTeX field,
 * suggestions as the User writes (see `Suggestions`),
 * the margin column of Citation checks, and the composer, where Questions
 * are asked (drawn in the assistant, when it reads this Mind: `ComposerDockContext`).
 *
 * Every text starts at one edge: the column (styles.css, `.mind-column`) has
 * a left margin for the controls (the block handle, a Question's spark and
 * fold chevron) and a right margin for the checks.
 */
function MindEditorView({
  mindId,
  doc,
  readOnly,
  history,
}: {
  mindId: string;
  doc: Y.Doc;
  /** A newer version wrote the Mind: shown, never written to, and no composer. */
  readOnly: boolean;
  /** The Undo history the tab keeps for the Note; null: the editor's own, as outside a tab. */
  history: Y.UndoManager | null;
}) {
  const t = useT();
  const isExample = useIsExample(mindId);
  const place = useCardPlace(mindId);
  const dock = useContext(ComposerDockContext);
  const slots = useContext(PageSlotsContext);
  // The check badge stands with the Note's own controls at its top right (#3677).
  const [headSlot, setHeadSlot] = useState<HTMLElement | null>(null);
  const badgeTarget = headSlot ?? slots.badge ?? null;
  const sheetSlot = useContext(CompareSheetSlotContext);
  const comparing = useComparisons((state) => state.sheets[mindId] !== undefined);
  /**
   * Whether the Mind's cursor is where Add to note puts an Answer (#201): since
   * the editor last had the focus, only the assistant (its composer, its
   * Answers, its menus) has had it. Otherwise an Answer goes at the end of the Mind.
   */
  const cursorInMind = useRef(false);
  const cursorPlaced = useRef(false);
  const placeholder = useRef({ body: "", title: "" });
  placeholder.current = { body: t("editor.placeholder"), title: t("editor.title") };
  const meeting = useMeetingOf(mindId);
  const meetingKind = meeting?.kind;
  const tabId = useTabPlace()?.tabId;
  const noteView = useMeetingNoteView(tabId, mindId);
  const myNotes = meetingKind === "meeting" && noteView === "mine";
  const revealEditor = useCallback(() => {
    if (tabId) flushSync(() => showMeetingNoteView(tabId, mindId, "notes"));
  }, [tabId, mindId]);
  /** What Undo and Redo say in My notes, in the page's line, with the way back to Notes. */
  const tellMyNotes = useRef<(said: MyNotesStep) => void>(() => undefined);
  tellMyNotes.current = (said) =>
    useUndo.getState().tell({
      says: (say) => say(MY_NOTES_SAID[said]),
      action: {
        label: (say) => say("meetings.views.showNotes"),
        testId: "my-notes-show-notes",
        run: revealEditor,
      },
    });
  const notesAsked = useMeetingViewFocus(tabId, "notes");
  const mineAsked = useMeetingViewFocus(tabId, "mine");
  const notesFocus = notesAsked ?? mineAsked;
  // The example Mind invites a Question of one's own at its end.
  const [explained, setExplained] = useState(mindExplained);
  const hintText = (place: HintPlace): HintText => {
    if (place === "empty" && meetingKind) {
      return {
        before: t(
          meetingKind === "memo"
            ? "memos.hint"
            : meeting?.status === "stopped"
              ? "meetings.hint.notes"
              : "meetings.hint.agenda",
        ),
        ask: "",
        after: "",
      };
    }
    const key =
      place === "empty"
        ? explained
          ? "editor.hint.empty"
          : "editor.hint.first"
        : "editor.hint.afterAnswer";
    const [before = "", after = ""] = t(key, { ask: ASK }).split(ASK);
    return { before, ask: t(`${key}.ask`, { shortcut: shortcutLabel("composer.focus") }), after };
  };
  const label = t("mind.editor.label");
  const emptyFormula = t("editor.math.empty");
  /** How a footnote's marker is named, in the interface's language as it is now. */
  const footnoteLabel = useRef<FootnoteLabel>(() => "");
  footnoteLabel.current = (number, text, endnote) =>
    endnote
      ? text
        ? t("editor.endnote.labelWithText", { number, text })
        : t("editor.endnote.label", { number })
      : text
        ? t("editor.footnote.labelWithText", { number, text })
        : t("editor.footnote.label", { number });
  const [pageFrame, setPageFrame] = useState(() => ({
    width: EXPORT_PICTURE_MAX_WIDTH,
    unit: lengthUnitFor(navigator.language),
  }));
  useEffect(() => {
    let active = true;
    void core
      .getPageSetup(mindId)
      .then((setup) => {
        if (active) {
          setPageFrame({
            width: exportPictureMaxWidth(setup),
            unit: setup.unit ?? lengthUnitFor(navigator.language),
          });
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [mindId]);

  /** The position of the formula whose LaTeX is being edited. */
  const [editingMath, setEditingMath] = useState<number | null>(null);
  const [cite, setCite] = useState<CitePlace | null>(null);
  /** A Mind still filling in from a Word file can't be edited until it has (#104). */
  const wordState = useWordFile(doc);
  const importing = wordState.progress !== null;
  /** The Mind's citation style, followed as it changes (#289). */
  const styleChoice = useMindStyleChoice(doc);
  const formRef = useRef<CitationForm>(citationForm(styleChoice.chosen ?? "numbered", undefined));
  const liveRef = useRef<CitationLive>({ documents: null });
  const initialClaimContextRef = useRef<ClaimContext>(initialClaimContextOf(mindId, doc));
  initialClaimContextRef.current = initialClaimContextOf(mindId, doc);

  const editor = useEditor(
    {
      editable: !readOnly,
      // CopyCitations owns plain-text serialization from the sanitized slice so Tiptap's core
      // serializer never bypasses `transformCopied` by reading raw `editor.state.doc` (#4059).
      enableCoreExtensions: { clipboardTextSerializer: false },
      editorProps: editorPropsFor(label, emptyFormula),
      shouldRerenderOnTransaction: false,
      extensions: [
        ...noteExtensions({
          checklistLabel,
          onEditMath: setEditingMath,
          codeBlockView: ReactNodeViewRenderer(CodeBlockView),
          questionView: ReactNodeViewRenderer(QuestionView),
          answerView: ReactNodeViewRenderer(AnswerView),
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
          missingNumberView: ReactNodeViewRenderer(MissingNumberView, { as: "span" }),
          missingNumberWords: missingNumberWordsNow,
          analysisTableView: ReactNodeViewRenderer(
            (props) => <AnalysisTableView {...props} doc={doc} />,
            { as: "span" },
          ),
          footnoteView: footnoteView(() => footnoteLabel.current),
          documentChipView: ReactNodeViewRenderer(DocumentChipView, { as: "span" }),
          comparisonViews,
          chartView: ReactNodeViewRenderer(
            (props) => <ChartView {...props} doc={doc} />,
            chartEvents,
          ),
          wordAtomView,
          wordBlockView,
          pageBreakView,
          tableOfContentsView: ReactNodeViewRenderer(TableOfContentsView),
          pictureView,
          inlineImageView,
        }),
        // Footnotes are numbered as the Mind's citation style counts its Citations (#289), their
        // checks settled as the live Documents have them (#2292).
        CitationNumbers.configure({
          form: () => formRef.current,
          live: () => liveRef.current,
        }),
        // Pressed words open their Citations' or check's card, so numbers can hide (#4155).
        CitedWords.configure({ numbersShown: citationNumbersShown }),
        // Pictures pasted or dropped into the Note, and the picture chosen with "/" (#1937).
        Pictures,
        CitationClusters,
        ClaimChecks.configure({ context: () => initialClaimContextRef.current }),
        // The quiet underline of each live comment, and where a click on it finds the card (#328).
        commentDecorations(() => commentIdsOf(doc)),
        // A figure an Answer read from a scan's unsure word shows quietly, with a "?" (#535).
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
        // One tab of the Note shown at a time (#3414).
        NoteTabs.configure({ mindId }),
        MyNotes,
        MyNotesHistory.configure({
          fillNext: fillNextIn,
          fillState: fillStateIn,
          tell: (said) => tellMyNotes.current(said),
        }),
        FigureEvidence.configure({ doc }),
        // Notes added from an Answer, with their links back to it (#201).
        BlockOrigins.configure({ doc }),
        Placeholder.configure({
          // An empty Mind's line and the line after an Answer have their hint drawn over them (EndHint).
          placeholder: ({ editor: current, node, pos }) => {
            // A Note's title line opens its first tab, after the tab's own Block (#3414).
            const first = current.state.doc.firstChild;
            const titleAt = first?.type.name === NOTE_TAB_NODE ? first.nodeSize : 0;
            if (pos === titleAt && isTitleLine(node)) return placeholder.current.title;
            if (isEmptyMind(current.state.doc)) return "";
            const before = current.state.doc.resolve(pos).nodeBefore;
            return before?.type.name === ANSWER_BLOCK ? "" : placeholder.current.body;
          },
        }),
        Focus.configure({ className: "has-focus", mode: "shallowest" }),
        TitleLine,
        WordPaste,
        SmartTypography,
        SlashMenu.configure({
          items: (place) => {
            const { skills: all, settings } = useAppStore.getState();
            const language = settings?.language ?? "en";
            const skills = skillSlashItems(
              all.filter((skill) => !skill.meetingTemplate),
              (skill) => skillDescription(skill, (key, params) => translate(language, key, params)),
              (skill) => {
                // For the Question asked next, from the composer, which goes on this line.
                useComposer.getState().update(mindId, { skill });
                useComposer.getState().requestFocus();
              },
              (skill) => skillTitle(skill.name, (key, params) => translate(language, key, params)),
            );
            const compare = compareSlashItem(
              (afterBlockId) => void startCompareDocuments(mindId, afterBlockId),
            );
            const writing = citeWhileWritingItems(
              translateNow("editor.slash.citeHint"),
              (current, range) => setCite({ editor: current, from: range.from, to: range.to }),
            );
            // A Skill is the panel's, which a User with only their own AI never sees (#3612).
            const offered = ownAiOnlyNow() ? [] : skills;
            if (place === "question") return offered;
            const meeting = useMeetings.getState().meetings.find((item) => item.mindId === mindId);
            const templates = meetingTemplateSlashItems(meeting, all, language);
            return [
              ...writing,
              ...noteSlashItems,
              ...(ownAiOnlyNow() ? [] : [compare]),
              ...templates,
              ...offered,
            ];
          },
        }),
        ScopePicker,
        MathEditing.configure({ onEdit: setEditingMath }),
        BlockCommands,
        FindInMind,
        HeldSelection,
        ShiftClickSelection,
        PageCaret,
        TableKeys,
        TableResize,
        NoteKeymap,
        QuestionCommands.configure({
          onAsk: (current, questionId) => void askInEditor(current, mindId, questionId),
        }),
        QuestionFold.configure({ mindId }),
        ProposalReview.configure({
          translate: translateNow,
          asked: (current, request) =>
            askedInThisWindow(current, request, useConversations.getState().messages) ||
            writingAsAsked(doc, mindId, request),
        }),
        ChangeCardMarks,
        ReviewPick,
        ProposalRewrites.configure({ translate: translateNow }),
        AppliedEditLine.configure({
          translate: translateNow,
          undoKeys: () => shortcutLabel("edit.undo"),
        }),
        WritingPlace,
        StreamedDraft.configure({ mindId, doc }),
        Suggestions.configure({
          request: (request) => askForSuggestion(mindId, doc, request),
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
      ],
    },
    [doc, readOnly, history],
  );
  // Before the effects of what the editor holds, which find the history's steps by it.
  useLayoutEffect(() => {
    if (!history) return;
    const undraw = drawHistory(history, editor);
    return () => {
      undraw();
      // What is typed once the Note shows again is a step of its own.
      history.stopCapturing();
    };
  }, [history, editor]);
  useTabPlaceKept(editor, mindId, tabId);

  useEffect(() => {
    if (!editor.isDestroyed) editor.setEditable(!readOnly && !importing);
  }, [editor, readOnly, importing]);

  const documents = useAppStore((state) =>
    state.status.kind === "ready" ? state.documents : null,
  );
  const keptCitationTexts = useAppStore((state) => state.keptCitationTexts);
  const signOffRecords = useSignOffs(doc);

  // The Citations and References in the Mind's citation style (#289), formatted off the
  // window's thread, and the footnotes numbered again when the style counts Citations otherwise.
  const textLanguage = useMindTextLanguage(editor);
  const style = useMindCitationStyle(editor, styleChoice, textLanguage);
  const form = citationForm(style, useMindFormatting(mindId));
  formRef.current = form;
  useDefaultStyleNotice({ mindId, doc, style, chosen: styleChoice.chosen, readOnly });
  useCitationFormattingFor(editor, style, mindId, textLanguage, doc);
  useEffect(() => {
    if (!editor.isDestroyed) setCitationForm(editor.view, form);
  }, [editor, form]);
  // A Citation's check, and so its footnote's place in the numbering, follows the live Documents
  // and the text kept of those unlinked (#2292).
  useEffect(() => {
    liveRef.current = { documents, kept: keptCitationTexts };
    if (!editor.isDestroyed) redrawFootnotes(editor.view);
  }, [editor, documents, keptCitationTexts]);

  useEffect(() => {
    if (readOnly) return;
    const unregister = registerMindEditor(mindId, editor);
    if (appliedLineIn(editor.state) === null) {
      const closed = takeClosedAgentChange(mindId);
      if (closed) showClosedAgentLine(editor, closed.change, closed.undoable);
    }
    syncHeldOutsideProposals(mindId, editor);
    const requestsMap = doc.getMap(MIND_PROPOSAL_REQUESTS_FIELD);
    let proposalsChanged = false;
    const onRequestsChange = () => {
      proposalsChanged = true;
    };
    const onAfterTransaction = () => {
      if (!proposalsChanged) return;
      proposalsChanged = false;
      syncHeldOutsideProposals(mindId, editor);
    };
    let hadAppliedLine = appliedLineIn(editor.state) !== null;
    const onTransaction = () => {
      const hasAppliedLine = appliedLineIn(editor.state) !== null;
      if (hadAppliedLine && !hasAppliedLine) {
        queueMicrotask(() => {
          if (!editor.isDestroyed && appliedLineIn(editor.state) === null) {
            syncHeldOutsideProposals(mindId, editor);
          }
        });
      }
      hadAppliedLine = hasAppliedLine;
    };
    requestsMap.observe(onRequestsChange);
    doc.on("afterTransaction", onAfterTransaction);
    editor.on("transaction", onTransaction);
    return () => {
      requestsMap.unobserve(onRequestsChange);
      doc.off("afterTransaction", onAfterTransaction);
      editor.off("transaction", onTransaction);
      unregister();
    };
  }, [editor, doc, mindId, readOnly]);
  useEffect(() => {
    if (!editor.isDestroyed) resumeTabCloseFocus();
  }, [editor]);

  // Back from the meeting's Transcript, the cursor is where the User left it.
  useEffect(() => {
    if (notesFocus === null || editor.isDestroyed) return;
    editor.view.focus();
    focusTaken(notesFocus);
  }, [notesFocus, editor]);

  // The commands on the Mind's text (⌘K, ⌘↵ and ⌘⌫ on its changes) act on the Mind last written in.
  useEffect(() => {
    if (readOnly) return;
    const lend = () => {
      noteHandle.current = { editor, mindId, doc, place };
    };
    if (!noteHandle.current || noteHandle.current.editor.isDestroyed) lend();
    editor.on("focus", lend);
    return () => {
      editor.off("focus", lend);
      if (noteHandle.current?.editor === editor) noteHandle.current = null;
    };
  }, [editor, mindId, doc, place, readOnly]);

  // The Mind the assistant reads (it draws this Mind's composer): Add to note puts an Answer
  // here through this editor, and a second Esc in the assistant comes back here.
  const reads = dock !== null && !readOnly;
  useEffect(() => {
    if (!reads) return;
    const handle = {
      editor,
      mindId,
      doc,
      cursorInMind: () => cursorInMind.current,
      cursorPlaced: () => cursorPlaced.current,
      revealEditor,
      returnToNote() {
        if (editor.isDestroyed) return;
        const returningFromTranscript =
          meetingKind === "meeting" && meetingNoteViewFor(tabId, mindId) === "transcript";
        revealEditor();
        // Where the cursor was, or at the end, at once: what is typed next goes there.
        // (Tiptap's `focus` waits a frame, and the first keys would go elsewhere.)
        if (!cursorInMind.current && !returningFromTranscript) {
          editor.commands.command(({ tr }) => {
            tr.setSelection(Selection.atEnd(tr.doc));
            return true;
          });
        }
        editor.view.focus();
        editor.view.dispatch(editor.state.tr.scrollIntoView());
      },
    };
    readMindHandle.current = handle;
    return () => {
      if (readMindHandle.current === handle) readMindHandle.current = null;
    };
  }, [reads, editor, mindId, doc, meetingKind, tabId, revealEditor]);

  // The selection menu's AI section: each applies at once (#880), as Mark as mine does.
  const hasDocuments = useAppStore((state) => state.documents.length > 0);
  const aiActions = useMemo((): SelectionAction[] => {
    const available = (current: typeof editor) => selectionForEdit(current.state) !== null;
    const run = (action: "improve" | "shorten", from?: "menu") => (current: typeof editor) =>
      void requestEdit(current, mindId, doc, action, undefined, undefined, from);
    return [
      {
        id: "improve",
        label: "editor.ai.improve",
        icon: <ImproveIcon />,
        available,
        run: run("improve", "menu"),
      },
      {
        id: "shorten",
        label: "editor.ai.shorten",
        icon: <ShortenIcon />,
        available,
        run: run("shorten", "menu"),
      },
      {
        id: "translate",
        label: "editor.ai.translate",
        icon: <TranslateIcon />,
        available,
        choices: TRANSLATE_LANGUAGES.map((language) => ({
          id: language.id,
          label: language.name,
          run: (current) =>
            void requestEdit(current, mindId, doc, "translate", language.prompt, undefined, "menu"),
        })),
        run: () => undefined,
      },
      {
        id: "explain",
        label: "editor.ai.explain",
        icon: <ExplainIcon />,
        available,
        // Answered in the assistant, with the selection as a chip: the Note is left as it is (#2348).
        run: (current) => void explainSelection(current, mindId, doc),
      },
      {
        id: "check-anyway",
        label: "claim.checkAnyway",
        icon: <CircleCheckIcon />,
        available: (current) =>
          !useChecks.getState().running[mindId] && opinionAt(current, doc) !== undefined,
        run: (current) => {
          const opinion = opinionAt(current, doc);
          if (opinion) checkOpinion(current, mindId, doc, opinion, place);
        },
      },
      {
        id: "check-against-documents",
        label: hasDocuments ? "editor.ai.checkAgainstDocuments" : "editor.ai.addDocumentsToCheck",
        icon: <CircleCheckIcon />,
        available,
        run: (current) =>
          hasDocuments
            ? void checkSentences(current, mindId, doc, "check-against-documents")
            : void useAppStore.getState().pickDocuments(),
      },
      {
        id: "mark-as-mine",
        label: "editor.ai.markAsMine",
        icon: <MineLineIcon />,
        available: (current) => holdsAiText(current.state),
        run: (current) => void markSelectionAsMine(current),
      },
    ];
  }, [mindId, doc, hasDocuments, place]);

  useMenuEditLine(editor, mindId, readOnly);
  const hiddenForOwnAi = useHiddenForOwnAi();
  // As in the User's AI app's own page, the bar over a selection only formats and comments: the
  // words go to the Note's input as its quote, and ⌘J puts the caret there (#3764).
  const formatsOnly = useOwnAiOnly() === true;
  const editField = useMemo(
    (): EditWithAiField => ({
      mindId,
      send: (current, instruction) =>
        void requestEdit(current, mindId, doc, "instruction", instruction, undefined, "menu"),
      ...(reads &&
        !hiddenForOwnAi && {
          handOff(current: typeof editor, typed: string) {
            if (!startEditing(current, mindId)) return;
            const composer = useComposer.getState();
            const draft = composer.draft(mindId).text;
            if (typed.trim() !== "") {
              composer.update(mindId, {
                text: draft === "" ? typed.trim() : `${draft} ${typed.trim()}`,
              });
            }
            composer.requestFocus();
          },
        }),
    }),
    [mindId, doc, reads, hiddenForOwnAi],
  );

  // When the language changes: relabel. Setting the props also redraws the placeholder,
  // and the footnotes' markers, checklist boxes, breaks and changes' words are named anew.
  useEffect(() => {
    editor.setOptions({ editorProps: editorPropsFor(label, emptyFormula) });
    if (editor.isDestroyed) return;
    redrawFootnotes(editor.view);
    relabelBreaks(editor.view.dom);
    relabelProposals(editor.view);
  }, [editor, label, emptyFormula]);

  // The cursor is where Add to note puts an Answer while the focus is in the editor, or has gone
  // from it only to the assistant the composer is in (its Answers, its menus, its header);
  // anywhere else, Answers go at the end of the Mind. A dialog that asks something on the way
  // (consent to send, say) gives the focus back: it doesn't count. A layout effect, so it is
  // listening before a Mind made with ⌘T takes the focus before its first frame (#2000).
  useLayoutEffect(() => {
    const assistant = dock?.closest("[data-assistant]") ?? dock;
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (editor.view.dom.contains(target)) {
        cursorInMind.current = true;
        cursorPlaced.current = true;
      } else if (
        !assistant?.contains(target) &&
        !(target instanceof Element && target.closest("dialog"))
      ) {
        cursorInMind.current = false;
      }
    };
    // A Note shown again in its tab takes the focus as it is drawn, before this listens.
    if (editor.view.dom.contains(document.activeElement)) {
      cursorInMind.current = true;
      cursorPlaced.current = true;
    }
    document.addEventListener("focusin", onFocusIn);
    return () => document.removeEventListener("focusin", onFocusIn);
  }, [editor, dock]);

  useKeptScope(mindId, doc);
  // The assistant's one composer asks in this Mind while it reads it (`Assistant`).
  const asksHere = dock !== null && !readOnly;
  useEffect(() => {
    if (!asksHere) return;
    useComposer.setState({ seat: { editor, doc, mindId } });
    return () => {
      if (useComposer.getState().seat?.mindId === mindId) useComposer.setState({ seat: null });
    };
  }, [asksHere, editor, doc, mindId]);

  // The assistant writing changes into this Mind as they come (#202): "Writing…" where the next goes.
  // An edit asked in the selection menu changes the text in place, with no line that moves it.
  useEffect(() => {
    const placeNow = (place: ReturnType<typeof writingPlaceOf>) =>
      useEdits.getState().pending[mindId]?.menu ? null : place;
    const label = (part: EditPart | null | undefined) =>
      part
        ? translateNow("edit.pending.part", { at: part.at, of: part.of })
        : translateNow("mind.writing");
    setWritingPlace(editor, placeNow(writingPlaceOf(mindId)), label(writingPartOf(mindId)));
    return onMindWriting(({ mindId: changed, place, part }) => {
      if (changed === mindId) setWritingPlace(editor, placeNow(place), label(part));
    });
  }, [editor, mindId]);

  // A Mind made with ⌘T: the keys typed while it was being drawn go in first, and its text has the
  // focus before the first frame shows it, so a fast typist loses nothing and sees no unfocused page (#2000).
  const bodyHere = useAppStore((state) => state.bodyToFocus === mindId);
  const tookTypedKeys = useRef(false);
  useLayoutEffect(() => {
    if (!bodyHere || editor.isDestroyed) return;
    const typed = takeNewMindKeys();
    if (typed === null) return;
    tookTypedKeys.current = true;
    // Tiptap's focus command would focus again next frame, even after the User moved to the composer.
    const tr = editor.state.tr;
    const end = Selection.atEnd(tr.doc);
    if (!tr.selection.eq(end)) tr.setSelection(end);
    if (typed) tr.insertText(typed);
    editor.view.dispatch(tr.scrollIntoView());
    focusNow(editor);
    useAppStore.getState().bodyFocused();
  }, [bodyHere, editor]);

  // A Mind just made: its text has the cursor, under its title when it starts with one (#908).
  const importedFromWord = wordState.file !== null;
  useEffect(() => {
    if (!bodyHere || readOnly || editor.isDestroyed || tookTypedKeys.current) return;
    editor.commands.focus(importedFromWord ? "start" : "end");
    useAppStore.getState().bodyFocused();
  }, [bodyHere, readOnly, editor, importedFromWord]);

  // A Question asked for from outside the editor, e.g. "Ask your own Question" in Get
  // started, or "Ask about this Folder" in the Library, which gives its Search scope:
  // the composer takes the focus, the Question to go at the end of the Mind.
  const questionHere = useAppStore((state) => state.questionToStart?.mindId === mindId);
  const composerShown = dock !== null;
  useEffect(() => {
    if (!questionHere || !composerShown) return;
    const scope = useAppStore.getState().questionToStart?.scope;
    if (scope) {
      const folderId =
        useAppStore.getState().minds.find((each) => each.id === mindId)?.folderId ?? null;
      const kept = chosenScope(scope, folderId);
      useComposer.getState().update(mindId, { scope: kept });
      if (!readOnly) setMindScope(doc, kept);
    }
    useComposer.getState().requestFocus();
    useAppStore.getState().questionStarted();
  }, [questionHere, composerShown, mindId, readOnly, doc]);

  /** The hint's "press ⌘J…": the composer takes the focus, the Question to go on the hint's line. */
  const askOnLine = (pos: number) => {
    if (editor.isDestroyed) return;
    // With only their own AI, ⌘J asks it about the Note (#3612).
    if (hiddenForOwnAiNow()) {
      void commands.run("composer.focus");
      return;
    }
    editor.commands.setTextSelection(pos + 1);
    cursorInMind.current = true;
    cursorPlaced.current = true;
    useComposer.getState().requestFocus();
  };

  const empty = useEditorState({
    editor,
    selector: ({ editor: current }) => isEmptyMind(current.state.doc),
  });
  const typedNone = useEditorState({
    editor,
    selector: ({ editor: current }) => myNotesEmpty(current.state),
  });
  useEffect(() => showMyNotes(editor, myNotes), [editor, myNotes]);
  useEffect(() => {
    if (reads) publishReadMindEmpty(mindId, empty);
  }, [reads, mindId, empty]);
  useEffect(() => (reads ? () => forgetReadMind(mindId) : undefined), [reads, mindId]);
  // The first empty Mind says what a Mind is until something is written in it, and never again (#721).
  const wasEmpty = useRef(empty);
  useEffect(() => {
    if (wasEmpty.current && !empty && !explained) {
      rememberMindExplained();
      setExplained(true);
    }
    wasEmpty.current = empty;
  }, [empty, explained]);
  const findShown = useMindTools((state) => state.findMindId === mindId);
  const firstOpen = useFirstOpen();
  // An empty note of the User's own shows the guide until the first-run card has been seen (#1940).
  const progress = useAppStore((state) => state.settings?.device.gettingStarted);
  const guide = firstOpenOf(progress) && !progress?.seen && empty && !isExample && !readOnly;
  const verification = useVerification(doc);
  const countShown = useCountSettings(doc).shown;
  const frame = useRef<HTMLDivElement>(null);
  useClickBelowNote(editor, frame);
  const wordLook = useWordLookStyle(doc, mindId, editor);
  const setOnPaper = useContext(WordPageContext);
  const onPaper = wordLook !== null;
  useLayoutEffect(() => {
    setOnPaper(onPaper);
    return () => setOnPaper(false);
  }, [setOnPaper, onPaper]);
  // A read-only copy sends nothing to the core, so a switch there wouldn't be remembered.
  useEffect(() => (readOnly ? undefined : holdShownPage(mindId, doc)), [mindId, doc, readOnly]);
  useEffect(
    () =>
      readOnly
        ? undefined
        : holdReviewable(mindId, {
            editor,
            has: () =>
              !editor.isDestroyed && reviewItemsIn(editor.state.doc, editorDoc(editor)).length > 0,
            open: () => useReviewPanes.getState().open(mindId),
          }),
    [editor, mindId, readOnly],
  );
  const reviewing = !readOnly && slots.reviewShown !== "closed";
  useEffect(() => followMindStyle(mindId, doc), [mindId, doc]);
  // ⌘K reaches Cite… as the "/" menu does.
  useEffect(() => (readOnly ? undefined : offerCite(editor, setCite)), [editor, readOnly]);
  // Another Mind's document is another editor: a Cite… open in the one before is gone.
  const citeDoc = useRef(doc);
  useEffect(() => {
    if (citeDoc.current === doc) return;
    citeDoc.current = doc;
    setCite(null);
  }, [doc]);

  // The editor leaves with its tab's view, and Tiptap's content unmount first resets the editor's
  // node views, which draws every paragraph of the Note again for an editor that is about to go:
  // 40 ms or more of a very long Note's tab switch (#3115). That reset is skipped; the editor's
  // own end, a tick later, lets the node views go without drawing anything.
  useLayoutEffect(
    () => () => {
      if (editor.isDestroyed) return;
      const { view } = editor;
      const setProps = view.setProps.bind(view);
      view.setProps = (props) => {
        if (props.nodeViews && Object.keys(props.nodeViews).length === 0) return;
        setProps(props);
      };
    },
    [editor],
  );

  useLayoutEffect(() => {
    if (!tabId || !slots.more) return;
    setNoteMoreFilled(tabId, true);
    return () => setNoteMoreFilled(tabId, false);
  }, [tabId, slots.more]);

  return (
    <MindIdContext.Provider value={mindId}>
      <SignOffsContext.Provider value={signOffRecords}>
        <MindCheckContextSync editor={editor} mindId={mindId} doc={doc} />
        {slots.top &&
          createPortal(
            <>
              <WordImportProgress doc={doc} />
              <OriginalNotAdded mindId={mindId} />
            </>,
            slots.top,
          )}
        {slots.menu &&
          createPortal(
            <>
              {reviewing && slots.reviewShown !== "beside" && (
                <ReviewFold editor={editor} mindId={mindId} />
              )}
              <div ref={setHeadSlot} data-testid="note-head-badge" className="note-head-badge" />
              <CommentsButton editor={editor} mindId={mindId} doc={doc} />
              {!readOnly && <NoteConversationButton mindId={mindId} />}
            </>,
            slots.menu,
          )}
        {slots.more &&
          createPortal(
            <PageMenu
              editor={editor}
              doc={doc}
              mindId={mindId}
              verification={verification}
              readOnly={readOnly}
              revealEditor={revealEditor}
            />,
            slots.more,
          )}
        {slots.review &&
          reviewing &&
          (slots.reviewShown === "beside" || slots.reviewShown === "over") &&
          createPortal(
            <ReviewPane editor={editor} mindId={mindId} over={slots.reviewShown === "over"} />,
            slots.review,
          )}
        {/* The quiet first open shows the example's text alone (#856). */}
        {slots.count &&
          countShown &&
          !(firstOpen && isExample) &&
          createPortal(<WordCount editor={editor} doc={doc} />, slots.count)}
        {!readOnly &&
          slots.ask &&
          createPortal(<NoteAsk mindId={mindId} editor={editor} />, slots.ask)}
        {badgeTarget &&
          createPortal(<CheckBadge editor={editor} doc={doc} mindId={mindId} />, badgeTarget)}
        {readOnly && <MindNotice kind="read-only" />}
        <div
          ref={frame}
          data-export-width={pageFrame.width}
          data-length-unit={pageFrame.unit}
          className={`mind-editor-frame ${guide ? "mind-editor-frame--guide" : ""} ${wordLook ? `mind-editor-frame--word ${wordLook.className}` : ""}`}
        >
          {wordLook && <style>{wordLook.css}</style>}
          {wordLook && <WordTableFades frame={frame} />}
          {!readOnly && <ProposalBars editor={editor} mindId={mindId} doc={doc} />}
          {typedNone && (
            <p data-testid="my-notes-empty" className="my-notes-empty">
              {t("meetings.mine.empty")}
            </p>
          )}
          <BlockHandle editor={editor} enabled={!readOnly}>
            <OpinionMenu editor={editor} mindId={mindId} doc={doc}>
              <EditorContent editor={editor} />
            </OpinionMenu>
          </BlockHandle>
          {!readOnly && <ProposalControls editor={editor} mindId={mindId} doc={doc} />}
          {meeting?.kind === "meeting" && (
            <MeetingFillAt editor={editor} doc={doc} meeting={meeting} lineShown={!myNotes} />
          )}
          {/* An example is asked at its foot, as a Note of the User's own is (#3791). */}
          {!readOnly && !isExample && <EndHint editor={editor} text={hintText} onAsk={askOnLine} />}
          {!readOnly && <ChangeCardsLayer editor={editor} mindId={mindId} doc={doc} />}
          <MarginChecks editor={editor} mind={{ id: mindId, doc }} />
          <CommentLayer editor={editor} mindId={mindId} doc={doc} readOnly={readOnly} />
          <DraftComment editor={editor} mindId={mindId} doc={doc} readOnly={readOnly} />
          {!readOnly && <TableMenu editor={editor} />}
          {!readOnly && <TableGridPicker editor={editor} />}
          {!readOnly && <ListMenu editor={editor} />}
          <FootnoteArea editor={editor} citationView={citationView} />
          {(style !== "numbered" || styleChoice.bibliography) && (
            <ReferencesBlock
              mindId={mindId}
              editor={editor}
              readOnly={readOnly}
              byDefault={styleChoice.chosen === null && style !== "numbered"}
            />
          )}
          {!readOnly &&
            styleChoice.chosen === null &&
            style === "numbered" &&
            !styleChoice.promptDismissed && (
              <CitationStylePrompt mindId={mindId} editor={editor} doc={doc} />
            )}
        </div>
        {guide && <StartGuide mindId={mindId} />}
        {sheetSlot &&
          comparing &&
          !readOnly &&
          createPortal(<CompareSheet mindId={mindId} doc={doc} editor={editor} />, sheetSlot)}
        {!readOnly && (
          <SelectionMenu
            editor={editor}
            ai={formatsOnly ? undefined : aiActions}
            edit={formatsOnly ? undefined : editField}
            comment={{
              run: (current) => commentOnSelection(current, mindId, doc),
            }}
          />
        )}
        {!readOnly && cite && (
          <CiteSearch
            key={`${cite.from}:${cite.to}`}
            place={cite}
            mindId={mindId}
            doc={doc}
            onDone={() => setCite(null)}
          />
        )}
        <AskedComment
          editor={editor}
          mindId={mindId}
          doc={doc}
          fallback={slots.menu}
          readOnly={readOnly}
        />
        {!readOnly && <LinkBubble editor={editor} />}
        {findShown && (
          <FindBar editor={editor} onClose={() => useMindTools.getState().hideFind()} />
        )}
        <NoteOutline
          editor={editor}
          mindId={mindId}
          buttonSlot={slots.outlineButton}
          panelSlot={slots.outline}
        />
        <FootnotePopover editor={editor} citationView={citationView} />
        {editingMath !== null && (
          <MathEditor
            key={editingMath}
            editor={editor}
            pos={editingMath}
            onClose={() => setEditingMath(null)}
          />
        )}
      </SignOffsContext.Provider>
    </MindIdContext.Provider>
  );
}
