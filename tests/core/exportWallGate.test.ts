/**
 * Word files (native and patched, with and without comments), shared pages, other exports and
 * connected-AI fix requests follow the check record's wall rule (#4059): words drawn from a
 * Passage are left out when any Document they were drawn from is in a Folder kept inside outside
 * the Note's own wall, while the verdict itself and what may be shown stay.
 */
import { randomUUID } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import type { JSONContent } from "@tiptap/core";
import { parseHTML } from "linkedom";
import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import type { Core, Document, ExportMindOptions, RecordCiteResult } from "../../src/core";
import type { OwnAiRunner } from "../../src/core/adapters";
import { figuresInMind } from "../../src/core/answers/checks/figureOccurrences";
import {
  ALL_SHARED_ID,
  ANSWER_BLOCK,
  CALCULATED_FIGURE_NODE,
  COMPARISON_TABLE_NODE,
  DOCUMENT_CHIP_NODE,
  FOOTNOTE_NODE,
  MIND_SETTINGS_FIELD,
} from "../../src/core/api";
import { createWallGate } from "../../src/core/checkRecord/wallGate";
import { withheldDocumentLabel } from "../../src/core/checkRecord/withheldLabel";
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
import { ownAiWithFiles } from "../helpers/conversationFilesOn";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { checkWellFormed, unzip } from "../helpers/docx";
import { connectToMind } from "../helpers/mindClient";
import { readMind, writeMind } from "../helpers/minds";
import { fakePrinter } from "../helpers/printer";
import { paragraph as docxParagraph, wordFile } from "../helpers/word";
import { fromAnotherComputer, importWordBytes } from "../helpers/wordMinds";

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

function workbookTextFigure(document: Document, value: string): JSONContent {
  const citation = { ...citationNode(document, "found", value).attrs };
  return {
    type: CALCULATED_FIGURE_NODE,
    attrs: {
      id: randomUUID(),
      figure: {
        label: "Clause",
        formula: "",
        inputs: [],
        value,
        unit: { kind: "plain" },
        approximate: false,
        shown: value,
        show: { language: "en", as: null, decimals: null, scale: null },
        literals: [],
        engine: FORMULA_VERSION,
        written: null,
        workbook: {
          cell: { sheet: "Sheet", ref: "C4", label: "Clause", formula: "", value, input: null },
          steps: [],
          formulaCells: 0,
          moreInputs: 0,
          saved: value,
          savedShown: value,
          text: { value, citation },
          changes: [],
          kept: [],
          engine: 1,
        },
      },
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

async function setupFixture(
  language: "en" | "zh-CN",
  withAgents = false,
  ownAi?: OwnAiRunner,
  conversationFiles = false,
) {
  const dataDir = await createTempDataFolder();
  const { printed, printer } = fakePrinter();
  const core = startCore(dataDir, {
    printer,
    ...(withAgents ? { agents: await agentsAdapter(dataDir) } : {}),
    ...(ownAi ? await ownAiWithFiles(ownAi, conversationFiles) : {}),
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

test.each([
  ["contradicted", false],
  ["unsupported", false],
  ["contradicted", true],
  ["unsupported", true],
] as const)(
  "withholds a %s comment derived from a walled workbook text figure (row: %s)",
  async (state, row) => {
    const fx = await setupFixture("en");
    const secret = "Confidential side-letter zebra";
    const check = checkMark(
      [{ documentId: fx.openDoc.id, contentHash: fx.openDoc.contentHash }],
      "walled-sentence",
      state,
      row ? "Clause." : `Clause ${secret}.`,
      {
        evidence: fx.openEvidence,
        says: secret,
        unsupported: {
          reason: secret,
          covered: secret,
          uncovered: secret,
          quoted: fx.openEvidence,
        },
        recordCites: [{ raw: secret, outcome: "not-found" }],
      },
    );
    const open = checkMark(
      [{ documentId: fx.openDoc.id, contentHash: fx.openDoc.contentHash }],
      "open-sentence",
      "contradicted",
      "Open sentence.",
      { evidence: fx.openEvidence, says: "An open explanation remains." },
    );
    const figure: JSONContent = {
      type: CALCULATED_FIGURE_NODE,
      attrs: {
        id: "walled-figure",
        figure: {
          label: "Clause",
          formula: "",
          inputs: [],
          value: secret,
          unit: { kind: "plain" },
          approximate: false,
          shown: secret,
          show: { language: "en", as: null, decimals: null, scale: null },
          literals: [],
          engine: FORMULA_VERSION,
          written: null,
          workbook: {
            cell: {
              sheet: "Sheet",
              ref: "C4",
              label: "Clause",
              formula: "",
              value: secret,
              input: null,
            },
            steps: [],
            formulaCells: 0,
            moreInputs: 0,
            saved: secret,
            savedShown: secret,
            text: { value: secret, citation: fx.secretEvidence },
            changes: [],
            kept: [],
            engine: 1,
          },
        },
      },
    };
    const client = await connectToMind(fx.core, fx.mind.id);
    const checked = row
      ? {
          type: "table",
          content: [
            {
              type: "tableRow",
              content: [
                {
                  type: "tableCell",
                  content: [
                    paragraph(
                      text("Clause.", [check]),
                      citationNode(fx.openDoc, "found", fx.openQuote),
                    ),
                  ],
                },
                { type: "tableCell", content: [paragraph(figure)] },
              ],
            },
          ],
        }
      : paragraph(
          text("Clause ", [check]),
          figure,
          text(".", [check]),
          citationNode(fx.openDoc, "found", fx.openQuote),
        );
    writeMind(client, [checked, paragraph(text("Open sentence.", [open]))]);
    if (row)
      client.doc.getMap(MIND_SETTINGS_FIELD).set("verification", {
        documentId: fx.openDoc.id,
        documentName: fx.openDoc.name,
        pages: {},
        claims: null,
        comments: true,
      });
    await client.settled();
    await fx.wallSecret();
    const word = await inspectDocx(fx.core, fx.mind.id, { commentFailedChecks: true });
    expect(word.allText).not.toContain(secret);
    expect(word.part("word/comments.xml")).toContain(
      "Contradicted: An open explanation remains (“Open Report states Q3 gross margin was 18%.”, Open Report, p. 1)",
    );
    expect(word.part("word/comments.xml")).toContain(
      state === "contradicted" ? "Contradicted" : "Unsupported",
    );
  },
);

test("withholds a checked workbook figure from a connected fix request", async () => {
  const fx = await setupFixture("en", true);
  const secret = "Confidential side-letter zebra";
  const sentence = `Clause ${secret}.`;
  const check = checkMark(
    [{ documentId: fx.openDoc.id, contentHash: fx.openDoc.contentHash }],
    "walled-fix",
    "contradicted",
    sentence,
    { evidence: fx.openEvidence, says: secret },
  );
  const figure: JSONContent = {
    type: CALCULATED_FIGURE_NODE,
    attrs: {
      id: "walled-fix-figure",
      figure: {
        label: "Clause",
        formula: "",
        inputs: [],
        value: secret,
        unit: { kind: "plain" },
        approximate: false,
        shown: secret,
        show: { language: "en", as: null, decimals: null, scale: null },
        literals: [],
        engine: FORMULA_VERSION,
        written: null,
        workbook: {
          cell: {
            sheet: "Sheet",
            ref: "C4",
            label: "Clause",
            formula: "",
            value: secret,
            input: null,
          },
          steps: [],
          formulaCells: 0,
          moreInputs: 0,
          saved: secret,
          savedShown: secret,
          text: { value: secret, citation: fx.secretEvidence },
          changes: [],
          kept: [],
          engine: 1,
        },
      },
    },
  };
  const client = await connectToMind(fx.core, fx.mind.id);
  writeMind(client, [paragraph(text("Clause ", [check]), figure, text(".", [check]))]);
  await client.settled();
  await fx.wallSecret();
  const { pairing, launch } = await fx.core.connectAgent({
    name: "Fixer",
    folderIds: [ALL_SHARED_ID],
    propose: true,
  });
  const agent = await connectLegacyAgent(launch);
  try {
    await fx.core.askAgent({
      pairingId: pairing.id,
      mindId: fx.mind.id,
      ask: {
        kind: "fix",
        sentences: [
          { sentence, checkId: "walled-fix", verdict: "contradicted", quote: fx.openQuote },
        ],
      },
    });
    const request = resultText(await agent.callTool({ name: "read_request", arguments: {} }));
    expect(request).not.toContain(secret);
  } finally {
    await agent.close();
  }
});

describe("sentences in conversation requests", () => {
  for (const item of ["figure", "chip", "citation"] as const) {
    for (const kind of ["fix-one", "fix-all", "web-search", "update-citation"] as const) {
      for (const when of ["before", "between", "granted"] as const) {
        test(`${kind}: ${item}, ${when}`, async () => {
          const firstStarted = Promise.withResolvers<void>();
          const releaseFirst = Promise.withResolvers<void>();
          const secondStarted = Promise.withResolvers<void>();
          const prompts: string[] = [];
          const runner: OwnAiRunner = {
            installed: async () => true,
            status: async () => ({ kind: "ready" }),
            choosesModes: () => true,
            purge: async () => true,
            async run(request) {
              prompts.push(request.prompt);
              request.started?.();
              if (prompts.length === 1) {
                firstStarted.resolve();
                await releaseFirst.promise;
              } else secondStarted.resolve();
              return { kind: "finished", reply: "Done." };
            },
          };
          const fx = await setupFixture("en", true, runner);
          const openFolder = await fx.core.createLibraryGroup({
            name: "Open Work",
            description: "",
          });
          await fx.core.moveToFolder({
            mindIds: [fx.mind.id],
            documentIds: [fx.secretDoc.id, fx.openDoc.id],
            folderId: openFolder.id,
          });
          const value = "Private workbook phrase";
          const sentence =
            item === "figure"
              ? `Before ${value} after.`
              : item === "chip"
                ? "Before \uFFFC after."
                : "Before  after.";
          const mark = checkMark(
            [{ documentId: fx.openDoc.id, contentHash: fx.openDoc.contentHash }],
            "request-check",
            "contradicted",
            sentence,
            { evidence: fx.openEvidence },
          );
          const inline =
            item === "figure"
              ? workbookTextFigure(fx.secretDoc, value)
              : item === "chip"
                ? {
                    type: DOCUMENT_CHIP_NODE,
                    attrs: { documentId: fx.secretDoc.id, name: fx.secretDoc.name },
                  }
                : citationNode(fx.secretDoc, "found", fx.secretQuote);
          const client = await connectToMind(fx.core, fx.mind.id);
          writeMind(client, [
            paragraph(text("Before ", [mark]), inline, text(" after.", [mark])),
            paragraph(text("Open sentence.")),
          ]);
          await client.settled();
          const vault = when === "between" ? null : await fx.wallSecret();
          if (when === "granted" && vault)
            await fx.core.moveToFolder({
              mindIds: [fx.mind.id],
              documentIds: [fx.openDoc.id],
              folderId: vault.id,
            });
          const { pairing } = await fx.core.connectAgent({
            name: "Fixer",
            client: "claude-code",
            folderIds: when === "granted" && vault ? [vault.id] : [openFolder.id],
            propose: true,
          });
          await fx.core.allowDataFlow("hosted-agents", `agent:${pairing.id}`);
          const asked = {
            sentence,
            checkId: "request-check",
            verdict: "contradicted" as const,
            quote: fx.openQuote,
          };
          const task =
            kind === "fix-one" || kind === "fix-all"
              ? {
                  fixAsk: true as const,
                  fix: {
                    language: "en" as const,
                    sentences:
                      kind === "fix-all"
                        ? [asked, { sentence: "Open sentence.", verdict: "not-found" as const }]
                        : [asked],
                  },
                }
              : {
                  composed:
                    kind === "web-search"
                      ? { kind, sentence, language: "en" as const }
                      : {
                          kind,
                          sentence,
                          documentId: fx.openDoc.id,
                          documentName: fx.openDoc.name,
                          newQuote: fx.openQuote,
                          language: "en" as const,
                        },
                };
          const first = await fx.core.askInNote({
            mindId: fx.mind.id,
            pairingId: pairing.id,
            words: "",
            ...task,
          });
          expect(first.kind).toBe("started");
          if (first.kind !== "started") return;
          await firstStarted.promise;
          const second = await fx.core.askInNote({
            mindId: fx.mind.id,
            pairingId: pairing.id,
            conversationId: first.conversationId,
            words: "",
            ...task,
          });
          expect(second.kind).toBe("sent");
          if (when === "between") await fx.wallSecret();
          releaseFirst.resolve();
          await secondStarted.promise;
          const safe = prompts[1] ?? "";
          if (when === "granted") {
            expect(safe).toContain(sentence);
            if (kind === "fix-one" || kind === "fix-all") expect(safe).toContain(fx.openQuote);
          } else {
            expect(safe).not.toContain(value);
            expect(safe).not.toContain(fx.secretQuote);
            expect(safe).not.toContain(fx.secretDoc.name);
            expect(safe).toContain("Kept inside");
          }
        });
      }
    }
  }
});

describe("sentences in linked-program requests", () => {
  for (const item of ["figure", "chip", "citation"] as const) {
    for (const kind of ["fix-one", "fix-all", "web-search", "update-citation"] as const) {
      for (const when of ["before", "between", "granted"] as const) {
        if (when === "between" && kind !== "fix-one" && kind !== "fix-all") continue;
        test(`${kind}: ${item}, ${when}`, async () => {
          const fx = await setupFixture("en", true);
          const value = "Private workbook phrase";
          const sentence =
            item === "figure"
              ? `Before ${value} after.`
              : item === "chip"
                ? "Before \uFFFC after."
                : "Before  after.";
          const mark = checkMark(
            [{ documentId: fx.openDoc.id, contentHash: fx.openDoc.contentHash }],
            "linked-check",
            "contradicted",
            sentence,
            { evidence: fx.openEvidence },
          );
          const inline =
            item === "figure"
              ? workbookTextFigure(fx.secretDoc, value)
              : item === "chip"
                ? {
                    type: DOCUMENT_CHIP_NODE,
                    attrs: { documentId: fx.secretDoc.id, name: fx.secretDoc.name },
                  }
                : citationNode(fx.secretDoc, "found", fx.secretQuote);
          const client = await connectToMind(fx.core, fx.mind.id);
          writeMind(client, [
            paragraph(text("Before ", [mark]), inline, text(" after.", [mark])),
            paragraph(text("Open sentence.")),
          ]);
          await client.settled();
          const vault = when === "between" ? null : await fx.wallSecret();
          if (when === "granted" && vault)
            await fx.core.moveToFolder({
              mindIds: [fx.mind.id],
              documentIds: [fx.openDoc.id],
              folderId: vault.id,
            });
          const { pairing, launch } = await fx.core.connectAgent({
            name: "Fixer",
            folderIds: when === "granted" && vault ? [vault.id] : [ALL_SHARED_ID],
            propose: true,
          });
          const agent = await connectLegacyAgent(launch);
          try {
            const asked = {
              sentence,
              checkId: "linked-check",
              verdict: "contradicted" as const,
              quote: fx.openQuote,
            };
            const ask =
              kind === "fix-one" || kind === "fix-all"
                ? {
                    kind: "fix" as const,
                    sentences:
                      kind === "fix-all"
                        ? [asked, { sentence: "Open sentence.", verdict: "not-found" as const }]
                        : [asked],
                  }
                : {
                    kind: "question" as const,
                    text: sentence,
                    composed:
                      kind === "web-search"
                        ? { kind, sentence, language: "en" as const }
                        : {
                            kind,
                            sentence,
                            documentId: fx.openDoc.id,
                            documentName: fx.openDoc.name,
                            newQuote: fx.openQuote,
                            language: "en" as const,
                          },
                  };
            const result = await fx.core.askAgent({
              pairingId: pairing.id,
              mindId: fx.mind.id,
              ask,
              openChat: true,
            });
            if (when === "between") await fx.wallSecret();
            const delivered =
              kind === "fix-one" || kind === "fix-all"
                ? resultText(await agent.callTool({ name: "read_request", arguments: {} }))
                : result.kind === "copy"
                  ? result.text
                  : "";
            if (when === "granted") {
              expect(delivered).toContain(sentence);
              if (kind === "fix-one" || kind === "fix-all")
                expect(delivered).toContain(fx.openQuote);
            } else {
              expect(delivered).toContain("Kept inside");
              expect(delivered).not.toContain(value);
              expect(delivered).not.toContain(fx.secretQuote);
              expect(delivered).not.toContain(fx.secretDoc.name);
            }
          } finally {
            await agent.close();
          }
        });
      }
    }
  }
});

test.each([false, true])(
  "a Fix edited while waiting keeps the instruction but not a newly walled figure (quote: %s)",
  async (withQuote) => {
    const firstStarted = Promise.withResolvers<void>();
    const releaseFirst = Promise.withResolvers<void>();
    const secondStarted = Promise.withResolvers<void>();
    const prompts: string[] = [];
    const runner: OwnAiRunner = {
      installed: async () => true,
      status: async () => ({ kind: "ready" }),
      choosesModes: () => true,
      purge: async () => true,
      async run(request) {
        prompts.push(request.prompt);
        request.started?.();
        if (prompts.length === 1) {
          firstStarted.resolve();
          await releaseFirst.promise;
        } else secondStarted.resolve();
        return { kind: "finished", reply: "Done." };
      },
    };
    const fx = await setupFixture("en", true, runner);
    const folder = await fx.core.createLibraryGroup({ name: "Open Work", description: "" });
    await fx.core.moveToFolder({
      mindIds: [fx.mind.id],
      documentIds: [fx.secretDoc.id, fx.openDoc.id],
      folderId: folder.id,
    });
    const secret = "Private workbook phrase";
    const sentence = `Clause ${secret}.`;
    const mark = checkMark(
      [{ documentId: fx.openDoc.id, contentHash: fx.openDoc.contentHash }],
      "edited-fix",
      "contradicted",
      sentence,
      { evidence: fx.openEvidence },
    );
    const client = await connectToMind(fx.core, fx.mind.id);
    writeMind(client, [
      paragraph(
        text("Clause ", [mark]),
        workbookTextFigure(fx.secretDoc, secret),
        text(".", [mark]),
      ),
    ]);
    await client.settled();
    const { pairing } = await fx.core.connectAgent({
      name: "Fixer",
      client: "claude-code",
      folderIds: [folder.id],
      propose: true,
    });
    await fx.core.allowDataFlow("hosted-agents", `agent:${pairing.id}`);
    const first = await fx.core.askInNote({
      mindId: fx.mind.id,
      pairingId: pairing.id,
      words: "First request.",
    });
    if (first.kind !== "started") throw new Error("Expected first request");
    await firstStarted.promise;
    const held = await fx.core.askInNote({
      mindId: fx.mind.id,
      pairingId: pairing.id,
      conversationId: first.conversationId,
      words: "",
      fixAsk: true,
      fix: {
        language: "en",
        sentences: [
          {
            sentence,
            checkId: "edited-fix",
            verdict: "contradicted",
            ...(withQuote && { quote: fx.openQuote }),
          },
        ],
      },
    });
    if (held.kind !== "sent") throw new Error("Expected waiting Fix");
    await fx.core.editHeldInNote({
      conversationId: first.conversationId,
      turnId: held.turnId,
      clientId: "test",
      edit: { kind: "open" },
    });
    await fx.core.editHeldInNote({
      conversationId: first.conversationId,
      turnId: held.turnId,
      clientId: "test",
      edit: {
        kind: "save",
        words: `Please shorten: ${sentence}${withQuote ? ` Evidence: ${fx.openQuote}` : ""}`,
      },
    });
    await fx.wallSecret();
    releaseFirst.resolve();
    await Promise.race([
      secondStarted.promise,
      new Promise((resolve) => setTimeout(resolve, 5_000)),
    ]);
    if (prompts.length < 2)
      throw new Error(JSON.stringify(await fx.core.noteConversation(first.conversationId)));
    expect(prompts[1]).toContain("Please shorten:");
    expect(prompts[1]).not.toContain(secret);
    expect(prompts[1]).toContain("Kept inside");
    if (withQuote) expect(prompts[1]).not.toContain(fx.openQuote);
  },
);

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

    // protects=the name of the Folder that keeps a source inside it is in no file, and the Saved line alone gives it with the count; fails_when=any export, the check record or a workbook writes the name, or the saved result leaves the source out.
    test("no file names the Folder that keeps a source, and the saved result does", async () => {
      const fx = await setupFixture(language);
      const openSaved = await fx.core.saveMindExport(fx.mind.id, { format: "docx" });
      expect(openSaved).not.toHaveProperty("unnamedSources");
      const folder = await fx.wallSecret();
      const wordsOf = async (path: string) => {
        const data = await readFile(path);
        return path.endsWith(".docx") || path.endsWith(".xlsx")
          ? [...unzip(data).values()].map((each) => each.toString("utf8")).join("\n")
          : data.toString("utf8");
      };
      const saves = [
        ...(
          [
            { format: "docx" },
            { format: "docx", cleanCopy: true },
            { format: "pdf" },
            { format: "html" },
            { format: "share-page", citationCards: true },
            { format: "markdown" },
          ] as const
        ).map((options) => () => fx.core.saveMindExport(fx.mind.id, options)),
        () => fx.core.saveCheckRecord(fx.mind.id),
      ];
      for (const save of saves) {
        const saved = await save();
        if (saved.status !== "saved") throw new Error("Expected a saved file");
        expect(saved.unnamedSources).toEqual({ count: 1, folders: [folder.name] });
        expect(await wordsOf(saved.file.path)).not.toContain(folder.name);
      }
      for (const { title, body, notes } of fx.printed) {
        expect(`${title}\n${body}\n${notes.join("\n")}`).not.toContain(folder.name);
      }
      // The share sheet is the User's own screen.
      const { documents } = await fx.core.previewSharePage(fx.mind.id, {
        format: "share-page",
      });
      expect(documents.map(({ name }) => name)).toContain(
        language === "zh-CN" ? "仅在“机密文件夹”内使用" : "Kept inside Private Folder",
      );
    });

    // protects=when a Document is in a Folder kept inside, its figure appears in no part of the Word file (with or without comments) or the shared page while verdicts and visible Passages stay (#4059); fails_when=any Word XML part or shared page HTML leaks the walled figure, or drops verdicts or unwalled reasons.
    test("withholds walled figures across every Word part (with and without comments) and shared page while keeping verdicts and visible reasons", async () => {
      const fx = await setupFixture(language);
      await fx.wallSecret();

      // 1. Word file WITH comments: secretFigure and walled source name/location in NONE of the .docx parts; verdicts and visible Open Report stay.
      const docxWithComments = await inspectDocx(fx.core, fx.mind.id, {
        commentFailedChecks: true,
      });
      const keptInside = language === "zh-CN" ? "仅在所在文件夹内使用" : "Kept inside its Folder";
      expect(docxWithComments.allText).not.toContain(fx.secretFigure);
      expect(docxWithComments.allText).not.toContain(fx.secretDoc.name);
      const comments = docxWithComments.part("word/comments.xml");
      const footnotes = docxWithComments.part("word/footnotes.xml");
      const plainContradicted =
        language === "zh-CN" ? "与文档矛盾。" : "Contradicted by the Documents checked.";
      const plainUnsupported =
        language === "zh-CN" ? "无依据。" : "Unsupported by the Documents checked.";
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
    test.each([false, true])(
      "Note-conversation fix requests (askInNote) gate quotes against the actual pairing's reach and Folder walls (F2, conversation files %s)",
      async (convFiles) => {
        const prompts: string[] = [];
        const firstRun = Promise.withResolvers<void>();
        const firstStarted = Promise.withResolvers<void>();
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
            if (prompts.length === 1) {
              firstStarted.resolve();
              await firstRun.promise;
            }
            if (prompts.length === 2) secondRun.resolve();
            return { kind: "finished", reply: "Done." };
          },
        };
        const fx = await setupFixture(language, true, ownAi, convFiles);
        const openFolder = await fx.core.createLibraryGroup({ name: "Open Work", description: "" });
        const otherFolder = await fx.core.createLibraryGroup({
          name: "Other Work",
          description: "",
        });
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
        await firstStarted.promise;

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
        const turnDone = new Promise<void>((resolve) => {
          const off = fx.core.on("agents.noteTurn", (ev) => {
            if (ev.turnId === started.turnId && ev.state !== "working") {
              off();
              resolve();
            }
          });
        });
        firstRun.resolve();
        await turnDone;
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
      },
    );

    // protects=a fix message pushed via Send now before the runner registers meanwhile, or held inside a runner/adapter queue while a turn runs, is formatted strictly at delivery after re-running allowFixQuote against current walls (#4059, #4392, D1); fails_when=a pre-formatted prompt string keeps an old quote after its Document moves behind a kept-inside Folder.
    test.each([false, true])(
      "formats Send now fix requests strictly at delivery across ownAiConversations and runner queues after a Document is walled (D1, conversation files %s)",
      async (convFiles) => {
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
        const fx = await setupFixture(language, true, ownAi, convFiles);
        const openFolder = await fx.core.createLibraryGroup({ name: "Open Work", description: "" });
        const [siblingDoc] = await addAndProcess(fx.core, [
          await writeSourceFile(fx.sources, "Open Sibling.txt", "Background harbour notes."),
        ]);
        if (!siblingDoc) throw new Error("Expected Open Sibling Document");
        await fx.core.moveToFolder({
          mindIds: [fx.mind.id],
          documentIds: [fx.openDoc.id, siblingDoc.id],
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
        await expect.poll(() => adapterQueue.length).toBe(1);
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
        await expect.poll(() => adapterQueue.length).toBe(1);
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
        await expect.poll(() => adapterQueue.length).toBe(1);
        await fx.core.assignDocumentGroup(fx.openDoc.id, secretFolder.id);
        const walledAfterQueue =
          typeof adapterQueue[0]?.prompt === "function"
            ? adapterQueue[0].prompt()
            : adapterQueue[0]?.prompt;
        const turnDone = new Promise<void>((resolve) => {
          const off = fx.core.on("agents.noteTurn", (ev) => {
            if (ev.turnId === started.turnId && ev.state !== "working") {
              off();
              resolve();
            }
          });
        });
        await fx.core.stopInNote(started.conversationId);
        firstRun.resolve();
        await turnDone;
        await fx.core.deleteNoteConversation(started.conversationId);

        expect(walledAfterQueue).toContain(sOpen);
        expect(walledAfterQueue).not.toContain(fx.openQuote);
      },
    );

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

      const keptInside = language === "zh-CN" ? "仅在所在文件夹内使用" : "Kept inside its Folder";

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
      const keptInside = language === "zh-CN" ? "仅在所在文件夹内使用" : "Kept inside its Folder";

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

      const schedule = await fx.core.saveFigureScheduleExport(fx.mind.id);
      expect(schedule.status).toBe("saved");
      if (schedule.status === "saved") {
        const xml = [...unzip(await readFile(schedule.file.path)).values()]
          .map((bytes) => bytes.toString("utf8"))
          .join("\n");
        expect(xml).not.toContain(secretCellText);
      }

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

    // protects=an untitled Note whose first line holds a walled workbook text figure withholds that cell text from its automatic title across file names, Word docProps/core.xml, HTML and shared-page titles, PDF and source-pack titles, check records, and read_mind (#4059); fails_when=firstLineOf or stored autoTitle leaks walled workbook cell text into any export title or file name.
    test("withholds walled workbook text figure in an untitled Note's automatic title across every export form", async () => {
      const fx = await setupFixture(language, true);
      const secretCellText =
        language === "zh-CN" ? "机密标题条款七七" : "Confidential Title Clause 77";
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

      const untitled = await fx.core.createMind({ title: "" });
      const client = await connectToMind(fx.core, untitled.id);
      writeMind(client, [
        paragraph(makeTextFigure(fx.secretDoc, secretCellText, "fig-title-secret")),
        paragraph(text("Supporting open line."), citationNode(fx.openDoc, "found", fx.openQuote)),
      ]);
      await client.settled();

      // Positive control before walling: stored autoTitle and every export title carry the first line.
      const beforeDocx = await inspectDocx(fx.core, untitled.id);
      expect(beforeDocx.result.fileName).toContain(secretCellText);
      expect(beforeDocx.part("docProps/core.xml")).toContain(secretCellText);

      // Move Secret Ledger behind a wall AFTER autoTitle was stored.
      const folder = await fx.wallSecret();
      const keptInside = language === "zh-CN" ? "仅在所在文件夹内使用" : "Kept inside its Folder";

      const docx = await inspectDocx(fx.core, untitled.id);
      expect(docx.result.fileName).not.toContain(secretCellText);
      expect(docx.result.fileName).toContain(keptInside);
      expect(docx.part("docProps/core.xml")).not.toContain(secretCellText);
      expect(docx.part("docProps/core.xml")).toContain(keptInside);
      expect(docx.allText).not.toContain(secretCellText);

      const htmlExport = await fx.core.exportMind(untitled.id, { format: "html" });
      const htmlText = decode(htmlExport.data);
      expect(htmlExport.fileName).not.toContain(secretCellText);
      expect(htmlExport.fileName).toContain(keptInside);
      expect(htmlText).not.toContain(secretCellText);
      expect(parseHTML(htmlText).document.title).toContain(keptInside);

      for (const citationCards of [true, false]) {
        const shared = await inspectSharePage(fx.core, untitled.id, { citationCards });
        expect(shared.result.fileName).not.toContain(secretCellText);
        expect(shared.result.fileName).toContain(keptInside);
        expect(shared.html).not.toContain(secretCellText);
        expect(shared.document.title).toContain(keptInside);
      }

      const pdfExport = await fx.core.exportMind(untitled.id, { format: "pdf" });
      const printedPdf = fx.printed.at(-1);
      expect(pdfExport.fileName).not.toContain(secretCellText);
      expect(pdfExport.fileName).toContain(keptInside);
      expect(printedPdf?.title ?? "").not.toContain(secretCellText);
      expect(printedPdf?.title ?? "").toContain(keptInside);
      expect(printedPdf?.body ?? "").not.toContain(secretCellText);

      const packExport = await fx.core.exportMind(untitled.id, { format: "source-pack" });
      const printedPack = fx.printed.at(-1);
      expect(packExport.fileName).not.toContain(secretCellText);
      expect(packExport.fileName).toContain(keptInside);
      expect(printedPack?.title ?? "").not.toContain(secretCellText);
      expect(printedPack?.title ?? "").toContain(keptInside);
      expect(printedPack?.body ?? "").not.toContain(secretCellText);

      const mdExport = await fx.core.exportMind(untitled.id, { format: "markdown" });
      expect(mdExport.fileName).not.toContain(secretCellText);
      expect(mdExport.fileName).toContain(keptInside);
      expect(decode(mdExport.data)).not.toContain(secretCellText);

      const savedRecord = await fx.core.saveCheckRecord(untitled.id);
      expect(savedRecord.status).toBe("saved");
      if (savedRecord.status === "saved") {
        expect(savedRecord.file.name).not.toContain(secretCellText);
        expect(savedRecord.file.name).toContain(keptInside);
      }
      const printedRecord = fx.printed.at(-1);
      expect(printedRecord?.title ?? "").not.toContain(secretCellText);
      expect(printedRecord?.body ?? "").not.toContain(secretCellText);

      const openFolder = await fx.core.createLibraryGroup({ name: "Open Work", description: "" });
      await fx.core.moveToFolder({ mindIds: [untitled.id], folderId: openFolder.id });
      const { launch } = await fx.core.connectAgent({
        name: "VS Code",
        client: "vscode",
        folderIds: [openFolder.id],
        propose: false,
      });
      const agent = await connectLegacyAgent(launch);
      try {
        const readText = resultText(
          await agent.callTool({ name: "read_mind", arguments: { mindId: untitled.id } }),
        );
        expect(readText).not.toContain(secretCellText);
        // The User's own AI is told which Folder; a file isn't.
        expect(readText).toContain(
          language === "zh-CN" ? "仅在“机密文件夹”内使用" : "Kept inside Private Folder",
        );
      } finally {
        await agent.close();
      }

      // Inside the same kept-inside Folder, the automatic title keeps the workbook cell text.
      await fx.core.moveToFolder({ mindIds: [untitled.id], folderId: folder.id });
      const insideDocx = await inspectDocx(fx.core, untitled.id);
      expect(insideDocx.result.fileName).toContain(secretCellText);
      expect(insideDocx.part("docProps/core.xml")).toContain(secretCellText);
    });

    test("a withheld user footnote makes note-style Citations stand alone", async () => {
      const fx = await setupFixture(language);
      await fx.wallSecret();
      const open = await fx.core.updateReference(fx.openDoc.id, {
        type: "book",
        title: "Open report",
        authors: [{ family: "Wells", given: "Pat" }],
        issued: "2020",
      });
      const mind = await fx.core.createMind({ title: "Footnotes" });
      await fx.core.setMindCitationStyle(mind.id, "oscola");
      const client = await connectToMind(fx.core, mind.id);
      const openAt = (page: number) =>
        citationNode(open, "found", fx.openQuote, {
          location: { kind: "page", from: page, to: page },
          pageFrom: page,
          pageTo: page,
        });
      writeMind(client, [
        paragraph(
          text("Before"),
          openAt(1),
          {
            type: FOOTNOTE_NODE,
            attrs: { id: randomUUID() },
            content: [text("Private note "), citationNode(fx.secretDoc, "found", fx.secretQuote)],
          },
          text("After"),
          openAt(2),
        ),
      ]);
      await client.settled();
      const docx = await inspectDocx(fx.core, mind.id);
      const notes = docx.part("word/footnotes.xml");
      expect(notes).not.toMatch(/\bibid\b|同上|\bid\.|\(n\s+\d+\)|同注\s*\d+/i);
      expect(notes).not.toContain(fx.secretDoc.name);
      expect(notes).not.toContain(fx.secretQuote);
      expect(notes).toContain("Wells");
    });

    // protects=a footnote tied to a walled Citation is withheld whole in Word (native and patched), PDF, HTML, shared pages, and Markdown without leaving a visible numbering gap (#4059); fails_when=any export keeps the rest of the footnote body or skips a footnote number.
    test("withholds a footnote tied to a walled Citation whole across Word, PDF, HTML, shared pages, and Markdown without leaving a numbering gap", async () => {
      const fx = await setupFixture(language);
      const confidentialNote =
        language === "zh-CN" ? "机密脚注补充说明九一九" : "Confidential footnote commentary 919";
      const openNoteOne = language === "zh-CN" ? "公开脚注一。" : "Open footnote one.";
      const openNoteThree = language === "zh-CN" ? "公开脚注三。" : "Open footnote three.";

      const ofNote = checkMark([], "noted", "contradicted", confidentialNote, {
        says: "Commentary 919 is wrong.",
        judgedWith: { footnote: "1" },
      });
      const noteBlocks: JSONContent[] = [
        paragraph(text("First point."), {
          type: FOOTNOTE_NODE,
          attrs: { id: randomUUID() },
          content: [text(openNoteOne)],
        }),
        paragraph(text("Second point."), {
          type: FOOTNOTE_NODE,
          attrs: { id: randomUUID() },
          content: [
            text(`${confidentialNote} `, [ofNote]),
            citationNode(fx.secretDoc, "found", fx.secretQuote),
          ],
        }),
        paragraph(text("Third point."), {
          type: FOOTNOTE_NODE,
          attrs: { id: randomUUID() },
          content: [text(openNoteThree)],
        }),
      ];

      const mind = await fx.core.createMind({ title: "Footnote Wall Check" });
      const client = await connectToMind(fx.core, mind.id);
      writeMind(client, noteBlocks);
      await client.settled();

      // Seed an imported Word file whose existing footnote #2 gets a walled Citation added.
      const seed = await fx.core.createMind({ title: "Word Footnote Seed" });
      const seedClient = await connectToMind(fx.core, seed.id);
      writeMind(seedClient, [
        paragraph(text("First point."), {
          type: FOOTNOTE_NODE,
          attrs: { id: randomUUID() },
          content: [text(openNoteOne)],
        }),
        paragraph(text("Second point."), {
          type: FOOTNOTE_NODE,
          attrs: { id: randomUUID() },
          content: [text("Imported footnote body before edit.")],
        }),
        paragraph(text("Third point."), {
          type: FOOTNOTE_NODE,
          attrs: { id: randomUUID() },
          content: [text(openNoteThree)],
        }),
      ]);
      await seedClient.settled();
      const baseBytes = Buffer.from((await fx.core.exportMind(seed.id, { format: "docx" })).data);
      const imported = await importWordBytes(fx.core, fx.sources, baseBytes, { origin: "own" });
      // Edit imported footnote #2 in place so it keeps its Word source marker while holding a walled Citation.
      imported.client.doc.transact(() => {
        const secondPara = imported.client.blocks.get(1);
        if (secondPara instanceof Y.XmlElement) {
          for (const child of secondPara.toArray()) {
            if (child instanceof Y.XmlElement && child.nodeName === FOOTNOTE_NODE) {
              child.delete(0, child.length);
              const tNode = new Y.XmlText();
              tNode.insert(0, `${confidentialNote} `, { claimCheck: ofNote.attrs });
              const cite = new Y.XmlElement("citation");
              for (const [k, v] of Object.entries(
                citationNode(fx.secretDoc, "found", fx.secretQuote).attrs ?? {},
              )) {
                cite.setAttribute(k, v as never);
              }
              child.insert(0, [tNode, cite]);
            }
          }
        }
      });
      await imported.client.settled();

      // Positive control before walling: footnote commentary exports normally.
      const openMd = decode((await fx.core.exportMind(mind.id, { format: "markdown" })).data);
      expect(openMd).toContain(confidentialNote);
      const commented = { commentFailedChecks: true };
      const word = [mind.id, imported.mindId];
      for (const id of word)
        expect((await inspectDocx(fx.core, id, commented)).part("word/comments.xml")).not.toBe("");

      const folder = await fx.wallSecret();
      const keptInside = language === "zh-CN" ? "仅在所在文件夹内使用" : "Kept inside its Folder";

      for (const id of word)
        expect((await inspectDocx(fx.core, id, commented)).part("word/comments.xml")).toBe("");

      // 1. Native Word (numbered and APA): entire footnote #2 body withheld; 3 sequential footnotes with no gap.
      for (const style of ["numbered", "apa"] as const) {
        await fx.core.setMindCitationStyle(mind.id, style);
        const docx = await inspectDocx(fx.core, mind.id);
        expect(docx.allText).not.toContain(confidentialNote);
        expect(docx.allText).not.toContain(fx.secretDoc.name);
        expect(docx.allText).not.toContain(fx.secretQuote);
        const footnotesXml = docx.part("word/footnotes.xml");
        expect(footnotesXml).toContain(openNoteOne);
        expect(footnotesXml).toContain(keptInside);
        expect(footnotesXml).toContain(openNoteThree);
        const refIds = [
          ...docx.part("word/document.xml").matchAll(/<w:footnoteReference[^>]*w:id="(\d+)"/g),
        ].map((match) => match[1]);
        expect(refIds).toHaveLength(3);
        for (const id of refIds) {
          expect(footnotesXml).toContain(`w:id="${id}"`);
        }
      }
      await fx.core.setMindCitationStyle(mind.id, "numbered");

      // 2. Patched Word file (with and without tracked changes): neither new commentary nor deleted old body leaks.
      for (const trackChanges of [false, true]) {
        const patched = await inspectDocx(fx.core, imported.mindId, { trackChanges });
        expect(patched.allText).not.toContain(confidentialNote);
        expect(patched.allText).not.toContain("Imported footnote body before edit.");
        expect(patched.allText).not.toContain(fx.secretDoc.name);
        const footnotesXml = patched.part("word/footnotes.xml");
        expect(footnotesXml).toContain(openNoteOne);
        expect(footnotesXml).toContain(keptInside);
        expect(footnotesXml).toContain(openNoteThree);
      }

      // 3. PDF: 3 continuous notes (1, 2, 3), footnote #2 withheld whole.
      await fx.core.exportMind(mind.id, { format: "pdf" });
      const printedPdf = fx.printed.at(-1);
      expect(printedPdf?.body ?? "").not.toContain(confidentialNote);
      expect(printedPdf?.notes).toHaveLength(3);
      expect(printedPdf?.notes[0]).toContain(openNoteOne);
      expect(printedPdf?.notes[1]).toContain(keptInside);
      expect(printedPdf?.notes[1]).not.toContain(confidentialNote);
      expect(printedPdf?.notes[1]).not.toContain(fx.secretDoc.name);
      expect(printedPdf?.notes[2]).toContain(openNoteThree);
      expect(printedPdf?.body ?? "").toContain(">1<");
      expect(printedPdf?.body ?? "").toContain(">2<");
      expect(printedPdf?.body ?? "").toContain(">3<");

      // 4. HTML: continuous #note-1, #note-2, #note-3, footnote #2 withheld whole.
      const htmlText = decode((await fx.core.exportMind(mind.id, { format: "html" })).data);
      expect(htmlText).not.toContain(confidentialNote);
      expect(htmlText).not.toContain(fx.secretDoc.name);
      const htmlDoc = parseHTML(htmlText).document;
      expect(htmlDoc.getElementById("note-1")?.textContent).toContain(openNoteOne);
      expect(htmlDoc.getElementById("note-2")?.textContent).toContain(keptInside);
      expect(htmlDoc.getElementById("note-3")?.textContent).toContain(openNoteThree);

      // 5. Shared page (with and without citation cards): continuous notes 1, 2, 3, footnote #2 withheld whole.
      for (const citationCards of [true, false]) {
        const shared = await inspectSharePage(fx.core, mind.id, { citationCards });
        expect(shared.html).not.toContain(confidentialNote);
        expect(shared.html).not.toContain(fx.secretDoc.name);
        expect(shared.document.getElementById("note-1")?.textContent).toContain(openNoteOne);
        expect(shared.document.getElementById("note-2")?.textContent).toContain(keptInside);
        expect(shared.document.getElementById("note-3")?.textContent).toContain(openNoteThree);
      }

      // 6. Markdown: continuous [^1], [^2], [^3], footnote #2 withheld whole.
      const md = decode((await fx.core.exportMind(mind.id, { format: "markdown" })).data);
      expect(md).not.toContain(confidentialNote);
      expect(md).not.toContain(fx.secretDoc.name);
      expect(md).toContain("[^1]");
      expect(md).toContain("[^2]");
      expect(md).toContain("[^3]");
      expect(md).toContain(`[^1]: ${openNoteOne}`);
      expect(md).toContain(`[^2]: ${keptInside}`);
      expect(md).toContain(`[^3]: ${openNoteThree}`);

      // Inside the same kept-inside Folder, footnote commentary stays intact.
      await fx.core.moveToFolder({ mindIds: [mind.id], folderId: folder.id });
      const insideMd = decode((await fx.core.exportMind(mind.id, { format: "markdown" })).data);
      expect(insideMd).toContain(confidentialNote);
    });

    // protects=a footnote of an imported Word file whose own mark the User deleted, while a cross-reference to it is still in the text, doesn't give its Document's words to anyone once that Document is kept inside a Folder: not in the User's Word export from outside it, nor in an agent's save_as_word (#1381); fails_when=the cross-reference is made the note's mark again and the note's text goes out with it.
    test("leaves out a footnote whose own mark is gone when its Document may be kept inside a Folder", async () => {
      const fx = await setupFixture(language, true);
      const seed = await fx.core.createMind({ title: "Cross-reference seed" });
      const seedClient = await connectToMind(fx.core, seed.id);
      const says = `${fx.secretDoc.name}:`;
      writeMind(seedClient, [
        paragraph(text("First."), citationNode(fx.secretDoc, "found", fx.secretQuote)),
        paragraph(text(says), citationNode(fx.secretDoc, "found", fx.secretQuote)),
        paragraph(text("Last."), citationNode(fx.openDoc, "found", fx.openQuote)),
      ]);
      await seedClient.settled();
      const bytes = Buffer.from((await fx.core.exportMind(seed.id, { format: "docx" })).data);
      const imported = await importWordBytes(fx.core, fx.sources, fromAnotherComputer(bytes), {
        origin: "own",
      });
      imported.client.doc.transact(() => imported.client.blocks.delete(0, 1));
      await imported.client.settled();

      const open = await inspectDocx(fx.core, imported.mindId);
      expect(open.part("word/footnotes.xml")).toContain(fx.secretDoc.name);
      expect(open.result.footnotes).toBe(2);

      const shared = await fx.core.createLibraryGroup({ name: "Shared", description: "" });
      await fx.core.moveToFolder({ mindIds: [imported.mindId], folderId: shared.id });
      const { launch } = await fx.core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [shared.id],
        propose: true,
      });
      const agent = await connectLegacyAgent(launch);
      const savedByAgent = async () => {
        const result = await agent.callTool({
          name: "save_as_word",
          arguments: { mindId: imported.mindId },
        });
        if (!result.structuredContent) throw new Error(resultText(result));
        const { saved } = result.structuredContent as { saved: string | null };
        return unzip(await readFile(saved ?? ""));
      };
      await fx.core.setOutputLocation(await createTempDataFolder());
      const footnotesOfAgent = async () =>
        (await savedByAgent()).get("word/footnotes.xml")?.toString("utf8") ?? "";
      expect(await footnotesOfAgent()).not.toContain(fx.secretDoc.name);

      await fx.wallSecret();
      const outside = await inspectDocx(fx.core, imported.mindId);
      expect(outside.part("word/footnotes.xml")).not.toContain(fx.secretDoc.name);
      expect(outside.part("word/footnotes.xml")).toContain(fx.openDoc.name);
      expect(outside.part("word/document.xml")).toContain(says);
      expect(outside.result.footnotes).toBe(1);
      const byAgent = await footnotesOfAgent();
      expect(byAgent).not.toContain(fx.secretDoc.name);
      expect(byAgent).toContain(fx.openDoc.name);
    });
  },
);

describe("unrelated-wall export parity for open-only Notes (#4059)", () => {
  // protects=with an unrelated kept-inside Folder present, every export format (Markdown, HTML, shared page with and without cards, Word with and without comments, PDF, source pack, Comparison XLSX/CSV, and check record) of an open-only Note is byte-identical to main's no-wall code path (#4059); fails_when=an unrelated wall alters any export output of a Note holding only open content.
  test("every export of an open-only Note under an unrelated wall is byte-identical to no-wall main", async () => {
    const dataDir = await createTempDataFolder();
    const { printed, printer } = fakePrinter();
    const core = startCore(dataDir, { printer, now: () => new Date(ASKED) });
    const sources = await createTempDataFolder();
    const [openDoc, secretDoc] = await addAndProcess(core, [
      await writeSourceFile(
        sources,
        "Open Report.txt",
        "Open Report states Q3 gross margin was 18%.",
      ),
      await writeSourceFile(
        sources,
        "Secret Ledger.txt",
        "Secret Ledger reports net debt of $914,200.",
      ),
    ]);
    if (!openDoc || !secretDoc) throw new Error("Expected two source Documents");

    const tableId = randomUUID();
    const qId = randomUUID();
    const mind = await core.createMind({ title: "" });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [
      {
        type: "heading",
        attrs: { id: randomUUID(), level: 1 },
        content: [text("Quarterly Open Brief")],
      },
      paragraph(
        text("Read the "),
        text("public filing", [{ type: "link", attrs: { href: "https://example.com/filing" } }]),
        text(" for "),
        {
          type: CALCULATED_FIGURE_NODE,
          attrs: {
            id: randomUUID(),
            analysisId: null,
            figure: {
              label: "Open clause",
              formula: "",
              inputs: [],
              value: "Public Standard Clause",
              unit: { kind: "plain" },
              approximate: false,
              shown: "Public Standard Clause",
              show: { language: "en", as: null, decimals: null, scale: null },
              literals: [],
              engine: FORMULA_VERSION,
              written: null,
              workbook: {
                cell: {
                  sheet: "OpenSheet",
                  ref: "B2",
                  label: "Clause",
                  formula: "B1",
                  value: "Public Standard Clause",
                  input: null,
                },
                steps: [],
                formulaCells: 1,
                moreInputs: 0,
                saved: "Public Standard Clause",
                savedShown: "Public Standard Clause",
                text: {
                  value: "Public Standard Clause",
                  citation: {
                    passageId: "p-open-wb",
                    documentId: openDoc.id,
                    documentName: openDoc.name,
                    contentHash: openDoc.contentHash,
                    pageFrom: 1,
                    pageTo: 1,
                    location: { kind: "rows", sheet: "OpenSheet", from: 2, to: 2 },
                    quote: "Public Standard Clause",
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
        },
        text("."),
        {
          type: FOOTNOTE_NODE,
          attrs: { id: randomUUID(), source: "1" },
          content: [text("Imported Word footnote without Citations.")],
        },
        {
          type: FOOTNOTE_NODE,
          attrs: { id: randomUUID() },
          content: [
            text("Open citation footnote "),
            citationNode(openDoc, "found", "Open Report states Q3 gross margin was 18%."),
          ],
        },
      ),
      {
        type: ANSWER_BLOCK,
        attrs: { id: randomUUID(), status: "done" },
        content: [
          paragraph(
            text("Answer citing "),
            text("methodology", [{ type: "link", attrs: { href: "https://example.com/method" } }]),
            text(" with margin 18%."),
            citationNode(openDoc, "contradicted", "Open Report states Q3 gross margin was 18%.", {
              verdict: "Open Report says 18%.",
              verdictDocuments: [openDoc.id],
            }),
          ),
        ],
      },
      {
        type: "bulletList",
        content: [
          { type: "listItem", content: [paragraph(text("Item one"))] },
          { type: "listItem", content: [paragraph(text("Item two"))] },
        ],
      },
      {
        type: "table",
        attrs: { id: randomUUID() },
        content: [
          {
            type: "tableRow",
            content: [
              { type: "tableHeader", content: [paragraph(text("Metric"))] },
              { type: "tableHeader", content: [paragraph(text("Value"))] },
            ],
          },
          {
            type: "tableRow",
            content: [
              { type: "tableCell", content: [paragraph(text("Gross margin"))] },
              { type: "tableCell", content: [paragraph(text("18%"))] },
            ],
          },
        ],
      },
      {
        type: COMPARISON_TABLE_NODE,
        attrs: {
          id: tableId,
          title: "Open Filings",
          instruction: "Compare margins",
          questions: [{ id: qId, text: "What was gross margin?", label: "Margin", width: 220 }],
        },
        content: [
          {
            type: "comparisonRow",
            attrs: { documentId: openDoc.id, documentName: openDoc.name },
            content: [
              {
                type: "comparisonCell",
                attrs: { questionId: qId, status: "done", edited: true },
                content: [paragraph(text("Edited open margin 18%"))],
              },
            ],
          },
        ],
      },
    ]);
    await client.settled();

    const snapshotAll = async () => {
      const md = await core.exportMind(mind.id, { format: "markdown" });
      const html = await core.exportMind(mind.id, { format: "html" });
      const shareCards = await core.exportMind(mind.id, {
        format: "share-page",
        citationCards: true,
      });
      const sharePlain = await core.exportMind(mind.id, {
        format: "share-page",
        citationCards: false,
      });
      const docxWithComments = await core.exportMind(mind.id, {
        format: "docx",
        commentFailedChecks: true,
      });
      const docxPlain = await core.exportMind(mind.id, {
        format: "docx",
        commentFailedChecks: false,
      });
      const pdf = await core.exportMind(mind.id, { format: "pdf" });
      const printedPdf = { ...printed.at(-1) };
      const pack = await core.exportMind(mind.id, { format: "source-pack" });
      const printedPack = { ...printed.at(-1) };
      const xlsx = await core.saveComparisonExport({ mindId: mind.id, tableId });
      const xlsxBytes =
        xlsx.status === "saved" ? new Uint8Array(await readFile(xlsx.file.path)) : new Uint8Array();
      if (xlsx.status === "saved") await rm(xlsx.file.path, { force: true });
      const csv = await core.saveComparisonCsvExport({ mindId: mind.id, tableId });
      const csvText = csv.status === "saved" ? await readFile(csv.file.path, "utf8") : "";
      if (csv.status === "saved") await rm(csv.file.path, { force: true });
      const savedRecord = await core.saveCheckRecord(mind.id);
      if (savedRecord.status === "saved") {
        await rm(savedRecord.file.path, { force: true });
        await rm(savedRecord.file.path.replace(/\.pdf$/, ".csv"), { force: true });
      }
      const printedRecord = { ...printed.at(-1) };
      return {
        mdFileName: md.fileName,
        mdBytes: Buffer.from(md.data),
        htmlFileName: html.fileName,
        htmlBytes: Buffer.from(html.data),
        shareCardsFileName: shareCards.fileName,
        shareCardsBytes: Buffer.from(shareCards.data),
        sharePlainFileName: sharePlain.fileName,
        sharePlainBytes: Buffer.from(sharePlain.data),
        docxCommentsFileName: docxWithComments.fileName,
        docxCommentsBytes: Buffer.from(docxWithComments.data),
        docxPlainFileName: docxPlain.fileName,
        docxPlainBytes: Buffer.from(docxPlain.data),
        pdfFileName: pdf.fileName,
        printedPdf,
        packFileName: pack.fileName,
        printedPack,
        xlsxBytes: Buffer.from(xlsxBytes),
        csvText,
        recordFileName: savedRecord.status === "saved" ? savedRecord.file.name : "",
        printedRecord,
      };
    };

    const before = await snapshotAll();

    // Create an unrelated kept-inside Folder containing only Secret Ledger.
    const vault = await core.createLibraryGroup({ name: "Unrelated Vault", description: "" });
    await core.updateLibraryGroup(vault.id, {
      name: vault.name,
      description: vault.description,
      keepInside: true,
    });
    await core.assignDocumentGroup(secretDoc.id, vault.id);

    const after = await snapshotAll();

    expect(after.mdFileName).toBe(before.mdFileName);
    expect(after.mdBytes.equals(before.mdBytes)).toBe(true);
    expect(after.htmlFileName).toBe(before.htmlFileName);
    expect(after.htmlBytes.equals(before.htmlBytes)).toBe(true);
    expect(after.shareCardsFileName).toBe(before.shareCardsFileName);
    expect(after.shareCardsBytes.equals(before.shareCardsBytes)).toBe(true);
    expect(after.sharePlainFileName).toBe(before.sharePlainFileName);
    expect(after.sharePlainBytes.equals(before.sharePlainBytes)).toBe(true);
    expect(after.docxCommentsFileName).toBe(before.docxCommentsFileName);
    expect(after.docxCommentsBytes.equals(before.docxCommentsBytes)).toBe(true);
    expect(after.docxPlainFileName).toBe(before.docxPlainFileName);
    expect(after.docxPlainBytes.equals(before.docxPlainBytes)).toBe(true);
    expect(after.pdfFileName).toBe(before.pdfFileName);
    expect(after.printedPdf).toEqual(before.printedPdf);
    expect(after.packFileName).toBe(before.packFileName);
    expect(after.printedPack).toEqual(before.printedPack);
    expect(after.xlsxBytes.equals(before.xlsxBytes)).toBe(true);
    expect(after.csvText).toBe(before.csvText);
    expect(after.recordFileName).toBe(before.recordFileName);
    expect(after.printedRecord).toEqual(before.printedRecord);
  });
});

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
    expect(walledFootnote.source).toBe("Kept inside its Folder");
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
    expect(walledCard.source).toBe("Kept inside its Folder");
    expect(walledCard.spoken).toBe("Kept inside its Folder");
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
      sourceOf: (passage) => passage.documentName ?? "",
      nameOf: (passage) => passage.documentName ?? null,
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

describe("delivery-time fix-quote gating and carried turn settlement (#4059)", () => {
  // protects=a held fix quote recorded before a partial re-check that keeps the same checkId and swaps evidence to an open Document is withheld at delivery once the original Document moves behind a wall, while a quote matching the current allowed evidence still delivers (#4059); fails_when=allowFixQuote lets a stale quote from the now-walled Document through because the check mark's current citations are open.
  test("withholds a held fix quote whose original Document moved behind a wall after a same-checkId re-check", async () => {
    const prompts: string[] = [];
    const firstRun = Promise.withResolvers<void>();
    const runnerReady = Promise.withResolvers<void>();
    let resolveDone: (() => void) | null = null;
    const secondDone = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });
    const ownAi: OwnAiRunner = {
      installed: async () => true,
      status: async () => ({ kind: "ready" }),
      choosesModes: () => true,
      async purge() {
        return true;
      },
      async run(request) {
        request.started?.();
        prompts.push(request.prompt);
        if (prompts.length === 1) {
          runnerReady.resolve();
          await firstRun.promise;
        } else if (prompts.length === 3) {
          resolveDone?.();
        }
        return { kind: "finished", reply: "Done." };
      },
    };
    const fx = await setupFixture("en", true, ownAi);
    const openFolder = await fx.core.createLibraryGroup({ name: "Open Work", description: "" });
    await fx.core.moveToFolder({
      mindIds: [fx.mind.id],
      documentIds: [fx.openDoc.id, fx.secretDoc.id],
      folderId: openFolder.id,
    });

    const sentence = "Net debt was zero in Q3.";
    const client = await connectToMind(fx.core, fx.mind.id);
    writeMind(client, [
      paragraph(
        text(sentence, [
          checkMark(
            [{ documentId: fx.secretDoc.id, contentHash: fx.secretDoc.contentHash }],
            "c-recheck",
            "contradicted",
            sentence,
            { says: fx.secretSays, evidence: fx.secretEvidence },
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

    // 1. Hold a fix turn while Secret Ledger is open and cited by c-recheck.
    const heldStale = await fx.core.askInNote({
      mindId: fx.mind.id,
      words: "",
      pairingId: pairing.id,
      conversationId: started.conversationId,
      fixAsk: true,
      fix: {
        sentences: [
          {
            sentence,
            verdict: "contradicted",
            checkId: "c-recheck",
            quote: fx.secretQuote,
          },
        ],
        language: "en",
      },
    });
    expect(heldStale.kind).toBe("sent");

    // 2. Partial re-check keeps checkId "c-recheck" but replaces evidence with openDoc.
    writeMind(client, [
      paragraph(
        text(sentence, [
          checkMark(
            [{ documentId: fx.openDoc.id, contentHash: fx.openDoc.contentHash }],
            "c-recheck",
            "contradicted",
            sentence,
            { says: fx.visibleVerdict, evidence: fx.openEvidence },
          ),
        ]),
      ),
    ]);
    await client.settled();

    // 3. Move Secret Ledger behind a wall, and also hold a positive-control fix matching openEvidence.
    await fx.wallSecret();
    const heldCurrent = await fx.core.askInNote({
      mindId: fx.mind.id,
      words: "",
      pairingId: pairing.id,
      conversationId: started.conversationId,
      fixAsk: true,
      fix: {
        sentences: [
          {
            sentence,
            verdict: "contradicted",
            checkId: "c-recheck",
            quote: fx.openQuote,
          },
        ],
        language: "en",
      },
    });
    expect(heldCurrent.kind).toBe("sent");

    firstRun.resolve();
    await secondDone;

    expect(prompts).toHaveLength(3);
    expect(prompts[1]).toContain(sentence);
    expect(prompts[1]).not.toContain(fx.secretFigure);
    expect(prompts[1]).not.toContain(fx.secretQuote);
    expect(prompts[2]).toContain(fx.openQuote);
  });

  // protects=app-link fix requests created via askAgent re-evaluate allowFixQuote at read_request delivery on both single-page reads and paged continuations when a Document moves behind a wall after ask time (#4059); fails_when=read_request serves a quote stored in agent_requests.text after its Document is walled, or drops open quotes / drifts pagination offsets.
  test("re-gates app-link fix quotes on read_request single-page and paged continuations", async () => {
    const fx = await setupFixture("en", true);
    const openFolder = await fx.core.createLibraryGroup({ name: "Open Work", description: "" });
    const [secondOpen] = await addAndProcess(fx.core, [
      await writeSourceFile(
        fx.sources,
        "Second Open.txt",
        "Second Open states operating cash flow was $77,000.",
      ),
    ]);
    if (!secondOpen) throw new Error("Expected Second Open Document");
    const secondOpenQuote = "Second Open states operating cash flow was $77,000.";
    const secondOpenEvidence = {
      passageId: "p-open-2",
      documentId: secondOpen.id,
      documentName: secondOpen.name,
      contentHash: secondOpen.contentHash,
      pageFrom: 1,
      pageTo: 1,
      location: { kind: "page" as const, from: 1, to: 1 },
      quote: secondOpenQuote,
      check: "found" as const,
    };
    await fx.core.moveToFolder({
      mindIds: [fx.mind.id],
      documentIds: [fx.openDoc.id, secondOpen.id, fx.secretDoc.id],
      folderId: openFolder.id,
    });

    const sOpen = "Gross margin reached 40% in Q3.";
    const sSecret = "Net debt was zero in Q3.";
    const figureWords = "Private workbook phrase";
    const sFigure = `Clause ${figureWords}.`;
    const sChip = "Ownership \uFFFC is planned.";
    const sCitation = "Operations continue.";
    const sTailOpen = "Operating cash flow was zero in Q3.";
    const padSentence = (index: number) =>
      `Filler sentence ${index} ${"padding words ".repeat(110)}end-${index}.`;
    const fillerBlocks = Array.from({ length: 24 }, (_, idx) => {
      const sentence = padSentence(idx);
      return paragraph(
        text(sentence, [
          checkMark(
            [{ documentId: fx.openDoc.id, contentHash: fx.openDoc.contentHash }],
            `c-pad-${idx}`,
            "contradicted",
            sentence,
            { says: fx.visibleVerdict, evidence: fx.openEvidence },
          ),
        ]),
      );
    });
    const client = await connectToMind(fx.core, fx.mind.id);
    writeMind(client, [
      paragraph(
        text(sOpen, [
          checkMark(
            [{ documentId: fx.openDoc.id, contentHash: fx.openDoc.contentHash }],
            "c-open-app",
            "contradicted",
            sOpen,
            { says: fx.visibleVerdict, evidence: fx.openEvidence },
          ),
        ]),
      ),
      ...fillerBlocks,
      paragraph(
        text("Clause ", [
          checkMark(
            [{ documentId: fx.openDoc.id, contentHash: fx.openDoc.contentHash }],
            "c-figure-tail",
            "contradicted",
            sFigure,
            { evidence: fx.openEvidence },
          ),
        ]),
        workbookTextFigure(fx.secretDoc, figureWords),
        text(".", [
          checkMark(
            [{ documentId: fx.openDoc.id, contentHash: fx.openDoc.contentHash }],
            "c-figure-tail",
            "contradicted",
            sFigure,
            { evidence: fx.openEvidence },
          ),
        ]),
      ),
      paragraph(
        text("Ownership ", [
          checkMark(
            [{ documentId: fx.openDoc.id, contentHash: fx.openDoc.contentHash }],
            "c-chip-tail",
            "contradicted",
            sChip,
            { evidence: fx.openEvidence },
          ),
        ]),
        {
          type: DOCUMENT_CHIP_NODE,
          attrs: { documentId: fx.secretDoc.id, name: fx.secretDoc.name },
        },
        text(" is planned.", [
          checkMark(
            [{ documentId: fx.openDoc.id, contentHash: fx.openDoc.contentHash }],
            "c-chip-tail",
            "contradicted",
            sChip,
            { evidence: fx.openEvidence },
          ),
        ]),
      ),
      paragraph(
        text(sCitation, [
          checkMark(
            [{ documentId: fx.openDoc.id, contentHash: fx.openDoc.contentHash }],
            "c-citation-tail",
            "contradicted",
            sCitation,
            { evidence: fx.openEvidence },
          ),
        ]),
        citationNode(fx.secretDoc, "found", fx.secretQuote),
      ),
      paragraph(
        text(sSecret, [
          checkMark(
            [{ documentId: fx.secretDoc.id, contentHash: fx.secretDoc.contentHash }],
            "c-secret-app",
            "contradicted",
            sSecret,
            { says: fx.secretSays, evidence: fx.secretEvidence },
          ),
        ]),
      ),
      paragraph(
        text(sTailOpen, [
          checkMark(
            [{ documentId: secondOpen.id, contentHash: secondOpen.contentHash }],
            "c-open-tail",
            "contradicted",
            sTailOpen,
            { says: secondOpenQuote, evidence: secondOpenEvidence },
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
      // 1. Single-page fix: ask while secretDoc is open, THEN wall secretDoc before read_request.
      await fx.core.askAgent({
        pairingId: pairing.id,
        mindId: fx.mind.id,
        ask: {
          kind: "fix",
          sentences: [
            {
              sentence: sSecret,
              verdict: "contradicted",
              checkId: "c-secret-app",
              quote: fx.secretQuote,
            },
            {
              sentence: sOpen,
              verdict: "contradicted",
              checkId: "c-open-app",
              quote: fx.openQuote,
            },
          ],
        },
      });
      const vault = await fx.wallSecret();
      const single = JSON.parse(
        resultText(await agent.callTool({ name: "read_request", arguments: {} })),
      ) as { request: string };
      expect(single.request).toContain(sSecret);
      expect(single.request).not.toContain(fx.secretFigure);
      expect(single.request).not.toContain(fx.secretQuote);
      expect(single.request).toContain(sOpen);
      expect(single.request).toContain(fx.openQuote);

      // 2. Paged fix: unwall secretDoc, ask a >32 KB multi-sentence fix, read page 1 while open,
      //    THEN wall secretDoc before reading continuation pages.
      await fx.core.assignDocumentGroup(fx.secretDoc.id, openFolder.id);
      await fx.core.askAgent({
        pairingId: pairing.id,
        mindId: fx.mind.id,
        ask: {
          kind: "fix",
          sentences: [
            {
              sentence: sOpen,
              verdict: "contradicted",
              checkId: "c-open-app",
              quote: fx.openQuote,
            },
            ...Array.from({ length: 24 }, (_, idx) => ({
              sentence: padSentence(idx),
              verdict: "contradicted" as const,
              checkId: `c-pad-${idx}`,
            })),
            {
              sentence: sFigure,
              verdict: "contradicted",
              checkId: "c-figure-tail",
              quote: fx.openQuote,
            },
            {
              sentence: sChip,
              verdict: "contradicted",
              checkId: "c-chip-tail",
              quote: fx.openQuote,
            },
            {
              sentence: sCitation,
              verdict: "contradicted",
              checkId: "c-citation-tail",
              quote: fx.openQuote,
            },
            {
              sentence: sSecret,
              verdict: "contradicted",
              checkId: "c-secret-app",
              quote: fx.secretQuote,
            },
            {
              sentence: sTailOpen,
              verdict: "contradicted",
              checkId: "c-open-tail",
              quote: secondOpenQuote,
            },
          ],
        },
      });
      const page1 = JSON.parse(
        resultText(await agent.callTool({ name: "read_request", arguments: {} })),
      ) as { request: string; requestId?: string; nextFrom?: number };
      expect(page1.request).toContain(fx.openQuote);
      expect(page1.requestId).toBeTruthy();
      expect(typeof page1.nextFrom).toBe("number");

      // Wall Secret Ledger between page 1 and page 2.
      await fx.core.assignDocumentGroup(fx.secretDoc.id, vault.id);
      let combinedTail = "";
      let nextFrom = page1.nextFrom;
      let pages = 0;
      while (typeof nextFrom === "number" && pages < 10) {
        pages += 1;
        const cont = JSON.parse(
          resultText(
            await agent.callTool({
              name: "read_request",
              arguments: { requestId: page1.requestId, from: nextFrom },
            }),
          ),
        ) as { request: string; nextFrom?: number };
        combinedTail += cont.request;
        nextFrom = cont.nextFrom;
      }
      expect(nextFrom).toBeUndefined();
      expect(combinedTail).toContain(sSecret);
      expect(combinedTail).not.toContain(fx.secretFigure);
      expect(combinedTail).not.toContain(fx.secretQuote);
      expect(combinedTail).not.toContain(figureWords);
      expect(combinedTail).toContain("Kept inside Private Folder");
      expect(combinedTail.match(/Kept inside Private Folder/g)?.length ?? 0).toBeGreaterThanOrEqual(
        3,
      );
      expect(combinedTail).toContain(sTailOpen);
      expect(combinedTail).toContain(secondOpenQuote);
    } finally {
      await agent.close();
    }
  });

  // protects=when a carried fix request grows past the program's host request bound on reformatting during handOn (for example after unwalled quotes are re-included), handOn settles the carried turn to unsent and still runs subsequent held turns instead of stranding carried rows in waiting (#4059, #822); fails_when=handOn throws and leaves carried rows stuck in waiting.
  test("settles carried fix requests to unsent and advances nextHeld when reformatting exceeds the program's bound", async () => {
    const prompts: string[] = [];
    const firstRun = Promise.withResolvers<void>();
    const runnerReady = Promise.withResolvers<void>();
    const followDone = Promise.withResolvers<void>();
    const ownAi: OwnAiRunner = {
      installed: async () => true,
      status: async () => ({ kind: "ready" }),
      choosesModes: () => true,
      async purge() {
        return true;
      },
      async run(request) {
        request.started?.();
        prompts.push(request.prompt);
        if (prompts.length === 1) {
          runnerReady.resolve();
          await firstRun.promise;
        } else {
          followDone.resolve();
        }
        return { kind: "finished", reply: "Done." };
      },
    };
    const fx = await setupFixture("en", true, ownAi);
    const openFolder = await fx.core.createLibraryGroup({ name: "Open Work", description: "" });
    const longQuote = `Long open quote ${"detail text ".repeat(1_800)}end-quote.`;
    const [longDoc] = await addAndProcess(fx.core, [
      await writeSourceFile(fx.sources, "Long Open.txt", longQuote),
    ]);
    if (!longDoc) throw new Error("Expected Long Open Document");
    const longEvidence = {
      passageId: "p-long-open",
      documentId: longDoc.id,
      documentName: longDoc.name,
      contentHash: longDoc.contentHash,
      pageFrom: 1,
      pageTo: 1,
      location: { kind: "page" as const, from: 1, to: 1 },
      quote: longQuote,
      check: "found" as const,
    };
    const vault = await fx.wallSecret();
    await fx.core.moveToFolder({
      mindIds: [fx.mind.id],
      documentIds: [fx.openDoc.id],
      folderId: openFolder.id,
    });
    // Start with longDoc behind the wall so quotes are stripped at askInNote time (fits Antigravity's 160,000-byte bound).
    await fx.core.assignDocumentGroup(longDoc.id, vault.id);

    const sentences = Array.from({ length: 8 }, (_, idx) => ({
      id: `c-big-${idx}`,
      text: `Big claim ${idx} ${"statement words ".repeat(16)}done-${idx}.`,
    }));
    const client = await connectToMind(fx.core, fx.mind.id);
    writeMind(
      client,
      sentences.map((item) =>
        paragraph(
          text(item.text, [
            checkMark(
              [{ documentId: longDoc.id, contentHash: longDoc.contentHash }],
              item.id,
              "contradicted",
              item.text,
              { says: "Differs.", evidence: longEvidence },
            ),
          ]),
        ),
      ),
    );
    await client.settled();

    const { pairing } = await fx.core.connectAgent({
      name: "Antigravity",
      client: "antigravity",
      folderIds: [openFolder.id],
      propose: true,
    });
    await fx.core.allowDataFlow("hosted-agents", `agent:${pairing.id}`);

    const started = await fx.core.askInNote({
      mindId: fx.mind.id,
      words: "Initial turn.",
      pairingId: pairing.id,
    });
    expect(started.kind).toBe("started");
    if (started.kind !== "started") return;
    await runnerReady.promise;

    // Hold the fix request while longDoc is walled (fits Antigravity's host bound without quotes), then click Send now
    // without a meanwhile listener so it waits in `sent` to be carried by handOn().
    const carriedFix = await fx.core.askInNote({
      mindId: fx.mind.id,
      words: "",
      pairingId: pairing.id,
      conversationId: started.conversationId,
      fixAsk: true,
      fix: {
        sentences: sentences.map((item) => ({
          sentence: item.text,
          verdict: "contradicted" as const,
          checkId: item.id,
          quote: longQuote,
        })),
        language: "en",
      },
    });
    expect(carriedFix.kind).toBe("sent");
    if (carriedFix.kind !== "sent") return;
    await fx.core.sendNowInNote(started.conversationId, carriedFix.turnId);

    // Queue a normal held follow-up behind it to verify nextHeld still runs.
    const followUp = await fx.core.askInNote({
      mindId: fx.mind.id,
      words: "Follow-up after failed carried fix.",
      pairingId: pairing.id,
      conversationId: started.conversationId,
    });
    expect(followUp.kind).toBe("sent");

    // Unwall longDoc before turn 1 ends so reformatting restores all 8 long quotes (> 4000 chars).
    await fx.core.assignDocumentGroup(longDoc.id, openFolder.id);
    firstRun.resolve();
    await followDone.promise;

    const turns = await fx.core.noteConversation(started.conversationId);
    const carriedTurn = turns.find((each) => each.id === carriedFix.turnId);
    expect(carriedTurn?.outcome).toBe("unsent");
    expect(prompts.some((each) => each.includes("Follow-up after failed carried fix."))).toBe(true);
  });
});

describe("Document chips in sent files", () => {
  const chip = (doc: Document): JSONContent => ({
    type: DOCUMENT_CHIP_NODE,
    attrs: { documentId: doc.id, name: doc.name },
  });

  const zipDump = (bytes: Uint8Array): string => {
    const parts = unzip(bytes);
    const out: string[] = [];
    for (const [name, data] of parts) {
      if (name.endsWith(".xml") || name.endsWith(".rels")) {
        const xml = data.toString("utf8");
        checkWellFormed(xml);
        out.push(`--- ${name} ---\n${xml}`);
      }
    }
    return out.join("\n");
  };

  async function setUpChips() {
    const dataDir = await createTempDataFolder();
    const outDir = await createTempDataFolder();
    const sourcesDir = await createSourceFolder();
    const { printed, printer } = fakePrinter();
    const core = startCore(dataDir, { printer });
    await core.setOutputLocation(outDir);
    const secretFile = await writeSourceFile(sourcesDir, "KestrelVaultLedger.md", "Secret row.");
    const openFile = await writeSourceFile(sourcesDir, "HarborPublicBrief.md", "Open row.");
    const [secret, open] = await addAndProcess(core, [secretFile, openFile]);
    if (!secret || !open) throw new Error("Expected both Documents.");
    const vault = await core.createLibraryGroup({ name: "KestrelVault", description: "" });
    const openFolder = await core.createLibraryGroup({ name: "Harbor", description: "" });
    await core.assignDocumentGroup(secret.id, vault.id);
    await core.assignDocumentGroup(open.id, openFolder.id);
    await core.updateLibraryGroup(vault.id, {
      name: vault.name,
      description: "",
      keepInside: true,
    });
    return { core, outDir, sourcesDir, printed, secret, open, vault, openFolder };
  }

  // protects=a walled Document chip's name is withheld in Word, patched Word, Markdown, HTML, PDF, share-page, source-pack, Excel and CSV exports, and when reopened as a Note, while an own-wall or open chip stays; fails_when=a walled Document's name appears in any part of a sent file or its reopened Note
  test("withholds walled Document chips across sent files and keeps own-wall and open chips", async () => {
    const { core, printed, secret, open, vault, openFolder } = await setUpChips();
    try {
      const tableId = randomUUID();
      const blocks: JSONContent[] = [
        paragraph(text("Sources: "), chip(secret), text(" and "), chip(open), text(".")),
        {
          type: COMPARISON_TABLE_NODE,
          attrs: { id: tableId, title: "Review table", questions: [{ id: "q1", text: "Notes" }] },
          content: [
            {
              type: "comparisonRow",
              attrs: { documentId: open.id, documentName: open.name },
              content: [
                {
                  type: "comparisonCell",
                  attrs: { questionId: "q1" },
                  content: [paragraph(text("See "), chip(secret), text(" and "), chip(open))],
                },
              ],
            },
          ],
        },
      ];

      const outside = await core.createMind({ title: "Outside Review", folderId: openFolder.id });
      const outsideClient = await connectToMind(core, outside.id);
      writeMind(outsideClient, blocks);
      await outsideClient.settled();

      const inside = await core.createMind({ title: "Inside Review", folderId: vault.id });
      const insideClient = await connectToMind(core, inside.id);
      writeMind(insideClient, blocks);
      await insideClient.settled();

      // Word (native): every XML/rels part (including docProps) withholds secret and never names the Folder.
      const docx = await core.exportMind(outside.id, { format: "docx" });
      const docxXml = zipDump(docx.data);
      expect(docxXml).not.toContain("KestrelVaultLedger");
      expect(docxXml).not.toContain("KestrelVault");
      expect(docxXml).toContain("HarborPublicBrief");
      expect(docxXml).toContain(
        withheldDocumentLabel((key, params) => translate("en", key, params)),
      );

      // Reopened as a Note: no hidden copy of the walled Document's name survives.
      const reopened = await importWordBytes(
        core,
        await createSourceFolder(),
        Buffer.from(docx.data),
        { name: "Reopened.docx", origin: "own", folderId: openFolder.id },
      );
      const reopenedJson = JSON.stringify(readMind(reopened.client).toJSON());
      expect(reopenedJson).not.toContain("KestrelVaultLedger");
      expect(reopenedJson).not.toContain("KestrelVault");
      expect(reopenedJson).toContain("HarborPublicBrief");

      // Markdown, HTML, share-page, PDF
      const md = decode((await core.exportMind(outside.id, { format: "markdown" })).data);
      expect(md).not.toContain("KestrelVaultLedger");
      expect(md).not.toContain("KestrelVault");
      expect(md).toContain("HarborPublicBrief");

      const html = decode((await core.exportMind(outside.id, { format: "html" })).data);
      expect(html).not.toContain("KestrelVaultLedger");
      expect(html).not.toContain("KestrelVault");
      expect(html).toContain("HarborPublicBrief");

      const share = decode((await core.exportMind(outside.id, { format: "share-page" })).data);
      expect(share).not.toContain("KestrelVaultLedger");
      expect(share).not.toContain("KestrelVault");
      expect(share).toContain("HarborPublicBrief");

      printed.length = 0;
      await core.exportMind(outside.id, { format: "pdf" });
      const pdfHtml = JSON.stringify(printed);
      expect(pdfHtml).not.toContain("KestrelVaultLedger");
      expect(pdfHtml).not.toContain("KestrelVault");
      expect(pdfHtml).toContain("HarborPublicBrief");

      // Comparison Excel (.xlsx) and CSV (.csv)
      const xlsxSaved = await core.saveComparisonExport({ mindId: outside.id, tableId });
      expect(xlsxSaved.status).toBe("saved");
      if (xlsxSaved.status === "saved") {
        const xlsxDump = zipDump(await readFile(xlsxSaved.file.path));
        expect(xlsxDump).not.toContain("KestrelVaultLedger");
        expect(xlsxDump).not.toContain("KestrelVault");
        expect(xlsxDump).toContain("HarborPublicBrief");
      }
      const csvSaved = await core.saveComparisonCsvExport({ mindId: outside.id, tableId });
      expect(csvSaved.status).toBe("saved");
      if (csvSaved.status === "saved") {
        const csvText = await readFile(csvSaved.file.path, "utf8");
        expect(csvText).not.toContain("KestrelVaultLedger");
        expect(csvText).not.toContain("KestrelVault");
        expect(csvText).toContain("HarborPublicBrief");
      }

      // Patched Word file: editing an existing paragraph to insert a walled chip withholds it too.
      const patched = await importWordBytes(
        core,
        await createSourceFolder(),
        wordFile({ body: docxParagraph("Original line.") }),
        { name: "Original.docx", origin: "own", folderId: openFolder.id },
      );
      const existing = (readMind(patched.client).toJSON().content ?? []) as JSONContent[];
      const first = existing[0];
      if (!first) throw new Error("Expected imported paragraph.");
      first.content = [
        ...(first.content ?? []),
        text(" Ref "),
        chip(secret),
        text(" and "),
        chip(open),
      ];
      writeMind(patched.client, existing);
      await patched.client.settled();
      const patchedDocx = await core.exportMind(patched.mindId, { format: "docx" });
      const patchedXml = zipDump(patchedDocx.data);
      expect(patchedXml).not.toContain("KestrelVaultLedger");
      expect(patchedXml).not.toContain("KestrelVault");
      expect(patchedXml).toContain("HarborPublicBrief");

      // Reverse: Note inside the same wall keeps its own Document chip intact.
      const insideXml = zipDump((await core.exportMind(inside.id, { format: "docx" })).data);
      expect(insideXml).toContain("KestrelVaultLedger");
      expect(insideXml).toContain("HarborPublicBrief");
      const insideMd = decode((await core.exportMind(inside.id, { format: "markdown" })).data);
      expect(insideMd).toContain("KestrelVaultLedger");
    } finally {
      core.close();
    }
  });

  // protects=an untitled Note whose first line is a walled Document chip does not leak that name into exported file names, titles, docProps, check records or figure schedule workbooks; fails_when=the walled name appears in fileName, title, docProps or body
  test("withholds a walled Document chip on the first line of an untitled Note", async () => {
    const { core, printed, secret, open, vault, openFolder } = await setUpChips();
    try {
      const untitledOutside = await core.createMind({ title: "", folderId: openFolder.id });
      const outClient = await connectToMind(core, untitledOutside.id);
      writeMind(outClient, [paragraph(chip(secret), text(" summary"))]);
      await outClient.settled();

      const preview = await core.previewMindExport(untitledOutside.id, { format: "docx" });
      expect(preview.fileName).not.toContain("KestrelVaultLedger");
      expect(preview.fileName).not.toContain("KestrelVault");

      const docx = await core.exportMind(untitledOutside.id, { format: "docx" });
      expect(docx.fileName).not.toContain("KestrelVaultLedger");
      expect(docx.fileName).not.toContain("KestrelVault");
      const docxXml = zipDump(docx.data);
      expect(docxXml).not.toContain("KestrelVaultLedger");
      expect(docxXml).not.toContain("KestrelVault");

      const md = await core.exportMind(untitledOutside.id, { format: "markdown" });
      expect(md.fileName).not.toContain("KestrelVaultLedger");
      expect(decode(md.data)).not.toContain("KestrelVaultLedger");

      printed.length = 0;
      const record = await core.saveCheckRecord(untitledOutside.id);
      expect(record.status).toBe("saved");
      if (record.status === "saved") {
        expect(record.file.path).not.toContain("KestrelVaultLedger");
        const recordHtml = JSON.stringify(printed);
        expect(recordHtml).not.toContain("KestrelVaultLedger");
        expect(recordHtml).not.toContain("KestrelVault");
      }

      const schedule = await core.saveFigureScheduleExport(untitledOutside.id);
      expect(schedule.status).toBe("saved");
      if (schedule.status === "saved") {
        expect(schedule.file.path).not.toContain("KestrelVaultLedger");
        const xlsxDump = zipDump(await readFile(schedule.file.path));
        expect(xlsxDump).not.toContain("KestrelVaultLedger");
        expect(xlsxDump).not.toContain("KestrelVault");
      }

      // Reverse: untitled Note inside the same wall and untitled Note with an open chip keep their names.
      const untitledInside = await core.createMind({ title: "", folderId: vault.id });
      const inClient = await connectToMind(core, untitledInside.id);
      writeMind(inClient, [paragraph(chip(secret), text(" summary"))]);
      await inClient.settled();
      const insideDocx = await core.exportMind(untitledInside.id, { format: "docx" });
      expect(insideDocx.fileName).toContain("KestrelVaultLedger");

      const untitledOpen = await core.createMind({ title: "", folderId: openFolder.id });
      const openClient = await connectToMind(core, untitledOpen.id);
      writeMind(openClient, [paragraph(chip(open), text(" summary"))]);
      await openClient.settled();
      const openDocx = await core.exportMind(untitledOpen.id, { format: "docx" });
      expect(openDocx.fileName).toContain("HarborPublicBrief");
    } finally {
      core.close();
    }
  });
});
