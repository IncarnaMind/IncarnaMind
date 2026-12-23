import { useState } from "react";
import type { Document } from "../../../core/api";
import { files } from "../core";
import { errorMessage } from "../errors";
import { userFile } from "../fileInfo";
import { handedFileThere, isHandedFile, useHandedOnDisk } from "../handedOnDisk";
import { useT } from "../i18n";
import { type Said, saidInLine } from "../lineNames";

/**
 * Whether the viewer can hand the Document to another app: a web page's live address, a file of the
 * User's that is there, or an AI's own file while it holds the version shown (#5002).
 */
export const canOpenExternally = (document: Document, openable = true): boolean =>
  document.web !== null ||
  (openable &&
    document.fileStatus === "available" &&
    (userFile(document) || (isHandedFile(document) && handedFileThere(document))));

/** `canOpenExternally`, told again as an AI's own file is read again. */
export function useCanOpenExternally(document: Document): boolean {
  useHandedOnDisk((state) => state.byDocument[document.id]);
  return canOpenExternally(document);
}

/**
 * Opens the Document in its own app, as the sidebar's file menu does (a web page at its live
 * address), and keeps why it couldn't, until it is tried again.
 */
export function useOpenExternally(document: Document | undefined): {
  open(): void;
  problem: Said | null;
} {
  const t = useT();
  const [problem, setProblem] = useState<Said | null>(null);
  const open = () => {
    if (!document) return;
    setProblem(null);
    files.openDocumentExternally(document.id).catch((failure: unknown) => {
      setProblem(
        saidInLine(t, (t) =>
          t("viewer.file.openFailed", { name: document.name, reason: errorMessage(failure, t) }),
        ),
      );
    });
  };
  return { open, problem };
}
