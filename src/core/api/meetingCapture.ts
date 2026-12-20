import type { MeetingHelpTemplate } from "../../shared/meetingHelp";
import type { TranscriptProblem, TranscriptState } from "../meetings/transcriptState";
import type { TranscriptSpeakers } from "./documents";
import type {
  AudioSource,
  MeetingFill,
  MeetingGap,
  MeetingHelp,
  MeetingKind,
  MeetingSourceState,
  MeetingStatus,
  MeetingSummary,
} from "./meetings";
import type { EmbeddingModelStatus } from "./providers";
import type { CloudTranscriptionRoute } from "./settings";

export interface SetMeetingMicrophoneInput {
  meetingId: string;
  paused: boolean;
}

/** A line or a few typed in the call-help panel's field (#2925). */
export interface AddQuickNoteInput {
  meetingId: string;
  /** One paragraph a line, the spaces at either end of each trimmed; lines left empty are left out. */
  text: string;
  /** The Meeting's time, in ms, when typing began; null when it wasn't recording then. */
  atMs: number | null;
}

/** How loud each source of a recording Meeting is now, from 0 (silence) to 1. */
export interface MeetingLevel {
  meetingId: string;
  microphone: number;
  system: number;
}

/**
 * Why audio is missing: a part couldn't be saved because the disk was full
 * ("full"), IncarnaMind wasn't allowed to write it ("denied") or something
 * else went wrong ("error"); IncarnaMind closed while a part was being saved
 * ("closed"); or no audio came in for a while ("stalled"), as when a device changes.
 */
export type AudioLossCause = "full" | "denied" | "error" | "closed" | "stalled";

/** Why a part of a Meeting's audio couldn't be written. */
export type MeetingSaveProblem = Extract<AudioLossCause, "full" | "denied" | "error">;

/** Where a Meeting's speech is turned into text: on this computer, or by a cloud service (#141). */
export type TranscriptionEngine = "local" | "cloud";

/**
 * Why transcription moved to another engine: the one before fell behind or failed, the User
 * chose, or the cloud service's audio reached the monthly cap.
 */
export type EngineSwitchReason = "behind" | "failed" | "user" | "cap";

/**
 * What happened to a Meeting's capture:
 * - "audioLost": a source's audio is missing for `durationMs` (see `AudioLossCause`).
 * - "audioRecovered": IncarnaMind closed or crashed while recording, at
 *   `atMs`, and the `durationMs` saved before then since recording last
 *   started, in `parts`, was found at the next start.
 * - "restarted": the transcription process stopped and was started again;
 *   the speech it had not finished is a gap, transcribed again after the
 *   Meeting stops while its audio is kept.
 * - "behind": live text fell behind; the rest is transcribed after the Meeting stops.
 * - "notTranscribed": a stretch of speech the engine couldn't read has no text.
 * - "switched": transcription moved from one engine to another (#141, #462).
 */
export type CaptureEvent =
  | { kind: "audioLost"; source: AudioSource; cause: AudioLossCause; durationMs: number }
  | { kind: "audioRecovered"; parts: number; durationMs: number }
  | { kind: "restarted"; gapMs: number }
  | { kind: "behind" }
  | { kind: "notTranscribed"; durationMs: number }
  | {
      kind: "switched";
      from: TranscriptionEngine;
      to: TranscriptionEngine;
      reason: EngineSwitchReason;
    };

export type CaptureHealthEvent = {
  /** When it happened (ISO 8601). */
  at: string;
  /** Where it happened, in the Meeting's time. */
  atMs: number;
} & CaptureEvent;

/**
 * How well a Meeting's capture went (#161): only numbers, times and kinds,
 * never a word of its Transcript or any of its audio. It goes into the log as
 * it happens, too.
 */
export interface CaptureHealth {
  /**
   * Live transcription on this computer: the time decoding took over the
   * length of the speech it decoded, so under 1 keeps up with the Meeting.
   * Null until some speech has been transcribed live.
   */
  realTimeFactor: number | null;
  /** How much speech `realTimeFactor` is measured on, in ms. */
  measuredMs: number;
  /** Whether that is fast enough for live text; null until measured. */
  keepsUp: boolean | null;
  /** What happened to the capture, in the order it happened. */
  events: CaptureHealthEvent[];
}

/** The speech-to-text model on this computer and its download, as the built-in embedding model's. */
export type TranscriptionModelStatus = EmbeddingModelStatus;

export interface MeetingTranscript {
  /** The Transcript's Document, from its first line: searchable and citable while the Meeting records. */
  documentId: string | null;
  state: TranscriptState;
  /** How many lines it has. */
  lines: number;
  /**
   * The speech being transcribed now, while live, one for each side speaking, oldest first: where
   * it starts, in the Meeting's time, its words so far, and whose they are ("Me", "Them" or
   * "Speaker ?", see src/shared/speakers.ts; null in a voice memo).
   */
  partials: { startMs: number; text: string; speaker: string | null }[];
  /** The speech-to-text model, while it is downloading or failed to. */
  model: TranscriptionModelStatus | null;
  /** The cloud service transcribing the live audio now (#141); null: this computer. */
  cloud: CloudTranscriptionRoute | null;
  /**
   * This computer took over from the cloud service the User chose, during this stretch of
   * recording: where, in the Meeting's time, and why. "dropped": the connection was lost;
   * "refused": the service didn't accept the key; "credit": the account has no credit left;
   * "cap": the month reached the cap; "local-mode": “Keep everything on this computer” is on;
   * "moved": the key now sends the audio somewhere the User hasn't chosen
   * (`TranscriptionServiceStatus.chooseAgain`). Null otherwise.
   */
  fellBack: {
    route: CloudTranscriptionRoute;
    atMs: number;
    reason: "dropped" | "refused" | "credit" | "cap" | "local-mode" | "moved";
  } | null;
  /** Its own file in the data folder, once saved: kept for the Library, never shown as a path (#763). */
  savedPath: string | null;
  /** Saved, its speakers are being told apart after the call (#138): their labels may still change. */
  separating: boolean;
  problem: TranscriptProblem | null;
}

export interface MeetingSpeakerReviewQuote {
  /** Present for an on-device room review, zero when its files are installed. */
  roomDownloadBytes?: number;
  /** Me and four other labels. Pick the User's other label for this review only. */
  selfMatch?: { labels: string[]; revision: string };
  available: boolean;
  reason:
    | "audio"
    | "transcript"
    | "soniox"
    | "local"
    | "cap"
    | "duration"
    | "people"
    | "platform"
    | null;
  durationMs: number;
  estimatedUsd: number;
  cached?: true;
}

export interface MeetingSpeakerSuggestion {
  startMs: number;
  endMs: number;
  text: string;
  fileLabel: string;
  currentLabel: string;
  suggestedLabel: string;
}

export interface MeetingSpeakerReviewResult {
  uncertainSpeakers?: true;
  /** Room speaker numbers can be claimed by manual edits after review. */
  reviewedSpeakers?: TranscriptSpeakers | null;
  /** Room reviews play the microphone track. Older call reviews play computer audio. */
  source?: AudioSource;
  documentId: string;
  contentHash: string;
  suggestions: MeetingSpeakerSuggestion[];
}

export interface MeetingAudio {
  /** Some audio is on this computer. */
  kept: boolean;
  /** When it will be deleted, once the Meeting is paused or stopped; null while recording. */
  expiresAt: string | null;
  /** When the User, or the day's limit, last deleted it. */
  deletedAt: string | null;
  /**
   * Kept until the User deletes it (#687): they chose Keep audio, or "Keep a meeting's audio" was
   * on when the Meeting started recording. It then has no `expiresAt`.
   */
  keptUntilDeleted: boolean;
  /**
   * Where the audio recorded since it was deleted starts, in ms of the Meeting's time, as after a
   * Resume (#3762): a line that ends by then has no audio and doesn't play. Absent while no audio
   * was deleted, and while none was recorded since.
   */
  keptFromMs?: number;
}

/**
 * A stretch of a stopped Meeting's audio, for playing it from a word of its Transcript (#138):
 * the microphone and the computer's sound mixed into one, mono, `fromMs` to `toMs` of the
 * Meeting's time.
 */
export interface MeetingAudioStretch {
  fromMs: number;
  toMs: number;
  sampleRate: number;
  /** -1 to 1. */
  samples: Float32Array<ArrayBuffer>;
}

/** How long a Meeting's audio is kept after its last recording, at most. */
export const MEETING_AUDIO_KEPT_MS = 24 * 60 * 60 * 1000;

/**
 * Why the shared screen isn't being read:
 * - "whole-screen": a whole screen was chosen; only one window is read.
 * - "denied": the system didn't allow IncarnaMind to capture the window.
 * - "closed": the window closed, or its sharing was stopped from outside.
 * - "failed": it couldn't be read: the text recognition model, say.
 */
export type SharedScreenProblem = "whole-screen" | "denied" | "closed" | "failed";

/**
 * A Meeting's shared screen (ADR-0031), kept in memory only while it records
 * or is paused:
 * - "ask": the meeting bar asks whether someone will share their screen.
 * - "off": nothing is read: the User said Not this time, Stop, or wasn't asked.
 * - "choosing": the window picker is open.
 * - "reading": `window` is read each time what it shows changes.
 */
export interface MeetingScreen {
  /** The provider chosen for Questions in this Meeting's Note. */
  providerId: string | null;
  state: "ask" | "off" | "choosing" | "reading";
  /** The window being read, by its name ("Zoom Meeting"), while reading. */
  window: string | null;
  /** What stopped the last choice or reading, until the next one. */
  problem: SharedScreenProblem | null;
  /** The id of this recording, separate for every Meeting. */
  memory: string;
  /** Screen ids still available for checking a Citation. */
  retained: string[];
  /** How many screens have been read. */
  screens: number;
  /**
   * Whether IncarnaMind may capture a window: on macOS, the Screen Recording
   * permission, which the first Choose window… asks for ("not-asked" until then).
   */
  permission: "granted" | "not-asked" | "denied";
  /** The text recognition model, while it downloads before the first screen can be read, or failed to. */
  model: EmbeddingModelStatus | null;
}

export interface Meeting {
  id: string;
  /** The Mind it belongs to, where its notes are written. */
  mindId: string;
  kind: MeetingKind;
  summary?: MeetingSummary;
  status: MeetingStatus;
  /** Why it is paused: the User did, or IncarnaMind closed while it was recording. Null unless paused. */
  pausedBy: "user" | "interrupted" | null;
  /** The computer's sound is recorded too ("Me and them"), not only the microphone ("Only me"). */
  systemAudio: boolean;
  sources: Record<AudioSource, MeetingSourceState>;
  /**
   * How much has been recorded, in ms: in all, or, while `recordingSince` is
   * set, up to then. The Meeting's time now is `recordedMs` plus the time
   * since `recordingSince`. Pauses and gaps don't count.
   */
  recordedMs: number;
  /** While audio is being captured, when this stretch began (ISO 8601); otherwise null. */
  recordingSince: string | null;
  gaps: MeetingGap[];
  /** When recording first started, and when it was last stopped (ISO 8601): null while it records again. */
  startedAt: string | null;
  stoppedAt: string | null;
  /** Its audio on this computer, which is deleted at most a day after the Meeting. */
  audio: MeetingAudio;
  /**
   * Why the latest audio couldn't be saved, until a part is saved again: the disk full, saving not
   * allowed, or another failure, whose system message only the log keeps.
   */
  saveError: MeetingSaveProblem | null;
  /** Its Transcript, made on this computer (#136); null before it starts, or where this copy can't transcribe. */
  transcript: MeetingTranscript | null;
  /** Its shared screen (ADR-0031), while it records or is paused; null otherwise, or where this copy can't read one. */
  screen?: MeetingScreen | null;
  /** How well its capture went, so a bad recording can be explained (#161). */
  health: CaptureHealth;
  /**
   * While the User has paused their microphone: where in the Meeting's time that began, in ms of
   * recording before it; otherwise null. The computer's sound is still recorded.
   */
  microphonePausedAtMs: number | null;
  /** The help asked for last during the call (the last of `helps`); null before any and after Stop. */
  help: MeetingHelp | null;
  /**
   * The help asked for during the call, oldest first: the buttons pressed and the questions typed
   * in the floating panel, whose thread shows them (#2925). Empty before any and after Stop.
   */
  helps: MeetingHelp[];
  /** The kind of meeting the help buttons are for, as the User chose it; null: the general buttons only. */
  helpTemplate: MeetingHelpTemplate | null;
  /** The Skill chosen for the Meeting's write-up. Otherwise it uses the default sections. */
  writeupTemplateId?: string;
  /**
   * Its notes filled in from the Transcript after Stop (#142); null before Stop, and while it
   * records again after Stop unless notes were written then, which stay as they are.
   */
  fill: MeetingFill | null;
  createdAt: string;
  updatedAt: string;
}

/** A window the User can choose to read, in IncarnaMind's own picker. */
export interface ShareableWindow {
  id: string;
  /** Its title, or its app's name. */
  name: string;
  /** A small picture of it, as a data: URL. */
  thumbnail: string;
}

export interface ReadSharedScreenInput {
  meetingId: string;
  /** A window from `listShareableWindows`. */
  windowId: string;
}

/** A screen read during a Meeting, as its Citation's card shows it while the Meeting records. */
export interface SharedScreenFrame {
  id: string;
  /** When it was read (ISO 8601). */
  at: string;
  /** The window it was read from. */
  window: string;
  /** Its picture, as a JPEG data: URL. */
  image: string;
  /** The quote asked for, as read; "" when none was. */
  quote: string;
  /** The quote's lines on the picture, as fractions of its size: left, top, right, bottom. */
  boxes: [number, number, number, number][];
}

export interface CreateMeetingInput {
  /** An empty Mind to hold it. Not given: a new Mind, named for the day. */
  mindId?: string;
  /** The Folder a new Mind goes in; not with `mindId`. Not given: none. */
  folderId?: string | null;
}

export interface StartMeetingInput {
  meetingId: string;
  /** Record the computer's sound too. Defaults to the Settings choice ("What is recorded"). */
  systemAudio?: boolean;
}
