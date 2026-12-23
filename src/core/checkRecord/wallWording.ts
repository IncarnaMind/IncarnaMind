import type * as Y from "yjs";
import type { Translate } from "../../shared/locations";
import { isWallBlocked, type WallGate } from "./wallGate";
import { keptInsideLabel, withheldDocumentLabel } from "./withheldLabel";

export interface WallWording {
  withheldLabel: (folder: string) => string;
  deletedLabel: string;
  partsSeparator: string;
}

export const wallWording = (t: Translate): WallWording => ({
  withheldLabel: () => withheldDocumentLabel(t),
  deletedLabel: t("checkRecord.documentDeleted"),
  partsSeparator: t("export.parts.separator"),
});

/** `wallWording` for the User's own AI, which is told which Folder keeps a Document inside it. */
export const agentWallWording = (t: Translate): WallWording => ({
  ...wallWording(t),
  withheldLabel: (folder) => keptInsideLabel(folder, t),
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
