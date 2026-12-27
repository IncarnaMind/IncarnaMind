/** A scripted model's recognition of title-shaped words that state no claim. */
export function plainHeading(text) {
  const line = String(text)
    .trim()
    .replace(/^(?:\d+\.|\d+(?:\.\d+)+\.?)\s+/, "");
  if (/^第[一二三四五六七八九十百\d]+[章节部篇]\s*[^。！？]*$/u.test(line)) return true;
  if (/^(?:ferry (?:notes|interviews)|渡轮访谈)$/iu.test(line)) return true;
  if (/\b(?:fell|rose|increased|decreased|is|are|was|were|will)\b/i.test(line)) return false;
  if (/\d/.test(line) && !/^table\s+\d+\b/i.test(line)) return false;
  if (/[.!?。！？]$/u.test(line)) return false;
  const words = line.match(/[\p{L}\p{N}]+/gu) ?? [];
  return (
    words.length > 0 &&
    words.every((word) =>
      /^(?:and|or|of|the|in|for|to|on|a|an|\d+)$/i.test(word) ? true : /^\p{Lu}/u.test(word),
    )
  );
}
