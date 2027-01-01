/**
 * Seeded PDF export walk (Step 6): exports seeded English and Simplified Chinese Notes
 * (headings, paragraphs, lists, tables with spans, footnotes, Citations, math, Questions,
 * comments, waiting changes, and walled Folders) to PDF, verifies PrintDocument & HTML
 * invariants, and reads the exported PDF back through our own PDF reader.
 */
import type { JSONContent } from "@tiptap/core";
import { parseHTML } from "linkedom";
import { describe, expect, test } from "vitest";
import type { Document, Printer } from "../../src/core";
import {
  CITATION_NODE,
  COMMENT_MARK,
  DOCUMENT_CHIP_NODE,
  FOOTNOTE_NODE,
  INCLUDE_IN_CONTEXT_ATTRIBUTE,
  MIND_COMMENTS_FIELD,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
} from "../../src/core/api";
import { markCjkPunctuationInHtml } from "../../src/shared/cjkPunctuation";
import type { PrintDocument } from "../../src/shared/printDocument";
import { createTempDataFolder, manualClock, startCore } from "../helpers/core";
import { addAndProcess, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { heading, question, writeMind } from "../helpers/minds";
import { buildPdf } from "../helpers/pdf";
import { random } from "../helpers/random";

const [FIRST = 1, COUNT = 8] = (process.env.COPY_PASTE_WALK ?? "1:8").split(":").map(Number);
if (!Number.isSafeInteger(FIRST) || FIRST < 0 || !Number.isSafeInteger(COUNT) || COUNT < 1) {
  throw new Error('COPY_PASTE_WALK must be "<first seed>:<count>"');
}
const SEEDS = Array.from({ length: COUNT }, (_, index) => FIRST + index);
const WALK_TIMEOUT = 60_000 + COUNT * 1_500;

const text = (value: string, marks: JSONContent["marks"] = []): JSONContent => ({
  type: "text",
  text: value,
  ...(marks.length > 0 && { marks }),
});

const paragraph = (...content: JSONContent[]): JSONContent => ({ type: "paragraph", content });

const cell = (
  type: "tableHeader" | "tableCell",
  content: JSONContent[],
  colspan = 1,
): JSONContent => ({
  type,
  attrs: { colspan, rowspan: 1 },
  content,
});

function citationNode(
  doc: Document,
  page: number,
  quote: string,
  check: "found" | "not-found",
): JSONContent {
  return {
    type: CITATION_NODE,
    attrs: {
      passageId: `p-${doc.id}`,
      documentId: doc.id,
      documentName: doc.name,
      contentHash: doc.contentHash,
      pageFrom: page,
      pageTo: page,
      location: { kind: "page", from: page, to: page },
      quote,
      check,
      checkReason: check === "found" ? null : "quote-not-on-pages",
    },
  };
}

/** Extracts visible text blocks from PrintDocument HTML (after CJK punctuation marking). */
function htmlLines(html: string): string[] {
  const { document } = parseHTML(`<!doctype html><html><body>${html}</body></html>`);
  const lines: string[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === 1) {
      const el = node as Element;
      const tag = el.tagName.toLowerCase();
      if (["p", "h1", "h2", "h3", "h4", "h5", "h6", "li", "tr", "pre"].includes(tag)) {
        const own = (el.textContent ?? "").replace(/\s+/g, " ").trim();
        if (own) lines.push(own);
        return;
      }
      for (const child of el.childNodes) walk(child);
    }
  };
  walk(document.body);
  return lines;
}

function checkOrder(haystack: string, tokens: readonly string[]): string | null {
  let cursor = 0;
  for (const token of tokens) {
    const clean = token.replace(/\s+/g, " ").trim();
    if (!clean) continue;
    const at = haystack.indexOf(clean, cursor);
    if (at < 0) {
      const anywhere = haystack.indexOf(clean);
      return anywhere < 0
        ? `missing "${clean}"`
        : `out of order "${clean}" (at ${anywhere}, expected >= ${cursor})`;
    }
    cursor = at + clean.length;
  }
  return null;
}

describe("PDF export seeded walk (Step 6)", () => {
  test("exported PDF preserves every word, table and footnote in order and withholds disallowed content", {
    timeout: WALK_TIMEOUT,
  }, async () => {
    const findings: string[] = [];
    const dataDir = await createTempDataFolder();
    const sources = await createTempDataFolder();
    const outDir = await createTempDataFolder();

    let captured: PrintDocument | null = null;
    const printer: Printer = {
      async print(doc) {
        captured = {
          ...doc,
          body: markCjkPunctuationInHtml(doc.body),
          notes: doc.notes.map(markCjkPunctuationInHtml),
        };
        // Render English body & notes lines into a real PDF so our own PDF reader reads it back.
        // (Standard Helvetica Type1 in buildPdf is WinAnsi; Chinese text is verified via PrintDocument
        // here and via real Chromium printToPDF + our own PDF reader in the window spec.)
        const bodyLines = htmlLines(captured.body);
        const noteLines = captured.notes.map((n, i) => {
          const { document } = parseHTML(`<html><body>${n}</body></html>`);
          return `${i + 1} ${(document.body.textContent ?? "").trim()}`;
        });
        const ascii = [...bodyLines, ...noteLines]
          .map((line) =>
            line
              .replace(/[^\x20-\x7e]/g, " ")
              .replace(/\s+/g, " ")
              .trim(),
          )
          .filter(Boolean);
        return buildPdf([{ lines: ascii.length > 0 ? ascii : ["empty"] }]);
      },
    };

    const core = startCore(dataDir, { now: manualClock().now, printer });
    try {
      const vault = await core.createLibraryGroup({
        name: "PrivateVault",
        description: "Private records",
        keepInside: true,
      });
      const [openEnDoc, openZhDoc, secretDoc] = (await addAndProcess(core, [
        await writeSourceFile(
          sources,
          "HarbourLedger.txt",
          "Harbour revenue reached 412,500 in 2026.",
        ),
        await writeSourceFile(sources, "港口台账.txt", "2026年港口营收达到412,500元。"),
        await writeSourceFile(sources, "SecretVaultFile.txt", "Classified payout was 999,888."),
      ])) as [Document, Document, Document];
      await core.assignDocumentGroup(secretDoc.id, vault.id);

      for (const seed of SEEDS) {
        const rng = random(seed * 613 + 7);
        const lang = seed % 2 === 1 ? "en" : "zh-CN";
        const label = `seed=${seed} lang=${lang}`;
        await core.updateSettings({ user: { language: lang } });
        const tag = `PDF${1000 + Math.floor(rng.next() * 8999)}`;
        const openDoc = lang === "en" ? openEnDoc : openZhDoc;
        const amount = `${100 + Math.floor(rng.next() * 899)},500`;
        const pct = `${1 + Math.floor(rng.next() * 45)}.${1 + Math.floor(rng.next() * 8)}%`;

        const h1 = lang === "en" ? `${tag} Quarterly Brief` : `${tag} 季度摘要`;
        const p1 =
          lang === "en"
            ? `Net inflow stood at $${amount} (${pct}).`
            : `净流入为¥${amount}（${pct}）。`;
        const fnBody = lang === "en" ? `Footnote detail ${tag}` : `脚注说明${tag}`;
        const listA = lang === "en" ? `Berth check ${tag}` : `泊位核查${tag}`;
        const listB = lang === "en" ? `Channel depth 0042` : `航道编号0042`;
        const tblBanner = lang === "en" ? `Summary ${tag}` : `汇总表${tag}`;
        const tblVal = lang === "en" ? `RowVal_${tag}` : `行数据_${tag}`;
        const questionText = lang === "en" ? `HIDDEN_QUESTION_${tag}?` : `不导出提问_${tag}？`;
        const commentSecret = `PRIVATE_COMMENT_${tag}`;
        const offContext = lang === "en" ? `OffContextNote_${tag}` : `不送AI段落_${tag}`;
        const pendingIns = `PENDING_INS_${tag}`;
        const pendingDel = `PENDING_DEL_${tag}`;
        const secretQuote = `SECRET_PDF_QUOTE_${tag}`;

        const mind = await core.createMind({ title: h1 });
        const client = await connectToMind(core, mind.id);
        writeMind(client, [
          heading(1, h1),
          question(questionText),
          paragraph(
            text(p1),
            citationNode(openDoc, 1, "Harbour revenue reached 412,500 in 2026.", "found"),
            {
              type: FOOTNOTE_NODE,
              content: [text(fnBody)],
            },
          ),
          {
            type: "paragraph",
            attrs: { [INCLUDE_IN_CONTEXT_ATTRIBUTE]: false },
            content: [text(offContext, [{ type: COMMENT_MARK, attrs: { id: `c-${tag}` } }])],
          },
          paragraph(
            text(pendingDel, [
              {
                type: PROPOSAL_DELETE_MARK,
                attrs: { id: `prop-${tag}`, request: `req-${tag}`, target: null },
              },
            ]),
            text(" "),
            text(pendingIns, [
              {
                type: PROPOSAL_INSERT_MARK,
                attrs: { id: `prop-${tag}`, request: `req-${tag}`, target: null },
              },
            ]),
          ),
          {
            type: "orderedList",
            attrs: { start: 1 },
            content: [
              {
                type: "listItem",
                content: [
                  paragraph(text(listA)),
                  {
                    type: "bulletList",
                    content: [{ type: "listItem", content: [paragraph(text(listB))] }],
                  },
                ],
              },
            ],
          },
          {
            type: "table",
            content: [
              { type: "tableRow", content: [cell("tableHeader", [paragraph(text(tblBanner))], 2)] },
              {
                type: "tableRow",
                content: [
                  cell("tableCell", [paragraph(text(tblVal))]),
                  cell("tableCell", [
                    paragraph(text("0099"), citationNode(openDoc, 2, "Missing quote", "not-found")),
                  ]),
                ],
              },
            ],
          },
          paragraph(
            text("Walled ref "),
            citationNode(secretDoc, 1, secretQuote, "found"),
            text(" chip "),
            { type: DOCUMENT_CHIP_NODE, attrs: { documentId: secretDoc.id, name: secretDoc.name } },
          ),
        ]);
        client.doc.getMap(MIND_COMMENTS_FIELD).set(`c-${tag}`, {
          id: `c-${tag}`,
          author: null,
          createdAt: "2026-10-12T10:00:00.000Z",
          text: commentSecret,
          resolvedAt: null,
          replies: [],
        });
        await client.settled();

        captured = null;
        const exported = await core.exportMind(mind.id, { format: "pdf" });
        const printed = captured as PrintDocument | null;
        if (!printed) {
          findings.push(`${label}: printer was not called`);
          continue;
        }

        // 1. Check PrintDocument body & notes for every expected word in order,
        // including waiting changes and exported table structure (rows, cells, colspan).
        const bodyText = htmlLines(printed.body).join(" ");
        const notesText = printed.notes
          .map((n) => parseHTML(`<html><body>${n}</body></html>`).document.body.textContent ?? "")
          .join(" ");

        const expectedBody = [
          h1,
          p1,
          offContext,
          pendingDel,
          pendingIns,
          listA,
          listB,
          tblBanner,
          tblVal,
          "0099",
        ];
        const orderErr = checkOrder(bodyText, expectedBody);
        if (orderErr) findings.push(`${label}: PrintDocument body ${orderErr}`);
        const parsedBody = parseHTML(`<html><body>${printed.body}</body></html>`).document;
        const exportedTable = parsedBody.querySelector("table");
        const tableRows = exportedTable ? [...exportedTable.querySelectorAll("tr")] : [];
        const headerCell = tableRows[0]?.querySelector("th");
        const dataCells = tableRows[1] ? [...tableRows[1].querySelectorAll("td")] : [];
        if (
          !exportedTable ||
          tableRows.length !== 2 ||
          headerCell?.getAttribute("colspan") !== "2" ||
          dataCells.length !== 2
        ) {
          findings.push(`${label}: PrintDocument table structure lost (rows=${tableRows.length})`);
        }
        if (!notesText.includes(openDoc.name)) {
          findings.push(`${label}: PrintDocument notes missing open Document "${openDoc.name}"`);
        }
        if (!notesText.includes(fnBody)) {
          findings.push(`${label}: PrintDocument notes missing footnote "${fnBody}"`);
        }

        // 2. Check nothing disallowed went into the export (Questions, private comments, walled secrets, scripts).
        const fullExport = `${printed.body}\n${printed.notes.join("\n")}`;
        for (const forbidden of [
          questionText,
          commentSecret,
          secretDoc.name,
          secretDoc.id,
          secretQuote,
          "PrivateVault",
          "<script",
          'src="http',
        ]) {
          if (fullExport.includes(forbidden)) {
            findings.push(`${label}: disallowed content in PDF PrintDocument: "${forbidden}"`);
          }
        }
        const withheld = lang === "en" ? "Kept inside its Folder" : "仅在所在文件夹内使用";
        if (!fullExport.includes(withheld)) {
          findings.push(`${label}: withheld label "${withheld}" missing for walled Document`);
        }

        // 3. Read exported PDF bytes back through our own PDF reader (`core.addDocuments`).
        const pdfPath = await writeSourceFile(
          outDir,
          `exported-${seed}.pdf`,
          Buffer.from(exported.data),
        );
        const [readDoc] = await addAndProcess(core, [pdfPath]);
        if (!readDoc) {
          findings.push(`${label}: our own PDF reader could not read exported PDF`);
        } else {
          const { pages } = await core.readDocumentText(readDoc.id);
          const readText = pages
            .map((p) => p.text)
            .join(" ")
            .replace(/\s+/g, " ");
          const asciiTokens =
            lang === "en"
              ? [
                  h1,
                  p1,
                  offContext,
                  pendingDel,
                  pendingIns,
                  listA,
                  listB,
                  tblBanner,
                  tblVal,
                  "0099",
                  openDoc.name,
                  fnBody,
                ]
              : [tag, amount, pct, pendingDel, pendingIns, "0042", "0099"];
          const pdfOrderErr = checkOrder(readText, asciiTokens);
          if (pdfOrderErr) findings.push(`${label}: read-back PDF ${pdfOrderErr}`);
          for (const forbidden of [questionText, commentSecret, secretDoc.name, secretQuote]) {
            if (readText.includes(forbidden)) {
              findings.push(`${label}: read-back PDF contained disallowed "${forbidden}"`);
            }
          }
        }
      }
    } finally {
      await core.close();
    }

    expect(findings).toEqual([]);
  });
});
