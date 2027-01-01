/**
 * Word table rows and columns pair by origin identity rather than index (seeds 17000850, 17000958,
 * 17001564; column remove+add; row reorder), and Undo keeps vertical merges intact across AI row
 * suggestions (seed 17000309) (#5192).
 */
import crypto from "node:crypto";
import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import { namedNote, proposeNamed } from "../../src/core/agents/proposals";
import type { AgentNoteChange } from "../../src/core/api";
import { child, descendants, parseXml } from "../../src/core/documents/formats/xml";
import { sliceOf } from "../../src/core/exports/packagePatch/text";
import { gridOf, pendingProposals, resolveProposals } from "../../src/shared/proposals";
import { withProposalUndo } from "../../src/shared/proposalUndo";
import { layoutGrid } from "../../src/shared/tableRows";
import { optionsWith } from "../helpers/agentChanges";
import { connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { createTempDataFolder, startCore } from "../helpers/core";
import { acceptedParagraphs, rejectedParagraphs, unzip } from "../helpers/docx";
import { connectToMind, type MindClient } from "../helpers/mindClient";
import { editMind, resolveChanges } from "../helpers/minds";
import { replyingModel } from "../helpers/models";
import { packageFaults } from "../helpers/sentPackage";
import { walkWordFile } from "../helpers/sentWordWalk";
import { PNG, paragraph, picture, run, tracked, wordFile } from "../helpers/word";
import { importWordBytes } from "../helpers/wordMinds";

const LUIS = 'w:author="Luis Ortega" w:date="2026-10-02T09:00:00Z"';
const NAMED = { citation: () => null, waiting: "", busy: "" };
const TRACK_TAG = /<w:(?:ins|del|cellIns|cellDel)\b/;

const cellXml = (inside: string, tcPr = "") =>
  `<w:tc><w:tcPr><w:tcW w:w="2400" w:type="dxa"/>${tcPr}</w:tcPr>${inside}</w:tc>`;

const tblXml = (cols: number, rows: string[]) =>
  `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid>${'<w:gridCol w:w="2400"/>'.repeat(cols)}</w:tblGrid>${rows.join("")}</w:tbl>`;

const newCell = (text: string) => ({
  type: "tableCell",
  attrs: { colspan: 1, rowspan: 1 },
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

const rowsXmlOf = (docXml: string): string[] =>
  descendants(parseXml(docXml), "w:tr").map((tr) => sliceOf(docXml, tr));

const cellsXmlOf = (docXml: string): string[][] =>
  descendants(parseXml(docXml), "w:tr").map((tr) =>
    descendants(tr, "w:tc").map((tc) => sliceOf(docXml, tc)),
  );

function suggestRow(blocks: Y.XmlFragment, cells: readonly string[]): string {
  const note = namedNote(blocks, NAMED);
  const [blockId, table] = [...note.tables][0] ?? [];
  if (!blockId || !table) throw new Error("No table found");
  const rows = table.rows.map((r) => r.cells.map((c) => c.shown));
  const [first = [], ...rest] = [...rows, [...cells]];
  const text = [first, first.map(() => "---"), ...rest]
    .map((r) => `| ${r.join(" | ")} |`)
    .join("\n");
  const at = note.paragraphs.findIndex((p) => p.blockId === blockId);
  const request = crypto.randomUUID();
  blocks.doc?.transact(() => {
    proposeNamed(blocks, note, [{ kind: "rewrite", at, text }], {
      ...optionsWith(() => crypto.randomUUID()),
      request,
    });
  }, "agent");
  return request;
}

function structured<T>(result: unknown): T {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  expect(isError ?? false, content?.[0]?.text).toBe(false);
  return structuredContent as T;
}

describe("Word table origin pairing and vertical-merge Undo (#5192)", () => {
  test("refusing a tracked row and adding a row leaves untouched rows unmarked in clean and tracked exports (seeds 17000850, 17000958, 17001564)", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    try {
      const original = wordFile({
        body: tblXml(2, [
          `<w:tr>${cellXml(paragraph(run("Income")))}${cellXml(paragraph(run("12,483")))}</w:tr>`,
          `<w:tr><w:trPr><w:ins w:id="108" ${LUIS}/></w:trPr>` +
            `${cellXml(paragraph(tracked("ins", 107, "Luis Ortega", "Draft row")))}` +
            `${cellXml(paragraph(tracked("ins", 106, "Luis Ortega", "93,656")))}</w:tr>`,
          `<w:tr>${cellXml(paragraph(run("The winter fund")))}${cellXml(paragraph(run("63,947")))}</w:tr>`,
        ]),
      });
      const { mindId, client } = await importWordBytes(core, dataDir, original, {
        name: "RefuseRowThenAdd.docx",
        origin: "own",
      });
      await resolveChanges(client, "reject");
      editMind(client, (blocks) => {
        blocks[0]?.content?.push({
          type: "tableRow",
          content: [newCell("East"), newCell("59,419")],
        });
        return blocks;
      });
      await client.settled();

      for (const trackChanges of [false, true]) {
        const { data } = await core.exportMind(mindId, {
          format: "docx",
          ...(trackChanges && { trackChanges: true }),
        });
        const parts = unzip(data);
        expect(packageFaults(parts)).toEqual([]);
        const xml = parts.get("word/document.xml")?.toString("utf8") ?? "";
        const trs = rowsXmlOf(xml);
        expect(trs).toHaveLength(3);
        expect(trs[0]).toContain("Income");
        expect(trs[0]).not.toMatch(TRACK_TAG);
        expect(trs[1]).toContain("The winter fund");
        expect(trs[1]).toContain("63,947");
        expect(trs[1]).not.toMatch(TRACK_TAG);
        expect(acceptedParagraphs(xml)).toEqual([
          "Income",
          "12,483",
          "The winter fund",
          "63,947",
          "East",
          "59,419",
        ]);
        if (trackChanges) {
          expect(trs[2]).toContain("<w:ins ");
          expect(trs[2]).not.toContain("<w:del ");
          expect(rejectedParagraphs(xml)).toEqual([
            "Income",
            "12,483",
            "The winter fund",
            "63,947",
          ]);
        } else {
          expect(trs[2]).not.toMatch(TRACK_TAG);
        }
      }
    } finally {
      core.close();
    }
  });

  test.each([
    ["middle", 1],
    ["last", 2],
  ] as const)(
    "deleting a plain %s row and adding a new row leaves untouched rows unmarked",
    async (_label, dropIndex) => {
      const dataDir = await createTempDataFolder();
      const core = startCore(dataDir);
      try {
        const original = wordFile({
          body: tblXml(2, [
            `<w:tr>${cellXml(paragraph(run("H1")))}${cellXml(paragraph(run("H2")))}</w:tr>`,
            `<w:tr>${cellXml(paragraph(run("Row1")))}${cellXml(paragraph(run("100")))}</w:tr>`,
            `<w:tr>${cellXml(paragraph(run("Row2")))}${cellXml(paragraph(run("200")))}</w:tr>`,
          ]),
        });
        const { mindId, client } = await importWordBytes(core, dataDir, original, {
          name: `DeletePlainRow-${dropIndex}.docx`,
          origin: "own",
        });
        editMind(client, (blocks) => {
          blocks[0]?.content?.splice(dropIndex, 1);
          blocks[0]?.content?.push({
            type: "tableRow",
            content: [newCell("NewRow"), newCell("300")],
          });
          return blocks;
        });
        await client.settled();

        const keptLabel = dropIndex === 1 ? "Row2" : "Row1";
        const droppedLabel = dropIndex === 1 ? "Row1" : "Row2";
        for (const trackChanges of [false, true]) {
          const { data } = await core.exportMind(mindId, {
            format: "docx",
            ...(trackChanges && { trackChanges: true }),
          });
          const parts = unzip(data);
          expect(packageFaults(parts)).toEqual([]);
          const xml = parts.get("word/document.xml")?.toString("utf8") ?? "";
          const trs = rowsXmlOf(xml);
          const header = trs.find((tr) => tr.includes("H1"));
          const kept = trs.find((tr) => tr.includes(keptLabel));
          expect(header).not.toMatch(TRACK_TAG);
          expect(kept).not.toMatch(TRACK_TAG);
          expect(acceptedParagraphs(xml)).toContain(keptLabel);
          expect(acceptedParagraphs(xml)).toContain("NewRow");
          expect(acceptedParagraphs(xml)).not.toContain(droppedLabel);
          if (trackChanges) {
            expect(trs).toHaveLength(4);
            expect(rejectedParagraphs(xml)).toEqual(["H1", "H2", "Row1", "100", "Row2", "200"]);
          } else {
            expect(trs).toHaveLength(3);
            for (const tr of trs) expect(tr).not.toMatch(TRACK_TAG);
          }
        }
      } finally {
        core.close();
      }
    },
  );

  test.each([
    ["plain middle", 1, false],
    ["plain last", 2, false],
    ["refused tracked", 1, true],
  ] as const)(
    "removing a %s column and adding a column leaves untouched columns unmarked in clean and tracked exports",
    async (_label, dropCol, trackedCol) => {
      const dataDir = await createTempDataFolder();
      const core = startCore(dataDir);
      try {
        const insCol = `<w:cellIns w:id="101" ${LUIS}/>`;
        const col1H = trackedCol
          ? cellXml(paragraph(tracked("ins", 102, "Luis Ortega", "H2")), insCol)
          : cellXml(paragraph(run("H2")));
        const col1B = trackedCol
          ? cellXml(paragraph(tracked("ins", 103, "Luis Ortega", "B1")), insCol)
          : cellXml(paragraph(run("B1")));
        const original = wordFile({
          body: tblXml(3, [
            `<w:tr>${cellXml(paragraph(run("H1")))}${col1H}${cellXml(paragraph(run("H3")))}</w:tr>`,
            `<w:tr>${cellXml(paragraph(run("A1")))}${col1B}${cellXml(paragraph(run("C1")))}</w:tr>`,
          ]),
        });
        const { mindId, client } = await importWordBytes(core, dataDir, original, {
          name: `RemoveAddCol-${dropCol}-${trackedCol}.docx`,
          origin: "own",
        });
        if (trackedCol) await resolveChanges(client, "reject");
        editMind(client, (blocks) => {
          for (const [ri, row] of (blocks[0]?.content ?? []).entries()) {
            if (!trackedCol) row.content?.splice(dropCol, 1);
            row.content?.push(newCell(ri === 0 ? "H4" : "D1"));
          }
          return blocks;
        });
        await client.settled();

        const keptH = dropCol === 1 ? "H3" : "H2";
        const keptV = dropCol === 1 ? "C1" : "B1";
        for (const trackChanges of [false, true]) {
          const { data } = await core.exportMind(mindId, {
            format: "docx",
            ...(trackChanges && { trackChanges: true }),
          });
          const parts = unzip(data);
          expect(packageFaults(parts)).toEqual([]);
          const xml = parts.get("word/document.xml")?.toString("utf8") ?? "";
          const byRow = cellsXmlOf(xml);
          for (const [ri, rowCells] of byRow.entries()) {
            const c0 = rowCells.find((tc) => tc.includes(ri === 0 ? "H1" : "A1"));
            const cKept = rowCells.find((tc) => tc.includes(ri === 0 ? keptH : keptV));
            const cNew = rowCells.find((tc) => tc.includes(ri === 0 ? "H4" : "D1"));
            expect(c0).not.toMatch(TRACK_TAG);
            expect(cKept).not.toMatch(TRACK_TAG);
            if (trackChanges) {
              expect(cNew).toContain("<w:cellIns ");
              expect(cNew).toContain("<w:ins ");
              expect(cNew).not.toContain("<w:del ");
            } else {
              expect(cNew).not.toMatch(TRACK_TAG);
            }
          }
          expect(acceptedParagraphs(xml)).toEqual(["H1", keptH, "H4", "A1", keptV, "D1"]);
          if (trackChanges) {
            expect(rejectedParagraphs(xml)).toEqual(
              trackedCol ? ["H1", "H3", "A1", "C1"] : ["H1", "H2", "H3", "A1", "B1", "C1"],
            );
          }
        }
      } finally {
        core.close();
      }
    },
  );

  test("moving a row leaves unmoved rows unmarked and tracks the move cleanly", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    try {
      const original = wordFile({
        body: tblXml(2, [
          `<w:tr>${cellXml(paragraph(run("H1")))}${cellXml(paragraph(run("H2")))}</w:tr>`,
          `<w:tr>${cellXml(paragraph(run("Row1")))}${cellXml(paragraph(run("100")))}</w:tr>`,
          `<w:tr>${cellXml(paragraph(run("Row2")))}${cellXml(paragraph(run("200")))}</w:tr>`,
        ]),
      });
      const { mindId, client } = await importWordBytes(core, dataDir, original, {
        name: "MoveRow.docx",
        origin: "own",
      });
      editMind(client, (blocks) => {
        const rows = blocks[0]?.content;
        if (rows && rows.length === 3) {
          const [moved] = rows.splice(2, 1);
          if (moved) rows.splice(1, 0, moved);
        }
        return blocks;
      });
      await client.settled();

      for (const trackChanges of [false, true]) {
        const { data } = await core.exportMind(mindId, {
          format: "docx",
          ...(trackChanges && { trackChanges: true }),
        });
        const parts = unzip(data);
        expect(packageFaults(parts)).toEqual([]);
        const xml = parts.get("word/document.xml")?.toString("utf8") ?? "";
        const trs = rowsXmlOf(xml);
        const h = trs.find((tr) => tr.includes("H1"));
        const r1 = trs.find((tr) => tr.includes("Row1"));
        expect(h).not.toMatch(TRACK_TAG);
        expect(r1).not.toMatch(TRACK_TAG);
        expect(acceptedParagraphs(xml)).toEqual(["H1", "H2", "Row2", "200", "Row1", "100"]);
        if (trackChanges) {
          expect(trs).toHaveLength(4);
          expect(rejectedParagraphs(xml)).toEqual(["H1", "H2", "Row1", "100", "Row2", "200"]);
        } else {
          expect(trs).toHaveLength(3);
          for (const tr of trs) expect(tr).not.toMatch(TRACK_TAG);
        }
      }
    } finally {
      core.close();
    }
  });

  test("undoing row deletions inside a 3-row vertical merge keeps AI row outside the merge and restores w:vMerge byte-for-byte (seed 17000309)", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    try {
      const original = wordFile({
        body: tblXml(3, [
          `<w:tr>${cellXml(paragraph(run("Terms")))}${cellXml(paragraph(run("North")))}${cellXml(paragraph(run("30,103")))}</w:tr>`,
          `<w:tr>${cellXml(paragraph(run("Staff")), '<w:vMerge w:val="restart"/>')}${cellXml(paragraph(run("Winter")))}${cellXml(paragraph(run("93,640")))}</w:tr>`,
          `<w:tr><w:trPr><w:del w:id="106" ${LUIS}/></w:trPr>${cellXml(paragraph(""), "<w:vMerge/>")}${cellXml(paragraph(run("North")))}${cellXml(paragraph(run("80,368")))}</w:tr>`,
          `<w:tr>${cellXml(paragraph(""), "<w:vMerge/>")}${cellXml(paragraph(run("Port")))}${cellXml(paragraph(run("39,337")))}</w:tr>`,
        ]),
      });
      const { mindId, client } = await importWordBytes(core, dataDir, original, {
        name: "VerticalMergeUndo.docx",
        origin: "own",
      });
      const undo = withProposalUndo(
        new Y.UndoManager(client.blocks, { trackedOrigins: new Set([null, "editor"]) }),
      );

      // Step 1: accept Row 2's deletion (rowspan 3 -> 2).
      await resolveChanges(client, "accept");
      undo.stopCapturing();
      // Step 2: remove Row 3 (rowspan 2 -> 1).
      editMind(client, (blocks) => {
        const rows = blocks[0]?.content;
        if (rows && rows.length === 3) {
          rows.pop();
          const c0 = rows[1]?.content?.[0];
          if (c0?.attrs) c0.attrs.rowspan = 1;
        }
        return blocks;
      });
      await client.settled();
      undo.stopCapturing();
      // Step 3: AI suggests a new 3-cell row.
      const aiRequest = suggestRow(client.blocks, ["East", "44,738", "70,223"]);
      await client.settled();

      // Undo Step 2 and Step 1: vertical merge is restored with uniform width 3 and AI row outside it.
      undo.undo();
      undo.undo();
      await client.settled();
      const tbl = client.blocks
        .toArray()
        .find((b): b is Y.XmlElement => b instanceof Y.XmlElement && b.nodeName === "table");
      expect(tbl).toBeDefined();
      if (tbl) expect(layoutGrid(gridOf(tbl)).widths).toEqual([3, 3, 3, 3, 3]);

      // Exporting with the AI row still pending keeps w:vMerge intact in both clean and tracked files.
      for (const trackChanges of [false, true]) {
        const { data } = await core.exportMind(mindId, {
          format: "docx",
          ...(trackChanges && { trackChanges: true }),
        });
        const parts = unzip(data);
        expect(packageFaults(parts)).toEqual([]);
        const xml = parts.get("word/document.xml")?.toString("utf8") ?? "";
        const vMerges = descendants(parseXml(xml), "w:tc")
          .map((tc) => child(child(tc, "w:tcPr") ?? tc, "w:vMerge"))
          .filter((each) => each !== undefined);
        expect(vMerges).toHaveLength(3);
      }

      // Rejecting the AI row restores the original Word file byte-for-byte.
      client.doc.transact(
        () => resolveProposals(client.blocks, (ref) => ref.request === aiRequest, "reject"),
        "agent",
      );
      await client.settled();
      const restored = await core.exportMind(mindId, { format: "docx" });
      expect(unzip(restored.data).get("word/document.xml")?.toString("utf8")).toBe(
        unzip(original).get("word/document.xml")?.toString("utf8"),
      );
    } finally {
      core.close();
    }
  });

  test("moving a styled row preserves height, header, shading, borders, widths, vertical alignment, picture, and content controls without clashing ids", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    try {
      const styledCell = (width: number, inside: string, extraPr = "") =>
        `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>${extraPr}</w:tcPr>${inside}</w:tc>`;
      const lookPr =
        '<w:tcBorders><w:top w:val="single" w:sz="8" w:space="0" w:color="1F4E79"/></w:tcBorders>' +
        '<w:shd w:val="clear" w:color="auto" w:fill="D9E1F2"/>' +
        '<w:vAlign w:val="center"/>';
      const inlineSdt = `<w:sdt><w:sdtPr><w:id w:val="9001"/></w:sdtPr><w:sdtContent>${run("Tagged")}</w:sdtContent></w:sdt>`;
      const blockSdt =
        `<w:sdt><w:sdtPr><w:id w:val="9002"/></w:sdtPr><w:sdtContent>` +
        `${paragraph(run("Controlled"), { paraId: "22222222" })}</w:sdtContent></w:sdt>`;
      const original = wordFile({
        media: { rIdImg1: { name: "media/image1.png", data: PNG } },
        body:
          `<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="dxa"/></w:tblPr>` +
          `<w:tblGrid><w:gridCol w:w="3200"/><w:gridCol w:w="1800"/></w:tblGrid>` +
          `<w:tr><w:trPr><w:tblHeader/></w:trPr>${styledCell(3200, paragraph(run("H1")))}${styledCell(1800, paragraph(run("H2")))}</w:tr>` +
          `<w:tr>${styledCell(3200, paragraph(run("Row1")))}${styledCell(1800, paragraph(run("100")))}</w:tr>` +
          `<w:tr><w:trPr><w:trHeight w:val="720" w:hRule="exact"/><w:tblHeader/></w:trPr>` +
          `${styledCell(3200, paragraph(`${inlineSdt}${picture("rIdImg1", "Seal")}`, { paraId: "11111111" }), lookPr)}` +
          `${styledCell(1800, blockSdt, lookPr)}</w:tr>` +
          `</w:tbl>`,
      });
      const { mindId, client } = await importWordBytes(core, dataDir, original, {
        name: "MovedRowLooks.docx",
        origin: "own",
      });
      // Move the styled row above Row1 so it falls outside the longest increasing base-row run.
      editMind(client, (blocks) => {
        const rows = blocks[0]?.content;
        if (rows && rows.length === 3) {
          const [moved] = rows.splice(2, 1);
          if (moved) {
            for (const cell of moved.content ?? []) cell.type = "tableHeader";
            rows.splice(1, 0, moved);
          }
        }
        return blocks;
      });
      await client.settled();

      const { data } = await core.exportMind(mindId, { format: "docx", trackChanges: true });
      const parts = unzip(data);
      expect(packageFaults(parts)).toEqual([]);
      const xml = parts.get("word/document.xml")?.toString("utf8") ?? "";
      const trs = rowsXmlOf(xml);
      expect(trs).toHaveLength(4);
      const inserted = trs.find((tr) => tr.includes("Tagged") && /<w:trPr>.*<w:ins\b/.test(tr));
      const deleted = trs.find((tr) => tr.includes("Tagged") && /<w:trPr>.*<w:del\b/.test(tr));
      expect(inserted).toBeDefined();
      expect(deleted).toBeDefined();
      // Moved row keeps every visual property, picture, and content control.
      expect(inserted).toContain('<w:trHeight w:val="720" w:hRule="exact"/>');
      expect(inserted).toContain("<w:tblHeader/>");
      expect(inserted).toContain('w:fill="D9E1F2"');
      expect(inserted).toContain('w:color="1F4E79"');
      expect(inserted).toContain('<w:tcW w:w="3200" w:type="dxa"/>');
      expect(inserted).toContain('<w:tcW w:w="1800" w:type="dxa"/>');
      expect(inserted).toContain('<w:vAlign w:val="center"/>');
      expect(inserted).toContain("<w:drawing>");
      expect(inserted).toContain('r:embed="rIdImg1"');
      expect(inserted).toContain('<w:id w:val="9001"/>');
      expect(inserted).toContain('<w:id w:val="9002"/>');
      // Deleted copy at the old place strips clashing paraIds, sdt ids, and non-copyable drawing.
      expect(deleted).not.toContain('w14:paraId="11111111"');
      expect(deleted).not.toContain('w14:paraId="22222222"');
      expect(deleted).not.toContain('<w:id w:val="9001"/>');
      expect(deleted).not.toContain('<w:id w:val="9002"/>');
      expect(deleted).not.toContain("<w:drawing>");
      expect(acceptedParagraphs(xml)).toEqual(["H1", "H2", "Tagged", "Controlled", "Row1", "100"]);
      expect(rejectedParagraphs(xml)).toEqual(["H1", "H2", "Row1", "100", "Tagged", "Controlled"]);
    } finally {
      core.close();
    }
  });

  test("vertical-merge Undo keeps core.undoAgentChange, Redo/Undo, and two open windows aligned", async () => {
    const { core } = await startAgentsCore(replyingModel());
    const folder = await core.createLibraryGroup({ name: "Work", description: "" });
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      folderIds: [folder.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    const { mindId } = structured<{ mindId: string }>(
      await agent.callTool({
        name: "create_mind",
        arguments: {
          title: "MergeUndo",
          markdown:
            "| Group | Item | Amount |\n| --- | --- | --- |\n| Staff | Winter | 93,640 |\n| A | North | 80,368 |\n| B | Port | 39,337 |",
        },
      }),
    );
    const changes: AgentNoteChange[] = [];
    core.on("agents.noteChanged", (change) => changes.push(change));

    const win1 = await connectToMind(core, mindId);
    const win2 = await connectToMind(core, mindId);
    // Turn rows 1..3 into a 3-row vertical merge in column 0.
    const tableBlock = (
      blocks: { type?: string; content?: { content?: { attrs?: Record<string, unknown> }[] }[] }[],
    ) => blocks.find((b) => b.type === "table");
    editMind(win1, (blocks) => {
      const rows = tableBlock(blocks)?.content ?? [];
      const head = rows[1]?.content?.[0];
      if (head) head.attrs = { ...head.attrs, rowspan: 3 };
      rows[2]?.content?.shift();
      rows[3]?.content?.shift();
      return blocks;
    });
    await win1.settled();
    await win2.settled();

    const tableTexts = (client: MindClient) => {
      const tbl = client.blocks
        .toArray()
        .find((b): b is Y.XmlElement => b instanceof Y.XmlElement && b.nodeName === "table");
      if (!tbl) return { widths: [] as number[], rows: [] as string[][] };
      return {
        widths: layoutGrid(gridOf(tbl)).widths,
        rows: tbl
          .toArray()
          .filter((r): r is Y.XmlElement => r instanceof Y.XmlElement)
          .map((r) =>
            r
              .toArray()
              .filter((c): c is Y.XmlElement => c instanceof Y.XmlElement)
              .map((c) => c.toString().replace(/<[^>]+>/g, "")),
          ),
      };
    };

    const undo1 = withProposalUndo(
      new Y.UndoManager(win1.blocks, { trackedOrigins: new Set([null, "editor"]) }),
    );

    // Step 1 & Step 2: Window 1 removes both continuation rows of the vertical merge (rowspan 3 -> 2 -> 1).
    editMind(win1, (blocks) => {
      const rows = tableBlock(blocks)?.content ?? [];
      rows.splice(2, 1);
      const head = rows[1]?.content?.[0];
      if (head?.attrs) head.attrs.rowspan = 2;
      return blocks;
    });
    await win1.settled();
    await win2.settled();
    undo1.stopCapturing();

    editMind(win1, (blocks) => {
      const rows = tableBlock(blocks)?.content ?? [];
      rows.pop();
      const head = rows[1]?.content?.[0];
      if (head?.attrs) head.attrs.rowspan = 1;
      return blocks;
    });
    await win1.settled();
    await win2.settled();
    undo1.stopCapturing();

    // Step 3: Agent appends a full-width row to its own Note (applied with an undo step).
    const read = structured<{ version: string; markdown: string }>(
      await agent.callTool({
        name: "read_mind",
        arguments: { mindId, named: true },
      }),
    );
    const tblRef = /(¶\d+)✓? Group \|/.exec(read.markdown)?.[1];
    expect(tblRef).toBeDefined();
    const append = structured<{ status: string }>(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId,
          version: read.version,
          changes: [
            {
              paragraph: tblRef,
              text: "| Group | Item | Amount |\n| --- | --- | --- |\n| Staff | Winter | 93,640 |\n| East | Harbor | 44,738 |",
            },
          ],
        },
      }),
    );
    expect(append.status).toBe("applied");
    await win1.settled();
    await win2.settled();
    const step = changes.at(-1)?.step ?? "";
    expect(step).not.toBe("");

    // Step 4: Window 1 undoes both deletions, restoring the 3-row vertical merge in exact order.
    undo1.undo();
    undo1.undo();
    await win1.settled();
    await win2.settled();
    const afterUndo = [
      ["Group", "Item", "Amount"],
      ["Staff", "Winter", "93,640"],
      ["North", "80,368"],
      ["Port", "39,337"],
      ["East", "Harbor", "44,738"],
    ];
    expect(tableTexts(win1)).toEqual({ widths: [3, 3, 3, 3, 3], rows: afterUndo });
    expect(tableTexts(win2)).toEqual({ widths: [3, 3, 3, 3, 3], rows: afterUndo });

    // (b) User's Redo (both steps) and then Undo again across both windows.
    undo1.redo();
    undo1.redo();
    await win1.settled();
    await win2.settled();
    const afterRedo = [
      ["Group", "Item", "Amount"],
      ["Staff", "Winter", "93,640"],
      ["East", "Harbor", "44,738"],
    ];
    expect(tableTexts(win1)).toEqual({ widths: [3, 3, 3], rows: afterRedo });
    expect(tableTexts(win2)).toEqual({ widths: [3, 3, 3], rows: afterRedo });

    undo1.undo();
    undo1.undo();
    await win1.settled();
    await win2.settled();
    expect(tableTexts(win1)).toEqual({ widths: [3, 3, 3, 3, 3], rows: afterUndo });
    expect(tableTexts(win2)).toEqual({ widths: [3, 3, 3, 3, 3], rows: afterUndo });

    // (a) core.undoAgentChange takes the AI row away cleanly on both windows (no clone left).
    expect(await core.undoAgentChange(step)).toBe("done");
    await win1.settled();
    await win2.settled();
    const withoutAi = [
      ["Group", "Item", "Amount"],
      ["Staff", "Winter", "93,640"],
      ["North", "80,368"],
      ["Port", "39,337"],
    ];
    expect(tableTexts(win1)).toEqual({ widths: [3, 3, 3, 3], rows: withoutAi });
    expect(tableTexts(win2)).toEqual({ widths: [3, 3, 3, 3], rows: withoutAi });

    // core.redoAgentChange brings the AI row back outside the merge, and Undo removes it again.
    expect(await core.redoAgentChange(step)).toBe("done");
    await win1.settled();
    await win2.settled();
    expect(tableTexts(win1)).toEqual({ widths: [3, 3, 3, 3, 3], rows: afterUndo });
    expect(tableTexts(win2)).toEqual({ widths: [3, 3, 3, 3, 3], rows: afterUndo });
    expect(await core.undoAgentChange(step)).toBe("done");
    await win1.settled();
    await win2.settled();
    expect(tableTexts(win1)).toEqual({ widths: [3, 3, 3, 3], rows: withoutAi });
    expect(tableTexts(win2)).toEqual({ widths: [3, 3, 3, 3], rows: withoutAi });
  });

  test.each(["accept", "reject"] as const)(
    "vertical-merge Undo followed by %s of the proposed AI row stays aligned across two windows",
    async (decision) => {
      const dataDir = await createTempDataFolder();
      const core = startCore(dataDir);
      try {
        const original = wordFile({
          body: tblXml(3, [
            `<w:tr>${cellXml(paragraph(run("Terms")))}${cellXml(paragraph(run("North")))}${cellXml(paragraph(run("30,103")))}</w:tr>`,
            `<w:tr>${cellXml(paragraph(run("Staff")), '<w:vMerge w:val="restart"/>')}${cellXml(paragraph(run("Winter")))}${cellXml(paragraph(run("93,640")))}</w:tr>`,
            `<w:tr>${cellXml(paragraph(""), "<w:vMerge/>")}${cellXml(paragraph(run("North")))}${cellXml(paragraph(run("80,368")))}</w:tr>`,
            `<w:tr>${cellXml(paragraph(""), "<w:vMerge/>")}${cellXml(paragraph(run("Port")))}${cellXml(paragraph(run("39,337")))}</w:tr>`,
          ]),
        });
        const { mindId, client: win1 } = await importWordBytes(core, dataDir, original, {
          name: `TwoWinMerge-${decision}.docx`,
          origin: "own",
        });
        const win2 = await connectToMind(core, mindId);
        const undo1 = withProposalUndo(
          new Y.UndoManager(win1.blocks, { trackedOrigins: new Set([null, "editor"]) }),
        );
        editMind(win1, (blocks) => {
          const rows = blocks[0]?.content ?? [];
          rows.splice(2, 1);
          const head = rows[1]?.content?.[0];
          if (head?.attrs) head.attrs.rowspan = 2;
          return blocks;
        });
        await win1.settled();
        await win2.settled();
        undo1.stopCapturing();

        editMind(win1, (blocks) => {
          const rows = blocks[0]?.content ?? [];
          rows.pop();
          const head = rows[1]?.content?.[0];
          if (head?.attrs) head.attrs.rowspan = 1;
          return blocks;
        });
        await win1.settled();
        await win2.settled();
        undo1.stopCapturing();

        const aiRequest = suggestRow(win1.blocks, ["East", "44,738", "70,223"]);
        await win1.settled();
        await win2.settled();

        undo1.undo();
        undo1.undo();
        await win1.settled();
        await win2.settled();
        // Redo then Undo again before deciding in the second window.
        undo1.redo();
        undo1.redo();
        await win1.settled();
        await win2.settled();
        undo1.undo();
        undo1.undo();
        await win1.settled();
        await win2.settled();

        win2.doc.transact(
          () => resolveProposals(win2.blocks, (ref) => ref.request === aiRequest, decision),
          "agent",
        );
        await win2.settled();
        await win1.settled();

        for (const client of [win1, win2]) {
          expect(pendingProposals(client.blocks)).toEqual([]);
          const tbl = client.blocks
            .toArray()
            .find((b): b is Y.XmlElement => b instanceof Y.XmlElement && b.nodeName === "table");
          expect(tbl).toBeDefined();
          if (tbl) {
            expect(layoutGrid(gridOf(tbl)).widths).toEqual(
              decision === "accept" ? [3, 3, 3, 3, 3] : [3, 3, 3, 3],
            );
          }
        }
        const exported = await core.exportMind(mindId, { format: "docx" });
        const parts = unzip(exported.data);
        expect(packageFaults(parts)).toEqual([]);
        const xml = parts.get("word/document.xml")?.toString("utf8") ?? "";
        if (decision === "reject") {
          expect(xml).toBe(unzip(original).get("word/document.xml")?.toString("utf8"));
        } else {
          expect(acceptedParagraphs(xml)).toContain("East");
          expect(acceptedParagraphs(xml)).toContain("Port");
          const vMerges = descendants(parseXml(xml), "w:tc")
            .map((tc) => child(child(tc, "w:tcPr") ?? tc, "w:vMerge"))
            .filter((each) => each !== undefined);
          expect(vMerges).toHaveLength(3);
        }
      } finally {
        core.close();
      }
    },
  );

  test("regression seeds 17000309, 17000850, 17000958, and 17001564 pass end-to-end", async () => {
    for (const seed of [17000309, 17000850, 17000958, 17001564]) {
      const { steps, faults } = await walkWordFile(seed);
      expect(faults, `seed ${seed}: ${steps.join(" > ")}`).toEqual([]);
    }
  }, 60_000);
});
