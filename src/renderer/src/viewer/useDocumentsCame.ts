import { useEffect } from "react";
import type { CheckedItem } from "../fileCheckStore";
import { dismissItemOutcome, type FileCheckOutcome } from "../itemCheck";
import { useAppStore } from "../store";
import type { fileCheckProblem } from "./fileCheckProblem";

/** How many Documents a check that found none could read, by its outcome: kept while its file's tab is left. */
const readyThen = new WeakMap<FileCheckOutcome, number>();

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
  useEffect(() => {
    if (!waits || !outcome) return;
    const then = readyThen.get(outcome);
    if (then === undefined) readyThen.set(outcome, ready);
    else if (ready > then) dismissItemOutcome(item);
  }, [waits, outcome, ready, item]);
}
