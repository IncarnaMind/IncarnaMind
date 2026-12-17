import type { CSSProperties, ReactNode } from "react";
import type { TextRun } from "../../../core/documents/formats/sheetLayout";
import type { FontStyle } from "../../../core/documents/formats/xlsxStyles";
import { fontCss } from "./sheetGeometry";

/** A cell's text as drawn: its runs of fonts, the repeated fill of a "fill" cell, or turned. */
export function CellText({
  text,
  fill,
  runs,
  rotation,
  font,
}: {
  text: string;
  fill: number | undefined;
  runs: TextRun[] | undefined;
  rotation: number | undefined;
  font: FontStyle;
}) {
  let content: ReactNode = text;
  if (runs) {
    content = runs.map((run, index) => {
      const style = run.font ? fontCss({ ...run.font, size: run.font.size ?? font.size }) : {};
      return (
        // biome-ignore lint/suspicious/noArrayIndexKey: runs never reorder
        <span key={index} style={style}>
          {run.text}
        </span>
      );
    });
  } else if (fill !== undefined) {
    return (
      <span className="viewer-cell-fill">
        <span>{text.slice(0, fill)}</span>
        <span>{text.slice(fill)}</span>
      </span>
    );
  }
  if (!rotation) return <span className="viewer-cell-text">{content}</span>;
  const turned: CSSProperties =
    rotation === 255
      ? { writingMode: "vertical-rl", textOrientation: "upright" }
      : rotation === 90
        ? { writingMode: "vertical-rl", transform: "rotate(180deg)" }
        : rotation === 180
          ? { writingMode: "vertical-rl" }
          : {
              display: "inline-block",
              transform: `rotate(${rotation <= 90 ? -rotation : rotation - 90}deg)`,
            };
  return (
    <span className="viewer-cell-text" style={turned}>
      {content}
    </span>
  );
}
