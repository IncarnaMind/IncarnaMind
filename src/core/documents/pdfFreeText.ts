/** Words typed onto a PDF page (`FreeText` annotations), with author when set, as Unit comments. */

const clean = (value: unknown): string =>
  typeof value === "string" ? value.replaceAll("\u0000", "").replace(/\r\n?/g, "\n").trim() : "";

export function readFreeTextComments(
  annotations: readonly object[],
): { author: string | null; text: string }[] {
  const comments: { author: string | null; text: string }[] = [];
  for (const annotation of annotations) {
    if (typeof annotation !== "object" || annotation === null) continue;
    const data = annotation as {
      subtype?: unknown;
      contents?: unknown;
      contentsObj?: { str?: unknown };
      textContent?: unknown;
      title?: unknown;
      titleObj?: { str?: unknown };
    };
    if (data.subtype !== "FreeText") continue;
    const fromContents = clean(data.contentsObj?.str ?? data.contents);
    const fromTextContent = Array.isArray(data.textContent)
      ? clean(
          data.textContent.filter((part): part is string => typeof part === "string").join("\n"),
        )
      : "";
    const text = fromContents || fromTextContent;
    if (!text) continue;
    const author = clean(data.titleObj?.str ?? data.title) || null;
    comments.push({ author, text });
  }
  return comments;
}
