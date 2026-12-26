/**
 * Wall gating for exported files (Word, patched Word, PDF, HTML, Markdown, share page, source
 * pack), check records (CSV and PDF), check_mind_yourself, and list_minds / read_mind titles.
 */
import { randomUUID } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vitest";
import type { Pictures } from "../../src/core/adapters";
import { checkedSentences } from "../../src/core/answers/checks/sentences";
import {
  ALL_SHARED_ID,
  CHART_NODE,
  CITATION_NODE,
  DOCUMENT_CHIP_NODE,
  type Document,
} from "../../src/core/api";
import { calculatedFigureNode } from "../../src/shared/calculatedFigures";
import { FORMULA_VERSION } from "../../src/shared/formula";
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
  const started = await setupCoreWithFiles(async (agent) => {
    const run = nextAction;
    nextAction = null;
    if (run) {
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
    nextAction = action;
    await waitTurnEnded(
      core,
      await core.askInNote({ mindId, words: "Inspect", pairingId }),
      events,
    );
    if (actionError !== null) {
      const error = actionError;
      actionError = null;
      throw error;
    }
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
      } finally {
        core.close();
      }
    },
  );
});
