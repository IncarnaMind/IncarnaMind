/** The sentences a check's Passages are read by, split once for all its cells (#4232). */
import { sentenceSpans } from "../../shared/sentences";
import { keywordText } from "../documents/keywords";
import type { WorkbookPassageCandidate } from "./workbookRowPassages";

/** A sentence of a Passage, or a line of its where nothing ends one, as in a table. */
export interface Statement {
  readonly start: number;
  readonly text: string;
  readonly words: string;
  /** Whether it only names what the statement after it is about. */
  readonly isHeading: boolean;
}

export const FIGURE = /\d(?:[\d,]*\d)?(?:\.\d+)?/g;
export const YEAR = /^(?:19|20)\d{2}$/;

export const holds = (words: string, terms: readonly string[]): boolean =>
  terms.every((term) => words.includes(` ${term} `));

const MAX_HEADING_CHARS = 80;
const MAX_SENTENCE_CHARS = 400;
const MAX_SENTENCE_LINES = 4;
const SENTENCE_END = /[.。!！?？;；]\s*$/;
/** A line's end inside a Chinese word, where a PDF's line wrapped. */
const WRAPPED_HAN = /(?<=\p{Script=Han})\s*\n\s*(?=\p{Script=Han})/gu;

/** Whether a line holds a figure other than a year, as a table's row does. */
const hasAmount = (text: string): boolean =>
  (text.match(FIGURE) ?? []).some((figure) => !YEAR.test(figure));

function statementsOf(passage: string): Statement[] {
  const found: Statement[] = [];
  const add = (start: number, text: string) => {
    if (text.trim() === "") return;
    const words = ` ${keywordText(text.replace(WRAPPED_HAN, ""))} `;
    const isHeading = text.length <= MAX_HEADING_CHARS && !SENTENCE_END.test(text);
    found.push({ start, text, words, isHeading });
  };
  for (const { 0: block, index } of passage.matchAll(/(?:.+(?:\r?\n|$))+/g)) {
    // A PDF's text breaks where its lines wrap, and the splitter ends a sentence at each break.
    for (const { from, to } of sentenceSpans(block.replace(/[\r\n]/g, " "))) {
      const text = block.slice(from, to);
      const lines = [...text.matchAll(/[^\r\n]+/g)];
      const isRows = !SENTENCE_END.test(text) && lines.every(([line]) => hasAmount(line));
      if (!isRows && text.length <= MAX_SENTENCE_CHARS && lines.length <= MAX_SENTENCE_LINES)
        add(index + from, text);
      else for (const line of lines) add(index + from + line.index, line[0]);
    }
  }
  return found;
}

const MAX_KEPT_CHARS = 4_000_000;
const MAX_PASSAGES_TO_HEADING = 10;

export const titleOf = ({ text }: Statement): string =>
  text
    .replace(/^[#\s]+/, "")
    .replace(/\s+/g, " ")
    .trim();

/**
 * The statements of the Passages a check reads, split once however many cells ask, and by row
 * label the Passages of a Document that name it.
 */
export class PassageStatements<P extends WorkbookPassageCandidate> {
  readonly #of = new Map<string, { text: string; statements: readonly Statement[] }>();
  readonly #documents = new Map<string, { passages: readonly P[]; naming: Map<string, P[]> }>();
  #chars = 0;

  of(passage: P): readonly Statement[] {
    const text = passage.text ?? "";
    const kept = this.#of.get(passage.passageId);
    if (kept?.text === text) return kept.statements;
    const statements = statementsOf(text);
    this.#of.set(passage.passageId, { text, statements });
    this.#chars += text.length;
    return statements;
  }

  /** Forgets what it has read once that is a lot. */
  trim(): void {
    if (this.#chars < MAX_KEPT_CHARS) return;
    this.#of.clear();
    this.#documents.clear();
    this.#chars = 0;
  }

  /** The Passages that name `row` in the version of the Document `found` is from, in reading order. */
  async naming(
    row: readonly string[],
    found: P,
    passagesOf: (documentId: string) => readonly P[],
    pace: () => Promise<void>,
  ): Promise<readonly P[]> {
    const document = this.#documentOf(found, passagesOf);
    const key = row.join(" ");
    const kept = document.naming.get(key);
    if (kept) return kept;
    const naming: P[] = [];
    for (const passage of document.passages) {
      await pace();
      if (this.of(passage).some(({ words }) => holds(words, row))) naming.push(passage);
    }
    document.naming.set(key, naming);
    return naming;
  }

  /**
   * The heading above `start`, also one in an earlier Passage: a heading may end the Passage
   * before the text it is over. Undefined where the part from `start` on shows it itself.
   */
  headingOver(
    found: P,
    start: number,
    passagesOf: (documentId: string) => readonly P[],
  ): string | undefined {
    const inside = headingAbove(this.of(found), start);
    if (inside) return inside.start === start ? undefined : titleOf(inside);
    const { passages } = this.#documentOf(found, passagesOf);
    const at = passages.findIndex(({ passageId }) => passageId === found.passageId);
    for (let before = at - 1; before >= Math.max(0, at - MAX_PASSAGES_TO_HEADING); before--) {
      const passage = passages[before];
      const heading = passage && headingAbove(this.of(passage), Number.POSITIVE_INFINITY);
      if (heading) return titleOf(heading);
    }
    return undefined;
  }

  #documentOf(found: P, passagesOf: (documentId: string) => readonly P[]) {
    const version = `${found.documentId}:${found.contentHash ?? ""}`;
    const kept = this.#documents.get(version);
    if (kept) return kept;
    const document = { passages: passagesOf(found.documentId), naming: new Map<string, P[]>() };
    this.#documents.set(version, document);
    return document;
  }
}

const MAX_CHARS_TO_HEADING = 800;

export const headingAbove = (statements: readonly Statement[], at: number): Statement | undefined =>
  statements.findLast((each) => each.start <= at && each.isHeading && !hasAmount(each.text));

/**
 * `start`, or the start of the heading above it: the year or place a part of a Passage is about may
 * stand only there, and a window widened over two places is labelled by where its Passage starts.
 */
export function fromHeading(statements: readonly Statement[], start: number): number {
  const heading = headingAbove(statements, start);
  return heading && start - heading.start <= MAX_CHARS_TO_HEADING ? heading.start : start;
}
