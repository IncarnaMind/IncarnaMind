/** Non-CJK letter or digit: emphasis delimiters inside such words stay as literal text (#4872). */
const INTRA_WORD = /^(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])[\p{L}\p{N}])$/u;

function stripEmphasis(text: string, mark: "*" | "_"): string {
  if (!text.includes(mark)) return text;
  const chars = [...text];
  const drop = new Set<number>();
  let openAt = -1;
  for (let i = 0; i < chars.length; i++) {
    if (chars[i] !== mark) continue;
    const prev = chars[i - 1] ?? "";
    const next = chars[i + 1] ?? "";
    const canOpen = next !== "" && !/\s/.test(next) && next !== mark && !INTRA_WORD.test(prev);
    const canClose = prev !== "" && !/\s/.test(prev) && prev !== mark && !INTRA_WORD.test(next);
    if (openAt === -1) {
      if (canOpen) openAt = i;
    } else if (canClose && i > openAt + 1) {
      drop.add(openAt);
      drop.add(i);
      openAt = -1;
    } else if (canOpen && !canClose) {
      openAt = i;
    }
  }
  if (drop.size === 0) return text;
  return chars.filter((_, index) => !drop.has(index)).join("");
}

function stripInlineMarkdown(line: string): string {
  const withoutLinks = line.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1");
  return withoutLinks
    .split(/(`[^`]+`)/g)
    .map((part, index) => {
      if (index % 2 === 1) return part.slice(1, -1);
      const plain = part.replace(/\*\*|__|~~|`/g, "");
      return stripEmphasis(stripEmphasis(plain, "*"), "_");
    })
    .join("");
}

/**
 * Markdown as plain text, for an index, an excerpt or a card's first words: its Citation
 * markers and the Markdown around words taken out, its lines joined by spaces.
 */
export function plainText(markdown: string): string {
  return markdown
    .replace(/[ \t]?\[\^\d{1,4}\]/g, "")
    .split(/\r?\n/)
    .map((line) =>
      stripInlineMarkdown(
        line.replace(/^\s*(?:>\s?)*(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|```\S*|\$\$)?/, ""),
      ),
    )
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}
