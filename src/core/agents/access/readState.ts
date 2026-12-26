import { repeatedLength } from "../../answers/documentText";
import { MAX_NAMED_PARTIAL, notReadSummary } from "../../documents/notRead";
import type { WindowedPassage } from "../../documents/search";
import { formatCitedTimedText, formatCitedWindow, HANDLE_STAND_IN } from "../passageCites";
import { citeSpansOf } from "../passageSentences";
import { wordsPrint } from "../readParts";
import { type JsonSize, jsonSize } from "../resultBound";
import { MAX_SHORT_HANDLE_SENTENCES, SHORT_CHECK_STAND_IN } from "../shortCiteHandles";
import type { AccessStage2 } from "./base";
import { MAX_SEGMENT_PLACES, MAX_SERVED_SIZES, PIECE } from "./constants";
import type { AdmittedPairing } from "./noteTypes";
import {
  type DocumentState,
  type LaterParts,
  larger,
  type PartRange,
  SOME_PLAN,
  WIDEST,
} from "./partPlan";
import type { AgentReadResult } from "./readTypes";
import type { createAccessScope } from "./scope";

export function createReadState(
  base: AccessStage2,
  scopeMod: ReturnType<typeof createAccessScope>,
) {
  const { deps, passageCites, repeatedLengths, segmentPlaces, servedSizes, t } = base;
  const { passageReading, placeOf } = scopeMod;
  /** A Passage as a read gives it: `window` of its text, with handles when `cited`. */
  const readEntry = (
    pairing: AdmittedPairing,
    passage: WindowedPassage,
    window: { start: number; end: number },
    cited: boolean,
    measuringStandIn?: number,
  ): AgentReadResult["passages"][number] => {
    const reading = passageReading(passage, window);
    let textShown = passage.text.slice(window.start, window.end);
    let timedShown = reading.timedText;
    if (cited && !deps.notCited(passage.passageId)) {
      // Measured with a handle as long as a real one, so a Passage the result leaves out takes none.
      const indexed =
        measuringStandIn !== undefined
          ? (() => {
              const spans = citeSpansOf(passage.text, passage.documentKind);
              return {
                handle: HANDLE_STAND_IN,
                number: spans.length <= MAX_SHORT_HANDLE_SENTENCES ? measuringStandIn : null,
                spans,
                checkOf: () => SHORT_CHECK_STAND_IN,
              };
            })()
          : passageCites.indexPassage(
              pairing.id,
              passage.passageId,
              passage.contentHash,
              passage.text,
              placeOf(passage),
              passage.documentKind,
            );
      textShown = formatCitedWindow(passage.text, window.start, window.end, indexed);
      if (timedShown !== undefined) {
        timedShown = formatCitedTimedText(timedShown, indexed);
      }
    }
    if (reading.marked) textShown = reading.marked(textShown, window.start);
    return {
      passageId: passage.passageId,
      location: reading.location,
      ...(timedShown !== undefined && { timedText: timedShown }),
      text: textShown,
    };
  };
  /** A Passage's words as a part with handles gives them in its Document's one text (#3970). */
  const wordsOfEntry = (entry: AgentReadResult["passages"][number]) =>
    entry.timedText ?? entry.text;
  /**
   * How many Passages `documentId` holds from position `from` on, found a Passage at a time by
   * halving, so a Document grown by thousands is counted without reading them (#3970).
   */
  const passagesFrom = (documentId: string, from: number): number => {
    const holds = (position: number) =>
      deps.passagesBetween(documentId, position, position).length > 0;
    if (!holds(from)) return 0;
    let low = from;
    let high = from + 1;
    while (holds(high)) {
      low = high;
      high = from + (high - from) * 2;
    }
    while (high - low > 1) {
      const middle = Math.floor((low + high) / 2);
      if (holds(middle)) low = middle;
      else high = middle;
    }
    return low - from + 1;
  };
  /**
   * What a Passage repeats of the one before, kept by their ids: each listing weighs every
   * Passage again, and the Passage builder's pieces are slow to find it with (#3970).
   */
  const repeatedOf = (previous: WindowedPassage | undefined, passage: WindowedPassage) => {
    if (!previous || previous.documentId !== passage.documentId) return 0;
    const key = `${previous.passageId}${PIECE}${passage.passageId}`;
    const kept = repeatedLengths.get(key);
    if (kept !== undefined) return kept;
    const length = repeatedLength(previous, passage);
    if (repeatedLengths.size >= MAX_SERVED_SIZES) repeatedLengths.clear();
    repeatedLengths.set(key, length);
    return length;
  };
  /**
   * A Passage's size in a part, `cited` as its plan serves it (#3970): its entry as `readEntry`
   * writes it, or with `cited` its words in its Document's one text, the line break before them
   * in place of the quotes around them.
   */
  const servedSize = (
    pairing: AdmittedPairing,
    passage: WindowedPassage,
    window: { start: number; end: number },
    cited: boolean,
    standIn: number,
  ): JsonSize => {
    // A Passage's words never change under its id, so each listing weighs only what is new.
    const key = `${passage.passageId}${PIECE}${window.start}${PIECE}${window.end}${PIECE}${cited}${PIECE}${standIn}${PIECE}${deps.notCited(passage.passageId)}`;
    const kept = servedSizes.get(key);
    if (kept) return kept;
    const entry = readEntry(pairing, passage, window, cited, standIn);
    const size = jsonSize(cited ? [wordsOfEntry(entry)] : entry);
    if (servedSizes.size >= MAX_SERVED_SIZES) servedSizes.clear();
    servedSizes.set(key, size);
    return size;
  };
  const partsSaid = ({ from, to }: PartRange) =>
    from === to ? t("agents.read.parts.one", { from }) : t("agents.read.parts.other", { from, to });
  /** What a read says of a Document: all of it, its end, or where the rest is (#3970). */
  const stateSaid = (state: DocumentState): string => {
    switch (state.kind) {
      case "whole":
        return t("agents.read.state.whole");
      case "end":
        return t("agents.read.state.end");
      case "endAfter":
        return t(
          state.beyondOneRead ? "agents.read.state.endAfterBeyond" : "agents.read.state.endAfter",
          { parts: partsSaid(state.parts) },
        );
      case "later":
        return t(
          state.parts.beyondOneRead ? "agents.read.state.laterBeyond" : "agents.read.state.later",
          { parts: partsSaid(state.parts), plan: state.parts.plan },
        );
      case "nextLater":
        return t(
          state.parts.beyondOneRead
            ? "agents.read.state.nextLaterBeyond"
            : "agents.read.state.nextLater",
          { count: state.count, parts: partsSaid(state.parts), plan: state.parts.plan },
        );
      case "next":
        return t(state.count === 1 ? "agents.read.left.one" : "agents.read.left.other", {
          count: state.count,
          total: state.total,
        });
    }
  };
  /**
   * A line no shorter than any of `states` says with any numbers, to weigh one before it is
   * known: the longest in every measure, else all of them; one Passage left as well as many, as a
   * language may say one at more length.
   */
  const widestSaid = (...states: DocumentState[]): string => {
    const range = { from: WIDEST, to: WIDEST + 1 };
    const later = (parts: LaterParts) => ({
      ...range,
      plan: SOME_PLAN,
      beyondOneRead: parts.beyondOneRead,
    });
    const said = states.flatMap((state) => {
      switch (state.kind) {
        case "endAfter":
          return [
            stateSaid({ kind: state.kind, parts: range, beyondOneRead: state.beyondOneRead }),
          ];
        case "later":
          return [stateSaid({ kind: state.kind, parts: later(state.parts) })];
        case "nextLater":
          return [stateSaid({ kind: state.kind, count: WIDEST, parts: later(state.parts) })];
        case "next":
          return [
            stateSaid({ kind: "next", count: 1, total: WIDEST }),
            stateSaid({ kind: "next", count: WIDEST, total: WIDEST }),
          ];
        default:
          return [stateSaid(state)];
      }
    });
    const sizes = said.map((each) => jsonSize({ each }));
    const most = sizes.reduce(larger);
    const longest = said.find((_, at) => {
      const size = sizes[at];
      return (
        size?.wide === most.wide &&
        size.other === most.other &&
        size.ascii === most.ascii &&
        size.bytes === most.bytes
      );
    });
    return longest ?? said.join(" ");
  };
  /**
   * The most a part's line on its partly read Documents adds to it, any of `partial` named in it:
   * each measure the most of the longest it names, as a name's bytes and tokens can differ.
   */
  const notReadRoom = (partial: readonly { name: string; notRead: string }[]): JsonSize => {
    if (partial.length === 0) return { wide: 0, other: 0, ascii: 0, bytes: 0 };
    const sizes = partial.map((each) => jsonSize({ notRead: notReadSummary([each]) ?? "" }));
    const most = (measure: (size: JsonSize) => number) =>
      sizes
        .map(measure)
        .sort((a, b) => b - a)
        .slice(0, MAX_NAMED_PARTIAL)
        .reduce((sum, each) => sum + each, 0);
    const more = jsonSize({ more: `; and ${partial.length} more` });
    return {
      wide: most((size) => size.wide) + more.wide,
      other: most((size) => size.other) + more.other,
      ascii: most((size) => size.ascii) + more.ascii,
      bytes: most((size) => size.bytes) + more.bytes,
    };
  };
  /** The most any of `states` adds to a result, weighed at its widest. */
  const stateRoom = (states: readonly DocumentState[]): JsonSize =>
    jsonSize({ state: widestSaid(...states) });
  /**
   * The `next` of a planned segment that isn't its Document's last, at character `at` of
   * `passage`: a follow from it reads to the segment's last Passage, `until`, and no further, as
   * the later `parts` give the rest, which it names (#3970). Kept, unless only measured, to read
   * on from.
   */
  const segmentNext = (
    passage: WindowedPassage,
    at: number,
    until: number,
    parts: LaterParts | undefined,
    measuring: boolean,
  ): string => {
    const later = parts ? `${PIECE}${parts.from}${PIECE}${parts.to}${PIECE}${parts.plan}` : "";
    const next = `${passage.passageId}${PIECE}${at}${PIECE}${until}${later}`;
    if (measuring) return next;
    segmentPlaces.delete(next);
    const last = deps.passagesBetween(passage.documentId, until, until)[0];
    segmentPlaces.set(next, {
      documentId: passage.documentId,
      position: passage.position,
      words: wordsPrint(passage.text),
      until: last ? wordsPrint(last.text) : null,
    });
    for (const old of segmentPlaces.keys()) {
      if (segmentPlaces.size <= MAX_SEGMENT_PLACES) break;
      segmentPlaces.delete(old);
    }
    return next;
  };
  return {
    readEntry,
    wordsOfEntry,
    passagesFrom,
    repeatedOf,
    servedSize,
    partsSaid,
    stateSaid,
    widestSaid,
    notReadRoom,
    stateRoom,
    segmentNext,
  };
}
