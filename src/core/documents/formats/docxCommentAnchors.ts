/** Which paragraph of a Word file each comment is anchored at, for its words to be read there (./docx). */
import type { UnitBuilder, UnitComment } from "../../../shared/units";
import type { RunMarks } from "./docxRuns";

/** A comment of the Document: its author, if the file names one, and its text. */
export interface DocxComment {
  author: string | null;
  text: string;
}

/**
 * Where each comment is anchored, by id: the index of the paragraph that
 * holds its reference mark, or else the one where its range starts.
 */
export function commentAnchors(paragraphs: readonly RunMarks[]): Map<string, number> {
  const anchors = new Map<string, number>();
  for (const marks of ["references", "starts"] as const) {
    paragraphs.forEach((paragraph, index) => {
      for (const id of paragraph[marks]) if (!anchors.has(id)) anchors.set(id, index);
    });
  }
  return anchors;
}

/** The comments anchored at a paragraph (see `commentAnchors`), in the order it refers to them. */
export const commentsAt = (
  paragraph: RunMarks,
  index: number,
  anchors: ReadonlyMap<string, number>,
) =>
  [...new Set([...paragraph.references, ...paragraph.starts])].filter(
    (id) => anchors.get(id) === index,
  );

/**
 * Adds comments to a Unit's text, after what it has, each after a blank line
 * and anchored as "comment" and its id; returns them for the Unit's label.
 */
export function addComments(
  builder: UnitBuilder,
  ids: readonly string[],
  comments: ReadonlyMap<string, DocxComment>,
): UnitComment[] {
  const added: UnitComment[] = [];
  for (const id of ids) {
    const comment = comments.get(id);
    if (!comment) continue;
    const target = `comment${id}`;
    builder.add(comment.text, target, "\n\n");
    added.push({ target, author: comment.author });
  }
  return added;
}
