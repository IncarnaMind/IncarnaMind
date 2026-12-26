import type { Editor } from "@tiptap/core";
import { Selection, TextSelection } from "@tiptap/pm/state";
import { EditorContent, useEditorState } from "@tiptap/react";
import {
  absolutePositionToRelativePosition,
  relativePositionToAbsolutePosition,
  ySyncPluginKey,
} from "@tiptap/y-tiptap";
import {
  memo,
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
import { type EditPart, MIND_PROPOSAL_REQUESTS_FIELD } from "../../../core/api";
import type { CitationLive } from "../../../shared/citations";
import type { NoteFooting } from "../../../shared/claimChecks";
import { footingOfRows } from "../../../shared/figureSchedule";
import type { MessageKey } from "../../../shared/i18n";
import { lengthUnitFor } from "../../../shared/lengthUnits";
import { versionsWithLibrary } from "../../../shared/libraryFacts";
import { mindScopeOf } from "../../../shared/mindScope";
import { fingerprintOfMind } from "../../../shared/mindState";
import { verificationOf } from "../../../shared/verification";
import { takeClosedAgentChange } from "../agentNotes";
import { showClosedAgentLine, syncHeldOutsideProposals } from "../appliedEdits";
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
import { commands } from "../commands/registry";
import { commentOnSelection } from "../comments";
import { core } from "../core";
import { appliedLineIn } from "../editor/appliedEditLine";
import { BlockHandle } from "../editor/BlockHandle";
import { CheckBadge } from "../editor/CheckBadge";
import { CitationStylePrompt } from "../editor/CitationStylePrompt";
import { CiteSearch } from "../editor/CiteSearch";
import { AskedComment, CommentLayer, CommentsButton, DraftComment } from "../editor/CommentLayer";
import { useCardPlace } from "../editor/checkPlace";
import { redrawFootnotes, setCitationForm } from "../editor/citationNumbers";
import { type CitePlace, offerCite } from "../editor/citeRequest";
import { type ClaimContext, figurePlacesOf, setClaimContext } from "../editor/claimChecks";
import { useClickBelowNote } from "../editor/clickBelowNote";
import {
  citationView,
  createMindEditor,
  editorPropsFor,
  type MindEditorHost,
} from "../editor/createMindEditor";
import { useDefaultStyleNotice } from "../editor/defaultStyleNotice";
import {
  buildNoteHintText,
  EndHint,
  type HintPlace,
  type HintText,
  isEmptyMind,
} from "../editor/EndHint";
import { FindBar } from "../editor/FindBar";
import { FootnoteArea } from "../editor/FootnoteArea";
import { FootnotePopover } from "../editor/FootnotePopover";
import type { FootnoteLabel } from "../editor/FootnoteView";
import { focusAtEdge, focusNow } from "../editor/footnoteSchema";
import { drawHistory } from "../editor/keptHistories";
import { LinkBubble } from "../editor/LinkBubble";
import { useLibraryListsVersion } from "../editor/libraryVersion";
import { MarginChecks } from "../editor/MarginChecks";
import { MathEditor } from "../editor/MathEditor";
import type { MathVisit } from "../editor/mathVisit";
import { registerMeetingNote } from "../editor/meetingNotes";
import {
  MindIdContext,
  PageSlotsContext,
  SignOffsContext,
  WordPageContext,
} from "../editor/mindContext";
import { type MyNotesStep, myNotesEmpty, showMyNotes } from "../editor/myNotes";
import { NoteOutline } from "../editor/NoteOutline";
import { ListMenu } from "../editor/NumberingMenu";
import { OpinionMenu } from "../editor/OpinionMenu";
import { registerMindEditor } from "../editor/openEditors";
import { relabelBreaks } from "../editor/PageBreakView";
import { PageMenu } from "../editor/PageMenu";
import { ProposalBars, ProposalControls } from "../editor/ProposalBars";
import { EXPORT_PICTURE_MAX_WIDTH, exportPictureMaxWidth } from "../editor/pictureResize";
import { editorDoc, relabelProposals } from "../editor/proposalReview";
import { ReferencesBlock } from "../editor/ReferencesBlock";
import { ReviewFold, ReviewPane } from "../editor/ReviewPane";
import { SelectionMenu } from "../editor/SelectionMenu";
import { type CursorAtLeaving, cursorAtLeaving, cursorToKeep } from "../editor/shownSelection";
import { useSignOffs } from "../editor/signOffActions";
import { TableGridPicker } from "../editor/TableGridPicker";
import { TableMenu } from "../editor/TableMenu";
import { reviewItemsIn } from "../editor/theirChanges";
import { useMenuEditLine } from "../editor/useMenuEditLine";
import { useVerification } from "../editor/useVerification";
import { useCountSettings, WordCount } from "../editor/WordCount";
import { OriginalNotAdded, useWordFile, WordImportProgress } from "../editor/WordOrigin";
import { WordTableFades } from "../editor/WordTableFades";
import { useWordLookStyle } from "../editor/wordLookStyle";
import { setWritingPlace } from "../editor/writingPlace";
import { useEdits } from "../editWithAi";
import { clearFigureRows, publishFigureRows, useFigureSchedule } from "../figures";
import { useFirstOpen } from "../firstOpen";
import { translateNow, useT } from "../i18n";
import { useJudgedNow } from "../judgedNow";
import { useKeptScope, useMindScope } from "../keptScope";
import { useMeetingOf } from "../meetings";
import {
  focusTaken,
  meetingNoteViewFor,
  showMeetingNoteView,
  useMeetingNoteView,
  useMeetingViewFocus,
} from "../meetingViews";
import { openMindCopy } from "../mindCopies";
import { mindExplained, rememberMindExplained } from "../mindExplained";
import { followMindStyle } from "../mindStyles";
import { useMindTools } from "../mindTools";
import { onMindWriting, writingPartOf, writingPlaceOf } from "../mindWriting";
import { forgetNewMindKeys, takeNewMindKeys } from "../newMindKeys";
import { firstOpenOf } from "../nudges";
import { useNoteAskShown } from "../ownAiInNote";
import { holdReviewable, useReviewPanes } from "../reviewPane";
import { holdShownPage } from "../shownPages";
import { useAppStore } from "../store";
import {
  holdTabCopy,
  type NotePlace,
  placeIn,
  rememberPlace,
  type TabCopy,
  tabCopyNow,
} from "../tabCopies";
import { acquireTabEditor, attachEditorHost, holdMountedTabEditor } from "../tabEditors";
import { resumeTabCloseFocus, takeContentFocus } from "../tabFocus";
import { onceStill } from "../tabPlaces";
import { useWalls } from "../turnWall";
import { useUndo } from "../undo";
import { keptInsideName, type WallLibrary, wallsOf } from "../walls";
import { ExampleLine } from "./ExampleLine";
import { StartGuide, useIsExample } from "./GettingStarted";
import { MeetingFillAt } from "./MeetingFillAt";
import { MindNotice } from "./MindNotice";
import { NoteAsk } from "./noteAsk/NoteAsk";
import { forgetReadMind, publishReadMindEmpty } from "./readMind";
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
    for (const block of editor.view.dom.children) {
      if (!(block instanceof HTMLElement) || block.dataset.id !== top.blockId) continue;
      view.scrollTop +=
        block.getBoundingClientRect().top - view.getBoundingClientRect().top + top.into;
      held = view.scrollTop;
      break;
    }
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
function useTabPlaceKept(
  editor: Editor,
  mindId: string,
  tabId: string | undefined,
  ready: boolean,
): void {
  useLayoutEffect(() => {
    if (!tabId || !ready || editor.isDestroyed) return;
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
        const next = TextSelection.between(doc.resolve(anchor), doc.resolve(head));
        if (!next.eq(editor.state.selection)) {
          editor.view.dispatch(editor.state.tr.setSelection(next).setMeta("addToHistory", false));
        }
      }
      const shown = scroller();
      if (shown && place.scrollTop > 0) {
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
    const remember = () => {
      const bound = editor.isDestroyed ? null : ySyncPluginKey.getState(editor.state)?.binding;
      if (!bound) return;
      const relative = (position: number) =>
        absolutePositionToRelativePosition(position, bound.type, bound.mapping);
      const { anchor, head } = cursorToKeep(editor, left);
      const view = scroller();
      const scrollTop = view?.scrollTop ?? 0;
      rememberPlace(tabId, mindId, {
        anchor: relative(anchor),
        head: relative(head),
        scrollTop,
        top: view && scrollTop > 0 ? blockAtTop(editor, view) : null,
      });
    };
    // A quit ends the page without ending its editor.
    const { soon, stop } = onceStill(remember);
    const view = scroller();
    editor.view.dom.addEventListener("focusout", leaving);
    editor.on("selectionUpdate", soon);
    view?.addEventListener("scroll", soon, { passive: true });
    window.addEventListener("pagehide", remember);
    return () => {
      stop();
      stopFocus();
      release();
      editor.off("selectionUpdate", soon);
      view?.removeEventListener("scroll", soon);
      window.removeEventListener("pagehide", remember);
      if (!editor.isDestroyed) editor.view.dom.removeEventListener("focusout", leaving);
      remember();
    };
  }, [editor, mindId, tabId, ready]);
}

/** Stands in for the hint's button in its translated words, which are split around it. */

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

/**
 * Notes (see `noteExtensions`), Questions and Answers in the Mind's Yjs
 * document, with the slash menu, the "@" picker of a Question's Search scope,
 * the drag handle, the formatting menu, the table menu, smart typography, the LaTeX field,
 * suggestions as the User writes (see `Suggestions`),
 * and the margin column of Citation checks.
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
  const slots = useContext(PageSlotsContext);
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
  const noteAskShown = useNoteAskShown(mindId);
  const hintText = useCallback(
    (place: HintPlace): HintText =>
      buildNoteHintText({
        t,
        place,
        meetingKind,
        meetingStopped: meeting?.status === "stopped",
        explained,
        noteAskShown,
        shortcut: shortcutLabel("composer.focus"),
      }),
    [t, meetingKind, meeting?.status, explained, noteAskShown],
  );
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

  /** The formula whose LaTeX is being edited, and the visit that made it, if one did. */
  const [editingMath, setEditingMath] = useState<{ pos: number; visit?: MathVisit } | null>(null);
  const [cite, setCite] = useState<CitePlace | null>(null);
  /** A Mind still filling in from a Word file can't be edited until it has (#104). */
  const wordState = useWordFile(doc);
  const importing = wordState.progress !== null;
  /** The Mind's citation style, followed as it changes (#289). */
  const styleChoice = useMindStyleChoice(doc);

  const initialValues = useRef({
    label,
    emptyFormula,
    suspended: slots.suspended,
    chosen: styleChoice.chosen,
  });
  initialValues.current = {
    label,
    emptyFormula,
    suspended: slots.suspended,
    chosen: styleChoice.chosen,
  };

  const { editor, host } = useMemo(() => {
    const build = () => {
      const init = initialValues.current;
      const store = useAppStore.getState();
      const initialForm = citationForm(init.chosen ?? "numbered", undefined);
      const initialLive: CitationLive = {
        documents: store.status.kind === "ready" ? store.documents : null,
        kept: store.keptCitationTexts,
      };
      const nextHost: MindEditorHost = {
        placeholder: placeholder.current,
        footnoteLabel: footnoteLabel.current,
        form: initialForm,
        live: initialLive,
        initialClaimContext: initialClaimContextOf(mindId, doc),
        tellMyNotes: tellMyNotes.current,
        onEditMath: (pos, visit) => setEditingMath({ pos, visit }),
        onCite: (next) => setCite(next),
        dragHandleElement: null,
        dragHandle: null,
        appliedLabel: init.label,
        appliedEmptyFormula: init.emptyFormula,
        appliedForm: initialForm,
        appliedLive: initialLive,
      };
      const nextEditor = createMindEditor({
        mindId,
        doc,
        readOnly,
        editable: !readOnly && !init.suspended,
        history,
        host: nextHost,
      });
      return { editor: nextEditor, host: nextHost };
    };
    if (tabId) return acquireTabEditor(tabId, mindId, { doc, readOnly, history }, build);
    const created = build();
    attachEditorHost(created.editor, created.host);
    return created;
  }, [tabId, mindId, doc, readOnly, history]);

  host.placeholder = placeholder.current;
  host.footnoteLabel = footnoteLabel.current;
  host.tellMyNotes = tellMyNotes.current;
  host.onEditMath = (pos, visit) => setEditingMath({ pos, visit });
  host.onCite = (next) => setCite(next);

  useLayoutEffect(() => {
    if (tabId) {
      const release = holdMountedTabEditor(tabId, mindId, editor);
      return () => {
        host.onEditMath = () => undefined;
        host.onCite = () => undefined;
        release();
      };
    }
    return () => {
      host.onEditMath = () => undefined;
      host.onCite = () => undefined;
      if (!editor.isDestroyed) {
        const { view } = editor;
        const setProps = view.setProps.bind(view);
        view.setProps = (props) => {
          if (props.nodeViews && Object.keys(props.nodeViews).length === 0) return;
          setProps(props);
        };
        editor.destroy();
      }
    };
  }, [tabId, mindId, editor, host]);
  // Hold through passive effect unmount too so child useEffect cleanups finish before destroy.
  useEffect(
    () => (tabId ? holdMountedTabEditor(tabId, mindId, editor, false) : undefined),
    [tabId, mindId, editor],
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
  useTabPlaceKept(editor, mindId, tabId, slots.top !== null);

  const nextEditable = !readOnly && !importing && !slots.suspended;
  useEffect(() => {
    if (!editor.isDestroyed && editor.isEditable !== nextEditable) editor.setEditable(nextEditable);
  }, [editor, nextEditable]);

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
  host.form = form;
  useDefaultStyleNotice({ mindId, doc, style, chosen: styleChoice.chosen, readOnly });
  useCitationFormattingFor(editor, style, mindId, textLanguage, doc);
  useEffect(() => {
    if (host.appliedForm === form) return;
    host.appliedForm = form;
    if (!editor.isDestroyed) setCitationForm(editor.view, form);
  }, [editor, host, form]);
  // A Citation's check, and so its footnote's place in the numbering, follows the live Documents
  // and the text kept of those unlinked (#2292).
  useEffect(() => {
    if (host.appliedLive.documents === documents && host.appliedLive.kept === keptCitationTexts) {
      return;
    }
    const nextLive: CitationLive = { documents, kept: keptCitationTexts };
    host.live = nextLive;
    host.appliedLive = nextLive;
    if (!editor.isDestroyed) redrawFootnotes(editor.view);
  }, [editor, host, documents, keptCitationTexts]);

  useEffect(() => {
    if (readOnly) return;
    const unregister = registerMindEditor(mindId, editor);
    const unregisterMeeting = registerMeetingNote(mindId, editor, doc);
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
      unregisterMeeting();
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
    if (readOnly || slots.suspended) return;
    const lend = () => {
      noteHandle.current = { editor, mindId, doc, place };
    };
    if (!noteHandle.current || noteHandle.current.editor.isDestroyed) lend();
    editor.on("focus", lend);
    return () => {
      editor.off("focus", lend);
      if (noteHandle.current?.editor === editor) noteHandle.current = null;
    };
  }, [editor, mindId, doc, place, readOnly, slots.suspended]);

  // The Mind in front: Add to note puts an Answer here through this editor.
  const reads = (slots.front ?? false) && !readOnly && !slots.suspended;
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

  useMenuEditLine(editor, mindId, readOnly);
  // When the language changes: relabel. Setting the props also redraws the placeholder,
  // and the footnotes' markers, checklist boxes, breaks and changes' words are named anew.
  useEffect(() => {
    if (host.appliedLabel === label && host.appliedEmptyFormula === emptyFormula) return;
    host.appliedLabel = label;
    host.appliedEmptyFormula = emptyFormula;
    editor.setOptions({ editorProps: editorPropsFor(label, emptyFormula) });
    if (editor.isDestroyed) return;
    redrawFootnotes(editor.view);
    relabelBreaks(editor.view.dom);
    relabelProposals(editor.view);
  }, [editor, host, label, emptyFormula]);

  // The cursor is where Add to note puts an Answer while the focus is in the editor;
  // anywhere else, Answers go at the end of the Mind. A dialog that asks something on the way
  // (consent to send, say) gives the focus back: it doesn't count. A layout effect, so it is
  // listening before a Mind made with ⌘T takes the focus before its first frame (#2000).
  useLayoutEffect(() => {
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (editor.view.dom.contains(target)) {
        cursorInMind.current = true;
        cursorPlaced.current = true;
      } else if (
        !(
          target instanceof Element &&
          target.closest('dialog, .note-ask-foot, [data-testid="note-column"]')
        )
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
  }, [editor]);

  useKeptScope(mindId, doc);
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
    if (tr.docChanged || tr.selectionSet) editor.view.dispatch(tr.scrollIntoView());
    focusNow(editor);
    useAppStore.getState().bodyFocused();
  }, [bodyHere, editor]);

  // A Mind just made: its text has the cursor, under its title when it starts with one (#908).
  const importedFromWord = wordState.file !== null;
  useEffect(() => {
    if (!bodyHere || readOnly || editor.isDestroyed || tookTypedKeys.current) return;
    focusAtEdge(editor, importedFromWord ? "start" : "end");
    useAppStore.getState().bodyFocused();
  }, [bodyHere, readOnly, editor, importedFromWord]);

  /** The hint's "press ⌘J…": their own AI is asked about the Note (#3612). */
  const askOnLine = useCallback(() => {
    if (editor.isDestroyed) return;
    void commands.run("composer.focus");
  }, [editor]);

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
  const findTab = useTabPlace()?.tabId;
  const findShown = useMindTools(
    (state) =>
      state.findMindId === mindId &&
      (findTab === undefined || state.findTabId === null || state.findTabId === findTab),
  );
  const firstOpen = useFirstOpen();
  // An empty note of the User's own shows the guide until the first-run card has been seen (#1940).
  const progress = useAppStore((state) => state.settings?.device.gettingStarted);
  const guide =
    firstOpenOf(progress) && !progress?.seen && empty && !isExample && !readOnly && !meeting;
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
              <WordImportProgress mindId={mindId} doc={doc} />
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
              <div data-testid="note-head-badge" className="note-head-badge">
                <CheckBadge editor={editor} doc={doc} mindId={mindId} />
              </div>
              <CommentsButton editor={editor} mindId={mindId} doc={doc} />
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
        {slots.example &&
          createPortal(<ExampleLine place={place} editor={editor} />, slots.example)}
        {!readOnly &&
          slots.ask &&
          createPortal(<NoteAsk mindId={mindId} editor={editor} doc={doc} />, slots.ask)}
        {!slots.menu &&
          slots.badge &&
          createPortal(<CheckBadge editor={editor} doc={doc} mindId={mindId} />, slots.badge)}
        {readOnly && <MindNotice kind="read-only" />}
        <MindEditorBody
          frame={frame}
          pageFrame={pageFrame}
          guide={guide}
          wordLook={wordLook}
          readOnly={readOnly}
          editor={editor}
          mindId={mindId}
          doc={doc}
          typedNone={typedNone}
          meeting={meeting}
          myNotes={myNotes}
          isExample={isExample}
          hintText={hintText}
          askOnLine={askOnLine}
          style={style}
          styleChoice={styleChoice}
        />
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
            key={editingMath.pos}
            editor={editor}
            pos={editingMath.pos}
            visit={editingMath.visit}
            onClose={() => setEditingMath(null)}
          />
        )}
      </SignOffsContext.Provider>
    </MindIdContext.Provider>
  );
}

interface MindEditorBodyProps {
  frame: { current: HTMLDivElement | null };
  pageFrame: { width: number; unit: string };
  guide: boolean;
  wordLook: ReturnType<typeof useWordLookStyle>;
  readOnly: boolean;
  editor: Editor;
  mindId: string;
  doc: Y.Doc;
  typedNone: boolean;
  meeting: ReturnType<typeof useMeetingOf>;
  myNotes: boolean;
  isExample: boolean;
  hintText: (place: HintPlace) => HintText;
  askOnLine: () => void;
  style: ReturnType<typeof useMindCitationStyle>;
  styleChoice: ReturnType<typeof useMindStyleChoice>;
}

/**
 * Memoized editor surface so portal slot attachment on mount doesn't re-render the editor body
 * and its overlays a second time (#3188).
 */
const MindEditorBody = memo(function MindEditorBody({
  frame,
  pageFrame,
  guide,
  wordLook,
  readOnly,
  editor,
  mindId,
  doc,
  typedNone,
  meeting,
  myNotes,
  isExample,
  hintText,
  askOnLine,
  style,
  styleChoice,
}: MindEditorBodyProps) {
  const t = useT();
  const commentAction = useMemo(
    () => ({ run: (current: Editor) => commentOnSelection(current, mindId, doc) }),
    [mindId, doc],
  );
  return (
    <>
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
      {guide && <StartGuide />}
      {!readOnly && <SelectionMenu editor={editor} comment={commentAction} />}
    </>
  );
});
