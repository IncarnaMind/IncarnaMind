import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { FOOTNOTE_NODE, type MindCheckEarly } from "../../../core/api";
import { sentencesOf } from "./paragraphSentences";
import { positionOf } from "./proposalReview";

export interface EarlySentenceRange {
  readonly key: string;
  readonly from: number;
  readonly to: number;
  /** Where the footnote whose text holds it is. */
  readonly footnote?: number;
}

function isInTable(doc: ProseMirrorNode, pos: number): boolean {
  const $pos = doc.resolve(pos);
  for (let depth = $pos.depth; depth > 0; depth -= 1)
    if ($pos.node(depth).type.name === "table") return true;
  return false;
}

/**
 * Locates an early-checking sentence in the editor as it stands now (#4036). When `text` is
 * carried, the sentence is matched inside its Block by exact text and occurrence so the checking
 * mark moves with edits before it and vanishes immediately if the sentence is edited or deleted.
 */
export function resolveEarlySentence(
  doc: ProseMirrorNode,
  sentence: MindCheckEarly["sentences"][number],
): EarlySentenceRange | null {
  if (sentence.text === undefined) {
    const from = positionOf(doc, sentence.from);
    const to = positionOf(doc, sentence.to);
    if (from === null || to === null || to <= from) return null;
    return { key: `${sentence.from.blockId}:${sentence.from.offset}`, from, to };
  }
  const blockId = sentence.from.blockId;
  const wantOccurrence = sentence.occurrence ?? 0;
  let found: EarlySentenceRange | null = null;
  doc.descendants((node, pos) => {
    if (found !== null) return false;
    if (!node.inlineContent || node.attrs.id !== blockId) return !node.isLeaf;
    const match = sentencesOf(node, isInTable(doc, pos) ? "tableCell" : "text").find(
      (each) => each.text === sentence.text && each.occurrence === wantOccurrence,
    );
    if (match) {
      const from = pos + match.from;
      const to = pos + match.to;
      if (to > from && to <= pos + node.nodeSize - 1) {
        found = {
          key: `${blockId}:${wantOccurrence}:${sentence.text}`,
          from,
          to,
          ...(node.type.name === FOOTNOTE_NODE && { footnote: pos }),
        };
      }
    }
    return false;
  });
  return found;
}

/**
 * Resolves a batch of early-checking sentences in a single document traversal, omitting those
 * already covered by a landed claim mark.
 */
export function resolveEarlySentences(
  doc: ProseMirrorNode,
  sentences: readonly MindCheckEarly["sentences"][number][],
  marked: readonly {
    readonly sentence: { readonly from: number; readonly to: number };
    readonly footnote?: { readonly from: number };
  }[],
): EarlySentenceRange[] {
  if (sentences.length === 0) return [];
  const neededIds = new Set<string>();
  for (const sentence of sentences) {
    if (sentence.text !== undefined) neededIds.add(sentence.from.blockId);
  }
  const blocksById = new Map<string, { node: ProseMirrorNode; pos: number; inTable: boolean }>();
  if (neededIds.size > 0) {
    doc.descendants((node, pos) => {
      if (blocksById.size === neededIds.size) return false;
      if (!node.inlineContent) return !node.isLeaf;
      const id = node.attrs.id as string | undefined;
      if (id !== undefined && neededIds.has(id) && !blocksById.has(id)) {
        blocksById.set(id, { node, pos, inTable: isInTable(doc, pos) });
      }
      return false;
    });
  }
  const blockSentences = new Map<string, ReturnType<typeof sentencesOf>>();
  const out: EarlySentenceRange[] = [];
  for (const sentence of sentences) {
    let resolved: EarlySentenceRange | null = null;
    if (sentence.text === undefined) {
      const from = positionOf(doc, sentence.from);
      const to = positionOf(doc, sentence.to);
      if (from !== null && to !== null && to > from) {
        resolved = { key: `${sentence.from.blockId}:${sentence.from.offset}`, from, to };
      }
    } else {
      const blockId = sentence.from.blockId;
      const entry = blocksById.get(blockId);
      if (entry) {
        let list = blockSentences.get(blockId);
        if (!list) {
          list = sentencesOf(entry.node, entry.inTable ? "tableCell" : "text");
          blockSentences.set(blockId, list);
        }
        const wantOccurrence = sentence.occurrence ?? 0;
        const match = list.find(
          (each) => each.text === sentence.text && each.occurrence === wantOccurrence,
        );
        if (match) {
          const from = entry.pos + match.from;
          const to = entry.pos + match.to;
          if (to > from && to <= entry.pos + entry.node.nodeSize - 1) {
            resolved = {
              key: `${blockId}:${wantOccurrence}:${sentence.text}`,
              from,
              to,
              ...(entry.node.type.name === FOOTNOTE_NODE && { footnote: entry.pos }),
            };
          }
        }
      }
    }
    if (!resolved) continue;
    const isMarked = marked.some(
      ({ sentence: { from, to }, footnote }) =>
        from < resolved.to && to > resolved.from && footnote?.from === resolved.footnote,
    );
    if (!isMarked) out.push(resolved);
  }
  return out;
}

/** Whether any early-checking sentence belongs to one of the changed top-level blocks. */
export function earlySentencesTouchChanged(
  doc: ProseMirrorNode,
  earlyRaw: readonly MindCheckEarly["sentences"][number][],
  changed: readonly { readonly from: number }[],
): boolean {
  if (earlyRaw.length === 0 || changed.length === 0) return false;
  for (const { from } of changed) {
    const id = doc.nodeAt(from)?.attrs.id as string | undefined;
    if (id !== undefined && earlyRaw.some((s) => s.from.blockId === id)) return true;
  }
  return false;
}

export interface EarlyMeasuredMark {
  key: string;
  state: "checking";
  claim: null;
  shown: true;
  selected: false;
  middle: number;
  lineTop: number;
  lineBottom: number;
  startLeft: number;
  inlineLeft: null;
  delay: null;
}

/** Measures early-checking marks, reusing unchanged cached boxes from the previous frame. */
export function measureEarlyMarks(args: {
  sentences: readonly EarlySentenceRange[];
  keepBoxes: boolean;
  heightShift: unknown;
  deltaShift: { readonly from: number; readonly to: number; readonly deltaY: number } | null;
  changed: readonly { readonly from: number; readonly to: number | null }[];
  measuredBefore: ReadonlyMap<
    string,
    { middle: number; lineTop: number; lineBottom: number; startLeft: number }
  >;
  rectTop: number;
  readCoords: (from: number, to: number) => { top: number; bottom: number; at: number } | null;
}): EarlyMeasuredMark[] {
  const {
    sentences,
    keepBoxes,
    heightShift,
    deltaShift,
    changed,
    measuredBefore,
    rectTop,
    readCoords,
  } = args;
  const out: EarlyMeasuredMark[] = [];
  for (const sentence of sentences) {
    const key = `early:${sentence.key}`;
    const moved =
      !keepBoxes ||
      heightShift !== null ||
      (deltaShift !== null
        ? sentence.from >= deltaShift.from && sentence.from < deltaShift.to
        : changed.some(
            ({ from, to }) => to !== null && sentence.from >= from && sentence.from < to,
          ));
    const before = moved ? undefined : measuredBefore.get(key);
    let middle: number;
    let lineTop: number;
    let lineBottom: number;
    let startLeft: number;
    if (before) {
      const shiftY = deltaShift !== null && sentence.from >= deltaShift.to ? deltaShift.deltaY : 0;
      middle = before.middle + shiftY;
      lineTop = before.lineTop + shiftY;
      lineBottom = before.lineBottom + shiftY;
      startLeft = before.startLeft;
    } else {
      let coords: { top: number; bottom: number; at: number } | null;
      try {
        coords = readCoords(sentence.from, sentence.to);
      } catch {
        continue;
      }
      if (!coords) continue;
      middle = (coords.top + coords.bottom) / 2 - rectTop;
      lineTop = coords.top - rectTop;
      lineBottom = coords.bottom - rectTop;
      startLeft = coords.at;
    }
    out.push({
      key,
      state: "checking",
      claim: null,
      shown: true,
      selected: false,
      middle,
      lineTop,
      lineBottom,
      startLeft,
      inlineLeft: null,
      delay: null,
    });
  }
  return out;
}
