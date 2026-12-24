/** A page of a Note's or a file's sentences for an agent to judge. */

import type { WorkbookSheetFraming } from "../../../shared/workbookTable";
import type { CitedQuote } from "../../api";
import type { SentenceFrame } from "./figureOccurrences";
import type { DrawnLinks, NamedLink } from "./linkedDocuments";
import type { OfferedEntry } from "./referenceEntries";
import type { BesideHolds } from "./sentenceFraming";
import type { SumGap } from "./tableTotals";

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
  /** Distinct structural frames referenced by `sentences[i].frame`, sent once per result (#3973). */
  frames?: CheckFrame[];
  sentences: {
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
    sums?: SumGap[];
    /** What stands in the text at each clause it names (#5090). */
    clauses?: string[];
    links?: NamedLink[];
    /** Read with `peek`: the id of the result the sentence holds now, which a later one replaces. */
    result?: string;
  }[];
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
  /** Drawn from a share: each sentence's Citations, in `sentences`' order, and the Documents its check searches. */
  drawn?: { cited: readonly CitedQuote[][]; documentIds: readonly string[] } & DrawnLinks;
}
