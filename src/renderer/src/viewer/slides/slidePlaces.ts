/**
 * Where a deck's check marks its sentences (#4972): in a drawn slide's text, its table, chart or
 * speaker notes, or an outline's lines. Worked out from the slides alone, so it can be tested.
 */
import type { SlideOutline } from "../../../../core/documents/formats/pptx";
import type { Item, SlideDrawing } from "../../../../core/documents/formats/pptxDrawing";
import type { TextPiece } from "../../../../shared/quoteMatch";
import { preparePieces } from "../../../../shared/quotePieces";
import type { FileCheckMark } from "../../fileCheck";
import type { QuoteRange } from "../quoteSteps";
import { childPath, notesKey, slidePieces } from "./pieces";
import { shownStrings } from "./slideStrings";

export interface SlideCheckPlace {
  slide: number;
  /** `slide`: where its words aren't found, the slide itself. */
  where: "text" | "notes" | "chart" | "slide";
  /** A chart's path among the slide's items (`pieces.ts`). */
  chart?: string;
}

export interface SlideCheckRanges {
  /** In a drawn slide's runs, or an outline's lines, by key. */
  text: ReadonlyMap<string, QuoteRange[]>;
  notes: ReadonlyMap<string, QuoteRange[]>;
  /** Its results, in the file's order. */
  marks: readonly { mark: FileCheckMark; place: SlideCheckPlace }[];
}

interface Piece extends TextPiece {
  key: string;
  in: "text" | "table" | "notes";
}

const piecesOf = (outline: SlideOutline, drawing: SlideDrawing | null): Piece[] =>
  drawing
    ? [
        ...slidePieces(drawing).map(
          (piece): Piece => ({ ...piece, in: piece.key.includes("/") ? "table" : "text" }),
        ),
        ...outline.notes.map(
          (text, index): Piece => ({ key: notesKey(index), text, breakAfter: true, in: "notes" }),
        ),
      ]
    : shownStrings(outline)
        .filter((each) => each.text)
        .map(({ id, text }) => ({
          key: id,
          text,
          breakAfter: true,
          in: id.startsWith("table") ? "table" : "text",
        }));

/** The path of the chart that holds `text` among its figures; the only chart, where none says so. */
function chartWith(items: readonly Item[], text: string): string | undefined {
  const charts: { path: string; lines: string }[] = [];
  const walk = (each: readonly Item[], prefix: string | null) => {
    for (const [index, item] of each.entries()) {
      const path = prefix === null ? String(index) : childPath(prefix, index);
      if (item.kind === "chart") charts.push({ path, lines: item.lines.join("\n") });
      if (item.kind === "group") walk(item.children, path);
    }
  };
  walk(items, null);
  return (charts.find(({ lines }) => lines.includes(text)) ?? charts[0])?.path;
}

/** Where each of `marks`, one slide's results, stands on it. */
export function slideCheckRanges(
  outline: SlideOutline,
  drawing: SlideDrawing | null,
  marks: readonly FileCheckMark[],
): SlideCheckRanges {
  const text = new Map<string, QuoteRange[]>();
  const notes = new Map<string, QuoteRange[]>();
  const pieces = piecesOf(outline, drawing);
  const places = new Map<string, SlideCheckPlace>();
  const taken = new Map<Piece, { start: number; end: number }[]>();
  // A table's row goes by its first cell's words, which may also stand elsewhere on the slide; so
  // each kind is looked for in its own place first, and a line read twice takes one place each.
  const look = (wanted: readonly FileCheckMark[], among: readonly Piece[]) => {
    const left = wanted.filter((mark) => !places.has(mark.checkId));
    if (left.length === 0 || among.length === 0) return;
    const prepared = preparePieces(among);
    const free = (ranges: readonly { piece: number; start: number; end: number }[]) =>
      ranges.every(
        ({ piece, start, end }) =>
          !(taken.get(among[piece] as Piece) ?? []).some(
            (each) => start < each.end && each.start < end,
          ),
      );
    for (const mark of left) {
      // A table's row stands for one result: its figures are washed with its first cell's words.
      const row = mark.row?.split(" · ").join(" | ");
      const found =
        (row === undefined ? null : prepared.find(row, free)) ?? prepared.find(mark.text, free);
      if (!found || found.length === 0 || !free(found)) continue;
      for (const { piece: index, start, end } of found) {
        const piece = among[index] as Piece;
        taken.set(piece, [...(taken.get(piece) ?? []), { start, end }]);
        const into = piece.in === "notes" ? notes : text;
        const check = { id: mark.checkId, wash: mark.wash, of: piece.text };
        into.set(piece.key, [...(into.get(piece.key) ?? []), { start, end, check }]);
      }
      places.set(mark.checkId, {
        slide: outline.number,
        where: (among[found[0]?.piece ?? 0] as Piece).in === "notes" ? "notes" : "text",
      });
    }
  };
  const rows = marks.filter((mark) => mark.row !== undefined);
  const lines = marks.filter((mark) => mark.row === undefined);
  const onSlide = pieces.filter((piece) => piece.in !== "notes");
  look(
    rows,
    pieces.filter((piece) => piece.in === "table"),
  );
  look(
    lines,
    pieces.filter((piece) => piece.in === "text"),
  );
  look(marks, onSlide);
  look(
    marks,
    pieces.filter((piece) => piece.in === "notes"),
  );
  return {
    text,
    notes,
    marks: marks.map((mark) => {
      const place = places.get(mark.checkId);
      if (place) return { mark, place };
      const chart = drawing ? chartWith(drawing.items, mark.text) : undefined;
      return {
        mark,
        place: {
          slide: outline.number,
          where: chart === undefined ? "slide" : "chart",
          ...(chart !== undefined && { chart }),
        },
      };
    }),
  };
}

/** `ranges` with the check's beside them, for a text drawn with both. */
export function withCheckRanges(
  ranges: ReadonlyMap<string, QuoteRange[]> | null,
  checks: ReadonlyMap<string, QuoteRange[]> | undefined,
): ReadonlyMap<string, QuoteRange[]> | null {
  if (!checks || checks.size === 0) return ranges;
  if (!ranges || ranges.size === 0) return checks;
  const both = new Map(ranges);
  for (const [key, each] of checks) both.set(key, [...(both.get(key) ?? []), ...each]);
  return both;
}
