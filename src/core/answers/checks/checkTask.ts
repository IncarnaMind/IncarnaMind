/** A page of a Note's or a file's sentences for an agent to judge. */

import type * as Y from "yjs";
import type { WorkbookSheetFraming } from "../../../shared/workbookTable";
import type { ClaimCheckAttributes } from "../../api";
import { askedOf } from "./checkingMark";
import { SETTLED_NOT_CHECKED } from "./claimFailureTypes";
import type { SentenceFrame } from "./figureOccurrences";
import type { DrawnLinks, NamedLink } from "./linkedDocuments";
import type { OfferedEntry } from "./referenceEntries";
import type { SearchedBy } from "./rowNames";
import type { BesideHolds } from "./sentenceFraming";
import { markedSentences, type SelectedSentence } from "./sentences";
import type { GivenSums } from "./tableTotals";

type HeadingMark = { from: number; to: number; check: ClaimCheckAttributes };

const SETTLED: ReadonlySet<ClaimCheckAttributes["state"]> = new Set([
  "supported",
  "unsupported",
  "contradicted",
]);

export const isSettled = (check: Pick<ClaimCheckAttributes, "state" | "reason">): boolean =>
  SETTLED.has(check.state) ||
  (check.state === "not-checked" && check.reason !== null && SETTLED_NOT_CHECKED.has(check.reason));

export const headingMarkCounts = (): boolean => true;

const EMPTY_MARKS: readonly ReturnType<typeof markedSentences>[number][] = [];

/** The marks each line carries on its words as they are now, the Note read once. */
export function marksCarried(blocks: Y.XmlFragment) {
  const byElement = new Map<Y.XmlElement, ReturnType<typeof markedSentences>>();
  for (const mark of markedSentences(blocks)) {
    const list = byElement.get(mark.element);
    if (list) list.push(mark);
    else byElement.set(mark.element, [mark]);
  }
  return (line: Pick<SelectedSentence, "element" | "from" | "to" | "text" | "projection">) => {
    const list = byElement.get(line.element);
    if (!list) return EMPTY_MARKS;
    if (list.length === 1) {
      const only = list[0];
      return only && only.from < line.to && only.to > line.from && askedOf(only.check, line)
        ? list
        : EMPTY_MARKS;
    }
    return list.filter(
      ({ from, to, check }) => from < line.to && to > line.from && askedOf(check, line),
    );
  };
}

export function countsNoteLine(
  line: Pick<SelectedSentence, "element" | "from" | "to">,
  marks: readonly HeadingMark[],
  settled: (check: ClaimCheckAttributes) => boolean = headingMarkCounts,
): boolean {
  return (
    line.element.nodeName !== "heading" ||
    marks.some((mark) => mark.from < line.to && mark.to > line.from && settled(mark.check))
  );
}

export function uncountedNoteHeadings<T extends SelectedSentence>(
  lines: readonly T[],
  marks: readonly (HeadingMark & { element: SelectedSentence["element"] })[],
  settled: (check: ClaimCheckAttributes) => boolean = headingMarkCounts,
): T[] {
  const byElement = new Map<SelectedSentence["element"], HeadingMark[]>();
  for (const mark of marks) {
    const list = byElement.get(mark.element) ?? [];
    list.push(mark);
    byElement.set(mark.element, list);
  }
  return lines.filter((line) => !countsNoteLine(line, byElement.get(line.element) ?? [], settled));
}

/** Deduplicated structural frame shared by one or more sentences in a check task (#3973). */
export interface CheckFrame extends SentenceFrame {
  id: number;
}

export interface CheckTask extends BesideHolds {
  /**
   * Names the Note's sentences as numbered here, for every report on them: results after any of
   * their words changed are refused. Empty when read with `peek` and no draw, which gives each
   * sentence's id, text and result only.
   */
  task: string;
  /** Unmarked Note headings in this task, which are read but not counted as unchecked. */
  uncountedHeadings?: number;
  /** Read with peek: Note headings with no result, by line id. */
  uncountedHeadingIds?: string[];
  /** Distinct structural frames referenced by `sentences[i].frame`, sent once per result (#3973). */
  frames?: CheckFrame[];
  sentences: (GivenSums & {
    n: number;
    text: string;
    grouped?: string;
    /** The only values its cell can be given, where it has a list (#5137). */
    takesOnly?: readonly string[];
    id?: string;
    frame?: number;
    cell?: string;
    row?: string;
    column?: string;
    rowText?: string;
    /** What stands in the text at each clause it names (#5090). */
    clauses?: string[];
    links?: NamedLink[];
    /** Read with `peek`: the id of the result the sentence holds now, which a later one replaces. */
    result?: string;
  })[];
  /** Read with `peek`: the Note's sentences no check judges, such as one found nothing to check, by id. */
  skippedIds?: string[];
  /** True when any open sentence carries structural framing in `frames` (#3973). */
  framed?: boolean;
  /** True when that framing holds a Note's opening lines (#4873). */
  opening?: boolean;
  /** The entries of a file's reference list a page of these sentences may ask about (#4244). */
  referenceOffer?: OfferedEntry[];
  /** For a workbook, each sheet's text (titles, units, notes and headings) as context (#3506). */
  sheets?: string[];
  /** Framing-row-only sheet text from the same resolved rows, used when full previews pass the Tool result bound (#3974). */
  framingSheets?: string[];
  /** Two-class framing inputs (Class 1 units/headers/preamble, Class 2 commentary) per sheet (#3974). */
  sheetFraming?: WorkbookSheetFraming[];
  /** Drawn from a share: what its sentences are searched by. */
  drawn?: SearchedBy & DrawnLinks;
}

export const uncheckedCount = (task: CheckTask): number =>
  task.sentences.length - (task.uncountedHeadings ?? 0);
