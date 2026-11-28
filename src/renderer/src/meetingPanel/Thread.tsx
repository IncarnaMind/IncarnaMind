import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Meeting, MeetingHelp } from "../../../core/api";
import { withFigureText } from "../../../shared/figureMarkers";
import { MEETING_PANEL_BRIDGE_KEY } from "../../../shared/meetingPanel";
import { ChevronRightLineIcon } from "../components/icons";
import {
  HelpHeading,
  HelpOutline,
  HelpSuggestion,
  useHelpAnswer,
} from "../components/meetings/HelpSuggestion";
import { ReadinessExplanation } from "../components/providers/ChatReadinessNotice";
import { core } from "../core";
import { errorMessage } from "../errors";
import { helpItems, helpToKeep, piecesText } from "../helpReply";
import { translateNow, useT } from "../i18n";
import { addHelpToNotes, askHelp, askQuestion, helpAsked, useMeetingHelp } from "../meetingHelp";
import { clockTime } from "../meetingTime";
import { noModelSetUp } from "../noModelSetUp";
import { useAppStore } from "../store";

const bridge = () => window[MEETING_PANEL_BRIDGE_KEY];

/** How long a suggestion's "Added to note" stays, with its Undo. */
const ADDED_MS = 6000;

/**
 * What a reply's Add to note added: its Undo offered, or on its way (`undoing`), when neither Add
 * to note nor another Undo is, so an add made then can't be left without its own Undo.
 */
interface Added {
  blockIds: readonly string[];
  undoing: boolean;
}
/** The earlier items shown as lines before "Show earlier". */
const EARLIER_SHOWN = 3;
/** How near the foot the thread counts as at its foot, in px. */
const AT_FOOT = 4;

/** Whether the pointer is over the panel, which is its whole window, as its moves last said. */
function usePointed(): { hovered: boolean; ref: RefObject<boolean> } {
  const ref = useRef(false);
  const [hovered, setHovered] = useState(false);
  useEffect(() => {
    const page = document.documentElement;
    const on = () => {
      if (ref.current) return;
      ref.current = true;
      setHovered(true);
    };
    const off = () => {
      if (!ref.current) return;
      ref.current = false;
      setHovered(false);
    };
    page.addEventListener("pointermove", on);
    page.addEventListener("pointerenter", on);
    page.addEventListener("pointerleave", off);
    return () => {
      page.removeEventListener("pointermove", on);
      page.removeEventListener("pointerenter", on);
      page.removeEventListener("pointerleave", off);
    };
  }, []);
  return { hovered, ref };
}

/**
 * Scrolls the thread so the newest item's foot is in view, never past its top: a reply taller than
 * the thread is read from its start. The thread alone scrolls, never the page around it, whose top
 * is where the window is anchored.
 */
function reveal(box: HTMLElement | null, item: HTMLElement | null): void {
  if (!box || !item) return;
  const within = box.getBoundingClientRect();
  const at = item.getBoundingClientRect();
  if (at.top < within.top) box.scrollTop -= within.top - at.top;
  else if (at.bottom > within.bottom)
    box.scrollTop += Math.min(at.bottom - within.bottom, at.top - within.top);
}

const retry = (meeting: Meeting, help: Pick<MeetingHelp, "kind" | "question">) =>
  void (help.kind === "question"
    ? askQuestion(meeting, help.question ?? "")
    : askHelp(meeting, help.kind));

/**
 * The Meeting's help in the panel (#2925), oldest first, as its conversation in the assistant
 * holds it: a button's under its name, a typed question as the question. The newest shows whole,
 * or the one the User opened, which closes the one open before; each other is one line with its
 * time, what was asked and the start of its reply: the three before the newest, then "Show
 * earlier". A pinned one stays whole. A new ask opens below and comes into view; the thread
 * follows a reply as it grows, its start kept in view, and never by itself while the pointer is on
 * the panel.
 */
export function Thread({
  meeting,
  pinned,
  onPin,
}: {
  meeting: Meeting;
  pinned: readonly string[];
  onPin(help: MeetingHelp): void;
}) {
  const t = useT();
  const pending = useMeetingHelp((state) => state.pending[meeting.id]);
  const askedHere = useMeetingHelp((state) => state.asked[meeting.id] ?? 0);
  const blocked = useMeetingHelp((state) => state.blocked[meeting.id]);
  const { helps } = meeting;
  const [opened, setOpened] = useState<string | null>(null);
  const [everything, setEverything] = useState(false);
  const [heldFrom, setHeldFrom] = useState<number | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const newest = useRef<HTMLDivElement>(null);
  const atFoot = useRef(true);
  const pointed = usePointed();
  // Kept here, by Answer, so a reply closed to its line and opened again within its time still
  // offers Undo for what it added.
  const [added, setAdded] = useState<ReadonlyMap<string, Added>>(new Map());
  const addedTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const timers = addedTimers.current;
    return () => {
      for (const timer of timers.values()) clearTimeout(timer);
    };
  }, []);
  const markAdded = (answerId: string, state: Added | null) => {
    clearTimeout(addedTimers.current.get(answerId));
    addedTimers.current.delete(answerId);
    setAdded((now) => {
      const next = new Map(now);
      if (state) next.set(answerId, state);
      else next.delete(answerId);
      return next;
    });
    if (state && !state.undoing) {
      addedTimers.current.set(
        answerId,
        setTimeout(() => markAdded(answerId, null), ADDED_MS),
      );
    }
  };

  const last = pending || blocked ? undefined : helps.at(-1);
  // The new help may arrive before its press resolves. Its outline already occupies its row.
  const earlier = pending?.earlier ?? (last ? helps.slice(0, -1) : helps);
  const baseStart = everything ? 0 : Math.max(0, earlier.length - EARLIER_SHOWN);
  const start = heldFrom === null ? baseStart : Math.min(heldFrom, baseStart);
  const lastId = helps.at(-1)?.answerId ?? null;
  const hasPending = Boolean(pending);

  // A new ask opens: one made here, which comes into view, or one from the app's window, which
  // does when the pointer isn't on the panel. When the pointer hovers over the panel, an ask from
  // outside keeps what the User is reading open in place without unmounting it or shifting
  // anything above it (#2925). Adjusted during render so the hovered Suggestion never unmounts.
  const [prev, setPrev] = useState({
    count: helps.length,
    askedHere,
    lastId,
    start,
    awaiting: 0,
    hasPending,
  });
  const [revealed, setRevealed] = useState(0);
  if (
    prev.count !== helps.length ||
    prev.askedHere !== askedHere ||
    prev.lastId !== lastId ||
    prev.start !== start ||
    prev.hasPending !== hasPending
  ) {
    const here = askedHere - prev.askedHere;
    const grew = Math.max(0, helps.length - prev.count);
    const settled = Math.min(grew, prev.awaiting + here);
    // An ask that won't bring a help (it couldn't be asked, or the call stopped) awaits nothing.
    const nextAwaiting = hasPending ? prev.awaiting + here - settled : 0;
    const elsewhere = grew - settled;
    const holdHover = here === 0 && elsewhere > 0 && pointed.hovered && prev.lastId !== null;
    const nextStart = holdHover
      ? Math.min(prev.start, start)
      : here > 0 || elsewhere > 0
        ? baseStart
        : start;
    setPrev({
      count: helps.length,
      askedHere,
      lastId,
      start: nextStart,
      awaiting: nextAwaiting,
      hasPending,
    });
    if (here > 0 || elsewhere > 0) {
      if (holdHover) {
        setOpened((now) => now ?? prev.lastId);
        setHeldFrom((now) => now ?? prev.start);
      } else {
        setOpened(null);
        setHeldFrom(null);
        setRevealed((now) => now + 1);
      }
    }
  }

  useLayoutEffect(() => {
    if (revealed > 0) reveal(scroller.current, newest.current);
  }, [revealed]);

  const empty = helps.length === 0 && !pending && !blocked;
  useEffect(() => {
    const box = scroller.current;
    const inner = content.current;
    if (empty || !box || !inner) return;
    const follow = () => {
      if (atFoot.current && !pointed.ref.current) reveal(box, newest.current);
    };
    const observer = new ResizeObserver(follow);
    observer.observe(inner);
    return () => observer.disconnect();
  }, [empty, pointed.ref]);

  const isOpen = (help: MeetingHelp) =>
    pinned.includes(help.answerId) || (opened === null ? help === last : opened === help.answerId);
  const kept = earlier.slice(start);
  const shown = earlier.filter((help) => kept.includes(help) || isOpen(help));
  const hidden = earlier.length - shown.length;
  const visible = last ? [...shown, last] : shown;
  const item = (help: MeetingHelp, at: "newest" | "earlier") =>
    isOpen(help) ? (
      <Suggestion
        key={help.answerId}
        meeting={meeting}
        help={help}
        pinned={pinned.includes(help.answerId)}
        onPin={onPin}
        added={added.get(help.answerId) ?? null}
        onAdded={(state) => markAdded(help.answerId, state)}
        holder={at === "newest" ? newest : undefined}
      />
    ) : (
      <EarlierLine
        key={help.answerId}
        help={help}
        holder={at === "newest" ? newest : undefined}
        onOpen={() => {
          setOpened(help === last ? null : help.answerId);
          setHeldFrom(null);
        }}
      />
    );
  if (empty) return null;
  return (
    <div
      ref={scroller}
      data-testid="help-thread"
      onScroll={(event) => {
        const box = event.currentTarget;
        atFoot.current = box.scrollHeight - box.scrollTop - box.clientHeight <= AT_FOOT;
      }}
      className="panel-thread"
    >
      <div ref={content} className="panel-thread-items">
        {hidden > 0 && (
          <button
            type="button"
            data-testid="help-show-earlier"
            onClick={() => {
              setEverything(true);
              setHeldFrom(null);
            }}
            className="help-show-earlier"
          >
            {t("meetings.help.earlier", { count: hidden })}
          </button>
        )}
        {visible.map((help) => item(help, help === last ? "newest" : "earlier"))}
        {pending && (
          <div ref={newest} className="panel-suggestion" data-testid="help-pending">
            <HelpHeading asked={pending} />
            <HelpOutline count={2} />
          </div>
        )}
        {blocked && (
          <div ref={newest} className="panel-suggestion">
            {"readiness" in blocked ? (
              <p data-testid="help-set-up" className="panel-line">
                {blocked.readiness.reason === "no-provider" ? (
                  t("meetings.help.needsAi")
                ) : (
                  <ReadinessExplanation readiness={blocked.readiness} inLine />
                )}
                <span aria-hidden="true"> · </span>
                <button type="button" onClick={() => bridge().setUp()} className="panel-link">
                  {t(
                    blocked.readiness.reason === "no-provider"
                      ? "agents.install.connectYourAi"
                      : "providers.readiness.setUp",
                  )}
                </button>
              </p>
            ) : (
              <p role="alert" data-testid="help-problem" className="panel-line">
                {blocked.message}
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * An earlier item as one line: "12:04 · Answer their question · “Yes, SSO is included…”", an
 * option to say in quotation marks. A click opens it.
 */
function EarlierLine({
  help,
  holder,
  onOpen,
}: {
  help: MeetingHelp;
  holder: RefObject<HTMLDivElement | null> | undefined;
  onOpen(): void;
}) {
  const t = useT();
  const answer = useHelpAnswer(help);
  // Read as its reply is drawn: a figure's own words written in, so a word before it isn't doubled.
  const text =
    answer &&
    withFigureText(
      answer.text,
      (marker) => answer.figures.find((each) => each.marker === marker) ?? null,
    );
  const first = answer && text !== null ? helpItems({ ...answer, text }, help.kind)[0] : undefined;
  const start = answer && first ? piecesText(first.lead, answer.figures) : "";
  const said = first?.said === true;
  return (
    <div ref={holder} className="help-earlier-row">
      <button
        type="button"
        data-testid="help-earlier"
        data-kind={help.kind}
        aria-expanded={false}
        onClick={onOpen}
        className="help-earlier"
      >
        <ChevronRightLineIcon aria-hidden="true" className="shrink-0" />
        <span className="help-earlier-time">{clockTime(help.atMs)}</span>
        <span aria-hidden="true">·</span>
        <b className="help-earlier-asked">{helpAsked(help, t)}</b>
        {start && (
          <>
            <span aria-hidden="true">·</span>
            <span data-testid="help-earlier-start" className="help-earlier-start">
              {said ? `“${start}”` : start}
            </span>
          </>
        )}
      </button>
    </div>
  );
}

/**
 * An item shown whole: its reply, Pin, Add to note and, for a typed question, Open in assistant,
 * which goes on with it in the app's window.
 */
function Suggestion({
  meeting,
  help,
  pinned,
  onPin,
  added,
  onAdded,
  holder,
}: {
  meeting: Meeting;
  help: MeetingHelp;
  pinned: boolean;
  onPin(help: MeetingHelp): void;
  /** What its Add to note added, while its Undo is offered or on its way; null: none. */
  added: Added | null;
  onAdded(state: Added | null): void;
  holder?: RefObject<HTMLDivElement | null> | undefined;
}) {
  const t = useT();
  const usesExternalAI = useAppStore((state) => !!state.settings?.device.meetingCallHelpAgentId);
  const answer = useHelpAnswer(help);
  // With no model, the answer came from the User's own AI, and the assistant isn't shown (#3612).
  const opens = useAppStore((state) => !noModelSetUp(state.chatReadiness));
  const [problem, setProblem] = useState<string | null>(null);
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  // Closed or gone before Add to note or its Undo ends: its failure is still told.
  const failed = (error: unknown) => {
    if (shown.current) setProblem(errorMessage(error, translateNow));
    else useAppStore.getState().reportError(error);
  };
  if (!answer) {
    return (
      <div ref={holder} className="panel-suggestion">
        <HelpHeading asked={help} heard={help.heard} />
        <HelpOutline count={2} />
      </div>
    );
  }
  const keeps = helpToKeep(answer, help.kind);
  const addToNotes = async () => {
    setProblem(null);
    try {
      const { blockIds } = await addHelpToNotes(meeting, help);
      onAdded({ blockIds, undoing: false });
    } catch (error) {
      failed(error);
    }
  };
  const undoAdd = ({ blockIds }: Added) => {
    onAdded({ blockIds, undoing: true });
    core.undoAddToNote({ mindId: meeting.mindId, blockIds: [...blockIds] }).then(
      () => onAdded(null),
      (error: unknown) => {
        // Not taken out: its Undo stays, to try again.
        onAdded({ blockIds, undoing: false });
        failed(error);
      },
    );
  };
  const typed = help.kind === "question";
  const openable = typed && opens;
  return (
    <div ref={holder} className="panel-suggestion" data-pinned={pinned}>
      <HelpSuggestion help={help} answer={answer} onRetry={() => retry(meeting, help)} />
      {typed &&
        help.question &&
        meeting.screen?.state === "reading" &&
        answer.status === "done" &&
        !usesExternalAI &&
        !answer.steps?.meetingHelpAgent &&
        (!answer.steps?.sent?.sharedScreen || answer.steps.sent.sharedScreen === "text") &&
        !help.question.includes(t("meetings.screen.look")) && (
          <button
            className="panel-link"
            type="button"
            onClick={() =>
              void askQuestion(meeting, `${help.question} ${t("meetings.screen.look")}.`)
            }
          >
            {t("meetings.screen.look")}
          </button>
        )}
      {(keeps || pinned || openable) && answer.status !== "streaming" && (
        <div className="panel-actions">
          {(keeps || pinned) && (
            <button
              type="button"
              data-testid="help-pin"
              aria-pressed={pinned}
              onClick={() => onPin(help)}
              className="panel-ghost"
            >
              {t(pinned ? "meetings.help.unpin" : "meetings.help.pin")}
            </button>
          )}
          {keeps &&
            (added ? (
              <p role="status" data-testid="help-added" className="panel-line">
                {t("meetings.help.added")}
                <span aria-hidden="true"> · </span>
                <button
                  type="button"
                  disabled={added.undoing}
                  onClick={() => undoAdd(added)}
                  className="panel-link"
                >
                  {t("move.undo")}
                </button>
              </p>
            ) : (
              <button
                type="button"
                data-testid="help-add"
                onClick={() => void addToNotes()}
                className="panel-ghost"
              >
                {t("meetings.help.addToNotes")}
              </button>
            ))}
          {openable && (
            <button
              type="button"
              data-testid="help-open-assistant"
              onClick={() =>
                bridge().openInAssistant({
                  conversationId: help.conversationId,
                  answerId: help.answerId,
                })
              }
              className="panel-ghost panel-actions-end"
            >
              {t("meetings.help.openInAssistant")}
            </button>
          )}
        </div>
      )}
      {problem && (
        <p role="alert" className="panel-line">
          {problem}
        </p>
      )}
    </div>
  );
}
