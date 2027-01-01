/**
 * What stands in the text being checked at each clause a sentence names (#5090): in a contract's
 * second version "Clauses 4 and 5" may be other clauses than they were in its first.
 */
import * as Y from "yjs";
import {
  clausesNamedIn,
  type LineNumber,
  lineNumberOf,
  linesAt,
  MOST,
} from "../../../shared/clauseNumbers";
import { LIST_NUMBER_END } from "../../../shared/listNumbers";
import { perElement, perNote } from "../../../shared/memo";
import { nextNumbers } from "../../../shared/numbering";
import { verificationOf } from "../../../shared/verification";
import { wordFileOf } from "../../../shared/wordFiles";
import {
  BLOCK_ID_ATTRIBUTE,
  type ClaimCheckResult,
  type JudgedWith,
  NOTE_TAB_NODE,
} from "../../api";
import type { MindContent } from "../../mindContent";
import { numberingOf, type OuterList, orderedListMarker } from "../../mindListNumbering";
import { textBlocksOf } from "../../proposals/write";
import { checkedWords, firstOf } from "./checkedWords";
import type { ClaimCheckRequest } from "./claimCheck";
import { textOf } from "./readText";
import { fingerprintOf } from "./standingDigest";
import { cellAround } from "./workbookCellTree";

const LONGEST = 150;

const isHeading = (each: unknown) => each instanceof Y.XmlElement && each.nodeName === "heading";

interface TextLine {
  text: string;
  drawn?: string;
  inCell: boolean;
}

interface NumberedLine extends TextLine {
  at: LineNumber;
  next: string;
}

/** The number a Note's list draws before each item, by the item's first Block of text. */
export function drawnNumbers(node: Y.XmlElement, outer?: OuterList): [Y.XmlElement, string][] {
  const items = node.toArray().filter((each) => each instanceof Y.XmlElement);
  if (node.nodeName !== "orderedList") return items.flatMap((each) => drawnNumbers(each));
  const numbering = numberingOf(node, outer);
  let { numbers } = numbering;
  return items.flatMap((item) => {
    numbers = nextNumbers(numbers, numbering.level);
    const inner = {
      scheme: numbering.scheme,
      level: numbering.level + 1,
      numbers,
      ...(numbering.custom && { custom: numbering.custom }),
    };
    const first = textBlocksOf(item)[0]?.element;
    return [
      ...(first ? [[first, orderedListMarker(numbering, numbers)] as [Y.XmlElement, string]] : []),
      ...item
        .toArray()
        .flatMap((each) => (each instanceof Y.XmlElement ? drawnNumbers(each, inner) : [])),
    ];
  });
}

/**
 * The numbers Word draws before a file's headings. Null where they were lost, in a Note made from a
 * Word file or a check made before they were kept: "clause 5" may then be a heading's number, so an
 * item's 5 in some list isn't told to be it.
 */
function headingNumbersOf(blocks: Y.XmlFragment): Readonly<Record<string, string>> | null {
  const { doc } = blocks;
  const kept = doc && verificationOf(doc)?.headingNumbers;
  if (kept) return kept;
  const hasHeading = () => blocks.createTreeWalker(isHeading).next().done === false;
  return doc && wordFileOf(doc) && hasHeading() ? null : {};
}

/** The lines of each tab, each a text of its own; one for a Note without tabs and for a file. */
const textsIn = perNote(
  (blocks: Y.XmlFragment): { lines: TextLine[]; numbered: NumberedLine[] }[] => {
    const read = checkedWords(blocks);
    if (!read) return [];
    const headingNumbers = headingNumbersOf(blocks);
    const drawn = new Map(
      headingNumbers
        ? blocks
            .toArray()
            .flatMap((each) => (each instanceof Y.XmlElement ? drawnNumbers(each) : []))
        : [],
    );
    const texts: TextLine[][] = [[]];
    for (const child of blocks.toArray()) {
      if (child instanceof Y.XmlElement && child.nodeName === NOTE_TAB_NODE) texts.push([]);
      for (const block of textBlocksOf(child)) {
        const id = block.element.getAttribute(BLOCK_ID_ATTRIBUTE);
        const marker = drawn.get(block.element) ?? headingNumbers?.[String(id)];
        const inCell = cellAround(block.element) !== null;
        for (const [index, text] of read(block).split("\n").entries())
          if (text.trim() !== "")
            texts.at(-1)?.push({
              text,
              inCell,
              ...(index === 0 && marker !== undefined && { drawn: marker }),
            });
      }
    }
    return texts.map((lines) => ({
      lines,
      numbered: lines.flatMap((line, index) => {
        const at = lineNumberOf(line.text, line.drawn);
        // A table's cell with a number alone is a figure or a row's number.
        if (!at || (line.inCell && at.word === null)) return [];
        return [{ ...line, at, next: lines[index + 1]?.text ?? "" }];
      }),
    }));
  },
);

const squashed = (text: string) => text.replace(/\s+/gu, " ").trim();
const ownWords = ({ text, at }: NumberedLine) => squashed(text.slice(at.end));
const PAGE = /[\s.…·]*\d{1,4}$/u;

/** Without the lines of a contents list, whose words are those a later clause starts with. */
const withoutContents = (lines: readonly NumberedLine[]) =>
  lines.filter((line, index) => {
    const words = ownWords(line);
    const heading = words.replace(PAGE, "");
    return !lines.slice(index + 1).some((later) => {
      const theirs = ownWords(later);
      return heading !== "" && theirs !== words && theirs.startsWith(heading);
    });
  });

function told({ text, drawn, at, next }: NumberedLine, whole: (text: string) => boolean): string {
  const words = squashed([drawn, text.replace(LIST_NUMBER_END, " ")].filter(Boolean).join(" "));
  const said =
    ownWords({ text, at } as NumberedLine).replace(/^[\s.:、-]+/u, "") === "" && !whole(next)
      ? squashed(`${words} ${next}`)
      : words;
  return said.length > LONGEST ? firstOf(said, LONGEST) : said;
}

/** Nothing for a clause the text doesn't number, or numbers twice, nor for the sentence's own. */
export function clausesNamed(
  blocks: Y.XmlFragment,
  sentence: string,
  most = MOST,
  named = clausesNamedIn(sentence),
): string[] {
  if (named.length === 0) return [];
  const texts = textsIn(blocks);
  const claim = squashed(sentence);
  const holds = (text: string) => squashed(text).includes(claim);
  const own =
    texts.length > 1 ? texts.filter(({ lines }) => lines.some((l) => holds(l.text))) : texts;
  const [text] = own;
  if (!text || own.length > 1) return [];
  const found = named.flatMap((each) => {
    const [line, second] = withoutContents(linesAt(each, text.numbered));
    return line && !second && !holds(line.text) ? [told(line, holds)] : [];
  });
  return [...new Set(found)].slice(0, most);
}

/** As a request or a page of a check holds them: no field for a sentence that names none. */
export function clausesOf(blocks: Y.XmlFragment, sentence: string): { clauses?: string[] } {
  const clauses = clausesNamed(blocks, sentence);
  return clauses.length > 0 ? { clauses } : {};
}

const namedInBlock = perElement((element) => clausesNamedIn(textOf(element)));

/** Those a Block names in any of its sentences, or in the row it stands for, however many: each sentence is given its own five. */
export function clausesOfBlock(
  element: Y.XmlElement,
  row: string | null = null,
): { clauses?: string[] } {
  let at: unknown = element.parent;
  while (at instanceof Y.XmlElement) at = at.parent;
  if (!(at instanceof Y.XmlFragment)) return {};
  const clauses =
    row === null
      ? clausesNamed(at, textOf(element), Number.POSITIVE_INFINITY, namedInBlock(element))
      : clausesNamed(at, row, Number.POSITIVE_INFINITY);
  return clauses.length > 0 ? { clauses } : {};
}

const digestOf = (clauses: readonly string[]): string | null =>
  clauses.length > 0
    ? fingerprintOf({ claim: "clauses:v1", context: clauses.join("\n").normalize("NFC") })
    : null;
const clausesDigest = (blocks: Y.XmlFragment, sentence: string): string | null =>
  digestOf(clausesNamed(blocks, sentence));

/** By result, what stood at the clauses its request was given: the Note may be edited before it lands. */
const givenWith = new WeakMap<ClaimCheckResult, string | null>();

/** `check` with what stood at the clauses `said`, what was judged, names: another clause there asks for a new check. */
export function withClausesRead<Check extends { judgedWith?: JudgedWith }>(
  check: Check,
  result: ClaimCheckResult,
  blocks: Y.XmlFragment,
  said: string,
): Check {
  if (clausesNamedIn(said).length === 0) return check;
  const given = givenWith.get(result);
  const clauses = (given === undefined ? clausesDigest(blocks, said) : given) ?? "none";
  return { ...check, judgedWith: { ...check.judgedWith, clauses } };
}

/** `row`: the whole row, for a sentence that may have been judged as one. */
export function clausesNow(
  recorded: JudgedWith | undefined,
  blocks: Y.XmlFragment | null | undefined,
  sentence: string,
  row: () => string | null,
): JudgedWith {
  if (recorded?.clauses === undefined || !blocks) return {};
  const own = clausesDigest(blocks, sentence);
  if (own !== null && own === recorded.clauses) return { clauses: own };
  const whole = row();
  return { clauses: (whole === null ? own : clausesDigest(blocks, whole)) ?? "none" };
}

type Check = (request: ClaimCheckRequest) => Promise<ClaimCheckResult>;

export function createNamedClauses(content: Pick<MindContent, "read">) {
  const of = ({ mindId, claim }: ClaimCheckRequest): { clauses?: string[] } =>
    mindId === undefined ? {} : content.read(mindId, (blocks) => clausesOf(blocks, claim));
  return {
    given:
      (check: Check): Check =>
      async (request) => {
        const given = of(request);
        const result = await check({ ...request, ...given });
        givenWith.set(result, digestOf(given.clauses ?? []));
        return result;
      },
    /** A decision model isn't told what stands there, so it reads no sentence that names a clause. */
    unlessNamed:
      <Rest extends unknown[], Reading>(
        read: (request: ClaimCheckRequest, ...rest: Rest) => Promise<Reading | null>,
      ) =>
      (request: ClaimCheckRequest, ...rest: Rest): Promise<Reading | null> =>
        of(request).clauses ? Promise.resolve(null) : read(request, ...rest),
  };
}
