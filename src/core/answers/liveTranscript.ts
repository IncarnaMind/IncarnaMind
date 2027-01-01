/**
 * A Question asked during a call (#144): the assistant listens to the live
 * transcript, and reads the shared screen when the User chose a window to
 * read (ADR-0031). The meeting's Transcript, indexed up to the moment the
 * Question is asked, goes with it as Passages the model can cite by their
 * times, the newest that fit; the recent screens go as text the model can
 * cite as it cites a Passage. Both come after the Mind it reads and before
 * what the User selected there and the Question itself.
 */
import { clockTime } from "../../shared/clock";
import type { Document } from "../api";
import type { Cue } from "../documents/formats/vtt";
import { livePassageText, type PageText } from "../documents/passages";
import type { WindowedPassage } from "../documents/search";
import { asData, tagged } from "../promptData";
import type { ContextWindow } from "../providers/models";
import { estimateTokens } from "./context";
import type { AnswerMessage } from "./engine";
import { CALL_TAGS, languageSpoken } from "./prompt";

/**
 * A recording Meeting's live Transcript as a Question sees it: its Passages in reading order, and
 * whether its Transcript is `behind` (the live text fell behind: the rest is written after the
 * Meeting stops, #1366; or extraction did not finish in time, #462).
 */
export interface LiveTranscript {
  passages: WindowedPassage[];
  behind: boolean;
  /**
   * Lines written to the Transcript file when the index is behind it (#462): read by the model as
   * the call's current text, with no Passage ids so Citations still point only at existing Passages.
   */
  written?: readonly UnconfirmedSpeech[];
  /** Live Transcript Document id, so stale indexed Passages stay out of `<document-text>` and search. */
  documentId?: string;
  /**
   * The speech being transcribed as the Question is asked, as the window shows it, oldest first:
   * in no Passage yet, so the model reads it but can't cite it (#3762). Absent: none.
   */
  unconfirmed?: readonly UnconfirmedSpeech[];
  screen?: {
    readings: SharedScreenText[];
    ended: AbortSignal;
    picture():
      | { state: "sent"; data: Uint8Array; id: string; refund(): void }
      | { state: "text" | "limit" };
    firstTextOnlyAnswer(): boolean;
    mostlyVisual: boolean;
    refersToScreen: boolean;
  };
}

/** Words still being transcribed: where they start in the call, in ms, and whose they are. */
export interface UnconfirmedSpeech {
  startMs: number;
  text: string;
  /** "Me", "Them" or "Speaker ?", as a live line's mark; null when nobody is told apart. */
  speaker: string | null;
}

/**
 * The words still being transcribed, as the model reads them after the live transcript: in a block
 * of its own marked not final, each line with its time and mark, its text as data; "" for none.
 */
export function unconfirmedText(speech: readonly UnconfirmedSpeech[] | undefined): string {
  const said = (speech ?? []).filter((each) => each.text.trim() !== "");
  if (said.length === 0) return "";
  return tagged(
    "live-transcript",
    said
      .map(
        ({ startMs, text, speaker }) =>
          `[${clockTime(startMs)}${speaker ? ` · ${speaker}` : ""}] ${text.trim()}`,
      )
      .join("\n"),
    ' final="no"',
    CALL_TAGS,
  );
}

/** The most of a live transcript a Question takes: about 8k tokens, half an hour of talk or so. */
export const LISTENED_TOKEN_LIMIT = 8_000;

/** How much of the transcript a model reads: less where its window is small. */
export const listenedTokens = (window: ContextWindow | undefined) =>
  window ? Math.min(LISTENED_TOKEN_LIMIT, Math.floor(window.tokens / 4)) : LISTENED_TOKEN_LIMIT;

/** A screen read from the shared window, as a Question gets it. */
export interface SharedScreenText {
  id: string;
  /** When it was read (ISO 8601). */
  at: string;
  window: string;
  /** As read. */
  text: string;
  /** As the model reads it: each figure that may be misread marked "⟦…⟧". */
  marked: string;
  /** The Library Passages its text is from, citable after the call. */
  library: WindowedPassage[];
}

/** The newest Passages that fit in `tokens`, in reading order. */
export function newestWithin(
  passages: readonly WindowedPassage[],
  tokens: number,
): WindowedPassage[] {
  const kept: WindowedPassage[] = [];
  let left = tokens;
  for (let index = passages.length - 1; index >= 0; index--) {
    const passage = passages[index] as WindowedPassage;
    const cost = estimateTokens(passage.text);
    if (cost > left) break;
    kept.push(passage);
    left -= cost;
  }
  return kept.reverse();
}

/**
 * The messages with what was heard and seen in the Question's message: the
 * screens (`screens`, as the model reads them) and the transcript (`shown`:
 * its Passages as the model reads them), after the Mind read with it, where
 * that message holds the Mind, so the Mind keeps its place for the prompt
 * cache and the selection stays right before the Question. Either may be "".
 */
export function withTranscript(
  messages: readonly AnswerMessage[],
  shown: string,
  screens = "",
  unconfirmed = "",
): AnswerMessage[] {
  return withBeforeQuestion(
    messages,
    [screens, `<live-transcript>\n${shown}\n</live-transcript>`, unconfirmed]
      .filter(Boolean)
      .join("\n\n"),
  );
}

/** The newest written lines that fit in `tokens`, in reading order (#462). */
export function newestSpeechWithin(
  speech: readonly UnconfirmedSpeech[] | undefined,
  tokens: number,
): UnconfirmedSpeech[] {
  const said = (speech ?? []).filter((each) => each.text.trim() !== "");
  const kept: UnconfirmedSpeech[] = [];
  let left = tokens;
  for (let index = said.length - 1; index >= 0; index--) {
    const line = said[index] as UnconfirmedSpeech;
    const cost = estimateTokens(line.text);
    if (cost > left) break;
    kept.push(line);
    left -= cost;
  }
  return kept.reverse();
}

/** Written live-transcript lines formatted as cue lines, without Passage ids (#462). */
export function writtenTranscriptText(speech: readonly UnconfirmedSpeech[]): string {
  if (speech.length === 0) return "";
  const body = speech
    .map(
      ({ startMs, text, speaker }) =>
        `[${clockTime(startMs)}${speaker ? ` ${speaker}` : ""}] ${text.trim()}`,
    )
    .join("\n");
  return asData(body, ["live-transcript", ...CALL_TAGS]);
}

/**
 * Prepares the live-transcript view for a Question: either indexed Passages (citable) or, when
 * the index is still behind the file after waiting, the lines already written to the file (#462).
 */
export function readLiveTranscript(
  heard: LiveTranscript | null,
  tokens: number,
  help: string | undefined,
  question: string,
  showPassages: (passages: readonly WindowedPassage[]) => string,
) {
  const kept = newestWithin(heard?.passages ?? [], tokens);
  const written = kept.length === 0 ? newestSpeechWithin(heard?.written, tokens) : [];
  const unconfirmed = unconfirmedText(heard?.unconfirmed);
  const shown = kept.length > 0 ? showPassages(kept) : writtenTranscriptText(written);
  const hasTranscript = kept.length > 0 || written.length > 0;
  const transcriptIds = new Set([
    ...kept.map((passage) => passage.documentId),
    ...(heard?.documentId ? [heard.documentId] : []),
  ]);
  const staleDocumentId =
    kept.length === 0 && written.length > 0 && heard?.documentId ? heard.documentId : null;
  const callLanguage =
    kept.length > 0
      ? languageSpoken(kept.slice(-3))
      : written.length > 0
        ? languageSpoken(written.slice(-12))
        : null;
  const ahead =
    help === "question"
      ? question
      : kept.length > 0
        ? kept
            .slice(-2)
            .map((passage) => passage.text)
            .join("\n")
        : written.length > 0
          ? written
              .slice(-8)
              .map((line) => line.text)
              .join("\n")
          : null;
  return {
    kept,
    written,
    unconfirmed,
    shown,
    hasTranscript,
    transcriptIds,
    staleDocumentId,
    callLanguage,
    ahead,
  };
}

export function withLiveTranscript(
  messages: readonly AnswerMessage[],
  live: Pick<ReturnType<typeof readLiveTranscript>, "shown" | "unconfirmed">,
  screens: string,
): AnswerMessage[] {
  return withTranscript(messages, live.shown, screens, live.unconfirmed);
}

/** Filters a live call's shared screens to Library Documents inside `documentIds`. */
export const scopedScreens = (
  heard: LiveTranscript | null,
  documentIds: readonly string[] | null,
): SharedScreenText[] =>
  (heard?.screen?.readings ?? []).map((screen) => ({
    ...screen,
    library: screen.library.filter(
      ({ documentId }) => documentIds === null || documentIds.includes(documentId),
    ),
  }));

/**
 * Builds the `LiveTranscript` handed to Answers after waiting for extraction (#462): indexed
 * Passages once any stale version is replaced, or the lines already written to the Transcript file
 * with `behind: true` when the index is still behind it.
 */
export function assembleLiveTranscript(input: {
  documentId: string;
  staleHash: string | null;
  document: Pick<Document, "contentHash" | "status" | "fileStatus"> | null;
  passages(): WindowedPassage[];
  pageTexts(contentHash: string): readonly PageText[];
  confirmedCues(): readonly Cue[];
  behind: boolean;
  screen: LiveTranscript["screen"];
  unconfirmed: readonly UnconfirmedSpeech[];
}): LiveTranscript {
  const doc = input.document;
  const indexBehind =
    doc?.fileStatus !== "available" ||
    doc.status === "queued" ||
    doc.status === "extracting" ||
    doc.status === "failed" ||
    doc.status === "no-text" ||
    (input.staleHash !== null && doc.contentHash === input.staleHash);
  if (indexBehind) {
    return {
      passages: [],
      written: input.confirmedCues().map(({ startMs, text, speaker }) => ({
        startMs,
        text,
        speaker,
      })),
      documentId: input.documentId,
      behind: true,
      screen: input.screen,
      unconfirmed: input.unconfirmed,
    };
  }
  const passages = input.passages();
  const first = passages[0];
  return {
    passages:
      first && passages.length > 1
        ? livePassageText(passages, input.pageTexts(first.contentHash))
        : passages,
    behind: input.behind,
    screen: input.screen,
    unconfirmed: input.unconfirmed,
  };
}

/** The messages with `block` in the Question's message, after the Mind read with it (see `withTranscript`). */
export function withBeforeQuestion(
  messages: readonly AnswerMessage[],
  block: string,
): AnswerMessage[] {
  const last = messages.at(-1);
  if (last?.role !== "user") return [...messages];
  const at = messages.length === 1 ? (last.stablePrefix ?? 0) : 0;
  const content =
    at > 0
      ? `${last.content.slice(0, at)}\n\n${block}\n\n${last.content.slice(at).trimStart()}`
      : `${block}\n\n${last.content}`;
  return [...messages.slice(0, -1), { ...last, content }];
}
