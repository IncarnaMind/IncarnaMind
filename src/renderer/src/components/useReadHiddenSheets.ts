import { useT } from "../i18n";
import { useAppStore } from "../store";
import type { ProblemAction } from "./ProblemLine";

/** Reads a workbook's hidden sheets too; null for one that has none left out, or can't be read now. */
export function useReadHiddenSheets(documentId: string | null): ProblemAction | null {
  const t = useT();
  const readHiddenSheets = useAppStore((state) => state.readHiddenSheets);
  const leftOut = useAppStore((state) =>
    state.documents.some(
      (each) =>
        each.id === documentId &&
        each.kind === "xlsx" &&
        each.fileStatus === "available" &&
        each.status !== "queued" &&
        each.status !== "extracting" &&
        (each.unreadParts?.hiddenSheets.length ?? 0) > 0,
    ),
  );
  if (documentId === null || !leftOut) return null;
  return {
    label: t("documents.readHiddenSheets"),
    onClick: () => void readHiddenSheets(documentId),
  };
}
