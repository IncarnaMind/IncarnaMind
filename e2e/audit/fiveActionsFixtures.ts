import { randomUUID } from "node:crypto";
import type { Locator, Page } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import * as Y from "yjs";
import {
  BLOCK_ID_ATTRIBUTE,
  CALCULATED_FIGURE_NODE,
  CHART_NODE,
  CITATION_NODE,
  CLAIM_CHECK_MARK,
  COMMENT_MARK,
  type CoreBridge,
  DOCUMENT_CHIP_NODE,
  FOOTNOTE_NODE,
  GENERATED_MARK,
  MIND_COMMENTS_FIELD,
  MIND_CONTENT_FIELD,
  MIND_PROPOSAL_REQUESTS_FIELD,
  PICTURE_NODE,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  WORD_BLOCK_NODE,
  WORD_CHANGE_ID,
  WORD_RUN_MARK,
} from "../../src/core/api";
import { readCalculatedFigureAttributes } from "../../src/shared/calculatedFigures";
import { FORMULA_VERSION } from "../../src/shared/formula";
import { markKeyOf } from "../../src/shared/markKeys";
import { targetHash } from "../../src/shared/proposals";

export type Lang = "en" | "zh-CN";

export const TINY_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

export interface DocRef {
  id: string;
  name: string;
  quote: string;
}

export interface ContentSpec {
  kind: string;
  /** Whether the target is primarily inline text (block 1) or block/table/atom/multi-block. */
  selectionMode: "inline" | "node" | "multi";
  /** Number of target blocks between top anchor (index 0) and bottom anchor (last). */
  targetBlockCount: number;
  /** Whether clicking `[data-change-original]` is needed after open to show the original. */
  openOriginalToggle?: boolean;
  /** Text tokens that MUST NEVER appear in a copy, cross-Note paste, or copying drag. */
  hiddenTokens: readonly string[];
  /** Text tokens that MUST appear in a copy/paste (either textContent or alt/title/label). */
  expectedCopyTokens: readonly string[];
  /** Node types expected inside a pasted copy (minimum count). */
  expectedCopyNodes?: Readonly<Record<string, number>>;
  /** Expected sentence carrying `claimCheck` (Rule 4). */
  checkSentence?: string;
  /** Expected text carrying `comment` mark. */
  commentText?: string;
  /** Whether `wordRun` mark is present and must survive Clear formatting. */
  expectWordRun?: boolean;
  /** Whether `bold` is present on target and should be stripped by Clear formatting. */
  hasBold?: boolean;
  /** Whether target carries a pending Proposal whose hidden originals & Accept/Refuse must hold. */
  hasProposal?: boolean;
  /** Whether the target is a collapsed rewrite whose `del.proposal-delete` must stay hidden. */
  hasHiddenOriginal?: boolean;
  /** Words inside target block 1 to select & drag for inline drag-move / drag-copy. */
  dragWords?: string;
  /** Whether Clear formatting via selection toolbar (`format-clear`) applies to this content. */
  supportsClearToolbar: boolean;
  build: (yDoc: Y.Doc, blocks: Y.XmlFragment, doc: DocRef) => void;
}

function setRequest(doc: Y.Doc, request: string, wordChange = false): void {
  doc.getMap(MIND_PROPOSAL_REQUESTS_FIELD).set(
    request,
    wordChange
      ? { source: "word-change", author: "Reviewer", date: "2026-12-08T12:00:00.000Z" }
      : {
          source: "edit-with-ai",
          action: "instruction",
          reason: "Clarify wording",
          createdAt: "2026-12-08T12:00:00.000Z",
        },
  );
}

export function plainParagraph(text: string): Y.XmlElement {
  const p = new Y.XmlElement("paragraph");
  p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
  if (text) {
    const t = new Y.XmlText();
    t.insert(0, text);
    p.insert(0, [t]);
  }
  return p;
}

function makeTableCell(
  text: string,
  opts?: { bold?: boolean; colspan?: number; rowspan?: number; header?: boolean },
): Y.XmlElement {
  const cell = new Y.XmlElement(opts?.header ? "tableHeader" : "tableCell");
  cell.setAttribute("colspan", (opts?.colspan ?? 1) as unknown as string);
  cell.setAttribute("rowspan", (opts?.rowspan ?? 1) as unknown as string);
  const p = new Y.XmlElement("paragraph");
  p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
  const t = new Y.XmlText();
  t.insert(0, text, opts?.bold ? { bold: {} } : {});
  p.insert(0, [t]);
  cell.insert(0, [p]);
  return cell;
}

function makeTableRow(cells: Y.XmlElement[], proposal?: Record<string, unknown>): Y.XmlElement {
  const row = new Y.XmlElement("tableRow");
  if (proposal) row.setAttribute(PROPOSAL_ATTRIBUTE, proposal as unknown as string);
  row.insert(0, cells);
  return row;
}

function makeRewritten(yDoc: Y.Doc, oldText: string, newText: string): Y.XmlElement {
  const id = `prop-${randomUUID()}`;
  const request = `req-${randomUUID()}`;
  setRequest(yDoc, request);
  const ref = { id, request, target: targetHash(oldText) };
  const p = new Y.XmlElement("paragraph");
  p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
  const t = new Y.XmlText();
  t.insert(0, oldText, { [markKeyOf(PROPOSAL_DELETE_MARK, id)]: ref });
  t.insert(oldText.length, newText, {
    [markKeyOf(PROPOSAL_INSERT_MARK, id)]: ref,
    [GENERATED_MARK]: {},
  });
  p.insert(0, [t]);
  return p;
}

function makeWordsChanged(
  yDoc: Y.Doc,
  before: string,
  oldWord: string,
  newWord: string,
  after: string,
  opts?: { wordChange?: boolean; boldBefore?: boolean; wordRun?: boolean },
): Y.XmlElement {
  const id = `${opts?.wordChange ? WORD_CHANGE_ID : "prop-"}${randomUUID()}`;
  const request = `req-${randomUUID()}`;
  setRequest(yDoc, request, opts?.wordChange);
  const ref = { id, request, target: targetHash(oldWord) };
  const p = new Y.XmlElement("paragraph");
  p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
  const t = new Y.XmlText();
  const baseMarks: Record<string, unknown> = {
    ...(opts?.boldBefore ? { bold: {} } : {}),
    ...(opts?.wordRun ? { [WORD_RUN_MARK]: { color: "#1d4ed8" } } : {}),
  };
  t.insert(0, before, baseMarks);
  t.insert(before.length, oldWord, { [markKeyOf(PROPOSAL_DELETE_MARK, id)]: ref });
  t.insert(before.length + oldWord.length, newWord, {
    [markKeyOf(PROPOSAL_INSERT_MARK, id)]: ref,
    ...(opts?.wordChange ? {} : { [GENERATED_MARK]: {} }),
  });
  t.insert(before.length + oldWord.length + newWord.length, after);
  p.insert(0, [t]);
  return p;
}

function makeBlockProposal(yDoc: Y.Doc, text: string, kind: "insert" | "delete"): Y.XmlElement {
  const id = `prop-${randomUUID()}`;
  const request = `req-${randomUUID()}`;
  setRequest(yDoc, request);
  const p = new Y.XmlElement("paragraph");
  p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
  p.setAttribute(PROPOSAL_ATTRIBUTE, {
    id,
    request,
    kind,
    target: targetHash(kind === "delete" ? text : ""),
  } as unknown as string);
  const t = new Y.XmlText();
  t.insert(0, text, kind === "insert" ? { [GENERATED_MARK]: {}, bold: {} } : {});
  p.insert(0, [t]);
  return p;
}

function makePicture(alt: string, proposal?: Record<string, unknown>): Y.XmlElement {
  const pic = new Y.XmlElement(PICTURE_NODE);
  pic.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
  pic.setAttribute("src", TINY_PNG);
  pic.setAttribute("alt", alt);
  pic.setAttribute("width", 120 as unknown as string);
  pic.setAttribute("height", 80 as unknown as string);
  if (proposal) pic.setAttribute(PROPOSAL_ATTRIBUTE, proposal as unknown as string);
  return pic;
}

function makeCitationNode(doc: DocRef): Y.XmlElement {
  const cite = new Y.XmlElement(CITATION_NODE);
  cite.setAttribute("id", randomUUID());
  cite.setAttribute("documentId", doc.id);
  cite.setAttribute("documentName", doc.name);
  cite.setAttribute("quote", doc.quote);
  cite.setAttribute("check", "found");
  return cite;
}

function makeCheckParagraph(sentence: string, boldWord: string): Y.XmlElement {
  const check = {
    id: randomUUID(),
    request: "check-matrix-1",
    action: "check-against-documents",
    state: "supported",
    text: sentence,
    scope: { folderId: null, widened: false },
    versions: [],
    excluded: [],
    checkedAt: "2026-12-08T12:00:00.000Z",
  };
  const p = new Y.XmlElement("paragraph");
  p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
  const t = new Y.XmlText();
  t.insert(0, sentence, { [CLAIM_CHECK_MARK]: check });
  const at = sentence.indexOf(boldWord);
  if (at >= 0) t.format(at, boldWord.length, { bold: {} });
  p.insert(0, [t]);
  return p;
}

function makeCommentParagraph(
  yDoc: Y.Doc,
  sentence: string,
  commentWord: string,
  boldWord: string,
): Y.XmlElement {
  const commentId = randomUUID();
  yDoc.getMap(MIND_COMMENTS_FIELD).set(commentId, {
    id: commentId,
    author: "Reviewer",
    createdAt: "2026-12-08T12:00:00.000Z",
    text: "Check harbour figure",
    resolvedAt: null,
    replies: [],
  });
  const p = new Y.XmlElement("paragraph");
  p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
  const t = new Y.XmlText();
  t.insert(0, sentence);
  const cAt = sentence.indexOf(commentWord);
  if (cAt >= 0) {
    t.format(cAt, commentWord.length, { [markKeyOf(COMMENT_MARK, commentId)]: { id: commentId } });
  }
  const bAt = sentence.indexOf(boldWord);
  if (bAt >= 0) t.format(bAt, boldWord.length, { bold: {} });
  p.insert(0, [t]);
  return p;
}

function makeFootnoteParagraph(before: string, boldWord: string, body: string): Y.XmlElement {
  const p = new Y.XmlElement("paragraph");
  p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
  const t = new Y.XmlText();
  t.insert(0, before);
  const bAt = before.indexOf(boldWord);
  if (bAt >= 0) t.format(bAt, boldWord.length, { bold: {} });
  const fn = new Y.XmlElement(FOOTNOTE_NODE);
  fn.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
  const ft = new Y.XmlText();
  ft.insert(0, body);
  fn.insert(0, [ft]);
  const tail = new Y.XmlText();
  tail.insert(0, ".");
  p.insert(0, [t, fn, tail]);
  return p;
}

function makeNestedList(parentText: string, childText: string): Y.XmlElement {
  const outer = new Y.XmlElement("bulletList");
  outer.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
  const item = new Y.XmlElement("listItem");
  const p = new Y.XmlElement("paragraph");
  p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
  const t = new Y.XmlText();
  t.insert(0, parentText, { bold: {} });
  p.insert(0, [t]);

  const inner = new Y.XmlElement("bulletList");
  inner.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
  const subItem = new Y.XmlElement("listItem");
  const subP = new Y.XmlElement("paragraph");
  subP.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
  const subT = new Y.XmlText();
  subT.insert(0, childText);
  subP.insert(0, [subT]);
  subItem.insert(0, [subP]);
  inner.insert(0, [subItem]);

  item.insert(0, [p, inner]);
  outer.insert(0, [item]);
  return outer;
}

export function buildContentSpecs(lang: Lang): ContentSpec[] {
  const zh = lang === "zh-CN";
  const topAnchor = zh ? "顶部锚点。" : "Top anchor.";
  const botAnchor = zh ? "底部锚点。" : "Bottom anchor.";

  const wrap =
    (inner: (yDoc: Y.Doc, doc: DocRef) => Y.XmlElement[]) =>
    (yDoc: Y.Doc, blocks: Y.XmlFragment, doc: DocRef) => {
      blocks.push([plainParagraph(topAnchor), ...inner(yDoc, doc), plainParagraph(botAnchor)]);
    };

  const wBefore = zh ? "外港" : "Harbour ";
  const wOld = zh ? "旧泊位ZH" : "old_berth_en";
  const wNew = zh ? "新泊位ZH" : "new_berth_en";
  const wAfter = zh ? "将于周一启用。" : " opens Monday.";

  const rwOld = zh ? "旧版隐藏草案ZH" : "OLD_REWRITE_HIDDEN_EN";
  const rwNew = zh ? "新版渡轮时刻已发布。" : "Updated ferry schedule published.";

  const rwShownOld = zh ? "旧版展开原文ZH" : "OLD_REWRITE_SHOWN_EN";
  const rwShownNew = zh ? "新版展开译文已定稿。" : "Revised schedule confirmed.";

  const addText = zh ? "新增补充泊位说明。" : "Added supplementary berth note.";
  const remText = zh ? "已删除整段内容ZH" : "REMOVED_BLOCK_CONTENT_EN";

  const keepCell = zh ? "保留单元格" : "Kept row cell";
  const remCell = zh ? "已删表格行ZH" : "REMOVED_ROW_CELL_EN";

  const picOldAlt = zh ? "旧港口平面图ZH" : "OLD_PIC_MAP_EN";
  const picNewAlt = zh ? "新港口平面图ZH" : "New harbour map";

  const citeLead = zh ? "大潮在满月前后升高" : "Spring tides rise strongly";
  const citeBold = zh ? "满月" : "strongly";

  const chkSentence = zh ? "外港码头大潮潮差显著增大。" : "Spring tides rise sharply at new moon.";
  const chkBold = zh ? "显著" : "sharply";

  const fnLead = zh ? "外港实测潮位记录" : "Outer pier tide gauge reading";
  const fnBold = zh ? "实测" : "gauge";
  const fnBody = zh ? "外港实测注脚正文" : "Measured at outer pier";

  const cmtSentence = zh ? "春季码头泊位流量明显上升。" : "Harbour berth traffic rose sharply.";
  const cmtWord = zh ? "泊位" : "berth";
  const cmtBold = zh ? "明显" : "sharply";

  const chipLead = zh ? "详见报告 " : "See report ";
  const chipBold = zh ? "报告" : "report";

  const figLead = zh ? "年度潮差合计 " : "Annual tide total ";
  const figBold = zh ? "合计" : "total";
  const figShown = zh ? "4.8 米" : "$4,800";

  const picAlt = zh ? "外港航道示意图" : "Outer pier channel diagram";

  const chartTitle = zh ? "季度吞吐量图表" : "Quarterly Throughput Chart";
  const wordBlockText = zh ? "保留的Word域内容" : "Kept Word field content";

  const wtBefore = zh ? "修订前文" : "Tracked ";
  const wtOld = zh ? "修订旧词ZH" : "WORD_OLD_TOKEN_EN";
  const wtNew = zh ? "修订新词ZH" : "word_new_token_en";
  const wtAfter = zh ? "结束。" : " done.";

  const listParent = zh ? "主列表泊位项" : "Parent berth item";
  const listChild = zh ? "子列表潮汐项" : "Nested tide subitem";

  const mergeHead = zh ? "合并表头跨两列" : "Merged Header Span";
  const mergeBody = zh ? "合并正文单元格" : "Merged Body Cell";
  const mergeRight = zh ? "右侧普通单元格" : "Plain Right Cell";

  return [
    {
      kind: "prop-words",
      selectionMode: "inline",
      targetBlockCount: 1,
      hiddenTokens: [wOld],
      expectedCopyTokens: [wBefore.trim(), wNew],
      hasBold: true,
      hasProposal: true,
      dragWords: wNew,
      supportsClearToolbar: true,
      build: wrap((yDoc) => [
        makeWordsChanged(yDoc, wBefore, wOld, wNew, wAfter, { boldBefore: true }),
      ]),
    },
    {
      kind: "prop-rewrite-hidden",
      selectionMode: "inline",
      targetBlockCount: 1,
      hiddenTokens: [rwOld],
      expectedCopyTokens: [rwNew],
      hasProposal: true,
      hasHiddenOriginal: true,
      dragWords: rwNew,
      supportsClearToolbar: true,
      build: wrap((yDoc) => [makeRewritten(yDoc, rwOld, rwNew)]),
    },
    {
      kind: "prop-rewrite-shown",
      selectionMode: "inline",
      targetBlockCount: 1,
      openOriginalToggle: true,
      hiddenTokens: [rwShownOld],
      expectedCopyTokens: [rwShownNew],
      hasProposal: true,
      dragWords: rwShownNew,
      supportsClearToolbar: true,
      build: wrap((yDoc) => [makeRewritten(yDoc, rwShownOld, rwShownNew)]),
    },
    {
      kind: "prop-block-added",
      selectionMode: "inline",
      targetBlockCount: 1,
      hiddenTokens: [],
      expectedCopyTokens: [addText],
      hasBold: true,
      hasProposal: true,
      dragWords: addText,
      supportsClearToolbar: true,
      build: wrap((yDoc) => [makeBlockProposal(yDoc, addText, "insert")]),
    },
    {
      kind: "prop-block-removed",
      selectionMode: "inline",
      targetBlockCount: 1,
      hiddenTokens: [],
      // Selecting ONLY a shown removed block copies it as plain text (the struck-only fallback).
      expectedCopyTokens: [remText],
      hasProposal: true,
      dragWords: remText,
      supportsClearToolbar: true,
      build: wrap((yDoc) => [makeBlockProposal(yDoc, remText, "delete")]),
    },
    {
      kind: "prop-table-row-removed",
      selectionMode: "node",
      targetBlockCount: 1,
      hiddenTokens: [remCell],
      expectedCopyTokens: [keepCell],
      expectedCopyNodes: { table: 1 },
      hasProposal: true,
      supportsClearToolbar: false,
      build: wrap((yDoc) => {
        const id = `prop-${randomUUID()}`;
        const request = `req-${randomUUID()}`;
        setRequest(yDoc, request);
        const tbl = new Y.XmlElement("table");
        tbl.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        tbl.insert(0, [
          makeTableRow([makeTableCell(keepCell, { bold: true }), makeTableCell("A2")]),
          makeTableRow([makeTableCell(remCell), makeTableCell("B2")], {
            id,
            request,
            kind: "delete",
            target: targetHash(remCell),
          }),
        ]);
        return [tbl];
      }),
    },
    {
      kind: "prop-picture-changed",
      selectionMode: "multi",
      targetBlockCount: 2,
      hiddenTokens: [picOldAlt],
      expectedCopyTokens: [picNewAlt],
      expectedCopyNodes: { [PICTURE_NODE]: 1 },
      hasProposal: true,
      supportsClearToolbar: false,
      build: wrap((yDoc) => {
        const id = `prop-${randomUUID()}`;
        const request = `req-${randomUUID()}`;
        setRequest(yDoc, request);
        return [
          makePicture(picOldAlt, { id, request, kind: "delete", target: targetHash(picOldAlt) }),
          makePicture(picNewAlt, { id, request, kind: "insert", target: "" }),
        ];
      }),
    },
    {
      kind: "citation",
      selectionMode: "inline",
      targetBlockCount: 1,
      hiddenTokens: [],
      expectedCopyTokens: [citeLead],
      expectedCopyNodes: { [CITATION_NODE]: 1 },
      hasBold: true,
      dragWords: citeBold,
      supportsClearToolbar: true,
      build: wrap((_yDoc, doc) => {
        const p = new Y.XmlElement("paragraph");
        p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        const t = new Y.XmlText();
        t.insert(0, `${citeLead} `);
        const bAt = citeLead.indexOf(citeBold);
        if (bAt >= 0) t.format(bAt, citeBold.length, { bold: {} });
        const tail = new Y.XmlText();
        tail.insert(0, ".");
        p.insert(0, [t, makeCitationNode(doc), tail]);
        return [p];
      }),
    },
    {
      kind: "check-mark",
      selectionMode: "inline",
      targetBlockCount: 1,
      hiddenTokens: [],
      expectedCopyTokens: [chkSentence],
      checkSentence: chkSentence,
      hasBold: true,
      dragWords: chkBold,
      supportsClearToolbar: true,
      build: wrap(() => [makeCheckParagraph(chkSentence, chkBold)]),
    },
    {
      kind: "footnote",
      selectionMode: "inline",
      targetBlockCount: 1,
      hiddenTokens: [],
      expectedCopyTokens: [fnLead, fnBody],
      expectedCopyNodes: { [FOOTNOTE_NODE]: 1 },
      hasBold: true,
      dragWords: fnBold,
      supportsClearToolbar: true,
      build: wrap(() => [makeFootnoteParagraph(fnLead, fnBold, fnBody)]),
    },
    {
      kind: "comment",
      selectionMode: "inline",
      targetBlockCount: 1,
      hiddenTokens: [],
      expectedCopyTokens: [cmtSentence],
      commentText: cmtWord,
      hasBold: true,
      dragWords: cmtBold,
      supportsClearToolbar: true,
      build: wrap((yDoc) => [makeCommentParagraph(yDoc, cmtSentence, cmtWord, cmtBold)]),
    },
    {
      kind: "document-chip",
      selectionMode: "inline",
      targetBlockCount: 1,
      hiddenTokens: [],
      expectedCopyTokens: [chipLead.trim(), zh ? "潮汐报告" : "Harbour Report"],
      expectedCopyNodes: { [DOCUMENT_CHIP_NODE]: 1 },
      hasBold: true,
      dragWords: chipBold,
      supportsClearToolbar: true,
      build: wrap((_yDoc, doc) => {
        const p = new Y.XmlElement("paragraph");
        p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        const t = new Y.XmlText();
        t.insert(0, chipLead);
        const bAt = chipLead.indexOf(chipBold);
        if (bAt >= 0) t.format(bAt, chipBold.length, { bold: {} });
        const chip = new Y.XmlElement(DOCUMENT_CHIP_NODE);
        chip.setAttribute("documentId", doc.id);
        chip.setAttribute("name", doc.name);
        const tail = new Y.XmlText();
        tail.insert(0, ".");
        p.insert(0, [t, chip, tail]);
        return [p];
      }),
    },
    {
      kind: "calculated-number",
      selectionMode: "inline",
      targetBlockCount: 1,
      hiddenTokens: [],
      expectedCopyTokens: [figLead.trim(), figShown],
      expectedCopyNodes: { [CALCULATED_FIGURE_NODE]: 1 },
      hasBold: true,
      dragWords: figBold,
      supportsClearToolbar: true,
      build: wrap((_yDoc, doc) => {
        const p = new Y.XmlElement("paragraph");
        p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        const t = new Y.XmlText();
        t.insert(0, figLead);
        const bAt = figLead.indexOf(figBold);
        if (bAt >= 0) t.format(bAt, figBold.length, { bold: {} });
        const fig = new Y.XmlElement(CALCULATED_FIGURE_NODE);
        const figId = randomUUID();
        const numAt = doc.quote.indexOf("2400");
        const figure = {
          label: "Tide total",
          formula: "a * 2",
          inputs: [
            {
              name: "a",
              label: "Base",
              citation: {
                passageId: "passage-matrix-1",
                documentId: doc.id,
                documentName: doc.name,
                contentHash: "hash-matrix-1",
                pageFrom: null,
                pageTo: null,
                location: null,
                quote: doc.quote,
                check: "found",
                checkReason: null,
              },
              number: {
                chars: "2400",
                at: numAt >= 0 ? numAt : 0,
                value: 2400,
                scale: 1,
                scaleWord: null,
                unit: { kind: "currency", code: "USD" },
                decimals: 0,
                approximate: false,
                reading: null,
              },
              cell: null,
              unitStatement: null,
            },
          ],
          value: 4800,
          unit: { kind: "currency", code: "USD" },
          approximate: false,
          shown: figShown,
          show: { language: lang, as: "number", decimals: 0, scale: null },
          literals: [{ text: "2", value: 2, at: 4 }],
          engine: FORMULA_VERSION,
          written: null,
        };
        if (!readCalculatedFigureAttributes({ id: figId, figure, analysisId: null })) {
          throw new Error("Invalid calculated figure fixture");
        }
        fig.setAttribute("id", figId);
        fig.setAttribute("figure", figure as unknown as string);
        const tail = new Y.XmlText();
        tail.insert(0, ".");
        p.insert(0, [t, fig, tail]);
        return [p];
      }),
    },
    {
      kind: "picture-caption",
      selectionMode: "node",
      targetBlockCount: 1,
      hiddenTokens: [],
      expectedCopyTokens: [picAlt],
      expectedCopyNodes: { [PICTURE_NODE]: 1 },
      supportsClearToolbar: false,
      build: wrap(() => [makePicture(picAlt)]),
    },
    {
      kind: "chart",
      selectionMode: "node",
      targetBlockCount: 1,
      hiddenTokens: [],
      expectedCopyTokens: [chartTitle],
      expectedCopyNodes: { [CHART_NODE]: 1 },
      supportsClearToolbar: false,
      build: wrap(() => {
        const chart = new Y.XmlElement(CHART_NODE);
        chart.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        chart.setAttribute("kind", "bar");
        chart.setAttribute("title", chartTitle);
        chart.setAttribute("drawn", [0] as unknown as string);
        chart.setAttribute("data", {
          labelHeading: zh ? "季度" : "Period",
          series: [zh ? "吞吐量" : "Volume"],
          rows: [
            {
              label: "Q1",
              values: [{ value: 120, shown: "120", unit: { kind: "plain" }, citations: [] }],
            },
          ],
        } as unknown as string);
        return [chart];
      }),
    },
    {
      kind: "word-block",
      selectionMode: "node",
      targetBlockCount: 1,
      hiddenTokens: [],
      expectedCopyTokens: [wordBlockText],
      expectedCopyNodes: { [WORD_BLOCK_NODE]: 1 },
      supportsClearToolbar: false,
      build: wrap(() => {
        const wb = new Y.XmlElement(WORD_BLOCK_NODE);
        wb.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        wb.setAttribute("kind", "sdt");
        wb.setAttribute("label", "Word Box");
        wb.setAttribute("text", wordBlockText);
        wb.setAttribute("source", "word-pkg-1");
        return [wb];
      }),
    },
    {
      kind: "word-change",
      selectionMode: "inline",
      targetBlockCount: 1,
      hiddenTokens: [wtOld],
      expectedCopyTokens: [wtBefore.trim(), wtNew],
      expectWordRun: true,
      hasBold: true,
      hasProposal: true,
      dragWords: wtNew,
      supportsClearToolbar: true,
      build: wrap((yDoc) => [
        makeWordsChanged(yDoc, wtBefore, wtOld, wtNew, wtAfter, {
          wordChange: true,
          boldBefore: true,
          wordRun: true,
        }),
      ]),
    },
    {
      kind: "nested-list",
      selectionMode: "node",
      targetBlockCount: 1,
      hiddenTokens: [],
      expectedCopyTokens: [listParent, listChild],
      expectedCopyNodes: { bulletList: 2 },
      hasBold: true,
      supportsClearToolbar: true,
      build: wrap(() => [makeNestedList(listParent, listChild)]),
    },
    {
      kind: "merged-cell",
      selectionMode: "node",
      targetBlockCount: 1,
      hiddenTokens: [],
      expectedCopyTokens: [mergeHead, mergeBody, mergeRight],
      expectedCopyNodes: { table: 1 },
      hasBold: true,
      supportsClearToolbar: true,
      build: wrap(() => {
        const tbl = new Y.XmlElement("table");
        tbl.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        tbl.insert(0, [
          makeTableRow([makeTableCell(mergeHead, { header: true, colspan: 2, bold: true })]),
          makeTableRow([makeTableCell(mergeBody, { rowspan: 2 }), makeTableCell(mergeRight)]),
          makeTableRow([makeTableCell("Row3Right")]),
        ]);
        return [tbl];
      }),
    },
    {
      kind: "multi-block",
      selectionMode: "multi",
      targetBlockCount: 5,
      hiddenTokens: [rwOld],
      expectedCopyTokens: [rwNew, chkSentence, citeLead, fnBody, cmtSentence],
      expectedCopyNodes: { [CITATION_NODE]: 1, [FOOTNOTE_NODE]: 1 },
      checkSentence: chkSentence,
      commentText: cmtWord,
      hasBold: true,
      hasProposal: true,
      hasHiddenOriginal: true,
      supportsClearToolbar: true,
      build: wrap((yDoc, doc) => [
        makeRewritten(yDoc, rwOld, rwNew),
        makeCheckParagraph(chkSentence, chkBold),
        (() => {
          const p = new Y.XmlElement("paragraph");
          p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
          const t = new Y.XmlText();
          t.insert(0, `${citeLead} `);
          p.insert(0, [t, makeCitationNode(doc)]);
          return p;
        })(),
        makeFootnoteParagraph(fnLead, fnBold, fnBody),
        makeCommentParagraph(yDoc, cmtSentence, cmtWord, cmtBold),
      ]),
    },
  ];
}

export interface EditorSnapshot {
  blockCount: number;
  fullText: string;
  /** Text including alt/title/label/shown of atom nodes so atom preservation is verifiable. */
  richTokens: string;
  /** Canonical JSON of the ProseMirror document (without ephemeral block IDs). */
  canonicalJson: string;
  nodeCounts: Record<string, number>;
  proposalMarkCount: number;
  proposalAttrCount: number;
  boldCount: number;
  claimCheckText: string;
  commentText: string;
  wordRunCount: number;
  colspanMax: number;
  rowspanMax: number;
  hiddenDelVisibleCount: number;
  hiddenDelTotalCount: number;
}

export async function snapshotEditor(editor: Locator): Promise<EditorSnapshot> {
  return editor.evaluate((dom) => {
    const ed = (dom as unknown as { editor?: Editor }).editor;
    if (!ed) throw new Error("missing editor");
    const nodeCounts: Record<string, number> = {};
    let proposalMarkCount = 0;
    let proposalAttrCount = 0;
    let boldCount = 0;
    let claimCheckText = "";
    let commentText = "";
    let wordRunCount = 0;
    let colspanMax = 1;
    let rowspanMax = 1;
    const extraTokens: string[] = [];

    ed.state.doc.descendants((node) => {
      nodeCounts[node.type.name] = (nodeCounts[node.type.name] ?? 0) + 1;
      if (node.attrs.proposal != null) proposalAttrCount++;
      if (typeof node.attrs.colspan === "number" && node.attrs.colspan > colspanMax) {
        colspanMax = node.attrs.colspan;
      }
      if (typeof node.attrs.rowspan === "number" && node.attrs.rowspan > rowspanMax) {
        rowspanMax = node.attrs.rowspan;
      }
      if (typeof node.attrs.alt === "string" && node.attrs.alt) extraTokens.push(node.attrs.alt);
      if (typeof node.attrs.title === "string" && node.attrs.title) {
        extraTokens.push(node.attrs.title);
      }
      if (typeof node.attrs.text === "string" && node.attrs.text) extraTokens.push(node.attrs.text);
      if (typeof node.attrs.name === "string" && node.attrs.name) extraTokens.push(node.attrs.name);
      if (node.attrs.figure && typeof node.attrs.figure.shown === "string") {
        extraTokens.push(node.attrs.figure.shown);
      }
      if (node.isText && node.text) {
        for (const m of node.marks) {
          if (m.type.name === "proposalInsert" || m.type.name === "proposalDelete") {
            proposalMarkCount++;
          }
          if (m.type.name === "bold") boldCount++;
          if (m.type.name === "claimCheck") claimCheckText += node.text;
          if (m.type.name === "comment") commentText += node.text;
          if (m.type.name === "wordRun") wordRunCount++;
        }
      }
    });

    const stripVolatile = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(stripVolatile);
      if (value && typeof value === "object") {
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
          if (k === "id" || k === "data-id") continue;
          out[k] = stripVolatile(v);
        }
        return out;
      }
      return value;
    };

    const hiddenDels = Array.from(dom.querySelectorAll("p.change-rewritten del.proposal-delete"));
    let hiddenDelVisibleCount = 0;
    for (const el of hiddenDels) {
      const style = window.getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      if (style.display !== "none" && rect.width > 0 && rect.height > 0) {
        hiddenDelVisibleCount++;
      }
    }

    const fullText = ed.state.doc.textBetween(0, ed.state.doc.content.size, "\n");
    return {
      blockCount: ed.state.doc.childCount,
      fullText,
      richTokens: [fullText, ...extraTokens].join("\n"),
      canonicalJson: JSON.stringify(stripVolatile(ed.state.doc.toJSON())),
      nodeCounts,
      proposalMarkCount,
      proposalAttrCount,
      boldCount,
      claimCheckText,
      commentText,
      wordRunCount,
      colspanMax,
      rowspanMax,
      hiddenDelVisibleCount,
      hiddenDelTotalCount: hiddenDels.length,
    };
  });
}

export async function readStoredYjsText(window: Page, mindId: string): Promise<string> {
  const bytes = await window.evaluate(async (id) => {
    const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const opened = await core.openMind(id);
    return Array.from(opened.state);
  }, mindId);
  const yDoc = new Y.Doc();
  try {
    Y.applyUpdate(yDoc, Uint8Array.from(bytes));
    const fragment = yDoc.getXmlFragment(MIND_CONTENT_FIELD);
    const collect = (node: Y.XmlFragment | Y.XmlElement | Y.XmlText): string => {
      if (node instanceof Y.XmlText) {
        const delta = node.toDelta() as { insert?: unknown }[];
        return delta.map((op) => (typeof op.insert === "string" ? op.insert : "")).join("");
      }
      const parts: string[] = [];
      for (let i = 0; i < node.length; i++) {
        const child = node.get(i);
        if (child instanceof Y.XmlText || child instanceof Y.XmlElement) {
          parts.push(collect(child));
        }
      }
      return parts.join("");
    };
    return collect(fragment);
  } finally {
    yDoc.destroy();
  }
}

export async function stopUndoCapturing(editor: Locator): Promise<void> {
  await editor.evaluate((dom) => {
    const tiptap = (dom as unknown as { editor?: Editor }).editor;
    if (!tiptap) return;
    const plugin = tiptap.state.plugins.find(
      (each) => (each as unknown as { key: string }).key === "y-undo$",
    );
    (
      plugin?.getState(tiptap.state) as { undoManager?: { stopCapturing(): void } } | undefined
    )?.undoManager?.stopCapturing();
  });
}

export async function seedMatrixNote(
  window: Page,
  title: string,
  build: (doc: Y.Doc, blocks: Y.XmlFragment) => void,
): Promise<string> {
  const doc = new Y.Doc();
  build(doc, doc.getXmlFragment(MIND_CONTENT_FIELD));
  const bytes = Array.from(Y.encodeStateAsUpdate(doc));
  doc.destroy();
  return window.evaluate(
    async ({ name, update }) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const mind = await core.createMind({ title: name });
      await core.applyMindUpdate(mind.id, new Uint8Array(update));
      await core.closeMind(mind.id);
      return mind.id;
    },
    { name: title, update: bytes },
  );
}
