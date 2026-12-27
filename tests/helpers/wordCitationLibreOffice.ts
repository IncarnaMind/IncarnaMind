/**
 * Measures Word Citation round-trips through a real LibreOffice save (`docx` -> `docx`) (#4949):
 * exports Notes with every Citation placement and location kind, optionally edits one sentence in
 * the `.docx`, converts through LibreOffice headless when `office` is provided, re-imports in
 * IncarnaMind, and counts restored, footnote-only, lost, misplaced, and judged Citations.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { JSONContent } from "@tiptap/core";
import { convertFile } from "../../eval/word/libreoffice";
import {
  CITATION_NODE,
  type CitationAttributes,
  type CitationLocation,
  FOOTNOTE_NODE,
  WORD_ATOM_NODE,
} from "../../src/core";
import { citationFileIdOf } from "../../src/core/exports/wordCitationFile";
import { readWordAtom, wordReportOf } from "../../src/shared/wordFiles";
import { createTempDataFolder } from "./core";
import { crossReferences, part, unzip } from "./docx";
import { connectToMind, type MindClient } from "./mindClient";
import { readMind, writeMind } from "./minds";
import {
  citationNode,
  collectNodes,
  exportDocx,
  rewritePart,
  setupWithDocs,
  text,
} from "./wordCitations";
import { importWordBytes } from "./wordMinds";

export type EditMode = "unchanged" | "edited-cited" | "edited-uncited";

export interface ExpectedCitation {
  tag: string;
  quote: string;
  /** Whether this Citation stands on the sentence edited in `edited-cited` mode. */
  onEditedCited?: boolean;
  /** Whether this Citation carries a sentence judgement (`verdict` / `contradicted` / `foundByCheck`). */
  judged?: boolean;
}

export interface CaseMeasurement {
  name: string;
  mode: EditMode;
  expected: number;
  restored: number;
  footnoteOnly: number;
  lost: number;
  wrongSentence: number;
  judgementsExpectedOnUnchanged: number;
  judgementsKeptOnUnchanged: number;
  judgementsOnChanged: number;
  noterefsExported: number;
  fileIdPreserved: boolean;
  report: NonNullable<ReturnType<typeof wordReportOf>>["citations"];
  diagnostics: string[];
}

interface DocInfo {
  id: string;
  name: string;
  contentHash: string | null;
}

function judgedAttrs(doc: DocInfo, note: string): Partial<CitationAttributes> {
  return {
    check: "contradicted",
    verdict: note,
    verdictDocuments: [doc.id],
    foundByCheck: true,
  };
}

function locatedCitation(
  doc: DocInfo,
  quote: string,
  location: CitationLocation,
  extra: Partial<CitationAttributes> = {},
): JSONContent {
  const page = location.kind === "page" ? location.from : null;
  const pageTo = location.kind === "page" ? location.to : null;
  return citationNode(doc, quote, 1, {
    pageFrom: page,
    pageTo,
    location,
    ...extra,
  });
}

function blockText(node: JSONContent): string {
  const walk = (n: JSONContent): string => {
    if (n.type === "text") return n.text ?? "";
    if (n.type === "hardBreak") return "\n";
    return (n.content ?? []).map(walk).join("");
  };
  return walk(node);
}

/** Collects every restored Citation along with the text of its enclosing paragraph/heading block. */
function restoredWithContext(client: MindClient): { attrs: CitationAttributes; text: string }[] {
  const out: { attrs: CitationAttributes; text: string }[] = [];
  const walk = (node: JSONContent, containerText: string) => {
    const nextText =
      node.type === "paragraph" || node.type === "heading" ? blockText(node) : containerText;
    if (node.type === CITATION_NODE && node.attrs) {
      out.push({ attrs: node.attrs as unknown as CitationAttributes, text: nextText });
      return;
    }
    for (const child of node.content ?? []) walk(child, nextText);
  };
  walk(readMind(client).toJSON(), "");
  return out;
}

function countFootnoteOnly(client: MindClient): number {
  const footnotes = collectNodes(client, FOOTNOTE_NODE).length;
  const noterefAtoms = collectNodes(client, WORD_ATOM_NODE).filter((node) => {
    const atom = readWordAtom(node.attrs ?? {});
    return atom.kind === "field" && atom.info?.field === "NOTEREF";
  }).length;
  return footnotes + noterefAtoms;
}

function hasAnySentenceJudgement(attrs: CitationAttributes): boolean {
  return (
    attrs.verdict !== undefined ||
    attrs.foundByCheck === true ||
    attrs.check === "contradicted" ||
    attrs.check === "unsupported"
  );
}

function hasKeptJudgement(attrs: CitationAttributes): boolean {
  return (
    attrs.check === "contradicted" &&
    typeof attrs.verdict === "string" &&
    attrs.verdict.length > 0 &&
    attrs.foundByCheck === true
  );
}

function xmlDiagnostics(exported: Uint8Array, after: Uint8Array): string[] {
  const notes: string[] = [];
  const beforeEntries = unzip(exported);
  const afterEntries = unzip(after);
  const beforeDoc = part(beforeEntries, "word/document.xml");
  const afterDoc = part(afterEntries, "word/document.xml");
  const beforeFns = beforeEntries.get("word/footnotes.xml")?.toString("utf8") ?? "";
  const afterFns = afterEntries.get("word/footnotes.xml")?.toString("utf8") ?? "";

  const beforeBookmarks = [...beforeDoc.matchAll(/w:name="(_im_[0-9a-f]{16})"/gi)].map((m) =>
    (m[1] ?? "").toLowerCase(),
  );
  const afterAllBookmarks = [...afterDoc.matchAll(/w:name="([^"]+)"/g)].map((m) => m[1] ?? "");
  const afterImBookmarks = new Set(
    afterAllBookmarks.filter((n) => /^_im_[0-9a-f]{16}$/i.test(n)).map((n) => n.toLowerCase()),
  );
  const dropped = beforeBookmarks.filter((name) => !afterImBookmarks.has(name));
  const otherIm = afterAllBookmarks.filter(
    (n) => /_im_/i.test(n) && !/^_im_[0-9a-f]{16}$/i.test(n),
  );
  if (dropped.length > 0) {
    notes.push(`dropped _im_ bookmarks (${dropped.length}): ${dropped.slice(0, 6).join(", ")}`);
  }
  if (otherIm.length > 0) {
    notes.push(`renamed _im_ bookmarks (${otherIm.length}): ${otherIm.slice(0, 6).join(", ")}`);
  }

  // Inspect bookmarkStart..bookmarkEnd spans in afterDoc for each surviving _im_ bookmark.
  let emptySpans = 0;
  const sampleSpans: string[] = [];
  for (const match of afterDoc.matchAll(
    /<w:bookmarkStart\b[^>]*w:id="([^"]+)"[^>]*w:name="(_im_[0-9a-f]{16})"[^>]*\/>/gi,
  )) {
    const id = match[1];
    const name = match[2];
    const startIdx = (match.index ?? 0) + match[0].length;
    const endTag = new RegExp(`<w:bookmarkEnd\\b[^>]*w:id="${id}"[^>]*/>`);
    const endMatch = endTag.exec(afterDoc.slice(startIdx));
    const inside = endMatch ? afterDoc.slice(startIdx, startIdx + endMatch.index) : "<UNCLOSED>";
    if (!inside.includes("w:footnoteReference") && !/NOTEREF/i.test(inside)) {
      emptySpans++;
      if (sampleSpans.length < 4) {
        const ctxStart = Math.max(0, (match.index ?? 0) - 80);
        const ctxEnd = Math.min(afterDoc.length, startIdx + (endMatch?.index ?? 120) + 120);
        sampleSpans.push(`${name}: ${afterDoc.slice(ctxStart, ctxEnd).replace(/\s+/g, " ")}`);
      }
    }
  }
  if (emptySpans > 0) {
    notes.push(`_im_ bookmarks not wrapping footnote/NOTEREF (${emptySpans})`);
    notes.push(...sampleSpans);
  }

  const beforeNoterefs = crossReferences(beforeDoc).referenced.length;
  const afterNoterefs = crossReferences(afterDoc).referenced.length;
  if (beforeNoterefs !== afterNoterefs) {
    notes.push(`NOTEREF count changed: before=${beforeNoterefs}, after=${afterNoterefs}`);
  }

  const fnTexts = (xml: string) =>
    [...xml.matchAll(/<w:footnote\b[^>]*w:id="(\d+)"[^>]*>([\s\S]*?)<\/w:footnote>/g)].map(
      (m) => `${m[1]}:${(m[2] ?? "").replace(/<[^>]+>/g, "").trim()}`,
    );
  const bFns = fnTexts(beforeFns);
  const aFns = fnTexts(afterFns);
  if (bFns.join("|") !== aFns.join("|")) {
    notes.push(
      `footnotes text diff: before=[${bFns.slice(0, 4).join(" ; ")}] after=[${aFns.slice(0, 4).join(" ; ")}]`,
    );
  }
  return notes;
}

async function runLibreOfficeDocx(office: string, bytes: Uint8Array): Promise<Buffer> {
  const dir = await mkdtemp(join(tmpdir(), "im-lo-cites-"));
  try {
    const file = join(dir, "note.docx");
    await writeFile(file, bytes);
    const converted = await convertFile(office, file, "docx", ".docx");
    if (!converted.opened || !converted.data) {
      throw new Error(`LibreOffice docx conversion failed: ${converted.problem ?? "unknown"}`);
    }
    return converted.data;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

interface CaseSpec {
  name: string;
  language: "en" | "zh-CN";
  files: { name: string; text: string }[];
  build(docs: DocInfo[]): {
    blocks: JSONContent[];
    expected: ExpectedCitation[];
    citedEdit: { from: string; to: string };
    uncitedEdit: { from: string; to: string };
  };
}

function buildEnglishFullCase(): CaseSpec {
  const q1 = "Revenue reached 9,931 crowns in Q1.";
  const q2 = "The north quay holds 42 boats.";
  const q3 = "Operating margin stood at 18 percent.";
  const q4 = "List quota was set at 75 units.";
  const q5 = "Ordered step confirmed 14 deliveries.";
  const q6 = "Table total equalled 510 tons.";
  const q7 = "Heading summary cites 2026 baseline.";
  const q8 = "Shared statute applies across ports.";
  const q9 = "Sheet Summary row four shows 880 euros.";
  const q10 = "Meeting at 01:05 confirmed port clearance.";

  return {
    name: "en-all-kinds",
    language: "en",
    files: [
      { name: "Ledger.txt", text: `${q1}\n${q2}\n${q3}\n${q4}\n${q5}` },
      { name: "Operations.txt", text: `${q6}\n${q7}\n${q8}\n${q9}\n${q10}` },
    ],
    build([ledger, ops]) {
      if (!ledger || !ops) throw new Error("missing docs");
      const pageLoc: CitationLocation = { kind: "page", from: 1, to: 1 };
      const sheetLoc: CitationLocation = { kind: "rows", sheet: "Summary", from: 4, to: 6 };
      const timeLoc: CitationLocation = { kind: "time", from: 65, to: 90, speaker: "Alex" };
      const expected: ExpectedCitation[] = [
        { tag: "EN-MID", quote: q1, onEditedCited: true, judged: true },
        { tag: "EN-END", quote: q2, judged: true },
        { tag: "EN-TWO", quote: q3, judged: true },
        { tag: "EN-TWO", quote: q4 },
        { tag: "EN-ADJ", quote: q3 },
        { tag: "EN-ADJ", quote: q5 },
        { tag: "EN-HEAD", quote: q7, judged: true },
        { tag: "EN-BLIST", quote: q4 },
        { tag: "EN-OLIST", quote: q5 },
        { tag: "EN-TABLE", quote: q6, judged: true },
        { tag: "EN-SHARED1", quote: q8, judged: true },
        { tag: "EN-SHARED2", quote: q8, judged: true },
        { tag: "EN-SHEET", quote: q9, judged: true },
        { tag: "EN-TIME", quote: q10, judged: true },
      ];
      const blocks: JSONContent[] = [
        // Heading with Citation
        {
          type: "heading",
          attrs: { level: 2 },
          content: [
            text("EN-HEAD Quarterly overview"),
            locatedCitation(ops, q7, pageLoc, judgedAttrs(ops, "Heading differs.")),
          ],
        },
        // Middle of sentence (this sentence gets edited in edited-cited mode)
        {
          type: "paragraph",
          content: [
            text("EN-MID Quarterly revenue reached 9,931 crowns"),
            locatedCitation(ledger, q1, pageLoc, judgedAttrs(ledger, "Ledger gives lower sum.")),
            text(" before seasonal rebates."),
          ],
        },
        // Uncited sentence (edited in edited-uncited mode)
        {
          type: "paragraph",
          content: [text("EN-PLAIN Harbor inspection proceeded without delay.")],
        },
        // End of sentence
        {
          type: "paragraph",
          content: [
            text("EN-END The north quay holds 42 boats."),
            locatedCitation(ledger, q2, pageLoc, judgedAttrs(ledger, "Quay count differs.")),
          ],
        },
        // Two Citations separated on one sentence
        {
          type: "paragraph",
          content: [
            text("EN-TWO Margin reached 18 percent"),
            locatedCitation(ledger, q3, pageLoc, judgedAttrs(ledger, "Margin differs.")),
            text(" while quota reached 75 units."),
            locatedCitation(ledger, q4, pageLoc),
          ],
        },
        // Two Citations adjacent on one sentence
        {
          type: "paragraph",
          content: [
            text("EN-ADJ Both metrics were filed together."),
            locatedCitation(ledger, q3, pageLoc),
            locatedCitation(ledger, q5, pageLoc),
          ],
        },
        // Bullet list item
        {
          type: "bulletList",
          content: [
            {
              type: "listItem",
              content: [
                {
                  type: "paragraph",
                  content: [
                    text("EN-BLIST Bullet quota stayed at 75 units."),
                    locatedCitation(ledger, q4, pageLoc),
                  ],
                },
              ],
            },
          ],
        },
        // Ordered list item
        {
          type: "orderedList",
          content: [
            {
              type: "listItem",
              content: [
                {
                  type: "paragraph",
                  content: [
                    text("EN-OLIST Ordered check logged 14 deliveries."),
                    locatedCitation(ledger, q5, pageLoc),
                  ],
                },
              ],
            },
          ],
        },
        // Table cell
        {
          type: "table",
          content: [
            {
              type: "tableRow",
              content: [
                {
                  type: "tableHeader",
                  content: [{ type: "paragraph", content: [text("Metric")] }],
                },
                { type: "tableHeader", content: [{ type: "paragraph", content: [text("Value")] }] },
              ],
            },
            {
              type: "tableRow",
              content: [
                {
                  type: "tableCell",
                  content: [{ type: "paragraph", content: [text("Tonnage")] }],
                },
                {
                  type: "tableCell",
                  content: [
                    {
                      type: "paragraph",
                      content: [
                        text("EN-TABLE 510 tons."),
                        locatedCitation(ops, q6, pageLoc, judgedAttrs(ops, "Table differs.")),
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
        // Shared footnote used twice (NOTEREF)
        {
          type: "paragraph",
          content: [
            text("EN-SHARED1 First sentence invokes the port statute."),
            locatedCitation(ops, q8, pageLoc, judgedAttrs(ops, "Statute differs.")),
          ],
        },
        {
          type: "paragraph",
          content: [
            text("EN-SHARED2 Second sentence invokes the same port statute."),
            locatedCitation(ops, q8, pageLoc, judgedAttrs(ops, "Statute differs.")),
          ],
        },
        // Sheet location
        {
          type: "paragraph",
          content: [
            text("EN-SHEET Workbook summary shows 880 euros."),
            locatedCitation(ops, q9, sheetLoc, judgedAttrs(ops, "Sheet differs.")),
          ],
        },
        // Time location
        {
          type: "paragraph",
          content: [
            text("EN-TIME Alex confirmed port clearance during the call."),
            locatedCitation(ops, q10, timeLoc, judgedAttrs(ops, "Transcript differs.")),
          ],
        },
      ];
      return {
        blocks,
        expected,
        citedEdit: {
          from: "before seasonal rebates.",
          to: "after year-end adjustments.",
        },
        uncitedEdit: {
          from: "proceeded without delay.",
          to: "finished ahead of schedule.",
        },
      };
    },
  };
}

function buildChineseFullCase(): CaseSpec {
  const q1 = "第一季度营收达到九千九百三十一万元。";
  const q2 = "北码头现有四十二艘船只。";
  const q3 = "营业利润率维持在百分之十八。";
  const q4 = "表格合计为五百一十吨。";
  const q5 = "港口条例适用于全部泊位。";
  const q6 = "汇总表第四行显示八百八十欧元。";
  const q7 = "会议记录确认港口已完成清关。";

  return {
    name: "zh-all-kinds",
    language: "zh-CN",
    files: [{ name: "财务报告.txt", text: [q1, q2, q3, q4, q5, q6, q7].join("\n") }],
    build([doc]) {
      if (!doc) throw new Error("missing zh doc");
      const pageLoc: CitationLocation = { kind: "page", from: 1, to: 1 };
      const sheetLoc: CitationLocation = { kind: "rows", sheet: "汇总表", from: 4, to: 6 };
      const timeLoc: CitationLocation = { kind: "time", from: 65, to: 90, speaker: "李明" };
      const expected: ExpectedCitation[] = [
        { tag: "ZH-HEAD", quote: q1, judged: true },
        { tag: "ZH-MID", quote: q1, onEditedCited: true, judged: true },
        { tag: "ZH-TWO", quote: q2, judged: true },
        { tag: "ZH-TWO", quote: q3 },
        { tag: "ZH-LIST", quote: q3 },
        { tag: "ZH-TABLE", quote: q4, judged: true },
        { tag: "ZH-SHARED1", quote: q5, judged: true },
        { tag: "ZH-SHARED2", quote: q5, judged: true },
        { tag: "ZH-SHEET", quote: q6, judged: true },
        { tag: "ZH-TIME", quote: q7, judged: true },
      ];
      const blocks: JSONContent[] = [
        {
          type: "heading",
          attrs: { level: 2 },
          content: [
            text("ZH-HEAD 季度财务摘要"),
            locatedCitation(doc, q1, pageLoc, judgedAttrs(doc, "标题数字不一致。")),
          ],
        },
        {
          type: "paragraph",
          content: [
            text("ZH-MID 本季度营收达到九千九百三十一万元"),
            locatedCitation(doc, q1, pageLoc, judgedAttrs(doc, "账簿数字较低。")),
            text("且未扣除季节性返利。"),
          ],
        },
        {
          type: "paragraph",
          content: [text("ZH-PLAIN 港口例行检查已按计划顺利完成。")],
        },
        {
          type: "paragraph",
          content: [
            text("ZH-TWO 北码头现有四十二艘船只"),
            locatedCitation(doc, q2, pageLoc, judgedAttrs(doc, "船只数量不符。")),
            text("同时利润率维持在百分之十八。"),
            locatedCitation(doc, q3, pageLoc),
          ],
        },
        {
          type: "bulletList",
          content: [
            {
              type: "listItem",
              content: [
                {
                  type: "paragraph",
                  content: [
                    text("ZH-LIST 列表项记录利润率为百分之十八。"),
                    locatedCitation(doc, q3, pageLoc),
                  ],
                },
              ],
            },
          ],
        },
        {
          type: "table",
          content: [
            {
              type: "tableRow",
              content: [
                { type: "tableHeader", content: [{ type: "paragraph", content: [text("指标")] }] },
                { type: "tableHeader", content: [{ type: "paragraph", content: [text("数值")] }] },
              ],
            },
            {
              type: "tableRow",
              content: [
                { type: "tableCell", content: [{ type: "paragraph", content: [text("吨位")] }] },
                {
                  type: "tableCell",
                  content: [
                    {
                      type: "paragraph",
                      content: [
                        text("ZH-TABLE 五百一十吨。"),
                        locatedCitation(doc, q4, pageLoc, judgedAttrs(doc, "表格不符。")),
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
        {
          type: "paragraph",
          content: [
            text("ZH-SHARED1 第一处引用港口条例。"),
            locatedCitation(doc, q5, pageLoc, judgedAttrs(doc, "条例不符。")),
          ],
        },
        {
          type: "paragraph",
          content: [
            text("ZH-SHARED2 第二处再次引用同一港口条例。"),
            locatedCitation(doc, q5, pageLoc, judgedAttrs(doc, "条例不符。")),
          ],
        },
        {
          type: "paragraph",
          content: [
            text("ZH-SHEET 工作表第四行记录八百八十欧元。"),
            locatedCitation(doc, q6, sheetLoc, judgedAttrs(doc, "工作表不符。")),
          ],
        },
        {
          type: "paragraph",
          content: [
            text("ZH-TIME 李明在通话中确认港口已清关。"),
            locatedCitation(doc, q7, timeLoc, judgedAttrs(doc, "转写记录不符。")),
          ],
        },
      ];
      return {
        blocks,
        expected,
        citedEdit: {
          from: "且未扣除季节性返利。",
          to: "并已计入年底调整项。",
        },
        uncitedEdit: {
          from: "已按计划顺利完成。",
          to: "已提前两天结束。",
        },
      };
    },
  };
}

function buildCountCase(name: string, count: number): CaseSpec {
  const quotes = Array.from(
    { length: count },
    (_, i) => `Fact ${String(i + 1).padStart(3, "0")} records value ${1000 + i} units.`,
  );
  return {
    name,
    language: "en",
    files: [{ name: `Source-${count}.txt`, text: quotes.join("\n") }],
    build([doc]) {
      if (!doc) throw new Error("missing doc");
      const expected: ExpectedCitation[] = [];
      const blocks: JSONContent[] = [
        { type: "paragraph", content: [text("PLAIN-COUNT Uncited opening overview line.")] },
      ];
      for (let i = 0; i < count; i++) {
        const tag = `C${String(i + 1).padStart(3, "0")}`;
        // Reuse every 20th quote once to include shared footnotes in the 100-citation note too.
        const sharedSourceIndex = i >= 20 && i % 20 === 0 ? i - 19 : i;
        const quote = quotes[sharedSourceIndex] ?? quotes[0] ?? "";
        const loc: CitationLocation =
          sharedSourceIndex % 3 === 0
            ? {
                kind: "page",
                from: 1,
                to: 1,
              }
            : sharedSourceIndex % 3 === 1
              ? {
                  kind: "rows",
                  sheet: "Data",
                  from: sharedSourceIndex + 2,
                  to: sharedSourceIndex + 2,
                }
              : {
                  kind: "time",
                  from: sharedSourceIndex * 5 + 10,
                  to: sharedSourceIndex * 5 + 25,
                  speaker: "Sam",
                };
        const judged = i < 5 || i % 10 === 0;
        const onEditedCited = i === 0;
        expected.push({ tag, quote, onEditedCited, judged });
        const attrs = judged ? judgedAttrs(doc, `Mismatch on ${tag}.`) : {};
        blocks.push({
          type: "paragraph",
          content: [
            text(`${tag} Line item ${i + 1} states the recorded figure`),
            locatedCitation(doc, quote, loc, attrs),
            text(onEditedCited ? " before audit signoff." : " for filing."),
          ],
        });
      }
      return {
        blocks,
        expected,
        citedEdit: {
          from: "before audit signoff.",
          to: "after final revision.",
        },
        uncitedEdit: {
          from: "Uncited opening overview line.",
          to: "Uncited revised preamble line.",
        },
      };
    },
  };
}

export async function measureLibreOfficeWordCitations(
  office: string | undefined,
  { modes = ["unchanged", "edited-cited", "edited-uncited"] as EditMode[], full = true } = {},
): Promise<CaseMeasurement[]> {
  const specs: CaseSpec[] = full
    ? [
        buildEnglishFullCase(),
        buildChineseFullCase(),
        buildCountCase("en-5-citations", 5),
        buildCountCase("en-100-citations", 100),
      ]
    : [buildEnglishFullCase(), buildChineseFullCase()];

  const results: CaseMeasurement[] = [];
  for (const spec of specs) {
    const { core, docs } = await setupWithDocs(spec.files);
    try {
      await core.updateSettings({ user: { language: spec.language } });
      const built = spec.build(docs);
      const mind = await core.createMind({ title: spec.name });
      const client = await connectToMind(core, mind.id);
      writeMind(client, built.blocks);
      await client.settled();

      const exported = Buffer.from((await exportDocx(core, mind.id)).data);
      const exportedDocXml = part(unzip(exported), "word/document.xml");
      const noterefsExported = crossReferences(exportedDocXml).referenced.length;
      const exportedFileId = await citationFileIdOf(exported);

      for (const mode of modes) {
        let inputBytes: Uint8Array = exported;
        if (mode === "edited-cited") {
          inputBytes = rewritePart(exported, "word/document.xml", (xml) => {
            if (!xml.includes(built.citedEdit.from)) {
              throw new Error(`Could not find citedEdit phrase in ${spec.name}`);
            }
            return xml.replace(built.citedEdit.from, built.citedEdit.to);
          });
        } else if (mode === "edited-uncited") {
          inputBytes = rewritePart(exported, "word/document.xml", (xml) => {
            if (!xml.includes(built.uncitedEdit.from)) {
              throw new Error(`Could not find uncitedEdit phrase in ${spec.name}`);
            }
            return xml.replace(built.uncitedEdit.from, built.uncitedEdit.to);
          });
        }

        const savedBytes: Buffer = office
          ? await runLibreOfficeDocx(office, inputBytes)
          : Buffer.from(inputBytes);
        const afterFileId = await citationFileIdOf(savedBytes).catch(() => null);
        const imported = await importWordBytes(core, await createTempDataFolder(), savedBytes, {
          origin: "own",
          name: `${spec.name}-${mode}.docx`,
        });

        const restoredList = restoredWithContext(imported.client);
        const footnoteOnly = countFootnoteOnly(imported.client);
        const restored = restoredList.length;
        const expected = built.expected.length;
        const lost = Math.max(0, expected - restored - footnoteOnly);

        // Match each restored Citation to an expected entry by quote + tag to detect wrong-sentence shifts.
        const remaining = [...built.expected];
        let wrongSentence = 0;
        let judgementsKeptOnUnchanged = 0;
        let judgementsOnChanged = 0;
        for (const item of restoredList) {
          const exactIdx = remaining.findIndex(
            (exp) => exp.quote === item.attrs.quote && item.text.includes(exp.tag),
          );
          if (exactIdx >= 0) {
            const matched = remaining.splice(exactIdx, 1)[0];
            if (matched) {
              const isEdited = mode === "edited-cited" && matched.onEditedCited === true;
              if (isEdited && hasAnySentenceJudgement(item.attrs)) judgementsOnChanged++;
              if (!isEdited && matched.judged && hasKeptJudgement(item.attrs)) {
                judgementsKeptOnUnchanged++;
              }
            }
          } else {
            wrongSentence++;
          }
        }
        const judgementsExpectedOnUnchanged = built.expected.filter(
          (exp) => exp.judged && !(mode === "edited-cited" && exp.onEditedCited),
        ).length;

        const diagnostics =
          restored < expected || wrongSentence > 0 || judgementsOnChanged > 0
            ? xmlDiagnostics(inputBytes, savedBytes)
            : [];

        results.push({
          name: spec.name,
          mode,
          expected,
          restored,
          footnoteOnly,
          lost,
          wrongSentence,
          judgementsExpectedOnUnchanged,
          judgementsKeptOnUnchanged,
          judgementsOnChanged,
          noterefsExported,
          fileIdPreserved: exportedFileId !== null && afterFileId === exportedFileId,
          report: wordReportOf(imported.client.doc)?.citations,
          diagnostics,
        });
      }
    } finally {
      await core.close();
    }
  }
  return results;
}
