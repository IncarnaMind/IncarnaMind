/**
 * What the numbers a sentence cites its sources by stand for (#5143): the entries of the reference
 * list of the text being checked. "[14]" alone says nothing of whose finding the sentence gives.
 */
import * as Y from "yjs";
import { type NumberedEntry, numberedEntries, numbersCited } from "../../../shared/citedNumbers";
import { withoutInertBrackets } from "../../../shared/inertBrackets";
import { perNote } from "../../../shared/memo";
import { askedWords } from "../../../shared/raisedWords";
import { parsedReferences } from "../../../shared/referenceList";
import {
  BLOCK_ID_ATTRIBUTE,
  type ClaimCheckAttributes,
  type JudgedWith,
  NOTE_TAB_NODE,
} from "../../api";
import { leftOutIds } from "../../leftOut";
import { listBlocksOf } from "../../referenceChecks/list";
import { checkedWords } from "./checkedWords";
import { drawnNumbers } from "./namedClauses";
import { wordsOf } from "./sentences";
import { fingerprintOf } from "./standingDigest";

export interface CitedNumber {
  number: number;
  entry: string;
}

/** What a list of web pages is headed; the reference check looks up none of these (#5152). */
const SOURCES_HEADING =
  /^(?:[\dIVX]+\.?\s*)?(?:(?:list of |web )?sources|links|资料来源|信息来源|来源|参考链接|参考网页)\s*[:：]?$/i;

const NONE: ReadonlyMap<number, NumberedEntry> = new Map();

/** None for a workbook, nor for a Note of several tabs, each a text of its own. */
const entriesIn = perNote((blocks: Y.XmlFragment): ReadonlyMap<number, NumberedEntry> => {
  const isTab = (block: unknown) =>
    block instanceof Y.XmlElement && block.nodeName === NOTE_TAB_NODE;
  if (!checkedWords(blocks) || blocks.toArray().filter(isTab).length > 1) return NONE;
  const leftOut = leftOutIds(blocks);
  const blocksRead = listBlocksOf(blocks);
  const hasSources = blocksRead.some(({ text }) => SOURCES_HEADING.test(text.trim()));
  const drawn = new Map(
    blocks
      .toArray()
      .flatMap((each) => (each instanceof Y.XmlElement ? drawnNumbers(each) : []))
      .map(([block, marker]) => [block.getAttribute(BLOCK_ID_ATTRIBUTE), marker]),
  );
  // A web page's title alone isn't an entry by its shape, so its list's own number says it is one.
  const listed = !hasSources
    ? blocksRead
    : blocksRead.map((block) => {
        if (SOURCES_HEADING.test(block.text.trim())) return { ...block, text: "References" };
        const own = /^\s*\[\d/.test(block.text);
        const number = block.numbered && !own && /\d{1,3}/.exec(drawn.get(block.id) ?? "")?.[0];
        return number ? { ...block, text: `[${number}] ${block.text}` } : block;
      });
  const entries = parsedReferences(listed).entries.filter(
    ({ blockIds }) => !blockIds.some((id) => leftOut.has(id)),
  );
  if (entries.length === 0) return NONE;
  return numberedEntries(entries, (id) => drawn.get(id));
});

/** Those `texts` cite, each once; a line of the list isn't one that cites its own entry. */
export const citedNumbers = (blocks: Y.XmlFragment, texts: readonly string[]): CitedNumber[] =>
  publishedCited(blocks, texts).map(({ number, entry }) => ({ number, entry }));

const publishedCited = (blocks: Y.XmlFragment, texts: readonly string[]) =>
  entriesCited(blocks, texts).filter(({ published }) => published);

/** With those that say nothing of when or where they were published: one may only be a link. */
export function entriesCited(blocks: Y.XmlFragment, texts: readonly string[]): NumberedEntry[] {
  const cited = texts.map((text) => ({ text, numbers: numbersCited(text) }));
  const entries = cited.some(({ numbers }) => numbers.length > 0) ? entriesIn(blocks) : NONE;
  if (entries.size === 0) return [];
  const found = new Map<number, NumberedEntry>();
  for (const { text, numbers } of cited) {
    const words = withoutInertBrackets(text).replace(/\s+/gu, " ").trim();
    for (const each of numbers) {
      const known = entries.get(each);
      if (!known || `[${each}] ${known.text}`.includes(words)) continue;
      found.set(each, known);
    }
  }
  return [...found.values()].sort((a, b) => a.number - b.number);
}

/** Those a Block cites in any of its sentences, or in the row it stands for. */
export function numbersOfBlock(
  element: Y.XmlElement,
  row: string | null = null,
): { numbers?: string[] } {
  let at: unknown = element.parent;
  while (at instanceof Y.XmlElement) at = at.parent;
  if (!(at instanceof Y.XmlFragment) || entriesIn(at).size === 0) return {};
  const cited = publishedCited(at, [row ?? wordsOf(element)]);
  return cited.length > 0 ? { numbers: cited.map(told) } : {};
}

const told = ({ number, text }: NumberedEntry) => `[${number}] ${text}`;

const digest = (blocks: Y.XmlFragment, sentence: string): string | null => {
  const cited = publishedCited(blocks, [sentence]);
  return cited.length > 0
    ? fingerprintOf({ claim: "numbers:v1", context: cited.map(told).join("\n").normalize("NFC") })
    : null;
};

/** `check` with what the numbers `said`, what was judged, cites stood for: another entry there asks for a new check. */
export function withNumbersRead(
  check: ClaimCheckAttributes,
  blocks: Y.XmlFragment,
  said: string,
): ClaimCheckAttributes {
  const numbers = digest(blocks, said === check.text ? askedWords(check) : said);
  return numbers === null ? check : { ...check, judgedWith: { ...check.judgedWith, numbers } };
}

/** `row`: the whole row, for a sentence that may have been judged as one. */
export function numbersNow(
  check: ClaimCheckAttributes,
  blocks: Y.XmlFragment,
  row: () => string | null,
): JudgedWith {
  const recorded = check.judgedWith?.numbers;
  if (recorded === undefined) return {};
  const own = digest(blocks, askedWords(check));
  if (own === recorded) return { numbers: own };
  const whole = row();
  return { numbers: (whole === null ? own : digest(blocks, whole)) ?? "none" };
}
