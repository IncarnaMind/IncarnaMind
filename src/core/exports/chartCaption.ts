/**
 * A Chart's sources under it in a file (#2412): the Note numbers none of them, so a file names
 * each Document and its place in a plain caption, and they take no number. Each source is a
 * Citation, or a citation style's cluster of them.
 */
import type { Inline } from "../mindText";
import type { ExportLabels } from "./labels";

export type ChartSource = Extract<Inline, { kind: "citation" | "cite" }>;

/** What ends the list after its last source: nothing when that one ends a sentence already. */
function sourcesEnd(last: ChartSource, labels: ExportLabels): string {
  const words =
    last.kind === "citation"
      ? last.footnote.source + (last.footnote.unverified ? labels.unverified : "")
      : last.runs.map((each) => each.text).join("") + (last.unverified ? labels.unverified : "");
  return /[.。!?！？]$/.test(words.trim()) ? "" : labels.chartSourcesEnd;
}

/**
 * The caption's "Source: A, p. 1; B, p. 2." in a file's own markup, or "" when the Chart cites
 * nothing. `name` writes one source; `text` writes the caption's own words.
 */
export function chartSourcesCaption(
  sources: readonly Inline[],
  labels: ExportLabels,
  name: (source: ChartSource) => string,
  text: (words: string) => string,
): string {
  const listed = sources.filter(
    (each): each is ChartSource => each.kind === "citation" || each.kind === "cite",
  );
  const last = listed.at(-1);
  if (!last) return "";
  const end = sourcesEnd(last, labels);
  return (
    text(labels.chartSources) +
    listed.map(name).join(text(labels.chartSourcesSeparator)) +
    (end ? text(end) : "")
  );
}
