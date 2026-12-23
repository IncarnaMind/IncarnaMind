/**
 * The line of a checked file its source was opened for (#5002): once the line reads otherwise, or
 * needs no look any more, the source stops showing what the check found.
 */
import { useMemo } from "react";
import { create } from "zustand";
import { type FileCheckMark, useFileCheck } from "../fileCheck";
import type { ViewerTarget } from "../store";

type Line = Pick<FileCheckMark, "text" | "row">;

interface OpenedFor {
  /** The checked file. */
  documentId: string;
  line: string;
  /** What the source was opened at. */
  quote: string | null;
}

const useOpenedFor = create<{ bySource: Readonly<Record<string, OpenedFor>> }>(() => ({
  bySource: {},
}));

const wordsOf = ({ row, text }: Line) => row ?? text;

export const sourceOpenedFor = (
  sourceId: string,
  documentId: string,
  line: Line,
  quote: string | null,
) =>
  useOpenedFor.setState(({ bySource }) => ({
    bySource: { ...bySource, [sourceId]: { documentId, line: wordsOf(line), quote } },
  }));

/** `target` as its viewer shows it: `settled` once the line it was opened for was put right. */
export function useSettledTarget(target: ViewerTarget): ViewerTarget {
  const opened = useOpenedFor(({ bySource }) => {
    const at = bySource[target.documentId];
    return at && target.citation && at.quote === (target.quote ?? null) ? at : null;
  });
  const file = useFileCheck(opened?.documentId ?? null, null);
  const settled =
    opened !== null &&
    file !== null &&
    !file.marks.some(
      (mark) =>
        wordsOf(mark) === opened.line &&
        (mark.state === "look" || mark.state === "contradicted" || mark.state === "checking"),
    );
  return useMemo(
    () =>
      settled && target.citation
        ? { ...target, citation: { ...target.citation, settled: true } }
        : target,
    [settled, target],
  );
}
