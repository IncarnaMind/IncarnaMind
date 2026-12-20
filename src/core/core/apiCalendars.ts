import { translate } from "../../shared/i18n";
import { MIND_SETTINGS_FIELD } from "../api";
import { InvalidInputError } from "../errors";
import { BRIEF_DISMISSED, meetingBriefBlocks, QUESTIONS_DISMISSED } from "../meetings/brief";
import {
  joinedMeetings,
  joinedMeetingsSaid,
  meetingsLeftApart,
  meetingsLeftApartSaid,
  undoMeetingJoin,
} from "../meetings/oneItem";
import { insertBlocks } from "../noteAdding";
import type { Stage36 } from "./setupFinalWiring";
import type { Core } from "./types";

export function apiCalendars(
  ctx: Stage36,
): Pick<
  Core,
  | "getCalendars"
  | "connectCalendar"
  | "cancelCalendarSignIn"
  | "disconnectCalendar"
  | "setCalendarCounted"
  | "syncCalendars"
  | "listCalendarEvents"
  | "takeEventNotes"
  | "getNoteEvent"
  | "getMeetingBriefPreparation"
  | "prepareMeetingBrief"
  | "getMeetingBriefHistory"
  | "keepMeetingBrief"
  | "dismissMeetingBrief"
  | "openCalendarSettings"
  | "listMeetings"
  | "listJoinedMeetings"
  | "joinedMeetingsSaid"
  | "undoMeetingJoin"
  | "listMeetingsLeftApart"
  | "meetingsLeftApartSaid"
  | "createMeeting"
  | "discardMeeting"
  | "startMeeting"
  | "recordMemo"
  | "pauseMeeting"
  | "resumeMeeting"
  | "stopMeeting"
> {
  const {
    briefPreparation,
    calendars,
    checks,
    content,
    db,
    documents,
    events,
    library,
    meetingBriefHistory,
    meetings,
    minds,
    mindsChanged,
    now,
    resumeMeeting,
    settings,
    stopMeeting,
    writableMind,
  } = ctx;
  return {
    getCalendars: async () => calendars.state(),
    connectCalendar: (service) => calendars.connect(service),
    cancelCalendarSignIn: () => calendars.cancelSignIn(),
    disconnectCalendar: (accountId) => calendars.disconnect(accountId),
    setCalendarCounted: (input) => calendars.setCounted(input),
    syncCalendars: () => calendars.syncNow(),
    listCalendarEvents: async (input) => calendars.list(input),
    takeEventNotes: async (eventId) => calendars.takeNotes(eventId),
    getNoteEvent: async (mindId) => calendars.noteEvent(mindId),
    getMeetingBriefPreparation: async (mindId) => briefPreparation.read(mindId),
    prepareMeetingBrief: (mindId, route) => briefPreparation.prepare(mindId, route),
    getMeetingBriefHistory: meetingBriefHistory,
    keepMeetingBrief: async (mindId, section) => {
      if (section !== undefined && section !== "questions")
        throw new InvalidInputError({ key: "error.meeting.briefChanged" });
      const items = section ? [] : await meetingBriefHistory(mindId);
      const prepared = briefPreparation.read(mindId);
      const prep = section && prepared ? { ...prepared, invitation: [] } : prepared;
      const dismissed = section ? QUESTIONS_DISMISSED : BRIEF_DISMISSED;
      const lang = settings.get().language;
      const blocks = meetingBriefBlocks(
        {
          history: translate(lang, "meetings.brief.lastTime"),
          invite: translate(lang, "meetings.brief.inInvite"),
          questions: translate(lang, "meetings.brief.questions"),
          missing: translate(lang, "meetings.brief.noAnswer"),
        },
        items,
        prep,
      );
      if (!blocks.length) return false;
      const kept = content.edit(writableMind(mindId).id, (note) => {
        const flags = note.doc?.getMap(MIND_SETTINGS_FIELD);
        if (!flags || flags.get(dismissed) === true) return false;
        insertBlocks(note, blocks);
        flags.set(dismissed, true);
        return true;
      });
      if (kept) {
        if (!section) briefPreparation.clear(mindId);
        mindsChanged();
      }
      return kept;
    },
    dismissMeetingBrief: async (mindId, section) => {
      if (section !== undefined && section !== "questions")
        throw new InvalidInputError({ key: "error.meeting.briefChanged" });
      if (!calendars.noteEvent(mindId, true)) return;
      content.editSettings(writableMind(mindId).id, (state) =>
        state.set(section ? QUESTIONS_DISMISSED : BRIEF_DISMISSED, true),
      );
      if (!section) briefPreparation.clear(mindId);
      mindsChanged();
    },
    openCalendarSettings: () => calendars.openSettings(),
    listMeetings: async () => meetings.list(),
    listJoinedMeetings: async () => joinedMeetings(db),
    joinedMeetingsSaid: async (ids) => joinedMeetingsSaid(db, ids, now()),
    undoMeetingJoin: async (id) => {
      const { undone, moved } = db.transaction(() => {
        const undone = undoMeetingJoin(db, id, now());
        const moved =
          undone.noteBackTo === undefined ? [] : minds.move([undone.mindId], undone.noteBackTo);
        return { undone, moved };
      });
      if (moved.some((item) => item.from !== undone.noteBackTo)) {
        mindsChanged();
        if (undone.noteBackTo) checks.mindJoinedFolder(undone.mindId);
      }
      for (const document of documents.getMany(undone.documentIds)) {
        events.emit("document.status", document);
      }
      library.moved(undone.documentIds);
      const filedIn = db.all<{ group_id: string }>(
        `SELECT DISTINCT group_id FROM document_groups
         WHERE deleted_at IS NULL AND document_id IN (SELECT value FROM json_each(?))`,
        [JSON.stringify(undone.documentIds)],
      );
      for (const row of filedIn) checks.folderContentsChanged(row.group_id);
    },
    listMeetingsLeftApart: async () => meetingsLeftApart(db),
    meetingsLeftApartSaid: async (ids) => meetingsLeftApartSaid(db, ids, now()),
    createMeeting: async (input) => meetings.create(input),
    discardMeeting: async (meetingId) => meetings.discard(meetingId),
    startMeeting: async (input) => meetings.start(input),
    recordMemo: async (input) => meetings.recordMemo(input),
    pauseMeeting: async (meetingId) => meetings.pause(meetingId),
    resumeMeeting: async (meetingId) => resumeMeeting(meetingId),
    stopMeeting: async (meetingId) => stopMeeting(meetingId),
  };
}
