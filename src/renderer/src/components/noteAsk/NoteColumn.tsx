import type { Editor } from "@tiptap/react";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { NoteQuestion, NoteStep, NoteTurn } from "../../../../core/api";
import { formatDateTime } from "../../../../shared/dates";
import type { MessageKey } from "../../../../shared/i18n";
import { mindName } from "../../../../shared/naming";
import { useLanguage, useT } from "../../i18n";
import {
  askAgainInNote,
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
import { ProblemMark } from "../ProblemLine";
import { SidebarToggle } from "../SidebarToggle";
import { ConversationMenu } from "./ConversationMenu";
import { CopyRequest } from "./CopyRequest";
import {
  failedStepsOf,
  type GroupedDocumentRead,
  type GroupedStepRow,
  groupNoteSteps,
  isFailedStep,
  liveReadRun,
} from "./groupNoteSteps";
import { HeldMessage } from "./HeldMessage";
import { EndAction, FailureLine, useWaitingInNote } from "./NoteAskPill";
import { ASKS_NOTHING, OwnStepText, QuestionCard, useAnnounce, WaitingLine } from "./OwnAsk";
import {
  AGENT_DID,
  AGENT_DOING,
  AGENT_STARTED,
  backgroundWords,
  failedCallText,
} from "./ownAskWords";
import { Reply } from "./Reply";
import { ReplyCheckButton } from "./ReplyCheckButton";
import { SavedFileCard } from "./SavedFileCard";

type Translate = ReturnType<typeof useT>;

/** The Tools whose steps make or change a Note the User may open. */
const MAKES = new Set(["create_mind", "propose_changes", "save_as_word"]);

const stepText = (step: NoteStep, t: Translate, going: boolean): string => {
  if (step.kind === "said") return going ? t("noteAsk.doing.reply") : "";
  if (step.kind === "own") {
    if (!going && step.failed && step.action.kind === "other" && step.by === undefined) {
      return t("noteColumn.failed.step");
    }
    return step.action.kind === "other" && step.by === undefined
      ? t("noteAsk.pill.working")
      : step.action.value;
  }
  if (!going && step.done === false) {
    return failedCallText(step.tool, step.summary, t);
  }
  if (!going && step.tool === "read_passages" && step.summary === "") {
    return t("noteColumn.readDoc.any");
  }
  if (going && step.summary === "") {
    const started = AGENT_STARTED[step.tool];
    if (started) return t(started);
  }
  const key = (going ? AGENT_DOING : AGENT_DID)[step.tool];
  return t(key, { summary: step.summary, agent: "" });
};

/** "claude-sonnet-5-5" as people say it: "Sonnet 5.5". */
export const shortModel = (id: string): string => {
  const found = id.match(/^claude-([a-z]+)-(\d+)(?:-(\d+))?/);
  if (!found) return id;
  const [, family = "", major = "", minor] = found;
  return `${family.charAt(0).toUpperCase()}${family.slice(1)} ${major}${minor ? `.${minor}` : ""}`;
};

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
const workedOf = (trail: NoteTrail) => secondsOf(trail, trail.waitedMs);

/** The steps folded to one line after the reply (#3940): how long the request worked. */
const foldedOf = (trail: NoteTrail, t: Translate): string =>
  t("noteColumn.worked", { seconds: workedOf(trail) });

/** One step as a line of the conversation: a step of the AI's own, or a Tool call or its words. */
function StepLine({ step, going }: { step: NoteStep; going: boolean }) {
  const t = useT();
  const failed = !going && isFailedStep(step);
  if (step.kind === "own" && (step.action.kind !== "other" || step.by !== undefined)) {
    if (failed) {
      return (
        <span className="note-column-step note-column-step--failed">
          <ProblemMark />
          <OwnStepText
            action={step.action}
            by={step.by}
            going={false}
            className="note-column-step-own"
          />
          <span className="own-step-by">{` · ${t("noteColumn.step.failed")}`}</span>
        </span>
      );
    }
    return (
      <OwnStepText
        action={step.action}
        by={step.by}
        going={going || step.going}
        className="note-column-step"
      />
    );
  }
  return (
    <span className={`note-column-step${failed ? " note-column-step--failed" : ""}`}>
      {failed && <ProblemMark />}
      {stepText(step, t, going)}
    </span>
  );
}

/** A run of two or more Document reads, collapsed to one count row that opens to each name (#3940). */
function ReadGroupRow({ documents }: { documents: readonly GroupedDocumentRead[] }) {
  const t = useT();
  const [expanded, setExpanded] = useState(false);
  return (
    <li className="note-column-step-item">
      <button
        type="button"
        data-testid="note-column-reads-toggle"
        aria-expanded={expanded}
        onClick={() => setExpanded((was) => !was)}
        className="note-column-reads-toggle"
      >
        <span className="truncate">{t("noteColumn.readDocs", { count: documents.length })}</span>
        <ChevronRightLineIcon
          className={`answer-steps-icon ${expanded ? "rotate-90" : ""}`}
          aria-hidden="true"
        />
      </button>
      {expanded && (
        <ul data-testid="note-column-reads-list" className="note-column-reads-list">
          {documents.map((doc) => (
            <li
              key={doc.key}
              data-testid="note-column-read-doc"
              title={doc.summary || undefined}
              className="note-column-read-doc"
            >
              {doc.summary || t("noteColumn.readDoc.any")}
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

/** The grouped steps shared by the live working line and the finished turn (#3940). */
function GroupedStepsList({
  rows,
  firstOwn,
  agent,
  footer,
}: {
  rows: readonly GroupedStepRow[];
  firstOwn?: NoteStep;
  agent: string;
  footer?: ReactNode;
}) {
  const t = useT();
  return (
    <ol data-testid="note-column-steps-list" className="note-column-list">
      {rows.map((row, index) => {
        if (row.kind === "reads") {
          const [only] = row.documents;
          if (row.documents.length === 1 && only) {
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: grouped rows append in order
              <li key={index} className="note-column-step-item">
                <span className="note-column-step">
                  {only.summary !== ""
                    ? t("noteAsk.did.read_passages", { summary: only.summary })
                    : t("noteColumn.readDoc.any")}
                </span>
              </li>
            );
          }
          // biome-ignore lint/suspicious/noArrayIndexKey: grouped rows append in order
          return <ReadGroupRow key={index} documents={row.documents} />;
        }
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: grouped rows append in order
          <li key={index} className="note-column-step-item">
            {row.step === firstOwn && <FirstOwnLine agent={agent} />}
            <StepLine step={row.step} going={false} />
          </li>
        );
      })}
      {footer}
    </ol>
  );
}

/** Whether a step is one the AI took with a tool of its own and didn't ask about. */
export const unasked = (step: NoteStep) => step.kind === "own" && step.by === undefined;

/** What a stopped run had done: what it read, as one line. */
function stoppedOf(steps: readonly NoteStep[], t: Translate): string {
  const what = readOf(steps, t);
  return what ? t("noteColumn.stopped", { what }) : t("noteColumn.stopped.nothing");
}

/** What a run read, in words: the Note and the Documents; null when it read none. */
function readOf(steps: readonly NoteStep[], t: Translate): string | null {
  const mind = steps.find((step) => step.kind === "call" && step.tool === "read_mind");
  const documents = [
    ...new Set(
      steps.flatMap((step) => (step.kind === "call" && step.documentId ? [step.summary] : [])),
    ),
  ];
  const [only] = documents;
  const named = mind?.kind === "call" ? mind.summary : null;
  return named && documents.length > 1
    ? t("noteColumn.what.mindAnd", { mind: named, count: documents.length })
    : named && only
      ? t("noteColumn.what.mindAndOne", { mind: named, document: only })
      : named
        ? t("noteColumn.what.mind", { mind: named })
        : documents.length > 1
          ? t("noteColumn.what.docs", { count: documents.length })
          : only
            ? t("noteColumn.what.doc", { document: only })
            : null;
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
  if (!pinnedTurnId) return bottom;
  const running = element.querySelector<HTMLElement>(
    `[data-turn-id="${CSS.escape(pinnedTurnId)}"]`,
  );
  return running ? Math.min(bottom, Math.max(element.scrollTop, running.offsetTop - 8)) : bottom;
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
  const waiting = useWaitingInNote(editor);
  const ask = useNoteAsks((state) =>
    conversationId !== null
      ? state.byConversation[conversationId]
      : ((pairingId ? state.pendingByPairing[pairingId] : undefined) ??
        state.pendingByPairing[mindId]),
  );
  const working = ask?.state === "working";
  const going = isGoing(ask);
  const trails = useNoteTrails((state) => state.byTurn);
  // The last request that ran: a request sent meanwhile may stand after it, waiting or never sent.
  const ranAt =
    turns
      ?.map((turn) => !isHeld(turn) && turn.outcome !== "waiting" && turn.outcome !== "unsent")
      .lastIndexOf(true) ?? -1;
  const at = useNoteColumns((state) => state.at);
  const body = useRef<HTMLDivElement>(null);
  // Once in the conversation, above the first step the AI took with a tool of its own, a line says
  // it does so (#3653), unless that step asked, whose card said it already; and once, at the first
  // request its own mode asks nothing in.
  const firstStep = turns
    ?.flatMap((turn) =>
      (trails[turn.id]?.steps ?? []).flatMap((step) =>
        step.kind === "own" ? [{ turn: turn.id, step }] : [],
      ),
    )
    .at(0);
  const firstOwn = firstStep && unasked(firstStep.step) ? firstStep.turn : null;
  const modeTurn =
    turns?.find((turn) => ASKS_NOTHING.has(trails[turn.id]?.mode ?? turn.mode ?? ""))?.id ?? null;

  const atEnd = useRef(true);
  const pinnedRunningTurn = useRef<string | null>(null);
  pinnedRunningTurn.current =
    going && ask?.turnId && turns?.some((each, i) => i > ranAt && isHeld(each)) ? ask.turnId : null;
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
      turns: turns?.length ?? 0,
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
  }, [conversationId, mindId, turns, trails, waiting, at, ask?.questions]);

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
      {turns?.length === 0 && (
        <p className="note-column-notice">{t("noteAsk.conversationEmpty")}</p>
      )}
      {turns?.map((turn, index) => (
        <Turn
          key={turn.id}
          mindId={mindId}
          pairingId={pairingId}
          conversationId={conversationId}
          editor={editor}
          inPanel={className === "note-ask-panel-body"}
          turn={turn}
          showNoteLabel={index === 0 || turns[index - 1]?.mindId !== turn.mindId}
          trail={trails[turn.id]}
          agent={agent}
          questions={working && ask?.turnId === turn.id ? ask.questions : turn.questions}
          first={turn.id === firstOwn}
          modeLine={turn.id === modeTurn}
          // Only the active turn claims the viewport's room; a message held or queued behind a
          // running request stays below it so the running request remains in view (#3919).
          newest={index === turns.length - 1 && ask?.turnId === turn.id}
          oldest={turn.outcome === "held" && turn.id === turns.find(isHeld)?.id}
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
          failed={index === ranAt && ask?.state === "failed" && ask.turnId === turn.id ? ask : null}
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
  agent,
  questions,
  first,
  modeLine,
  newest,
  oldest,
  accept,
  changedInTurn,
  failed,
}: {
  mindId: string;
  pairingId: string;
  conversationId: string | null;
  editor: Editor;
  /** Upward floating panel folds after "Put it in the Note" so the Note and applied line show. */
  inPanel: boolean;
  turn: NoteTurn;
  /** First turn or switched Note since previous turn: show which Note it was asked from (#3731). */
  showNoteLabel: boolean;
  trail?: NoteTrail;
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
  /** The request, while this turn is its newest and failed: its line has the one thing to do. */
  failed: NoteAsk | null;
}) {
  const t = useT();
  const minds = useAppStore((state) => state.minds);
  const [open, setOpen] = useState(false);
  const [putting, setPutting] = useState(false);
  const state = trail?.state ?? (turn.outcome === "working" ? "working" : turn.outcome);
  // Words it answered with while work it put in the background goes on, shown as they come (#3903).
  const answered = state === "working" && trail?.doing?.kind === "background" ? trail.doing : null;
  const steps = trail?.steps ?? [];
  // In-between AI messages are not steps in the finished step list (#3918).
  const finishedSteps = steps.filter((step) => step.kind !== "said");
  const groupedFinished = groupNoteSteps(steps);
  const failedSteps = failedStepsOf(finishedSteps);
  const failedCallSteps = failedSteps.filter((step) => step.kind === "call");
  const made = finishedSteps.filter((step) => madeKind(step) !== null);
  const liveTurnMind = minds.find((each) => each.id === turn.mindId);
  const replyMindId = liveTurnMind ? liveTurnMind.id : mindId;
  const turnNoteTitle = (liveTurnMind && mindName(liveTurnMind)) || turn.mindTitle;
  const editedElsewhere =
    state === "landed" && turn.mindId !== "" && turn.mindId !== mindId && changedInTurn > 0;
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
  const elsewhereCard = editedElsewhere ? (
    <ChangedElsewhereCard
      mindId={turn.mindId}
      title={turnNoteTitle}
      deleted={turn.mindDeleted && !liveTurnMind}
      count={changedInTurn}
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
        ) : (
          <SentActions mindId={mindId} conversationId={conversationId} turn={turn} />
        )}
      </div>
      {modeLine && (
        <p data-testid="own-mode" className="note-column-notice">
          {t(`ownAsk.mode.${trail?.mode ?? turn.mode}` as MessageKey, { agent })}
        </p>
      )}
      {state === "working" && trail && (
        <LiveSteps
          trail={trail}
          steps={steps}
          first={first}
          question={questions[0]}
          agent={agent}
          words={
            answered && answered.reply.trim() !== "" ? (
              <div data-testid="note-column-reply" className="note-column-reply">
                <Reply
                  text={withoutCitations(answered.reply)}
                  citations={[]}
                  mindId={replyMindId}
                  turnId={turn.id}
                  checkDoc={null}
                />
              </div>
            ) : null
          }
        />
      )}
      {state === "working" && <MadeCards steps={made} />}
      {state === "working" && questions[0] && (
        <QuestionCard
          question={questions[0]}
          agent={agent}
          mindId={mindId}
          conversationId={conversationId}
        />
      )}
      {(state === "stopped" || state === "failed") &&
        trail &&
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
      {(state === "stopped" || state === "failed") && trail && failedCallSteps.length > 0 && (
        <ol
          data-testid="note-column-failed-steps"
          className="note-column-list note-column-failed-list"
        >
          {failedCallSteps.map((step, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: steps never reorder
            <li key={index} className="note-column-step-item">
              <StepLine step={step} going={false} />
            </li>
          ))}
        </ol>
      )}
      {(state === "stopped" || state === "failed") && <MadeCards steps={made} />}
      {state === "stopped" &&
        !stopSaid &&
        (turn.closed.length > 0 && !trail ? (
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
            {trail ? stoppedOf(steps, t) : t("noteAsk.stopped")}
          </p>
        ))}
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
            {t(`noteAsk.problem.${turn.problem}`, { agent, found: "", lowest: "" })}
          </p>
        ))}
      {state === "landed" && trail && (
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
                <span className="answer-steps-text">{foldedOf(trail, t)}</span>
                <ChevronRightLineIcon
                  className={`answer-steps-icon ${open ? "rotate-90" : ""}`}
                  aria-hidden="true"
                />
              </button>
              {open ? (
                <GroupedStepsList
                  rows={groupedFinished}
                  firstOwn={first ? finishedSteps.find(unasked) : undefined}
                  agent={agent}
                  footer={
                    trail.model ? (
                      <li className="note-column-step">
                        {t("noteColumn.answered", {
                          model: shortModel(trail.model),
                          seconds: workedOf(trail),
                        })}
                      </li>
                    ) : null
                  }
                />
              ) : (
                failedSteps.length > 0 && (
                  <ol
                    data-testid="note-column-failed-steps"
                    className="note-column-list note-column-failed-list"
                  >
                    {failedSteps.map((step, index) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: steps never reorder
                      <li key={index} className="note-column-step-item">
                        <StepLine step={step} going={false} />
                      </li>
                    ))}
                  </ol>
                )
              )}
            </>
          ) : (
            <span className="answer-steps-line note-column-fold">
              <span className="answer-steps-text">{foldedOf(trail, t)}</span>
            </span>
          )}
        </div>
      )}
      {/* What it made or changed, under the reply's words, or under its steps when it wrote none. */}
      {state === "landed" && turn.reply === "" && (
        <>
          {elsewhereCard}
          <MadeCards steps={made} />
        </>
      )}
      {state === "landed" && turn.reply !== "" && (
        <div data-testid="note-column-reply" className="note-column-reply">
          <Reply
            text={turn.reply}
            citations={turn.citations}
            mindId={replyMindId}
            turnId={turn.id}
            checkDoc={turn.checkDoc}
          />
          {elsewhereCard}
          <MadeCards steps={made} />
          <div className="note-column-reply-foot">
            {turn.citations.length > 0 && changedInTurn === 0 && made.length === 0 && (
              <div className="note-column-reply-actions">
                <ReplyCheckButton
                  turnId={turn.id}
                  mindId={replyMindId}
                  pairingId={pairingId || undefined}
                  reply={turn.reply}
                  citations={turn.citations}
                  checkDoc={turn.checkDoc}
                  place="reply"
                />
                <button
                  type="button"
                  data-testid="note-column-put-in-note"
                  disabled={putting}
                  onClick={() => {
                    if (putting) return;
                    setPutting(true);
                    void putReplyInNote(editor, mindId, {
                      text: turn.reply,
                      citations: turn.citations,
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
                  void navigator.clipboard
                    .writeText(withoutCitations(turn.reply))
                    .catch(useAppStore.getState().reportError)
                }
                className="note-column-icon"
              >
                <CopyLineIcon />
              </button>
              {trail?.model && <span>{shortModel(trail.model)}</span>}
            </span>
          </div>
        </div>
      )}
      {state === "landed" && turn.problem === "background-stopped" && (
        <p data-testid="note-column-background-stopped" className="note-column-notice">
          {t("noteAsk.problem.background-stopped", { agent, found: "", lowest: "" })}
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
 * Change card for a turn that edited a Note not currently in front (#3731): names the Note and
 * offers Open, never Undo or Accept all.
 */
function ChangedElsewhereCard({
  mindId,
  title,
  deleted,
  count,
}: {
  mindId: string;
  title: string;
  deleted: boolean;
  count: number;
}) {
  const t = useT();
  const what = t(count === 1 ? "noteColumn.changed.one" : "noteColumn.changed.other", { count });
  return (
    <div className="note-column-made">
      <button
        type="button"
        data-testid="note-column-changed-elsewhere"
        disabled={deleted}
        onClick={() => {
          if (!deleted) useAppStore.getState().openMind(mindId);
        }}
        className="note-column-made-card"
      >
        <span className="note-column-made-icon" aria-hidden="true">
          <MindLineIcon />
        </span>
        <span className="note-column-made-text">
          <span className="note-column-made-title">{title}</span>
          <span className="note-column-made-kind">{what}</span>
        </span>
        {!deleted && <span className="note-column-made-open">{t("noteColumn.made.open")}</span>}
      </button>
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
}: {
  mindId: string;
  conversationId: string | null;
  turn: NoteTurn;
}) {
  const t = useT();
  const language = useLanguage();
  const report = useAppStore.getState().reportError;
  return (
    <div data-testid="note-column-sent-actions" className="note-column-sent-actions">
      <span className="note-column-sent-time">{formatDateTime(turn.at, language)}</span>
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

const madeKind = (step: NoteStep): "note" | "changed" | "file" | null => {
  if (step.kind !== "call" || !MAKES.has(step.tool) || step.done === false) return null;
  if (step.tool === "create_mind") return "note";
  if (step.tool === "propose_changes" && step.mindId && step.waiting) return "changed";
  if (step.tool === "save_as_word" && step.file) return "file";
  return null;
};

/** What a reply made or changed, other than the Note in front, a card each. */
function MadeCards({ steps }: { steps: readonly NoteStep[] }) {
  if (steps.length === 0) return null;
  return (
    <div className="note-column-made">
      {steps.map((step, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: steps never reorder
        <MadeCard key={index} step={step} />
      ))}
    </div>
  );
}

/** A card for what the AI made or changed: its kind's icon, its name and kind; a press opens it. */
function MadeCard({ step }: { step: NoteStep }) {
  const t = useT();
  const kind = madeKind(step);
  const minds = useAppStore((state) => state.minds);
  if (step.kind !== "call" || !kind) return null;
  if (kind === "file") return step.file ? <SavedFileCard file={step.file} /> : null;
  const mindId =
    step.mindId ?? minds.find((each) => kind === "note" && each.title === step.summary)?.id;
  const live = mindId ? minds.find((each) => each.id === mindId) : undefined;
  const title = (live && mindName(live)) || step.summary || t("mind.untitled");
  const what =
    kind === "note"
      ? t("noteColumn.made.note")
      : t(step.waiting === 1 ? "noteColumn.made.waiting.one" : "noteColumn.made.waiting.other", {
          count: step.waiting ?? 0,
        });
  return (
    <button
      type="button"
      data-testid="note-column-made"
      onClick={() => {
        if (mindId) useAppStore.getState().openMind(mindId);
      }}
      className="note-column-made-card"
    >
      <span className="note-column-made-icon" aria-hidden="true">
        <MindLineIcon />
      </span>
      <span className="note-column-made-text">
        <span className="note-column-made-title">{title}</span>
        <span className="note-column-made-kind">{what}</span>
      </span>
      <span className="note-column-made-open">{t("noteColumn.made.open")}</span>
    </button>
  );
}

/** Said once in a conversation, above the first step the AI took with a tool of its own unasked. */
function FirstOwnLine({ agent }: { agent: string }) {
  const t = useT();
  return (
    <p data-testid="own-first" className="own-first">
      {t("ownAsk.first", { agent })}
    </p>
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
  question,
  agent,
  words,
}: {
  trail: NoteTrail;
  steps: readonly NoteStep[];
  first: boolean;
  question: NoteQuestion | undefined;
  agent: string;
  /** What it answered with, above the line of what it waits on. */
  words: ReactNode;
}) {
  const t = useT();
  const announce = useAnnounce(question, agent);
  const [open, setOpen] = useState(false);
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
  const firstOwn = first ? shown.find(unasked) : undefined;
  const seconds = secondsOf(trail);
  const timeText = seconds >= 3 ? t("noteAsk.seconds", { count: seconds }) : null;
  const liveRead = liveReadRun(shown, trail.doing);
  const { doing } = trail;

  const liveStepLabel = (): ReactNode => {
    if (liveRead !== null) {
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
    if (doing?.kind === "said") {
      return <span className="note-column-live-text">{t("noteAsk.doing.reply")}</span>;
    }
    if (doing?.kind === "compacting") {
      return <span className="note-column-live-text">{t("noteAsk.pill.compacting")}</span>;
    }
    if (doing?.kind === "thinking") {
      return <span className="note-column-live-text">{t("noteAsk.pill.thinking")}</span>;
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
      {words}
      {canOpen ? (
        <button
          type="button"
          data-testid={question ? "own-waiting" : "note-column-live-toggle"}
          aria-expanded={open}
          onClick={() => setOpen((was) => !was)}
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
      {open && canOpen && <GroupedStepsList rows={grouped} firstOwn={firstOwn} agent={agent} />}
    </div>
  );
}
