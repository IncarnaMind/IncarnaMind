/**
 * A Note's copy for the connected AI withholds comparison row names, chart values and calculated
 * figures of Documents kept inside a Folder outside the Note, while leaving them whole when no
 * wall stands between the Note and those Documents.
 */
import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vitest";
import {
  CALCULATED_FIGURE_NODE,
  CHART_NODE,
  CITATION_NODE,
  COMPARISON_CELL_NODE,
  COMPARISON_ROW_NODE,
  COMPARISON_TABLE_NODE,
  type Document,
} from "../../src/core/api";
import { createWallGate } from "../../src/core/checkRecord/wallGate";
import { editWallReader } from "../../src/core/edits/wall";
import { calculatedFigureNode } from "../../src/shared/calculatedFigures";
import { FORMULA_VERSION } from "../../src/shared/formula";
import { resultText } from "../helpers/agents";
import { type Agent, setupCoreWithFiles, waitTurnEnded } from "../helpers/conversationFiles";
import { filesUnder } from "../helpers/conversationFilesWorld";
import { createTempDataFolder } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { unzip } from "../helpers/docx";
import { connectToMind } from "../helpers/mindClient";
import { readMind, writeMind } from "../helpers/minds";

const text = (words: string): JSONContent => ({ type: "text", text: words });
const paragraph = (...content: JSONContent[]): JSONContent => ({
  type: "paragraph",
  attrs: { id: randomUUID() },
  content,
});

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

async function createWorld(language: "en" | "zh-CN") {
  const asked: { prompt: string; files: ReadonlyMap<string, string> }[] = [];
  let nextAction: ((agent: Agent) => Promise<void>) | null = null;
  const started = await setupCoreWithFiles(async (agent, request, folder) => {
    const prompt = request.deliverPrompt ? request.deliverPrompt() : request.prompt;
    asked.push({ prompt, files: await filesUnder(folder, folder) });
    const run = nextAction;
    nextAction = null;
    if (run) await run(agent);
    return { kind: "finished", reply: "Done." };
  });
  const { core, pairing, events } = started;
  await core.updateSettings({ user: { language } });
  const sources = await createSourceFolder();
  const [secret, open] = await addAndProcess(core, [
    await writeSourceFile(sources, "Secret Merger Ledger.md", "Figure 987654."),
    await writeSourceFile(sources, "Berth Plan.md", "Figure 12345."),
  ]);
  if (!secret || !open) throw new Error("missing Documents");

  const writeNote = async (title: string, content: JSONContent[], folderId?: string) => {
    const mind = await core.createMind({ title, ...(folderId ? { folderId } : {}) });
    const client = await connectToMind(core, mind.id);
    writeMind(client, content);
    await client.settled();
    return { mind, client };
  };

  const askWith = async (
    pairingId: string,
    mindId: string,
    words: string,
    action?: (agent: Agent) => Promise<void>,
  ) => {
    nextAction = action ?? null;
    await waitTurnEnded(core, await core.askInNote({ mindId, words, pairingId }), events);
    const last = asked.at(-1);
    if (!last) throw new Error("request did not reach program");
    return last;
  };

  const ask = (mindId: string, words: string, action?: (agent: Agent) => Promise<void>) =>
    askWith(pairing.id, mindId, words, action);

  const askInside = async (
    vaultId: string,
    mindId: string,
    words: string,
    action?: (agent: Agent) => Promise<void>,
  ) => {
    const insidePairing = await core.connectAgent({
      name: `Vault-${vaultId.slice(0, 6)}`,
      client: "claude-code",
      folderIds: [vaultId],
      propose: true,
    });
    return askWith(insidePairing.pairing.id, mindId, words, action);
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

  return { core, secret, open, writeNote, ask, askInside, wallSecret };
}

function findNoteFile(files: ReadonlyMap<string, string>, title: string): string {
  const path = [...files.keys()].find((each) => each.includes(title));
  if (!path) throw new Error(`Missing note copy for ${title} in ${[...files.keys()].join(", ")}`);
  return files.get(path) ?? "";
}

function collectFigures(node: JSONContent): JSONContent[] {
  const out: JSONContent[] = [];
  if (node.type === CALCULATED_FIGURE_NODE) out.push(node);
  for (const child of node.content ?? []) out.push(...collectFigures(child));
  return out;
}

describe("AI copy withholds kept-inside comparison names, chart values and named figures", {
  timeout: 60_000,
}, () => {
  it.each([
    { language: "en" as const, kept: "Kept inside Vault", docHeader: "Document" },
    { language: "zh-CN" as const, kept: "仅在“Vault”内使用", docHeader: "文档" },
  ])(
    "withholds comparison row names for kept-inside Documents and localizes the Document header ($language)",
    async ({ language, kept, docHeader }) => {
      const world = await createWorld(language);
      const { core, secret, open, writeNote, ask, askInside, wallSecret } = world;
      try {
        const q1 = randomUUID();
        const comparison: JSONContent = {
          type: COMPARISON_TABLE_NODE,
          attrs: {
            id: randomUUID(),
            title: "Deal Comparison",
            questions: [{ id: q1, text: "Summary", name: "Summary" }],
          },
          content: [
            {
              type: "comparisonRow",
              attrs: { documentId: secret.id, documentName: secret.name },
              content: [
                {
                  type: "comparisonCell",
                  attrs: { questionId: q1, status: "done" },
                  content: [
                    paragraph(text("Written note prose "), {
                      type: CITATION_NODE,
                      attrs: citationFor(secret, "Figure 987654."),
                    }),
                  ],
                },
              ],
            },
            {
              type: "comparisonRow",
              attrs: { documentId: open.id, documentName: open.name },
              content: [
                {
                  type: "comparisonCell",
                  attrs: { questionId: q1, status: "done" },
                  content: [
                    paragraph(text("Open note prose "), {
                      type: CITATION_NODE,
                      attrs: citationFor(open, "Figure 12345."),
                    }),
                  ],
                },
              ],
            },
          ],
        };

        const target = await writeNote("Comparison Note", [comparison]);
        const other = await writeNote("Ask From", [paragraph(text("Check notes."))]);

        // Wall off: both row names appear and the header is in the User's language.
        const openCopy = findNoteFile(
          (await ask(other.mind.id, "Read Comparison Note")).files,
          "Comparison Note",
        );
        expect(openCopy).toContain(`| ${docHeader} | Summary |`);
        expect(openCopy).toContain("Secret Merger Ledger");
        expect(openCopy).toContain("Berth Plan");

        // Wall on, Note outside Vault: kept-inside row name and answers are withheld, open row stays.
        const vault = await wallSecret();
        const walledCopy = findNoteFile(
          (await ask(other.mind.id, "Read Comparison Note again")).files,
          "Comparison Note",
        );
        expect(walledCopy).toContain(`| ${docHeader} | Summary |`);
        expect(walledCopy).not.toContain("Secret Merger Ledger");
        expect(walledCopy).not.toContain("Written note prose");
        expect(walledCopy).toContain(`| ${kept} |  |`);
        expect(walledCopy).toContain("Berth Plan");

        // Plain read_mind outside Vault matches.
        await ask(target.mind.id, "Read comparison plain", async (agent) => {
          const read = (await agent.callTool({
            name: "read_mind",
            arguments: { mindId: target.mind.id },
          })) as { structuredContent: { markdown: string } };
          const md = read.structuredContent.markdown;
          expect(md).toContain(`| ${docHeader} | Summary |`);
          expect(md).not.toContain("Secret Merger Ledger");
          expect(md).not.toContain("Written note prose");
          expect(md).toContain(`| ${kept} |  |`);
          expect(md).toContain("Berth Plan");
        });

        // Wall on, Note inside Vault: nothing withheld.
        await writeNote("Inside Comparison", [comparison], vault.id);
        const insideOther = await writeNote(
          "Inside Ask",
          [paragraph(text("Check inside."))],
          vault.id,
        );
        const insideCopy = findNoteFile(
          (await askInside(vault.id, insideOther.mind.id, "Read Inside Comparison")).files,
          "Inside Comparison",
        );
        expect(insideCopy).toContain("Secret Merger Ledger");
        expect(insideCopy).not.toContain(kept);
      } finally {
        core.close();
      }
    },
  );

  it.each([
    { language: "en" as const, kept: "Kept inside Vault" },
    { language: "zh-CN" as const, kept: "仅在“Vault”内使用" },
  ])(
    "withholds standalone chart values drawn from kept-inside Documents while keeping labels and open series ($language)",
    async ({ language, kept }) => {
      const world = await createWorld(language);
      const { core, secret, open, writeNote, ask, askInside, wallSecret } = world;
      try {
        const secretCite = citationFor(secret, "Figure 987654.");
        const openCite = citationFor(open, "Figure 12345.");
        const fig = figureFrom(secret, "$654,321", 654321, "fig-chart");
        const chart: JSONContent = {
          type: CHART_NODE,
          attrs: {
            id: randomUUID(),
            kind: "bar",
            title: "Harbour Figures Chart",
            drawn: null,
            source: { kind: "figures" },
            data: {
              labelHeading: "Row Label",
              series: ["Primary", "Open Series"],
              cutFrom: null,
              cutRows: [],
              rows: [
                {
                  label: "Single Citation Row",
                  values: [
                    {
                      shown: "$987,654",
                      value: 987654,
                      unit: { kind: "currency", code: "USD" },
                      scale: 1,
                      citation: secretCite,
                      from: { kind: "text", line: 0 },
                    },
                    {
                      shown: "$11,111",
                      value: 11111,
                      unit: { kind: "currency", code: "USD" },
                      scale: 1,
                      citation: openCite,
                      from: { kind: "text", line: 0 },
                    },
                  ],
                },
                {
                  label: "Multi Citations Row",
                  values: [
                    {
                      shown: "$876,543",
                      value: 876543,
                      unit: { kind: "currency", code: "USD" },
                      scale: 1,
                      citation: null,
                      citations: [openCite, secretCite],
                      from: { kind: "text", line: 1 },
                    },
                    {
                      shown: "$22,222",
                      value: 22222,
                      unit: { kind: "currency", code: "USD" },
                      scale: 1,
                      citation: openCite,
                      from: { kind: "text", line: 1 },
                    },
                  ],
                },
                {
                  label: "Inputs Row",
                  values: [
                    {
                      shown: "$765,432",
                      value: 765432,
                      unit: { kind: "currency", code: "USD" },
                      scale: 1,
                      citation: null,
                      inputs: [secretCite],
                      from: { kind: "text", line: 2 },
                    },
                    {
                      shown: "$33,333",
                      value: 33333,
                      unit: { kind: "currency", code: "USD" },
                      scale: 1,
                      citation: openCite,
                      from: { kind: "text", line: 2 },
                    },
                  ],
                },
                {
                  label: "Figure Row",
                  values: [
                    {
                      shown: "$654,321",
                      value: 654321,
                      unit: { kind: "plain" },
                      scale: 1,
                      citation: null,
                      figure: fig.attrs,
                      from: { kind: "text", line: 3 },
                    },
                    {
                      shown: "$44,444",
                      value: 44444,
                      unit: { kind: "currency", code: "USD" },
                      scale: 1,
                      citation: openCite,
                      from: { kind: "text", line: 3 },
                    },
                  ],
                },
                {
                  label: "Open Row",
                  values: [
                    {
                      shown: "$12,345",
                      value: 12345,
                      unit: { kind: "currency", code: "USD" },
                      scale: 1,
                      citation: openCite,
                      from: { kind: "text", line: 4 },
                    },
                    {
                      shown: "$55,555",
                      value: 55555,
                      unit: { kind: "currency", code: "USD" },
                      scale: 1,
                      citation: openCite,
                      from: { kind: "text", line: 4 },
                    },
                  ],
                },
              ],
            },
          },
        };

        await writeNote("Chart Note", [chart]);
        const other = await writeNote("Ask Chart", [paragraph(text("Check chart."))]);

        // Wall off: every value shows.
        const openCopy = findNoteFile(
          (await ask(other.mind.id, "Read Chart Note")).files,
          "Chart Note",
        );
        for (const shown of ["987,654", "876,543", "765,432", "654,321", "12,345"]) {
          expect(openCopy).toContain(shown);
        }

        // Wall on, Note outside Vault: walled values withheld; title, labels, open series stay.
        const vault = await wallSecret();
        const walledCopy = findNoteFile(
          (await ask(other.mind.id, "Read Chart Note again")).files,
          "Chart Note",
        );
        expect(walledCopy).toContain("Harbour Figures Chart");
        for (const label of [
          "Single Citation Row",
          "Multi Citations Row",
          "Inputs Row",
          "Figure Row",
          "Open Row",
        ]) {
          expect(walledCopy).toContain(label);
        }
        for (const secretNum of ["987,654", "876,543", "765,432", "654,321"]) {
          expect(walledCopy).not.toContain(secretNum);
        }
        for (const openNum of ["11,111", "22,222", "33,333", "44,444", "12,345", "55,555"]) {
          expect(walledCopy).toContain(openNum);
        }
        expect(walledCopy).toContain(kept);

        // Wall on, Note inside Vault: nothing withheld.
        await writeNote("Inside Chart", [chart], vault.id);
        const insideOther = await writeNote(
          "Inside Chart Ask",
          [paragraph(text("Check inside chart."))],
          vault.id,
        );
        const insideCopy = findNoteFile(
          (await askInside(vault.id, insideOther.mind.id, "Read Inside Chart")).files,
          "Inside Chart",
        );
        for (const shown of ["987,654", "876,543", "765,432", "654,321", "12,345"]) {
          expect(insideCopy).toContain(shown);
        }
        expect(insideCopy).not.toContain(kept);
      } finally {
        core.close();
      }
    },
  );

  it.each([
    { language: "en" as const, kept: "Kept inside Vault" },
    { language: "zh-CN" as const, kept: "仅在“Vault”内使用" },
  ])(
    "withholds calculated figure shown text in named reads and preserves the stored figure across rewrites ($language)",
    async ({ language, kept }) => {
      const world = await createWorld(language);
      const { core, secret, open, writeNote, ask, askInside, wallSecret } = world;
      try {
        const secretFig = figureFrom(secret, "$987,654", 987654, "fig-secret-named");
        const openFig = figureFrom(open, "$12,345", 12345, "fig-open-named");
        const tableFig = figureFrom(secret, "$456,789", 456789, "fig-table-named");

        const blocks: JSONContent[] = [
          paragraph(text("Agreed deal total is "), secretFig, text(" per clause one.")),
          paragraph(text("Public berth total is "), openFig, text(" per plan.")),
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
                  { type: "tableCell", content: [paragraph(text("Reserve"))] },
                  { type: "tableCell", content: [paragraph(tableFig)] },
                ],
              },
            ],
          },
        ];

        const target = await writeNote("Named Figures", blocks);

        // Wall off: preloaded-note-data shows real numbers.
        const beforeWall = await ask(target.mind.id, "Tidy the first sentence");
        expect(beforeWall.prompt).toContain("[figure:1 $987,654]");
        expect(beforeWall.prompt).toContain("[figure:1 $12,345]");
        expect(beforeWall.prompt).toContain("[figure:1 $456,789]");

        // Wall on, Note outside Vault: withheld in preloaded-note-data and named read_mind.
        const vault = await wallSecret();
        const afterWall = await ask(target.mind.id, "Tidy the first sentence again");
        expect(afterWall.prompt).toContain(`[figure:1 ${kept}]`);
        expect(afterWall.prompt).toContain("[figure:1 $12,345]");
        expect(afterWall.prompt).not.toContain("987,654");
        expect(afterWall.prompt).not.toContain("456,789");

        await ask(target.mind.id, "Rewrite with figure handles", async (agent) => {
          type ToolOut = {
            isError?: boolean;
            structuredContent?: unknown;
            content?: { type: "text"; text: string }[];
          };
          const read1 = (await agent.callTool({
            name: "read_mind",
            arguments: { mindId: target.mind.id, named: true },
          })) as ToolOut;
          const named1 = read1.structuredContent as { version: string; markdown: string };
          expect(named1.markdown).toContain(`[figure:1 ${kept}]`);
          expect(named1.markdown).toContain("[figure:1 $12,345]");
          expect(named1.markdown).not.toContain("987,654");
          expect(named1.markdown).not.toContain("456,789");

          // Wrong shown part is refused without naming the real figure.
          const badShown = (await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: target.mind.id,
              version: named1.version,
              changes: [{ paragraph: "¶1", text: "Agreed deal total is [figure:1 $500] now." }],
            },
          })) as ToolOut;
          expect(badShown.isError).toBe(true);
          expect(resultText(badShown)).not.toContain("987,654");
          expect(resultText(badShown)).toContain(`[figure:1 ${kept}]`);

          // Round trip 1: rewrite paragraph keeping the handle with withheld words.
          const keepWithheld = (await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: target.mind.id,
              version: named1.version,
              changes: [
                {
                  paragraph: "¶1",
                  text: `Confirmed deal total is [figure:1 ${kept}] per clause one.`,
                },
              ],
            },
          })) as ToolOut;
          expect(keepWithheld.isError, resultText(keepWithheld)).not.toBe(true);
          const figsAfter1 = collectFigures(readMind(target.client).toJSON() as JSONContent);
          expect(
            figsAfter1.find((f) => f.attrs?.id === "fig-secret-named")?.attrs?.figure?.shown,
          ).toBe("$987,654");

          // Round trip 2: rewrite paragraph keeping the bare handle [figure:1].
          const read2 = (await agent.callTool({
            name: "read_mind",
            arguments: { mindId: target.mind.id, named: true },
          })) as ToolOut;
          const named2 = read2.structuredContent as { version: string; markdown: string };
          const keepBare = (await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: target.mind.id,
              version: named2.version,
              changes: [
                { paragraph: "¶1", text: "Final deal total is [figure:1] per clause one." },
              ],
            },
          })) as ToolOut;
          expect(keepBare.isError, resultText(keepBare)).not.toBe(true);
          const figsAfter2 = collectFigures(readMind(target.client).toJSON() as JSONContent);
          expect(
            figsAfter2.find((f) => f.attrs?.id === "fig-secret-named")?.attrs?.figure?.shown,
          ).toBe("$987,654");

          // Round trip 3: sending the real number as the shown part is still accepted.
          const read3 = (await agent.callTool({
            name: "read_mind",
            arguments: { mindId: target.mind.id, named: true },
          })) as ToolOut;
          const named3 = read3.structuredContent as { version: string; markdown: string };
          const keepReal = (await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: target.mind.id,
              version: named3.version,
              changes: [
                {
                  paragraph: "¶1",
                  text: "Restated deal total is [figure:1 $987,654] per clause one.",
                },
              ],
            },
          })) as ToolOut;
          expect(keepReal.isError, resultText(keepReal)).not.toBe(true);
          const figsAfter3 = collectFigures(readMind(target.client).toJSON() as JSONContent);
          expect(
            figsAfter3.find((f) => f.attrs?.id === "fig-secret-named")?.attrs?.figure?.shown,
          ).toBe("$987,654");

          // Table cell round trip + wrong shown refusal without leaking 456,789.
          const read4 = (await agent.callTool({
            name: "read_mind",
            arguments: { mindId: target.mind.id, named: true },
          })) as ToolOut;
          const named4 = read4.structuredContent as { version: string; markdown: string };
          const cellMatch = /(¶\d+)\s+\[figure:1 /.exec(
            named4.markdown.slice(named4.markdown.indexOf("Reserve")),
          );
          const cellName = cellMatch?.[1] ?? "";
          expect(cellName).not.toBe("");

          const badCell = (await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: target.mind.id,
              version: named4.version,
              changes: [{ paragraph: cellName, text: "[figure:1 $1]" }],
            },
          })) as ToolOut;
          expect(badCell.isError).toBe(true);
          expect(resultText(badCell)).not.toContain("456,789");

          const goodCell = (await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: target.mind.id,
              version: named4.version,
              changes: [{ paragraph: cellName, text: `Total [figure:1 ${kept}]` }],
            },
          })) as ToolOut;
          expect(goodCell.isError, resultText(goodCell)).not.toBe(true);
          const figsAfter4 = collectFigures(readMind(target.client).toJSON() as JSONContent);
          expect(
            figsAfter4.find((f) => f.attrs?.id === "fig-table-named")?.attrs?.figure?.shown,
          ).toBe("$456,789");

          // Dropping a withheld handle and writing prose never names the real figure in a refusal.
          const read5 = (await agent.callTool({
            name: "read_mind",
            arguments: { mindId: target.mind.id, named: true },
          })) as ToolOut;
          const named5 = read5.structuredContent as { version: string; markdown: string };
          const dropped = (await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: target.mind.id,
              version: named5.version,
              changes: [{ paragraph: "¶1", text: "Estimated total is $987,654." }],
            },
          })) as ToolOut;
          expect(resultText(dropped)).not.toContain("[figure:1 $987,654]");
        });

        // Wall on, Note inside Vault: nothing withheld.
        const inside = await writeNote("Inside Named Figures", blocks, vault.id);
        const insideAsk = await askInside(
          vault.id,
          inside.mind.id,
          "Read inside named",
          async (agent) => {
            const read = (await agent.callTool({
              name: "read_mind",
              arguments: { mindId: inside.mind.id, named: true },
            })) as { structuredContent: { markdown: string } };
            const md = read.structuredContent.markdown;
            expect(md).toContain("[figure:1 $987,654]");
            expect(md).toContain("[figure:1 $456,789]");
            expect(md).not.toContain(kept);
          },
        );
        expect(insideAsk.prompt).toContain("[figure:1 $987,654]");
        expect(insideAsk.prompt).toContain("[figure:1 $456,789]");
        expect(insideAsk.prompt).not.toContain(kept);
      } finally {
        core.close();
      }
    },
  );

  it("withholds walled comparison row answers (including hand-edited cells) across exports, CSV, Excel, source copy, and read_mind", async () => {
    const world = await createWorld("en");
    const { core, secret, open, writeNote, ask, askInside, wallSecret } = world;
    try {
      const output = await createTempDataFolder();
      await core.setOutputLocation(output);
      const tableId = randomUUID();
      const answerSecret = "FALCON-EBITDA-42500000";
      const handEditedSecret = "FALCON-HAND-EDITED-999";
      const blocks: JSONContent[] = [
        {
          type: COMPARISON_TABLE_NODE,
          attrs: {
            id: tableId,
            title: "Deal Comparison",
            questions: [
              { id: "q1", text: "What is EBITDA?" },
              { id: "q2", text: "Notes" },
            ],
          },
          content: [
            {
              type: COMPARISON_ROW_NODE,
              attrs: { documentId: secret.id, documentName: secret.name },
              content: [
                {
                  type: COMPARISON_CELL_NODE,
                  attrs: { questionId: "q1", status: "done" },
                  content: [paragraph(text(`EBITDA is ${answerSecret}.`))],
                },
                {
                  type: COMPARISON_CELL_NODE,
                  attrs: { questionId: "q2", status: "done", edited: true },
                  content: [paragraph(text(`Hand note: ${handEditedSecret}.`))],
                },
              ],
            },
            {
              type: COMPARISON_ROW_NODE,
              attrs: { documentId: open.id, documentName: open.name },
              content: [
                {
                  type: COMPARISON_CELL_NODE,
                  attrs: { questionId: "q1", status: "done" },
                  content: [paragraph(text("Baseline is 100."))],
                },
                {
                  type: COMPARISON_CELL_NODE,
                  attrs: { questionId: "q2", status: "done" },
                  content: [paragraph(text("Open note."))],
                },
              ],
            },
          ],
        },
      ];

      const vault = await wallSecret();
      const target = await writeNote("Comparison Wall Note", blocks);

      const md = new TextDecoder().decode(
        (await core.exportMind(target.mind.id, { format: "markdown" })).data,
      );
      const docxXml = [
        ...unzip((await core.exportMind(target.mind.id, { format: "docx" })).data).values(),
      ]
        .map((buf) => buf.toString("utf8"))
        .join("\n");
      const csvSaved = await core.saveComparisonCsvExport({ mindId: target.mind.id, tableId });
      if (csvSaved.status !== "saved") throw new Error("Expected saved CSV");
      const csv = await readFile(csvSaved.file.path, "utf8");
      const xlsxSaved = await core.saveComparisonExport({ mindId: target.mind.id, tableId });
      if (xlsxSaved.status !== "saved") throw new Error("Expected saved Excel");
      const xlsxXml = [...unzip(await readFile(xlsxSaved.file.path)).values()]
        .map((buf) => buf.toString("utf8"))
        .join("\n");
      const snapshot = await readFile((await core.saveMindAsSource(target.mind.id)).path, "utf8");

      let readPlain = "";
      let readNamed = "";
      await ask(target.mind.id, "Read comparison", async (agent) => {
        readPlain = resultText(
          await agent.callTool({ name: "read_mind", arguments: { mindId: target.mind.id } }),
        );
        readNamed = resultText(
          await agent.callTool({
            name: "read_mind",
            arguments: { mindId: target.mind.id, named: true },
          }),
        );
      });

      for (const surface of [md, docxXml, csv, xlsxXml, snapshot, readPlain, readNamed]) {
        expect(surface).not.toContain(answerSecret);
        expect(surface).not.toContain(handEditedSecret);
        expect(surface).toContain("What is EBITDA?");
        expect(surface).toContain("Baseline is 100.");
      }

      // Inside the kept-inside Folder, nothing is withheld.
      const inside = await writeNote("Inside Comparison Note", blocks, vault.id);
      const insideMd = new TextDecoder().decode(
        (await core.exportMind(inside.mind.id, { format: "markdown" })).data,
      );
      expect(insideMd).toContain(answerSecret);
      expect(insideMd).toContain(handEditedSecret);
      await askInside(vault.id, inside.mind.id, "Read inside comparison", async (agent) => {
        const plain = resultText(
          await agent.callTool({ name: "read_mind", arguments: { mindId: inside.mind.id } }),
        );
        expect(plain).toContain(answerSecret);
        expect(plain).toContain(handEditedSecret);
      });
    } finally {
      core.close();
    }
  });

  it("withholds a calculated figure whose Analysis record is missing in read_mind, source copy, and edits under a wall while sent files keep the number", async () => {
    const world = await createWorld("en");
    const { core, secret, writeNote, ask, askInside, wallSecret } = world;
    try {
      const secretFigure = "987654";
      const missingRunFigure: JSONContent = {
        type: CALCULATED_FIGURE_NODE,
        attrs: {
          id: randomUUID(),
          analysisId: randomUUID(),
          figure: {
            label: "Total",
            formula: "",
            inputs: [],
            value: 987654,
            unit: { kind: "plain" },
            approximate: false,
            shown: secretFigure,
            show: { language: "en", as: null, decimals: null, scale: null },
            literals: [],
            engine: FORMULA_VERSION,
            written: null,
            analysis: { analysis: 1, result: "total" },
          },
        },
      };
      const blocks: JSONContent[] = [paragraph(text("Computed: "), missingRunFigure, text("."))];

      const vault = await wallSecret();
      const target = await writeNote("Missing Analysis Note", blocks);

      // Sent files keep the calculated number (#4059).
      const md = new TextDecoder().decode(
        (await core.exportMind(target.mind.id, { format: "markdown" })).data,
      );
      expect(md).toContain(secretFigure);

      // Source copy, read_mind (plain & named), and editWallReader withhold it under a wall.
      const snapshot = await readFile((await core.saveMindAsSource(target.mind.id)).path, "utf8");
      expect(snapshot).not.toContain(secretFigure);

      let readPlain = "";
      let readNamed = "";
      await ask(target.mind.id, "Read missing analysis", async (agent) => {
        readPlain = resultText(
          await agent.callTool({ name: "read_mind", arguments: { mindId: target.mind.id } }),
        );
        readNamed = resultText(
          await agent.callTool({
            name: "read_mind",
            arguments: { mindId: target.mind.id, named: true },
          }),
        );
      });
      expect(readPlain).not.toContain(secretFigure);
      expect(readNamed).not.toContain(secretFigure);

      const docs = await core.listDocuments();
      const gate = createWallGate({
        documents: docs,
        keptInside: (id) => (id === secret.id ? vault.name : null),
        hasWall: true,
      });
      const reader = editWallReader(gate, "en");
      const figEl = target.client.blocks
        .toArray()
        .flatMap((block) => ("toArray" in block ? block.toArray() : []))
        .find((child) => "nodeName" in child && child.nodeName === CALCULATED_FIGURE_NODE);
      expect(figEl && "nodeName" in figEl ? reader?.(figEl) : null).not.toBeNull();

      // Inside the Folder (no wall), read_mind keeps the figure.
      const inside = await writeNote("Inside Missing Analysis", blocks, vault.id);
      await askInside(vault.id, inside.mind.id, "Read inside missing analysis", async (agent) => {
        const plain = resultText(
          await agent.callTool({ name: "read_mind", arguments: { mindId: inside.mind.id } }),
        );
        expect(plain).toContain(secretFigure);
      });
    } finally {
      core.close();
    }
  });

  it("withholds a deleted-table chart only when it holds a fromAnalysis value, leaving typed charts open across sent files, AI reads, and check records", async () => {
    const world = await createWorld("en");
    const { core, writeNote, ask, wallSecret } = world;
    try {
      await wallSecret();
      const chartOf = (title: string, shown: string, value: number, fromAnalysis: boolean) => ({
        type: CHART_NODE,
        attrs: {
          id: randomUUID(),
          kind: "bar",
          title,
          drawn: null,
          source: { kind: "table", blockId: `deleted-table-${title}` },
          claimCheck: {
            id: randomUUID(),
            request: `req-${title}`,
            action: "check-against-documents",
            state: "supported",
            reason: null,
            detail: null,
            text: `${title}: Q1 ${shown}`,
            evidence: null,
            says: null,
            calculation: null,
            scope: { folderId: null, widened: false },
            versions: [],
            excluded: [],
            checkedAt: "2026-10-12T14:30:00.000Z",
          },
          data: {
            labelHeading: "Metric",
            series: ["Value"],
            cutFrom: null,
            cutRows: [],
            rows: [
              {
                label: "Q1",
                values: [
                  {
                    shown,
                    value,
                    unit: null,
                    scale: null,
                    citation: null,
                    ...(fromAnalysis && { fromAnalysis: true as const }),
                    from: { kind: "cell", row: 1, column: 1 },
                  },
                ],
              },
            ],
          },
        },
      });
      const target = await writeNote("Deleted Table Charts", [
        chartOf("Typed Deleted Chart", "333222", 333222, false),
        chartOf("Analysis Deleted Chart", "777666", 777666, true),
      ]);

      // Sent files (markdown, html): typed chart stays, Analysis chart is withheld.
      for (const format of ["markdown", "html"] as const) {
        const out = new TextDecoder().decode(
          (await core.exportMind(target.mind.id, { format })).data,
        );
        expect(out).toContain("Typed Deleted Chart");
        expect(out).toContain("333222");
        expect(out).not.toContain("Analysis Deleted Chart");
        expect(out).not.toContain("777666");
      }

      // What an AI reads (read_mind plain & named): typed chart stays, Analysis chart is withheld.
      let readPlain = "";
      let readNamed = "";
      await ask(target.mind.id, "Read deleted-table charts", async (agent) => {
        readPlain = resultText(
          await agent.callTool({ name: "read_mind", arguments: { mindId: target.mind.id } }),
        );
        readNamed = resultText(
          await agent.callTool({
            name: "read_mind",
            arguments: { mindId: target.mind.id, named: true },
          }),
        );
      });
      for (const read of [readPlain, readNamed]) {
        expect(read).toContain("Typed Deleted Chart");
        expect(read).toContain("333222");
        expect(read).not.toContain("Analysis Deleted Chart");
        expect(read).not.toContain("777666");
      }

      // Check record (CSV): typed chart stays checkable/listed, Analysis chart is withheld.
      const outDir = await createTempDataFolder();
      await core.setOutputLocation(outDir);
      expect((await core.saveCheckRecord(target.mind.id)).status).toBe("saved");
      const csvName = (await readdir(outDir)).find((f) => f.endsWith(".csv"));
      if (!csvName) throw new Error("Missing CSV check record");
      const csv = await readFile(join(outDir, csvName), "utf8");
      expect(csv).toContain("Typed Deleted Chart");
      expect(csv).not.toContain("Analysis Deleted Chart");
      expect(csv).not.toContain("777666");
    } finally {
      core.close();
    }
  });
});
