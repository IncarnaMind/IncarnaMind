import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { Meeting } from "../../../core/api";
import { writeClipboardText } from "../clipboard";
import { commands } from "../commands/registry";
import { useDismissOnEscape } from "../escapeDismiss";
import { useGap, useLanguage, useT } from "../i18n";
import { canKeepAudio, useAudioSaid } from "../meetingAudioWords";
import { isLive, useMeetingOf, useMeetings } from "../meetings";
import { clockTime } from "../meetingTime";
import { showMeetingNoteView, useMeetingNoteView } from "../meetingViews";
import { useRequests } from "../requests";
import { useAppStore } from "../store";
import { useAudioKeptKey } from "../transcriptionServices";
import { CaptureDetails, CaptureDetailsLine, CaptureProblem } from "./CaptureDetails";
import { CloseLineIcon, RecordingLineIcon } from "./icons";
import { MeetingBar, MeetingBarRoom } from "./MeetingBar";
import { MeetingFillLine } from "./MeetingFillLine";
import { actionParts, MetaLine } from "./MetaLine";
import { MeetingSummary } from "./meetings/MeetingSummary";
import { LineAction, ProblemLine } from "./ProblemLine";
import { TranscriptLines } from "./TranscriptLines";
import { useTabPlace } from "./tabs/tabItems";
import { buttonStyle, fieldLabelClass, inputClass } from "./ui";
import { focusPageFallback } from "./useFocusReturn";

/**
 * A Meeting's place in its Note, under the title: the start block while it is ready, and a voice
 * memo's bar while it records or is paused, its recording details (#161) opening from it; a call's
 * control stands at the Note's foot instead. Once a call stops, its summary and any problems show
 * here, and the rest is in its Transcript sheet. A stopped voice memo keeps its lines about its
 * Transcript, its note and its audio here.
 */
export function MeetingInMind({ mindId }: { mindId: string }) {
  const meeting = useMeetingOf(mindId);
  const starting = useMeetings((state) => !!meeting && state.starting[meeting.id] === true);
  const tabId = useTabPlace()?.tabId;
  const view = useMeetingNoteView(tabId, mindId);
  if (!meeting) return null;
  // A meeting's controls stand at the Note's foot (#3762): nothing above the notes.
  if (meeting.kind === "meeting" && (isLive(meeting) || starting)) return null;
  if (meeting.status === "ready" && starting) {
    return <MeetingBarRoom meeting={meeting} />;
  }
  if (meeting.status === "ready") return <MeetingStart meeting={meeting} />;
  if (isLive(meeting)) return <LiveMeetingBar meeting={meeting} />;
  if (meeting.kind === "meeting") {
    return (
      <div className="empty:hidden mb-4">
        {view === "notes" && <MeetingSummary meeting={meeting} />}
        <TranscriptLines meeting={meeting} className="" problemsOnly />
        <CaptureProblem
          meeting={meeting}
          onDetails={tabId ? () => raiseMeetingDetails(tabId, meeting) : undefined}
        />
      </div>
    );
  }
  return (
    <div className="mb-4">
      <TranscriptLines meeting={meeting} className="" />
      <MeetingFillLine meeting={meeting} />
      <CaptureProblem meeting={meeting} />
      <MeetingAudioLine meeting={meeting} />
      <CaptureDetailsLine meeting={meeting} />
      <CaptureDetails meeting={meeting} />
    </div>
  );
}

/** A call's recording details, where they are: open in its Transcript sheet, raised in this tab. */
export function raiseMeetingDetails(tabId: string, meeting: Pick<Meeting, "id" | "mindId">): void {
  useMeetings.getState().showDetails(meeting.id, true);
  showMeetingNoteView(tabId, meeting.mindId, "transcript");
}

function LiveMeetingBar({ meeting }: { meeting: Meeting }) {
  return (
    <MeetingBar meeting={meeting}>
      <CaptureProblem meeting={meeting} className="meeting-line" />
      {meeting.status === "paused" && <MeetingAudioLine meeting={meeting} />}
      <CaptureDetails meeting={meeting} />
    </MeetingBar>
  );
}

/**
 * Starting a meeting, inline in its new Mind (the canvas board
 * Final-03-MeetingStart): what is recorded, "Start recording", and the
 * reminder to tell everyone. ✕ or Esc keeps the Mind as a note.
 */
function MeetingStart({ meeting }: { meeting: Meeting }) {
  const t = useT();
  const keptKey = useAudioKeptKey();
  const keptForGood = useAppStore((state) => state.settings?.device.keepMeetingAudio === true);
  const audioId = useId();
  const canRecord = useAppStore((state) => state.settings?.meetingAudio ?? "none");
  const [systemAudio, setSystemAudio] = useState(meeting.systemAudio);
  const [copied, setCopied] = useState(false);
  const problem = useMeetings((state) => state.problems[meeting.id]);
  const { start, discard } = useMeetings.getState();
  const microphoneOnly = canRecord === "microphone";
  const recordButton = useRef<HTMLButtonElement>(null);
  const focusHere = useMeetings((state) => state.startToFocus === meeting.id);

  useEffect(() => {
    if (!focusHere) return;
    recordButton.current?.focus();
    useMeetings.setState({ startToFocus: null });
  }, [focusHere]);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  const copyNotice = async () => {
    try {
      await writeClipboardText(
        [
          t(keptForGood ? "meetings.start.noticeTextKept" : "meetings.start.noticeText"),
          t("meetings.start.noticeText.screen"),
        ].join(" "),
      );
      setCopied(true);
    } catch (error) {
      useAppStore.getState().reportError(error);
    }
  };

  return (
    <section
      data-testid="meeting-start"
      aria-label={t("meetings.start.label")}
      className="meeting-start"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.preventDefault();
        void discard(meeting.id);
      }}
    >
      <div className="flex items-start gap-3">
        <div className="w-56 max-w-full min-w-0">
          <label htmlFor={audioId} className={fieldLabelClass}>
            {t("meetings.start.audio")}
          </label>
          <select
            id={audioId}
            data-testid="meeting-start-audio"
            value={systemAudio && !microphoneOnly ? "both" : "me"}
            disabled={microphoneOnly}
            onChange={(event) => setSystemAudio(event.target.value === "both")}
            className={inputClass}
          >
            <option value="both">{t("meetings.audio.both")}</option>
            <option value="me">{t("meetings.audio.me")}</option>
          </select>
        </div>
        <button
          type="button"
          data-testid="meeting-start-dismiss"
          aria-label={t("meetings.start.dismiss")}
          title={t("meetings.start.dismiss")}
          onClick={() => void discard(meeting.id)}
          className="ml-auto inline-flex size-7 shrink-0 items-center justify-center rounded-md text-ink-meta hover:bg-chip hover:text-ink"
        >
          <CloseLineIcon />
        </button>
      </div>
      {microphoneOnly && (
        <p data-testid="meeting-start-microphone-only" className="meeting-start-note">
          {t("meetings.line.systemUnavailable")}
        </p>
      )}
      <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
        <button
          ref={recordButton}
          type="button"
          data-testid="meeting-start-record"
          onClick={() => void start(meeting.id, systemAudio && !microphoneOnly)}
          className={buttonStyle("primary", "lg")}
        >
          <RecordingLineIcon />
          {t("meetings.start.record")}
        </button>
        <div className="min-w-0 flex-1 basis-64 text-ui leading-5">
          <p className="text-ink-strong">
            {t("meetings.start.tell")}
            <span aria-hidden="true"> · </span>
            <button
              type="button"
              data-testid="meeting-start-copy-notice"
              onClick={() => void copyNotice()}
              className="text-accent underline-offset-2 hover:underline"
            >
              {t("meetings.start.copyNotice")}
            </button>
            {copied && (
              <span role="status" className="ml-2 text-ink-meta">
                {t("meetings.start.copied")}
              </span>
            )}
          </p>
          <p className="text-small leading-[18px] text-ink-meta">{t(keptKey)}</p>
        </div>
      </div>
      {problem && <ProblemLine testId="meeting-start-problem">{problem(t)}</ProblemLine>}
    </section>
  );
}

/** Puts the question about this Meeting's audio away, if it is the one being asked. */
function keepAudio(meetingId: string): void {
  const { deleteAudio, clear } = useRequests.getState();
  if (deleteAudio?.meetingId === meetingId) clear("deleteAudio");
}

/**
 * How long was recorded, how long the audio stays on this computer, and
 * "Delete audio now", which is the "meeting.deleteAudio" command, as ⌘K's
 * "Delete audio" is: it asks first, on the same line, because it can't be undone.
 * `raisedToAsk`: shown where ⌘K's question is raised (the call's sheet), which keeps a question
 * asked just before it showed.
 */
export function MeetingAudioLine({
  meeting,
  className = "",
  raisedToAsk = false,
}: {
  meeting: Meeting;
  className?: string;
  raisedToAsk?: boolean;
}) {
  const t = useT();
  const language = useLanguage();
  const gap = useGap();
  const { deleteAudio } = useMeetings.getState();
  const asked = useRequests((state) => state.deleteAudio?.meetingId === meeting.id);
  const { audio } = meeting;
  const asking = asked && audio.kept;
  const said = useAudioSaid(meeting, t, language);
  const problem = useMeetings((state) => state.audioProblems[meeting.id]);
  const confirmRef = useRef<HTMLParagraphElement>(null);
  const restoreFocusRef = useRef<{ container: HTMLElement | null; deleted: boolean } | null>(null);
  const dismissConfirm = (deleted = false) => {
    const line = confirmRef.current;
    if (line?.contains(document.activeElement)) {
      restoreFocusRef.current = {
        container:
          line.closest<HTMLElement>(
            '[data-testid="meeting-sheet-details"], [data-testid="meeting-sheet"], [data-testid="meeting-bar"]',
          ) ?? line.parentElement,
        deleted,
      };
    }
    keepAudio(meeting.id);
  };
  useLayoutEffect(() => {
    if (asking || !restoreFocusRef.current) return;
    const { container, deleted } = restoreFocusRef.current;
    restoreFocusRef.current = null;
    const active = document.activeElement;
    if (
      active &&
      active !== document.body &&
      active !== document.documentElement &&
      active.isConnected
    ) {
      return;
    }
    const target = !deleted
      ? container?.querySelector<HTMLElement>('[data-testid="meeting-audio-delete"]')
      : null;
    if (target) {
      target.focus();
      return;
    }
    const host =
      container?.closest<HTMLElement>(
        '[data-testid="meeting-sheet"], [data-testid="meeting-bar"]',
      ) ?? container;
    const fallback =
      host?.querySelector<HTMLElement>('[data-testid="meeting-details-toggle"]') ??
      host?.querySelector<HTMLElement>('[data-testid="meeting-sheet-hide"]') ??
      host?.querySelector<HTMLElement>(
        'button:not([disabled]):not([data-testid="meeting-audio-delete"])',
      ) ??
      null;
    if (fallback) fallback.focus();
    else focusPageFallback(null);
  }, [asking]);
  useDismissOnEscape(asking, () => dismissConfirm(false));
  // Asked about while this line wasn't on screen, it is a question nobody saw.
  useEffect(() => {
    if (!raisedToAsk) keepAudio(meeting.id);
  }, [meeting.id, raisedToAsk]);
  if (asking) {
    const confirmation = t(
      meeting.kind === "memo" ? "memos.audio.confirm" : "meetings.audio.confirm",
    );
    return (
      <p
        ref={confirmRef}
        role="alert"
        data-testid="meeting-audio-confirm"
        // Esc inside the question keeps the audio before anything around it folds.
        onKeyDown={(event) => {
          if (event.key !== "Escape" || event.nativeEvent.isComposing || event.defaultPrevented)
            return;
          event.preventDefault();
          dismissConfirm();
        }}
        className={`font-sans text-ui leading-5 break-words text-ink-meta ${className}`}
      >
        {confirmation}
        {gap(confirmation, t("meetings.audio.deleteConfirm"))}
        <button
          type="button"
          // biome-ignore lint/a11y/noAutofocus: the User just asked to delete: the choice is here.
          autoFocus
          data-testid="meeting-audio-delete-confirm"
          onClick={() => {
            dismissConfirm(true);
            void deleteAudio(meeting.id);
          }}
          className="rounded-sm text-ink underline underline-offset-2"
        >
          {t("meetings.audio.deleteConfirm")}
        </button>
        <span aria-hidden="true"> · </span>
        <button
          type="button"
          onClick={() => dismissConfirm(false)}
          className="rounded-sm text-accent underline-offset-2 hover:underline"
        >
          {t("meetings.audio.keep")}
        </button>
      </p>
    );
  }
  const run = (id: "meeting.keepAudio" | "meeting.deleteAudio") => () =>
    void commands.run(id, { focus: { kind: "mind", id: meeting.mindId } });
  // Until the sweep that tries again has deleted it.
  if (problem && audio.kept) {
    return (
      <ProblemLine role="alert" testId="meeting-audio-problem" className={className}>
        {problem(t)}
      </ProblemLine>
    );
  }
  return (
    <MetaLine
      role="status"
      data-testid="meeting-audio"
      className={`font-sans text-ui leading-5 break-words text-ink-meta ${className}`}
      parts={[
        meeting.status === "stopped" &&
          t("meetings.audio.recorded", { time: clockTime(meeting.recordedMs) }),
        said,
        ...actionParts([
          canKeepAudio(meeting) && (
            <LineAction
              key="keep"
              action={{
                label: t("meetings.audio.keepAudio"),
                testId: "meeting-audio-keep-for-good",
                onClick: run("meeting.keepAudio"),
              }}
            />
          ),
          audio.kept && (
            <LineAction
              key="delete"
              action={{
                label: t("meetings.audio.delete"),
                testId: "meeting-audio-delete",
                onClick: run("meeting.deleteAudio"),
              }}
            />
          ),
        ]),
      ]}
    />
  );
}
