import { clockTime } from "../../shared/clock";
import { markWords, partsOf, speakerMark } from "../../shared/speakers";
import { transcriptCueLines } from "../../shared/units";
import type { TranscriptSpeakers } from "../api";
import type { PageText } from "../documents/passages";
import { findTerms } from "../wordSearch";

interface SaidCue {
  startMs: number;
  endMs: number;
  /** The cue as its Unit holds it. */
  said: string;
  /** The cue as a Passage's line holds it. */
  line: string;
  label: string | null | undefined;
}

function cuesOf(units: readonly PageText[]): SaidCue[] {
  return transcriptCueLines(units).flatMap(({ text: said, ...cue }) => {
    const line = said.trim();
    return line ? [{ ...cue, said, line }] : [];
  });
}

/** The rest of a cue's line, and the break before the next one: the Passage's end counts. */
const LINE_END = /[^\S\n]*(?:\n\s*|$)/y;

/**
 * Where the cues from `first` on start in `text` when that one starts at `at`, each on the line
 * after the one before. `fit`: 2 when they run to the end of `text`, 1 when the last of them is
 * cut short there, as a Passage's last cue may be, 0 when they stop before it.
 */
function runAt(
  text: string,
  cues: readonly SaidCue[],
  first: number,
  at: number,
): { starts: number[]; fit: 0 | 1 | 2 } {
  const starts: number[] = [];
  let next = at;
  for (let index = first; index < cues.length && next < text.length; index++) {
    const line = cues[index]?.line ?? "";
    const end = next + line.length;
    if (end > text.length) {
      if (!line.startsWith(text.slice(next))) break;
      starts.push(next);
      return { starts, fit: 1 };
    }
    if (!text.startsWith(line, next)) break;
    LINE_END.lastIndex = end;
    const rest = LINE_END.exec(text);
    if (!rest) break;
    starts.push(next);
    next = end + rest[0].length;
  }
  return { starts, fit: next >= text.length ? 2 : 0 };
}

/** The run of `cues` that `text`'s lines are: its first cue, and where each starts in `text`. */
function cueRun(text: string, cues: readonly SaidCue[]): { first: number; starts: number[] } {
  let found = { first: 0, starts: [] as number[], fit: 0 };
  for (
    let at = 0;
    found.fit === 0 && at >= 0 && at < text.length;
    at = text.indexOf("\n", at) + 1 || -1
  ) {
    for (let first = 0; first < cues.length && found.fit < 2; first++) {
      const run = runAt(text, cues, first, at);
      if (run.fit > found.fit || (run.fit === found.fit && run.starts.length > found.starts.length))
        found = { first, ...run };
    }
  }
  return found;
}

/**
 * When a Transcript Passage's lines were said, in ms from the call's start: from its first cue's
 * start to its last one's end. Null for any other Passage.
 */
export function saidBetween(
  text: string,
  units: readonly PageText[],
): { from: number; to: number } | null {
  const cues = cuesOf(units);
  const { first, starts } = cueRun(text, cues);
  const from = cues[first];
  const to = cues[first + starts.length - 1];
  return starts.length > 0 && from && to ? { from: from.startMs, to: to.endMs } : null;
}

/**
 * A Transcript's Passage with each cue's time, and who said it where known,
 * before it ("[14:26 Dana] …"), so the model can say when something was said
 * and by whom (#136): by the name the User gave the Speaker in `speakers` (#138), and
 * "Me" for the User. Any other Passage is returned as it is.
 *
 * A Passage's lines are a run of its Units' cues, one after another, so they are matched as a
 * run: a cue's words alone say too little, since "Yeah." from before the Passage also starts a
 * later line (#3151). Where lines are said twice in a call, the run that reaches the Passage's end
 * is taken, with its last cue whole before one cut short. A first line that is the end of a cue
 * stays unmarked.
 */
export function withCueMarks(
  text: string,
  units: readonly PageText[],
  speakers: TranscriptSpeakers | null = null,
  window = { start: 0, end: text.length },
  speakerAt = speakerMark,
): string {
  const cues = cuesOf(units);
  const found = cueRun(text, cues);
  let marked = "";
  let from = window.start;
  for (const [index, at] of found.starts.entries()) {
    const cue = cues[found.first + index];
    if (!cue) break;
    const { label } = cue;
    const mark = (ms: number) => {
      const speaker = label ? markWords(speakerAt(speakers, ms, label)) : undefined;
      return `[${clockTime(ms)}${speaker ? ` ${speaker}` : ""}] `;
    };
    const marks = [{ offset: at, ms: cue.startMs }];
    const parts = label
      ? partsOf(speakers, {
          startMs: cue.startMs,
          endMs: cue.endMs,
          text: cue.said,
          label,
        }).slice(1)
      : [];
    for (const part of parts) {
      const offset = at + part.at;
      const available = Math.min(part.text.length, text.length - offset);
      if (
        available <= 0 ||
        text.slice(offset, offset + available) !== part.text.slice(0, available)
      )
        break;
      marks.push({ offset, ms: part.startMs });
    }
    for (const [i, entry] of marks.entries()) {
      const until = marks[i + 1]?.offset ?? at + cue.line.length;
      if (until <= window.start || entry.offset >= window.end) continue;
      const showAt = Math.max(window.start, entry.offset);
      marked += text.slice(from, showAt) + mark(entry.ms);
      from = showAt;
    }
  }
  return marked + text.slice(from, window.end);
}

/**
 * Where a speaker whose name matches `terms` speaks in a Transcript Passage, so a long Passage
 * window centres on that turn when no spoken word matched.
 */
export function speakerCueFocus(
  text: string,
  units: readonly PageText[],
  speakers: TranscriptSpeakers | null,
  terms: readonly string[],
  speakerAt = speakerMark,
): { quote: string; at: number } | null {
  const groups = terms.map((term) => term.split(" ").filter(Boolean)).filter((g) => g.length > 0);
  if (groups.length === 0) return null;
  const cues = cuesOf(units);
  const found = cueRun(text, cues);
  for (const [index, at] of found.starts.entries()) {
    const cue = cues[found.first + index];
    if (!cue?.label) continue;
    for (const part of partsOf(speakers, {
      startMs: cue.startMs,
      endMs: cue.endMs,
      text: cue.said,
      label: cue.label,
    })) {
      const speaker = markWords(speakerAt(speakers, part.startMs, part.label));
      if (!speaker || findTerms(speaker, groups).length === 0) continue;
      const offset = at + part.at;
      const len = Math.min(part.text.length || cue.line.length, 80, text.length - offset);
      if (len > 0) return { quote: text.slice(offset, offset + len), at: offset };
    }
  }
  return null;
}

export function transcriptSpeakerFocus(
  passage: {
    documentId: string;
    documentKind: string;
    contentHash: string;
    pageFrom: number | null;
    pageTo: number | null;
    text: string;
  },
  terms: readonly string[],
  speakersOf: (documentId: string) => TranscriptSpeakers | null | undefined,
  pageTexts: (
    documentId: string,
    contentHash: string,
    from: number,
    to: number,
  ) => readonly PageText[],
  speakerAt = speakerMark,
): { quote: string; at: number } | null {
  if (
    passage.documentKind !== "transcript" ||
    passage.pageFrom === null ||
    passage.pageTo === null
  ) {
    return null;
  }
  const speakers = speakersOf(passage.documentId);
  if (!speakers) return null;
  return speakerCueFocus(
    passage.text,
    pageTexts(passage.documentId, passage.contentHash, passage.pageFrom, passage.pageTo),
    speakers,
    terms,
    speakerAt,
  );
}
