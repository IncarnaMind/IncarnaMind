/**
 * Named Note reads and edits for rich inline/block content (#4936):
 * Document chips, inline and floating Word pictures, comparison tables, and standalone charts.
 */
import { randomUUID } from "node:crypto";
import type { JSONContent } from "@tiptap/core";
import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createNoteQuoteGate } from "../../src/core/agents/noteQuoteGate";
import { namedNote } from "../../src/core/agents/proposals";
import {
  ANALYSIS_TABLE_ATTRIBUTE,
  CHART_NODE,
  CITATION_NODE,
  COMPARISON_CELL_NODE,
  COMPARISON_ROW_NODE,
  COMPARISON_TABLE_NODE,
  DOCUMENT_CHIP_NODE,
  FOOTNOTE_NODE,
  MIND_CONTENT_FIELD,
  PICTURE_NODE,
  type RetainedFigureAnalysis,
  WORD_ATOM_NODE,
} from "../../src/core/api";
import { LEGACY_PICTURE_IN_NOTE, PICTURE_IN_NOTE } from "../../src/core/exports/markdownPictures";
import { resolveOwnAiPrompt } from "../../src/core/ownAiPrompt";
import { calculatedFigureNode } from "../../src/shared/calculatedFigures";
import { installFigureRuns } from "../../src/shared/figureRuns";
import { FORMULA_VERSION } from "../../src/shared/formula";
import { decideProposals, pendingProposals } from "../../src/shared/proposals";
import { startAgentsCore } from "../helpers/agents";
import { makeRunner, type RunRequest, structured } from "../helpers/checkInConversation";
import { checkingModel } from "../helpers/checks";
import { setupCoreWithFiles, waitTurnEnded } from "../helpers/conversationFiles";
import { conversationFilesOn } from "../helpers/conversationFilesOn";
import {
  addAndProcess,
  createSourceFolder,
  waitForDocuments,
  writeSourceFile,
} from "../helpers/documents";
import { unzip } from "../helpers/docx";
import { connectToMind } from "../helpers/mindClient";
import { writeMind } from "../helpers/minds";
import { wordFile, paragraph as wordParagraph, run as wordRun } from "../helpers/word";

const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8b8AAAAASUVORK5CYII=",
  "base64",
);
const PNG_DATA_URL = `data:image/png;base64,${PNG_1X1.toString("base64")}`;

const text = (words: string): JSONContent => ({ type: "text", text: words });
const para = (...content: JSONContent[]): JSONContent => ({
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

type ToolErrorResult = { isError?: boolean; content?: { type: string; text?: string }[] };
const asToolResult = (value: unknown): ToolErrorResult => value as ToolErrorResult;

function citationFor(
  doc: { id: string; name: string; contentHash: string },
  quote: string,
  passageId = "",
) {
  return {
    id: randomUUID(),
    passageId,
    documentId: doc.id,
    documentName: doc.name,
    contentHash: doc.contentHash,
    pageFrom: 1,
    pageTo: 1,
    location: null,
    quote,
    check: "found" as const,
    checkReason: null,
  };
}

function figureFrom(
  doc: { id: string; name: string; contentHash: string },
  shown: string,
  value: number,
  id: string,
): JSONContent {
  const digits = String(value);
  return calculatedFigureNode(
    {
      label: "Metric",
      formula: "a",
      inputs: [
        {
          name: "a",
          label: "Value",
          citation: citationFor(doc, `Figure ${digits}.`, "p-fig"),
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

function standaloneChart(
  secret: { id: string; name: string; contentHash: string },
  open: { id: string; name: string; contentHash: string },
  title = "Quarterly Output",
): JSONContent {
  const secretCite = citationFor(secret, "Figure 987654.");
  const openCite = citationFor(open, "Figure 12345.");
  return {
    type: CHART_NODE,
    attrs: {
      id: randomUUID(),
      kind: "bar",
      title,
      drawn: null,
      source: { kind: "figures" },
      data: {
        labelHeading: "Region",
        series: ["Private", "Public"],
        cutFrom: null,
        cutRows: [],
        rows: [
          {
            label: "North",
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
            label: "South",
            values: [
              {
                shown: "$12,345",
                value: 12345,
                unit: { kind: "currency", code: "USD" },
                scale: 1,
                citation: openCite,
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
        ],
      },
    },
  };
}

function comparisonTableNode(
  secret: { id: string; name: string; contentHash: string },
  open: { id: string; name: string; contentHash: string },
): JSONContent {
  const q1 = randomUUID();
  const q2 = randomUUID();
  return {
    type: COMPARISON_TABLE_NODE,
    attrs: {
      id: randomUUID(),
      title: "Deal Matrix",
      questions: [
        { id: q1, text: "Revenue Summary", label: "Revenue" },
        { id: q2, text: "Risk Notes", label: "Risks" },
      ],
    },
    content: [
      {
        type: COMPARISON_ROW_NODE,
        attrs: { documentId: secret.id, documentName: secret.name },
        content: [
          {
            type: COMPARISON_CELL_NODE,
            attrs: { questionId: q1, status: "done" },
            content: [
              para(text("Secret row prose "), {
                type: CITATION_NODE,
                attrs: citationFor(secret, "Figure 987654."),
              }),
            ],
          },
          {
            type: COMPARISON_CELL_NODE,
            attrs: { questionId: q2, status: "pending" },
            content: [],
          },
        ],
      },
      {
        type: COMPARISON_ROW_NODE,
        attrs: { documentId: open.id, documentName: open.name },
        content: [
          {
            type: COMPARISON_CELL_NODE,
            attrs: { questionId: q1, status: "done" },
            content: [
              para(text("Open row prose "), {
                type: CITATION_NODE,
                attrs: citationFor(open, "Figure 12345."),
              }),
            ],
          },
          {
            type: COMPARISON_CELL_NODE,
            attrs: { questionId: q2, status: "done" },
            content: [para(text("Low risk."))],
          },
        ],
      },
    ],
  };
}

function wordWithPicturesBytes(): Buffer {
  const inlineDrawing =
    `<w:r><w:drawing><wp:inline>` +
    `<wp:extent cx="952500" cy="952500"/>` +
    `<wp:docPr id="1" name="Inline Pic" descr="Harbour map"/>` +
    `<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">` +
    `<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
    `<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
    `<pic:blipFill><a:blip r:embed="rIdImg1"/></pic:blipFill>` +
    `</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
  const floatingDrawing =
    `<w:r><w:drawing><wp:anchor>` +
    `<wp:extent cx="952500" cy="952500"/>` +
    `<wp:docPr id="2" name="Floating Pic" descr="Floating diagram"/>` +
    `<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">` +
    `<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
    `<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
    `<pic:blipFill><a:blip r:embed="rIdImg1"/></pic:blipFill>` +
    `</pic:pic></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>`;
  return wordFile({
    body: [
      wordParagraph(`${wordRun("Before inline ")}${inlineDrawing}${wordRun(" after inline.")}`),
      wordParagraph(
        `${wordRun("Before floating ")}${floatingDrawing}${wordRun(" after floating.")}`,
      ),
    ].join(""),
    media: {
      rIdImg1: { name: "media/image1.png", data: PNG_1X1 },
    },
  });
}

type FileAgent = Parameters<Parameters<typeof setupCoreWithFiles>[0]>[0];

async function createWorld(language: "en" | "zh-CN") {
  let active: ((agent: FileAgent) => Promise<void>) | null = null;
  const started = await setupCoreWithFiles(async (agent) => {
    if (active) await active(agent);
    return { kind: "finished", reply: "Done." };
  });
  const { core, pairing, events } = started;
  await core.updateSettings({ user: { language } });

  const sources = await createSourceFolder();
  const [secretDoc, openDoc] = await addAndProcess(core, [
    await writeSourceFile(
      sources,
      "Secret Merger Ledger.md",
      "# Secret Merger Ledger\n\nFigure 987654. Confidential price 654321.\n",
    ),
    await writeSourceFile(
      sources,
      "Berth Plan.md",
      "# Berth Plan\n\nFigure 12345. Public baseline 22222.\n",
    ),
  ]);
  if (!secretDoc?.contentHash || !openDoc?.contentHash) {
    throw new Error("Source documents did not process.");
  }
  const secret = { id: secretDoc.id, name: secretDoc.name, contentHash: secretDoc.contentHash };
  const open = { id: openDoc.id, name: openDoc.name, contentHash: openDoc.contentHash };

  const writeNote = async (
    title: string,
    content: JSONContent[],
    folderId: string | null = null,
  ) => {
    const mind = await core.createMind({ title, ...(folderId && { folderId }) });
    const client = await connectToMind(core, mind.id);
    writeMind(client, content);
    await client.settled();
    return { mind, client };
  };

  const runToolWith = async (
    pairingId: string,
    mindId: string,
    fn: (agent: FileAgent) => Promise<void>,
  ) => {
    let failed: unknown = null;
    active = async (agent) => {
      try {
        await fn(agent);
      } catch (error) {
        failed = error;
        throw error;
      }
    };
    try {
      const ended = await waitTurnEnded(
        core,
        await core.askInNote({ mindId, words: "Inspect note", pairingId }),
        events,
      );
      if (failed !== null) throw failed;
      expect(ended.state, ended.problem ?? "").toBe("landed");
    } finally {
      active = null;
    }
  };

  const runTool = (mindId: string, fn: (agent: FileAgent) => Promise<void>) =>
    runToolWith(pairing.id, mindId, fn);

  const runToolInside = async (
    folderId: string,
    mindId: string,
    fn: (agent: FileAgent) => Promise<void>,
  ) => {
    const insidePairing = await core.connectAgent({
      name: `Vault-${folderId.slice(0, 6)}`,
      client: "claude-code",
      folderIds: [folderId],
      propose: true,
    });
    await runToolWith(insidePairing.pairing.id, mindId, fn);
  };

  const wallSecret = async () => {
    const vault = await core.createLibraryGroup({
      name: "Vault",
      description: "",
      keepInside: true,
    });
    await core.assignDocumentGroup(secret.id, vault.id);
    return vault;
  };

  return { core, secret, open, writeNote, runTool, runToolInside, wallSecret };
}

describe("named reads match whole-Note reads across rich blocks (#4936)", {
  timeout: 60_000,
}, () => {
  it.each([
    { language: "en" as const, docHeader: "Document" },
    { language: "zh-CN" as const, docHeader: "文档" },
  ])(
    "parts joined equal whole named read and include chips, pictures, comparison table, and standalone chart ($language)",
    async ({ language, docHeader }) => {
      const world = await createWorld(language);
      try {
        const tableId = randomUUID();
        const blocks: JSONContent[] = [
          heading(1, text("Comprehensive Report")),
          para(
            text("See "),
            chip(world.open.id, world.open.name),
            text(" and "),
            {
              type: "image",
              attrs: { src: PNG_DATA_URL, alt: "Inline map" },
            },
            text(" plus "),
            {
              type: WORD_ATOM_NODE,
              attrs: {
                kind: "picture",
                label: "Floating chart",
                text: "",
                source: "p1",
                hash: null,
              },
            },
            text(" with note"),
            {
              type: FOOTNOTE_NODE,
              attrs: { id: randomUUID() },
              content: [text("Footnote detail.")],
            },
            text(" and "),
            figureFrom(world.open, "12,345", 12345, "fig-open"),
            text("."),
          ),
          {
            type: "bulletList",
            content: [{ type: "listItem", content: [para(text("First bullet item."))] }],
          },
          {
            type: "codeBlock",
            attrs: { id: randomUUID(), language: "ts" },
            content: [text("const x = 1;")],
          },
          { type: "blockMath", attrs: { id: randomUUID(), latex: "a^2 + b^2 = c^2" } },
          { type: "horizontalRule", attrs: { id: randomUUID() } },
          {
            type: "table",
            attrs: { id: tableId },
            content: [
              {
                type: "tableRow",
                content: [
                  { type: "tableHeader", content: [para(text("Item"))] },
                  { type: "tableHeader", content: [para(text("Tons"))] },
                ],
              },
              {
                type: "tableRow",
                content: [
                  { type: "tableCell", content: [para(text("Steel"))] },
                  { type: "tableCell", content: [para(text("500"))] },
                ],
              },
            ],
          },
          {
            type: CHART_NODE,
            attrs: {
              id: randomUUID(),
              kind: "bar",
              title: "Table Backed Chart",
              drawn: null,
              source: { kind: "table", blockId: tableId },
              data: {
                labelHeading: "Item",
                series: ["Tons"],
                cutFrom: null,
                cutRows: [],
                rows: [
                  {
                    label: "Steel",
                    values: [
                      {
                        shown: "500",
                        value: 500,
                        unit: { kind: "plain" },
                        scale: 1,
                        from: { kind: "text", line: 1 },
                      },
                    ],
                  },
                ],
              },
            },
          },
          comparisonTableNode(world.secret, world.open),
          standaloneChart(world.secret, world.open),
          {
            type: PICTURE_NODE,
            attrs: { id: randomUUID(), src: PNG_DATA_URL, alt: "Top picture" },
          },
          para(text("Closing summary.")),
        ];

        const { mind } = await world.writeNote("Comprehensive Report", blocks);
        await world.runTool(mind.id, async (agent) => {
          const wholePlain = structured<{ markdown: string }>(
            await agent.callTool({ name: "read_mind", arguments: { mindId: mind.id } }),
          );
          const wholeNamed = structured<{ markdown: string; version: string }>(
            await agent.callTool({
              name: "read_mind",
              arguments: { mindId: mind.id, named: true },
            }),
          );

          // 1. All four previously missing items appear in the named read just like the whole-Note read.
          expect(wholeNamed.markdown).toContain("Berth Plan");
          expect(wholeNamed.markdown).toContain(`![Inline map](${PICTURE_IN_NOTE})`);
          expect(wholeNamed.markdown).toContain("Floating chart");
          expect(wholeNamed.markdown).toContain(`| ${docHeader} | Revenue | Risks |`);
          expect(wholeNamed.markdown).toContain("| Secret Merger Ledger |");
          expect(wholeNamed.markdown).toContain("| Berth Plan |");
          expect(wholeNamed.markdown).toContain("| Region | Private | Public |");
          expect(wholeNamed.markdown).toContain("| North | \\$987,654 | \\$11,111 |");
          expect(wholeNamed.markdown).toContain('"title":"Quarterly Output"');
          // Table-backed chart stays just its fence (no duplicate values table).
          expect(wholeNamed.markdown).toContain('"title":"Table Backed Chart"');

          // Sanity check: whole plain read has the same content.
          expect(wholePlain.markdown).toContain("Berth Plan");
          expect(wholePlain.markdown).toContain(`![Inline map](${PICTURE_IN_NOTE})`);
          expect(wholePlain.markdown).toContain("Floating chart");
          expect(wholePlain.markdown).toContain(`| ${docHeader} | Revenue | Risks |`);
          expect(wholePlain.markdown).toContain("| North | \\$987,654 | \\$11,111 |");

          // 2. Reading named parts with from/to and joining them equals the whole named read.
          const nums = [...wholeNamed.markdown.matchAll(/(?:^|\|[ \t]*)¶(\d+)/gm)].map((m) =>
            Number(m[1]),
          );
          const minN = Math.min(...nums);
          const maxN = Math.max(...nums);
          const mid1 = Math.floor((minN + maxN) / 3);
          const mid2 = Math.floor(((minN + maxN) * 2) / 3);
          const p1 = structured<{ markdown: string }>(
            await agent.callTool({
              name: "read_mind",
              arguments: { mindId: mind.id, named: true, from: `¶${minN}`, to: `¶${mid1}` },
            }),
          );
          const p2 = structured<{ markdown: string }>(
            await agent.callTool({
              name: "read_mind",
              arguments: { mindId: mind.id, named: true, from: `¶${mid1 + 1}`, to: `¶${mid2}` },
            }),
          );
          const p3 = structured<{ markdown: string }>(
            await agent.callTool({
              name: "read_mind",
              arguments: { mindId: mind.id, named: true, from: `¶${mid2 + 1}`, to: `¶${maxN}` },
            }),
          );

          // Reading the standalone chart alone by its ¶N returns its values table + fence together.
          const chartLine = wholeNamed.markdown
            .split("\n\n")
            .find((b) => b.includes('"title":"Quarterly Output"'));
          expect(chartLine).toBeDefined();
          const chartNum = /^¶(\d+)/.exec(chartLine ?? "")?.[1];
          expect(chartNum).toBeDefined();
          const chartOnly = structured<{ markdown: string }>(
            await agent.callTool({
              name: "read_mind",
              arguments: {
                mindId: mind.id,
                named: true,
                from: `¶${chartNum}`,
                to: `¶${chartNum}`,
              },
            }),
          );
          expect(chartOnly.markdown).toBe(chartLine);

          // Joining non-overlapping whole-block slices reproduces the whole named read verbatim.
          // (If a split fell inside a pipe table, the continuation part repeats the table header;
          // reading around block boundaries joins directly with "\n\n".)
          const topBlocks = wholeNamed.markdown.split("\n\n");
          const blockParts: string[] = [];
          for (const block of topBlocks) {
            const bNums = [...block.matchAll(/(?:^|\|[ \t]*)¶(\d+)/gm)].map((m) => Number(m[1]));
            if (bNums.length === 0) continue;
            const part = structured<{ markdown: string }>(
              await agent.callTool({
                name: "read_mind",
                arguments: {
                  mindId: mind.id,
                  named: true,
                  from: `¶${Math.min(...bNums)}`,
                  to: `¶${Math.max(...bNums)}`,
                },
              }),
            );
            blockParts.push(part.markdown);
          }
          expect(blockParts.join("\n\n")).toBe(wholeNamed.markdown);
          expect([p1.markdown, p2.markdown, p3.markdown].join("\n")).toContain("Closing summary.");
        });
      } finally {
        world.core.close();
      }
    },
  );
});

describe("kept-inside Folder withholding in named reads (#4936)", { timeout: 60_000 }, () => {
  it.each([
    { language: "en" as const, kept: "Kept inside Vault", docHeader: "Document" },
    { language: "zh-CN" as const, kept: "仅在“Vault”内使用", docHeader: "文档" },
  ])(
    "withholds walled chip, comparison row name, chart values, and quote/figure in named reads ($language)",
    async ({ language, kept, docHeader }) => {
      const world = await createWorld(language);
      try {
        const vault = await world.wallSecret();
        const blocks: JSONContent[] = [
          heading(1, text("Walled Check")),
          para(
            text("Chip "),
            chip(world.secret.id, world.secret.name),
            text(" vs "),
            chip(world.open.id, world.open.name),
            text(" figure "),
            figureFrom(world.secret, "654,321", 654321, "fig-secret"),
            text(" quote "),
            {
              type: CITATION_NODE,
              attrs: citationFor(world.secret, "Confidential price 654321."),
            },
            text("."),
          ),
          comparisonTableNode(world.secret, world.open),
          standaloneChart(world.secret, world.open),
        ];

        const { mind: outside } = await world.writeNote("Outside Note", blocks);
        await world.runTool(outside.id, async (agent) => {
          const named = structured<{ markdown: string }>(
            await agent.callTool({
              name: "read_mind",
              arguments: { mindId: outside.id, named: true },
            }),
          );
          expect(named.markdown).not.toContain("Secret Merger Ledger");
          expect(named.markdown).not.toContain("987,654");
          expect(named.markdown).not.toContain("654,321");
          expect(named.markdown).not.toContain("Confidential price");
          expect(named.markdown).toContain(`Chip ${kept} vs Berth Plan`);
          expect(named.markdown).toContain(`[figure:1 ${kept}]`);
          expect(named.markdown).toContain(`| ${docHeader} | Revenue | Risks |`);
          expect(named.markdown).toContain(`| ${kept} |`);
          expect(named.markdown).toContain("| Berth Plan |");
          expect(named.markdown).toContain(`| North | ${kept} | \\$11,111 |`);
          expect(named.markdown).toContain("| South | \\$12,345 | \\$22,222 |");
        });

        // Inside the same kept-inside Folder: everything stays visible.
        const { mind: inside } = await world.writeNote("Inside Note", blocks, vault.id);
        await world.runToolInside(vault.id, inside.id, async (agent) => {
          const named = structured<{ markdown: string }>(
            await agent.callTool({
              name: "read_mind",
              arguments: { mindId: inside.id, named: true },
            }),
          );
          expect(named.markdown).toContain("Secret Merger Ledger");
          expect(named.markdown).toContain("\\$987,654");
          expect(named.markdown).not.toContain(kept);
        });
      } finally {
        world.core.close();
      }
    },
  );
});

describe("AI edits preserve chips, pictures, comparison cells, and refuse chart rewrites (#4936)", {
  timeout: 60_000,
}, () => {
  const cleanups: (() => Promise<void>)[] = [];
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  });

  it("keeps inline and floating Word pictures (same node) on echo or omission, accepts/rejects/undoes, exports to Word, and enforces holdsVisual", async () => {
    const world = await createWorld("en");
    cleanups.push(async () => world.core.close());

    const sources = await createSourceFolder();
    const wordPath = await writeSourceFile(sources, "Pictures.docx", wordWithPicturesBytes());
    const imported = await world.core.importWordFile({
      path: wordPath,
      origin: "own",
      addOriginal: false,
    });
    if (!imported.ok) throw new Error("Word import failed");
    const mindId = imported.mind.id;
    const client = await connectToMind(world.core, mindId);
    await client.settled();

    const imageNodes = () => {
      const out: Y.XmlElement[] = [];
      const walk = (parent: Y.XmlFragment | Y.XmlElement) => {
        for (const child of parent.toArray()) {
          if (!(child instanceof Y.XmlElement)) continue;
          if (child.nodeName === "image" || child.nodeName === WORD_ATOM_NODE) out.push(child);
          else walk(child);
        }
      };
      walk(client.blocks);
      return out;
    };

    const [inlineNodeBefore, floatingNodeBefore] = imageNodes();
    expect(inlineNodeBefore?.nodeName).toBe("image");
    expect(floatingNodeBefore?.nodeName).toBe(WORD_ATOM_NODE);

    await world.runTool(mindId, async (agent) => {
      const read = structured<{ markdown: string; version: string }>(
        await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
      );
      expect(PICTURE_IN_NOTE).toBe("picture-in-note");
      expect(read.markdown).toContain(`![Harbour map](${PICTURE_IN_NOTE})`);
      expect(read.markdown).toContain("Floating diagram");

      // Legacy picture stand-in from before the update is still accepted for an existing picture
      // and keeps the exact same inline image node without inserting literal stand-in text.
      const legacyProposed = structured<{ status: string }>(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId,
            version: read.version,
            changes: [
              {
                paragraph: "¶1",
                text: `Legacy inline ![Harbour map](${LEGACY_PICTURE_IN_NOTE}) after inline.`,
              },
            ],
          },
        }),
      );
      expect(["applied", "waiting"]).toContain(legacyProposed.status);
    });
    await client.settled();
    expect(imageNodes()).toEqual([inlineNodeBefore, floatingNodeBefore]);
    expect(client.blocks.get(0)?.toString() ?? "").not.toContain(LEGACY_PICTURE_IN_NOTE);
    client.doc.transact(() => decideProposals(client.blocks, () => true, "reject"));
    await client.settled();

    await world.runTool(mindId, async (agent) => {
      const read = structured<{ markdown: string; version: string }>(
        await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
      );

      // 1. Extra picture, changed alt, or changed src is refused by holdsVisual.
      const extraPic = asToolResult(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId,
            version: read.version,
            changes: [
              {
                paragraph: "¶1",
                text: `Before inline ![Harbour map](${PICTURE_IN_NOTE}) ![Harbour map](${PICTURE_IN_NOTE}) after.`,
              },
            ],
          },
        }),
      );
      expect(extraPic.isError).toBe(true);

      const wrongAlt = asToolResult(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId,
            version: read.version,
            changes: [
              {
                paragraph: "¶1",
                text: `Before inline ![Different map](${PICTURE_IN_NOTE}) after.`,
              },
            ],
          },
        }),
      );
      expect(wrongAlt.isError).toBe(true);

      const wrongSrc = asToolResult(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId,
            version: read.version,
            changes: [
              {
                paragraph: "¶1",
                text: "Before inline ![Harbour map](/tmp/other.png) after.",
              },
            ],
          },
        }),
      );
      expect(wrongSrc.isError).toBe(true);

      // Out-of-order pair of inline pictures is also refused by holdsVisual.
      const { mind: twoPicMind } = await world.writeNote("Two Inline Pics", [
        para(
          text("Start "),
          { type: "image", attrs: { src: PNG_DATA_URL, alt: "Map A" } },
          text(" mid "),
          { type: "image", attrs: { src: PNG_DATA_URL, alt: "Map B" } },
          text(" end."),
        ),
      ]);
      await world.runTool(twoPicMind.id, async (picAgent) => {
        const picRead = structured<{ version: string }>(
          await picAgent.callTool({
            name: "read_mind",
            arguments: { mindId: twoPicMind.id, named: true },
          }),
        );
        const swapped = asToolResult(
          await picAgent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: twoPicMind.id,
              version: picRead.version,
              changes: [
                {
                  paragraph: "¶1",
                  text: `Start ![Map B](${PICTURE_IN_NOTE}) mid ![Map A](${PICTURE_IN_NOTE}) end.`,
                },
              ],
            },
          }),
        );
        expect(swapped.isError).toBe(true);

        // Omitting the first picture while echoing the second keeps both once (never duplicates B).
        const keepSecond = structured<{ status: string }>(
          await picAgent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: twoPicMind.id,
              version: picRead.version,
              changes: [
                {
                  paragraph: "¶1",
                  text: `Rewritten ![Map B](${PICTURE_IN_NOTE}) done.`,
                },
              ],
            },
          }),
        );
        expect(["applied", "waiting"]).toContain(keepSecond.status);
      });
      const twoPicClient = await connectToMind(world.core, twoPicMind.id);
      await twoPicClient.settled();
      twoPicClient.doc.transact(() => decideProposals(twoPicClient.blocks, () => true, "accept"));
      await twoPicClient.settled();
      const twoPicAlts = (twoPicClient.blocks.get(0) as Y.XmlElement)
        .toArray()
        .filter((n): n is Y.XmlElement => n instanceof Y.XmlElement && n.nodeName === "image")
        .map((n) => n.getAttribute("alt"));
      expect(twoPicAlts).toEqual(["Map A", "Map B"]);

      // 2. Propose edits: echo the inline picture on ¶1, shorten ¶2 omitting floating alt text.
      const proposed = structured<{ status: string }>(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId,
            version: read.version,
            changes: [
              {
                paragraph: "¶1",
                text: `Revised inline ![Harbour map](${PICTURE_IN_NOTE}) after inline.`,
              },
              {
                paragraph: "¶2",
                text: "Shortened floating.",
              },
            ],
          },
        }),
      );
      expect(["applied", "waiting"]).toContain(proposed.status);
    });

    await client.settled();
    const originalText = ["Before inline  after inline.", "Before floating  after floating."];
    const plainLines = () =>
      client.blocks.toArray().map((b) => b.toString().replace(/<[^>]*>/g, ""));

    // Reject gives the original Note back with the exact same picture nodes.
    expect(pendingProposals(client.blocks).length).toBeGreaterThan(0);
    client.doc.transact(() => decideProposals(client.blocks, () => true, "reject"));
    await client.settled();
    expect(plainLines()).toEqual(originalText);
    expect(imageNodes()).toEqual([inlineNodeBefore, floatingNodeBefore]);

    // Propose again — now shortening BOTH paragraphs (omitting the inline picture too!),
    // then accept, Undo, and re-accept before Word export.
    const undo = new Y.UndoManager(client.blocks, { trackedOrigins: new Set([null]) });
    await world.runTool(mindId, async (agent) => {
      const read = structured<{ version: string }>(
        await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
      );
      const proposed = structured<{ status: string }>(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId,
            version: read.version,
            changes: [
              { paragraph: "¶1", text: "Shortened inline." },
              { paragraph: "¶2", text: "Shortened floating." },
            ],
          },
        }),
      );
      expect(["applied", "waiting"]).toContain(proposed.status);
    });
    await client.settled();
    expect(pendingProposals(client.blocks).length).toBeGreaterThan(0);
    client.doc.transact(() => decideProposals(client.blocks, () => true, "accept"));
    await client.settled();
    expect(pendingProposals(client.blocks)).toHaveLength(0);
    expect(plainLines()).toEqual(["Shortened inline.", "Shortened floating."]);
    expect(imageNodes()).toEqual([inlineNodeBefore, floatingNodeBefore]);

    // Undo of Accept brings back the waiting proposals; rejecting restores the original text
    // while keeping the exact same picture nodes.
    undo.undo();
    await client.settled();
    expect(pendingProposals(client.blocks).length).toBeGreaterThan(0);
    expect(imageNodes()).toEqual([inlineNodeBefore, floatingNodeBefore]);
    client.doc.transact(() => decideProposals(client.blocks, () => true, "reject"));
    await client.settled();
    expect(plainLines()).toEqual(originalText);
    expect(imageNodes()).toEqual([inlineNodeBefore, floatingNodeBefore]);

    // Apply on a single-paragraph edit (under half the Note by adding filler paragraphs) so
    // core.applyAskedChanges + core.undoAskedChanges restores the original Note in one Undo step
    // with the exact same picture nodes.
    const applyPending = async (answerId: string) => {
      const requests = [...new Set(pendingProposals(client.blocks).map((each) => each.request))];
      if (requests.length === 0) return null;
      const res = await world.core.applyAskedChanges({ answerId, mindId, requests });
      await client.settled();
      return res;
    };
    await world.runTool(mindId, async (agent) => {
      const read = structured<{ version: string }>(
        await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
      );
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId,
          version: read.version,
          changes: [
            { paragraph: "¶end+", text: "Extra paragraph three." },
            { paragraph: "¶end+", text: "Extra paragraph four." },
            { paragraph: "¶end+", text: "Extra paragraph five." },
          ],
        },
      });
    });
    await client.settled();
    await applyPending("add-fillers");
    await world.runTool(mindId, async (agent) => {
      const read = structured<{ version: string }>(
        await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
      );
      const applied = structured<{ status: string }>(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId,
            version: read.version,
            changes: [{ paragraph: "¶1", text: "Shortened inline." }],
          },
        }),
      );
      expect(applied.status).toBe("applied");
    });
    await client.settled();
    const applied = await applyPending("shorten-inline");
    expect(plainLines()[0]).toBe("Shortened inline.");
    expect(imageNodes()).toEqual([inlineNodeBefore, floatingNodeBefore]);
    expect(applied?.undoId).toBeTruthy();
    await world.core.undoAskedChanges(applied?.undoId ?? "");
    await client.settled();
    expect(plainLines()[0]).toBe(originalText[0]);
    expect(imageNodes()).toEqual([inlineNodeBefore, floatingNodeBefore]);

    // Re-apply and export to Word: both pictures stay intact on disk.
    await world.runTool(mindId, async (agent) => {
      const read = structured<{ version: string }>(
        await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
      );
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId,
          version: read.version,
          changes: [{ paragraph: "¶1", text: "Shortened inline." }],
        },
      });
    });
    await client.settled();
    await applyPending("shorten-inline-export");
    expect(imageNodes()).toEqual([inlineNodeBefore, floatingNodeBefore]);
    const exported = await world.core.exportMind(mindId, { format: "docx" });
    const parts = unzip(exported.data);
    const docXml = parts.get("word/document.xml")?.toString("utf8") ?? "";
    expect(docXml).toContain('descr="Harbour map"');
    expect(docXml).toContain('descr="Floating diagram"');
    expect([...parts.keys()].some((k) => k.startsWith("word/media/"))).toBe(true);
  });

  it("preserves open chips when echoed, removes when omitted, matches duplicates in order, keeps walled chips untouched, and leaves typed names plain", async () => {
    const world = await createWorld("en");
    cleanups.push(async () => world.core.close());
    await world.wallSecret();

    const { mind, client } = await world.writeNote("Chip Edits", [
      para(
        text("Open "),
        chip(world.open.id, world.open.name),
        text(" and second "),
        chip(world.open.id, world.open.name),
        text(" end."),
      ),
      para(text("Walled "), chip(world.secret.id, world.secret.name), text(" detail.")),
      para(text("Plain line.")),
    ]);

    const chipsIn = (pIndex: number) => {
      const el = client.blocks.get(pIndex);
      if (!(el instanceof Y.XmlElement)) return [];
      return el
        .toArray()
        .filter(
          (n): n is Y.XmlElement => n instanceof Y.XmlElement && n.nodeName === DOCUMENT_CHIP_NODE,
        );
    };
    const [openChip1, openChip2] = chipsIn(0);
    const [walledChip] = chipsIn(1);

    await world.runTool(mind.id, async (agent) => {
      const read = structured<{ markdown: string; version: string }>(
        await agent.callTool({ name: "read_mind", arguments: { mindId: mind.id, named: true } }),
      );
      // Wait for User by editing all paragraphs (>50% User text) so we can test reject + accept + undo!
      const proposed = structured<{ status: string }>(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: mind.id,
            version: read.version,
            changes: [
              // Keep first open chip, drop second open chip.
              { paragraph: "¶1", text: "Open Berth Plan only." },
              // Omit walled chip's withheld label while rewriting words around it.
              { paragraph: "¶2", text: "Walled summary." },
              // Type a Document name where no chip existed: must stay plain text.
              { paragraph: "¶3", text: "Mention Berth Plan as plain text." },
            ],
          },
        }),
      );
      expect(["applied", "waiting"]).toContain(proposed.status);
    });

    await client.settled();
    // Reject first: both open chips and walled chip return untouched.
    expect(pendingProposals(client.blocks).length).toBeGreaterThan(0);
    client.doc.transact(() => decideProposals(client.blocks, () => true, "reject"));
    await client.settled();
    expect(chipsIn(0)).toEqual([openChip1, openChip2]);
    expect(chipsIn(1)).toEqual([walledChip]);

    // Propose again (also testing echoing the walled chip's withheld label on ¶2), accept, then Undo!
    const undo = new Y.UndoManager(client.blocks, { trackedOrigins: new Set([null]) });
    await world.runTool(mind.id, async (agent) => {
      const read = structured<{ version: string }>(
        await agent.callTool({ name: "read_mind", arguments: { mindId: mind.id, named: true } }),
      );
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: mind.id,
          version: read.version,
          changes: [
            { paragraph: "¶1", text: "Open Berth Plan only." },
            { paragraph: "¶2", text: "Walled Kept inside Vault summary." },
            { paragraph: "¶3", text: "Mention Berth Plan as plain text." },
          ],
        },
      });
    });
    await client.settled();
    client.doc.transact(() => decideProposals(client.blocks, () => true, "accept"));
    await client.settled();

    // Paragraph 1: first open chip kept (same node!), second removed.
    expect(chipsIn(0)).toEqual([openChip1]);
    expect(chipsIn(0)).not.toContain(openChip2);
    // Paragraph 2: walled chip kept untouched (same node!), and withheld label NEVER entered the Note.
    expect(chipsIn(1)).toEqual([walledChip]);
    expect(client.blocks.get(1)?.toString() ?? "").not.toContain("Kept inside");
    // Paragraph 3: typed Document name stayed plain text (no chip node created).
    expect(chipsIn(2)).toEqual([]);
    expect(client.blocks.get(2)?.toString() ?? "").toContain("Berth Plan");

    // Undo restores the second open chip and original words while keeping the exact same nodes.
    undo.undo();
    await client.settled();
    expect(chipsIn(0)).toHaveLength(2);
    expect(chipsIn(0)[0]).toBe(openChip1);
    expect(chipsIn(1)).toEqual([walledChip]);
    expect(client.blocks.get(2)?.toString() ?? "").toContain("Plain line.");
  });

  it("edits a comparison table cell by its ¶N and refuses rewriting a standalone chart's ¶N", async () => {
    const world = await createWorld("en");
    cleanups.push(async () => world.core.close());

    const { mind } = await world.writeNote("Tables And Charts", [
      comparisonTableNode(world.secret, world.open),
      standaloneChart(world.secret, world.open),
    ]);

    await world.runTool(mind.id, async (agent) => {
      const read = structured<{ markdown: string; version: string }>(
        await agent.callTool({ name: "read_mind", arguments: { mindId: mind.id, named: true } }),
      );
      const cellMatch = /(¶\d+) Low risk\./.exec(read.markdown);
      expect(cellMatch?.[1]).toBeDefined();
      const chartBlock = read.markdown
        .split("\n\n")
        .find((b) => b.includes('"title":"Quarterly Output"'));
      const chartNum = /^¶(\d+)/.exec(chartBlock ?? "")?.[1];
      expect(chartNum).toBeDefined();

      // Rewriting a standalone chart's ¶N gets its own clear refusal (not "noTable").
      const refused = asToolResult(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: mind.id,
            version: read.version,
            changes: [{ paragraph: `¶${chartNum}`, text: "Replace chart with words." }],
          },
        }),
      );
      expect(refused.isError).toBe(true);
      const refusalText = refused.content?.[0]?.text ?? "";
      expect(refusalText).toContain(`¶${chartNum} holds its own figures`);
      expect(refusalText).toContain("remove: true");
      expect(refusalText).toContain(`¶${chartNum}+`);
      expect(refusalText).not.toContain("goes right under the table of the figures it draws");

      // Editing a comparison table cell by its ¶N succeeds and keeps headers and row names.
      const edited = structured<{ status: string }>(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: mind.id,
            version: read.version,
            changes: [{ paragraph: cellMatch?.[1], text: "Minimal risk." }],
          },
        }),
      );
      expect(edited.status).toBe("applied");

      const after = structured<{ markdown: string; version: string }>(
        await agent.callTool({ name: "read_mind", arguments: { mindId: mind.id, named: true } }),
      );
      expect(after.markdown).toContain("| Document | Revenue | Risks |");
      expect(after.markdown).toContain("Minimal risk.");
      expect(after.markdown).toContain('"title":"Quarterly Output"');

      // Taking out the standalone chart and adding a table + new chart in one call works.
      const replaced = structured<{ status: string; refused?: unknown[] }>(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: mind.id,
            version: after.version,
            changes: [
              { paragraph: `¶${chartNum}`, remove: true },
              {
                paragraph: `¶${chartNum}+`,
                text: '| Item | Count |\n| --- | ---: |\n| Signs | 5,200 |\n| Posts | 1,000 |\n\n```chart\n{"kind":"bar","title":"Updated Output"}\n```',
              },
            ],
          },
        }),
      );
      expect(["applied", "waiting"]).toContain(replaced.status);
      expect(replaced.refused ?? []).toHaveLength(0);
    });

    // A chart drawn from a walled Analysis table is withheld whole in named reads (no title or
    // values), and attempting to rewrite its ¶N is refused without revealing its title.
    await world.wallSecret();
    const walledTableId = randomUUID();
    const binding = { id: "run-walled-chart-1", table: { result: "fees" } };
    const walledRun: RetainedFigureAnalysis = {
      id: binding.id,
      language: "python",
      title: "Merger Fee Analysis",
      code: "return 999",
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
          citation: { ...citationFor(world.secret, "Figure 987654."), passageId: "p-secret" },
        },
      ],
      versions: null,
      values: [],
      tables: [
        {
          key: binding.table,
          label: "Fees",
          table: {
            columns: ["Item", "Amount"],
            rows: [["Merger fee", 999]],
            rowCount: 1,
            columnCount: 2,
          },
          columns: [],
        },
      ],
    };
    const { mind: walledChartMind, client: walledClient } = await world.writeNote(
      "Walled Analysis Chart",
      [
        {
          type: "table",
          attrs: {
            id: walledTableId,
            [ANALYSIS_TABLE_ATTRIBUTE]: binding,
          },
          content: [
            {
              type: "tableRow",
              content: [
                { type: "tableHeader", content: [para(text("Item"))] },
                { type: "tableHeader", content: [para(text("Amount"))] },
              ],
            },
            {
              type: "tableRow",
              content: [
                { type: "tableCell", content: [para(text("Merger fee"))] },
                { type: "tableCell", content: [para(text("999"))] },
              ],
            },
          ],
        },
        {
          type: CHART_NODE,
          attrs: {
            id: randomUUID(),
            kind: "bar",
            title: "Secret Merger Breakdown",
            drawn: null,
            source: { kind: "table", blockId: walledTableId },
            data: {
              labelHeading: "Item",
              series: ["Amount"],
              cutFrom: null,
              cutRows: [],
              rows: [
                {
                  label: "Merger fee",
                  values: [
                    {
                      shown: "999",
                      value: 999,
                      unit: { kind: "plain" },
                      scale: 1,
                      from: { kind: "text", line: 1 },
                    },
                  ],
                },
              ],
            },
          },
        },
      ],
    );
    walledClient.doc.transact(() => installFigureRuns(walledClient.doc, [walledRun]));
    await walledClient.settled();
    await world.runTool(walledChartMind.id, async (agent) => {
      const read = structured<{ markdown: string; version: string }>(
        await agent.callTool({
          name: "read_mind",
          arguments: { mindId: walledChartMind.id, named: true },
        }),
      );
      expect(read.markdown).not.toContain("Secret Merger Breakdown");
      expect(read.markdown).not.toContain("Merger fee");
      expect(read.markdown).not.toContain("999");
      expect(read.markdown).toContain("Kept inside Vault");
      // First withheld line is the walled Analysis table; second is the walled chart itself.
      const withheldLines = [...read.markdown.matchAll(/(¶\d+) Kept inside Vault/g)].map(
        (m) => m[1],
      );
      expect(withheldLines).toHaveLength(2);
      const chartParagraph = withheldLines[1];
      expect(chartParagraph).toBeDefined();
      const refused = asToolResult(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: walledChartMind.id,
            version: read.version,
            changes: [{ paragraph: chartParagraph, text: "Overwrite walled chart." }],
          },
        }),
      );
      expect(refused.isError).toBe(true);
      const walledText = refused.content?.[0]?.text ?? "";
      expect(walledText).toBe(`${chartParagraph} can’t be changed here.`);
      expect(walledText).not.toContain("Secret Merger Breakdown");
      expect(walledText).not.toContain("Merger fee");
      expect(walledText).not.toContain("999");
      expect(walledText).not.toContain("remove: true");
    });

    // Chinese refusal wordings for both standalone and walled charts.
    const zhWorld = await createWorld("zh-CN");
    cleanups.push(async () => zhWorld.core.close());
    const { mind: zhStandalone } = await zhWorld.writeNote("中文图表", [
      standaloneChart(zhWorld.secret, zhWorld.open),
    ]);
    await zhWorld.runTool(zhStandalone.id, async (agent) => {
      const read = structured<{ version: string }>(
        await agent.callTool({
          name: "read_mind",
          arguments: { mindId: zhStandalone.id, named: true },
        }),
      );
      const refused = asToolResult(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: zhStandalone.id,
            version: read.version,
            changes: [{ paragraph: "¶1", text: "改写图表。" }],
          },
        }),
      );
      expect(refused.isError).toBe(true);
      const zhText = refused.content?.[0]?.text ?? "";
      expect(zhText).toContain("¶1 是自带数据的图表，无法直接改写。");
      expect(zhText).toContain("remove: true");
      expect(zhText).toContain("¶1+");
    });
    await zhWorld.wallSecret();
    await zhWorld.runTool(zhStandalone.id, async (agent) => {
      const read = structured<{ version: string }>(
        await agent.callTool({
          name: "read_mind",
          arguments: { mindId: zhStandalone.id, named: true },
        }),
      );
      const refused = asToolResult(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: zhStandalone.id,
            version: read.version,
            changes: [{ paragraph: "¶1", text: "改写受限图表。" }],
          },
        }),
      );
      expect(refused.isError).toBe(true);
      const zhWalledText = refused.content?.[0]?.text ?? "";
      expect(zhWalledText).toBe("¶1 无法在此修改。");
      expect(zhWalledText).not.toContain("Quarterly Output");
      expect(zhWalledText).not.toContain("987,654");
    });
  });

  it("matches quoted replaces on Update-the-sentence when the sentence holds a Document chip", async () => {
    const results: unknown[] = [];
    let ready = (): void => undefined;
    const written = new Promise<void>((resolve) => {
      ready = resolve;
    });
    const { adapter } = makeRunner(async (agent, request: RunRequest) => {
      await written;
      const prompt = resolveOwnAiPrompt(
        request.deliverPrompt ? request.deliverPrompt() : request.prompt,
      );
      const mindId = prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const read = structured<{ markdown: string; version: string }>(
        await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
      );
      const line = read.markdown.split("\n").find((each) => each.includes("Treasury")) ?? "";
      const [paragraph = "", ...rest] = line.split(" ");
      const words = rest.join(" ").replace(/^\([^)]*\) /, "");
      expect(words).toContain("Rates");
      const kept = words.match(/\[kept:[^\]]*\]/)?.[0] ?? "";
      results.push(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId,
            version: read.version,
            changes: [
              {
                paragraph,
                text: `In Rates the U.K. Treasury sets the rate at 5%${kept}.`,
                replaces: words,
              },
            ],
          },
        }),
      );
      return { kind: "finished", reply: "Updated." };
    });

    const { core } = await startAgentsCore(checkingModel({}), await conversationFilesOn(adapter), {
      modelSetUp: false,
    });
    cleanups.push(async () => core.close());
    const sources = await createSourceFolder();
    const [rates] = await addAndProcess(core, [
      await writeSourceFile(
        sources,
        "Rates.md",
        "# Rates\n\nThe U.K. Treasury set the rate at 4%.\n",
      ),
    ]);
    if (!rates?.contentHash) throw new Error("Rates did not process");
    const folder = await core.createLibraryGroup({ name: "Treasury", description: "" });
    await core.assignDocumentGroup(rates.id, folder.id);
    await core.setOwnAiProgram("antigravity", true);
    const mind = await core.createMind({ title: "Rate notes", folderId: folder.id });
    const client = await connectToMind(core, mind.id);
    const blockId = randomUUID();
    writeMind(client, [
      {
        type: "paragraph",
        attrs: { id: blockId },
        content: [
          text("In "),
          chip(rates.id, rates.name),
          text(" the U.K. Treasury set the rate at 4%"),
          {
            type: CITATION_NODE,
            attrs: {
              id: "c-old",
              passageId: "",
              documentId: rates.id,
              documentName: rates.name,
              contentHash: rates.contentHash,
              quote: "The U.K. Treasury set the rate at 4%.",
              pageFrom: null,
              pageTo: null,
              check: "found",
            },
          },
          text("."),
        ],
      },
      para(text("Extra paragraph one to keep rewrite below half the note.")),
      para(text("Extra paragraph two to keep rewrite below half the note.")),
    ]);
    await client.settled();
    // Update the Document to v2 so Update-the-sentence has a new version to update to.
    await writeSourceFile(
      sources,
      "Rates.md",
      "# Rates\n\nThe U.K. Treasury sets the rate at 5%.\n",
    );
    await core.reconcileDocuments();
    let newHash = "";
    await waitForDocuments(core, (documents) => {
      const now = documents.find((each) => each.id === rates.id);
      expect(now?.status).toBe("ready");
      expect(now?.contentHash).not.toBe(rates.contentHash);
      newHash = now?.contentHash ?? "";
    });
    const start = await core.askInNote({
      mindId: mind.id,
      words:
        "The Document cited by this sentence in my note changed. Update only this sentence:\n\n“Treasury set the rate at 4%.”",
      clientId: "named-words-chip-test",
      fixAsk: true,
      purpose: {
        kind: "update-citation",
        target: {
          blockId,
          before: "In  the U.K. ",
          sentence: "Treasury set the rate at 4%.",
          after: "",
          documentId: rates.id,
          newContentHash: newHash,
          citationId: "c-old",
        },
      },
    });
    if (start.kind !== "started") throw new Error(`The request did not start: ${start.kind}`);
    ready();
    await expect.poll(() => results.length, { timeout: 20_000, interval: 50 }).toBe(1);
    const first = results[0] as { isError?: boolean };
    expect(first.isError).not.toBe(true);
  });

  it("matches a sentence with a withheld chip identically in noteQuoteGate request words and Update-the-sentence replaces", async () => {
    const results: unknown[] = [];
    let gatedRequestSentence = "";
    let ready = (): void => undefined;
    const written = new Promise<void>((resolve) => {
      ready = resolve;
    });
    const { adapter } = makeRunner(async (agent, request: RunRequest) => {
      await written;
      const prompt = resolveOwnAiPrompt(
        request.deliverPrompt ? request.deliverPrompt() : request.prompt,
      );
      const mindId = prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const read = structured<{ markdown: string; version: string }>(
        await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
      );
      const line = read.markdown.split("\n").find((each) => each.includes("Treasury")) ?? "";
      const [paragraph = "", ...rest] = line.split(" ");
      const words = rest.join(" ").replace(/^\([^)]*\) /, "");
      expect(words).not.toContain("Secret Merger Ledger");
      expect(words).toContain("Kept inside Vault");
      // The named read's words (with citation handles stripped) match the gated request sentence verbatim.
      expect(words.replace(/\[kept:[^\]]*\]/g, "")).toBe(gatedRequestSentence);
      const kept = words.match(/\[kept:[^\]]*\]/)?.[0] ?? "";
      results.push(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId,
            version: read.version,
            changes: [
              {
                paragraph,
                text: `In Kept inside Vault the U.K. Treasury sets the rate at 5%${kept}.`,
                replaces: gatedRequestSentence,
              },
            ],
          },
        }),
      );
      return { kind: "finished", reply: "Updated." };
    });

    const { core } = await startAgentsCore(checkingModel({}), await conversationFilesOn(adapter), {
      modelSetUp: false,
    });
    cleanups.push(async () => core.close());
    const sources = await createSourceFolder();
    const [rates, secret] = await addAndProcess(core, [
      await writeSourceFile(
        sources,
        "Rates.md",
        "# Rates\n\nThe U.K. Treasury set the rate at 4%.\n",
      ),
      await writeSourceFile(
        sources,
        "Secret Merger Ledger.md",
        "# Secret Merger Ledger\n\nConfidential terms.\n",
      ),
    ]);
    if (!rates?.contentHash || !secret?.contentHash) throw new Error("Documents did not process");
    const vault = await core.createLibraryGroup({
      name: "Vault",
      description: "",
      keepInside: true,
    });
    await core.assignDocumentGroup(secret.id, vault.id);
    const openFolder = await core.createLibraryGroup({ name: "Treasury", description: "" });
    await core.assignDocumentGroup(rates.id, openFolder.id);
    await core.setOwnAiProgram("antigravity", true);

    const mind = await core.createMind({ title: "Outside Rate Notes", folderId: openFolder.id });
    const client = await connectToMind(core, mind.id);
    const blockId = randomUUID();
    writeMind(client, [
      {
        type: "paragraph",
        attrs: { id: blockId },
        content: [
          text("In "),
          chip(secret.id, secret.name),
          text(" the U.K. Treasury set the rate at 4%"),
          {
            type: CITATION_NODE,
            attrs: {
              id: "c-old",
              passageId: "",
              documentId: rates.id,
              documentName: rates.name,
              contentHash: rates.contentHash,
              quote: "The U.K. Treasury set the rate at 4%.",
              pageFrom: null,
              pageTo: null,
              check: "found",
            },
          },
          text("."),
        ],
      },
      para(text("Extra paragraph one to keep rewrite below half the note.")),
      para(text("Extra paragraph two to keep rewrite below half the note.")),
    ]);
    await client.settled();

    const walledChipBefore = (client.blocks.get(0) as Y.XmlElement)
      .toArray()
      .find(
        (n): n is Y.XmlElement => n instanceof Y.XmlElement && n.nodeName === DOCUMENT_CHIP_NODE,
      );
    expect(walledChipBefore).toBeDefined();

    // 1. Verify noteQuoteGate gates both the chip-included and chip-omitted forms identically.
    const gate = createNoteQuoteGate({
      liveDocuments: () => [
        { id: rates.id, name: rates.name, contentHash: rates.contentHash ?? "" },
        { id: secret.id, name: secret.name, contentHash: secret.contentHash ?? "" },
      ],
      readableDocumentIds: () => [rates.id],
      mayRecheckIn: (_, id) => id === rates.id,
      walledFolderName: (id) => (id === secret.id ? "Vault" : null),
      hasWallOutside: () => true,
      peekMind: (_, f) => f(client.blocks),
    });
    const [gatedWithChip, gatedWithoutChip] = gate.sentenceGateFor("pair", mind.id, [
      {
        sentence: "In Secret Merger Ledger the U.K. Treasury set the rate at 4%.",
        verdict: "contradicted",
      },
      { sentence: "In  the U.K. Treasury set the rate at 4%.", verdict: "contradicted" },
    ]);
    expect(gatedWithChip?.sentence).toBe(
      "In Kept inside Vault the U.K. Treasury set the rate at 4%.",
    );
    expect(gatedWithoutChip?.sentence).toBe(gatedWithChip?.sentence);
    expect(gatedWithChip?.sentence).not.toContain("Secret Merger Ledger");
    gatedRequestSentence = gatedWithChip?.sentence ?? "";

    // 2. Update Rates to v2 and run Update-the-sentence using that exact gated sentence in replaces.
    await writeSourceFile(
      sources,
      "Rates.md",
      "# Rates\n\nThe U.K. Treasury sets the rate at 5%.\n",
    );
    await core.reconcileDocuments();
    let newHash = "";
    await waitForDocuments(core, (documents) => {
      const now = documents.find((each) => each.id === rates.id);
      expect(now?.status).toBe("ready");
      expect(now?.contentHash).not.toBe(rates.contentHash);
      newHash = now?.contentHash ?? "";
    });
    const start = await core.askInNote({
      mindId: mind.id,
      words: `The Document cited by this sentence in my note changed. Update only this sentence:\n\n“${gatedRequestSentence}”`,
      clientId: "named-words-withheld-chip-test",
      fixAsk: true,
      purpose: {
        kind: "update-citation",
        target: {
          blockId,
          before: "In  the U.K. ",
          sentence: "Treasury set the rate at 4%.",
          after: "",
          documentId: rates.id,
          newContentHash: newHash,
          citationId: "c-old",
        },
      },
    });
    if (start.kind !== "started") throw new Error(`The request did not start: ${start.kind}`);
    ready();
    await expect.poll(() => results.length, { timeout: 20_000, interval: 50 }).toBe(1);
    const first = results[0] as { isError?: boolean };
    expect(first.isError).not.toBe(true);
    await client.settled();
    // The walled Document chip stayed the exact same node and the withheld label never entered the Note.
    const chipsAfter = (client.blocks.get(0) as Y.XmlElement)
      .toArray()
      .filter(
        (n): n is Y.XmlElement => n instanceof Y.XmlElement && n.nodeName === DOCUMENT_CHIP_NODE,
      );
    expect(chipsAfter).toEqual([walledChipBefore]);
    expect(client.blocks.get(0)?.toString() ?? "").not.toContain("Kept inside Vault");
  });

  it("measures named read size on a 500-sentence Note", () => {
    // 1. Plain 500-sentence Note: zero extra characters added vs before.
    const doc = new Y.Doc();
    const fragment = doc.getXmlFragment(MIND_CONTENT_FIELD);
    for (let i = 1; i <= 500; i++) {
      const p = new Y.XmlElement("paragraph");
      p.setAttribute("id", randomUUID());
      fragment.insert(fragment.length, [p]);
      const t = new Y.XmlText();
      p.insert(0, [t]);
      t.insert(0, `Sentence ${i} records quarterly throughput across regional port terminals.`);
    }
    const plain500 = namedNote(fragment, {
      citation: () => null,
      waiting: "",
      busy: "",
    });
    expect(plain500.paragraphs).toHaveLength(500);
    // Exact deterministic length: 500 lines of "¶N Sentence N ..." joined by "\n\n".
    const expectedPlainLen = Array.from(
      { length: 500 },
      (_, i) =>
        `¶${i + 1} Sentence ${i + 1} records quarterly throughput across regional port terminals.`,
    ).join("\n\n").length;
    expect(plain500.text.length).toBe(expectedPlainLen);

    // 2. Rich 500-sentence Note (490 prose + 3 chips + 2 inline pics + 2 floating pics +
    // 1 two-row comparison table + 1 two-row standalone chart): grows only by the real page content.
    const richDoc = new Y.Doc();
    const richFrag = richDoc.getXmlFragment(MIND_CONTENT_FIELD);
    const pushParagraph = (
      parts: (string | { type: string; attrs: Record<string, unknown> })[],
    ) => {
      const p = new Y.XmlElement("paragraph");
      p.setAttribute("id", randomUUID());
      richFrag.insert(richFrag.length, [p]);
      for (const part of parts) {
        if (typeof part === "string") {
          const t = new Y.XmlText();
          p.insert(p.length, [t]);
          t.insert(0, part);
        } else {
          const el = new Y.XmlElement(part.type);
          p.insert(p.length, [el]);
          for (const [k, v] of Object.entries(part.attrs)) el.setAttribute(k, v as never);
        }
      }
    };
    for (let i = 1; i <= 490; i++) {
      pushParagraph([`Sentence ${i} records quarterly throughput across regional port terminals.`]);
    }
    for (let i = 1; i <= 3; i++) {
      pushParagraph([
        "See ",
        { type: DOCUMENT_CHIP_NODE, attrs: { documentId: `d${i}`, name: `Report ${i}.pdf` } },
        " for details.",
      ]);
    }
    for (let i = 1; i <= 2; i++) {
      pushParagraph([
        "Figure ",
        { type: "image", attrs: { src: PNG_DATA_URL, alt: `Map ${i}` } },
        " shows layout.",
      ]);
    }
    for (let i = 1; i <= 2; i++) {
      pushParagraph([
        "Exhibit ",
        {
          type: WORD_ATOM_NODE,
          attrs: { kind: "picture", label: `Diagram ${i}`, text: "", source: `p${i}`, hash: null },
        },
        " summarizes.",
      ]);
    }
    const q1 = randomUUID();
    const comp = new Y.XmlElement(COMPARISON_TABLE_NODE);
    richFrag.insert(richFrag.length, [comp]);
    comp.setAttribute("id", randomUUID());
    comp.setAttribute("questions", [{ id: q1, text: "Revenue", label: "Revenue" }] as never);
    const compRows: readonly (readonly [string, string, string])[] = [
      ["d1", "Alpha Co", "Revenue rose 12%."],
      ["d2", "Beta Co", "Revenue rose 8%."],
    ];
    for (const [docId, docName, ans] of compRows) {
      const row = new Y.XmlElement(COMPARISON_ROW_NODE);
      comp.insert(comp.length, [row]);
      row.setAttribute("documentId", docId);
      row.setAttribute("documentName", docName);
      const cell = new Y.XmlElement(COMPARISON_CELL_NODE);
      row.insert(0, [cell]);
      cell.setAttribute("questionId", q1);
      cell.setAttribute("status", "done");
      const p = new Y.XmlElement("paragraph");
      cell.insert(0, [p]);
      p.setAttribute("id", randomUUID());
      const t = new Y.XmlText();
      p.insert(0, [t]);
      t.insert(0, ans);
    }
    const chartEl = new Y.XmlElement(CHART_NODE);
    richFrag.insert(richFrag.length, [chartEl]);
    chartEl.setAttribute("id", randomUUID());
    chartEl.setAttribute("kind", "bar");
    chartEl.setAttribute("title", "Annual Output");
    chartEl.setAttribute("source", { kind: "figures" } as never);
    chartEl.setAttribute("data", {
      labelHeading: "Year",
      series: ["Output"],
      cutFrom: null,
      cutRows: [],
      rows: [
        {
          label: "2024",
          values: [
            {
              shown: "100",
              value: 100,
              unit: { kind: "plain" },
              scale: 1,
              from: { kind: "text", line: 1 },
            },
          ],
        },
        {
          label: "2025",
          values: [
            {
              shown: "120",
              value: 120,
              unit: { kind: "plain" },
              scale: 1,
              from: { kind: "text", line: 1 },
            },
          ],
        },
      ],
    } as never);
    const rich500 = namedNote(richFrag, { citation: () => null, waiting: "", busy: "" });
    const richBefore = [
      ...Array.from(
        { length: 490 },
        (_, i) =>
          `¶${i + 1} Sentence ${i + 1} records quarterly throughput across regional port terminals.`,
      ),
      "¶491 See  for details.",
      "¶492 See  for details.",
      "¶493 See  for details.",
      "¶494 Figure  shows layout.",
      "¶495 Figure  shows layout.",
      "¶496 Exhibit  summarizes.",
      "¶497 Exhibit  summarizes.",
      "¶498 Revenue rose 12%.",
      "¶499 Revenue rose 8%.",
      '¶500 ```chart\n{"kind":"bar","title":"Annual Output"}\n```',
    ].join("\n\n");
    const richExpected = [
      ...Array.from(
        { length: 490 },
        (_, i) =>
          `¶${i + 1} Sentence ${i + 1} records quarterly throughput across regional port terminals.`,
      ),
      "¶491 See Report 1.pdf for details.",
      "¶492 See Report 2.pdf for details.",
      "¶493 See Report 3.pdf for details.",
      `¶494 Figure ![Map 1](${PICTURE_IN_NOTE}) shows layout.`,
      `¶495 Figure ![Map 2](${PICTURE_IN_NOTE}) shows layout.`,
      "¶496 Exhibit Diagram 1 summarizes.",
      "¶497 Exhibit Diagram 2 summarizes.",
      "| Document | Revenue |\n| --- | --- |\n| Alpha Co | ¶498 Revenue rose 12%. |\n| Beta Co | ¶499 Revenue rose 8%. |",
      '¶500 | Year | Output |\n| --- | ---: |\n| 2024 | 100 |\n| 2025 | 120 |\n```chart\n{"kind":"bar","title":"Annual Output"}\n```\n2 values have no Citation.',
    ].join("\n\n");
    expect(rich500.text).toBe(richExpected);
    expect(plain500.text.length).toBe(39_782);
    expect(richBefore.length).toBe(39_269);
    expect(rich500.text.length).toBe(39_528);
  });
});
