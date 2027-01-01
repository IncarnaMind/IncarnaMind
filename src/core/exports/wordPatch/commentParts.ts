/**
 * Comment parts of an imported Word document (#107, #328): `comments.xml` and
 * `commentsExtended.xml`, preserving existing XML when nothing changed and keeping
 * `xmlns:w14`, `xmlns:mc`, and `mc:Ignorable` valid for Word when patching.
 */
import type { MindComment } from "../../api";
import { elements, parseXml, type XmlElement } from "../../documents/formats/xml";
import type { PackageWriter, PartRelationships, PartText } from "../packagePatch/package";
import {
  appendInside,
  applySplices,
  endOf,
  type Splice,
  scopeOf,
  selfClosing,
  sliceOf,
  startOf,
} from "../packagePatch/text";
import {
  COMMENTS_CONTENT_TYPE,
  COMMENTS_EXTENDED_CONTENT_TYPE,
  COMMENTS_EXTENDED_RELATIONSHIP,
  COMMENTS_RELATIONSHIP,
  commentsExtendedPart,
  commentsPart,
  type ExtendedComment,
  MC_NAMESPACE,
  W14_NAMESPACE,
} from "../wordml";

/** The part `type` relates the document to and its name, or a free name for a new one. */
async function relatedPart(
  pkg: PackageWriter,
  relationships: PartRelationships,
  type: string,
  base: string,
): Promise<{ name: string; part: PartText | null }> {
  const known = relationships.ofType(type)?.target;
  if (known) return { name: known, part: await pkg.part(known) };
  const plain = `${base}.xml`;
  return { name: pkg.has(plain) ? pkg.freeName(base, "xml") : plain, part: null };
}

const relativeTo = (owner: string, part: string) => {
  const folder = owner.slice(0, owner.lastIndexOf("/") + 1);
  return part.startsWith(folder) ? part.slice(folder.length) : `/${part}`;
};

/** The document's comments part, and IncarnaMind's comments added (#107). */
export class DocumentComments {
  private constructor(
    private readonly pkg: PackageWriter,
    private readonly document: string,
    private readonly relationships: PartRelationships,
    private readonly name: string,
    private readonly part: PartText | null,
  ) {}

  static async read(
    pkg: PackageWriter,
    document: string,
    relationships: PartRelationships,
  ): Promise<DocumentComments> {
    const { name, part } = await relatedPart(
      pkg,
      relationships,
      COMMENTS_RELATIONSHIP,
      "word/comments",
    );
    return new DocumentComments(pkg, document, relationships, name, part);
  }

  /** Writes the comments added after the document's own, or makes the part. */
  async flush(comments: readonly string[]): Promise<void> {
    if (comments.length === 0) return;
    if (this.part) {
      const { text, root } = this.part;
      if (selfClosing(root)) {
        // An empty part says nothing to keep: write it whole, with the namespace the added comments use.
        this.pkg.set(this.name, commentsPart(comments));
        return;
      }
      // The added ones name their paragraph with `w14:paraId`; declare w14 and mark it mc:Ignorable.
      const ns = scopeOf(root, new Map());
      const splices = [appendInside(text, root, comments.join(""))];
      const at = startOf(root) + 1 + root.name.length;
      const openTag = text.slice(startOf(root), root.openEnd ?? startOf(root));
      let addAttrs = "";
      if (!ns.has("w14")) addAttrs += ` xmlns:w14="${W14_NAMESPACE}"`;
      if (!ns.has("mc")) addAttrs += ` xmlns:mc="${MC_NAMESPACE}"`;
      const ignorable = openTag.match(/\smc:Ignorable\s*=\s*(?:"([^"]*)"|'([^']*)')/);
      if (!ignorable) {
        addAttrs += ' mc:Ignorable="w14"';
      } else {
        const value = ignorable[1] ?? ignorable[2] ?? "";
        const prefixes = value.trim() ? value.trim().split(/\s+/) : [];
        if (!prefixes.includes("w14")) {
          const idx = startOf(root) + (ignorable.index ?? 0) + ignorable[0].length - 1;
          const lead = prefixes.length > 0 && !/\s$/.test(value) ? " w14" : "w14";
          splices.push({ from: idx, to: idx, text: lead });
        }
      }
      if (addAttrs) splices.push({ from: at, to: at, text: addAttrs });
      this.pkg.set(this.name, applySplices(text, splices));
      return;
    }
    this.pkg.add(this.name, commentsPart(comments));
    this.relationships.add(COMMENTS_RELATIONSHIP, relativeTo(this.document, this.name));
    await this.pkg.addContentType(this.name, COMMENTS_CONTENT_TYPE);
  }

  /**
   * Moves each added reply's `commentRangeEnd` and `commentReference` run after its thread's
   * existing ones in `document.xml` so Word displays the reply inside the thread (#4812).
   */
  placeReplies(
    documentXml: string,
    threads: readonly MindComment[],
    review: {
      addsComment(id: string): boolean;
      readonly commentWordIds: ReadonlyMap<string, number>;
    },
  ): string {
    return placeAddedReplyEnds(documentXml, threads, review);
  }
}

/**
 * The document's comments-extended part (#328): which comment answers which,
 * and which are resolved. An entry is rewritten from the Mind's comments, so
 * a resolve or a reply made here reaches the file; an entry the file had and
 * the Mind doesn't know is kept.
 */
export class DocumentCommentsExtended {
  private constructor(
    private readonly pkg: PackageWriter,
    private readonly document: string,
    private readonly relationships: PartRelationships,
    private readonly name: string,
    private readonly part: PartText | null,
  ) {}

  static async read(
    pkg: PackageWriter,
    document: string,
    relationships: PartRelationships,
  ): Promise<DocumentCommentsExtended> {
    const { name, part } = await relatedPart(
      pkg,
      relationships,
      COMMENTS_EXTENDED_RELATIONSHIP,
      "word/commentsExtended",
    );
    return new DocumentCommentsExtended(pkg, document, relationships, name, part);
  }

  /**
   * Writes the entries: the Mind's, then any the file had that it doesn't
   * know. A file whose entries say the same is left exactly as it was, so an
   * export that changed nothing writes nothing.
   */
  async flush(entries: readonly ExtendedComment[]): Promise<void> {
    if (entries.length === 0 && this.part === null) return;
    const known = new Set(entries.map((entry) => entry.paraId.toUpperCase()));
    const were = new Map<string, ExtendedComment>();
    const kept: ExtendedComment[] = [];
    for (const element of this.part ? elements(this.part.root) : []) {
      if (element.name !== "w15:commentEx") continue;
      const paraId = element.attrs["w15:paraId"];
      if (!paraId) continue;
      const key = paraId.toUpperCase();
      const entry = {
        paraId,
        parentParaId: element.attrs["w15:paraIdParent"] ?? null,
        done: element.attrs["w15:done"] === "1" || element.attrs["w15:done"] === "true",
      };
      were.set(key, entry);
      if (!known.has(key)) kept.push(entry);
    }
    // A Note flattens reply chains under the thread's root, so keep an existing reply's original
    // Word parent link (and done state, which only roots edit here) instead of rewriting it (#4812).
    const resolved = entries.map((entry) => {
      const before = were.get(entry.paraId.toUpperCase());
      if (!before || entry.parentParaId === null) return entry;
      return {
        paraId: before.paraId,
        parentParaId: before.parentParaId ?? entry.parentParaId,
        done: before.done,
      };
    });
    const merged = [...resolved, ...kept];
    const same =
      merged.length === were.size &&
      merged.every((entry) => {
        const before = were.get(entry.paraId.toUpperCase());
        return (
          before !== undefined &&
          (before.parentParaId?.toUpperCase() ?? null) ===
            (entry.parentParaId?.toUpperCase() ?? null) &&
          before.done === entry.done
        );
      });
    if (same) return;
    if (this.part !== null) {
      this.pkg.set(this.name, commentsExtendedPart(merged));
      return;
    }
    this.pkg.add(this.name, commentsExtendedPart(merged));
    this.relationships.add(COMMENTS_EXTENDED_RELATIONSHIP, relativeTo(this.document, this.name));
    await this.pkg.addContentType(this.name, COMMENTS_EXTENDED_CONTENT_TYPE);
  }
}

/**
 * Word shows a reply added to an existing comment thread inside that thread only when its
 * `commentRangeEnd` and `commentReference` run follow every existing end and reference of
 * that thread in `document.xml` (#4812). Patching emits a new reply's end right after its
 * text run, ahead of the file's untouched end/reference children; move each added reply's
 * end and reference run to right after the last one belonging to its thread.
 */
function placeAddedReplyEnds(
  documentXml: string,
  threads: readonly MindComment[],
  review: {
    addsComment(id: string): boolean;
    readonly commentWordIds: ReadonlyMap<string, number>;
  },
): string {
  const pending: { existingIds: Set<string>; replyIds: string[] }[] = [];
  for (const root of threads) {
    const existingIds = new Set<string>();
    for (const msg of [root, ...root.replies]) {
      if (msg.word !== undefined && !review.addsComment(msg.id)) {
        existingIds.add(String(msg.word.id));
      }
    }
    if (existingIds.size === 0) continue;
    const replyIds: string[] = [];
    for (const reply of root.replies) {
      if (!review.addsComment(reply.id)) continue;
      const wordId = review.commentWordIds.get(reply.id);
      if (wordId !== undefined) replyIds.push(String(wordId));
    }
    if (replyIds.length > 0) pending.push({ existingIds, replyIds });
  }
  if (pending.length === 0) return documentXml;

  const root = parseXml(documentXml);
  const parents = new Map<XmlElement, XmlElement>();
  const rangeEndById = new Map<string, XmlElement>();
  const refRunById = new Map<string, XmlElement>();
  const lastMarkerEnd = new Map<string, number>();

  const recordEnd = (id: string, end: number) => {
    const prev = lastMarkerEnd.get(id);
    if (prev === undefined || end > prev) lastMarkerEnd.set(id, end);
  };

  const visit = (node: XmlElement) => {
    for (const child of elements(node)) {
      parents.set(child, node);
      if (child.name === "w:commentRangeEnd") {
        const id = child.attrs["w:id"];
        if (id !== undefined) {
          rangeEndById.set(id, child);
          recordEnd(id, endOf(child));
        }
      } else if (child.name === "w:commentReference") {
        const id = child.attrs["w:id"];
        if (id !== undefined) {
          const run = node.name === "w:r" ? node : child;
          const soleRefRun =
            run.name === "w:r" &&
            elements(run).every((each) => each.name === "w:rPr" || each === child);
          if (soleRefRun) refRunById.set(id, run);
          const anchor = parents.get(run)?.name === "w:del" ? (parents.get(run) ?? run) : run;
          recordEnd(id, endOf(anchor));
        }
      }
      visit(child);
    }
  };
  visit(root);

  const splices: Splice[] = [];
  for (const { existingIds, replyIds } of pending) {
    let afterThread = -1;
    for (const id of existingIds) {
      const end = lastMarkerEnd.get(id);
      if (end !== undefined && end > afterThread) afterThread = end;
    }
    if (afterThread < 0) continue;
    for (const replyId of replyIds) {
      const rangeEnd = rangeEndById.get(replyId);
      const refRun = refRunById.get(replyId);
      if (!rangeEnd || !refRun || endOf(refRun) >= afterThread) continue;
      const moved = sliceOf(documentXml, rangeEnd) + sliceOf(documentXml, refRun);
      if (endOf(rangeEnd) === startOf(refRun)) {
        splices.push({ from: startOf(rangeEnd), to: endOf(refRun), text: "" });
      } else {
        splices.push({ from: startOf(rangeEnd), to: endOf(rangeEnd), text: "" });
        splices.push({ from: startOf(refRun), to: endOf(refRun), text: "" });
      }
      splices.push({ from: afterThread, to: afterThread, text: moved });
    }
  }
  return splices.length > 0 ? applySplices(documentXml, splices) : documentXml;
}
