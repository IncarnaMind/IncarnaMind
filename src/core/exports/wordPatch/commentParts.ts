/**
 * Comment parts of an imported Word document (#107, #328): `comments.xml` and
 * `commentsExtended.xml`, preserving existing XML when nothing changed and keeping
 * `xmlns:w14`, `xmlns:mc`, and `mc:Ignorable` valid for Word when patching.
 */
import { elements } from "../../documents/formats/xml";
import type { PackageWriter, PartRelationships, PartText } from "../packagePatch/package";
import { appendInside, applySplices, scopeOf, selfClosing, startOf } from "../packagePatch/text";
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
    const known = relationships.ofType(COMMENTS_RELATIONSHIP)?.target ?? null;
    const part = known ? await pkg.part(known) : null;
    const name =
      known ??
      (pkg.has("word/comments.xml") ? pkg.freeName("word/comments", "xml") : "word/comments.xml");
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
    const known = relationships.ofType(COMMENTS_EXTENDED_RELATIONSHIP)?.target ?? null;
    const part = known ? await pkg.part(known) : null;
    const name =
      known ??
      (pkg.has("word/commentsExtended.xml")
        ? pkg.freeName("word/commentsExtended", "xml")
        : "word/commentsExtended.xml");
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
    this.pkg.set(this.name, commentsExtendedPart(merged));
    if (this.part !== null) return;
    this.relationships.add(COMMENTS_EXTENDED_RELATIONSHIP, relativeTo(this.document, this.name));
    await this.pkg.addContentType(this.name, COMMENTS_EXTENDED_CONTENT_TYPE);
  }
}
