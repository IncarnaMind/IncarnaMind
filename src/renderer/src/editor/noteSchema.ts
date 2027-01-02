import { Extension, type Extensions, type NodeViewRenderer } from "@tiptap/core";
import Code from "@tiptap/extension-code";
import Highlight from "@tiptap/extension-highlight";
import { TaskList } from "@tiptap/extension-list";
import UniqueID from "@tiptap/extension-unique-id";
import StarterKit from "@tiptap/starter-kit";
import {
  ANALYSIS_TABLE_NODE,
  ANSWER_BLOCK,
  BLOCK_ID_ATTRIBUTE,
  CALCULATED_FIGURE_NODE,
  COMMENT_MARK,
  COMPARISON_TABLE_NODE,
  FOOTNOTE_NODE,
  GENERATED_MARK,
  KEPT_USER_MARK,
  NOTE_BLOCK_TYPES,
  NOTE_TAB_NODE,
  QUESTION_BLOCK,
  SUBSCRIPT_MARK,
  SUPERSCRIPT_MARK,
  TEXT_COLOR_MARK,
  TEXT_FONT_MARK,
  TEXT_SIZE_MARK,
  WORD_RUN_MARK,
  WORD_TAB_MARK,
} from "../../../core/api";
import { INLINE_CODE_MARK } from "../../../shared/aiText";
import { translate } from "../../../shared/i18n";
import { Generated, KeptUser } from "./aiText";
import { AnalysisTableGuard } from "./analysisTableCommands";
import { AnalysisTableBinding, AnalysisTableMarker } from "./analysisTableSchema";
import { CalculatedFigure, FigureTableRoles } from "./calculatedFigureSchema";
import { Chart } from "./chartSchema";
import { checklistItem } from "./checklistItem";
import { Citation } from "./citationSchema";
import { ClaimCheck } from "./claimChecks";
import { Comment } from "./commentSchema";
import { ComparisonCell, ComparisonRow, ComparisonTable } from "./comparisonSchema";
import { CopiedBlocks } from "./copiedBlocks";
import { DocumentChip } from "./documentChipSchema";
import { Footnote } from "./footnoteSchema";
import {
  ParagraphFormatAttribute,
  Subscript,
  Superscript,
  TextColor,
  TextFont,
  TextSize,
} from "./formatSchema";
import { LazyCodeBlock } from "./lazyCodeBlock";
import { LosslessJoin } from "./losslessJoin";
import { MacShiftDelete } from "./macShiftDelete";
import { MailQuoteAttribute } from "./mailQuoteSchema";
import { BlockMath, InlineMath } from "./mathNodes";
import { MissingNumber } from "./missingNumberSchema";
import { NoteClipboard } from "./noteClipboard";
import { NoteTab } from "./noteTabSchema";
import { Numbering } from "./numbering";
import { PageBreak } from "./pageBreakSchema";
import { Picture } from "./pictureSchema";
import { withProposalPairedUniqueId } from "./proposalPairedIds";
import { ProposalAttributes, ProposalDelete, ProposalInsert } from "./proposalSchema";
import { Answer, MindDocument, Question, QuestionContextFlag } from "./questionSchema";
import { SafeBrowserDelete } from "./safeBrowserDelete";
import { SelectContentBlock } from "./selectContentBlock";
import { TableOfContents } from "./tableOfContents";
import {
  ResizableTable,
  ResizableTableCell,
  ResizableTableHeader,
  ResizableTableRow,
  ResizableTableView,
} from "./tableView";
import { InlineImage, WordAtom, WordBlock, WordLookAttribute, WordRun } from "./wordSchema";
import { WordTab } from "./wordTabs";

/** The attribute each Block keeps its UUID in. It is stored in the Mind's Yjs document. */
export { BLOCK_ID_ATTRIBUTE };

/**
 * The node types a top-level Block can be: a Note's, a Question or an Answer.
 * UniqueID gives every node of these types a UUID as it is created, and keeps
 * it when the Block is edited, turned into another type or dragged. It can't
 * tell top-level nodes from nested ones, so paragraphs inside lists, quotes
 * and Answers get an ID too; only top-level IDs name Blocks. Footnotes and
 * calculated figures get one too, across edits and sync; a pasted copy gets a new one.
 */
const BLOCK_TYPES: readonly string[] = [
  ...NOTE_BLOCK_TYPES,
  QUESTION_BLOCK,
  ANSWER_BLOCK,
  COMPARISON_TABLE_NODE,
  NOTE_TAB_NODE,
];

/**
 * Markdown-style paste rules on marks (`_..._`, `*...*`, `~~...~~`, `` `...` ``, `==...==`) scan
 * the whole diff range of a paste — including untouched surrounding text in a split paragraph —
 * and corrupt plain text or HTML that holds literal underscores or asterisks. Real Markdown
 * pasted as plain text is handled by `MarkdownPaste` instead.
 */
const NO_MARK_PASTE_RULES = new Set(["bold", "italic", "strike"]);

const isProposalDom = (element: HTMLElement): boolean =>
  element.classList.contains("proposal-insert") ||
  element.classList.contains("proposal-delete") ||
  element.classList.contains("proposal-node--insert") ||
  element.classList.contains("proposal-node--delete");

const NoteStarterKit = StarterKit.extend({
  addExtensions() {
    return (this.parent?.() ?? []).map((extension) => {
      if (extension.name === "strike") {
        return extension.extend({
          addPasteRules: () => [],
          parseHTML() {
            return [
              { tag: "s" },
              {
                tag: "del",
                getAttrs: (element: HTMLElement | string) =>
                  typeof element !== "string" && isProposalDom(element) ? false : null,
              },
              { tag: "strike" },
              {
                style: "text-decoration",
                consuming: false,
                getAttrs: (style: string) => (style.includes("line-through") ? {} : false),
              },
            ];
          },
        });
      }
      if (NO_MARK_PASTE_RULES.has(extension.name)) {
        return extension.extend({ addPasteRules: () => [] });
      }
      return extension;
    });
  },
});

const InlineHighlight = Highlight.extend({ addPasteRules: () => [] });

/**
 * Inline code takes no other look or comment, as before, but does take AI text (`GENERATED_MARK`,
 * #3839), a Proposal's marks (#2362) and a sentence's check (`CLAIM_CHECK_MARK`, #3961), which say
 * whose words they are, what a change does to them, and what a check found.
 */
const InlineCode = Code.extend({
  addPasteRules: () => [],
  excludes: [
    INLINE_CODE_MARK,
    COMMENT_MARK,
    "link",
    "bold",
    "italic",
    "strike",
    "underline",
    "highlight",
    WORD_RUN_MARK,
    WORD_TAB_MARK,
    TEXT_COLOR_MARK,
    TEXT_FONT_MARK,
    TEXT_SIZE_MARK,
    SUPERSCRIPT_MARK,
    SUBSCRIPT_MARK,
  ].join(" "),
});

/** The node types that hold a formula, written in LaTeX. */
export const MATH_TYPES: readonly string[] = ["blockMath", "inlineMath"];

const ReadOnlyTable = ResizableTable.extend({
  addProseMirrorPlugins: () => [],
});

export interface NoteSchemaOptions {
  checklistLabel?: (text: string) => string;
  /** Called with a formula's position when it is clicked, to edit it. */
  onEditMath?: (pos: number) => void;
  /** Draws code blocks, e.g. with a language picker. */
  codeBlockView?: NodeViewRenderer;
  /** Draws Questions, e.g. with a model picker. */
  questionView?: NodeViewRenderer;
  /** Draws Answers, e.g. with their status and a stop button. */
  answerView?: NodeViewRenderer;
  /** Draws Citations, e.g. as badges that open the cited page. */
  citationView?: NodeViewRenderer;
  /** Whether a kept-inside wall is active outside this Note, so pasted Citations always get fresh ids (#4059, R3). */
  underWall?: () => boolean;
  /** Draws calculated figures and their numbered markers. */
  calculatedFigureView?: NodeViewRenderer;
  /** Draws the mark where a figure couldn't be calculated, with its tip (#2577). */
  missingNumberView?: NodeViewRenderer;
  /** That mark's words in the interface language, as it is copied. */
  missingNumberWords?: () => string;
  /** Draws the marker on an Analysis table's caption line, which opens the table's card (#2378). */
  analysisTableView?: NodeViewRenderer;
  /** Draws the markers of the User's footnotes, e.g. as numbers that open their text. */
  footnoteView?: NodeViewRenderer;
  /** Draws Document chips, e.g. as names that open the Document. */
  documentChipView?: NodeViewRenderer;
  /** Draws charts, with their menus and their points' cards. */
  chartView?: NodeViewRenderer;
  /** Draw comparison tables (#98): the table with its heading row, each row's Document, each cell's state. */
  comparisonViews?: {
    table: NodeViewRenderer;
    row: NodeViewRenderer;
    cell: NodeViewRenderer;
  };
  /** Draws what a Word import kept as it is (#104): in the text, and as Blocks. */
  wordAtomView?: NodeViewRenderer;
  wordBlockView?: NodeViewRenderer;
  /** Draws page breaks as a line across the text (#746). */
  pageBreakView?: NodeViewRenderer;
  /** Draws a table of contents (#1935). */
  tableOfContentsView?: NodeViewRenderer;
  /** Draws a picture pasted into the Note, with the alt text the User writes (#1937). */
  pictureView?: NodeViewRenderer;
  /** Draws an inline picture imported from Word, with corner resize handles when selected. */
  inlineImageView?: NodeViewRenderer;
  /** Assign random UUIDs on every transaction; set false for read-only renderers such as Reply. */
  uniqueIds?: boolean;
}

/**
 * What a Mind can hold, and how it is stored. Notes: headings, bold, italic,
 * underline, links, strikethrough, highlight, lists, code blocks highlighted
 * by lowlight, inline and block math rendered by KaTeX, and tables, each with
 * an "include in Question context" flag. Questions and Answers, top-level
 * only. Document chips the User writes with "@". Citations, inline in Answers and in whatever they are copied into,
 * table cells included. Calculated figures, inline, each keeping its inputs and result, and the
 * mark where one couldn't be calculated.
 * Footnotes the User writes, inline, each holding its
 * text. Charts, drawn from a table or from cited figures, each value with its
 * Citation (#436). Pictures the User pasted or dropped, as Blocks of their own, with their alt
 * text (#1937). Comparison tables, top-level only (#98). Where each tab of the Note starts, with
 * its title (#3414). What a Word
 * import kept as it is, and its inline pictures (#104), and the file's look
 * (see `wordSchema`). Page breaks (#746). Paragraph formatting, and text colour, font, size and raise (see
 * `formatSchema`).
 * Proposals the AI made, waiting for the User (see `proposalSchema`).
 * AI text, the words the AI wrote that the User hasn't made their own (see `aiText`).
 * The checks of the User's own sentences, on their text (see `claimChecks`).
 * Every Block, footnote and calculated figure has a UUID. The editor adds its interface on
 * top (collaboration, menus, the drag handle, smart typography); tests use
 * this alone.
 */
export function noteExtensions({
  checklistLabel = (text) => text.trim() || translate("en", "editor.checklist.empty"),
  onEditMath,
  codeBlockView,
  questionView,
  answerView,
  citationView,
  underWall,
  calculatedFigureView,
  missingNumberView,
  missingNumberWords = () => translate("en", "missingNumber.words"),
  analysisTableView,
  footnoteView,
  documentChipView,
  chartView,
  comparisonViews,
  wordAtomView,
  wordBlockView,
  pageBreakView,
  tableOfContentsView,
  pictureView,
  inlineImageView,
  uniqueIds = true,
}: NoteSchemaOptions = {}): Extensions {
  const onClick = onEditMath && ((_node: unknown, pos: number) => onEditMath(pos));
  const CodeBlock = LazyCodeBlock.extend({
    // No formatting in code, but code the AI wrote is AI text all the same.
    marks: `${GENERATED_MARK} ${KEPT_USER_MARK}`,
    ...(codeBlockView && { addNodeView: () => codeBlockView }),
  });

  return [
    NoteStarterKit.configure({
      // MindDocument takes Questions and Answers as well as Notes.
      document: false,
      code: false,
      codeBlock: false,
      // Collaboration brings its own undo, which only undoes this client's changes.
      undoRedo: false,
      // It would add a paragraph to Minds that end in another Block just by opening them.
      trailingNode: false,
      // A click puts the cursor in a link and shows its address with Open, Edit and Remove (LinkBubble).
      link: { openOnClick: false },
      // Shows where a dragged Block will land.
      dropcursor: { color: "var(--color-accent)", width: 2 },
    }),
    InlineCode,
    MindDocument,
    Numbering,
    // One colour: a `highlight` mark with no attributes. Mod-Shift-H, or `==text==` typed.
    InlineHighlight,
    CodeBlock,
    BlockMath.configure({ katexOptions: { displayMode: true, throwOnError: false }, onClick }),
    InlineMath.configure({ katexOptions: { throwOnError: false }, onClick }),
    // Columns size to their text: dragging their edges would need a way by keyboard too.
    // Tab and Shift-Tab move between cells; Tab in the last cell adds a row.
    // A checklist: its items hold a box and Blocks, as list items do.
    TaskList,
    checklistItem(checklistLabel),
    (uniqueIds ? ResizableTable : ReadOnlyTable).configure({
      resizable: false,
      View: ResizableTableView,
    }),
    ResizableTableRow,
    ResizableTableHeader,
    ResizableTableCell,
    Question.configure({ view: questionView ?? null }),
    Answer.configure({ view: answerView ?? null }),
    Citation.configure({ view: citationView ?? null, ...(underWall && { underWall }) }),
    CalculatedFigure.configure({ view: calculatedFigureView ?? null }),
    MissingNumber.configure({ view: missingNumberView ?? null, words: missingNumberWords }),
    FigureTableRoles,
    AnalysisTableBinding,
    AnalysisTableMarker.configure({ view: analysisTableView ?? null }),
    AnalysisTableGuard,
    SelectContentBlock,
    LosslessJoin,
    MacShiftDelete,
    SafeBrowserDelete,
    Footnote.configure({ view: footnoteView ?? null }),
    DocumentChip.configure({ view: documentChipView ?? null }),
    Chart.configure({ view: chartView ?? null }),
    TableOfContents.configure({ view: tableOfContentsView ?? null }),
    NoteTab,
    Picture.configure({ view: pictureView ?? null }),
    ComparisonTable.configure({ view: comparisonViews?.table ?? null }),
    ComparisonRow.configure({ view: comparisonViews?.row ?? null }),
    ComparisonCell.configure({ view: comparisonViews?.cell ?? null }),
    WordAtom.configure({ view: wordAtomView ?? null }),
    WordBlock.configure({ view: wordBlockView ?? null }),
    InlineImage.configure({ view: inlineImageView ?? null }),
    PageBreak.configure({ view: pageBreakView ?? null }),
    WordLookAttribute,
    MailQuoteAttribute,
    WordRun,
    WordTab,
    ParagraphFormatAttribute,
    TextColor,
    TextFont,
    TextSize,
    Superscript,
    Subscript,
    QuestionContextFlag,
    // Proposals waiting for the User: words struck and added, and whole Blocks (#93).
    ProposalInsert,
    ProposalDelete,
    ProposalAttributes,
    Generated,
    KeptUser,
    ClaimCheck,
    // The anchor of a comment on the text (#328), stored only in the Mind.
    Comment,
    uniqueIds
      ? withProposalPairedUniqueId(
          UniqueID.configure({
            attributeName: BLOCK_ID_ATTRIBUTE,
            types: [...BLOCK_TYPES, FOOTNOTE_NODE, CALCULATED_FIGURE_NODE, ANALYSIS_TABLE_NODE],
          }),
          [...BLOCK_TYPES, FOOTNOTE_NODE, CALCULATED_FIGURE_NODE, ANALYSIS_TABLE_NODE],
          BLOCK_ID_ATTRIBUTE,
        )
      : Extension.create({
          name: "readOnlyBlockId",
          addGlobalAttributes: () => [
            {
              types: [...BLOCK_TYPES, FOOTNOTE_NODE, CALCULATED_FIGURE_NODE, ANALYSIS_TABLE_NODE],
              attributes: {
                [BLOCK_ID_ATTRIBUTE]: { default: null },
              },
            },
          ],
        }),
    CopiedBlocks.configure({ types: BLOCK_TYPES }),
    NoteClipboard,
  ];
}
