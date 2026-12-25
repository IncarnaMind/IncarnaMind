/**
 * A text with each space, whatever its kind, as the ordinary one, every character in its place.
 * Text pasted from Word or a web page holds no-break spaces (U+00A0), which nobody can tell from
 * ordinary ones, and a model quoting it writes ordinary ones (#5175).
 */
export const plainSpaces = (text: string): string => text.replace(/\p{Zs}/gu, " ");

/** `words` as `text` writes them first, whose spaces may be of another kind; as given where it doesn't hold them. */
export function wordsAsIn(text: string, words: string): string {
  const at = plainSpaces(text).indexOf(plainSpaces(words));
  return at < 0 ? words : text.slice(at, at + words.length);
}
