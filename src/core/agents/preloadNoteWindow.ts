import * as Y from "yjs";
import { BLOCK_ID_ATTRIBUTE, type NoteSelectionBlock } from "../api";
import { namedNumbersIn, namedUnitsOf, type PipeTableSpan } from "./namedNotePlaces";
import { MAX_CARET } from "./ownAiConversations/constants";
import { MAX_PRELOADED_NOTE_CHARS } from "./preloadedRequest";
import type { NamedNote } from "./proposals";

export interface PreloadNoteFocus {
  readonly selection?: readonly NoteSelectionBlock[] | null;
  readonly quote?: string;
  readonly caret?: string;
  readonly maxChars?: number;
}

export type NoteWindow =
  | {
      readonly kind: "whole";
      readonly markdown: string;
      readonly readNumbers: null;
    }
  | {
      readonly kind: "window";
      readonly markdown: string;
      readonly from: string;
      readonly to: string;
      readonly total: string;
      readonly around: "selection" | "cursor" | "start";
      readonly readNumbers: readonly number[];
    };

const normalizeMatch = (text: string): string => text.replace(/\s+/gu, " ").trim();

function unitIndexForParagraph(
  units: ReturnType<typeof namedUnitsOf>,
  paragraphNumber: number,
): number {
  return units.findIndex(
    (unit) =>
      unit.minN !== null &&
      unit.maxN !== null &&
      paragraphNumber >= unit.minN &&
      paragraphNumber <= unit.maxN,
  );
}

/**
 * Selects the whole named Note when within `maxChars`, or whole paragraphs around the selection
 * or cursor when longer. Returns null when the Note is empty or even the anchor unit exceeds
 * `maxChars` so the AI falls back to `read_mind`.
 */
export function windowNamedNote(
  note: NamedNote,
  pipeTableAt: (markdown: string, pos: number) => PipeTableSpan | null,
  focus?: PreloadNoteFocus,
): NoteWindow | null {
  const maxChars = focus?.maxChars ?? MAX_PRELOADED_NOTE_CHARS;
  const markdown = note.text;
  if (note.paragraphs.length === 0 || markdown.trim() === "") return null;
  if (markdown.length <= maxChars) {
    return { kind: "whole", markdown, readNumbers: null };
  }
  const units = namedUnitsOf(markdown, pipeTableAt);
  if (units.length === 0) return null;

  let start = 0;
  let end = 0;
  let around: "selection" | "cursor" | "start" = "start";

  const selectedIds = new Set((focus?.selection ?? []).map((each) => each.blockId));
  if (selectedIds.size > 0) {
    const indices: number[] = [];
    for (const paragraph of note.paragraphs) {
      if (
        !selectedIds.has(paragraph.blockId) &&
        (paragraph.containerId === undefined || !selectedIds.has(paragraph.containerId))
      ) {
        continue;
      }
      const idx = unitIndexForParagraph(units, Number(paragraph.name.slice(1)));
      if (idx >= 0) indices.push(idx);
    }
    if (indices.length > 0) {
      start = Math.min(...indices);
      end = Math.max(...indices);
      around = "selection";
    }
  }
  if (around === "start" && focus?.quote && focus.quote.trim() !== "") {
    const needle = normalizeMatch(focus.quote);
    const idx = units.findIndex((unit) =>
      normalizeMatch(markdown.slice(unit.start, unit.end)).includes(needle),
    );
    if (idx >= 0) {
      start = idx;
      end = idx;
      around = "selection";
    } else {
      const lines = focus.quote
        .split(/\r?\n/u)
        .map(normalizeMatch)
        .filter((line) => line !== "");
      if (lines.length >= 2) {
        const firstLine = lines[0] ?? "";
        for (let i = 0; i < units.length; i += 1) {
          const u = units[i];
          if (!u || !normalizeMatch(markdown.slice(u.start, u.end)).includes(firstLine)) continue;
          let matched = 1;
          let lastIdx = i;
          for (let j = i + 1; j < units.length && matched < lines.length; j += 1) {
            const next = units[j];
            if (!next) break;
            const target = lines[matched] ?? "";
            if (normalizeMatch(markdown.slice(next.start, next.end)).includes(target)) {
              matched += 1;
              lastIdx = j;
            }
          }
          if (matched === lines.length) {
            start = i;
            end = lastIdx;
            around = "selection";
            break;
          }
        }
      }
    }
  }
  if (around === "start" && focus?.caret && focus.caret.trim() !== "") {
    const needle = normalizeMatch(focus.caret);
    const idx = units.findIndex((unit) =>
      normalizeMatch(markdown.slice(unit.start, unit.end)).includes(needle),
    );
    if (idx >= 0) {
      start = idx;
      end = idx;
      around = "cursor";
    }
  }

  const tablePrefix = (a: number, repeatHeader: boolean): string => {
    const first = units[a];
    if (!first || first.tableHeader === null) return "";
    const repeated = repeatHeader ? first.tableHeader : (first.tableName ?? "");
    return repeated ? `${repeated}\n` : "";
  };
  let repeatHeader = true;
  const sliceLen = (a: number, b: number, withHeader = repeatHeader): number => {
    const first = units[a];
    const last = units[b];
    if (!first || !last) return Number.POSITIVE_INFINITY;
    return tablePrefix(a, withHeader).length + (last.end - first.start);
  };
  if (sliceLen(start, end, true) > maxChars) {
    end = start;
    if (sliceLen(start, end, true) > maxChars) {
      repeatHeader = false;
      if (sliceLen(start, end, false) > maxChars) return null;
    }
    around = "start";
  }

  let growAfter = true;
  while (true) {
    const canBefore = start > 0 && sliceLen(start - 1, end) <= maxChars;
    const canAfter = end + 1 < units.length && sliceLen(start, end + 1) <= maxChars;
    if (!canBefore && !canAfter) break;
    if (growAfter && canAfter) end += 1;
    else if (canBefore) start -= 1;
    else if (canAfter) end += 1;
    growAfter = !growAfter;
  }

  const firstUnit = units[start];
  const lastUnit = units[end];
  if (!firstUnit || !lastUnit) return null;
  const part = `${tablePrefix(start, repeatHeader)}${markdown.slice(firstUnit.start, lastUnit.end)}`;
  const readNumbers = namedNumbersIn(part);
  const spanned = units.slice(start, end + 1);
  const firstNamed = spanned.find((u) => u.firstName !== null)?.firstName;
  const lastMaxN = [...spanned].reverse().find((u) => u.maxN !== null)?.maxN;
  const totalFirst = note.paragraphs[0]?.name ?? "¶0";
  const totalLast = note.paragraphs.at(-1)?.name ?? totalFirst;
  const from = firstNamed ?? (readNumbers[0] !== undefined ? `¶${readNumbers[0]}` : totalFirst);
  const to =
    lastMaxN !== undefined && lastMaxN !== null
      ? `¶${lastMaxN}`
      : readNumbers.at(-1) !== undefined
        ? `¶${readNumbers.at(-1)}`
        : from;
  return {
    kind: "window",
    markdown: part,
    from,
    to,
    total: totalLast,
    around,
    readNumbers,
  };
}

/** A Block's words as the page shows them, proposed changes included, as `caretOf` reads them there. */
function shownText(node: Y.XmlElement | Y.XmlText): string {
  if (node instanceof Y.XmlText) {
    return (node.toDelta() as { insert?: unknown }[])
      .map((run) => (typeof run.insert === "string" ? run.insert : ""))
      .join("");
  }
  if (node.nodeName === "hardBreak") return " ";
  return node
    .toArray()
    .map((child) =>
      child instanceof Y.XmlText
        ? shownText(child)
        : child instanceof Y.XmlElement
          ? ` ${shownText(child)}`
          : "",
    )
    .join("");
}

const withoutSpaces = (text: string): string => text.replace(/\s+/gu, "");

/** The top-level Block the cursor's opening words belong to, so they can be read again later (#4852). */
export function findCaretBlockId(blocks: Y.XmlFragment, caret: string): string | undefined {
  const needle = withoutSpaces(caret);
  if (needle === "") return undefined;
  for (const child of blocks.toArray()) {
    if (!(child instanceof Y.XmlElement)) continue;
    const id = child.getAttribute(BLOCK_ID_ATTRIBUTE);
    if (typeof id !== "string" || id === "") continue;
    if (withoutSpaces(shownText(child)).startsWith(needle)) return id;
  }
  return undefined;
}

/** The opening words of the cursor's Block as they are now; "" once it is gone or empty (#4852). */
export function liveCaretWords(blocks: Y.XmlFragment, blockId: string, length: number): string {
  for (const child of blocks.toArray()) {
    if (!(child instanceof Y.XmlElement)) continue;
    if (child.getAttribute(BLOCK_ID_ATTRIBUTE) !== blockId) continue;
    return normalizeMatch(shownText(child)).slice(0, length).trim();
  }
  return "";
}

/** The cursor's Block as a request is sent, and its opening words as they are once its AI takes it. */
export function createLiveCaret(
  mindBlocks: (<T>(mindId: string, look: (blocks: Y.XmlFragment) => T) => T) | undefined,
) {
  return {
    caretBlockOf(mindId: string, caret: string): string | undefined {
      if (caret === "" || !mindBlocks) return undefined;
      try {
        return mindBlocks(mindId, (blocks) => findCaretBlockId(blocks, caret));
      } catch {
        return undefined;
      }
    },
    liveCaretOf(mindId: string, caret: string, caretBlockId?: string): string {
      if (caretBlockId === undefined || !mindBlocks) return caret;
      try {
        return mindBlocks(mindId, (blocks) => liveCaretWords(blocks, caretBlockId, MAX_CARET));
      } catch {
        return "";
      }
    },
  };
}
