import type { AudioSource, MeetingSaveProblem, MeetingSourceState } from "../api";
import type { StoredMeetingFill } from "./ownAiTemplate";
import type { StoredSummaryWithReview } from "./summaryCorrections";

export function storedSummaryOf(row: { summary: string | null }): StoredSummaryWithReview | null {
  return row.summary ? (JSON.parse(row.summary) as StoredSummaryWithReview) : null;
}

/** A summary finished at Stop goes on with the lines that come when the Meeting records again. */
export function summaryGoingOn(row: { summary: string | null }): { summary: string | null } | null {
  const stored = storedSummaryOf(row);
  if (stored?.summary.state !== "ready") return null;
  const state = stored.summary.text ? "updating" : "preparing";
  return { summary: JSON.stringify({ ...stored, summary: { ...stored.summary, state } }) };
}

export function storedFillOf(row: { fill: string | null }): StoredMeetingFill | null {
  if (row.fill === null) return null;
  try {
    return JSON.parse(row.fill) as StoredMeetingFill;
  } catch {
    return null;
  }
}

/** Why a part couldn't be saved, from the error's code. */
export function saveProblemOf(code: string): MeetingSaveProblem {
  if (code === "ENOSPC" || code === "EDQUOT") return "full";
  if (code === "EACCES" || code === "EPERM" || code === "EROFS") return "denied";
  return "error";
}

/**
 * True once every requested source has finished opening (and at least one is recording), so the
 * speech engine can start without competing with capture startup (#1741).
 */
export function captureSettled(
  sources: Record<AudioSource, MeetingSourceState>,
  microphonePaused: boolean,
): boolean {
  return (
    (sources.microphone === "recording" || sources.system === "recording") &&
    (microphonePaused || (sources.microphone !== "starting" && sources.microphone !== "waiting")) &&
    sources.system !== "starting"
  );
}
