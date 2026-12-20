import { readFile } from "node:fs/promises";
import { translate } from "../../shared/i18n";
import { helpKindsFor, helpLabel } from "../../shared/meetingHelp";
import { mindName } from "../../shared/naming";
import { silentLogger } from "../activityLog";
import type { Meeting } from "../api";
import { createCalendars } from "../calendars";
import { hashBytes } from "../documents/files";
import { readVtt } from "../documents/formats/vtt";
import { InvalidInputError, NotFoundError } from "../errors";
import { LANGUAGES } from "../language";
import { createMeetings } from "../meetings";
import { listParts, meetingFolder, sourceRecording } from "../meetings/audioFiles";
import { createNotesReady } from "../meetings/notesReady";
import { transcriptsApart } from "../meetings/oneItem";
import { createMeetingSpeakerReview } from "../meetings/speakerReview";
import { calendarTemplate, helpTemplateForWriteup } from "../meetings/writeupTemplates";
import { parseCreateMindInput } from "../minds";
import type { Stage22 } from "./setupTranscripts";

export function setupMeetings(ctx: Stage22) {
  const {
    adapters,
    background,
    bind,
    captureHealth,
    cloudTranscription,
    consent,
    dataDir,
    db,
    documents,
    embedding,
    events,
    late,
    lifetime,
    mindShown,
    minds,
    mindsChanged,
    now,
    rememberSecret,
    removeDocuments,
    removeMind,
    screens,
    secrets,
    settings,
    skills,
    startInWritingStyle,
    transcripts,
  } = ctx;
  // Meetings (#135): while audio is being captured, background model work holds back.
  let reviewMeetingChanged = () => {};
  let readingHeld = adapters.readingHeldUntil !== undefined;
  if (adapters.readingHeldUntil) {
    documents.hold(true);
    const release = () => {
      readingHeld = false;
      documents.hold(late.recording);
    };
    adapters.readingHeldUntil.then(release, (error) => {
      console.error("The test's hold on reading ended with an error:", error);
      release();
    });
  }
  const notesReady = createNotesReady({
    db,
    notifications: adapters.notifications,
    language: () => settings.get().language,
    name(mindId) {
      try {
        return mindName(minds.get(mindId));
      } catch {
        return "";
      }
    },
    meetingOf: (mindId) => late.listMeetings?.().find((each) => each.mindId === mindId),
    shown: mindShown,
    open: (mindId) => events.emit("meetings.notesShown", { mindId }),
  });
  const meetings = createMeetings({
    db,
    dataDir,
    now,
    capture: adapters.audioCapture,
    transcriptVersion: documents.currentVersion,
    writeupTemplateForMind(mindId) {
      const event = calendars.noteEvent(mindId);
      const name = event && calendarTemplate(event);
      return name
        ? (skills.list().find((skill) => skill.name === name && skill.builtIn && skill.enabled)
            ?.id ?? null)
        : null;
    },
    helpForWriteupTemplate(skillId) {
      const template = skills.list().find((skill) => skill.id === skillId && skill.meetingTemplate);
      return helpTemplateForWriteup(template?.builtIn ? template.name : null);
    },
    recorded: () => {
      if (settings.get().device.meetingNoticeAccepted) return;
      const updated = settings.update({ device: { meetingNoticeAccepted: true } });
      // Home's line offering to take notes in calls waits for this, in the window too.
      return () => events.emit("settings.changed", updated);
    },
    systemAudioByDefault: () => settings.get().device.meetingSystemAudio,
    keepAudioByDefault: () => settings.get().device.keepMeetingAudio,
    language: () => settings.get().language,
    createMind: (title, folderId) => {
      const mind = minds.create(parseCreateMindInput({ title, folderId }));
      startInWritingStyle(mind.id);
      mindsChanged();
      return mind;
    },
    mindExists: (mindId) => {
      try {
        minds.get(mindId);
        return true;
      } catch {
        return false;
      }
    },
    removeMind,
    changed: (list) => {
      reviewMeetingChanged();
      events.emit("meetings.changed", list);
    },
    level: (level) => events.emit("meetings.level", level),
    onCapturingChange: (capturing) => {
      background.setRecording(capturing);
      bind({ recording: capturing });
      documents.hold(late.recording || readingHeld);
    },
    ...(transcripts && { transcripts }),
    ...(screens && { screens }),
    health: captureHealth,
    log: adapters.log ?? silentLogger,
  });
  bind({ meetings });
  bind({ listMeetings: () => meetings.list() });
  const meetingOf = (meetingId: string): Meeting => {
    const meeting = meetings.list().find((each) => each.id === meetingId);
    if (!meeting) throw new NotFoundError({ key: "error.meeting.notFound" });
    return meeting;
  };
  bind({ meetingOf });
  bind({
    noteReadAgain: (mindId) => {
      if (!transcripts || lifetime.signal.aborted) return;
      const meeting = meetings.liveOf(mindId);
      if (meeting) transcripts.noteRead(meeting.id);
    },
  });
  // Calendars (#190): Meetings coming up, and a Note started for one.
  const googleCalendarSecret = adapters.calendarServices?.google?.clientSecret;
  if (googleCalendarSecret) rememberSecret(googleCalendarSecret);
  const calendars = createCalendars({
    db,
    now,
    clock: () => (adapters.now?.() ?? new Date()).getTime(),
    secrets,
    consent,
    localOnly: () => embedding.localOnly(),
    browser: adapters.browser,
    services: adapters.calendarServices ?? {},
    system: adapters.systemCalendar,
    fetch: adapters.calendarFetch ?? globalThis.fetch,
    ...(adapters.calendarSync?.intervalMs !== undefined && {
      intervalMs: adapters.calendarSync.intervalMs,
    }),
    ...(adapters.calendarSync?.retryMs && { retryMs: adapters.calendarSync.retryMs }),
    language: () => settings.get().language,
    createNote: (title) => {
      const mind = minds.create(parseCreateMindInput({ title }));
      startInWritingStyle(mind.id);
      mindsChanged();
      return mind.id;
    },
    noteLive: (mindId) => {
      try {
        minds.get(mindId);
        return true;
      } catch {
        return false;
      }
    },
    changed: (state) => events.emit("calendars.changed", state),
    eventsChanged: () => events.emit("calendarEvents.changed", null),
    log: adapters.log ?? silentLogger,
  });
  bind({ calendars });
  bind({ calendarsLocalModeChanged: () => calendars.localModeChanged() });
  calendars.start();
  // One meeting is one item (#2528): a pair an earlier version left apart is put right first.
  db.transaction(() => {
    for (const { deletedAt, documentIds } of transcriptsApart(db, now())) {
      removeDocuments(documentIds, deletedAt);
    }
  });
  const speakerReview = createMeetingSpeakerReview({
    heardCallAudio: (id) => transcripts?.heardCallAudio(id) ?? true,
    parts: (id) => listParts(meetingFolder(dataDir, id)),
    recording: sourceRecording,
    roomReviewer: adapters.roomSpeakerReviewer,
    now,
    settings,
    cloud: cloudTranscription,
    meeting: meetings.get,
    document: (id) => documents.getMany([id])[0],
    cues: async (doc) => {
      const bytes = await readFile(await documents.filePath(doc.id));
      if (hashBytes(bytes) !== doc.contentHash)
        throw new InvalidInputError({ key: "error.meeting.reviewChanged" });
      return readVtt(bytes.toString("utf8")).cues;
    },
    localOnly: () => embedding.localOnly(),
    lifetime: lifetime.signal,
    request: adapters.transcriptionReviewFetch ?? fetch,
    log: adapters.log ?? silentLogger,
  });
  reviewMeetingChanged = speakerReview.changed;
  bind({
    transcriptionGateChanged: () => {
      speakerReview.changed();
      void speakerReview.recover();
      return transcripts?.recheckCloud() ?? Promise.resolve();
    },
  });
  /**
   * The Questions typed in each live Meeting's panel (#2925), by id, not words: written again they
   * are its help still, while the same words asked anywhere else, or a button's name pressed after
   * it was typed, are not.
   */
  const typedQuestions = new Map<string, Set<string>>();
  bind({
    meetingHelpOf: (mindId, question) => {
      const meeting = meetings.liveOf(mindId);
      if (!meeting) return null;
      if (question.id !== undefined && typedQuestions.get(meeting.id)?.has(question.id)) {
        return "question";
      }
      return (
        helpKindsFor(meeting.helpTemplate).find((kind) =>
          LANGUAGES.some((language) => translate(language, helpLabel(kind)) === question.text),
        ) ?? null
      );
    },
  });
  /** The conversation each live Meeting's help went to last: the panel's goes on there. */
  const helpConversations = new Map<string, string>();
  return {
    calendars,
    helpConversations,
    meetingOf,
    meetings,
    notesReady,
    speakerReview,
    typedQuestions,
  };
}

export type Stage23 = Stage22 & ReturnType<typeof setupMeetings>;
