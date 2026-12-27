import type { ShownChange } from "../shownChanges";

/** Text that reads like a change's mark, escaped: only the reader writes "[deleted by …" or "[waiting change". */
export const notAMark = (text: string) =>
  text.replace(/\[(?=\s*(?:(?:inserted|deleted) by\b|waiting change\b))/gi, "\\[");

/** The longest author name a change's mark shows: the file says what it likes. */
const AUTHOR_LENGTH = 80;

/**
 * Who made a change and when, for the model: "deleted by Priya Nair, 2026-10-02"; one of
 * IncarnaMind's own, which names no one, as waiting: "waiting change, adds".
 */
export function changeWords({ kind, pending }: ShownChange): string {
  if (pending.by === undefined) return `waiting change, ${kind === "insert" ? "adds" : "removes"}`;
  const day = /^\d{4}-\d{2}-\d{2}/.exec(pending.at ?? "")?.[0];
  // A name can't close the mark, or open another.
  const author = (pending.by ?? "")
    .replace(/[[\]\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return `${kind === "insert" ? "inserted" : "deleted"} by ${author.slice(0, AUTHOR_LENGTH) || "someone"}${day ? `, ${day}` : ""}`;
}
