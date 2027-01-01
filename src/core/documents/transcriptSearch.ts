/**
 * User-given speaker names in Transcript search (#5248): indexed alongside each Passage's words
 * without modifying `passages.text`, and matched back to the spoken cue when a search hits a
 * speaker name rather than spoken words.
 */
import { locationOf, quoteInUnits } from "../../shared/locations";
import {
  type FileLine,
  looksLikeLabel,
  nameOf,
  parseTranscriptSpeakers,
  partsOf,
  readStoredSpeakers,
  speakerOf,
} from "../../shared/speakers";
import { transcriptCueLines } from "../../shared/units";
import type { DocumentTextMatch, TranscriptSpeakers } from "../api";
import { InvalidInputError, isRecord } from "../errors";
import { excerptOf, findTerms, searchTerms } from "../wordSearch";
import type { PageText } from "./passages";

export function validateTranscriptSpeakers(speakersInput: unknown): TranscriptSpeakers | null {
  const given =
    isRecord(speakersInput) && isRecord(speakersInput.labels)
      ? Object.values(speakersInput.labels)
      : [];
  const label = given.find((name) => typeof name === "string" && looksLikeLabel(name));
  if (typeof label === "string") {
    throw new InvalidInputError({
      key: "error.transcript.speakerNameIsLabel",
      values: { name: label },
    });
  }
  const { speakers, dropped } = parseTranscriptSpeakers(speakersInput);
  if (dropped > 0) throw new InvalidInputError({ key: "error.transcript.speakersUnheld" });
  return speakers;
}

export const transcriptFileLines = (units: readonly PageText[]): FileLine[] =>
  transcriptCueLines(units).flatMap((line) => (line.label ? [{ ...line, label: line.label }] : []));

const hasNamedSpeakers = (speakers: TranscriptSpeakers | null): speakers is TranscriptSpeakers =>
  speakers !== null && Object.keys(speakers.labels).length > 0;

function namesInUnits(units: readonly PageText[], speakers: TranscriptSpeakers): string {
  const names = new Set<string>();
  for (const line of transcriptCueLines(units)) {
    if (!line.label) continue;
    for (const part of partsOf(speakers, { ...line, label: line.label })) {
      const name = nameOf(speakers, speakerOf(speakers, part.startMs, part.label));
      if (name) names.add(name);
    }
  }
  return [...names].join(" ");
}

/** Distinct User-given speaker names spoken in `units`, or "" when none are set. */
export function transcriptPassageSpeakerNames(
  units: readonly PageText[],
  speakersJson: string | null,
): string {
  const { speakers } = readStoredSpeakers(speakersJson);
  return hasNamedSpeakers(speakers) ? namesInUnits(units, speakers) : "";
}

/**
 * Distinct User-given speaker names spoken in each Passage's `[page_from, page_to]` range, keyed
 * by `seq`. Empty map when the Transcript has no named speakers.
 */
export function transcriptPassageSpeakers(
  units: readonly PageText[],
  speakersJson: string | null,
  passages: readonly { seq: number; page_from: number | null; page_to: number | null }[],
): Map<number, string> {
  const { speakers } = readStoredSpeakers(speakersJson);
  const bySeq = new Map<number, string>();
  if (!hasNamedSpeakers(speakers) || units.length === 0 || passages.length === 0) return bySeq;
  for (const passage of passages) {
    const scoped =
      passage.page_from === null || passage.page_to === null
        ? units
        : units.filter(
            (unit) =>
              unit.page !== null &&
              unit.page >= (passage.page_from as number) &&
              unit.page <= (passage.page_to as number),
          );
    const names = namesInUnits(scoped, speakers);
    if (names) bySeq.set(passage.seq, names);
  }
  return bySeq;
}

/**
 * When a Transcript search hit matched a User-given speaker name rather than spoken text, returns
 * the first matching cue's timestamp and an excerpt highlighting that speaker name.
 */
export function speakerMatchInTranscript(
  match: DocumentTextMatch,
  units: readonly PageText[],
  speakersJson: string | null,
  query: string,
): DocumentTextMatch {
  const { speakers } = readStoredSpeakers(speakersJson);
  if (!hasNamedSpeakers(speakers)) return match;
  const terms = searchTerms(query);
  if (terms.length === 0) return match;
  for (const line of transcriptCueLines(units)) {
    if (!line.label) continue;
    for (const part of partsOf(speakers, { ...line, label: line.label })) {
      const name = nameOf(speakers, speakerOf(speakers, part.startMs, part.label));
      if (!name || findTerms(name, terms).length === 0) continue;
      const shown = part.text ? `${name}: ${part.text}` : name;
      return { ...match, ...excerptOf(shown, terms), atMs: part.startMs };
    }
  }
  return match;
}

/**
 * When a Transcript search hit matched spoken words, finds the line's start time; when it matched
 * a User-given speaker name instead (`highlights` empty), returns that cue's timestamp and an
 * excerpt highlighting the speaker name.
 */
export function transcriptSaidAt(
  match: DocumentTextMatch,
  units: readonly PageText[],
  speakersJson: string | null,
  query?: string,
): DocumentTextMatch {
  const first = match.highlights[0];
  if (!first) {
    return query ? speakerMatchInTranscript(match, units, speakersJson, query) : match;
  }
  const following = match.excerpt.slice(first.start).replace(/…$/, "");
  const word = match.excerpt.slice(first.start, first.end);
  const ranges = quoteInUnits(units, following) ?? quoteInUnits(units, word);
  const location = ranges ? locationOf(units, ranges) : null;
  return location?.kind === "time" ? { ...match, atMs: location.from } : match;
}
