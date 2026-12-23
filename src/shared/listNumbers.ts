/**
 * The number Word draws before a paragraph ("5.2", "第五条", "(a)"), in the text a Document is read
 * as (#5023). The file has none of its characters: the reader works it out and writes it before the
 * paragraph's own words, with `LIST_NUMBER_END` between them. So a quote may give it or leave it
 * out, and it is never a figure.
 */

/** The space between the parts of a formula, about the gap Word leaves: read as a space, and one that no text sets after a number. */
export const LIST_NUMBER_END = "\u205f";

const LONGEST = 30;
const WRITTEN = `[^\\n\\r\\t…,%$€£¥${LIST_NUMBER_END}]{1,${LONGEST}}`;
const NUMBER = new RegExp(`^${WRITTEN}$`, "u");
/** At a line's start, or where a quote goes on after what it leaves out. */
const AT_START = new RegExp(`(?<=^|[\\n\\r]|… )${WRITTEN}${LIST_NUMBER_END}`, "gu");

/** A paragraph as it is read with its number; the paragraph alone when the number isn't one to be told again. */
export const withListNumber = (number: string, paragraph: string): string =>
  NUMBER.test(number) ? `${number}${LIST_NUMBER_END}${paragraph}` : paragraph;

/** Where `text` holds a paragraph's number, with the space after it. */
export const listNumberSpans = (text: string): { start: number; end: number }[] =>
  text.includes(LIST_NUMBER_END)
    ? [...text.matchAll(AT_START)].map(({ index, 0: number }) => ({
        start: index,
        end: index + number.length,
      }))
    : [];

export const holdsListNumber = (text: string): boolean => listNumberSpans(text).length > 0;

export const withoutListNumbers = (text: string): string =>
  text.includes(LIST_NUMBER_END) ? text.replace(AT_START, "") : text;
