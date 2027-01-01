import type { Translate } from "../../../shared/locations";
import { shortLabelSnippet } from "../../../shared/naming";

/** Accessible name for a margin mark currently being fixed by an agent, including its sentence snippet. */
export function fixingClaimLabel(t: Translate, agent: string, sentence: string): string {
  const snippet = shortLabelSnippet(sentence);
  return snippet ? t("claim.fixing.sentence", { agent, snippet }) : t("claim.fixing", { agent });
}

export interface CommentRowSummary {
  id: string;
  author: string;
  text: string;
  resolved: boolean;
  quote: string | null;
}

/**
 * Distinct accessible labels for sibling rows in `CommentsList`: includes a short snippet of the
 * commented text (or notes that it was removed) and numbers any remaining identical rows.
 */
export function commentListRowLabels(
  rows: readonly CommentRowSummary[],
  t: Translate,
): ReadonlyMap<string, string> {
  const base = rows.map((row) => {
    const quote = row.quote ? shortLabelSnippet(row.quote) : "";
    const text = row.text.replace(/\s+/g, " ").trim();
    const label = quote
      ? t(row.resolved ? "comments.listRow.onTextResolved" : "comments.listRow.onText", {
          author: row.author,
          quote,
          text,
        })
      : t(row.resolved ? "comments.listRow.removedResolved" : "comments.listRow.removed", {
          author: row.author,
          text,
        });
    return { id: row.id, label };
  });
  const counts = new Map<string, number>();
  for (const each of base) counts.set(each.label, (counts.get(each.label) ?? 0) + 1);
  const seen = new Map<string, number>();
  const labels = new Map<string, string>();
  for (const each of base) {
    if ((counts.get(each.label) ?? 0) > 1) {
      const index = (seen.get(each.label) ?? 0) + 1;
      seen.set(each.label, index);
      labels.set(each.id, t("comments.listRow.numbered", { label: each.label, index }));
    } else {
      labels.set(each.id, each.label);
    }
  }
  return labels;
}
