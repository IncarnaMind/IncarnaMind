/**
 * The line of a checked file its source was opened for (#5002): once the line reads otherwise, or
 * needs no look any more, the source stops showing what the check found.
 */
import { useMemo } from "react";
import { create } from "zustand";
import { type FileCheckMark, useFileCheck } from "../fileCheck";
import type { ViewerTarget } from "../store";

type Line = Pick<FileCheckMark, "text" | "row">;

export interface CheckedLine {
  /** The checked file. */
  documentId: string;
  line: string;
}

interface OpenedFor extends CheckedLine {
  /** What the source was opened at. */
  quote: string | null;
}

const useOpenedFor = create<{ bySource: Readonly<Record<string, OpenedFor>> }>(() => ({
  bySource: {},
}));

const wordsOf = ({ row, text }: Line) => row ?? text;

export const checkedLine = (documentId: string, line: Line): CheckedLine => ({
  documentId,
  line: wordsOf(line),
});

/** A source is opened at a Citation: for that line of a checked file, or for none. */
export const sourceOpened = (sourceId: string, line: CheckedLine | null, quote: string | null) =>
  useOpenedFor.setState(({ bySource }) => {
    const { [sourceId]: _, ...others } = bySource;
    return { bySource: line ? { ...others, [sourceId]: { ...line, quote } } : others };
  });

const openedAt = (
  bySource: Readonly<Record<string, OpenedFor>>,
  target: Pick<ViewerTarget, "documentId" | "quote">,
): OpenedFor | null => {
  const at = bySource[target.documentId];
  return at && at.quote === (target.quote ?? null) ? at : null;
};

/** The line the source in view was opened for, to open another version of it for the same one. */
export const lineOpenedFor = (target: Pick<ViewerTarget, "documentId" | "quote">) =>
  openedAt(useOpenedFor.getState().bySource, target);

/** `target` as its viewer shows it: `settled` once the line it was opened for was put right. */
export function useSettledTarget(target: ViewerTarget): ViewerTarget {
  const opened = useOpenedFor(({ bySource }) =>
    target.citation ? openedAt(bySource, target) : null,
  );
  const file = useFileCheck(opened?.documentId ?? null, null);
  const settled =
    opened !== null &&
    file !== null &&
    !file.marks.some(
      (mark) =>
        wordsOf(mark) === opened.line &&
        (mark.state === "look" ||
          mark.state === "contradicted" ||
          mark.state === "checking" ||
          mark.state === "recheck"),
    );
  return useMemo(
    () =>
      settled && target.citation
        ? { ...target, citation: { ...target.citation, settled: true } }
        : target,
    [settled, target],
  );
}
