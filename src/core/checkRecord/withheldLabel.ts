import type { Translate } from "../../shared/locations";
import type { UnnamedSources } from "../api";
import type { WallGate } from "./wallGate";

/**
 * What a file, a copy or the check record says for a walled source Document: never its Folder's
 * name, which is the User's own.
 */
export const withheldDocumentLabel = (t: Translate): string => t("checkRecord.keptInsideUnnamed");

/** The same for the User's own screens and the User's own AI, which say which Folder. */
export const keptInsideLabel = (folder: string, t: Translate): string =>
  folder.trim() !== "" ? t("citation.reason.kept-inside", { folder }) : withheldDocumentLabel(t);

/** What a file's Saved line says of the sources `gate` left unnamed in it; nothing for none. */
export const unnamedSourcesOf = ({
  walled,
}: Pick<WallGate, "walled">): { unnamedSources?: UnnamedSources } =>
  walled.size === 0
    ? {}
    : {
        unnamedSources: {
          count: walled.size,
          folders: [...new Set(walled.values())].filter((name) => name.trim() !== "").sort(),
        },
      };
