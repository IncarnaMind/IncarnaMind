import { translate } from "../../shared/i18n";
import { isPartialMeetingFill } from "../../shared/meetingFill";
import type { SystemNotifications } from "../adapters";
import { isMeetingNotesPurpose, parseStoredNoteRequestPurpose } from "../agents/noteAskPurpose";
import type { Meeting, NoteTurnEvent } from "../api";
import type { Language } from "../language";
import type { Database } from "../storage";

export interface NotesReadyHost {
  db: Database;
  notifications: SystemNotifications | undefined;
  language(): Language;
  /** The Note's name, or "" when it can't be read. */
  name(mindId: string): string;
  meetingOf(mindId: string): Meeting | undefined;
  shown(mindId: string, windowIds: readonly string[]): boolean;
  open(mindId: string): void;
}

/**
 * The system's notification that a meeting's notes are written, unless the Note is in front: from
 * the app's own writer, and from a press of Write notes the User's own AI answered (#4319).
 */
export function createNotesReady(host: NotesReadyHost) {
  const going = new Set<string>();
  const notify = (meeting: Meeting, partial: boolean) => {
    const language = host.language();
    const name = host.name(meeting.mindId);
    host.notifications?.show(
      {
        title:
          meeting.kind === "memo"
            ? translate(language, "memos.fill.notify", { memo: name })
            : translate(
                language,
                partial ? "meetings.fill.notify.partial" : "meetings.fill.notify",
                {
                  meeting: name,
                },
              ),
        body: "",
      },
      (windowIds) => host.shown(meeting.mindId, windowIds),
      () => host.open(meeting.mindId),
    );
  };
  const pressed = (turnId: string) => {
    const turn = host.db.get<{ purpose: string | null }>(
      "SELECT purpose FROM own_ai_turns WHERE id = ?",
      [turnId],
    );
    return isMeetingNotesPurpose(parseStoredNoteRequestPurpose(turn?.purpose ?? null));
  };
  return {
    filled: (meeting: Meeting) => notify(meeting, isPartialMeetingFill(meeting.fill)),
    /** Told of every turn; an event repeated for a turn that ended before is not a new end. */
    turned(turn: NoteTurnEvent) {
      if (turn.state === "working") {
        going.add(turn.turnId);
        return;
      }
      if (!going.delete(turn.turnId) || turn.state !== "landed") return;
      if (!(turn.noteChanges ?? []).some((each) => each.mindId === turn.mindId)) return;
      const meeting = host.meetingOf(turn.mindId);
      if (meeting && pressed(turn.turnId)) notify(meeting, false);
    },
  };
}
