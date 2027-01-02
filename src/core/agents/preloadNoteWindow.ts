import * as Y from "yjs";
import { hasMarkIn } from "../../shared/markKeys";
import { readProposalAttribute, TEXT_BLOCKS } from "../../shared/proposals";
import {
  BLOCK_ID_ATTRIBUTE,
  type NoteSelectionBlock,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
} from "../api";
import { leftOut } from "../leftOut";
import { namedNumbersIn, namedUnitsOf, type PipeTableSpan } from "./namedNotePlaces";
import { MAX_CARET } from "./ownAiConversations/constants";
import { MAX_PRELOADED_NOTE_CHARS } from "./preloadedRequest";
import { findPreloadAnchor, normalizeMatch } from "./preloadNoteAnchor";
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

  let { start, end, around } = findPreloadAnchor(note, units, focus);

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
    if (end > start) {
      end = start;
      around = "start";
    }
    if (sliceLen(start, end, true) > maxChars) {
      repeatHeader = false;
      if (sliceLen(start, end, false) > maxChars) return null;
    }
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

const isDeletedProposal = (element: Y.XmlElement): boolean =>
  readProposalAttribute(element.getAttribute(PROPOSAL_ATTRIBUTE))?.kind === "delete";

function textInBlock(node: Y.XmlElement | Y.XmlText, includeRemoved: boolean): string {
  if (node instanceof Y.XmlText) {
    return (node.toDelta() as { insert?: unknown; attributes?: Record<string, unknown> }[])
      .filter((run) => includeRemoved || !hasMarkIn(PROPOSAL_DELETE_MARK, run.attributes))
      .map((run) => (typeof run.insert === "string" ? run.insert : ""))
      .join("");
  }
  if (leftOut(node) || (!includeRemoved && isDeletedProposal(node))) return "";
  if (node.nodeName === "hardBreak") return " ";
  return node
    .toArray()
    .map((child) =>
      child instanceof Y.XmlText
        ? textInBlock(child, includeRemoved)
        : child instanceof Y.XmlElement
          ? ` ${textInBlock(child, includeRemoved)}`
          : "",
    )
    .join("");
}

/** A Block's words as the page shows them, matching `caretOf` (fallback only per whole text Block). */
function shownText(node: Y.XmlElement): string {
  if (leftOut(node)) return "";
  if (TEXT_BLOCKS.has(node.nodeName) || node.nodeName === "codeBlock") {
    const primary = textInBlock(node, false);
    return primary.trim() !== "" ? primary : textInBlock(node, true);
  }
  return node
    .toArray()
    .map((child) => (child instanceof Y.XmlElement ? ` ${shownText(child)}` : ""))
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
    if (leftOut(child)) return "";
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
    liveCaretOf(mindId: string, _caret: string, caretBlockId?: string): string {
      if (caretBlockId === undefined || !mindBlocks) return "";
      try {
        return mindBlocks(mindId, (blocks) => liveCaretWords(blocks, caretBlockId, MAX_CARET));
      } catch {
        return "";
      }
    },
  };
}
