import type { RecordCiteResult } from "../../api";

export function recordClaimFacts(
  claim: string,
  results: readonly Pick<RecordCiteResult, "from" | "to">[],
): string {
  const ranges = results
    .flatMap(({ from, to }) =>
      typeof from === "number" && typeof to === "number" ? [{ from, to }] : [],
    )
    .sort((left, right) => right.from - left.from);
  let text = claim;
  for (const range of ranges) text = `${text.slice(0, range.from)}${text.slice(range.to)}`;
  return text
    .replace(/\s+/g, " ")
    .replace(/\([\s;,]*\)/g, "")
    .replace(/\s+([.,;:!?])/g, "$1")
    .replace(/([.;,])(?:[.;,])+/g, "$1")
    .trim();
}
