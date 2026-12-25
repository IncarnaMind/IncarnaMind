/**
 * A Meeting's Transcript (#136), made on this computer from its audio as it
 * is captured: the microphone, with the computer's echo taken out, and the
 * computer's sound, as two streams (./tracks) to the `Transcriber`, whose
 * lines arrive a few seconds behind. A line from the microphone is "Me" and
 * one from the computer's sound "Them" (#941); in a room with no computer
 * sound, "Speaker ?"; in a voice memo (#1568), no one is named. The Transcript
 * is a Document from its first line, kept in the data folder's "Transcripts"
 * and belonging to the Meeting's Note (#2528), indexed again as lines come; at Stop it is finished
 * there, with nothing asked about where files go (#763), and a Resume after Stop takes it up again
 * for the lines that follow (#3762). Then, while the
 * audio is kept, the speaker pass (./speakerPass, #138) tells voices apart, and
 * who spoke each line goes into its who's who, not its file; a voice memo has no
 * such pass.
 *
 * Its audio stays on disk, so nothing is lost when live text can't keep up:
 * - while the model downloads or starts, the audio waits, and what waited
 *   too long is transcribed after the Meeting stops;
 * - when live text falls too far behind, it stops, the meeting bar says
 *   "Recording…", and the rest is transcribed after the Meeting stops;
 * - when the engine's process crashes, it is started again and the stretch
 *   it lost is marked as a gap, which is filled in after the Meeting stops
 *   if its audio is still there.
 *
 * Where the User chose a cloud service (#141), the live audio goes to it
 * instead, each chunk through the cloud's send gate and counted against the
 * monthly cap first. A brief Soniox disconnect reopens the affected stream once with its
 * unconfirmed audio. A persistent loss, the service refusing its key, or its
 * account out of credit, hands the live audio to this computer: what the cloud
 * hadn't given text for is a gap, filled in after Stop. At the cap, the cloud's
 * streams finish what they were sent. When the gate closes (Local mode, consent
 * revoked, another route chosen, the key removed), its streams are dropped with
 * nothing more sent, and this computer transcribes that stretch after Stop. A
 * new key for the same service opens them again on it. Recording never stops,
 * and the bar says why, except where the User chose.
 *
 * What is needed to pick up after a crash is in files beside the Transcript,
 * as the audio's parts are (ADR-0015): its lines and gaps in the WebVTT file,
 * and in "<meeting>.json" its Document, how far live text got and what is
 * left to transcribe.
 */

import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { messageOf } from "../../shared/errorMessage";
import {
  isTheirs,
  numberedVoice,
  SPEAKER_ME,
  SPEAKER_THEM,
  SPEAKER_UNKNOWN,
} from "../../shared/speakers";
import { alignWords } from "../../shared/wordTimes";
import type { CloudLoss, EngineSwitch, Logger, SpeechSegment, Transcriber } from "../adapters";
import type {
  AudioSource,
  Document,
  MeetingTranscript,
  TranscriptionModelStatus,
  TranscriptProblem,
  TranscriptSpeakers,
  TranscriptState,
} from "../api";
import { hashBytes } from "../documents/files";
import {
  type Cue,
  type GapReason,
  MIN_GAP_MS,
  readVtt,
  type TranscriptGap,
  writeVtt,
} from "../documents/formats/vtt";
import type { SnapshotFile } from "../documents/web";
import type { PaceTimers } from "../sources/pace";
import type { CloudTranscription } from "../transcription/cloud/routes";
import { transientSonioxLoss } from "../transcription/cloud/soniox";
import type { TranscriptionModel } from "../transcription/model";
import { whileOpen } from "../whileOpen";
import { type AudioPart, samplesOf } from "./audioFiles";
import { echoedBy, isEcho, repeats } from "./echoLines";
import { addFailed, type FailedSpeech, missingStretches, tryAgain } from "./failedSpeech";
import { withGap, withoutAudio } from "./gaps";
import type { CaptureHealthRecords } from "./health";
import { addRange, notInFile, partsIn, type Range } from "./ranges";
import { replaceFile } from "./replaceFile";
import { alreadySaid, piecesOf, sentAlready } from "./saidAlready";
import { SonioxReplay } from "./sonioxReplay";
import { isCall, type SpeakerPass } from "./speakerPass";
import { createTracks, type TrackedAudio } from "./tracks";
import { afterStop, unfinishedAfterStop } from "./transcriptState";
import type { Heard, Live, LiveStream, Reading } from "./transcriptStreams";
import type { MeetingWords } from "./words";

/** Live text this far behind the audio has fallen behind. */
export const BEHIND_MS = 30_000;
/** While the engine starts, at most this much audio waits for it; older audio is transcribed after Stop. */
const HELD_MS = 60_000;
const LIVE_START_TAIL_MS = 2_000;
/**
 * The Document is indexed again at most this often while lines come: every
 * 20 seconds at first, then less often as it grows, to two minutes, as each
 * indexing keeps a version until the next start (unless a Citation quotes it).
 */
const indexEvery = (lines: number) => Math.min(120_000, Math.max(20_000, lines * 100));
/** The engine started again this many times within `RESTARTS_WITHIN_MS` isn't started again until Stop. */
const MAX_RESTARTS = 3;
const RESTARTS_WITHIN_MS = 5 * 60_000;
/** Both streams move to another engine together: switches this close are one switch of the Meeting. */
const SWITCH_TOGETHER_MS = 10_000;
/** Audio read back from disk goes to the engine this much at a time. */
const CATCH_UP_CHUNK_MS = 20_000;
/** Nothing from either source for longer than this ends a stretch of live transcription. */
const NOTHING_CAME_MS = 60_000;
/** The speed probe counts once this much audio has been decoded live. */
const PROBE_MS = 30_000;
/**
 * Partial text reaches the window at once, then at most this often: cloud services send theirs
 * every 0.2 to 0.3 s, and the live Transcript keeps up with them without layout shifts or long
 * tasks (#138).
 */
const PARTIAL_EVERY_MS = 250;
/** Cloud audio is counted against the cap this much ahead of what is sent, so the cap is never passed. */
const COUNTED_AHEAD_MS = 10_000;

const SAMPLE_RATE_MS = 16;

/** What is kept in "<meeting>.json". */
interface Saved {
  documentId: string | null;
  /** How far live text got, in the Meeting's time: everything before has its final text. */
  doneMs: number;
  /** Stretches to transcribe once the Meeting stops. */
  pending: Range[];
  /** Speech the engine failed on, read once more after Stop (#5203). */
  failed?: FailedSpeech[];
  savedPath: string | null;
  /** Stopped with nothing transcribed. */
  empty?: boolean;
  /** The number each speaker a cloud service told apart has, by stream and its own label. */
  voices?: Record<string, number>;
  /** The speaker pass (#138): it runs after the save, again after a quit cut it short. */
  speakers?: "due" | "done" | "failed";
  /**
   * The computer's sound has had sound in it: it is being recorded, so the microphone is the
   * User's alone. Until then a macOS that isn't allowing it can't be told from a quiet call.
   */
  callHeard?: boolean;
}

interface State extends Saved {
  meetingId: string;
  cues: Cue[];
  gaps: TranscriptGap[];
  state: TranscriptState;
  problem: TranscriptProblem | null;
  partials: Map<string, Heard>;
  live: Live | null;
  /** The live streams last ended, until their last lines are in. */
  ending: Promise<void> | null;
  /** The stretches of streams a pause or Stop ended, until their last lines are in. */
  unfinished: Range[];
  /** `failed` as it is kept if the app closes now, while a second try runs. */
  failedIfClosed: FailedSpeech[] | null;
  /** Streams reading audio back from disk, and live streams ending. */
  catchUps: Map<string, Reading>;
  restarts: number[];
  /** The other side's lines from the one voice a cloud service heard so far, while it is "Them". */
  firstVoice: Set<Cue>;
  lastSwitch: (Pick<EngineSwitch, "from" | "to" | "reason"> & { atMs: number }) | null;
  fellBack: MeetingTranscript["fellBack"];
  probe: { audioMs: number; decodeMs: number; recorded: boolean };
  /** The lines its file holds. */
  inFile: readonly Cue[];
  separating: Promise<void> | null;
  lastIndexed: number;
  indexWait: AbortController | null;
  partialTimer: ReturnType<typeof setTimeout> | null;
  /** Partial text changed while `partialTimer` waits. */
  partialDue: boolean;
  finishing: Promise<void> | null;
  /** A voice memo (#1568): its lines name no speaker, and no pass tells speakers apart. */
  memo: boolean;
  /** The words its speech may hold, once gathered (`TranscriptsOptions.wordsOf`). */
  words: MeetingWords | null;
  /** Where the capture began waiting for the system's permission, in the Meeting's time; null otherwise. */
  waitingFrom: number | null;
  /**
   * How often the Meeting has recorded again after a Stop (#3762): work a Stop began (its last
   * lines, what was left to transcribe, the speaker pass) ends without saving once this changes.
   */
  reopened: number;
  /** The second tries under way, or the last ones (#5203). */
  trying: Promise<void> | null;
  /** Its files couldn't be read at load: a rewrite of them would lose the lines they hold. */
  unreadable: boolean;
}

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

export interface TranscriptsOptions {
  dataDir: string;
  transcriber: Transcriber;
  model: TranscriptionModel;
  documents: TranscriptDocuments;
  /** The clock and waits that space a recording Transcript's reads. */
  timers: PaceTimers;
  /** The Meeting's audio parts on disk. */
  partsOf(meetingId: string): AudioPart[];
  /** Whether the Meeting's audio was deleted, by the User or after its day. */
  audioDeleted(meetingId: string): boolean;
  /** Keeps how long decoding took for the audio it decoded, by model. */
  recordSpeed(modelId: string, ratio: number): void;
  /** Each Meeting's capture health (#161): how fast live text came, restarts, falling behind, switches. */
  health: CaptureHealthRecords;
  /** Tells speakers apart after the call (#138). Absent: lines keep the labels of where they came from. */
  speakers?: SpeakerPass;
  /** Whether the Meeting is a voice memo (#1568), whose lines name no one. */
  memo?(meetingId: string): boolean;
  /** The files of Transcript Documents IncarnaMind kept that were deleted permanently (#763). */
  purgedPaths?(): readonly string[];
  decoded?(modelId: string, decodeMs: number, audioSeconds: number): void;
  /**
   * The Meeting's Transcript is finished (#142): saved, its Document in its place and its
   * speakers told apart (#138), or with no lines.
   */
  saved?(meetingId: string): void;
  /**
   * A call's Transcript is saved, its Document in its place, and its speakers are being told
   * apart (#138): its file and versions are final, and who spoke a line changes only in its
   * who's who, which every Citation of it reads (#2839).
   */
  written?(meetingId: string): void;
  /**
   * The words the Meeting's speech may hold (#1031): gathered when it is first transcribed, those
   * for this computer told to its engine for each stream, and those for a cloud service given to
   * the one chosen. With the words `first` gathered, those for this computer as the Meeting's
   * Note now reads; what a cloud service is sent stays as it was.
   */
  wordsOf?(meetingId: string, first?: MeetingWords): MeetingWords;
  /** Prepares any lazy converter needed by `lineText` / `lineWords` before a stream opens; false if unavailable. */
  prepareLineText?(): Promise<boolean>;
  /**
   * A line's text as the Transcript keeps it: a name the Meeting's words spell another way as
   * they spell it, and Chinese in the User's script, but for those words (#1031).
   */
  lineText?(text: string, words: readonly string[]): string;
  /**
   * The transcriber's own words of a line, each as `lineText` writes it in that line, so each is
   * found there and keeps its time (#138): a word alone can't say whether the line respelled it.
   */
  lineWords?(text: string, heard: readonly string[], words: readonly string[]): string[];
  /** The cloud service the User chose for meeting audio (#141). Absent: always this computer. */
  cloud?: Pick<CloudTranscription, "start" | "sending" | "refuse">;
  changed(): void;
  log: Logger;
}

const NO_WORDS: MeetingWords = { sent: [], here: [], parts: [] };

const SOURCES: readonly AudioSource[] = ["microphone", "system"];

const streamName = (prefix: string, source: AudioSource, generation = 0) =>
  generation === 0 ? `${prefix}:${source}` : `${prefix}:${source}:${generation}`;

/** Who a line is said by, as it comes: in a voice memo, no one is named. */
const speakerOf = (source: AudioSource, callSound: boolean, memo: boolean): string | null =>
  memo ? null : source === "system" ? SPEAKER_THEM : callSound ? SPEAKER_ME : SPEAKER_UNKNOWN;

const msOf = (chunks: readonly Int16Array[]) =>
  chunks.reduce((sum, samples) => sum + samples.length / SAMPLE_RATE_MS, 0);

/** Why live audio leaves a cloud service: as `CloudLoss`, or a gate, or "renew", to open again on a new key. */
type Leaving = "dropped" | "refused" | "credit" | "cap" | "user" | "local-mode" | "moved" | "renew";

/** The engine couldn't start, or stopped, while what was left was being transcribed. */
class EngineError extends Error {}

export function createTranscripts(options: TranscriptsOptions) {
  const { transcriber, model, documents, health, log, timers } = options;
  const folder = join(options.dataDir, "Transcripts");
  const states = new Map<string, State>();
  let streams = 0;
  let closed = false;
  let engineStops = 0;
  const isClosed = () => closed;

  const vttPath = (meetingId: string) => join(folder, `${meetingId}.vtt`);
  const jsonPath = (meetingId: string) => join(folder, `${meetingId}.json`);

  // A cloud service may number every remote speaker, leaving no line labelled "Them".
  const hasCallAudio = (state: State) => state.callHeard === true || isCall(state.cues);

  // ---- Files ----

  function load(meetingId: string): State {
    const known = states.get(meetingId);
    if (known) return known;
    let saved: Saved = { documentId: null, doneMs: 0, pending: [], savedPath: null };
    let cues: Cue[] = [];
    let gaps: TranscriptGap[] = [];
    let unreadable = false;
    try {
      if (existsSync(jsonPath(meetingId))) {
        saved = { ...saved, ...(JSON.parse(readFileSync(jsonPath(meetingId), "utf8")) as Saved) };
      }
      const vtt =
        saved.savedPath && existsSync(saved.savedPath) ? saved.savedPath : vttPath(meetingId);
      if (existsSync(vtt)) ({ cues, gaps } = readVtt(readFileSync(vtt, "utf8")));
    } catch (error) {
      unreadable = true;
      log.error("transcript.unreadable", { meetingId, message: messageOf(error) });
    }
    // Made, but the app stopped before this Transcript's own file said so (#5195).
    saved.documentId ??= documents.ofMeeting(meetingId);
    const state: State = {
      ...saved,
      // A Transcript begun before #2305 has no mark: its Me and Them lines, or a voice the service
      // told apart on the computer's sound, say the call was heard.
      callHeard:
        saved.callHeard ??
        (isCall(cues) || Object.keys(saved.voices ?? {}).some((key) => key.includes(":system:"))),
      meetingId,
      cues,
      gaps,
      state: saved.savedPath
        ? "saved"
        : saved.empty
          ? "empty"
          : cues.length > 0
            ? "behind"
            : "waiting",
      problem: null,
      partials: new Map(),
      live: null,
      ending: null,
      unfinished: [],
      failedIfClosed: null,
      catchUps: new Map(),
      restarts: [],
      firstVoice: new Set(),
      lastSwitch: null,
      fellBack: null,
      probe: { audioMs: 0, decodeMs: 0, recorded: false },
      inFile: [...cues],
      separating: null,
      lastIndexed: 0,
      indexWait: null,
      partialTimer: null,
      partialDue: false,
      finishing: null,
      memo: options.memo?.(meetingId) ?? false,
      words: null,
      waitingFrom: null,
      reopened: 0,
      trying: null,
      unreadable,
    };
    states.set(meetingId, state);
    return state;
  }

  // A Transcript an earlier version saved outside the data folder (#763) has its Document on that
  // file: lines written to the data folder's would never reach it.
  const canReopen = (state: State) =>
    !state.unreadable && (state.savedPath === null || state.savedPath === vttPath(state.meetingId));

  /**
   * A stopped Meeting records again (#3762): its Transcript takes the lines that follow in the same
   * file and Document, its own kept as they are, and is saved again at the next Stop. What that
   * Stop hadn't done yet is left for the next one.
   */
  function reopen(state: State): boolean {
    if (!canReopen(state)) return false;
    state.reopened++;
    state.savedPath = null;
    state.finishing = null;
    state.separating = null;
    delete state.speakers;
    state.problem = null;
    state.state = state.cues.length > 0 ? "behind" : "waiting";
    persist(state);
    log.info("transcript.reopened", { meetingId: state.meetingId, lines: state.cues.length });
    return true;
  }

  function writeWhole(path: string, data: string): SnapshotFile {
    mkdirSync(folder, { recursive: true });
    const bytes = Buffer.from(data, "utf8");
    replaceFile(path, bytes);
    return { path, contentHash: hashBytes(bytes), size: bytes.byteLength, mtimeMs: Date.now() };
  }

  function persist(state: State): void {
    const saved: Saved = {
      documentId: state.documentId,
      doneMs: state.doneMs,
      // The last lines of a stream that ended are lost with the engine, however the app ends: the
      // next start reads their stretch from the recording (#2957, #5195).
      pending: [...state.unfinished, ...notInFile(state)].reduce(addRange, state.pending),
      ...(state.failed?.length && { failed: state.failed }),
      savedPath: state.savedPath,
      ...(state.state === "empty" && { empty: true }),
      ...(state.voices && { voices: state.voices }),
      ...(state.speakers && { speakers: state.speakers }),
      ...(state.callHeard && { callHeard: true }),
    };
    try {
      writeWhole(jsonPath(state.meetingId), JSON.stringify(saved));
    } catch (error) {
      log.error("transcript.saveFailed", { meetingId: state.meetingId, message: messageOf(error) });
    }
  }

  const transcriptOf = (state: State) => writeVtt({ cues: state.cues, gaps: state.gaps });

  /** Writes the lines to the data folder's file, makes the Document on the first, and indexes it again now and then. */
  function writeLines(state: State, { now = false } = {}): void {
    if (state.cues.length === 0 || state.savedPath) return;
    let file: SnapshotFile;
    try {
      file = writeWhole(vttPath(state.meetingId), transcriptOf(state));
    } catch (error) {
      log.error("transcript.writeFailed", {
        meetingId: state.meetingId,
        message: messageOf(error),
      });
      persist(state);
      return;
    }
    state.inFile = [...state.cues];
    persist(state);
    if (!state.documentId) {
      const id = randomUUID();
      state.documentId = id;
      try {
        documents.add(state.meetingId, id, file);
        state.lastIndexed = timers.now();
        persist(state);
      } catch (error) {
        state.documentId = null;
        log.error("transcript.documentFailed", {
          meetingId: state.meetingId,
          message: messageOf(error),
        });
      }
      return;
    }
    if (!documents.find(state.documentId)) return;
    const wait = state.lastIndexed + indexEvery(state.cues.length) - timers.now();
    if (now || wait <= 0) {
      stopWaiting(state);
      index(state);
    } else if (!state.indexWait) {
      const waiting = new AbortController();
      state.indexWait = waiting;
      timers.sleep(wait, waiting.signal).then(
        () => {
          if (state.indexWait !== waiting) return;
          state.indexWait = null;
          index(state);
        },
        () => undefined,
      );
    }
  }

  function stopWaiting(state: State): void {
    state.indexWait?.abort();
    state.indexWait = null;
  }

  function index(state: State): void {
    if (closed || state.savedPath) return;
    state.lastIndexed = timers.now();
    documents.check(vttPath(state.meetingId)).catch((error: unknown) => {
      log.error("transcript.indexFailed", {
        meetingId: state.meetingId,
        message: messageOf(error),
      });
    });
  }

  // ---- What the engine says ----

  function owner(stream: string): {
    state: State;
    baseMs: number;
    live: boolean;
    source: AudioSource;
    speaker: string | null;
    callSound: boolean;
    reading?: Reading;
    separateAfterStop?: boolean;
  } | null {
    for (const state of states.values()) {
      const live = state.live;
      for (const source of SOURCES) {
        const own = live?.streams[source];
        if (live && own && stream === own.stream) {
          return {
            state,
            baseMs: own.baseMs,
            separateAfterStop: own.separateAfterStop,
            live: true,
            source,
            speaker: speakerOf(source, state.callHeard === true, state.memo),
            callSound: state.callHeard === true,
          };
        }
      }
      const reading = state.catchUps.get(stream);
      if (reading) {
        return {
          state,
          live: false,
          baseMs: reading.baseMs,
          separateAfterStop: reading.separateAfterStop,
          source: reading.source,
          speaker: reading.speaker(),
          // Its microphone is "Me" exactly when the computer's sound was recorded with it.
          callSound: reading.source === "system" || reading.speaker() === SPEAKER_ME,
          reading,
        };
      }
    }
    return null;
  }

  /**
   * The computer's sound has had sound in it: the microphone is the User's. Until now it gave no
   * line, so every line so far is the microphone's, whatever the engine or a cloud service called
   * it, those read back from the file after a restart too (#2305).
   */
  function heardCall(state: State): void {
    if (state.callHeard || state.memo) return;
    state.callHeard = true;
    for (const cue of state.cues) cue.speaker = SPEAKER_ME;
    for (const heard of state.partials.values()) heard.speaker = SPEAKER_ME;
    persist(state);
    writeLines(state);
    options.changed();
  }

  // The words of DESIGN.md › Speakers, as the speaker pass (./speakerPass) writes them after
  // the call. In a call the microphone is the User's: its lines stay "Me", so echo removal still
  // applies. The other side is "Them" while one voice speaks; once a second does, the first's
  // lines become "Speaker 1". A room's voices are "Speaker 1, 2…". Labels are per stream: a new
  // session's "1" is a new person.
  function voiceOf(
    state: State,
    stream: string,
    source: AudioSource,
    callSound: boolean,
    label: string,
    final: boolean,
  ): string {
    if (source === "microphone" && callSound) return SPEAKER_ME;
    const voices = state.voices ?? {};
    const key = `${stream}:${label}`;
    const side = `:${source}:`;
    const before = Object.keys(voices).filter((each) => each.includes(side)).length;
    const number = voices[key] ?? before + 1;
    if (final) {
      voices[key] = number;
      state.voices = voices;
    }
    if (source !== "system") return numberedVoice(number);
    if (number === 1 && before <= 1) return SPEAKER_THEM;
    if (final) {
      for (const cue of state.firstVoice) cue.speaker = numberedVoice(1);
      state.firstVoice.clear();
    }
    return numberedVoice(number);
  }

  function addCue(state: State, cue: Cue): void {
    if (isEcho(cue, state.cues)) return;
    // Lines caught up from disk fill in before later ones: keep them in time order.
    let at = state.cues.length;
    while (at > 0 && (state.cues[at - 1] as Cue).startMs > cue.startMs) at--;
    state.cues.splice(at, 0, cue);
    // Theirs may come after the echo of it.
    for (const echo of echoedBy(cue, state.cues)) state.cues.splice(state.cues.indexOf(echo), 1);
  }

  // Both sides can speak at once, so each shows (#138); the microphone's echo of theirs doesn't.
  function shownPartials(state: State): MeetingTranscript["partials"] {
    const all = [...state.partials.values()];
    const theirs = all.filter((each) => isTheirs(each.speaker)).map((each) => each.text);
    return all
      .filter((each) => each.speaker !== SPEAKER_ME || !repeats(each.text, theirs))
      .sort((a, b) => a.startMs - b.startMs)
      .map(({ startMs, text, speaker }) => ({ startMs, text, speaker }));
  }

  function heardSegment(segment: SpeechSegment): void {
    if (closed) return;
    const found = owner(segment.stream);
    if (!found) return;
    const { state, baseMs, live } = found;
    const label = found.separateAfterStop ? undefined : segment.speaker;
    const speaker =
      label && found.speaker !== null
        ? voiceOf(state, segment.stream, found.source, found.callSound, label, segment.final)
        : found.speaker;
    const startMs = baseMs + segment.startMs;
    const text = options.lineText
      ? options.lineText(segment.text, meetingWords(state).here)
      : segment.text;
    const previous = state.partials.get(segment.stream);
    const endMs = baseMs + segment.endMs;
    if (!segment.final) {
      if (!live || state.state !== "live") return;
      // Keep the visible draft while the new connection is still rehearing earlier words.
      if (previous?.id === null && endMs < previous.endMs) return;
      state.partials.set(segment.stream, { startMs, endMs, text, id: segment.id, speaker });
      partialChanged(state);
      return;
    }
    if (live && (previous?.id === null || previous?.id === segment.id)) {
      state.partials.delete(segment.stream);
    }
    const heard = segment.words ?? [];
    const written = options.lineWords?.(
      segment.text,
      heard.map((word) => word.text),
      meetingWords(state).here,
    );
    const words = alignWords(
      text,
      heard.map((word, at) => ({ text: written?.[at] ?? word.text, ms: baseMs + word.ms })),
      segment.draftWordTimes,
    );
    const cue: Cue = {
      startMs,
      endMs,
      text,
      speaker,
      ...(words.length > 0 && { words }),
    };
    if (text && !(live ? sentAlready : alreadySaid)(state.cues, cue)) {
      const pieces = live ? [] : piecesOf(cue, state.cues);
      if (pieces.length > 0) state.cues = state.cues.filter((each) => !pieces.includes(each));
      addCue(state, cue);
      if (label && speaker === SPEAKER_THEM) state.firstVoice.add(cue);
    }
    if (segment.failed) {
      const speech = { fromMs: startMs, toMs: endMs, source: found.source };
      if (found.reading?.again) found.reading.again.push(speech);
      else state.failed = addFailed(state.failed ?? [], speech);
      persist(state);
    } else if (live && state.live?.engine === "local") {
      probe(state, segment);
    }
    writeLines(state);
    options.changed();
  }

  /** Tells the window of the partial text: at once, then the latest at most every `PARTIAL_EVERY_MS` (#2662). */
  function partialChanged(state: State): void {
    if (state.partialTimer) {
      state.partialDue = true;
      return;
    }
    state.partialDue = false;
    options.changed();
    state.partialTimer = setTimeout(() => {
      state.partialTimer = null;
      if (state.partialDue) partialChanged(state);
    }, PARTIAL_EVERY_MS);
  }

  /** The speed probe: how long decoding takes for the audio it decodes, kept for the next Meeting's choice of model. */
  function probe(state: State, segment: SpeechSegment): void {
    options.decoded?.(
      model.definition.id,
      segment.decodeMs,
      (segment.endMs - segment.startMs) / 1000,
    );
    state.probe.audioMs += segment.endMs - segment.startMs;
    state.probe.decodeMs += segment.decodeMs;
    health.decoded(state.meetingId, segment.endMs - segment.startMs, segment.decodeMs);
    if (state.probe.recorded || state.probe.audioMs < PROBE_MS) return;
    state.probe.recorded = true;
    const ratio = state.probe.decodeMs / state.probe.audioMs;
    options.recordSpeed(model.definition.id, ratio);
    log.info("transcript.speed", {
      meetingId: state.meetingId,
      model: model.definition.id,
      ratio: Math.round(ratio * 100) / 100,
    });
  }

  function heardProgress(stream: string, doneMs: number, heardMs = doneMs): void {
    const found = owner(stream);
    const reading = found?.reading;
    if (reading?.doneMs !== undefined) {
      reading.doneMs = Math.max(reading.doneMs, reading.baseMs + doneMs);
      return;
    }
    if (!found?.live || !found.state.live) return;
    const { state } = found;
    const live = found.state.live;
    const own = live.streams[found.source];
    if (!own) return;
    own.doneMs = Math.max(own.doneMs, found.baseMs + doneMs);
    const partial = state.partials.get(stream);
    if (partial?.id === null && own.doneMs >= partial.endMs) {
      state.partials.delete(stream);
      partialChanged(state);
    }
    own.heardMs = Math.max(own.heardMs, own.doneMs, found.baseMs + heardMs);
    const streams = Object.values(live.streams);
    live.doneMs = Math.max(live.doneMs, Math.min(...streams.map((each) => each.doneMs)));
    live.heardMs = Math.max(
      live.heardMs,
      live.doneMs,
      Math.min(...streams.map((each) => each.heardMs)),
    );
    if (live.pendingFrom === null) state.doneMs = live.doneMs;
  }

  /** The engine's process stopped: started again, the stretch it lost marked, unless it keeps stopping. */
  function engineStopped(reason: string): void {
    if (closed) return;
    engineStops++;
    log.warn("transcript.engineStopped", { reason });
    for (const state of states.values()) {
      const live = state.live;
      if (!live?.started) continue;
      const lost = { fromMs: live.doneMs, toMs: Math.max(live.doneMs, live.pushedMs) };
      if (live.pendingFrom === null && lost.toMs > lost.fromMs) {
        state.gaps.push({ ...lost, reason: "restarted" });
        state.pending = addRange(state.pending, lost);
      }
      state.partials.clear();
      const now = Date.now();
      state.restarts = [...state.restarts.filter((at) => now - at < RESTARTS_WITHIN_MS), now];
      live.started = false;
      live.stream = `${state.meetingId}:${++streams}`;
      live.streams = {};
      live.doneMs = live.pushedMs;
      live.heardMs = live.doneMs;
      if (state.restarts.length > MAX_RESTARTS) {
        live.pendingFrom ??= live.pushedMs;
        state.state = "behind";
        state.problem = { kind: "engine", message: reason };
        health.add(state.meetingId, { kind: "behind", atMs: lost.fromMs });
      } else {
        startEngine(state);
        health.add(state.meetingId, {
          kind: "restarted",
          atMs: lost.fromMs,
          gapMs: lost.toMs - lost.fromMs,
        });
      }
      writeLines(state, { now: true });
      persist(state);
    }
    options.changed();
  }

  /** The engine unloaded its models after a long idle (#2673): nothing failed, and its next audio starts it again. */
  function engineUnloaded(): void {
    if (closed) return;
    log.info("transcript.engineUnloaded", {});
    for (const state of states.values()) {
      const live = state.live;
      if (!live?.started) continue;
      // The process ends only with no stream open: audio still sent on a stream the core holds was
      // never decoded, so it is a gap from that stream's own progress and read again from the kept
      // audio after Stop, as a crash's is (#2673). A pause's finished stream has left
      // `live.streams` already, and its last stretch is transcribed, so it is no gap.
      const open = Object.values(live.streams);
      if (open.length > 0) {
        const from = Math.min(...open.map((each) => each.doneMs));
        const lost = { fromMs: from, toMs: Math.max(from, live.pushedMs) };
        if (live.pendingFrom === null && lost.toMs > lost.fromMs) {
          state.gaps.push({ ...lost, reason: "restarted" });
          state.pending = addRange(state.pending, lost);
        }
      }
      live.started = false;
      live.unloaded = true;
      live.stream = `${state.meetingId}:${++streams}`;
      live.streams = {};
      live.doneMs = live.pushedMs;
      live.heardMs = live.doneMs;
      state.partials.clear();
    }
    options.changed();
  }

  /** The transcriber moved a stream to another engine (#141, #462): the Meeting's health says when, and why. */
  function heardSwitch(change: EngineSwitch): void {
    const found = owner(change.stream);
    if (!found) return;
    const { state } = found;
    const atMs = found.live && state.live ? state.live.pushedMs : found.baseMs;
    const { from, to, reason } = change;
    const last = state.lastSwitch;
    if (
      last?.from === from &&
      last.to === to &&
      last.reason === reason &&
      Math.abs(atMs - last.atMs) < SWITCH_TOGETHER_MS
    ) {
      return;
    }
    state.lastSwitch = { from, to, reason, atMs };
    health.add(state.meetingId, { kind: "switched", atMs, from, to, reason });
  }

  function heardLost(stream: string, loss: CloudLoss, code?: number): void {
    if (closed) return;
    const found = owner(stream);
    if (!found) return;
    log.warn("transcript.cloudLost", {
      meetingId: found.state.meetingId,
      source: found.source,
      loss,
      code,
    });
    if (found.reading) {
      found.reading.lost = true;
      return;
    }
    const live = found.state.live;
    if (!live) return;
    if (
      live.engine === "soniox" &&
      loss === "dropped" &&
      transientSonioxLoss(code) &&
      reconnect(found.state, live, found.source)
    )
      return;
    leaveCloud(found.state, live, loss);
  }

  function reconnect(state: State, live: Live, source: AudioSource): boolean {
    const old = live.streams[source];
    if (!old?.replay || !live.started || live.pendingFrom !== null) return false;
    const waiting = old.replay.from(Math.round((old.doneMs - old.baseMs) * SAMPLE_RATE_MS));
    if (!waiting) return false;
    const replacement: LiveStream = {
      stream: streamName(`${state.meetingId}:${++streams}`, source),
      baseMs: old.doneMs,
      doneMs: old.doneMs,
      heardMs: old.doneMs,
      // Soniox numbers voices afresh on each connection. Only the acoustic pass can
      // match these voices to people already heard before the disconnect.
      separateAfterStop: Object.keys(state.voices ?? {}).some((key) =>
        key.startsWith(`${old.stream}:`),
      ),
      waiting,
    };
    live.streams[source] = replacement;
    const partial = state.partials.get(old.stream);
    if (partial) {
      state.partials.delete(old.stream);
      state.partials.set(replacement.stream, { ...partial, id: null });
    }
    options.changed();
    const stillWaiting = () =>
      !closed &&
      state.live === live &&
      live.started &&
      live.pendingFrom === null &&
      live.streams[source] === replacement &&
      replacement.waiting;
    setTimeout(() => {
      if (!stillWaiting() || !live.cloud) return;
      const reason = gateClosed(live) ?? (counted(live, live.cloud.openMs) ? null : "cap");
      if (reason) {
        leaveCloud(state, live, reason);
        return;
      }
      replacement.retryTimeout = setTimeout(() => {
        if (stillWaiting()) leaveCloud(state, live, "dropped");
      }, 4000);
      log.info("transcript.cloudReconnecting", { meetingId: state.meetingId, source });
      transcriber.open(replacement.stream, live.cloud.stream);
    }, 1000);
    return true;
  }

  // Dropped, refused, out of credit or the gate closed: the cloud's streams are dropped, nothing
  // they queued is sent, and the stretch this computer didn't hear is transcribed after Stop. At
  // the cap, the streams finish with what they were already sent. A new key for the same service
  // opens the streams again on it, from the next audio (#866). Resolves once the transcription
  // process has dropped the streams.
  function leaveCloud(state: State, live: Live, reason: Leaving): Promise<void> {
    if (live.engine === "local") return Promise.resolve();
    const route = live.engine;
    const atMs = live.pushedMs;
    const failed = reason === "dropped" || reason === "refused" || reason === "credit";
    let dropped: Promise<void> | null = null;
    if (reason === "cap") {
      if (live.started) finishStreams(state, live, atMs);
    } else {
      dropped = dropStreams(live);
      if (live.started && live.pendingFrom === null) {
        let fromMs = atMs;
        for (const source of SOURCES) {
          const own = live.streams[source];
          if (!own) continue;
          fromMs = Math.min(fromMs, own.doneMs);
          state.pending = addRange(state.pending, { fromMs: own.doneMs, toMs: atMs, source });
        }
        if (failed && fromMs < atMs) state.gaps.push({ fromMs, toMs: atMs, reason: "cloud" });
      }
    }
    if (reason === "refused" && live.cloud) options.cloud?.refuse(route, live.cloud.stream);
    live.engine = "local";
    live.cloud = null;
    live.started = false;
    live.stream = `${state.meetingId}:${++streams}`;
    live.streams = {};
    live.doneMs = live.pushedMs;
    live.heardMs = live.doneMs;
    live.backlogEnd = live.pushedMs;
    state.partials.clear();
    if (reason === "renew" && options.cloud) {
      live.choosing = true;
      log.info("transcript.cloudRenewed", { meetingId: state.meetingId, route });
      choose(state, live, options.cloud);
      persist(state);
      options.changed();
      return dropped ?? Promise.resolve();
    }
    if (reason !== "user" && reason !== "renew") state.fellBack = { route, atMs, reason };
    health.add(state.meetingId, {
      kind: "switched",
      atMs,
      from: "cloud",
      to: "local",
      reason: failed ? "failed" : reason === "cap" ? "cap" : "user",
    });
    if (dropped) {
      // Loading this computer's engine waits for the drop: a process stopped for not confirming
      // it then fails no load, and the next one loads afresh (#2702).
      void dropped.then(() => {
        if (closed || state.live !== live) return;
        startEngine(state);
        options.changed();
      });
    } else {
      startEngine(state);
    }
    writeLines(state, { now: true });
    persist(state);
    options.changed();
    return dropped ?? Promise.resolve();
  }

  function gateClosed(live: Live): Leaving | null {
    if (live.engine === "local") return null;
    if (!live.cloud) return "user";
    const now = options.cloud?.sending(live.engine, live.cloud.stream) ?? "stopped";
    return now === "ok" ? null : now === "stopped" ? "user" : now;
  }

  function heardOpened(stream: string): void {
    if (closed) return;
    const found = owner(stream);
    const live = found?.state.live;
    const own = found?.live && live ? live.streams[found.source] : undefined;
    if (!found || !live || !own?.waiting) return;
    const leaving = gateClosed(live);
    if (leaving) {
      leaveCloud(found.state, live, leaving);
      return;
    }
    if (!counted(live, msOf(own.waiting))) {
      leaveCloud(found.state, live, "cap");
      return;
    }
    if (own.retryTimeout) {
      clearTimeout(own.retryTimeout);
      delete own.retryTimeout;
      log.info("transcript.cloudReconnected", {
        meetingId: found.state.meetingId,
        source: found.source,
      });
    }
    const waiting = own.waiting;
    delete own.waiting;
    for (const samples of waiting) transcriber.push(stream, samples);
  }

  transcriber.listen({
    segment: heardSegment,
    progress: heardProgress,
    // Not the engine's message: one from a cloud service could quote what it was sent.
    failed: (stream) => log.warn("transcript.decodeFailed", { stream }),
    stopped: engineStopped,
    unloaded: engineUnloaded,
    switched: heardSwitch,
    lost: heardLost,
    opened: heardOpened,
  });

  // ---- Live ----

  function meetingWords(state: State): MeetingWords {
    if (state.words === null) {
      try {
        state.words = options.wordsOf?.(state.meetingId) ?? NO_WORDS;
      } catch (error) {
        log.warn("transcript.wordsUnread", {
          meetingId: state.meetingId,
          message: messageOf(error),
        });
        state.words = NO_WORDS;
      }
    }
    return state.words;
  }

  function tellWords(state: State, stream: string): void {
    const words = meetingWords(state).here;
    if (words.length > 0) transcriber.words(stream, words);
  }

  function failEngine(state: State, live: Live, message: string): void {
    live.pendingFrom ??= live.held[0]?.atMs ?? live.pushedMs;
    live.held = [];
    state.state = "behind";
    log.warn("transcript.engineFailed", { meetingId: state.meetingId, message });
    state.problem = { kind: "engine", message };
    options.changed();
  }

  /** Starts the engine for the live stream, once the model is downloaded; the audio waits meanwhile. */
  function startEngine(state: State): void {
    const live = state.live;
    if (!live || live.started || live.choosing || live.pendingFrom !== null) return;
    if (live.engine !== "local") {
      startCloud(state, live);
      return;
    }
    // Ready too: a speech model from before #2662 gets its streaming model in the background.
    model.ensure();
    if (model.status().state !== "ready") {
      live.waitedForModel = true;
      state.state = "preparing";
      return;
    }
    if (state.state !== "behind") state.state = "preparing";
    void (options.prepareLineText?.() ?? Promise.resolve(true)).then((scriptReady) => {
      if (closed || state.live !== live) return;
      if (!scriptReady) {
        failEngine(state, live, "Couldn't load the Chinese script converter.");
        return;
      }
      void model.load().then((loaded) => {
        if (closed || state.live !== live) return;
        if (!loaded) {
          failEngine(state, live, model.status().error?.message ?? "");
          return;
        }
        live.started = true;
        state.state = "live";
        state.problem = null;
        // Replay only the recent tail so old audio cannot monopolize the decoder as live text starts (#1252).
        const last = live.held.at(-1);
        if (last && live.waitedForModel) {
          deferHeldAudio(state, live, last.atMs + last.lengthMs - LIVE_START_TAIL_MS);
          persist(state);
        }
        live.waitedForModel = false;
        const held = live.held;
        live.held = [];
        for (const audio of held) pushTracks(state, live, audio);
        live.backlogEnd = live.pushedMs;
        options.changed();
      });
    });
  }

  function startCloud(state: State, live: Live): void {
    live.started = true;
    state.state = "live";
    state.problem = null;
    const held = live.held;
    live.held = [];
    for (const audio of held) {
      if (!live.started) {
        live.held.push(audio);
        continue;
      }
      pushTracks(state, live, audio);
    }
    live.backlogEnd = live.pushedMs;
    options.changed();
  }

  // Counted as it is sent, not while held for a connection that may never open.
  function counted(live: Live, ms: number): boolean {
    const cloud = live.cloud;
    if (!cloud) return true;
    while (cloud.aheadMs < ms) {
      if (!cloud.meter.add(COUNTED_AHEAD_MS)) return false;
      cloud.aheadMs += COUNTED_AHEAD_MS;
    }
    cloud.aheadMs -= ms;
    return true;
  }

  function pushTracks(state: State, live: Live, audio: TrackedAudio): void {
    if (live.engine !== "local") {
      const sent = SOURCES.flatMap((source) => {
        const samples = audio[source];
        return samples && live.streams[source] && !live.streams[source].waiting ? [samples] : [];
      });
      const opening = SOURCES.filter((source) => audio[source] && !live.streams[source]).length;
      const setupMs = opening * (live.cloud?.openMs ?? 0);
      const leaving = gateClosed(live) ?? (counted(live, msOf(sent) + setupMs) ? null : "cap");
      if (leaving) {
        leaveCloud(state, live, leaving);
        if (live.started) pushTracks(state, live, audio);
        else live.held.push(audio);
        return;
      }
    }
    for (const source of SOURCES) {
      const samples = audio[source];
      if (!samples) {
        if (source === "microphone") endMicrophone(state, live, audio.atMs);
        continue;
      }
      let own = live.streams[source];
      if (!own) {
        const startMs = source === "microphone" ? audio.microphoneAtMs : audio.atMs;
        own = {
          stream: streamName(
            live.stream,
            source,
            source === "microphone" ? live.microphoneStreams++ : 0,
          ),
          baseMs: startMs,
          doneMs: startMs,
          heardMs: startMs,
          ...(live.cloud && { waiting: [] }),
          ...(live.engine === "soniox" && { replay: new SonioxReplay(BEHIND_MS * SAMPLE_RATE_MS) }),
        };
        live.streams[source] = own;
        if (live.cloud) transcriber.open(own.stream, live.cloud.stream);
        else tellWords(state, own.stream);
      }
      own.replay?.push(samples);
      if (own.waiting) own.waiting.push(samples);
      else transcriber.push(own.stream, samples);
    }
    live.pushedMs = audio.atMs + audio.lengthMs;
  }

  function endMicrophone(state: State, live: Live, atMs: number): void {
    const own = live.streams.microphone;
    if (!own) return;
    delete live.streams.microphone;
    if (state.partials.delete(own.stream)) partialChanged(state);
    if (own.waiting) {
      // A cloud stream that never opened has sent nothing: this computer transcribes its stretch.
      transcriber.drop(own.stream);
      state.pending = addRange(state.pending, {
        fromMs: own.baseMs,
        toMs: atMs,
        source: "microphone",
      });
      return;
    }
    const reading: Reading & { doneMs: number } = {
      baseMs: own.baseMs,
      doneMs: own.doneMs,
      source: "microphone",
      separateAfterStop: own.separateAfterStop,
      speaker: () => speakerOf("microphone", state.callHeard === true, state.memo),
    };
    state.catchUps.set(own.stream, reading);
    const stretch = { fromMs: reading.doneMs, toMs: atMs, source: reading.source };
    state.unfinished.push(stretch);
    persist(state);
    let drop = () => {};
    const dropped = new Promise<void>((resolve) => {
      drop = resolve;
    });
    const done: Promise<void> = Promise.race([transcriber.finish(own.stream), dropped])
      .then(
        () => {
          if (reading.lost) {
            state.pending = addRange(state.pending, { ...stretch, fromMs: reading.doneMs });
          }
        },
        (error: unknown) => {
          if (closed) return;
          log.warn("transcript.endFailed", {
            meetingId: state.meetingId,
            message: messageOf(error),
          });
          state.pending = addRange(state.pending, stretch);
        },
      )
      .finally(() => {
        state.catchUps.delete(own.stream);
        live.finishing = live.finishing.filter((each) => each.done !== done);
        state.unfinished = state.unfinished.filter((each) => each !== stretch);
        if (closed) return;
        writeLines(state);
        options.changed();
      });
    live.finishing.push({ stream: own.stream, reading, done, drop });
  }

  function dropStreams(live: Live): Promise<void> {
    const dropped = Object.values(live.streams).map((own) => own.stream);
    for (const each of live.finishing) {
      dropped.push(each.stream);
      // Its stretch is transcribed from the audio after Stop, as any stream lost is.
      each.reading.lost = true;
      each.drop();
    }
    if (live.engine !== "local") return transcriber.dropCloud(dropped);
    for (const stream of dropped) transcriber.drop(stream);
    return Promise.resolve();
  }

  function send(state: State, live: Live, audio: TrackedAudio): void {
    if (!live.started || live.pendingFrom !== null) return;
    pushTracks(state, live, audio);
    if (!live.started) return;
    // Behind is the engine not keeping up, which a cloud service's answers and this computer's
    // queue show; what is safe to replay after a lost connection stays `doneMs`.
    if (live.pushedMs - Math.max(live.heardMs, live.doneMs, live.backlogEnd) > BEHIND_MS)
      fallBehind(state, live);
  }

  /** Live text stops; the rest is transcribed after Stop. */
  function fallBehind(state: State, live: Live): void {
    dropStreams(live);
    live.stream = `${state.meetingId}:${++streams}`;
    live.streams = {};
    live.started = false;
    live.pendingFrom = live.doneMs;
    state.state = "behind";
    state.partials.clear();
    // The figures that tell a slow engine from audio that waited too long for it to start (#1700).
    log.info("transcript.fellBehind", {
      meetingId: state.meetingId,
      pushedMs: live.pushedMs,
      heardMs: live.heardMs,
      backlogEndMs: live.backlogEnd,
      decodedMs: state.probe.audioMs,
      decodeMs: state.probe.decodeMs,
    });
    health.add(state.meetingId, { kind: "behind", atMs: live.doneMs });
    persist(state);
    options.changed();
  }

  function choose(state: State, live: Live, cloud: NonNullable<TranscriptsOptions["cloud"]>): void {
    Promise.all([cloud.start(meetingWords(state).sent), options.prepareLineText?.() ?? true]).then(
      ([start, scriptReady]) => {
        if (closed || state.live !== live) return;
        live.choosing = false;
        if (!scriptReady) {
          failEngine(state, live, "Couldn't load the Chinese script converter.");
          return;
        }
        if (start && "refused" in start) {
          const reason = start.refused === "key" ? "refused" : start.refused;
          state.fellBack = { route: start.route, atMs: live.pushedMs, reason };
          health.add(state.meetingId, {
            kind: "switched",
            atMs: live.pushedMs,
            from: "cloud",
            to: "local",
            reason: reason === "refused" ? "failed" : reason === "cap" ? "cap" : "user",
          });
        } else if (start) {
          live.engine = start.route;
          live.cloud = {
            stream: start.stream,
            meter: start.meter,
            aheadMs: 0,
            openMs: start.openMs,
          };
          log.info("transcript.cloud", { meetingId: state.meetingId, route: start.route });
        }
        startEngine(state);
        options.changed();
      },
      (error: unknown) => {
        if (closed || state.live !== live) return;
        live.choosing = false;
        log.warn("transcript.cloudUnavailable", {
          meetingId: state.meetingId,
          message: messageOf(error),
        });
        startEngine(state);
        options.changed();
      },
    );
  }

  function feed(state: State, audio: TrackedAudio | null): void {
    const live = state.live;
    if (!audio || !live || live.pendingFrom !== null) return;
    if (live.started) {
      send(state, live, audio);
      return;
    }
    live.held.push(audio);
    if (live.unloaded) {
      live.unloaded = false;
      startEngine(state);
    }
    // Audio that waited too long is transcribed after Stop: live text starts from what is left.
    deferHeldAudio(state, live, audio.atMs + audio.lengthMs - HELD_MS);
  }

  function deferHeldAudio(state: State, live: Live, beforeMs: number): void {
    let old = live.held[0];
    while (old && old.atMs < beforeMs) {
      live.held.shift();
      const end = old.atMs + old.lengthMs;
      state.pending = addRange(state.pending, { fromMs: old.atMs, toMs: end });
      live.doneMs = end;
      live.heardMs = live.doneMs;
      live.pushedMs = end;
      old = live.held[0];
    }
  }

  model.onReady(() => {
    for (const state of states.values()) {
      if (state.live && !state.live.started) startEngine(state);
      if (state.state === "finishing" && !state.finishing) {
        startFinish(state);
      }
    }
    options.changed();
  });

  // ---- Finishing ----

  const nothingToRead = (state: State) =>
    state.cues.length === 0 && state.pending.length === 0 && !state.failed?.length;

  function nothingSaid(state: State): boolean {
    if (!nothingToRead(state) || state.ending) return false;
    state.state = "empty";
    persist(state);
    return true;
  }

  function startFinish(state: State): void {
    const started = Promise.resolve();
    state.finishing = started;
    const running = finish(state, state.reopened);
    // A finish that waits for the model returned at once and set this back to null, for `onReady`.
    if (state.finishing === started) state.finishing = running;
  }

  function recordGap(meetingId: string, gap: TranscriptGap): void {
    const state = load(meetingId);
    if (state.savedPath) return;
    if (gap.reason === "muted") state.gaps.push(gap);
    else state.gaps = withGap(state.gaps, gap);
    writeLines(state, { now: true });
    options.changed();
  }

  /** Ends a wait for the system's permission at `toMs`: the stretch it took is a gap that says so. */
  function closeWaiting(state: State, toMs: number): void {
    const fromMs = state.waitingFrom;
    if (fromMs === null) return;
    state.waitingFrom = null;
    if (toMs - fromMs < MIN_GAP_MS) return;
    state.gaps = withGap(state.gaps, { fromMs, toMs, reason: "permission" });
  }

  /** Transcribes a stretch from the audio on disk, each source on its own; the part with no audio left is a gap. */
  async function catchUp(state: State, range: Range, again?: FailedSpeech[]): Promise<void> {
    const stopsBefore = engineStops;
    const recorded = options.partsOf(state.meetingId);
    const parts = partsIn(recorded, range);
    // Microphone recovery still needs the computer's audio to cancel its echo.
    const toTranscribe =
      range.source === "microphone" ? parts.filter((part) => part.source === "microphone") : parts;
    const reason = options.audioDeleted(state.meetingId) ? "lost" : "uncaptured";
    const sides = state.callHeard ? SOURCES : SOURCES.filter((side) => side === "microphone");
    for (const { fromMs, toMs } of withoutAudio(range, recorded, state.gaps, sides)) {
      state.gaps = withGap(state.gaps, { fromMs, toMs, reason });
    }
    if (toTranscribe.length === 0) return;
    if (options.prepareLineText && !(await options.prepareLineText())) {
      throw new EngineError("Couldn't load the Chinese script converter.");
    }
    const pauses = state.gaps.filter((gap) => gap.reason === "muted");
    const prefix = `${state.meetingId}:catch-up:${++streams}`;
    const opened: string[] = [];
    let microphoneStreams = 0;
    let microphoneOpen = false;
    try {
      const tracks = createTracks(range.fromMs);
      const end = Math.min(
        range.toMs,
        Math.max(...toTranscribe.map((part) => part.offsetMs + part.durationMs)),
      );
      // No chunk crosses the edge of a stretch the microphone was paused: it sends nothing for one.
      const edges = pauses.flatMap((pause) => [pause.fromMs, pause.toMs]);
      for (let from = range.fromMs, to = from; from < end; from = to) {
        to = Math.min(end, from + CATCH_UP_CHUNK_MS, ...edges.filter((edge) => edge > from));
        const paused = pauses.some((pause) => pause.fromMs <= from && pause.toMs >= to);
        for (const part of parts) {
          const partEnd = part.offsetMs + part.durationMs;
          if (part.offsetMs >= to || partEnd <= from) continue;
          const samples = await whileOpen(isClosed, samplesOf(part));
          const first = Math.max(0, Math.round((from - part.offsetMs) * SAMPLE_RATE_MS));
          const last = Math.min(samples.length, Math.round((to - part.offsetMs) * SAMPLE_RATE_MS));
          if (last > first) {
            tracks.put(
              part.source,
              samples.subarray(first, last),
              part.offsetMs + first / SAMPLE_RATE_MS,
            );
          }
        }
        // Another recording may have started the engine again: it would read on as from the start.
        if (engineStops !== stopsBefore)
          throw new EngineError("The transcription process stopped.");
        const audio = tracks.flush();
        if (range.source !== "microphone" && audio?.system?.some((sample) => sample !== 0)) {
          heardCall(state);
        }
        for (const source of SOURCES) {
          if (range.source !== undefined && source !== range.source) continue;
          const track = audio?.[source];
          if (!audio || !track) continue;
          if (source === "microphone" && paused) {
            if (microphoneOpen) microphoneStreams++;
            microphoneOpen = false;
            continue;
          }
          if (source === "microphone") microphoneOpen = true;
          const stream = streamName(
            prefix,
            source,
            source === "microphone" ? microphoneStreams : 0,
          );
          if (!state.catchUps.has(stream)) {
            state.catchUps.set(stream, {
              baseMs: audio.atMs,
              source,
              speaker: () => speakerOf(source, state.callHeard === true, state.memo),
              ...(again && { again }),
            });
            opened.push(stream);
            tellWords(state, stream);
          }
          transcriber.push(stream, track);
        }
      }
      await Promise.all(opened.map((stream) => transcriber.finish(stream))).catch(
        (error: unknown) => {
          throw new EngineError(messageOf(error));
        },
      );
    } finally {
      for (const stream of opened) state.catchUps.delete(stream);
    }
  }

  /** Whether a gap's stretch has been transcribed since: its lines fill it. */
  const filled = (gap: TranscriptGap, done: readonly Range[]) =>
    (gap.reason === "restarted" || gap.reason === "cloud") &&
    done.some((range) => range.fromMs <= gap.fromMs && range.toMs >= gap.toMs);

  const untried = (state: State) => (state.failed ?? []).filter((each) => !each.tried);

  async function loadEngine(): Promise<void> {
    if (await whileOpen(isClosed, model.load())) return;
    throw new EngineError(model.status().error?.message ?? "");
  }

  /** Reads the speech the engine failed on once more: what fails again is a gap (#5203). */
  async function readFailed(state: State, run: number): Promise<void> {
    const { meetingId } = state;
    // Recorded on and stopped again during a second try: what it gives comes first.
    await state.trying?.catch(() => undefined);
    state.trying = tryAgain({
      failed: () => state.failed ?? [],
      over: () => closed || state.reopened !== run,
      keep(failed, ifClosed = null) {
        if (closed) return;
        state.failed = failed;
        state.failedIfClosed = ifClosed;
        writeLines(state);
        persist(state);
        options.changed();
      },
      ready: async (speech) => {
        if (partsIn(options.partsOf(meetingId), speech).length > 0) await loadEngine();
      },
      async read(speech) {
        const again: FailedSpeech[] = [];
        try {
          await whileOpen(isClosed, catchUp(state, speech, again));
          return again;
        } catch (error) {
          if (closed || !(error instanceof EngineError)) throw error;
          log.warn("transcript.secondTryStopped", { meetingId, message: messageOf(error) });
          return null;
        }
      },
    });
    await state.trying;
    if (closed || state.reopened !== run || !state.failed?.length) return;
    if (state.cues.length === 0) throw new EngineError("None of the speech could be read.");
    for (const { fromMs, toMs } of missingStretches(
      state.failed,
      state.cues,
      hasCallAudio(state),
    )) {
      state.gaps = withGap(state.gaps, { fromMs, toMs, reason: "unread" });
      health.add(meetingId, { kind: "notTranscribed", atMs: fromMs, durationMs: toMs - fromMs });
    }
    state.failed = [];
    writeLines(state);
  }

  /**
   * After Stop: the live stream's last lines, then what was left to
   * transcribe, then once more the speech the engine failed on, then the
   * WebVTT file saved to the Output location, where the Document follows it.
   */
  async function finish(state: State, run: number): Promise<void> {
    // A Stop's last lines can come in after the core closed: what is left is finished at the next
    // start (#2957).
    const reopened = () => state.reopened !== run;
    if (closed || reopened()) return;
    try {
      const left = [...state.pending, ...untried(state)];
      if (left.length > 0) {
        // With no audio left to read, what is left becomes gaps without the engine (#687).
        const audio = options.partsOf(state.meetingId);
        const heard = left.some((range) => partsIn(audio, range).length > 0);
        if (heard && model.status().state !== "ready") {
          model.ensure();
          state.finishing = null;
          options.changed();
          return; // goes on when the model is ready (`onReady`)
        }
        if (heard) await loadEngine();
        const done: Range[] = [];
        for (const range of [...state.pending]) {
          if (reopened()) return;
          await whileOpen(isClosed, catchUp(state, range));
          done.push(range);
          state.pending = state.pending.filter((each) => each !== range);
          state.gaps = state.gaps.filter((gap) => !filled(gap, done));
          writeLines(state);
          persist(state);
          options.changed();
        }
      }
      await readFailed(state, run);
      if (reopened()) return;
      await save(state, run);
    } catch (error) {
      if (closed || reopened()) return;
      state.state = "failed";
      state.problem = {
        kind: error instanceof EngineError ? "engine" : "save",
        message: messageOf(error),
      };
      log.warn("transcript.finishFailed", {
        meetingId: state.meetingId,
        message: messageOf(error),
      });
    } finally {
      if (!reopened()) state.finishing = null;
      if (!closed) {
        persist(state);
        options.changed();
      }
    }
    if (!reopened() && state.speakers === "due") separate(state);
  }

  async function save(state: State, run: number): Promise<void> {
    if (state.cues.length === 0) {
      state.state = "empty";
      options.saved?.(state.meetingId);
      return;
    }
    if (!state.documentId) writeLines(state);
    const file = writeWhole(vttPath(state.meetingId), transcriptOf(state));
    state.savedPath = file.path;
    state.state = "saved";
    state.problem = null;
    log.info("transcript.saved", { meetingId: state.meetingId, lines: state.cues.length });
    if (options.speakers && !state.memo) state.speakers = "due";
    // Told now, not once the Document is read: the summary and the window go on from the saved
    // lines, and the reading can wait its turn behind other Documents (#1741).
    options.changed();
    await documents.checkNow(state.documentId, file.path);
    if (state.reopened === run && state.speakers !== "due") options.saved?.(state.meetingId);
  }

  // A Transcript whose who's who is set, by the User or by an earlier pass, keeps it: the User's
  // names and lines hang on its labels (#138), and a pass run again would move them.
  const named = (state: State) =>
    state.documentId !== null && documents.find(state.documentId)?.speakers != null;

  // A quit during the pass leaves it due, for the next start. Whatever else ends it, the notes
  // go ahead with the labels the Transcript has, so a failed pass never holds them up.
  function separate(state: State): void {
    const pass = options.speakers;
    if (!pass || state.separating || closed) return;
    const call = hasCallAudio(state);
    if (!state.savedPath || options.audioDeleted(state.meetingId) || named(state)) {
      settle(state, "done");
      return;
    }
    const run = state.reopened;
    const finished = Promise.withResolvers<void>();
    state.separating = finished.promise;
    options.changed();
    if (call) {
      // The pass runs whatever the notes do with this: they wait for its end at the latest.
      try {
        options.written?.(state.meetingId);
      } catch (error) {
        log.error("transcript.writtenFailed", {
          meetingId: state.meetingId,
          message: messageOf(error),
        });
      }
    }
    const saved = transcriptOf(state);
    const current = () =>
      !closed && states.get(state.meetingId) === state && state.reopened === run;
    pass
      .run(state.meetingId, [...state.cues], call)
      .then(
        (speakers) =>
          current() && !named(state) && speakers && !tellApart(state, speakers, saved)
            ? ("failed" as const)
            : ("done" as const),
        (error: unknown) => {
          log.error("speakers.failed", { meetingId: state.meetingId, message: messageOf(error) });
          return "failed" as const;
        },
      )
      .then((outcome) => {
        if (state.separating === finished.promise) state.separating = null;
        if (current()) settle(state, outcome);
      })
      .catch((error: unknown) => {
        log.error("speakers.settleFailed", {
          meetingId: state.meetingId,
          message: messageOf(error),
        });
      })
      .finally(finished.resolve);
  }

  function settle(state: State, outcome: "done" | "failed"): void {
    state.speakers = outcome;
    persist(state);
    options.changed();
    options.saved?.(state.meetingId);
  }

  function modelProblem(state: State, status: TranscriptionModelStatus): TranscriptProblem | null {
    if (status.state !== "failed") return null;
    if (state.state !== "preparing" && state.state !== "finishing") return null;
    return {
      kind: status.error?.kind === "load" ? "engine" : "download",
      message: status.error?.message ?? "",
    };
  }

  const speakersProblem = (state: State): TranscriptProblem | null =>
    state.speakers === "failed" ? { kind: "speakers", message: "" } : null;

  /**
   * Who the pass found spoke each line, kept as the Transcript's who's who, as the User's choices
   * are (#2839): its file and versions stay, so nothing is indexed or checked again, and every
   * Citation of a line, a call's notes' among them, names who said it from then on. False when
   * it couldn't be kept, so the Transcript says its speakers couldn't be told apart, with Try again.
   */
  function tellApart(state: State, speakers: TranscriptSpeakers, saved: string): boolean {
    const path = state.savedPath;
    const documentId = state.documentId;
    if (!path || documentId === null) return true;
    if (Object.keys(speakers.lines).length === 0 && !speakers.splits) return true;
    try {
      // Its keys are the file's lines: kept only while the file holds the lines told apart.
      if (readFileSync(path, "utf8") !== saved) {
        log.warn("speakers.fileChanged", { meetingId: state.meetingId });
        return true;
      }
      documents.setSpeakers(documentId, speakers);
      return true;
    } catch (error) {
      log.error("speakers.writeFailed", { meetingId: state.meetingId, message: messageOf(error) });
      return false;
    }
  }

  function finishStreams(state: State, live: Live, endMs: number): void {
    const ending: { stream: string; reading: Reading & { doneMs: number } }[] = [];
    for (const source of SOURCES) {
      const own = live.streams[source];
      if (!own) continue;
      if (own.waiting) {
        transcriber.drop(own.stream);
        delete live.streams[source];
        state.pending = addRange(state.pending, { fromMs: own.baseMs, toMs: endMs, source });
        continue;
      }
      const reading = {
        baseMs: own.baseMs,
        doneMs: own.doneMs,
        source,
        separateAfterStop: own.separateAfterStop,
        speaker: () => speakerOf(source, state.callHeard === true, state.memo),
      };
      ending.push({ stream: own.stream, reading });
      state.catchUps.set(own.stream, reading);
    }
    const stretch = { fromMs: live.doneMs, toMs: endMs };
    state.unfinished.push(stretch);
    const before = state.ending;
    const done: Promise<void> = Promise.all([
      before,
      ...ending.map(({ stream }) => transcriber.finish(stream)),
      ...live.finishing.map((each) => each.done),
    ])
      .then(
        () => {
          for (const { reading } of ending) {
            if (!reading.lost) continue;
            state.pending = addRange(state.pending, {
              fromMs: reading.doneMs,
              toMs: endMs,
              source: reading.source,
            });
          }
          state.doneMs = Math.max(state.doneMs, endMs);
        },
        (error: unknown) => {
          if (closed) return;
          log.warn("transcript.endFailed", {
            meetingId: state.meetingId,
            message: messageOf(error),
          });
          state.pending = addRange(state.pending, stretch);
        },
      )
      .finally(() => {
        for (const { stream } of ending) state.catchUps.delete(stream);
        if (state.ending === done) state.ending = null;
        state.unfinished = state.unfinished.filter((each) => each !== stretch);
        if (closed) return;
        writeLines(state, { now: true });
        persist(state);
      });
    state.ending = done;
  }

  /**
   * An hour nothing came in isn't read as an hour of silence: what comes after it, from `atMs`, is
   * read on its own, as after a sleep.
   */
  function passOver(state: State, { tracks, callSound }: Live, atMs: number): void {
    if (atMs - tracks.endMs <= NOTHING_CAME_MS) return;
    endLive(state, tracks.endMs);
    beginLive(state, atMs, callSound);
  }

  function beginLive(state: State, offsetMs: number, callSound: () => boolean): void {
    const live: Live = {
      stream: `${state.meetingId}:${++streams}`,
      engine: "local",
      cloud: null,
      choosing: options.cloud !== undefined,
      tracks: createTracks(offsetMs),
      streams: {},
      microphoneStreams: 0,
      finishing: [],
      started: false,
      unloaded: false,
      held: [],
      pushedMs: offsetMs,
      doneMs: offsetMs,
      heardMs: offsetMs,
      pendingFrom: null,
      waitedForModel: false,
      backlogEnd: offsetMs,
      callSound,
    };
    state.live = live;
    state.fellBack = null;
    state.problem = state.problem?.kind === "engine" ? state.problem : null;
    state.state = "preparing";
    options.speakers?.prepare();
    if (options.cloud) choose(state, live, options.cloud);
    else startEngine(state);
    options.changed();
  }

  function endLive(state: State, endMs: number): void {
    const live = state.live;
    if (!live) return;
    closeWaiting(state, endMs);
    feed(state, live.tracks.flush());
    const leaving = gateClosed(live);
    if (leaving) leaveCloud(state, live, leaving);
    state.live = null;
    state.partials.clear();
    if (live.started && live.pendingFrom === null) {
      finishStreams(state, live, endMs);
    } else {
      state.pending = addRange(state.pending, {
        fromMs: live.pendingFrom ?? live.doneMs,
        toMs: endMs,
      });
    }
    persist(state);
    options.changed();
  }

  return {
    heardCallAudio(meetingId: string): boolean {
      return hasCallAudio(load(meetingId));
    },

    confirmedCues(meetingId: string): readonly Cue[] {
      return load(meetingId).cues;
    },

    /** Where the Transcript's last line ends, in ms of the Meeting's time; 0 with none. */
    linesEndAt(meetingId: string): number {
      return Math.max(0, ...load(meetingId).cues.map((cue) => cue.endMs));
    },

    /**
     * Indexes a recording Meeting's Transcript again now, for a Question asked during the call
     * (#144, #462): leaves the Document marked waiting before returning and returns the superseded
     * hash (or null when unchanged, empty, or saved).
     */
    async refresh(meetingId: string, { waitForPassages = false } = {}): Promise<string | null> {
      const state = states.get(meetingId);
      if (closed || !state?.documentId || state.savedPath || state.cues.length === 0) return null;
      stopWaiting(state);
      state.lastIndexed = timers.now();
      return await documents.refresh(state.documentId, vttPath(meetingId), waitForPassages);
    },

    /**
     * Whether `path` is a Transcript file this module writes and times the reads of: from the line
     * that made its Document until it is saved (#3055).
     */
    timesReads(path: string): boolean {
      for (const state of states.values()) {
        if (state.documentId && !state.savedPath && vttPath(state.meetingId) === path) return true;
      }
      return false;
    },

    /**
     * The Meeting's Note was read again after it changed (#1031). While the Meeting is transcribed
     * live, the words for this computer are gathered from it again and each stream open on this
     * computer is told them, from its next stretch on: a name written there during the call is in
     * the lines that follow. A cloud stream keeps the words it was opened with.
     */
    noteRead(meetingId: string): void {
      const state = states.get(meetingId);
      if (closed || !state?.live || state.words === null) return;
      const told = state.words.here;
      try {
        state.words = options.wordsOf?.(meetingId, state.words) ?? state.words;
      } catch (error) {
        log.warn("transcript.wordsUnread", { meetingId, message: messageOf(error) });
        return;
      }
      const { here } = state.words;
      if (here.length === told.length && here.every((word, at) => word === told[at])) return;
      if (state.live.engine !== "local") return;
      for (const own of Object.values(state.live.streams)) transcriber.words(own.stream, here);
    },

    /**
     * The newest line said, by `speaker` when given (a live line's "Me" or "Them", which is
     * anyone told apart too), for the heading over help during the call; null before there is one.
     */
    newestLine(
      meetingId: string,
      speaker?: string,
    ): { text: string; speaker: string | null } | null {
      const cues = states.get(meetingId)?.cues ?? [];
      const said = (each: Cue) =>
        speaker === undefined ||
        each.speaker === speaker ||
        (speaker === SPEAKER_THEM && isTheirs(each.speaker));
      const cue = cues.findLast(said);
      return cue ? { text: cue.text, speaker: cue.speaker } : null;
    },

    /** Removes the files of Transcripts deleted permanently: the App's own, never a .vtt the User added. */
    dropPurged(): void {
      for (const path of options.purgedPaths?.() ?? []) {
        try {
          rmSync(path, { force: true });
          rmSync(path.replace(/\.vtt$/, ".json"), { force: true });
        } catch (error) {
          // Left for the next start: a failed cleanup must not stop the core from opening.
          log.warn("transcript.purgeFailed", { path, message: messageOf(error) });
        }
      }
    },

    /** The Meeting's Transcript, as the window shows it. `audioKept`: its audio is still on this computer. */
    of(meetingId: string, audioKept: boolean): MeetingTranscript {
      const state = load(meetingId);
      const status = model.status();
      return {
        documentId: state.documentId,
        state: state.state,
        lines: state.cues.length,
        partials: shownPartials(state),
        model:
          (state.state === "preparing" ||
            state.state === "finishing" ||
            state.problem?.kind === "download") &&
          status.state !== "ready"
            ? status
            : null,
        cloud:
          state.live && state.live.engine !== "local" && state.live.started
            ? state.live.engine
            : null,
        fellBack: state.fellBack,
        savedPath: state.savedPath,
        separating: state.speakers === "due",
        problem:
          state.problem ??
          modelProblem(state, status) ??
          (audioKept ? speakersProblem(state) : null),
      };
    },

    /**
     * Where meeting audio may go changed (Local mode, consent, the chosen route, a key): every
     * live cloud stream whose gate is now closed is dropped at once, not at its next chunk.
     * Resolves once the transcription process has dropped them.
     */
    recheckCloud(): Promise<void> {
      const dropping: Promise<void>[] = [];
      for (const state of states.values()) {
        const live = state.live;
        const leaving = live && gateClosed(live);
        if (live && leaving) dropping.push(leaveCloud(state, live, leaving));
      }
      return Promise.all(dropping).then(() => {});
    },

    /**
     * Audio starts being captured, at `offsetMs` in the Meeting's time. `callSound` says,
     * whenever asked, whether the computer's sound is being recorded.
     */
    begin(meetingId: string, offsetMs: number, callSound: () => boolean): void {
      const state = load(meetingId);
      if (!afterStop(state) || reopen(state)) beginLive(state, offsetMs, callSound);
    },

    /** Samples from a source, starting at `atMs` in the Meeting's time. */
    hear(meetingId: string, source: AudioSource, samples: Int16Array, atMs: number): void {
      const state = states.get(meetingId);
      if (!state?.live) return;
      if (!state.live.tracks.microphonePaused) passOver(state, state.live, atMs);
      feed(state, state.live.tracks.add(source, samples, atMs));
      if (state.live?.callSound()) heardCall(state);
    },

    /**
     * The User paused their microphone at `atMs` in the Meeting's time: what it heard up to there
     * is let out and its stream finished, so its lines are final. Nothing is sent for it, not even
     * silence, until `microphoneResumed`.
     */
    microphonePaused(meetingId: string, atMs: number): void {
      const state = states.get(meetingId);
      const live = state?.live;
      if (!state || !live) return;
      feed(state, live.tracks.pauseMicrophone(atMs));
      const { atMs: endMs } = live.tracks;
      feed(state, {
        atMs: endMs,
        lengthMs: 0,
        microphone: null,
        microphoneAtMs: endMs,
        system: null,
      });
    },

    /** The User's microphone is on again from `atMs` in the Meeting's time: its next audio starts a stream. */
    microphoneResumed(meetingId: string, atMs: number): void {
      const state = states.get(meetingId);
      if (state?.live?.tracks.hasSystem) passOver(state, state.live, atMs);
      if (state?.live) feed(state, state.live.tracks.resumeMicrophone(atMs));
    },

    markMicrophonePause(meetingId: string, fromMs: number, toMs: number): void {
      if (toMs > fromMs) recordGap(meetingId, { fromMs, toMs, reason: "muted" });
    },

    /** Marks a point in the Meeting's time where recording paused for sleep or an interruption. */
    markInterruption(meetingId: string, atMs: number, reason: "sleep" | "interrupted"): void {
      recordGap(meetingId, { fromMs: atMs, toMs: atMs, reason });
    },

    /** The capture began waiting for the system's permission at `atMs`: nothing is captured until it is answered. */
    waitingForPermission(meetingId: string, atMs: number): void {
      const state = states.get(meetingId);
      if (state && state.waitingFrom === null) state.waitingFrom = atMs;
    },

    /** The permission was answered at `atMs`: the stretch it took is a gap that says the capture waited. */
    permissionAnswered(meetingId: string, atMs: number): void {
      const state = states.get(meetingId);
      if (state) closeWaiting(state, atMs);
    },

    /**
     * Audio came again at `toMs` after a stretch with none: from `fromMs` to there the capture
     * stalled, and the gap says so rather than that the audio went.
     */
    captureStalled(meetingId: string, source: AudioSource, fromMs: number, toMs: number): void {
      const state = states.get(meetingId);
      // The User's own words are what a stretch without the microphone loses, at the start too; a
      // Meeting in a room has no computer's sound to lose.
      if (state && (source === "microphone" || state.callHeard) && toMs - fromMs >= MIN_GAP_MS) {
        recordGap(meetingId, { fromMs, toMs, reason: "stalled" });
      }
    },

    /** Audio stopped being captured, at `endMs` in the Meeting's time: paused, asleep or stopped. */
    end(meetingId: string, endMs: number): void {
      const state = states.get(meetingId);
      if (state) endLive(state, endMs);
    },

    /** The Meeting stopped: what is left is transcribed, and the file saved. */
    stop(meetingId: string): void {
      const state = load(meetingId);
      if (state.savedPath || state.finishing) return;
      if (nothingSaid(state)) {
        options.changed();
        return;
      }
      state.state = "finishing";
      const run = state.reopened;
      state.finishing = (state.ending ?? Promise.resolve()).then(() => finish(state, run));
      options.changed();
    },

    /**
     * IncarnaMind closed while the Meeting recorded: what was recorded after
     * live text got is transcribed once it stops.
     */
    recovered(meetingId: string, recordedMs: number): void {
      const state = load(meetingId);
      // Cut off right after a Resume that followed Stop, before the Transcript took it in.
      if (afterStop(state) && !reopen(state)) return;
      const fromMs = Math.max(state.doneMs, state.cues.at(-1)?.endMs ?? 0);
      state.pending = addRange(state.pending, { fromMs, toMs: recordedMs });
      if (!nothingToRead(state)) state.state = "behind";
      persist(state);
    },

    /** The stopped Meetings whose Transcripts couldn't be finished and aren't being now (#687). */
    unfinished(): string[] {
      return [...states.values()].filter(unfinishedAfterStop).map((each) => each.meetingId);
    },

    isFinishing(meetingId: string): boolean {
      return Boolean(states.get(meetingId)?.finishing);
    },

    pendingSpeakers(meetingId: string): Promise<void> | null {
      const state = load(meetingId);
      if (state.speakers === "due") separate(state);
      return state.separating;
    },

    /** A stopped Meeting whose Transcript wasn't finished, when IncarnaMind started: it is finished now. */
    resume(meetingId: string): void {
      const state = load(meetingId);
      if (state.speakers === "due") separate(state);
      if (state.savedPath || state.state === "empty") return;
      // Written now, its file would lose the lines it has: they may be readable at the next start.
      if (state.unreadable) return;
      if (nothingSaid(state)) return;
      state.state = "finishing";
      startFinish(state);
    },

    /**
     * Why a stopped Meeting's Transcript can't take more lines (#3762): its files couldn't be
     * read, or an earlier version saved it outside the data folder. Null when it can.
     */
    reopenRefused(meetingId: string): "unreadable" | "elsewhere" | null {
      const state = load(meetingId);
      if (canReopen(state)) return null;
      return state.unreadable ? "unreadable" : "elsewhere";
    },

    retry(meetingId: string): void {
      const state = load(meetingId);
      if (state.speakers === "failed") {
        state.speakers = "due";
        persist(state);
        separate(state);
        return;
      }
      const status = model.status();
      if (status.state === "failed") model.retry();
      state.problem = null;
      state.restarts = [];
      const live = state.live;
      if (live && !live.started) {
        if (live.pendingFrom !== null) {
          state.pending = addRange(state.pending, {
            fromMs: live.pendingFrom,
            toMs: live.tracks.atMs,
          });
          live.stream = `${meetingId}:${++streams}`;
          live.streams = {};
          live.pushedMs = live.tracks.atMs;
          live.doneMs = live.tracks.atMs;
          live.heardMs = live.doneMs;
          live.pendingFrom = null;
        }
        startEngine(state);
      } else if ((state.state === "failed" || state.state === "finishing") && !state.finishing) {
        state.state = "finishing";
        state.failed = state.failed?.map(({ tried: _tried, ...speech }) => speech);
        startFinish(state);
      }
      options.changed();
    },

    /** The Meeting's Transcript Document, once its first line made one. */
    documentOf(meetingId: string): string | null {
      return load(meetingId).documentId;
    },

    /**
     * The Meeting is back from Recently deleted (#1253): its file is read again, for lines that
     * came, and a finish, while its Document waited there.
     */
    restored(meetingId: string): void {
      const state = load(meetingId);
      if (closed || !state.documentId || state.cues.length === 0) return;
      documents.check(state.savedPath ?? vttPath(meetingId)).catch((error: unknown) => {
        log.error("transcript.indexFailed", { meetingId, message: messageOf(error) });
      });
    },

    /** The Meeting is gone for good: its Transcript's working state goes, and its working file. */
    forget(meetingId: string): void {
      const state = states.get(meetingId);
      if (state?.live) {
        dropStreams(state.live);
        state.live = null;
      }
      if (state) stopWaiting(state);
      states.delete(meetingId);
      rmSync(jsonPath(meetingId), { force: true });
    },

    close(): void {
      for (const state of states.values()) if (notInFile(state).length > 0) writeLines(state);
      closed = true;
      for (const state of states.values()) {
        stopWaiting(state);
        if (state.partialTimer) clearTimeout(state.partialTimer);
        const { failedIfClosed } = state;
        if (failedIfClosed) state.failed = failedIfClosed;
        if (state.live || state.unfinished.length > 0 || failedIfClosed) persist(state);
      }
      model.close();
    },
  };
}

export type Transcripts = ReturnType<typeof createTranscripts>;

/** Why a stretch has no text, as the reasons of the gaps a Transcript marks. */
export type { GapReason };
