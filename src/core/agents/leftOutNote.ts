/** What an AI is told of the paragraphs the User left out of what it is given (../leftOut). */
import * as Y from "yjs";
import { NODE_CHARACTER } from "../../shared/proposals";
import { BLOCK_ID_ATTRIBUTE, type NoteSelectionBlock } from "../api";
import { isLeftOut } from "../leftOut";
import { layout, textBlocks } from "../proposals/write";
import type { ConversationRun } from "./askedChecks";

/** What the request itself brought of a Note: the words selected in it, by Block, and words by their text. */
export interface ChosenWords {
  selection?: readonly NoteSelectionBlock[] | null;
  words?: readonly string[] | undefined;
}

/** Of a left-out paragraph the request chose words of: all of it, or from one offset to another. */
export type ChosenPart = "whole" | readonly [from: number, to: number];

const UNREAD = /[\s\uFFFC]/u;

/** A paragraph's text as the window reads it for a selection: an inline node as one character. */
const plainOf = (element: Y.XmlElement) =>
  layout(element)
    .map(({ node }) =>
      node instanceof Y.XmlText
        ? (node.toDelta() as { insert: unknown }[])
            .map(({ insert }) => (typeof insert === "string" ? insert : NODE_CHARACTER))
            .join("")
        : node.nodeName === "hardBreak"
          ? " "
          : NODE_CHARACTER,
    )
    .join("");

const packed = (text: string) => [...text].filter((each) => !UNREAD.test(each)).join("");

/** Where `words` are in `plain`, spaces and Citations aside: null unless they are there once. */
function placeOf(plain: string, words: string): [number, number] | null {
  const at = [...Array(plain.length).keys()].filter((index) => !UNREAD.test(plain[index] ?? ""));
  const text = at.map((index) => plain[index]).join("");
  const from = text.indexOf(words);
  if (from < 0 || text.indexOf(words, from + 1) >= 0) return null;
  const last = at[from + words.length - 1] ?? 0;
  // A sentence's Citations may stand after its stop.
  const cited = /^(?:\s*\uFFFC)+/u.exec(plain.slice(last + 1))?.[0].length ?? 0;
  return [at[from] ?? 0, last + 1 + cited];
}

/** Reads which part of a left-out paragraph the request chose, if any. */
export function chosenReader(
  blocks: Y.XmlFragment,
  chosen: ChosenWords | undefined,
): (element: Y.XmlElement) => ChosenPart | null {
  const selected = new Map(chosen?.selection?.map((each) => [each.blockId, each]));
  let words: readonly string[] | null = null;
  // Words the Note also has where the User left nothing out are those the User chose.
  const wordsAsked = () => {
    if (words) return words;
    const asked = [...new Set((chosen?.words ?? []).map(packed))].filter((each) => each !== "");
    const given =
      asked.length === 0
        ? []
        : textBlocks(blocks).flatMap(({ element }) =>
            isLeftOut(element) ? [] : [packed(plainOf(element))],
          );
    words = asked.filter((each) => !given.some((text) => text.includes(each)));
    return words;
  };
  return (element) => {
    const id = element.getAttribute(BLOCK_ID_ATTRIBUTE);
    const kept = typeof id === "string" ? selected.get(id) : undefined;
    if (kept?.before === "" && kept.after === "") return "whole";
    const plain = plainOf(element);
    const partOf = (from: number, to: number): ChosenPart =>
      (plain.slice(0, from) + plain.slice(to)).trim() === "" ? "whole" : [from, to];
    if (kept) {
      const to = plain.length - kept.after.length;
      return plain.startsWith(kept.before) && plain.endsWith(kept.after) && kept.before.length < to
        ? partOf(kept.before.length, to)
        : null;
    }
    const places = wordsAsked()
      .flatMap((each) => {
        const place = placeOf(plain, each);
        return place ? [place] : [];
      })
      .sort((a, b) => a[0] - b[0]);
    const [first] = places;
    if (!first) return null;
    let to = first[1];
    for (const [from, end] of places) {
      if (packed(plain.slice(to, from)) !== "") return null;
      to = Math.max(to, end);
    }
    return partOf(first[0], to);
  };
}

/** A paragraph's name and what is said of it: Chinese brackets take no space before them. */
export const saidOf = (name: string, said: string | undefined) =>
  [name, said].filter(Boolean).join(said?.startsWith("（") ? "" : " ");

/** Of a conversation's request, what tells which words of its Note the User chose. */
export type ChoosingFront = Pick<ConversationRun["front"], "mindId" | "selection" | "toFix">;

/** The words a request the program read brought of the Note it is about. */
export interface RequestWords {
  mindId: string;
  words: readonly string[];
}

/**
 * What the request a run or a connected program works on chose in a Note: in a conversation the
 * words selected in its window and the sentences to fix; else those of the last request it read.
 */
export function chosenFor(
  mindId: string | undefined,
  front: ChoosingFront | null,
  read: RequestWords | null,
): { chosen?: ChosenWords } {
  if (front) {
    return front.mindId === mindId
      ? { chosen: { selection: front.selection, words: front.toFix } }
      : {};
  }
  return read && read.mindId === mindId ? { chosen: { words: read.words } } : {};
}

interface NamedLeftOut {
  blockId: string;
  name: string;
  text: string;
  leftOut?: true;
  chosen?: readonly [number, number];
  yours?: string;
}

/**
 * The last of the left-out paragraphs that follow one another from `index`, told on one line; the
 * title, a tab, by the top-level place each starts at, and what a table tells itself end it.
 */
export function leftOutRunEnd(
  paragraphs: readonly NamedLeftOut[],
  index: number,
  places: readonly number[],
  tabs: readonly { at: number }[],
  inTable: (blockId: string) => boolean,
): number {
  const plain = (at: number) => {
    const each = paragraphs[at];
    return (
      each?.leftOut === true &&
      !each.chosen &&
      !each.yours &&
      each.name !== "¶0" &&
      !inTable(each.blockId)
    );
  };
  if (!plain(index)) return index;
  const from = places[index] ?? 0;
  let end = index;
  while (plain(end + 1)) {
    const to = places[end + 1] ?? 0;
    if (tabs.some(({ at }) => at > from && at <= to)) break;
    end += 1;
  }
  return end;
}
