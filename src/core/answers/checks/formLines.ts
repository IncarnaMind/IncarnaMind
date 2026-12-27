/** A form's answers as a check reads them, each with its question (../../../shared/formAnswers). */
import * as Y from "yjs";
import {
  answerKey,
  askedBefore,
  asks,
  boxesIn,
  type FormLine,
  hasBox,
  isShortAnswer,
  LONGEST_LINE,
  plain,
  withoutBoxes,
} from "../../../shared/formAnswers";
import { SAYS } from "../../../shared/inlineText";
import { perElement, perNote } from "../../../shared/memo";
import { blockLineKey } from "../../../shared/mindCheck";
import { INLINE_NODE } from "../../../shared/sentences";
import { wordBoxSign } from "../../../shared/wordFiles";
import { BLOCK_ID_ATTRIBUTE, type JudgedWith, WORD_ATOM_NODE } from "../../api";
import { isLeftOut } from "../../leftOut";
import { layout, textBlocks, textBlocksOf } from "../../proposals/write";
import { textOf } from "./readText";
import type { SelectedSentence } from "./sentences";
import { fingerprintOf } from "./standingDigest";
import { inTextBox } from "./textBox";
import { cellAround } from "./workbookCellTree";

/** Whether a Block opens an item of a numbered list. */
export const opensNumbered = (element: Y.XmlElement): boolean => {
  const item = element.parent;
  if (!(item instanceof Y.XmlElement) || item.nodeName !== "listItem") return false;
  const list = item.parent;
  return list instanceof Y.XmlElement && list.nodeName === "orderedList" && item.get(0) === element;
};

/** A Block's text, of the same length as `textOf`, with each box to tick as the sign it shows. */
const lineOf = perElement((element): string => {
  let text = textOf(element);
  for (const { node, start } of layout(element)) {
    if (!(node instanceof Y.XmlElement) || node.nodeName !== WORD_ATOM_NODE) continue;
    const sign = wordBoxSign(node.getAttributes());
    if (sign) text = text.slice(0, start) + sign + text.slice(start + 1);
  }
  return text;
});

const linesIn = perNote((blocks) => {
  const lines: FormLine[] = [];
  /** `lines` as a model may read them: a question the User left out stands before no answer. */
  const given: FormLine[] = [];
  const elements: Y.XmlElement[] = [];
  const places = new Map<Y.XmlElement, number>();
  for (const { element } of textBlocks(blocks)) {
    places.set(element, lines.length);
    elements.push(element);
    const line = {
      id: String(element.getAttribute(BLOCK_ID_ATTRIBUTE) ?? ""),
      text: lineOf(element),
      apart:
        element.nodeName === "heading" || (cellAround(element) !== null && !inTextBox(element)),
      numbered: opensNumbered(element),
    };
    lines.push(line);
    given.push(isLeftOut(element) ? { ...line, apart: true } : line);
  }
  return { lines, given, elements, places };
});

export const formLinesOf = (blocks: Y.XmlFragment): readonly FormLine[] => linesIn(blocks).lines;

function placeOf(element: Y.XmlElement): {
  lines: readonly FormLine[];
  given: readonly FormLine[];
  elements: readonly Y.XmlElement[];
  at: number;
} | null {
  let root: unknown = element.parent;
  while (root instanceof Y.XmlElement) root = root.parent;
  if (!(root instanceof Y.XmlFragment)) return null;
  const { lines, given, elements, places } = linesIn(root);
  const at = places.get(element);
  return at === undefined ? null : { lines, given, elements, at };
}

type Answer = Pick<SelectedSentence, "element" | "from" | "text">;

/** The question a short answer stands under or after in its own Block; "" for any other sentence. */
function askedOf(
  { element, from, text }: Answer,
  omit?: ReadonlySet<Y.XmlElement>,
  isGiven = false,
): string {
  if (!isShortAnswer(text)) return "";
  const place = placeOf(element);
  const line = place?.lines[place.at];
  if (!place || !line || line.apart || line.text.length > LONGEST_LINE) return "";
  const before = line.text.slice(0, from);
  if (SAYS.test(before))
    return (isGiven && isLeftOut(element)) || omit?.has(element)
      ? ""
      : asks(before)
        ? plain(before)
        : "";
  const base =
    omit && omit.size > 0
      ? place.given.map((each, idx) => {
          const el = place.elements[idx];
          return el && omit.has(el) ? { ...each, apart: true } : each;
        })
      : place.given;
  const given = isLeftOut(element) ? base.with(place.at, line) : base;
  return askedBefore(given, place.at).slice(-LONGEST_LINE);
}

/** The lines of a sentence's Block, or of its table row's cells, each with its boxes to tick. */
function linesAround(
  element: Y.XmlElement,
  omit?: ReadonlySet<Y.XmlElement>,
): { inRow: boolean; lines: [Y.XmlElement, string][] } {
  const row = inTextBox(element) ? null : cellAround(element)?.parent;
  const inRow = row instanceof Y.XmlElement;
  const read = inRow
    ? textBlocksOf(row)
        .map((each) => each.element)
        .filter((each) => each === element || (!isLeftOut(each) && !omit?.has(each)))
    : [element];
  return { inRow, lines: read.map((each) => [each, lineOf(each)]) };
}

/**
 * The line a sentence is in, or its table row's cells, where a box to tick is in them: Word's own is
 * no character of the text, and one before a sentence is no part of it.
 */
function boxesOf(element: Y.XmlElement, omit?: ReadonlySet<Y.XmlElement>): string[] {
  const { inRow, lines } = linesAround(element, omit);
  return lines
    .filter(([each, line]) => line !== textOf(each) || (!inRow && hasBox(line)))
    .map(([, line]) => plain(line).slice(0, LONGEST_LINE));
}

/** `words`, those of a sentence or of its table row, with each of Word's own boxes as the sign it shows. */
export function withSigns(element: Y.XmlElement, words: string): string {
  if (!words.includes(INLINE_NODE)) return words;
  let given = words;
  let from = 0;
  for (const [each, line] of linesAround(element).lines) {
    const raw = textOf(each);
    const own = raw.trim();
    const at = own === "" ? -1 : given.indexOf(own, from);
    if (at >= 0) {
      given = given.slice(0, at) + line.trim() + given.slice(at + own.length);
      from = at + own.length;
    } else if (raw !== line && raw.indexOf(words) === raw.lastIndexOf(words)) {
      const at = raw.indexOf(words);
      if (at < 0) continue;
      // A sentence starts at its first word, and the box of its first choice stands before that.
      const [first = ""] = boxesIn(line) > 1 ? (/[☐☑☒□]\s*$/u.exec(line.slice(0, at)) ?? []) : [];
      return line.slice(at - first.length, at + words.length);
    }
  }
  return given;
}

/** Whether a sentence's words, or a cell's, are choices with a box each: "☒ Yes ☐ No". */
export const isChoice = (element: Y.XmlElement, words: string): boolean =>
  linesAround(element).lines.some(
    ([, line]) => boxesIn(line) > 1 && withoutBoxes(line).includes(withoutBoxes(words)),
  );

/** What a sentence is given of the form it is in: its question, and its line with its boxes. */
export const questionOf = (answer: Answer): string =>
  [askedOf(answer), ...boxesOf(answer.element)].filter(Boolean).join("\n");

/** `questionOf` without the boxes the AI is given in the answer's own words, a file's row being given whole. */
export function questionBeside(
  answer: Answer,
  wholeRow: boolean,
  omit?: ReadonlySet<Y.XmlElement>,
): string {
  const given = withSigns(answer.element, answer.text);
  const boxes = wholeRow
    ? []
    : boxesOf(answer.element, omit).filter(
        (line) =>
          !given.includes(line) &&
          (!isLeftOut(answer.element) || withoutBoxes(line) === withoutBoxes(given)),
      );
  return [askedOf(answer, omit, true), ...boxes].filter(Boolean).join("\n");
}

const digestOf = (question: string) =>
  fingerprintOf({ claim: "question:v1", context: question.normalize("NFC") });

/** The question a result was given with its answer, which it stands on; nothing for any other. */
export function questionGiven(answer: Answer): JudgedWith {
  const question = questionOf(answer);
  return question === "" ? {} : { question: digestOf(question) };
}

/** `questionGiven` as it is now, for a result that recorded one. */
export const questionNow = (recorded: JudgedWith | undefined, answer: Answer): JudgedWith =>
  recorded?.question === undefined ? {} : { question: questionGiven(answer).question ?? "none" };

/** What leaves an answer out for its question alone; null for a sentence known by its words. */
export function answerKeys(answer: Answer & { blockId: string; key: string }) {
  const place = questionOf(answer) === "" ? null : placeOf(answer.element);
  const line = place?.lines[place.at];
  if (!place || !line || line.apart) return null;
  const { blockId, key } = answer;
  return [
    answerKey(blockId, askedBefore(place.lines, place.at), line.text),
    blockLineKey(blockId, key),
  ];
}
