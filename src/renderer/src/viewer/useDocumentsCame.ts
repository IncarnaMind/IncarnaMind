import { useEffect, useRef } from "react";
import type { CheckedItem } from "../fileCheckStore";
import { dismissItemOutcome, type FileCheckOutcome } from "../itemCheck";
import { useAppStore } from "../store";
import type { fileCheckProblem } from "./fileCheckProblem";

/** Forgets that a check found nothing to check against once a Document it can read has come in (#5152). */
export function useDocumentsCame(
  item: CheckedItem,
  outcome: FileCheckOutcome | undefined,
  problem: ReturnType<typeof fileCheckProblem>,
): void {
  const waits = problem?.next === "add-documents";
  const folderId = problem?.folderId ?? null;
  const ready = useAppStore((state) => {
    if (!waits) return 0;
    const filed =
      folderId === null
        ? null
        : new Set(
            state.library?.assignments.flatMap((each) =>
              each.groupId === folderId ? [each.documentId] : [],
            ),
          );
    return state.documents.filter(
      (each) => each.status === "ready" && (filed === null || filed.has(each.id)),
    ).length;
  });
  const found = useRef<{ outcome: FileCheckOutcome; ready: number } | null>(null);
  useEffect(() => {
    if (!waits || !outcome) return;
    if (found.current?.outcome !== outcome) found.current = { outcome, ready };
    else if (ready > found.current.ready) dismissItemOutcome(item);
  }, [waits, outcome, ready, item]);
}
