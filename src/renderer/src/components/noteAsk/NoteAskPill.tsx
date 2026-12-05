import type { Editor } from "@tiptap/react";
import { useEditorState } from "@tiptap/react";
import { type ReactNode, useEffect, useState } from "react";
import type { NoteTurnProblem, NoteUnseenTurn } from "../../../../core/api";

type Translate = ReturnType<typeof useT>;

import { daysAfter } from "../../../../shared/dates";
import { mindName } from "../../../../shared/naming";
import { dismissAgentNote } from "../../agentNotes";
import { undoAsked, useAskedState } from "../../askedChanges";
import { useAgentsToAsk } from "../../askYourAi";
import { openClaudeCodeSignIn } from "../../claudeCodeInstall";
import { formatResetTime } from "../../cost";
import { CheckOnLine } from "../../editor/CheckButton";
import { pendingIn } from "../../editor/proposalReview";
import { resolveProposalsIn } from "../../editWithAi";
import { useLanguage, useT } from "../../i18n";
import { showMeetingNoteView, useMeetingNoteView } from "../../meetingViews";
import { showWaitingChanges } from "../../mindChanges";
import { useNamedChanges } from "../../namedChanges";
import {
  allowAndAskAgain,
  askAgainInNote,
  askedAgain,
  askFromUnseenTurn,
  clearNoteAsk,
  dismissOtherNoteNotice,
  firstWordsOf,
  type NoteAsk,
  openOtherNoteNotice,
} from "../../ownAiInNote";
import { useAppStore } from "../../store";
import { CloseLineIcon, MindLineIcon } from "../icons";
import { type ProblemAction, ProblemLine } from "../ProblemLine";
import { useTabPlace } from "../tabs/tabItems";
import { useAnnounce, WaitingLine } from "./OwnAsk";
import { doingOf } from "./ownAskWords";
import { ReplyCheckButton } from "./ReplyCheckButton";
import { ReadLabel } from "./StepRows";
import { sendsAgain } from "./sendsAgain";

/** The seconds appear once a request has run this long, as the User's AI app shows them. */
const SECONDS_FROM = 3;

/** The changes the AI made that wait in the Note, as its Accept all takes them. */
export function useWaitingInNote(editor: Editor): number {
  return useEditorState({
    editor,
    selector: ({ editor: current }) =>
      pendingIn(current.state).filter((each) => !each.theirs).length,
  });
}

/** The other Notes it wrote, or left changes waiting in: the one in front has them before the User. */
const elsewhereOf = (ask: NoteAsk, mindId: string) => ({
  made: ask.made.filter((each) => each.mindId !== mindId),
  waiting: ask.waiting.filter((each) => each.mindId !== mindId),
});

const openNote = (mindId: string) => {
  dismissAgentNote(mindId);
  useAppStore.getState().openMind(mindId);
};

/** A sentence of the line, with the Note it names as a button that opens it. */
function Naming({
  said,
  title,
  onOpen,
}: {
  said: (title: string) => string;
  title: string;
  onOpen(): void;
}) {
  const [before = "", after = ""] = said("\u0000").split("\u0000");
  return (
    <span>
      {before}
      <button
        type="button"
        data-testid="note-ask-open-note"
        onClick={onOpen}
        className="note-ask-pill-name"
      >
        {title}
      </button>
      {after}
    </span>
  );
}

const liveMindTitle = (
  minds: readonly { id: string; title: string; autoTitle: string }[],
  mindId: string,
  fallback: string,
  t: Translate,
) => {
  const live = minds.find((each) => each.id === mindId);
  return (live && mindName(live)) || fallback || t("mind.untitled");
};

/** What the AI did, in IncarnaMind's words, for a reply that says nothing of it. */
function Facts({ ask, mindId }: { ask: NoteAsk; mindId: string }) {
  const t = useT();
  const minds = useAppStore((state) => state.minds);
  const { made, waiting } = elsewhereOf(ask, mindId);
  const named = useNamedChanges((state) => (ask.turnId ? state.byTurn[ask.turnId] : undefined));
  const changed =
    ask.changed === 1 && named
      ? t(named.added ? "noteAsk.done.added.named" : "noteAsk.done.changed.named", {
          start: named.start,
        })
      : t(ask.changed === 1 ? "noteAsk.done.changed.one" : "noteAsk.done.changed.other", {
          count: ask.changed,
        });
  const did: ReactNode[] = [
    ...(ask.changed > 0 ? [changed] : []),
    ...waiting.map((each) => (
      <Naming
        key={`waiting-${each.mindId}`}
        said={(title) =>
          t(each.count === 1 ? "noteAsk.done.waiting.one" : "noteAsk.done.waiting.other", {
            count: each.count,
            title,
          })
        }
        title={liveMindTitle(minds, each.mindId, each.title, t)}
        onOpen={() => showWaitingChanges(each.mindId)}
      />
    )),
    ...made.map((each) => (
      <Naming
        key={`made-${each.mindId}`}
        said={(title) => t("noteAsk.done.wrote", { title })}
        title={liveMindTitle(minds, each.mindId, each.title, t)}
        onOpen={() => openNote(each.mindId)}
      />
    )),
  ];
  return (
    <span data-testid="note-ask-facts" className="note-ask-pill-text note-ask-pill-reply">
      {did.length > 0
        ? did.flatMap((each, at) => (at === 0 ? [each] : [" ", each]))
        : t("noteAsk.done.nothing", { agent: ask.agent })}
    </span>
  );
}

/** Seconds since `startedAt`, counting each second while `counting`. */
function useSeconds(startedAt: string | null, counting: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!counting) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [counting]);
  return startedAt === null ? 0 : Math.max(0, Math.floor((now - Date.parse(startedAt)) / 1000));
}

/**
 * The one line above a Note's input (#3677), as the User's AI app shows it: while a request runs, a
 * small line in the middle of what the AI is doing, in its own words where it wrote some, and the
 * seconds since the request; when it ends, a line as wide as the input of its reply's first words,
 * with the one thing to do next at its end. Pressed, the reply opens in the conversation.
 */
export function NoteAskPill({
  ask,
  mindId,
  editor,
  onOpen,
}: {
  ask: NoteAsk;
  mindId: string;
  editor: Editor;
  onOpen(): void;
}) {
  const t = useT();
  const working = ask.state === "working";
  const seconds = useSeconds(ask.startedAt, working);
  const [question] = ask.questions;
  const announce = useAnnounce(question, ask.agent);
  // Undone, the change the line reports is no longer in the Note: the line goes, and the
  // conversation keeps the reply.
  const undone = useAskedState(ask.turnId ?? "", ask.mindId) === "undone";
  useEffect(() => {
    if (undone && (ask.state === "landed" || ask.state === "stopped")) {
      clearNoteAsk(ask.conversationId, ask.mindId, ask.pairingId, { force: true });
    }
  }, [undone, ask.state, ask.conversationId, ask.mindId, ask.pairingId]);
  if (working && question) {
    return (
      <div
        data-testid="note-ask-pill"
        data-state="waiting"
        role="status"
        aria-live="polite"
        className="note-ask-pill own-ask-pill"
      >
        <WaitingLine
          seconds={seconds >= SECONDS_FROM ? t("noteAsk.seconds", { count: seconds }) : null}
          announce={announce}
        />
      </div>
    );
  }
  if (working) {
    return (
      <div
        data-testid="note-ask-pill"
        data-state="working"
        role="status"
        aria-live="polite"
        className="note-ask-pill"
      >
        <span aria-hidden="true" className="note-ask-dots">
          <span />
          <span />
          <span />
        </span>
        {!ask.quiet &&
        ask.doing?.kind === "call" &&
        ask.doing.tool === "read_passages" &&
        ask.doing.readBatch &&
        ask.doing.count <= ask.doing.readBatch.total ? (
          <ReadLabel
            batch={ask.doing.readBatch}
            kind="doing"
            className="note-ask-pill-text"
            testId="note-ask-pill-text"
          />
        ) : (
          <span data-testid="note-ask-pill-text" className="note-ask-pill-text">
            {doingOf(ask, t)}
          </span>
        )}
        {seconds >= SECONDS_FROM && (
          <span data-testid="note-ask-seconds" className="note-ask-pill-time">
            {t("noteAsk.seconds", { count: seconds })}
          </span>
        )}
      </div>
    );
  }
  if (ask.state === "failed") {
    return (
      <div data-testid="note-ask-pill" data-state="failed" className="note-ask-pill note-ask-end">
        <FailureLine ask={ask} mindId={mindId} className="note-ask-problem-line" />
      </div>
    );
  }
  // Its last words say what it would do, which it didn't: the line says that.
  const words = ask.endedAtAsk
    ? t("ownAsk.endedAtAsk", { agent: ask.agent })
    : (keptLine(t, ask.problem, ask.agent) ?? firstWordsOf(ask.newest ?? ask.reply));
  return (
    <div data-testid="note-ask-pill" data-state="landed" className="note-ask-pill note-ask-end">
      {words === "" ? (
        <Facts ask={ask} mindId={mindId} />
      ) : (
        <button
          type="button"
          data-testid="note-ask-pill-open"
          // It goes as the conversation opens: a press never leaves the focus on it.
          onMouseDown={(event) => event.preventDefault()}
          onClick={onOpen}
          className="note-ask-pill-text note-ask-pill-reply"
        >
          {words}
        </button>
      )}
      <EndAction ask={ask} mindId={mindId} editor={editor} named={words === ""} onOpen={onOpen} />
    </div>
  );
}

/**
 * Why a request that landed its work stopped before it ended by itself, and that the work stays
 * (#3955); null for one that ended by itself, and for a stop that has a line of its own.
 */
export const keptLine = (
  t: Translate,
  problem: NoteTurnProblem | null,
  agent: string,
): string | null =>
  problem === null || problem === "background-stopped" || problem === "stalled"
    ? null
    : t("noteAsk.kept", { why: t(`noteAsk.problem.${problem}`, { agent, found: "", lowest: "" }) });

export function OtherNoteActivityLine({
  notice,
  mindId,
  editor,
}: {
  notice: NoteUnseenTurn;
  mindId: string;
  editor: Editor;
}) {
  const t = useT();
  const minds = useAppStore((state) => state.minds);
  const ask = askFromUnseenTurn(notice);
  const noteTitle = liveMindTitle(minds, notice.mindId, notice.mindTitle, t);
  const words = ask.endedAtAsk
    ? t("ownAsk.endedAtAsk", { agent: ask.agent })
    : (keptLine(t, ask.problem, ask.agent) ?? firstWordsOf(ask.newest ?? ask.reply));
  const openTarget = () => openOtherNoteNotice(notice);
  return (
    <div data-testid="note-ask-other-note" data-state={ask.state} className="note-ask-other-note">
      <button
        type="button"
        data-testid="note-ask-other-note-name"
        title={t("noteAsk.open", { title: noteTitle })}
        onMouseDown={(event) => event.preventDefault()}
        onClick={openTarget}
        className="note-ask-other-note-name"
      >
        <MindLineIcon className="note-ask-chip-icon" aria-hidden="true" />
        <span className="truncate">{noteTitle}</span>
      </button>
      <span aria-hidden="true" className="note-ask-other-note-sep">
        ·
      </span>
      {ask.state === "failed" ? (
        <FailureLine ask={ask} mindId={ask.mindId} className="note-ask-other-note-detail" />
      ) : (
        <>
          {words === "" ? (
            <Facts ask={ask} mindId={mindId} />
          ) : (
            <button
              type="button"
              data-testid="note-ask-other-note-reply"
              onMouseDown={(event) => event.preventDefault()}
              onClick={openTarget}
              className="note-ask-pill-text note-ask-pill-reply"
            >
              {words}
            </button>
          )}
          <EndAction
            ask={ask}
            mindId={mindId}
            editor={editor}
            named={words === ""}
            onOpen={openTarget}
            onActed={() => dismissOtherNoteNotice(notice)}
          />
        </>
      )}
      <button
        type="button"
        data-testid="note-ask-other-note-dismiss"
        aria-label={t("error.dismiss")}
        title={t("error.dismiss")}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => dismissOtherNoteNotice(notice)}
        className="note-ask-other-note-dismiss"
      >
        <CloseLineIcon />
      </button>
    </div>
  );
}

export function failureProblemText(
  t: Translate,
  language: "en" | "zh-CN",
  ask: Pick<NoteAsk, "problem" | "agent" | "limit" | "versions">,
): string {
  if (ask.problem === "read-only") return t("noteAsk.readOnly", { agent: ask.agent });
  if (ask.problem === "plan-limit") {
    const limitBase =
      ask.limit?.kind === "plan"
        ? t("noteAsk.problem.planLimit.plan", { agent: ask.agent })
        : ask.limit?.kind === "key"
          ? t("noteAsk.problem.planLimit.key", { agent: ask.agent })
          : t("noteAsk.problem.plan-limit", { agent: ask.agent });
    const resetSuffix =
      ask.limit?.resetsAt && !Number.isNaN(Date.parse(ask.limit.resetsAt))
        ? `${language === "zh-CN" ? "" : " "}${t(
            daysAfter(ask.limit.resetsAt) === 0
              ? "noteAsk.problem.planLimit.resetsAt"
              : "noteAsk.problem.planLimit.resetsOn",
            { time: formatResetTime(ask.limit.resetsAt, language) },
          )}`
        : "";
    return `${limitBase}${resetSuffix}`;
  }
  return t(`noteAsk.problem.${ask.problem ?? "failed"}`, {
    agent: ask.agent,
    found: ask.versions?.found ?? "",
    lowest: ask.versions?.lowest ?? "",
  });
}

/**
 * Why a request failed, in one line that wraps, with the one thing to do when there is one. In a
 * turn of the conversation, `turn` is that turn's record: the line is part of it, read out only as
 * a status, and what Allow sends again comes from it where this window didn't send the request.
 */
export function FailureLine({
  ask,
  mindId,
  className,
  turn,
}: {
  ask: NoteAsk;
  mindId: string;
  className: string;
  turn?: { request: string; quote: string };
}) {
  const t = useT();
  const language = useLanguage();
  const readOnly = ask.problem === "read-only";
  const planLimit = ask.problem === "plan-limit";
  const again = ask.turnId !== null && sendsAgain(ask.problem) ? askedAgain(ask, turn) : null;
  const retryMindId = ask.mindId || mindId;
  const noteAgents = useAgentsToAsk(retryMindId);
  const allAgents = useAgentsToAsk(null);
  const pairing =
    noteAgents.find((each) => each.id === ask.pairingId) ??
    allAgents.find((each) => each.id === ask.pairingId);
  const client = ask.client ?? pairing?.client;
  const tryAgainAction: ProblemAction | undefined = again
    ? {
        label: t("noteAsk.tryAgain"),
        testId: "note-ask-try-again",
        onClick: () =>
          void askAgainInNote(retryMindId, again, ask.conversationId).catch(
            useAppStore.getState().reportError,
          ),
      }
    : undefined;
  const switchAiAction: ProblemAction = {
    label: t("noteAsk.switchAi"),
    testId: "note-ask-settings-ai",
    onClick: () => useAppStore.getState().openSettings("ai"),
  };
  const action: ProblemAction | undefined = readOnly
    ? {
        label: t("noteAsk.allow"),
        testId: "note-ask-allow",
        onClick: () =>
          void allowAndAskAgain(retryMindId, ask.conversationId, turn, ask.pairingId).catch(
            useAppStore.getState().reportError,
          ),
      }
    : ask.problem === "signed-out" && client === "claude-code"
      ? {
          label: t("noteAsk.signIn"),
          testId: "note-ask-sign-in",
          onClick: () => void openClaudeCodeSignIn(),
        }
      : planLimit
        ? switchAiAction
        : tryAgainAction;
  const also: ProblemAction | undefined = planLimit ? tryAgainAction : undefined;
  return (
    <ProblemLine
      testId="note-ask-problem"
      role={readOnly || turn ? "status" : "alert"}
      className={className}
      action={action}
      also={also}
    >
      {failureProblemText(t, language, ask)}
    </ProblemLine>
  );
}

/**
 * The one thing to do next, at the line's end: Accept all while its changes wait in the Note; else
 * open the Note it wrote, or left changes waiting in, unless the line names it already; else Undo,
 * while what it changed here can still be undone, with the Note's Check beside it (#3794), where
 * the User is looking. In a meeting's My notes, which hides the AI's
 * lines, the change is in Notes, and the one thing is to show it there (#3762).
 */
export function EndAction({
  ask,
  mindId,
  editor,
  named,
  onOpen,
  onActed,
}: {
  ask: NoteAsk;
  mindId: string;
  editor: Editor;
  named: boolean;
  onOpen?: () => void;
  onActed?: () => void;
}) {
  const t = useT();
  const minds = useAppStore((state) => state.minds);
  const waiting = useWaitingInNote(editor);
  const sameNote = ask.mindId === mindId;
  const undoable = useAskedState(ask.turnId ?? "", mindId) === "can-undo";
  const tabId = useTabPlace()?.tabId;
  const inMyNotes = useMeetingNoteView(tabId, mindId) === "mine";
  // A reply about a Note that is not in front offers a way to open that Note, never Undo or
  // Accept all: a press never accepts or undoes changes in a Note out of sight (#3731).
  if (!sameNote) {
    const targetMind = minds.find((each) => each.id === ask.mindId);
    const waitingTarget = ask.waiting.find((each) => each.mindId === ask.mindId);
    if (targetMind && (ask.changed > 0 || waitingTarget)) {
      const targetTitle = mindName(targetMind) || t("mind.untitled");
      return (
        <button
          type="button"
          data-testid="note-ask-open"
          onClick={() => {
            onActed?.();
            if (waitingTarget) showWaitingChanges(ask.mindId);
            else openNote(ask.mindId);
          }}
          className="note-ask-pill-action note-ask-pill-open-note"
        >
          {t("noteAsk.open", { title: targetTitle })}
        </button>
      );
    }
    const { made, waiting: elsewhere } = elsewhereOf(ask, mindId);
    const [wrote] = made;
    const [left] = elsewhere;
    const other = named
      ? undefined
      : wrote
        ? { ...wrote, waits: false }
        : left && { ...left, waits: true };
    if (!other) return null;
    return (
      <button
        type="button"
        data-testid="note-ask-open"
        onClick={() => {
          onActed?.();
          if (other.waits) showWaitingChanges(other.mindId);
          else openNote(other.mindId);
        }}
        className="note-ask-pill-action note-ask-pill-open-note"
      >
        {t("noteAsk.open", { title: liveMindTitle(minds, other.mindId, other.title, t) })}
      </button>
    );
  }
  if (waiting > 0) {
    return (
      <button
        type="button"
        data-testid="note-ask-accept-all"
        onClick={() => resolveProposalsIn(editor, mindId, "all", "accept")}
        className="note-ask-pill-action"
      >
        {t("proposal.acceptAll")}
      </button>
    );
  }
  const { made, waiting: elsewhere } = elsewhereOf(ask, mindId);
  const [wrote] = made;
  const [left] = elsewhere;
  const other = named
    ? undefined
    : wrote
      ? { ...wrote, waits: false }
      : left && { ...left, waits: true };
  if (other) {
    return (
      <button
        type="button"
        data-testid="note-ask-open"
        onClick={() => (other.waits ? showWaitingChanges(other.mindId) : openNote(other.mindId))}
        className="note-ask-pill-action note-ask-pill-open-note"
      >
        {t("noteAsk.open", { title: liveMindTitle(minds, other.mindId, other.title, t) })}
      </button>
    );
  }
  if (!undoable || ask.turnId === null) {
    // Only on the folded foot line (`onOpen` present): the opened reply already places Check beside
    // "Put it in the Note" in its own footer (`NoteColumn.tsx`).
    if (
      onOpen &&
      ask.turnId !== null &&
      ask.changed === 0 &&
      ask.citations.length > 0 &&
      ask.reply.trim() !== ""
    ) {
      return (
        <ReplyCheckButton
          turnId={ask.turnId}
          mindId={mindId}
          pairingId={ask.pairingId}
          reply={ask.reply}
          citations={ask.citations}
          checkDoc={ask.checkDoc}
          place="line"
          onOpenReply={onOpen}
        />
      );
    }
    return null;
  }
  const { turnId } = ask;
  if (inMyNotes && tabId) {
    return (
      <button
        type="button"
        data-testid="note-ask-show-in-notes"
        onClick={() => showMeetingNoteView(tabId, mindId, "notes")}
        className="note-ask-pill-action"
      >
        {t("noteAsk.showInNotes")}
      </button>
    );
  }
  // The finished change is said once, here: the page draws no line of its own (#3762). The Check
  // comes before Undo: it shows once the Note's sentences are counted, a moment after the line, and
  // there it takes the room of the words before it, never moving Undo from under the pointer.
  return (
    <>
      <CheckOnLine mindId={mindId} />
      <button
        type="button"
        data-testid="note-ask-undo"
        onClick={() => undoAsked(turnId, mindId)}
        className="note-ask-pill-action"
      >
        {t("edit.applied.undo")}
      </button>
    </>
  );
}
