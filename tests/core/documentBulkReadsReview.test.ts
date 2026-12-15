import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { JSONContent } from "@tiptap/core";
import { describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import { blocksNeedDocuments } from "../../src/core/answers/contextDocuments";
import {
  ANALYSIS_TABLE_ATTRIBUTE,
  ANALYSIS_TABLE_NODE,
  CALCULATED_FIGURE_NODE,
  CHART_NODE,
  type ClaimCheckAttributes,
  type Document,
  MIND_CHECK_READ_FIELD,
  MIND_CONTENT_FIELD,
} from "../../src/core/api";
import { createCheckRecord } from "../../src/core/checkRecord";
import { collectDocumentRefs } from "../../src/core/checkRecord/recordRefs";
import * as figureScheduleModule from "../../src/core/figureSchedule";
import type { ChartAttributes } from "../../src/shared/charts";
import { recordCheckRead } from "../../src/shared/checkRead";
import { installFigureRuns } from "../../src/shared/figureRuns";
import { FORMULA_VERSION } from "../../src/shared/formula";
import { LIBRARY_FACTS, versionsWithLibrary } from "../../src/shared/libraryFacts";
import { answerEnded } from "../helpers/citations";
import { createTempDataFolder, startCore } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";
import { unzip } from "../helpers/docx";
import { connectToMind } from "../helpers/mindClient";
import { writeMind } from "../helpers/minds";
import { scriptedModel, scriptedModels } from "../helpers/models";
import { fakePrinter } from "../helpers/printer";
import { transcribingCore, until } from "../helpers/transcription";

const NOW = "2026-12-15T09:00:00.000Z";

const text = (value: string, ...marks: { type: string; attrs?: object }[]): JSONContent => ({
  type: "text",
  text: value,
  ...(marks.length ? { marks } : {}),
});
const paragraph = (id: string, ...content: JSONContent[]): JSONContent => ({
  type: "paragraph",
  attrs: { id },
  content,
});

function makeWorkbookTextFigure(
  doc: Document,
  cellText: string,
  id: string,
  language: "en" | "zh-CN",
): JSONContent {
  return {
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
  };
}

describe("PR #4413 review regressions and parity checks", () => {
  for (const language of ["en", "zh-CN"] as const) {
    test(`Blocker 1 (${language}): figure schedule and xlsx export withhold walled workbook text figure in an untitled Note's automatic title`, async () => {
      const dataDir = await createTempDataFolder();
      const src = await createSourceFolder();
      const out = await createSourceFolder();
      const core = startCore(dataDir, { now: () => new Date(NOW) });
      try {
        await core.updateSettings({ user: { language } });
        await core.setOutputLocation(out);
        const secretPath = await writeSourceFile(
          src,
          "SecretLedger.md",
          "# Secret Ledger\n\nConfidential Title Clause 77",
        );
        const [secretDoc] = await addAndProcess(core, [secretPath]);
        if (!secretDoc) throw new Error("Expected secretDoc");
        const folderName = language === "zh-CN" ? "机密文件夹" : "Private Folder";
        const expectedWall =
          language === "zh-CN" ? "仅在“机密文件夹”内使用" : "Kept inside Private Folder";
        const secretText =
          language === "zh-CN" ? "机密标题条款七七" : "Confidential Title Clause 77";

        const untitled = await core.createMind({ title: "" });
        const client = await connectToMind(core, untitled.id);
        writeMind(client, [
          paragraph(randomUUID(), makeWorkbookTextFigure(secretDoc, secretText, "fig-1", language)),
        ]);
        await client.settled();

        const privateFolder = await core.createLibraryGroup({
          name: folderName,
          description: "",
        });
        await core.updateLibraryGroup(privateFolder.id, {
          name: folderName,
          description: "",
          keepInside: true,
        });
        await core.assignDocumentGroup(secretDoc.id, privateFolder.id);

        const schedule = await core.getFigureSchedule(untitled.id);
        expect(schedule.name).toBe(expectedWall);
        expect(schedule.name).not.toContain(secretText);

        const saved = await core.saveFigureScheduleExport(untitled.id);
        expect(saved.status).toBe("saved");
        if (saved.status === "saved") {
          expect(saved.file.name).not.toContain(secretText);
          expect(saved.file.name).toContain(expectedWall);
          const xlsxFiles = unzip(await readFile(saved.file.path));
          const xlsxText = [...xlsxFiles.entries()]
            .filter(([name]) => name.endsWith(".xml"))
            .map(([, bytes]) => bytes.toString("utf8"))
            .join("\n");
          expect(xlsxText).not.toContain(secretText);
          expect(xlsxText).toContain(expectedWall);
        }
      } finally {
        core.close();
      }
    });
  }

  test("Blocker 1 (heading figure): figure schedule withholds a walled workbook text figure inside a heading on an untitled Note", async () => {
    const dataDir = await createTempDataFolder();
    const src = await createSourceFolder();
    const core = startCore(dataDir, { now: () => new Date(NOW) });
    try {
      const secretText = "Confidential Heading Clause 88";
      const secretPath = await writeSourceFile(
        src,
        "SecretHeading.md",
        `# Secret\n\n${secretText}`,
      );
      const [secretDoc] = await addAndProcess(core, [secretPath]);
      if (!secretDoc) throw new Error("Expected secretDoc");

      const untitled = await core.createMind({ title: "" });
      const client = await connectToMind(core, untitled.id);
      writeMind(client, [
        {
          type: "heading",
          attrs: { id: randomUUID(), level: 1 },
          content: [
            text("Heading: "),
            makeWorkbookTextFigure(secretDoc, secretText, "fig-heading", "en"),
          ],
        },
        paragraph(randomUUID(), text("Plain body line.")),
      ]);
      await client.settled();

      const privateFolder = await core.createLibraryGroup({
        name: "Vault",
        description: "",
      });
      await core.updateLibraryGroup(privateFolder.id, {
        name: "Vault",
        description: "",
        keepInside: true,
      });
      await core.assignDocumentGroup(secretDoc.id, privateFolder.id);

      const schedule = await core.getFigureSchedule(untitled.id);
      expect(schedule.name).toBe("Heading: Kept inside Vault");
      expect(schedule.name).not.toContain(secretText);
    } finally {
      core.close();
    }
  });

  test("Blocker 2a: conversation beside a chart-only Note sends the renamed Document name", async () => {
    const dataDir = await createTempDataFolder();
    const src = await createSourceFolder();
    const seenPrompts: string[] = [];
    const models = scriptedModels(
      scriptedModel((call) => {
        seenPrompts.push(call.prompt);
        return { text: "Noted." };
      }),
    );
    const core = startCore(dataDir, {
      createChatModel: models.createChatModel,
      now: () => new Date(NOW),
    });
    try {
      await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
      const file = await writeSourceFile(src, "Acme.md", "# Acme\n\nRevenue reached 42 million.");
      const [doc] = await addAndProcess(core, [file]);
      if (!doc) throw new Error("Expected doc");

      const mind = await core.createMind({ title: "Chart Note" });
      const client = await connectToMind(core, mind.id);
      const chartAttrs: ChartAttributes = {
        kind: "bar",
        title: "Acme Revenue",
        drawn: null,
        source: { kind: "table", blockId: "deleted-table" },
        data: {
          labelHeading: "Year",
          series: ["Revenue"],
          rows: [
            {
              label: "2025",
              values: [
                {
                  shown: "42",
                  value: 42,
                  unit: { kind: "plain" },
                  scale: 1,
                  citation: {
                    passageId: `p-${doc.id}`,
                    documentId: doc.id,
                    documentName: "Acme",
                    contentHash: doc.contentHash,
                    pageFrom: 1,
                    pageTo: 1,
                    location: { kind: "page", from: 1, to: 1 },
                    quote: "Revenue reached 42 million.",
                    check: "found",
                    checkReason: null,
                  },
                  from: { kind: "cell", row: 0, column: 1 },
                },
              ],
            },
          ],
          cutFrom: null,
          cutRows: [],
        },
      };
      writeMind(client, [{ type: CHART_NODE, attrs: { id: randomUUID(), ...chartAttrs } }]);
      await client.settled();

      await core.renameDocument(doc.id, "Acme annual report");
      const asked = await core.askInConversation({
        mindId: mind.id,
        text: "What does the chart cite?",
      });
      expect(asked.asked).toBe(true);
      if (!asked.asked) throw new Error("Expected asked");
      await answerEnded(core, asked.answerId);

      const mindBlock =
        seenPrompts.map((p) => /<mind[\s\S]*?<\/mind>/.exec(p)?.[0]).find(Boolean) ?? "";
      expect(mindBlock).toContain("Acme annual report, p. 1");
      expect(mindBlock).not.toContain("[Acme, p. 1");
    } finally {
      core.close();
    }
  });

  test("Blocker 2b: conversation beside a chart-only Note citing a Transcript by time sends its live speakers", async () => {
    const dataDir = await createTempDataFolder();
    const seenPrompts: string[] = [];
    const models = scriptedModels(
      scriptedModel((call) => {
        seenPrompts.push(call.prompt);
        return { text: "Noted." };
      }),
    );
    const { core, record } = await transcribingCore(dataDir, {
      createChatModel: models.createChatModel,
      engine: {
        lines: ["Revenue grew to 42 million."],
        theirLines: ["Margins held steady."],
      },
    });
    try {
      await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
      const meeting = await core.createMeeting();
      await core.startMeeting({ meetingId: meeting.id, systemAudio: true });
      record(3_000, ["system"]);
      const live = await until(core, meeting.id, (t) => t.lines >= 1 && t.documentId !== null);
      await core.stopMeeting(meeting.id);
      const docId = live.documentId as string;
      await waitForProcessing(core, [docId]);
      const docs = await core.listDocuments();
      const transcriptDoc = docs.find((d) => d.id === docId);
      if (!transcriptDoc) throw new Error("Expected transcriptDoc");
      await core.renameDocument(docId, "Board Q3 Call");
      await core.setTranscriptSpeakers({
        documentId: docId,
        speakers: { labels: { Them: "Priya Nair" }, lines: {} },
      });

      const mind = await core.createMind({ title: "Transcript Chart" });
      const client = await connectToMind(core, mind.id);
      const chartAttrs: ChartAttributes = {
        kind: "bar",
        title: "Call Numbers",
        drawn: null,
        source: { kind: "table", blockId: "deleted-table" },
        data: {
          labelHeading: "Metric",
          series: ["Value"],
          rows: [
            {
              label: "Margin",
              values: [
                {
                  shown: "42",
                  value: 42,
                  unit: { kind: "plain" },
                  scale: 1,
                  citation: {
                    passageId: `p-${docId}`,
                    documentId: docId,
                    documentName: "Q3 Call",
                    contentHash: transcriptDoc.contentHash,
                    pageFrom: null,
                    pageTo: null,
                    location: { kind: "time", from: 0, to: 3_000, speaker: "Them" },
                    quote: "Margins held steady.",
                    check: "found",
                    checkReason: null,
                  },
                  from: { kind: "cell", row: 0, column: 1 },
                },
              ],
            },
          ],
          cutFrom: null,
          cutRows: [],
        },
      };
      writeMind(client, [{ type: CHART_NODE, attrs: { id: randomUUID(), ...chartAttrs } }]);
      await client.settled();

      const asked = await core.askInConversation({
        mindId: mind.id,
        text: "Who gave the figure in the chart?",
      });
      expect(asked.asked).toBe(true);
      if (!asked.asked) throw new Error("Expected asked");
      await answerEnded(core, asked.answerId);

      const mindBlock =
        seenPrompts.map((p) => /<mind[\s\S]*?<\/mind>/.exec(p)?.[0]).find(Boolean) ?? "";
      expect(mindBlock).toContain("Board Q3 Call");
      expect(mindBlock).toContain("Priya Nair");
    } finally {
      core.close();
    }
  });

  test("Blocker 2c: blocksNeedDocuments returns false only for known safe prose nodes/attributes and true for charts, Analysis tables, unknown nodes, and unknown attributes", () => {
    const makeDoc = (build: (frag: Y.XmlFragment) => void) => {
      const doc = new Y.Doc();
      const frag = doc.getXmlFragment(MIND_CONTENT_FIELD);
      build(frag);
      return { doc, frag };
    };

    const plain = makeDoc((frag) => {
      const p = new Y.XmlElement("paragraph");
      p.setAttribute("id", "b1");
      const t = new Y.XmlText("Just plain notes.");
      t.format(0, 4, { bold: true });
      p.insert(0, [t]);
      frag.insert(0, [p]);
    });
    expect(blocksNeedDocuments(plain.frag)).toBe(false);
    plain.doc.destroy();

    const analysisTable = makeDoc((frag) => {
      const table = new Y.XmlElement("table");
      table.setAttribute(ANALYSIS_TABLE_ATTRIBUTE, JSON.stringify({ id: "run-1", key: "t1" }));
      frag.insert(0, [table]);
    });
    expect(blocksNeedDocuments(analysisTable.frag)).toBe(true);
    analysisTable.doc.destroy();

    const analysisInline = makeDoc((frag) => {
      const p = new Y.XmlElement("paragraph");
      const marker = new Y.XmlElement(ANALYSIS_TABLE_NODE);
      p.insert(0, [marker]);
      frag.insert(0, [p]);
    });
    expect(blocksNeedDocuments(analysisInline.frag)).toBe(true);
    analysisInline.doc.destroy();

    const unknownNode = makeDoc((frag) => {
      frag.insert(0, [new Y.XmlElement("futureCitationBlock")]);
    });
    expect(blocksNeedDocuments(unknownNode.frag)).toBe(true);
    unknownNode.doc.destroy();

    const unknownAttr = makeDoc((frag) => {
      const p = new Y.XmlElement("paragraph");
      p.setAttribute("futureRef", JSON.stringify({ documentId: "doc-1" }));
      frag.insert(0, [p]);
    });
    expect(blocksNeedDocuments(unknownAttr.frag)).toBe(true);
    unknownAttr.doc.destroy();
  });

  test("Item 3a: cold Note loaded from SQLite collects figureRuns and checkRead maps so unchanged Analysis figures stay supported", async () => {
    const dataDir = await createTempDataFolder();
    const src = await createSourceFolder();
    const outWarm = await createSourceFolder();
    const outCold = await createSourceFolder();
    const printerWarm = fakePrinter();
    const printerCold = fakePrinter();
    let mindId = "";

    const core1 = startCore(dataDir, { printer: printerWarm.printer, now: () => new Date(NOW) });
    try {
      const file = await writeSourceFile(src, "Sales.md", "# Sales\n\nItem\tAmount\nA\t10\nB\t20");
      const [salesDoc] = await addAndProcess(core1, [file]);
      if (!salesDoc) throw new Error("Expected salesDoc");

      const mind = await core1.createMind({ title: "Analysis Cold Note" });
      mindId = mind.id;
      const client = await connectToMind(core1, mind.id);
      const runId = "run-cold-1";
      installFigureRuns(client.doc, [
        {
          id: runId,
          title: "Sales Total",
          language: "python",
          code: "result('total', 30)",
          inputs: [
            {
              kind: "range",
              name: "sales",
              citation: {
                passageId: `p-${salesDoc.id}`,
                documentId: salesDoc.id,
                documentName: salesDoc.name,
                contentHash: salesDoc.contentHash,
                pageFrom: 1,
                pageTo: 1,
                location: { kind: "page", from: 1, to: 1 },
                quote: "Item\tAmount",
                check: "found",
                checkReason: null,
              },
              range: "A1:B3",
              rows: 2,
              columns: 2,
              rowCount: 2,
              cut: false,
              sha256: "a".repeat(64),
            },
          ],
          versions: null,
          codeSha256: "b".repeat(64),
          ranAt: NOW,
          values: [
            {
              kind: "figure",
              name: "total",
              label: "Total",
              unit: null,
              value: 30,
              check: { kind: "same", value: 30 },
            },
          ],
        },
      ]);
      recordCheckRead(client.doc, "req-cold-1", [salesDoc.id], new Set(["req-cold-1"]));
      writeMind(client, [
        paragraph(randomUUID(), text("Total sales are "), {
          type: CALCULATED_FIGURE_NODE,
          attrs: {
            id: "fig-analysis-cold",
            analysisId: runId,
            figure: {
              label: "Total",
              formula: "",
              inputs: [],
              value: 30,
              unit: { kind: "plain" },
              approximate: false,
              shown: "30",
              show: { language: "en", as: "number", decimals: 0, scale: null },
              literals: [],
              engine: FORMULA_VERSION,
              written: null,
              analysis: { analysis: 1, result: "total" },
            },
          },
        }),
      ]);
      await client.settled();

      await core1.setOutputLocation(outWarm);
      const warmSaved = await core1.saveCheckRecord(mind.id);
      expect(warmSaved.status).toBe("saved");
      if (warmSaved.status !== "saved") throw new Error("Expected warm save");
      const warmCsv = await readFile(warmSaved.file.path.replace(/\.pdf$/, ".csv"), "utf8");
      expect(warmCsv).not.toContain("removed");
      expect(warmCsv).not.toContain("Needs recheck");

      // Reopen a fresh core so the Note is loaded cold from SQLite (Yjs shared roots start as AbstractType).
      core1.close();
      const core2 = startCore(dataDir, { printer: printerCold.printer, now: () => new Date(NOW) });
      try {
        await core2.setOutputLocation(outCold);
        const coldSaved = await core2.saveCheckRecord(mindId);
        expect(coldSaved.status).toBe("saved");
        if (coldSaved.status !== "saved") throw new Error("Expected cold save");
        const coldCsv = await readFile(coldSaved.file.path.replace(/\.pdf$/, ".csv"), "utf8");
        expect(coldCsv).toBe(warmCsv);
        expect(printerCold.printed.at(-1)?.body).toBe(printerWarm.printed.at(-1)?.body);
      } finally {
        core2.close();
      }
    } catch (error) {
      core1.close();
      throw error;
    }
  });

  test("Item 3b: outside-scope claim check referencing a permitted Document only via detailDocumentId keeps its name under a wall", async () => {
    const dataDir = await createTempDataFolder();
    const src = await createSourceFolder();
    const out = await createSourceFolder();
    const printer = fakePrinter();
    const core = startCore(dataDir, { printer: printer.printer, now: () => new Date(NOW) });
    try {
      const openPath = await writeSourceFile(src, "OpenMemo.md", "# Open Memo\n\nHeight is 17 m.");
      const secretPath = await writeSourceFile(src, "SecretVault.md", "# Secret\n\nClassified.");
      const [openDoc, secretDoc] = await addAndProcess(core, [openPath, secretPath]);
      if (!openDoc || !secretDoc) throw new Error("Expected docs");
      const openFolder = await core.createLibraryGroup({ name: "Open", description: "" });
      const vaultFolder = await core.createLibraryGroup({
        name: "Vault",
        description: "",
      });
      await core.updateLibraryGroup(vaultFolder.id, {
        name: "Vault",
        description: "",
        keepInside: true,
      });
      await core.assignDocumentGroup(openDoc.id, openFolder.id);
      await core.assignDocumentGroup(secretDoc.id, vaultFolder.id);
      const local = await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });

      const mind = await core.createMind({
        title: "Outside Scope Detail",
        folderId: openFolder.id,
      });
      const client = await connectToMind(core, mind.id);
      const sentence = "Height is 17 meters.";
      const attrs: ClaimCheckAttributes = {
        id: randomUUID(),
        request: randomUUID(),
        action: "find-support",
        state: "not-checked",
        reason: "outside-scope",
        detail: "OpenMemo",
        detailDocumentId: openDoc.id,
        providerId: local.id,
        modelId: "local-model",
        text: sentence,
        evidence: null,
        says: null,
        unsupported: null,
        calculation: null,
        citedCaseUnchecked: false,
        citedCaseFound: false,
        scope: { folderId: openFolder.id, widened: false },
        versions: [],
        excluded: [],
        checkedAt: NOW,
      };
      client.doc.transact(() => {
        const p = new Y.XmlElement("paragraph");
        p.setAttribute("id", randomUUID());
        const t = new Y.XmlText();
        t.insert(0, sentence, { claimCheck: attrs });
        p.insert(0, [t]);
        client.blocks.push([p]);
      });
      await client.settled();

      await core.setOutputLocation(out);
      const saved = await core.saveCheckRecord(mind.id);
      expect(saved.status).toBe("saved");
      if (saved.status !== "saved") throw new Error("Expected saved");
      const csv = await readFile(saved.file.path.replace(/\.pdf$/, ".csv"), "utf8");
      expect(csv).toContain("OpenMemo");
    } finally {
      core.close();
    }
  });

  test("Item 3c: collectDocumentRefs reads JSON string attributes, nested Y types, XmlText embeds, and falls back to null on uncertain structures", () => {
    // 1. JSON string attribute
    {
      const doc = new Y.Doc();
      const frag = doc.getXmlFragment(MIND_CONTENT_FIELD);
      const p = new Y.XmlElement("paragraph");
      p.setAttribute("payload", JSON.stringify({ documentId: "doc-json", contentHash: "h-json" }));
      frag.insert(0, [p]);
      const refs = collectDocumentRefs(frag);
      expect(refs?.ids).toContain("doc-json");
      expect(refs?.hashes).toContain("h-json");
      doc.destroy();
    }

    // 2. Nested Y.Map and Y.Array inside a persisted shared map
    {
      const doc = new Y.Doc();
      const frag = doc.getXmlFragment(MIND_CONTENT_FIELD);
      const nestedMap = new Y.Map<unknown>();
      nestedMap.set("ref", { documentId: "doc-nested-map" });
      const nestedArray = new Y.Array<unknown>();
      nestedArray.push([{ documentId: "doc-nested-array" }]);
      const root = doc.getMap<unknown>(MIND_CHECK_READ_FIELD);
      root.set("m", nestedMap);
      root.set("a", nestedArray);
      const refs = collectDocumentRefs(frag);
      expect(refs?.ids).toContain("doc-nested-map");
      expect(refs?.ids).toContain("doc-nested-array");
      doc.destroy();
    }

    // 3. Embedded object inserted in Y.XmlText
    {
      const doc = new Y.Doc();
      const frag = doc.getXmlFragment(MIND_CONTENT_FIELD);
      const p = new Y.XmlElement("paragraph");
      const t = new Y.XmlText();
      t.insertEmbed(0, { documentId: "doc-embed", contentHash: "h-embed" });
      p.insert(0, [t]);
      frag.insert(0, [p]);
      const refs = collectDocumentRefs(frag);
      expect(refs?.ids).toContain("doc-embed");
      expect(refs?.hashes).toContain("h-embed");
      doc.destroy();
    }

    // 4. Unrecognized cold AbstractType root -> returns null (signals full-list fallback)
    {
      const writer = new Y.Doc();
      writer.getArray("unknownFutureRoot").push([{ documentId: "doc-future" }]);
      const update = Y.encodeStateAsUpdate(writer);
      writer.destroy();

      const reader = new Y.Doc();
      Y.applyUpdate(reader, update);
      const frag = reader.getXmlFragment(MIND_CONTENT_FIELD);
      expect(collectDocumentRefs(frag)).toBeNull();
      reader.destroy();
    }
  });

  test("Item 4: outside-agent checkRecord.build reads figure rows against User's Library version and all Documents (matching main)", async () => {
    const doc = new Y.Doc();
    const frag = doc.getXmlFragment(MIND_CONTENT_FIELD);
    const seenKnown: unknown[] = [];
    const checkRecord = createCheckRecord({
      mind: () => ({
        id: "m1",
        title: "Agent Note",
        autoTitle: "",
        kind: "note",
        createdAt: NOW,
        updatedAt: NOW,
        folderId: null,
      }),
      read: (_mindId, look) => look(frag),
      providers: async () => [],
      documents: () => [],
      documentsFor: () => [],
      keptCitationTexts: () => [],
      readableQuote: () => null,
      scopeItemName: () => null,
      localMode: () => false,
      language: () => "en",
      printer: null,
      paper: () => "a4",
      now: () => NOW,
      figures: (_mindId, known) => {
        seenKnown.push(known);
        return [];
      },
      personId: () => null,
      libraryVersion: () => "user-lib-v1",
      hasWall: () => false,
    });
    try {
      await checkRecord.build("m1", new Set(["doc-in-reach"]), "agent-lib-v2");
      expect(seenKnown).toEqual([undefined]);
    } finally {
      doc.destroy();
    }
  });

  test("Item 5: LazyLibraryVersions exposes LIBRARY_FACTS in size and iteration, and Home readMindContents reuses cached table figures reading Library facts", async () => {
    let calls = 0;
    const lazy = versionsWithLibrary([{ id: "d1", contentHash: "h1" }], () => {
      calls += 1;
      return "lib-v1";
    });
    // Document lookups must remain lazy.
    expect(lazy.get("d1")).toBe("h1");
    expect(lazy.has("d1")).toBe(true);
    expect(calls).toBe(0);

    // Size and iteration must include LIBRARY_FACTS.
    expect(lazy.size).toBe(2);
    expect(calls).toBe(1);
    expect([...lazy.entries()]).toEqual([
      ["d1", "h1"],
      [LIBRARY_FACTS, "lib-v1"],
    ]);
    expect([...lazy.keys()]).toEqual(["d1", LIBRARY_FACTS]);
    expect([...lazy.values()]).toEqual(["h1", "lib-v1"]);

    // End-to-end Home snapshot cache: unchanged Note with a table figure reading Library facts does not recompute on second read.
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir, { now: () => new Date(NOW) });
    try {
      const local = await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
      const mind = await core.createMind({ title: "Library Table Cache" });
      const client = await connectToMind(core, mind.id);
      const cellAttrs: ClaimCheckAttributes = {
        id: randomUUID(),
        request: randomUUID(),
        action: "find-support",
        state: "supported",
        reason: null,
        detail: null,
        providerId: local.id,
        modelId: "local-model",
        text: "1",
        evidence: null,
        says: null,
        unsupported: null,
        calculation: null,
        citedCaseUnchecked: false,
        citedCaseFound: false,
        scope: { folderId: null, widened: false },
        versions: [{ documentId: LIBRARY_FACTS, contentHash: "lib-old" }],
        excluded: [],
        checkedAt: NOW,
      };
      writeMind(client, [
        {
          type: "table",
          attrs: { id: randomUUID() },
          content: [
            {
              type: "tableRow",
              content: [
                {
                  type: "tableHeader",
                  attrs: { colspan: 1, rowspan: 1 },
                  content: [paragraph(randomUUID(), text("Metric"))],
                },
                {
                  type: "tableHeader",
                  attrs: { colspan: 1, rowspan: 1 },
                  content: [paragraph(randomUUID(), text("Count"))],
                },
              ],
            },
            {
              type: "tableRow",
              content: [
                {
                  type: "tableCell",
                  attrs: { colspan: 1, rowspan: 1 },
                  content: [paragraph(randomUUID(), text("Documents"))],
                },
                {
                  type: "tableCell",
                  attrs: { colspan: 1, rowspan: 1 },
                  content: [
                    paragraph(randomUUID(), text("1", { type: "claimCheck", attrs: cellAttrs })),
                  ],
                },
              ],
            },
          ],
        },
      ]);
      await client.settled();

      const spy = vi.spyOn(figureScheduleModule, "readTableSnapshot");
      try {
        const first = await core.readMindContents([mind.id]);
        expect(first).toHaveLength(1);
        expect(
          (first[0]?.cellFigures.length ?? 0) + (first[0]?.footing.length ?? 0),
        ).toBeGreaterThan(0);
        const afterFirst = spy.mock.calls.length;
        expect(afterFirst).toBe(1);

        const second = await core.readMindContents([mind.id]);
        expect(second).toEqual(first);
        expect(spy.mock.calls.length).toBe(afterFirst);
      } finally {
        spy.mockRestore();
      }
    } finally {
      core.close();
    }
  });
});
