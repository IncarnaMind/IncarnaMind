import { useMemo, useRef } from "react";
import type { TranscriptSpeakers } from "../../../core/api";
import {
  type Cue,
  listedGaps,
  type Transcript,
  type TranscriptGap,
} from "../../../core/documents/formats/vtt";
import {
  type FileLine,
  type LinePart,
  partsOf,
  speakerOf,
  type TranscriptLine,
} from "../../../shared/speakers";
import { turnsOf } from "../../../shared/transcriptTurns";
import { piecesBetween, type WordPiece, wordPieces } from "./transcriptWords";

/** A line as the Transcript shows it: a file's line, or a part of one the User split (#138). */
export interface PartRow {
  /** Names it: two lines can start together, so its start alone doesn't. */
  id: string;
  part: LinePart;
  /** Its file's line. */
  cue: Cue;
  pieces: WordPiece[];
}

/** A turn as the Transcript shows it: one Speaker's lines, in paragraphs (../../../shared/transcriptTurns). */
export interface TurnRow {
  /** Names it while it grows: its first line's id. */
  id: string;
  startMs: number;
  /** Its Speaker, as its lines have it now; null for lines that name no one. */
  speaker: string | null;
  paragraphs: PartRow[][];
}

/** Names a line: two can start together, so its start alone doesn't. */
export const lineId = (startMs: number, endMs: number, speaker: string | null) =>
  `${startMs}-${endMs}-${speaker ?? ""}`;

export const fileLineOf = (cue: Cue): FileLine => ({
  startMs: cue.startMs,
  endMs: cue.endMs,
  text: cue.text,
  label: cue.speaker ?? "",
});

/**
 * A Transcript's lines in turns, as the view shows them (../../../shared/transcriptTurns): a turn
 * breaks at a gap in the Transcript (`breaks`), and around the line whose Speaker the User is
 * asked for (`asking`), so the answer is that line's alone.
 */
export function turnRowsOf(
  parts: readonly PartRow[],
  speakers: TranscriptSpeakers | null,
  breaks: readonly number[],
  asking: string | null,
): TurnRow[] {
  return turnsOf(
    parts.map((row, index) => {
      const before = parts[index - 1];
      return {
        row,
        startMs: row.part.startMs,
        endMs: row.part.endMs,
        text: row.part.text,
        speaker:
          row.cue.speaker === null ? null : speakerOf(speakers, row.part.startMs, row.part.label),
        startsTurn:
          (asking !== null && (asking === row.id || asking === before?.id)) ||
          (before !== undefined &&
            breaks.some((at) => before.part.startMs < at && at <= row.part.startMs)),
      };
    }),
  ).map((turn) => {
    const paragraphs = turn.paragraphs.map((paragraph) => paragraph.map((line) => line.row));
    return {
      id: paragraphs[0]?.[0]?.id ?? "",
      startMs: turn.startMs,
      speaker: turn.speaker,
      paragraphs,
    };
  });
}

/** The lines a turn's Speaker menu says who speaks: all of the turn's that have a Speaker. */
export const turnLinesOf = (turn: TurnRow): TranscriptLine[] =>
  turn.paragraphs
    .flat()
    .flatMap((row) =>
      row.cue.speaker === null ? [] : [{ startMs: row.part.startMs, label: row.part.label }],
    );

export const turnHasLine = (turn: TurnRow, id: string | null | undefined): boolean =>
  id != null && turn.paragraphs.some((paragraph) => paragraph.some((row) => row.id === id));

function samePart(a: PartRow, b: PartRow): boolean {
  return (
    a.id === b.id &&
    a.part.text === b.part.text &&
    a.part.label === b.part.label &&
    a.part.startMs === b.part.startMs &&
    a.part.endMs === b.part.endMs &&
    a.pieces.length === b.pieces.length &&
    (a.cue.words?.length ?? 0) === (b.cue.words?.length ?? 0)
  );
}

function sameTurn(a: TurnRow, b: TurnRow): boolean {
  if (
    a.id !== b.id ||
    a.startMs !== b.startMs ||
    a.speaker !== b.speaker ||
    a.paragraphs.length !== b.paragraphs.length
  ) {
    return false;
  }
  for (let i = 0; i < a.paragraphs.length; i++) {
    const left = a.paragraphs[i] as PartRow[];
    const right = b.paragraphs[i] as PartRow[];
    if (left.length !== right.length) return false;
    for (let j = 0; j < left.length; j++) {
      if (!samePart(left[j] as PartRow, right[j] as PartRow)) return false;
    }
  }
  return true;
}

/** Keeps prior TurnRow identities across live refreshes so memoized turns skip re-rendering. */
export function reuseUnchangedTurns(previous: readonly TurnRow[], next: TurnRow[]): TurnRow[] {
  if (previous.length === 0) return next;
  const byId = new Map(previous.map((turn) => [turn.id, turn]));
  return next.map((turn) => {
    const prior = byId.get(turn.id);
    return prior && sameTurn(prior, turn) ? prior : turn;
  });
}

export type TranscriptRow =
  | { kind: "turn"; turn: TurnRow }
  | { kind: "gap"; gap: TranscriptGap }
  | { kind: "microphone"; fromMs: number };

/** Rows per containment group (#4351): keeps DisplayLock count low while bounding live layout. */
export const TRANSCRIPT_GROUP_SIZE = 50;

function sameRow(a: TranscriptRow, b: TranscriptRow): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "turn" && b.kind === "turn") return a.turn === b.turn;
  if (a.kind === "gap" && b.kind === "gap") {
    return (
      a.gap.fromMs === b.gap.fromMs && a.gap.toMs === b.gap.toMs && a.gap.reason === b.gap.reason
    );
  }
  return a.kind === "microphone" && b.kind === "microphone" && a.fromMs === b.fromMs;
}

function reuseUnchangedGroups(
  prev: readonly (readonly TranscriptRow[])[],
  rows: readonly TranscriptRow[],
): (readonly TranscriptRow[])[] {
  const groups: (readonly TranscriptRow[])[] = [];
  for (let i = 0; i < rows.length; i += TRANSCRIPT_GROUP_SIZE) {
    const slice = rows.slice(i, i + TRANSCRIPT_GROUP_SIZE);
    const old = prev[groups.length];
    if (
      old &&
      old.length === slice.length &&
      old.every((row, at) => sameRow(row, slice[at] as TranscriptRow))
    ) {
      groups.push(old);
    } else {
      groups.push(slice);
    }
  }
  return groups;
}

export function groupHasLine(group: readonly TranscriptRow[], id: string | undefined): boolean {
  return id !== undefined && group.some((row) => row.kind === "turn" && turnHasLine(row.turn, id));
}

/** Builds memoized line parts, turns (preserving unchanged identities), ordered rows, and groups. */
export function useTranscriptRows(
  transcript: Transcript,
  speakers: TranscriptSpeakers | null,
  language: string,
  microphonePausedAtMs: number | null,
  askingLineId: string | null,
) {
  const pieces = useMemo(
    () => new Map(transcript.cues.map((cue) => [cue, wordPieces(cue.text, language)])),
    [transcript, language],
  );
  const previousPieces = useRef(new Map<string, WordPiece[]>());
  const parts = useMemo<PartRow[]>(() => {
    const nextPieces = new Map<string, WordPiece[]>();
    const rows = transcript.cues.flatMap((cue) =>
      partsOf(speakers, fileLineOf(cue)).map((part, index, all) => {
        const end = all[index + 1]?.at ?? cue.text.length;
        const key = JSON.stringify([language, cue.text, part.at, end]);
        const words =
          nextPieces.get(key) ??
          previousPieces.current.get(key) ??
          piecesBetween(pieces.get(cue) ?? [], part.at, end);
        nextPieces.set(key, words);
        return { id: lineId(part.startMs, part.endMs, cue.speaker), part, cue, pieces: words };
      }),
    );
    previousPieces.current = nextPieces;
    return rows;
  }, [transcript, speakers, pieces, language]);
  const breaks = useMemo(
    () => [
      ...listedGaps(transcript.gaps).map((gap) => gap.fromMs),
      ...(microphonePausedAtMs === null ? [] : [microphonePausedAtMs]),
    ],
    [transcript, microphonePausedAtMs],
  );
  const prevTurns = useRef<TurnRow[]>([]);
  const turns = useMemo(() => {
    const next = reuseUnchangedTurns(
      prevTurns.current,
      turnRowsOf(parts, speakers, breaks, askingLineId),
    );
    prevTurns.current = next;
    return next;
  }, [parts, speakers, breaks, askingLineId]);
  const rows = useMemo<TranscriptRow[]>(
    () =>
      [
        ...turns.map((turn): TranscriptRow & { at: number } => ({
          kind: "turn",
          turn,
          at: turn.startMs,
        })),
        ...listedGaps(transcript.gaps).map((gap): TranscriptRow & { at: number } => ({
          kind: "gap",
          gap,
          at: gap.fromMs,
        })),
        ...(microphonePausedAtMs === null
          ? []
          : [
              {
                kind: "microphone" as const,
                fromMs: microphonePausedAtMs,
                at: microphonePausedAtMs,
              },
            ]),
      ].sort((a, b) => a.at - b.at),
    [turns, transcript, microphonePausedAtMs],
  );
  const prevGroups = useRef<(readonly TranscriptRow[])[]>([]);
  const groups = useMemo(() => {
    const next = reuseUnchangedGroups(prevGroups.current, rows);
    prevGroups.current = next;
    return next;
  }, [rows]);
  return { parts, turns, rows, groups };
}
