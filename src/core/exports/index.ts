/**
 * Exporting a Mind to Markdown, .docx, PDF or HTML, or its cited pages to a source pack (see
 * `CoreApi.exportMind`). The core makes the file's bytes; the host decides where they go (the
 * desktop app asks with the system save dialog), so nothing here touches the file system. A PDF
 * is printed by the host's `Printer`, from the HTML made here; an HTML file is that same
 * HTML, whole.
 */
import * as Y from "yjs";
import { analysisTableNote, tableShownIn } from "../../shared/analysisTables";
import { layoutChart } from "../../shared/chartLayout";
import { chartSvg } from "../../shared/chartSvg";
import { seriesName } from "../../shared/charts";
import { INCARNAMIND, isEarlierCheckComment } from "../../shared/checkComments";
import type { ResolvedCitationStyle } from "../../shared/citationStyles";
import {
  citationState,
  citedAddress,
  citedLocation,
  citedName,
  liveDocumentOf,
  shownDocumentName,
} from "../../shared/citations";
import type { DrawnPage } from "../../shared/citedPage";
import { comparisonQuestionsOf } from "../../shared/comparisons";
import { formatDate } from "../../shared/dates";
import { titleWithoutSite } from "../../shared/documentNames";
import {
  type ExportMarks,
  type MarkedFormat,
  type PrintedMarks,
  printedMarks,
} from "../../shared/exportMarks";
import { propertyWords } from "../../shared/fileProperties";
import { translate } from "../../shared/i18n";
import { factWords, sourceWords, versionsWithLibrary } from "../../shared/libraryFacts";
import { citationLocation, type Translate } from "../../shared/locations";
import { lostMine, mindCommentsOf } from "../../shared/mindComments";
import { mindScopeOf } from "../../shared/mindScope";
import { missingNumberWords } from "../../shared/missingNumbers";
import { mindName } from "../../shared/naming";
import type { PrintPaper } from "../../shared/printDocument";
import { pendingProposals } from "../../shared/proposals";
import type { ScopeKind } from "../../shared/searchScope";
import { citationMarksNow, signOffsOf } from "../../shared/signOffs";
import { type SourceDocument, sourcesOf } from "../../shared/sources";
import type { UnitText } from "../../shared/units";
import { unreadInWord } from "../../shared/unreadWords";
import { verificationOf } from "../../shared/verification";
import { wordFileOf, wordImportProgressOf, wordOriginOf } from "../../shared/wordFiles";
import type { Logger, Pictures, Printer } from "../adapters";
import { nodeOf } from "../answers/blocks";
import { citationSentences } from "../answers/checks/sentences";
import { unreadOfChecked } from "../answers/checks/unreadPlaces";
import {
  CITATION_PLACES,
  type CitationAttributes,
  type CitationFormatRequest,
  type CitationPlace,
  type CitationToRecheck,
  COMPARISON_TABLE_NODE,
  type CommentMessage,
  type Document,
  EXPORT_FORMATS,
  type ExportFile,
  type ExportFormat,
  type FormattedCitations,
  type KeptCitationText,
  MIND_CONTENT_FIELD,
  type Mind,
  type MindComment,
  type MindExport,
  type MindExportPreview,
  type RecheckResult,
  type SharedDocument,
  type SharePagePreview,
  WORD_CHANGE_ID,
} from "../api";
import { checkedByLine } from "../checkRecord/labels";
import {
  canShowPassage,
  createWallGate,
  gateCitation,
  isWallBlocked,
  type WallGate,
  withheldDocumentLabel,
} from "../checkRecord/wallGate";
import { wallWording } from "../checkRecord/wallWording";
import { citedPageKey } from "../citedPages";
import { InvalidInputError, isRecord, TranslatableError } from "../errors";
import { safeFileName } from "../fileNames";
import type { Language } from "../language";
import {
  type Block,
  countQuestions,
  type FailedCheck,
  type FailedSentence,
  type Footnote,
  firstLineOf,
  footnotesIn,
  type ReadOptions,
  readBlocks,
  reviewReading,
  theirChangesReading,
} from "../mindText";
import { withTabSections } from "../noteTabs";
import { withTheirChangesAccepted } from "../shownChanges";
import { type CitationCard, citationCard } from "./citationCards";
import { addSources, listCitations, styleCitations, withFigureNotes } from "./citations";
import { gatedFigureText, withheldFootnoteText } from "./figures";
import { exportLabels } from "./labels";
import { picturesBeside } from "./markdown";
import { encodeMarkdownExport, resolvedCitedWork } from "./markdownFootnotes";
import { sentencesToComment } from "./pieces";
import { printedPdf } from "./printedPdf";
import { failedSentences, type ParsedExportOptions } from "./sentenceChecks";
import {
  drawPictures,
  type PictureDrawn,
  type PicturePlan,
  picturedKind,
  planPicture,
} from "./sharedPictures";
import type { SharePicture } from "./sharePage";
import { isUnverified, numberCitations, packPages, renderSourcePack } from "./sourcePack";
import { type ThinEntries, thinEntries } from "./thinEntries";
import type { WordCitationTracker } from "./wordCitationTracker";
import type { ReviewChoices } from "./wordReview";

/** What a footnote needs of a live Document: a web page's site, address and fetch dates. */
type LiveDocument = SourceDocument;

/** The files a rendered export would write differ from the list the User allowed (#2514). */
export class ExportChangedError extends Error {
  override name = "ExportChangedError";
}

export interface ExportsDependencies {
  /** The Mind; throws if it doesn't exist or was deleted. */
  mind(mindId: unknown): Mind;
  /** Reads the Mind's Blocks (see `MindContent.read`). */
  read<T>(mindId: string, look: (blocks: Y.XmlFragment) => T): T;
  /** The live Documents: a Citation whose Document was deleted can't be checked. */
  liveDocuments(): readonly (SourceDocument & Pick<Document, "reference">)[];
  /** The version of the Library's own lists on this Note's side of the Folder walls (#2525). */
  libraryVersion?(mindId: string): string;
  /** The text kept of Documents unlinked with their Linked folder: Citations quoting it still check. */
  keptCitationTexts(): KeptCitationText[];
  /** A Citation's quote as a person reads it: from its Document's text, else from the quote alone; null when it has none. */
  readableQuote(attributes: Partial<CitationAttributes>): string | null;
  /** The interface language, which the export's own words are in. */
  language(): Language;
  /** A Folder's, Tag's or Document's name; null for one that isn't there. */
  scopeItemName(kind: ScopeKind, id: string): string | null;
  /** The Mind's citation style (#289), and the language its text is in, which a style may take. */
  citationStyle(mindId: string): { style: ResolvedCitationStyle; textLanguage: Language };
  /** The family the Mind's font is written as in Word and HTML; null: the default. */
  font(mindId: string): string | null;
  /** The Mind's line spacing, a multiple of a single line; null: its text size's own. */
  lineSpacing(mindId: string): number | null;
  /** The page numbers and watermark the Mind's Word file or PDF carries (#1258). */
  exportMarks(mindId: string, format: MarkedFormat): ExportMarks;
  /** Whether the Mind shows its Bibliography without a citation style (#102). */
  bibliography(mindId: string): boolean;
  /** Formats Citations in a style, as the editor does (see `CoreApi.formatCitations`). */
  formatCitations(request: CitationFormatRequest): Promise<FormattedCitations>;
  /** A Citation's saved page (#133); null if none is saved. */
  citedPage(citation: Readonly<Record<string, unknown>>): Promise<DrawnPage | null>;
  /**
   * The stored text of the Units a Citation cites, of the version it quotes (`pageTexts` in
   * ../documents): what a web page to share's card shows a part of. Empty once it is gone.
   */
  citedUnits(citation: Partial<CitationAttributes>): UnitText[];
  /**
   * A Citation of the Note `mindId` checked again against its Document's current version, as the
   * Note's card is (`CoreApi.recheckCitation`); "failed" when it couldn't be.
   */
  recheckCitation(citation: CitationToRecheck, mindId: string): RecheckResult | "failed";
  sharePageTextOnly(mindId: string): string[];
  /** Prints a PDF; null where this copy can't. */
  printer: Printer | null;
  /** The paper a PDF is printed on, which goes by the computer's region (`paperFor`). */
  paper(): PrintPaper;
  /** Draws charts' pictures for Word; without it, a chart goes into Word as its table. */
  pictures?: Pictures;
  /** The package a Mind was imported from (#104); throws if it is gone. */
  wordPackage(mindId: string): Promise<Uint8Array>;
  /** The name the User's edits go under as tracked changes in a Word file (`Settings.author`). */
  author(): string;
  /** The walled Folder that keeps a Document inside it, seen from this Note; null when it may read it. */
  keptInside?(mindId: string, documentId: string): string | null;
  /** Whether any kept-inside Folder exists outside this Note (#4059). */
  hasWall?(mindId: string): boolean;
  /** Local bookmark tracker for Word Citation round-trip (#109). */
  wordCitationTracker?(mindId: string, reserved?: Iterable<string>): WordCitationTracker | null;
  log: Logger;
  now(): string;
}

/** The text's width on A4 and on Letter, in CSS pixels, so Word never scales the picture. */
const PICTURE_WIDTH = 600;
/** Sharp when printed or zoomed. */
const PICTURE_SCALE = 2;

const EXTENSIONS: Readonly<Record<ExportFormat, string>> = {
  markdown: "md",
  docx: "docx",
  pdf: "pdf",
  "source-pack": "pdf",
  html: "html",
  "share-page": "html",
};

/**
 * What the note's file is called: the Note's own name, as its tab and the Library show it — the
 * title the User gave it, else the first line it shows, cut as that name is (#2418). Never the
 * Question that made the line. Someone else's file goes back to its author under its own name
 * (#110). A typed title is cut only where a file name can't hold it (`safeFileName`); a name from
 * the first line is already cut as the Note shows it.
 */
function exportName(mind: Mind, blocks: Y.XmlFragment, gatedFirstLine: string | null): string {
  const verified = blocks.doc ? verificationOf(blocks.doc) : null;
  if (verified?.documentName) return verified.documentName;
  if (gatedFirstLine !== null) return gatedFirstLine;
  // A Mind edited before it kept its own name (`autoTitle`) is named by its first line here.
  return mindName(mind) || firstLineOf(blocks);
}

/** A new Mind's title line left empty says nothing in a file: no empty heading at its top. */
function withoutEmptyTitle(blocks: Block[]): Block[] {
  const [first] = blocks;
  const empty =
    first?.kind === "heading" &&
    first.content.every((inline) => inline.kind === "text" && inline.text.trim() === "");
  return empty ? blocks.slice(1) : blocks;
}

/** What an export holds, read once for both its preview and its file. */
interface Prepared {
  format: ExportFormat;
  options: ParsedExportOptions;
  mindId: string;
  title: string;
  readOptions: ReadOptions;
  /** For a Mind imported from a Word file: whether its import is still going. */
  word: { importing: boolean } | null;
  blocks: Block[];
  preview: MindExportPreview;
  failedSentences: FailedSentence[];
  /** What says something and no check reads (#4978, #4992). */
  unread: ReturnType<typeof unreadOfChecked>;
  trackedChanges: number;
  language: Language;
  style: ResolvedCitationStyle;
  textLanguage: Language;
  documents: readonly (SourceDocument & Pick<Document, "reference">)[];
  bibliography: boolean;
  listed: boolean;
  font: string | null;
  lineSpacing: number | null;
  /** What the Word file or PDF prints at its foot and across its pages; null for another format. */
  marks: PrintedMarks | null;
  /** Each Citation's footnote with the attributes it was made from, for the source pack. */
  attributesOf: ReadonlyMap<Footnote, Partial<CitationAttributes>>;
  /** The Mind's comments (#328), written as Word comments with their threads and resolved state. */
  comments: MindComment[];
  /** The Word file's comments from an earlier check, which no Word file keeps. */
  earlierCheckComments: MindComment[];
  gate: WallGate;
}

/** What a page printed by a format with no marks choice has: page numbers, as PDFs always have, and no watermark. */
const DEFAULT_PRINTED_MARKS: PrintedMarks = { pageNumbers: true, watermark: null };

export function createExports(deps: ExportsDependencies) {
  /**
   * `othersComments`: for someone else's file, the comment choice to write with instead of the
   * Note's. `named`: takes every Document the file names, as each source passes through its
   * footnote (a Citation's, an Analysis table's inputs', a figure's, and so the Bibliography's).
   */
  const prepare = (
    mindId: unknown,
    input: unknown,
    othersComments?: boolean,
    named?: Set<string>,
  ): Prepared => {
    const parsed = parseExportOptions(input);
    const { format, includeQuestions } = parsed;
    const mind = deps.mind(mindId);
    const language = deps.language();
    const { style, textLanguage } = deps.citationStyle(mind.id);
    const documents = deps.liveDocuments();
    const kept = deps.keptCitationTexts();
    const gate = createWallGate({
      documents,
      keptInside: deps.keptInside
        ? (documentId) => deps.keptInside?.(mind.id, documentId) ?? null
        : null,
      ...(deps.hasWall !== undefined && { hasWall: deps.hasWall(mind.id) }),
    });
    const attributesOf = new Map<Footnote, Partial<CitationAttributes>>();
    let checkedOf: (attributes: Partial<CitationAttributes>) => string[] = () => [];
    const footnote = (attributes: Record<string, unknown>): Footnote => {
      const cited = attributes as Partial<CitationAttributes>;
      if (typeof cited.documentId === "string" && cited.documentId !== "") {
        // The Document its note names: one with the same content added again once it was deleted.
        named?.add(liveDocumentOf(cited, documents)?.id ?? cited.documentId);
      }
      const found = footnoteOf(cited, documents, kept, language, deps, gate);
      const checked = checkedOf(cited);
      const note = checked.length > 0 ? { ...found, checked } : found;
      attributesOf.set(note, cited);
      return note;
    };
    const listed =
      (format === "docx" || format === "pdf") &&
      style.form === "numbered" &&
      parsed.citationPlace === "list";
    // Footnotes go right after the word, and so do Numbered's Citations and a shared page's
    // markers; a style decides for its own (./citations), and a list's `[1]` follows a space.
    const trimBeforeCitation =
      (style.form === "numbered" && !listed) || (format === "share-page" && parsed.citationCards);

    const t: Translate = (key, params) => translate(language, key, params);
    const wallFigureWriting = {
      gate,
      ...wallWording(t),
    };
    const live = new Set(documents.map((document) => document.id));
    let name = mindName(mind);
    let resolvedTitle = mindName(mind);
    let unread: Prepared["unread"] = { places: [], pictures: 0 };
    const readOptions: ReadOptions = {
      includeQuestions,
      footnote,
      citedWork: (attributes) => {
        const cited = attributes as Partial<CitationAttributes>;
        const gated = gateCitation(cited, gate);
        if (gated.ownBlocked) {
          return {
            documentId: null,
            documentName: withheldDocumentLabel(gated.own.walledFolder ?? "", t),
            location: null,
            contentHash: null,
          };
        }
        return resolvedCitedWork(attributes, documents);
      },
      ...(!gate.seesAllDocuments && {
        withheldFootnote: (element) => withheldFootnoteText(element, wallFigureWriting),
      }),
      trimBeforeCitation,
      trimBeforeFootnote: true,
      comparisonText: (key, params) => translate(language, key, params),
      comparisonRowName: (documentId) => {
        if (documentId === "") return undefined;
        const outcome = gate.checkId(documentId);
        return isWallBlocked(outcome)
          ? withheldDocumentLabel(outcome.walledFolder ?? "", t)
          : undefined;
      },
      // A table whose cells the User changed is no longer all the Analysis's: no note says it is.
      tableNote: (run, table) => {
        if (
          !gate.seesAllDocuments &&
          run.inputs.some((each) =>
            each.kind === "figure"
              ? !canShowPassage(each.input.citation, gate) ||
                (each.input.unitStatement !== null &&
                  !canShowPassage(each.input.unitStatement.citation, gate))
              : !canShowPassage(each.citation, gate),
          )
        ) {
          return null;
        }
        return table.doc &&
          tableShownIn(table.doc, nodeOf(table), language, null).state.kind === "differs"
          ? null
          : analysisTableNote(run, language);
      },
      documentRemoved: (documentId) => !live.has(documentId),
      // A file leaves a hidden column out; the app says how many, the file says nothing.
      leaveOutHiddenColumns: true,
      leavesApp: true,
      missingNumber: missingNumberWords(language),
    };
    const {
      read,
      questions,
      hiddenColumns,
      word,
      theirChanges,
      trackedChanges,
      othersComments: noteComments,
      comments,
      fromSomeoneElse,
    } = deps.read(mind.id, (fragment) => {
      const { doc } = fragment;
      const gatedFirstLine =
        !gate.seesAllDocuments && mind.title === ""
          ? firstLineOf(fragment, {
              figureText: (element) => gatedFigureText(element, wallFigureWriting),
            })
          : null;
      resolvedTitle =
        gatedFirstLine !== null ? (mind.autoTitle !== "" ? gatedFirstLine : "") : mindName(mind);
      name = exportName(mind, fragment, gatedFirstLine);
      const fromWord = doc !== null && wordFileOf(doc) !== null;
      // A Word file shows what is waiting as tracked changes, and can mark AI text (#107); the
      // others show someone's changes from the Word file as changes, or accepted (#734). A source
      // pack, a PDF and an HTML file are readings of the Note as the Note shows it, waiting changes
      // included; accepted applies someone else's only (#2292).
      if (format === "docx" || format === "source-pack" || format === "pdf" || format === "html")
        readOptions.review = reviewReading(fragment);
      else if (doc && fromWord) readOptions.review = theirChangesReading(doc);
      unread = unreadOfChecked(fragment);
      readOptions.sentenceChecks = failedSentences(fragment, {
        versions: versionsWithLibrary(documents, deps.libraryVersion?.(mind.id)),
        documents,
        gate,
        folderId: mind.folderId,
        scope: doc ? mindScopeOf(doc) : null,
        title: resolvedTitle,
        scopeItemName: deps.scopeItemName,
        withholdsNote: (element) => (readOptions.withheldFootnote?.(element) ?? null) !== null,
        sourceOf: (passage) => footnoteOf(passage, documents, kept, language, deps, gate).source,
        quoteOf: (passage) => {
          const location = citationLocation(passage);
          const t: Translate = (key, params) => translate(language, key, params);
          if (location?.kind === "properties") return propertyWords(location, t, language);
          if (location?.kind === "library") return factWords(location.fact, t, language);
          return passage.quote ?? "";
        },
      });
      checkedOf = checkedLines(fragment, documents, language);
      const { review } = readOptions;
      const waiting = pendingProposals(fragment);
      return {
        read: readBlocks(fragment, readOptions),
        questions: countQuestions(fragment),
        hiddenColumns: fragment.toArray().reduce((count, child) => {
          if (!(child instanceof Y.XmlElement) || child.nodeName !== COMPARISON_TABLE_NODE) {
            return count;
          }
          return (
            count +
            comparisonQuestionsOf(child.getAttributes()).filter(
              (question) => question.hidden === true,
            ).length
          );
        }, 0),
        word: doc && fromWord ? { importing: wordImportProgressOf(doc) !== null } : null,
        theirChanges: fromWord
          ? waiting.filter((each) => each.id.startsWith(WORD_CHANGE_ID)).length
          : 0,
        trackedChanges:
          format === "docx" && review ? waiting.filter((each) => !review.skips(each.id)).length : 0,
        othersComments: doc ? (verificationOf(doc)?.comments ?? null) : null,
        fromSomeoneElse: doc !== null && wordOriginOf(doc) === "someone-else",
        comments: doc ? mindCommentsOf(doc) : [],
      };
    });
    // Someone else's file goes back to them: comments that quote the User's Documents only when asked.
    const othersFile = noteComments !== null;
    const commentsNow = othersFile ? (othersComments ?? noteComments) : null;
    const someoneElses = othersFile || fromSomeoneElse;
    const options: ParsedExportOptions =
      commentsNow !== null ? { ...parsed, commentFailedChecks: commentsNow } : parsed;
    // The User's own comments and replies, and the assistant's replies written for them, which
    // someone else's file leaves out unless asked (#328).
    // Only messages made here: an imported message keeps the file's own place, author and date,
    // even when the file names no author, and is never the User's (#328).
    const userMessage = (message: CommentMessage) =>
      message.word === undefined && message.author === null;
    const fileMessage = (message: CommentMessage) => message.word !== undefined;
    const mine = (message: CommentMessage) =>
      message.word === undefined && (message.author === null || message.author === INCARNAMIND);
    const earlierCheckComments = comments.filter(isEarlierCheckComment);
    const keptComments = comments.filter((each) => !earlierCheckComments.includes(each));
    const messages = keptComments.flatMap((root) => [root, ...root.replies]);
    const myComments = messages.filter(userMessage).length;
    const fileComments = messages.filter(fileMessage).length;
    const myCommentsShown = format !== "docx" || (options.includeMyComments ?? !someoneElses);
    const writtenComments =
      format === "docx" && !myCommentsShown
        ? keptComments
            .filter((root) => !mine(root))
            .map((root) => ({ ...root, replies: root.replies.filter((reply) => !mine(reply)) }))
        : keptComments;
    const shown = withoutEmptyTitle(
      withTabSections(read, (n) => translate(language, "noteTabs.defaultTitle", { n })),
    );
    const blocks =
      format !== "docx" && options.theirChanges === "accepted"
        ? withTheirChangesAccepted(shown)
        : shown;
    // A source pack holds the Citations the Mind numbers; the others, every footnote.
    const footnotes =
      format === "source-pack"
        ? numberCitations(blocks, style.form, attributesOf).map((each) => each.footnote)
        : footnotesIn(blocks);
    const fileStem = safeFileName(name || translate(language, "mind.untitled"), "Note");
    const listedPlace: CitationPlace | null =
      (format === "docx" || format === "pdf") && style.form === "numbered" && footnotes.length > 0
        ? (options.citationPlace ?? "footnotes")
        : null;
    const preview: MindExportPreview = {
      fileName: `${format === "source-pack" ? translate(language, "export.pack.fileName", { name: fileStem }) : fileStem}.${EXTENSIONS[format]}`,
      pictures: format === "markdown" ? picturesBeside(blocks) : [],
      citations: footnotes.length,
      citedDocuments: sourcesOf(
        footnotes.map((each) => attributesOf.get(each) ?? {}),
        { language, documents },
      ).length,
      numbered: style.form === "numbered",
      unverifiedCitations: footnotes.filter((each) => each.unverified).length,
      questions,
      hiddenColumns,
      fromWord: word !== null,
      theirChanges,
      citationPlace: listedPlace,
      markAiText: format === "docx" ? options.markAiText === true : null,
      othersFile,
      othersComments: commentsNow === true,
      myComments,
      myCommentsShown,
      myCommentsOptional: someoneElses,
      fileComments,
    };
    return {
      format,
      options,
      mindId: mind.id,
      title: resolvedTitle,
      readOptions,
      word,
      blocks,
      preview,
      failedSentences: sentencesToComment(blocks),
      unread,
      trackedChanges,
      language,
      style,
      textLanguage,
      documents,
      bibliography: deps.bibliography(mind.id),
      listed,
      font: deps.font(mind.id),
      lineSpacing: deps.lineSpacing(mind.id),
      marks:
        format === "docx" || format === "pdf"
          ? printedMarks(deps.exportMarks(mind.id, format), language)
          : null,
      attributesOf,
      comments: writtenComments,
      earlierCheckComments,
      gate,
    };
  };

  /** The source pack's PDF: the Mind's cited pages, as saved, with their quotes marked. */
  const sourcePack = async (prepared: Prepared): Promise<MindExport> => {
    const { title, blocks, style, language, attributesOf, preview, gate } = prepared;
    const citations = numberCitations(blocks, style.form, attributesOf);
    if (citations.length === 0) throw new Error(translate(language, "export.pack.empty"));
    const ownBlocked = (attributes: Partial<CitationAttributes>) =>
      gateCitation(attributes, gate).ownBlocked;
    const pages = await packPages(
      citations,
      (attributes) => (ownBlocked(attributes) ? Promise.resolve(null) : deps.citedPage(attributes)),
      ownBlocked,
    );
    const data = await printedPdf(deps.printer as Printer, {
      language,
      paper: deps.paper(),
      title: preview.fileName.slice(0, -".pdf".length),
      body: renderSourcePack(title, pages, language, (attributes) =>
        ownBlocked(attributes) ? null : deps.readableQuote(attributes),
      ),
      notes: [],
    });
    return {
      ...preview,
      footnotes: 0,
      unverifiedCitations: pages.flatMap((page) => page.entries).filter(isUnverified).length,
      data,
      word: null,
      needsDetails: [],
      sentenceChecks: {
        contradicted: 0,
        notFound: 0,
        unsupported: 0,
        needsRecheck: 0,
        commented: false,
        comments: 0,
      },
      trackedChanges: 0,
    };
  };

  const figureWritingOf = ({ readOptions, language, gate }: Prepared) => {
    const t: Translate = (key, params) => translate(language, key, params);
    return {
      footnote: readOptions.footnote,
      labels: exportLabels(language),
      gate,
      ...wallWording(t),
    };
  };

  const shareBlocks = (prepared: Prepared) => {
    const { bibliography, blocks, language, documents } = prepared;
    return withFigureNotes(
      bibliography
        ? addSources(blocks, { language, documents }, translate(language, "bibliography.title"))
        : blocks,
      figureWritingOf(prepared),
    );
  };

  const unitsOf = (attributes: Partial<CitationAttributes>) =>
    deps.citedUnits({
      ...attributes,
      documentId:
        citationState(attributes, deps.liveDocuments()).documentId ?? attributes.documentId ?? null,
    });

  const shareCards = async (prepared: Prepared, blocks: readonly Block[]) => {
    const { language, documents, mindId } = prepared;
    const t: Translate = (key, params) => translate(language, key, params);
    const kept = deps.keptCitationTexts();
    const recheck = (attributes: Partial<CitationAttributes>, documentId: string) =>
      deps.recheckCitation(
        {
          documentId,
          quote: attributes.quote ?? "",
          pageFrom: attributes.pageFrom ?? null,
          pageTo: attributes.pageTo ?? attributes.pageFrom ?? null,
          contentHash: attributes.contentHash ?? null,
          location: attributes.location ?? null,
        },
        mindId,
      );
    const pages = new Map<string, DrawnPage | null>();
    const cards: {
      footnote: Footnote;
      documentId: string | null;
      card: CitationCard;
      plan: PicturePlan | null;
    }[] = [];
    for (const footnote of footnotesIn(blocks, { inFootnotes: false })) {
      const attributes = prepared.attributesOf.get(footnote) ?? {};
      const card = citationCard(attributes, {
        language,
        documents,
        kept,
        units: deps.citedUnits,
        recheck,
        t,
        gate: prepared.gate,
      });
      // A picture Document's page is the picture itself, not a page to draw.
      const pictured = !(card.content.kind === "quote" && card.content.from === "picture");
      const key =
        pictured && picturedKind(attributes) && card.content.kind !== "missing"
          ? citedPageKey(attributes)
          : null;
      let plan: PicturePlan | null = null;
      if (key) {
        if (!pages.has(key)) pages.set(key, await deps.citedPage(attributes));
        const page = pages.get(key);
        plan = page
          ? planPicture(
              page,
              attributes,
              card.check,
              page.text.length > 0 ? [] : unitsOf(attributes),
            )
          : null;
      }
      cards.push({ footnote, documentId: attributes.documentId ?? null, card, plan });
    }
    return cards;
  };

  const renderShare = async (
    prepared: Prepared,
    blocks: readonly Block[],
    cards: ReadonlyMap<Footnote, CitationCard>,
    pictures: readonly SharePicture[] = [],
  ) => {
    const { language, preview } = prepared;
    const { renderSharePage } = await import("./sharePage");
    return new TextEncoder().encode(
      renderSharePage({
        blocks: await withPictures(blocks, language, deps),
        labels: exportLabels(language),
        language,
        name: preview.fileName.slice(0, -".html".length),
        at: deps.now(),
        cards,
        pictures,
        checkedLine: prepared.options.checkedLine,
        font: prepared.font,
        lineSpacing: prepared.lineSpacing,
      }),
    );
  };

  /**
   * Draws each picture once, however many Citations show it. One that can't be drawn leaves its
   * Citations their text cards, and the rest of the page is made all the same.
   */
  const drawShared = async (plans: ReadonlyMap<string, PicturePlan & { documentId: string }>) => {
    let drawn: PictureDrawn[] = [];
    try {
      drawn = await drawPictures([...plans.values()]);
    } catch (error) {
      deps.log.error("export.sharePictures", {
        pictures: plans.size,
        message: error instanceof Error ? error.message : String(error),
      });
    }
    const pictures: SharePicture[] = [];
    const indexOf = new Map<string, number>();
    [...plans].forEach(([key, plan], at) => {
      const result = drawn[at];
      if (!result) return;
      if ("failed" in result) {
        deps.log.warn("export.sharePicture", {
          documentId: plan.documentId,
          message: result.failed,
        });
        return;
      }
      indexOf.set(key, pictures.length);
      pictures.push({ data: result.data, width: plan.width, height: plan.height });
    });
    return { pictures, indexOf };
  };

  /**
   * A web page to share: its Citations numbered as in Numbered whatever the Mind's style, since
   * its readers click a number for each, with the Bibliography only where a Numbered Mind shows
   * one. A Document the User keeps as text gives its Citations no pictures.
   */
  const sharePage = async (prepared: Prepared): Promise<Uint8Array> => {
    const blocks = shareBlocks(prepared);
    const textOnly = new Set(deps.sharePageTextOnly(prepared.mindId));
    const entries = await shareCards(prepared, blocks);
    const plans = new Map<string, PicturePlan & { documentId: string }>();
    for (const { documentId, plan } of entries) {
      if (plan && documentId !== null && !textOnly.has(documentId)) {
        plans.set(plan.key, { ...plan, documentId });
      }
    }
    const { pictures, indexOf } = await drawShared(plans);
    const cards = new Map<Footnote, CitationCard>();
    for (const { footnote, card, plan } of entries) {
      const picture = plan && plans.has(plan.key) ? indexOf.get(plan.key) : undefined;
      cards.set(
        footnote,
        plan && picture !== undefined
          ? {
              ...card,
              content: {
                kind: "picture",
                picture,
                width: plan.width,
                height: plan.height,
                slide: plan.slide,
                scan: card.content.kind === "quote" && card.content.from === "scan",
              },
            }
          : card,
      );
    }
    return renderShare(prepared, blocks, cards, pictures);
  };

  const previewSharePage = async (mindId: unknown, options: unknown): Promise<SharePagePreview> => {
    const prepared = prepare(mindId, {
      ...(isRecord(options) ? options : {}),
      format: "share-page",
    });
    const blocks = shareBlocks(prepared);
    const textOnly = new Set(deps.sharePageTextOnly(prepared.mindId));
    const unnamed = translate(prepared.language, "export.unnamedDocument");
    const entries = await shareCards(prepared, blocks);
    const documents = new Map<string, SharedDocument & { keys: Set<string> }>();
    for (const { footnote, documentId, plan } of entries) {
      if (!documentId) continue;
      let shared = documents.get(documentId);
      if (!shared) {
        const attributes = prepared.attributesOf.get(footnote) ?? {};
        const gated = gateCitation(attributes, prepared.gate);
        const t: Translate = (key, params) => translate(prepared.language, key, params);
        shared = {
          documentId,
          name: gated.ownBlocked
            ? withheldDocumentLabel(gated.own.walledFolder ?? "", t)
            : citedName(
                {
                  ...attributes,
                  documentName: shownDocumentName(attributes, prepared.documents) || unnamed,
                },
                t,
                prepared.language,
              ),
          quotes: 0,
          pictures: 0,
          pictureBytes: 0,
          textOnly: textOnly.has(documentId),
          keys: new Set(),
        };
        documents.set(documentId, shared);
      }
      shared.quotes++;
      if (plan && !shared.keys.has(plan.key)) {
        shared.keys.add(plan.key);
        shared.pictures++;
        shared.pictureBytes += plan.bytes;
      }
    }
    const text = await renderShare(
      prepared,
      blocks,
      new Map(entries.map(({ footnote, card }) => [footnote, card])),
    );
    return {
      documents: [...documents.values()].map(({ keys: _, ...shared }) => shared),
      textBytes: text.length,
    };
  };

  /** The Blocks a file or a printed page shows: a citation style's, with its Bibliography and notes. */
  const styledBlocks = async (prepared: Prepared, thin: ThinEntries) => {
    const { language, style, documents } = prepared;
    const figures = figureWritingOf(prepared);
    const { labels } = figures;
    const blocks =
      style.form !== "numbered"
        ? await styleCitations(prepared.blocks, style, thin.format, figures)
        : withFigureNotes(
            prepared.listed
              ? listCitations(
                  prepared.blocks,
                  { language, documents },
                  translate(language, "bibliography.title"),
                  labels.unverified,
                )
              : prepared.bibliography
                ? addSources(
                    prepared.blocks,
                    { language, documents },
                    translate(language, "bibliography.title"),
                  )
                : prepared.blocks,
            figures,
          );
    return { blocks, labels };
  };

  return {
    preview(mindId: unknown, options: unknown): MindExportPreview {
      return prepare(mindId, options).preview;
    },

    previewSharePage,

    /** Prints the Mind as its PDF export lays it out (#1935), on a printer the User chooses. */
    async print(mindId: unknown, options: unknown): Promise<void> {
      if (!deps.printer?.printToPrinter) {
        throw new TranslatableError({ key: "error.print.noPrinter" });
      }
      const prepared = prepare(mindId, {
        ...(isRecord(options) ? options : {}),
        format: "pdf",
      });
      const thin = thinEntries(
        (request) => deps.formatCitations({ ...request, language: prepared.textLanguage }),
        prepared.documents,
      );
      const { blocks, labels } = await styledBlocks(prepared, thin);
      const drawn = await withPictures(blocks, prepared.language, deps);
      const [{ renderPrintHtml }, { bodyFamily }] = await Promise.all([
        import("./printHtml"),
        import("./html"),
      ]);
      const { body, notes } = renderPrintHtml(drawn, labels);
      const marks = prepared.marks ?? DEFAULT_PRINTED_MARKS;
      try {
        await deps.printer.printToPrinter({
          language: prepared.language,
          paper: deps.paper(),
          title: prepared.preview.fileName.slice(0, -".pdf".length),
          ...(prepared.font !== null && { fontFamily: bodyFamily(prepared.font) }),
          body,
          notes,
          pageNumbers: marks.pageNumbers,
          ...(marks.watermark !== null && { watermark: marks.watermark }),
        });
      } catch (error) {
        deps.log.error("export.printOnPrinterFailed", {
          message: error instanceof Error ? error.message : String(error),
        });
        throw new TranslatableError({ key: "error.print.failed" }, { cause: error });
      }
    },

    /**
     * `othersComments`: for someone else's file, write with this comment choice, not the Note's
     * (#110). `named`: takes every Document the file names, for a file kept for an agent (#3751).
     */
    async export(
      mindId: unknown,
      options: unknown,
      othersComments?: boolean,
      named?: Set<string>,
    ): Promise<MindExport> {
      const prepared = prepare(mindId, options, othersComments, named);
      const { title, preview, language, format, documents } = prepared;
      if ((format === "pdf" || format === "source-pack") && !deps.printer) {
        throw new TranslatableError({ key: "error.checkRecord.noPdf" });
      }
      if (format === "source-pack") return sourcePack(prepared);
      const thin = thinEntries(
        (request) => deps.formatCitations({ ...request, language: prepared.textLanguage }),
        documents,
      );
      if (format === "docx" && prepared.word) {
        return exportIntoWord(prepared, prepared.word, thin, named !== undefined);
      }
      if (format === "share-page" && prepared.options.citationCards) {
        return {
          ...preview,
          footnotes: 0,
          data: await sharePage(prepared),
          word: null,
          needsDetails: [],
          ...reviewOf(prepared, [], 0),
        };
      }
      const { blocks, labels } = await styledBlocks(prepared, thin);
      let data: Uint8Array;
      let files: readonly ExportFile[] = [];
      let commented: readonly FailedSentence[] = [];
      let checkComments = 0;
      let footnotes = 0;
      let aiTextMarked = false;
      /** Comments a new .docx has no words for, told before saving like a Word file's losses (#328). */
      let lostComments: MindComment[] = [];
      if (format === "markdown") {
        ({ data, files, footnotes } = encodeMarkdownExport(blocks, labels));
      } else if (format === "docx") {
        const [{ renderDocx }, drawn] = await Promise.all([
          import("./docx"),
          withPictures(blocks, language, deps),
        ]);
        const citationMarks = deps.wordCitationTracker?.(prepared.mindId) ?? undefined;
        ({ data, commented, checkComments, footnotes, aiTextMarked, lostComments } = renderDocx(
          drawn,
          {
            title,
            labels,
            language: language === "zh-CN" ? "zh-CN" : "en-US",
            paper: deps.paper(),
            created: deps.now(),
            review: reviewChoices(prepared, false),
            comments: prepared.comments,
            font: prepared.font,
            lineSpacing: prepared.lineSpacing,
            marks: prepared.marks ?? DEFAULT_PRINTED_MARKS,
            citationMarks,
          },
        ));
        if (citationMarks) data = await citationMarks.readBack(data);
        citationMarks?.commit();
      } else if (format === "html" || format === "share-page") {
        const [{ renderHtml }, drawn] = await Promise.all([
          import("./html"),
          withPictures(blocks, language, deps),
        ]);
        data = new TextEncoder().encode(
          renderHtml(drawn, labels, {
            language,
            name: preview.fileName.slice(0, -".html".length),
            font: prepared.font,
            lineSpacing: prepared.lineSpacing,
          }),
        );
      } else {
        // Charts as Word has them: the picture, drawn at twice its size, else the table of values.
        const [{ renderPrintHtml }, { bodyFamily }, drawn] = await Promise.all([
          import("./printHtml"),
          import("./html"),
          withPictures(blocks, language, deps),
        ]);
        const { body, notes, footnotes: printedFootnotes } = renderPrintHtml(drawn, labels);
        const marks = prepared.marks ?? DEFAULT_PRINTED_MARKS;
        data = await printedPdf(deps.printer as Printer, {
          language,
          paper: deps.paper(),
          title: preview.fileName.slice(0, -".pdf".length),
          ...(prepared.font !== null && { fontFamily: bodyFamily(prepared.font) }),
          body,
          notes,
          pageNumbers: marks.pageNumbers,
          ...(marks.watermark !== null && { watermark: marks.watermark }),
        });
        footnotes = printedFootnotes;
      }
      const markAiText =
        format === "docx"
          ? prepared.options.markAiText
            ? aiTextMarked
              ? true
              : null
            : false
          : null;
      return {
        ...preview,
        markAiText,
        // A comment whose words the text lost isn't in the file, so the Saved line doesn't count it.
        myComments: preview.myCommentsShown
          ? preview.myComments - lostMine(lostComments)
          : preview.myComments,
        footnotes,
        data,
        // A new Word file says what it couldn't keep too, as an imported one does (#328).
        word:
          lostComments.length === 0
            ? null
            : {
                notKept: lostComments.map((comment) => ({
                  key: `comment:${comment.id}`,
                  kind: "comment" as const,
                  author: comment.author,
                  text: comment.text.slice(0, 120),
                })),
                unknownParts: [],
                keptFurniture: [],
                furnitureParts: [],
              },
        needsDetails: [...thin.documents],
        ...(files.length > 0 && { files }),
        ...reviewOf(prepared, commented, checkComments),
      };
    },
  };

  /** What a Word file says for review (#107): the User's edits are tracked only in a file of theirs. */
  function reviewChoices(prepared: Prepared, imported: boolean): ReviewChoices {
    const { options } = prepared;
    return {
      trackAs: imported && options.trackChanges ? deps.author() : null,
      markAiText: options.markAiText,
      commentFailedChecks: options.commentFailedChecks,
      unread: options.commentFailedChecks
        ? unreadInWord(
            prepared.unread,
            (key, params) => translate(prepared.language, key, params),
            prepared.language,
          )
        : null,
      now: deps.now(),
      intoWordFile: imported,
      authorName: deps.author(),
    };
  }

  /** A Mind imported from a Word file, written back into that file (#105). */
  async function exportIntoWord(
    prepared: Prepared,
    word: NonNullable<Prepared["word"]>,
    thin: ThinEntries,
    /** An agent was given the Note's words, and nothing the User took out of it. */
    forAgent: boolean,
  ): Promise<MindExport> {
    if (word.importing) throw new TranslatableError({ key: "error.export.wordImporting" });
    const { language, style, documents } = prepared;
    // A copy of the Mind as it is now: typing while the file is written doesn't change it.
    const state = deps.read(prepared.mindId, (blocks) =>
      blocks.doc ? Y.encodeStateAsUpdate(blocks.doc) : null,
    );
    const doc = new Y.Doc();
    try {
      if (state) Y.applyUpdate(doc, state);
      const { exportWordPatch } = await import("./wordPatch");
      const { data, report, commented, checkComments, footnotes, aiTextMarked, takenOut } =
        await exportWordPatch({
          bytes: await deps.wordPackage(prepared.mindId),
          blocks: doc.getXmlFragment(MIND_CONTENT_FIELD),
          readOptions: prepared.readOptions,
          labels: exportLabels(language),
          style,
          bibliography: prepared.bibliography,
          listed: prepared.listed,
          bibliographyHeading: translate(language, "bibliography.title"),
          sources: { language, documents },
          formatCitations: thin.format,
          figures: figureWritingOf(prepared),
          withPictures: (blocks) => withPictures(blocks, language, deps),
          review: reviewChoices(prepared, true),
          comments: prepared.comments,
          earlierCheckComments: prepared.earlierCheckComments,
          marks: prepared.marks ?? DEFAULT_PRINTED_MARKS,
          bodiesOpen: !prepared.gate.hidesUnknownReads && !forAgent,
          citationMarks: (reserved) =>
            deps.wordCitationTracker?.(prepared.mindId, reserved) ?? null,
        });
      deps.log.info("export.word", {
        notKept: report.notKept.length,
        unknownParts: report.unknownParts.length,
      });
      const lost = prepared.comments.filter((root) =>
        report.notKept.some((loss) => loss.key === `comment:${root.id}`),
      );
      return {
        ...prepared.preview,
        markAiText: prepared.options.markAiText ? (aiTextMarked ? true : null) : false,
        myComments: prepared.preview.myCommentsShown
          ? prepared.preview.myComments - lostMine(lost)
          : prepared.preview.myComments,
        footnotes,
        data,
        word: report,
        needsDetails: [...thin.documents],
        ...reviewOf(prepared, commented, checkComments, takenOut),
      };
    } finally {
      doc.destroy();
    }
  }
}

function reviewOf(
  prepared: Prepared,
  commented: readonly FailedSentence[],
  comments: number,
  takenOut = prepared.earlierCheckComments.length,
): Pick<MindExport, "sentenceChecks" | "trackedChanges" | "earlierCheckComments"> {
  const asComments = prepared.format === "docx" && prepared.options.commentFailedChecks;
  const counted = asComments ? commented : prepared.failedSentences;
  const count = (check: FailedSentence["check"]) =>
    counted.filter((each) => each.check === check).length;
  const notFound = counted.filter((each) => each.check === "unsupported" && each.notFound).length;
  return {
    sentenceChecks: {
      contradicted: count("contradicted"),
      notFound,
      // An Unsupported sentence's comment may name its own workings or a court decision instead.
      unsupported:
        count("unsupported") -
        notFound +
        count("own-workings") +
        counted.filter((each) => each.check === "cited-case-unchecked" && each.unsupported).length,
      needsRecheck: count("needs-recheck"),
      commented: asComments,
      comments: asComments ? comments : 0,
    },
    trackedChanges: prepared.trackedChanges,
    ...(prepared.format === "docx" && takenOut > 0 && { earlierCheckComments: takenOut }),
  };
}

/** A picture that can't be drawn leaves the chart's table, and the log says why. */
async function withPictures(
  blocks: readonly Block[],
  language: Language,
  deps: Pick<ExportsDependencies, "pictures" | "log">,
): Promise<Block[]> {
  const { pictures } = deps;
  if (!pictures) return [...blocks];
  const draw = async (block: Extract<Block, { kind: "chart" }>): Promise<Block> => {
    const { chart } = block;
    const layout = layoutChart(chart, {
      width: PICTURE_WIDTH,
      language,
      legendInside: true,
      seriesName: (index) =>
        seriesName(chart, index, (key, params) => translate(language, key, params)),
    });
    if (layout.points.length === 0) return block;
    try {
      const png = await pictures.png(chartSvg(layout, PICTURE_SCALE));
      const kind = translate(language, `chart.kindName.${chart.kind}`);
      return {
        ...block,
        picture: {
          src: `data:image/png;base64,${Buffer.from(png).toString("base64")}`,
          alt: chart.title
            ? translate(language, "export.chart.picture", { kind, title: chart.title })
            : kind,
        },
      };
    } catch (error) {
      deps.log.warn("export.chartPicture", {
        kind: chart.kind,
        points: layout.points.length,
        message: error instanceof Error ? error.message : String(error),
      });
      return block;
    }
  };
  // One at a time: each picture opens a window of its own.
  const inOrder = async <T, U>(items: readonly T[], each: (item: T) => Promise<U>) => {
    const done: U[] = [];
    for (const item of items) done.push(await each(item));
    return done;
  };
  const visit = async (block: Block): Promise<Block> => {
    switch (block.kind) {
      case "chart":
        return draw(block);
      case "list":
        return { ...block, items: await inOrder(block.items, (item) => inOrder(item, visit)) };
      case "quote":
        return { ...block, content: await inOrder(block.content, visit) };
      default:
        return block;
    }
  };
  return inOrder(blocks, visit);
}

function parseExportOptions(input: unknown): ParsedExportOptions {
  if (!isRecord(input)) throw new InvalidInputError("Export options must be an object.");
  const { format, includeQuestions, theirChanges, citationPlace } = input;
  const choice = (
    name: "trackChanges" | "markAiText" | "commentFailedChecks" | "citationCards" | "checkedLine",
    absent = false,
  ) => {
    const value = input[name];
    if (value !== undefined && typeof value !== "boolean") {
      throw new InvalidInputError({ key: "error.export.choice", values: { name } });
    }
    return value ?? absent;
  };
  if (!EXPORT_FORMATS.some((each) => each === format)) {
    throw new InvalidInputError(
      'The export format must be "markdown", "docx", "pdf", "source-pack", "html" or "share-page".',
    );
  }
  if (includeQuestions !== undefined && typeof includeQuestions !== "boolean") {
    throw new InvalidInputError("includeQuestions must be true or false.");
  }
  if (input.includeMyComments !== undefined && typeof input.includeMyComments !== "boolean") {
    throw new InvalidInputError({
      key: "error.export.choice",
      values: { name: "includeMyComments" },
    });
  }
  if (theirChanges !== undefined && theirChanges !== "shown" && theirChanges !== "accepted") {
    throw new InvalidInputError({ key: "error.export.theirChanges" });
  }
  const place = CITATION_PLACES.find((each) => each === citationPlace);
  if (citationPlace !== undefined && place === undefined) {
    throw new InvalidInputError({ key: "error.export.citationPlace" });
  }
  // Markdown is an archive, so it keeps Questions; the others are deliverables, so they don't.
  return {
    format: format as ExportFormat,
    includeQuestions: includeQuestions ?? format === "markdown",
    trackChanges: choice("trackChanges"),
    markAiText: choice("markAiText"),
    commentFailedChecks: choice("commentFailedChecks"),
    citationCards: choice("citationCards", true),
    checkedLine: choice("checkedLine"),
    theirChanges: theirChanges ?? "shown",
    citationPlace: place ?? "footnotes",
    ...(typeof input.includeMyComments === "boolean" && {
      includeMyComments: input.includeMyComments,
    }),
  };
}

/**
 * People's own checks of each Citation, as its source says them (#1933): "Checked by Ada · 28 Oct
 * 2026", and for a mark made before its text, quote or version changed, "Checked by Ada
 * before it changed · …", never as checked. There is no line for the whole document.
 */
function checkedLines(
  fragment: Y.XmlFragment,
  documents: readonly LiveDocument[],
  language: Language,
): (attributes: Partial<CitationAttributes>) => string[] {
  const marks = fragment.doc ? signOffsOf(fragment.doc) : [];
  if (!marks.some(({ target }) => target.kind === "citation")) return () => [];
  const sentences = citationSentences(fragment);
  const versions = new Map(documents.map((document) => [document.id, document.contentHash]));
  const t: Translate = (key, params) => translate(language, key, params);
  return (attributes) => {
    const sentence =
      typeof attributes.id === "string" ? sentences.get(attributes.id)?.sentence : undefined;
    if (typeof attributes.id !== "string" || sentence === undefined) return [];
    const cited = {
      documentId: attributes.documentId ?? null,
      contentHash: attributes.contentHash ?? null,
      quote: attributes.quote ?? null,
    };
    return citationMarksNow(marks, attributes.id, sentence, cited, versions, null).map((now) =>
      checkedByLine(now, (at) => formatDate(at, language), t),
    );
  };
}

/** The day a web page's version was fetched, as the interface language writes a date. */
function dayOf(at: string, language: Language): string {
  return new Intl.DateTimeFormat(language === "zh-CN" ? "zh-CN" : "en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(new Date(at));
}

/**
 * A Citation's footnote: its Document's name and its Location's short label,
 * e.g. "Tides, p. 12–13", "Deck, slide 4" or "Model, Revenue, rows 12–14",
 * unverified unless its badge says "Quote found". A live web page's also names
 * its site, its address and the day the quoted version was fetched, as the
 * "accessed" date citation styles read: "Tides, Tide Wiki, § History, ¶ 3,
 * https://tides.example/history, accessed 3 October 2026".
 */
export function footnoteOf(
  attributes: Partial<CitationAttributes>,
  documents: readonly LiveDocument[],
  kept: readonly KeptCitationText[],
  language: Language,
  { readableQuote }: Pick<ExportsDependencies, "readableQuote">,
  gate?: WallGate,
): Footnote {
  const t: Translate = (key, params) => translate(language, key, params);
  const ofLibrary = citationLocation(attributes);
  // The Library's facts are no Document's: the note names where they came from (#2525).
  if (ofLibrary?.kind === "library") {
    return { source: sourceWords(ofLibrary.source, t, language), unverified: false };
  }
  const state = citationState(attributes, documents, kept);
  const unverified = state.check !== "found";
  const gated = gate ? gateCitation(attributes, gate) : null;
  const failed: FailedCheck | null =
    state.check === "not-found" || state.check === "unsupported" || state.check === "contradicted"
      ? {
          check: state.check,
          quote: gated?.ownBlocked ? null : readableQuote(attributes),
          verdict: gated ? gated.verdict : (attributes.verdict ?? null),
        }
      : null;
  if (gated?.ownBlocked) {
    return {
      source: withheldDocumentLabel(gated.own.walledFolder ?? "", t),
      unverified,
      ...(failed && { failed }),
    };
  }
  const document =
    citedName(
      { ...attributes, documentName: shownDocumentName(attributes, documents) },
      t,
      language,
    ) || t("export.unnamedDocument");
  const location = citedLocation(attributes, t, documents, true);
  const web = documents.find((each) => each.id === state.documentId)?.web;
  if (!web) {
    return {
      // A file's properties are no place in its text: a plain note says what was read (#2458).
      source:
        citationLocation(attributes)?.kind === "properties"
          ? t("export.citation.properties", { document })
          : location
            ? t("export.citation.location", { document, location })
            : t("export.citation.document", { document }),
      unverified,
      ...(failed && { failed }),
    };
  }
  const version = web.versions.find((each) => each.contentHash === attributes.contentHash);
  // The site is named after the title, so a title that ends with it leaves it off.
  const parts = [titleWithoutSite(document, web.siteName)];
  if (web.siteName && web.siteName !== document) parts.push(web.siteName);
  if (location) parts.push(location);
  parts.push(web.address);
  if (version)
    parts.push(t("export.citation.accessed", { date: dayOf(version.fetchedAt, language) }));
  const address = citedAddress(state.documentId, documents);
  return {
    source: parts.join(t("export.citation.separator")),
    unverified,
    ...(address !== null && { link: address }),
    ...(failed && { failed }),
  };
}
