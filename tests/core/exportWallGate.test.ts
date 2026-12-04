/**
 * Word files (native and patched, with and without comments), shared pages, other exports and
 * connected-AI fix requests follow the check record's wall rule (#4059): words drawn from a
 * Passage are left out when any Document they were drawn from is in a Folder kept inside outside
 * the Note's own wall, while the verdict itself and what may be shown stay.
 */
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { JSONContent } from "@tiptap/core";
import { parseHTML } from "linkedom";
import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import type { Core, Document, ExportMindOptions, RecordCiteResult } from "../../src/core";
import type { OwnAiRunner } from "../../src/core/adapters";
import { figuresInMind } from "../../src/core/answers/checks/figureOccurrences";
import {
  CALCULATED_FIGURE_NODE,
  COMPARISON_TABLE_NODE,
  MIND_SETTINGS_FIELD,
} from "../../src/core/api";
import { createWallGate } from "../../src/core/checkRecord/wallGate";
import { citationCard } from "../../src/core/exports/citationCards";
import { footnoteOf } from "../../src/core/exports/index";
import { failedSentences } from "../../src/core/exports/sentenceChecks";
import { pageBlocks, withAnswerChecks } from "../../src/shared/answerBlocks";
import { emptyFigureFinding } from "../../src/shared/figureChecks";
import { readFigures } from "../../src/shared/figures";
import { FORMULA_VERSION } from "../../src/shared/formula";
import { translate } from "../../src/shared/i18n";
import { setBibliographyShown } from "../../src/shared/mindBibliography";
import { agentsAdapter, connectLegacyAgent, resultText } from "../helpers/agents";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, writeSourceFile } from "../helpers/documents";
import { checkWellFormed, unzip } from "../helpers/docx";
import { connectToMind } from "../helpers/mindClient";
import { writeMind } from "../helpers/minds";
import { fakePrinter } from "../helpers/printer";
import { importWordBytes } from "../helpers/wordMinds";

const ASKED = "2026-10-12T14:30:00.000Z";
const decode = (data: Uint8Array) => new TextDecoder().decode(data);

const text = (value: string, marks?: JSONContent["marks"]): JSONContent => ({
  type: "text",
  text: value,
  ...(marks && marks.length > 0 && { marks }),
});

const paragraph = (...content: JSONContent[]): JSONContent => ({
  type: "paragraph",
  attrs: { id: randomUUID() },
  content,
});

function checkMark(
  versions: { documentId: string; contentHash: string }[],
  id: string,
  state: "supported" | "unsupported" | "contradicted",
  sentence: string,
  more: Record<string, unknown> = {},
) {
  return {
    type: "claimCheck",
    attrs: {
      id,
      request: `req-${id}`,
      action: "check-against-documents",
      state,
      reason: null,
      detail: null,
      text: sentence,
      evidence: null,
      says: null,
      calculation: null,
      scope: { folderId: null, widened: false },
      versions,
      excluded: [],
      checkedAt: ASKED,
      ...more,
    },
  };
}

function citationNode(
  document: Document,
  check: "found" | "not-found" | "unsupported" | "contradicted",
  quote: string,
  more: Record<string, unknown> = {},
): JSONContent {
  return {
    type: "citation",
    attrs: {
      passageId: `p-${document.id}`,
      documentId: document.id,
      documentName: document.name,
      contentHash: document.contentHash,
      pageFrom: 1,
      pageTo: 1,
      location: { kind: "page", from: 1, to: 1 },
      quote,
      check,
      ...more,
    },
  };
}

async function inspectDocx(core: Core, mindId: string, options: Partial<ExportMindOptions> = {}) {
  const result = await core.exportMind(mindId, { format: "docx", ...options });
  const files = unzip(result.data);
  const allXml: string[] = [];
  for (const [name, bytes] of files) {
    if (name.endsWith(".xml") || name.endsWith(".rels")) {
      const xml = bytes.toString("utf8");
      checkWellFormed(xml);
      allXml.push(xml);
    }
  }
  return {
    result,
    files,
    part: (name: string) => files.get(name)?.toString("utf8") ?? "",
    allText: allXml.join("\n"),
  };
}

async function inspectSharePage(
  core: Core,
  mindId: string,
  options: Partial<ExportMindOptions> = {},
) {
  const result = await core.exportMind(mindId, { format: "share-page", ...options });
  const html = decode(result.data);
  return { result, html, document: parseHTML(html).document };
}

async function setupFixture(language: "en" | "zh-CN", withAgents = false, ownAi?: OwnAiRunner) {
  const dataDir = await createTempDataFolder();
  const { printed, printer } = fakePrinter();
  const core = startCore(dataDir, {
    printer,
    ...(withAgents ? { agents: await agentsAdapter(dataDir) } : {}),
    ...(ownAi ? { ownAi } : {}),
  });
  await core.updateSettings({ user: { language } });
  if (withAgents) await core.setAgentsEnabled(true);
  const sources = await createTempDataFolder();
  const secretFigure = language === "zh-CN" ? "914,200 元" : "$914,200";
  const secretQuote =
    language === "zh-CN"
      ? `第三季度净负债达到 ${secretFigure}，高于预算。`
      : `Net debt reached ${secretFigure} in Q3, above budget.`;
  const openQuote =
    language === "zh-CN"
      ? "公开报告显示第三季度毛利率为 18%。"
      : "Open Report states Q3 gross margin was 18%.";
  const visibleVerdict =
    language === "zh-CN" ? "公开报告写的是 18%。" : "Open Report says 18%, not 25%.";
  const secretSays =
    language === "zh-CN"
      ? `机密账本写明净负债为 ${secretFigure}，并非零负债。`
      : `Secret Ledger reports net debt of ${secretFigure}, not zero.`;
  const mixedSays =
    language === "zh-CN"
      ? `公开报告为 18%，机密账本另载 ${secretFigure}。`
      : `Open Report says 18% while Secret Ledger reports ${secretFigure}.`;

  const [openDoc, secretDoc] = await addAndProcess(core, [
    await writeSourceFile(sources, "Open Report.txt", openQuote),
    await writeSourceFile(sources, "Secret Ledger.txt", secretQuote),
  ]);
  if (!openDoc || !secretDoc) throw new Error("Expected two source Documents");

  const secretEvidence = {
    passageId: "p-secret",
    documentId: secretDoc.id,
    documentName: secretDoc.name,
    contentHash: secretDoc.contentHash,
    pageFrom: 1,
    pageTo: 1,
    location: { kind: "page", from: 1, to: 1 },
    quote: secretQuote,
    check: "found",
  };
  const openEvidence = {
    passageId: "p-open",
    documentId: openDoc.id,
    documentName: openDoc.name,
    contentHash: openDoc.contentHash,
    pageFrom: 1,
    pageTo: 1,
    location: { kind: "page", from: 1, to: 1 },
    quote: openQuote,
    check: "found",
  };

  const s1 = "Net debt was zero in Q3.";
  const s2 = "Gross margin reached 25% in Q3.";
  const s3 = "Both margin and debt met plan.";
  const s4 = "Total debt equalled $100,000.";
  const s5 = "Revenue growth was confirmed across every region.";
  const recordCites: RecordCiteResult[] = [
    {
      raw: "Ledger Ex. 1",
      outcome: "partly",
      documentId: secretDoc.id,
      documentName: secretDoc.name,
      contentHash: secretDoc.contentHash,
      location: { kind: "page", from: 1, to: 1 },
      pageFrom: 1,
      pageTo: 1,
      passage: secretQuote,
      covered: `covers ${secretFigure}`,
      uncovered: `omits ${secretFigure} adjustment`,
      nearby: {
        location: { kind: "page", from: 2, to: 2 },
        pageFrom: 2,
        pageTo: 2,
        passage: `Nearby note: ${secretFigure}`,
      },
    },
    {
      raw: "Ex. 9",
      outcome: "choose",
      candidates: [
        { id: openDoc.id, name: openDoc.name },
        { id: secretDoc.id, name: secretDoc.name },
      ],
    },
  ];

  const blocks: JSONContent[] = [
    // 1. Contradicted sentence whose evidence is Secret Ledger and says carries secretFigure.
    paragraph(
      text(s1, [
        checkMark(
          [{ documentId: secretDoc.id, contentHash: secretDoc.contentHash }],
          "c-secret",
          "contradicted",
          s1,
          {
            says: secretSays,
            evidence: secretEvidence,
          },
        ),
      ]),
    ),
    // 2. Contradicted sentence whose evidence is Open Report, readBeyondEvidence includes Secret Ledger.
    paragraph(
      text(s2, [
        checkMark(
          [{ documentId: openDoc.id, contentHash: openDoc.contentHash }],
          "c-beyond",
          "contradicted",
          s2,
          {
            says: mixedSays,
            evidence: openEvidence,
            readBeyondEvidence: [secretDoc.id],
          },
        ),
      ]),
    ),
    // 3. Multi-part Contradicted sentence: Part A is Open Report, Part B is Secret Ledger.
    paragraph(
      text(s3, [
        checkMark(
          [
            { documentId: openDoc.id, contentHash: openDoc.contentHash },
            { documentId: secretDoc.id, contentHash: secretDoc.contentHash },
          ],
          "c-parts",
          "contradicted",
          s3,
          {
            says: mixedSays,
            evidence: openEvidence,
            parts: [
              {
                span: { start: 0, end: 11 },
                verdict: "contradicted",
                says: visibleVerdict,
                evidence: [openEvidence],
              },
              {
                span: { start: 16, end: 29 },
                verdict: "contradicted",
                says: secretSays,
                evidence: [secretEvidence],
              },
            ],
          },
        ),
      ]),
    ),
    // 4. Contradicted sentence with calculation whose input cites Secret Ledger.
    paragraph(
      text(s4, [
        checkMark(
          [{ documentId: secretDoc.id, contentHash: secretDoc.contentHash }],
          "c-calc",
          "contradicted",
          s4,
          {
            says: null,
            calculation: {
              stated: "$100,000",
              agrees: false,
              figure: {
                shown: secretFigure,
                formula: "debt",
                inputs: [
                  {
                    name: "debt",
                    label: "Debt",
                    value: 914200,
                    shown: secretFigure,
                    citation: secretEvidence,
                  },
                ],
              },
            },
          },
        ),
      ]),
    ),
    // 5. Unsupported sentence carrying secretFigure in reason/covers/recordCites.
    paragraph(
      text(s5, [
        checkMark(
          [{ documentId: secretDoc.id, contentHash: secretDoc.contentHash }],
          "c-unsup",
          "unsupported",
          s5,
          {
            unsupported: {
              reason: `Checked against ${secretFigure}.`,
              covered: `only ${secretFigure}`,
              uncovered: `no region split beyond ${secretFigure}`,
              quoted: secretEvidence,
            },
            recordCites,
          },
        ),
      ]),
    ),
    // 6. Citations for Word footnotes/comments and Shared Page cards:
    //    (a) Open Report contradicted with verdictDocuments including Secret Ledger
    //    (b) Open Report contradicted with legacy absent verdictDocuments
    //    (c) Open Report contradicted with verdictDocuments ONLY Open Report (must STAY!)
    //    (d) Secret Ledger contradicted directly (quote + verdict carry secretFigure)
    //    (e) Secret Ledger not-found directly (quote carries secretFigure)
    paragraph(
      text("First cited line."),
      citationNode(openDoc, "contradicted", openQuote, {
        verdict: mixedSays,
        verdictDocuments: [openDoc.id, secretDoc.id],
      }),
      text(" Second cited line."),
      citationNode(openDoc, "contradicted", openQuote, {
        verdict: secretSays,
      }),
      text(" Third cited line."),
      citationNode(openDoc, "contradicted", openQuote, {
        verdict: visibleVerdict,
        verdictDocuments: [openDoc.id],
      }),
      text(" Fourth cited line."),
      citationNode(secretDoc, "contradicted", secretQuote, {
        verdict: secretSays,
        verdictDocuments: [secretDoc.id],
      }),
      text(" Fifth cited line."),
      citationNode(secretDoc, "not-found", secretQuote),
    ),
  ];

  const mind = await core.createMind({ title: "Q3 Review" });
  const client = await connectToMind(core, mind.id);
  writeMind(client, blocks);
  await client.settled();

  // Populate a real figure finding on sentence 4 so the Figure schedule Excel export has a walled row.
  const debtOcc = figuresInMind(client.blocks).find((occ) => occ.reading.chars === "$100,000");
  const secretNum = readFigures(secretQuote)[0];
  if (debtOcc && secretNum) {
    const calcBlock = blocks[3];
    const calcMark = calcBlock?.content?.[0]?.marks?.[0];
    if (calcMark?.attrs) {
      const updatedAttrs = {
        ...calcMark.attrs,
        figures: [
          {
            ...calcMark.attrs,
            ...emptyFigureFinding(debtOcc),
            source: secretEvidence,
            sourceInput: {
              name: "debt",
              label: "Debt",
              citation: secretEvidence,
              number: {
                chars: secretNum.chars,
                at: secretNum.start,
                value: secretNum.value,
                scale: secretNum.scale,
                scaleWord: secretNum.scaleWord,
                unit: secretNum.unit,
                decimals: secretNum.decimals,
                approximate: secretNum.approximate,
                reading: null,
              },
              cell: null,
              unitStatement: null,
            },
            difference: 100000 - secretNum.value,
          },
        ],
      };
      client.doc.transact(() => {
        const p3 = client.blocks.get(3);
        if (p3 instanceof Y.XmlElement) {
          const t3 = p3.get(0);
          if (t3 instanceof Y.XmlText) t3.format(0, t3.length, { claimCheck: updatedAttrs });
        }
      });
      await client.settled();
    }
  }

  const wallSecret = async () => {
    const folder = await core.createLibraryGroup({
      name: language === "zh-CN" ? "机密文件夹" : "Private Folder",
      description: "",
    });
    await core.updateLibraryGroup(folder.id, {
      name: folder.name,
      description: folder.description,
      keepInside: true,
    });
    await core.assignDocumentGroup(secretDoc.id, folder.id);
    return folder;
  };

  return {
    dataDir,
    sources,
    core,
    printed,
    mind,
    openDoc,
    secretDoc,
    openEvidence,
    secretEvidence,
    secretFigure,
    secretQuote,
    openQuote,
    visibleVerdict,
    secretSays,
    mixedSays,
    blocks,
    wallSecret,
  };
}

describe.each(["en", "zh-CN"] as const)(
  "Word file and shared page wall gate (%s, #4059)",
  (language) => {
    // protects=with no Folder kept inside, Word comments and shared page keep exact existing reasons and verdicts (#4059); fails_when=wall gating suppresses reasons when no Folder is kept inside.
    test("with no Folder kept inside, Word comments and shared page show reasons as today", async () => {
      const fx = await setupFixture(language);

      const docx = await inspectDocx(fx.core, fx.mind.id, { commentFailedChecks: true });
      const comments = docx.part("word/comments.xml");
      expect(comments).toContain(fx.secretFigure);
      expect(comments).toContain(fx.visibleVerdict);

      const shared = await inspectSharePage(fx.core, fx.mind.id, { citationCards: true });
      expect(shared.html).toContain(fx.secretFigure);
      expect(shared.html).toContain(fx.visibleVerdict);

      await fx.core.exportMind(fx.mind.id, { format: "source-pack" });
      expect(fx.printed.at(-1)?.body ?? "").toContain(fx.secretFigure);

      const savedSchedule = await fx.core.saveFigureScheduleExport(fx.mind.id);
      expect(savedSchedule.status).toBe("saved");
      if (savedSchedule.status === "saved") {
        const xlsxFiles = unzip(await readFile(savedSchedule.file.path));
        const xlsxText = [...xlsxFiles.entries()]
          .filter(([name]) => name.endsWith(".xml"))
          .map(([, bytes]) => bytes.toString("utf8"))
          .join("\n");
        expect(xlsxText).toContain(fx.secretFigure);
      }
    });

    // protects=when a Document is in a Folder kept inside, its figure appears in no part of the Word file (with or without comments) or the shared page while verdicts and visible Passages stay (#4059); fails_when=any Word XML part or shared page HTML leaks the walled figure, or drops verdicts or unwalled reasons.
    test("withholds walled figures across every Word part (with and without comments) and shared page while keeping verdicts and visible reasons", async () => {
      const fx = await setupFixture(language);
      await fx.wallSecret();

      // 1. Word file WITH comments: secretFigure and walled source name/location in NONE of the .docx parts; verdicts and visible Open Report stay.
      const docxWithComments = await inspectDocx(fx.core, fx.mind.id, {
        commentFailedChecks: true,
      });
      const keptInside =
        language === "zh-CN" ? "仅在“机密文件夹”内使用" : "Kept inside Private Folder";
      expect(docxWithComments.allText).not.toContain(fx.secretFigure);
      expect(docxWithComments.allText).not.toContain(fx.secretDoc.name);
      const comments = docxWithComments.part("word/comments.xml");
      const footnotes = docxWithComments.part("word/footnotes.xml");
      const plainContradicted =
        language === "zh-CN" ? "与文档矛盾。" : "Contradicted by your Documents.";
      const plainUnsupported = language === "zh-CN" ? "无依据。" : "Unsupported by your Documents.";
      expect(comments).toContain(plainContradicted);
      expect(comments).toContain(plainUnsupported);
      expect(comments).toContain(keptInside);
      expect(footnotes).toContain(keptInside);
      expect(footnotes).not.toContain(fx.secretDoc.name);
      // Visible Open Report quote on sentence 2 (readBeyondEvidence walled) stays.
      expect(comments).toContain(fx.openQuote);
      // Visible verdict on Citation 3 (verdictDocuments: [openDoc.id]) stays.
      expect(comments).toContain(fx.visibleVerdict);
      // Visible candidate in recordCites stays; walled candidate does not.
      expect(comments).toContain(fx.openDoc.name);
      expect(comments).not.toContain(fx.secretDoc.name);

      // 2. Word file WITHOUT comments: secretFigure and secretDoc.name in NONE of the .docx parts.
      const docxWithoutComments = await inspectDocx(fx.core, fx.mind.id, {
        commentFailedChecks: false,
      });
      expect(docxWithoutComments.allText).not.toContain(fx.secretFigure);
      expect(docxWithoutComments.allText).not.toContain(fx.secretDoc.name);
      expect(docxWithoutComments.files.has("word/comments.xml")).toBe(false);

      // 3. Shared page WITH citation cards: secretFigure and secretDoc.name nowhere in HTML; verdicts and visible Passages/verdicts stay.
      const shared = await inspectSharePage(fx.core, fx.mind.id, { citationCards: true });
      expect(shared.html).not.toContain(fx.secretFigure);
      expect(shared.html).not.toContain(fx.secretDoc.name);
      const contradictedHeading = language === "zh-CN" ? "与文档矛盾" : "Contradicted";
      // Card 1 (Open Report, verdictDocuments includes Secret Ledger): heading & open quote stay, verdict withheld.
      const card1 = shared.document.getElementById("card-1");
      expect(card1?.querySelector(".card-heading")?.textContent?.trim()).toBe(contradictedHeading);
      expect(card1?.querySelector(".card-verdict")).toBeNull();
      expect(card1?.textContent).toContain(fx.openQuote);
      // Card 2 (Open Report, legacy absent verdictDocuments): heading stays, verdict withheld.
      const card2 = shared.document.getElementById("card-2");
      expect(card2?.querySelector(".card-heading")?.textContent?.trim()).toBe(contradictedHeading);
      expect(card2?.querySelector(".card-verdict")).toBeNull();
      // Card 3 (Open Report, verdictDocuments: [openDoc.id] only): visible verdict stays!
      const card3 = shared.document.getElementById("card-3");
      expect(card3?.querySelector(".card-heading")?.textContent?.trim()).toBe(contradictedHeading);
      expect(card3?.querySelector(".card-verdict")?.textContent?.trim()).toBe(fx.visibleVerdict);
      // Card 4 (Secret Ledger directly): heading stays, source/spoken show keptInside with no location, verdict/quote/passage withheld.
      const card4 = shared.document.getElementById("card-4");
      expect(card4?.querySelector(".card-heading")?.textContent?.trim()).toBe(contradictedHeading);
      expect(card4?.querySelector(".card-source")?.textContent).toContain(keptInside);
      expect(card4?.querySelector(".card-source")?.textContent).not.toContain("p. 1");
      expect(card4?.querySelector(".card-source")?.textContent).not.toContain("第 1 页");
      expect(card4?.getAttribute("aria-label")).toContain(keptInside);
      expect(card4?.getAttribute("aria-label")).not.toContain("page 1");
      expect(card4?.getAttribute("aria-label")).not.toContain("第 1 页");
      expect(card4?.querySelector(".card-verdict")).toBeNull();
      expect(card4?.textContent).not.toContain(fx.secretFigure);
      const sharePreview = await fx.core.previewSharePage(fx.mind.id, {
        format: "share-page",
        citationCards: true,
      });
      expect(sharePreview.documents.map((doc) => doc.name)).not.toContain(fx.secretDoc.name);

      // 4. Shared page WITHOUT citation cards, Markdown, plain HTML, PDF, and source pack carry no walled secretFigure or secretDoc.name.
      const sharedPlain = await inspectSharePage(fx.core, fx.mind.id, { citationCards: false });
      expect(sharedPlain.html).not.toContain(fx.secretFigure);
      expect(sharedPlain.html).not.toContain(fx.secretDoc.name);
      const md = decode((await fx.core.exportMind(fx.mind.id, { format: "markdown" })).data);
      expect(md).not.toContain(fx.secretFigure);
      expect(md).not.toContain(fx.secretDoc.name);
      const html = decode((await fx.core.exportMind(fx.mind.id, { format: "html" })).data);
      expect(html).not.toContain(fx.secretFigure);
      expect(html).not.toContain(fx.secretDoc.name);
      await fx.core.exportMind(fx.mind.id, { format: "pdf" });
      const printedPdf = fx.printed.at(-1);
      const pdfAll = `${printedPdf?.body ?? ""}\n${(printedPdf?.notes ?? []).join("\n")}`;
      expect(pdfAll).not.toContain(fx.secretFigure);
      expect(pdfAll).not.toContain(fx.secretDoc.name);
      await fx.core.exportMind(fx.mind.id, { format: "source-pack" });
      const printedPack = fx.printed.at(-1);
      expect(printedPack?.body ?? "").not.toContain(fx.secretFigure);
      expect(printedPack?.body ?? "").not.toContain(fx.secretDoc.name);
      expect(printedPack?.body ?? "").toContain(keptInside);
      expect(printedPack?.body ?? "").toContain(fx.openQuote);

      // 5. Figure schedule Excel export withholds walled source figures and quotes across every xlsx XML part.
      const savedSchedule = await fx.core.saveFigureScheduleExport(fx.mind.id);
      expect(savedSchedule.status).toBe("saved");
      if (savedSchedule.status === "saved") {
        const xlsxFiles = unzip(await readFile(savedSchedule.file.path));
        const xlsxText = [...xlsxFiles.entries()]
          .filter(([name]) => name.endsWith(".xml"))
          .map(([, bytes]) => bytes.toString("utf8"))
          .join("\n");
        expect(xlsxText).not.toContain(fx.secretFigure);
        expect(xlsxText).not.toContain(fx.secretQuote);
        expect(xlsxText).toContain("$100,000");
      }
    });

    // protects=an imported Word file exported via wordPatch also withholds walled figures across every zip part with and without comments (#4059); fails_when=wordPatch leaks walled figures into word/comments.xml or any other part.
    test("withholds walled figures in an imported Word file (wordPatch)", async () => {
      const fx = await setupFixture(language);
      // Create a base .docx via native export of a clean Note, then import it so wordPatch runs.
      const seed = await fx.core.createMind({ title: "Imported" });
      const seedClient = await connectToMind(fx.core, seed.id);
      writeMind(seedClient, [paragraph(text("Base paragraph."))]);
      await seedClient.settled();
      const baseBytes = Buffer.from((await fx.core.exportMind(seed.id, { format: "docx" })).data);

      const { mindId, client } = await importWordBytes(fx.core, fx.sources, baseBytes, {
        origin: "own",
      });
      writeMind(client, fx.blocks);
      await client.settled();

      await fx.wallSecret();

      const patchedWithComments = await inspectDocx(fx.core, mindId, {
        commentFailedChecks: true,
      });
      expect(patchedWithComments.allText).not.toContain(fx.secretFigure);
      expect(patchedWithComments.part("word/comments.xml")).toContain(
        language === "zh-CN" ? "与文档矛盾" : "Contradicted",
      );
      expect(patchedWithComments.part("word/comments.xml")).toContain(fx.visibleVerdict);

      const patchedNoComments = await inspectDocx(fx.core, mindId, {
        commentFailedChecks: false,
      });
      expect(patchedNoComments.allText).not.toContain(fx.secretFigure);
    });

    // protects=a Note inside the same kept-inside Folder keeps its own Folder's reasons in Word and shared page, matching the check record (#4059); fails_when=a Note inside a kept-inside Folder loses reasons drawn from Documents inside its own Folder.
    test("keeps reasons for a Note inside the same kept-inside Folder, matching the check record", async () => {
      const fx = await setupFixture(language);
      const folder = await fx.wallSecret();
      await fx.core.moveToFolder({ mindIds: [fx.mind.id], folderId: folder.id });

      const docx = await inspectDocx(fx.core, fx.mind.id, { commentFailedChecks: true });
      expect(docx.part("word/comments.xml")).toContain(fx.secretFigure);

      const shared = await inspectSharePage(fx.core, fx.mind.id, { citationCards: true });
      expect(shared.html).toContain(fx.secretFigure);
    });

    // protects=asking a connected AI to fix Contradicted sentences strips walled and out-of-reach quotes while keeping open quotes, and read_mind never carries check reasons (#4059); fails_when=askAgent leaks a walled or out-of-reach quote, drops an open quote, or read_mind carries walled check reasons.
    test("strips walled and out-of-reach quotes in fix requests while keeping open quotes, and read_mind carries no check reasons", async () => {
      const fx = await setupFixture(language, true);
      const openFolder = await fx.core.createLibraryGroup({ name: "Open Work", description: "" });
      const otherFolder = await fx.core.createLibraryGroup({ name: "Other Work", description: "" });
      const [otherDoc] = await addAndProcess(fx.core, [
        await writeSourceFile(
          fx.sources,
          "Other Memo.txt",
          "Other memo states capex was $444,000.",
        ),
      ]);
      if (!otherDoc) throw new Error("Expected Other Memo Document");
      await fx.core.moveToFolder({
        mindIds: [fx.mind.id],
        documentIds: [fx.openDoc.id],
        folderId: openFolder.id,
      });
      await fx.core.assignDocumentGroup(otherDoc.id, otherFolder.id);
      const sOpen = "Gross margin reached 40% in Q3.";
      const sOther = "Capex was zero in Q3.";
      const client = await connectToMind(fx.core, fx.mind.id);
      writeMind(client, [
        ...fx.blocks,
        paragraph(
          text(sOpen, [
            checkMark(
              [{ documentId: fx.openDoc.id, contentHash: fx.openDoc.contentHash }],
              "c-open-only",
              "contradicted",
              sOpen,
              { says: fx.visibleVerdict, evidence: fx.openEvidence },
            ),
          ]),
        ),
        paragraph(
          text(sOther, [
            checkMark(
              [{ documentId: fx.openDoc.id, contentHash: fx.openDoc.contentHash }],
              "c-other-reach",
              "contradicted",
              sOther,
              {
                says: "Other memo states capex was $444,000.",
                evidence: fx.openEvidence,
                readBeyondEvidence: [otherDoc.id],
              },
            ),
          ]),
        ),
      ]);
      await client.settled();

      const { pairing, launch } = await fx.core.connectAgent({
        name: "VS Code",
        client: "vscode",
        folderIds: [openFolder.id],
        propose: true,
      });
      const agent = await connectLegacyAgent(launch);
      try {
        // 1. Before any Folder is kept inside: agent reach still strips unshared otherDoc quote while keeping open quote.
        await fx.core.askAgent({
          pairingId: pairing.id,
          mindId: fx.mind.id,
          ask: {
            kind: "fix",
            sentences: [
              {
                sentence: sOther,
                verdict: "contradicted",
                checkId: "c-other-reach",
                quote: "Other memo states capex was $444,000.",
              },
              {
                sentence: sOpen,
                verdict: "contradicted",
                checkId: "c-open-only",
                quote: fx.openQuote,
              },
            ],
          },
        });
        const reachBody = resultText(await agent.callTool({ name: "read_request", arguments: {} }));
        expect(reachBody).toContain(sOther);
        expect(reachBody).not.toContain("$444,000");
        expect(reachBody).toContain(sOpen);
        expect(reachBody).toContain(fx.openQuote);

        // 2. With Secret Ledger kept inside: walled quote is stripped while open quote stays, and read_mind carries no check reasons.
        await fx.wallSecret();
        await fx.core.askAgent({
          pairingId: pairing.id,
          mindId: fx.mind.id,
          ask: {
            kind: "fix",
            sentences: [
              {
                sentence: "Net debt was zero in Q3.",
                verdict: "contradicted",
                checkId: "c-secret",
                quote: fx.secretQuote,
              },
              {
                sentence: sOpen,
                verdict: "contradicted",
                checkId: "c-open-only",
                quote: fx.openQuote,
              },
            ],
          },
        });
        const wallBody = resultText(await agent.callTool({ name: "read_request", arguments: {} }));
        expect(wallBody).toContain("Net debt was zero in Q3.");
        expect(wallBody).not.toContain(fx.secretFigure);
        expect(wallBody).toContain(sOpen);
        expect(wallBody).toContain(fx.openQuote);

        const plainMind = resultText(
          await agent.callTool({ name: "read_mind", arguments: { mindId: fx.mind.id } }),
        );
        expect(plainMind).not.toContain(fx.secretFigure);
        const namedMind = resultText(
          await agent.callTool({
            name: "read_mind",
            arguments: { mindId: fx.mind.id, named: true },
          }),
        );
        expect(namedMind).not.toContain(fx.secretFigure);
      } finally {
        await agent.close();
      }
    });

    // protects=Note-conversation fix requests (askInNote) gate quotes against the actual pairing's live reach and Folder walls before formatting, saving, and sending, both for immediate and held turns (#4059); fails_when=an unwalled Document outside the pairing's reach or a walled Document leaks its quote into own_ai_turns or the runner prompt.
    test("Note-conversation fix requests (askInNote) gate quotes against the actual pairing's reach and Folder walls (F2)", async () => {
      const prompts: string[] = [];
      const firstRun = Promise.withResolvers<void>();
      const secondRun = Promise.withResolvers<void>();
      const ownAi: OwnAiRunner = {
        installed: async () => true,
        status: async () => ({ kind: "ready" }),
        choosesModes: () => true,
        async purge() {
          return true;
        },
        async run(request) {
          prompts.push(request.prompt);
          request.started?.();
          if (prompts.length === 1) await firstRun.promise;
          if (prompts.length === 2) secondRun.resolve();
          return { kind: "finished", reply: "Done." };
        },
      };
      const fx = await setupFixture(language, true, ownAi);
      const openFolder = await fx.core.createLibraryGroup({ name: "Open Work", description: "" });
      const otherFolder = await fx.core.createLibraryGroup({ name: "Other Work", description: "" });
      const [otherDoc] = await addAndProcess(fx.core, [
        await writeSourceFile(
          fx.sources,
          "Other Memo.txt",
          "Other memo states capex was $444,000.",
        ),
      ]);
      if (!otherDoc) throw new Error("Expected Other Memo Document");
      await fx.core.moveToFolder({
        mindIds: [fx.mind.id],
        documentIds: [fx.openDoc.id],
        folderId: openFolder.id,
      });
      await fx.core.assignDocumentGroup(otherDoc.id, otherFolder.id);
      const secretFolder = await fx.wallSecret();

      const sOpen = "Gross margin reached 40% in Q3.";
      const sOther = "Capex was zero in Q3.";
      const client = await connectToMind(fx.core, fx.mind.id);
      writeMind(client, [
        ...fx.blocks,
        paragraph(
          text(sOpen, [
            checkMark(
              [{ documentId: fx.openDoc.id, contentHash: fx.openDoc.contentHash }],
              "c-open-only",
              "contradicted",
              sOpen,
              { says: fx.visibleVerdict, evidence: fx.openEvidence },
            ),
          ]),
        ),
        paragraph(
          text(sOther, [
            checkMark(
              [{ documentId: fx.openDoc.id, contentHash: fx.openDoc.contentHash }],
              "c-other-reach",
              "contradicted",
              sOther,
              {
                says: "Other memo states capex was $444,000.",
                evidence: fx.openEvidence,
                readBeyondEvidence: [otherDoc.id],
              },
            ),
          ]),
        ),
      ]);
      await client.settled();

      const { pairing } = await fx.core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [openFolder.id],
        propose: true,
      });
      await fx.core.allowDataFlow("hosted-agents", `agent:${pairing.id}`);

      const fixSentences = [
        {
          sentence: sOther,
          verdict: "contradicted" as const,
          checkId: "c-other-reach",
          quote: "Other memo states capex was $444,000.",
        },
        {
          sentence: "Net debt was zero in Q3.",
          verdict: "contradicted" as const,
          checkId: "c-secret",
          quote: fx.secretQuote,
        },
        {
          sentence: sOpen,
          verdict: "contradicted" as const,
          checkId: "c-open-only",
          quote: fx.openQuote,
        },
      ];

      const started = await fx.core.askInNote({
        mindId: fx.mind.id,
        words: "",
        pairingId: pairing.id,
        fixAsk: true,
        fix: { sentences: fixSentences, language },
      });
      expect(started.kind).toBe("started");
      if (started.kind !== "started") return;

      // Held turn while first turn is running gates at enqueue time, and re-gates at delivery if a
      // Document is moved inside a kept-inside Folder before the held turn starts.
      const held = await fx.core.askInNote({
        mindId: fx.mind.id,
        words: "",
        pairingId: pairing.id,
        conversationId: started.conversationId,
        fixAsk: true,
        fix: { sentences: fixSentences, language },
      });
      expect(held.kind).toBe("sent");
      await fx.core.assignDocumentGroup(fx.openDoc.id, secretFolder.id);
      firstRun.resolve();
      await secondRun.promise;

      const turns = await fx.core.noteConversation(started.conversationId);
      expect(turns.length).toBeGreaterThanOrEqual(2);
      expect(turns[0]?.request).toContain(sOther);
      expect(turns[0]?.request).not.toContain("$444,000");
      expect(turns[0]?.request).not.toContain(fx.secretFigure);
      expect(turns[0]?.request).toContain(fx.openQuote);
      expect(turns[1]?.request).toContain(sOther);
      expect(turns[1]?.request).toContain(sOpen);
      expect(turns[1]?.request).not.toContain("$444,000");
      expect(turns[1]?.request).not.toContain(fx.secretFigure);
      expect(turns[1]?.request).not.toContain(fx.openQuote);
      expect(prompts[0]).not.toContain("$444,000");
      expect(prompts[0]).not.toContain(fx.secretFigure);
      expect(prompts[0]).toContain(fx.openQuote);
      expect(prompts[1]).toContain(sOpen);
      expect(prompts[1]).not.toContain("$444,000");
      expect(prompts[1]).not.toContain(fx.secretFigure);
      expect(prompts[1]).not.toContain(fx.openQuote);
    });

    // protects=a fix message pushed via Send now before the runner registers meanwhile, or held inside a runner/adapter queue while a turn runs, is formatted strictly at delivery after re-running allowFixQuote against current walls (#4059, D1); fails_when=a pre-formatted prompt string keeps an old quote after its Document moves behind a kept-inside Folder.
    test("formats Send now fix requests strictly at delivery across ownAiConversations and runner queues after a Document is walled (D1)", async () => {
      const delivered: { id: string; prompt: string }[] = [];
      let registerMeanwhile:
        | ((send: (id: string, prompt: string | (() => string)) => void) => void)
        | undefined;
      const firstRun = Promise.withResolvers<void>();
      const runnerReady = Promise.withResolvers<void>();
      const ownAi: OwnAiRunner = {
        installed: async () => true,
        status: async () => ({ kind: "ready" }),
        choosesModes: () => true,
        async purge() {
          return true;
        },
        async run(request) {
          request.started?.();
          registerMeanwhile = request.own?.meanwhile as typeof registerMeanwhile;
          runnerReady.resolve();
          await firstRun.promise;
          return { kind: "finished", reply: "Done." };
        },
      };
      const fx = await setupFixture(language, true, ownAi);
      const openFolder = await fx.core.createLibraryGroup({ name: "Open Work", description: "" });
      await fx.core.moveToFolder({
        mindIds: [fx.mind.id],
        documentIds: [fx.openDoc.id],
        folderId: openFolder.id,
      });
      const secretFolder = await fx.wallSecret();

      const sOpen = "Gross margin reached 40% in Q3.";
      const client = await connectToMind(fx.core, fx.mind.id);
      writeMind(client, [
        ...fx.blocks,
        paragraph(
          text(sOpen, [
            checkMark(
              [{ documentId: fx.openDoc.id, contentHash: fx.openDoc.contentHash }],
              "c-open-d1",
              "contradicted",
              sOpen,
              { says: fx.visibleVerdict, evidence: fx.openEvidence },
            ),
          ]),
        ),
      ]);
      await client.settled();

      const { pairing } = await fx.core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [openFolder.id],
        propose: true,
      });
      await fx.core.allowDataFlow("hosted-agents", `agent:${pairing.id}`);

      const started = await fx.core.askInNote({
        mindId: fx.mind.id,
        words: "Initial check.",
        pairingId: pairing.id,
      });
      expect(started.kind).toBe("started");
      if (started.kind !== "started") return;
      await runnerReady.promise;

      const fixSentences = [
        {
          sentence: sOpen,
          verdict: "contradicted" as const,
          checkId: "c-open-d1",
          quote: fx.openQuote,
        },
      ];

      // 1. Hold a fix request while openDoc is open, then click Send now BEFORE meanwhile registers.
      const held = await fx.core.askInNote({
        mindId: fx.mind.id,
        words: "",
        pairingId: pairing.id,
        conversationId: started.conversationId,
        fixAsk: true,
        fix: { sentences: fixSentences, language },
      });
      expect(held.kind).toBe("sent");
      if (held.kind !== "sent") return;
      await fx.core.sendNowInNote(started.conversationId, held.turnId);

      // 2. Move openDoc behind the kept-inside Folder BEFORE meanwhile registers.
      await fx.core.assignDocumentGroup(fx.openDoc.id, secretFolder.id);

      // 3. Runner now registers meanwhile and buffers in its adapter queue until delivery.
      const adapterQueue: { id: string; prompt: string | (() => string) }[] = [];
      registerMeanwhile?.((id, prompt) => {
        adapterQueue.push({ id, prompt });
      });
      for (const item of adapterQueue) {
        delivered.push({
          id: item.id,
          prompt: typeof item.prompt === "function" ? item.prompt() : item.prompt,
        });
      }
      expect(delivered).toHaveLength(1);
      expect(delivered[0]?.prompt).toContain(sOpen);
      expect(delivered[0]?.prompt).not.toContain(fx.openQuote);

      // 4. Positive control: move openDoc back out, queue via already-registered meanwhile while open,
      // and leave open through delivery -> quote is delivered.
      await fx.core.assignDocumentGroup(fx.openDoc.id, openFolder.id);
      adapterQueue.length = 0;
      const heldOpen = await fx.core.askInNote({
        mindId: fx.mind.id,
        words: "",
        pairingId: pairing.id,
        conversationId: started.conversationId,
        fixAsk: true,
        fix: { sentences: fixSentences, language },
      });
      expect(heldOpen.kind).toBe("sent");
      if (heldOpen.kind !== "sent") return;
      await fx.core.sendNowInNote(started.conversationId, heldOpen.turnId);
      expect(adapterQueue).toHaveLength(1);
      const openDelivered =
        typeof adapterQueue[0]?.prompt === "function"
          ? adapterQueue[0].prompt()
          : adapterQueue[0]?.prompt;
      expect(openDelivered).toContain(fx.openQuote);

      // 5. Adapter-queue-then-wall: queue via already-registered meanwhile while open, THEN move
      // openDoc behind the wall BEFORE adapter delivery -> old quote must NOT be delivered.
      adapterQueue.length = 0;
      const heldQueued = await fx.core.askInNote({
        mindId: fx.mind.id,
        words: "",
        pairingId: pairing.id,
        conversationId: started.conversationId,
        fixAsk: true,
        fix: { sentences: fixSentences, language },
      });
      expect(heldQueued.kind).toBe("sent");
      if (heldQueued.kind !== "sent") return;
      await fx.core.sendNowInNote(started.conversationId, heldQueued.turnId);
      expect(adapterQueue).toHaveLength(1);
      await fx.core.assignDocumentGroup(fx.openDoc.id, secretFolder.id);
      const walledAfterQueue =
        typeof adapterQueue[0]?.prompt === "function"
          ? adapterQueue[0].prompt()
          : adapterQueue[0]?.prompt;
      firstRun.resolve();

      expect(walledAfterQueue).toContain(sOpen);
      expect(walledAfterQueue).not.toContain(fx.openQuote);
    });

    // protects=walled Citations withhold their source name and location across Word (comments, footnotes, Bibliography, listed citations, APA), shared page (found, not-found, contradicted cards), source pack, and Comparison exports (#4059); fails_when=any export reveals the walled Document's name or page location.
    test("withholds walled Citation source name and location across Bibliography, listed, APA, not-found/found cards, and Comparison exports (F4)", async () => {
      const fx = await setupFixture(language);
      const client = await connectToMind(fx.core, fx.mind.id);
      const tableId = randomUUID();
      const qId = randomUUID();
      writeMind(client, [
        paragraph(
          text("Direct found "),
          citationNode(fx.secretDoc, "found", fx.secretQuote, {
            pageFrom: 7,
            pageTo: 7,
            location: { kind: "page", from: 7, to: 7 },
          }),
          text(" Direct missing "),
          citationNode(fx.secretDoc, "not-found", fx.secretQuote, {
            pageFrom: 8,
            pageTo: 8,
            location: { kind: "page", from: 8, to: 8 },
          }),
          text(" Open found "),
          citationNode(fx.openDoc, "found", fx.openQuote, {
            pageFrom: 2,
            pageTo: 2,
            location: { kind: "page", from: 2, to: 2 },
          }),
          text(" Workbook figure "),
          {
            type: CALCULATED_FIGURE_NODE,
            attrs: {
              id: "fig-wb-secret",
              analysisId: null,
              figure: {
                label: "Secret Workbook Total",
                formula: "",
                inputs: [
                  {
                    name: "b2",
                    label: "Secret Debt",
                    citation: {
                      passageId: `p-${fx.secretDoc.id}`,
                      documentId: fx.secretDoc.id,
                      documentName: fx.secretDoc.name,
                      contentHash: fx.secretDoc.contentHash,
                      pageFrom: 7,
                      pageTo: 7,
                      location: { kind: "page", from: 7, to: 7 },
                      quote: fx.secretQuote,
                      check: "found",
                      checkReason: null,
                    },
                    number: {
                      chars: "914,200",
                      at: fx.secretQuote.indexOf("914,200"),
                      value: 914200,
                      scale: 1,
                      scaleWord: null,
                      unit: { kind: "plain" },
                      decimals: 0,
                      approximate: false,
                      reading: null,
                    },
                    cell: { sheet: "SecretSheet", ref: "B2", stored: 914200 },
                    unitStatement: null,
                  },
                ],
                value: 914200,
                unit: { kind: "plain" },
                approximate: false,
                shown: "914,200",
                show: { language, as: "number", decimals: 0, scale: null },
                literals: [],
                engine: FORMULA_VERSION,
                written: null,
                workbook: {
                  cell: {
                    sheet: "SecretSheet",
                    ref: "B4",
                    label: "Total Debt",
                    formula: "SUM(B2:B3)",
                    value: 914200,
                    input: {
                      name: "b4",
                      label: "Total Debt",
                      citation: {
                        passageId: `p-${fx.secretDoc.id}`,
                        documentId: fx.secretDoc.id,
                        documentName: fx.secretDoc.name,
                        contentHash: fx.secretDoc.contentHash,
                        pageFrom: 7,
                        pageTo: 7,
                        location: { kind: "page", from: 7, to: 7 },
                        quote: fx.secretQuote,
                        check: "found",
                        checkReason: null,
                      },
                      number: {
                        chars: "914,200",
                        at: fx.secretQuote.indexOf("914,200"),
                        value: 914200,
                        scale: 1,
                        scaleWord: null,
                        unit: { kind: "plain" },
                        decimals: 0,
                        approximate: false,
                        reading: null,
                      },
                      cell: { sheet: "SecretSheet", ref: "B4", stored: 914200 },
                      unitStatement: null,
                    },
                  },
                  steps: [],
                  formulaCells: 1,
                  moreInputs: 0,
                  saved: 914200,
                  savedShown: "914,200",
                  text: null,
                  changes: [],
                  kept: [],
                  engine: 1,
                },
              },
            },
          },
        ),
        {
          type: COMPARISON_TABLE_NODE,
          attrs: {
            id: tableId,
            title: "Debt Comparison",
            questions: [{ id: qId, text: "Debt", name: "Debt" }],
          },
          content: [
            {
              type: "comparisonRow",
              attrs: { documentId: fx.secretDoc.id, documentName: fx.secretDoc.name },
              content: [
                {
                  type: "comparisonCell",
                  attrs: { questionId: qId, status: "done" },
                  content: [
                    paragraph(
                      text("Reported figure "),
                      citationNode(fx.secretDoc, "found", fx.secretQuote, {
                        pageFrom: 9,
                        pageTo: 9,
                        location: { kind: "page", from: 9, to: 9 },
                      }),
                    ),
                  ],
                },
              ],
            },
          ],
        },
      ]);
      await client.settled();
      await fx.wallSecret();

      const keptInside =
        language === "zh-CN" ? "仅在“机密文件夹”内使用" : "Kept inside Private Folder";

      // Word with Bibliography and comments
      client.doc.transact(() => {
        setBibliographyShown(client.doc.getMap<unknown>(MIND_SETTINGS_FIELD), true);
      });
      await client.settled();
      const withBib = await inspectDocx(fx.core, fx.mind.id, { commentFailedChecks: true });
      expect(withBib.allText).not.toContain(fx.secretDoc.name);
      expect(withBib.allText).not.toContain("SecretSheet");
      expect(withBib.allText).not.toContain("SUM(B2:B3)");
      expect(withBib.allText).not.toContain("p. 7");
      expect(withBib.allText).not.toContain("p. 8");
      expect(withBib.allText).not.toContain("p. 9");
      expect(withBib.allText).not.toContain("第 7 页");
      expect(withBib.allText).not.toContain("第 8 页");
      expect(withBib.allText).toContain(keptInside);
      expect(withBib.allText).toContain(fx.openDoc.name);

      // Word with listed citations
      const listed = await inspectDocx(fx.core, fx.mind.id, {
        citationPlace: "list",
        commentFailedChecks: true,
      });
      expect(listed.allText).not.toContain(fx.secretDoc.name);
      expect(listed.allText).not.toContain("p. 7");
      expect(listed.allText).not.toContain("第 7 页");
      expect(listed.allText).toContain(keptInside);

      // Word with non-Numbered citation style (APA)
      await fx.core.setMindCitationStyle(fx.mind.id, "apa");
      const apa = await inspectDocx(fx.core, fx.mind.id, { commentFailedChecks: true });
      expect(apa.allText).not.toContain(fx.secretDoc.name);
      expect(apa.allText).not.toContain("SecretSheet");
      expect(apa.allText).not.toContain("SUM(B2:B3)");
      expect(apa.allText).not.toContain("p. 7");
      expect(apa.allText).not.toContain("p. 8");
      expect(apa.allText).toContain(keptInside);
      await fx.core.setMindCitationStyle(fx.mind.id, "numbered");

      // Shared page: found & not-found walled cards show keptInside and zero location/doc name
      const shared = await inspectSharePage(fx.core, fx.mind.id, { citationCards: true });
      expect(shared.html).not.toContain(fx.secretDoc.name);
      expect(shared.html).not.toContain("p. 7");
      expect(shared.html).not.toContain("p. 8");
      expect(shared.html).not.toContain("page 7");
      expect(shared.html).not.toContain("page 8");
      expect(shared.html).not.toContain("第 7 页");
      expect(shared.html).not.toContain("第 8 页");
      expect(shared.html).toContain(keptInside);

      // Comparison XLSX and CSV exports withhold walled Document name, location, and quote
      const savedXlsx = await fx.core.saveComparisonExport({ mindId: fx.mind.id, tableId });
      expect(savedXlsx.status).toBe("saved");
      if (savedXlsx.status === "saved") {
        const xml = [...unzip(await readFile(savedXlsx.file.path)).entries()]
          .filter(([name]) => name.endsWith(".xml"))
          .map(([, bytes]) => bytes.toString("utf8"))
          .join("\n");
        expect(xml).not.toContain(fx.secretDoc.name);
        expect(xml).not.toContain(fx.secretFigure);
        expect(xml).not.toContain("p. 9");
        expect(xml).not.toContain("第 9 页");
        expect(xml).toContain(keptInside);
      }
      const savedCsv = await fx.core.saveComparisonCsvExport({ mindId: fx.mind.id, tableId });
      expect(savedCsv.status).toBe("saved");
      if (savedCsv.status === "saved") {
        const csv = await readFile(savedCsv.file.path, "utf8");
        expect(csv).not.toContain(fx.secretDoc.name);
        expect(csv).not.toContain(fx.secretFigure);
        expect(csv).not.toContain("p. 9");
        expect(csv).not.toContain("第 9 页");
        expect(csv).toContain(keptInside);
      }
    });

    // protects=deleted Document ids resolving by contentHash to a live walled Document, and gone Documents under a wall, are withheld across Word (with and without comments), shared page, and source pack (#4059); fails_when=hash-resolved walled Documents or gone Documents under a wall leak figures into exported files.
    test("withholds deleted-id hash-resolved walled Documents and gone Documents under a wall in Word, shared page, and source pack", async () => {
      const fx = await setupFixture(language);
      const goneFigure = language === "zh-CN" ? "731,500 元" : "$731,500";
      const goneQuote =
        language === "zh-CN"
          ? `已删密件载明备用金为 ${goneFigure}。`
          : `Deleted Vault states reserve was ${goneFigure}.`;
      const [goneDoc] = await addAndProcess(fx.core, [
        await writeSourceFile(fx.sources, "Deleted Vault.txt", goneQuote),
      ]);
      if (!goneDoc) throw new Error("Expected Deleted Vault Document");
      const hashToSecretEvidence = {
        ...fx.secretEvidence,
        documentId: "deleted-prior-doc-id",
        documentName: "Prior Copy.txt",
      };
      const hashMind = await fx.core.createMind({ title: "Hash & Gone" });
      const client = await connectToMind(fx.core, hashMind.id);
      writeMind(client, [
        paragraph(
          text("Prior copy debt was zero.", [
            checkMark(
              [{ documentId: fx.openDoc.id, contentHash: fx.openDoc.contentHash }],
              "c-hash-secret",
              "contradicted",
              "Prior copy debt was zero.",
              { says: fx.secretSays, evidence: hashToSecretEvidence },
            ),
          ]),
          {
            type: "citation",
            attrs: {
              ...hashToSecretEvidence,
              check: "contradicted",
              verdict: fx.secretSays,
              verdictDocuments: ["deleted-prior-doc-id"],
            },
          },
        ),
        paragraph(
          text("Reserve was zero.", [
            checkMark(
              [{ documentId: fx.openDoc.id, contentHash: fx.openDoc.contentHash }],
              "c-gone",
              "contradicted",
              "Reserve was zero.",
              {
                says: goneQuote,
                evidence: fx.openEvidence,
                readBeyondEvidence: [goneDoc.id],
              },
            ),
          ]),
          citationNode(fx.openDoc, "contradicted", fx.openQuote, {
            verdict: goneQuote,
            verdictDocuments: [fx.openDoc.id, goneDoc.id],
          }),
          citationNode(goneDoc, "not-found", goneQuote),
        ),
      ]);
      await client.settled();

      // Delete Deleted Vault so no live Document matches its id or contentHash.
      await fx.core.deleteDocument(goneDoc.id);

      // 1. With no kept-inside Folder: both hash-resolved Secret Ledger and gone Document's stored reason show as today.
      const docxOpen = await inspectDocx(fx.core, hashMind.id, { commentFailedChecks: true });
      expect(docxOpen.part("word/comments.xml")).toContain(fx.secretFigure);
      expect(docxOpen.part("word/comments.xml")).toContain(goneFigure);
      const sharedOpen = await inspectSharePage(fx.core, hashMind.id, { citationCards: true });
      expect(sharedOpen.html).toContain(fx.secretFigure);
      expect(sharedOpen.html).toContain(goneFigure);

      // 2. With a kept-inside Folder (containing Secret Ledger): BOTH the hash-resolved walled
      //    Document and the gone Document are withheld across Word (with/without comments),
      //    shared page, and source pack.
      await fx.wallSecret();
      const docxWith = await inspectDocx(fx.core, hashMind.id, { commentFailedChecks: true });
      expect(docxWith.allText).not.toContain(fx.secretFigure);
      expect(docxWith.allText).not.toContain(goneFigure);
      const docxWithout = await inspectDocx(fx.core, hashMind.id, { commentFailedChecks: false });
      expect(docxWithout.allText).not.toContain(fx.secretFigure);
      expect(docxWithout.allText).not.toContain(goneFigure);
      const sharedWall = await inspectSharePage(fx.core, hashMind.id, { citationCards: true });
      expect(sharedWall.html).not.toContain(fx.secretFigure);
      expect(sharedWall.html).not.toContain(goneFigure);
      await fx.core.exportMind(hashMind.id, { format: "source-pack" });
      const packBody = fx.printed.at(-1)?.body ?? "";
      expect(packBody).not.toContain(fx.secretFigure);
      expect(packBody).not.toContain(goneFigure);
    });

    // protects=a carried Answer check with an unrecorded deciding Citation beside a rechecked sibling Citation withholds the unrecorded verdict in Word and shared page while keeping a tracked deciding Citation's visible verdict (#4053, #4059); fails_when=rechecking a sibling Citation exposes an unrecorded deciding Citation's walled figure in Word or shared page.
    test("withholds an unrecorded deciding Citation verdict in carried Answer checks in Word and shared page beside a rechecked sibling", async () => {
      const fx = await setupFixture(language);
      const [openC, extraOpen] = await addAndProcess(fx.core, [
        await writeSourceFile(fx.sources, "Open C.txt", "South Pier logged 44 berths in Q3."),
        await writeSourceFile(fx.sources, "Extra Open.txt", "Public addendum."),
      ]);
      if (!openC || !extraOpen) throw new Error("Expected extra open Documents");

      const buildAnswer = (decidingTracked: boolean) => ({
        id: decidingTracked ? "ans-tracked" : "ans-legacy",
        status: "done" as const,
        text: "Gross margin reached 25%[^1] across 44 berths[^2].",
        figures: [],
        citations: [
          {
            marker: 1,
            passageId: "p-open-1",
            documentId: fx.openDoc.id,
            documentName: fx.openDoc.name,
            contentHash: fx.openDoc.contentHash,
            pageFrom: 1,
            pageTo: 1,
            location: null,
            quote: fx.openQuote,
            check: "contradicted" as const,
            checkReason: null,
            judgedAt: ASKED,
            verdict: decidingTracked ? fx.visibleVerdict : fx.mixedSays,
            ...(decidingTracked && { verdictDocuments: [fx.openDoc.id, extraOpen.id] }),
          },
          {
            marker: 2,
            passageId: "p-open-c",
            documentId: openC.id,
            documentName: openC.name,
            contentHash: openC.contentHash,
            pageFrom: 1,
            pageTo: 1,
            location: null,
            quote: "South Pier logged 44 berths in Q3.",
            check: "found" as const,
            checkReason: null,
            judgedAt: ASKED,
            verdictDocuments: [openC.id, extraOpen.id],
          },
        ],
      });

      const legacyMind = await fx.core.createMind({ title: "Carried legacy" });
      const trackedMind = await fx.core.createMind({ title: "Carried tracked" });
      const legacyClient = await connectToMind(fx.core, legacyMind.id);
      const trackedClient = await connectToMind(fx.core, trackedMind.id);
      const legacyAnswer = buildAnswer(false);
      const trackedAnswer = buildAnswer(true);
      writeMind(legacyClient, withAnswerChecks(pageBlocks(legacyAnswer), legacyAnswer, null));
      writeMind(trackedClient, withAnswerChecks(pageBlocks(trackedAnswer), trackedAnswer, null));
      await legacyClient.settled();
      await trackedClient.settled();

      await fx.wallSecret();

      const legacyDocx = await inspectDocx(fx.core, legacyMind.id, { commentFailedChecks: true });
      expect(legacyDocx.allText).not.toContain(fx.secretFigure);
      const legacyDocxPlain = await inspectDocx(fx.core, legacyMind.id, {
        commentFailedChecks: false,
      });
      expect(legacyDocxPlain.allText).not.toContain(fx.secretFigure);
      const legacyShare = await inspectSharePage(fx.core, legacyMind.id, { citationCards: true });
      expect(legacyShare.html).not.toContain(fx.secretFigure);

      const trackedDocx = await inspectDocx(fx.core, trackedMind.id, { commentFailedChecks: true });
      expect(trackedDocx.part("word/comments.xml")).toContain(fx.visibleVerdict);
      const trackedShare = await inspectSharePage(fx.core, trackedMind.id, { citationCards: true });
      expect(trackedShare.html).toContain(fx.visibleVerdict);
    });

    // protects=a text figure showing a walled workbook's cell text is withheld across HTML, Markdown, Word (numbered and APA), PDF, shared page, and Comparison XLSX/CSV exports while staying intact with no wall or inside the same kept-inside Folder (#4059); fails_when=export emits the walled workbook cell's shown text.
    test("withholds walled workbook text figure cell text across HTML, Markdown, Word, PDF, shared page, and Comparison exports", async () => {
      const fx = await setupFixture(language);
      const secretCellText =
        language === "zh-CN" ? "机密补充条款九一四" : "Confidential Side-Letter Clause 914";
      const openCellText = language === "zh-CN" ? "公开标准条款一八" : "Public Standard Clause 18";
      const makeTextFigure = (doc: Document, cellText: string, id: string): JSONContent => ({
        type: CALCULATED_FIGURE_NODE,
        attrs: {
          id,
          analysisId: null,
          figure: {
            label: "Clause text",
            formula: "",
            inputs: [],
            value: cellText,
            unit: { kind: "plain" },
            approximate: false,
            shown: cellText,
            show: { language, as: null, decimals: null, scale: null },
            literals: [],
            engine: FORMULA_VERSION,
            written: null,
            workbook: {
              cell: {
                sheet: "SecretSheet",
                ref: "C4",
                label: "Clause",
                formula: "IF(B4>0, C2, C3)",
                value: cellText,
                input: null,
              },
              steps: [],
              formulaCells: 1,
              moreInputs: 0,
              saved: cellText,
              savedShown: cellText,
              text: {
                value: cellText,
                citation: {
                  passageId: `p-${doc.id}`,
                  documentId: doc.id,
                  documentName: doc.name,
                  contentHash: doc.contentHash,
                  pageFrom: 1,
                  pageTo: 1,
                  location: { kind: "rows", sheet: "SecretSheet", from: 4, to: 4 },
                  quote: cellText,
                  check: "found",
                  checkReason: null,
                },
              },
              changes: [],
              kept: [],
              engine: 1,
            },
          },
        },
      });

      const tableId = randomUUID();
      const qId = randomUUID();
      const client = await connectToMind(fx.core, fx.mind.id);
      writeMind(client, [
        paragraph(
          text("Walled clause: "),
          makeTextFigure(fx.secretDoc, secretCellText, "fig-wb-text-secret"),
          text(". Open clause: "),
          makeTextFigure(fx.openDoc, openCellText, "fig-wb-text-open"),
          text("."),
        ),
        {
          type: COMPARISON_TABLE_NODE,
          attrs: {
            id: tableId,
            title: "Clause Comparison",
            questions: [{ id: qId, text: "Clause", name: "Clause" }],
          },
          content: [
            {
              type: "comparisonRow",
              attrs: { documentId: fx.secretDoc.id, documentName: fx.secretDoc.name },
              content: [
                {
                  type: "comparisonCell",
                  attrs: { questionId: qId, status: "done" },
                  content: [
                    paragraph(makeTextFigure(fx.secretDoc, secretCellText, "fig-wb-text-cell")),
                  ],
                },
              ],
            },
          ],
        },
      ]);
      await client.settled();

      // 1. With no wall: both cell texts export as today.
      const mdOpen = decode((await fx.core.exportMind(fx.mind.id, { format: "markdown" })).data);
      expect(mdOpen).toContain(secretCellText);
      expect(mdOpen).toContain(openCellText);

      // 2. With Secret Ledger kept inside: secretCellText is withheld everywhere; openCellText stays.
      const folder = await fx.wallSecret();
      const keptInside =
        language === "zh-CN" ? "仅在“机密文件夹”内使用" : "Kept inside Private Folder";

      const mdWalled = decode((await fx.core.exportMind(fx.mind.id, { format: "markdown" })).data);
      expect(mdWalled).not.toContain(secretCellText);
      expect(mdWalled).toContain(keptInside);
      expect(mdWalled).toContain(openCellText);

      const htmlWalled = decode((await fx.core.exportMind(fx.mind.id, { format: "html" })).data);
      expect(htmlWalled).not.toContain(secretCellText);
      expect(htmlWalled).toContain(keptInside);
      expect(htmlWalled).toContain(openCellText);

      const docxNumbered = await inspectDocx(fx.core, fx.mind.id, { commentFailedChecks: true });
      expect(docxNumbered.allText).not.toContain(secretCellText);
      expect(docxNumbered.allText).toContain(keptInside);
      expect(docxNumbered.allText).toContain(openCellText);

      await fx.core.setMindCitationStyle(fx.mind.id, "apa");
      const docxApa = await inspectDocx(fx.core, fx.mind.id, { commentFailedChecks: true });
      expect(docxApa.allText).not.toContain(secretCellText);
      expect(docxApa.allText).toContain(keptInside);
      expect(docxApa.allText).toContain(openCellText);
      await fx.core.setMindCitationStyle(fx.mind.id, "numbered");

      await fx.core.exportMind(fx.mind.id, { format: "pdf" });
      const printedPdf = fx.printed.at(-1);
      const pdfAll = `${printedPdf?.body ?? ""}\n${(printedPdf?.notes ?? []).join("\n")}`;
      expect(pdfAll).not.toContain(secretCellText);
      expect(pdfAll).toContain(keptInside);
      expect(pdfAll).toContain(openCellText);

      const shared = await inspectSharePage(fx.core, fx.mind.id, { citationCards: true });
      expect(shared.html).not.toContain(secretCellText);
      expect(shared.html).toContain(keptInside);
      expect(shared.html).toContain(openCellText);

      const savedXlsx = await fx.core.saveComparisonExport({ mindId: fx.mind.id, tableId });
      expect(savedXlsx.status).toBe("saved");
      if (savedXlsx.status === "saved") {
        const xml = [...unzip(await readFile(savedXlsx.file.path)).entries()]
          .filter(([name]) => name.endsWith(".xml"))
          .map(([, bytes]) => bytes.toString("utf8"))
          .join("\n");
        expect(xml).not.toContain(secretCellText);
        expect(xml).toContain(keptInside);
      }
      const savedCsv = await fx.core.saveComparisonCsvExport({ mindId: fx.mind.id, tableId });
      expect(savedCsv.status).toBe("saved");
      if (savedCsv.status === "saved") {
        const csv = await readFile(savedCsv.file.path, "utf8");
        expect(csv).not.toContain(secretCellText);
        expect(csv).toContain(keptInside);
      }

      // 3. Inside the same kept-inside Folder: secretCellText stays intact.
      await fx.core.moveToFolder({ mindIds: [fx.mind.id], folderId: folder.id });
      const mdInside = decode((await fx.core.exportMind(fx.mind.id, { format: "markdown" })).data);
      expect(mdInside).toContain(secretCellText);
    });
  },
);

describe("walled stored Document id resolving by contentHash to an open live Document (#4053, #4059)", () => {
  // protects=when a Citation or check evidence stores a walled Document id that resolves by contentHash to an open live Document, Word footnotes/comments, sentence checks, and shared page cards all withhold its verdict and quote via the shared WallGate while keeping Citations of the open Document itself visible (#4053, #4059); fails_when=hash resolution drops the wall check on the stored Document id.
  test("withholds verdict, reason, and quote across footnoteOf, citationCard, and failedSentences", () => {
    const openDoc = { id: "open-live", name: "Open Report", contentHash: "hash-shared" };
    const secretFigure = "$914,200";
    const secretVerdict = `Private Copy says ${secretFigure}.`;
    const openVerdict = "Open Report says 18%.";
    const gate = createWallGate({
      documents: [openDoc],
      keptInside: (id) => (id === "secret-stored" ? "Private Folder" : null),
      hasWall: true,
    });
    const t = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
      translate("en", key, params);

    const walledStoredCite = {
      passageId: "p-stored",
      documentId: "secret-stored",
      documentName: "Private Copy",
      contentHash: "hash-shared",
      pageFrom: 1,
      pageTo: 1,
      location: { kind: "page" as const, from: 1, to: 1 },
      quote: `Stored quote ${secretFigure}`,
      check: "contradicted" as const,
      verdict: secretVerdict,
      verdictDocuments: ["secret-stored"],
    };
    const openCite = {
      ...walledStoredCite,
      documentId: "open-live",
      documentName: "Open Report",
      quote: "Open quote 18%",
      verdict: openVerdict,
      verdictDocuments: ["open-live"],
    };

    const walledFootnote = footnoteOf(
      walledStoredCite,
      [openDoc],
      [],
      "en",
      { readableQuote: (attrs) => attrs.quote ?? null },
      gate,
    );
    expect(walledFootnote.source).toBe("Kept inside Private Folder");
    expect(walledFootnote.source).not.toContain("Private Copy");
    expect(walledFootnote.source).not.toContain("p. 1");
    expect(walledFootnote.failed?.verdict).toBeNull();
    expect(walledFootnote.failed?.quote).toBeNull();

    const openFootnote = footnoteOf(
      openCite,
      [openDoc],
      [],
      "en",
      { readableQuote: (attrs) => attrs.quote ?? null },
      gate,
    );
    expect(openFootnote.failed?.verdict).toBe(openVerdict);

    const walledCard = citationCard(walledStoredCite, {
      language: "en",
      documents: [openDoc],
      kept: [],
      units: () => [],
      recheck: () => "failed",
      t,
      gate,
    });
    expect(walledCard.source).toBe("Kept inside Private Folder");
    expect(walledCard.spoken).toBe("Kept inside Private Folder");
    expect(walledCard.verdict).toBeNull();
    expect(walledCard.quote).toBe("");
    expect(walledCard.content).toEqual({ kind: "missing", quote: "" });

    const openCard = citationCard(openCite, {
      language: "en",
      documents: [openDoc],
      kept: [],
      units: () => [],
      recheck: () => "failed",
      t,
      gate,
    });
    expect(openCard.verdict).toBe(openVerdict);
    expect(openCard.quote).toBe("Open quote 18%");

    const ydoc = new Y.Doc();
    const fragment = ydoc.getXmlFragment("content");
    const p = new Y.XmlElement("paragraph");
    const txt = new Y.XmlText();
    txt.insert(0, "Net debt was zero.", {
      claimCheck: {
        id: "c-stored-wall",
        request: "req-1",
        action: "check-against-documents",
        state: "contradicted",
        reason: null,
        detail: null,
        text: "Net debt was zero.",
        evidence: { ...walledStoredCite, check: "found" },
        says: secretVerdict,
        calculation: null,
        scope: { folderId: null, widened: false },
        versions: [{ documentId: openDoc.id, contentHash: openDoc.contentHash }],
        excluded: [],
        checkedAt: ASKED,
      },
    });
    p.insert(0, [txt]);
    fragment.insert(0, [p]);
    const sentences = failedSentences(fragment, {
      versions: new Map([[openDoc.id, openDoc.contentHash]]),
      documents: [openDoc],
      gate,
      folderId: null,
      scope: null,
      title: "Stored wall",
      scopeItemName: () => null,
      sourceOf: (passage) => passage.documentName ?? "",
      quoteOf: (passage) => passage.quote ?? "",
    });
    const gatedSentence = sentences.get("c-stored-wall");
    expect(gatedSentence?.check).toBe("contradicted");
    if (gatedSentence?.check === "contradicted") {
      expect(gatedSentence.says).toBeNull();
      expect(gatedSentence.quoted).toBeNull();
    }
    ydoc.destroy();
  });
});
