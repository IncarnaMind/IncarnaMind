/**
 * The main document part written back into (#105). Its paragraphs, tables
 * and kept-as-is Blocks are matched with the Mind's by where each came from;
 * those the Mind kept in order stay where they are, byte for byte unless
 * edited, those it deleted go, and what is new or moved is written after the
 * one before it. A table keeps its rows and cells and is written into cell by
 * cell, unless rows or columns were added, removed or merged: then it is
 * written again, each row and cell from the one it was, with its properties.
 *
 * For review (#107), what changes still waiting add or remove as a whole goes
 * in as IncarnaMind's tracked change. When the User's edits are tracked, what
 * they deleted stays where it was, as their deletion, and what they added or
 * moved goes in as their insertion; a table's rows likewise, and a
 * paragraph's properties they changed with what they were (`w:pPrChange`).
 * Someone's changes from the file still waiting stay as they were there
 * (#108); one the User accepted or rejected leaves no trace.
 */
import type { NodeJSON } from "../../../shared/blockJson";
import { pxToTwips } from "../../../shared/lengthUnits";
import { readParagraphFormat } from "../../../shared/paragraphFormat";
import { readWordAtom, wordAtomText } from "../../../shared/wordFiles";
import {
  PARAGRAPH_FORMAT_ATTRIBUTE,
  type ParagraphFormat,
  WORD_ATOM_NODE,
  type WordExportLoss,
} from "../../api";
import type { WordDocument } from "../../documents/formats/docxImport";
import type { Relationship } from "../../documents/formats/officePackage";
import type { ParagraphList } from "../../documents/formats/wordNumbering";
import { child, elements, parseXml, walk, type XmlElement } from "../../documents/formats/xml";
import {
  type Block,
  isWordChange,
  madeBy,
  type Pendings,
  NO_MARKS as PLAIN,
  type ReviewReading,
  samePendings,
  type TableCell,
  tableLayout,
} from "../../mindText";
import { diffSteps } from "../../proposals/diff";
import { type DocxWriter, INDENT, piecesOf, WRITER_NAMESPACES } from "../docx";
import {
  appendInside,
  applySplices,
  closeTag,
  endOf,
  isWithin,
  type Namespaces,
  openTag,
  parentsOf,
  rescoped,
  type Splice,
  scopeOf,
  selfClosing,
  sliceOf,
  startOf,
} from "../packagePatch/text";
import { changedElement, formatChanges } from "../paragraphFormat";
import type { Authorship, Piece } from "../passages";
import { commentedPiecesOf } from "../pieces";
import { dateAttribute, escapeXml, type WordIds } from "../wordml";
import { type Review, rowSplice, type Tracking, trackBlocks } from "../wordReview";
import { type AtomPlan, copiedText } from "./atoms";
import { placeAfter, withoutEmptyControls } from "./controls";
import { type ListPlace, sameList, sameNumbering } from "./lists";
import { baseBlockMathTokens, MathCatalog } from "./math";
import { type Counterpart, counterpartsOf, nodePendings } from "./mind";
import { bookmarkParagraph } from "./toc";

export { bookmarkParagraph };

import {
  alignTokens,
  asCharacters,
  baseTokens,
  failedOn,
  keptKindOf,
  lineBreak,
  type ParagraphContext,
  sourceOf,
  special,
  type Token,
  writeParagraph,
} from "./paragraph";
import type { DocumentStyles, PatchTarget } from "./parts";
import { Properties, withoutFormatChange } from "./properties";
import {
  extractNodeColumnWidths,
  patchSameShapeTableSizes,
  rebuiltRowProperties,
  rebuiltTableProperties,
} from "./tableSize";
import { withWordChanges } from "./wholeChanges";

export interface DocumentPatchInput {
  base: WordDocument;
  /** The Mind's Blocks, as JSON. */
  current: readonly NodeJSON[];
  /** Where a node of the Mind came from in the document, if it did. */
  currentKey(node: NodeJSON): string | null;
  /** Whether a node imported from the document was edited since. */
  edited(node: NodeJSON): boolean;
  /** A paragraph's text now, Citations written in the Mind's style. */
  tokensOf(node: NodeJSON): Token[];
  /** What the native writer writes for a Block the document didn't have. */
  blocksOf(node: NodeJSON): Block[];
  /** The number a numbered list's first item is drawn with, `nested` in a numbered list's item or not. */
  firstNumberOf(list: NodeJSON, nested: boolean): number;
  /** The list and level a paragraph of the document is numbered at, as the import reads it. */
  listOf(paragraph: XmlElement): ParagraphList | null;
  /** The bookmark a table of contents links to, for a heading: none for other Blocks. */
  bookmarkOf(node: NodeJSON): { id: number; name: string } | null;
  writer: DocxWriter;
  target: PatchTarget;
  styles: DocumentStyles;
  /** The main part's relationships. */
  relationships: ReadonlyMap<string, Relationship>;
  plan: AtomPlan;
  /** The Bibliography a citation style adds, at the end of the document. */
  bibliography: readonly Block[];
  /** Changes still waiting, as the Mind was read for review (#107). */
  reading: ReviewReading | undefined;
  /** IncarnaMind's tracked changes and comments, and the User's tracked edits. */
  review: Review;
  ids: WordIds;
  /**
   * Whether this version read the Mind's Word look. Until it reads it again, the Mind lacks
   * the file's direct formatting, which is then kept as the file has it rather than removed.
   */
  lookCurrent: boolean;
}

/** A counterpart as imported, and the element its XML is. */
interface Based {
  counterpart: Counterpart;
  element: XmlElement;
}

/** Where new paragraphs take their properties and their text's formatting from. */
interface Reference {
  pPr: string;
  rPr: string;
  format: ParagraphFormat;
}

const formatOf = (node: NodeJSON): ParagraphFormat =>
  readParagraphFormat(node.attrs?.[PARAGRAPH_FORMAT_ATTRIBUTE]);

function writeFormat(properties: Properties, now: ParagraphFormat, before: ParagraphFormat): void {
  const changes = formatChanges(now, before);
  for (const [name, attributes] of [
    ["w:spacing", changes.spacing],
    ["w:ind", changes.ind],
  ] as const) {
    if (Object.keys(attributes).length === 0) continue;
    const element = changedElement(name, properties.get(name), attributes);
    if (element) properties.set(name, element);
    else properties.remove(name);
  }
  if (changes.jc === null) properties.remove("w:jc");
  else if (changes.jc) properties.set("w:jc", `<w:jc w:val="${changes.jc}"/>`);
}

/** CT_TcPr's children, in order. */
const CELL_ORDER = [
  "w:cnfStyle",
  "w:tcW",
  "w:gridSpan",
  "w:hMerge",
  "w:vMerge",
  "w:tcBorders",
  "w:shd",
  "w:noWrap",
  "w:tcMar",
  "w:textDirection",
  "w:tcFitText",
  "w:vAlign",
  "w:hideMark",
  "w:headers",
  "w:cellIns",
  "w:cellDel",
  "w:cellMerge",
  "w:tcPrChange",
];

const isTable = (element: XmlElement | null | undefined) => element?.name === "w:tbl";

export class DocumentPatch {
  private readonly text: string;
  private readonly parents: Map<XmlElement, XmlElement>;
  private readonly based = new Map<string, Based>();
  private readonly baseKey: (node: NodeJSON) => string | null;
  /** Someone's changes in the file as imported (#108), which are never out of date there. */
  private readonly baseReading: ReviewReading;
  readonly losses: WordExportLoss[] = [];
  /** The numId each list of the Mind is written with, once it has one. */
  private readonly lists = new Map<NodeJSON, number>();
  /** Each list of the Mind's items, in order. */
  private readonly listItems = new Map<NodeJSON, Counterpart[]>();
  /**
   * The Mind's counterparts in document order, those in cells too, by node: each reading of the
   * Mind makes its counterparts again, around the same nodes.
   */
  private readonly order: Counterpart[] = [];
  private readonly orderOf = new Map<NodeJSON, number>();
  private readonly context: ParagraphContext;
  /** Paragraphs and tables holding something kept as is that is no longer written there. */
  private readonly forced = new Set<XmlElement>();
  /** New paragraphs' characters that Enter carried out of an imported paragraph (`carry`). */
  private readonly carried = new Map<Counterpart, (Token | null)[]>();
  private readonly math: MathCatalog;

  constructor(private readonly input: DocumentPatchInput) {
    const { base } = input;
    this.text = base.text;
    this.parents = parentsOf(base.root);
    const ids = new Map<string, string>();
    for (const [id, source] of base.structure.sources) ids.set(id, source.n);
    this.baseKey = (node) => {
      const id = node.attrs?.id;
      return typeof id === "string" ? (ids.get(id) ?? null) : null;
    };
    this.baseReading = {
      skips: () => false,
      applies: () => false,
      made: (request) => madeBy(base.structure.changes.get(request) ?? null),
    };
    this.collect(
      this.baseOf(base.structure.blocks),
      this.baseKey,
      (counterpart) => {
        const element = counterpart.key ? base.places.get(counterpart.key) : undefined;
        if (counterpart.key && element) this.based.set(counterpart.key, { counterpart, element });
      },
      this.baseReading,
    );
    this.collect(
      counterpartsOf(input.current, input.currentKey, input.reading),
      input.currentKey,
      (counterpart) => {
        this.orderOf.set(counterpart.node, this.order.length);
        this.order.push(counterpart);
        this.forceForComments(counterpart);
        if (!counterpart.list) return;
        this.listItems.set(counterpart.list.list, [
          ...(this.listItems.get(counterpart.list.list) ?? []),
          counterpart,
        ]);
      },
      input.reading,
    );
    for (const { counterpart, element } of this.based.values()) {
      if (counterpart.kind !== "paragraph") continue;
      const unwritten = (counterpart.node.content ?? []).some((node) => {
        const source = sourceOf(node);
        const at = source ? base.places.get(source) : undefined;
        return (
          source !== null &&
          at !== undefined &&
          isWithin(at, element, this.parents) &&
          !input.plan.written(source)
        );
      });
      if (!unwritten) continue;
      for (let at: XmlElement | undefined = element; at; at = this.parents.get(at))
        this.forced.add(at);
    }
    this.math = new MathCatalog(this.text, this.parents, base, this.based, this.order);
    const { writer, styles } = input;
    this.context = {
      text: this.text,
      parents: this.parents,
      places: base.places,
      special: (inline) => writer.inlineXml([inline]),
      hrefOf: (hyperlink) => this.hrefOf(hyperlink),
      newLink: (href) =>
        href.startsWith("#")
          ? `<w:hyperlink w:anchor="${escapeXml(href.slice(1))}" w:history="1">`
          : `<w:hyperlink r:id="${input.target.link(href, false)}" w:history="1">`,
      linkStyle: styles.find("character", "Hyperlink"),
      addLinkStyle: () => styles.id("hyperlink"),
      ids: input.ids,
      review: input.review,
      removedHere: (source) => input.plan.leavesDeletion(source),
      mathOrigin: (latex) => this.math.inlineOrigin(latex),
      lookCurrent: input.lookCurrent,
    };
  }

  /** Copied as it was, a paragraph has no runs a comment's range could start and end in. */
  private forceForComments(counterpart: Counterpart): void {
    const based = counterpart.key ? this.based.get(counterpart.key) : undefined;
    if (!based || counterpart.kind !== "paragraph") return;
    const tokens = this.input.tokensOf(counterpart.node);
    const sentence =
      this.input.review.choices.commentFailedChecks &&
      tokens.some((token) => failedOn(token).length > 0);
    // A comment made here needs the paragraph written again, to hold its range (#328).
    const comment = tokens.some((token) =>
      token.marks.comments.some((id) => this.input.review.renewsComment(id)),
    );
    if (!sentence && !comment && !this.input.bookmarkOf(counterpart.node)) return;
    for (let at: XmlElement | undefined = based.element; at; at = this.parents.get(at))
      this.forced.add(at);
  }

  /** The Mind's counterparts in some of its Blocks, read for review. */
  private currentOf(blocks: readonly NodeJSON[]): Counterpart[] {
    return counterpartsOf(blocks, this.input.currentKey, this.input.reading);
  }

  /** The counterparts in some of the Blocks as imported, with someone's changes in the file. */
  private baseOf(blocks: readonly NodeJSON[]): Counterpart[] {
    return counterpartsOf(blocks, this.baseKey, this.baseReading);
  }

  /**
   * A counterpart's XML with the tracked changes made to it as a whole:
   * what changes still waiting do to it, but someone's it had in the file,
   * which its XML keeps; and, when `added` (it is new, or moved here) and the
   * User's edits are tracked, their insertion.
   */
  private tracked(xml: string, counterpart: Counterpart, added: boolean): string {
    const { review, ids } = this.input;
    const based = counterpart.key ? this.based.get(counterpart.key) : undefined;
    const was = based?.counterpart.pending ?? {};
    const inserted =
      counterpart.pending.inserted?.id === was.inserted?.id
        ? undefined
        : counterpart.pending.inserted;
    const deleted =
      counterpart.pending.deleted?.id === was.deleted?.id ? undefined : counterpart.pending.deleted;
    const out = this.trackedAs(xml, { inserted, deleted });
    const user = review.user("insert");
    return added && user && !counterpart.pending.inserted ? trackBlocks(out, user, ids) : out;
  }

  private trackedAs(xml: string, { inserted, deleted }: Pendings): string {
    const { review, ids } = this.input;
    let out = xml;
    if (deleted) out = trackBlocks(out, review.pending("delete", deleted), ids);
    if (inserted) out = trackBlocks(out, review.pending("insert", inserted), ids);
    return out;
  }

  /**
   * What the User deleted, kept where it was as their deletion when their
   * edits are tracked: without what the Mind writes elsewhere (a field moved
   * with its paragraph), which can't be in the file twice.
   */
  private removed(based: Based, moved: boolean): string {
    return this.removedCopy(based.element, this.sourcesIn(based.counterpart), moved);
  }

  /** An element as the User's deletion, without what the Mind writes elsewhere; "" when their edits aren't tracked. */
  private removedCopy(element: XmlElement, sources: readonly string[], moved: boolean): string {
    const user = this.input.review.user("delete");
    if (!user) return "";
    const start = startOf(element);
    const ranges: [number, number][] = [];
    for (const source of sources) {
      if (!this.input.plan.writtenElsewhere(source)) continue;
      const [first, last = first] = source
        .split("..")
        .map((each) => this.input.base.places.get(each));
      if (!first || !last || !isWithin(first, element, this.parents)) continue;
      ranges.push([startOf(first) - start, endOf(last) - start]);
    }
    ranges.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
    const splices: Splice[] = [];
    for (const [from, to] of ranges) {
      const last = splices.at(-1);
      if (last && from < last.to) continue;
      splices.push({ from, to, text: "" });
    }
    let copy = applySplices(sliceOf(this.text, element), splices);
    // What moved is written again where it is now, with its paragraphs' ids: those must stay unique.
    if (moved) copy = copy.replace(/\s(?:w14:paraId|w14:textId)="[^"]*"/g, "");
    return trackBlocks(copy, user, this.input.ids);
  }

  /** The sources of what is kept as is in a counterpart as imported, in its cells too. */
  private sourcesIn(counterpart: Counterpart): string[] {
    if (counterpart.kind === "paragraph") {
      return (counterpart.node.content ?? []).flatMap((node) => {
        const source = sourceOf(node);
        return source ? [source] : [];
      });
    }
    if (counterpart.kind !== "table") return [];
    return (counterpart.node.content ?? []).flatMap((row) =>
      (row.content ?? []).flatMap((cell) =>
        counterpartsOf(cell.content ?? [], this.baseKey).flatMap((inner) => this.sourcesIn(inner)),
      ),
    );
  }

  /**
   * The pieces of text written, in document order, for finding where comments
   * go: a paragraph written as it was is the User's; one written again, its
   * new words by who wrote them, and its sentences with a check that isn't
   * good; new Blocks as the native writer writes them.
   */
  private *pieces(counterparts: readonly Counterpart[]): Generator<Piece> {
    for (const counterpart of counterparts) {
      if (counterpart.pending.inserted && !isWordChange(counterpart.pending.inserted)) {
        yield* commentedPiecesOf(this.input.blocksOf(counterpart.node));
        continue;
      }
      const based = counterpart.key ? this.based.get(counterpart.key) : undefined;
      if (counterpart.kind === "paragraph") {
        // A new comment makes an unchanged paragraph be written again, for its range (#328):
        // its tokens then carry the comment, as the writer's do.
        const addsComment = this.input
          .tokensOf(counterpart.node)
          .some((token) => token.marks.comments.some((id) => this.input.review.renewsComment(id)));
        if (based && !this.needsWriting(counterpart, based) && !addsComment) {
          yield { key: counterpart.node, authorship: "own" };
          continue;
        }
        const tokens = this.tokensOfWritten(counterpart, based ?? null);
        for (const each of alignTokens(based ? this.baseTokensOf(based) : [], tokens)) {
          if (each.step === "delete" || each.step === "proposed") continue;
          const token = tokens[each.y] as Token;
          const authorship: Authorship =
            each.step === "equal"
              ? "own"
              : token.kind !== "char"
                ? "neither"
                : token.ai
                  ? "ai"
                  : /^\s$/u.test(token.char)
                    ? "neither"
                    : "own";
          yield {
            key: token,
            authorship,
            sentences: failedOn(token),
            ...(token.marks.comments.length > 0 && { comments: [...token.marks.comments] }),
          };
        }
      } else if (counterpart.kind === "table" && based) {
        if (!this.input.edited(counterpart.node) && !this.forced.has(based.element)) {
          yield { key: counterpart.node, authorship: "own" };
          continue;
        }
        for (const row of counterpart.node.content ?? []) {
          for (const cell of row.content ?? [])
            yield* this.pieces(this.currentOf(cell.content ?? []));
        }
      } else if (
        counterpart.kind === "kept" ||
        (based && !this.input.edited(counterpart.node) && !this.forced.has(based.element))
      ) {
        yield { key: counterpart.node, authorship: "own" };
      } else {
        yield* piecesOf(this.input.blocksOf(counterpart.node));
      }
    }
  }

  /** Every counterpart, those in tables' cells too. */
  private collect(
    counterparts: readonly Counterpart[],
    keyOf: (node: NodeJSON) => string | null,
    visit: (counterpart: Counterpart) => void,
    reading?: ReviewReading,
  ): void {
    for (const counterpart of counterparts) {
      visit(counterpart);
      if (counterpart.kind !== "table") continue;
      for (const row of counterpart.node.content ?? []) {
        for (const cell of row.content ?? [])
          this.collect(counterpartsOf(cell.content ?? [], keyOf, reading), keyOf, visit, reading);
      }
    }
  }

  private hrefOf(hyperlink: XmlElement): string | null {
    const anchor = hyperlink.attrs["w:anchor"];
    const target = this.input.relationships.get(hyperlink.attrs["r:id"] ?? "");
    if (target?.external) return anchor ? `${target.target}#${anchor}` : target.target;
    return anchor ? `#${anchor}` : null;
  }

  /**
   * The tokens a paragraph is written from, made once so a comment's range
   * finds the same tokens the writer writes (#328): kept-as-is atoms become
   * their characters, as the writer writes them.
   */
  private readonly writtenTokens = new Map<Counterpart, Token[]>();

  private tokensOfWritten(counterpart: Counterpart, based: Based | null): Token[] {
    const cached = this.writtenTokens.get(counterpart);
    if (cached) return cached;
    const { plan } = this.input;
    const tokens = this.input.tokensOf(counterpart.node).flatMap((token): Token[] => {
      const { node } = token;
      if (token.kind !== "atom" || !token.source || !node) return [token];
      if (plan.writes(token.source, node, keptKindOf(node))) {
        const mathKey = this.math.keyForAtom(token.source);
        return [mathKey !== undefined ? { ...token, key: mathKey } : token];
      }
      if (token.inline) {
        // A note kept as is is a new footnote with only its text, so it is said, as a copy is.
        if (node.type === WORD_ATOM_NODE) plan.copied(node);
        return [{ ...special(token.inline), ...(token.noted && { noted: token.noted }) }];
      }
      if (!plan.isForeign(node) && !plan.written(token.source)) return [];
      plan.copied(node);
      return asCharacters(token, copiedText(node));
    });
    const result = based
      ? withWordChanges(tokens, counterpart.pending, () => this.baseTokensOf(based))
      : tokens;
    this.writtenTokens.set(counterpart, result);
    return result;
  }

  /** The main part's text with every change made. */
  write(): string {
    const body = child(this.input.base.root, "w:body");
    if (!body) return this.text;
    const current = this.currentOf(this.input.current);
    this.input.review.mark(this.pieces(current));
    const splices = this.container({
      element: body,
      contentStart: body.openEnd ?? startOf(body),
      base: this.baseOf(this.input.base.structure.blocks),
      current,
      extra: [],
    });
    if (this.input.bibliography.length > 0) {
      const user = this.input.review.user("insert");
      const rendered = this.input.writer.render(this.input.bibliography);
      const xml = this.newXml(user ? trackBlocks(rendered, user, this.input.ids) : rendered);
      const last = elements(body).at(-1);
      splices.push(
        last?.name === "w:sectPr"
          ? { from: startOf(last), to: startOf(last), text: xml }
          : appendInside(this.text, body, xml),
      );
    }
    if (selfClosing(body)) {
      // An empty body: what goes into it, in order, inside it.
      const added = splices.map((splice) => splice.text).join("");
      return this.input.review.finish(
        applySplices(this.text, [appendInside(this.text, body, added)]),
      );
    }
    splices.push(...this.unwrittenOutside(splices));
    return this.input.review.finish(applySplices(this.text, splices));
  }

  /** XML the native writer wrote, for where it goes. */
  private newXml(xml: string, scope?: Namespaces): string {
    return rescoped(xml, WRITER_NAMESPACES, scope ?? scopeOf(this.input.base.root, this.parents));
  }

  // -------------------------------------------------------------------------
  // Containers

  /**
   * The changes to a container's counterparts: the body's, or a cell's. Those in
   * `extra` (cells merged into this one) are kept or removed where they are,
   * but nothing new goes into them: they aren't shown.
   */
  private container(spec: {
    element: XmlElement;
    contentStart: number;
    base: readonly Counterpart[];
    current: readonly Counterpart[];
    extra: readonly XmlElement[];
  }): Splice[] {
    const { element } = spec;
    const scope = scopeOf(element, this.parents);
    const baseKeys = spec.base.flatMap((counterpart) =>
      counterpart.key && this.based.has(counterpart.key) ? [counterpart.key] : [],
    );
    const baseIndex = new Map(baseKeys.map((key, index) => [key, index]));
    const seen = new Set<string>();
    const matched = spec.current.map((counterpart) => {
      if (!counterpart.key || seen.has(counterpart.key) || !baseIndex.has(counterpart.key))
        return -1;
      seen.add(counterpart.key);
      return baseIndex.get(counterpart.key) as number;
    });
    const kept = longestIncreasing(matched);
    const keptKeys = new Set([...kept].map((index) => baseKeys[index] as string));

    const splices: Splice[] = [];
    for (const key of baseKeys) {
      if (keptKeys.has(key)) continue;
      const based = this.based.get(key) as Based;
      // A kept-as-is Block the Mind moved is the same element: it can't be both here and there.
      const moved = seen.has(key);
      // Someone's insertion of it rejected, or deletion accepted, leaves no trace.
      const resolved = !moved && hasWordChange(based.counterpart.pending);
      splices.push({
        from: startOf(based.element),
        to: endOf(based.element),
        text:
          (moved && based.counterpart.kind === "kept") || resolved
            ? ""
            : this.removed(based, moved),
      });
    }

    const inElement = (node: XmlElement) => {
      for (let at = this.parents.get(node); at; at = this.parents.get(at)) {
        if (at === element) return true;
        if (at.name === "w:tc" || at.name === "w:body") return false;
      }
      return false;
    };
    this.carry(spec.current);
    let anchor = spec.contentStart;
    /** The counterpart written last: whether it is a table, and its place among the base's if it stayed. */
    let previous: { table: boolean; index: number | null } | null = null;
    spec.current.forEach((counterpart, index) => {
      const keptHere = matched[index] !== -1 && kept.has(matched[index] as number);
      const based = counterpart.key ? this.based.get(counterpart.key) : undefined;
      const table =
        counterpart.kind === "table" || (counterpart.kind === "kept" && isTable(based?.element));
      // Two tables next to each other would run together into one.
      const apart =
        table &&
        previous?.table === true &&
        !(keptHere && previous.index !== null && previous.index === (matched[index] as number) - 1);
      if (keptHere && based) {
        if (apart)
          splices.push({
            from: startOf(based.element),
            to: startOf(based.element),
            text: "<w:p/>",
          });
        splices.push(
          ...this.rewriteInPlace(counterpart, based, () =>
            this.referenceAround(spec.current, index),
          ),
        );
        if (inElement(based.element)) anchor = placeAfter(based.element, element, this.parents);
      } else {
        const xml = this.counterpartXml(counterpart, scope, () =>
          this.referenceAround(spec.current, index),
        );
        splices.push({ from: anchor, to: anchor, text: apart ? `<w:p/>${xml}` : xml });
      }
      previous = { table, index: keptHere ? (matched[index] as number) : null };
    });

    // A cell ends with a paragraph, and so does the body before its last section's properties,
    // unless it still ends with the table it ended with in the file: LibreOffice takes minutes
    // to lay out a paragraph after a table nested thousands deep.
    if (splices.length > 0) {
      const last = spec.current.at(-1);
      const lastBased = last?.key ? this.based.get(last.key) : undefined;
      const endsInTable =
        last === undefined || last.kind === "table" || isTable(lastBased?.element);
      const stillLast =
        lastBased !== undefined &&
        last?.key === baseKeys.at(-1) &&
        keptKeys.has(lastBased.counterpart.key ?? "");
      if (endsInTable && !stillLast) {
        splices.push({ from: anchor, to: anchor, text: "<w:p/>" });
      }
    }
    // A merged cell whose every paragraph went still needs one.
    for (const cell of spec.extra) {
      const counterparts = baseKeys.filter(
        (key) => this.parents.get((this.based.get(key) as Based).element) === cell,
      );
      if (counterparts.length > 0 && counterparts.every((key) => !keptKeys.has(key))) {
        splices.push(appendInside(this.text, cell, "<w:p/>"));
      }
    }
    return withoutEmptyControls(element, splices, this.input);
  }

  /**
   * What Enter carried out of an imported paragraph into the new ones right after it: its text
   * as imported, aligned character by character with its text now and theirs (Enter can fall
   * inside a word), gives each carried character the run it was in, so its formatting goes with it.
   */
  private carry(counterparts: readonly Counterpart[]): void {
    counterparts.forEach((head, index) => {
      const based = head.key ? this.based.get(head.key) : undefined;
      if (!based || head.kind !== "paragraph" || based.element.name !== "w:p") return;
      const after: Counterpart[] = [];
      for (let at = index + 1; at < counterparts.length; at++) {
        const next = counterparts[at];
        if (!next || next.key !== null || next.kind !== "paragraph") break;
        after.push(next);
      }
      if (after.length === 0 || !this.needsWriting(head, based)) return;
      const base = this.baseTokensOf(based);
      const own = this.tokensOfWritten(head, based);
      const theirs = after.map((each) => this.tokensOfWritten(each, null));
      // Each paragraph ends at a mark nothing in the imported text is.
      const ending = (at: number): Token => ({ ...lineBreak(), key: `\u0003${at}` });
      const joined = [...own, ...theirs.flatMap((tokens, at) => [ending(at), ...tokens])];
      const from = new Array<Token | null>(joined.length).fill(null);
      let x = 0;
      let y = 0;
      for (const step of diffSteps(
        base.map((token) => token.key),
        joined.map((token) => token.key),
      )) {
        const token = base[x];
        if (step === "equal" && token && token.kind !== "atom") from[y] = token;
        if (step !== "insert") x++;
        if (step !== "delete") y++;
      }
      let at = own.length;
      after.forEach((each, which) => {
        at += 1;
        const length = theirs[which]?.length ?? 0;
        const carried = from.slice(at, at + length);
        if (carried.some((token) => token !== null)) this.carried.set(each, carried);
        at += length;
      });
    });
  }

  /** The changes to a counterpart the Mind kept in its place: none unless it changed. */
  private rewriteInPlace(
    counterpart: Counterpart,
    based: Based,
    references: () => Reference[],
  ): Splice[] {
    const { element } = based;
    const replace = (xml: string): Splice[] =>
      xml === sliceOf(this.text, element)
        ? []
        : [{ from: startOf(element), to: endOf(element), text: xml }];
    if (counterpart.kind === "paragraph") {
      if (!this.needsWriting(counterpart, based)) return [];
      return replace(
        this.tracked(
          this.paragraphXml(counterpart, based, scopeOf(element, this.parents), references),
          counterpart,
          false,
        ),
      );
    }
    if (counterpart.kind === "table") {
      const pending = hasPending(counterpart);
      if (!this.input.edited(counterpart.node) && !this.forced.has(element) && !pending) return [];
      if (!pending) return this.table(counterpart, based, true);
      const [whole] = this.table(counterpart, based, false);
      return replace(this.tracked(whole?.text ?? sliceOf(this.text, element), counterpart, false));
    }
    if (counterpart.kind === "kept") {
      const atom = readWordAtom(counterpart.node.attrs ?? {});
      if (atom.source && this.input.plan.writes(atom.source, counterpart.node, atom.kind))
        return replace(this.tracked(sliceOf(this.text, element), counterpart, false));
      this.input.plan.copied(counterpart.node);
      return replace(
        this.tracked(
          this.newXml(this.input.writer.render(textBlocks(counterpart.node))),
          counterpart,
          false,
        ),
      );
    }
    if (
      !this.input.edited(counterpart.node) &&
      !this.forced.has(element) &&
      !hasPending(counterpart)
    )
      return [];
    const xml =
      counterpart.node.type === "blockMath" && this.input.edited(counterpart.node)
        ? this.math.writeBlock(
            counterpart,
            based,
            scopeOf(element, this.parents),
            true,
            this.input.review,
            this.input.ids,
            (chunk, sc) => this.newXml(chunk, sc),
          )
        : this.untrackedXml(counterpart, scopeOf(element, this.parents), references);
    return replace(this.tracked(xml, counterpart, false));
  }

  /** A counterpart's XML, written where it wasn't before. */
  private counterpartXml(
    counterpart: Counterpart,
    scope: Namespaces,
    references: () => Reference[],
  ): string {
    return this.tracked(this.untrackedXml(counterpart, scope, references), counterpart, true);
  }

  private untrackedXml(
    counterpart: Counterpart,
    scope: Namespaces,
    references: () => Reference[],
  ): string {
    const based = counterpart.key ? this.based.get(counterpart.key) : undefined;
    const moved = (element: XmlElement) =>
      rescoped(
        sliceOf(this.text, element),
        scopeOf(this.parents.get(element) ?? element, this.parents),
        scope,
      );
    if (counterpart.kind === "paragraph") {
      if (based && !this.needsWriting(counterpart, based)) return moved(based.element);
      return this.paragraphXml(counterpart, based ?? null, scope, references);
    }
    if (counterpart.kind === "table" && based) {
      if (!this.input.edited(counterpart.node) && !this.forced.has(based.element))
        return moved(based.element);
      const [splice] = this.table(counterpart, based, false);
      const from = scopeOf(this.parents.get(based.element) ?? based.element, this.parents);
      return rescoped(splice?.text ?? "", from, scope);
    }
    if (counterpart.kind === "kept") {
      const atom = readWordAtom(counterpart.node.attrs ?? {});
      if (based && atom.source && this.input.plan.writes(atom.source, counterpart.node, atom.kind))
        return moved(based.element);
      if (atom.source) this.input.plan.copied(counterpart.node);
      return this.newXml(this.input.writer.render(textBlocks(counterpart.node)), scope);
    }
    if (based && !this.input.edited(counterpart.node) && !this.forced.has(based.element))
      return moved(based.element);
    if (counterpart.node.type === "blockMath") {
      if (based) {
        return this.math.writeBlock(
          counterpart,
          based,
          scope,
          false,
          this.input.review,
          this.input.ids,
          (chunk, sc) => this.newXml(chunk, sc),
        );
      }
      const latex =
        typeof counterpart.node.attrs?.latex === "string" ? counterpart.node.attrs.latex : "";
      const duplicated = this.math.blockDuplicate(latex, scope);
      if (duplicated !== null) return duplicated;
    }
    // What changes still waiting do to it as a whole is the counterpart's, tracked once.
    const blocks = this.input
      .blocksOf(counterpart.node)
      .map((block): Block => ({ ...block, inserted: undefined, deleted: undefined }));
    const typed = counterpart.pending.inserted?.keepsTyped;
    return this.newXml(this.input.writer.render(blocks, typed), scope);
  }

  /**
   * Whether an imported paragraph must be written again: edited, changed as a
   * whole by a change still waiting that it didn't have in the file, moved in
   * or out of a list, or holding what goes.
   */
  private needsWriting(counterpart: Counterpart, based: Based): boolean {
    if (this.input.bookmarkOf(counterpart.node)) return true;
    return (
      !samePendings(counterpart.pending, based.counterpart.pending) ||
      this.input.edited(counterpart.node) ||
      this.forced.has(based.element) ||
      !sameList(counterpart.list, based.counterpart.list) ||
      counterpart.inListText !== based.counterpart.inListText ||
      this.sectionMoved(counterpart, based)
    );
  }

  private sectionMoved(counterpart: Counterpart, based: Based): boolean {
    const own = child(child(based.element, "w:pPr") ?? based.element, "w:sectPr");
    const ownSource = own ? this.input.base.places.placeOf(own) : null;
    const now = this.sectionSources(counterpart);
    return (
      (ownSource !== null && !now.includes(ownSource)) || now.some((each) => each !== ownSource)
    );
  }

  // -------------------------------------------------------------------------
  // Paragraphs

  /** The section breaks a paragraph holds now, by source, that it writes. */
  private sectionSources(counterpart: Counterpart): string[] {
    const sources: string[] = [];
    for (const node of counterpart.node.content ?? []) {
      const source = sourceOf(node);
      const element = source ? this.input.base.places.get(source) : undefined;
      if (
        source &&
        element?.name === "w:sectPr" &&
        this.input.plan.writes(source, node, "sectionBreak")
      ) {
        sources.push(source);
      }
    }
    return sources;
  }

  private paragraphXml(
    counterpart: Counterpart,
    based: Based | null,
    scope: Namespaces,
    references: () => Reference[],
  ): string {
    const tokens = this.tokensOfWritten(counterpart, based ?? null);
    const filePPr = based ? this.pPrOf(based.element) : "";
    const basePPr = based
      ? resolvedMark(filePPr, based.counterpart.pending, counterpart.pending)
      : "";
    const properties = this.paragraphProperties(counterpart, based, references, basePPr);
    const user = this.input.review.user("insert");
    const pPr =
      user && based && properties.pPr !== basePPr
        ? this.propertiesChanged(properties.pPr, basePPr, user)
        : properties.pPr;
    const { xml, lost } = writeParagraph(
      {
        base: based ? { element: based.element, tokens: this.baseTokensOf(based) } : null,
        current: tokens,
        pPr,
        pPrChanged: pPr !== filePPr,
        fallbackRun: properties.rPr,
        ...(!based && this.carried.has(counterpart) && { carried: this.carried.get(counterpart) }),
        scope,
        track: !counterpart.pending.inserted || isWordChange(counterpart.pending.inserted),
        ...(counterpart.pending.inserted?.keepsTyped && { typed: this.input.review.typed() }),
      },
      {
        ...this.context,
        special: (inline) => this.newXml(this.input.writer.inlineXml([inline]), scope),
        newLink: (href) => this.newXml(this.context.newLink(href), scope),
      },
    );
    if (lost > 0) {
      const text = (counterpart.node.content ?? []).map((each) => each.text ?? "").join("");
      this.losses.push({
        key: `edit:${counterpart.key ?? text}`,
        kind: "edit",
        author: null,
        text: text.slice(0, 120),
      });
    }
    const bookmark = this.input.bookmarkOf(counterpart.node);
    return bookmark ? bookmarkParagraph(xml, bookmark) : xml;
  }

  /** A paragraph's text as imported, with someone's changes to it in the file. */
  private baseTokensOf(based: Based): Token[] {
    if (based.counterpart.node.type === "blockMath") return baseBlockMathTokens(based);
    return withWordChanges(
      baseTokens(based.counterpart.node.content ?? [], this.input.base.origins, this.baseReading),
      based.counterpart.pending,
    );
  }

  /** A paragraph's new properties that say what they were before the User changed them (`w:pPrChange`). */
  private propertiesChanged(pPr: string, was: string, by: Tracking): string {
    const before =
      Properties.paragraph(was).remove("w:rPr", "w:sectPr", "w:pPrChange").toXml() || "<w:pPr/>";
    const change = `<w:pPrChange w:id="${this.input.ids.take("annotation")}" w:author="${escapeXml(by.author)}"${dateAttribute(by.date)}>${before}</w:pPrChange>`;
    return Properties.paragraph(pPr).set("w:pPrChange", change).toXml();
  }

  private pPrOf(element: XmlElement): string {
    const pPr = child(element, "w:pPr");
    return pPr ? sliceOf(this.text, pPr) : "";
  }

  /**
   * A paragraph's properties as they are to be written, and the run
   * properties its new text starts from: an imported paragraph's own, changed
   * only where the Mind changed what it is (a heading's level, a list it is
   * in, a section break it ends); a new one's from the paragraph it follows,
   * as pressing Enter there would make it, or the list item beside it.
   */
  private paragraphProperties(
    counterpart: Counterpart,
    based: Based | null,
    references: () => Reference[],
    basePPr: string,
  ): { pPr: string; rPr: string } {
    const { styles } = this.input;
    const level = noteHeadingLevel(counterpart.node);
    let properties: Properties;
    let rPr = "";
    let formatBefore: ParagraphFormat = {};
    if (based) {
      properties = Properties.paragraph(basePPr);
      formatBefore = formatOf(based.counterpart.node);
      rPr = runOfMark(properties.get("w:rPr"));
      this.relevel(properties, based, level);
      if (
        !sameList(counterpart.list, based.counterpart.list) ||
        counterpart.inListText !== based.counterpart.inListText
      ) {
        if (counterpart.inListText) this.setListText(properties, counterpart.list, based);
        else this.setList(properties, counterpart.list, based);
      }
    } else if (level !== null) {
      // A clause heading the User adds is numbered as the file's headings of its level are,
      // through their own numbering or their style.
      const sibling = this.headingOf(counterpart, level);
      if (sibling) {
        properties = Properties.paragraph(cleaned(this.pPrOf(sibling.element), { numbered: true }));
        this.relevel(properties, sibling, level);
        formatBefore = formatOf(sibling.counterpart.node);
        rPr = this.lastRunOf(sibling);
      } else {
        properties = Properties.paragraph("");
        properties.set(
          "w:pStyle",
          `<w:pStyle w:val="${escapeXml(styles.id(`heading${level}` as "heading1"))}"/>`,
        );
      }
    } else if (counterpart.list) {
      const sibling = this.siblingOf(counterpart);
      properties = Properties.paragraph(sibling ? cleaned(this.pPrOf(sibling.element)) : "");
      if (sibling) formatBefore = formatOf(sibling.counterpart.node);
      rPr = sibling ? this.lastRunOf(sibling) : "";
      if (!sibling) {
        properties.set("w:pStyle", `<w:pStyle w:val="${escapeXml(styles.id("listParagraph"))}"/>`);
      }
      if (counterpart.inListText) this.setListText(properties, counterpart.list, null);
      else this.setList(properties, counterpart.list, null);
    } else {
      const reference = references()[0];
      properties = Properties.paragraph(reference ? reference.pPr : "");
      formatBefore = reference?.format ?? {};
      rPr = reference?.rPr ?? "";
    }
    const format = formatOf(counterpart.node);
    writeFormat(
      properties,
      this.input.lookCurrent ? format : { ...formatBefore, ...format },
      formatBefore,
    );

    // A section break goes with the paragraph that holds it now.
    const sections = this.sectionSources(counterpart);
    const sectPr = properties.get("w:sectPr");
    const ownSection = based
      ? child(child(based.element, "w:pPr") ?? based.element, "w:sectPr")
      : undefined;
    const ownSource = ownSection ? this.input.base.places.placeOf(ownSection) : null;
    const wanted = sections[0] ?? null;
    if (sectPr && wanted !== ownSource) properties.remove("w:sectPr");
    if (wanted && wanted !== ownSource) {
      const element = this.input.base.places.get(wanted);
      if (element) properties.set("w:sectPr", sliceOf(this.text, element));
    }
    return { pPr: !based || properties.changed ? properties.toXml() : basePPr, rPr };
  }

  /** Puts an item's later paragraph at the item's text, as a new .docx writes it (#2334). */
  private setListText(properties: Properties, list: ListPlace | null, based: Based | null): void {
    if (!list) return;
    properties.remove("w:numPr");
    const level = (based && this.importedLevel(based, list)) ?? this.levelOf(list);
    properties.set("w:ind", `<w:ind w:left="${INDENT * (level + 1)}"/>`);
  }

  /** Puts a paragraph in the list it is in now, or takes it out of any. */
  private setList(properties: Properties, list: ListPlace | null, based: Based | null): void {
    if (!list) {
      const own = properties.has("w:numPr");
      properties.remove("w:numPr");
      // Numbered by its style: only a list of none turns that off.
      if (based?.counterpart.list && !own) {
        properties.set("w:numPr", '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="0"/></w:numPr>');
      }
      return;
    }
    const numId = this.numIdOf(list);
    const level = (based && this.importedLevel(based, list)) ?? this.levelOf(list);
    properties.set(
      "w:numPr",
      `<w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="${numId}"/></w:numPr>`,
    );
  }

  /**
   * The numbering a list of the Mind is written with: that of its imported items, else a new one.
   * A numbered list nested in another is an instance of the outer one's, which starts again at its
   * own start; each starts where the editor draws it, a continued list going on from the one before.
   */
  private numIdOf(list: ListPlace): number {
    const known = this.lists.get(list.list);
    if (known !== undefined) return known;
    const own = this.imported(list);
    if (own) {
      if (list.numbered && !this.input.target.hasLevel(own.numId, own.level)) {
        const nested = list.numbered.outer !== list.list;
        const start = this.input.firstNumberOf(list.list, nested);
        const numId = this.input.target.restart(own.numId, list.numbered.scheme, own.level, start);
        this.lists.set(list.list, numId);
        return numId;
      }
      this.lists.set(list.list, own.numId);
      return own.numId;
    }
    const outerNode = list.numbered?.outer;
    const nested = outerNode !== undefined && outerNode !== list.list;
    const start = list.ordered ? this.input.firstNumberOf(list.list, nested) : 1;
    const outer = outerNode
      ? (this.lists.get(outerNode) ??
        this.imported({ ...list, list: outerNode, ordered: true })?.numId)
      : undefined;
    if (outer !== undefined && list.numbered) {
      if (outerNode) this.lists.set(outerNode, outer);
      const numId = this.input.target.restart(outer, list.numbered.scheme, list.depth, start);
      this.lists.set(list.list, numId);
      return numId;
    }
    const numId = this.input.target.list(
      list.numbered?.scheme ?? "bullet",
      list.depth,
      start,
      list.level,
      list.numbered?.custom,
    );
    this.lists.set(list.list, numId);
    if (outerNode) this.lists.set(outerNode, numId);
    return numId;
  }

  private levelOf(list: ListPlace): number {
    return this.imported(list)?.level ?? list.depth;
  }

  /**
   * The Word level an imported item goes at in `place`: its level in the file, through its own
   * numbering or its style's, moved by as many levels as the item was, so a list that starts
   * deeper in the file than in the Note keeps it.
   */
  private importedLevel(based: Based, place: ListPlace): number | null {
    const was = based.counterpart.list;
    const level = this.input.listOf(based.element)?.level;
    if (!was || level === undefined) return null;
    const started = place.startLevel === null ? 0 : place.startLevel - (was.startLevel ?? 0);
    return Math.min(Math.max(level + place.nesting - was.nesting + started, 0), 8);
  }

  private imported(place: ListPlace): { numId: number; level: number } | null {
    for (const item of this.listItems.get(place.list) ?? []) {
      const based = item.key ? this.based.get(item.key) : undefined;
      if (
        !based?.counterpart.list ||
        based.counterpart.list.ordered !== place.ordered ||
        !sameNumbering(place, based.counterpart.list)
      )
        continue;
      const numId = this.input.listOf(based.element)?.numId;
      if (numId !== undefined)
        return { numId: Number(numId), level: this.importedLevel(based, place) ?? place.depth };
    }
    return null;
  }

  /**
   * An imported paragraph's properties moved to the heading level the Mind has it at (null for
   * no heading): its outline level or heading style, and its own numbering as many levels.
   */
  private relevel(properties: Properties, based: Based, level: number | null): void {
    const was = noteHeadingLevel(based.counterpart.node);
    if (level === was) return;
    const direct = properties.has("w:outlineLvl");
    if (level !== null && direct && was !== null) {
      properties.set("w:outlineLvl", `<w:outlineLvl w:val="${level - 1}"/>`);
    } else if (level !== null) {
      properties.remove("w:outlineLvl");
      properties.set(
        "w:pStyle",
        `<w:pStyle w:val="${escapeXml(this.input.styles.id(`heading${level}` as "heading1"))}"/>`,
      );
    } else {
      properties.remove("w:outlineLvl");
      if (!direct) properties.remove("w:pStyle");
    }
    if (level !== null && was !== null)
      shiftNumbering(properties, this.input.listOf(based.element)?.level ?? 0, level - was);
  }

  /** The imported heading the Mind has at `level` nearest before a counterpart, else after: a new heading takes its properties. */
  private headingOf(counterpart: Counterpart, level: number): Based | null {
    const at = this.orderOf.get(counterpart.node);
    if (at === undefined) return null;
    const around = [...this.order.slice(0, at).reverse(), ...this.order.slice(at + 1)];
    for (const each of around) {
      const based = each.key ? this.based.get(each.key) : undefined;
      if (based?.element.name === "w:p" && noteHeadingLevel(each.node) === level) return based;
    }
    return null;
  }

  /** An imported item of the same list, the nearest before this one, else after: a new paragraph takes its look. */
  private siblingOf(counterpart: Counterpart): Based | null {
    if (!counterpart.list) return null;
    const items = this.listItems.get(counterpart.list.list) ?? [];
    const at = items.indexOf(counterpart);
    const order = [...items.slice(0, at).reverse(), ...items.slice(at + 1)];
    for (const item of order) {
      const based = item.key ? this.based.get(item.key) : undefined;
      if (based && based.element.name === "w:p" && !item.inListText) return based;
    }
    return null;
  }

  /** The run properties of a paragraph's last text: what text typed after it would take. */
  private lastRunOf(based: Based): string {
    const nodes = based.counterpart.node.content ?? [];
    for (let index = nodes.length - 1; index >= 0; index--) {
      const node = nodes[index] as NodeJSON;
      if (node.type !== "text") continue;
      const run = this.input.base.origins.get(node);
      const rPr = run ? child(run, "w:rPr") : undefined;
      if (!run || this.inHyperlink(run)) continue;
      return rPr ? withoutFormatChange(sliceOf(this.text, rPr)) : "";
    }
    return runOfMark(Properties.paragraph(this.pPrOf(based.element)).get("w:rPr"));
  }

  private inHyperlink(element: XmlElement): boolean {
    for (let at = this.parents.get(element); at && at.name !== "w:p"; at = this.parents.get(at)) {
      if (at.name === "w:hyperlink") return true;
    }
    return false;
  }

  /**
   * What new paragraphs among a container's counterparts take their look from: the
   * nearest plain imported paragraph before, else after.
   */
  private referenceAround(counterparts: readonly Counterpart[], index: number): Reference[] {
    const plain = (counterpart: Counterpart | undefined) => {
      const based = counterpart?.key ? this.based.get(counterpart.key) : undefined;
      return based &&
        based.counterpart.node.type === "paragraph" &&
        !based.counterpart.list &&
        based.element.name === "w:p"
        ? based
        : null;
    };
    for (const order of [counterparts.slice(0, index).reverse(), counterparts.slice(index + 1)]) {
      for (const counterpart of order) {
        const based = plain(counterpart);
        if (based) {
          return [
            {
              pPr: cleaned(this.pPrOf(based.element)),
              rPr: this.lastRunOf(based),
              format: formatOf(based.counterpart.node),
            },
          ];
        }
      }
    }
    return [];
  }

  // -------------------------------------------------------------------------
  // Tables

  /** A table's changes: cell by cell when its shape is the same, else the table written again. */
  private table(counterpart: Counterpart, based: Based, inPlace: boolean): Splice[] {
    const { element } = based;
    const baseRows = based.counterpart.node.content ?? [];
    const rows = counterpart.node.content ?? [];
    const span = (cell: NodeJSON, name: string) =>
      Math.max(Math.trunc(Number(cell.attrs?.[name])) || 1, 1);
    const sameShape =
      rows.length === baseRows.length &&
      rows.every((row, r) => {
        const baseCells = baseRows[r]?.content ?? [];
        const cells = row.content ?? [];
        return (
          cells.length === baseCells.length &&
          cells.every((cell, c) => {
            const baseCell = baseCells[c] as NodeJSON;
            return (
              span(cell, "colspan") === span(baseCell, "colspan") &&
              span(cell, "rowspan") === span(baseCell, "rowspan")
            );
          })
        );
      });
    const { review, ids } = this.input;
    const pendings = rows.map((row) => nodePendings(row, this.input.reading));
    if (!sameShape || pendings.some((each) => each.inserted)) {
      const xml = this.rebuiltTable(counterpart, based);
      return [{ from: startOf(element), to: endOf(element), text: xml }];
    }
    const splices: Splice[] = patchSameShapeTableSizes(
      this.text,
      element,
      baseRows,
      rows,
      (node) => this.input.base.origins.get(node),
      isHeaderRow,
    );
    rows.forEach((row, r) => {
      const baseRow = baseRows[r] as NodeJSON;
      const tr = this.input.base.origins.get(baseRow);
      const deleted = pendings[r]?.deleted;
      const gone = tr && deleted && rowSplice(tr, review.pending("delete", deleted), ids);
      if (gone) splices.push(gone);
      (row.content ?? []).forEach((cell, c) => {
        const baseCell = (baseRow.content ?? [])[c] as NodeJSON;
        const tc = this.input.base.origins.get(baseCell);
        if (!tc) {
          this.paddingLost(cell);
          return;
        }
        splices.push(...this.cell(tc, baseCell, cell));
      });
    });
    if (inPlace) return splices;
    const start = startOf(element);
    const xml = applySplices(
      sliceOf(this.text, element),
      splices.map((splice) => ({ ...splice, from: splice.from - start, to: splice.to - start })),
    );
    return [{ from: start, to: endOf(element), text: xml }];
  }

  /** Text typed into a place no cell of the document fills, which can't be written. */
  private paddingLost(cell: NodeJSON): void {
    const text = [...flatText(cell)].join("").trim();
    if (text)
      this.losses.push({
        key: `edit:cell:${text.slice(0, 40)}`,
        kind: "edit",
        author: null,
        text: text.slice(0, 120),
      });
  }

  private cell(tc: XmlElement, baseCell: NodeJSON, cell: NodeJSON): Splice[] {
    const tcPr = child(tc, "w:tcPr");
    return this.container({
      element: tc,
      contentStart: tcPr ? endOf(tcPr) : (tc.openEnd ?? startOf(tc)),
      base: this.baseOf(baseCell.content ?? []),
      current: this.currentOf(cell.content ?? []),
      extra: this.input.base.merged.get(baseCell) ?? [],
    });
  }

  /**
   * A table whose rows or columns changed, written again: its properties as
   * they were, its grid as it was if it is as wide, each row and cell from the
   * one the Mind's came from (properties and content), new ones like those
   * beside them, and merged cells as Word writes them.
   */
  private rebuiltTable(counterpart: Counterpart, based: Based): string {
    const { element } = based;
    const text = this.text;
    const tblPr = child(element, "w:tblPr");
    const grid = child(element, "w:tblGrid");
    const widths = grid
      ? elements(grid)
          .filter((each) => each.name === "w:gridCol")
          .map((each) => Number(each.attrs["w:w"]) || 0)
      : [];

    const rows = counterpart.node.content ?? [];
    const shapes: TableCell[][] = rows.map((row) =>
      (row.content ?? []).map((cell) => ({
        header: cell.type === "tableHeader",
        colspan: Math.max(Math.trunc(Number(cell.attrs?.colspan)) || 1, 1),
        rowspan: Math.max(Math.trunc(Number(cell.attrs?.rowspan)) || 1, 1),
        align: null,
        content: [],
      })),
    );
    const nodeOf = new Map<TableCell, NodeJSON>();
    for (const [r, cells] of shapes.entries()) {
      for (const [c, cell] of cells.entries())
        nodeOf.set(cell, (rows[r]?.content ?? [])[c] as NodeJSON);
    }
    const layout = tableLayout(shapes);
    const explicitWidths = extractNodeColumnWidths(rows);
    const total = widths.reduce((sum, width) => sum + width, 0) || 9000;
    const columnWidths =
      explicitWidths && explicitWidths.length === layout.columns
        ? explicitWidths.map((w) => Math.max(1, pxToTwips(w)))
        : widths.length === layout.columns && widths.every((width) => width > 0)
          ? widths
          : Array.from({ length: layout.columns }, () => Math.floor(total / layout.columns));
    const gridXml =
      !explicitWidths && grid && widths.length === layout.columns
        ? sliceOf(text, grid)
        : `<w:tblGrid>${columnWidths.map((width) => `<w:gridCol w:w="${width}"/>`).join("")}</w:tblGrid>`;

    // Where each of the Mind's cells came from: the cell whose paragraphs it holds.
    const baseCells = new Map<string, { tc: XmlElement; tr: XmlElement; node: NodeJSON }>();
    for (const baseRow of based.counterpart.node.content ?? []) {
      const tr = this.input.base.origins.get(baseRow);
      for (const baseCell of baseRow.content ?? []) {
        const tc = this.input.base.origins.get(baseCell);
        if (!tr || !tc) continue;
        for (const inner of counterpartsOf(baseCell.content ?? [], this.baseKey)) {
          if (inner.key) baseCells.set(inner.key, { tc, tr, node: baseCell });
        }
      }
    }
    const originOf = (cell: NodeJSON) => {
      for (const inner of this.currentOf(cell.content ?? [])) {
        const found = inner.key ? baseCells.get(inner.key) : undefined;
        if (found) return found;
      }
      return null;
    };
    const used = new Set<XmlElement>();
    const chainOf = (from: XmlElement, upTo: XmlElement) => {
      const chain: XmlElement[] = [];
      for (let at = this.parents.get(from); at && at !== upTo; at = this.parents.get(at))
        chain.unshift(at);
      return chain;
    };
    const rowWrappers = new Wrapping(text);
    let rowChain: XmlElement[] = [];

    // Each row of the Mind's from the row it was, once; the document's others the User deleted.
    const rowOrigins = rows.map((row) => {
      const found = (row.content ?? []).map(originOf).find((each) => each !== null)?.tr ?? null;
      const tr = found && !used.has(found) ? found : null;
      if (tr) used.add(tr);
      return { found, tr };
    });
    const baseRows = (based.counterpart.node.content ?? []).flatMap((baseRow) => {
      const tr = this.input.base.origins.get(baseRow);
      return tr ? [{ tr, node: baseRow }] : [];
    });
    let removedTo = 0;
    /** The document's rows before `until` that the Mind no longer has, as the User's deletions. */
    const removedRows = (until: number) => {
      let removed = "";
      for (; removedTo < until; removedTo++) {
        const { tr, node } = baseRows[removedTo] as { tr: XmlElement; node: NodeJSON };
        if (used.has(tr)) continue;
        const sources = (node.content ?? []).flatMap((cell) =>
          counterpartsOf(cell.content ?? [], this.baseKey).flatMap((inner) =>
            this.sourcesIn(inner),
          ),
        );
        removed += this.removedCopy(tr, sources, false);
      }
      return removed;
    };
    const userInsert = this.input.review.user("insert");

    let xml =
      openTag(text, element) +
      rebuiltTableProperties(text, tblPr, columnWidths, explicitWidths !== null) +
      gridXml;
    xml += this.keptBetween(element);
    layout.rows.forEach((slots, r) => {
      const row = rows[r] as NodeJSON;
      const { found, tr } = rowOrigins[r] as { found: XmlElement | null; tr: XmlElement | null };
      if (tr) xml += removedRows(baseRows.findIndex((each) => each.tr === tr));
      // A new row goes where the row before it is: inside a repeating section, say.
      if (found) rowChain = chainOf(found, element);
      xml += rowWrappers.to(rowChain);
      const header = isHeaderRow(row);
      let rowXml = tr ? openTag(text, tr) : "<w:tr>";
      const tblPrEx = tr ? child(tr, "w:tblPrEx") : undefined;
      if (tblPrEx) rowXml += sliceOf(text, tblPrEx);
      const baseRow = tr ? baseRows.find((each) => each.tr === tr)?.node : undefined;
      rowXml += rebuiltRowProperties(text, tr, row, baseRow, header);
      const cellWrappers = new Wrapping(text);
      let cellChain: XmlElement[] = [];
      let column = 0;
      for (const slot of slots) {
        const colspan = slot.cell?.colspan ?? 1;
        const width = columnWidths
          .slice(column, column + colspan)
          .reduce((sum, each) => sum + each, 0);
        column += colspan;
        if (!slot.cell || slot.continued) {
          rowXml += `${cellWrappers.to(cellChain)}<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>${colspan > 1 ? `<w:gridSpan w:val="${colspan}"/>` : ""}${slot.continued ? "<w:vMerge/>" : ""}</w:tcPr><w:p/></w:tc>`;
          continue;
        }
        const node = nodeOf.get(slot.cell) as NodeJSON;
        const origin = originOf(node);
        const fresh = origin && !used.has(origin.tc) ? origin : null;
        if (fresh) used.add(fresh.tc);
        if (origin) cellChain = chainOf(origin.tc, origin.tr);
        rowXml += cellWrappers.to(cellChain) + this.rebuiltCell(node, fresh, slot.cell, width);
      }
      const whole = `${rowXml}${cellWrappers.to([])}</w:tr>`;
      const pending = nodePendings(row, this.input.reading);
      const changed = this.trackedAs(whole, pending);
      xml += !tr && userInsert ? trackBlocks(changed, userInsert, this.input.ids) : changed;
    });
    xml += removedRows(baseRows.length);
    return `${xml}${rowWrappers.to([])}${closeTag(element)}`;
  }

  private rebuiltCell(
    node: NodeJSON,
    origin: { tc: XmlElement; node: NodeJSON } | null,
    shape: TableCell,
    width: number,
  ): string {
    const text = this.text;
    const tcPr = origin ? child(origin.tc, "w:tcPr") : undefined;
    const properties = new CellProperties(tcPr ? sliceOf(text, tcPr) : "");
    properties.set("w:tcW", `<w:tcW w:w="${width}" w:type="dxa"/>`);
    properties.remove("w:hMerge", "w:vMerge", "w:gridSpan");
    if (shape.colspan > 1) properties.set("w:gridSpan", `<w:gridSpan w:val="${shape.colspan}"/>`);
    if (shape.rowspan > 1) properties.set("w:vMerge", '<w:vMerge w:val="restart"/>');
    let content: string;
    if (origin) {
      const { tc } = origin;
      const splices = this.cell(tc, origin.node, node);
      const start = startOf(tc);
      const patched = applySplices(
        sliceOf(text, tc),
        splices.map((splice) => ({ ...splice, from: splice.from - start, to: splice.to - start })),
      );
      const own = child(tc, "w:tcPr");
      const from = (own ? endOf(own) : (tc.openEnd ?? start)) - start;
      content = selfClosing(tc) ? "" : patched.slice(from, patched.length - closeTag(tc).length);
    } else {
      content = this.currentOf(node.content ?? [])
        .map((counterpart) =>
          this.counterpartXml(counterpart, scopeOf(this.input.base.root, this.parents), () => []),
        )
        .join("");
    }
    if (!content.trimEnd().endsWith("</w:p>") && !content.trimEnd().endsWith("<w:p/>"))
      content += "<w:p/>";
    const open = origin ? openTag(text, origin.tc) : "<w:tc>";
    return `${open}${properties.toXml()}${content}</w:tc>`;
  }

  /** Marks between a table's rows and cells (a bookmark) that are still written, kept at its start. */
  private keptBetween(table: XmlElement): string {
    let xml = "";
    for (const each of walk(table, (element) => element.name !== "w:tc")) {
      const place = this.input.base.places.placeOf(each);
      if (place && each.name !== "w:tc" && this.input.plan.written(place))
        xml += sliceOf(this.text, each);
    }
    return xml;
  }

  // -------------------------------------------------------------------------

  /**
   * Kept-as-is marks between paragraphs (a bookmark the Mind holds in the
   * paragraph after it) that nothing writes any more: removed where they are,
   * unless what holds them is written again anyway.
   */
  private unwrittenOutside(splices: readonly Splice[]): Splice[] {
    // A table's rows aren't what holds a mark between them: only paragraphs and kept Blocks are.
    const holders = new Set(
      [...this.based.values()]
        .filter((each) => each.counterpart.kind !== "table")
        .map((each) => each.element),
    );
    const covered = (element: XmlElement) =>
      splices.some(
        (splice) =>
          splice.from < splice.to && splice.from <= startOf(element) && endOf(element) <= splice.to,
      );
    const removed: Splice[] = [];
    for (const based of this.based.values()) {
      if (based.counterpart.kind !== "paragraph") continue;
      for (const node of based.counterpart.node.content ?? []) {
        const source = sourceOf(node);
        const element = source ? this.input.base.places.get(source) : undefined;
        if (!source || !element || this.input.plan.written(source)) continue;
        let inside = false;
        for (let at = this.parents.get(element); at; at = this.parents.get(at)) {
          if (holders.has(at)) inside = true;
        }
        if (!inside && !covered(element))
          removed.push({ from: startOf(element), to: endOf(element), text: "" });
      }
    }
    return removed;
  }
}

/** The properties of a wrapper (a content control's, custom XML's), written when it is opened. */
const WRAPPER_PROPERTIES = new Set(["w:sdtPr", "w:sdtEndPr", "w:customXmlPr"]);

/**
 * Wrappers (content controls, custom XML) around rows or cells as a table is
 * written again: opened and closed so that exactly those a row or cell was in
 * are open. One closed once isn't opened again, so its id isn't written twice.
 */
class Wrapping {
  private open: XmlElement[] = [];
  private readonly closed = new Set<XmlElement>();

  constructor(private readonly text: string) {}

  to(chain: readonly XmlElement[]): string {
    const wanted = chain.filter((each) => this.open.includes(each) || !this.closed.has(each));
    let same = 0;
    while (same < this.open.length && same < wanted.length && this.open[same] === wanted[same])
      same++;
    let xml = "";
    for (let at = this.open.length - 1; at >= same; at--) {
      const element = this.open[at] as XmlElement;
      xml += closeTag(element);
      this.closed.add(element);
    }
    for (const element of wanted.slice(same)) {
      xml += openTag(this.text, element);
      for (const each of elements(element)) {
        if (WRAPPER_PROPERTIES.has(each.name)) xml += sliceOf(this.text, each);
      }
    }
    this.open = wanted;
    return xml;
  }
}

/** A cell's properties, changed in place. */
class CellProperties {
  private readonly properties: Properties;
  constructor(xml: string) {
    this.properties = Properties.ofOrder("w:tcPr", xml, CELL_ORDER);
  }
  set(name: string, xml: string): void {
    this.properties.set(name, xml);
  }
  remove(...names: string[]): void {
    this.properties.remove(...names);
  }
  toXml(): string {
    return this.properties.toXml() || "<w:tcPr/>";
  }
}

/** Whether changes still waiting add or remove a counterpart as a whole. */
const hasPending = (counterpart: Counterpart) =>
  counterpart.pending.inserted !== undefined || counterpart.pending.deleted !== undefined;

/** Whether someone's change from the file adds or removes something as a whole (#108). */
const hasWordChange = (pending: Pendings) =>
  isWordChange(pending.inserted) || isWordChange(pending.deleted);

/**
 * A paragraph's properties without the mark of someone's change to the whole
 * paragraph (#108) that the User accepted or rejected since.
 */
function resolvedMark(pPr: string, was: Pendings, now: Pendings): string {
  const names = [
    ...(isWordChange(was.inserted) && was.inserted.id !== now.inserted?.id ? ["w:ins"] : []),
    ...(isWordChange(was.deleted) && was.deleted.id !== now.deleted?.id ? ["w:del"] : []),
  ];
  const properties = Properties.paragraph(pPr);
  const rPr = properties.get("w:rPr");
  if (names.length === 0 || !rPr) return pPr;
  const run = Properties.run(rPr)
    .remove(...names)
    .toXml();
  if (run) properties.set("w:rPr", run);
  else properties.remove("w:rPr");
  return properties.toXml();
}

/**
 * Whether an item is where it was in the file: as deep in lists, its list starting at the same
 * level. A list that names no start level, as in a Note imported before lists kept theirs, starts
 * where the file's does.
 */
const isHeaderRow = (row: NodeJSON) =>
  (row.content ?? []).length > 0 &&
  (row.content ?? []).every((cell) => cell.type === "tableHeader");

/** A heading's level, 1 to 6, as the export writes it; null for any other Block. */
const noteHeadingLevel = (node: NodeJSON): number | null =>
  node.type === "heading" ? Math.min(Math.max(Number(node.attrs?.level) || 1, 1), 6) : null;

/**
 * Moves a paragraph's own numbering from its Word level `from` (its own, or its style's) `by`
 * levels, as Tab does a list item's, when the User changes its heading's level. Numbering only
 * its style gives comes with the new style.
 */
function shiftNumbering(properties: Properties, from: number, by: number): void {
  const numPr = properties.get("w:numPr");
  if (!numPr || by === 0) return;
  const element = parseXml(numPr);
  const numId = child(element, "w:numId")?.attrs["w:val"];
  if (numId === undefined || numId === "0") return;
  const moved = Math.min(Math.max(from + by, 0), 8);
  properties.set(
    "w:numPr",
    `<w:numPr><w:ilvl w:val="${moved}"/><w:numId w:val="${escapeXml(numId)}"/></w:numPr>`,
  );
}

/**
 * Properties to start a new paragraph from: what makes a paragraph the one it
 * is (its section, a frame, a page break before it, a tracked change to it)
 * left out, and its numbering and outline level unless `numbered`: a new
 * heading is numbered as the heading it takes them from.
 */
function cleaned(pPr: string, { numbered = false } = {}): string {
  const properties = Properties.paragraph(pPr).remove(
    "w:sectPr",
    "w:pPrChange",
    "w:framePr",
    "w:pageBreakBefore",
    ...(numbered ? [] : ["w:numPr", "w:outlineLvl"]),
  );
  const rPr = properties.get("w:rPr");
  if (rPr) {
    const run = Properties.run(rPr).remove(
      "w:ins",
      "w:del",
      "w:moveFrom",
      "w:moveTo",
      "w:rPrChange",
    );
    const xml = run.toXml();
    if (xml) properties.set("w:rPr", xml);
    else properties.remove("w:rPr");
  }
  return properties.toXml();
}

/** A paragraph mark's run properties as a run's: without its own tracked changes. */
function runOfMark(rPr: string | null): string {
  if (!rPr) return "";
  return Properties.run(rPr)
    .remove("w:ins", "w:del", "w:moveFrom", "w:moveTo", "w:rPrChange")
    .toXml();
}

/** A kept-as-is Block's text, a paragraph a line, for writing a copy. */
function textBlocks(node: NodeJSON): Block[] {
  return wordAtomText(readWordAtom(node.attrs ?? {}))
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => ({
      kind: "paragraph",
      content: [{ kind: "text", text: line, marks: { ...PLAIN } }],
    }));
}

function* flatText(node: NodeJSON): Generator<string> {
  if (node.text) yield node.text;
  for (const each of node.content ?? []) yield* flatText(each);
}

/** The indices in the longest increasing run of `values` (ignoring -1s): what stays in its place. */
function longestIncreasing(values: readonly number[]): Set<number> {
  const tails: number[] = [];
  const tailIndex: number[] = [];
  const previous = new Array<number>(values.length).fill(-1);
  values.forEach((value, index) => {
    if (value < 0) return;
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((tails[middle] as number) < value) low = middle + 1;
      else high = middle;
    }
    tails[low] = value;
    tailIndex[low] = index;
    previous[index] = low > 0 ? (tailIndex[low - 1] as number) : -1;
  });
  const kept = new Set<number>();
  for (let at = tailIndex[tails.length - 1] ?? -1; at >= 0; at = previous[at] as number) {
    kept.add(values[at] as number);
  }
  return kept;
}
