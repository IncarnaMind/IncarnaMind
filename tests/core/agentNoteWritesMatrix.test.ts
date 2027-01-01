/**
 * Connected AI Note writes matrix: exercises `propose_changes` across 20 content kinds and
 * 7 editing scenarios (a-g), verifying Rules 1-5 plus Accept, Refuse, Undo, Redo, and restart
 * through the core's public MCP endpoint and a real Collaboration-bound editor.
 */
import { randomUUID } from "node:crypto";
import type { Editor } from "@tiptap/core";
import { beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  BLOCK_ID_ATTRIBUTE,
  CALCULATED_FIGURE_NODE,
  CHART_NODE,
  CITATION_NODE,
  CLAIM_CHECK_MARK,
  COMMENT_MARK,
  DOCUMENT_CHIP_NODE,
  FOOTNOTE_NODE,
  IMAGE_NODE,
  MIND_COMMENTS_FIELD,
  MIND_PROPOSAL_REQUESTS_FIELD,
  PAGE_BREAK_NODE,
  PICTURE_NODE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  WORD_ATOM_NODE,
  WORD_BLOCK_NODE,
  WORD_CHANGE_ID,
  WORD_RUN_MARK,
} from "../../src/core/api";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { ProposalReview, resolveInEditor } from "../../src/renderer/src/editor/proposalReview";
import {
  ProposalRewrites,
  proposalRewritesKey,
} from "../../src/renderer/src/editor/proposalRewrites";
import { readCalculatedFigureAttributes } from "../../src/shared/calculatedFigures";
import { claimCheckShown } from "../../src/shared/claimChecks";
import { FORMULA_VERSION } from "../../src/shared/formula";
import { markKeyOf } from "../../src/shared/markKeys";
import { pendingProposals, recordedTarget } from "../../src/shared/proposals";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { boundEditor } from "../helpers/editor";
import { connectToMind, type MindClient } from "../helpers/mindClient";
import { replyingModel } from "../helpers/models";

const TINY_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const TINY_PNG_2 =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

const TIDES_TEXT =
  "# Tides\n\nSpring tides peak at 2400 mm at new moon along the outer pier. Neap tides come at quarter moon.\n";
const TIDES_QUOTE = "Spring tides peak at 2400 mm at new moon along the outer pier.";

type Agent = Awaited<ReturnType<typeof connectLegacyAgent>>;

interface ToolAnswer {
  isError?: boolean;
  structuredContent?: {
    status?: "applied" | "waiting";
    waiting?: number;
    waitingInNote?: number;
    version?: string;
    lastParagraph?: string | null;
    refused?: unknown[];
    elsewhere?: string;
    kept?: string;
    why?: string;
  };
  content?: { text?: string }[];
}

interface DocInfo {
  id: string;
  name: string;
  quote: string;
  contentHash: string;
  passageId: string;
}

interface Snapshot {
  canonical: string;
  text: string;
  nodeCounts: Record<string, number>;
  citations: { documentId: string; quote: string }[];
  footnotes: string[];
  chips: { documentId: string; name: string }[];
  figures: string[];
  pictures: { alt: string; src: string }[];
  charts: string[];
  wordBlocks: { text: string; source: string }[];
  claimChecks: string[];
  comments: string[];
  commentMapIds: string[];
  wordRunCount: number;
  proposalMarks: number;
  proposalAttrs: number;
  pendingCount: number;
}

interface Finding {
  row: string;
  col: string;
  rule: string;
  detail: string;
}

function stripVolatile(value: unknown): unknown {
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
}

function snapOf(editor: Editor, client: MindClient): Snapshot {
  const doc = editor.state.doc;
  const nodeCounts: Record<string, number> = {};
  const citations: { documentId: string; quote: string }[] = [];
  const footnotes: string[] = [];
  const chips: { documentId: string; name: string }[] = [];
  const figures: string[] = [];
  const pictures: { alt: string; src: string }[] = [];
  const charts: string[] = [];
  const wordBlocks: { text: string; source: string }[] = [];
  const claimChecks: string[] = [];
  const comments: string[] = [];
  let wordRunCount = 0;
  let proposalMarks = 0;
  let proposalAttrs = 0;

  doc.descendants((node) => {
    nodeCounts[node.type.name] = (nodeCounts[node.type.name] ?? 0) + 1;
    if (node.attrs.proposal != null) proposalAttrs++;
    if (node.type.name === CITATION_NODE) {
      citations.push({
        documentId: String(node.attrs.documentId ?? ""),
        quote: String(node.attrs.quote ?? ""),
      });
    } else if (node.type.name === FOOTNOTE_NODE) {
      footnotes.push(node.textContent);
    } else if (node.type.name === DOCUMENT_CHIP_NODE) {
      chips.push({
        documentId: String(node.attrs.documentId ?? ""),
        name: String(node.attrs.name ?? ""),
      });
    } else if (node.type.name === CALCULATED_FIGURE_NODE) {
      const shown = node.attrs.figure?.shown;
      if (typeof shown === "string") figures.push(shown);
    } else if (node.type.name === PICTURE_NODE) {
      pictures.push({
        alt: String(node.attrs.alt ?? ""),
        src: String(node.attrs.src ?? ""),
      });
    } else if (node.type.name === CHART_NODE) {
      charts.push(String(node.attrs.title ?? ""));
    } else if (node.type.name === WORD_BLOCK_NODE) {
      wordBlocks.push({
        text: String(node.attrs.text ?? ""),
        source: String(node.attrs.source ?? ""),
      });
    }
    if (node.isText && node.text) {
      for (const m of node.marks) {
        if (m.type.name === CLAIM_CHECK_MARK) claimChecks.push(node.text);
        if (m.type.name === COMMENT_MARK) comments.push(node.text);
        if (m.type.name === WORD_RUN_MARK) wordRunCount++;
        if (m.type.name === PROPOSAL_INSERT_MARK || m.type.name === PROPOSAL_DELETE_MARK) {
          proposalMarks++;
        }
      }
    }
  });

  const commentMapIds = Array.from(client.doc.getMap(MIND_COMMENTS_FIELD).keys()).sort();
  return {
    canonical: JSON.stringify(stripVolatile(doc.toJSON())),
    text: doc.textBetween(0, doc.content.size, "\n"),
    nodeCounts,
    citations,
    footnotes,
    chips,
    figures,
    pictures,
    charts,
    wordBlocks,
    claimChecks,
    comments,
    commentMapIds,
    wordRunCount,
    proposalMarks,
    proposalAttrs,
    pendingCount: pendingProposals(client.blocks).length,
  };
}

function makeParagraph(text: string): Y.XmlElement {
  const p = new Y.XmlElement("paragraph");
  p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
  if (text) {
    const t = new Y.XmlText();
    t.insert(0, text);
    p.insert(0, [t]);
  }
  return p;
}

function makeCell(
  text: string,
  opts?: { colspan?: number; header?: boolean; nodes?: (Y.XmlText | Y.XmlElement)[] },
): Y.XmlElement {
  const cell = new Y.XmlElement(opts?.header ? "tableHeader" : "tableCell");
  cell.setAttribute("colspan", (opts?.colspan ?? 1) as unknown as string);
  cell.setAttribute("rowspan", 1 as unknown as string);
  const p = new Y.XmlElement("paragraph");
  p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
  if (opts?.nodes) {
    p.insert(0, opts.nodes);
  } else {
    const t = new Y.XmlText();
    t.insert(0, text);
    p.insert(0, [t]);
  }
  cell.insert(0, [p]);
  return cell;
}

function makeRow(cells: Y.XmlElement[]): Y.XmlElement {
  const row = new Y.XmlElement("tableRow");
  row.insert(0, cells);
  return row;
}

function makeCite(doc: DocInfo): Y.XmlElement {
  const cite = new Y.XmlElement(CITATION_NODE);
  cite.setAttribute("id", randomUUID());
  cite.setAttribute("passageId", doc.passageId);
  cite.setAttribute("documentId", doc.id);
  cite.setAttribute("documentName", doc.name);
  cite.setAttribute("contentHash", doc.contentHash);
  cite.setAttribute("quote", doc.quote);
  cite.setAttribute("check", "found");
  return cite;
}

function makeFootnote(body: string): Y.XmlElement {
  const fn = new Y.XmlElement(FOOTNOTE_NODE);
  fn.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
  const ft = new Y.XmlText();
  ft.insert(0, body);
  fn.insert(0, [ft]);
  return fn;
}

function makeChip(doc: DocInfo): Y.XmlElement {
  const chip = new Y.XmlElement(DOCUMENT_CHIP_NODE);
  chip.setAttribute("documentId", doc.id);
  chip.setAttribute("name", doc.name);
  return chip;
}

function makeFigure(doc: DocInfo): Y.XmlElement {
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
          passageId: doc.passageId,
          documentId: doc.id,
          documentName: doc.name,
          contentHash: doc.contentHash,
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
    shown: "$4,800",
    show: { language: "en", as: "number", decimals: 0, scale: null },
    literals: [{ text: "2", value: 2, at: 4 }],
    engine: FORMULA_VERSION,
    written: null,
  };
  if (!readCalculatedFigureAttributes({ id: figId, figure, analysisId: null })) {
    throw new Error("Invalid calculated figure fixture");
  }
  fig.setAttribute("id", figId);
  fig.setAttribute("figure", figure as unknown as string);
  return fig;
}

function makePicture(alt: string, src = TINY_PNG): Y.XmlElement {
  const pic = new Y.XmlElement(PICTURE_NODE);
  pic.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
  pic.setAttribute("src", src);
  pic.setAttribute("alt", alt);
  pic.setAttribute("width", 120 as unknown as string);
  pic.setAttribute("height", 80 as unknown as string);
  return pic;
}

function makeChart(title: string): Y.XmlElement {
  const chart = new Y.XmlElement(CHART_NODE);
  chart.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
  chart.setAttribute("kind", "bar");
  chart.setAttribute("title", title);
  chart.setAttribute("drawn", [0] as unknown as string);
  chart.setAttribute("data", {
    labelHeading: "Period",
    series: ["Volume"],
    rows: [
      {
        label: "Q1",
        values: [{ value: 120, shown: "120", unit: { kind: "plain" }, citations: [] }],
      },
    ],
  } as unknown as string);
  return chart;
}

interface RowDef {
  name: string;
  /** Builds target block(s) into `blocks`; `withAnchors` adds surrounding User paragraphs so small edits apply at once. */
  build: (yDoc: Y.Doc, blocks: Y.XmlFragment, doc: DocInfo, withAnchors: boolean) => void;
  /** Optional setup via `propose_changes` to create a genuine waiting Proposal before running columns a-g. */
  setupWaiting?: (agent: Agent, mindId: string, editor: Editor) => Promise<void>;
  /** Find the named paragraph/block ID (e.g. "¶2", "¶2.1.1") to target from `read_mind(named: true)`. */
  pickTarget: (namedMarkdown: string) => { para: string; line: string } | null;
  /** Produces the `text` for col (a): change one word in or right beside the piece, keeping the piece intact. */
  colAText: (line: string) => string;
  /** Produces the `text` for col (b): rewrite whole paragraph leaving the piece out. */
  colBText: (line: string) => string;
  /** What piece must survive col (a) untouched (Rule 4). */
  verifyPieceIntact?: (before: Snapshot, after: Snapshot) => string | null;
  /** Whether col (b) omitting the piece must NOT silently lose it if applied without showing removal (Rule 1). */
  pieceName: string;
  /** Check whether the piece is still present in `snap` (either kept or marked deleted so User sees it). */
  hasPiece: (snap: Snapshot) => boolean;
}

const ANCHORS = [
  "Alpha harbour overview paragraph with enough User text to stay steady.",
  "Beta seasonal observation paragraph with additional User notes here.",
  "Gamma archival reference paragraph keeping the Note balanced for edits.",
] as const;

function wrapAnchors(withAnchors: boolean, inner: Y.XmlElement[]): Y.XmlElement[] {
  if (!withAnchors) return inner;
  return [
    makeParagraph(ANCHORS[0]),
    ...inner,
    makeParagraph(ANCHORS[1]),
    makeParagraph(ANCHORS[2]),
  ];
}

function findLineMatching(markdown: string, needle: RegExp): { para: string; line: string } | null {
  // Split into top-level blank-line blocks so multi-line chart blocks stay with their ¶N header.
  for (const block of markdown.split(/\n\n+/)) {
    const lines = block.split("\n");
    const first = lines[0] ?? "";
    const topMatch = first.match(/^(¶\d+(?:\.\d+\.\d+)?)[✓✗ ]*(?:\([^)]*\)\s*)?(.*)$/);
    if (
      topMatch?.[1] &&
      topMatch[2] !== undefined &&
      !block.includes("| ¶") &&
      needle.test(block)
    ) {
      return { para: topMatch[1], line: topMatch[2].trim() };
    }
    // Pipe tables: check individual cells like "| ¶3 Merged cell... | ¶4 ... |", plus table header line.
    for (const rawLine of lines) {
      if (rawLine.startsWith("|")) {
        for (const cell of rawLine.split("|")) {
          const trimmed = cell.trim();
          const cm = trimmed.match(/^(¶\d+)[✓✗ ]*(?:\([^)]*\)\s*)?(.*)$/);
          if (cm?.[1] && cm[2] !== undefined && needle.test(trimmed)) {
            return { para: cm[1], line: cm[2].trim() };
          }
        }
      } else {
        const m = rawLine.match(/^(¶\d+(?:\.\d+\.\d+)?)[✓✗ ]*(?:\([^)]*\)\s*)?(.*)$/);
        if (m?.[1] && m[2] !== undefined && needle.test(rawLine)) {
          return { para: m[1], line: m[2].trim() };
        }
      }
    }
  }
  return null;
}

function requireLine(markdown: string, needle: RegExp): { para: string; line: string } {
  const found = findLineMatching(markdown, needle);
  if (!found) throw new Error(`Missing line matching ${needle} in:\n${markdown}`);
  return found;
}

async function readNamed(
  agent: Agent,
  mindId: string,
): Promise<{ markdown: string; version: string }> {
  const res = (await agent.callTool({
    name: "read_mind",
    arguments: { mindId, named: true },
  })) as ToolAnswer;
  if (res.isError) throw new Error(`read_mind(named) failed: ${res.content?.[0]?.text}`);
  const sc = res.structuredContent as unknown as { markdown: string; version: string };
  return sc;
}

async function readPlain(agent: Agent, mindId: string): Promise<string> {
  const res = (await agent.callTool({
    name: "read_mind",
    arguments: { mindId },
  })) as ToolAnswer;
  if (res.isError) throw new Error(`read_mind failed: ${res.content?.[0]?.text}`);
  return (res.structuredContent as unknown as { markdown: string }).markdown;
}

async function propose(
  agent: Agent,
  mindId: string,
  version: string,
  changes: object[],
): Promise<ToolAnswer> {
  return (await agent.callTool({
    name: "propose_changes",
    arguments: { mindId, version, changes },
  })) as ToolAnswer;
}

function buildRows(): RowDef[] {
  const checkSentence = "Spring tides rise sharply at new moon.";
  return [
    {
      name: "citation",
      pieceName: "Citation",
      build: (_y, b, doc, a) => {
        const p = new Y.XmlElement("paragraph");
        p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        const t1 = new Y.XmlText();
        t1.insert(0, "Harbour tides peak early ");
        const t2 = new Y.XmlText();
        t2.insert(0, " along the pier.");
        p.insert(0, [t1, makeCite(doc), t2]);
        b.push(wrapAnchors(a, [p]));
      },
      pickTarget: (md) => findLineMatching(md, /Harbour tides peak/),
      colAText: (line) => line.replace("early", "promptly"),
      colBText: () => "Harbour tides rise strongly every autumn season.",
      hasPiece: (s) => s.citations.length >= 1,
      verifyPieceIntact: (b, a) =>
        a.citations.length === b.citations.length &&
        a.citations[0]?.documentId === b.citations[0]?.documentId &&
        a.citations[0]?.quote === b.citations[0]?.quote
          ? null
          : `Citation changed: before=${JSON.stringify(b.citations)} after=${JSON.stringify(a.citations)}`,
    },
    {
      name: "check-mark",
      pieceName: "Check mark",
      build: (_y, b, _doc, a) => {
        const check = {
          id: randomUUID(),
          request: "chk-1",
          action: "check-against-documents",
          state: "supported",
          text: checkSentence,
          scope: { folderId: null, widened: false },
          versions: [],
          excluded: [],
          checkedAt: "2026-12-08T12:00:00.000Z",
        };
        const p = new Y.XmlElement("paragraph");
        p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        const t = new Y.XmlText();
        t.insert(0, checkSentence, { [CLAIM_CHECK_MARK]: check });
        t.insert(checkSentence.length, " Boats depart early.", { [CLAIM_CHECK_MARK]: null });
        p.insert(0, [t]);
        b.push(wrapAnchors(a, [p]));
      },
      pickTarget: (md) => findLineMatching(md, /Spring tides rise sharply/),
      colAText: (line) => line.replace("early", "promptly"),
      colBText: () => "Autumn ferries sail calmly across the bay.",
      hasPiece: (s) => s.claimChecks.join("").includes(checkSentence),
      verifyPieceIntact: (_b, a) =>
        a.claimChecks.join("") === checkSentence
          ? null
          : `Check mark altered: "${a.claimChecks.join("")}" != "${checkSentence}"`,
    },
    {
      name: "footnote",
      pieceName: "Footnote",
      build: (_y, b, _doc, a) => {
        const p = new Y.XmlElement("paragraph");
        p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        const t1 = new Y.XmlText();
        t1.insert(0, "Outer pier gauge reading");
        const t2 = new Y.XmlText();
        t2.insert(0, " stayed steady.");
        p.insert(0, [t1, makeFootnote("Measured at outer pier."), t2]);
        b.push(wrapAnchors(a, [p]));
      },
      pickTarget: (md) => findLineMatching(md, /Outer pier gauge reading/),
      colAText: (line) => line.replace("steady", "level"),
      colBText: () => "Harbour readings remained within normal limits.",
      hasPiece: (s) => s.footnotes.includes("Measured at outer pier."),
      verifyPieceIntact: (b, a) =>
        JSON.stringify(a.footnotes) === JSON.stringify(b.footnotes)
          ? null
          : `Footnote changed: before=${JSON.stringify(b.footnotes)} after=${JSON.stringify(a.footnotes)}`,
    },
    {
      name: "comment",
      pieceName: "Comment",
      build: (y, b, _doc, a) => {
        const commentId = randomUUID();
        y.getMap(MIND_COMMENTS_FIELD).set(commentId, {
          id: commentId,
          author: "Reviewer",
          createdAt: "2026-12-08T12:00:00.000Z",
          text: "Verify berth depth",
          resolvedAt: null,
          replies: [],
        });
        const p = new Y.XmlElement("paragraph");
        p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        const t = new Y.XmlText();
        const s = "Harbour berth traffic rose sharply today.";
        t.insert(0, s);
        const at = s.indexOf("berth");
        t.format(at, "berth".length, { [markKeyOf(COMMENT_MARK, commentId)]: { id: commentId } });
        p.insert(0, [t]);
        b.push(wrapAnchors(a, [p]));
      },
      pickTarget: (md) => findLineMatching(md, /Harbour berth traffic/),
      colAText: (line) => line.replace("today", "yesterday"),
      colBText: () => "Vessel arrivals increased across the port.",
      hasPiece: (s) => s.comments.join("").includes("berth"),
      verifyPieceIntact: (b, a) =>
        a.comments.join("") === b.comments.join("") &&
        JSON.stringify(a.commentMapIds) === JSON.stringify(b.commentMapIds)
          ? null
          : `Comment altered: marks="${b.comments.join("")}"->"${a.comments.join("")}" map=${b.commentMapIds.length}->${a.commentMapIds.length}`,
    },
    {
      name: "document-chip",
      pieceName: "Document chip",
      build: (_y, b, doc, a) => {
        const p = new Y.XmlElement("paragraph");
        p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        const t1 = new Y.XmlText();
        t1.insert(0, "Review ");
        const t2 = new Y.XmlText();
        t2.insert(0, " before Monday.");
        p.insert(0, [t1, makeChip(doc), t2]);
        b.push(wrapAnchors(a, [p]));
      },
      pickTarget: (md) => findLineMatching(md, /before Monday/),
      colAText: (line) => line.replace("Monday", "Tuesday"),
      colBText: () => "Complete the harbour inspection before Friday.",
      hasPiece: (s) => s.chips.length >= 1,
      verifyPieceIntact: (b, a) =>
        JSON.stringify(a.chips) === JSON.stringify(b.chips)
          ? null
          : `Document chip changed: before=${JSON.stringify(b.chips)} after=${JSON.stringify(a.chips)}`,
    },
    {
      name: "calculated-number",
      pieceName: "Calculated number",
      build: (_y, b, doc, a) => {
        const p = new Y.XmlElement("paragraph");
        p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        const t1 = new Y.XmlText();
        t1.insert(0, "Annual tide budget ");
        const t2 = new Y.XmlText();
        t2.insert(0, " holds steady.");
        p.insert(0, [t1, makeFigure(doc), t2]);
        b.push(wrapAnchors(a, [p]));
      },
      pickTarget: (md) => findLineMatching(md, /Annual tide budget/),
      colAText: (line) => line.replace("steady", "firm"),
      colBText: () => "Harbour maintenance costs stayed within forecast.",
      hasPiece: (s) => s.figures.includes("$4,800"),
      verifyPieceIntact: (b, a) =>
        JSON.stringify(a.figures) === JSON.stringify(b.figures)
          ? null
          : `Calculated figure changed: before=${JSON.stringify(b.figures)} after=${JSON.stringify(a.figures)}`,
    },
    {
      name: "picture-caption",
      pieceName: "Picture caption",
      build: (_y, b, _doc, a) => {
        b.push(wrapAnchors(a, [makePicture("Outer pier channel diagram")]));
      },
      pickTarget: (md) => findLineMatching(md, /Outer pier channel diagram|\(picture/),
      colAText: () => `![Updated pier channel diagram](${TINY_PNG_2})`,
      colBText: () => "Plain replacement text without picture.",
      hasPiece: (s) => s.pictures.length >= 1,
    },
    {
      name: "chart",
      pieceName: "Chart",
      build: (_y, b, _doc, a) => {
        const tbl = new Y.XmlElement("table");
        tbl.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        tbl.insert(0, [
          makeRow([makeCell("Period", { header: true }), makeCell("Volume", { header: true })]),
          makeRow([makeCell("Q1"), makeCell("120")]),
        ]);
        b.push(wrapAnchors(a, [tbl, makeChart("Quarterly Throughput Chart")]));
      },
      pickTarget: (md) => findLineMatching(md, /Quarterly Throughput Chart|\(chart/),
      colAText: () => '```chart\n{"kind":"line","title":"Quarterly Throughput Chart"}\n```',
      colBText: () => "Summary prose replacing the chart block.",
      hasPiece: (s) => s.charts.length >= 1,
    },
    {
      name: "word-block",
      pieceName: "Kept Word block",
      build: (_y, b, _doc, a) => {
        const wb = new Y.XmlElement(WORD_BLOCK_NODE);
        wb.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        wb.setAttribute("kind", "sdt");
        wb.setAttribute("label", "Word Box");
        wb.setAttribute("text", "Kept Word field content");
        wb.setAttribute("source", "word-pkg-1");
        b.push(
          wrapAnchors(a, [
            makeParagraph("Lead sentence right before Word box."),
            wb,
            makeParagraph("Trailing sentence right after Word box."),
          ]),
        );
      },
      pickTarget: (md) => findLineMatching(md, /Lead sentence right before Word box/),
      colAText: (line) => line.replace("before", "above"),
      colBText: () => "Rewritten lead paragraph beside the kept Word box.",
      hasPiece: (s) => s.wordBlocks.length >= 1,
      verifyPieceIntact: (b, a) =>
        JSON.stringify(a.wordBlocks) === JSON.stringify(b.wordBlocks)
          ? null
          : `Word block altered: before=${JSON.stringify(b.wordBlocks)} after=${JSON.stringify(a.wordBlocks)}`,
    },
    {
      name: "word-change",
      pieceName: "Word tracked change",
      build: (y, b, _doc, a) => {
        const id = `${WORD_CHANGE_ID}${randomUUID()}`;
        const request = `req-${randomUUID()}`;
        y.getMap(MIND_PROPOSAL_REQUESTS_FIELD).set(request, {
          source: "word-change",
          author: "Reviewer",
          date: "2026-12-08T12:00:00.000Z",
        });
        const ref = { id, request, target: recordedTarget("old_berth") };
        const p = new Y.XmlElement("paragraph");
        p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        const t = new Y.XmlText();
        t.insert(0, "Tracked ", { [WORD_RUN_MARK]: { color: "#1d4ed8" } });
        t.insert("Tracked ".length, "old_berth", { [markKeyOf(PROPOSAL_DELETE_MARK, id)]: ref });
        t.insert("Tracked old_berth".length, "new_berth", {
          [markKeyOf(PROPOSAL_INSERT_MARK, id)]: ref,
        });
        t.insert("Tracked old_berthnew_berth".length, " opens Monday.");
        p.insert(0, [t]);
        b.push(wrapAnchors(a, [p]));
      },
      pickTarget: (md) => findLineMatching(md, /Tracked/),
      colAText: (line) => line.replace("Monday", "Tuesday"),
      colBText: () => "Unrelated replacement sentence for the Word line.",
      hasPiece: (s) => s.wordRunCount > 0 || s.text.includes("old_berth"),
      verifyPieceIntact: (b, a) =>
        a.wordRunCount >= b.wordRunCount
          ? null
          : `wordRun lost (${b.wordRunCount} -> ${a.wordRunCount})`,
    },
    {
      name: "nested-list",
      pieceName: "Nested list subitem",
      build: (_y, b, _doc, a) => {
        const outer = new Y.XmlElement("bulletList");
        outer.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        const item = new Y.XmlElement("listItem");
        const p = makeParagraph("Parent berth item opens Monday.");
        const inner = new Y.XmlElement("bulletList");
        inner.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        const subItem = new Y.XmlElement("listItem");
        subItem.insert(0, [makeParagraph("Nested tide subitem stays intact.")]);
        inner.insert(0, [subItem]);
        item.insert(0, [p, inner]);
        outer.insert(0, [item]);
        b.push(wrapAnchors(a, [outer]));
      },
      pickTarget: (md) => findLineMatching(md, /Parent berth item/),
      colAText: (line) => line.replace("Monday", "Tuesday"),
      colBText: () => "Replacement parent line without mentioning child.",
      hasPiece: (s) => s.text.includes("Nested tide subitem stays intact."),
      verifyPieceIntact: (_b, a) =>
        a.text.includes("Nested tide subitem stays intact.")
          ? null
          : "Nested child list item disappeared when parent was edited",
    },
    {
      name: "merged-cell-rich",
      pieceName: "Rich content in merged cell",
      build: (y, b, doc, a) => {
        const commentId = randomUUID();
        y.getMap(MIND_COMMENTS_FIELD).set(commentId, {
          id: commentId,
          author: "Reviewer",
          createdAt: "2026-12-08T12:00:00.000Z",
          text: "Merged cell note",
          resolvedAt: null,
          replies: [],
        });
        const t = new Y.XmlText();
        t.insert(0, "Merged cell peak early ");
        t.format(0, "Merged".length, { [markKeyOf(COMMENT_MARK, commentId)]: { id: commentId } });
        const tbl = new Y.XmlElement("table");
        tbl.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        tbl.insert(0, [
          makeRow([
            makeCell("", {
              header: true,
              colspan: 2,
              nodes: [t, makeCite(doc), makeFootnote("Merged footnote.")],
            }),
          ]),
          makeRow([makeCell("Left"), makeCell("Right")]),
        ]);
        b.push(wrapAnchors(a, [tbl]));
      },
      pickTarget: (md) => findLineMatching(md, /Merged cell peak/),
      colAText: (line) => line.replace("early", "promptly"),
      colBText: () => "Plain merged header without citation or footnote.",
      hasPiece: (s) => s.citations.length >= 1 && s.footnotes.includes("Merged footnote."),
      verifyPieceIntact: (b, a) =>
        a.citations.length === b.citations.length &&
        JSON.stringify(a.footnotes) === JSON.stringify(b.footnotes) &&
        a.comments.join("") === b.comments.join("")
          ? null
          : `Merged cell rich content altered: cites=${b.citations.length}->${a.citations.length} fn=${b.footnotes.length}->${a.footnotes.length} cmt="${b.comments.join("")}"->"${a.comments.join("")}"`,
    },
    {
      name: "table-cell-rich",
      pieceName: "Rich content in table cell",
      build: (y, b, doc, a) => {
        const commentId = randomUUID();
        y.getMap(MIND_COMMENTS_FIELD).set(commentId, {
          id: commentId,
          author: "Reviewer",
          createdAt: "2026-12-08T12:00:00.000Z",
          text: "Cell comment",
          resolvedAt: null,
          replies: [],
        });
        const t = new Y.XmlText();
        t.insert(0, "Cell tide value ");
        t.format(0, "Cell".length, { [markKeyOf(COMMENT_MARK, commentId)]: { id: commentId } });
        const t2 = new Y.XmlText();
        t2.insert(0, " steady ");
        const tbl = new Y.XmlElement("table");
        tbl.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        tbl.insert(0, [
          makeRow([makeCell("Metric", { header: true }), makeCell("Detail", { header: true })]),
          makeRow([
            makeCell("Tide"),
            makeCell("", {
              nodes: [
                t,
                makeFigure(doc),
                t2,
                makeCite(doc),
                makeChip(doc),
                makeFootnote("Cell note."),
              ],
            }),
          ]),
        ]);
        b.push(wrapAnchors(a, [tbl]));
      },
      pickTarget: (md) => findLineMatching(md, /Cell tide value/),
      colAText: (line) => line.replace("steady", "firm"),
      colBText: () => "Plain cell text replacing rich pieces.",
      hasPiece: (s) => s.citations.length >= 1 && s.figures.length >= 1 && s.footnotes.length >= 1,
      verifyPieceIntact: (b, a) =>
        a.citations.length === b.citations.length &&
        a.figures.length === b.figures.length &&
        a.chips.length === b.chips.length &&
        JSON.stringify(a.footnotes) === JSON.stringify(b.footnotes) &&
        a.comments.join("") === b.comments.join("")
          ? null
          : `Table cell rich pieces altered: cites=${b.citations.length}->${a.citations.length} figs=${b.figures.length}->${a.figures.length} chips=${b.chips.length}->${a.chips.length} fn=${b.footnotes.length}->${a.footnotes.length} cmt="${b.comments.join("")}"->"${a.comments.join("")}"`,
    },
    // Waiting Proposal rows created through `propose_changes` itself (genuine recordedTarget!).
    {
      name: "prop-words",
      pieceName: "Waiting word change",
      build: (_y, b) => {
        b.push([makeParagraph("Short harbour draft sentence opens Monday.")]);
      },
      setupWaiting: async (agent, mindId) => {
        const n = await readNamed(agent, mindId);
        const t = findLineMatching(n.markdown, /Short harbour draft/);
        if (!t) throw new Error("missing prop-words target");
        // Rewrite >50% so it waits held, while keeping "Monday." so it's word-level diff.
        const r = await propose(agent, mindId, n.version, [
          { paragraph: t.para, text: "Revised port schedule officially opens Monday." },
        ]);
        if (r.structuredContent?.status !== "waiting") {
          throw new Error(`Expected waiting prop-words, got ${JSON.stringify(r)}`);
        }
      },
      pickTarget: (md) => findLineMatching(md, /Short harbour|Revised port/),
      colAText: (line) => line.replace("Monday", "Tuesday"),
      colBText: () => "Completely different replacement sentence.",
      hasPiece: (s) => s.pendingCount >= 1 || s.text.includes("Revised port"),
    },
    {
      name: "prop-rewrite-hidden",
      pieceName: "Waiting collapsed rewrite",
      build: (_y, b) => {
        b.push([makeParagraph("Original old harbour draft text.")]);
      },
      setupWaiting: async (agent, mindId) => {
        const n = await readNamed(agent, mindId);
        const t = findLineMatching(n.markdown, /Original old harbour/);
        if (!t) throw new Error("missing prop-rewrite-hidden target");
        const r = await propose(agent, mindId, n.version, [
          { paragraph: t.para, text: "Fresh autumn ferry timetable published." },
        ]);
        if (r.structuredContent?.status !== "waiting") {
          throw new Error(`Expected waiting rewrite, got ${JSON.stringify(r)}`);
        }
      },
      pickTarget: (md) => findLineMatching(md, /Original old|Fresh autumn/),
      colAText: (line) => `${line} Confirmed.`,
      colBText: () => "Third totally distinct sentence here.",
      hasPiece: (s) => s.pendingCount >= 1 || s.text.includes("Original old"),
    },
    {
      name: "prop-rewrite-shown",
      pieceName: "Waiting expanded rewrite",
      build: (_y, b) => {
        b.push([makeParagraph("Original expanded harbour draft text.")]);
      },
      setupWaiting: async (agent, mindId, editor) => {
        const n = await readNamed(agent, mindId);
        const t = findLineMatching(n.markdown, /Original expanded/);
        if (!t) throw new Error("missing prop-rewrite-shown target");
        const r = await propose(agent, mindId, n.version, [
          { paragraph: t.para, text: "Expanded autumn ferry timetable published." },
        ]);
        if (r.structuredContent?.status !== "waiting") {
          throw new Error(`Expected waiting rewrite-shown, got ${JSON.stringify(r)}`);
        }
        // Toggle original open in the editor's ProposalRewrites state.
        const rwState = proposalRewritesKey.getState(editor.state);
        if (rwState) {
          editor.view.dispatch(editor.state.tr.setMeta(proposalRewritesKey, { toggle: "all" }));
        }
      },
      pickTarget: (md) => findLineMatching(md, /Original expanded|Expanded autumn/),
      colAText: (line) => `${line} Confirmed.`,
      colBText: () => "Third distinct expanded replacement sentence.",
      hasPiece: (s) => s.pendingCount >= 1 || s.text.includes("Original expanded"),
    },
    {
      name: "prop-block-added",
      pieceName: "Waiting added paragraph",
      build: (_y, b) => {
        b.push([makeParagraph("Single short anchor.")]);
      },
      setupWaiting: async (agent, mindId) => {
        const n = await readNamed(agent, mindId);
        const t = findLineMatching(n.markdown, /Single short anchor/);
        if (!t) throw new Error("missing prop-block-added target");
        const r = await propose(agent, mindId, n.version, [
          { paragraph: t.para, text: "Rewritten single anchor sentence." },
          { paragraph: `${t.para}+`, text: "Waiting newly added harbour paragraph." },
        ]);
        if (r.structuredContent?.status !== "waiting") {
          throw new Error(`Expected waiting block-added, got ${JSON.stringify(r)}`);
        }
      },
      pickTarget: (md) => findLineMatching(md, /Waiting newly added|Rewritten single|Single short/),
      colAText: (line) => `${line} Extra.`,
      colBText: () => "Replacement for waiting added block.",
      hasPiece: (s) => s.pendingCount >= 1 || s.text.includes("Waiting newly added"),
    },
    {
      name: "prop-block-removed",
      pieceName: "Waiting removed paragraph",
      build: (_y, b) => {
        b.push([makeParagraph("Only paragraph scheduled for removal.")]);
      },
      setupWaiting: async (agent, mindId) => {
        const n = await readNamed(agent, mindId);
        const t = findLineMatching(n.markdown, /scheduled for removal/);
        if (!t) throw new Error("missing prop-block-removed target");
        const r = await propose(agent, mindId, n.version, [{ paragraph: t.para, remove: true }]);
        if (r.structuredContent?.status !== "waiting") {
          throw new Error(`Expected waiting block-removed, got ${JSON.stringify(r)}`);
        }
      },
      pickTarget: (md) => findLineMatching(md, /scheduled for removal/),
      colAText: (line) => `${line} Kept.`,
      colBText: () => "Replacement for removed paragraph.",
      hasPiece: (s) => s.pendingCount >= 1 || s.text.includes("scheduled for removal"),
    },
    {
      name: "prop-table-row-removed",
      pieceName: "Waiting removed table row",
      build: (_y, b) => {
        const tbl = new Y.XmlElement("table");
        tbl.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        tbl.insert(0, [
          makeRow([makeCell("Berth", { header: true }), makeCell("Status", { header: true })]),
          makeRow([makeCell("North"), makeCell("Open")]),
          makeRow([
            makeCell("South terminal freight quay"),
            makeCell("Closed for extended winter dredging and maintenance works"),
          ]),
        ]);
        b.push([tbl]);
      },
      setupWaiting: async (agent, mindId) => {
        const n = await readNamed(agent, mindId);
        const tblLine = findLineMatching(n.markdown, /\(table/);
        if (!tblLine) throw new Error(`missing table: ${n.markdown}`);
        const r = await propose(agent, mindId, n.version, [
          {
            paragraph: tblLine.para,
            text: "| Berth | Status |\n| --- | --- |\n| North | Revised |",
          },
        ]);
        if (r.structuredContent?.status !== "waiting") {
          throw new Error(`Expected waiting table-row-removed, got ${JSON.stringify(r)}`);
        }
      },
      pickTarget: (md) => findLineMatching(md, /North|South|\(table/),
      colAText: (line) => line.replace("Open", "Busy").replace("Revised", "Busy"),
      colBText: () => "Replacement text for waiting table.",
      hasPiece: (s) => s.pendingCount >= 1 || s.text.includes("South"),
    },
    {
      name: "prop-picture-changed",
      pieceName: "Waiting picture change",
      build: (_y, b) => {
        b.push([makePicture("Original harbour map", TINY_PNG)]);
      },
      setupWaiting: async (agent, mindId) => {
        const n = await readNamed(agent, mindId);
        const picLine = findLineMatching(n.markdown, /Original harbour map|\(picture/);
        if (!picLine) throw new Error(`missing picture: ${n.markdown}`);
        const r = await propose(agent, mindId, n.version, [
          { paragraph: picLine.para, text: `![Updated harbour map](${TINY_PNG_2})` },
        ]);
        // Picture replacement may apply or wait depending on Note text; allow either and record if waiting.
        if (r.isError) throw new Error(`setup picture failed: ${r.content?.[0]?.text}`);
      },
      pickTarget: (md) => findLineMatching(md, /harbour map|\(picture/),
      colAText: () => `![Second harbour map](${TINY_PNG})`,
      colBText: () => "Plain text instead of picture.",
      hasPiece: (s) => s.pictures.length >= 1,
    },
  ];
}

describe("Connected AI Note writes matrix (20 content kinds x columns a-g)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  });

  it("checks Rules 1-5, Accept, Refuse, Undo, Redo, and restart across every cell", async () => {
    const { core } = await startAgentsCore(replyingModel());
    const sources = await createSourceFolder();
    const doc = (
      await addAndProcess(core, [await writeSourceFile(sources, "Tides.md", TIDES_TEXT)])
    )[0];
    if (!doc) throw new Error("Failed to add Tides.md");
    const coast = await core.createLibraryGroup({ name: "Coast", description: "Harbour docs" });
    await core.assignDocumentGroup(doc.id, coast.id);
    await core.setAgentsEnabled(true);

    const agentA = await connectLegacyAgent(
      (await core.connectAgent({ name: "AgentA", folderIds: [coast.id], propose: true })).launch,
    );
    const agentB = await connectLegacyAgent(
      (await core.connectAgent({ name: "AgentB", folderIds: [coast.id], propose: true })).launch,
    );

    // Get real passageId via search so Citations & CalculatedFigures match the Library.
    const searchRes = (await agentA.callTool({
      name: "search",
      arguments: { query: "Spring tides 2400" },
    })) as ToolAnswer;
    const passages = (
      searchRes.structuredContent as unknown as { passages?: { passageId: string }[] }
    )?.passages;
    const passageId = passages?.[0]?.passageId ?? "passage-1";
    const docInfo: DocInfo = {
      id: doc.id,
      name: doc.name,
      quote: TIDES_QUOTE,
      contentHash: doc.contentHash,
      passageId,
    };

    const steps: string[] = [];
    core.on("agents.noteChanged", (ev) => {
      if (ev.kind === "changed" && ev.step) steps.push(ev.step);
    });

    const findings: Finding[] = [];
    const appliedDrops: string[] = [];
    const cellTrace: string[] = [];
    let cellsRun = 0;

    const openFixture = async (row: RowDef, withAnchors: boolean) => {
      const mind = await core.createMind({ title: `M-${row.name}`, folderId: coast.id });
      const client = await connectToMind(core, mind.id);
      client.doc.transact(() => {
        client.blocks.delete(0, client.blocks.length);
        row.build(client.doc, client.blocks, docInfo, withAnchors);
      });
      await client.settled();
      const editor = boundEditor(client, [ProposalReview, ProposalRewrites]);
      if (row.setupWaiting) {
        await row.setupWaiting(agentA, mind.id, editor);
        await client.settled();
      }
      return { mindId: mind.id, client, editor };
    };

    const verifyPostWrite = async (
      row: RowDef,
      col: string,
      mindId: string,
      client: MindClient,
      editor: Editor,
      before: Snapshot,
      answer: ToolAnswer,
      stepBefore: number,
      opts: {
        expectPieceIntact?: boolean;
        expectPieceShownOrKept?: boolean;
        userTyped?: string;
      } = {},
    ) => {
      await client.settled();
      const after = snapOf(editor, client);
      const newStep = steps.length > stepBefore ? steps[steps.length - 1] : undefined;

      // Rule 2: Truthful answer.
      if (answer.isError) {
        const msg = answer.content?.[0]?.text ?? "";
        cellTrace.push(`${row.name}|${col}: ERR(${msg.slice(0, 60)})`);
        if (!msg.trim()) {
          findings.push({
            row: row.name,
            col,
            rule: "R2-empty-refusal",
            detail: "Error had no message",
          });
        }
        if (after.canonical !== before.canonical) {
          findings.push({
            row: row.name,
            col,
            rule: "R2-mutated-on-refusal",
            detail: `Tool returned error "${msg.slice(0, 80)}" but Note changed`,
          });
        }
        return;
      }

      const status = answer.structuredContent?.status;
      cellTrace.push(
        `${row.name}|${col}: ${status}(pending=${after.pendingCount}, piece=${row.hasPiece(after)}, refused=${answer.structuredContent?.refused?.length ?? 0}${answer.structuredContent?.kept ? `, kept=${answer.structuredContent.kept.slice(0, 30)}` : ""})`,
      );
      if (status === "waiting" && after.pendingCount === 0) {
        findings.push({
          row: row.name,
          col,
          rule: "R2-waiting-missing",
          detail: "Tool said status=waiting but Note has 0 pending proposals",
        });
      }

      // Rule 3: What the AI reads next matches current visible text.
      const nextRead = await readPlain(agentA, mindId);
      const nextNamed = await readNamed(agentA, mindId);
      if (typeof nextRead !== "string" || typeof nextNamed.markdown !== "string") {
        findings.push({
          row: row.name,
          col,
          rule: "R3-read-failed",
          detail: "read_mind failed after write",
        });
      }
      if (status === "applied" && col === "a" && after.text !== before.text) {
        // Verify read_mind actually reflects the applied change (not stale pre-edit text).
        const probe = after.text
          .split("\n")
          .find(
            (l) =>
              l.length > 8 &&
              !before.text.includes(l) &&
              !(ANCHORS as readonly string[]).includes(l),
          );
        const token = probe?.split(/\s+/).find((w) => w.length >= 6 && !before.text.includes(w));
        if (token && !nextRead.includes(token)) {
          findings.push({
            row: row.name,
            col,
            rule: "R3-read-stale-after-applied",
            detail: `read_mind did not include applied word "${token}"`,
          });
        }
      }

      // Rule 4: Untouched piece intact in col (a) / (d).
      if (opts.expectPieceIntact && row.verifyPieceIntact) {
        const err = row.verifyPieceIntact(before, after);
        if (err) findings.push({ row: row.name, col, rule: "R4-piece-altered", detail: err });
      }

      // Rule 1: In col (b), record whether piece was kept, marked waiting, or removed on applied rewrite.
      if (opts.expectPieceShownOrKept && status === "applied" && !row.hasPiece(after)) {
        // Only flag if this was a waiting-mode test (>50% rewrite) OR if Undo fails to restore it.
        // We log applied-removal behavior separately so we can inspect every row's exact behavior.
        appliedDrops.push(`${row.name} [${col}]: ${row.pieceName} removed on applied rewrite`);
      }

      // Rule 5 / Rule 1: Refuse + Accept (if waiting) or Undo + Redo (if applied).
      if (status === "waiting") {
        // Only test full Refuse/Accept when this wasn't already a pre-existing waiting fixture.
        if (!row.setupWaiting) {
          resolveInEditor(editor, "all", "reject");
          await client.settled();
          const afterRefuse = snapOf(editor, client);
          if (afterRefuse.canonical !== before.canonical) {
            findings.push({
              row: row.name,
              col,
              rule: "R1-refuse-mismatch",
              detail: `Refuse did not restore exact state before (before text="${before.text.slice(0, 80)}", refuse="${afterRefuse.text.slice(0, 80)}", chk=${before.claimChecks.length}/${afterRefuse.claimChecks.length}, cmt=${before.comments.length}/${afterRefuse.comments.length}, chips=${before.chips.length}/${afterRefuse.chips.length})`,
            });
          }
          if (row.verifyPieceIntact) {
            const err = row.verifyPieceIntact(before, afterRefuse);
            if (err)
              findings.push({ row: row.name, col, rule: "R1-refuse-piece-lost", detail: err });
          }
          // Undo Refuse -> Accept -> verify clean post-accept state (no leftover Proposal marks/attrs).
          editor.commands.undo();
          await client.settled();
          const afterUndoRefuse = snapOf(editor, client);
          if (afterUndoRefuse.pendingCount === 0) {
            findings.push({
              row: row.name,
              col,
              rule: "R5-undo-refuse-lost-proposal",
              detail: "Undo of Refuse did not restore pending proposal",
            });
          } else {
            resolveInEditor(editor, "all", "accept");
            await client.settled();
            const afterAccept = snapOf(editor, client);
            if (
              afterAccept.pendingCount !== 0 ||
              afterAccept.proposalMarks !== 0 ||
              afterAccept.proposalAttrs !== 0
            ) {
              findings.push({
                row: row.name,
                col,
                rule: "R1-accept-left-proposals",
                detail: `Accept left pending=${afterAccept.pendingCount} marks=${afterAccept.proposalMarks} attrs=${afterAccept.proposalAttrs}`,
              });
            }
            // Rule 3 after Accept: read_mind reflects accepted state.
            const readAfterAccept = await readPlain(agentA, mindId);
            if (typeof readAfterAccept !== "string") {
              findings.push({
                row: row.name,
                col,
                rule: "R3-read-after-accept",
                detail: "read_mind failed after Accept",
              });
            }
          }
        }
      } else if (status === "applied" && newStep) {
        const undoRes = await core.undoAgentChange(newStep);
        await client.settled();
        const afterUndo = snapOf(editor, client);
        if (undoRes !== "done") {
          findings.push({
            row: row.name,
            col,
            rule: "R5-undo-failed",
            detail: `core.undoAgentChange returned "${undoRes}"`,
          });
        } else {
          if (opts.userTyped && !afterUndo.text.includes(opts.userTyped)) {
            findings.push({
              row: row.name,
              col,
              rule: "R5-undo-lost-user-typing",
              detail: `Undo of AI change removed User typed words "${opts.userTyped}"`,
            });
          } else if (!opts.userTyped && afterUndo.canonical !== before.canonical) {
            findings.push({
              row: row.name,
              col,
              rule: "R5-undo-mismatch",
              detail: `Undo did not restore exact state before (before="${before.text.slice(0, 70)}", undo="${afterUndo.text.slice(0, 70)}", cites=${before.citations.length}/${afterUndo.citations.length}, fn=${before.footnotes.length}/${afterUndo.footnotes.length}, chips=${before.chips.length}/${afterUndo.chips.length}, figs=${before.figures.length}/${afterUndo.figures.length}, chk=${before.claimChecks.length}/${afterUndo.claimChecks.length}, cmt=${before.comments.length}/${afterUndo.comments.length})`,
            });
          }
          const redoRes = await core.redoAgentChange(newStep);
          await client.settled();
          const afterRedo = snapOf(editor, client);
          if (redoRes !== "done" || afterRedo.canonical !== after.canonical) {
            findings.push({
              row: row.name,
              col,
              rule: "R5-redo-mismatch",
              detail: `Redo returned "${redoRes}" or did not restore after state`,
            });
          }
          // Rule 5 extra: User types into the block AFTER an applied AI edit, then undoes the AI edit -> User's typed words MUST stay!
          if (col === "a" && !opts.userTyped && !row.setupWaiting) {
            const postTyped = " USER_POST_EDIT";
            let typedOk = false;
            client.doc.transact(() => {
              const visit = (el: Y.XmlFragment | Y.XmlElement): boolean => {
                for (const ch of el.toArray()) {
                  if (!(ch instanceof Y.XmlElement)) continue;
                  const s = ch.toString();
                  if (ANCHORS.some((a) => s.includes(a))) continue;
                  if (ch.nodeName === "paragraph") {
                    const first = ch.get(0);
                    if (first instanceof Y.XmlText) {
                      first.insert(first.length, postTyped);
                      typedOk = true;
                      return true;
                    }
                  }
                  if (visit(ch)) return true;
                }
                return false;
              };
              visit(client.blocks);
            });
            await client.settled();
            if (typedOk) {
              const undoAfterTyping = await core.undoAgentChange(newStep);
              await client.settled();
              const afterUndoKeep = snapOf(editor, client);
              if (undoAfterTyping === "done" && !afterUndoKeep.text.includes(postTyped)) {
                findings.push({
                  row: row.name,
                  col: "a-undo-after-user-typing",
                  rule: "R5-undo-lost-user-typing",
                  detail: `Undoing AI change removed User words typed afterwards ("${postTyped}")`,
                });
              }
            }
          }
        }
      }
    };

    const rows = buildRows();
    for (const row of rows) {
      const hasPreWaiting = Boolean(row.setupWaiting);

      // Column a: AI changes one word in, or right beside, the piece
      {
        cellsRun++;
        const { mindId, client, editor } = await openFixture(row, !hasPreWaiting);
        const before = snapOf(editor, client);
        const named = await readNamed(agentA, mindId);
        const target = row.pickTarget(named.markdown);
        if (!target) {
          findings.push({
            row: row.name,
            col: "a",
            rule: "R3-unreadable-in-named",
            detail: `Could not locate target in named read:\n${named.markdown}`,
          });
        } else {
          const stepBefore = steps.length;
          const ans = await propose(agentA, mindId, named.version, [
            { paragraph: target.para, text: row.colAText(target.line) },
          ]);
          await verifyPostWrite(row, "a", mindId, client, editor, before, ans, stepBefore, {
            expectPieceIntact: true,
          });
        }
      }

      // Column b (applied path with anchors, AND waiting path without anchors): rewrite omitting piece
      for (const mode of hasPreWaiting
        ? (["waiting"] as const)
        : (["applied", "waiting"] as const)) {
        cellsRun++;
        const col = mode === "applied" ? "b-applied" : "b-waiting";
        const { mindId, client, editor } = await openFixture(row, mode === "applied");
        const before = snapOf(editor, client);
        const named = await readNamed(agentA, mindId);
        const target = row.pickTarget(named.markdown);
        if (!target) {
          findings.push({
            row: row.name,
            col,
            rule: "R3-unreadable-in-named",
            detail: `Could not locate target in named read:\n${named.markdown}`,
          });
        } else {
          const stepBefore = steps.length;
          const ans = await propose(agentA, mindId, named.version, [
            { paragraph: target.para, text: row.colBText(target.line) },
          ]);
          await verifyPostWrite(row, col, mindId, client, editor, before, ans, stepBefore, {
            expectPieceShownOrKept: true,
          });
        }
      }

      // Column c: AI removes the Block
      {
        cellsRun++;
        const { mindId, client, editor } = await openFixture(row, !hasPreWaiting);
        const before = snapOf(editor, client);
        const named = await readNamed(agentA, mindId);
        const target = row.pickTarget(named.markdown);
        if (!target) {
          findings.push({
            row: row.name,
            col: "c",
            rule: "R3-unreadable-in-named",
            detail: `Could not locate target in named read`,
          });
        } else {
          const stepBefore = steps.length;
          const ans = await propose(agentA, mindId, named.version, [
            { paragraph: target.para, remove: true },
          ]);
          await verifyPostWrite(row, "c", mindId, client, editor, before, ans, stepBefore);
        }
      }

      // Column d: AI adds a paragraph before and after it
      {
        cellsRun++;
        const { mindId, client, editor } = await openFixture(row, !hasPreWaiting);
        const before = snapOf(editor, client);
        const named = await readNamed(agentA, mindId);
        const target = row.pickTarget(named.markdown);
        if (!target) {
          findings.push({
            row: row.name,
            col: "d",
            rule: "R3-unreadable-in-named",
            detail: `Could not locate target in named read`,
          });
        } else {
          const topLevel = target.para.split(".")[0] ?? target.para;
          const num = Number(topLevel.slice(1));
          const beforeAnchor = num > 1 ? `¶${num - 1}+` : "¶0+";
          const afterAnchor = `${topLevel}+`;
          const stepBefore = steps.length;
          const ans = await propose(agentA, mindId, named.version, [
            { paragraph: beforeAnchor, text: "Added paragraph before piece." },
            { paragraph: afterAnchor, text: "Added paragraph after piece." },
          ]);
          await verifyPostWrite(row, "d", mindId, client, editor, before, ans, stepBefore, {
            expectPieceIntact: true,
          });
        }
      }

      // Column e: AI changes it a second time while the first change still waits
      {
        cellsRun++;
        const { mindId, client, editor } = await openFixture(row, false);
        const named1 = await readNamed(agentA, mindId);
        const target1 = row.pickTarget(named1.markdown);
        if (target1) {
          // Make first change wait (if row wasn't already waiting).
          if (!hasPreWaiting) {
            await propose(agentA, mindId, named1.version, [
              { paragraph: target1.para, text: row.colBText(target1.line) },
            ]);
            await client.settled();
          }
          const before2 = snapOf(editor, client);
          const named2 = await readNamed(agentA, mindId);
          const target2 = row.pickTarget(named2.markdown) ?? {
            para: target1.para,
            line: row.colBText(target1.line),
          };
          const stepBefore = steps.length;
          const ans2 = await propose(agentA, mindId, named2.version, [
            { paragraph: target2.para, text: "Second AI revision while first waits." },
          ]);
          await verifyPostWrite(row, "e", mindId, client, editor, before2, ans2, stepBefore);
        }
      }

      // Column f: User types in the same Block between AI's read and its write
      {
        cellsRun++;
        const { mindId, client, editor } = await openFixture(row, !hasPreWaiting);
        const named = await readNamed(agentA, mindId);
        const target = row.pickTarget(named.markdown);
        if (target) {
          const typed = " USER_TYPED_BETWEEN";
          // User types in the EXACT target textblock (matching target.line's first plain word).
          const matchWord = target.line
            .replace(/\[[^\]]+\]/g, " ")
            .split(/\s+/)
            .find((w) => w.length >= 4 && /^[A-Za-z]/.test(w));
          let didType = false;
          client.doc.transact(() => {
            const visit = (el: Y.XmlFragment | Y.XmlElement): boolean => {
              for (const ch of el.toArray()) {
                if (!(ch instanceof Y.XmlElement)) continue;
                const s = ch.toString();
                if (ANCHORS.some((a) => s.includes(a))) continue;
                if (ch.nodeName === "paragraph" && (!matchWord || s.includes(matchWord))) {
                  const first = ch.get(0);
                  if (first instanceof Y.XmlText) {
                    first.insert(first.length, typed);
                    didType = true;
                    return true;
                  }
                }
                if (visit(ch)) return true;
              }
              return false;
            };
            visit(client.blocks);
          });
          await client.settled();
          if (didType) {
            const before = snapOf(editor, client);
            const stepBefore = steps.length;
            const ans = await propose(agentA, mindId, named.version, [
              { paragraph: target.para, text: row.colAText(target.line) },
            ]);
            await client.settled();
            const after = snapOf(editor, client);
            // User's typed words must NEVER be silently lost!
            if (!after.text.includes(typed)) {
              findings.push({
                row: row.name,
                col: "f",
                rule: "R1-user-typing-lost",
                detail: `AI write on stale version lost User's typed words "${typed}" (status=${ans.structuredContent?.status ?? "err"})`,
              });
            }
            await verifyPostWrite(row, "f", mindId, client, editor, before, ans, stepBefore, {
              userTyped: typed,
            });
          }
        }
      }

      // Column g: Same Block changed by two conversations (AgentA and AgentB both read, then both write)
      {
        cellsRun++;
        const { mindId, client, editor } = await openFixture(row, !hasPreWaiting);
        const namedA = await readNamed(agentA, mindId);
        const namedB = await readNamed(agentB, mindId);
        const targetA = row.pickTarget(namedA.markdown);
        const targetB = row.pickTarget(namedB.markdown);
        if (targetA && targetB) {
          const ansA = await propose(agentA, mindId, namedA.version, [
            { paragraph: targetA.para, text: row.colAText(targetA.line) },
          ]);
          await client.settled();
          const afterA = snapOf(editor, client);
          const stepBeforeB = steps.length;
          const ansB = await propose(agentB, mindId, namedB.version, [
            { paragraph: targetB.para, text: "Second conversation conflicting edit." },
          ]);
          await client.settled();
          const afterB = snapOf(editor, client);
          if (!ansA.isError && !ansB.isError) {
            findings.push({
              row: row.name,
              col: "g",
              rule: "R2-both-conversations-succeeded-stale",
              detail: `Both AgentA (${ansA.structuredContent?.status}) and stale AgentB (${ansB.structuredContent?.status}) succeeded on the same block!`,
            });
          }
          await verifyPostWrite(row, "g", mindId, client, editor, afterA, ansB, stepBeforeB);
          // Also check restart persistence on a non-error write.
          if (!ansA.isError && row.name === "citation") {
            const liveSnap = afterB;
            await core.closeMind(mindId);
            const reopened = await connectToMind(core, mindId);
            const reopenedEd = boundEditor(reopened, [ProposalReview, ProposalRewrites]);
            const restartSnap = snapOf(reopenedEd, reopened);
            if (restartSnap.canonical !== liveSnap.canonical) {
              findings.push({
                row: row.name,
                col: "restart",
                rule: "R5-restart-mismatch",
                detail: "Reopened Note after closeMind differed from live state",
              });
            }
          }
        }
      }
      // Column g-fresh: AgentA leaves a WAITING change on the Block; AgentB reads fresh v2 and writes to the same Block!
      {
        cellsRun++;
        const { mindId, client, editor } = await openFixture(row, false);
        const namedA = await readNamed(agentA, mindId);
        const targetA = row.pickTarget(namedA.markdown);
        if (targetA) {
          if (!hasPreWaiting) {
            await propose(agentA, mindId, namedA.version, [
              { paragraph: targetA.para, text: row.colBText(targetA.line) },
            ]);
            await client.settled();
          }
          const beforeB = snapOf(editor, client);
          const namedB = await readNamed(agentB, mindId);
          const targetB = row.pickTarget(namedB.markdown) ?? {
            para: targetA.para,
            line: targetA.line,
          };
          const stepBeforeB = steps.length;
          const ansB = await propose(agentB, mindId, namedB.version, [
            { paragraph: targetB.para, text: "AgentB edit while AgentA waits on same block." },
          ]);
          await verifyPostWrite(row, "g-fresh", mindId, client, editor, beforeB, ansB, stepBeforeB);
        }
      }
    }

    expect(cellsRun).toBeGreaterThanOrEqual(150);
    expect(findings).toEqual([]);
  }, 180_000);

  it("probes sharp edge cases: edit inside check-mark/comment, word-atom, inline-image, word-run, document-chip, nested-list waiting", async () => {
    const { core } = await startAgentsCore(replyingModel());
    const sources = await createSourceFolder();
    const doc = (
      await addAndProcess(core, [await writeSourceFile(sources, "Tides.md", TIDES_TEXT)])
    )[0];
    if (!doc) throw new Error("Failed to add Tides.md");
    const coast = await core.createLibraryGroup({ name: "Coast2", description: "Harbour" });
    await core.assignDocumentGroup(doc.id, coast.id);
    await core.setAgentsEnabled(true);
    const agent = await connectLegacyAgent(
      (await core.connectAgent({ name: "ProbeAgent", folderIds: [coast.id], propose: true }))
        .launch,
    );
    const steps: string[] = [];
    core.on("agents.noteChanged", (ev) => {
      if (ev.kind === "changed" && ev.step) steps.push(ev.step);
    });

    const probeFindings: string[] = [];
    const makeNote = async (build: (y: Y.Doc, b: Y.XmlFragment) => void) => {
      const mind = await core.createMind({
        title: `Probe-${randomUUID().slice(0, 6)}`,
        folderId: coast.id,
      });
      const client = await connectToMind(core, mind.id);
      client.doc.transact(() => {
        client.blocks.delete(0, client.blocks.length);
        build(client.doc, client.blocks);
      });
      await client.settled();
      const editor = boundEditor(client, [ProposalReview, ProposalRewrites]);
      return { mindId: mind.id, client, editor };
    };

    // Probe 1: AI changes ONE word INSIDE a checked sentence ("sharply" -> "slowly")
    // Rule 4: a check mark must NEVER be shown on words it did not check!
    {
      const sentence = "Spring tides rise sharply at new moon.";
      const check = {
        id: randomUUID(),
        request: "chk-inside",
        action: "check-against-documents",
        state: "supported",
        text: sentence,
        scope: { folderId: null, widened: false },
        versions: [],
        excluded: [],
        checkedAt: "2026-12-08T12:00:00.000Z",
      };
      const { mindId, client, editor } = await makeNote((_y, b) => {
        const p = new Y.XmlElement("paragraph");
        p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        const t = new Y.XmlText();
        t.insert(0, sentence, { [CLAIM_CHECK_MARK]: check });
        p.insert(0, [t]);
        b.push(wrapAnchors(true, [p]));
      });
      const named = await readNamed(agent, mindId);
      const target = requireLine(named.markdown, /Spring tides rise sharply/);
      const stepBefore = steps.length;
      await propose(agent, mindId, named.version, [
        { paragraph: target.para, text: "Spring tides rise slowly at new moon." },
      ]);
      await client.settled();
      const spans = claimSpans(editor.state.doc, null);
      const shownStates = spans.map((sp) => ({
        sentence: sp.sentence.text,
        shown: claimCheckShown(sp.check, {
          footing: "not-yet-known",
          text: sp.sentence.text,
          versions: null,
          folderId: coast.id,
          scope: null,
        }),
      }));
      if (shownStates.some((s) => s.shown.state === "supported")) {
        probeFindings.push(
          `PROBE 1a: Edited sentence still showed as supported: ${JSON.stringify(shownStates)}`,
        );
      }
      if (steps.length > stepBefore) {
        const lastStep = steps.at(-1);
        if (lastStep) await core.undoAgentChange(lastStep);
        await client.settled();
        const afterUndo = snapOf(editor, client);
        if (afterUndo.claimChecks.join("") !== sentence) {
          probeFindings.push(
            `PROBE 1a UNDO: Undo did not restore check mark ("${afterUndo.claimChecks.join("")}")`,
          );
        }
      }
    }

    // Probe 1b: AI appends a SECOND sentence after a checked sentence (same paragraph)
    {
      const sentence = "Spring tides rise sharply at new moon.";
      const { mindId, client, editor } = await makeNote((_y, b) => {
        const p = new Y.XmlElement("paragraph");
        p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        const t = new Y.XmlText();
        const check = {
          id: randomUUID(),
          state: "supported",
          text: sentence,
          explanation: "Supported by Tides.md",
          checkedAt: "2026-12-08T12:00:00.000Z",
          sources: [{ documentId: doc.id, contentHash: doc.contentHash }],
          scope: { kind: "folder", folderId: coast.id },
        };
        t.insert(0, sentence, { [CLAIM_CHECK_MARK]: check });
        p.insert(0, [t]);
        b.push(wrapAnchors(true, [p]));
      });
      const named = await readNamed(agent, mindId);
      const target = requireLine(named.markdown, /Spring tides rise sharply/);
      await propose(agent, mindId, named.version, [
        { paragraph: target.para, text: `${sentence} Neap tides are calmer.` },
      ]);
      await client.settled();
      const after = snapOf(editor, client);
      const spans = claimSpans(editor.state.doc, null);
      const shownStates = spans.map((sp) => ({
        sentence: sp.sentence.text,
        shown: claimCheckShown(sp.check, {
          footing: "not-yet-known",
          text: sp.sentence.text,
          versions: null,
          folderId: coast.id,
          scope: null,
        }),
      }));
      if (after.claimChecks.join("").includes("Neap tides")) {
        probeFindings.push(
          `PROBE 1b: Appending a second sentence spread CLAIM_CHECK_MARK onto the new unchecked sentence: "${after.claimChecks.join("")}" (shown=${JSON.stringify(shownStates)})`,
        );
      }
      if (shownStates.length !== 1 || shownStates[0]?.shown.state !== "supported") {
        probeFindings.push(
          `PROBE 1b: Untouched checked sentence lost supported state: ${JSON.stringify(shownStates)}`,
        );
      }
    }

    // Probe 1c: AI appends words after a COMMENT_MARK at the end of a paragraph
    {
      const commentId = randomUUID();
      const { mindId, client, editor } = await makeNote((y, b) => {
        y.getMap(MIND_COMMENTS_FIELD).set(commentId, {
          id: commentId,
          author: "Reviewer",
          createdAt: "2026-12-08T12:00:00.000Z",
          text: "Check closing word",
          resolvedAt: null,
          replies: [],
        });
        const p = new Y.XmlElement("paragraph");
        p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        const t = new Y.XmlText();
        t.insert(0, "Harbour berth.");
        t.format(8, 6, { [markKeyOf(COMMENT_MARK, commentId)]: { id: commentId } });
        p.insert(0, [t]);
        b.push(wrapAnchors(true, [p]));
      });
      const named = await readNamed(agent, mindId);
      const target = requireLine(named.markdown, /Harbour berth/);
      await propose(agent, mindId, named.version, [
        { paragraph: target.para, text: "Harbour berth. Closed Tuesday." },
      ]);
      await client.settled();
      const after = snapOf(editor, client);
      if (after.comments.join("").includes("Closed Tuesday")) {
        probeFindings.push(
          `PROBE 1c: Appending after COMMENT_MARK spread comment onto appended sentence: "${after.comments.join("")}"`,
        );
      }
    }

    // Probe 2: AI changes ONE word INSIDE a commented span ("berth" -> "quay")
    {
      const commentId = randomUUID();
      const { mindId, client, editor } = await makeNote((y, b) => {
        y.getMap(MIND_COMMENTS_FIELD).set(commentId, {
          id: commentId,
          author: "Reviewer",
          createdAt: "2026-12-08T12:00:00.000Z",
          text: "Check berth",
          resolvedAt: null,
          replies: [],
        });
        const p = new Y.XmlElement("paragraph");
        p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        const t = new Y.XmlText();
        const s = "Harbour berth traffic rose sharply.";
        t.insert(0, s);
        t.format(s.indexOf("berth"), "berth".length, {
          [markKeyOf(COMMENT_MARK, commentId)]: { id: commentId },
        });
        p.insert(0, [t]);
        b.push(wrapAnchors(true, [p]));
      });
      const before = snapOf(editor, client);
      const named = await readNamed(agent, mindId);
      const target = requireLine(named.markdown, /Harbour berth traffic/);
      const stepBefore = steps.length;
      await propose(agent, mindId, named.version, [
        { paragraph: target.para, text: "Harbour quay traffic rose sharply." },
      ]);
      await client.settled();
      if (steps.length > stepBefore) {
        const lastStep = steps.at(-1);
        if (lastStep) await core.undoAgentChange(lastStep);
        await client.settled();
        const afterUndo = snapOf(editor, client);
        if (afterUndo.canonical !== before.canonical) {
          probeFindings.push(
            `PROBE 2 UNDO: Undo after editing commented word did not restore comment ("${afterUndo.comments.join("")}")`,
          );
        }
      }
    }

    // Probe 3: Paragraph with WORD_ATOM_NODE (field, kind="field") — AI changes one word beside it!
    {
      const { mindId, client, editor } = await makeNote((_y, b) => {
        const p = new Y.XmlElement("paragraph");
        p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        const t1 = new Y.XmlText();
        t1.insert(0, "Section ");
        const atom = new Y.XmlElement(WORD_ATOM_NODE);
        atom.setAttribute("kind", "field");
        atom.setAttribute("label", "Field");
        atom.setAttribute("text", "REF_SECTION_4");
        atom.setAttribute("source", "word-atom-1");
        const t2 = new Y.XmlText();
        t2.insert(0, " opens Monday.");
        p.insert(0, [t1, atom, t2]);
        b.push(wrapAnchors(true, [p]));
      });
      const before = snapOf(editor, client);
      const named = await readNamed(agent, mindId);
      const target = findLineMatching(named.markdown, /opens Monday/);
      if (!target) {
        probeFindings.push(`PROBE 3: Could not find word-atom paragraph in named read`);
      } else {
        await propose(agent, mindId, named.version, [
          { paragraph: target.para, text: target.line.replace("Monday", "Tuesday") },
        ]);
        await client.settled();
        const after = snapOf(editor, client);
        if ((after.nodeCounts[WORD_ATOM_NODE] ?? 0) < (before.nodeCounts[WORD_ATOM_NODE] ?? 0)) {
          probeFindings.push(
            `PROBE 3: Changing one word beside WORD_ATOM_NODE silently DROPPED the Word atom! (${before.nodeCounts[WORD_ATOM_NODE]} -> ${after.nodeCounts[WORD_ATOM_NODE]})`,
          );
        }
      }
    }

    // Probe 4: Paragraph with inline Word IMAGE_NODE — AI changes one word beside it!
    {
      const { mindId, client, editor } = await makeNote((_y, b) => {
        const p = new Y.XmlElement("paragraph");
        p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        const t1 = new Y.XmlText();
        t1.insert(0, "Inline figure ");
        const img = new Y.XmlElement(IMAGE_NODE);
        img.setAttribute("src", TINY_PNG);
        img.setAttribute("alt", "Pier badge");
        img.setAttribute("source", "word-img-1");
        const t2 = new Y.XmlText();
        t2.insert(0, " opens Monday.");
        p.insert(0, [t1, img, t2]);
        b.push(wrapAnchors(true, [p]));
      });
      const before = snapOf(editor, client);
      const named = await readNamed(agent, mindId);
      const target = findLineMatching(named.markdown, /opens Monday/);
      if (!target) {
        probeFindings.push("PROBE 4: Could not find inline-image paragraph in named read");
      } else {
        await propose(agent, mindId, named.version, [
          { paragraph: target.para, text: target.line.replace("Monday", "Tuesday") },
        ]);
        await client.settled();
        const after = snapOf(editor, client);
        if ((after.nodeCounts[IMAGE_NODE] ?? 0) < (before.nodeCounts[IMAGE_NODE] ?? 0)) {
          probeFindings.push(
            `PROBE 4: Changing one word beside inline IMAGE_NODE silently DROPPED the image! (${before.nodeCounts[IMAGE_NODE]} -> ${after.nodeCounts[IMAGE_NODE]})`,
          );
        }
      }
    }

    // Probe 5: Paragraph with WORD_RUN_MARK (no waiting change) — AI changes one word beside it!
    {
      const { mindId, client, editor } = await makeNote((_y, b) => {
        const p = new Y.XmlElement("paragraph");
        p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        const t = new Y.XmlText();
        t.insert(0, "Styled Word heading ", {
          [WORD_RUN_MARK]: { color: "#1d4ed8", font: "Georgia" },
        });
        t.insert("Styled Word heading ".length, "opens Monday.", { [WORD_RUN_MARK]: null });
        p.insert(0, [t]);
        b.push(wrapAnchors(true, [p]));
      });
      const before = snapOf(editor, client);
      const named = await readNamed(agent, mindId);
      const target = requireLine(named.markdown, /Styled Word heading/);
      await propose(agent, mindId, named.version, [
        { paragraph: target.para, text: target.line.replace("Monday", "Tuesday") },
      ]);
      await client.settled();
      const after = snapOf(editor, client);
      if (after.wordRunCount < before.wordRunCount) {
        probeFindings.push(
          `PROBE 5: Changing a word beside WORD_RUN_MARK dropped wordRun (${before.wordRunCount} -> ${after.wordRunCount})`,
        );
      }
    }

    // Probe 6: Paragraph with DOCUMENT_CHIP_NODE where the AI rewrites the whole paragraph omitting the chip (b-waiting) AND Accept/Refuse, AND col a when chip name appears in plain text too!
    {
      const { mindId, client, editor } = await makeNote((_y, b) => {
        const p = new Y.XmlElement("paragraph");
        p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        const t1 = new Y.XmlText();
        t1.insert(0, "Compare Tides notes with ");
        const chip = new Y.XmlElement(DOCUMENT_CHIP_NODE);
        chip.setAttribute("documentId", doc.id);
        chip.setAttribute("name", doc.name);
        const t2 = new Y.XmlText();
        t2.insert(0, " before Monday.");
        p.insert(0, [t1, chip, t2]);
        b.push(wrapAnchors(true, [p]));
      });
      const before = snapOf(editor, client);
      const named = await readNamed(agent, mindId);
      const target = requireLine(named.markdown, /Compare Tides notes/);
      await propose(agent, mindId, named.version, [
        { paragraph: target.para, text: target.line.replace("Monday", "Tuesday") },
      ]);
      await client.settled();
      const after = snapOf(editor, client);
      if (after.chips.length !== before.chips.length) {
        probeFindings.push(
          `PROBE 6: Document chip lost when plain text also contained chip name! (${before.chips.length} -> ${after.chips.length})`,
        );
      }
    }

    // Probe 7: Nested list >50% waiting rewrite of parent item AND removing parent item with child!
    {
      const { mindId, client, editor } = await makeNote((_y, b) => {
        const outer = new Y.XmlElement("bulletList");
        outer.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        const item = new Y.XmlElement("listItem");
        const p = makeParagraph(
          "Long parent berth item describing the entire autumn harbour operating schedule in detail.",
        );
        const inner = new Y.XmlElement("bulletList");
        inner.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        const subItem = new Y.XmlElement("listItem");
        subItem.insert(0, [makeParagraph("Tiny child.")]);
        inner.insert(0, [subItem]);
        item.insert(0, [p, inner]);
        outer.insert(0, [item]);
        b.push([outer]);
      });
      const before = snapOf(editor, client);
      const named = await readNamed(agent, mindId);
      const target = requireLine(named.markdown, /Long parent berth/);
      const ans = await propose(agent, mindId, named.version, [
        { paragraph: target.para, text: "Completely rewritten short parent item." },
      ]);
      await client.settled();
      const after = snapOf(editor, client);
      if (!after.text.includes("Tiny child.")) {
        probeFindings.push("PROBE 7: Waiting rewrite of parent list item dropped nested child!");
      }
      if (ans.structuredContent?.status === "waiting") {
        resolveInEditor(editor, "all", "reject");
        await client.settled();
        const refused = snapOf(editor, client);
        if (refused.canonical !== before.canonical) {
          probeFindings.push(
            `PROBE 7 REFUSE: Refuse did not restore nested list (${refused.text})`,
          );
        }
      }
    }

    // Probe 8: Word floating picture atom (WORD_ATOM_NODE kind="picture") — AI changes word beside it AND rewrites omitting it!
    {
      const { mindId, client, editor } = await makeNote((_y, b) => {
        const p = new Y.XmlElement("paragraph");
        p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        const t1 = new Y.XmlText();
        t1.insert(0, "Floating chart ");
        const atom = new Y.XmlElement(WORD_ATOM_NODE);
        atom.setAttribute("kind", "picture");
        atom.setAttribute("label", "Floating Map");
        atom.setAttribute("text", "Floating Map");
        atom.setAttribute("source", "word-float-1");
        const t2 = new Y.XmlText();
        t2.insert(0, " opens Monday.");
        p.insert(0, [t1, atom, t2]);
        b.push(wrapAnchors(true, [p]));
      });
      const before = snapOf(editor, client);
      const named = await readNamed(agent, mindId);
      const target = requireLine(named.markdown, /Floating chart/);
      await propose(agent, mindId, named.version, [
        { paragraph: target.para, text: target.line.replace("Monday", "Tuesday") },
      ]);
      await client.settled();
      const after = snapOf(editor, client);
      if ((after.nodeCounts[WORD_ATOM_NODE] ?? 0) < (before.nodeCounts[WORD_ATOM_NODE] ?? 0)) {
        probeFindings.push(
          `PROBE 8: Changing word beside floating picture WORD_ATOM_NODE dropped it! (${before.nodeCounts[WORD_ATOM_NODE]} -> ${after.nodeCounts[WORD_ATOM_NODE]})`,
        );
      }
    }

    // Probe 9: PAGE_BREAK_NODE inside a paragraph — AI edits one word beside it!
    {
      const { mindId, client, editor } = await makeNote((_y, b) => {
        const p = new Y.XmlElement("paragraph");
        p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        const t1 = new Y.XmlText();
        t1.insert(0, "Chapter ends ");
        const brk = new Y.XmlElement(PAGE_BREAK_NODE);
        const t2 = new Y.XmlText();
        t2.insert(0, " on Monday.");
        p.insert(0, [t1, brk, t2]);
        b.push(wrapAnchors(true, [p]));
      });
      const before = snapOf(editor, client);
      const named = await readNamed(agent, mindId);
      const target = requireLine(named.markdown, /Chapter ends/);
      await propose(agent, mindId, named.version, [
        { paragraph: target.para, text: target.line.replace("Monday", "Tuesday") },
      ]);
      await client.settled();
      const after = snapOf(editor, client);
      if ((after.nodeCounts[PAGE_BREAK_NODE] ?? 0) < (before.nodeCounts[PAGE_BREAK_NODE] ?? 0)) {
        probeFindings.push(
          `PROBE 9: Changing one word beside PAGE_BREAK_NODE silently DROPPED the page break! (${before.nodeCounts[PAGE_BREAK_NODE]} -> ${after.nodeCounts[PAGE_BREAK_NODE]})`,
        );
      }
    }

    // Probe 10: WORD_ATOM_NODE of invisible/other kinds (bookmark, comment, equation, deletion)
    for (const spec of [
      { kind: "bookmark", label: "", text: "", info: { name: "bm_harbour" } },
      { kind: "comment", label: "Word comment", text: "", info: { author: "Alice" } },
      { kind: "equation", label: "Equation", text: "E=mc^2" },
      { kind: "deletion", label: "old deleted text", text: "" },
    ] as const) {
      const { mindId, client, editor } = await makeNote((_y, b) => {
        const p = new Y.XmlElement("paragraph");
        p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        const t1 = new Y.XmlText();
        t1.insert(0, "Notice ");
        const atom = new Y.XmlElement(WORD_ATOM_NODE);
        atom.setAttribute("kind", spec.kind);
        atom.setAttribute("label", spec.label);
        atom.setAttribute("text", spec.text);
        atom.setAttribute("source", `word-${spec.kind}-1`);
        if ("info" in spec && spec.info) atom.setAttribute("info", spec.info as unknown as string);
        const t2 = new Y.XmlText();
        t2.insert(0, " opens Monday.");
        p.insert(0, [t1, atom, t2]);
        b.push(wrapAnchors(true, [p]));
      });
      const before = snapOf(editor, client);
      const named = await readNamed(agent, mindId);
      const target = requireLine(named.markdown, /opens Monday/);
      await propose(agent, mindId, named.version, [
        { paragraph: target.para, text: target.line.replace("Monday", "Tuesday") },
      ]);
      await client.settled();
      const after = snapOf(editor, client);
      if ((after.nodeCounts[WORD_ATOM_NODE] ?? 0) < (before.nodeCounts[WORD_ATOM_NODE] ?? 0)) {
        probeFindings.push(
          `PROBE 10 (${spec.kind}): Changing one word beside WORD_ATOM_NODE(${spec.kind}) silently DROPPED it!`,
        );
      }
    }

    // Probe 11: holdsOtherBlocks (turn paragraph into heading `## ...`) on paragraph holding:
    // (a) COMMENT_MARK, (b) DOCUMENT_CHIP_NODE, (c) inline IMAGE_NODE, (d) WORD_ATOM_NODE
    {
      // 11a: COMMENT_MARK
      const commentId = randomUUID();
      const { mindId, client, editor } = await makeNote((y, b) => {
        y.getMap(MIND_COMMENTS_FIELD).set(commentId, {
          id: commentId,
          author: "Reviewer",
          createdAt: "2026-12-08T12:00:00.000Z",
          text: "Keep this heading comment",
          resolvedAt: null,
          replies: [],
        });
        const p = new Y.XmlElement("paragraph");
        p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        const t = new Y.XmlText();
        t.insert(0, "Harbour berth opens Monday.");
        t.format(8, 5, { [markKeyOf(COMMENT_MARK, commentId)]: { id: commentId } });
        p.insert(0, [t]);
        b.push(wrapAnchors(true, [p]));
      });
      const named = await readNamed(agent, mindId);
      const target = requireLine(named.markdown, /Harbour berth/);
      await propose(agent, mindId, named.version, [
        { paragraph: target.para, text: "## Harbour berth opens Tuesday." },
      ]);
      await client.settled();
      const after = snapOf(editor, client);
      if (after.comments.length === 0) {
        probeFindings.push("PROBE 11a: Turning paragraph into heading DROPPED its COMMENT_MARK!");
      }
    }
    {
      // 11b: DOCUMENT_CHIP_NODE
      const { mindId, client, editor } = await makeNote((_y, b) => {
        const p = new Y.XmlElement("paragraph");
        p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        const t1 = new Y.XmlText();
        t1.insert(0, "Report ");
        const chip = new Y.XmlElement(DOCUMENT_CHIP_NODE);
        chip.setAttribute("documentId", doc.id);
        chip.setAttribute("name", doc.name);
        const t2 = new Y.XmlText();
        t2.insert(0, " opens Monday.");
        p.insert(0, [t1, chip, t2]);
        b.push(wrapAnchors(true, [p]));
      });
      const named = await readNamed(agent, mindId);
      const target = requireLine(named.markdown, /opens Monday/);
      await propose(agent, mindId, named.version, [
        { paragraph: target.para, text: `## ${target.line.replace("Monday", "Tuesday")}` },
      ]);
      await client.settled();
      const after = snapOf(editor, client);
      if (after.chips.length === 0) {
        probeFindings.push(
          "PROBE 11b: Turning paragraph into heading DROPPED its DOCUMENT_CHIP_NODE!",
        );
      }
    }
    {
      // 11c: inline IMAGE_NODE
      const { mindId, client, editor } = await makeNote((_y, b) => {
        const p = new Y.XmlElement("paragraph");
        p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        const t1 = new Y.XmlText();
        t1.insert(0, "Figure ");
        const img = new Y.XmlElement(IMAGE_NODE);
        img.setAttribute("src", TINY_PNG);
        img.setAttribute("alt", "Pier badge");
        img.setAttribute("source", "word-img-1");
        const t2 = new Y.XmlText();
        t2.insert(0, " opens Monday.");
        p.insert(0, [t1, img, t2]);
        b.push(wrapAnchors(true, [p]));
      });
      const named = await readNamed(agent, mindId);
      const target = requireLine(named.markdown, /opens Monday/);
      const ans = await propose(agent, mindId, named.version, [
        { paragraph: target.para, text: `## Figure opens Tuesday.` },
      ]);
      await client.settled();
      const after = snapOf(editor, client);
      if (!ans.isError && (after.nodeCounts[IMAGE_NODE] ?? 0) === 0) {
        probeFindings.push(
          "PROBE 11c: Turning paragraph into heading DROPPED its inline IMAGE_NODE!",
        );
      }
    }
    {
      // 11d: WORD_ATOM_NODE (field)
      const { mindId, client, editor } = await makeNote((_y, b) => {
        const p = new Y.XmlElement("paragraph");
        p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        const t1 = new Y.XmlText();
        t1.insert(0, "Section ");
        const atom = new Y.XmlElement(WORD_ATOM_NODE);
        atom.setAttribute("kind", "field");
        atom.setAttribute("label", "Field");
        atom.setAttribute("text", "REF_SECTION_4");
        atom.setAttribute("source", "word-atom-1");
        const t2 = new Y.XmlText();
        t2.insert(0, " opens Monday.");
        p.insert(0, [t1, atom, t2]);
        b.push(wrapAnchors(true, [p]));
      });
      const named = await readNamed(agent, mindId);
      const target = requireLine(named.markdown, /opens Monday/);
      const ans = await propose(agent, mindId, named.version, [
        { paragraph: target.para, text: `## ${target.line.replace("Monday", "Tuesday")}` },
      ]);
      await client.settled();
      const after = snapOf(editor, client);
      if (!ans.isError && (after.nodeCounts[WORD_ATOM_NODE] ?? 0) === 0) {
        probeFindings.push("PROBE 11d: Turning paragraph into heading DROPPED its WORD_ATOM_NODE!");
      }
    }
    {
      // 11e: PAGE_BREAK_NODE turned into heading
      const { mindId, client, editor } = await makeNote((_y, b) => {
        const p = new Y.XmlElement("paragraph");
        p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        const t1 = new Y.XmlText();
        t1.insert(0, "Chapter ends ");
        const brk = new Y.XmlElement(PAGE_BREAK_NODE);
        const t2 = new Y.XmlText();
        t2.insert(0, " on Monday.");
        p.insert(0, [t1, brk, t2]);
        b.push(wrapAnchors(true, [p]));
      });
      const named = await readNamed(agent, mindId);
      const target = requireLine(named.markdown, /Chapter ends/);
      const ans = await propose(agent, mindId, named.version, [
        { paragraph: target.para, text: `## ${target.line.replace("Monday", "Tuesday")}` },
      ]);
      await client.settled();
      const after = snapOf(editor, client);
      if (!ans.isError && (after.nodeCounts[PAGE_BREAK_NODE] ?? 0) === 0) {
        probeFindings.push(
          "PROBE 11e: Turning paragraph into heading DROPPED its PAGE_BREAK_NODE!",
        );
      }
    }
    {
      // 11f: Echoed inline IMAGE_NODE turned into heading (must not be refused or dropped!)
      const { mindId, client, editor } = await makeNote((_y, b) => {
        const p = new Y.XmlElement("paragraph");
        p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        const t1 = new Y.XmlText();
        t1.insert(0, "Figure ");
        const img = new Y.XmlElement(IMAGE_NODE);
        img.setAttribute("src", TINY_PNG);
        img.setAttribute("alt", "Pier badge");
        img.setAttribute("source", "word-img-1");
        const t2 = new Y.XmlText();
        t2.insert(0, " opens Monday.");
        p.insert(0, [t1, img, t2]);
        b.push(wrapAnchors(true, [p]));
      });
      const named = await readNamed(agent, mindId);
      const target = requireLine(named.markdown, /opens Monday/);
      const ans = await propose(agent, mindId, named.version, [
        { paragraph: target.para, text: `## ${target.line.replace("Monday", "Tuesday")}` },
      ]);
      await client.settled();
      const after = snapOf(editor, client);
      if (ans.isError || (after.nodeCounts[IMAGE_NODE] ?? 0) !== 1) {
        probeFindings.push(
          `PROBE 11f: Turning paragraph with echoed inline IMAGE_NODE into heading failed (isError=${ans.isError}, imgs=${after.nodeCounts[IMAGE_NODE]})`,
        );
      }
    }

    // Probe 12: Chinese paragraph with check-mark, comment, citation, footnote
    {
      const zhChecked = "春潮在新月时急剧上涨。";
      const commentId = randomUUID();
      const { mindId, client, editor } = await makeNote((y, b) => {
        y.getMap(MIND_COMMENTS_FIELD).set(commentId, {
          id: commentId,
          author: "审阅人",
          createdAt: "2026-12-08T12:00:00.000Z",
          text: "核对泊位",
          resolvedAt: null,
          replies: [],
        });
        const p = new Y.XmlElement("paragraph");
        p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        const t = new Y.XmlText();
        const check = {
          id: randomUUID(),
          state: "supported",
          text: zhChecked,
          explanation: "符合记录",
          checkedAt: "2026-12-08T12:00:00.000Z",
          sources: [{ documentId: doc.id, contentHash: doc.contentHash }],
          scope: { kind: "folder", folderId: coast.id },
        };
        t.insert(0, zhChecked, { [CLAIM_CHECK_MARK]: check });
        t.insert(zhChecked.length, " 泊位周一开放。", { [CLAIM_CHECK_MARK]: null });
        t.format(zhChecked.length + 1, 2, {
          [markKeyOf(COMMENT_MARK, commentId)]: { id: commentId },
        });
        p.insert(0, [t]);
        b.push(wrapAnchors(true, [p]));
      });
      const before = snapOf(editor, client);
      const named = await readNamed(agent, mindId);
      const target = requireLine(named.markdown, /春潮在新月时/);
      const stepBefore = steps.length;
      await propose(agent, mindId, named.version, [
        { paragraph: target.para, text: target.line.replace("周一", "周二") },
      ]);
      await client.settled();
      const after = snapOf(editor, client);
      if (after.claimChecks.join("") !== zhChecked) {
        probeFindings.push(
          `PROBE 12 (ZH): Check mark altered on beside edit: "${after.claimChecks.join("")}"`,
        );
      }
      if (after.comments.join("") !== "泊位") {
        probeFindings.push(
          `PROBE 12 (ZH): Comment altered on beside edit: "${after.comments.join("")}"`,
        );
      }
      if (steps.length > stepBefore) {
        const lastStep = steps.at(-1);
        if (lastStep) await core.undoAgentChange(lastStep);
        await client.settled();
        const afterUndo = snapOf(editor, client);
        if (afterUndo.canonical !== before.canonical) {
          probeFindings.push("PROBE 12 (ZH) UNDO: Did not restore exact state!");
        }
      }
    }

    // Probe 13: WORD_BLOCK_NODE stays intact when AI edits paragraphs around it
    {
      const { mindId, client, editor } = await makeNote((_y, b) => {
        const wb = new Y.XmlElement(WORD_BLOCK_NODE);
        wb.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
        wb.setAttribute("kind", "textBox");
        wb.setAttribute("label", "Text Box");
        wb.setAttribute("text", "Kept Word callout text.");
        wb.setAttribute("source", "word-block-1");
        b.push([makeParagraph("Before callout."), wb, makeParagraph("After callout.")]);
      });
      const plainRead = (await agent.callTool({
        name: "read_mind",
        arguments: { mindId, named: false },
      })) as ToolAnswer;
      const namedRead = await readNamed(agent, mindId);
      const plainMd = String(
        (plainRead.structuredContent as Record<string, unknown>)?.markdown ?? "",
      );
      expect(plainMd).toContain("Kept Word callout text.");
      const target = requireLine(namedRead.markdown, /After callout/);
      await propose(agent, mindId, namedRead.version, [
        { paragraph: target.para, text: "After callout revised." },
      ]);
      await client.settled();
      const after = snapOf(editor, client);
      if ((after.nodeCounts[WORD_BLOCK_NODE] ?? 0) !== 1) {
        probeFindings.push("PROBE 13: Editing beside WORD_BLOCK_NODE dropped the Word block!");
      }
    }

    // Probe 14: create_mind ("Write a new Note") in English and Chinese
    for (const sample of [
      { title: "Created EN Note", body: "Spring tides peak twice monthly." },
      { title: "新建中文笔记", body: "春潮每月出现两次高峰。" },
    ]) {
      const made = (await agent.callTool({
        name: "create_mind",
        arguments: { title: sample.title, markdown: sample.body },
      })) as ToolAnswer;
      if (made.isError) {
        probeFindings.push(`PROBE 14 (${sample.title}): create_mind failed`);
      } else {
        const createdId = String((made.structuredContent as Record<string, unknown>)?.mindId ?? "");
        const back = await readNamed(agent, createdId);
        if (!back.markdown.includes(sample.body)) {
          probeFindings.push(`PROBE 14 (${sample.title}): read_mind did not return written body`);
        }
      }
    }

    expect(probeFindings).toEqual([]);
  }, 60_000);
});
