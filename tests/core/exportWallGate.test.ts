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
import { figuresInMind } from "../../src/core/answers/checks/figureOccurrences";
import { emptyFigureFinding } from "../../src/shared/figureChecks";
import { readFigures } from "../../src/shared/figures";
import { agentsAdapter, connectLegacyAgent, resultText } from "../helpers/agents";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, writeSourceFile } from "../helpers/documents";
import { checkWellFormed, unzip } from "../helpers/docx";
import { connectToMind } from "../helpers/mindClient";
import { writeMind } from "../helpers/minds";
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

async function setupFixture(language: "en" | "zh-CN", withAgents = false) {
  const dataDir = await createTempDataFolder();
  const core = startCore(
    dataDir,
    withAgents ? { agents: await agentsAdapter(dataDir) } : undefined,
  );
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
    mind,
    openDoc,
    secretDoc,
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

      // 1. Word file WITH comments: secretFigure in NONE of the .docx parts; verdicts and visible Open Report stay.
      const docxWithComments = await inspectDocx(fx.core, fx.mind.id, {
        commentFailedChecks: true,
      });
      expect(docxWithComments.allText).not.toContain(fx.secretFigure);
      const comments = docxWithComments.part("word/comments.xml");
      const plainContradicted =
        language === "zh-CN" ? "与文档矛盾。" : "Contradicted by your Documents.";
      const plainUnsupported = language === "zh-CN" ? "无依据。" : "Unsupported by your Documents.";
      expect(comments).toContain(plainContradicted);
      expect(comments).toContain(plainUnsupported);
      // Visible Open Report quote on sentence 2 (readBeyondEvidence walled) stays.
      expect(comments).toContain(fx.openQuote);
      // Visible verdict on Citation 3 (verdictDocuments: [openDoc.id]) stays.
      expect(comments).toContain(fx.visibleVerdict);
      // Visible candidate in recordCites stays; walled candidate does not.
      expect(comments).toContain(fx.openDoc.name);
      expect(comments).not.toContain(`、${fx.secretDoc.name}`);
      expect(comments).not.toContain(`, ${fx.secretDoc.name}`);

      // 2. Word file WITHOUT comments: secretFigure in NONE of the .docx parts.
      const docxWithoutComments = await inspectDocx(fx.core, fx.mind.id, {
        commentFailedChecks: false,
      });
      expect(docxWithoutComments.allText).not.toContain(fx.secretFigure);
      expect(docxWithoutComments.files.has("word/comments.xml")).toBe(false);

      // 3. Shared page WITH citation cards: secretFigure nowhere in HTML; verdicts and visible Passages/verdicts stay.
      const shared = await inspectSharePage(fx.core, fx.mind.id, { citationCards: true });
      expect(shared.html).not.toContain(fx.secretFigure);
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
      // Card 4 (Secret Ledger directly): heading stays, verdict/quote/passage withheld.
      const card4 = shared.document.getElementById("card-4");
      expect(card4?.querySelector(".card-heading")?.textContent?.trim()).toBe(contradictedHeading);
      expect(card4?.querySelector(".card-verdict")).toBeNull();
      expect(card4?.textContent).not.toContain(fx.secretFigure);

      // 4. Shared page WITHOUT citation cards, Markdown, and plain HTML carry no check reasons or secretFigure.
      const sharedPlain = await inspectSharePage(fx.core, fx.mind.id, { citationCards: false });
      expect(sharedPlain.html).not.toContain(fx.secretFigure);
      const md = decode((await fx.core.exportMind(fx.mind.id, { format: "markdown" })).data);
      expect(md).not.toContain(fx.secretFigure);
      const html = decode((await fx.core.exportMind(fx.mind.id, { format: "html" })).data);
      expect(html).not.toContain(fx.secretFigure);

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

    // protects=asking a connected AI to fix a Contradicted sentence strips a quote from a kept-inside Document while keeping the sentence and verdict (#4059); fails_when=askAgent passes a walled quote through read_request.
    test("strips a walled quote when asking a connected AI to fix a Contradicted sentence", async () => {
      const fx = await setupFixture(language, true);
      const openFolder = await fx.core.createLibraryGroup({ name: "Open Work", description: "" });
      await fx.core.moveToFolder({
        mindIds: [fx.mind.id],
        documentIds: [fx.openDoc.id],
        folderId: openFolder.id,
      });
      const { pairing, launch } = await fx.core.connectAgent({
        name: "VS Code",
        client: "vscode",
        folderIds: [openFolder.id],
        propose: true,
      });
      const agent = await connectLegacyAgent(launch);
      try {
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
            ],
          },
        });
        const response = await agent.callTool({ name: "read_request", arguments: {} });
        const body = resultText(response);
        expect(body).toContain("Net debt was zero in Q3.");
        expect(body).not.toContain(fx.secretFigure);
      } finally {
        await agent.close();
      }
    });
  },
);
