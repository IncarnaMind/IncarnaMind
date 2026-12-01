/**
 * Characters that draw nothing, or move the text around them: controls, zero-width and other
 * format characters, the marks that turn text right to left, the line and paragraph separators
 * (U+2028, U+2029), which break a line where no line starts, and the fillers and the blank braille
 * pattern (U+2800), which are not spaces yet draw as one. A value could hide or reorder what it
 * does with them.
 */
const UNSEEN =
  /(?![\n\t])\p{Cc}|\p{Cf}|\p{Zl}|\p{Zp}|\p{Variation_Selector}|[\u115F\u1160\u2800\u3164\uFFA0]/gu;

/** Spaces other than the plain one, as U+00A0 or U+3000, each of which can pass for it. */
const OTHER_SPACES = /(?! )\p{Zs}/gu;

const codeOf = (unseen: string) =>
  `⟨U+${(unseen.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}⟩`;

/** A value with each character that draws nothing shown as its code, as ⟨U+202E⟩. */
export const visible = (value: string) => value.replace(UNSEEN, codeOf);

/**
 * What the AI would run, write or open, as its card's box shows it (#3942): as `visible`, and each
 * space but the plain one as its code too, since the User judges it by what it says exactly. Text
 * a file holds keeps its spaces: `visible` alone.
 */
export const visibleExactly = (value: string) => visible(value).replace(OTHER_SPACES, codeOf);
