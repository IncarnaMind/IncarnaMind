import type { CheckRecord } from "./index";

/** How many lines have no result: never asked about, or not settled when they were. */
export const linesNotChecked = ({
  notChecked,
  sentences,
}: Pick<CheckRecord, "notChecked" | "sentences">): number =>
  notChecked + sentences.filter(({ row }) => row === "toCheck" || row === "cantCheck").length;

/** The ones a Word copy's own comments don't tell of: a line to check again has its comment. */
export function linesWithoutComment({ notChecked, sentences }: CheckRecord): number {
  if (sentences.length === 0) return 0;
  return linesNotChecked({
    notChecked,
    sentences: sentences.filter(({ result }) => result !== "needsRecheck" && result !== "changed"),
  });
}
