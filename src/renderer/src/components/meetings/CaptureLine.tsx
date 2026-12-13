import type { Meeting, MeetingSourceState } from "../../../../core/api";
import { unsavedAudioMs } from "../../captureHealth";
import { useT } from "../../i18n";
import { isWaitingForPermission, useMeetingTime } from "../../meetings";

/** As long as the start of a call says to tell everyone, before the line names what it captures. */
const TELL_MS = 8_000;
const CAPTURING: ReadonlySet<MeetingSourceState> = new Set(["starting", "recording", "silent"]);

/**
 * While a Meeting records with nothing wrong, one quiet line over its control (#1252): to tell
 * everyone at first, then what it captures. Any problem or status line takes its place.
 */
export function CaptureLine({ meeting }: { meeting: Meeting }) {
  const t = useT();
  const elapsed = useMeetingTime(meeting);
  if (meeting.status !== "recording" || isWaitingForPermission(meeting)) return null;
  // The unsaved audio's own line stands over the control instead.
  if (unsavedAudioMs(meeting) > 0) return null;
  const both = meeting.systemAudio && CAPTURING.has(meeting.sources.system);
  return (
    <p
      data-testid="meeting-capture-line"
      role="status"
      className="meeting-line font-sans text-ui leading-5 text-ink-meta"
    >
      {t(
        elapsed < TELL_MS
          ? "meetings.foot.tell"
          : both
            ? "meetings.foot.captureBoth"
            : "meetings.foot.captureMic",
      )}
    </p>
  );
}
