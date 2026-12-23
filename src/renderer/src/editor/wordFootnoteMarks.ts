/** What marks the visible "[n]" to other apps, as comments until `wordFootnoteHtml` writes Word's own. */
export const FALLBACK_START = "[if !supportFootnotes]";
export const FALLBACK_END = "[endif]";

/**
 * Clipboard HTML with the fallback markers written as Word's conditional blocks,
 * `<![if !supportFootnotes]>…<![endif]>`, which Word skips and every other app shows. A DOM
 * serializer can only write them as comments, so this runs on the HTML string.
 */
export const wordFootnoteHtml = (html: string): string =>
  html
    .replaceAll(`<!--${FALLBACK_START}-->`, `<!${FALLBACK_START}>`)
    .replaceAll(`<!--${FALLBACK_END}-->`, `<!${FALLBACK_END}>`);

/** `wordFootnoteHtml` undone, for HTML about to be parsed. */
export const footnoteCommentsHtml = (html: string): string =>
  html
    .replaceAll(`<!${FALLBACK_START}>`, `<!--${FALLBACK_START}-->`)
    .replaceAll(`<!${FALLBACK_END}>`, `<!--${FALLBACK_END}-->`);
