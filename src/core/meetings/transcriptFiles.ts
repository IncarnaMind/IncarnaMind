import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { hashBytes } from "../documents/files";
import { type Cue, readVtt, type TranscriptGap } from "../documents/formats/vtt";
import type { SnapshotFile } from "../documents/web";
import type { FailedSpeech } from "./failedSpeech";
import { addRange, type Range } from "./ranges";
import { replaceFile } from "./replaceFile";
import type { TranscriptProblem, TranscriptState } from "./transcriptState";

/** What is kept in a Meeting's Transcript JSON file. */
export interface SavedTranscript {
  documentId: string | null;
  /** How far live text got, in the Meeting's time: everything before has its final text. */
  doneMs: number;
  /** Stretches to transcribe once the Meeting stops. */
  pending: Range[];
  /** Speech the engine failed on, read once more after Stop. */
  failed?: FailedSpeech[];
  savedPath: string | null;
  /** Stopped with nothing transcribed. */
  empty?: boolean;
  /** The number each speaker a cloud service told apart has, by stream and its own label. */
  voices?: Record<string, number>;
  /** The speaker pass: it runs after the save, again after a quit cut it short. */
  speakers?: "due" | "done" | "failed";
  /** The computer's sound has had sound in it. */
  callHeard?: boolean;
}

type Reopening = {
  unreadable: boolean;
  savedPath: string | null;
  reopened: number;
  finishing: Promise<void> | null;
  separating: Promise<void> | null;
  speakers?: SavedTranscript["speakers"];
  problem: TranscriptProblem | null;
  state: TranscriptState;
  cues: readonly Cue[];
};

/** A Transcript saved elsewhere keeps its Document there, so a rewrite at this path is refused. */
export const canReopenTranscript = (state: Reopening, path: string): boolean =>
  !state.unreadable && (state.savedPath === null || state.savedPath === path);

export function refuseUnreadable(
  state: Pick<Reopening, "unreadable" | "state" | "problem">,
): boolean {
  if (!state.unreadable) return false;
  state.state = "failed";
  state.problem = { kind: "save", message: "" };
  return true;
}

export function reopenTranscript(state: Reopening, path: string): boolean {
  if (!canReopenTranscript(state, path)) return false;
  state.reopened++;
  state.savedPath = null;
  state.finishing = null;
  state.separating = null;
  delete state.speakers;
  state.problem = null;
  state.state = state.cues.length > 0 ? "behind" : "waiting";
  return true;
}

export function readTranscriptFiles(
  folder: string,
  meetingId: string,
): { saved: SavedTranscript; cues: Cue[]; gaps: TranscriptGap[]; savedDoneMs?: number } {
  let saved: SavedTranscript = { documentId: null, doneMs: 0, pending: [], savedPath: null };
  let cues: Cue[] = [];
  let gaps: TranscriptGap[] = [];
  const read = (path: string): string | null => {
    try {
      return readFileSync(path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  };
  const json = join(folder, `${meetingId}.json`);
  const settings = read(json);
  const stored = settings === null ? null : (JSON.parse(settings) as Partial<SavedTranscript>);
  if (stored) saved = { ...saved, ...stored };
  const local = join(folder, `${meetingId}.vtt`);
  const vtt = saved.savedPath ? (read(saved.savedPath) ?? read(local)) : read(local);
  if (vtt !== null) ({ cues, gaps } = readVtt(vtt));
  const savedDoneMs = stored?.doneMs;
  if (savedDoneMs === undefined) saved.doneMs = cues.at(-1)?.endMs ?? 0;
  return { saved, cues, gaps, ...(savedDoneMs !== undefined && { savedDoneMs }) };
}

export function writeTranscriptFile(folder: string, path: string, data: string): SnapshotFile {
  mkdirSync(folder, { recursive: true });
  const bytes = Buffer.from(data, "utf8");
  replaceFile(path, bytes);
  return { path, contentHash: hashBytes(bytes), size: bytes.byteLength, mtimeMs: Date.now() };
}

/** Tries an unreadable Transcript again, keeping its recovery work when it can be read. */
export function readForResume<T extends { unreadable: boolean; pending: Range[]; doneMs: number }>(
  meetingId: string,
  states: Map<string, T>,
  load: (id: string, files?: ReturnType<typeof readTranscriptFiles>) => T,
  folder: string,
  report: (error: unknown) => void,
): T {
  const state = load(meetingId);
  if (!state.unreadable) return state;
  let files: ReturnType<typeof readTranscriptFiles>;
  try {
    files = readTranscriptFiles(folder, meetingId);
  } catch (error) {
    report(error);
    return state;
  }
  states.delete(meetingId);
  const loaded = load(meetingId, files);
  const trimTo = files.savedDoneMs ?? 0;
  loaded.pending = state.pending.reduce(
    (pending, range) => addRange(pending, { ...range, fromMs: Math.max(range.fromMs, trimTo) }),
    loaded.pending,
  );
  return loaded;
}
