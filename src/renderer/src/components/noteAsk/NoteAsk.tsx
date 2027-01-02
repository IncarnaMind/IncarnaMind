import type { Editor } from "@tiptap/react";
import {
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import type * as Y from "yjs";
import type { NoteTurn } from "../../../../core/api";
import type { MessageKey } from "../../../../shared/i18n";
import { mindName } from "../../../../shared/naming";
import { hasUnreadDocuments } from "../../../../shared/readingCoverage";
import { askNoteByLink, useReadAgentsToAsk } from "../../askYourAi";
import { clearFieldUndoPending, hasFieldUndoPending } from "../../commands/edit";
import { readMindHandle } from "../../commands/handles";
import { pressesKeys, pressesShortcut } from "../../commands/keymap";
import { core } from "../../core";
import { redoInNote, undoInNote } from "../../editor/noteUndoKeys";
import { logCaught } from "../../errorLog";
import { useT } from "../../i18n";
import { meetingNoteViewFor } from "../../meetingViews";
import * as sendErrorState from "../../noteAskMissing";
import { isNoteAskOverLimit } from "../../noteAskSelection";
import {
  askInNote,
  caretOf,
  clearNoteAsk,
  consumeRestoredDraft,
  discardInNote,
  firstWordsOf,
  focusNoteAsk,
  isGoing,
  listen,
  nearestTo,
  openColumnAt,
  queuedPreviewOf,
  refreshNoteConversations,
  seedConversationFor,
  seedRunning,
  selectedForRequest,
  sendOldestNow,
  setColumnOpen,
  setNoteDraft,
  stopInNote,
  useActiveConversation,
  useColumnOpen,
  useEditedRequests,
  useNoteAgentName,
  useNoteAskShown,
  useNoteAsks,
  useNoteColumns,
  useNoteConversations,
  useOtherNoteNotices,
  withGivenBack,
} from "../../ownAiInNote";
import { useAppStore } from "../../store";
import { useNoteScopeControl } from "../AskScopeChips";
import { ChevronRightLineIcon } from "../icons";
import { useTabPlace } from "../tabs/tabItems";
import { WindowColumnContext } from "../tabs/windowColumn";
import { ConversationMenu } from "./ConversationMenu";
import { useLineBackOnRedo, useLineGoneOnUndo } from "./lineBackOnRedo";
import { useLiveTurnWaiting } from "./liveWaiting";
import { type InputCarry, NoteAskInput } from "./NoteAskInput";
import { NoteAskPill, NoteAskSendProblem, unaskingModeOf } from "./NoteAskPill";
import { NoteAskStarters } from "./NoteAskStarters";
import { NoteColumn, NoteConversationBody } from "./NoteColumn";
import { drawnNoteAskBox, noteScrollerOf, observeFootHeight } from "./noteAskBox";
import {
  cachedTurnsForFoot,
  findThisNoteRunningAsk,
  matchingUnsentDraft,
  resolveNoteAskFootState,
  resolveNoteAskLine,
  selectFootConversationIfNeeded,
  useRestorePreflightDraft,
} from "./noteAskStop";
import { NoteAskOtherNotes, NoteAskQueuedStub } from "./OtherNoteRunningLine";
import { focusInPlace, QuestionCard } from "./OwnAsk";
import { useHeldUpwardHeight } from "./useHeldUpwardHeight";
import { useNoteSelectionQuote } from "./useNoteSelectionQuote";
import { useTypedLayout } from "./useTypedLayout";

/**
 * The window's column, where it is drawn while it fits beside the tab groups, and whether it follows
 * this tab's Note (#3759).
 */
function useWindowColumn(): { slot: HTMLElement | null; followed: boolean } {
  const column = useContext(WindowColumnContext);
  const tabId = useTabPlace()?.tabId;
  return { slot: column.slot, followed: tabId !== undefined && column.tabId === tabId };
}

/**
 * Whether the conversation shows open for this tab: follows window-level open state across Notes,
 * and shows only on the focused Note tab (`followed`) so two split Notes never open two panels or
 * two columns at once.
 */
function useConversationOpen(): boolean {
  const remembered = useColumnOpen();
  const { followed } = useWindowColumn();
  return remembered && followed;
}

/**
 * The Note's one input (ADR-0034, #3627, #3731), for a User whose own AI IncarnaMind runs in the
 * background: one box at the Note's foot, or at the foot of the window's left conversation column.
 * The active conversation follows the User across Notes, and a chip in the input always names the
 * Note the request targets (locked to the originating Note while a request runs).
 */
export function NoteAsk({ mindId, editor, doc }: { mindId: string; editor: Editor; doc?: Y.Doc }) {
  useReadAgentsToAsk(mindId);
  const shown = useNoteAskShown(mindId);
  if (!shown) return null;
  return <NoteAskBox mindId={mindId} editor={editor} doc={doc} />;
}

function NoteAskBox({ mindId, editor, doc }: { mindId: string; editor: Editor; doc?: Y.Doc }) {
  const t = useT();
  const minds = useAppStore((state) => state.minds);
  const currentMind = minds.find((each) => each.id === mindId);
  const noteTitle = (currentMind && mindName(currentMind)) || t("mind.untitled");
  const noteScope = useNoteScopeControl(doc, currentMind?.folderId, mindId);

  const { pairing, conversationId, sendId, seeded, ask } = useActiveConversation(mindId);
  const pairingId = pairing?.id ?? "";
  const runsOn = useNoteAgentName(mindId);
  const words = useNoteColumns((state) => state.draftByMind[mindId] ?? "");
  const sendError = sendErrorState.useNoteAskSendError(mindId);
  const carry = useRef<InputCarry | null>(null);
  const open = useConversationOpen();
  const columnOpenWindow = useColumnOpen();
  const tabId = useTabPlace()?.tabId;
  const place = useNoteColumns((state) => state.place);
  const { slot, followed } = useWindowColumn();
  // With no column to open in, or none that fits beside the groups, it opens upward.
  const upward = place === "upward" || slot === null;

  useEffect(listen, []);
  useLineBackOnRedo(mindId, { conversationId, ask, words });
  // First open after upgrade or launch: seed from this Note's newest conversation (#3731).
  useEffect(() => {
    if (!pairingId) return;
    if (!seeded) {
      seedConversationFor(mindId, pairingId).catch(logCaught);
    } else {
      void refreshNoteConversations().catch(useAppStore.getState().reportError);
    }
  }, [mindId, pairingId, seeded]);

  // A window opened while a request runs hears of it, and of what its AI asks, from the record.
  useEffect(() => {
    if (!conversationId) return;
    seedRunning(conversationId).catch(logCaught);
  }, [conversationId]);

  // While the conversation column is open (including its narrow upward fallback), Stop and the
  // working chip belong to the conversation shown; in a Note's folded foot, they belong to this
  // Note's own run while another Note's run is named apart (#4230, #4243, #4260).
  const followsColumn = (place === "column" && columnOpenWindow) || (upward && open);
  const thisNoteRunningAsk = useNoteAsks((state) =>
    findThisNoteRunningAsk(state, mindId, pairingId, ask),
  );
  const { canStop, stopKey, stopping, footAsk, footConversationId, otherRunningAsk } =
    resolveNoteAskFootState({
      inColumn: followsColumn,
      mindId,
      conversationId,
      shownAsk: ask,
      thisNoteRunningAsk,
    });
  const typed = useTypedLayout(mindId, footConversationId, seeded, pairingId, noteScope.scope);
  const working = footAsk?.state === "working";
  const going = isGoing(footAsk);
  const inputConversationId = going ? footConversationId : sendId;
  // Read again as a conversation changes in ways no request's state shows.
  const changed = useNoteColumns((state) => state.changed);
  const turnsCache = useNoteColumns((state) => state.turnsCache);
  const { turns, allTurns } = useOpenConversation(
    conversationId,
    open,
    `${ask?.turnId ?? ""}:${ask?.state ?? ""}:${ask?.checkDoc?.byteLength ?? 0}:${ask?.queued.join(",") ?? ""}:${ask?.held.join(",") ?? ""}:${changed}`,
  );
  const [persistedUnread, setPersistedUnread] = useState<{
    turnId: string;
    read: number;
    total: number;
  } | null>(null);
  useEffect(() => {
    void changed;
    if (open || ask !== undefined) {
      setPersistedUnread(null);
      return;
    }
    let alive = true;
    void core
      .noteTurnsForMind(mindId)
      .then((list) => {
        if (!alive) return;
        const latestWrite = [...list]
          .reverse()
          .find(
            (turn) =>
              turn.outcome === "landed" &&
              (turn.changedCount > 0 ||
                (turn.steps ?? []).some(
                  (step) =>
                    step.kind === "call" &&
                    step.done !== false &&
                    (step.tool === "propose_changes" || step.tool === "create_mind"),
                )),
          );
        if (
          latestWrite &&
          hasUnreadDocuments(latestWrite.reading) &&
          latestWrite.reading &&
          latestWrite.reading.total !== null
        ) {
          setPersistedUnread({
            turnId: latestWrite.id,
            read: latestWrite.reading.read,
            total: latestWrite.reading.total,
          });
        } else {
          setPersistedUnread(null);
        }
      })
      .catch((error: unknown) => {
        logCaught(error);
        if (alive) setPersistedUnread(null);
      });
    return () => {
      alive = false;
    };
  }, [mindId, open, ask, changed]);
  // Upward, it opens once its turns are read, whole in one step: an empty box growing a moment
  // later would cover what the User had scrolled into view, and a change's bar docked above it.
  const shownOpen = open && (!upward || turns !== null);
  const cachedTurns = cachedTurnsForFoot(footConversationId, conversationId, allTurns, turnsCache);
  const queuedItems = !shownOpen && going ? queuedPreviewOf(footAsk, cachedTurns) : [];
  const firstQueuedWords = firstWordsOf(queuedItems[0]?.words ?? "");
  const otherNotices = useOtherNoteNotices(mindId);
  const otherNoteNews =
    !shownOpen &&
    footAsk !== undefined &&
    footAsk.mindId !== "" &&
    footAsk.mindId !== mindId &&
    footAsk.state !== "working";
  const panelRef = useRef<HTMLDivElement>(null);
  const { heldHeight, setMenuOpen } = useHeldUpwardHeight(
    upward && shownOpen && turns !== null,
    panelRef,
  );
  const [question] = footAsk?.state === "working" ? footAsk.questions : [];
  // Folded, a question shows its card in the box, which grows over the Note as the conversation
  // does upward, and goes back once it is answered (#3653).
  const asking = question !== undefined && !open;
  // An AI set to ask nothing says so once in the box too, where the User sees it (#3653).
  const unasking = unaskingModeOf(
    working && !open,
    footAsk?.mode,
    footAsk?.client ?? pairing?.client,
  );
  const floating = (upward && shownOpen) || asking || unasking !== undefined;
  const historyCount = useNoteConversations((state) =>
    pairingId
      ? state.list.filter((each) => each.pairingId === pairingId).length
      : state.list.length,
  );
  // With no conversation yet there is nothing to open: no handle, and the box is its input row.
  const kept = historyCount > 0 || conversationId !== null;

  const workingMind = footAsk?.mindId
    ? minds.find((each) => each.id === footAsk.mindId)
    : undefined;
  const workingNoteTitle =
    (workingMind && mindName(workingMind)) ||
    turns?.find((each) => each.mindId === footAsk?.mindId)?.mindTitle ||
    t("mind.untitled");

  const { activeQuote, whole, setWhole } = useNoteSelectionQuote(editor, going);

  // A sent request's Edit: its words come back to change, about the whole Note, for the words it
  // was about may be gone; the keyboard is at their end. Words the User is typing stay: the
  // request's Copy still gives its words.
  const edited = useEditedRequests((state) => state.byMind[mindId]);
  useEffect(() => {
    if (edited === undefined) return;
    useEditedRequests.setState((state) => {
      const { [mindId]: _taken, ...rest } = state.byMind;
      return { byMind: rest };
    });
    const current = useNoteColumns.getState().draftByMind[mindId] ?? "";
    const next = withGivenBack(consumeRestoredDraft(mindId, current) ? "" : current, edited);
    if (next === current) return;
    setNoteDraft(mindId, next);
    setWhole(true);
    requestAnimationFrame(() => {
      focusNoteAsk(mindId);
      const field = document.activeElement;
      if (field instanceof HTMLTextAreaElement)
        field.setSelectionRange(field.value.length, field.value.length);
    });
  }, [edited, mindId, setWhole]);

  /** False when it sent nothing and gave nothing back to the input. */
  const send = async (now = false, given?: string): Promise<boolean> => {
    const typed = (given ?? words).trim();
    const selected = whole || going ? null : selectedForRequest(editor.state);
    if (typed === "" || isNoteAskOverLimit(typed, selected?.quote)) return false;
    const wasOpen = useNoteColumns.getState().open;
    // Sent into a run going, it is about the whole Note: its AI takes no new selection mid-run, so
    // the input shows no quote meanwhile (#3765). While the working chip names another Note, keep
    // sending to that originating Note even if the run finishes moments before the core hears this.
    const targetMindId = going && footAsk?.mindId ? footAsk.mindId : mindId;
    const replaced = matchingUnsentDraft(
      mindId,
      typed,
      inputConversationId,
      going || selected !== null,
    );
    setNoteDraft(mindId, "");
    sendErrorState.clearNoteAskSendError(mindId);
    // The quote goes with the words, as they leave the input.
    setWhole(true);
    // A request that didn't go keeps what the User typed in this Note's input, unless they have
    // typed another there meanwhile: a failed one's line still sends it again.
    const giveBack = () => {
      if ((useNoteColumns.getState().draftByMind[mindId] ?? "").trim() !== "") return;
      setNoteDraft(mindId, typed);
      setWhole(whole);
    };
    try {
      const went = await askInNote(
        targetMindId,
        {
          words: typed,
          quote: selected?.quote ?? "",
          selection: selected?.selection ?? null,
          caret: selected || going ? "" : caretOf(editor.state),
        },
        {
          ...(tabId !== undefined && { tabId }),
          ...((seeded || inputConversationId !== null) && { conversationId: inputConversationId }),
          ...(pairingId !== "" && { pairingId }),
          ...(going && { intoRunning: true }),
          ...(now && { now: true }),
          ...(replaced && { replacingTurnId: replaced.turnId }),
        },
      );
      if (went === "problem" || went === "busy") giveBack();
      const linkSent = went === "link" && (await askNoteByLink(targetMindId, typed)) === "asked";
      if (went === "link" && !linkSent) giveBack();
      if (replaced && (went === "started" || went === "sent" || linkSent)) {
        await discardInNote(replaced.conversationId, replaced.turnId);
      }
      // It shows in the conversation as sent, waiting for the AI to take it; if the User
      // sent from an open conversation and folded it before the core answered, keep it folded.
      if (went === "sent" && !wasOpen) setColumnOpen(true);
    } catch (error) {
      giveBack();
      sendErrorState.recordNoteAskSendError(mindId, error);
    }
    return true;
  };

  // A suggestion pressed while a request goes would go into it, perhaps another Note's; open
  // upward, the box covers where they stand.
  const offered = going || floating ? undefined : send;
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (
      event.currentTarget.value === "" &&
      !event.nativeEvent.isComposing &&
      !event.currentTarget.hasAttribute("data-composing")
    ) {
      if (pressesShortcut("edit.undo", event.nativeEvent)) {
        event.preventDefault();
        clearFieldUndoPending(event.currentTarget);
        void undoInNote(editor);
        return;
      }
      if (
        pressesShortcut("edit.redo", event.nativeEvent) &&
        !hasFieldUndoPending(event.currentTarget)
      ) {
        event.preventDefault();
        void redoInNote(editor);
        return;
      }
    }
    // The card never takes the focus: Shift+Tab from the input always reaches Deny (#3653, #3942)
    // so the User can decline without scrolling; another Shift+Tab reaches what the card would do.
    if (event.key === "Tab" && event.shiftKey && question) {
      const card = nearestTo<HTMLElement>(
        event.currentTarget,
        `[data-testid="own-ask-card"][data-mind-id="${CSS.escape(mindId)}"]`,
      );
      const first = [
        '[data-testid="own-ask-deny"]',
        '.own-ask-shown[tabindex="0"], [data-testid="own-ask-facts"][tabindex="0"]',
      ]
        .map((selector) => card?.querySelector<HTMLElement>(selector))
        .find((each) => each?.tabIndex === 0);
      if (first) {
        event.preventDefault();
        focusInPlace(first);
        return;
      }
    }
    if (event.key === "Escape") {
      if (event.nativeEvent.isComposing) return;
      if (sendError !== null) sendErrorState.clearNoteAskSendError(mindId);
      else if (canStop && stopKey !== null) void stopInNote(stopKey, footAsk);
      else if (open) setColumnOpen(false);
      else if (meetingNoteViewFor(tabId, mindId) !== "transcript")
        readMindHandle.current?.returnToNote();
      else return;
      event.preventDefault();
      return;
    }
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    // ⌘↵ sends now (#3765): the words typed, into the request running; with none typed, the
    // oldest message held for it.
    const now = pressesKeys("CmdOrCtrl+Enter", event.nativeEvent);
    if (now && words.trim() === "") {
      if (footConversationId) {
        void sendOldestNow(footConversationId).catch(useAppStore.getState().reportError);
      }
      return;
    }
    if (!now && !open && words.trim() === "" && queuedItems.length > 0) {
      setColumnOpen(true);
      return;
    }
    void send(now);
  };

  // Upward, the box keeps the folded box's height in the Note's foot and grows over the Note, so
  // nothing in the Note moves; a press on the Note outside it folds it.
  const foot = useRef<HTMLDivElement>(null);
  const folded = useRef<number | null>(null);
  const footMounted = upward || !columnOpenWindow || slot === null;
  useLayoutEffect(() => {
    if (floating || !footMounted || !foot.current) return;
    return observeFootHeight(foot.current, (height) => {
      folded.current = height;
    });
  }, [floating, footMounted]);
  const toggle = () => setColumnOpen(!open);

  // Grown over the Note's foot, it gives the Note's end as much more room, so the Note's last line
  // still scrolls up above it.
  useLayoutEffect(() => {
    const box = foot.current ? drawnNoteAskBox(foot.current) : null;
    const scroller = foot.current ? noteScrollerOf(foot.current) : null;
    if (!floating || !box || !scroller) return;
    const measure = () => {
      const over = scroller.getBoundingClientRect().bottom - box.getBoundingClientRect().top;
      scroller.style.setProperty("--note-ask-over", `${Math.max(0, Math.round(over))}px`);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    observer.observe(scroller);
    return () => {
      observer.disconnect();
      scroller.style.removeProperty("--note-ask-over");
    };
  }, [floating]);

  useEffect(() => {
    if (!upward || !open) return;
    const fold = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node) || foot.current?.contains(target)) return;
      // A menu's popover; Show conversation at the Note's top right, which folds it itself: folding
      // here first would have its press open it again; what stands above or beside the box, a
      // change's bar, a meeting's control and the cards over it: folding would move it from under
      // the press; and the Undo line or pill, so undoing a change made here keeps the conversation
      // open to show the result (#3815).
      if (
        target instanceof Element &&
        target.closest(
          '[popover], dialog, [data-testid="page-menu"], [data-testid="note-history-popover"], [data-conversation-toggle], [data-beside-conversation], [data-testid="undo-line"], [data-testid="undo-line-here"], [data-testid="undo-pill"], .change-bar, .change-card',
        )
      )
        return;
      setColumnOpen(false);
    };
    document.addEventListener("pointerdown", fold, true);
    return () => document.removeEventListener("pointerdown", fold, true);
  }, [upward, open]);

  // With no request running, as after a restart, the agent the Note's input runs on.
  const agent = footAsk?.agent || runsOn || "Claude Code";
  const { storedPreflightTurn, effectiveAsk, isPreflightFailure, lineAsk } = resolveNoteAskLine({
    cachedTurns,
    footAsk,
    going,
    shownOpen,
    mindId,
    conversationId,
    agent,
    pairingId,
  });
  useRestorePreflightDraft(mindId, storedPreflightTurn, conversationId);
  const lineTurn = cachedTurns?.find((each) => each.id === lineAsk?.turnId);
  const liveWaiting = useLiveTurnWaiting(lineAsk, mindId, editor, lineTurn);
  const lineGone = useLineGoneOnUndo(mindId, lineAsk, footAsk);
  const line =
    lineAsk && !lineGone && !liveWaiting.allDecided ? (
      <NoteAskPill
        ask={lineAsk}
        mindId={mindId}
        editor={editor}
        turn={lineTurn}
        liveWaiting={liveWaiting}
        onOpen={() => {
          // The pressed line goes as the conversation opens: the keyboard goes to the input.
          focusNoteAsk(mindId);
          if (upward) toggle();
          else openColumnAt(lineAsk.turnId);
        }}
      />
    ) : null;
  const sendProblem = sendError !== null ? <NoteAskSendProblem mindId={mindId} /> : null;
  const hideOpenLine =
    shownOpen &&
    !isPreflightFailure &&
    !(effectiveAsk?.state === "failed" && effectiveAsk.turnId === null);
  const shownLine = sendProblem ?? (hideOpenLine ? null : line);
  const input = (
    <NoteAskInput
      mindId={mindId}
      conversationId={inputConversationId}
      noteTitle={noteTitle}
      workingMindId={going ? (footAsk?.mindId ?? null) : null}
      workingNoteTitle={workingNoteTitle}
      onOpenWorkingNote={() => {
        if (footAsk?.mindId) useAppStore.getState().openMind(footAsk.mindId);
      }}
      words={words}
      onWords={(next) => {
        typed(next);
        sendErrorState.clearNoteAskSendError(mindId);
        clearNoteAsk(footConversationId, mindId, pairingId);
      }}
      quote={activeQuote}
      onWholeNote={() => setWhole(true)}
      {...((upward || !columnOpenWindow || slot === null) && question ? {} : noteScope)}
      working={going}
      canStop={canStop}
      stopping={stopping}
      onSend={() => void send()}
      onStop={() => {
        if (stopKey !== null) void stopInNote(stopKey, footAsk);
      }}
      onKeyDown={onKeyDown}
      carry={carry}
      otherNote={
        <NoteAskOtherNotes
          otherRunningAsk={otherRunningAsk}
          otherNotices={otherNotices}
          shownOpen={shownOpen}
          mindId={mindId}
          editor={editor}
        />
      }
      // Folded, the box says how to see the conversation again in words, wherever it opens; open,
      // only a line the conversation can't show stays above the input.
      line={
        shownOpen ? (
          shownLine
        ) : kept || effectiveAsk ? (
          <ConversationHandle
            line={sendProblem ?? (otherNoteNews ? null : line)}
            unread={sendProblem || otherNoteNews ? null : persistedUnread}
            onOpen={() => {
              focusNoteAsk(mindId, foot.current);
              if (!otherNoteNews && !line && persistedUnread && !upward) {
                openColumnAt(persistedUnread.turnId);
              } else {
                toggle();
              }
            }}
          />
        ) : (
          sendProblem
        )
      }
      queued={
        queuedItems.length > 0 ? (
          <NoteAskQueuedStub
            count={queuedItems.length}
            preview={firstQueuedWords}
            onClick={() => {
              selectFootConversationIfNeeded(
                footAsk,
                footConversationId,
                pairingId,
                conversationId,
              );
              focusNoteAsk(mindId);
              if (upward) toggle();
              else setColumnOpen(true);
            }}
          />
        ) : null
      }
      panel={
        asking ? (
          <div data-testid="note-ask-panel" className="note-ask-panel own-ask-panel">
            <div className="note-ask-panel-body">
              <QuestionCard
                key={question.id}
                question={question}
                agent={agent}
                mindId={mindId}
                conversationId={footConversationId}
              />
            </div>
          </div>
        ) : unasking ? (
          <div data-testid="note-ask-panel" className="note-ask-panel own-ask-panel">
            <p data-testid="note-ask-mode" className="note-ask-panel-body own-mode">
              {t(`ownAsk.mode.${unasking}` as MessageKey, { agent })}
            </p>
          </div>
        ) : upward && shownOpen && turns ? (
          <div
            ref={panelRef}
            data-testid="note-ask-panel"
            data-held={heldHeight !== null ? "" : undefined}
            style={
              heldHeight !== null
                ? ({ "--held-body-height": `${heldHeight}px` } as CSSProperties)
                : undefined
            }
            className="note-ask-panel"
          >
            <PanelHead
              mindId={mindId}
              pairingId={pairingId}
              conversationId={conversationId}
              column={slot !== null}
              onFold={toggle}
              onMenuOpenChange={setMenuOpen}
            />
            <NoteConversationBody
              mindId={mindId}
              pairingId={pairingId}
              conversationId={conversationId}
              editor={editor}
              agent={agent}
              turns={turns}
              className="note-ask-panel-body"
            />
          </div>
        ) : null
      }
    />
  );
  if (!upward && columnOpenWindow && slot !== null) {
    if (!followed) return null;
    return createPortal(
      <NoteColumn
        mindId={mindId}
        pairingId={pairingId}
        conversationId={conversationId}
        editor={editor}
        agent={agent}
        turns={turns}
        input={input}
      />,
      slot,
    );
  }
  return (
    <div
      ref={foot}
      data-testid="note-ask"
      data-mind-id={mindId}
      data-upward-open={floating ? "" : undefined}
      style={floating && folded.current !== null ? { height: folded.current } : undefined}
      className="note-ask"
    >
      {input}
      <NoteAskStarters mindId={mindId} editor={editor} scope={noteScope.scope} onAsk={offered} />
    </div>
  );
}

/**
 * The folded box's top row: the AI's line, or "Show conversation" when there is none, and at its
 * end the chevron that opens the conversation.
 */
function ConversationHandle({
  line,
  unread,
  onOpen,
}: {
  line: ReactNode;
  unread?: { read: number; total: number } | null;
  onOpen(): void;
}) {
  const t = useT();
  const label = t("noteAsk.showConversation");
  const toggleClass = line
    ? "note-ask-chevron"
    : `note-ask-pill ${unread ? "note-ask-pill-has-unread" : "note-ask-pill-text"}`;
  return (
    <div data-testid="note-ask-handle" className="note-ask-handle">
      {line}
      <button
        type="button"
        data-testid="note-ask-handle-toggle"
        aria-expanded="false"
        aria-label={unread && !line ? undefined : label}
        title={line ? label : undefined}
        onMouseDown={(event) => event.preventDefault()}
        onClick={onOpen}
        className={toggleClass}
      >
        {!line && <span className={unread ? "note-ask-pill-text" : undefined}>{label}</span>}
        {!line && unread && (
          <span data-testid="note-ask-unread-foot" className="note-ask-unread">
            {t("noteAsk.unreadFoot", unread)}
          </span>
        )}
        <ChevronRightLineIcon
          aria-hidden="true"
          className={line ? "-rotate-90" : "note-ask-chevron ms-auto -rotate-90"}
        />
      </button>
    </div>
  );
}

/**
 * The conversation's top row while it is open upward, as the column has one: its name, its menu,
 * and the History clock button at its right end (#3765, #3731).
 */
function PanelHead({
  mindId,
  pairingId,
  conversationId,
  column,
  onFold,
  onMenuOpenChange,
}: {
  mindId: string;
  pairingId: string;
  conversationId: string | null;
  column: boolean;
  onFold(): void;
  onMenuOpenChange(open: boolean): void;
}) {
  return (
    <div data-testid="note-ask-panel-head" className="note-ask-panel-head">
      <ConversationMenu
        mindId={mindId}
        pairingId={pairingId}
        conversationId={conversationId}
        place="upward"
        canMove={column}
        onHide={onFold}
        onPopoverOpenChange={onMenuOpenChange}
      />
    </div>
  );
}

/**
 * The active conversation's turns while open, seeded from `turnsCache` so switching Notes never
 * flashes empty or collapses the upward panel; returns `[]` immediately for a blank new
 * conversation.
 */
function useOpenConversation(
  conversationId: string | null,
  open: boolean,
  changed: string,
): { turns: readonly NoteTurn[] | null; allTurns: readonly NoteTurn[] | null } {
  const [read, setRead] = useState<{
    conversationId: string;
    turns: readonly NoteTurn[];
  } | null>(() => {
    const cached = useNoteColumns.getState().turnsCache;
    return conversationId && cached?.conversationId === conversationId ? cached : null;
  });
  const opened = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: read again as each request starts and ends.
  useEffect(() => {
    if (conversationId === null) {
      setRead(null);
      return;
    }
    let current = true;
    core
      .noteConversation(conversationId)
      .then((turns) => {
        if (!current) return;
        const next = { conversationId, turns };
        setRead(next);
        useNoteColumns.setState({ turnsCache: next });
      })
      .catch(useAppStore.getState().reportError);
    return () => {
      current = false;
    };
  }, [conversationId, open, changed]);
  const cached = useNoteColumns.getState().turnsCache;
  const allTurns =
    conversationId === null
      ? []
      : read?.conversationId === conversationId
        ? read.turns
        : cached?.conversationId === conversationId
          ? cached.turns
          : null;
  if (!open) {
    opened.current = false;
    return { turns: null, allTurns };
  }
  if (allTurns !== null) {
    opened.current = true;
    return { turns: allTurns, allTurns };
  }
  return { turns: opened.current ? (read?.turns ?? []) : null, allTurns };
}
