/**
 * Wall gating for exported files (Word, patched Word, PDF, HTML, Markdown, share page, source
 * pack), check records (CSV and PDF), check_mind_yourself, and list_minds / read_mind titles.
 */
import { randomUUID } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import type { JSONContent } from "@tiptap/core";
import { getSchema } from "@tiptap/core";
import { Slice } from "@tiptap/pm/model";
import { describe, expect, it } from "vitest";
import type { Pictures } from "../../src/core/adapters";
import { checkedSentences } from "../../src/core/answers/checks/sentences";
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
  type RetainedFigureAnalysis,
} from "../../src/core/api";
import { readRecord } from "../../src/core/checkRecord/read";
import { createWallGate } from "../../src/core/checkRecord/wallGate";
import { replaceWalledCharts, withholdWalledTextFigures } from "../../src/core/exports/chartWall";
import { readBlocks } from "../../src/core/mindText";
import { sanitizeCopiedSlice } from "../../src/renderer/src/editor/copySanitizer";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { calculatedFigureNode } from "../../src/shared/calculatedFigures";
import { installFigureRuns } from "../../src/shared/figureRuns";
import { FORMULA_VERSION } from "../../src/shared/formula";
import { translate } from "../../src/shared/i18n";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { type Agent, setupCoreWithFiles, waitTurnEnded } from "../helpers/conversationFiles";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { checkWellFormed, unzip } from "../helpers/docx";
import { connectToMind } from "../helpers/mindClient";
import { readMind, writeMind } from "../helpers/minds";
import { fakePrinter } from "../helpers/printer";
import { paragraph as docxParagraph, wordFile } from "../helpers/word";
import { importWordBytes } from "../helpers/wordMinds";

const decode = (data: Uint8Array) => new TextDecoder().decode(data);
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

async function createAgentWorld(language: "en" | "zh-CN") {
  let nextAction: ((agent: Agent) => Promise<void>) | null = null;
  let actionError: unknown = null;
  let actionRan = false;
  const started = await setupCoreWithFiles(async (agent) => {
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
          const task = JSON.stringify(
            await agent.callTool({
              name: "check_mind_yourself",
              arguments: { mindId: openNote.mind.id },
            }),
          );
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
          const task = JSON.stringify(
            await agent.callTool({
              name: "check_mind_yourself",
              arguments: { mindId: insideNote.mind.id },
            }),
          );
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
          const task = JSON.stringify(
            await agent.callTool({
              name: "check_mind_yourself",
              arguments: { mindId: walledNote.mind.id },
            }),
          );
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
