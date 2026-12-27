import * as Y from "yjs";
import { translate } from "../../shared/i18n";
import type { OutsideWallGate } from "../answers/checks/outsideWall";
import { CALCULATED_FIGURE_NODE, CITATION_NODE, DOCUMENT_CHIP_NODE } from "../api";
import { analysisTableWalledFolder } from "../checkRecord/analysisWall";
import { withheldChipText, withheldFigureElement } from "../checkRecord/wallWording";
import { keptInsideLabel } from "../checkRecord/withheldLabel";
import type { Language } from "../language";
import type { Selection } from "../proposals/write";

export function editWallChanged(
  selection: Selection,
  reader: ((node: Y.XmlElement) => string | null) | undefined,
): boolean {
  if (!reader) return false;
  const matches = (node: Y.XmlElement, marker: string) => {
    const label = reader(node);
    return (
      label !== null &&
      !selection.withheld?.some((entry) => entry.marker === marker && entry.label === label)
    );
  };
  return (
    selection.segments.some(({ element }) => reader(element) !== null) ||
    selection.citedElements.some((node, index) => matches(node, `[${index + 1}]`)) ||
    selection.inlineSources?.some((node) => {
      const index = selection.figures.indexOf(node);
      return matches(node, index < 0 ? "" : `[=${index + 1}]`);
    }) === true
  );
}

export function editWallReader(gate: OutsideWallGate | null, language: Language) {
  if (!gate) return undefined;
  const label = (folder: string) =>
    keptInsideLabel(folder, (key, params) => translate(language, key, params));
  return (node: Y.XmlElement): string | null => {
    for (let at: unknown = node; at instanceof Y.XmlElement; at = at.parent) {
      if (at.nodeName !== "table") continue;
      const folder = analysisTableWalledFolder(at, gate);
      if (folder !== null) return label(folder);
    }
    if (node.nodeName === CITATION_NODE) {
      const id = node.getAttribute("documentId");
      const folder = typeof id === "string" ? gate.keptInside(id) : null;
      return folder === null ? null : label(folder);
    }
    if (node.nodeName === CALCULATED_FIGURE_NODE)
      return withheldFigureElement(node, gate, { withheldLabel: label });
    if (node.nodeName === DOCUMENT_CHIP_NODE)
      return withheldChipText(node, gate, { withheldLabel: label });
    return null;
  };
}
