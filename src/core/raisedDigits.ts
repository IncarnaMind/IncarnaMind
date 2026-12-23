import { SUBSCRIPT_MARK, SUPERSCRIPT_MARK } from "./api";
import { shiftedDigits } from "./documents/tableCells";

type Vertical = "superscript" | "subscript";

const RUN = /([\u2070\u00b9\u00b2\u00b3\u2074-\u2079]+|[\u2080-\u2089]+)/u;

/** A stretch of text as it reads: a raised 2 after 10 is "²", or 10² would read 102 (#5040). */
export const readRaised = (text: string, vertical?: Vertical): string =>
  vertical ? shiftedDigits(text, vertical === "superscript") : text;

export const verticalIn = (marks: object = {}): Vertical | undefined =>
  SUPERSCRIPT_MARK in marks ? "superscript" : SUBSCRIPT_MARK in marks ? "subscript" : undefined;

/** A text cut where raised or lowered digits start and end: a Note may hold them as a run of their own. */
export const cutAtRaised = (text: string): string[] =>
  text.split(RUN).filter((part) => part !== "");

export const isRaised = (word = ""): boolean => word.replace(RUN, "") === "" && word !== "";

/** For comparing words: a quote may write 10² either way. */
export const plainDigits = (text: string): string =>
  text.replace(new RegExp(RUN, "gu"), (digits) => digits.normalize("NFKC"));
