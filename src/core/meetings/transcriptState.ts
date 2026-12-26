/**
 * Where a Meeting's Transcript is (#136):
 * - "waiting": nothing has been transcribed or is waiting to be: no audio has come yet.
 * - "preparing": the speech-to-text model is downloading or starting. The
 *   audio is kept meanwhile, and transcribed once it can be.
 * - "live": lines arrive a few seconds behind the Meeting.
 * - "behind": live text fell behind, or couldn't go on: the meeting bar says
 *   "Recording…", and the rest is transcribed once the Meeting stops.
 * - "finishing": stopped; what is left is being transcribed.
 * - "saved": finished, and kept in the Library as a Document (`savedPath` is its own file, inside the data folder).
 * - "empty": stopped with nothing said that could be transcribed: no file is saved.
 * - "failed": it couldn't be finished; `problem` says why.
 */
export type TranscriptState =
  | "waiting"
  | "preparing"
  | "live"
  | "behind"
  | "finishing"
  | "saved"
  | "empty"
  | "failed";

/**
 * What stops a Transcript, each with one thing to do (`retryTranscript`):
 * - "download": the speech-to-text model couldn't be downloaded.
 * - "engine": it couldn't start, or stopped again and again.
 * - "save": the Transcript couldn't be written to the data folder.
 * - "speakers": saved, but the speaker pass (#138) couldn't run: its lines keep the labels of
 *   where they came from. Trying again runs the pass again while the audio is kept.
 */
export interface TranscriptProblem {
  kind: "download" | "engine" | "save" | "speakers";
  message: string;
}

/** The Meeting stopped since this Transcript was last recorded: its Stop's work is under way or done. */
export const afterStop = (state: { savedPath: string | null; state: TranscriptState }) =>
  state.savedPath !== null ||
  state.state === "finishing" ||
  state.state === "saved" ||
  state.state === "empty" ||
  state.state === "failed";

/** A stopped Meeting's Transcript that couldn't be finished and isn't being now (#687). */
export const unfinishedAfterStop = (state: {
  live: unknown;
  finishing: unknown;
  state: TranscriptState;
}) => !state.live && !state.finishing && (state.state === "failed" || state.state === "finishing");

export function modelProblem(
  state: { state: TranscriptState },
  status: { state: string; error?: { kind?: string; message?: string } | null },
): TranscriptProblem | null {
  if (status.state !== "failed") return null;
  if (state.state !== "preparing" && state.state !== "finishing") return null;
  return {
    kind: status.error?.kind === "load" ? "engine" : "download",
    message: status.error?.message ?? "",
  };
}

export const speakersProblem = (state: { speakers?: string }): TranscriptProblem | null =>
  state.speakers === "failed" ? { kind: "speakers", message: "" } : null;

export function cuesToSeparate<T extends { startMs: number }>(
  cues: readonly T[],
  call: boolean,
  keepSpeakersBeforeMs?: number,
): T[] {
  const fromMs = call ? (keepSpeakersBeforeMs ?? 0) : 0;
  return fromMs > 0 ? cues.filter((cue) => cue.startMs >= fromMs) : [...cues];
}
