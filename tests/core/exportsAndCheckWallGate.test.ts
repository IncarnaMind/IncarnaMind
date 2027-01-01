/**
 * Wall gating for exported files (Word, patched Word, PDF, HTML, Markdown, share page, source
 * pack), check records (CSV and PDF), check_mind_yourself, and list_minds / read_mind titles.
 */
import { randomUUID } from "node:crypto";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { JSONContent } from "@tiptap/core";
import { getSchema } from "@tiptap/core";
import { Slice } from "@tiptap/pm/model";
import { describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { DATABASE_FILE } from "../../src/core";
import type { Pictures } from "../../src/core/adapters";
import { wallCheckText } from "../../src/core/answers/checks/builtInWallText";
import { outsideWallOmit } from "../../src/core/answers/checks/outsideWall";
import {
  checkedSentences,
  checkText,
  everySentence,
} from "../../src/core/answers/checks/sentences";
import {
  ALL_SHARED_ID,
  ANALYSIS_TABLE_ATTRIBUTE,
  ANALYSIS_TABLE_NODE,
  CALCULATED_FIGURE_NODE,
  CHART_NODE,
  CITATION_NODE,
  CLAIM_CHECK_MARK,
  type ClaimCheckAttributes,
  DOCUMENT_CHIP_NODE,
  type Document,
  FOOTNOTE_NODE,
  INCLUDE_IN_CONTEXT_ATTRIBUTE,
  MIND_CONTENT_FIELD,
  type RetainedFigureAnalysis,
} from "../../src/core/api";
import { readRecord } from "../../src/core/checkRecord/read";
import { createWallGate } from "../../src/core/checkRecord/wallGate";
import { replaceWalledCharts, withholdWalledTextFigures } from "../../src/core/exports/chartWall";
import { readBlocks } from "../../src/core/mindText";
import { openDatabase } from "../../src/core/storage";
import { sanitizeCopiedSlice } from "../../src/renderer/src/editor/copySanitizer";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { calculatedFigureNode } from "../../src/shared/calculatedFigures";
import { installFigureRuns } from "../../src/shared/figureRuns";
import { FORMULA_VERSION } from "../../src/shared/formula";
import { translate } from "../../src/shared/i18n";
import { CHECK_READS, mindCheckOf } from "../../src/shared/mindCheck";
import { writeOpinionSentences } from "../../src/shared/opinions";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkGenerate, checkingModel, checkReply, isCheckRun } from "../helpers/checks";
import { type Agent, setupCoreWithFiles, waitTurnEnded } from "../helpers/conversationFiles";
import { createTempDataFolder, nextEvent, saveProviderUnasked, startCore } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";
import { checkWellFormed, unzip } from "../helpers/docx";
import { editingModel, plainOf, wholeMind, wholeParagraph } from "../helpers/editing";
import { connectToMind } from "../helpers/mindClient";
import { readMind, resolveChanges, writeMind } from "../helpers/minds";
import { type ModelCall, scriptedModel, scriptedModels } from "../helpers/models";
import { fakePrinter } from "../helpers/printer";
import { paragraph as docxParagraph, wordFile } from "../helpers/word";
import { importWordBytes } from "../helpers/wordMinds";

const decode = (data: Uint8Array) => new TextDecoder().decode(data);
const givenSentences = (result: unknown) =>
  JSON.stringify(
    (result as { structuredContent?: { sentences?: unknown } }).structuredContent?.sentences ?? [],
  );
const text = (words: string, marks?: JSONContent["marks"]): JSONContent => ({
  type: "text",
  text: words,
  ...(marks && marks.length > 0 && { marks }),
});
const paragraph = (...content: JSONContent[]): JSONContent => ({
  type: "paragraph",
  attrs: { id: randomUUID() },
  content,
});
const heading = (level: number, ...content: JSONContent[]): JSONContent => ({
  type: "heading",
  attrs: { id: randomUUID(), level },
  content,
});
const chip = (documentId: string, name: string): JSONContent => ({
  type: DOCUMENT_CHIP_NODE,
  attrs: { documentId, name },
});

const PNG = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    "base64",
  ),
);

function citationFor(doc: Document, quote: string) {
  return {
    passageId: `p-${doc.id}`,
    documentId: doc.id,
    documentName: doc.name,
    contentHash: doc.contentHash ?? "h",
    pageFrom: 1,
    pageTo: 1,
    location: { kind: "page" as const, from: 1, to: 1 },
    quote,
    check: "found" as const,
    checkReason: null,
  };
}

function figureFrom(doc: Document, shown: string, value: number, id: string = randomUUID()) {
  const digits = String(value);
  return calculatedFigureNode(
    {
      label: "Agreed price",
      formula: "b",
      inputs: [
        {
          name: "b",
          label: "Agreed price",
          citation: citationFor(doc, `Figure ${digits}.`),
          number: {
            chars: digits,
            at: 7,
            value,
            scale: 1,
            scaleWord: null,
            unit: { kind: "plain" },
            decimals: 0,
            approximate: false,
            reading: null,
          },
          cell: null,
          unitStatement: null,
        },
      ],
      value,
      unit: { kind: "plain" },
      approximate: false,
      shown,
      show: { language: "en", as: "number", decimals: 0, scale: null },
      literals: [],
      engine: FORMULA_VERSION,
      written: null,
    },
    id,
  );
}

function walledChartNode(
  secret: Document,
  open: Document,
  claimCheck?: Record<string, unknown>,
): JSONContent {
  const secretCite = citationFor(secret, "Figure 987654.");
  const openCite = citationFor(open, "Figure 12345.");
  return {
    type: CHART_NODE,
    attrs: {
      id: randomUUID(),
      kind: "bar",
      title: "Vault Exposure Chart",
      drawn: null,
      source: { kind: "figures" },
      ...(claimCheck && { claimCheck }),
      data: {
        labelHeading: "Item",
        series: ["Amount"],
        cutFrom: null,
        cutRows: [],
        rows: [
          {
            label: "Vault Exposure",
            values: [
              {
                shown: "$987,654",
                value: 987654,
                unit: { kind: "currency", code: "USD" },
                scale: 1,
                citation: secretCite,
                from: { kind: "text", line: 0 },
              },
            ],
          },
          {
            label: "Open Budget",
            values: [
              {
                shown: "$12,345",
                value: 12345,
                unit: { kind: "currency", code: "USD" },
                scale: 1,
                citation: openCite,
                from: { kind: "text", line: 1 },
              },
            ],
          },
        ],
      },
    },
  };
}

function allDocxText(bytes: Uint8Array): string {
  const entries = unzip(bytes);
  const parts: string[] = [];
  for (const [name, data] of entries) {
    if (name.endsWith(".xml") || name.endsWith(".rels")) {
      const xml = data.toString("utf8");
      checkWellFormed(xml);
      parts.push(xml);
    }
  }
  return parts.join("\n");
}

async function createAgentWorld(
  language: "en" | "zh-CN",
  withCheckModel = false,
  calls?: ModelCall[],
  plans: Parameters<typeof checkingModel>[0] = {},
  model?: ReturnType<typeof checkingModel>,
) {
  let nextAction: ((agent: Agent) => Promise<void>) | null = null;
  let actionError: unknown = null;
  let actionRan = false;
  const started = await setupCoreWithFiles(
    async (agent) => {
      const run = nextAction;
      nextAction = null;
      if (run) {
        actionRan = true;
        try {
          await run(agent);
        } catch (error) {
          actionError = error;
        }
      }
      return { kind: "finished", reply: "Done." };
    },
    withCheckModel ? { checkModel: model ?? checkingModel(plans, calls) } : {},
  );
  const { core, pairing, events } = started;
  await core.updateSettings({ user: { language } });
  const sources = await createSourceFolder();
  const [secret, open] = await addAndProcess(core, [
    await writeSourceFile(sources, "Secret Merger Ledger.md", "Figure 987654."),
    await writeSourceFile(sources, "Berth Plan.md", "Figure 12345. Public berth holds 12 ships."),
  ]);
  if (!secret || !open) throw new Error("missing Documents");

  const writeNote = async (title: string, content: JSONContent[], folderId?: string) => {
    const mind = await core.createMind({ title, ...(folderId ? { folderId } : {}) });
    const client = await connectToMind(core, mind.id);
    writeMind(client, content);
    await client.settled();
    return { mind, client };
  };

  const runAs = async (
    pairingId: string,
    mindId: string,
    action: (agent: Agent) => Promise<void>,
  ) => {
    actionError = null;
    actionRan = false;
    nextAction = action;
    const ended = await waitTurnEnded(
      core,
      await core.askInNote({ mindId, words: "Inspect", pairingId }),
      events,
    );
    if (actionError !== null) {
      const error = actionError;
      actionError = null;
      throw error;
    }
    expect(actionRan).toBe(true);
    expect(ended.state).toBe("landed");
  };

  const wallSecret = async () => {
    const vault = await core.createLibraryGroup({ name: "Vault", description: "" });
    await core.updateLibraryGroup(vault.id, {
      name: "Vault",
      description: "",
      keepInside: true,
    });
    await core.assignDocumentGroup(secret.id, vault.id);
    return vault;
  };

  return { core, pairing, secret, open, writeNote, runAs, wallSecret };
}

describe("list_minds and read_mind titles under a wall", { timeout: 60_000 }, () => {
  it.each([
    { language: "en" as const, kept: "Kept inside Vault" },
    { language: "zh-CN" as const, kept: "仅在“Vault”内使用" },
  ])(
    "withholds untitled Note first-line chip and figure in list_minds and read_mind titles ($language)",
    async ({ language, kept }) => {
      await buildAgentShim();
      const { core } = await startAgentsCore(checkingModel({}));
      try {
        await core.updateSettings({ user: { language } });
        await core.setAgentsEnabled(true);
        const sources = await createSourceFolder();
        const [secret] = await addAndProcess(core, [
          await writeSourceFile(sources, "Secret Merger Ledger.md", "Figure 987654."),
        ]);
        if (!secret) throw new Error("missing Document");
        const line = paragraph(
          chip(secret.id, secret.name),
          text(" agreed at "),
          figureFrom(secret, "$987,654", 987654),
        );
        const untitled = await core.createMind({ title: "" });
        const client = await connectToMind(core, untitled.id);
        writeMind(client, [line]);
        await client.settled();

        const openConnected = await core.connectAgent({
          name: "OpenReader",
          folderIds: [ALL_SHARED_ID],
          propose: false,
        });
        const openAgent = await connectLegacyAgent(openConnected.launch);
        try {
          // Wall off: real name and figure show in list_minds and read_mind titles.
          const listed = JSON.stringify(
            await openAgent.callTool({ name: "list_minds", arguments: {} }),
          );
          expect(listed).toContain("Secret Merger Ledger");
          expect(listed).toContain("987,654");
          const plain = (await openAgent.callTool({
            name: "read_mind",
            arguments: { mindId: untitled.id },
          })) as unknown as { structuredContent: { title: string } };
          expect(plain.structuredContent.title).toContain("Secret Merger Ledger");
          expect(plain.structuredContent.title).toContain("987,654");
          const named = (await openAgent.callTool({
            name: "read_mind",
            arguments: { mindId: untitled.id, named: true },
          })) as unknown as { structuredContent: { title: string } };
          expect(named.structuredContent.title).toContain("Secret Merger Ledger");
          expect(named.structuredContent.title).toContain("987,654");

          // Wall on, Note outside Vault: withheld in list_minds and both read_mind titles.
          const vault = await core.createLibraryGroup({ name: "Vault", description: "" });
          await core.updateLibraryGroup(vault.id, {
            name: "Vault",
            description: "",
            keepInside: true,
          });
          await core.assignDocumentGroup(secret.id, vault.id);

          const walledListed = JSON.stringify(
            await openAgent.callTool({ name: "list_minds", arguments: {} }),
          );
          expect(walledListed).not.toContain("Secret Merger Ledger");
          expect(walledListed).not.toContain("987,654");
          expect(walledListed).toContain(kept);
          const walledPlain = (await openAgent.callTool({
            name: "read_mind",
            arguments: { mindId: untitled.id },
          })) as unknown as { structuredContent: { title: string } };
          expect(walledPlain.structuredContent.title).not.toContain("Secret Merger Ledger");
          expect(walledPlain.structuredContent.title).not.toContain("987,654");
          expect(walledPlain.structuredContent.title).toContain(kept);
          const walledNamed = (await openAgent.callTool({
            name: "read_mind",
            arguments: { mindId: untitled.id, named: true },
          })) as unknown as { structuredContent: { title: string } };
          expect(walledNamed.structuredContent.title).not.toContain("Secret Merger Ledger");
          expect(walledNamed.structuredContent.title).not.toContain("987,654");
          expect(walledNamed.structuredContent.title).toContain(kept);

          // Wall on, Note inside Vault: nothing withheld.
          const inside = await core.createMind({ title: "", folderId: vault.id });
          const insideClient = await connectToMind(core, inside.id);
          writeMind(insideClient, [line]);
          await insideClient.settled();
          const insideConnected = await core.connectAgent({
            name: "VaultReader",
            folderIds: [vault.id],
            propose: false,
          });
          const insideAgent = await connectLegacyAgent(insideConnected.launch);
          try {
            const insideListed = JSON.stringify(
              await insideAgent.callTool({ name: "list_minds", arguments: {} }),
            );
            expect(insideListed).toContain("Secret Merger Ledger");
            expect(insideListed).toContain("987,654");
            const insideNamed = (await insideAgent.callTool({
              name: "read_mind",
              arguments: { mindId: inside.id, named: true },
            })) as unknown as { structuredContent: { title: string } };
            expect(insideNamed.structuredContent.title).toContain("Secret Merger Ledger");
            expect(insideNamed.structuredContent.title).toContain("987,654");
          } finally {
            await insideAgent.close();
          }
        } finally {
          await openAgent.close();
        }
      } finally {
        core.close();
      }
    },
  );
});

describe("walled charts in exported files", { timeout: 60_000 }, () => {
  it.each([
    { language: "en" as const, label: "Kept inside its Folder" },
    { language: "zh-CN" as const, label: "仅在所在文件夹内使用" },
  ])(
    "replaces a chart holding a kept-inside value whole across all export formats ($language)",
    async ({ language, label }) => {
      const dataDir = await createTempDataFolder();
      const { printed, printer } = fakePrinter();
      let drawnCharts = 0;
      const pictures: Pictures = {
        png: async () => {
          drawnCharts += 1;
          return PNG;
        },
      };
      const core = startCore(dataDir, { printer, pictures });
      try {
        await core.updateSettings({ user: { language } });
        const sources = await createSourceFolder();
        const [secret, open] = await addAndProcess(core, [
          await writeSourceFile(sources, "Secret Merger Ledger.md", "Figure 987654."),
          await writeSourceFile(sources, "Berth Plan.md", "Figure 12345."),
        ]);
        if (!secret || !open) throw new Error("missing Documents");

        const openCite = citationFor(open, "Figure 12345.");
        const noteBlocks = [
          paragraph(text("Public berth figure holds. "), { type: CITATION_NODE, attrs: openCite }),
          walledChartNode(secret, open),
        ];

        const mind = await core.createMind({ title: "Exposure Report" });
        const client = await connectToMind(core, mind.id);
        writeMind(client, noteBlocks);
        await client.settled();

        // Also an imported Word Note for patched .docx export.
        const docx = wordFile({ body: docxParagraph("Original Word paragraph.") });
        const imported = await importWordBytes(core, sources, docx, {
          origin: "own",
          name: "Exposure Draft.docx",
        });
        const existing = (readMind(imported.client).toJSON().content ?? []) as JSONContent[];
        writeMind(imported.client, [...existing, ...noteBlocks]);
        await imported.client.settled();

        // Wall off: chart title, values, and picture all export.
        const mdOpen = decode((await core.exportMind(mind.id, { format: "markdown" })).data);
        expect(mdOpen).toContain("Vault Exposure Chart");
        expect(mdOpen).toContain("987,654");
        expect(mdOpen).not.toContain(label);

        const docxOpen = allDocxText((await core.exportMind(mind.id, { format: "docx" })).data);
        expect(docxOpen).toContain("Vault Exposure Chart");

        // Wall on: Secret Merger Ledger kept inside Vault.
        const vault = await core.createLibraryGroup({ name: "Vault", description: "" });
        await core.updateLibraryGroup(vault.id, {
          name: "Vault",
          description: "",
          keepInside: true,
        });
        await core.assignDocumentGroup(secret.id, vault.id);

        drawnCharts = 0;

        // 1. Word (native .docx)
        const docxExp = await core.exportMind(mind.id, { format: "docx" });
        const docxXml = allDocxText(docxExp.data);
        expect(docxXml).toContain(label);
        expect(docxXml).not.toContain("987,654");
        expect(docxXml).not.toContain("Secret Merger Ledger");
        expect(docxXml).not.toContain("Vault");
        expect(docxExp.unnamedSources?.count).toBeGreaterThan(0);

        // 2. Patched Word (.docx)
        const patchedExp = await core.exportMind(imported.mindId, { format: "docx" });
        const patchedXml = allDocxText(patchedExp.data);
        expect(patchedXml).toContain(label);
        expect(patchedXml).not.toContain("987,654");
        expect(patchedXml).not.toContain("Secret Merger Ledger");
        expect(patchedXml).not.toContain("Vault");
        expect(patchedExp.unnamedSources?.count).toBeGreaterThan(0);

        // 3. Markdown
        const mdExp = await core.exportMind(mind.id, { format: "markdown" });
        const mdText = decode(mdExp.data);
        expect(mdText).toContain(label);
        expect(mdText).not.toContain("987,654");
        expect(mdText).not.toContain("Secret Merger Ledger");
        expect(mdText).not.toContain("Vault");
        expect(mdText).not.toContain("```chart");
        expect(mdExp.unnamedSources?.count).toBeGreaterThan(0);

        // 4. HTML
        const htmlExp = await core.exportMind(mind.id, { format: "html" });
        const htmlText = decode(htmlExp.data);
        expect(htmlText).toContain(label);
        expect(htmlText).not.toContain("987,654");
        expect(htmlText).not.toContain("Secret Merger Ledger");
        expect(htmlText).not.toContain("Vault");
        expect(htmlExp.unnamedSources?.count).toBeGreaterThan(0);

        // 5. PDF (inspect source HTML sent to printer)
        const pdfExp = await core.exportMind(mind.id, { format: "pdf" });
        const pdfHtml = `${printed.at(-1)?.body ?? ""}\n${printed.at(-1)?.notes ?? ""}`;
        expect(pdfHtml).toContain(label);
        expect(pdfHtml).not.toContain("987,654");
        expect(pdfHtml).not.toContain("Secret Merger Ledger");
        expect(pdfHtml).not.toContain("Vault");
        expect(pdfExp.unnamedSources?.count).toBeGreaterThan(0);

        // 6. Share page (with and without citation cards)
        for (const citationCards of [true, false]) {
          const shareExp = await core.exportMind(mind.id, { format: "share-page", citationCards });
          const shareHtml = decode(shareExp.data);
          expect(shareHtml).toContain(label);
          expect(shareHtml).not.toContain("987,654");
          expect(shareHtml).not.toContain("Secret Merger Ledger");
          expect(shareHtml).not.toContain("Vault");
          expect(shareExp.unnamedSources?.count).toBeGreaterThan(0);
        }

        // 7. Source pack (no walled chart citation pulled in)
        const packExp = await core.exportMind(mind.id, { format: "source-pack" });
        const packHtml = `${printed.at(-1)?.body ?? ""}\n${printed.at(-1)?.notes ?? ""}`;
        expect(packHtml).not.toContain("987,654");
        expect(packHtml).not.toContain("Secret Merger Ledger");
        expect(packHtml).not.toContain("Vault");
        expect(packExp.data.byteLength).toBeGreaterThan(0);

        // Chart picture drawer was never called for the walled chart in any format!
        expect(drawnCharts).toBe(0);

        // Wall on, Note inside Vault: nothing withheld.
        const inside = await core.createMind({ title: "Inside Exposure", folderId: vault.id });
        const insideClient = await connectToMind(core, inside.id);
        writeMind(insideClient, noteBlocks);
        await insideClient.settled();
        const insideMd = decode((await core.exportMind(inside.id, { format: "markdown" })).data);
        expect(insideMd).toContain("Vault Exposure Chart");
        expect(insideMd).toContain("987,654");
        expect(insideMd).not.toContain(label);
      } finally {
        core.close();
      }
    },
  );
});

describe("walled charts in the check record (CSV and PDF)", { timeout: 60_000 }, () => {
  it.each([
    { language: "en" as const, label: "Kept inside its Folder" },
    { language: "zh-CN" as const, label: "仅在所在文件夹内使用" },
  ])(
    "replaces a walled chart sentence text with the withheld label while keeping verdict and counts ($language)",
    async ({ language, label }) => {
      const dataDir = await createTempDataFolder();
      const { printed, printer } = fakePrinter();
      const core = startCore(dataDir, { printer });
      try {
        await core.updateSettings({ user: { language } });
        const sources = await createSourceFolder();
        const [secret, open] = await addAndProcess(core, [
          await writeSourceFile(sources, "Secret Merger Ledger.md", "Figure 987654."),
          await writeSourceFile(sources, "Berth Plan.md", "Figure 12345."),
        ]);
        if (!secret || !open) throw new Error("missing Documents");

        const claimCheck = {
          id: "chk-chart",
          request: "req-chart",
          action: "check-against-documents",
          state: "supported",
          reason: null,
          detail: null,
          text: "Vault Exposure Chart: Vault Exposure: $987,654; Open Budget: $12,345",
          evidence: citationFor(open, "Figure 12345."),
          says: null,
          calculation: null,
          scope: { folderId: null, widened: false },
          versions: [
            { documentId: open.id, contentHash: open.contentHash },
            { documentId: secret.id, contentHash: secret.contentHash },
          ],
          excluded: [],
          checkedAt: "2026-10-12T14:30:00.000Z",
        };
        const chartBlock = walledChartNode(secret, open, claimCheck);

        const mind = await core.createMind({ title: "Checked Chart" });
        const client = await connectToMind(core, mind.id);
        writeMind(client, [chartBlock]);
        await client.settled();

        const readRecord = async (mindId: string) => {
          const saved = await core.saveCheckRecord(mindId);
          expect(saved.status).toBe("saved");
          if (saved.status !== "saved") throw new Error("record not saved");
          const csvPath = saved.file.path.replace(/\.pdf$/, ".csv");
          const csv = await readFile(csvPath, "utf8");
          const html = `${printed.at(-1)?.body ?? ""}\n${printed.at(-1)?.notes ?? ""}`;
          await rm(saved.file.path, { force: true });
          await rm(csvPath, { force: true });
          return { csv, html };
        };

        // Wall off: real chart text appears in CSV and PDF.
        const openRec = await readRecord(mind.id);
        expect(openRec.csv).toContain("987,654");
        expect(openRec.html).toContain("987,654");

        // Wall on, Note outside Vault: sentence text is withheld label, verdict & counts stay.
        const vault = await core.createLibraryGroup({ name: "Vault", description: "" });
        await core.updateLibraryGroup(vault.id, {
          name: "Vault",
          description: "",
          keepInside: true,
        });
        await core.assignDocumentGroup(secret.id, vault.id);

        const walledRec = await readRecord(mind.id);
        expect(walledRec.csv).toContain(label);
        expect(walledRec.csv).not.toContain("987,654");
        expect(walledRec.csv).not.toContain("Vault");
        expect(walledRec.csv).not.toContain("Secret Merger Ledger");
        expect(walledRec.html).toContain(label);
        expect(walledRec.html).not.toContain("987,654");
        expect(walledRec.html).not.toContain("Vault");
        expect(walledRec.html).not.toContain("Secret Merger Ledger");
        // Verdict row still present (1 checked sentence).
        expect(walledRec.csv.trim().split("\n").length).toBeGreaterThanOrEqual(2);

        // Wall on, Note inside Vault: nothing withheld.
        const inside = await core.createMind({ title: "Inside Checked Chart", folderId: vault.id });
        const insideClient = await connectToMind(core, inside.id);
        writeMind(insideClient, [chartBlock]);
        await insideClient.settled();
        const insideRec = await readRecord(inside.id);
        expect(insideRec.csv).toContain("987,654");
        expect(insideRec.html).toContain("987,654");
        expect(insideRec.csv).not.toContain(label);
      } finally {
        core.close();
      }
    },
  );
});

describe("check_mind_yourself omits walled chart, figure and chip sentences and settles them as kept-inside", {
  timeout: 60_000,
}, () => {
  it.each(["en", "zh-CN"] as const)(
    "excludes walled sentences and their framing context, settling them as kept-inside (%s)",
    async (language) => {
      const { core, pairing, secret, open, writeNote, runAs, wallSecret } =
        await createAgentWorld(language);
      try {
        const allCheckTasks = async (agent: Agent, mindId: string) => {
          const tasks: string[] = [];
          for (let batch = 0; batch < 3; batch++) {
            const response = await agent.callTool({
              name: "check_mind_yourself",
              arguments: { mindId },
            });
            const task = (
              response as { structuredContent?: { task?: string; sentences?: { n: number }[] } }
            ).structuredContent;
            tasks.push(JSON.stringify(response));
            if (tasks.join("\n").includes("Vault Exposure Chart")) return tasks.join("\n");
            if (!task?.task || !task.sentences?.length) return tasks.join("\n");
            await agent.callTool({
              name: "report_check",
              arguments: {
                mindId,
                task: task.task,
                results: task.sentences.map(({ n }) => ({ n, verdict: "nothing to check" })),
              },
            });
          }
          return tasks.join("\n");
        };
        const blocks: JSONContent[] = [
          paragraph(
            text("All amounts from "),
            figureFrom(secret, "$987,654", 987654, "fig-open-frame"),
            text(" are in USD thousands."),
          ),
          heading(2, chip(secret.id, secret.name), text(" overview")),
          paragraph(text("See "), chip(secret.id, secret.name), text(" for the merger total.")),
          walledChartNode(secret, open),
          paragraph(text("Public berth budget is 12345.")),
          {
            type: "table",
            attrs: { id: randomUUID() },
            content: [
              {
                type: "tableRow",
                content: [
                  { type: "tableHeader", content: [paragraph(text("Source"))] },
                  { type: "tableHeader", content: [paragraph(text("Fact"))] },
                ],
              },
              {
                type: "tableRow",
                content: [
                  { type: "tableCell", content: [paragraph(chip(secret.id, secret.name))] },
                  { type: "tableCell", content: [paragraph(text("Public berth holds 12 ships."))] },
                ],
              },
            ],
          },
        ];

        const openNote = await writeNote("Open Check", blocks);

        // Wall off: all sentences appear in check_mind_yourself.
        await runAs(pairing.id, openNote.mind.id, async (agent) => {
          const task = await allCheckTasks(agent, openNote.mind.id);
          expect(task).toContain("987,654");
          expect(task).toContain("Secret Merger Ledger");
          expect(task).toContain("Vault Exposure Chart");
          expect(task).toContain("Public berth budget is 12345.");
        });

        // Wall on, Note outside Vault: walled sentences omitted from task & context, settled kept-inside.
        const vault = await wallSecret();
        const walledNote = await writeNote("Walled Check", blocks);
        await runAs(pairing.id, walledNote.mind.id, async (agent) => {
          const result = await agent.callTool({
            name: "check_mind_yourself",
            arguments: { mindId: walledNote.mind.id },
          });
          const payload = JSON.stringify(result);
          expect(payload).not.toContain("987,654");
          expect(payload).not.toContain("Secret Merger Ledger");
          expect(payload).not.toContain("Vault Exposure Chart");
          expect(payload).toContain("Public berth budget is 12345.");
          expect(payload).toContain("Public berth holds 12 ships.");
        });

        // Check stored marks on the Note: walled sentences settled as not-checked / kept-inside / Vault.
        const marks = checkedSentences(walledNote.client.blocks);
        const keptMarks = marks.filter(
          ({ check }) => check.state === "not-checked" && check.reason === "kept-inside",
        );
        // Opening figure line + chip sentence + walled chart.
        expect(keptMarks.length).toBeGreaterThanOrEqual(3);
        for (const { check } of keptMarks) {
          expect(check.detail).toBe("Vault");
        }

        // Wall on, Note inside Vault: nothing withheld.
        const insideNote = await writeNote("Inside Check", blocks, vault.id);
        const insidePairing = await core.connectAgent({
          name: "Vault-check",
          client: "claude-code",
          folderIds: [vault.id],
          propose: true,
        });
        await runAs(insidePairing.pairing.id, insideNote.mind.id, async (agent) => {
          const task = await allCheckTasks(agent, insideNote.mind.id);
          expect(task).toContain("987,654");
          expect(task).toContain("Secret Merger Ledger");
          expect(task).toContain("Vault Exposure Chart");
        });

        // Wall turned off: normal check (again omitted) gives the previously kept-inside sentences again.
        await core.updateLibraryGroup(vault.id, {
          name: "Vault",
          description: "",
          keepInside: false,
        });
        await runAs(pairing.id, walledNote.mind.id, async (agent) => {
          const task = await allCheckTasks(agent, walledNote.mind.id);
          expect(task).toContain("987,654");
          expect(task).toContain("Secret Merger Ledger");
          expect(task).toContain("Vault Exposure Chart");
        });
      } finally {
        core.close();
      }
    },
  );

  it("preserves existing verdicts made before the wall across whole-Note, again, and multi-part checks", async () => {
    const { core, pairing, secret, open, writeNote, runAs, wallSecret } =
      await createAgentWorld("en");
    try {
      const baseCheck = (
        id: string,
        textValue: string,
        state: "supported" | "contradicted",
        extra: Partial<ClaimCheckAttributes> = {},
      ): ClaimCheckAttributes => ({
        id,
        request: "req-before-wall",
        action: "check-against-documents",
        providerId: "scripted",
        modelId: "scripted",
        agent: null,
        text: textValue,
        state,
        reason: null,
        detail: null,
        evidence: citationFor(secret, "Figure 987654."),
        says: state === "contradicted" ? "Source differs." : null,
        unsupported: null,
        calculation: null,
        excluded: [],
        citedCaseUnchecked: false,
        citedCaseFound: false,
        versions: [
          { documentId: secret.id, contentHash: secret.contentHash ?? "" },
          { documentId: open.id, contentHash: open.contentHash ?? "" },
        ],
        scope: { folderId: null, widened: true },
        checkedAt: "2026-10-12T14:30:00.000Z",
        ...extra,
      });

      const supportedMark = baseCheck("chk-sup", "Total reached $987,654 in Q1.", "supported");
      const contradictedMark = baseCheck(
        "chk-con",
        "See \uFFFC for merger exposure.",
        "contradicted",
      );
      const partText = "Merger reached $987,654 and berth held 12 ships.";
      const partsMark = baseCheck("chk-parts", partText, "contradicted", {
        parts: [
          {
            kind: "fact",
            span: { start: 0, end: 23 },
            verdict: "supported",
            reason: null,
            detail: null,
            evidence: [citationFor(secret, "Figure 987654.")],
            says: null,
            unsupported: null,
            calculation: null,
            versions: [{ documentId: secret.id, contentHash: secret.contentHash ?? "" }],
            excluded: [],
            citedCaseUnchecked: false,
            citedCaseFound: false,
          },
          {
            kind: "fact",
            span: { start: 28, end: partText.length },
            verdict: "contradicted",
            reason: null,
            detail: null,
            evidence: [citationFor(open, "Public berth holds 12 ships.")],
            says: "Count differs.",
            unsupported: null,
            calculation: null,
            versions: [{ documentId: open.id, contentHash: open.contentHash ?? "" }],
            excluded: [],
            citedCaseUnchecked: false,
            citedCaseFound: false,
          },
        ],
      });

      const note = await writeNote("Pre-wall Verdicts", [
        paragraph(
          text("Total reached ", [{ type: CLAIM_CHECK_MARK, attrs: supportedMark }]),
          figureFrom(secret, "$987,654", 987654, "fig-sup"),
          text(" in Q1.", [{ type: CLAIM_CHECK_MARK, attrs: supportedMark }]),
        ),
        paragraph(
          text("See ", [{ type: CLAIM_CHECK_MARK, attrs: contradictedMark }]),
          chip(secret.id, secret.name),
          text(" for merger exposure.", [{ type: CLAIM_CHECK_MARK, attrs: contradictedMark }]),
        ),
        paragraph(
          text("Merger reached ", [{ type: CLAIM_CHECK_MARK, attrs: partsMark }]),
          figureFrom(secret, "$987,654", 987654, "fig-parts"),
          text(" and berth held 12 ships.", [{ type: CLAIM_CHECK_MARK, attrs: partsMark }]),
        ),
        paragraph(
          text("Unchecked figure "),
          figureFrom(secret, "$987,654", 987654, "fig-unchecked"),
          text(" stays settled."),
        ),
        paragraph(text("Public berth holds 12 ships.")),
      ]);

      await wallSecret();

      // Whole-Note check and check everything again: existing verdicts stay, walled lines still omitted.
      for (const again of [false, true]) {
        await runAs(pairing.id, note.mind.id, async (agent) => {
          const payload = JSON.stringify(
            await agent.callTool({
              name: "check_mind_yourself",
              arguments: { mindId: note.mind.id, ...(again && { again: true }) },
            }),
          );
          expect(payload).not.toContain("987,654");
          expect(payload).not.toContain("Secret Merger Ledger");
          expect(payload).toContain("Public berth holds 12 ships.");
        });
        const byId = new Map(
          checkedSentences(note.client.blocks).map(({ check }) => [check.id, check]),
        );
        expect(byId.get("chk-sup")?.state).toBe("supported");
        expect(byId.get("chk-con")?.state).toBe("contradicted");
        expect(byId.get("chk-parts")?.state).toBe("contradicted");
        expect(byId.get("chk-parts")?.parts).toHaveLength(2);
        const settled = checkedSentences(note.client.blocks).filter(
          ({ check }) => check.state === "not-checked" && check.reason === "kept-inside",
        );
        expect(settled).toHaveLength(1);
      }
    } finally {
      core.close();
    }
  });

  it("narrow single-sentence check settles only the target and updates its own pending mark", async () => {
    let nextAction: ((agent: Agent) => Promise<void>) | null = null;
    let actionError: unknown = null;
    let actionRan = false;
    const { core } = await setupCoreWithFiles(async (agent) => {
      const run = nextAction;
      nextAction = null;
      if (run) {
        actionRan = true;
        try {
          await run(agent);
        } catch (error) {
          actionError = error;
        }
      }
      return { kind: "finished", reply: "Done." };
    });
    try {
      const sources = await createSourceFolder();
      const [secret, open] = await addAndProcess(core, [
        await writeSourceFile(sources, "Secret Merger Ledger.md", "Figure 987654."),
        await writeSourceFile(sources, "Berth Plan.md", "Public berth holds 12 ships."),
      ]);
      if (!secret || !open) throw new Error("missing Documents");
      const vault = await core.createLibraryGroup({ name: "Vault", description: "" });
      await core.updateLibraryGroup(vault.id, {
        name: "Vault",
        description: "",
        keepInside: true,
      });
      await core.assignDocumentGroup(secret.id, vault.id);

      const mind = await core.createMind({ title: "Narrow Check" });
      const client = await connectToMind(core, mind.id);
      const openText = "Public berth holds 12 ships.";
      const openBlockId = randomUUID();
      const walledBlockId = randomUUID();
      writeMind(client, [
        { type: "paragraph", attrs: { id: openBlockId }, content: [text(openText)] },
        {
          type: "paragraph",
          attrs: { id: walledBlockId },
          content: [
            text("Merger reached "),
            figureFrom(secret, "$987,654", 987654, "fig-narrow-1"),
            text(" in Q1."),
          ],
        },
        paragraph(text("See "), chip(secret.id, secret.name), text(" for details.")),
      ]);
      await client.settled();

      // 1. Narrow check on the open sentence: neither walled sentence is settled.
      actionRan = false;
      nextAction = async (agent) => {
        const res = JSON.stringify(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId: mind.id } }),
        );
        expect(res).toContain(openText);
        expect(res).not.toContain("987,654");
        expect(res).not.toContain("Secret Merger Ledger");
      };
      await core.checkSentences({
        requestId: "req-narrow-open",
        mindId: mind.id,
        action: "check-against-documents",
        from: { blockId: openBlockId, offset: 0 },
        to: { blockId: openBlockId, offset: openText.length },
      });
      if (actionError) throw actionError;
      expect(actionRan).toBe(true);
      expect(
        checkedSentences(client.blocks).filter(
          ({ check }) => check.state === "not-checked" && check.reason === "kept-inside",
        ),
      ).toHaveLength(0);

      // 2. Narrow check on the first walled sentence: updates its own pending mark (same id and request) and does not settle the second walled sentence.
      let pendingMarkId: string | undefined;
      actionRan = false;
      nextAction = async (agent) => {
        const pending = checkedSentences(client.blocks).find(
          ({ check }) => check.request === "req-narrow-walled" && check.state === "checking",
        );
        pendingMarkId = pending?.check.id;
        const res = JSON.stringify(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId: mind.id } }),
        );
        expect(res).not.toContain("987,654");
      };
      await core.checkSentences({
        requestId: "req-narrow-walled",
        mindId: mind.id,
        action: "check-against-documents",
        from: { blockId: walledBlockId, offset: 0 },
        to: { blockId: walledBlockId, offset: 10 },
      });
      if (actionError) throw actionError;
      expect(actionRan).toBe(true);
      expect(pendingMarkId).toBeDefined();
      const afterMarks = checkedSentences(client.blocks);
      expect(afterMarks.filter(({ check }) => check.state === "checking")).toHaveLength(0);
      const settledWalled = afterMarks.filter(
        ({ check }) => check.state === "not-checked" && check.reason === "kept-inside",
      );
      expect(settledWalled).toHaveLength(1);
      expect(settledWalled[0]?.check.id).toBe(pendingMarkId);
      expect(settledWalled[0]?.check.request).toBe("req-narrow-walled");
      expect(settledWalled[0]?.check.detail).toBe("Vault");
    } finally {
      core.close();
    }
  });
});

describe("walled charts inside table cells, quotes and lists, and walled Analysis tables", {
  timeout: 60_000,
}, () => {
  it.each([
    { language: "en" as const, label: "Kept inside its Folder", kept: "Kept inside Vault" },
    { language: "zh-CN" as const, label: "仅在所在文件夹内使用", kept: "仅在“Vault”内使用" },
  ])(
    "withholds nested charts and Analysis tables + source-table charts across files, AI copy and check records ($language)",
    async ({ language, label, kept }) => {
      await buildAgentShim();
      const { printed, printer } = fakePrinter();
      let drawnCharts = 0;
      const pictures: Pictures = {
        png: async () => {
          drawnCharts += 1;
          return PNG;
        },
      };
      const { core } = await startAgentsCore(checkingModel({}), { printer, pictures });
      try {
        await core.updateSettings({ user: { language } });
        await core.setAgentsEnabled(true);
        const sources = await createSourceFolder();
        const [secret, open] = await addAndProcess(core, [
          await writeSourceFile(sources, "Secret Merger Ledger.md", "Figure 987654."),
          await writeSourceFile(sources, "Berth Plan.md", "Figure 12345."),
        ]);
        if (!secret || !open) throw new Error("missing Documents");

        const binding = { id: "run-walled-1", table: { result: "exposure" } };
        const analysisTableId = "tbl-analysis-walled";
        const run: RetainedFigureAnalysis = {
          id: binding.id,
          language: "python",
          title: "Merger Exposure Analysis",
          code: "return 987654",
          codeSha256: "a".repeat(64),
          ranAt: "2026-10-12T14:30:00.000Z",
          inputs: [
            {
              kind: "range",
              name: "ledger",
              sha256: "b".repeat(64),
              range: "A1:B2",
              rows: 1,
              columns: 2,
              rowCount: 1,
              cut: false,
              citation: citationFor(secret, "Figure 987654."),
            },
          ],
          versions: null,
          values: [],
          tables: [
            {
              key: binding.table,
              label: "Exposure by deal",
              table: {
                columns: ["Deal", "Amount"],
                rows: [["Project Vault", 987654]],
                rowCount: 1,
                columnCount: 2,
              },
              columns: [],
            },
          ],
        };

        const chartFromAnalysisTable: JSONContent = {
          type: CHART_NODE,
          attrs: {
            id: randomUUID(),
            kind: "bar",
            title: "Chart From Analysis",
            source: { kind: "table", blockId: analysisTableId },
            data: {
              labelHeading: "Deal",
              series: ["Amount"],
              rows: [
                {
                  label: "Project Vault",
                  values: [
                    {
                      shown: "$987,654",
                      value: 987654,
                      unit: { kind: "currency", code: "USD" },
                      scale: 1,
                      fromAnalysis: true,
                    },
                  ],
                },
              ],
            },
          },
        };

        const nestedBlocks: JSONContent[] = [
          paragraph(text("Open cite."), {
            type: CITATION_NODE,
            attrs: citationFor(open, "Figure 12345."),
          }),
          // Chart in a table cell
          {
            type: "table",
            attrs: { id: randomUUID() },
            content: [
              {
                type: "tableRow",
                content: [{ type: "tableCell", content: [walledChartNode(secret, open)] }],
              },
            ],
          },
          // Chart in a quote
          { type: "blockquote", content: [walledChartNode(secret, open)] },
          // Chart in a list
          {
            type: "bulletList",
            content: [{ type: "listItem", content: [walledChartNode(secret, open)] }],
          },
          // Analysis table bound to walled run + chart drawn from that Analysis table
          paragraph(text("Exposure summary "), {
            type: ANALYSIS_TABLE_NODE,
            attrs: { [ANALYSIS_TABLE_ATTRIBUTE]: binding },
          }),
          {
            type: "table",
            attrs: { id: analysisTableId, [ANALYSIS_TABLE_ATTRIBUTE]: binding },
            content: [
              {
                type: "tableRow",
                content: [
                  { type: "tableHeader", content: [paragraph(text("Deal"))] },
                  { type: "tableHeader", content: [paragraph(text("Amount"))] },
                ],
              },
              {
                type: "tableRow",
                content: [
                  { type: "tableCell", content: [paragraph(text("Project Vault"))] },
                  {
                    type: "tableCell",
                    content: [
                      paragraph(
                        text("$987,654", [
                          {
                            type: CLAIM_CHECK_MARK,
                            attrs: {
                              id: "chk-analysis-cell",
                              request: "req-analysis-cell",
                              action: "check-against-documents",
                              providerId: "scripted",
                              modelId: "scripted",
                              agent: null,
                              state: "contradicted",
                              reason: null,
                              detail: null,
                              text: "$987,654",
                              evidence: citationFor(open, "Figure 12345."),
                              says: null,
                              unsupported: null,
                              calculation: null,
                              sums: [
                                {
                                  column: "ExposureColumn",
                                  says: "$987,654",
                                  adds: "$900,000",
                                  differs: true,
                                },
                                { column: "OtherColumn", says: "$100", adds: "$100" },
                              ],
                              scope: { folderId: null, widened: true },
                              versions: [
                                { documentId: open.id, contentHash: open.contentHash ?? "" },
                              ],
                              excluded: [],
                              checkedAt: "2026-10-12T14:30:00.000Z",
                            },
                          },
                        ]),
                      ),
                    ],
                  },
                ],
              },
            ],
          },
          chartFromAnalysisTable,
        ];

        const makeNote = async (title: string, folderId?: string) => {
          const mind = await core.createMind({ title, ...(folderId ? { folderId } : {}) });
          const client = await connectToMind(core, mind.id);
          client.doc.transact(() => {
            installFigureRuns(client.doc, [run]);
          });
          writeMind(client, nestedBlocks);
          await client.settled();
          return { mind, client };
        };

        const openNote = await makeNote("Open Nested");
        const connected = await core.connectAgent({
          name: "NestedReader",
          folderIds: [ALL_SHARED_ID],
          propose: false,
        });
        const agent = await connectLegacyAgent(connected.launch);
        try {
          // Wall off: everything appears in exports and AI copy.
          const openMd = decode(
            (await core.exportMind(openNote.mind.id, { format: "markdown" })).data,
          );
          expect(openMd).toContain("Project Vault");
          expect(openMd).toContain("987,654");
          expect(openMd).toContain("Chart From Analysis");
          const openCopy = JSON.stringify(
            await agent.callTool({ name: "read_mind", arguments: { mindId: openNote.mind.id } }),
          );
          expect(openCopy).toContain("Project Vault");
          expect(openCopy).toContain("987,654");

          // Wall on, Note outside Vault
          const vault = await core.createLibraryGroup({ name: "Vault", description: "" });
          await core.updateLibraryGroup(vault.id, {
            name: "Vault",
            description: "",
            keepInside: true,
          });
          await core.assignDocumentGroup(secret.id, vault.id);

          const table = nestedBlocks.find(
            (block) => block.type === "table" && block.attrs?.id === analysisTableId,
          );
          if (!table) throw new Error("Expected the Analysis table");
          const firstTable = structuredClone(table);
          const firstCell = firstTable.content?.[0]?.content?.[0];
          if (!firstCell) throw new Error("Expected its first cell");
          firstCell.content = [paragraph(text("Private first cell"))];
          const untitled = await core.createMind({ title: "" });
          const untitledClient = await connectToMind(core, untitled.id);
          untitledClient.doc.transact(() => installFigureRuns(untitledClient.doc, [run]));
          writeMind(untitledClient, [firstTable, paragraph(text("Public following line."))]);
          await untitledClient.settled();
          const titleResults = [
            (await core.exportMind(untitled.id, { format: "markdown" })).fileName,
            (await core.exportMind(untitled.id, { format: "html" })).fileName,
            JSON.stringify(await core.getFigureSchedule(untitled.id)),
            JSON.stringify(await core.getFigureScheduleChange(untitled.id, null)),
            JSON.stringify(await core.saveFigureScheduleExport(untitled.id)),
            JSON.stringify(await core.saveCheckRecord(untitled.id)),
            JSON.stringify(
              await agent.callTool({ name: "read_mind", arguments: { mindId: untitled.id } }),
            ),
          ];
          for (const result of titleResults) {
            expect(result).not.toContain("Private first cell");
            expect(result).toContain("Public following line");
          }
          await core.askAgent({
            pairingId: connected.pairing.id,
            mindId: openNote.mind.id,
            ask: {
              kind: "fix",
              sentences: [
                { sentence: "$987,654", checkId: "chk-analysis-cell", verdict: "contradicted" },
              ],
            },
          });
          const fixedCell = JSON.stringify(
            await agent.callTool({ name: "read_request", arguments: {} }),
          );
          expect(fixedCell).not.toContain("987,654");
          expect(fixedCell).toContain(label);

          drawnCharts = 0;

          // Exported files: Word (with failed-check comments), Markdown, HTML, PDF, share-page
          const docxExp = await core.exportMind(openNote.mind.id, {
            format: "docx",
            commentFailedChecks: true,
          });
          const docxXml = allDocxText(docxExp.data);
          expect(docxXml).toContain(label);
          expect(docxXml).not.toContain("987,654");
          expect(docxXml).not.toContain("900,000");
          expect(docxXml).not.toContain("ExposureColumn");
          expect(docxXml).not.toContain("Project Vault");
          expect(docxXml).not.toContain("Chart From Analysis");
          expect(docxXml).not.toContain("Secret Merger Ledger");
          expect(docxXml).not.toContain("Vault");

          const mdExp = await core.exportMind(openNote.mind.id, { format: "markdown" });
          const mdText = decode(mdExp.data);
          expect(mdText).toContain(label);
          expect(mdText).not.toContain("987,654");
          expect(mdText).not.toContain("900,000");
          expect(mdText).not.toContain("ExposureColumn");
          expect(mdText).not.toContain("Project Vault");
          expect(mdText).not.toContain("Chart From Analysis");
          expect(mdText).not.toContain("```chart");

          const htmlExp = await core.exportMind(openNote.mind.id, { format: "html" });
          const htmlText = decode(htmlExp.data);
          expect(htmlText).toContain(label);
          expect(htmlText).not.toContain("987,654");
          expect(htmlText).not.toContain("900,000");
          expect(htmlText).not.toContain("ExposureColumn");
          expect(htmlText).not.toContain("Project Vault");
          expect(htmlText).not.toContain("Chart From Analysis");

          await core.exportMind(openNote.mind.id, { format: "pdf" });
          const pdfHtml = `${printed.at(-1)?.body ?? ""}\n${(printed.at(-1)?.notes ?? []).join("\n")}`;
          expect(pdfHtml).toContain(label);
          expect(pdfHtml).not.toContain("987,654");
          expect(pdfHtml).not.toContain("900,000");
          expect(pdfHtml).not.toContain("ExposureColumn");
          expect(pdfHtml).not.toContain("Project Vault");
          expect(pdfHtml).not.toContain("Chart From Analysis");

          const shareExp = await core.exportMind(openNote.mind.id, {
            format: "share-page",
            citationCards: true,
          });
          const shareHtml = decode(shareExp.data);
          expect(shareHtml).toContain(label);
          expect(shareHtml).not.toContain("987,654");
          expect(shareHtml).not.toContain("900,000");
          expect(shareHtml).not.toContain("ExposureColumn");
          expect(shareHtml).not.toContain("Project Vault");
          expect(shareHtml).not.toContain("Chart From Analysis");

          expect(drawnCharts).toBe(0);

          // AI's copy: plain read_mind AND named read_mind
          const walledPlain = JSON.stringify(
            await agent.callTool({ name: "read_mind", arguments: { mindId: openNote.mind.id } }),
          );
          expect(walledPlain).toContain(kept);
          expect(walledPlain).not.toContain("987,654");
          expect(walledPlain).not.toContain("Project Vault");
          expect(walledPlain).not.toContain("Secret Merger Ledger");

          const walledNamed = JSON.stringify(
            await agent.callTool({
              name: "read_mind",
              arguments: { mindId: openNote.mind.id, named: true },
            }),
          );
          expect(walledNamed).toContain(kept);
          expect(walledNamed).not.toContain("987,654");
          expect(walledNamed).not.toContain("Project Vault");
          expect(walledNamed).not.toContain("Secret Merger Ledger");

          // Check record (CSV and PDF): walled Analysis table & source-table chart withheld
          const recSaved = await core.saveCheckRecord(openNote.mind.id);
          expect(recSaved.status).toBe("saved");
          const recHtml = `${printed.at(-1)?.body ?? ""}\n${(printed.at(-1)?.notes ?? []).join("\n")}`;
          let recCsv = "";
          if (recSaved.status === "saved") {
            const csvPath = recSaved.file.path.replace(/\.pdf$/i, ".csv");
            recCsv = await readFile(csvPath, "utf8");
            await rm(recSaved.file.path, { force: true });
            await rm(csvPath, { force: true });
          }
          expect(recHtml).toContain(label);
          expect(recHtml).not.toContain("987,654");
          expect(recHtml).not.toContain("900,000");
          expect(recHtml).not.toContain("ExposureColumn");
          expect(recHtml).not.toContain("Project Vault");
          expect(recHtml).not.toContain("Chart From Analysis");
          expect(recCsv).toContain(label);
          expect(recCsv).not.toContain("987,654");
          expect(recCsv).not.toContain("900,000");
          expect(recCsv).not.toContain("ExposureColumn");
          expect(recCsv).not.toContain("Project Vault");
          // Verdict and counts remain intact in the check record.
          expect(recCsv).toContain(language === "en" ? "Contradicted 1" : "与文档矛盾 1");

          // blockId stays on replacement paragraphs for both replaceWalledCharts and withholdWalledTextFigures.
          const chartId = chartFromAnalysisTable.attrs?.id as string;
          const gate = createWallGate({
            documents: [
              { id: secret.id, contentHash: secret.contentHash ?? "" },
              { id: open.id, contentHash: open.contentHash ?? "" },
            ],
            keptInside: (id) => (id === secret.id ? "Vault" : null),
            hasWall: true,
          });
          const rawBlocks = readBlocks(openNote.client.blocks, {
            includeQuestions: false,
            footnote: () => ({ source: "", unverified: false }),
            trimBeforeCitation: false,
            blockIds: true,
          }).filter((b) => b.blockId === chartId);
          expect(rawBlocks).toHaveLength(1);
          expect(rawBlocks[0]?.blockId).toBe(chartId);
          const replacedExport = replaceWalledCharts(
            rawBlocks,
            gate,
            label,
            openNote.client.doc,
            openNote.client.blocks,
          );
          expect(replacedExport[0]?.kind).toBe("paragraph");
          expect(replacedExport[0]?.blockId).toBe(chartId);
          const replacedAi = withholdWalledTextFigures(
            rawBlocks,
            { gate, withheldLabel: () => kept },
            true,
            openNote.client.doc,
            openNote.client.blocks,
          );
          expect(replacedAi[0]?.kind).toBe("paragraph");
          expect(replacedAi[0]?.blockId).toBe(chartId);

          // Wall on, Note inside Vault: nothing withheld.
          const insideNote = await makeNote("Inside Nested", vault.id);
          const insideMd = decode(
            (await core.exportMind(insideNote.mind.id, { format: "markdown" })).data,
          );
          expect(insideMd).toContain("Project Vault");
          expect(insideMd).toContain("987,654");
          expect(insideMd).toContain("Chart From Analysis");
          expect(insideMd).not.toContain(label);
        } finally {
          await agent.close();
        }
      } finally {
        core.close();
      }
    },
  );

  it("finishes a check when only a walled sentence remains, offers it once wall is lifted, and leaves another check's checking mark untouched", async () => {
    const { core, pairing, secret, open, writeNote, runAs, wallSecret } =
      await createAgentWorld("en");
    try {
      const note = await writeNote("Finish With Walled", [
        paragraph(text("Public berth holds 12 ships.")),
        paragraph(
          text("Merger reached "),
          figureFrom(secret, "$987,654", 987654, "fig-finish-1"),
          text(" in Q1."),
        ),
      ]);
      const vault = await wallSecret();

      // Direct outside agent (!share): hits left.pending() on report_check; with only the walled sentence left, it must finish instead of asking to call check_mind_yourself again.
      const connected = await core.connectAgent({
        name: "DirectChecker",
        folderIds: [ALL_SHARED_ID],
        propose: true,
      });
      const direct = await connectLegacyAgent(connected.launch);
      try {
        await core.askAgent({
          pairingId: connected.pairing.id,
          mindId: note.mind.id,
          ask: { kind: "check" },
        });
        const started = (await direct.callTool({
          name: "check_mind_yourself",
          arguments: { mindId: note.mind.id },
        })) as {
          structuredContent?: { task?: string; sentences?: { n: number; text: string }[] };
          content?: { text?: string }[];
        };
        const parsed =
          started.structuredContent ??
          (JSON.parse(started.content?.[0]?.text ?? "{}") as {
            task?: string;
            sentences?: { n: number; text: string }[];
          });
        expect(parsed.sentences).toHaveLength(1);
        expect(parsed.sentences?.[0]?.text).toContain("Public berth holds 12 ships.");
        const recorded = (await direct.callTool({
          name: "report_check",
          arguments: {
            mindId: note.mind.id,
            task: parsed.task,
            results: [{ n: parsed.sentences?.[0]?.n, verdict: "not found" }],
          },
        })) as {
          structuredContent?: {
            marked?: number;
            next?: string | null;
            counts?: Record<string, unknown>;
            sentences?: unknown[];
          };
          content?: { text?: string }[];
        };
        const rec =
          recorded.structuredContent ??
          (JSON.parse(recorded.content?.[0]?.text ?? "{}") as {
            marked?: number;
            next?: string | null;
            counts?: Record<string, unknown>;
            sentences?: unknown[];
          });
        expect(rec.marked).toBe(1);
        expect(rec.next).not.toContain("check_mind_yourself");
        expect(rec.counts).toBeDefined();
        expect(rec.sentences).toBeUndefined();

        // Lift the wall: the previously-walled sentence is offered again on a normal check.
        await core.updateLibraryGroup(vault.id, {
          name: "Vault",
          description: "",
          keepInside: false,
        });
        await core.askAgent({
          pairingId: connected.pairing.id,
          mindId: note.mind.id,
          ask: { kind: "check" },
        });
        const offered = JSON.stringify(
          await direct.callTool({
            name: "check_mind_yourself",
            arguments: { mindId: note.mind.id },
          }),
        );
        expect(offered).toContain("987,654");
      } finally {
        await direct.close();
      }

      // Re-wall, put an in-flight checking mark from another narrow check on the walled sentence, and run whole-Note check: checking mark stays untouched.
      await core.updateLibraryGroup(vault.id, {
        name: "Vault",
        description: "",
        keepInside: true,
      });
      const otherChecking: ClaimCheckAttributes = {
        id: "chk-other-in-flight",
        request: "req-other-narrow",
        action: "check-against-documents",
        providerId: "scripted",
        modelId: "scripted",
        agent: null,
        state: "checking",
        reason: null,
        detail: null,
        text: "Merger reached $987,654 in Q1.",
        evidence: null,
        says: null,
        unsupported: null,
        calculation: null,
        citedCaseUnchecked: false,
        citedCaseFound: false,
        scope: { folderId: null, widened: true },
        versions: [],
        excluded: [],
        checkedAt: "2026-10-12T14:30:00.000Z",
      };
      const note2 = await writeNote("In Flight Checking", [
        paragraph(
          text("Merger reached ", [{ type: CLAIM_CHECK_MARK, attrs: otherChecking }]),
          figureFrom(secret, "$987,654", 987654, "fig-inflight"),
          text(" in Q1.", [{ type: CLAIM_CHECK_MARK, attrs: otherChecking }]),
        ),
        paragraph(text("Public berth holds 12 ships.")),
      ]);
      await runAs(pairing.id, note2.mind.id, async (agent) => {
        const res = JSON.stringify(
          await agent.callTool({
            name: "check_mind_yourself",
            arguments: { mindId: note2.mind.id },
          }),
        );
        expect(res).not.toContain("987,654");
        expect(res).toContain("Public berth holds 12 ships.");
      });
      const marks = checkedSentences(note2.client.blocks);
      expect(marks.find(({ check }) => check.id === "chk-other-in-flight")?.check.state).toBe(
        "checking",
      );
      expect(open.id).toBeTruthy();
    } finally {
      core.close();
    }
  });

  const createExportWorld = async (language: "en" | "zh-CN") => {
    const dataDir = await createTempDataFolder();
    const outDir = await createTempDataFolder();
    const { printed, printer } = fakePrinter();
    const pictures: Pictures = { png: async () => PNG };
    const core = await startCore(dataDir, { printer, pictures });
    await core.setOutputLocation(outDir);
    await core.updateSettings({ user: { language } });
    const sources = await createSourceFolder();
    const [secret, open] = await addAndProcess(core, [
      await writeSourceFile(sources, "Secret Merger Ledger.md", "Figure 987654."),
      await writeSourceFile(sources, "Berth Plan.md", "Figure 123456. Open report confirms."),
    ]);
    if (!secret || !open) throw new Error("missing Documents");
    const vault = await core.createLibraryGroup({ name: "Vault", description: "" });
    await core.assignDocumentGroup(secret.id, vault.id);
    const createNote = async (title: string, folderId: string | null, content: JSONContent[]) => {
      const mind = await core.createMind({ title, ...(folderId ? { folderId } : {}) });
      const client = await connectToMind(core, mind.id);
      writeMind(client, content);
      await client.settled();
      return { mind, client };
    };
    return { core, vault, secret, open, printed, createNote };
  };

  it.each(["en", "zh-CN"] as const)(
    "withholds walled charts and Analysis tables across every column and sheet of the Figure schedule workbook (%s)",
    async (language) => {
      const { core, vault, secret, open, createNote } = await createExportWorld(language);
      try {
        const label = language === "zh-CN" ? "仅在所在文件夹内使用" : "Kept inside its Folder";
        const secretCite = citationFor(secret, "Merger price was $987,654.");
        const openCite = citationFor(open, "Open price was $123,456.");
        const runId = randomUUID();
        const binding = { id: runId, table: { result: "summary" } };
        const analysisTableId = randomUUID();
        const runs: RetainedFigureAnalysis[] = [
          {
            id: runId,
            language: "python",
            title: "Vault Breakdown",
            code: "return 1",
            codeSha256: "a".repeat(64),
            ranAt: "2026-10-12T14:00:00.000Z",
            inputs: [
              {
                kind: "range",
                name: "ledger",
                sha256: "b".repeat(64),
                range: "A1:B2",
                rows: 1,
                columns: 2,
                rowCount: 1,
                cut: false,
                citation: secretCite,
              },
            ],
            versions: null,
            values: [],
            tables: [
              {
                key: binding.table,
                label: "Quarterly VaultSummaryCol",
                table: {
                  columns: ["Item", "VaultSummaryCol"],
                  rows: [["Total", 654321]],
                  rowCount: 1,
                  columnCount: 2,
                },
                columns: [],
              },
            ],
          },
        ];

        const openChart: JSONContent = {
          type: CHART_NODE,
          attrs: {
            id: randomUUID(),
            kind: "bar",
            title: "Open Exposure Chart",
            drawn: null,
            source: { kind: "figures" },
            data: {
              labelHeading: "Item",
              series: ["OpenSeries"],
              cutFrom: null,
              cutRows: [],
              rows: [
                {
                  label: "OpenRow",
                  values: [
                    {
                      shown: "$123,456",
                      value: 123456,
                      unit: { kind: "currency", code: "USD" },
                      scale: 1,
                      citation: openCite,
                      from: { kind: "text", line: 0 },
                    },
                  ],
                },
              ],
            },
          },
        };

        const makeNote = async (title: string, folderId: string | null) => {
          const built = await createNote(title, folderId, [
            walledChartNode(secret, open),
            openChart,
            {
              type: "table",
              attrs: { id: analysisTableId, [ANALYSIS_TABLE_ATTRIBUTE]: binding },
              content: [
                {
                  type: "tableRow",
                  content: [
                    { type: "tableHeader", content: [paragraph(text("Item"))] },
                    { type: "tableHeader", content: [paragraph(text("VaultSummaryCol"))] },
                  ],
                },
                {
                  type: "tableRow",
                  content: [
                    { type: "tableCell", content: [paragraph(text("Total"))] },
                    { type: "tableCell", content: [paragraph(text("654,321"))] },
                  ],
                },
              ],
            },
            paragraph(text("Open calculated figure: "), figureFrom(open, "420", 420), text(".")),
          ]);
          installFigureRuns(built.client.doc, runs);
          await built.client.settled();
          return built;
        };

        const xlsxXml = async (mindId: string) => {
          const saved = await core.saveFigureScheduleExport(mindId);
          expect(saved.status).toBe("saved");
          if (saved.status !== "saved") return "";
          const bytes = await readFile(saved.file.path);
          await rm(saved.file.path, { force: true });
          const parts = unzip(bytes);
          return [...parts.entries()]
            .filter(([name]) => name.endsWith(".xml") || name.endsWith(".rels"))
            .map(([name, data]) => `--- ${name} ---\n${data.toString("utf8")}`)
            .join("\n");
        };

        const openNote = await makeNote("Open Schedule Note", null);
        const insideNote = await makeNote("Inside Schedule Note", vault.id);

        // Wall OFF: all figures, labels, and titles appear.
        const unwallXml = await xlsxXml(openNote.mind.id);
        expect(unwallXml).toContain("987,654");
        expect(unwallXml).toContain("Vault Exposure");
        expect(unwallXml).toContain("Quarterly VaultSummaryCol");
        expect(unwallXml).toContain("123,456");
        expect(unwallXml).toContain("OpenRow");

        // Turn wall ON.
        await core.updateLibraryGroup(vault.id, {
          name: vault.name,
          description: "",
          keepInside: true,
        });

        // Outside the wall: walled chart & walled Analysis table are withheld in every column & sheet.
        const walledXml = await xlsxXml(openNote.mind.id);
        expect(walledXml).toContain(label);
        expect(walledXml).not.toContain("987,654");
        expect(walledXml).not.toContain("987654");
        expect(walledXml).not.toContain("Vault Exposure");
        expect(walledXml).not.toContain("VaultSummaryCol");
        expect(walledXml).not.toContain("654,321");
        expect(walledXml).not.toContain("654321");
        expect(walledXml).not.toContain("Secret Merger Ledger");
        expect(walledXml).not.toContain("Vault");
        // Open chart and open calculated figure stay intact.
        expect(walledXml).toContain("123,456");
        expect(walledXml).toContain("OpenRow");
        expect(walledXml).toContain("420");

        // Inside the wall: nothing withheld.
        const insideXml = await xlsxXml(insideNote.mind.id);
        expect(insideXml).toContain("987,654");
        expect(insideXml).toContain("Vault Exposure");
        expect(insideXml).toContain("Quarterly VaultSummaryCol");
        expect(insideXml).not.toContain(label);
      } finally {
        core.close();
      }
    },
  );

  it.each(["en", "zh-CN"] as const)(
    "withholds walled workbook text figures in check records (CSV, PDF, not-checked lines, table cells, footnotes, and stored mark text) while keeping numeric calculated figures (%s)",
    async (language) => {
      const { core, vault, secret, open, printed, createNote } = await createExportWorld(language);
      try {
        const label = language === "zh-CN" ? "仅在所在文件夹内使用" : "Kept inside its Folder";
        const secretText =
          language === "zh-CN" ? "机密附加条款九一四" : "Confidential Side-Letter Clause 914";
        const openText = language === "zh-CN" ? "公开标准条款一八" : "Public Standard Clause 18";
        const openCite = citationFor(open, "Open report confirms public standard.");
        const secretCite = citationFor(secret, secretText);

        const wbTextNode = (doc: Document, cellText: string): JSONContent => ({
          type: CALCULATED_FIGURE_NODE,
          attrs: {
            id: randomUUID(),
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
                  sheet: "LedgerSheet",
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
                    ...citationFor(doc, cellText),
                    location: { kind: "rows", sheet: "LedgerSheet", from: 4, to: 4 },
                  },
                },
                changes: [],
                kept: [],
                engine: 1,
              },
            },
          },
        });

        const makeMark = (
          id: string,
          storedText: string,
          extra: Partial<ClaimCheckAttributes> = {},
        ): ClaimCheckAttributes => ({
          id,
          request: `req-${id}`,
          action: "check-against-documents",
          providerId: "scripted",
          modelId: "scripted",
          agent: null,
          state: "supported",
          reason: null,
          detail: null,
          text: storedText,
          evidence: openCite,
          says: null,
          unsupported: null,
          calculation: null,
          citedCaseUnchecked: false,
          citedCaseFound: false,
          scope: { folderId: null, widened: true },
          versions: [{ documentId: open.id, contentHash: open.contentHash ?? "h" }],
          excluded: [],
          checkedAt: "2026-10-12T14:30:00.000Z",
          ...extra,
        });

        const midMark = makeMark("chk-wb-mid", `Middle clause: ${secretText} applies.`);
        const endMark = makeMark("chk-wb-end", `Trailing clause: ${secretText}`);
        const makePart = (
          start: number,
          end: number,
          verdict: "supported" | "not-checked",
          evidence: ReturnType<typeof citationFor>[],
          reason: "kept-inside" | null = null,
          detail: string | null = null,
        ) => ({
          span: { start, end },
          verdict,
          evidence,
          says: null,
          reason,
          detail,
          unsupported: null,
          calculation: null,
          citedCaseUnchecked: false,
          citedCaseFound: false,
          kind: "fact" as const,
          versions: [],
          excluded: [],
          providerId: "scripted",
          modelId: "scripted",
          agent: null,
          checkedAt: "2026-10-12T14:30:00.000Z",
        });
        const stalePartsMark = makeMark(
          "chk-wb-stale",
          `Stored mark wording: ${secretText} and open facts.`,
          {
            parts: [
              makePart(0, `Stored mark wording: ${secretText}`.length, "supported", [secretCite]),
              makePart(
                `Stored mark wording: ${secretText} `.length,
                `Stored mark wording: ${secretText} and open facts.`.length,
                "supported",
                [openCite],
              ),
            ],
          },
        );
        const tableMark = makeMark("chk-wb-cell", `Cell clause: ${secretText}.`);
        const footMark = makeMark("chk-wb-foot", `Footnote clause: ${secretText}.`, {
          judgedWith: { footnote: "1" },
        });
        const partsLiveText = `Parts clause: ${secretText} and open facts.`;
        const livePartsMark = makeMark("chk-wb-parts-live", partsLiveText, {
          parts: [
            makePart(0, `Parts clause: ${secretText}`.length, "supported", [secretCite]),
            makePart(`Parts clause: ${secretText} `.length, partsLiveText.length, "supported", [
              openCite,
            ]),
          ],
        });
        const numMark = makeMark("chk-wb-num", "Numeric total is 1,310,999.");
        const openWbMark = makeMark("chk-wb-open", `Open clause: ${openText}.`);

        const makeNote = async (title: string, folderId: string | null) =>
          createNote(title, folderId, [
            // Checked sentence with walled workbook text figure in the middle
            paragraph(
              text("Middle clause: ", [{ type: CLAIM_CHECK_MARK, attrs: midMark }]),
              wbTextNode(secret, secretText),
              text(" applies.", [{ type: CLAIM_CHECK_MARK, attrs: midMark }]),
            ),
            // Checked sentence with walled workbook text figure at the very end (past the text mark)
            paragraph(
              text("Trailing clause: ", [{ type: CLAIM_CHECK_MARK, attrs: endMark }]),
              wbTextNode(secret, secretText),
            ),
            // Checked sentence whose mark has stale stored check.text and parts
            paragraph(
              text("Edited clause: ", [{ type: CLAIM_CHECK_MARK, attrs: stalePartsMark }]),
              wbTextNode(secret, secretText),
              text(" now updated.", [{ type: CLAIM_CHECK_MARK, attrs: stalePartsMark }]),
            ),
            // Checked sentence whose mark has live parts
            paragraph(
              text("Parts clause: ", [{ type: CLAIM_CHECK_MARK, attrs: livePartsMark }]),
              wbTextNode(secret, secretText),
              text(" and open facts.", [{ type: CLAIM_CHECK_MARK, attrs: livePartsMark }]),
            ),
            // Not-checked sentence holding a walled workbook text figure (read.ts:935)
            paragraph(text("Unchecked clause: "), wbTextNode(secret, secretText), text(".")),
            // Sentence holding both an open Citation and a walled workbook text figure (citationsIn)
            paragraph(text("Cited clause: "), wbTextNode(secret, secretText), text(" confirmed."), {
              type: CITATION_NODE,
              attrs: openCite,
            }),
            // The same after emoji, which take two UTF-16 units each
            paragraph(
              text(`${"🎉".repeat(60)} Done. The clause `),
              wbTextNode(secret, secretText),
              text(" is confirmed."),
              { type: CITATION_NODE, attrs: openCite },
            ),
            // Table cell (checked and unchecked) holding a walled workbook text figure
            {
              type: "table",
              attrs: { id: randomUUID() },
              content: [
                {
                  type: "tableRow",
                  content: [
                    {
                      type: "tableCell",
                      content: [
                        paragraph(
                          text("Cell clause: ", [{ type: CLAIM_CHECK_MARK, attrs: tableMark }]),
                          wbTextNode(secret, secretText),
                          text(".", [{ type: CLAIM_CHECK_MARK, attrs: tableMark }]),
                        ),
                      ],
                    },
                    {
                      type: "tableCell",
                      content: [
                        paragraph(
                          text("Unchecked cell: "),
                          wbTextNode(secret, secretText),
                          text("."),
                        ),
                      ],
                    },
                  ],
                },
              ],
            },
            // Footnote holding a walled workbook text figure (checked and with open Citation)
            paragraph(text("Host sentence with footnote."), {
              type: FOOTNOTE_NODE,
              attrs: { id: randomUUID() },
              content: [
                text("Footnote clause: ", [{ type: CLAIM_CHECK_MARK, attrs: footMark }]),
                wbTextNode(secret, secretText),
                text(".", [{ type: CLAIM_CHECK_MARK, attrs: footMark }]),
                { type: CITATION_NODE, attrs: openCite },
              ],
            }),
            // Numeric calculated figure backed by secret Document MUST stay (#4059)
            paragraph(
              text("Numeric total is ", [{ type: CLAIM_CHECK_MARK, attrs: numMark }]),
              figureFrom(secret, "1,310,999", 1310999),
              text(".", [{ type: CLAIM_CHECK_MARK, attrs: numMark }]),
            ),
            // Open workbook text figure MUST stay
            paragraph(
              text("Open clause: ", [{ type: CLAIM_CHECK_MARK, attrs: openWbMark }]),
              wbTextNode(open, openText),
              text(".", [{ type: CLAIM_CHECK_MARK, attrs: openWbMark }]),
            ),
          ]);

        const readCheckRecord = async (mindId: string) => {
          printed.length = 0;
          const saved = await core.saveCheckRecord(mindId);
          expect(saved.status).toBe("saved");
          const pdf = `${printed.at(-1)?.body ?? ""}\n${(printed.at(-1)?.notes ?? []).join("\n")}`;
          let csv = "";
          if (saved.status === "saved") {
            const csvPath = saved.file.path.replace(/\.pdf$/i, ".csv");
            csv = await readFile(csvPath, "utf8");
            await rm(saved.file.path, { force: true });
            await rm(csvPath, { force: true });
          }
          return { pdf, csv };
        };

        const openNote = await makeNote("Open Record WB Text", null);
        const insideNote = await makeNote("Inside Record WB Text", vault.id);

        // Wall OFF: walled workbook text figure stays visible.
        const unwall = await readCheckRecord(openNote.mind.id);
        expect(unwall.csv).toContain(secretText);
        expect(unwall.pdf).toContain(secretText);

        // Turn wall ON.
        await core.updateLibraryGroup(vault.id, {
          name: vault.name,
          description: "",
          keepInside: true,
        });

        // Outside the wall: secret workbook text is absent from both CSV and PDF everywhere;
        // calculated numeric figure (1,310,999) and open workbook text stay.
        const walled = await readCheckRecord(openNote.mind.id);
        expect(walled.csv).toContain(label);
        expect(walled.pdf).toContain(label);
        expect(walled.csv).not.toContain(secretText);
        expect(walled.pdf).not.toContain(secretText);
        expect(walled.csv).not.toContain("Secret Merger Ledger");
        expect(walled.pdf).not.toContain("Secret Merger Ledger");
        expect(walled.csv).not.toContain("Vault");
        expect(walled.pdf).not.toContain("Vault");
        expect(walled.csv).toContain("1,310,999");
        expect(walled.pdf).toContain("1,310,999");
        expect(walled.csv).toContain(openText);
        expect(walled.pdf).toContain(openText);

        // Not-checked lines (read.ts:935) also replace walled workbook text figures.
        const rawRead = readRecord({
          fragment: openNote.client.blocks,
          documents: [secret, open],
          kept: [],
          folderId: null,
          title: openNote.mind.title,
          libraryVersion: null,
          language,
          t: (key, params) => translate(language, key, params),
          model: () => ({ name: "scripted", place: { kind: "this-computer" as const } }),
          readQuote: (attrs) => attrs.quote ?? null,
          personId: null,
          keptInside: (id) => (id === secret.id ? "Vault" : null),
          hasWall: true,
        });
        expect(JSON.stringify(rawRead)).not.toContain(secretText);
        expect(JSON.stringify(rawRead.unlisted)).not.toContain(secretText);
        expect(rawRead.notChecked).toBeGreaterThanOrEqual(2);

        // Inside the wall: nothing withheld.
        const inside = await readCheckRecord(insideNote.mind.id);
        expect(inside.csv).toContain(secretText);
        expect(inside.pdf).toContain(secretText);
        expect(inside.csv).not.toContain(label);
      } finally {
        core.close();
      }
    },
  );

  it.each(["en", "zh-CN"] as const)(
    "never names a kept-inside Folder in sent check records for kept-inside sentence or part marks, even when the wall is off, while preserving agent wording under reach (%s)",
    async (language) => {
      const { core, vault, open, printed, createNote } = await createExportWorld(language);
      try {
        const label = language === "zh-CN" ? "仅在所在文件夹内使用" : "Kept inside its Folder";
        const openCite = citationFor(open, "Open report confirms public standard.");
        const secretFolderName = "Vault";
        const keptSentenceMark: ClaimCheckAttributes = {
          id: "chk-kept-inside-sentence",
          request: "req-kept-inside-1",
          action: "check-against-documents",
          providerId: "scripted",
          modelId: "scripted",
          agent: null,
          state: "not-checked",
          reason: "kept-inside",
          detail: secretFolderName,
          text: "Sentence backed by a walled source.",
          evidence: null,
          says: null,
          unsupported: null,
          calculation: null,
          citedCaseUnchecked: false,
          citedCaseFound: false,
          scope: { folderId: null, widened: true },
          versions: [],
          excluded: [],
          checkedAt: "2026-10-12T14:30:00.000Z",
        };
        const keptPartText = "Open fact confirmed and walled part not checked.";
        const keptPartMark: ClaimCheckAttributes = {
          id: "chk-kept-inside-part",
          request: "req-kept-inside-2",
          action: "check-against-documents",
          providerId: "scripted",
          modelId: "scripted",
          agent: null,
          state: "unsupported",
          reason: null,
          detail: null,
          text: keptPartText,
          evidence: null,
          says: null,
          unsupported: null,
          calculation: null,
          citedCaseUnchecked: false,
          citedCaseFound: false,
          scope: { folderId: null, widened: true },
          versions: [{ documentId: open.id, contentHash: open.contentHash ?? "h" }],
          excluded: [],
          parts: [
            {
              span: { start: 0, end: 19 },
              verdict: "supported",
              evidence: [openCite],
              says: null,
              reason: null,
              detail: null,
              unsupported: null,
              calculation: null,
              citedCaseUnchecked: false,
              citedCaseFound: false,
              kind: "fact" as const,
              versions: [],
              excluded: [],
              providerId: "scripted",
              modelId: "scripted",
              agent: null,
              checkedAt: "2026-10-12T14:30:00.000Z",
            },
            {
              span: { start: 20, end: keptPartText.length },
              verdict: "not-checked",
              evidence: [],
              says: null,
              reason: "kept-inside",
              detail: secretFolderName,
              unsupported: null,
              calculation: null,
              citedCaseUnchecked: false,
              citedCaseFound: false,
              kind: "fact" as const,
              versions: [],
              excluded: [],
              providerId: "scripted",
              modelId: "scripted",
              agent: null,
              checkedAt: "2026-10-12T14:30:00.000Z",
            },
          ],
          checkedAt: "2026-10-12T14:30:00.000Z",
        };
        const openNote = await createNote("Open Kept Reason Note", null, [
          paragraph(
            text("Sentence backed by a walled source.", [
              { type: CLAIM_CHECK_MARK, attrs: keptSentenceMark },
            ]),
          ),
          paragraph(text(keptPartText, [{ type: CLAIM_CHECK_MARK, attrs: keptPartMark }])),
        ]);

        const readSent = async () => {
          printed.length = 0;
          const saved = await core.saveCheckRecord(openNote.mind.id);
          expect(saved.status).toBe("saved");
          const pdf = `${printed.at(-1)?.body ?? ""}\n${(printed.at(-1)?.notes ?? []).join("\n")}`;
          let csv = "";
          if (saved.status === "saved") {
            const csvPath = saved.file.path.replace(/\.pdf$/i, ".csv");
            csv = await readFile(csvPath, "utf8");
            await rm(saved.file.path, { force: true });
            await rm(csvPath, { force: true });
          }
          return { pdf, csv };
        };

        // Even with the wall currently OFF (stale mark from an earlier wall), sent record and
        // copied ProseMirror slice must never name Vault.
        const offSent = await readSent();
        expect(offSent.csv).toContain(label);
        expect(offSent.pdf).toContain(label);
        expect(offSent.csv).not.toContain(secretFolderName);
        expect(offSent.pdf).not.toContain(secretFolderName);
        const schema = getSchema(noteExtensions());
        const pmDoc = schema.nodeFromJSON(readMind(openNote.client).toJSON());
        const noWallGate = createWallGate({
          documents: [{ id: open.id, name: open.name, contentHash: open.contentHash ?? "h" }],
          keptInside: null,
          hasWall: false,
        });
        const offCopy = sanitizeCopiedSlice(new Slice(pmDoc.content, 0, 0), {
          schema,
          gate: noWallGate,
          libraryLoaded: true,
          documents: [{ id: open.id, name: open.name, contentHash: open.contentHash ?? "h" }],
          walledFolderIds: new Set(),
          language,
          figureRuns: () => [],
          sourceDoc: pmDoc,
          selection: { from: 0, to: pmDoc.content.size },
        });
        expect(JSON.stringify(offCopy.content.toJSON())).not.toContain(secretFolderName);

        // With the wall ON: same guarantee.
        await core.updateLibraryGroup(vault.id, {
          name: vault.name,
          description: "",
          keepInside: true,
        });
        const onSent = await readSent();
        expect(onSent.csv).toContain(label);
        expect(onSent.pdf).toContain(label);
        expect(onSent.csv).not.toContain(secretFolderName);
        expect(onSent.pdf).not.toContain(secretFolderName);

        // With reach set (connected AI): agents.check.reasonKeptInside stays, never the Folder name.
        const reachRead = readRecord({
          fragment: openNote.client.blocks,
          documents: [open],
          kept: [],
          folderId: null,
          title: openNote.mind.title,
          libraryVersion: null,
          language,
          t: (key, params) => translate(language, key, params),
          model: () => ({ name: "scripted", place: { kind: "this-computer" as const } }),
          readQuote: (attrs) => attrs.quote ?? null,
          personId: null,
          reach: new Set([open.id]),
          keptInside: () => null,
          hasWall: true,
        });
        const agentReason = translate(language, "agents.check.reasonKeptInside");
        expect(JSON.stringify(reachRead.sentences)).toContain(agentReason);
        expect(JSON.stringify(reachRead.sentences)).not.toContain(secretFolderName);
      } finally {
        core.close();
      }
    },
  );
});

describe("a connected check of Citations kept inside", { timeout: 60_000 }, () => {
  it.each(["connected", "app"] as const)(
    "keeps an older Citation behind its Document's wall in the %s check",
    async (route) => {
      const calls: ModelCall[] = [];
      const { core, pairing, secret, writeNote, runAs, wallSecret } = await createAgentWorld(
        "en",
        true,
        calls,
      );
      try {
        const selected = await core.citeSelection({
          documentId: secret.id,
          parts: [{ unit: 1, text: "Figure 987654." }],
        });
        const blockId = randomUUID();
        const sentence = "Public berth holds 12 ships.";
        const note = await writeNote("Older citation", [
          {
            type: "paragraph",
            attrs: { id: blockId },
            content: [
              text(sentence),
              {
                type: CITATION_NODE,
                attrs: {
                  ...selected,
                  documentId: secret.id,
                  documentName: secret.name,
                  quote: "Figure 987654.",
                  check: "found",
                },
              },
            ],
          },
        ]);
        await writeFile(secret.path, "Figure 999999.\n");
        await core.reconcileDocuments();
        await vi.waitFor(async () => {
          const current = (await core.listDocuments()).find((doc) => doc.id === secret.id);
          expect(current?.contentHash).not.toBe(secret.contentHash);
          expect(current?.status).toBe("ready");
        });
        await wallSecret();
        if (route === "connected") {
          await runAs(pairing.id, note.mind.id, async (agent) => {
            const response = await agent.callTool({
              name: "check_mind_yourself",
              arguments: { mindId: note.mind.id },
            });
            expect(givenSentences(response)).not.toContain(sentence);
            expect(JSON.stringify(response)).not.toContain(secret.name);
            expect(JSON.stringify(response)).not.toContain("Figure 987654.");
          });
        } else {
          await core.checkSentences({
            requestId: randomUUID(),
            mindId: note.mind.id,
            action: "check-against-documents",
            from: { blockId, offset: 0 },
            to: { blockId, offset: sentence.length },
          });
          expect(JSON.stringify(calls)).not.toContain(secret.name);
          expect(JSON.stringify(calls)).not.toContain("Figure 987654.");
        }
        await note.client.settled();
        expect(
          checkedSentences(note.client.blocks).map(({ check }) => [check.state, check.reason]),
        ).toContainEqual(["not-checked", "kept-inside"]);
      } finally {
        await core.close();
      }
    },
  );

  it("keeps a stored mixed-Citation reply not checked by a connected AI when the open source says nothing", async () => {
    let checkedTask = "";
    const { core, dataDir, pairing } = await setupCoreWithFiles(async (agent, request) => {
      const target = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const response = await agent.callTool({
        name: "check_mind_yourself",
        arguments: { mindId: target },
      });
      checkedTask = JSON.stringify(response);
      const task = (
        response as unknown as { structuredContent: { task: string; sentences: { n: number }[] } }
      ).structuredContent;
      await agent.callTool({
        name: "report_check",
        arguments: {
          mindId: target,
          task: task.task,
          results: task.sentences.map(({ n }) => ({ n, verdict: "not found" })),
        },
      });
      return { kind: "finished", reply: "Checked." };
    });
    try {
      const dir = await createSourceFolder();
      const [secret, open] = await addAndProcess(core, [
        await writeSourceFile(dir, "Secret Ledger.md", "Figure 987654."),
        await writeSourceFile(dir, "Open Plan.md", "Public berth holds 12 ships."),
      ]);
      if (!secret || !open) throw new Error("Documents missing");
      const mind = await core.createMind({ title: "Reply" });
      const citations = await Promise.all(
        [secret, open].map(async (doc, index) => {
          const quote = index ? "Public berth holds 12 ships." : "Figure 987654.";
          return {
            token: `oldtok0${index + 1}`,
            documentName: doc.name,
            quote,
            citation: {
              ...(await core.citeSelection({
                documentId: doc.id,
                parts: [{ unit: 1, text: quote }],
              })),
              documentId: doc.id,
              documentName: doc.name,
              quote,
              check: "found",
              checkReason: null,
            },
          };
        }),
      );
      const db = openDatabase(join(dataDir, DATABASE_FILE));
      const at = "2026-10-01T00:00:00.000Z";
      try {
        db.run(
          "INSERT INTO own_ai_conversations (id, mind_id, pairing_id, session_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
          ["conv-cited", mind.id, pairing.id, "session-cited", "Reply", at, at],
        );
        db.run(
          "INSERT INTO own_ai_turns (id, conversation_id, mind_id, mind_title, request, reply, reply_citations, outcome, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'landed', ?, ?)",
          [
            "turn-cited",
            "conv-cited",
            mind.id,
            "Reply",
            "Summarize",
            "The figure is 987654. [cite:oldtok01] [cite:oldtok02]",
            JSON.stringify(citations),
            at,
            at,
          ],
        );
      } finally {
        db.close();
      }
      const vault = await core.createLibraryGroup({ name: "Vault", description: "" });
      await core.updateLibraryGroup(vault.id, { name: "Vault", description: "", keepInside: true });
      await core.assignDocumentGroup(secret.id, vault.id);
      const finished: string[] = [];
      core.on("agents.replyCheck", (event) => {
        if (event.turnId === "turn-cited") finished.push(event.outcome);
      });
      await core.checkReplyWithOwnAi("turn-cited", pairing.id);
      await expect.poll(() => finished.length).toBeGreaterThan(0);
      const checked = (await core.noteTurnsForMind(mind.id)).find(
        (turn) => turn.id === "turn-cited",
      );
      expect(checked?.checkDoc).toBeTruthy();
      const doc = new Y.Doc();
      try {
        Y.applyUpdate(doc, checked?.checkDoc ?? new Uint8Array());
        expect(
          checkedSentences(doc.getXmlFragment(MIND_CONTENT_FIELD)).map(({ check }) => [
            check.state,
            check.reason,
            check.detail,
          ]),
        ).toContainEqual(["not-checked", "kept-inside", "Vault"]);
      } finally {
        doc.destroy();
      }
      expect(checkedTask).not.toContain(secret.name);
      expect(checkedTask).not.toContain("Figure 987654.");
    } finally {
      await core.close();
    }
  });

  it("does not call a stored Answer unsupported when a cited Document is kept inside", async () => {
    const calls: ModelCall[] = [];
    const generated: string[] = [];
    const model = scriptedModel(
      (call) => {
        calls.push(call);
        return checkReply(call, {});
      },
      {
        generate: (call) => {
          generated.push(call.prompt);
          return call.question === "sentence-batch"
            ? {
                text: JSON.stringify({
                  sentences: [...call.prompt.matchAll(/<sentence number="(\d+)">/g)].map((m) => ({
                    number: Number(m[1]),
                    kind: "fact",
                    verdict: "not found",
                    roles: "same",
                    time: "same",
                    quoted: "states",
                    says: "The open Document says nothing about it.",
                  })),
                }),
              }
            : checkGenerate({})(call);
        },
      },
    );
    const { core, dataDir } = await setupCoreWithFiles(
      async () => ({ kind: "finished", reply: "Done." }),
      { checkModel: model },
    );
    try {
      const dir = await createSourceFolder();
      const [secret, open] = await addAndProcess(core, [
        await writeSourceFile(dir, "Secret Ledger.md", "Figure 987654."),
        await writeSourceFile(dir, "Open Plan.md", "Public berth holds 12 ships."),
      ]);
      if (!secret || !open) throw new Error("Documents missing");
      const citations = await Promise.all(
        [secret, open].map(async (doc, index) => ({
          ...(await core.citeSelection({
            documentId: doc.id,
            parts: [{ unit: 1, text: index ? "Public berth holds 12 ships." : "Figure 987654." }],
          })),
          documentId: doc.id,
          documentName: doc.name,
          marker: index + 1,
          check: "not-checked",
          checkReason: null,
        })),
      );
      const provider = (await core.listChatProviders())[0];
      if (!provider) throw new Error("Scripted model missing");
      const db = openDatabase(join(dataDir, DATABASE_FILE));
      const at = "2026-10-01T00:00:00.000Z";
      try {
        db.run(
          "INSERT INTO conversations (id, auto_title, created_at, updated_at) VALUES (?, ?, ?, ?)",
          ["c-wall", "Question", at, at],
        );
        db.run(
          "INSERT INTO conversation_messages (id, conversation_id, position, kind, text, folder_asked_in, status, created_at, updated_at) VALUES (?, ?, 0, 'question', ?, '', NULL, ?, ?)",
          ["q-wall", "c-wall", "Question", at, at],
        );
        db.run(
          "INSERT INTO conversation_messages (id, conversation_id, position, kind, question_id, text, citations, provider_id, model_id, status, created_at, updated_at) VALUES (?, ?, 1, 'answer', ?, ?, ?, ?, ?, 'done', ?, ?)",
          [
            "a-wall",
            "c-wall",
            "q-wall",
            "The figure is 987654[^1][^2].",
            JSON.stringify(citations),
            provider.id,
            "local-model",
            at,
            at,
          ],
        );
      } finally {
        db.close();
      }
      const vault = await core.createLibraryGroup({ name: "Vault", description: "" });
      await core.updateLibraryGroup(vault.id, { name: "Vault", description: "", keepInside: true });
      await core.assignDocumentGroup(secret.id, vault.id);
      await core.checkAnswerAgain({ conversationId: "c-wall", answerId: "a-wall" });
      const answer = (await core.getConversation("c-wall")).messages.find((m) => m.id === "a-wall");
      expect(answer?.kind).toBe("answer");
      if (answer?.kind !== "answer") throw new Error("Answer missing");
      expect(answer.citations.map((c) => [c.check, c.checkReason])).toContainEqual([
        "not-checked",
        "kept-inside",
      ]);
      expect(generated.length).toBeGreaterThan(0);
      expect(JSON.stringify(generated)).not.toContain(secret.name);
      expect(JSON.stringify(generated)).not.toContain("Figure 987654.");
      expect(JSON.stringify(calls)).not.toContain(secret.name);
      expect(JSON.stringify(calls)).not.toContain("Figure 987654.");
    } finally {
      await core.close();
    }
  });

  it.each(["app", "connected"] as const)(
    "does not say Not found when a Citation was kept inside (%s)",
    async (route) => {
      const calls: ModelCall[] = [];
      const { core, secret, open, writeNote, wallSecret } = await createAgentWorld(
        "en",
        true,
        calls,
      );
      try {
        const cite = async (doc: Document, quote: string) => ({
          type: CITATION_NODE,
          attrs: {
            ...(await core.citeSelection({
              documentId: doc.id,
              parts: [{ unit: 1, text: quote }],
            })),
            documentId: doc.id,
            documentName: doc.name,
            quote,
            check: "found",
          },
        });
        const blockId = randomUUID();
        const sentence = "The figure is 987654.";
        const note = await writeNote("Mixed evidence", [
          {
            type: "paragraph",
            attrs: { id: blockId },
            content: [
              text(sentence),
              await cite(secret, "Figure 987654."),
              await cite(open, "Public berth holds 12 ships."),
            ],
          },
        ]);
        await wallSecret();
        if (route === "app") {
          await core.checkSentences({
            requestId: randomUUID(),
            mindId: note.mind.id,
            action: "check-against-documents",
            from: { blockId, offset: 0 },
            to: { blockId, offset: sentence.length },
          });
          expect(JSON.stringify(calls)).not.toContain(secret.name);
          expect(JSON.stringify(calls)).not.toContain("Figure 987654.");
        } else {
          const connected = await core.connectAgent({
            name: "Checker",
            folderIds: [ALL_SHARED_ID],
            propose: true,
          });
          const agent = await connectLegacyAgent(connected.launch);
          try {
            await core.askAgent({
              pairingId: connected.pairing.id,
              mindId: note.mind.id,
              ask: { kind: "check" },
            });
            const given = await agent.callTool({
              name: "check_mind_yourself",
              arguments: { mindId: note.mind.id },
            });
            const task = (
              given as unknown as {
                structuredContent: { task: string; sentences: { n: number }[] };
              }
            ).structuredContent;
            expect(JSON.stringify(given)).not.toContain(secret.name);
            const n = task.sentences[0]?.n;
            expect(n).toBeDefined();
            await agent.callTool({
              name: "report_check",
              arguments: {
                mindId: note.mind.id,
                task: task.task,
                results: [{ n, verdict: "not found" }],
              },
            });
          } finally {
            await agent.close();
          }
        }
        await note.client.settled();
        expect(
          checkedSentences(note.client.blocks).map(({ check }) => [
            check.state,
            check.reason,
            check.detail,
          ]),
        ).toContainEqual(["not-checked", "kept-inside", "Vault"]);
      } finally {
        await core.close();
      }
    },
  );

  it.each(["supported", "contradicted"] as const)(
    "keeps an app verdict on an open Citation beside a walled one (%s)",
    async (verdict) => {
      const sentence = "The public berth holds 12 ships.";
      const quote = "Public berth holds 12 ships.";
      const calls: ModelCall[] = [];
      const { core, secret, open, writeNote, wallSecret } = await createAgentWorld(
        "en",
        true,
        calls,
        { [sentence]: { verdict, quote, says: "The open source gives 12 ships." } },
      );
      try {
        const cite = async (doc: Document, text: string) => ({
          type: CITATION_NODE,
          attrs: {
            ...(await core.citeSelection({ documentId: doc.id, parts: [{ unit: 1, text }] })),
            documentId: doc.id,
            documentName: doc.name,
            quote: text,
            check: "found",
          },
        });
        const blockId = randomUUID();
        const note = await writeNote("Open evidence", [
          {
            type: "paragraph",
            attrs: { id: blockId },
            content: [
              text(sentence),
              await cite(secret, "Figure 987654."),
              await cite(open, quote),
            ],
          },
        ]);
        await wallSecret();
        await core.checkSentences({
          requestId: randomUUID(),
          mindId: note.mind.id,
          action: "check-against-documents",
          from: { blockId, offset: 0 },
          to: { blockId, offset: sentence.length },
        });
        await note.client.settled();
        expect(checkedSentences(note.client.blocks).map(({ check }) => check.state)).toContain(
          verdict,
        );
        expect(JSON.stringify(calls)).not.toContain(secret.name);
        expect(JSON.stringify(calls)).not.toContain("Figure 987654.");
      } finally {
        await core.close();
      }
    },
  );

  it.each(["built-in", "connected"] as const)(
    "keeps an Analysis table behind its wall in the %s check",
    async (route) => {
      const sent: string[] = [];
      const plain = "Public berth holds 12 ships.";
      const plans = { [plain]: { verdict: "supported" as const, quote: plain } };
      const model = scriptedModel(
        (call) => {
          sent.push(JSON.stringify(call));
          return checkReply(call, plans);
        },
        {
          generate: (call) => {
            sent.push(call.prompt);
            return checkGenerate(plans)(call);
          },
        },
      );
      const { core, secret, writeNote, wallSecret } = await createAgentWorld(
        "en",
        true,
        [],
        plans,
        model,
      );
      try {
        const binding = { id: "wall-test-run", table: { result: "exposure" } };
        const run: RetainedFigureAnalysis = {
          id: binding.id,
          language: "python",
          title: "Exposure",
          code: "return 987654",
          codeSha256: "a".repeat(64),
          ranAt: "2026-10-12T14:30:00.000Z",
          inputs: [
            {
              kind: "range",
              name: "ledger",
              sha256: "b".repeat(64),
              range: "A1:B2",
              rows: 1,
              columns: 2,
              rowCount: 1,
              cut: false,
              citation: citationFor(secret, "Figure 987654."),
            },
          ],
          versions: null,
          values: [],
          tables: [
            {
              key: binding.table,
              label: "Exposure",
              table: {
                columns: ["Deal", "Amount"],
                rows: [["Private Deal", 987654]],
                rowCount: 1,
                columnCount: 2,
              },
              columns: [],
            },
          ],
        };
        const note = await writeNote("Analysis table", [
          {
            type: "table",
            attrs: { id: randomUUID(), [ANALYSIS_TABLE_ATTRIBUTE]: binding },
            content: [
              {
                type: "tableRow",
                content: [{ type: "tableHeader", content: [paragraph(text("Private heading"))] }],
              },
              {
                type: "tableRow",
                content: [
                  {
                    type: "tableCell",
                    content: [paragraph(text("The private amount is 987654."))],
                  },
                ],
              },
            ],
          },
          paragraph(text(plain)),
        ]);
        note.client.doc.transact(() => installFigureRuns(note.client.doc, [run]));
        await note.client.settled();
        await wallSecret();
        if (route === "built-in")
          await core.checkMind({ requestId: randomUUID(), mindId: note.mind.id, mode: "all" });
        else {
          const connected = await core.connectAgent({
            name: "Checker",
            folderIds: [ALL_SHARED_ID],
            propose: true,
          });
          const agent = await connectLegacyAgent(connected.launch);
          try {
            await core.askAgent({
              pairingId: connected.pairing.id,
              mindId: note.mind.id,
              ask: { kind: "check" },
            });
            sent.push(
              JSON.stringify(
                await agent.callTool({
                  name: "check_mind_yourself",
                  arguments: { mindId: note.mind.id },
                }),
              ),
            );
          } finally {
            await agent.close();
          }
        }
        expect(JSON.stringify(sent)).toContain(plain);
        expect(JSON.stringify(sent)).not.toContain("The private amount is 987654.");
        expect(JSON.stringify(sent)).not.toContain("Private heading");
        expect(JSON.stringify(sent)).not.toContain(secret.name);
      } finally {
        await core.close();
      }
    },
  );

  it.each(["chart", "workbook text"] as const)(
    "keeps a walled %s out of the built-in check",
    async (kind) => {
      const sent: string[] = [];
      const plain = "Public berth holds 12 ships.";
      const plans = { [plain]: { verdict: "supported" as const, quote: plain } };
      const model = scriptedModel(
        (call) => {
          sent.push(JSON.stringify(call));
          return checkReply(call, plans);
        },
        {
          generate: (call) => {
            sent.push(call.prompt);
            return checkGenerate(plans)(call);
          },
        },
      );
      const { core, secret, open, writeNote, wallSecret } = await createAgentWorld(
        "en",
        true,
        [],
        plans,
        model,
      );
      try {
        const value = "ConfidentialWorkbookClause";
        const held: JSONContent =
          kind === "chart"
            ? walledChartNode(secret, open)
            : paragraph(
                text("The contract says "),
                {
                  type: "calculatedFigure",
                  attrs: {
                    id: randomUUID(),
                    analysisId: null,
                    figure: {
                      label: "Private clause",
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
                        cell: {
                          sheet: "VaultSheet",
                          ref: "B2",
                          label: "Clause",
                          formula: "B1",
                          value,
                          input: null,
                        },
                        steps: [],
                        formulaCells: 1,
                        moreInputs: 0,
                        saved: value,
                        savedShown: value,
                        text: { value, citation: citationFor(secret, "Figure 987654.") },
                        changes: [],
                        kept: [],
                        engine: 1,
                      },
                    },
                  },
                },
                text("."),
              );
        const note = await writeNote("Walled items", [held, paragraph(text(plain))]);
        await wallSecret();
        await core.checkMind({ requestId: randomUUID(), mindId: note.mind.id, mode: "all" });
        expect(JSON.stringify(sent)).toContain(plain);
        for (const hidden of [
          "987654",
          "987,654",
          "Vault Exposure",
          "Private clause",
          value,
          secret.name,
        ]) {
          expect(JSON.stringify(sent)).not.toContain(hidden);
        }
        await note.client.settled();
        expect(
          checkedSentences(note.client.blocks).map(({ check }) => [
            check.state,
            check.reason,
            check.detail,
          ]),
        ).toContainEqual(["not-checked", "kept-inside", "Vault"]);
      } finally {
        await core.close();
      }
    },
  );

  it.each(["figure", "table cell", "opinion"] as const)(
    "does not send a kept-inside value when checking one %s",
    async (kind) => {
      const calls: ModelCall[] = [];
      const { core, secret, writeNote, wallSecret } = await createAgentWorld("en", true, calls);
      try {
        const blockId = randomUUID();
        const figure = figureFrom(secret, "987654", 987654);
        const line: JSONContent = {
          type: "paragraph",
          attrs: { id: blockId },
          content: [text("I think the amount was "), figure, text(".")],
        };
        const blocks: JSONContent[] =
          kind === "table cell"
            ? [
                {
                  type: "table",
                  attrs: { id: randomUUID() },
                  content: [
                    { type: "tableRow", content: [{ type: "tableCell", content: [line] }] },
                  ],
                },
              ]
            : [line];
        const note = await writeNote("One item", blocks);
        const words = plainOf(note.client, blockId);
        const opinionText =
          everySentence(note.client.blocks).find((sentence) => sentence.blockId === blockId)
            ?.text ?? "";
        if (kind === "opinion") {
          writeOpinionSentences(note.client.doc, [
            {
              id: "held-opinion",
              blockId,
              text: opinionText,
              occurrence: 0,
              parts: [
                {
                  span: { start: 0, end: opinionText.length },
                  kind: "opinion",
                  verdict: null,
                  evidence: [],
                  says: null,
                  unsupported: null,
                  calculation: null,
                  reason: null,
                  detail: null,
                  versions: [],
                  excluded: [],
                  citedCaseUnchecked: false,
                  citedCaseFound: false,
                },
              ],
            },
          ]);
          await note.client.settled();
        }
        await wallSecret();
        if (kind === "figure")
          await core.checkMind({
            requestId: randomUUID(),
            mindId: note.mind.id,
            mode: "all",
            figureIds: [String(figure.attrs?.id)],
          });
        else
          await core.checkSentences({
            requestId: randomUUID(),
            mindId: note.mind.id,
            action: "check-against-documents",
            from: { blockId, offset: 0 },
            to: { blockId, offset: words.length },
            ...(kind === "opinion" && {
              part: { id: "held-opinion", span: { start: 0, end: opinionText.length } },
            }),
          });
        expect(JSON.stringify(calls)).not.toContain("987654");
        expect(JSON.stringify(calls)).not.toContain(secret.name);
        await note.client.settled();
        expect(
          checkedSentences(note.client.blocks).map(({ check }) => [
            check.state,
            check.reason,
            check.detail,
          ]),
        ).toContainEqual(["not-checked", "kept-inside", "Vault"]);
      } finally {
        await core.close();
      }
    },
  );

  it("checks a file exported from a Note after its walled value was withheld", async () => {
    const sent: string[] = [];
    const plain = "Public berth holds 12 ships.";
    const plans = { [plain]: { verdict: "supported" as const, quote: plain } };
    const model = scriptedModel(
      (call) => {
        sent.push(JSON.stringify(call));
        return checkReply(call, plans);
      },
      {
        generate: (call) => {
          sent.push(call.prompt);
          return checkGenerate(plans)(call);
        },
      },
    );
    const { core, secret, open, writeNote, wallSecret } = await createAgentWorld(
      "en",
      true,
      [],
      plans,
      model,
    );
    try {
      const note = await writeNote("Export", [
        walledChartNode(secret, open),
        paragraph(text(plain)),
      ]);
      await wallSecret();
      const exported = decode((await core.exportMind(note.mind.id, { format: "markdown" })).data);
      expect(exported).toContain("Kept inside");
      expect(exported).not.toContain("987,654");
      const sources = await createSourceFolder();
      const [file] = await addAndProcess(core, [
        await writeSourceFile(sources, "Export.md", exported),
      ]);
      if (!file) throw new Error("missing file");
      const result = await core.checkItem({ item: { kind: "file", documentId: file.id } });
      expect(result.kind).toBe("app");
      expect(JSON.stringify(sent)).not.toContain("987,654");
      expect(JSON.stringify(sent)).not.toContain(secret.name);
    } finally {
      await core.close();
    }
  });

  it.each([false, true])(
    "checks the same Note on either side of its Folder wall (inside: %s)",
    async (inside) => {
      const sent: string[] = [];
      const plain = "Public berth holds 12 ships.";
      const plans = { [plain]: { verdict: "supported" as const, quote: plain } };
      const model = scriptedModel(
        (call) => {
          sent.push(JSON.stringify(call));
          return checkReply(call, plans);
        },
        {
          generate: (call) => {
            sent.push(call.prompt);
            return checkGenerate(plans)(call);
          },
        },
      );
      const { core, secret, open, writeNote, wallSecret } = await createAgentWorld(
        "en",
        true,
        [],
        plans,
        model,
      );
      try {
        const note = await writeNote("Both sides", [
          paragraph(text("The amount was "), figureFrom(secret, "987654", 987654), text(".")),
          paragraph(text("The file is "), chip(secret.id, secret.name), text(".")),
          walledChartNode(secret, open),
          paragraph(text(plain)),
        ]);
        const vault = await wallSecret();
        if (inside) await core.moveToFolder({ mindIds: [note.mind.id], folderId: vault.id });
        await core.checkMind({ requestId: randomUUID(), mindId: note.mind.id, mode: "all" });
        expect(sent.length).toBeGreaterThan(0);
        if (inside) {
          expect(JSON.stringify(sent)).toContain("987654");
          expect(JSON.stringify(sent)).toContain(secret.name);
        } else {
          expect(JSON.stringify(sent)).not.toContain("987654");
          expect(JSON.stringify(sent)).not.toContain("987,654");
          expect(JSON.stringify(sent)).not.toContain(secret.name);
        }
      } finally {
        await core.close();
      }
    },
  );

  it.each(["app", "app-with-wall", "connected"] as const)(
    "does not send an earlier unit sentence from a left-out paragraph (%s)",
    async (route) => {
      const calls: ModelCall[] = [];
      const { core, pairing, secret, writeNote, runAs, wallSecret } = await createAgentWorld(
        "en",
        route !== "connected",
        calls,
      );
      try {
        const blockId = randomUUID();
        const hidden = "All amounts below are in USD thousands.";
        const chosen = "Revenue was 12.";
        const prefix = `${hidden} `;
        const note = await writeNote("Left-out units", [
          paragraph(text("All amounts are in euros.")),
          {
            type: "paragraph",
            attrs: { id: blockId, [INCLUDE_IN_CONTEXT_ATTRIBUTE]: false },
            content: [text(prefix + chosen)],
          },
          ...(route === "app" ? [] : [paragraph(text("Private "), chip(secret.id, secret.name))]),
        ]);
        if (route !== "app") await wallSecret();
        if (route === "connected") {
          await runAs(pairing.id, note.mind.id, async (agent) => {
            const response = JSON.stringify(
              await agent.callTool({
                name: "check_mind_yourself",
                arguments: { mindId: note.mind.id, only: [chosen] },
              }),
            );
            expect(response).toContain(chosen);
            expect(response).toContain("All amounts are in euros.");
            expect(response).not.toContain(hidden);
          });
        } else {
          calls.length = 0;
          await core.checkSentences({
            requestId: randomUUID(),
            mindId: note.mind.id,
            action: "check-against-documents",
            allDocuments: true,
            from: { blockId, offset: prefix.length },
            to: { blockId, offset: prefix.length + chosen.length },
          });
          expect(calls.length).toBeGreaterThan(0);
          expect(JSON.stringify(calls)).toContain(chosen);
          expect(JSON.stringify(calls)).toContain("All amounts are in euros.");
          expect(JSON.stringify(calls)).not.toContain(hidden);
        }
      } finally {
        await core.close();
      }
    },
  );

  it.each(["app", "connected"] as const)(
    "does not send a question from the left-out paragraph beside its chosen answer (%s)",
    async (route) => {
      const calls: ModelCall[] = [];
      const { core, pairing, secret, writeNote, runAs, wallSecret } = await createAgentWorld(
        "en",
        route === "app",
        calls,
      );
      try {
        const blockId = randomUUID();
        const hidden = "What is the private total?";
        const prefix = `${hidden} `;
        const chosen = "12.";
        const note = await writeNote("Left-out question", [
          {
            type: "paragraph",
            attrs: { id: blockId, [INCLUDE_IN_CONTEXT_ATTRIBUTE]: false },
            content: [text(prefix + chosen)],
          },
          paragraph(text("Other "), chip(secret.id, secret.name)),
        ]);
        await wallSecret();
        if (route === "connected") {
          await runAs(pairing.id, note.mind.id, async (agent) => {
            const response = JSON.stringify(
              await agent.callTool({
                name: "check_mind_yourself",
                arguments: { mindId: note.mind.id, only: [chosen] },
              }),
            );
            expect(response).toContain(chosen);
            expect(response).not.toContain(hidden);
          });
        } else {
          calls.length = 0;
          await core.checkSentences({
            requestId: randomUUID(),
            mindId: note.mind.id,
            action: "check-against-documents",
            from: { blockId, offset: prefix.length },
            to: { blockId, offset: prefix.length + chosen.length },
          });
          expect(calls.length).toBeGreaterThan(0);
          expect(JSON.stringify(calls)).not.toContain(hidden);
        }
      } finally {
        await core.close();
      }
    },
  );

  it.each(["table", "figure", "footnote", "paragraph"] as const)(
    "keeps the whole open %s request the same beside a walled item",
    async (kind) => {
      const target =
        kind === "table"
          ? "12"
          : kind === "figure"
            ? "Revenue was 12."
            : kind === "footnote"
              ? "The count was 12."
              : "The harbour held 12 ships.";
      const calls: ModelCall[] = [];
      const plans = {
        [target]: { verdict: "unsupported" as const },
        "North — 12": { verdict: "unsupported" as const },
      };
      const { core, secret, open, writeNote, wallSecret } = await createAgentWorld(
        "en",
        true,
        calls,
        plans,
      );
      try {
        const blockId = randomUUID();
        const line = {
          type: "paragraph",
          attrs: { id: blockId },
          content:
            kind === "figure"
              ? [text("Revenue was "), figureFrom(open, "12", 12, "open-figure"), text(".")]
              : [text(target)],
        };
        const contents: JSONContent[] =
          kind === "table" || kind === "figure"
            ? [
                {
                  type: "table",
                  attrs: { id: randomUUID() },
                  content: [
                    {
                      type: "tableRow",
                      content: [
                        { type: "tableHeader", content: [paragraph(text("Berth"))] },
                        { type: "tableHeader", content: [paragraph(text("Ships"))] },
                      ],
                    },
                    {
                      type: "tableRow",
                      content: [
                        { type: "tableCell", content: [paragraph(text("North"))] },
                        { type: "tableCell", content: [line] },
                      ],
                    },
                  ],
                },
              ]
            : kind === "footnote"
              ? [
                  paragraph(text("The pier was measured."), {
                    type: FOOTNOTE_NODE,
                    attrs: { id: blockId },
                    content: [text(target)],
                  }),
                ]
              : [line];
        const note = await writeNote("Open context", contents);
        await wallSecret();
        const selected = () => {
          const sentence = everySentence(note.client.blocks).find(
            (each) => each.blockId === blockId,
          );
          if (!sentence) throw new Error("Sentence missing");
          return sentence;
        };
        const figureContext =
          kind === "figure" ? checkText(selected()).figures?.[0]?.context : null;
        const request = async () => {
          calls.length = 0;
          await core.checkMind({
            requestId: randomUUID(),
            mindId: note.mind.id,
            mode: "all",
            allDocuments: true,
          });
          const call = calls.find((each) => isCheckRun(each) && each.prompt.includes(target));
          if (!call) throw new Error(`No check request for ${target}`);
          return {
            system: call.system,
            prompt: call.prompt,
            tools: call.tools,
            json: call.json,
            results: call.results,
            options: JSON.parse(JSON.stringify(call.options)) as unknown,
          };
        };
        const without = await request();
        writeMind(note.client, [
          ...contents,
          paragraph(text("Other "), chip(secret.id, secret.name)),
        ]);
        await note.client.settled();
        const withWall = await request();
        if (kind === "figure") {
          expect(figureContext).toContain("Ships");
          const gate = createWallGate({
            documents: [secret, open],
            hasWall: true,
            keptInside: (id) => (id === secret.id ? "Vault" : null),
          });
          const omit = outsideWallOmit(note.client.blocks, gate);
          expect(omit).toBeTruthy();
          expect(
            wallCheckText(selected(), "Open context", omit ?? undefined).figures?.[0]?.context,
          ).toBe(figureContext);
        }
        if (kind === "table" || kind === "figure") {
          expect(without.prompt).toContain("North");
          expect(without.prompt).toContain("Ships");
        }
        if (kind === "footnote") expect(without.prompt).toContain("The pier was measured.");
        expect(withWall).toEqual(without);
        expect(JSON.stringify(withWall)).not.toContain(secret.name);
      } finally {
        await core.close();
      }
    },
  );

  it.each(["plain", "figure"] as const)(
    "leaves a walled table label out while keeping the open labels (%s)",
    async (kind) => {
      const calls: ModelCall[] = [];
      const { core, secret, open, writeNote, wallSecret } = await createAgentWorld(
        "en",
        true,
        calls,
      );
      try {
        const blockId = randomUUID();
        const note = await writeNote("Open table", [
          {
            type: "table",
            attrs: { id: randomUUID() },
            content: [
              {
                type: "tableRow",
                content: [
                  { type: "tableHeader", content: [paragraph(text("Berth"))] },
                  {
                    type: "tableHeader",
                    content: [
                      {
                        type: "paragraph",
                        attrs: { id: randomUUID(), [INCLUDE_IN_CONTEXT_ATTRIBUTE]: false },
                        content: [text("Unshared header")],
                      },
                      paragraph(text("Private "), chip(secret.id, secret.name)),
                    ],
                  },
                ],
              },
              {
                type: "tableRow",
                content: [
                  { type: "tableCell", content: [paragraph(text("North"))] },
                  {
                    type: "tableCell",
                    content: [
                      {
                        type: "paragraph",
                        attrs: { id: blockId },
                        content:
                          kind === "figure"
                            ? [text("Revenue was "), figureFrom(open, "12", 12), text(".")]
                            : [text("12")],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ]);
        await wallSecret();
        const words = plainOf(note.client, blockId);
        calls.length = 0;
        await core.checkSentences({
          requestId: randomUUID(),
          mindId: note.mind.id,
          action: "check-against-documents",
          from: { blockId, offset: 0 },
          to: { blockId, offset: words.length },
        });
        expect(calls.length).toBeGreaterThan(0);
        const sent = JSON.stringify(calls);
        expect(sent).toContain("North");
        expect(sent).not.toContain(secret.name);
        expect(sent).not.toContain("Unshared header");
        expect(sent).not.toContain("987654");
        if (kind === "figure") {
          const sentence = everySentence(note.client.blocks).find(
            (each) => each.blockId === blockId,
          );
          if (!sentence) throw new Error("Sentence missing");
          const gate = createWallGate({
            documents: [secret, open],
            hasWall: true,
            keptInside: (id) => (id === secret.id ? "Vault" : null),
          });
          const omit = outsideWallOmit(note.client.blocks, gate);
          const context = wallCheckText(sentence, "Open table", omit ?? undefined).figures?.[0]
            ?.context;
          expect(context).toContain("North");
          expect(context).not.toContain(secret.name);
          expect(context).not.toContain("Unshared header");
        }
      } finally {
        await core.close();
      }
    },
  );

  it.each(["whole", "figure", "block", "find", "no-model"] as const)(
    "reports a completed check when %s contains only a kept-inside sentence",
    async (route) => {
      const calls: ModelCall[] = [];
      const { core, secret, writeNote, wallSecret } = await createAgentWorld(
        "en",
        route !== "no-model",
        calls,
      );
      try {
        const figure = figureFrom(secret, "987654", 987654);
        const block = paragraph(text("The amount was "), figure, text("."));
        const note = await writeNote("Only private", [block]);
        await wallSecret();
        const input = {
          requestId: randomUUID(),
          mindId: note.mind.id,
          mode: "all" as const,
          ...(route === "figure" && { figureIds: [String(figure.attrs?.id)] }),
          ...(route === "block" && { blockIds: [String(block.attrs?.id)] }),
        };
        const result =
          route === "find" ? await core.findMindClaims(input) : await core.checkMind(input);
        expect(result).toEqual(
          route === "find"
            ? { kind: "found", claims: 1 }
            : {
                kind: "checked",
                sentences: 1,
                checked: 0,
                smallModel: false,
                stop: null,
              },
        );
        await note.client.settled();
        if (route === "find") {
          expect(checkedSentences(note.client.blocks)).toEqual([]);
          expect(mindCheckOf(note.client.doc)).toBeNull();
          expect(await core.checkMind({ ...input, requestId: randomUUID() })).toEqual({
            kind: "checked",
            sentences: 1,
            checked: 0,
            smallModel: false,
            stop: null,
          });
          await note.client.settled();
        }
        expect(
          checkedSentences(note.client.blocks).map(({ check }) => [
            check.state,
            check.reason,
            check.detail,
          ]),
        ).toContainEqual(["not-checked", "kept-inside", "Vault"]);
        if (route === "whole" || route === "find" || route === "no-model") {
          expect(mindCheckOf(note.client.doc)).toMatchObject({
            sentences: 1,
            stop: null,
            reads: CHECK_READS,
          });
        }
        expect(calls).toEqual([]);
        const again = { ...input, requestId: randomUUID() };
        expect(
          route === "find" ? await core.findMindClaims(again) : await core.checkMind(again),
        ).toEqual({ kind: "nothing" });
      } finally {
        await core.close();
      }
    },
  );

  it("marks a hand-chosen kept-inside figure even in a paragraph left out of the Check", async () => {
    const calls: ModelCall[] = [];
    const { core, secret, writeNote, wallSecret } = await createAgentWorld("en", true, calls);
    try {
      const figure = figureFrom(secret, "987654", 987654);
      const block = {
        ...paragraph(text("The amount was "), figure, text(".")),
        attrs: { id: randomUUID(), [INCLUDE_IN_CONTEXT_ATTRIBUTE]: false },
      };
      const note = await writeNote("Left out figure", [block]);
      await wallSecret();
      expect(
        await core.checkMind({ requestId: randomUUID(), mindId: note.mind.id, mode: "all" }),
      ).toEqual({ kind: "nothing" });
      await note.client.settled();
      expect(checkedSentences(note.client.blocks)).toEqual([]);

      const result = await core.checkMind({
        requestId: randomUUID(),
        mindId: note.mind.id,
        mode: "all",
        figureIds: [String(figure.attrs?.id)],
      });
      expect(result).toEqual({
        kind: "checked",
        sentences: 1,
        checked: 0,
        smallModel: false,
        stop: null,
      });
      await note.client.settled();
      expect(
        checkedSentences(note.client.blocks).map(({ check }) => [
          check.state,
          check.reason,
          check.detail,
        ]),
      ).toContainEqual(["not-checked", "kept-inside", "Vault"]);
      expect(calls).toEqual([]);
    } finally {
      await core.close();
    }
  });

  it("re-reads selected sentences after prepare when a walled sentence becomes open", async () => {
    const claim = "Public berth holds 12 ships.";
    const model = checkingModel({ [claim]: { verdict: "supported", quote: claim } });
    const core = startCore(await createTempDataFolder(), {
      createChatModel: scriptedModels(model).createChatModel,
    });
    try {
      await saveProviderUnasked(core, { kind: "openai", apiKey: "sk-test", modelId: "gpt-test" });
      const sources = await createSourceFolder();
      const [openDoc, secretDoc] = await addAndProcess(core, [
        await writeSourceFile(sources, "Public.md", `${claim}\n`),
        await writeSourceFile(sources, "Private.md", "Figure 987654.\n"),
      ]);
      if (!openDoc || !secretDoc) throw new Error("missing Documents");
      const vault = await core.createLibraryGroup({
        name: "Vault",
        description: "",
        keepInside: true,
      });
      await core.assignDocumentGroup(secretDoc.id, vault.id);
      const block1 = randomUUID();
      const block2 = randomUUID();
      const mind = await core.createMind({ title: "Re-read after prepare" });
      const client = await connectToMind(core, mind.id);
      writeMind(client, [
        {
          type: "paragraph",
          attrs: { id: block1 },
          content: [text("The amount was "), figureFrom(secretDoc, "987654", 987654), text(".")],
        },
        {
          type: "paragraph",
          attrs: { id: block2 },
          content: [text(" ")],
        },
      ]);
      await client.settled();
      const asked = nextEvent(core, "consent.requested");
      const checking = core.checkSentences({
        requestId: randomUUID(),
        mindId: mind.id,
        action: "check-against-documents",
        from: { blockId: block1, offset: 0 },
        to: { blockId: block2, offset: 1 },
      });
      const request = await asked;
      writeMind(client, [
        {
          type: "paragraph",
          attrs: { id: block1 },
          content: [text("The amount was "), figureFrom(secretDoc, "987654", 987654), text(".")],
        },
        {
          type: "paragraph",
          attrs: { id: block2 },
          content: [text(claim)],
        },
      ]);
      await client.settled();
      await core.respondToConsent(request.requestId, true);
      expect(await checking).toMatchObject({ kind: "checked", sentences: 1, checked: 1 });
      await client.settled();
      expect(checkedSentences(client.blocks).map(({ check }) => check.state)).toContain(
        "supported",
      );
    } finally {
      await core.close();
    }
  });

  it("counts a kept-inside sentence alongside a checked sentence", async () => {
    const claim = "Public berth holds 12 ships.";
    const plans = { [claim]: { verdict: "supported" as const, quote: claim } };
    const { core, secret, writeNote, wallSecret } = await createAgentWorld("en", true, [], plans);
    try {
      const note = await writeNote("Mixed", [
        paragraph(text("The amount was "), figureFrom(secret, "987654", 987654), text(".")),
        paragraph(text(claim)),
      ]);
      await wallSecret();
      expect(
        await core.checkMind({ requestId: randomUUID(), mindId: note.mind.id, mode: "all" }),
      ).toMatchObject({ kind: "checked", sentences: 2, checked: 1 });
    } finally {
      await core.close();
    }
  });

  it("does not ask Explain to keep [=n] markers and strips any [=n] from an Explain reply", async () => {
    const calls: import("../helpers/editing").EditCall[] = [];
    const model = editingModel(() => "This explains [=1] in plain words.", calls);
    const { core, secret, writeNote, wallSecret } = await createAgentWorld(
      "en",
      true,
      [],
      {},
      model,
    );
    try {
      const block = paragraph(
        text("The amount was "),
        figureFrom(secret, "987654", 987654),
        text("."),
      );
      const note = await writeNote("Explain", [block]);
      await wallSecret();
      const result = await core.editWithAi(
        wholeParagraph(note.client, note.mind.id, String(block.attrs?.id), "explain"),
      );
      expect(result).toMatchObject({ kind: "proposed" });
      expect(calls).toHaveLength(1);
      expect(calls[0]?.system).not.toContain("Keep every [=n] marker");
      await note.client.settled();
      const docText = readMind(note.client).textContent;
      expect(docText).not.toContain("[=1]");
      expect(docText).toContain("This explains in plain words.");
    } finally {
      await core.close();
    }
  });

  it("sends the same ordinary edit with an unrelated wall as without one", async () => {
    const calls: import("../helpers/editing").EditCall[] = [];
    const model = editingModel(({ passage }) => passage, calls);
    const { core, open, writeNote } = await createAgentWorld("en", true, [], {}, model);
    try {
      const block = paragraph(
        text("The amount was "),
        figureFrom(open, "12345", 12345),
        text(" in "),
        chip(open.id, open.name),
        text("."),
      );
      const note = await writeNote("Edit", [block]);
      const edit = () =>
        core.editWithAi(
          wholeParagraph(note.client, note.mind.id, String(block.attrs?.id), "improve"),
        );
      await edit();
      await core.createLibraryGroup({ name: "Unrelated", description: "", keepInside: true });
      await edit();
      expect(calls).toHaveLength(2);
      expect(calls[1]).toEqual(calls[0]);
      expect(calls[0]?.passage).not.toContain("[=");
      expect(calls[0]?.system).not.toContain("Keep every [=n] marker");
    } finally {
      await core.close();
    }
  });

  it.each(["figure", "chip"] as const)(
    "does not send an open %s if it becomes kept inside while consent waits",
    async (kind) => {
      const calls: import("../helpers/editing").EditCall[] = [];
      const model = editingModel(({ passage }) => passage, calls);
      const core = startCore(await createTempDataFolder(), {
        createChatModel: scriptedModels(model).createChatModel,
      });
      try {
        await saveProviderUnasked(core, { kind: "openai", apiKey: "sk-test", modelId: "gpt-test" });
        const sources = await createSourceFolder();
        const [doc] = await addAndProcess(core, [
          await writeSourceFile(sources, "Private.md", "Figure 987654."),
        ]);
        if (!doc) throw new Error("missing Document");
        const block = paragraph(
          text("The amount was "),
          kind === "figure" ? figureFrom(doc, "987654", 987654) : chip(doc.id, doc.name),
          text("."),
        );
        const mind = await core.createMind({ title: "Edit" });
        const client = await connectToMind(core, mind.id);
        writeMind(client, [block]);
        await client.settled();
        const asked = nextEvent(core, "consent.requested");
        const editing = core.editWithAi(
          wholeParagraph(client, mind.id, String(block.attrs?.id), "improve"),
        );
        const request = await asked;
        const vault = await core.createLibraryGroup({
          name: "Vault",
          description: "",
          keepInside: true,
        });
        await core.assignDocumentGroup(doc.id, vault.id);
        await core.respondToConsent(request.requestId, true);
        expect(await editing).toMatchObject({ kind: "kept-inside" });
        expect(calls).toEqual([]);
      } finally {
        await core.close();
      }
    },
  );

  it("does not give Edit with AI a Citation kept inside another Folder", async () => {
    const calls: import("../helpers/editing").EditCall[] = [];
    const model = editingModel(({ passage }) => passage, calls);
    const { core, secret, writeNote, wallSecret } = await createAgentWorld(
      "en",
      true,
      [],
      {},
      model,
    );
    try {
      const block = paragraph(
        text("The figure was reported "),
        { type: CITATION_NODE, attrs: citationFor(secret, "Figure 987654.") },
        text("."),
      );
      const note = await writeNote("Edit", [block]);
      await wallSecret();
      const result = await core.editWithAi(
        wholeParagraph(note.client, note.mind.id, String(block.attrs?.id), "follow-citation"),
      );
      expect(result).toEqual({ kind: "kept-inside", detail: "Vault" });
      expect(JSON.stringify(calls)).not.toContain("Figure 987654.");
    } finally {
      await core.close();
    }
  });

  it.each(["citation", "figure", "chip"] as const)(
    "keeps a walled %s when editing the surrounding words",
    async (kind) => {
      const calls: import("../helpers/editing").EditCall[] = [];
      const model = editingModel(
        ({ passage }) => passage.replace("The amount was", "The amount came to"),
        calls,
      );
      const { core, secret, writeNote, wallSecret } = await createAgentWorld(
        "en",
        true,
        [],
        {},
        model,
      );
      try {
        const protectedNode =
          kind === "citation"
            ? { type: CITATION_NODE, attrs: citationFor(secret, "Figure 987654.") }
            : kind === "figure"
              ? figureFrom(secret, "987654", 987654)
              : chip(secret.id, secret.name);
        const block = paragraph(text("The amount was "), protectedNode, text(" in the report."));
        const note = await writeNote("Edit", [block]);
        await wallSecret();
        const result = await core.editWithAi(
          wholeParagraph(note.client, note.mind.id, String(block.attrs?.id), "improve"),
        );
        expect(result.kind).toBe("proposed");
        expect(JSON.stringify(calls)).not.toContain("987654");
        expect(JSON.stringify(calls)).not.toContain(secret.name);
        await resolveChanges(note.client, "accept");
        const documentAfter = readMind(note.client);
        const textAfter = JSON.stringify(documentAfter.toJSON());
        expect(documentAfter.textContent).toContain("The amount came to");
        expect(textAfter).toContain(protectedNode.type);
        expect(textAfter).toContain(secret.id);
        expect(JSON.stringify(calls)).toContain("Kept inside");
      } finally {
        await core.close();
      }
    },
  );

  it.each(["figure", "chip"] as const)(
    "edits an open %s without a withheld marker",
    async (kind) => {
      const calls: import("../helpers/editing").EditCall[] = [];
      const model = editingModel(
        ({ passage }) => passage.replace("The amount was", "The amount came to"),
        calls,
      );
      const { core, open, writeNote } = await createAgentWorld("en", true, [], {}, model);
      try {
        const protectedNode =
          kind === "figure" ? figureFrom(open, "12345", 12345) : chip(open.id, open.name);
        const block = paragraph(text("The amount was "), protectedNode, text(" in the report."));
        const note = await writeNote("Edit", [block]);
        const result = await core.editWithAi(
          wholeParagraph(note.client, note.mind.id, String(block.attrs?.id), "improve"),
        );
        expect(result.kind).toBe("proposed");
        expect(calls[0]?.passage).not.toContain("[=");
        expect(calls[0]?.system).not.toContain("Keep every [=n] marker");
      } finally {
        await core.close();
      }
    },
  );

  it("refuses an edit whose reply drops a protected inline marker", async () => {
    const model = editingModel(({ passage }) => passage.replace("[=1]", ""));
    const { core, secret, writeNote, wallSecret } = await createAgentWorld(
      "en",
      true,
      [],
      {},
      model,
    );
    try {
      const block = paragraph(
        text("The amount was "),
        figureFrom(secret, "987654", 987654),
        text(" in the report."),
      );
      const note = await writeNote("Edit", [block]);
      await wallSecret();
      const result = await core.editWithAi(
        wholeParagraph(note.client, note.mind.id, String(block.attrs?.id), "improve"),
      );
      expect(result).toEqual({ kind: "not-placed" });
      expect(JSON.stringify(readMind(note.client).toJSON())).toContain(secret.id);
    } finally {
      await core.close();
    }
  });

  it.each(["cut-unsupported", "fix-sentence"] as const)(
    "sends only the open quote for %s with mixed Citations",
    async (action) => {
      const calls: import("../helpers/editing").EditCall[] = [];
      const model = editingModel(({ passage }) => passage, calls);
      const { core, secret, open, writeNote, wallSecret } = await createAgentWorld(
        "en",
        true,
        [],
        {},
        model,
      );
      try {
        const block = paragraph(
          text("The public berth holds 12 ships "),
          { type: CITATION_NODE, attrs: citationFor(secret, "Figure 987654.") },
          { type: CITATION_NODE, attrs: citationFor(open, "Public berth holds 12 ships.") },
          text("."),
        );
        const note = await writeNote("Edit", [block]);
        await wallSecret();
        await core.editWithAi(
          wholeParagraph(
            note.client,
            note.mind.id,
            String(block.attrs?.id),
            action,
            `${secret.name}: Figure 987654. Public berth holds 12 ships.`,
          ),
        );
        expect(calls.length).toBeGreaterThan(0);
        expect(JSON.stringify(calls)).not.toContain("987654");
        expect(JSON.stringify(calls)).not.toContain(secret.name);
        expect(JSON.stringify(calls)).toContain("Public berth holds 12 ships.");
      } finally {
        await core.close();
      }
    },
  );

  it.each(["cut-unsupported", "fix-sentence"] as const)(
    "does not send %s when all Citations are kept inside",
    async (action) => {
      const calls: import("../helpers/editing").EditCall[] = [];
      const model = editingModel(({ passage }) => passage, calls);
      const { core, secret, writeNote, wallSecret } = await createAgentWorld(
        "en",
        true,
        [],
        {},
        model,
      );
      try {
        const block = paragraph(
          text("The figure was reported "),
          { type: CITATION_NODE, attrs: citationFor(secret, "Figure 987654.") },
          text("."),
        );
        const note = await writeNote("Edit", [block]);
        await wallSecret();
        const result = await core.editWithAi(
          wholeParagraph(
            note.client,
            note.mind.id,
            String(block.attrs?.id),
            action,
            "Figure 987654.",
          ),
        );
        expect(result).toEqual({ kind: "kept-inside", detail: "Vault" });
        expect(calls).toEqual([]);
      } finally {
        await core.close();
      }
    },
  );

  it("keeps an Analysis table while editing the paragraphs around it", async () => {
    const calls: import("../helpers/editing").EditCall[] = [];
    const model = editingModel(
      ({ passage }) => passage.replace("Old introduction", "Revised introduction"),
      calls,
    );
    const { core, secret, writeNote, wallSecret } = await createAgentWorld(
      "en",
      true,
      [],
      {},
      model,
    );
    try {
      const binding = { id: "edit-wall-run", table: { result: "exposure" } };
      const run: RetainedFigureAnalysis = {
        id: binding.id,
        language: "python",
        title: "Exposure",
        code: "return 987654",
        codeSha256: "a".repeat(64),
        ranAt: "2026-10-12T14:30:00.000Z",
        inputs: [
          {
            kind: "range",
            name: "ledger",
            sha256: "b".repeat(64),
            range: "A1:B2",
            rows: 1,
            columns: 2,
            rowCount: 1,
            cut: false,
            citation: citationFor(secret, "Figure 987654."),
          },
        ],
        versions: null,
        values: [],
        tables: [
          {
            key: binding.table,
            label: "Exposure",
            table: {
              columns: ["Deal", "Amount"],
              rows: [["Private Deal", 987654]],
              rowCount: 1,
              columnCount: 2,
            },
            columns: [],
          },
        ],
      };
      const note = await writeNote("Edit", [
        paragraph(text("Old introduction.")),
        {
          type: "table",
          attrs: { id: randomUUID(), [ANALYSIS_TABLE_ATTRIBUTE]: binding },
          content: [
            {
              type: "tableRow",
              content: [{ type: "tableHeader", content: [paragraph(text("Private heading"))] }],
            },
            {
              type: "tableRow",
              content: [{ type: "tableCell", content: [paragraph(text("Private amount 987654"))] }],
            },
          ],
        },
        paragraph(text("The last paragraph stays.")),
      ]);
      note.client.doc.transact(() => installFigureRuns(note.client.doc, [run]));
      await note.client.settled();
      await wallSecret();
      const result = await core.editWithAi(
        wholeMind(note.client, note.mind.id, "Improve the introduction."),
      );
      expect(result.kind).toBe("proposed");
      expect(JSON.stringify(calls)).toContain("Kept inside");
      expect(JSON.stringify(calls)).not.toContain("987654");
      expect(JSON.stringify(calls)).not.toContain("Private heading");
      await resolveChanges(note.client, "accept");
      const after = JSON.stringify(readMind(note.client).toJSON());
      expect(after).toContain("Private amount 987654");
      expect(after).toContain("Private heading");
    } finally {
      await core.close();
    }
  });

  it.each(["whole", "selected"] as const)(
    "does not send a kept-inside figure during a %s contradiction watch",
    async (route) => {
      const calls: ModelCall[] = [];
      const { core, secret, open, writeNote, wallSecret } = await createAgentWorld(
        "en",
        true,
        calls,
      );
      try {
        const folder = await core.createLibraryGroup({ name: "Open", description: "" });
        await core.assignDocumentGroup(open.id, folder.id);
        const sources = await createSourceFolder();
        const [another] = await addAndProcess(core, [
          await writeSourceFile(sources, "Other.md", "Another report gives an amount."),
        ]);
        if (!another) throw new Error("missing Document");
        await core.assignDocumentGroup(another.id, folder.id);
        const blockId = randomUUID();
        const note = await writeNote(
          "Watched",
          [
            {
              type: "paragraph",
              attrs: { id: blockId },
              content: [
                text("The amount was "),
                figureFrom(secret, "987654", 987654),
                text(" "),
                { type: CITATION_NODE, attrs: citationFor(open, "Public berth holds 12 ships.") },
                text("."),
              ],
            },
          ],
          folder.id,
        );
        await wallSecret();
        const requestId = randomUUID();
        const result =
          route === "whole"
            ? await core.checkContradictions({ requestId, mindId: note.mind.id })
            : await core.checkSentences({
                requestId,
                mindId: note.mind.id,
                action: "contradiction-watch",
                from: { blockId, offset: 0 },
                to: { blockId, offset: 1 },
              });
        expect(result.kind).toBe("nothing");
        expect(calls).toEqual([]);
        await note.client.settled();
        expect(checkedSentences(note.client.blocks)).toEqual([]);
      } finally {
        await core.close();
      }
    },
  );

  it("leaves the walled heading and figure out of a background contradiction watch", async () => {
    const calls: ModelCall[] = [];
    const sentence = "The public berth holds 12 ships.";
    const model = checkingModel(
      { [sentence]: { verdict: "contradicted", quote: "The public berth holds 10 ships." } },
      calls,
    );
    const { core } = await startAgentsCore(model, { contradictionWatch: { delayMs: 0 } });
    try {
      const sources = await createSourceFolder();
      const [secret, cited, other] = await addAndProcess(core, [
        await writeSourceFile(sources, "Secret ledger.md", "Figure 987654."),
        await writeSourceFile(sources, "Berths.md", sentence),
        await writeSourceFile(sources, "Other.md", "Another report."),
      ]);
      if (!secret || !cited || !other) throw new Error("missing Documents");
      const folder = await core.createLibraryGroup({ name: "Open", description: "" });
      const vault = await core.createLibraryGroup({
        name: "Vault",
        description: "",
        keepInside: true,
      });
      await core.moveToFolder({ documentIds: [cited.id, other.id], folderId: folder.id });
      await core.assignDocumentGroup(secret.id, vault.id);
      const mind = await core.createMind({ title: "Watched", folderId: folder.id });
      const client = await connectToMind(core, mind.id);
      writeMind(client, [
        heading(2, text("Confidential heading cobalt lantern "), chip(secret.id, secret.name)),
        paragraph(
          text("The private amount was "),
          figureFrom(secret, "987654", 987654),
          text(" "),
          { type: CITATION_NODE, attrs: citationFor(cited, sentence) },
          text("."),
        ),
        paragraph(text(sentence), { type: CITATION_NODE, attrs: citationFor(cited, sentence) }),
      ]);
      await client.settled();
      calls.length = 0;
      await writeFile(other.path, "The public berth holds 10 ships.");
      await core.reconcileDocuments();
      await waitForProcessing(core, [other.id]);
      await vi.waitFor(() => expect(calls.length).toBeGreaterThan(0), { timeout: 15_000 });
      const sent = JSON.stringify(calls);
      expect(sent).toContain(sentence);
      expect(sent).not.toContain("987654");
      expect(sent).not.toContain(secret.name);
      expect(sent).not.toContain("Confidential heading cobalt lantern");
      expect(sent).not.toContain("The private amount was");
    } finally {
      await core.close();
    }
  });

  it("watches a mixed-Citation sentence against other open Documents without the walled source", async () => {
    const calls: ModelCall[] = [];
    const { core, secret, open, writeNote, wallSecret } = await createAgentWorld("en", true, calls);
    try {
      const folder = await core.createLibraryGroup({ name: "Open", description: "" });
      await core.assignDocumentGroup(open.id, folder.id);
      const sources = await createSourceFolder();
      const [another] = await addAndProcess(core, [
        await writeSourceFile(sources, "Other.md", "The public berth holds 12 ships."),
      ]);
      if (!another) throw new Error("missing Document");
      await core.assignDocumentGroup(another.id, folder.id);
      const note = await writeNote(
        "Watched",
        [
          paragraph(
            text("The public berth holds 12 ships "),
            { type: CITATION_NODE, attrs: citationFor(secret, "Figure 987654.") },
            { type: CITATION_NODE, attrs: citationFor(open, "Public berth holds 12 ships.") },
            text("."),
          ),
        ],
        folder.id,
      );
      await wallSecret();
      const result = await core.checkContradictions({
        requestId: randomUUID(),
        mindId: note.mind.id,
      });
      expect(result.kind).toBe("checked");
      expect(calls.length).toBeGreaterThan(0);
      expect(JSON.stringify(calls)).not.toContain("987654");
      expect(JSON.stringify(calls)).not.toContain(secret.name);
    } finally {
      await core.close();
    }
  });

  it("keeps a walled heading and adjacent figure out of the built-in check while judging the open sentence", async () => {
    const sent: string[] = [];
    const plain = "Public berth holds 12 ships.";
    const plans = { [plain]: { verdict: "supported" as const, quote: plain } };
    const model = scriptedModel(
      (call) => {
        sent.push(JSON.stringify(call));
        return checkReply(call, plans);
      },
      {
        generate: (call) => {
          sent.push(call.prompt);
          return checkGenerate(plans)(call);
        },
      },
    );
    const { core, secret, writeNote, wallSecret } = await createAgentWorld(
      "en",
      true,
      [],
      plans,
      model,
    );
    try {
      const note = await writeNote("A mixed paragraph", [
        heading(2, text("Private source "), chip(secret.id, secret.name)),
        paragraph(text("All amounts are in thousands.")),
        paragraph(
          text("The confidential value is "),
          figureFrom(secret, "987,654", 987654),
          text(`. ${plain}`),
        ),
      ]);
      await wallSecret();
      await core.checkMind({ requestId: randomUUID(), mindId: note.mind.id, mode: "all" });
      await note.client.settled();
      expect(JSON.stringify(sent)).toContain(plain);
      expect(JSON.stringify(sent)).not.toContain(secret.name);
      expect(JSON.stringify(sent)).not.toContain("Figure 987654.");
      expect(JSON.stringify(sent)).not.toContain("987,654");
      expect(
        checkedSentences(note.client.blocks).some(
          ({ check }) =>
            check.text.includes("Private source") &&
            check.state === "not-checked" &&
            check.reason === "kept-inside",
        ),
      ).toBe(true);
      expect(
        checkedSentences(note.client.blocks).map(({ check }) => [
          check.state,
          check.reason,
          check.detail,
        ]),
      ).toContainEqual(["not-checked", "kept-inside", "Vault"]);
    } finally {
      await core.close();
    }
  });

  it.each(["whole", "single"] as const)(
    "keeps a calculated figure behind its wall in the built-in %s check",
    async (route) => {
      const sent: string[] = [];
      const plain = "Public berth holds 12 ships.";
      const plans = { [plain]: { verdict: "supported" as const, quote: plain } };
      const model = scriptedModel(
        (call) => {
          sent.push(JSON.stringify(call));
          return checkReply(call, plans);
        },
        {
          generate: (call) => {
            sent.push(call.prompt);
            return checkGenerate(plans)(call);
          },
        },
      );
      const { core, secret, writeNote, wallSecret } = await createAgentWorld(
        "en",
        true,
        [],
        plans,
        model,
      );
      try {
        const blockId = randomUUID();
        const note = await writeNote("Financial note", [
          {
            type: "paragraph",
            attrs: { id: blockId },
            content: [
              text("The confidential value is "),
              figureFrom(secret, "987,654", 987654),
              text("."),
            ],
          },
          paragraph(text(plain)),
        ]);
        await wallSecret();
        if (route === "whole")
          await core.checkMind({ requestId: randomUUID(), mindId: note.mind.id, mode: "all" });
        else
          await core.checkSentences({
            requestId: randomUUID(),
            mindId: note.mind.id,
            action: "check-against-documents",
            from: { blockId, offset: 0 },
            to: { blockId, offset: 29 },
          });
        await note.client.settled();
        expect(JSON.stringify(sent)).not.toContain(secret.name);
        expect(JSON.stringify(sent)).not.toContain("Figure 987654.");
        expect(JSON.stringify(sent)).not.toContain("987,654");
        expect(
          checkedSentences(note.client.blocks).map(({ check }) => [
            check.state,
            check.reason,
            check.detail,
          ]),
        ).toContainEqual(["not-checked", "kept-inside", "Vault"]);
      } finally {
        await core.close();
      }
    },
  );

  it("keeps a plain unit sentence from the same paragraph as a walled figure", async () => {
    const { core, pairing, secret, writeNote, runAs, wallSecret } = await createAgentWorld("en");
    try {
      const unit = "All amounts are in thousands of euros.";
      const sentence = "Revenue was 1,200.";
      const note = await writeNote("Units and figure", [
        paragraph(
          text(`${unit} The confidential figure was `),
          figureFrom(secret, "987,654", 987654),
          text(`. ${sentence}`),
        ),
      ]);
      await wallSecret();
      await runAs(pairing.id, note.mind.id, async (agent) => {
        const response = await agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId: note.mind.id },
        });
        const task = JSON.stringify(response);
        expect(givenSentences(response)).toContain(sentence);
        expect(
          JSON.stringify(
            (response as { structuredContent: { frames?: unknown[] } }).structuredContent.frames ??
              [],
          ),
        ).toContain(unit);
        expect(task).not.toContain(secret.name);
        expect(task).not.toContain("987,654");
      });
    } finally {
      await core.close();
    }
  });

  it("keeps a walled Citation out of the built-in check prompt when a readable Citation accompanies it", async () => {
    const calls: ModelCall[] = [];
    const { core, secret, open, writeNote, wallSecret } = await createAgentWorld("en", true, calls);
    try {
      const citation = async (doc: Document, quote: string) => ({
        type: CITATION_NODE,
        attrs: {
          ...(await core.citeSelection({ documentId: doc.id, parts: [{ unit: 1, text: quote }] })),
          documentId: doc.id,
          documentName: doc.name,
          quote,
          check: "found",
        },
      });
      const blockId = randomUUID();
      const sentence = "The public berth holds 12 ships.";
      const note = await writeNote("Mixed prompt", [
        {
          type: "paragraph",
          attrs: { id: blockId },
          content: [
            text(sentence),
            await citation(secret, "Figure 987654."),
            await citation(open, "Public berth holds 12 ships."),
          ],
        },
      ]);
      await wallSecret();
      await core.checkSentences({
        requestId: randomUUID(),
        mindId: note.mind.id,
        action: "check-against-documents",
        from: { blockId, offset: 0 },
        to: { blockId, offset: sentence.length },
      });
      expect(calls.length).toBeGreaterThan(0);
      expect(JSON.stringify(calls)).not.toContain(secret.name);
      expect(JSON.stringify(calls)).not.toContain("Figure 987654.");
      expect(JSON.stringify(calls)).not.toContain("Vault");
    } finally {
      await core.close();
    }
  });

  it("judges a Citation from the Note's own wall when checking All Documents", async () => {
    const calls: ModelCall[] = [];
    const { core, secret, writeNote, wallSecret } = await createAgentWorld("en", true, calls);
    try {
      const selected = await core.citeSelection({
        documentId: secret.id,
        parts: [{ unit: 1, text: "Figure 987654." }],
      });
      const vault = await wallSecret();
      await core.createLibraryGroup({ name: "Other wall", description: "", keepInside: true });
      const blockId = randomUUID();
      const sentence = "The figure is 987654.";
      const note = await writeNote(
        "Inside",
        [
          {
            type: "paragraph",
            attrs: { id: blockId },
            content: [
              text(sentence),
              {
                type: CITATION_NODE,
                attrs: {
                  ...selected,
                  documentId: secret.id,
                  documentName: secret.name,
                  quote: "Figure 987654.",
                  check: "found",
                },
              },
            ],
          },
        ],
        vault.id,
      );
      await core.checkSentences({
        requestId: randomUUID(),
        mindId: note.mind.id,
        action: "check-against-documents",
        from: { blockId, offset: 0 },
        to: { blockId, offset: sentence.length },
        allDocuments: true,
      });
      expect(calls.length).toBeGreaterThan(0);
      expect(JSON.stringify(calls)).toContain(secret.name);
      expect(JSON.stringify(calls)).toContain("Figure 987654.");
    } finally {
      await core.close();
    }
  });

  it.each([
    ["connected", false],
    ["app", false],
    ["connected", true],
    ["app", true],
  ] as const)(
    "keeps a deleted walled Citation out of the %s check, permanently deleted: %s",
    async (route, permanently) => {
      const calls: ModelCall[] = [];
      const { core, pairing, secret, open, writeNote, runAs, wallSecret } = await createAgentWorld(
        "en",
        true,
        calls,
      );
      try {
        const citation = async (doc: Document, quote: string) => ({
          type: CITATION_NODE,
          attrs: {
            ...(await core.citeSelection({
              documentId: doc.id,
              parts: [{ unit: 1, text: quote }],
            })),
            documentId: doc.id,
            documentName: doc.name,
            quote,
            check: "found",
          },
        });
        const blockId = randomUUID();
        const sentence = "The public berth holds 12 ships.";
        const note = await writeNote("Deleted citation", [
          {
            type: "paragraph",
            attrs: { id: blockId },
            content: [
              text(sentence),
              await citation(secret, "Figure 987654."),
              await citation(open, "Public berth holds 12 ships."),
            ],
          },
        ]);
        await wallSecret();
        await core.deleteDocument(secret.id);
        if (permanently) await core.deletePermanently([{ kind: "document", id: secret.id }]);
        if (route === "connected") {
          await runAs(pairing.id, note.mind.id, async (agent) => {
            const response = await agent.callTool({
              name: "check_mind_yourself",
              arguments: { mindId: note.mind.id },
            });
            expect(givenSentences(response)).toContain(sentence);
            expect(JSON.stringify(response)).not.toContain(secret.name);
            expect(JSON.stringify(response)).not.toContain("Figure 987654.");
          });
        } else {
          await core.checkSentences({
            requestId: randomUUID(),
            mindId: note.mind.id,
            action: "check-against-documents",
            from: { blockId, offset: 0 },
            to: { blockId, offset: sentence.length },
          });
          expect(calls.length).toBeGreaterThan(0);
          expect(JSON.stringify(calls)).not.toContain(secret.name);
          expect(JSON.stringify(calls)).not.toContain("Figure 987654.");
        }
      } finally {
        await core.close();
      }
    },
  );
  it("matches the app check when every Citation is walled, even if an open Document supports the words", async () => {
    const { core, pairing, secret, writeNote, runAs, wallSecret } = await createAgentWorld("en");
    try {
      const selected = await core.citeSelection({
        documentId: secret.id,
        parts: [{ unit: 1, text: "Figure 987654." }],
      });
      const cited = {
        type: CITATION_NODE,
        attrs: {
          ...selected,
          documentId: secret.id,
          documentName: secret.name,
          quote: "Figure 987654.",
          check: "found",
        },
      };
      const blockId = randomUUID();
      const sentence = "Public berth holds 12 ships.";
      const content = [
        { type: "paragraph", attrs: { id: blockId }, content: [text(sentence), cited] },
        paragraph(text("An unrelated berth holds 7 ships.")),
      ];
      const agentNote = await writeNote("Connected check", content);
      const vault = await wallSecret();
      await runAs(pairing.id, agentNote.mind.id, async (agent) => {
        const result = await agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId: agentNote.mind.id },
        });
        expect(givenSentences(result)).not.toContain(sentence);
      });
      await agentNote.client.settled();
      expect(
        checkedSentences(agentNote.client.blocks).map(({ check }) => [check.state, check.reason]),
      ).toContainEqual(["not-checked", "kept-inside"]);
      await core.updateLibraryGroup(vault.id, {
        name: "Vault",
        description: "",
        keepInside: false,
      });
      await runAs(pairing.id, agentNote.mind.id, async (agent) => {
        const result = await agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId: agentNote.mind.id },
        });
        expect(JSON.stringify(result)).toContain(sentence);
      });
      await core.updateLibraryGroup(vault.id, { name: "Vault", description: "", keepInside: true });
      await core.moveToFolder({ mindIds: [agentNote.mind.id], folderId: vault.id });
      const inside = await core.connectAgent({
        name: "Inside",
        client: "claude-code",
        folderIds: [vault.id],
        propose: true,
      });
      await runAs(inside.pairing.id, agentNote.mind.id, async (agent) => {
        const result = await agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId: agentNote.mind.id },
        });
        expect(JSON.stringify(result)).toContain(sentence);
      });
    } finally {
      await core.close();
    }
  });

  it("does not give a walled figure as a unit line for another sentence in its paragraph", async () => {
    const { core, pairing, secret, writeNote, runAs, wallSecret } = await createAgentWorld("en");
    try {
      const openLine = "The harbour holds 12 ships.";
      const note = await writeNote("A shared paragraph", [
        paragraph(
          text("All amounts from "),
          figureFrom(secret, "987,654", 987654, "same-block-figure"),
          text(` are in euros. ${openLine}`),
        ),
      ]);
      await wallSecret();
      await runAs(pairing.id, note.mind.id, async (agent) => {
        const response = JSON.stringify(
          await agent.callTool({
            name: "check_mind_yourself",
            arguments: { mindId: note.mind.id },
          }),
        );
        expect(response).toContain(openLine);
        expect(response).not.toContain("987,654");
        expect(response).not.toContain(secret.name);
        expect(response).not.toContain("All amounts from");
      });
    } finally {
      await core.close();
    }
  });

  it("gives a readable sentence the unit line that cites a kept-inside Document", async () => {
    const { core, pairing, secret, open, writeNote, runAs, wallSecret } =
      await createAgentWorld("en");
    try {
      const selected = await core.citeSelection({
        documentId: secret.id,
        parts: [{ unit: 1, text: "Figure 987654." }],
      });
      const readable = await core.citeSelection({
        documentId: open.id,
        parts: [{ unit: 1, text: "Public berth holds 12 ships." }],
      });
      const unitLine = "All amounts are in thousands of euros.";
      const line = "Revenue was 1,200.";
      const cite = (attrs: typeof selected, doc: Document, quote: string) => ({
        type: CITATION_NODE,
        attrs: { ...attrs, documentId: doc.id, documentName: doc.name, quote, check: "found" },
      });
      const note = await writeNote("Units", [
        paragraph(text(unitLine), cite(selected, secret, "Figure 987654.")),
        paragraph(text(line), cite(readable, open, "Public berth holds 12 ships.")),
      ]);
      await wallSecret();
      await runAs(pairing.id, note.mind.id, async (agent) => {
        const response = (await agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId: note.mind.id },
        })) as { structuredContent: { sentences: unknown[]; frames?: unknown[] } };
        const task = JSON.stringify(response.structuredContent);
        expect(JSON.stringify(response.structuredContent.sentences)).toContain(line);
        expect(JSON.stringify(response.structuredContent.sentences)).not.toContain(unitLine);
        expect(JSON.stringify(response.structuredContent.frames ?? [])).toContain(unitLine);
        expect(task).not.toContain(secret.name);
        expect(task).not.toContain("Vault");
        expect(task).not.toContain("Figure 987654.");
      });
    } finally {
      await core.close();
    }
  });

  it("names the user's sentence and its kept-inside reason in the connected check record", async () => {
    const { core, pairing, secret, writeNote, runAs, wallSecret } = await createAgentWorld("en");
    try {
      const selected = await core.citeSelection({
        documentId: secret.id,
        parts: [{ unit: 1, text: "Figure 987654." }],
      });
      const sentence = "The funding was approved.";
      const note = await writeNote("Record", [
        paragraph(text(sentence), {
          type: CITATION_NODE,
          attrs: {
            ...selected,
            documentId: secret.id,
            documentName: secret.name,
            quote: "Figure 987654.",
            check: "found",
          },
        }),
      ]);
      await wallSecret();
      await runAs(pairing.id, note.mind.id, async (agent) => {
        const response = (await agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId: note.mind.id },
        })) as { structuredContent: { sentences: unknown[]; checked: unknown } };
        expect(JSON.stringify(response.structuredContent.sentences)).not.toContain(sentence);
        const record = JSON.stringify(response.structuredContent.checked);
        expect(record).toContain(sentence);
        expect(record.toLowerCase()).toContain("kept inside");
        expect(record).not.toContain(secret.name);
        expect(record).not.toContain("Figure 987654.");
      });
    } finally {
      await core.close();
    }
  });

  it("the app check also settles an all-walled Citation before searching an open supporting Document", async () => {
    const { core, secret, writeNote, wallSecret } = await createAgentWorld("en", true);
    try {
      const selected = await core.citeSelection({
        documentId: secret.id,
        parts: [{ unit: 1, text: "Figure 987654." }],
      });
      const blockId = randomUUID();
      const sentence = "Public berth holds 12 ships.";
      const note = await writeNote("App check", [
        {
          type: "paragraph",
          attrs: { id: blockId },
          content: [
            text(sentence),
            {
              type: CITATION_NODE,
              attrs: {
                ...selected,
                documentId: secret.id,
                documentName: secret.name,
                quote: "Figure 987654.",
                check: "found",
              },
            },
          ],
        },
      ]);
      await wallSecret();
      await core.checkSentences({
        requestId: randomUUID(),
        mindId: note.mind.id,
        action: "check-against-documents",
        from: { blockId, offset: 0 },
        to: { blockId, offset: sentence.length },
      });
      await note.client.settled();
      expect(
        checkedSentences(note.client.blocks).map(({ check }) => [check.state, check.reason]),
      ).toContainEqual(["not-checked", "kept-inside"]);
    } finally {
      await core.close();
    }
  });

  it.each(["supported", "contradicted"] as const)(
    "keeps an open verdict with a walled Citation (%s)",
    async (verdict) => {
      const { core, secret, open, writeNote, wallSecret } = await createAgentWorld("en");
      try {
        const citation = async (doc: Document, quote: string) => {
          const found = await core.citeSelection({
            documentId: doc.id,
            parts: [{ unit: 1, text: quote }],
          });
          return {
            type: CITATION_NODE,
            attrs: { ...found, documentId: doc.id, documentName: doc.name, quote, check: "found" },
          };
        };
        const note = await writeNote("Mixed citations", [
          paragraph(
            text("The berth holds 12 ships."),
            await citation(secret, "Figure 987654."),
            await citation(open, "Public berth holds 12 ships."),
          ),
        ]);
        await wallSecret();
        const connected = await core.connectAgent({
          name: "Mixed Checker",
          folderIds: [ALL_SHARED_ID],
          propose: true,
        });
        const agent = await connectLegacyAgent(connected.launch);
        try {
          await core.askAgent({
            pairingId: connected.pairing.id,
            mindId: note.mind.id,
            ask: { kind: "check" },
          });
          const result = <T>(value: unknown): T => {
            const reply = value as {
              isError?: boolean;
              structuredContent?: T;
              content?: { text?: string }[];
            };
            expect(reply.isError, reply.content?.[0]?.text).not.toBe(true);
            return reply.structuredContent ?? JSON.parse(reply.content?.[0]?.text ?? "{}");
          };
          const response = result<{ task: string; sentences: { n: number; text: string }[] }>(
            await agent.callTool({
              name: "check_mind_yourself",
              arguments: { mindId: note.mind.id },
            }),
          );
          expect(JSON.stringify(response)).toContain("The berth holds 12 ships.");
          expect(JSON.stringify(response)).not.toContain("Figure 987654.");
          expect(JSON.stringify(response)).not.toContain(secret.name);
          const search = result<{ passages: { passageId: string; document: string }[] }>(
            await agent.callTool({
              name: "search",
              arguments: { query: "Public berth holds 12 ships" },
            }),
          );
          const found = search.passages[0];
          expect(found).toBeDefined();
          if (!found) throw new Error("The open Document was not found.");
          const cite = result<{ citations: { cite: string }[] }>(
            await agent.callTool({
              name: "cite",
              arguments: {
                citations: [{ passageId: found.passageId, quote: "Public berth holds 12 ships." }],
              },
            }),
          );
          const cited = cite.citations[0]?.cite;
          const first = response.sentences[0];
          if (!first || !cited) throw new Error("Missing check sentence or Citation.");
          result(
            await agent.callTool({
              name: "report_check",
              arguments: {
                mindId: note.mind.id,
                task: response.task,
                results: [
                  {
                    n: first.n,
                    verdict,
                    cites: [cited],
                    explanation: "The open source says this.",
                  },
                ],
              },
            }),
          );
        } finally {
          await agent.close?.();
        }
        await note.client.settled();
        expect(
          checkedSentences(note.client.blocks).map(({ check }) => [
            check.state,
            check.evidence?.documentId,
          ]),
        ).toContainEqual([verdict, open.id]);
      } finally {
        await core.close();
      }
    },
  );

  it("does not hand a walled Citation in a table or footnote to the connected check", async () => {
    const { core, pairing, secret, writeNote, runAs, wallSecret } = await createAgentWorld("en");
    try {
      const selected = await core.citeSelection({
        documentId: secret.id,
        parts: [{ unit: 1, text: "Figure 987654." }],
      });
      const citation = () => ({
        type: CITATION_NODE,
        attrs: {
          ...selected,
          documentId: secret.id,
          documentName: secret.name,
          quote: "Figure 987654.",
          check: "found",
        },
      });
      const note = await writeNote("Table and note", [
        {
          type: "table",
          attrs: { id: randomUUID() },
          content: [
            {
              type: "tableRow",
              content: [
                {
                  type: "tableCell",
                  content: [paragraph(text("The inland berth holds 15 ships."), citation())],
                },
              ],
            },
          ],
        },
        paragraph(text("A berth was examined."), {
          type: "footnote",
          attrs: { id: randomUUID() },
          content: [text("The channel holds 27 ships."), citation()],
        }),
        paragraph(text("A public berth holds 12 ships.")),
      ]);
      await wallSecret();
      await runAs(pairing.id, note.mind.id, async (agent) => {
        const result = await agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId: note.mind.id },
        });
        const task = givenSentences(result);
        expect(JSON.stringify(result)).not.toContain(secret.name);
        expect(JSON.stringify(result)).not.toContain("Figure 987654.");
        expect(task).not.toContain("The inland berth holds 15 ships.");
        expect(task).not.toContain("The channel holds 27 ships.");
        expect(task).toContain("A public berth holds 12 ships.");
      });
      await note.client.settled();
      const kept = checkedSentences(note.client.blocks).filter(
        ({ check }) => check.reason === "kept-inside",
      );
      expect(kept).toHaveLength(2);
    } finally {
      await core.close();
    }
  });

  it("keeps a prior result and another check's running mark", async () => {
    const { core, pairing, secret, writeNote, runAs, wallSecret } = await createAgentWorld("en");
    try {
      const selected = await core.citeSelection({
        documentId: secret.id,
        parts: [{ unit: 1, text: "Figure 987654." }],
      });
      const citation = () => ({
        type: CITATION_NODE,
        attrs: {
          ...selected,
          documentId: secret.id,
          documentName: secret.name,
          quote: "Figure 987654.",
          check: "found",
        },
      });
      const check = (
        id: string,
        state: "supported" | "checking",
        sentence: string,
      ): ClaimCheckAttributes => ({
        id,
        request: `request-${id}`,
        action: "check-against-documents",
        providerId: "scripted",
        modelId: "scripted",
        agent: null,
        text: sentence,
        state,
        reason: null,
        detail: null,
        evidence: state === "supported" ? citationFor(secret, "Figure 987654.") : null,
        says: null,
        unsupported: null,
        calculation: null,
        excluded: [],
        citedCaseUnchecked: false,
        citedCaseFound: false,
        versions: [],
        scope: { folderId: null, widened: true },
        checkedAt: "2026-10-12T14:30:00.000Z",
      });
      const prior = check("prior-result", "supported", "The total was 15.");
      const pending = check("other-check", "checking", "The total was 27.");
      const note = await writeNote("Existing marks", [
        paragraph(text(prior.text, [{ type: CLAIM_CHECK_MARK, attrs: prior }]), citation()),
        paragraph(text(pending.text, [{ type: CLAIM_CHECK_MARK, attrs: pending }]), citation()),
        paragraph(text("Public berth holds 12 ships.")),
      ]);
      await wallSecret();
      await runAs(pairing.id, note.mind.id, async (agent) => {
        const task = givenSentences(
          await agent.callTool({
            name: "check_mind_yourself",
            arguments: { mindId: note.mind.id, again: true },
          }),
        );
        expect(task).not.toContain(prior.text);
        expect(task).not.toContain(pending.text);
      });
      await note.client.settled();
      const marks = new Map(
        checkedSentences(note.client.blocks).map(({ check: mark }) => [mark.id, mark]),
      );
      expect(marks.get(prior.id)?.state).toBe("supported");
      expect(marks.get(pending.id)?.state).toBe("checking");
    } finally {
      await core.close();
    }
  });

  it.each([false, true])(
    "sends only the chosen sentence of a left-out paragraph beside kept-inside work, in it: %s",
    async (inside) => {
      const calls: ModelCall[] = [];
      const { core, secret, writeNote, wallSecret } = await createAgentWorld("en", true, calls);
      try {
        const blockId = randomUUID();
        const chosen = "Public berth holds 12 ships.";
        const withheld = chip(secret.id, secret.name);
        const note = await writeNote("Left out", [
          paragraph(text("See "), withheld, text(" for details.")),
          {
            type: "paragraph",
            attrs: { id: blockId, [INCLUDE_IN_CONTEXT_ATTRIBUTE]: false },
            content: [
              text(`${chosen} The private remark stays here.`),
              ...(inside ? [text(" Compare "), withheld, text(" first.")] : []),
            ],
          },
        ]);
        await wallSecret();
        calls.length = 0;
        await core.checkSentences({
          requestId: "left-out-beside-wall",
          mindId: note.mind.id,
          action: "check-against-documents",
          allDocuments: true,
          from: { blockId, offset: 0 },
          to: { blockId, offset: chosen.length },
        });
        const sent = JSON.stringify(calls);
        expect(sent).toContain(chosen);
        expect(sent).not.toContain("private remark");
        expect(sent).not.toContain(secret.name);
      } finally {
        await core.close();
      }
    },
  );

  it("settles only the selected Citation in a single-sentence connected check", async () => {
    let action: ((agent: Agent) => Promise<void>) | undefined;
    let error: unknown;
    const { core } = await setupCoreWithFiles(async (agent) => {
      try {
        await action?.(agent);
      } catch (cause) {
        error = cause;
      }
      return { kind: "finished", reply: "Done." };
    });
    try {
      const sources = await createSourceFolder();
      const [secret] = await addAndProcess(core, [
        await writeSourceFile(sources, "Secret.md", "Figure 987654."),
        await writeSourceFile(sources, "Open.md", "Public berth holds 12 ships."),
      ]);
      if (!secret) throw new Error("missing Document");
      const selected = await core.citeSelection({
        documentId: secret.id,
        parts: [{ unit: 1, text: "Figure 987654." }],
      });
      const citation = () => ({
        type: CITATION_NODE,
        attrs: {
          ...selected,
          documentId: secret.id,
          documentName: secret.name,
          quote: "Figure 987654.",
          check: "found",
        },
      });
      const vault = await core.createLibraryGroup({ name: "Vault", description: "" });
      await core.updateLibraryGroup(vault.id, { name: "Vault", description: "", keepInside: true });
      await core.assignDocumentGroup(secret.id, vault.id);
      const mind = await core.createMind({ title: "Narrow citation" });
      const client = await connectToMind(core, mind.id);
      const first = randomUUID();
      const second = randomUUID();
      writeMind(client, [
        {
          type: "paragraph",
          attrs: { id: first },
          content: [text("The first is 15."), citation()],
        },
        {
          type: "paragraph",
          attrs: { id: second },
          content: [text("The second is 27."), citation()],
        },
      ]);
      await client.settled();
      let pendingId: string | undefined;
      action = async (agent) => {
        pendingId = checkedSentences(client.blocks).find(
          ({ check }) => check.request === "narrow-citation" && check.state === "checking",
        )?.check.id;
        const task = givenSentences(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId: mind.id } }),
        );
        expect(task).not.toContain("The first is 15.");
        expect(task).not.toContain("The second is 27.");
      };
      await core.checkSentences({
        requestId: "narrow-citation",
        mindId: mind.id,
        action: "check-against-documents",
        from: { blockId: first, offset: 0 },
        to: { blockId: first, offset: 15 },
      });
      if (error) throw error;
      await client.settled();
      const marks = checkedSentences(client.blocks);
      expect(pendingId).toBeDefined();
      expect(marks).toHaveLength(1);
      expect(marks[0]?.check).toMatchObject({
        id: pendingId,
        state: "not-checked",
        reason: "kept-inside",
        detail: "Vault",
      });
    } finally {
      await core.close();
    }
  });

  const withNoReadableDocument = async (language: "en" | "zh-CN") => {
    const world = await createAgentWorld(language);
    const { core, secret, open, writeNote, wallSecret } = world;
    const selected = await core.citeSelection({
      documentId: secret.id,
      parts: [{ unit: 1, text: "Figure 987654." }],
    });
    const blockId = randomUUID();
    const note = await writeNote("Only walled", [
      {
        type: "paragraph",
        attrs: { id: blockId },
        content: [
          text("The value is 987654."),
          {
            type: CITATION_NODE,
            attrs: {
              ...selected,
              documentId: secret.id,
              documentName: secret.name,
              quote: "Figure 987654.",
              check: "found",
            },
          },
        ],
      },
    ]);
    await wallSecret();
    await core.deleteDocument(open.id);
    return { ...world, note, blockId };
  };

  it.each(["en", "zh-CN"] as const)(
    "the app check says no Documents and makes no mark when none is readable (%s)",
    async (language) => {
      const { core, note, blockId } = await withNoReadableDocument(language);
      try {
        const result = await core.checkSentences({
          requestId: randomUUID(),
          mindId: note.mind.id,
          action: "check-against-documents",
          from: { blockId, offset: 0 },
          to: { blockId, offset: 20 },
        });
        expect(result.kind).toBe("no-documents");
        await note.client.settled();
        expect(checkedSentences(note.client.blocks)).toEqual([]);
      } finally {
        await core.close();
      }
    },
  );

  it.each(["en", "zh-CN"] as const)(
    "the connected check says no Documents and makes no mark when none is readable (%s)",
    async (language) => {
      const { core, pairing, note, runAs } = await withNoReadableDocument(language);
      try {
        await runAs(pairing.id, note.mind.id, async (agent) => {
          const result = (await agent.callTool({
            name: "check_mind_yourself",
            arguments: { mindId: note.mind.id },
          })) as { isError?: boolean };
          expect(result.isError).toBe(true);
          expect(JSON.stringify(result)).not.toContain("The value is 987654.");
          expect(JSON.stringify(result)).toContain(
            language === "en"
              ? "There are no Documents to check this note against yet. The User can add some in IncarnaMind."
              : "还没有可用来核对这篇笔记的文档。用户可以在 IncarnaMind 中添加。",
          );
        });
        await note.client.settled();
        expect(checkedSentences(note.client.blocks)).toEqual([]);
      } finally {
        await core.close();
      }
    },
  );
});

describe("a Folder wall switched on during a Check", { timeout: 60_000 }, () => {
  it("does not send the quote of a deleted Document once its Folder's wall closes", async () => {
    const claim = "Public berth holds 12 ships.";
    const plans = { [claim]: { verdict: "supported" as const, quote: claim } };
    const calls: ModelCall[] = [];
    const held = Promise.withResolvers<void>();
    const requested = Promise.withResolvers<void>();
    let paused = false;
    const model = scriptedModel(
      (call) => {
        calls.push(call);
        const reply = checkReply(call, plans);
        if (!paused && isCheckRun(call) && !("error" in reply)) {
          paused = true;
          return { ...reply, pause: { after: 0, until: held.promise, reached: requested.resolve } };
        }
        return reply;
      },
      { generate: checkGenerate(plans) },
    );
    const { core, secret, open, writeNote } = await createAgentWorld(
      "en",
      true,
      calls,
      plans,
      model,
    );
    try {
      const vault = await core.createLibraryGroup({ name: "Vault", description: "" });
      await core.assignDocumentGroup(secret.id, vault.id);
      const note = await writeNote("Current", [
        {
          type: "paragraph",
          attrs: { id: randomUUID() },
          content: [
            text(claim),
            { type: CITATION_NODE, attrs: citationFor(open, claim) },
            { type: CITATION_NODE, attrs: citationFor(secret, "Figure 987654.") },
          ],
        },
      ]);
      await core.deleteDocument(secret.id);
      calls.length = 0;
      const run = core.checkMind({ requestId: randomUUID(), mindId: note.mind.id, mode: "all" });
      await requested.promise;
      expect(JSON.stringify(calls)).toContain("987654");
      await core.updateLibraryGroup(vault.id, {
        name: "Vault",
        description: "",
        keepInside: true,
      });
      const after = calls.length;
      held.resolve();
      await run;
      const sent = JSON.stringify(calls.slice(after));
      expect(calls.length).toBeGreaterThan(after);
      expect(sent).toContain(claim);
      expect(sent).not.toContain("Secret Merger Ledger");
      expect(sent).not.toContain("987654");
    } finally {
      held.resolve();
      await core.close();
    }
  });
  it.each(["whole", "selected", "watch"] as const)(
    "does not send a moved Document after the wall closes during a %s check",
    async (route) => {
      const claim = "Public berth holds 12 ships.";
      const plans = { [claim]: { verdict: "supported" as const, quote: claim } };
      const calls: ModelCall[] = [];
      const held = Promise.withResolvers<void>();
      const requested = Promise.withResolvers<void>();
      let paused = false;
      const model = scriptedModel(
        (call) => {
          calls.push(call);
          const reply = checkReply(call, plans);
          if (!paused && isCheckRun(call) && !("error" in reply)) {
            paused = true;
            return {
              ...reply,
              pause: { after: 0, until: held.promise, reached: requested.resolve },
            };
          }
          return reply;
        },
        { generate: checkGenerate(plans) },
      );
      const { core, secret, open, writeNote } = await createAgentWorld(
        "en",
        true,
        calls,
        plans,
        model,
      );
      try {
        await writeFile(secret.path, `${claim} Figure 987654.`);
        await core.reconcileDocuments();
        await waitForProcessing(core, [secret.id]);
        const folder = await core.createLibraryGroup({ name: "Open", description: "" });
        const vault = await core.createLibraryGroup({
          name: "Vault",
          description: "",
          keepInside: true,
        });
        await core.moveToFolder({ documentIds: [secret.id, open.id], folderId: folder.id });
        const sources = await createSourceFolder();
        const [other] = await addAndProcess(core, [
          await writeSourceFile(sources, "Other.md", claim),
        ]);
        if (!other) throw new Error("missing Document");
        await core.assignDocumentGroup(other.id, folder.id);
        const blockId = randomUUID();
        const content = [text(claim), { type: CITATION_NODE, attrs: citationFor(open, claim) }];
        if (route !== "watch")
          content.push({ type: CITATION_NODE, attrs: citationFor(secret, "Figure 987654.") });
        const note = await writeNote(
          "Current",
          [
            heading(2, text("Context "), chip(secret.id, secret.name)),
            { type: "paragraph", attrs: { id: blockId }, content },
          ],
          folder.id,
        );
        const requestId = randomUUID();
        calls.length = 0;
        const run =
          route === "whole"
            ? core.checkMind({ requestId, mindId: note.mind.id, mode: "all" })
            : route === "selected"
              ? core.checkSentences({
                  requestId,
                  mindId: note.mind.id,
                  action: "check-against-documents",
                  from: { blockId, offset: 0 },
                  to: { blockId, offset: claim.length },
                })
              : core.checkContradictions({ requestId, mindId: note.mind.id });
        const began = await Promise.race([
          requested.promise.then(() => true),
          run.then(() => false),
        ]);
        expect(began).toBe(true);
        await core.assignDocumentGroup(secret.id, vault.id);
        const after = calls.length;
        held.resolve();
        await run;
        const sent = JSON.stringify(calls.slice(after));
        expect(calls.length).toBeGreaterThan(after);
        expect(sent).not.toContain("Secret Merger Ledger");
        expect(sent).not.toContain("987654");
      } finally {
        held.resolve();
        await core.close();
      }
    },
  );
});

describe("a wall closing during queued checks", { timeout: 60_000 }, () => {
  it("does not send a walled source when rechecking an Answer asked from an open Note", async () => {
    const sent: string[] = [];
    const model = scriptedModel((call) => checkReply(call, {}), {
      generate: (call) => {
        if (call.question !== "sentence-batch") return checkGenerate({})(call);
        sent.push(call.prompt);
        return {
          text: JSON.stringify({
            sentences: [...call.prompt.matchAll(/<sentence number="(\d+)">/g)].map((m) => ({
              number: Number(m[1]),
              kind: "fact",
              verdict: "supported",
              roles: "same",
              time: "same",
              quoted: "states",
              says: "The figure is stated.",
            })),
          }),
        };
      },
    });
    const { core, dataDir } = await setupCoreWithFiles(
      async () => ({ kind: "finished", reply: "Done." }),
      { checkModel: model },
    );
    try {
      const dir = await createSourceFolder();
      const [secret, open] = await addAndProcess(core, [
        await writeSourceFile(dir, "Private Ledger.md", "Private value 987654."),
        await writeSourceFile(dir, "Open Plan.md", "Public value 12."),
      ]);
      if (!secret || !open) throw new Error("Documents missing");
      const citations = await Promise.all(
        [secret, open].map(async (doc, index) => ({
          ...(await core.citeSelection({
            documentId: doc.id,
            parts: [{ unit: 1, text: index ? "Public value 12." : "Private value 987654." }],
          })),
          documentId: doc.id,
          documentName: doc.name,
          marker: index + 1,
          check: "not-checked",
          checkReason: null,
        })),
      );
      const provider = (await core.listChatProviders())[0];
      if (!provider) throw new Error("Scripted model missing");
      const note = await core.createMind({ title: "Outside" });
      const db = openDatabase(join(dataDir, DATABASE_FILE));
      const at = "2026-10-01T00:00:00.000Z";
      try {
        db.run(
          "INSERT INTO conversations (id, auto_title, created_at, updated_at) VALUES (?, ?, ?, ?)",
          ["c-live-wall", "Question", at, at],
        );
        db.run(
          "INSERT INTO conversation_messages (id, conversation_id, position, kind, text, asked_from_mind_id, folder_asked_in, status, created_at, updated_at) VALUES (?, ?, 0, 'question', ?, ?, '', NULL, ?, ?)",
          ["q-live-wall", "c-live-wall", "Question", note.id, at, at],
        );
        db.run(
          "INSERT INTO conversation_messages (id, conversation_id, position, kind, question_id, text, citations, provider_id, model_id, status, created_at, updated_at) VALUES (?, ?, 1, 'answer', ?, ?, ?, ?, ?, 'done', ?, ?)",
          [
            "a-live-wall",
            "c-live-wall",
            "q-live-wall",
            Array.from({ length: 80 }, (_, i) => `The report lists item ${i + 1}.[^1][^2]`).join(
              "\n\n",
            ),
            JSON.stringify(citations),
            provider.id,
            "local-model",
            at,
            at,
          ],
        );
      } finally {
        db.close();
      }
      const vault = await core.createLibraryGroup({ name: "Vault", description: "" });
      await core.assignDocumentGroup(secret.id, vault.id);
      await core.updateLibraryGroup(vault.id, { name: "Vault", description: "", keepInside: true });
      await core.checkAnswerAgain({ conversationId: "c-live-wall", answerId: "a-live-wall" });
      expect(sent.length).toBeGreaterThan(0);
      expect(JSON.stringify(sent)).not.toContain(secret.name);
      expect(JSON.stringify(sent)).not.toContain("987654");
    } finally {
      await core.close();
    }
  });

  it("settles later sentences that only cite the newly walled Document", async () => {
    const first = "Public berth holds 12 ships.";
    const later = Array.from({ length: 18 }, (_, at) => `Storage unit ${at + 1} holds parts.`);
    const plans = Object.fromEntries(
      [first, ...later].map((claim) => [claim, { verdict: "own view" as const }]),
    );
    const calls: ModelCall[] = [];
    const held = Promise.withResolvers<void>();
    const requested = Promise.withResolvers<void>();
    let flipped = false;
    const model = scriptedModel(
      (call) => {
        calls.push(call);
        const reply = checkReply(call, plans);
        if (!flipped && isCheckRun(call) && !("error" in reply)) {
          return { ...reply, pause: { after: 0, until: held.promise, reached: requested.resolve } };
        }
        return reply;
      },
      { generate: checkGenerate(plans) },
    );
    const { core, secret, open, writeNote } = await createAgentWorld(
      "en",
      true,
      calls,
      plans,
      model,
    );
    try {
      const vault = await core.createLibraryGroup({ name: "Vault", description: "" });
      await core.assignDocumentGroup(secret.id, vault.id);
      const note = await writeNote("Queue", [
        paragraph(text(first), { type: CITATION_NODE, attrs: citationFor(open, first) }),
        ...later.map((claim) =>
          paragraph(text(claim), {
            type: CITATION_NODE,
            attrs: citationFor(secret, "Figure 987654."),
          }),
        ),
      ]);
      calls.length = 0;
      const run = core.checkMind({
        requestId: randomUUID(),
        mindId: note.mind.id,
        mode: "all",
        allDocuments: true,
      });
      const began = await Promise.race([requested.promise.then(() => true), run.then(() => false)]);
      expect(began).toBe(true);
      await core.updateLibraryGroup(vault.id, { name: "Vault", description: "", keepInside: true });
      flipped = true;
      const after = calls.length;
      held.resolve();
      await run;
      await note.client.settled();
      const checks = checkedSentences(note.client.blocks);
      expect(checks.filter(({ check }) => check.reason === "kept-inside").length).toBeGreaterThan(
        0,
      );
      expect(JSON.stringify(calls.slice(after))).not.toContain(secret.name);
      expect(JSON.stringify(calls.slice(after))).not.toContain("987654");
    } finally {
      held.resolve();
      await core.close();
    }
  });

  it("keeps an answer already in flight when its source becomes kept inside", async () => {
    const claim = "The berth holds 12 ships.";
    const held = Promise.withResolvers<void>();
    const requested = Promise.withResolvers<void>();
    const calls: ModelCall[] = [];
    const plans = { [claim]: { verdict: "own view" as const } };
    const model = scriptedModel(
      (call) => {
        calls.push(call);
        if (isCheckRun(call))
          return {
            text: "Verdict: own view\nEvidence: []",
            pause: { after: 0, until: held.promise, reached: requested.resolve },
          };
        return checkReply(call, plans);
      },
      { generate: checkGenerate(plans) },
    );
    const { core, secret, writeNote } = await createAgentWorld("en", true, calls, plans, model);
    try {
      const vault = await core.createLibraryGroup({ name: "Vault", description: "" });
      await core.assignDocumentGroup(secret.id, vault.id);
      const selected = await core.citeSelection({
        documentId: secret.id,
        parts: [{ unit: 1, text: "Figure 987654." }],
      });
      const note = await writeNote("Already answered", [
        paragraph(text(claim), {
          type: CITATION_NODE,
          attrs: {
            ...selected,
            documentId: secret.id,
            documentName: secret.name,
            quote: "Figure 987654.",
            check: "found",
          },
        }),
      ]);
      calls.length = 0;
      const run = core.checkMind({
        requestId: randomUUID(),
        mindId: note.mind.id,
        mode: "all",
        allDocuments: true,
      });
      const began = await Promise.race([requested.promise.then(() => true), run.then(() => false)]);
      expect(began).toBe(true);
      await core.updateLibraryGroup(vault.id, { name: "Vault", description: "", keepInside: true });
      const after = calls.length;
      held.resolve();
      await run;
      await note.client.settled();
      const checks = checkedSentences(note.client.blocks);
      expect(checks).toHaveLength(1);
      expect(checks[0]?.check.state).toBe("unsupported");
      expect(checks[0]?.check.reason).not.toBe("kept-inside");
      expect(JSON.stringify(calls.slice(after))).not.toContain(secret.name);
      expect(JSON.stringify(calls.slice(after))).not.toContain("987654");
    } finally {
      held.resolve();
      await core.close();
    }
  });
});

describe("a wall closing while Check sorts the Note", { timeout: 60_000 }, () => {
  it.each([
    ["check", false],
    ["check", true],
    ["find", false],
  ] as const)(
    "does not send a newly withheld figure during %s with only one Document: %s",
    async (route, onlyDocument) => {
      const held = Promise.withResolvers<void>();
      const requested = Promise.withResolvers<void>();
      let paused = false;
      const plans = {};
      const model = scriptedModel((call) => checkReply(call, plans), {
        generate: (call) => {
          const reply = checkGenerate(plans)(call);
          if (!paused && call.question === "find-claims" && !("error" in reply)) {
            paused = true;
            requested.resolve();
            return { ...reply, until: held.promise };
          }
          return reply;
        },
      });
      const { core, secret, open, writeNote } = await createAgentWorld(
        "en",
        true,
        [],
        plans,
        model,
      );
      try {
        if (onlyDocument) await core.deleteDocument(open.id);
        const vault = await core.createLibraryGroup({ name: "Vault", description: "" });
        await core.assignDocumentGroup(secret.id, vault.id);
        const note = await writeNote(
          "Sorting",
          Array.from({ length: 30 }, (_, at) =>
            paragraph(
              text(`Report ${at + 1} gives `),
              figureFrom(secret, "987654", 987654),
              text(" as the amount."),
            ),
          ),
        );
        const input = {
          requestId: randomUUID(),
          mindId: note.mind.id,
          mode: "all" as const,
          allDocuments: true,
        };
        const run = route === "find" ? core.findMindClaims(input) : core.checkMind(input);
        const began = await Promise.race([
          requested.promise.then(() => true),
          run.then(() => false),
        ]);
        expect(began).toBe(true);
        await core.updateLibraryGroup(vault.id, {
          name: "Vault",
          description: "",
          keepInside: true,
        });
        const streams = model.doStreamCalls.length;
        const generates = model.doGenerateCalls.length;
        held.resolve();
        const result = await run;
        expect(result.kind).toBe(route === "find" ? "found" : "checked");
        await note.client.settled();
        if (route === "find") {
          expect(
            checkedSentences(note.client.blocks).filter(
              ({ check }) => check.reason === "kept-inside",
            ),
          ).toEqual([]);
          const checked = await core.checkMind({ ...input, requestId: randomUUID() });
          expect(checked.kind).toBe("checked");
          await note.client.settled();
        }
        const sent = JSON.stringify([
          ...model.doStreamCalls.slice(streams).map((call) => call.prompt),
          ...model.doGenerateCalls.slice(generates).map((call) => call.prompt),
        ]);
        expect(sent).not.toContain("987654");
        expect(
          checkedSentences(note.client.blocks).filter(({ check }) => check.reason === "kept-inside")
            .length,
        ).toBeGreaterThan(0);
      } finally {
        held.resolve();
        await core.close();
      }
    },
  );
});
