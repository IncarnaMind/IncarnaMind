import type * as Y from "yjs";
import { targetHash } from "../../../shared/proposals";
import type { Verification } from "../../../shared/verification";
import type { JudgedWith } from "../../api";
import {
  buildTaskFrames,
  hasTaskFrame,
  previousSentenceOf,
  type SectionOpening,
  sectionOpeningOf,
} from "./contextFlow";
import { notesForLine, type SectionMarkerIndex, tableNoteUnder } from "./contextNotes";
import { outsideTable, type SentenceContext } from "./figureOccurrences";
import { isFootnote } from "./footnotes";
import { type OutsideWallGate, outsideWallOmit } from "./outsideWall";
import type { SentenceFrame } from "./sentenceFraming";
import type { SelectedSentence } from "./sentences";
import { slideNumberOf, slidesForTask } from "./slideFrames";
import { unitsCacheFor, unitsNow } from "./unitLinesAbove";
import { type TableCache, wholeRowOf } from "./verifyTables";

export interface DeliveredContext {
  readonly before?: string;
  readonly sectionOpening?: string;
}

interface StandingCache {
  tableNotes: Map<Y.XmlElement, string>;
  sectionOpenings: Map<Y.XmlElement | null, SectionOpening | null>;
  headings: Map<Y.XmlElement, Y.XmlElement | null>;
  markerNotes: Map<Y.XmlElement | null, SectionMarkerIndex>;
}

const standingByTable = new WeakMap<TableCache, StandingCache>();

function standingCacheOf(tableCache: TableCache): StandingCache {
  let hit = standingByTable.get(tableCache);
  if (!hit) {
    hit = {
      tableNotes: new Map(),
      sectionOpenings: new Map(),
      headings: new Map(),
      markerNotes: new Map(),
    };
    standingByTable.set(tableCache, hit);
  }
  return hit;
}

const digest = (value: string): string => targetHash(value.normalize("NFC"));

function slideOf(element: Y.XmlElement, verification: Verification | null): string {
  const page = slideNumberOf(element, verification);
  return page === null ? "" : (verification?.slides?.[String(page)] ?? "");
}

function coreContextDigest(
  place: Pick<SelectedSentence, "element" | "from" | "to" | "text">,
  verification: Verification | null,
  tableCache: TableCache,
  requireTrigger: boolean,
  isFileResult = false,
): string | undefined {
  if (verification?.sheets || isFootnote(place.element)) return undefined;
  const cache = standingCacheOf(tableCache);
  const outer = outsideTable(place.element);
  const inTable = outer.nodeName === "table";
  const row =
    verification !== null || isFileResult
      ? wholeRowOf({ element: place.element, text: place.text }, verification, tableCache)
      : "";
  const tableNote = inTable ? tableNoteUnder(outer, verification, cache.tableNotes) : "";
  const notes =
    notesForLine(
      place,
      row || null,
      tableNote || undefined,
      verification,
      cache.headings,
      cache.markerNotes,
    ) ?? "";
  const slide = slideOf(place.element, verification);
  if (requireTrigger && !tableNote && !notes && !slide) {
    return undefined;
  }
  return digest(JSON.stringify([tableNote, notes, slide]));
}

/**
 * Surrounding context a new verdict was judged with (`tableNote`, `notes`, `slide`, and delivered
 * `sectionOpening`), recorded only when present so older and plain results stay unchanged.
 */
export function contextGiven(
  place: Pick<SelectedSentence, "element" | "from" | "to" | "text">,
  verification: Verification | null,
  tableCache: TableCache,
  delivered?: DeliveredContext,
): JudgedWith {
  if (verification?.sheets) return {};
  const core = coreContextDigest(place, verification, tableCache, true);
  return {
    ...(core !== undefined && { context: core }),
    ...(delivered?.sectionOpening !== undefined && {
      sectionOpening: digest(delivered.sectionOpening),
    }),
  };
}

/**
 * Current digest of the context fields recorded on `recorded`, empty for stored results made
 * before these fields existed.
 */
export function contextNow(
  recorded: JudgedWith | undefined,
  place: Pick<SelectedSentence, "element" | "from" | "to" | "text">,
  verification: Verification | null,
  title: string,
  tableCache: TableCache,
): JudgedWith {
  if (!recorded || (recorded.context === undefined && recorded.sectionOpening === undefined)) {
    return {};
  }
  const cache = standingCacheOf(tableCache);
  const out: JudgedWith = {};
  if (recorded.context !== undefined) {
    out.context =
      coreContextDigest(place, verification, tableCache, false, recorded.file !== undefined) ??
      digest("");
  }
  if (recorded.sectionOpening !== undefined) {
    const opening = sectionOpeningOf(
      place.element,
      verification,
      title,
      cache.sectionOpenings,
      cache.headings,
    );
    out.sectionOpening = digest(opening?.text ?? "");
  }
  return out;
}

const MAX_TASKS = 512;

/** Tracks which sentences of an open task actually received `before` or `sectionOpening`. */
export function createDeliveredContext() {
  const byTask = new Map<string, Map<number, DeliveredContext>>();
  return {
    record(
      task: string,
      numbers: readonly number[],
      frames: readonly (SentenceFrame & { id: number })[],
      frameOfIndex: readonly (number | undefined)[],
      firstBefore: string | undefined,
    ): void {
      const entries = new Map<number, DeliveredContext>();
      const frameById = new Map(frames.map((each) => [each.id, each]));
      for (let i = 0; i < numbers.length; i++) {
        const n = numbers[i];
        if (n === undefined) continue;
        const fid = frameOfIndex[i];
        const opening = fid === undefined ? undefined : frameById.get(fid)?.sectionOpening;
        const before = i === 0 ? firstBefore : undefined;
        if (before !== undefined || opening !== undefined) {
          entries.set(n, {
            ...(before !== undefined && { before }),
            ...(opening !== undefined && { sectionOpening: opening }),
          });
        }
      }
      byTask.delete(task);
      if (entries.size > 0) {
        if (byTask.size >= MAX_TASKS) {
          const oldest = byTask.keys().next().value;
          if (oldest !== undefined) byTask.delete(oldest);
        }
        byTask.set(task, entries);
      }
    },
    reconcile(
      task: string,
      sentences: readonly { n: number; before?: string; frame?: number }[],
      frames: readonly { id: number; sectionOpening?: string }[] | undefined,
    ): void {
      const entries = new Map<number, DeliveredContext>();
      const frameById = new Map((frames ?? []).map((each) => [each.id, each]));
      for (const sentence of sentences) {
        const opening =
          sentence.frame === undefined ? undefined : frameById.get(sentence.frame)?.sectionOpening;
        if (sentence.before !== undefined || opening !== undefined) {
          entries.set(sentence.n, {
            ...(sentence.before !== undefined && { before: sentence.before }),
            ...(opening !== undefined && { sectionOpening: opening }),
          });
        }
      }
      byTask.delete(task);
      if (entries.size > 0) {
        if (byTask.size >= MAX_TASKS) {
          const oldest = byTask.keys().next().value;
          if (oldest !== undefined) byTask.delete(oldest);
        }
        byTask.set(task, entries);
      }
    },
    forNumber(task: string, n: number): DeliveredContext | undefined {
      return byTask.get(task)?.get(n);
    },
    addChangedBefore(
      task: string,
      sentences: readonly Pick<SelectedSentence, "element" | "from" | "to">[],
      numbers: readonly number[],
      verification: Verification | null,
      changed: Set<number>,
    ): void {
      const entries = byTask.get(task);
      if (!entries) return;
      for (let i = 0; i < sentences.length; i++) {
        const n = numbers[i];
        const sentence = sentences[i];
        if (n === undefined || !sentence) continue;
        const delivered = entries.get(n);
        if (delivered?.before === undefined) continue;
        if ((previousSentenceOf(sentence, verification) ?? "") !== delivered.before) {
          changed.add(n);
        }
      }
    },
    buildForTask<
      S extends Pick<SelectedSentence, "element" | "from" | "to">,
      C extends SentenceContext & { sectionOpening?: SectionOpening },
    >(
      task: string,
      peek: boolean,
      blocks: Y.XmlFragment,
      verification: Verification | null,
      sentences: readonly S[],
      numbers: readonly number[],
      contexts: readonly C[],
      more: readonly S[],
      contextOf: ((sentence: S) => C) & {
        readonly hasOpening?: (element: Y.XmlElement) => boolean;
      },
      gate: OutsideWallGate | null,
    ) {
      const slides = slidesForTask(blocks, verification, contexts, gate);
      const built = buildTaskFrames(
        sentences,
        contexts,
        slides,
        verification,
        outsideWallOmit(blocks, gate),
        gate,
      );
      if (!peek) {
        this.record(task, numbers, built.frames, built.frameOfIndex, built.firstBefore);
      }
      return {
        ...built,
        slides,
        framed: hasTaskFrame(built.frames, contexts, more, contextOf),
        opening:
          built.frames.some((each) => each.opening !== undefined) ||
          (contextOf.hasOpening
            ? more.some((sentence) => contextOf.hasOpening?.(sentence.element) === true)
            : more.some((sentence) => contextOf(sentence).frame?.opening !== undefined)),
      };
    },
  };
}

/** Updates `units` (and slide `context`, already checked by `framedAsBefore`) on a re-read. */
export const carriedBesideNow = (
  recorded: JudgedWith | undefined,
  place: Pick<SelectedSentence, "element" | "from" | "to" | "text">,
  verification: Verification | null,
  tableCache: TableCache,
): JudgedWith => ({
  ...unitsNow(recorded, place, unitsCacheFor(tableCache)),
  ...(verification?.slides && contextNow(recorded, place, verification, "", tableCache)),
});
