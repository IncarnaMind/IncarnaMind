import type { ReactNode } from "react";
import type { Meeting, MeetingSourceState } from "../../../../core/api";
import { unsavedAudioMs } from "../../captureHealth";
import { useT } from "../../i18n";
import { isWaitingForPermission, useMeetingTime } from "../../meetings";

/** As long as the start of a call says to tell everyone, before the line names what it captures. */
const TELL_MS = 8_000;
/** How long the capture line shows after "tell everyone" before hiding unless hovered or degraded. */
const CAPTURE_MS = 8_000;
const CAPTURING: ReadonlySet<MeetingSourceState> = new Set(["starting", "recording", "silent"]);

/**
 * While a Meeting records with nothing wrong, one quiet line over its control (#1252): to tell
 * everyone at first, then what it captures for 8 seconds (staying when only the mic is captured
 * though both were asked for, or while the pointer rests on the level bars).
 */
export function CaptureLine({ meeting, hovered = false }: { meeting: Meeting; hovered?: boolean }) {
  const t = useT();
  const elapsed = useMeetingTime(meeting);
  if (meeting.status !== "recording" || isWaitingForPermission(meeting)) return null;
  // The unsaved audio's own line stands over the control instead.
  if (unsavedAudioMs(meeting) > 0) return null;
  const both = meeting.systemAudio && CAPTURING.has(meeting.sources.system);
  const micOnlyWhenBothAsked = meeting.systemAudio && !both;
  if (elapsed >= TELL_MS + CAPTURE_MS && !micOnlyWhenBothAsked && !hovered) return null;
  return (
    <p
      data-testid="meeting-capture-line"
      role="status"
      className="meeting-line font-sans text-ui leading-5 text-ink-meta"
    >
      {t(
        !hovered && elapsed < TELL_MS
          ? "meetings.foot.tell"
          : both
            ? "meetings.foot.captureBoth"
            : "meetings.foot.captureMic",
      )}
    </p>
  );
}

/**
 * The level bars' slot. Not a control, so no Tab stop: the bars give a screen reader their name,
 * and the pointer gets it as their title.
 */
export function SlotLevel({
  tip,
  onHover,
  children,
}: {
  tip: string;
  onHover?: (hovered: boolean) => void;
  children: ReactNode;
}) {
  return (
    <span
      data-testid="meeting-foot-level"
      title={tip}
      onPointerEnter={onHover ? () => onHover(true) : undefined}
      onPointerLeave={onHover ? () => onHover(false) : undefined}
      className="meeting-foot-slot"
    >
      {children}
    </span>
  );
}
