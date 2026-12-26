import { useMemo } from "react";
import { useAppStore } from "./store";

/** Reads otherwise once any Document has another version, came or went: what a check rests on may have. */
export function useDocumentVersions(): string {
  const documents = useAppStore((state) => state.documents);
  return useMemo(
    () =>
      documents
        .map(({ id, contentHash, notCited }) => `${id}:${contentHash ?? ""}:${notCited ? 1 : 0}`)
        .join("|"),
    [documents],
  );
}
