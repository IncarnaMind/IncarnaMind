import { meetingTimeAt } from "../../shared/blockTimes";
import { silentLogger } from "../activityLog";
import { assembleLiveTranscript } from "../answers/liveTranscript";
import type { AddedToNote, Meeting, OpenAtLogin } from "../api";
import { InvalidInputError } from "../errors";
import { createMeetingOffers, offerAllowed } from "../meetings/offers";
import { isBehind, LIVE_TRANSCRIPT_WAIT_MS } from "./helpers";
import type { Stage26 } from "./setupMeetingFill";

export function setupMeetingOffers(ctx: Stage26) {
  const {
    adapters,
    bind,
    calendars,
    documents,
    events,
    extracted,
    late,
    layouts,
    liveDocument,
    meetingFill,
    meetings,
    noteAdding,
    now,
    screens,
    settings,
    transcripts,
  } = ctx;
  /**
   * The line typed in the call-help panel's field and not sent, by Meeting (#2925): in memory only,
   * as the User's half-typed text, so the panel going or the recording stopping never drops it.
   */
  const quickNoteDrafts = new Map<string, { text: string; atMs: number | null }>();
  const linesOf = (text: unknown): string[] =>
    typeof text === "string"
      ? text
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean)
      : [];
  const noteTimeOf = (atMs: unknown): number | null => {
    if (atMs === null) return null;
    if (typeof atMs !== "number" || !Number.isFinite(atMs) || atMs < 0) {
      throw new InvalidInputError({ key: "error.meeting.quickNoteTime" });
    }
    return atMs;
  };
  const recordsOrPaused = (meeting: Meeting) =>
    meeting.status === "recording" || meeting.status === "paused";
  /** A quick note's lines at the end of a live Meeting's Note, its time capped at the Meeting's now. */
  const writeQuickNote = (meeting: Meeting, lines: readonly string[], atMs: number | null) => {
    const time = atMs === null ? null : Math.min(atMs, meetingTimeAt(meeting, Date.parse(now())));
    const added = noteAdding.addLines(meeting.mindId, lines, time);
    // Forgotten only once it is in: a Note that refused it leaves it for the next try.
    quickNoteDrafts.delete(meeting.id);
    return added;
  };
  /** The Meeting's unsent line, if it has one, into its Note as a quick note; null with none. */
  const addQuickNoteDraft = (meetingId: string): AddedToNote | null => {
    const draft = quickNoteDrafts.get(meetingId);
    if (!draft) return null;
    const meeting = meetings.get(meetingId);
    if (recordsOrPaused(meeting)) return writeQuickNote(meeting, linesOf(draft.text), draft.atMs);
    quickNoteDrafts.delete(meetingId);
    return null;
  };
  /** Before a recording ends: a Note that can't take the line doesn't keep the Meeting from stopping. */
  const keepUnsentLine = (meetingId: string) => {
    try {
      addQuickNoteDraft(meetingId);
    } catch (error) {
      (adapters.log ?? silentLogger).warn("meeting.quickNoteDraftLost", {
        meetingId,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  };
  /**
   * Stop: a line left unsent in the call-help panel goes into the Note first, then the notes wait
   * for the Transcript, and are filled in from it (#142).
   */
  const stopMeeting = (meetingId: unknown): Meeting => {
    if (typeof meetingId === "string") keepUnsentLine(meetingId);
    const stopped = meetings.stop(meetingId);
    meetingFill.stopped(stopped.id);
    return meetings.get(stopped.id);
  };
  bind({ stopMeeting });
  /** Resume, after a pause or after Stop (#3762): what that Stop began for the notes stops. */
  const resumeMeeting = (meetingId: unknown): Meeting => {
    const afterStop = meetings.get(meetingId).status === "stopped";
    const resumed = meetings.resume(meetingId);
    if (!afterStop) return resumed;
    meetingFill.resumed(resumed.id);
    return meetings.get(resumed.id);
  };
  const isLive = (meeting: Meeting) =>
    meeting.status === "recording" || meeting.status === "paused";
  bind({ isLive });
  const recordOffer = (mindId?: string) => {
    const existing = mindId ? meetings.list().find((meeting) => meeting.mindId === mindId) : null;
    const meeting = existing ?? meetings.create(mindId ? { mindId } : {});
    layouts.change("main", {
      type: "open",
      item: { kind: "mind", mindId: meeting.mindId },
      where: { in: "group" },
    });
    return meetings.start({ meetingId: meeting.id }).id;
  };
  const liveCalls = (list: readonly Meeting[]) =>
    new Map(
      list
        .filter(isLive)
        .map(
          ({ id, kind, transcript }) =>
            [id, kind === "meeting" ? transcript?.documentId : null] as const,
        ),
    );
  bind({ liveMeetings: liveCalls(meetings.list()) });
  const meetingOffers = createMeetingOffers({
    watcher: adapters.callWatcher,
    watching: () => settings.get().device.callOffers && adapters.audioCapture !== undefined,
    allowed: (app) => offerAllowed(settings.get().device, { kind: "call", app }),
    calendarAllowed: () =>
      adapters.audioCapture !== undefined &&
      offerAllowed(settings.get().device, { kind: "calendar" }),
    calendarEvents: calendars.reminderEvents,
    markCalendarReminderSeen: calendars.markReminderSeen,
    busy: () => late.liveMeetings.size > 0,
    live: (meetingId) => late.liveMeetings.has(meetingId),
    record: () => recordOffer(),
    recordCalendar: (eventId) => {
      const { mindId, joinUrl } = calendars.takeReminderNotes(eventId);
      return { meetingId: recordOffer(mindId), joinUrl };
    },
    stop: (meetingId) => {
      stopMeeting(meetingId);
    },
    changed: (offers) => events.emit("meetings.offers", offers),
    newId: () => crypto.randomUUID(),
    now: () => adapters.now?.() ?? new Date(),
    log: adapters.log ?? silentLogger,
  });
  events.on("settings.changed", () => meetingOffers.refresh());
  events.on("meetings.changed", (list) => {
    bind({ liveMeetings: liveCalls(list) });
    meetingOffers.refresh();
  });
  events.on("calendarEvents.changed", () => meetingOffers.refresh());
  meetingOffers.refresh();
  const loginItemState = (): OpenAtLogin =>
    adapters.loginItem?.get() ?? { supported: false, on: false, needsApproval: false };
  bind({
    noteCallOf: (mindId) => {
      const meeting = meetings
        .list()
        .find((each) => each.kind === "meeting" && each.mindId === mindId);
      return meeting
        ? {
            live: meeting.status === "recording" || meeting.status === "paused",
            transcript: meeting.transcript?.documentId ?? null,
          }
        : null;
    },
  });
  bind({
    liveTranscriptOf: async (mindId, question) => {
      // A voice memo's speech isn't a call's: no Question listens to it (#1568).
      const meeting = meetings
        .list()
        .find(
          (each) =>
            each.kind === "meeting" &&
            each.mindId === mindId &&
            (each.status === "recording" || each.status === "paused"),
        );
      if (!meeting) return null;
      const screen = screens?.forQuestion(meeting.id, question);
      const documentId = meeting.transcript?.documentId;
      if (!documentId || !transcripts) {
        return {
          passages: [],
          behind: isBehind(meeting),
          screen,
          unconfirmed: meeting.transcript?.partials ?? [],
        };
      }
      const staleHash = await transcripts.refresh(meeting.id);
      await extracted(documentId, LIVE_TRANSCRIPT_WAIT_MS, staleHash ?? undefined);
      const now = meetings.list().find((each) => each.id === meeting.id) ?? meeting;
      return assembleLiveTranscript({
        documentId,
        staleHash,
        document: liveDocument(documentId) ?? null,
        passages: () => documents.passagesBetween(documentId, 0, Number.MAX_SAFE_INTEGER),
        pageTexts: (hash) => documents.pageTexts(documentId, hash, null, null),
        confirmedCues: () => transcripts.confirmedCues(meeting.id),
        behind: isBehind(now),
        screen,
        unconfirmed: now.transcript?.partials ?? [],
      });
    },
  });
  return {
    addQuickNoteDraft,
    isLive,
    keepUnsentLine,
    linesOf,
    loginItemState,
    meetingOffers,
    noteTimeOf,
    quickNoteDrafts,
    recordsOrPaused,
    resumeMeeting,
    stopMeeting,
    writeQuickNote,
  };
}

export type Stage27 = Stage26 & ReturnType<typeof setupMeetingOffers>;
