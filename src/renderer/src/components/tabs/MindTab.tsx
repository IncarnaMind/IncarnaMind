import { useContext, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { mindName } from "../../../../shared/naming";
import { isWordFile, isWordType } from "../../../../shared/wordFileTypes";
import { useAskedState } from "../../askedChanges";
import { files } from "../../core";
import { useDropTarget } from "../../dragDrop";
import {
  CompareSheetSlotContext,
  ComposerDockContext,
  PageSlotsContext,
  type ReviewShown,
  WordPageContext,
} from "../../editor/mindContext";
import { mindEditor } from "../../editor/openEditors";
import { useDraftScrollFollow } from "../../editor/useDraftScrollFollow";
import { stopEditing } from "../../editWithAi";
import { useT } from "../../i18n";
import { assistantTabOf } from "../../layoutSlice";
import { useWritingProperties } from "../../mindStyles";
import { useActiveConversation } from "../../ownAiInNote";
import { useOwnAiOnly } from "../../ownAiPanel";
import { useAskPillShown } from "../../quietAssistant";
import { useReviewPanes, useRoomBeside } from "../../reviewPane";
import { useAppStore } from "../../store";
import { undoBandFor, useUndoPillBands } from "../../undoPill";
import { useGroupsMerged } from "../../useWindowWidth";
import { useWordImport } from "../../wordImport";
import { NoteFootAsk } from "../assistant/NoteFootAsk";
import { ExampleLine } from "../ExampleLine";
import { ExportResultLine } from "../ExportResultLine";
import { useIsExample } from "../GettingStarted";
import { MoveDownIcon, PlusLineIcon } from "../icons";
import { MakeSkillCard } from "../MakeSkillCard";
import { MeetingInMind } from "../MeetingInMind";
import { MindEditor } from "../MindEditor";
import { EventBar } from "../meetings/EventBar";
import {
  MeetingFoot,
  MeetingSheet,
  useMeetingFootShown,
  useSheetOpen,
} from "../meetings/MeetingFoot";
import { ChatReadinessNotice } from "../providers/ChatReadinessNotice";
import { dropIntoClass } from "../sidebarRows";
import { buttonStyle } from "../ui";
import { ReadOnlyVersionView } from "../versions/ReadOnlyVersionView";
import { useVersionView } from "../versions/useVersions";
import { VersionMoreMenu } from "../versions/VersionMoreMenu";
import { useNoteControls } from "./noteControls";
import { useTabPlace } from "./tabItems";

/**
 * A Mind's tab: its page, which holds only its text (#908), with the ⋯
 * button at its top right and the count while writing and the check badge at
 * its foot. When it is the Mind the assistant reads, its composer is drawn in
 * the assistant (#253).
 */
export function MindTab({ mindId }: { mindId: string }) {
  const mind = useAppStore((state) => state.minds.find((each) => each.id === mindId));
  const isExample = useIsExample(mindId);
  const [top, setTop] = useState<HTMLElement | null>(null);
  const [count, setCount] = useState<HTMLElement | null>(null);
  const [badge, setBadge] = useState<HTMLElement | null>(null);
  const [ask, setAsk] = useState<HTMLElement | null>(null);
  const [sheetSlot, setSheetSlot] = useState<HTMLElement | null>(null);
  const [scroller, setScroller] = useState<HTMLElement | null>(null);
  const [foot, setFoot] = useState<HTMLDivElement | null>(null);
  const [fade, setFade] = useState<HTMLDivElement | null>(null);
  const scrollbar = useScrollbarRoom(scroller);
  const { showGoToWriting, goToWriting } = useDraftScrollFollow(scroller, mindId);
  const t = useT();
  const [outlineButton, setOutlineButton] = useState<HTMLElement | null>(null);
  const [outline, setOutline] = useState<HTMLElement | null>(null);
  const [onPaper, setOnPaper] = useState(false);
  const assistantSlot = useContext(ComposerDockContext);
  const place = useTabPlace();
  const tabId = place?.tabId;
  // Its own controls, in the strip that shows it (#3765).
  const placed = useNoteControls((state) => (tabId ? state.byTab[tabId] : undefined));
  const band = useUndoPillBands((state) => undoBandFor(state.bands, place?.groupId));
  const merged = useGroupsMerged();
  const read = useAppStore((state) => assistantTabOf(state.layout, merged)?.id === tabId);
  const wordDrop = useWordFileDrop();
  const writing = useWritingProperties(mindId);
  const ownAiOnly = useOwnAiOnly();
  const meetingFoot = useMeetingFootShown(mindId);
  const meetingSheetOpen = useSheetOpen(tabId, mindId);
  // The page fades out above the Ask pill a quiet assistant floats over it. Above the way to ask at
  // the Note's own foot, the foot fades it, and only while something stands there (styles.css). A
  // call's control at the foot puts the pill away (AskPill).
  const floatingPill = useAskPillShown() && !meetingFoot;
  // The Ask pill stands at the middle of all the groups, where a group's foot may be (#2527).
  const besidePill = useAppStore(
    (state) => floatingPill && !merged && (state.layout?.groups.length ?? 0) > 1,
  );
  const review = useReviewShown(mindId);
  // The finished change is said once (#3762): where the active conversation shows its Undo for
  // this Note, the page draws no line of that change's own.
  const askTurn = useActiveConversation(mindId).ask;
  const askTurnId = askTurn?.mindId === mindId ? (askTurn.turnId ?? "") : "";
  const askUndo = useAskedState(askTurnId, mindId) === "can-undo";
  const reviewShown = review.shown;
  const viewing = useVersionView((state) => (tabId ? (state.byTab[tabId] ?? null) : null));
  const viewingThis =
    tabId !== undefined &&
    viewing !== null &&
    viewing.target.kind === "mind" &&
    viewing.target.id === mindId;
  useEffect(() => {
    if (!viewingThis) return;
    const editor = mindEditor(mindId);
    if (editor && !editor.isDestroyed) stopEditing(editor, mindId);
  }, [viewingThis, mindId]);
  // Keep `.ask-pill-fade`'s state synced from `.note-ask-foot` without a `:has()` on `.mind-tab-sheet` (#4240).
  useLayoutEffect(() => {
    if (!foot || !fade) return;
    const hasChild = (parent: Element | null, cls: string) =>
      parent ? Array.from(parent.children).some((el) => el.classList.contains(cls)) : false;
    const sync = () => {
      const next = hasChild(ask, "note-ask")
        ? "input"
        : hasChild(foot, "note-foot-ask")
          ? "foot"
          : "";
      if (next) {
        if (fade.dataset.footFade !== next) fade.dataset.footFade = next;
      } else if ("footFade" in fade.dataset) {
        delete fade.dataset.footFade;
      }
    };
    sync();
    if (typeof MutationObserver === "undefined") return;
    const observer = new MutationObserver(sync);
    observer.observe(foot, { childList: true });
    if (ask) observer.observe(ask, { childList: true });
    return () => observer.disconnect();
  }, [foot, ask, fade]);
  if (!mind) return null;

  return (
    <div className="relative flex min-h-0 flex-grow flex-col">
      {viewingThis &&
        viewing &&
        tabId &&
        placed?.more &&
        createPortal(
          <VersionMoreMenu
            tabId={tabId}
            viewing={viewing}
            label={t("mind.more", { title: mindName(mind) || t("mind.untitled") })}
          />,
          placed.more,
        )}
      {viewingThis && viewing && tabId && (
        <ReadOnlyVersionView
          target={viewing.target}
          version={viewing.version}
          numbered={viewing.numbered}
          totalVersions={viewing.totalVersions}
          comparing={viewing.comparing}
          onToggleCompare={() => useVersionView.getState().toggleCompare(tabId)}
          onBack={() => useVersionView.getState().close(tabId)}
        />
      )}
      <div
        ref={review.setRow}
        data-review={reviewShown}
        className={`mind-tab-row relative min-h-0 flex-grow ${viewingThis ? "hidden" : "flex"}`}
      >
        <div ref={setOutlineButton} className="note-outline-button-slot" />
        <div ref={setOutline} className="contents" />
        <div
          data-ask-undo={askUndo ? askTurnId : undefined}
          data-word-look={onPaper || undefined}
          className="mind-tab-page relative flex min-h-0 min-w-0 flex-grow flex-col"
        >
          {askUndo && <style>{`${saidInConversation(askTurnId)}{display:none}`}</style>}
          {/* The page's own corners and foot stand above the input at its foot (#3627). */}
          <div
            data-meeting-sheet-open={meetingFoot && meetingSheetOpen ? "" : undefined}
            className="mind-tab-sheet relative flex min-h-0 flex-grow flex-col"
          >
            {/* biome-ignore lint/a11y/noStaticElementInteractions: a drop target, in the capture phase because the note's own handlers accept every drag over the text; "Import a Word file…" does it without dragging. */}
            <div
              ref={setScroller}
              data-testid="mind-scroller"
              data-drop-target={wordDrop.over ? "true" : undefined}
              onDragEnterCapture={wordDrop.props.onDragEnter}
              onDragOverCapture={wordDrop.props.onDragOver}
              onDragLeave={wordDrop.props.onDragLeave}
              onDropCapture={wordDrop.props.onDrop}
              style={band > 0 ? { marginBottom: band } : undefined}
              className={`mind-scroller min-h-0 flex-grow overflow-auto ${wordDrop.over ? `rounded-lg ${dropIntoClass}` : ""}`}
            >
              {/* Every text in it starts at one edge (styles.css, `.mind-column`). */}
              <article
                data-testid="mind-pane"
                data-mind-id={mind.id}
                className="mind-column"
                style={writing}
              >
                <div className="mind-measure">
                  <div ref={setTop} data-testid="mind-top-slot" />
                  <EventBar mindId={mind.id} />
                  <MeetingInMind mindId={mind.id} />
                  {/* The example works without a chat model: it says so in its Answer instead. */}
                  {/* With only their own AI, the Note's foot says what asking needs (#3764). */}
                  {!isExample && ownAiOnly === false && <ChatReadinessNotice mindId={mind.id} />}
                  <ComposerDockContext.Provider value={read ? assistantSlot : null}>
                    <PageSlotsContext.Provider
                      value={{
                        top,
                        menu: viewingThis ? null : (placed?.controls ?? null),
                        more: viewingThis ? null : (placed?.more ?? null),
                        count,
                        badge: viewingThis ? null : badge,
                        review: review.slot,
                        reviewShown,
                        outlineButton,
                        outline,
                        ask,
                        suspended: viewingThis,
                        front: read,
                      }}
                    >
                      <CompareSheetSlotContext.Provider value={sheetSlot}>
                        <WordPageContext.Provider value={setOnPaper}>
                          <MindEditor mindId={mind.id} />
                        </WordPageContext.Provider>
                      </CompareSheetSlotContext.Provider>
                    </PageSlotsContext.Provider>
                  </ComposerDockContext.Provider>
                  <MakeSkillCard mindId={mind.id} />
                </div>
              </article>
              <div
                ref={setFade}
                aria-hidden="true"
                data-testid="ask-pill-fade"
                data-pill={floatingPill || undefined}
                className="ask-pill-fade"
              />
            </div>
            {/* A meeting's one place is its control at the foot and the sheet it raises (#3762). */}
            {meetingFoot && <MeetingSheet mindId={mind.id} />}
            <div className={`mind-foot-slot ${besidePill ? "mind-foot-slot--over-pill" : ""}`}>
              <div ref={setCount} className="mind-foot-count" />
              {showGoToWriting && (
                <button
                  type="button"
                  data-testid="go-to-writing"
                  className="mind-go-to-writing"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={goToWriting}
                >
                  <MoveDownIcon className="size-3.5 shrink-0" />
                  <span>{t("noteDraft.goToWriting")}</span>
                </button>
              )}
              <div ref={setBadge} className="mind-foot-badge" />
            </div>
          </div>
          {/* The input where the User asks their own AI to change the Note stays at the page's foot (#3627). */}
          <div
            ref={setFoot}
            className={`note-ask-foot ${meetingFoot ? "note-ask-foot--meeting" : ""}`}
            style={{ paddingRight: scrollbar }}
          >
            {isExample && <ExampleLine mindId={mind.id} />}
            {meetingFoot ? (
              <div className="mind-measure meeting-foot-row">
                <MeetingFoot mindId={mind.id} />
                <div ref={setAsk} className="meeting-foot-ask" />
              </div>
            ) : (
              <div ref={setAsk} className="mind-measure" />
            )}
            <NoteFootAsk mindId={mind.id} example={isExample} />
          </div>
        </div>
        <div ref={review.setSlot} data-shown={reviewShown} className="review-slot" />
      </div>
      {/* The Compare Documents sheet docks here, in the column's measure, below the note. */}
      <div ref={setSheetSlot} className="compare-sheet-dock" />
      <ExportResultLine mindId={mind.id} />
    </div>
  );
}

/**
 * The page's line of the change a Note's conversation can undo, which the conversation says with
 * its Undo: only that change's, so another change's line keeps its own controls.
 */
export function saidInConversation(turnId: string): string {
  const turn = CSS.escape(turnId);
  return `.mind-tab-page[data-ask-undo="${turn}"] .mind-editor [data-testid="applied-line"][data-turn="${turn}"]`;
}

/**
 * The room the Note's scrollbar keeps at its right, where scrollbars take room: the input at the
 * Note's foot keeps it too, so it stands on the text's edges.
 */
function useScrollbarRoom(scroller: HTMLElement | null): number {
  const [room, setRoom] = useState(0);
  useLayoutEffect(() => {
    if (!scroller) return;
    const measure = () => setRoom(scroller.offsetWidth - scroller.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    return () => observer.disconnect();
  }, [scroller]);
  return room;
}

function useReviewShown(mindId: string) {
  const [row, setRow] = useState<HTMLElement | null>(null);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const beside = useRoomBeside(row);
  const pane = useReviewPanes((state) => state.panes[mindId]);
  const wasBeside = useRef(beside);
  useEffect(() => {
    if (wasBeside.current && !beside) useReviewPanes.getState().update(mindId, { over: false });
    wasBeside.current = beside;
  }, [beside, mindId]);
  const shown: ReviewShown = !pane ? "closed" : beside ? "beside" : pane.over ? "over" : "folded";
  return { setRow, setSlot, slot, shown };
}

// A Word file dropped on a Mind, alone, opens the import screen (#104), which also offers to add it
// as a Document. Only its type is known before the drop, and a file with no path on this computer
// is added as the window would.
function useWordFileDrop() {
  return useDropTarget(`mind-word:${useId()}`, {
    accepts(dragged) {
      if (dragged.kind !== "files") return null;
      const count = dragged.names?.length ?? dragged.types.length;
      const [name] = dragged.names ?? [];
      const word = name !== undefined ? isWordFile(name) : isWordType(dragged.types[0] ?? "");
      return count === 1 && word ? { kind: "import", said: (t) => t("drop.importWord") } : null;
    },
    drop(dropped) {
      const [file] = dropped.kind === "files" ? dropped.files : [];
      if (!file) return;
      const path = files.pathForFile(file);
      if (path) void useWordImport.getState().open(path, true);
      else void useAppStore.getState().addDropped([file], []);
    },
  });
}

/** A window with no tab open: a way to start a Mind. */
export function NoTabOpen() {
  const t = useT();
  const createMind = useAppStore((state) => state.createMind);
  const [creating, setCreating] = useState(false);
  // A double-click's second press comes while the first Note is still being made: it makes
  // none (#2771).
  const newNote = async () => {
    if (creating) return;
    setCreating(true);
    try {
      await createMind({ titled: true, discardIfLeftEmpty: true });
    } finally {
      setCreating(false);
    }
  };
  return (
    <div
      data-testid="mind-none-open"
      className="flex h-full flex-col items-center justify-center gap-2 px-10 pb-11 text-center"
    >
      <h1 className="font-sans text-heading font-semibold text-ink">{t("mind.noneOpen.title")}</h1>
      <p className="max-w-sm text-ui text-ink-secondary">{t("mind.noneOpen.body")}</p>
      <button
        type="button"
        onClick={() => void newNote()}
        className={`mt-3 ${buttonStyle("primary")}`}
      >
        <PlusLineIcon />
        {t("sidebar.newMind")}
      </button>
    </div>
  );
}
