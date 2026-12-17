import { MEETING_SAMPLE_RATE } from "../adapters";
import type { AudioSource, MeetingSourceState } from "../api";

/** The computer's sound, all silence for this long, is said to be silent: macOS gives silence when it isn't allowed. */
const SILENT_SAMPLES = MEETING_SAMPLE_RATE * 60;
/** The microphone, all silence for this long, is said to be silent: a muted one, or the wrong one, gives none. */
const MICROPHONE_SILENT_SAMPLES = MEETING_SAMPLE_RATE * 15;
/** The microphone, nothing but silence from it this long after it opened, is waited for: a headset waking, or one that gives none. */
const MICROPHONE_LATE_MS = 2000;

/** The states of a source whose audio is expected. */
export const OPEN: ReadonlySet<MeetingSourceState> = new Set([
  "starting",
  "recording",
  "late",
  "silent",
]);

export const samplesIn = (ms: number) => Math.round((ms * MEETING_SAMPLE_RATE) / 1000);

/**
 * An open source's state at `atMs`, from `silentSamples` of nothing but silence from it in a row
 * and, for the microphone, `waitFrom`: since when it has given nothing but silence since it
 * opened, null once it gave sound. `otherwise` when neither says anything.
 */
export function openSourceState(
  source: AudioSource,
  silentSamples: number,
  waitFrom: number | null,
  atMs: number,
  otherwise: MeetingSourceState,
): MeetingSourceState {
  const limit = source === "system" ? SILENT_SAMPLES : MICROPHONE_SILENT_SAMPLES;
  if (silentSamples >= limit) return "silent";
  const late =
    source === "microphone" && waitFrom !== null && atMs - waitFrom >= MICROPHONE_LATE_MS;
  return late ? "late" : otherwise === "late" ? "recording" : otherwise;
}
