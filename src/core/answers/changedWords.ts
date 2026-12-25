import type { ChangedQuote } from "../api";
import { diffSteps, splitWords } from "../proposals/diff";

const holdsWord = (token: string) => /[\p{L}\p{N}]/u.test(token);
export const wordCount = (text: string) => splitWords(text).filter(holdsWord).length;

type Segment = { same: string } | { removed: string; added: string };

/**
 * The words of `oldText` from `start` to `end` as `newText` has them: kept, removed and added, in
 * order.
 */
export function changedParts(
  oldText: string,
  newText: string,
  start: number,
  end: number,
): ChangedQuote["parts"] {
  const a = splitWords(oldText);
  const b = splitWords(newText);
  const steps = diffSteps(a, b);
  const segments: Segment[] = [];
  const keep = (text: string) => {
    const last = segments.at(-1);
    if (last && "same" in last) last.same += text;
    else if (text !== "") segments.push({ same: text });
  };
  const inQuote = (token: string, at: number) =>
    token.slice(Math.max(0, start - at), Math.max(0, Math.min(token.length, end - at)));
  let x = 0;
  let i = 0;
  let j = 0;
  for (let step = 0; step < steps.length; ) {
    if (steps[step] === "equal") {
      const token = a[i++] ?? "";
      j++;
      keep(inQuote(token, x));
      x += token.length;
      step++;
      continue;
    }
    const from = x;
    let removed = "";
    let added = "";
    for (; step < steps.length && steps[step] !== "equal"; step++) {
      if (steps[step] === "insert") {
        added += b[j++] ?? "";
        continue;
      }
      const token = a[i++] ?? "";
      removed += inQuote(token, x);
      x += token.length;
    }
    // Words put in where nothing was taken out belong to the quote only inside it.
    const touches = from === x ? start < from && from < end : from < end && x > start;
    if (touches) segments.push({ removed, added });
  }
  // Changes with only spaces and marks kept between them read as one: "sixty (60)" became
  // "forty-five (45)", not "sixty" became "forty-five" and "60" became "45".
  const joined: Segment[] = [];
  for (const [index, segment] of segments.entries()) {
    const before = joined.at(-1);
    const next = segments[index + 1];
    const between = "same" in segment && next && "removed" in next && !holdsWord(segment.same);
    const change = "same" in segment ? { removed: segment.same, added: segment.same } : segment;
    if (before && "removed" in before && (between || "removed" in segment)) {
      joined[joined.length - 1] = {
        removed: before.removed + change.removed,
        added: before.added + change.added,
      };
    } else joined.push(segment);
  }
  // A bracket or quotation mark against a change goes with it: "(60)", not "(60" and ")".
  for (const [index, segment] of joined.entries()) {
    const before = joined[index - 1];
    const after = joined[index + 1];
    if (!("removed" in segment)) continue;
    const lead =
      before && "same" in before ? (/[\p{Ps}\p{Pi}"]+$/u.exec(before.same)?.[0] ?? "") : "";
    const tail = after && "same" in after ? (/^[\p{Pe}\p{Pf}"]+/u.exec(after.same)?.[0] ?? "") : "";
    if (before && "same" in before)
      before.same = before.same.slice(0, before.same.length - lead.length);
    if (after && "same" in after) after.same = after.same.slice(tail.length);
    segment.removed = lead + segment.removed + tail;
    segment.added = lead + segment.added + tail;
  }
  const first = joined[0];
  const last = joined.at(-1);
  if (first && "same" in first) first.same = first.same.trimStart();
  if (last && "same" in last) last.same = last.same.trimEnd();
  return joined.flatMap((segment): ChangedQuote["parts"] =>
    "same" in segment
      ? segment.same === ""
        ? []
        : [{ kind: "same", text: segment.same }]
      : [
          ...(segment.removed ? [{ kind: "removed" as const, text: segment.removed }] : []),
          ...(segment.added ? [{ kind: "added" as const, text: segment.added }] : []),
        ],
  );
}
