/**
 * PowerPoint (.pptx) slide comments: reads legacy `ppt/comments/comment*.xml` (with authors in
 * `ppt/commentAuthors.xml`) and PowerPoint 365 modern comments (with `ppt/authors.xml`).
 */
import type { UnitBuilder, UnitComment } from "../../../shared/units";
import { addComments, type DocxComment } from "./docxCommentAnchors";
import { paragraphs, placeholderType, textBoxesIn } from "./drawingText";
import { type OfficePackage, type Relationships, relationshipOfType } from "./officePackage";
import { child, descendants, parseXml, textOf } from "./xml";
import type { ZipArchive } from "./zip";

/** Reads a slide's speaker notes body lines and counts non-placeholder text boxes on the notes slide. */
export async function readSlideNotes(
  zip: ZipArchive,
  rels: Relationships,
): Promise<{ notes: string[]; notesBoxes: number }> {
  const notesRel = relationshipOfType(rels, "/notesSlide");
  const notes: string[] = [];
  let notesBoxes = 0;
  if (notesRel) {
    const notesXml = await zip.readText(notesRel.target);
    const notesTree = notesXml && descendants(parseXml(notesXml), "p:spTree")[0];
    if (notesTree) notesBoxes = textBoxesIn(notesTree);
    for (const shape of notesTree ? descendants(notesTree, "p:sp") : []) {
      if (placeholderType(shape) !== "body") continue;
      const txBody = child(shape, "p:txBody");
      if (txBody) notes.push(...paragraphs(txBody));
    }
  }
  return { notes, notesBoxes };
}

/** Author id -> name across both legacy (`commentAuthors.xml`) and modern (`authors.xml`) parts. */
export async function readDeckCommentAuthors(
  pkg: OfficePackage,
  presentationRels: Relationships,
): Promise<Map<string, string>> {
  const authors = new Map<string, string>();
  const readPart = async (part: string | undefined, tag: string) => {
    if (!part || !pkg.zip.has(part)) return;
    try {
      const root = parseXml((await pkg.zip.readText(part)) ?? "");
      for (const el of descendants(root, tag)) {
        const id = el.attrs.id;
        const name = (el.attrs.name ?? el.attrs.initials ?? "").trim();
        if (id !== undefined && name) authors.set(id, name);
      }
    } catch {
      // Unreadable author table leaves comments anonymous rather than dropping them.
    }
  };
  await readPart(
    relationshipOfType(presentationRels, "/commentAuthors")?.target ?? "ppt/commentAuthors.xml",
    "cmAuthor",
  );
  await readPart(
    relationshipOfType(presentationRels, "/authors")?.target ?? "ppt/authors.xml",
    "author",
  );
  return authors;
}

const bodyOf = (el: ReturnType<typeof child>) => {
  if (!el) return "";
  const textEl = child(el, "text");
  const txBody = child(el, "txBody");
  return textEl ? textOf(textEl).trim() : txBody ? paragraphs(txBody).join("\n").trim() : "";
};

/** Comments attached to one slide, in document order, with modern replies after the comment they answer. */
export async function readSlideComments(
  pkg: OfficePackage,
  slideRels: Relationships,
  authors: ReadonlyMap<string, string>,
): Promise<DocxComment[]> {
  const comments: DocxComment[] = [];
  for (const rel of slideRels.values()) {
    if (rel.external || !rel.type.endsWith("/comments") || !pkg.zip.has(rel.target)) continue;
    try {
      const root = parseXml((await pkg.zip.readText(rel.target)) ?? "");
      for (const cm of descendants(root, "cm")) {
        const text = bodyOf(cm);
        if (text) comments.push({ author: authors.get(cm.attrs.authorId ?? "") ?? null, text });
        const replyLst = child(cm, "replyLst");
        for (const reply of replyLst ? descendants(replyLst, "reply") : []) {
          const replyText = bodyOf(reply);
          if (replyText) {
            comments.push({
              author: authors.get(reply.attrs.authorId ?? "") ?? null,
              text: replyText,
            });
          }
        }
      }
    } catch {
      // A broken comment part leaves the slide's own text readable.
    }
  }
  return comments;
}

readSlideComments.authors = readDeckCommentAuthors;

/** Appends a slide's comments onto its UnitBuilder after speaker notes and returns their metadata. */
export async function appendSlideComments(
  builder: UnitBuilder,
  pkg: OfficePackage,
  slideRels: Relationships,
  authors: ReadonlyMap<string, string>,
): Promise<UnitComment[]> {
  const raw = await readSlideComments(pkg, slideRels, authors);
  const byId = new Map(raw.map((each, at) => [String(at + 1), each]));
  return addComments(builder, [...byId.keys()], byId);
}
