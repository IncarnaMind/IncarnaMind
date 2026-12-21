import * as Y from "yjs";
import { removedFromNote } from "../../shared/proposals";
import { BLOCK_ID_ATTRIBUTE, type NoteSelectionBlock, PROPOSAL_DELETE_MARK } from "../api";
import { namedNumbersIn, namedUnitsOf, type PipeTableSpan } from "./namedNotePlaces";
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
      if (!selectedIds.has(paragraph.blockId)) continue;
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

  const sliceLen = (a: number, b: number): number => {
    const first = units[a];
    const last = units[b];
    return first && last ? last.end - first.start : Number.POSITIVE_INFINITY;
  };
  if (sliceLen(start, end) > maxChars) {
    end = start;
    if (sliceLen(start, end) > maxChars) return null;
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
  const part = markdown.slice(firstUnit.start, lastUnit.end);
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

function blockPlainText(node: Y.XmlElement | Y.XmlText): string {
  if (node instanceof Y.XmlText) {
    let out = "";
    for (const op of node.toDelta() as {
      insert?: unknown;
      attributes?: Record<string, unknown>;
    }[]) {
      if (typeof op.insert === "string" && !op.attributes?.[PROPOSAL_DELETE_MARK]) {
        out += op.insert;
      }
    }
    return out;
  }
  if (removedFromNote(node)) return "";
  if (node.nodeName === "hardBreak") return " ";
  let out = "";
  for (const child of node.toArray()) {
    if (child instanceof Y.XmlElement || child instanceof Y.XmlText) {
      const part = blockPlainText(child);
      if (part !== "") out += out !== "" && child instanceof Y.XmlElement ? ` ${part}` : part;
    }
  }
  return out;
}

/** Finds the live top-level Block id whose plain text matches `caret`, for delivery-time recheck (#4852). */
export function findCaretBlockId(blocks: Y.XmlFragment, caret: string): string | undefined {
  const needle = normalizeMatch(caret);
  if (needle === "") return undefined;
  let fallback: string | undefined;
  for (const child of blocks.toArray()) {
    if (!(child instanceof Y.XmlElement) || removedFromNote(child)) continue;
    const id = child.getAttribute(BLOCK_ID_ATTRIBUTE);
    if (typeof id !== "string" || id === "") continue;
    const text = normalizeMatch(blockPlainText(child));
    if (text === "") continue;
    if (text.startsWith(needle)) return id;
    if (fallback === undefined && text.includes(needle)) fallback = id;
  }
  return fallback;
}

/** Re-checks a cursor paragraph against live Blocks at delivery, omitting it if gone (#4852). */
export function resolveLiveCaret(
  blocks: Y.XmlFragment,
  caret: string,
  caretBlockId: string | undefined,
  maxChars: number,
): string {
  if (caret === "") return "";
  if (caretBlockId !== undefined) {
    for (const child of blocks.toArray()) {
      if (!(child instanceof Y.XmlElement) || removedFromNote(child)) continue;
      if (child.getAttribute(BLOCK_ID_ATTRIBUTE) !== caretBlockId) continue;
      const live = blockPlainText(child).trim();
      return live === "" ? "" : live.slice(0, maxChars);
    }
    return "";
  }
  const needle = normalizeMatch(caret);
  if (needle === "") return "";
  for (const child of blocks.toArray()) {
    if (!(child instanceof Y.XmlElement) || removedFromNote(child)) continue;
    const text = normalizeMatch(blockPlainText(child));
    if (text.startsWith(needle) || text.includes(needle)) return caret;
  }
  return "";
}
