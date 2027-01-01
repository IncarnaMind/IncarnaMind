/**
 * Word table rows and columns pair by origin identity rather than index (seeds 17000850, 17000958,
 * 17001564; column remove+add; row reorder), and Undo keeps vertical merges intact across AI row
 * suggestions (seed 17000309) (#5192).
 */
import crypto from "node:crypto";
import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import { namedNote, proposeNamed } from "../../src/core/agents/proposals";
import { child, descendants, parseXml } from "../../src/core/documents/formats/xml";
import { sliceOf } from "../../src/core/exports/packagePatch/text";
import { gridOf, resolveProposals } from "../../src/shared/proposals";
import { withProposalUndo } from "../../src/shared/proposalUndo";
import { layoutGrid } from "../../src/shared/tableRows";
import { optionsWith } from "../helpers/agentChanges";
import { createTempDataFolder, startCore } from "../helpers/core";
import { acceptedParagraphs, rejectedParagraphs, unzip } from "../helpers/docx";
import { editMind, resolveChanges } from "../helpers/minds";
import { packageFaults } from "../helpers/sentPackage";
import { walkWordFile } from "../helpers/sentWordWalk";
import { paragraph, run, tracked, wordFile } from "../helpers/word";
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

  test("regression seeds 17000309, 17000850, 17000958, and 17001564 pass end-to-end", async () => {
    for (const seed of [17000309, 17000850, 17000958, 17001564]) {
      const { steps, faults } = await walkWordFile(seed);
      expect(faults, `seed ${seed}: ${steps.join(" > ")}`).toEqual([]);
    }
  }, 60_000);
});
