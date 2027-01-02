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
} from "../../mindText";
import { diffSteps } from "../../proposals/diff";
import { type DocxWriter, INDENT, piecesOf, WRITER_NAMESPACES } from "../docx";
import {
  appendInside,
  applySplices,
  endOf,
  isWithin,
  type Namespaces,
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
import { dateAttribute, escapeXml, type WordIds } from "../wordml";
import { type Review, type Tracking, trackBlocks } from "../wordReview";
import { type AtomPlan, copiedText } from "./atoms";
import { createExtraMover, placeAfter, withoutEmptyControls } from "./controls";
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
import { applyCarriedPending, carriedRanges, reconcileSplitHead } from "./splitCarry";
import { longestIncreasing } from "./tableOrigins";
import { patchTableXml } from "./tablePatch";
import {
  applyPushDownInPlace,
  cellHasTyped,
  waitingWordChangesOf,
  withWordChanges,
  wordChangeTokens,
} from "./wholeChanges";

export interface DocumentPatchInput {
  base: WordDocument;
  /** The Mind's Blocks, as JSON. */
  current: readonly NodeJSON[];
  /** Where a node of the Mind came from in the document, if it did. */
  currentKey(node: NodeJSON): string | null;
  /** Whether a node imported from the document was edited since. */
  edited(node: NodeJSON): boolean;
  /** Whether a child Block inside a pending AI cell holds User content (read from Yjs directly). */
  userContentNode?: (node: NodeJSON) => boolean;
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
  /** Effective pendings of each current node (inheriting enclosing table/row/cell pendings). */
  private readonly effectivePending = new Map<NodeJSON, Pendings>();
  private readonly context: ParagraphContext;
  /** Paragraphs and tables holding something kept as is that is no longer written there. */
  private readonly forced = new Set<XmlElement>();
  /** Cell paragraphs whose enclosing row/cell revision mark was stripped while still pending. */
  private readonly strippedMarks = new Map<XmlElement, { del?: boolean; ins?: boolean }>();
  /** New paragraphs' characters that Enter carried out of an imported paragraph (`carry`). */
  private readonly carried = new Map<Counterpart, (Token | null)[]>();
  private readonly waitingWordChanges: ReadonlySet<string>;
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
      true,
    );
    this.collect(
      counterpartsOf(input.current, input.currentKey, input.reading),
      input.currentKey,
      (counterpart) => {
        this.orderOf.set(counterpart.node, this.order.length);
        this.order.push(counterpart);
        this.effectivePending.set(counterpart.node, counterpart.pending);
        this.forceForComments(counterpart);
        if (!counterpart.list) return;
        this.listItems.set(counterpart.list.list, [
          ...(this.listItems.get(counterpart.list.list) ?? []),
          counterpart,
        ]);
      },
      input.reading,
      true,
      true,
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
    this.waitingWordChanges = waitingWordChangesOf(this.order, (node) => input.tokensOf(node));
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
      waitingWordChanges: this.waitingWordChanges,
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
    return counterpartsOf(blocks, this.input.currentKey, this.input.reading).map((each) => {
      const pending = this.effectivePending.get(each.node);
      return pending ? { ...each, pending } : each;
    });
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
    const out = review.waiting(xml, { inserted, deleted });
    const user = review.user("insert");
    const carriedDel =
      this.carried.get(counterpart)?.some((token, at) => {
        const current = this.writtenTokens.get(counterpart.node)?.[at];
        return token !== null && current !== undefined && isWordChange(current.pending.deleted);
      }) ?? false;
    return added && user && !counterpart.pending.inserted && !carriedDel
      ? trackBlocks(out, user, ids)
      : out;
  }

  /**
   * What the User deleted, kept where it was as their deletion when their
   * edits are tracked: without what the Mind writes elsewhere and can't be in
   * the file twice (a bookmark moved with its paragraph).
   */
  private removed(based: Based, moved: boolean): string {
    return this.removedCopy(based.element, this.sourcesIn(based.counterpart), moved);
  }

  /** An element as the User's deletion, without what can't be in the file twice; "" when their edits aren't tracked. */
  private removedCopy(
    element: XmlElement,
    sources: readonly string[],
    moved: boolean,
    extra: readonly Splice[] = [],
  ): string {
    const user = this.input.review.user("delete");
    if (!user) return "";
    const start = startOf(element);
    const ranges: [number, number][] = [];
    for (const source of sources) {
      if (this.input.plan.leavesDeletion(source)) continue;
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
    for (const splice of extra) {
      if (!splices.some((each) => splice.from < each.to && each.from < splice.to))
        splices.push(splice);
    }
    let copy = applySplices(sliceOf(this.text, element), splices);
    // What moved is written again where it is now, with its paragraphs' ids: those must stay unique.
    if (moved) copy = copy.replace(/\s(?:w14:paraId|w14:textId)="[^"]*"/g, "");
    return trackBlocks(copy, user, this.input.ids);
  }

  /** The sources of what is kept as is in a counterpart as imported, in its cells too. */
  private sourcesIn(counterpart: Counterpart): string[] {
    if (counterpart.kind === "kept") {
      const source = readWordAtom(counterpart.node.attrs ?? {}).source;
      return source ? [source] : [];
    }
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
      const { inserted } = counterpart.pending;
      const waits = inserted !== undefined && !isWordChange(inserted);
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
        for (const each of alignTokens(
          based ? this.baseTokensOf(based, false) : [],
          tokens,
          this.waitingWordChanges,
        )) {
          if (each.step === "delete") continue;
          const token = tokens[each.y] as Token;
          const suggested = waits || each.step === "proposed";
          if (suggested && token.marks.comments.length === 0) continue;
          const authorship: Authorship =
            each.step === "equal"
              ? "own"
              : suggested || token.kind !== "char"
                ? "neither"
                : token.ai
                  ? "ai"
                  : /^\s$/u.test(token.char)
                    ? "neither"
                    : "own";
          yield {
            key: token,
            authorship,
            sentences: suggested ? [] : failedOn(token),
            ...(token.marks.comments.length > 0 && { comments: [...token.marks.comments] }),
          };
        }
      } else if (waits) {
        yield* piecesOf(this.input.blocksOf(counterpart.node), true);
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
    propagateTable = true,
    onlyBased = false,
  ): void {
    for (const counterpart of counterparts) {
      visit(counterpart);
      if (counterpart.kind !== "table") continue;
      const tablePending = propagateTable ? counterpart.pending : {};
      for (const row of counterpart.node.content ?? []) {
        const rowPending = propagateTable ? { ...tablePending, ...nodePendings(row, reading) } : {};
        for (const cell of row.content ?? []) {
          const cellPending = propagateTable
            ? { ...rowPending, ...nodePendings(cell, reading) }
            : {};
          this.collect(
            counterpartsOf(cell.content ?? [], keyOf, reading).map((inner) =>
              onlyBased && (!inner.key || !this.based.has(inner.key))
                ? inner
                : { ...inner, pending: { ...cellPending, ...inner.pending } },
            ),
            keyOf,
            visit,
            reading,
            propagateTable,
            onlyBased,
          );
        }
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
  private readonly writtenTokens = new Map<NodeJSON, Token[]>();
  private readonly writtenTyped = new Map<NodeJSON, ReadonlySet<number>>();

  private rawTokensOf(node: NodeJSON, recordCopy: boolean): Token[] {
    const { plan } = this.input;
    return this.input.tokensOf(node).flatMap((token): Token[] => {
      const { node: atomNode } = token;
      if (token.kind !== "atom" || !token.source || !atomNode) return [token];
      if (plan.writes(token.source, atomNode, keptKindOf(atomNode))) {
        const mathKey = this.math.keyForAtom(token.source);
        return [mathKey !== undefined ? { ...token, key: mathKey } : token];
      }
      if (token.inline) {
        // A note kept as is is a new footnote with only its text, so it is said, as a copy is.
        if (recordCopy && atomNode.type === WORD_ATOM_NODE) plan.copied(atomNode);
        return [{ ...special(token.inline), ...(token.noted && { noted: token.noted }) }];
      }
      if (!plan.isForeign(atomNode) && !plan.written(token.source)) return [];
      if (recordCopy) plan.copied(atomNode);
      return asCharacters(token, copiedText(atomNode));
    });
  }

  private tokensOfWritten(counterpart: Counterpart, based: Based | null): Token[] {
    const cached = this.writtenTokens.get(counterpart.node);
    if (cached) return cached;
    const tokens = this.rawTokensOf(counterpart.node, true);
    if (!based) {
      this.writtenTokens.set(counterpart.node, tokens);
      return tokens;
    }
    const { tokens: result, typed } = wordChangeTokens(
      tokens,
      counterpart.pending,
      () => this.baseTokensOf(based, false),
      this.strippedMarks.get(based.element),
    );
    this.writtenTokens.set(counterpart.node, result);
    this.writtenTyped.set(counterpart.node, typed);
    return result;
  }

  private hasTypedInCell(cell: NodeJSON, enclosing: Pendings): boolean {
    return cellHasTyped(cell, enclosing, {
      reading: this.input.reading,
      currentOf: (blocks) => this.currentOf(blocks),
      basedOf: (key) => this.based.has(key),
      rawTokensOf: (node) => this.rawTokensOf(node, false),
      baseTokensOf: (key) => {
        const based = this.based.get(key);
        return based ? this.baseTokensOf(based, false) : [];
      },
      userContentNode: this.input.userContentNode,
    });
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
    const extra = createExtraMover(this.text, scope, this.parents);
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
        const own = this.rewriteInPlace(counterpart, based, () =>
          this.referenceAround(spec.current, index),
        );
        if (inElement(based.element)) {
          const at = startOf(based.element);
          if (apart) splices.push({ from: at, to: at, text: "<w:p/>" });
          splices.push(...own);
          anchor = placeAfter(based.element, element, this.parents);
        } else extra.push(based.element, based.counterpart.key, own, apart, anchor, splices);
      } else {
        extra.flush(anchor, splices);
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
        keptKeys.has(lastBased.counterpart.key ?? "") &&
        !extra.movedOut.has(lastBased.counterpart.key ?? "");
      if (endsInTable && !stillLast) {
        splices.push({ from: anchor, to: anchor, text: "<w:p/>" });
      }
    }
    // A merged cell whose every paragraph went still needs one.
    for (const cell of spec.extra) {
      const counterparts = baseKeys.filter(
        (key) => this.parents.get((this.based.get(key) as Based).element) === cell,
      );
      if (
        counterparts.length > 0 &&
        counterparts.every((key) => !keptKeys.has(key) || extra.movedOut.has(key))
      ) {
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
      const pushDown = this.strippedMarks.get(based.element);
      const splitTargets = after.map((each, which) =>
        each.pending.inserted || each.pending.deleted ? [] : (theirs[which] ?? []),
      );
      const ranges =
        isWordChange(head.pending.inserted) || isWordChange(head.pending.deleted)
          ? carriedRanges(base, own, splitTargets, this.context.waitingWordChanges)
          : [];
      const carriedTail: Token[] = [];
      after.forEach((each, which) => {
        at += 1;
        const tokens = theirs[which] ?? [];
        const carried = from.slice(at, at + tokens.length);
        if (carried.some((token) => token !== null)) this.carried.set(each, carried);
        const range = ranges[which];
        if (range) {
          applyCarriedPending(tokens, range, head.pending, pushDown);
          carriedTail.push(...tokens.slice(range.from, range.to));
        }
        at += tokens.length;
      });
      if (carriedTail.length > 0) {
        this.writtenTyped.set(
          head.node,
          reconcileSplitHead(own, carriedTail, head.pending, base, pushDown),
        );
      }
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
      const tableDiff = !samePendings(counterpart.pending, based.counterpart.pending);
      const waitingTable: Pendings = {
        ...(counterpart.pending.inserted?.id !== based.counterpart.pending.inserted?.id && {
          inserted: counterpart.pending.inserted,
        }),
        ...(counterpart.pending.deleted?.id !== based.counterpart.pending.deleted?.id && {
          deleted: counterpart.pending.deleted,
        }),
      };
      const pending = waitingTable.inserted !== undefined || waitingTable.deleted !== undefined;
      if (
        !this.input.edited(counterpart.node) &&
        !this.forced.has(element) &&
        !pending &&
        !tableDiff
      )
        return [];
      if (!pending) return this.table(counterpart, based, true);
      const [whole] = this.table(counterpart, based, false);
      return replace(
        this.tracked(
          whole?.text ?? sliceOf(this.text, element),
          { ...counterpart, pending: waitingTable },
          false,
        ),
      );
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
      const tableDiff = !samePendings(counterpart.pending, based.counterpart.pending);
      if (!this.input.edited(counterpart.node) && !this.forced.has(based.element) && !tableDiff)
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
    let blocks = this.input
      .blocksOf(counterpart.node)
      .map((block): Block => ({ ...block, inserted: undefined, deleted: undefined }));
    for (let d = 0; d < (counterpart.quoteDepth ?? 0); d++) {
      blocks = [{ kind: "quote", content: blocks }];
    }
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
      (counterpart.quoteDepth ?? 0) !== (based.counterpart.quoteDepth ?? 0) ||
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
    const stripped = based ? this.strippedMarks.get(based.element) : undefined;
    const strippedEnclosing =
      stripped && based
        ? {
            ...(stripped.ins && { inserted: based.counterpart.pending.inserted }),
            ...(stripped.del && { deleted: based.counterpart.pending.deleted }),
          }
        : undefined;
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
        enclosing: strippedEnclosing
          ? { ...strippedEnclosing, ...counterpart.pending }
          : counterpart.pending,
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
  private baseTokensOf(based: Based, withStripped = true): Token[] {
    if (based.counterpart.node.type === "blockMath") return baseBlockMathTokens(based);
    const stripped = withStripped ? this.strippedMarks.get(based.element) : undefined;
    const tokens = baseTokens(
      based.counterpart.node.content ?? [],
      this.input.base.origins,
      this.baseReading,
    );
    if (!stripped) return withWordChanges(tokens, based.counterpart.pending);
    const inside = (run: XmlElement | null, tag: "w:del" | "w:ins"): boolean => {
      for (
        let at = run ? this.parents.get(run) : undefined;
        at && at !== based.element;
        at = this.parents.get(at)
      ) {
        if (at.name === tag) return true;
      }
      return false;
    };
    return tokens.map((token) => {
      const keepIns = !stripped.ins || inside(token.run, "w:ins");
      const keepDel = !stripped.del || inside(token.run, "w:del");
      return (
        withWordChanges([token], {
          ...(keepIns && { inserted: based.counterpart.pending.inserted }),
          ...(keepDel && { deleted: based.counterpart.pending.deleted }),
        })[0] ?? token
      );
    });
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
    const quoteDepth = counterpart.quoteDepth ?? 0;
    const baseQuoteDepth = based?.counterpart.quoteDepth ?? 0;
    const quoteDelta = INDENT * (quoteDepth - (based ? baseQuoteDepth : 0));
    if (quoteDelta !== 0) {
      if (!based && quoteDepth > 0 && level === null && !counterpart.list) {
        properties.set("w:pStyle", `<w:pStyle w:val="${escapeXml(styles.id("quote"))}"/>`);
      }
      const listBase = counterpart.list ? INDENT * (counterpart.list.level + 1) : 0;
      shiftLeftIndent(properties, quoteDelta, listBase);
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
    return patchTableXml(
      {
        text: this.text,
        parents: this.parents,
        origins: this.input.base.origins,
        merged: this.input.base.merged,
        baseKey: this.baseKey,
        baseReading: this.baseReading,
        reading: this.input.reading,
        review: this.input.review,
        ids: this.input.ids,
        currentOf: (blocks) => this.currentOf(blocks),
        hasTypedInCell: (cell, enclosing) => this.hasTypedInCell(cell, enclosing),
        cell: (tc, baseCell, cell, baseRowPending, curRowPending, extra, stripped) =>
          this.cell(tc, baseCell, cell, baseRowPending, curRowPending, extra, stripped),
        counterpartXml: (each) =>
          this.counterpartXml(each, scopeOf(this.input.base.root, this.parents), () => []),
        removedCopy: (el, sources, extra, moved) =>
          this.removedCopy(el, sources, Boolean(moved), extra),
        sourcesIn: (each) => this.sourcesIn(each),
        keptBetween: (tbl) => this.keptBetween(tbl),
      },
      counterpart,
      based,
      inPlace,
    );
  }

  private cell(
    tc: XmlElement,
    baseCell: NodeJSON,
    cell: NodeJSON,
    baseRowPending: Pendings = {},
    curRowPending: Pendings = {},
    extra: readonly XmlElement[] = this.input.base.merged.get(baseCell) ?? [],
    stripped?: { del?: boolean; ins?: boolean },
  ): Splice[] {
    const tcPr = child(tc, "w:tcPr");
    const basePending = { ...baseRowPending, ...nodePendings(baseCell, this.baseReading) };
    const curPending = { ...curRowPending, ...nodePendings(cell, this.input.reading) };
    const pushDown =
      (stripped?.del && (curPending.deleted || isWordChange(basePending.deleted))) ||
      (stripped?.ins && (curPending.inserted || isWordChange(basePending.inserted)))
        ? {
            del: Boolean(
              stripped?.del && (curPending.deleted || isWordChange(basePending.deleted)),
            ),
            ins: Boolean(
              stripped?.ins && (curPending.inserted || isWordChange(basePending.inserted)),
            ),
          }
        : null;
    const inCells = (counterpart: Counterpart) => {
      const based = counterpart.key ? this.based.get(counterpart.key) : undefined;
      return (
        !based ||
        isWithin(based.element, tc, this.parents) ||
        extra.some((each) => isWithin(based.element, each, this.parents))
      );
    };
    const current = this.currentOf(cell.content ?? []).map((each) =>
      each.key && this.based.has(each.key)
        ? { ...each, pending: { ...curPending, ...each.pending } }
        : each,
    );
    if (pushDown) {
      const hasUnwrappedRun = (p: XmlElement, wrapper: "w:del" | "w:ins"): boolean => {
        const visit = (el: XmlElement, wrapped: boolean): boolean => {
          const nowWrapped = wrapped || el.name === wrapper;
          if (el.name === "w:r") return !nowWrapped;
          for (const ch of elements(el)) {
            if (ch.name === "w:pPr") continue;
            if (visit(ch, nowWrapped)) return true;
          }
          return false;
        };
        return visit(p, false);
      };
      const markPushDown = (items: readonly Counterpart[], enclosingPending: Pendings): boolean => {
        let marked = false;
        for (const each of items) {
          const based = each.key ? this.based.get(each.key) : undefined;
          if (!based) continue;
          if (each.kind === "table") {
            let nested = false;
            for (const row of each.node.content ?? []) {
              const rowPending = { ...enclosingPending, ...nodePendings(row, this.input.reading) };
              for (const nestedCell of row.content ?? []) {
                const nestedPending = {
                  ...rowPending,
                  ...nodePendings(nestedCell, this.input.reading),
                };
                const inner = this.currentOf(nestedCell.content ?? []).map((item) =>
                  item.key && this.based.has(item.key)
                    ? { ...item, pending: { ...nestedPending, ...item.pending } }
                    : item,
                );
                if (markPushDown(inner, nestedPending)) nested = true;
              }
            }
            if (nested) {
              this.forced.add(based.element);
              marked = true;
            }
            continue;
          }
          const needDel = pushDown.del && hasUnwrappedRun(based.element, "w:del");
          const needIns = pushDown.ins && hasUnwrappedRun(based.element, "w:ins");
          if (!needDel && !needIns) continue;
          const prev = this.strippedMarks.get(based.element);
          const mergedMarks = {
            del: Boolean(prev?.del || needDel),
            ins: Boolean(prev?.ins || needIns),
          };
          this.forced.add(based.element);
          this.strippedMarks.set(based.element, mergedMarks);
          const cached = this.writtenTokens.get(each.node);
          if (cached)
            applyPushDownInPlace(
              cached,
              each.pending,
              mergedMarks,
              this.writtenTyped.get(each.node),
            );
          marked = true;
        }
        return marked;
      };
      markPushDown(current, curPending);
    }
    return this.container({
      element: tc,
      contentStart: tcPr ? endOf(tcPr) : (tc.openEnd ?? startOf(tc)),
      base: this.baseOf(baseCell.content ?? [])
        .filter(inCells)
        .map((each) => ({
          ...each,
          pending: { ...basePending, ...each.pending },
        })),
      current,
      extra,
    });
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

/** Shifts `w:ind/@w:left` by `delta` twips while preserving other attributes and paired tags. */
function shiftLeftIndent(properties: Properties, delta: number, defaultLeft = 0): void {
  const existing = properties.get("w:ind");
  const hasLeft = existing !== null && /\bw:left="-?\d+"/.test(existing);
  const current =
    hasLeft && existing !== null
      ? Number(/\bw:left="(-?\d+)"/.exec(existing)?.[1] ?? 0)
      : defaultLeft;
  const next = Math.max(0, current + delta);
  if (!existing) {
    if (next > 0) properties.set("w:ind", `<w:ind w:left="${next}"/>`);
    return;
  }
  const updated =
    next > 0
      ? hasLeft
        ? existing.replace(/\bw:left="-?\d+"/, `w:left="${next}"`)
        : existing.replace(/^<w:ind\b([^>]*?)(\/?>)/, `<w:ind$1 w:left="${next}"$2`)
      : existing.replace(/\s*\bw:left="-?\d+"/, "");
  if (/^<w:ind\s*(?:\/>|><\/w:ind>)$/.test(updated)) properties.remove("w:ind");
  else properties.set("w:ind", updated);
}
