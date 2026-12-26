/**
 * A text with each space that reads as an ordinary one written as one, every character in its
 * place. Text pasted from Word or a web page holds no-break spaces (U+00A0), which nobody can tell
 * from ordinary ones, and a model quoting it writes ordinary ones (#5175). The full-width space
 * (U+3000) stays: it is twice as wide, and Chinese text indents a paragraph and parts names with it.
 */
export const plainSpaces = (text: string): string =>
  text.replace(/[\u00a0\u1680\u2000-\u200a\u202f\u205f]/g, " ");

/** `words` as `text` writes them first, whose spaces may be of another kind; as given where it doesn't hold them. */
export function wordsAsIn(text: string, words: string): string {
  const at = plainSpaces(text).indexOf(plainSpaces(words));
  return at < 0 ? words : text.slice(at, at + words.length);
}
