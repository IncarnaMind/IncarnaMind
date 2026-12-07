/**
 * Markdown as plain text, for an index, an excerpt or a card's first words: its Citation
 * markers and the Markdown around words taken out, its lines joined by spaces.
 */
export function plainText(markdown: string): string {
  return markdown
    .replace(/[ \t]?\[\^\d{1,4}\]/g, "")
    .split(/\r?\n/)
    .map((line) =>
      line
        .replace(/^\s*(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+|```\S*|\$\$)/, "")
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
        .replace(/\*\*|__|~~|`/g, ""),
    )
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}
