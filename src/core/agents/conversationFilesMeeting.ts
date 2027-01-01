import { clockTime } from "../../shared/clock";
import { targetHash } from "../../shared/proposals";
import type { UnitText } from "../../shared/units";
import { withCommentMarks } from "../answers/commentMarks";
import { withCueMarks } from "../answers/cueMarks";
import { unitWithSheetRowMarks } from "../answers/sheetRows";
import { wideUnitText } from "../answers/wideRows";
import { unitWithWorkedValues } from "../answers/workedCells";
import type { DocumentKind, Meeting, Mind, TranscriptSpeakers } from "../api";
import { type Cue, transcriptUnits } from "../documents/formats/vtt";
import type { ConversationFileDocMeta } from "./conversationFilesPlan";

/** Subfolder under `library/` holding Transcripts of unfiled Meetings (#4392). */
export const CONVERSATION_MEETINGS_DIR = "Meetings";

/** State of a live recording or paused Meeting's Transcript when files are laid out (#4392). */
export interface LiveTranscriptStatus {
  readonly state: "recording" | "paused";
  /** End of the last confirmed cue in ms, or 0 when no confirmed words have arrived yet. */
  readonly endMs: number;
  readonly hasWords: boolean;
}

/** A meeting's own label for a Transcript that belongs to its Note (#4392). */
export interface MeetingTranscriptMeta {
  readonly title: string;
  readonly kind: "meeting" | "memo";
}

/** Snapshot of a recording (or just-stopped, still-extracting) meeting's confirmed cues (#4392). */
export interface LiveMeetingTranscript {
  readonly meetingId: string;
  readonly mindId: string;
  readonly documentId: string | null;
  readonly name: string;
  readonly meeting: MeetingTranscriptMeta;
  readonly folderId: string | null;
  /** Present while recording or paused; null when stopped and still catching up on extraction. */
  readonly live: LiveTranscriptStatus | null;
  readonly contentKey: string;
  readonly text: string;
}

/** Formats a live recording Transcript's status segment for `INDEX.txt` (#4392). */
export function formatLiveTranscriptStatus(live: LiveTranscriptStatus): string {
  const prefix = live.state === "paused" ? "still recording (paused)" : "still recording";
  return live.hasWords ? `${prefix}, up to ${clockTime(live.endMs)}` : `${prefix}, no words yet`;
}

/** Formats an unfiled meeting Transcript's own place label in `INDEX.txt` (never "Unfiled"). */
export function meetingPlaceLabel(meeting: MeetingTranscriptMeta): string {
  const title = meeting.title.trim();
  if (meeting.kind === "memo") return title ? `Voice memo: ${title}` : "Voice memo";
  return title ? `Meeting: ${title}` : "Meeting";
}

const TRANSCRIPT_NAME_PREFIX = /^(?:Transcript|转写稿)\s*·\s*/;

/** Fallback meeting metadata when a caller marks an own Transcript without explicit meeting details. */
export function fallbackMeetingMeta(documentName: string): MeetingTranscriptMeta {
  const trimmed = documentName.trim();
  if (trimmed === "Transcript" || trimmed === "转写稿") return { title: "", kind: "meeting" };
  return { title: trimmed.replace(TRANSCRIPT_NAME_PREFIX, "").trim(), kind: "meeting" };
}

/** Place metadata resolved for a Document or unready Document in `planConversationFiles` (#4392). */
export interface ConversationDocPlace {
  readonly dir: string;
  readonly folderLabel: string;
  readonly placeLabel?: string;
  readonly groupLabel?: string;
  readonly groupPlacePrefix?: string;
}

export const isMeetingDocument = (
  doc: { readonly id?: string; readonly meeting?: MeetingTranscriptMeta },
  ownTranscriptId?: string | null,
): boolean =>
  doc.meeting !== undefined ||
  (ownTranscriptId !== null && ownTranscriptId !== undefined && doc.id === ownTranscriptId);

/**
 * Resolves the mirrored folder directory and `INDEX.txt` place label for a Document:
 * - Filed in a live Library Folder -> that Folder's dir and label (`Folder: <trail>`).
 * - Unfiled meeting Transcript -> `meetingsDir` and the meeting's own label (`Meeting: <title>`),
 *   grouped under `Meetings` in a split index instead of `Unfiled`.
 * - Any other unfiled Document -> `unfiledDir` and `Not in a Folder`.
 */
export function resolveDocPlace(
  doc: {
    readonly id?: string;
    readonly name: string;
    readonly folderId: string | null;
    readonly meeting?: MeetingTranscriptMeta;
  },
  ctx: {
    readonly dirOf: ReadonlyMap<string, string>;
    readonly labelOf: ReadonlyMap<string, string>;
    readonly unfiledDir: string;
    readonly meetingsDir: string;
    readonly ownTranscriptId?: string | null;
  },
): ConversationDocPlace {
  if (doc.folderId !== null) {
    const folderDir = ctx.dirOf.get(doc.folderId);
    const folderLabel = ctx.labelOf.get(doc.folderId);
    if (folderDir !== undefined && folderLabel !== undefined) {
      return { dir: folderDir, folderLabel };
    }
  }
  if (isMeetingDocument(doc, ctx.ownTranscriptId)) {
    const label = meetingPlaceLabel(doc.meeting ?? fallbackMeetingMeta(doc.name));
    return {
      dir: ctx.meetingsDir,
      folderLabel: label,
      placeLabel: label,
      groupLabel: CONVERSATION_MEETINGS_DIR,
      groupPlacePrefix: "",
    };
  }
  return { dir: ctx.unfiledDir, folderLabel: "Not in a Folder" };
}

export interface ConversationFileUnreadyMeta {
  readonly id: string;
  readonly name: string;
  readonly kind: DocumentKind;
  readonly folderId: string | null;
  readonly meeting?: MeetingTranscriptMeta;
  readonly live?: LiveTranscriptStatus;
  readonly reason: "reading" | "no-text" | "failed" | "missing";
}

export const UNREADY_REASON_TEXT = {
  reading: "not ready yet (still being read)",
  "no-text": "unavailable (no readable text)",
  failed: "unavailable (could not be read)",
  missing: "unavailable (file missing)",
} as const;

export function formatIndexPlace(doc: {
  readonly folderLabel: string;
  readonly placeLabel?: string;
}): string {
  return doc.placeLabel ?? `Folder: ${doc.folderLabel}`;
}

export function formatIndexReadyDocLine(
  doc: {
    readonly fullRelPath: string;
    readonly name: string;
    readonly documentKind: string;
    readonly folderLabel: string;
    readonly placeLabel?: string;
    readonly live?: LiveTranscriptStatus;
    readonly size: number;
    readonly notRead?: string;
  },
  formatSize: (bytes: number) => string,
): string {
  const live = doc.live ? ` | ${formatLiveTranscriptStatus(doc.live)}` : "";
  const partial = doc.notRead ? ` | read in part: ${doc.notRead}` : "";
  return `- ${doc.fullRelPath} | ${doc.name} | ${doc.documentKind} | ${formatIndexPlace(doc)}${live} | ${formatSize(doc.size)}${partial}`;
}

export function formatIndexUnreadyDocLine(doc: {
  readonly name: string;
  readonly kind: string;
  readonly folderLabel: string;
  readonly placeLabel?: string;
  readonly live?: LiveTranscriptStatus;
  readonly reason: keyof typeof UNREADY_REASON_TEXT;
}): string {
  const status = doc.live ? formatLiveTranscriptStatus(doc.live) : UNREADY_REASON_TEXT[doc.reason];
  return `- ${doc.name} | ${doc.kind} | ${formatIndexPlace(doc)} | ${status}`;
}

/**
 * Formats one Unit's body text for a mirrored `.txt` copy: for Transcript `"cues"` Units with cue
 * anchors, decorates each line with `[time speaker]` via `withCueMarks`; leaves synthetic cue
 * Units without anchors and all other Unit kinds unchanged (#4392).
 */
export function formatUnitBodyText(unit: UnitText, speakers?: TranscriptSpeakers | null): string {
  if (unit.kind === "rows") {
    const filled = unitWithWorkedValues(unit);
    return wideUnitText(filled) ?? unitWithSheetRowMarks(filled);
  }
  if (unit.kind !== "cues" || !unit.anchors || unit.anchors.length === 0) {
    return withCommentMarks(unit.text, unit.text, [unit], 0);
  }
  return withCueMarks(unit.text, [unit], speakers ?? null);
}

/** Formats confirmed live cues with the exact same layout as a stopped, extracted Transcript. */
export function formatLiveMeetingCues(
  cues: readonly Cue[],
  speakers: TranscriptSpeakers | null,
  formatUnits: (units: readonly UnitText[], speakers?: TranscriptSpeakers | null) => string,
): string {
  if (cues.length === 0) return "";
  return formatUnits(transcriptUnits({ cues: [...cues], gaps: [] }), speakers);
}

const LIVE_KEY = "live-transcript:";

/** A Transcript's text as one key, the same for its live lines and its Document's text. */
export function transcriptTextKey(text: string): string {
  return `${text.length}:${targetHash(text)}`;
}

/** The text key of a Transcript laid out from a live Meeting's lines; null for any other file. */
export function readTranscriptKey(contentKey: string): string | null {
  if (!contentKey.startsWith(LIVE_KEY)) return null;
  const [, , ...key] = contentKey.split(":");
  return key.length === 2 ? key.join(":") : null;
}

/**
 * Collects live confirmed-cue snapshots for every recording/paused Meeting, and for any stopped
 * Meeting whose Document is still queued/extracting so files do not regress to "Not ready yet"
 * between Stop and final extraction (#4392). Reads no disk files for already-ready stopped Meetings.
 */
export function snapshotLiveMeetingTranscripts(deps: {
  readonly meetings: readonly Meeting[];
  readonly minds: readonly Mind[];
  gatedAutoTitle(mind: Mind): string;
  readonly docById: ReadonlyMap<string, { readonly name: string; readonly status: string }>;
  transcriptName(meetingId: string): string;
  confirmedCues(meetingId: string): readonly Cue[];
  linesEndAt(meetingId: string): number;
  speakersOf(documentId: string): TranscriptSpeakers | null;
  formatUnits(units: readonly UnitText[], speakers?: TranscriptSpeakers | null): string;
}): LiveMeetingTranscript[] {
  const mindById = new Map(deps.minds.map((each) => [each.id, each]));
  const out: LiveMeetingTranscript[] = [];
  for (const meeting of deps.meetings) {
    const isLive = meeting.status === "recording" || meeting.status === "paused";
    const documentId = meeting.transcript?.documentId ?? null;
    const doc = documentId !== null ? deps.docById.get(documentId) : undefined;
    const finalizing =
      meeting.status === "stopped" &&
      documentId !== null &&
      (doc?.status === "queued" || doc?.status === "extracting");
    if (!isLive && !finalizing) continue;
    const cues = deps.confirmedCues(meeting.id);
    const hasWords = cues.length > 0;
    if (!isLive && !hasWords) continue;
    const speakers = documentId !== null ? deps.speakersOf(documentId) : null;
    const text = hasWords ? formatLiveMeetingCues(cues, speakers, deps.formatUnits) : "";
    const mind = mindById.get(meeting.mindId);
    const title = (mind ? mind.title || deps.gatedAutoTitle(mind) : "").trim();
    const name = doc?.name ?? deps.transcriptName(meeting.id);
    const live: LiveTranscriptStatus | null = isLive
      ? {
          state: meeting.status === "paused" ? "paused" : "recording",
          endMs: hasWords ? deps.linesEndAt(meeting.id) : 0,
          hasWords,
        }
      : null;
    const contentKey = hasWords
      ? `${LIVE_KEY}${cues.length}:${transcriptTextKey(text)}`
      : `${LIVE_KEY}empty`;
    out.push({
      meetingId: meeting.id,
      mindId: meeting.mindId,
      documentId,
      name,
      meeting: { title, kind: meeting.kind === "memo" ? "memo" : "meeting" },
      folderId: mind?.folderId ?? null,
      live,
      contentKey,
      text,
    });
  }
  return out;
}

/**
 * How a live Meeting's Transcript is laid out from its confirmed lines: not ready while it has no
 * words, else a file of those lines; null when it is laid out as its Document is (#4392).
 */
export function liveTranscriptEntry(
  doc: {
    readonly id: string;
    readonly name: string;
    readonly kind: DocumentKind;
    readonly folderId: string | null;
    readonly meeting?: MeetingTranscriptMeta;
    readonly contentHash: string;
  },
  live: LiveMeetingTranscript,
):
  | { readonly kind: "unready"; readonly meta: ConversationFileUnreadyMeta }
  | { readonly kind: "ready"; readonly meta: ConversationFileDocMeta }
  | null {
  const meeting = live.meeting ?? doc.meeting;
  const base = {
    id: doc.id,
    name: doc.name,
    kind: doc.kind,
    folderId: doc.folderId,
    ...(meeting && { meeting }),
  };
  if (live.live && !live.live.hasWords) {
    return { kind: "unready", meta: { ...base, live: live.live, reason: "reading" } };
  }
  if (live.text === "") return null;
  return {
    kind: "ready",
    meta: {
      ...base,
      ...(live.live && { live: live.live }),
      contentHash: doc.contentHash,
      contentKey: live.contentKey,
      size: 0,
    },
  };
}
