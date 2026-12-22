import type * as Y from "yjs";
import { isWallBlocked, type WallGate, withheldDocumentLabel } from "./wallGate";

export interface WallWording {
  withheldLabel: (folder: string) => string;
  deletedLabel: string;
  partsSeparator: string;
}

export const wallWording = (t: Parameters<typeof withheldDocumentLabel>[1]): WallWording => ({
  withheldLabel: (folder) => withheldDocumentLabel(folder, t),
  deletedLabel: t("checkRecord.documentDeleted"),
  partsSeparator: t("export.parts.separator"),
});

/**
 * What stands in for a Document chip's name where its Document may not be named; null when it may.
 * A chip that names no Document by id can't be judged, so its name is withheld too.
 */
export function withheldChipText(
  chip: Y.XmlElement,
  gate: WallGate,
  wording: Pick<WallWording, "withheldLabel"> & { deletedLabel?: string },
): string | null {
  if (gate.seesAllDocuments) return null;
  const documentId = chip.getAttribute("documentId") as unknown;
  if (typeof documentId !== "string" || documentId === "") return wording.withheldLabel("");
  const outcome = gate.checkId(documentId);
  if (!isWallBlocked(outcome)) return null;
  return outcome.goneUnderWall && outcome.walledFolder === null
    ? (wording.deletedLabel ?? wording.withheldLabel(""))
    : wording.withheldLabel(outcome.walledFolder ?? "");
}
