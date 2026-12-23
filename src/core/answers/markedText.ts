import type { Marks } from "../mindText";
import { readRaised } from "../raisedDigits";

/** A run of a Note's words as Markdown shows it, a raised digit still raised (#5037). */
export function markedText(text: string, marks: Marks): string {
  if (marks.code) return `\`${text}\``;
  let marked = readRaised(text, marks.vertical);
  if (marks.bold) marked = `**${marked}**`;
  if (marks.italic) marked = `*${marked}*`;
  if (marks.strike) marked = `~~${marked}~~`;
  if (marks.link) marked = `[${marked}](${marks.link})`;
  return marked;
}
