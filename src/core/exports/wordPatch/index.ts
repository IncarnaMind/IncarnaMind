/**
 * Exporting a Mind imported from a Word file back into that file (#105): a
 * new .docx made from the original package kept at import, with every entry
 * the Mind didn't change copied as it is, compressed bytes and all, and only
 * the parts it changed written again, each spliced into its own text
 * (./document, ./paragraph). New Citations become footnotes, and new Blocks
 * are written by the native writer (../docx) into the document's own styles,
 * lists and footnotes (./parts). Every part written is parsed again with
 * xmldom before anything is saved: a part that isn't well-formed XML with
 * every prefix bound stops the export, naming the part (PackagePartError).
 * What can't be kept is reported (`WordExportReport`), never dropped silently.
 * Changes still waiting, the User's edits and IncarnaMind's comments go in
 * for review as the export was asked (../wordReview, #107).
 */
import { deflateRawSync } from "node:zlib";
import * as Y from "yjs";
import type { NodeJSON } from "../../../shared/blockJson";
import { isWorkbookTextFigure } from "../../../shared/calculatedFigures";
import type { ResolvedCitationStyle } from "../../../shared/citationStyles";
import type { PrintedMarks } from "../../../shared/exportMarks";
import { proposalRequestOf } from "../../../shared/proposals";
import type { SourceContext } from "../../../shared/sources";
import { wordFileOf, wordFingerprint, wordSourceOf } from "../../../shared/wordFiles";
import { wordLookOf } from "../../../shared/wordLook";
import {
  CALCULATED_FIGURE_NODE,
  CITATION_NODE,
  type CitationFormatRequest,
  FOOTNOTE_NODE,
  type FormattedCitations,
  IMAGE_NODE,
  type MindComment,
  PAGE_BREAK_NODE,
  WORD_ATOM_NODE,
  type WordExportLoss,
  type WordExportReport,
} from "../../api";
import { nodesByPlace, noteXmlIn, readWordDocument } from "../../documents/formats/docxImport";
import { WORD_LOOK_VERSION } from "../../documents/formats/docxLook";
import { openWordPackage, reviewOf } from "../../documents/formats/docxPackage";
import { relationshipsOf } from "../../documents/formats/officePackage";
import { keptWholeIn } from "../../documents/formats/wordControls";
import { listOfParagraph, readWordNumbering } from "../../documents/formats/wordNumbering";
import { readStyleTable } from "../../documents/formats/wordStyleTable";
import {
  child,
  descendants,
  elements,
  local,
  parseXml,
  type XmlElement,
} from "../../documents/formats/xml";
import {
  type Block,
  type FailedSentence,
  firstNumberOf,
  plainText,
  type ReadOptions,
  readBlock,
  readBlocks,
  readInlineNodes,
} from "../../mindText";
import { replaceWalledChartsFor } from "../chartWall";
import { withholdWalledTextFigures } from "../citations";
import { DocxWriter } from "../docx";
import { figureWithheldText } from "../figures";
import type { ExportLabels } from "../labels";
import { noteChecks } from "../noteChecks";
import { checkWellFormed, PackagePartError, PackageWriter } from "../packagePatch/package";
import { updateProperties } from "../packagePatch/properties";
import {
  appendInside,
  applySplices,
  closeTag,
  endOf,
  openTag,
  selfClosing,
  startOf,
} from "../packagePatch/text";
import type { WordCitationTracker } from "../wordCitationTracker";
import {
  FOOTER_CONTENT_TYPE,
  FOOTER_RELATIONSHIP,
  HEADER_CONTENT_TYPE,
  HEADER_RELATIONSHIP,
  pageMarksReferences,
  pageNumberFooter,
  watermarkHeader,
} from "../wordFurniture";
import { Review, type ReviewChoices, trackInline } from "../wordReview";
import { AtomPlan, copiedText } from "./atoms";
import { annotateKeptCitations, recordKeptCitationBookmarks } from "./citationRoundTrip";
import { styleWritten, type Written } from "./citations";
import { mendPairs, unmarkedComments } from "./cutPairs";
import { DocumentPatch } from "./document";
import { refreshFields } from "./fields";
import { leftFiguresOf, withTotals } from "./leftFigures";
import {
  type Counterpart,
  changesWithin,
  counterpartsOf,
  importedChangesWithin,
  mindJson,
} from "./mind";
import { countsFootnotesPlainly, repairOrphanedNoteRefs } from "./noteRefs";
import { notesSplices } from "./notes";
import { currentTokens, sourceOf as keptSourceOf, type Token } from "./paragraph";
import {
  DocumentComments,
  DocumentCommentsExtended,
  DocumentFootnotes,
  DocumentNumbering,
  DocumentStyles,
  PatchTarget,
  RELATIONSHIP_TYPES,
  reserveIds,
} from "./parts";
import { rewordedParagraphs, rewordRepeatedTitles } from "./repeatedTitles";
import {
  commentLosses,
  furnitureParts,
  holdsUserEdits,
  keptFurniture,
  unknownParts,
} from "./report";
import { refreshTotals } from "./tableTotals";
import { takeOutComments } from "./takeOutComments";
import { prepareWordToc } from "./toc";

export interface WordPatchInput {
  /** The package kept when the Mind was imported. */
  bytes: Uint8Array;
  /** The Mind's Blocks, in its Yjs document. */
  blocks: Y.XmlFragment;
  /** How the Mind's Blocks are read, as the native export reads them. */
  readOptions: ReadOptions;
  labels: ExportLabels;
  style: ResolvedCitationStyle;
  /** Whether a Numbered Mind shows its Bibliography. */
  bibliography: boolean;
  /** Citations as `[1]` and a list at the end, instead of footnotes (#1600). */
  listed: boolean;
  bibliographyHeading: string;
  sources: SourceContext;
  formatCitations(request: CitationFormatRequest): Promise<FormattedCitations>;
  figures?: import("../figures").FigureWriting;
  /** Blocks with their charts' pictures drawn, as the native export draws them. */
  withPictures(blocks: Block[]): Promise<Block[]>;
  /** What the file says for review (#107). */
  review: ReviewChoices;
  /** The Mind's comments (#328), written back into the file with their threads and resolved state. */
  comments?: readonly MindComment[];
  /** The file's comments to take out of it, by `w:id`. */
  takeOut?: ReadonlySet<string> | "all";
  /** The page numbers and watermark the file carries (#1258). */
  marks?: PrintedMarks;
  /** Whether a note of the file whose own mark is gone may keep its text (./noteRefs). */
  bodiesOpen: boolean;
  /** Local bookmark tracker for Word Citation round-trip (#109). */
  citationMarks?: (reserved: Iterable<string>) => WordCitationTracker | null;
}

export interface WordPatchResult {
  data: Uint8Array;
  report: WordExportReport;
  commented: FailedSentence[];
  /** The comments on what needs a look the file holds (`Review.checkComments`). */
  checkComments: number;
  /** The footnotes the finished document refers to, the ones the file already had included (#2193). */
  footnotes: number;
  aiTextMarked: boolean;
  /** How many of `takeOut` were taken out. */
  takenOut: number;
}

/** The text width a section leaves, in twips, for new tables and pictures: US Letter's with 1 inch margins if it doesn't say. */
const DEFAULT_WIDTH = 9360;

export async function exportWordPatch(input: WordPatchInput): Promise<WordPatchResult> {
  const pkg = await openWordPackage(input.bytes);
  const base = await readWordDocument(pkg, await reviewOf(pkg), keptWholeIn(input.blocks));
  const writer = new PackageWriter(pkg.zip);
  // Checks the part can be spliced: it encodes back to the same bytes.
  await writer.text(pkg.part);

  const doc = input.blocks.doc;
  if (!doc || !wordFileOf(doc)) throw new Error("This Note wasn't imported from a Word file.");
  const reading = input.readOptions.review;
  const yOf = new Map<NodeJSON, Y.XmlElement>();
  const current = input.blocks
    .toArray()
    .flatMap((each) => (each instanceof Y.XmlElement ? [mindJson(each, yOf, reading)] : []))
    .filter((each): each is NodeJSON => each !== null);

  const sourceOf = (node: NodeJSON) => {
    const id = node.attrs?.id;
    return typeof id === "string" ? wordSourceOf(doc, id) : null;
  };
  const currentKey = (node: NodeJSON): string | null => {
    const source = sourceOf(node);
    const element = source ? base.places.get(source.n) : undefined;
    if (!source || !element) return null;
    const fits =
      (node.type === "table" && element.name === "w:tbl") ||
      (element.name === "w:p" && ["paragraph", "heading", "blockMath"].includes(node.type));
    return fits ? source.n : null;
  };
  const importedByPlace = nodesByPlace(base.structure);
  /**
   * Resolving a change on a node within a Block, such as a line break someone removed, leaves
   * the Block's fingerprint as it was (#858). An import from before changes were read made
   * none of the file's, so only those it recorded count.
   */
  const changesResolvedOrMade = (element: Y.XmlElement, place: string): boolean => {
    const imported = importedByPlace.get(place);
    if (!imported) return false;
    const now = changesWithin(element);
    const before = [...importedChangesWithin(imported)].filter(
      ([, request]) => proposalRequestOf(doc, request) !== null,
    );
    return before.length !== now.size || before.some(([key]) => !now.has(key));
  };
  const { kept: keptCitations, forceRewrite } = annotateKeptCitations(
    doc,
    base,
    current,
    yOf,
    input.listed,
  );
  const editedNodes = new Map<NodeJSON, boolean>();
  const edited = (node: NodeJSON) => {
    const known = editedNodes.get(node);
    if (known !== undefined) return known;
    const source = sourceOf(node);
    const element = yOf.get(node);
    const result =
      forceRewrite.has(node) ||
      !source ||
      !element ||
      wordFingerprint(element) !== source.f ||
      changesResolvedOrMade(element, source.n);
    editedNodes.set(node, result);
    return result;
  };

  const baseIds = new Map([...base.structure.sources].map(([id, source]) => [id, source.n]));
  const baseKey = (node: NodeJSON) => {
    const id = node.attrs?.id;
    return typeof id === "string" ? (baseIds.get(id) ?? null) : null;
  };
  const plan = new AtomPlan(
    base.structure.blocks,
    current,
    baseKey,
    currentKey,
    {
      text: base.text,
      places: base.places,
      noteXml: (kind, id) => {
        const part = base.notes[kind];
        return part ? noteXmlIn(part, kind, id) : undefined;
      },
    },
    input.review.trackAs !== null,
    (node) => {
      const kept = keptSourceOf(node);
      return kept !== null && sourceOf(node)?.n === kept;
    },
  );

  // The parts new content goes into.
  const documentRelationships = await writer.relationshipsOf(pkg.part);
  const styles = await DocumentStyles.read(writer, pkg.part, documentRelationships);
  const numbering = await DocumentNumbering.read(writer, pkg.part, documentRelationships);
  const fileNumbering = readWordNumbering(numbering.fileRoot, styles.table);
  const footnotes = await DocumentFootnotes.read(writer, pkg.part, documentRelationships);
  const comments = await DocumentComments.read(writer, pkg.part, documentRelationships);
  const commentsExtended = await DocumentCommentsExtended.read(
    writer,
    pkg.part,
    documentRelationships,
  );
  const target = new PatchTarget(
    writer,
    pkg.part,
    documentRelationships,
    await writer.relationshipsOf(footnotes.name),
    styles,
    numbering,
  );
  footnotes.reserveIds(target.ids);
  const bookmarks = new Set<string>();
  await reserveIds(writer, target.ids, bookmarks);
  target.reserveBookmarks(bookmarks);
  const citationTracker = input.citationMarks?.(bookmarks) ?? null;
  if (citationTracker) recordKeptCitationBookmarks(base, keptCitations, plan, citationTracker);
  const review = new Review(
    input.review,
    target.ids,
    input.labels,
    () => target.styles.comment,
    input.comments ?? [],
  );
  const { contents, bookmarkOf, registerHeadings } = prepareWordToc(current, bookmarks, target.ids);
  const docxWriter = new DocxWriter(
    input.labels,
    textWidthOf(base.root),
    target,
    review,
    [],
    contents,
    noteChecks(readBlocks(input.blocks, input.readOptions)),
    citationTracker ?? undefined,
  );

  // What is written new, read as the native export reads it, then its Citations styled together.
  const options = input.readOptions;
  const specialOf = (node: NodeJSON) => {
    const element = yOf.get(node);
    const kind = node.type === WORD_ATOM_NODE ? node.attrs?.kind : null;
    const special =
      node.type === CITATION_NODE ||
      node.type === FOOTNOTE_NODE ||
      node.type === PAGE_BREAK_NODE ||
      node.type === "inlineMath" ||
      node.type === IMAGE_NODE ||
      kind === "footnote" ||
      kind === "endnote";
    if (!element || !special) return [];
    const read = readInlineNodes([element], options);
    // A note kept as is with no text the Note knows is still a note: its mark is never left out.
    return read.length > 0 || node.type !== WORD_ATOM_NODE
      ? read
      : [{ kind: "footnote" as const, content: [] }];
  };
  const figureWriting = input.figures ?? { footnote: options.footnote, labels: input.labels };
  const textOf = (node: NodeJSON) => {
    const element = yOf.get(node);
    if (!element) return "";
    if (
      node.type === CALCULATED_FIGURE_NODE &&
      figureWriting.gate &&
      !figureWriting.gate.seesAllDocuments
    ) {
      const read = readInlineNodes([element], options)[0];
      if (read?.kind === "figure" && isWorkbookTextFigure(read.figure)) {
        const withheld = figureWithheldText(read, figureWriting);
        if (withheld !== null) return withheld;
      }
    }
    return plainText(element, false, { withheldDocumentChip: options.withheldDocumentChip });
  };
  const written = new Map<NodeJSON, Written>();
  /** Every paragraph's text now, read once, so what reads it twice sees the same tokens. */
  const tokens = new Map<NodeJSON, Token[]>();
  const order: Written[] = [];
  const readPatchBlock = (element: Y.XmlElement | undefined): Block[] =>
    element
      ? replaceWalledChartsFor(
          readBlock(element, options),
          figureWriting,
          element.doc,
          input.blocks,
        )
      : [];
  const visit = (counterparts: readonly Counterpart[]) => {
    for (const counterpart of counterparts) {
      if (counterpart.kind === "paragraph") {
        const each: Written = {
          tokens: currentTokens(
            counterpart.node.content ?? [],
            specialOf,
            textOf,
            reading,
            counterpart.wholeAi,
            options.sentenceChecks,
          ),
        };
        tokens.set(counterpart.node, each.tokens ?? []);
        if (counterpart.key !== null && !edited(counterpart.node)) continue;
        written.set(counterpart.node, each);
        order.push(each);
      } else if (counterpart.kind === "table" && counterpart.key !== null) {
        for (const row of counterpart.node.content ?? []) {
          const cells = (row.content ?? []).flatMap((cell) =>
            counterpartsOf(cell.content ?? [], currentKey, reading),
          );
          visit(cells);
          spreadRowSentence(cells.flatMap((each) => tokens.get(each.node) ?? []));
        }
      } else if (counterpart.kind === "other" || counterpart.kind === "table") {
        const element = yOf.get(counterpart.node);
        const blocks = readPatchBlock(element);
        registerHeadings(counterpart.node, blocks, docxWriter);
        const each: Written = { blocks };
        written.set(counterpart.node, each);
        order.push(each);
      }
    }
  };
  visit(counterpartsOf(current, currentKey, reading));
  const bibliography = await styleWritten(order, {
    style: input.style,
    bibliography: input.bibliography,
    listed: input.listed,
    heading: input.bibliographyHeading,
    sources: input.sources,
    format: input.formatCitations,
    unverified: input.labels.unverified,
    figures: figureWriting,
  });
  for (const each of order) {
    if (each.blocks) {
      each.blocks = await input.withPictures(withholdWalledTextFigures(each.blocks, figureWriting));
    }
  }

  const patch = new DocumentPatch({
    base,
    current,
    currentKey,
    edited,
    tokensOf: (node): Token[] => {
      const known = written.get(node)?.tokens ?? tokens.get(node);
      if (known) return known;
      const read = currentTokens(
        node.content ?? [],
        specialOf,
        textOf,
        reading,
        false,
        options.sentenceChecks,
      );
      tokens.set(node, read);
      return read;
    },
    blocksOf: (node) => {
      const known = written.get(node)?.blocks;
      if (known) return known;
      const element = yOf.get(node);
      const blocks = readPatchBlock(element);
      registerHeadings(node, blocks, docxWriter);
      return blocks;
    },
    firstNumberOf: (list, nested) => {
      const element = yOf.get(list);
      if (!element) throw new Error("A list being written isn't one of the Note's.");
      return firstNumberOf(element, nested);
    },
    listOf: (paragraph) => listOfParagraph(fileNumbering, styles.table, paragraph),
    writer: docxWriter,
    bookmarkOf,
    target,
    styles,
    relationships: await relationshipsOf(pkg.zip, pkg.part),
    plan,
    bibliography: await input.withPictures(bibliography),
    reading,
    review,
    ids: target.ids,
    lookCurrent: (wordLookOf(doc)?.version ?? 0) >= WORD_LOOK_VERSION,
  });
  let text: string;
  let placedWatermark = false;
  let keptFootnotes = new Set<string>();
  let addedFootnotes = 0;
  try {
    const trackedIds = input.review.trackAs === null ? null : () => target.ids.take("annotation");
    text = mendPairs(base, docxWriter.finish(patch.write()), trackedIds);
    text = comments.placeReplies(text, input.comments ?? [], review);
    ({ text, keptFootnotes, addedFootnotes } = repairOrphanedNoteRefs(
      base,
      text,
      () => target.ids.take("annotation"),
      {
        bodiesOpen: input.bodiesOpen,
        renumbers:
          text.includes("NOTEREF") && (await countsFootnotesPlainly(pkg.zip, pkg.part, base.root)),
      },
    ));
    if (input.marks) {
      const marked = await writePageMarks(writer, pkg.part, text, input.marks);
      text = marked.text;
      placedWatermark = marked.watermark;
    }
  } catch (error) {
    throw new PackagePartError(
      pkg.part,
      `couldn't be written: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (text !== base.text) writer.set(pkg.part, text);

  const endnotes = base.notes.endnote;
  const endnoteLinks = endnotes ? await writer.relationshipsOf(endnotes.name) : null;
  const notes = notesSplices({
    base,
    current,
    plan,
    edited: (footnote) => {
      const id = footnote.attrs?.id;
      const source = typeof id === "string" ? wordSourceOf(doc, id) : null;
      const element = yOf.get(footnote);
      return !source || !element || wordFingerprint(element) !== source.f;
    },
    withheld: (footnote) => {
      const element = yOf.get(footnote);
      return element ? (options.withheldFootnote?.(element) ?? null) : null;
    },
    // A note kept as is can't be a note inside a note: its text goes in.
    tokensOf: (content) =>
      currentTokens(
        content,
        (node) => (node.type === WORD_ATOM_NODE ? [] : specialOf(node)),
        (node) => (node.type === WORD_ATOM_NODE ? copiedText(node) : textOf(node)),
        reading,
      ),
    special: (inline, around) => docxWriter.inlineXml([inline], { note: true, around }),
    link: (kind, href) =>
      kind === "footnote" || !endnoteLinks
        ? target.link(href, true)
        : endnoteLinks.add(RELATIONSHIP_TYPES.hyperlink, href, true),
    linkStyle: styles.find("character", "Hyperlink"),
    addLinkStyle: () => styles.id("hyperlink"),
    ids: target.ids,
    review,
    reading,
    keptFootnotes,
  });
  if (base.notes.footnote) footnotes.edit(base.notes.footnote.text, notes.footnote);
  if (endnotes && notes.endnote.length > 0) {
    writer.set(endnotes.name, applySplices(endnotes.text, notes.endnote));
  }
  footnotes.add(docxWriter.footnotes);
  await footnotes.flush();
  await comments.flush(review.comments);
  await commentsExtended.flush(review.extended);
  await target.flush();
  let leftTotals: string[] = [];
  if (text !== base.text) {
    const track =
      input.review.trackAs === null
        ? undefined
        : (xml: string, kind: "insert" | "delete") => {
            const tracking = review.user(kind);
            return tracking ? trackInline(xml, tracking, target.ids) : xml;
          };
    // Read after the lists and styles new Blocks needed are written: the numbers are the file's now.
    const writtenStyles = readStyleTable((await writer.part(styles.name))?.root);
    const refreshed = refreshFields(
      { text: base.text, root: base.root, numbering: fileNumbering, styles: styles.table },
      {
        text,
        numbering: readWordNumbering((await writer.part(numbering.name))?.root, writtenStyles),
        styles: writtenStyles,
      },
      track,
    );
    const totals = refreshTotals(base.root, refreshed, track, review.isUsers);
    if (totals.text !== text) writer.set(pkg.part, totals.text);
    text = totals.text;
    leftTotals = totals.left;
  }
  const unmarked = unmarkedComments(base.root, text);
  const takenOut = await takeOutComments(
    writer,
    pkg.part,
    documentRelationships,
    input.takeOut ?? new Set(),
    unmarked,
  );
  if (placedWatermark) await enableDisplayBackgroundShape(writer, pkg.part);
  // With the User's edits tracked, the file still reads the old words until they are accepted.
  const reworded =
    text === base.text || input.review.trackAs !== null
      ? null
      : rewordedParagraphs(importedByPlace, current, (node) => sourceOf(node)?.n ?? null);
  if (reworded) await rewordRepeatedTitles(writer, pkg.part, documentRelationships, reworded);
  await updateProperties(writer, reworded);
  // Tracked or not: accepting the changes leaves a header as it is.
  const leftFigures = withTotals(
    text !== base.text &&
      (await leftFiguresOf(
        writer,
        pkg.part,
        documentRelationships,
        importedByPlace,
        current,
        (node) => sourceOf(node)?.n ?? null,
      )),
    leftTotals,
  );

  const report: WordExportReport = {
    notKept: [
      ...plan.losses,
      ...patch.losses,
      ...commentLosses(
        current,
        input.comments ?? [],
        input.review.trackAs !== null,
        unmarked,
        review.lostComments,
      ),
    ],
    unknownParts: await unknownParts(writer),
    keptFurniture: keptFurniture(base.structure.blocks, current),
    furnitureParts: furnitureParts(base.structure.blocks, current),
    ...(holdsUserEdits(review, text, [...notes.footnote, ...notes.endnote]) && {
      editsTracked: true as const,
    }),
    ...(leftFigures && { leftFigures }),
  };
  const patched = await writer.write(deflateRawSync, checkWellFormed);
  const data = (await citationTracker?.readBack(patched)) ?? patched;
  citationTracker?.commit();
  if (
    (writer.changedParts().length > 0 || data !== patched) &&
    pkg.zip.names().some((name) => name.startsWith("_xmlsignatures/"))
  ) {
    report.notKept.push(signatureLoss);
  }
  return {
    data,
    report,
    commented: review.commentedSentences(),
    checkComments: review.checkComments(),
    footnotes: docxWriter.footnoteCount + addedFootnotes,
    aiTextMarked: review.hasAiTextMarks(),
    takenOut,
  };
}

/** A row checked as one claim: every token of its cells carries its check, so its comment covers the row. */
function spreadRowSentence(row: Token[]): void {
  const sentence = row.find((each) => each.sentence?.row)?.sentence;
  if (!sentence) return;
  for (const each of row) each.sentence ??= sentence;
}

const XML_DECLARATION = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const WORD_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

/**
 * The page numbers and watermark of an imported file that has none of its own (#1258): a footer
 * and a header part, which every section refers to. A file whose sections already name a header
 * or a footer keeps it, so the file's own furniture is never replaced.
 */
async function writePageMarks(
  writer: PackageWriter,
  mainPart: string,
  text: string,
  marks: PrintedMarks,
): Promise<{ text: string; watermark: boolean }> {
  if (!marks.pageNumbers && marks.watermark === null) return { text, watermark: false };
  const root = parseXml(text);
  const sections = descendants(root, "w:sectPr");
  if (sections.length === 0) return { text, watermark: false };
  const has = (kind: "header" | "footer") =>
    sections.some((sectPr) =>
      elements(sectPr).some((each) => local(each.name) === `${kind}Reference`),
    );
  const relationships = await writer.relationshipsOf(mainPart);
  const add = async (
    kind: "header" | "footer",
    xml: string,
    contentType: string,
  ): Promise<string> => {
    const name = writer.freeName(`word/${kind}`, "xml");
    writer.add(name, xml);
    await writer.addContentType(name, contentType);
    return relationships.add(
      kind === "header" ? HEADER_RELATIONSHIP : FOOTER_RELATIONSHIP,
      name.slice(name.lastIndexOf("/") + 1),
    );
  };
  const headerId =
    marks.watermark !== null && !has("header")
      ? await add("header", watermarkHeader(marks.watermark), HEADER_CONTENT_TYPE)
      : undefined;
  const footerId =
    marks.pageNumbers && !has("footer")
      ? await add("footer", pageNumberFooter(), FOOTER_CONTENT_TYPE)
      : undefined;
  if (headerId === undefined && footerId === undefined) return { text, watermark: false };
  const references = pageMarksReferences({
    ...(headerId !== undefined && { headerId }),
    ...(footerId !== undefined && { footerId }),
  });
  return {
    text: applySplices(
      text,
      sections.map((sectPr) =>
        selfClosing(sectPr)
          ? {
              from: startOf(sectPr),
              to: endOf(sectPr),
              text: `${openTag(text, sectPr)}${references}${closeTag(sectPr)}`,
            }
          : {
              from: sectPr.openEnd ?? startOf(sectPr),
              to: sectPr.openEnd ?? startOf(sectPr),
              text: references,
            },
      ),
    ),
    watermark: headerId !== undefined,
  };
}

/** The settings before `w:displayBackgroundShape` in WordprocessingML's order (CT_Settings). */
const SETTINGS_BEFORE_BACKGROUND = new Set([
  "writeProtection",
  "view",
  "zoom",
  "removePersonalInformation",
  "removeDateAndTime",
  "doNotDisplayPageBoundaries",
]);

/** Shows the header's watermark, as Word's own Watermark command does. */
async function enableDisplayBackgroundShape(
  writer: PackageWriter,
  mainPart: string,
): Promise<void> {
  const part = await writer.part("word/settings.xml");
  if (!part) {
    writer.add(
      "word/settings.xml",
      `${XML_DECLARATION}<w:settings xmlns:w="${WORD_NS}"><w:displayBackgroundShape/></w:settings>`,
    );
    const relationships = await writer.relationshipsOf(mainPart);
    relationships.add(`${REL_NS}/settings`, "settings.xml");
    relationships.flush();
    await writer.addContentType(
      "word/settings.xml",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml",
    );
    return;
  }
  if (/<w:displayBackgroundShape\b/.test(part.text)) return;
  const root = child(part.root, "w:settings") ?? part.root;
  const first = elements(root).find((each) => !SETTINGS_BEFORE_BACKGROUND.has(local(each.name)));
  const splice = first
    ? { from: startOf(first), to: startOf(first), text: "<w:displayBackgroundShape/>" }
    : appendInside(part.text, root, "<w:displayBackgroundShape/>");
  writer.set("word/settings.xml", applySplices(part.text, [splice]));
}

const signatureLoss: WordExportLoss = {
  key: "signature",
  kind: "signature",
  author: null,
  text: "",
};

/** The width of the document's text, from its last section's page size and margins. */
function textWidthOf(root: XmlElement): number {
  const body = child(root, "w:body");
  const sectPr =
    body &&
    elements(body)
      .filter((each) => each.name === "w:sectPr")
      .at(-1);
  const size = sectPr && child(sectPr, "w:pgSz");
  const margins = sectPr && child(sectPr, "w:pgMar");
  const width = Number(size?.attrs["w:w"]);
  const left = Number(margins?.attrs["w:left"]) || 0;
  const right = Number(margins?.attrs["w:right"]) || 0;
  return width > left + right ? width - left - right : DEFAULT_WIDTH;
}
