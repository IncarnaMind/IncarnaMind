import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Document, TranscriptSpeakers } from "../api";
import { hashBytes } from "../documents/files";
import { type Cue, readVtt, type TranscriptGap } from "../documents/formats/vtt";
import type { SnapshotFile } from "../documents/web";
import type { FailedSpeech } from "./failedSpeech";
import { addRange, type Range } from "./ranges";
import { replaceFile } from "./replaceFile";
import type { TranscriptProblem, TranscriptState } from "./transcriptState";

export interface TranscriptDocuments {
  /**
   * Makes the Meeting's Transcript Document from its file: named for its note, which it belongs
   * to and goes with (#2528), and, while the note waits in Recently deleted, deleted with it (#1253).
   */
  add(meetingId: string, id: string, file: SnapshotFile): void;
  check(path: string): Promise<void>;
  /** Reads the file again, and resolves once the Document's text is this file's. */
  checkNow(documentId: string | null, path: string): Promise<void>;
  /** Marks a live Transcript Document queued if its file changed, returning the superseded hash (#462). */
  refresh(documentId: string, path: string, waitForPassages?: boolean): Promise<string | null>;
  /** The live Document, or null once deleted. */
  find(id: string): Document | null;
  /** The Document `add` made for the Meeting, as its own row says it. */
  ofMeeting(meetingId: string): string | null;
  /**
   * Sets who's who in the Transcript, as the User's choices are kept, in Recently deleted too,
   * unless one is set already: its file and versions stay.
   */
  setSpeakers(id: string, speakers: TranscriptSpeakers): void;
}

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
  /** Lines starting before this time came from a stopped recording and keep who said them. */
  keepSpeakersBeforeMs?: number;
}

type Reopening = {
  unreadable: boolean;
  savedPath: string | null;
  reopened: number;
  finishing: Promise<void> | null;
  separating: Promise<void> | null;
  speakers?: SavedTranscript["speakers"];
  keepSpeakersBeforeMs?: number;
  doneMs: number;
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

export function reopenTranscript(state: Reopening, path: string, offsetMs?: number): boolean {
  if (!canReopenTranscript(state, path)) return false;
  state.reopened++;
  state.savedPath = null;
  state.finishing = null;
  state.separating = null;
  delete state.speakers;
  const boundary = offsetMs ?? Math.max(state.doneMs, state.cues.at(-1)?.endMs ?? 0);
  if (boundary > (state.keepSpeakersBeforeMs ?? 0)) state.keepSpeakersBeforeMs = boundary;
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

type Persistable = {
  meetingId: string;
  unreadable: boolean;
  documentId: string | null;
  doneMs: number;
  pending: Range[];
  failed?: FailedSpeech[];
  savedPath: string | null;
  state: TranscriptState;
  voices?: Record<string, number>;
  speakers?: SavedTranscript["speakers"];
  callHeard?: boolean;
  keepSpeakersBeforeMs?: number;
};

export function persistTranscriptState(
  folder: string,
  state: Persistable,
  extraPending: readonly Range[],
  onError: (error: unknown) => void,
): void {
  if (state.unreadable) return;
  const saved: SavedTranscript = {
    documentId: state.documentId,
    doneMs: state.doneMs,
    // The last lines of a stream that ended are lost with the engine, however the app ends: the
    // next start reads their stretch from the recording (#2957, #5195).
    pending: extraPending.reduce(addRange, state.pending),
    ...(state.failed?.length && { failed: state.failed }),
    savedPath: state.savedPath,
    ...(state.state === "empty" && { empty: true }),
    ...(state.voices && { voices: state.voices }),
    ...(state.speakers && { speakers: state.speakers }),
    ...(state.callHeard && { callHeard: true }),
    ...(state.keepSpeakersBeforeMs && { keepSpeakersBeforeMs: state.keepSpeakersBeforeMs }),
  };
  try {
    writeTranscriptFile(folder, join(folder, `${state.meetingId}.json`), JSON.stringify(saved));
  } catch (error) {
    onError(error);
  }
}

export function addTranscriptDocument(
  state: { meetingId: string; documentId: string | null; lastIndexed: number },
  file: SnapshotFile,
  add: (meetingId: string, id: string, file: SnapshotFile) => void,
  ofMeeting: (meetingId: string) => string | null,
  now: () => number,
  persist: () => void,
  onError: (error: unknown) => void,
): void {
  const existing = ofMeeting(state.meetingId);
  if (existing) {
    state.documentId = existing;
    persist();
    return;
  }
  const id = randomUUID();
  state.documentId = id;
  try {
    add(state.meetingId, id, file);
    state.lastIndexed = now();
    persist();
  } catch (error) {
    state.documentId = ofMeeting(state.meetingId);
    onError(error);
    throw error;
  }
}

export function deleteTranscriptState(folder: string, meetingId: string): void {
  rmSync(join(folder, `${meetingId}.json`), { force: true });
}

export function dropPurgedTranscriptFiles(
  paths: readonly string[],
  onError: (path: string, error: unknown) => void,
): void {
  for (const path of paths) {
    try {
      rmSync(path, { force: true });
      rmSync(path.replace(/\.vtt$/, ".json"), { force: true });
    } catch (error) {
      // Left for the next start: a failed cleanup must not stop the core from opening.
      onError(path, error);
    }
  }
}

/** Keeps the speaker pass's result while the saved file still matches `saved`. */
export function applyToldSpeakers(
  path: string | null,
  documentId: string | null,
  speakers: TranscriptSpeakers,
  saved: string,
  setSpeakers: (documentId: string, speakers: TranscriptSpeakers) => void,
  onChanged: () => void,
  onError: (error: unknown) => void,
): boolean {
  if (!path || documentId === null) return true;
  if (Object.keys(speakers.lines).length === 0 && !speakers.splits) return true;
  try {
    // Its keys are the file's lines: kept only while the file holds the lines told apart.
    if (readFileSync(path, "utf8") !== saved) {
      onChanged();
      return true;
    }
    setSpeakers(documentId, speakers);
    return true;
  } catch (error) {
    onError(error);
    return false;
  }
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
