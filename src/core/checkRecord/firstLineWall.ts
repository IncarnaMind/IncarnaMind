import { gatedFigureText } from "../exports/figures";
import type { PlainTextOptions } from "../mindText";
import { enclosingWalledAnalysisTable } from "./analysisWall";
import type { WallGate } from "./wallGate";
import { type WallWording, withheldChipText } from "./wallWording";

export function walledFirstLineOptions(
  writing: WallWording & { gate: WallGate },
  allFigures = false,
): PlainTextOptions {
  return {
    figureText: (element) => gatedFigureText(element, writing, allFigures),
    withheldDocumentChip: (element) => withheldChipText(element, writing.gate, writing),
    withheldWhole: (element) => enclosingWalledAnalysisTable(element, writing.gate),
    withheldWholeLabel: writing.withheldLabel(""),
  };
}
