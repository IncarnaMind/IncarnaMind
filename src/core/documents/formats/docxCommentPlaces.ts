import type { MarkJSON, NodeJSON } from "../../../shared/blockJson";
import { INCARNAMIND } from "../../../shared/checkComments";
import { translate } from "../../../shared/i18n";
import { COMMENT_MARK } from "../../api";
import { LANGUAGES } from "../../language";
import { textIn } from "./docxRuns";
import type { XmlElement } from "./xml";

/**
 * Whether a file's comment is the note an export puts on AI text (#107), in either language: the
 * app's own, read back as the Note's AI text, never as a person's comment over it (#328).
 */
export function isAiTextNote(comment: XmlElement): boolean {
  if (comment.attrs["w:author"]?.trim() !== INCARNAMIND) return false;
  const text = textIn(comment).trim();
  return LANGUAGES.some((language) => translate(language, "export.comment.aiText") === text);
}

const commentIdsIn = (marks: readonly MarkJSON[] | undefined) =>
  (marks ?? []).flatMap((mark) =>
    mark.type === COMMENT_MARK && typeof mark.attrs?.id === "string" ? [mark.attrs.id] : [],
  );

/**
 * Where a file's comments stand that may cover no words (#328): on one point, at a paragraph's
 * end, or a reference with no range. Such a comment goes on the words of the paragraph it stands
 * in, so its list entry finds them instead of saying the text was removed.
 */
export class CommentPlaces {
  private readonly seenNow = new Set<string>();
  private readonly paragraphOf = new Map<string, NodeJSON[]>();

  /** A comment's start or reference, by the file's `w:id`, in the paragraph being read. */
  seen(wordId: string | undefined): void {
    if (wordId !== undefined) this.seenNow.add(wordId);
  }

  /** The paragraph being read is done: the comments seen in it stand in it, if nowhere earlier. */
  paragraph(content: NodeJSON[]): void {
    for (const wordId of this.seenNow) {
      if (!this.paragraphOf.has(wordId)) this.paragraphOf.set(wordId, content);
    }
    this.seenNow.clear();
  }

  /** Puts each comment that ended on no words in `blocks` on the paragraph it stands in. */
  place(blocks: readonly NodeJSON[], idOfWord: ReadonlyMap<string, string>): void {
    const worded = new Set<string>();
    const visit = (node: NodeJSON) => {
      if (node.type === "text") for (const id of commentIdsIn(node.marks)) worded.add(id);
      for (const each of node.content ?? []) visit(each);
    };
    for (const block of blocks) visit(block);
    for (const [wordId, content] of this.paragraphOf) {
      const id = idOfWord.get(wordId);
      if (id === undefined || worded.has(id)) continue;
      worded.add(id);
      for (const node of content) {
        if (node.type !== "text") continue;
        node.marks = [...(node.marks ?? []), { type: COMMENT_MARK, attrs: { id } }];
      }
    }
  }
}
