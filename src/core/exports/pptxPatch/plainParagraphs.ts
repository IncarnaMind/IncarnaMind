/** A text body's paragraphs given as plain words, as the edit that leaves the rest of them alone. */
import { child, elements, local, type XmlElement } from "../../documents/formats/xml";
import { pairedParagraphs } from "./paragraphPairs";
import type { EditedParagraph, EditedRun } from "./shapeEdit";

const PIECE_NAMES = new Set(["r", "br", "fld"]);

interface ExistingPiece {
  at: number;
  kind: "r" | "br" | "fld";
  text: string;
}

function piecesOfParagraph(paragraph: XmlElement): ExistingPiece[] {
  const pieces = elements(paragraph).filter((each) => PIECE_NAMES.has(local(each.name)));
  return pieces.map((piece, at) => {
    const kind = local(piece.name) as "r" | "br" | "fld";
    if (kind === "br") return { at, kind, text: "\n" };
    const t = child(piece, "t");
    const text = t ? t.children.filter((each) => typeof each === "string").join("") : "";
    return { at, kind, text };
  });
}

export function paragraphsOfTxBody(txBody: XmlElement | undefined): ExistingPiece[][] {
  if (!txBody) return [];
  return elements(txBody)
    .filter((each) => local(each.name) === "p")
    .map(piecesOfParagraph);
}

function splitLinesWithSource(text: string, source: EditedRun["source"]): EditedRun[] {
  if (text === "") return [];
  const lines = text.split("\n");
  const out: EditedRun[] = [];
  for (const [lineIdx, line] of lines.entries()) {
    if (lineIdx > 0) out.push({ source: null, text: "\n" });
    if (line !== "") out.push({ source, text: line });
  }
  return out;
}

/** A paragraph the change adds, looking as the one it stands beside. */
function addedParagraph(
  existing: readonly ExistingPiece[][],
  beside: number | null,
  text: string,
): EditedParagraph {
  const pieces = beside === null ? [] : (existing[beside] ?? []);
  const run = pieces.find((piece) => piece.kind === "r");
  const source = beside !== null && run ? { paragraph: beside, run: run.at } : null;
  return { source: beside, runs: splitLinesWithSource(text, source) };
}

function splitLengths(
  oldText: string,
  newText: string,
  spans: readonly { piece: ExistingPiece; start: number; end: number }[],
): { prefixLen: number; suffixLen: number } {
  const minLen = Math.min(oldText.length, newText.length);
  let maxPrefix = 0;
  while (maxPrefix < minLen && oldText[maxPrefix] === newText[maxPrefix]) maxPrefix += 1;
  let maxSuffix = 0;
  while (
    maxSuffix < minLen &&
    oldText[oldText.length - 1 - maxSuffix] === newText[newText.length - 1 - maxSuffix]
  ) {
    maxSuffix += 1;
  }
  if (maxPrefix + maxSuffix <= minLen) return { prefixLen: maxPrefix, suffixLen: maxSuffix };

  const boundaries = new Set<number>([0, oldText.length]);
  for (const span of spans) boundaries.add(span.end);
  const delta = oldText.length - minLen;
  let best = maxPrefix;
  let bestScore = -1;
  for (let p = minLen - maxSuffix; p <= maxPrefix; p += 1) {
    const start = p;
    const end = p + delta;
    const keepsSpecial = spans.every(
      (span) => span.piece.kind === "r" || span.end <= start || span.start >= end,
    );
    const hits = (boundaries.has(start) ? 1 : 0) + (boundaries.has(end) ? 1 : 0);
    const score = (keepsSpecial ? 10 : 0) + hits;
    if (score >= bestScore) {
      bestScore = score;
      best = p;
    }
  }
  return { prefixLen: best, suffixLen: minLen - best };
}

/**
 * Maps proposed plain paragraphs onto existing XML runs, fields, and line breaks (#149 M2):
 * - Unchanged paragraphs keep every piece's source verbatim so `writtenInPlace` keeps their XML byte-for-byte.
 * - Changed paragraphs keep untouched prefix/suffix pieces (bold, links, slide-number fields, line breaks)
 *   and place the edited middle inside the run where the change begins.
 */
export function editedParagraphsFor(
  existing: readonly ExistingPiece[][],
  paragraphs: readonly string[],
): EditedParagraph[] {
  const list = paragraphs.length > 0 ? paragraphs : [""];
  const pairs = pairedParagraphs(
    existing.map((pieces) => pieces.map((piece) => piece.text).join("")),
    list,
  );
  return list.map((newText, at) => {
    const index = pairs[at] ?? null;
    if (index === null) {
      const like =
        pairs.slice(0, at).findLast((each) => each !== null) ?? pairs.find(Number.isInteger);
      return addedParagraph(existing, like ?? null, newText);
    }
    const existingPieces = existing[index] ?? [];

    const shown = existingPieces.filter((piece) => piece.text !== "");
    const oldText = shown.map((piece) => piece.text).join("");
    if (newText === oldText) {
      return {
        source: index,
        runs:
          shown.length > 0
            ? shown.map((piece) => ({
                source: { paragraph: index, run: piece.at },
                text: piece.text,
              }))
            : [
                {
                  source: existingPieces[0]
                    ? { paragraph: index, run: existingPieces[0].at }
                    : null,
                  text: "",
                },
              ],
      };
    }

    const spans: Array<{ piece: ExistingPiece; start: number; end: number }> = [];
    let offset = 0;
    for (const piece of shown) {
      spans.push({ piece, start: offset, end: offset + piece.text.length });
      offset += piece.text.length;
    }

    const { prefixLen, suffixLen } = splitLengths(oldText, newText, spans);
    const oldMidStart = prefixLen;
    const oldMidEnd = oldText.length - suffixLen;
    const newMid = newText.slice(prefixLen, newText.length - suffixLen);

    // Fast path: edit falls strictly inside a single regular run (no newlines added) -> keep in-place!
    if (!newMid.includes("\n")) {
      const targetSpan = spans.find(
        (span) => span.piece.kind === "r" && oldMidStart >= span.start && oldMidEnd <= span.end,
      );
      if (targetSpan) {
        const updatedText =
          targetSpan.piece.text.slice(0, oldMidStart - targetSpan.start) +
          newMid +
          targetSpan.piece.text.slice(oldMidEnd - targetSpan.start);
        if (updatedText !== "") {
          return {
            source: index,
            runs: spans.map((span) => ({
              source: { paragraph: index, run: span.piece.at },
              text: span === targetSpan ? updatedText : span.piece.text,
            })),
          };
        }
      }
    }

    // General path: emit untouched prefix pieces, edited middle on nearest regular run, then untouched suffix pieces.
    const runs: EditedRun[] = [];
    let midRunSource: EditedRun["source"] = null;
    for (const span of spans) {
      if (span.end <= oldMidStart) {
        runs.push({ source: { paragraph: index, run: span.piece.at }, text: span.piece.text });
        if (span.piece.kind === "r") midRunSource = { paragraph: index, run: span.piece.at };
      } else if (span.start < oldMidStart) {
        const keep = span.piece.text.slice(0, oldMidStart - span.start);
        if (keep !== "") {
          runs.push({ source: { paragraph: index, run: span.piece.at }, text: keep });
        }
        if (span.piece.kind === "r") midRunSource = { paragraph: index, run: span.piece.at };
      }
    }
    if (!midRunSource) {
      const overlapping = spans.find(
        (span) => span.piece.kind === "r" && span.end > oldMidStart && span.start <= oldMidEnd,
      );
      const fallback = existingPieces.find((piece) => piece.kind === "r");
      const chosen = overlapping?.piece ?? fallback;
      midRunSource = chosen ? { paragraph: index, run: chosen.at } : null;
    }
    if (newMid !== "") {
      runs.push(...splitLinesWithSource(newMid, midRunSource));
    }
    for (const span of spans) {
      if (span.start >= oldMidEnd) {
        runs.push({ source: { paragraph: index, run: span.piece.at }, text: span.piece.text });
      } else if (span.end > oldMidEnd) {
        const keep = span.piece.text.slice(oldMidEnd - span.start);
        if (keep !== "") {
          runs.push({ source: { paragraph: index, run: span.piece.at }, text: keep });
        }
      }
    }
    return {
      source: index,
      runs: runs.length > 0 ? runs : [{ source: midRunSource, text: "" }],
    };
  });
}
