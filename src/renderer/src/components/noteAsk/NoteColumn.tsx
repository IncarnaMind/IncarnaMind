import { type Editor, useEditorState } from "@tiptap/react";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  MIND_PROPOSAL_REQUESTS_FIELD,
  type NoteQuestion,
  type NoteStep,
  type NoteTurn,
} from "../../../../core/api";
import { formatDateTime } from "../../../../shared/dates";
import type { MessageKey } from "../../../../shared/i18n";
import { shortModel } from "../../../../shared/modelName";
import { mindName } from "../../../../shared/naming";
import { countUniqueReads } from "../../../../shared/noteRead";
import { decisionsOn } from "../../../../shared/proposals";
import { useAiOutputsSubscription } from "../../aiOutputsStore";
import { writeClipboardText } from "../../clipboard";
import { pendingIn } from "../../editor/proposalReview";
import { useLanguage, useT } from "../../i18n";
import {
  askAgainInNote,
  askFromStoredTurn,
  discardUnsentInNote,
  editRequest,
  isGoing,
  type NoteAsk,
  type NoteTrail,
  sendUnsent,
  setColumnOpen,
  useNoteAsks,
  useNoteColumns,
  useNoteTrails,
  withoutCitations,
} from "../../ownAiInNote";
import { putReplyInNote } from "../../putReplyInNote";
import { useAppStore } from "../../store";
import {
  AskArrowIcon,
  ChevronRightLineIcon,
  CopyLineIcon,
  MindLineIcon,
  PencilLineIcon,
  RetryLineIcon,
  TrashLineIcon,
} from "../icons";
import { SidebarToggle } from "../SidebarToggle";
import { ConversationMenu } from "./ConversationMenu";
import { CopyRequest } from "./CopyRequest";
import { failedStepsOf, groupNoteSteps, liveReadRun } from "./groupNoteSteps";
import { HeldMessage } from "./HeldMessage";
import { madeStepsOf } from "./madeSteps";
import { EndAction, FailureLine, failureProblemText, keptLine } from "./NoteAskPill";
import { ASKS_NOTHING, OwnStepText, QuestionCard, useAnnounce, WaitingLine } from "./OwnAsk";
import { AGENT_DOING, AGENT_STARTED, backgroundWords, doingOf } from "./ownAskWords";
import { ReadingLine } from "./ReadingLine";
import { Reply } from "./Reply";
import { ReplyCheckButton } from "./ReplyCheckButton";
import { FailedStepsList, GroupedStepsList, ReadLabel, StepLine } from "./StepRows";
import { TurnArtifactCards, useTurnArtifactCards } from "./TurnArtifactCards";

type Translate = ReturnType<typeof useT>;

/** "claude-sonnet-5-5" as people say it: "Sonnet 5.5". */
export { shortModel };

/** Seconds since the request, less `waitedMs`. */
const secondsOf = (trail: NoteTrail, waitedMs = 0) =>
  Math.max(
    1,
    Math.floor(
      (Date.parse(trail.endedAt ?? new Date().toISOString()) -
        Date.parse(trail.startedAt) -
        waitedMs) /
        1000,
    ),
  );

/** How long it worked, the time its questions waited on the User left out. */
const workedOf = (trail: NoteTrail) =>
  trail.workedMs !== undefined
    ? Math.max(1, Math.floor(trail.workedMs / 1000))
    : secondsOf(trail, trail.waitedMs);

/** The steps folded to one line after the reply (#3940): how long the request worked. */
const foldedOf = (seconds: number, t: Translate): string => t("noteColumn.worked", { seconds });

/** Whether a step is one the AI took with a tool of its own and didn't ask about. */
export const unasked = (step: NoteStep) => step.kind === "own" && step.by === undefined;

/** What a stopped run had done: what it read, as one line. */
function stoppedOf(steps: readonly NoteStep[], t: Translate): string {
  const what = readOf(steps, t);
  return what ? t("noteColumn.stopped", { what }) : t("noteColumn.stopped.nothing");
}

/** What a run read, in words: the Note and the Documents; null when it read none. */
function readOf(steps: readonly NoteStep[], t: Translate): string | null {
  const mind = steps.find(
    (step) =>
      step.kind === "call" &&
      step.tool === "read_mind" &&
      !step.going &&
      !step.stopped &&
      step.done !== false,
  );
  const reads = steps.filter(
    (step): step is Extract<NoteStep, { kind: "call" }> =>
      step.kind === "call" &&
      step.tool === "read_passages" &&
      !step.going &&
      !step.stopped &&
      step.done !== false,
  );
  const count = countUniqueReads(reads);
  const only =
    count === 1
      ? (reads
          .map((step) => (step.readBatch ? (step.readBatch.names[0] ?? "") : step.summary.trim()))
          .find((name) => name !== "") ?? null)
      : null;
  const named = mind?.kind === "call" && mind.summary.trim() !== "" ? mind.summary : null;
  if (named && count > 1) return t("noteColumn.what.mindAnd", { mind: named, count });
  if (named && only) return t("noteColumn.what.mindAndOne", { mind: named, document: only });
  if (named && count === 1) return t("noteColumn.what.mindAndOneDoc", { mind: named });
  if (named) return t("noteColumn.what.mind", { mind: named });
  if (count > 1) return t("noteColumn.what.docs", { count });
  if (only) return t("noteColumn.what.doc", { document: only });
  if (count === 1) return t("noteColumn.what.oneDoc");
  return null;
}

/**
 * The Note's conversation, opened as the window's column beside the tab groups (#3677, #3759):
 * each request as a bubble, its steps, what it made or changed, and its reply. While it is open the
 * Note's one input is at its foot, so the User reads and asks in one place.
 */
export function NoteColumn({
  mindId,
  pairingId,
  conversationId,
  editor,
  agent,
  turns,
  input,
}: {
  mindId: string;
  pairingId: string;
  conversationId: string | null;
  editor: Editor;
  agent: string;
  turns: readonly NoteTurn[] | null;
  input: ReactNode;
}) {
  const t = useT();
  return (
    <aside
      data-testid="note-column"
      aria-label={t("noteAsk.conversation")}
      className="note-column"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented) {
          event.preventDefault();
          setColumnOpen(false);
        }
      }}
    >
      <header className="note-column-head">
        <SidebarToggle place="band" />
        <ConversationMenu
          mindId={mindId}
          pairingId={pairingId}
          conversationId={conversationId}
          place="column"
          canMove
          onHide={() => setColumnOpen(false)}
        />
      </header>
      <NoteConversationBody
        mindId={mindId}
        pairingId={pairingId}
        conversationId={conversationId}
        editor={editor}
        agent={agent}
        turns={turns}
        className="note-column-body"
      />
      <div className="note-column-foot">{input}</div>
    </aside>
  );
}

const isHeld = (turn: NoteTurn) => turn.outcome === "held";

/** Marks the turns scrolled past their start, where their top fades out (styles.css). */
const markScrolled = (element: HTMLElement) =>
  element.toggleAttribute("data-scrolled", element.scrollTop > 0);

/**
 * Gives the last of the turns the turns' whole height, so at their end it starts under the top
 * row (#3765): the newest request sent here once they overflow, as a chat moves a request up when
 * it is sent, rather than below the tail of the turn before it.
 */
const roomForNewest = (element: HTMLElement) => {
  element.style.removeProperty("--newest-room");
  const last = element.lastElementChild;
  if (!last?.hasAttribute("data-newest")) return;
  if (element.scrollHeight <= element.clientHeight) return;
  const style = getComputedStyle(element);
  const held = element.closest("[data-held]") !== null;
  // Its height once it has grown as far as it may: opened upward, it grows with its turns unless held.
  const most = Number.parseFloat(style.maxHeight);
  const room =
    (held || Number.isNaN(most) ? element.clientHeight : Math.max(most, element.clientHeight)) -
    Number.parseFloat(style.paddingTop) -
    Number.parseFloat(style.paddingBottom);
  element.style.setProperty("--newest-room", `${room}px`);
};

function endScroll(element: HTMLDivElement, pinnedTurnId: string | null): number {
  const bottom = Math.max(0, element.scrollHeight - element.clientHeight);
  const running = pinnedTurnId
    ? element.querySelector<HTMLElement>(`[data-turn-id="${CSS.escape(pinnedTurnId)}"]`)
    : null;
  if (running) return Math.min(bottom, Math.max(element.scrollTop, running.offsetTop - 8));
  // A question's card taller than the turns' view is reached from its top, past what the AI would
  // do before its answers (#3942).
  const card = element
    .querySelector<HTMLElement>('[data-testid="own-ask-card"]')
    ?.getBoundingClientRect();
  const style = getComputedStyle(element);
  const head = Number.parseFloat(style.paddingTop);
  if (!card || card.height <= element.clientHeight - head - Number.parseFloat(style.paddingBottom))
    return bottom;
  const top =
    card.top - element.getBoundingClientRect().top - element.clientTop + element.scrollTop - head;
  return Math.min(bottom, Math.max(element.scrollTop, Math.floor(top)));
}

/**
 * The conversation's turns, `turns` as read while it is open (null until then), newest in view,
 * scrolling in their own place: the column's body, or the panel that opens upward inside the
 * input's box.
 */
export function NoteConversationBody({
  mindId,
  pairingId,
  conversationId,
  editor,
  agent,
  turns,
  className,
}: {
  mindId: string;
  pairingId: string;
  conversationId: string | null;
  editor: Editor;
  agent: string;
  turns: readonly NoteTurn[] | null;
  className: string;
}) {
  const t = useT();
  useAiOutputsSubscription();
  const frontProposalKey = useEditorState({
    editor,
    selector: ({ editor: current }) => {
      const pending = pendingIn(current.state)
        .filter((each) => !each.theirs)
        .map((each) => each.request);
      const doc = ySyncPluginKey.getState(current.state)?.doc;
      if (!doc) return `0\u0001${pending.join("\0")}\u0001`;
      const accepted: [string, number][] = [];
      const map = doc.getMap(MIND_PROPOSAL_REQUESTS_FIELD);
      for (const request of map.keys()) {
        const count = decisionsOn(doc, request).accepted;
        if (count > 0) accepted.push([request, count]);
      }
      accepted.sort(([a], [b]) => a.localeCompare(b));
      return `1\u0001${pending.join("\0")}\u0001${accepted.map(([r, c]) => `${r}:${c}`).join("\0")}`;
    },
  });
  const [frontDocFlag = "0", pendingKey = "", acceptedKey = ""] = frontProposalKey.split("\u0001");
  const frontHasDoc = frontDocFlag === "1";
  const pendingRequests = pendingKey === "" ? [] : pendingKey.split("\0");
  const acceptedByRequest = useMemo(() => {
    const map = new Map<string, number>();
    if (acceptedKey === "") return map;
    for (const pair of acceptedKey.split("\0")) {
      const sep = pair.lastIndexOf(":");
      if (sep <= 0) continue;
      const count = Number(pair.slice(sep + 1));
      if (count > 0) map.set(pair.slice(0, sep), count);
    }
    return map;
  }, [acceptedKey]);
  const waiting = pendingRequests.length;
  const ask = useNoteAsks((state) =>
    conversationId !== null
      ? state.byConversation[conversationId]
      : ((pairingId ? state.pendingByPairing[pairingId] : undefined) ??
        state.pendingByPairing[mindId]),
  );
  const working = ask?.state === "working";
  const going = isGoing(ask);
  const trails = useNoteTrails((state) => state.byTurn);
  const displayedTurns = turns;
  // The last request that ran: a request sent meanwhile may stand after it, waiting or never sent.
  const ranAt =
    displayedTurns
      ?.map((turn) => !isHeld(turn) && turn.outcome !== "waiting" && turn.outcome !== "unsent")
      .lastIndexOf(true) ?? -1;
  const at = useNoteColumns((state) => state.at);
  const body = useRef<HTMLDivElement>(null);
  // Once in the conversation, above the first step the AI took with a tool of its own, a line says
  // it does so (#3653), unless that step asked, whose card said it already; and once, at the first
  // request its own mode asks nothing in.
  const firstStep = displayedTurns
    ?.flatMap((turn) =>
      (trails[turn.id]?.steps ?? []).flatMap((step) =>
        step.kind === "own" ? [{ turn: turn.id, step }] : [],
      ),
    )
    .at(0);
  const firstOwn = firstStep && unasked(firstStep.step) ? firstStep.turn : null;
  const modeTurn =
    displayedTurns?.find((turn) => ASKS_NOTHING.has(trails[turn.id]?.mode ?? turn.mode ?? ""))
      ?.id ?? null;

  const atEnd = useRef(true);
  const pinnedRunningTurn = useRef<string | null>(null);
  pinnedRunningTurn.current =
    going && ask?.turnId && displayedTurns?.some((each, i) => i > ranAt && isHeld(each))
      ? ask.turnId
      : null;
  const shown = useRef({
    conversationId: null as string | null,
    mindId: "",
    turns: 0,
    questions: 0,
    at: null as string | null,
  });
  // Opened from the foot line, it shows that reply; otherwise the newest is in view, as in every chat.
  // A step or a reading again doesn't take the User back to the end from where they scrolled, say
  // to a held message's Send now (#3765); a turn or a question added does.
  // biome-ignore lint/correctness/useExhaustiveDependencies: follows what it shows.
  useLayoutEffect(() => {
    const element = body.current;
    if (!element) return;
    const turn = at
      ? element.querySelector<HTMLElement>(`[data-turn-id="${CSS.escape(at)}"]`)
      : null;
    const now = {
      conversationId,
      mindId,
      turns: displayedTurns?.length ?? 0,
      questions: ask?.questions.length ?? 0,
      at,
    };
    const added =
      now.conversationId !== shown.current.conversationId ||
      now.mindId !== shown.current.mindId ||
      now.turns > shown.current.turns ||
      now.questions > shown.current.questions ||
      now.at !== shown.current.at;
    shown.current = now;
    if (turn || added) atEnd.current = !turn;
    roomForNewest(element);
    if (turn) {
      const target = Math.max(0, turn.offsetTop - 8);
      if (Math.abs(element.scrollTop - target) > 1) element.scrollTop = target;
    } else if (atEnd.current) {
      const target = endScroll(element, pinnedRunningTurn.current);
      if (Math.abs(element.scrollTop - target) > 1) element.scrollTop = target;
    }
    markScrolled(element);
  }, [conversationId, mindId, displayedTurns, trails, waiting, at, ask?.questions]);

  // With the newest in view, it stays in view in the same frame as anything above it grows or
  // shrinks (a turn above settling, say), not a moment later: a card's answers never move under a
  // press on its way to them.
  const sizes = useRef<ResizeObserver | null>(null);
  useEffect(() => {
    const element = body.current;
    if (!element) return;
    let was = element.scrollTop;
    const scrolled = () => {
      // Only the User scrolling up leaves the end: content that grows before this hears of a scroll
      // makes the end look farther, though nothing moved.
      if (element.scrollHeight - element.scrollTop - element.clientHeight <= 2)
        atEnd.current = true;
      else if (element.scrollTop < was - 1) atEnd.current = false;
      was = element.scrollTop;
      markScrolled(element);
    };
    const observer = new ResizeObserver(() => {
      roomForNewest(element);
      const bottom = endScroll(element, pinnedRunningTurn.current);
      if (atEnd.current && Math.abs(element.scrollTop - bottom) > 1) element.scrollTop = bottom;
    });
    observer.observe(element);
    sizes.current = observer;
    element.addEventListener("scroll", scrolled, { passive: true });
    return () => {
      observer.disconnect();
      sizes.current = null;
      element.removeEventListener("scroll", scrolled);
    };
  }, []);
  useLayoutEffect(() => {
    for (const child of body.current?.children ?? []) {
      sizes.current?.observe(child, { box: "border-box" });
    }
  });

  return (
    <div ref={body} data-testid="note-conversation-body" className={className}>
      {displayedTurns?.length === 0 && !going && (
        <p className="note-column-notice">{t("noteAsk.conversationEmpty")}</p>
      )}
      {displayedTurns?.map((turn, index) => (
        <Turn
          key={turn.id}
          mindId={mindId}
          pairingId={pairingId}
          conversationId={conversationId}
          editor={editor}
          inPanel={className === "note-ask-panel-body"}
          turn={turn}
          showNoteLabel={index === 0 || displayedTurns[index - 1]?.mindId !== turn.mindId}
          trail={trails[turn.id]}
          liveAsk={working && ask?.turnId === turn.id ? ask : null}
          agent={turn.agent ?? agent}
          questions={working && ask?.turnId === turn.id ? ask.questions : turn.questions}
          first={turn.id === firstOwn}
          modeLine={turn.id === modeTurn}
          // Only the active turn claims the viewport's room; a message held or queued behind a
          // running request stays below it so the running request remains in view (#3919).
          newest={index === displayedTurns.length - 1 && ask?.turnId === turn.id}
          oldest={turn.outcome === "held" && turn.id === displayedTurns.find(isHeld)?.id}
          // The reply's one action, Accept all or Undo, is under the last reply, as the line's is,
          // and appears only when the edited Note is the one in front (#3731).
          accept={
            index === ranAt && !going && ask && ask.turnId === turn.id && turn.mindId === mindId ? (
              <EndAction ask={ask} mindId={mindId} editor={editor} named />
            ) : null
          }
          changedInTurn={Math.max(
            turn.changedCount,
            trails[turn.id]?.changed ?? 0,
            ask?.turnId === turn.id ? ask.changed : 0,
          )}
          pendingRequests={pendingRequests}
          frontHasDoc={frontHasDoc}
          acceptedByRequest={acceptedByRequest}
          failed={
            index === ranAt && turn.outcome === "failed"
              ? (() => {
                  const stored = askFromStoredTurn(turn, conversationId, agent, pairingId);
                  if (ask?.state === "failed" && ask.turnId === turn.id) {
                    return {
                      ...stored,
                      ...ask,
                      limit: ask.limit ?? stored.limit,
                      versions: ask.versions ?? stored.versions,
                      client: ask.client ?? stored.client,
                    };
                  }
                  return stored;
                })()
              : null
          }
        />
      ))}
    </div>
  );
}

function Turn({
  mindId,
  pairingId,
  conversationId,
  editor,
  inPanel,
  turn,
  showNoteLabel,
  trail,
  liveAsk,
  agent,
  questions,
  first,
  modeLine,
  newest,
  oldest,
  accept,
  changedInTurn,
  pendingRequests,
  frontHasDoc,
  acceptedByRequest,
  failed,
}: {
  mindId: string;
  pairingId: string;
  conversationId: string | null;
  editor: Editor;
  /** Upward floating panel folds after "Put it in the Note" or opening a Note card. */
  inPanel: boolean;
  turn: NoteTurn;
  /** First turn or switched Note since previous turn: show which Note it was asked from (#3731). */
  showNoteLabel: boolean;
  trail?: NoteTrail;
  liveAsk: NoteAsk | null;
  agent: string;
  questions: readonly NoteQuestion[];
  first: boolean;
  modeLine: boolean;
  /** The last turn, and the request sent from this window: it starts under the top row. */
  newest: boolean;
  /** The oldest message held for the Note, which ⌘↵ in the input sends now. */
  oldest: boolean;
  accept: ReactNode;
  changedInTurn: number;
  pendingRequests: readonly string[];
  frontHasDoc: boolean;
  acceptedByRequest: ReadonlyMap<string, number>;
  /** The request, while this turn is its newest and failed: its line has the one thing to do. */
  failed: NoteAsk | null;
}) {
  const t = useT();
  const language = useLanguage();
  const minds = useAppStore((state) => state.minds);
  const [open, setOpen] = useState(false);
  const [liveOpen, setLiveOpen] = useState(true);
  const [putting, setPutting] = useState(false);
  const state =
    turn.outcome === "unsent"
      ? "unsent"
      : (trail?.state ?? (turn.outcome === "working" ? "working" : turn.outcome));
  const finished = state === "landed" || state === "stopped" || state === "failed";
  const kept = keptLine(t, turn.problem, agent);
  const steps = trail && trail.steps.length > 0 ? trail.steps : (turn.steps ?? []);
  const reading = trail?.reading !== undefined ? trail.reading : (turn.reading ?? null);
  const workedSeconds = trail
    ? workedOf(trail)
    : turn.workedMs !== undefined && turn.workedMs !== null
      ? Math.max(1, Math.floor(turn.workedMs / 1000))
      : null;
  const hasPersistedSteps = steps.length > 0;
  // In-between AI messages are not steps in the finished step list (#3918).
  const finishedSteps = steps.filter((step) => step.kind !== "said");
  const groupedFinished = groupNoteSteps(steps);
  const failedSteps = failedStepsOf(finishedSteps);
  const failedCallSteps = failedSteps.filter((step) => step.kind === "call");
  const made = madeStepsOf(finishedSteps);
  const artifactCards = useTurnArtifactCards({
    turn,
    trail,
    state,
    madeSteps: made,
    changedInTurn,
  });
  const liveTurnMind = minds.find((each) => each.id === turn.mindId);
  const replyMindId = liveTurnMind ? liveTurnMind.id : mindId;
  const turnNoteTitle =
    (liveTurnMind && mindName(liveTurnMind)) || turn.mindTitle || t("mind.untitled");
  // A step that didn't run for the stop already says it stopped: the line goes, unless it says
  // what the run had read.
  const stopSaid =
    steps.some((step) => step.kind === "own" && step.by === "stopped") && readOf(steps, t) === null;
  if (state === "held" && conversationId !== null) {
    return (
      <div
        data-testid="note-column-turn"
        data-turn-id={turn.id}
        data-newest={newest || undefined}
        className="note-column-turn"
      >
        <HeldMessage mindId={mindId} conversationId={conversationId} turn={turn} oldest={oldest} />
      </div>
    );
  }
  const cardsNode = (
    <TurnArtifactCards
      turnId={turn.id}
      turnMindId={turn.mindId}
      turnMindDeleted={turn.mindDeleted}
      activeMindId={mindId}
      pendingRequests={pendingRequests}
      frontHasDoc={frontHasDoc}
      acceptedByRequest={acceptedByRequest}
      noteCards={artifactCards.noteCards}
      canvasCards={artifactCards.canvasCards}
      liveFileSteps={artifactCards.liveFileSteps}
      persistedFiles={artifactCards.persistedFiles}
      inPanel={inPanel}
    />
  );
  const liveReply =
    state === "working"
      ? (trail?.reply ??
        (trail?.doing?.kind === "background" ? withoutCitations(trail.doing.reply) : ""))
      : "";
  const liveCitations = state === "working" ? (trail?.citations ?? []) : [];
  const finalReply = turn.reply !== "" ? turn.reply : (trail?.reply ?? "");
  const finalCitations = turn.reply !== "" ? turn.citations : (trail?.citations ?? []);
  const displayReply = state === "working" ? liveReply : finalReply;
  const displayCitations = state === "working" ? liveCitations : finalCitations;
  const isStreamingReply = state === "working" && liveReply.trim() !== "";
  const showReply =
    isStreamingReply ||
    (state === "landed" && displayReply !== "") ||
    (state === "stopped" && displayReply !== "") ||
    (state === "failed" && displayReply !== "" && turn.problem !== "read-only");
  const hasReplyActions = changedInTurn === 0 && !artifactCards.hasSubstantiveArtifact;
  const canCheckReply = finished && finalCitations.length > 0 && hasReplyActions;
  const replyCheckButton = canCheckReply ? (
    <ReplyCheckButton
      turnId={turn.id}
      mindId={replyMindId}
      pairingId={pairingId || undefined}
      reply={finalReply}
      citations={finalCitations}
      checkDoc={turn.checkDoc}
      place="reply"
    />
  ) : null;
  return (
    <div
      data-testid="note-column-turn"
      data-turn-id={turn.id}
      data-newest={newest || undefined}
      className="note-column-turn"
    >
      {trail?.fresh && <p className="note-column-notice">{t("noteAsk.fresh")}</p>}
      {trail?.renewed && (
        <p data-testid="note-column-renewed" className="note-column-notice">
          {t("noteAsk.renewed", { agent })}
        </p>
      )}
      <div className="note-column-sent">
        {showNoteLabel && turnNoteTitle !== "" && (
          <span
            data-testid="note-column-turn-note"
            title={turnNoteTitle}
            className="note-column-turn-note"
          >
            <MindLineIcon aria-hidden="true" />
            <span className="truncate">{turnNoteTitle}</span>
          </span>
        )}
        <div className="note-column-bubble">
          {turn.quote !== "" && <p className="note-column-bubble-quote">“{turn.quote}”</p>}
          <p>{turn.request}</p>
        </div>
        {state === "waiting" ? (
          <Waiting words={turn.request} />
        ) : state === "unsent" ? (
          <NotSent mindId={mindId} conversationId={conversationId} turn={turn} />
        ) : state === "failed" &&
          turn.problem === "plan-limit" &&
          turn.reply === "" &&
          changedInTurn === 0 ? (
          <SentActions mindId={mindId} conversationId={conversationId} turn={turn} notSent />
        ) : (
          <SentActions mindId={mindId} conversationId={conversationId} turn={turn} />
        )}
      </div>
      {modeLine && (
        <p data-testid="own-mode" className="note-column-notice">
          {t(`ownAsk.mode.${trail?.mode ?? turn.mode}` as MessageKey, { agent })}
        </p>
      )}
      {state === "working" && !trail && (
        <div
          data-testid="note-column-working"
          role="status"
          aria-live="polite"
          className="note-column-working"
        >
          <span aria-hidden="true" className="note-ask-dots">
            <span />
            <span />
            <span />
          </span>
          <span>{liveAsk ? doingOf(liveAsk, t) : t("noteAsk.working", { agent })}</span>
        </div>
      )}
      {state === "working" && trail ? (
        <LiveSteps
          trail={trail}
          steps={steps}
          first={first}
          open={liveOpen}
          setOpen={setLiveOpen}
          question={questions[0]}
          agent={agent}
        />
      ) : state === "landed" && (workedSeconds !== null || groupedFinished.length > 0) ? (
        <div className="note-column-steps">
          {groupedFinished.length > 0 ? (
            <>
              <button
                type="button"
                data-testid="note-column-steps-toggle"
                aria-expanded={open}
                onClick={() => setOpen((was) => !was)}
                className="answer-steps-line note-column-fold"
              >
                <span className="answer-steps-text">{foldedOf(workedSeconds ?? 1, t)}</span>
                <ChevronRightLineIcon
                  className={`answer-steps-icon ${open ? "rotate-90" : ""}`}
                  aria-hidden="true"
                />
              </button>
              {open ? (
                <GroupedStepsList rows={groupedFinished} showOwnNotice={first} agent={agent} />
              ) : (
                <FailedStepsList steps={failedSteps} />
              )}
            </>
          ) : (
            <span className="answer-steps-line note-column-fold">
              <span className="answer-steps-text">{foldedOf(workedSeconds ?? 1, t)}</span>
            </span>
          )}
        </div>
      ) : null}
      {(state === "stopped" || state === "failed") &&
        (trail || hasPersistedSteps) &&
        steps.some((step) => step.kind === "own") && (
          <ol data-testid="note-column-own-steps" className="note-column-list">
            {steps
              .filter((step) => step.kind === "own")
              .map((step, index) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: steps never reorder
                <li key={index} className="note-column-step-item">
                  <StepLine step={step} going={false} />
                </li>
              ))}
          </ol>
        )}
      {(state === "stopped" || state === "failed") &&
        (trail || hasPersistedSteps) &&
        failedCallSteps.length > 0 && <FailedStepsList steps={failedCallSteps} />}
      {(state === "stopped" || state === "failed") && !showReply && cardsNode}
      {/* Single reply slot preserved across working -> landed so streamed text never remounts or jumps. */}
      {showReply && (
        <div
          data-testid="note-column-reply"
          data-streaming={isStreamingReply ? "" : undefined}
          className="note-column-reply"
        >
          <Reply
            text={displayReply}
            citations={displayCitations}
            mindId={replyMindId}
            turnId={turn.id}
            checkDoc={state === "working" ? null : turn.checkDoc}
            streaming={isStreamingReply}
          />
          {finished && cardsNode}
          {finished && <ReadingLine reading={reading} />}
          {state === "working" && (
            <div
              aria-hidden="true"
              data-has-actions={displayCitations.length > 0 && hasReplyActions ? "" : undefined}
              className="note-column-reply-foot"
            />
          )}
          {state === "landed" && (
            <div className="note-column-reply-foot">
              {replyCheckButton && (
                <div className="note-column-reply-actions">
                  {replyCheckButton}
                  <button
                    type="button"
                    data-testid="note-column-put-in-note"
                    disabled={putting}
                    onClick={() => {
                      if (putting) return;
                      setPutting(true);
                      void putReplyInNote(editor, mindId, {
                        text: finalReply,
                        citations: finalCitations,
                        checkDoc: turn.checkDoc,
                        modelId: trail?.model ?? null,
                      })
                        .then((placed) => {
                          if (placed && inPanel) setColumnOpen(false);
                        })
                        .catch(useAppStore.getState().reportError)
                        .finally(() => setPutting(false));
                    }}
                    className="note-ask-pill-action note-column-put-in-note"
                  >
                    {t("noteColumn.putInNote")}
                  </button>
                </div>
              )}
              <span className="note-column-reply-meta">
                <button
                  type="button"
                  data-testid="note-column-copy"
                  aria-label={t("noteColumn.copy")}
                  title={t("noteColumn.copy")}
                  onClick={() =>
                    void writeClipboardText(withoutCitations(finalReply)).catch(
                      useAppStore.getState().reportError,
                    )
                  }
                  className="note-column-icon"
                >
                  <CopyLineIcon />
                </button>
                {trail?.model && <span>{shortModel(trail.model)}</span>}
              </span>
            </div>
          )}
          {(state === "failed" || state === "stopped") && replyCheckButton && (
            <div className="note-column-reply-foot">
              <div className="note-column-reply-actions">{replyCheckButton}</div>
            </div>
          )}
        </div>
      )}
      {state === "working" && cardsNode}
      {state === "working" && questions[0] && (
        <QuestionCard
          key={questions[0].id}
          question={questions[0]}
          agent={agent}
          mindId={mindId}
          conversationId={conversationId}
        />
      )}
      {state === "stopped" &&
        !stopSaid &&
        (turn.closed.length > 0 && !trail && !hasPersistedSteps ? (
          <ol data-testid="note-column-interrupted" className="note-column-list own-closed">
            {turn.closed.map((action, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: what was asked never reorders
              <li key={index} className="note-column-step-item">
                <OwnStepText action={action} by="closed" className="note-column-step" />
                {index === turn.closed.length - 1 && turn.quote === "" && (
                  <button
                    type="button"
                    data-testid="own-ask-again"
                    onClick={() =>
                      void askAgainInNote(
                        mindId,
                        { words: turn.request, quote: "", selection: null },
                        conversationId,
                      ).catch(useAppStore.getState().reportError)
                    }
                    className="note-ask-pill-action"
                  >
                    {t("ownAsk.askAgain")}
                  </button>
                )}
              </li>
            ))}
          </ol>
        ) : (
          <p data-testid="note-column-interrupted" className="note-column-interrupted">
            {trail || hasPersistedSteps ? stoppedOf(steps, t) : t("noteAsk.stopped")}
          </p>
        ))}
      {state === "stopped" && !showReply && <ReadingLine reading={reading} />}
      {state === "failed" &&
        turn.problem &&
        (failed ? (
          <FailureLine
            ask={failed}
            mindId={mindId}
            className="note-column-interrupted"
            turn={{ request: turn.request, quote: turn.quote }}
          />
        ) : (
          <p className="note-column-interrupted">
            {failureProblemText(
              t,
              language,
              askFromStoredTurn(turn, conversationId, agent, pairingId),
            )}
          </p>
        ))}
      {state === "failed" && !showReply && <ReadingLine reading={reading} />}
      {/* What it made or changed, under the reply's words, or under its steps when it wrote none. */}
      {state === "landed" && !showReply && (
        <>
          {cardsNode}
          <ReadingLine reading={reading} />
        </>
      )}
      {state === "landed" &&
        (turn.problem === "background-stopped" || turn.problem === "stalled") && (
          <p
            data-testid={
              turn.problem === "stalled" ? "note-column-stalled" : "note-column-background-stopped"
            }
            className="note-column-notice"
          >
            {t(`noteAsk.problem.${turn.problem}`, { agent, found: "", lowest: "" })}
          </p>
        )}
      {state === "landed" && kept !== null && (
        <p data-testid="note-column-stopped-after" className="note-column-notice">
          {kept}
        </p>
      )}
      {state === "landed" && turn.endedAtAsk && (
        <p data-testid="note-column-ended-at-ask" className="note-column-notice">
          {t("ownAsk.endedAtAsk", { agent })}
        </p>
      )}
      {accept && <div className="note-column-accept">{accept}</div>}
    </div>
  );
}

/**
 * Under a sent request, shown while it is pointed at or holds the focus (#3765): when it was sent,
 * then Send again, Edit and Copy. Send again is there for a request on the whole Note: the words
 * another was about can't be selected again for it, as Ask again has it; while a run goes it goes
 * into that run. Edit puts the words back in the input to change and send as a new request.
 */
function SentActions({
  mindId,
  conversationId,
  turn,
  notSent = false,
}: {
  mindId: string;
  conversationId: string | null;
  turn: NoteTurn;
  notSent?: boolean;
}) {
  const t = useT();
  const language = useLanguage();
  const report = useAppStore.getState().reportError;
  return (
    <div
      data-testid="note-column-sent-actions"
      className={notSent ? "note-column-sent-state" : "note-column-sent-actions"}
    >
      {notSent ? (
        <span className="note-column-sent-word">{t("noteColumn.notSent")}</span>
      ) : (
        <span className="note-column-sent-time">{formatDateTime(turn.at, language)}</span>
      )}
      {turn.quote === "" && (
        <button
          type="button"
          data-testid="note-column-send-again"
          aria-label={t("noteColumn.sendAgain")}
          title={t("noteColumn.sendAgain")}
          onClick={() =>
            void askAgainInNote(
              mindId,
              { words: turn.request, quote: "", selection: null },
              conversationId,
            ).catch(report)
          }
          className="note-column-icon"
        >
          <RetryLineIcon />
        </button>
      )}
      <EditRequest mindId={mindId} words={turn.request} />
      <CopyRequest words={turn.request} />
    </div>
  );
}

/** Puts a request's words back in the input, to change and send as a new request. */
function EditRequest({ mindId, words }: { mindId: string; words: string }) {
  const t = useT();
  return (
    <button
      type="button"
      data-testid="note-column-edit"
      aria-label={t("noteColumn.edit")}
      title={t("noteColumn.edit")}
      onClick={() => editRequest(mindId, words)}
      className="note-column-icon"
    >
      <PencilLineIcon />
    </button>
  );
}

/**
 * Under a message sent at once into the request running, until its AI takes it (#3765). Copy is
 * all it offers: the AI has it already, so it can't be changed or taken back.
 */
function Waiting({ words }: { words: string }) {
  const t = useT();
  return (
    <div data-testid="note-column-waiting" className="note-column-sent-state" data-waiting="">
      <span role="status" className="note-column-sent-word">
        {t("noteColumn.waiting")}
      </span>
      <CopyRequest words={words} />
    </div>
  );
}

/**
 * Under a request sent while another ran whose run ended before its AI took it (#3765): it never
 * reached the AI. Send asks it as a new request, in its place; Edit gives it back to the input;
 * Discard removes it.
 */
function NotSent({
  mindId,
  conversationId,
  turn,
}: {
  mindId: string;
  conversationId: string | null;
  turn: NoteTurn;
}) {
  const t = useT();
  const report = useAppStore.getState().reportError;
  return (
    <div data-testid="note-column-not-sent" className="note-column-sent-state">
      <span className="note-column-sent-word">{t("noteColumn.notSent")}</span>
      <button
        type="button"
        data-testid="note-column-send"
        aria-label={t("noteAsk.send")}
        title={t("noteAsk.send")}
        onClick={() => {
          if (conversationId) void sendUnsent(conversationId, mindId, turn).catch(report);
        }}
        className="note-column-icon"
      >
        <AskArrowIcon />
      </button>
      <EditRequest mindId={mindId} words={turn.request} />
      <CopyRequest words={turn.request} />
      <button
        type="button"
        data-testid="note-column-discard"
        aria-label={t("noteColumn.discard")}
        title={t("noteColumn.discard")}
        onClick={() => {
          if (conversationId) void discardUnsentInNote(conversationId, turn).catch(report);
        }}
        className="note-column-icon"
      >
        <TrashLineIcon />
      </button>
    </div>
  );
}

/**
 * While the AI works, one non-wrapping line of the step under way, the time so far, and a chevron
 * (#3940); pressing the line opens the grouped steps so far, closed at the start of every request.
 * While the AI's question waits, the waiting line takes its place (#3653).
 */
function LiveSteps({
  trail,
  steps,
  first,
  open,
  setOpen,
  question,
  agent,
}: {
  trail: NoteTrail;
  steps: readonly NoteStep[];
  first: boolean;
  open: boolean;
  setOpen(open: boolean): void;
  question: NoteQuestion | undefined;
  agent: string;
}) {
  const t = useT();
  const announce = useAnnounce(question, agent);
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, []);
  const last = steps.at(-1) ?? null;
  // A step of its own that waits on the question is listed only once it is answered.
  const shown =
    question && last?.kind === "own" && last.by === undefined ? steps.slice(0, -1) : steps;
  const grouped = groupNoteSteps(shown);
  const canOpen = grouped.length > 0;
  const seconds = secondsOf(trail);
  const timeText = seconds >= 3 ? t("noteAsk.seconds", { count: seconds }) : null;
  const liveRead = liveReadRun(
    shown.filter((step) => step.kind !== "call" || !step.going),
    trail.doing,
  );
  const { doing } = trail;

  const liveStepLabel = (): ReactNode => {
    if (liveRead !== null) {
      if (liveRead.readBatch && liveRead.count <= liveRead.readBatch.total) {
        return (
          <ReadLabel batch={liveRead.readBatch} kind="doing" className="note-column-live-text" />
        );
      }
      return (
        <span className="note-column-live-text">
          {liveRead.count > 1
            ? t("noteColumn.readingDocs", { count: liveRead.count })
            : liveRead.summary !== ""
              ? t("noteAsk.doing.read_passages", { summary: liveRead.summary, agent })
              : t("noteAsk.doing.read_passages.any")}
        </span>
      );
    }
    if (doing?.kind === "background") {
      return <span className="note-column-live-text">{backgroundWords(t, doing)}</span>;
    }
    if (doing?.kind === "own" && doing.action.kind === "command") {
      return <span className="note-column-live-text">{t("noteAsk.doing.own.command")}</span>;
    }
    if (doing?.kind === "own" && doing.action.kind !== "other") {
      return <OwnStepText action={doing.action} going className="note-column-live-text" />;
    }
    if (doing?.kind === "call") {
      const started = AGENT_STARTED[doing.tool];
      const text =
        doing.summary === "" && started
          ? t(started)
          : t(AGENT_DOING[doing.tool], { summary: doing.summary, agent });
      return <span className="note-column-live-text">{text}</span>;
    }
    if (doing?.kind === "writing") {
      const started = AGENT_STARTED[doing.tool];
      const text = started ? t(started) : t(AGENT_DOING[doing.tool], { summary: "", agent });
      return <span className="note-column-live-text">{text}</span>;
    }
    if (doing?.kind === "quoting") {
      return (
        <span className="note-column-live-text">
          {t("noteAsk.doing.cite.from", { document: doing.document })}
        </span>
      );
    }
    if (doing?.kind === "checking") {
      return (
        <span className="note-column-live-text">
          {t("badge.checking", { done: doing.done, total: doing.total })}
        </span>
      );
    }
    if (doing?.kind === "said") {
      return <span className="note-column-live-text">{t("noteAsk.doing.reply")}</span>;
    }
    if (doing?.kind === "compacting") {
      return <span className="note-column-live-text">{t("noteAsk.pill.compacting")}</span>;
    }
    if (doing?.kind === "thinking") {
      return <span className="note-column-live-text">{t("noteAsk.pill.thinking")}</span>;
    }
    if (last?.kind === "own" && last.going && last.action.kind === "command") {
      return <span className="note-column-live-text">{t("noteAsk.doing.own.command")}</span>;
    }
    if (last?.kind === "own" && last.going && last.action.kind !== "other") {
      return <OwnStepText action={last.action} going className="note-column-live-text" />;
    }
    return <span className="note-column-live-text">{t("noteAsk.pill.working")}</span>;
  };

  const lineInner = question ? (
    <WaitingLine seconds={timeText} announce={announce} />
  ) : (
    <>
      <span aria-hidden="true" className="note-ask-dots">
        <span />
        <span />
        <span />
      </span>
      {liveStepLabel()}
      {timeText && (
        <span data-testid="note-column-live-time" className="note-ask-pill-time">
          {timeText}
        </span>
      )}
    </>
  );

  return (
    <div data-testid="note-column-live" className="note-column-steps">
      {canOpen ? (
        <button
          type="button"
          data-testid={question ? "own-waiting" : "note-column-live-toggle"}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className={`answer-steps-line note-column-fold note-column-live-line${
            question ? " own-waiting" : ""
          }`}
        >
          {lineInner}
          <ChevronRightLineIcon
            className={`answer-steps-icon ${open ? "rotate-90" : ""}`}
            aria-hidden="true"
          />
        </button>
      ) : (
        <div
          data-testid={question ? "own-waiting" : "note-column-live-line"}
          className={`answer-steps-line note-column-fold note-column-live-line${
            question ? " own-waiting" : ""
          }`}
        >
          {lineInner}
        </div>
      )}
      {open && canOpen && <GroupedStepsList rows={grouped} showOwnNotice={first} agent={agent} />}
    </div>
  );
}
