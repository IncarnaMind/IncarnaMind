import { InvalidInputError } from "../errors";
import type { DeckChange, DeckPlaceKind } from "./proposalTypes";
import type { ReadDeckResult } from "./readDeck";

function formatSeriesValues(values: readonly (number | null)[]): string {
  return values.map((v) => (v === null ? "—" : String(v))).join(", ");
}

interface TargetInfo {
  placeKind: DeckPlaceKind;
  shapeLabel: string;
  seriesName?: string;
  seriesIndex?: number;
  cell?: { row: number; column: number };
  text: string;
  fingerprint: string;
}

/** Captures a structured snapshot and fingerprint of a target on a read deck structure. */
export function inspectTarget(structure: ReadDeckResult, change: DeckChange): TargetInfo {
  const slide = structure.slides.find((each) => each.slide === change.slide);
  if (!slide) {
    throw new InvalidInputError({ key: "error.deck.proposalInvalid" });
  }
  if (change.kind === "notes") {
    const text = slide.notes.join("\n");
    return {
      placeKind: "notes",
      shapeLabel: "",
      text,
      fingerprint: JSON.stringify({ kind: "notes", slide: change.slide, notes: slide.notes }),
    };
  }
  const shape = slide.shapes.find((each) => each.shapeId === change.shape);
  if (!shape) {
    throw new InvalidInputError({ key: "error.deck.proposalInvalid" });
  }
  if (change.kind === "text") {
    if (shape.kind !== "text") {
      throw new InvalidInputError({ key: "error.deck.proposalInvalid" });
    }
    const paragraphs = shape.paragraphs ?? [];
    return {
      placeKind: shape.placeKind,
      shapeLabel: shape.displayLabel,
      text: paragraphs.join("\n"),
      fingerprint: JSON.stringify({
        kind: "text",
        slide: change.slide,
        shape: change.shape,
        box: shape.box,
        autofit: shape.autofit,
        fontScale: shape.fontScale,
        lineReduction: shape.lineReduction,
        paragraphs,
        citations: shape.citations ?? [],
      }),
    };
  }
  if (change.kind === "cell") {
    if (shape.kind !== "table") {
      throw new InvalidInputError({ key: "error.deck.proposalInvalid" });
    }
    const row = shape.rows?.[change.row];
    if (!row || change.column < 0 || change.column >= row.length) {
      throw new InvalidInputError({ key: "error.deck.proposalInvalid" });
    }
    const value = row[change.column] ?? "";
    return {
      placeKind: "table",
      shapeLabel: shape.displayLabel,
      cell: { row: change.row + 1, column: change.column + 1 },
      text: value,
      fingerprint: JSON.stringify({
        kind: "cell",
        slide: change.slide,
        shape: change.shape,
        row: change.row,
        column: change.column,
        value,
        citations: (shape.citations ?? []).filter(
          (each) => each.row === change.row && each.column === change.column,
        ),
      }),
    };
  }
  if (change.kind === "box") {
    const b = shape.box;
    return {
      placeKind: shape.placeKind,
      shapeLabel: shape.displayLabel,
      text: `${b.x}, ${b.y}, ${b.w}×${b.h}`,
      fingerprint: JSON.stringify({
        kind: "box",
        slide: change.slide,
        shape: change.shape,
        box: b,
      }),
    };
  }
  if (shape.kind !== "chart") {
    throw new InvalidInputError({ key: "error.deck.proposalInvalid" });
  }
  const seriesList = shape.series ?? [];
  const chosen =
    typeof change.series === "number"
      ? seriesList[change.series]
      : (seriesList.find((each) => each.name === change.series) ??
        seriesList.find(
          (each) => each.name?.toLowerCase() === String(change.series).toLowerCase(),
        ));
  if (!chosen) {
    throw new InvalidInputError({ key: "error.deck.proposalInvalid" });
  }
  return {
    placeKind: "chart",
    shapeLabel: shape.displayLabel,
    ...(chosen.name ? { seriesName: chosen.name } : {}),
    seriesIndex: chosen.index + 1,
    text: formatSeriesValues(chosen.values),
    fingerprint: JSON.stringify({
      kind: "chartSeries",
      slide: change.slide,
      shape: change.shape,
      series: chosen.index,
      categories: chosen.categories,
      formula: chosen.formula ?? null,
      values: chosen.values,
      citations: (shape.citations ?? []).filter((each) => each.seriesIndex === chosen.index),
    }),
  };
}
