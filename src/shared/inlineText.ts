import {
  CALCULATED_FIGURE_NODE,
  CITATION_NODE,
  DOCUMENT_CHIP_NODE,
  WORD_ATOM_NODE,
} from "../core/api";
import type { NodeJSON } from "./blockJson";
import { readCalculatedFigureEvidence } from "./calculatedFigures";
import { INLINE_NODE } from "./sentences";
import { readWordAtom, showsPrompt, wordAtomInSentence } from "./wordFiles";
import { breaksRead } from "./wrappedLines";

export interface InlineAtom {
  kind: "atom";
  /** The words a check reads for it. */
  shown?: string;
  /** Its words are a node's, a Word file's or an equation's, which no check's mark can stand on (#4978). */
  word?: true;
  /** It says something no words here say, so its sentence can't be read (#4978). */
  hole?: true;
  from: number;
  to: number;
}

export type InlineTextPiece =
  /** `said`: its words as a check says them, where that differs, character for character. */
  | { kind: "text"; text: string; said?: string; from: number; to: number }
  /** What a Word file's tracked change deletes: in the Block's raw text, but not read. */
  | { kind: "removed"; text: string; from: number; to: number }
  | { kind: "citation" | "break"; from: number; to: number }
  | InlineAtom;

/** An inline node that is no text, Citation or line break, with what a check reads for it. */
export function atomPiece(
  name: string,
  attributes: Record<string, unknown>,
  place: { from: number; to: number },
): InlineAtom {
  if (name === CALCULATED_FIGURE_NODE) {
    const figure = readCalculatedFigureEvidence(attributes);
    return { kind: "atom", ...place, ...(figure && { shown: figure.figure.shown }) };
  }
  if (name === "inlineMath" && typeof attributes.latex === "string") {
    // Without the spaces a sentence would end at.
    const latex = attributes.latex.trim().replace(/([.!?])\s+/g, "$1");
    return { kind: "atom", ...place, shown: latex && `$${latex}$`, word: true };
  }
  if (name !== WORD_ATOM_NODE) return { kind: "atom", ...place };
  const atom = readWordAtom(attributes);
  if (atom.kind === "equation" || showsPrompt(atom)) return { kind: "atom", ...place, hole: true };
  const words = wordAtomInSentence(attributes);
  return { kind: "atom", ...place, ...(words !== null && { shown: words, word: true }) };
}

/** Any inline node but text, as checks read it. */
export function nodePiece(
  name: string,
  attributes: Record<string, unknown>,
  place: { from: number; to: number },
  options: { documentChipWords?: boolean } = {},
): InlineTextPiece {
  if (name === CITATION_NODE) return { kind: "citation", ...place };
  if (name === "hardBreak") return { kind: "break", ...place };
  if (
    name === DOCUMENT_CHIP_NODE &&
    options.documentChipWords &&
    typeof attributes.name === "string"
  )
    return { kind: "atom", ...place, shown: attributes.name };
  return atomPiece(name, attributes, place);
}

export interface InlineTextProjection {
  text: string;
  /** `text` as a check says it, character for character: raised and lowered digits as such (#5040). */
  said: string;
  rawText: string;
  starts: (number | null)[];
  ends: (number | null)[];
  rawStarts: (number | null)[];
  rawEnds: (number | null)[];
}

export function projectInlineText(pieces: readonly InlineTextPiece[]): InlineTextProjection {
  const projection: InlineTextProjection = {
    text: "",
    said: "",
    rawText: "",
    starts: [],
    ends: [],
    rawStarts: [],
    rawEnds: [],
  };
  for (const piece of pieces) {
    const raw = projection.rawText.length;
    projection.rawText +=
      piece.kind === "text" || piece.kind === "removed"
        ? piece.text
        : piece.kind === "break"
          ? "\n"
          : INLINE_NODE;
    if (piece.kind === "citation" || piece.kind === "removed") continue;
    const words =
      piece.kind === "text"
        ? piece.text
        : piece.kind === "atom"
          ? (piece.shown ?? INLINE_NODE)
          : "\n";
    if (piece.kind === "text") {
      for (let index = 0; index < words.length; index++) {
        projection.starts.push(piece.from + index);
        projection.ends.push(piece.from + index + 1);
        projection.rawStarts.push(raw + index);
        projection.rawEnds.push(raw + index + 1);
      }
    } else {
      // Its place is its words' own: a sentence starts or ends after the space a Word value has around it.
      const first = Math.max(0, words.search(/\S/));
      const last = Math.max(first, words.trimEnd().length - 1);
      for (let index = 0; index < words.length; index++) {
        projection.starts.push(index === first ? piece.from : null);
        projection.ends.push(index === last ? piece.to : null);
        projection.rawStarts.push(index === first ? raw : null);
        projection.rawEnds.push(index === last ? raw + 1 : null);
      }
    }
    projection.text += words;
    projection.said += (piece.kind === "text" && piece.said) || words;
  }
  let at = 0;
  for (const character of projection.text) {
    if (character.length === 2) {
      projection.ends[at] = null;
      projection.rawEnds[at] = null;
      projection.starts[at + 1] = null;
      projection.rawStarts[at + 1] = null;
    }
    at += character.length;
  }
  return projection;
}

export function inlineRange(
  projection: InlineTextProjection,
  start: number,
  end: number,
): { from: number; to: number } | null {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start)
    return null;
  const from = projection.starts[start];
  const to = projection.ends[end - 1];
  return typeof from === "number" && typeof to === "number" ? { from, to } : null;
}

/** `inlineRange`, with a node whose words the range cuts taken whole. */
export function wholeInlineRange(
  projection: InlineTextProjection,
  start: number,
  end: number,
): { from: number; to: number } | null {
  let [first, last] = [start, end];
  while (projection.starts[first] === null) first--;
  while (projection.ends[last - 1] === null) last++;
  return inlineRange(projection, first, last);
}

// Non-null raw offsets in a projection are strictly increasing, so looking up an offset directly
// (with an O(1) hint for plain text) avoids allocating per-block Maps across large documents (#2512).
function findRawOffset(offsets: readonly (number | null)[], target: number, hint: number): number {
  if (hint >= 0 && hint < offsets.length && offsets[hint] === target) {
    let at = hint;
    while (at > 0 && offsets[at - 1] === target) at -= 1;
    return at;
  }
  let lo = 0;
  let hi = offsets.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    let probe = mid;
    while (probe >= lo && offsets[probe] === null) probe -= 1;
    if (probe < lo) {
      probe = mid + 1;
      while (probe <= hi && offsets[probe] === null) probe += 1;
      if (probe > hi) return -1;
    }
    const value = offsets[probe];
    if (value === null || value === undefined) return -1;
    if (value === target) {
      let at = probe;
      while (at > 0 && offsets[at - 1] === target) at -= 1;
      return at;
    }
    if (value < target) {
      lo = Math.max(mid, probe) + 1;
    } else {
      hi = Math.min(mid, probe) - 1;
    }
  }
  return -1;
}

export function inlineSpan(
  projection: InlineTextProjection,
  from: number,
  to: number,
): { start: number; end: number } | null {
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || to <= from)
    return null;
  const start = findRawOffset(projection.rawStarts, from, from);
  if (start < 0) return null;
  const endAt = findRawOffset(projection.rawEnds, to, to - 1);
  const end = endAt + 1;
  return endAt >= 0 && end > start && inlineRange(projection, start, end) ? { start, end } : null;
}

/** Keeps raw coordinates relative to the original Block when selecting a sentence's checked text. */
export function sliceInlineText(
  projection: InlineTextProjection,
  start: number,
  end: number,
): InlineTextProjection | null {
  if (!inlineRange(projection, start, end)) return null;
  return {
    text: projection.text.slice(start, end),
    said: projection.said.slice(start, end),
    rawText: projection.rawText,
    starts: projection.starts.slice(start, end),
    ends: projection.ends.slice(start, end),
    rawStarts: projection.rawStarts.slice(start, end),
    rawEnds: projection.rawEnds.slice(start, end),
  };
}

/** `sliceInlineText` of a sentence, with its words on one line (`onOneLine`), each still by its place. */
export function sentenceIn(
  projection: InlineTextProjection,
  start: number,
  end: number,
): InlineTextProjection | null {
  const sentence = sliceInlineText(projection, start, end);
  if (!sentence?.text.includes("\n")) return sentence;
  const read = { ...sentence, text: "", said: "" };
  const kept: number[] = [];
  let at = 0;
  const keep = (to: number, words: string, said = words) => {
    read.text += words;
    read.said += said;
    for (; at < to; at++) kept.push(at);
  };
  for (const { from, to, read: words } of breaksRead(sentence.text)) {
    keep(from, sentence.text.slice(at, from), sentence.said.slice(at, from));
    keep(from + words.length, words);
    at = to;
  }
  keep(sentence.text.length, sentence.text.slice(at), sentence.said.slice(at));
  for (const places of ["starts", "ends", "rawStarts", "rawEnds"] as const)
    read[places] = kept.map((each) => sentence[places][each] ?? null);
  return read;
}

/** Each inline node of a Block's content, where it starts: a text node takes its length, any other one. */
export function inlineLayout(content: readonly NodeJSON[]): { node: NodeJSON; start: number }[] {
  let at = 0;
  return content.map((node) => {
    const start = at;
    at += node.type === "text" ? (node.text ?? "").length : 1;
    return { node, start };
  });
}

/** A Block's inline content as checks read it: the pieces, and their text with the Citations left out. */
export function projectedContent(content: readonly NodeJSON[]) {
  const pieces = inlineLayout(content).map(({ node, start }): InlineTextPiece => {
    const place = {
      from: start,
      to: start + (node.type === "text" ? (node.text ?? "").length : 1),
    };
    if (node.type === "text") return { kind: "text", text: node.text ?? "", ...place };
    return nodePiece(node.type, node.attrs ?? {}, place);
  });
  return { pieces, projection: projectInlineText(pieces) };
}

export const SAYS = /[\p{L}\p{N}]/u;

/** Whether a check can put its result on the words from `start` to `end`: not where a Word atom says them all. */
export function holdsMark(
  { starts, text }: InlineTextProjection,
  pieces: readonly InlineTextPiece[],
  start: number,
  end: number,
): boolean {
  const atoms = new Map(
    pieces.flatMap((piece) =>
      piece.kind === "atom" && piece.word && piece.shown
        ? [[piece.from, piece.shown.trimStart().length] as const]
        : [],
    ),
  );
  if (atoms.size === 0) return true;
  let besides = "";
  let at = start;
  while (at < end) {
    const atom = atoms.get(starts[at] ?? -1);
    if (atom === undefined) besides += text[at++];
    else at += atom;
  }
  return SAYS.test(besides);
}
