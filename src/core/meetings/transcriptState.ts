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
