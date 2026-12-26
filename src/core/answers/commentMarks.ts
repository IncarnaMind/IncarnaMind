import type { UnitText } from "../../shared/units";

/** Marks where a comment starts inside a Passage given to a model, with its author if known (#76). */
export const commentMark = (author: string | null): string =>
  author ? `[comment by ${author.replace(/[\]\n]+/g, " ")}]` : "[comment]";

const headOf = (text: string) => text.trim().slice(0, 200);

/**
 * Adds `[comment by Author]` / `[comment]` before each comment block in `shown`, matching how
 * `withUnitMarks` places inner marks in built-in Passages, without adding lines so line numbers in
 * mirrored copies stay intact.
 */
export function withCommentMarks(shown: string, units: readonly UnitText[]): string {
  const marks: { head: string; mark: string }[] = [];
  for (const unit of units) {
    if (!unit.label?.comments?.length || !unit.anchors?.length) continue;
    for (const anchor of unit.anchors) {
      if (!anchor.target.startsWith("comment")) continue;
      const head = headOf(unit.text.slice(anchor.start, anchor.end));
      if (!head) continue;
      const comment = unit.label.comments.find((each) => each.target === anchor.target);
      marks.push({ head, mark: commentMark(comment?.author ?? null) });
    }
  }
  if (marks.length === 0) return shown;
  let marked = "";
  let from = 0;
  for (const { head, mark } of marks) {
    if (from === 0 && marked === "" && shown.startsWith(head)) {
      marked = `${mark} `;
      continue;
    }
    for (let at = shown.indexOf("\n\n", from); at >= 0; at = shown.indexOf("\n\n", at + 1)) {
      const rest = shown.slice(at + 2);
      const length = Math.min(rest.length, head.length);
      if (length > 0 && rest.slice(0, length) === head.slice(0, length)) {
        marked += `${shown.slice(from, at)}\n\n${mark} `;
        from = at + 2;
        break;
      }
    }
  }
  return marked + shown.slice(from);
}
