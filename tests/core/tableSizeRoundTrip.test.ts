import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import type { Core } from "../../src/core";
import { namedNote, proposeNamed } from "../../src/core/agents/proposals";
import { MIND_CONTENT_FIELD } from "../../src/core/api";
import { openPackage } from "../../src/core/documents/formats/zip";
import { pxToTwips, twipsToExactPx } from "../../src/shared/lengthUnits";
import { decideProposals } from "../../src/shared/proposals";
import { wordFileOf, wordImportProgressOf } from "../../src/shared/wordFiles";
import { wordLookOf } from "../../src/shared/wordLook";
import { optionsWith } from "../helpers/agentChanges";
import { createTempDataFolder, startCore } from "../helpers/core";
import { connectToMind } from "../helpers/mindClient";
import { readMind, writeMind } from "../helpers/minds";
import { wordFile } from "../helpers/word";

async function importWord(core: Core, bytes: Buffer, name = "Table.docx") {
  const folder = await createTempDataFolder();
  const path = join(folder, name);
  await writeFile(path, bytes);
  const result = await core.importWordFile({ path, origin: "own" });
  if (!result.ok) throw new Error(`Refused: ${result.refusal}`);
  const client = await connectToMind(core, result.mind.id);
  await new Promise<void>((resolve) => {
    const check = () => {
      if (wordFileOf(client.doc) && wordImportProgressOf(client.doc) === null) {
        client.doc.off("update", check);
        resolve();
      }
    };
    client.doc.on("update", check);
    check();
  });
  return { mindId: result.mind.id, client };
}

async function documentXmlOf(docxBytes: Uint8Array): Promise<string> {
  const pkg = openPackage(docxBytes);
  const xml = await pkg.readText("word/document.xml");
  if (!xml) throw new Error("Missing word/document.xml");
  return xml;
}

function findTable(nodes: readonly Record<string, unknown>[]): Record<string, unknown> | null {
  for (const node of nodes) {
    if (node.type === "table") return node;
    const children = node.content;
    if (Array.isArray(children)) {
      const found = findTable(children as Record<string, unknown>[]);
      if (found) return found;
    }
  }
  return null;
}

describe("table dimensions round trip with Word and AI edits (#4045)", () => {
  test("a narrow, centred table and hand-set column widths & row heights survive Word export, import, drag and re-export", async () => {
    const core = startCore(await createTempDataFolder(), { systemRegion: () => "GB" });
    try {
      const mind = await core.createMind({ title: "Table round trip" });
      const setup = await core.getPageSetup(mind.id);
      expect(setup.unit).toBe("cm");

      const client = await connectToMind(core, mind.id);
      writeMind(client, [
        {
          type: "heading",
          attrs: { level: 1 },
          content: [{ type: "text", text: "Table round trip" }],
        },
        {
          type: "table",
          attrs: { align: "center" },
          content: [
            {
              type: "tableRow",
              attrs: { height: 48 },
              content: [
                {
                  type: "tableHeader",
                  attrs: { colspan: 1, rowspan: 1, colwidth: [120] },
                  content: [{ type: "paragraph", content: [{ type: "text", text: "Item" }] }],
                },
                {
                  type: "tableHeader",
                  attrs: { colspan: 1, rowspan: 1, colwidth: [240] },
                  content: [{ type: "paragraph", content: [{ type: "text", text: "Value" }] }],
                },
              ],
            },
            {
              type: "tableRow",
              attrs: { height: 64 },
              content: [
                {
                  type: "tableCell",
                  attrs: { colspan: 1, rowspan: 1, colwidth: [120] },
                  content: [{ type: "paragraph", content: [{ type: "text", text: "Alpha" }] }],
                },
                {
                  type: "tableCell",
                  attrs: { colspan: 1, rowspan: 1, colwidth: [240] },
                  content: [{ type: "paragraph", content: [{ type: "text", text: "42" }] }],
                },
              ],
            },
          ],
        },
      ]);
      await client.settled();

      // 1. Export native Note to Word: exact dxa widths (120*15=1800, 240*15=3600, total=5400), centred, fixed layout, row heights.
      const firstExport = await core.exportMind(mind.id, { format: "docx" });
      const firstXml = await documentXmlOf(firstExport.data);
      expect(firstXml).toContain('<w:tblW w:w="5400" w:type="dxa"/>');
      expect(firstXml).toContain('<w:jc w:val="center"/>');
      expect(firstXml).toContain('<w:tblLayout w:type="fixed"/>');
      expect(firstXml).toContain('<w:gridCol w:w="1800"/><w:gridCol w:w="3600"/>');
      expect(firstXml).toContain('<w:trHeight w:val="720" w:hRule="atLeast"/>');
      expect(firstXml).toContain('<w:trHeight w:val="960" w:hRule="atLeast"/>');

      // 2. Import into IncarnaMind: keeps narrow centred look, columns, and row heights.
      const imported = await importWord(core, Buffer.from(firstExport.data), "RoundTrip.docx");
      const importedJson = readMind(imported.client).toJSON() as {
        content?: Record<string, unknown>[];
      };
      const importedTable = findTable(importedJson.content ?? []);
      expect(importedTable?.attrs).toMatchObject({ align: "center" });
      const importedRows = importedTable?.content as Record<string, unknown>[];
      expect((importedRows[0]?.attrs as Record<string, unknown>)?.height).toBe(48);
      expect((importedRows[1]?.attrs as Record<string, unknown>)?.height).toBe(64);
      const look = wordLookOf(imported.client.doc);
      const lookKey = (importedTable?.attrs as Record<string, unknown>)?.wordLook as string;
      expect(look?.tables[lookKey]).toMatchObject({
        align: "center",
        fixed: true,
        columns: [90, 180], // 1800/20=90pt, 3600/20=180pt
      });

      // 3. Hand-resize the imported table's columns & row 1 height, then patch re-export and re-import.
      const updated = structuredClone(importedJson.content ?? []);
      const tbl = findTable(updated);
      const tblRows = tbl?.content as Record<string, unknown>[];
      for (const row of tblRows) {
        const cells = row.content as Record<string, unknown>[];
        if (cells[0]) {
          cells[0].attrs = { ...(cells[0].attrs as Record<string, unknown>), colwidth: [160] };
        }
        if (cells[1]) {
          cells[1].attrs = { ...(cells[1].attrs as Record<string, unknown>), colwidth: [200] };
        }
      }
      if (tblRows[1]) {
        tblRows[1].attrs = { ...(tblRows[1].attrs as Record<string, unknown>), height: 80 };
      }
      writeMind(imported.client, updated);
      await imported.client.settled();

      const secondExport = await core.exportMind(imported.mindId, { format: "docx" });
      const secondXml = await documentXmlOf(secondExport.data);
      expect(secondXml).toContain('<w:tblW w:w="5400" w:type="dxa"/>');
      expect(secondXml).toContain('<w:jc w:val="center"/>');
      expect(secondXml).toContain('<w:gridCol w:w="2400"/><w:gridCol w:w="3000"/>');
      expect(secondXml).toContain('<w:trHeight w:val="1200" w:hRule="atLeast"/>');

      const reimported = await importWord(core, Buffer.from(secondExport.data), "RoundTrip2.docx");
      const reimportedTable = findTable(
        (readMind(reimported.client).toJSON() as { content?: Record<string, unknown>[] }).content ??
          [],
      );
      expect(reimportedTable?.attrs).toMatchObject({ align: "center" });
      const reimportedRows = reimportedTable?.content as Record<string, unknown>[];
      expect((reimportedRows[1]?.attrs as Record<string, unknown>)?.height).toBe(80);
      const look2 = wordLookOf(reimported.client.doc);
      const lookKey2 = (reimportedTable?.attrs as Record<string, unknown>)?.wordLook as string;
      expect(look2?.tables[lookKey2]).toMatchObject({
        align: "center",
        columns: [120, 150], // 2400/20=120pt, 3000/20=150pt
      });
    } finally {
      await core.close();
    }
  });

  test("an imported Word file with a narrow centred table and merged cells round-trips intact after resizing", async () => {
    const core = startCore(await createTempDataFolder(), { systemRegion: () => "US" });
    try {
      const usMind = await core.createMind({ title: "US units" });
      expect((await core.getPageSetup(usMind.id)).unit).toBe("in");

      const body =
        "<w:tbl>" +
        '<w:tblPr><w:tblW w:w="4500" w:type="dxa"/><w:jc w:val="center"/><w:tblLayout w:type="fixed"/></w:tblPr>' +
        '<w:tblGrid><w:gridCol w:w="1500"/><w:gridCol w:w="1500"/><w:gridCol w:w="1500"/></w:tblGrid>' +
        '<w:tr><w:trPr><w:trHeight w:val="600" w:hRule="atLeast"/></w:trPr>' +
        '<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/><w:gridSpan w:val="2"/></w:tcPr><w:p><w:r><w:t>Span</w:t></w:r></w:p></w:tc>' +
        '<w:tc><w:tcPr><w:tcW w:w="1500" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>Right</w:t></w:r></w:p></w:tc></w:tr>' +
        '<w:tr><w:tc><w:tcPr><w:tcW w:w="1500" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc>' +
        '<w:tc><w:tcPr><w:tcW w:w="1500" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>B</w:t></w:r></w:p></w:tc>' +
        '<w:tc><w:tcPr><w:tcW w:w="1500" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>C</w:t></w:r></w:p></w:tc></w:tr>' +
        "</w:tbl>";
      const bytes = wordFile({ body });
      const imported = await importWord(core, bytes, "Merged.docx");

      const content = structuredClone(
        (readMind(imported.client).toJSON() as { content?: Record<string, unknown>[] }).content ??
          [],
      );
      const tbl = findTable(content);
      const rows = tbl?.content as Record<string, unknown>[];
      expect((rows[0]?.attrs as Record<string, unknown>)?.height).toBe(twipsToExactPx(600));
      // Resize columns to [120, 80, 100] (1800, 1200, 1500 twips). Merged cell spans 120+80=200 (3000 twips).
      const r0Cells = (rows[0]?.content ?? []) as Record<string, unknown>[];
      if (r0Cells[0]) {
        r0Cells[0].attrs = {
          ...(r0Cells[0].attrs as Record<string, unknown>),
          colwidth: [120, 80],
        };
      }
      if (r0Cells[1]) {
        r0Cells[1].attrs = { ...(r0Cells[1].attrs as Record<string, unknown>), colwidth: [100] };
      }
      const r1Cells = (rows[1]?.content ?? []) as Record<string, unknown>[];
      if (r1Cells[0]) {
        r1Cells[0].attrs = { ...(r1Cells[0].attrs as Record<string, unknown>), colwidth: [120] };
      }
      if (r1Cells[1]) {
        r1Cells[1].attrs = { ...(r1Cells[1].attrs as Record<string, unknown>), colwidth: [80] };
      }
      if (r1Cells[2]) {
        r1Cells[2].attrs = { ...(r1Cells[2].attrs as Record<string, unknown>), colwidth: [100] };
      }
      writeMind(imported.client, content);
      await imported.client.settled();

      const exported = await core.exportMind(imported.mindId, { format: "docx" });
      const xml = await documentXmlOf(exported.data);
      expect(xml).toContain('<w:jc w:val="center"/>');
      expect(xml).toContain(
        '<w:gridCol w:w="1800"/><w:gridCol w:w="1200"/><w:gridCol w:w="1500"/>',
      );
      expect(xml).toContain('<w:tcW w:w="3000" w:type="dxa"/>');
    } finally {
      await core.close();
    }
  });

  test("AI changes to a hand-sized table keep column widths and give an added column its neighbours' width", () => {
    const doc = new Y.Doc();
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    const cell = (type: "tableHeader" | "tableCell", text: string, width: number) => {
      const el = new Y.XmlElement(type);
      el.setAttribute("colspan", 1 as unknown as string);
      el.setAttribute("rowspan", 1 as unknown as string);
      el.setAttribute("colwidth", [width] as unknown as string);
      const p = new Y.XmlElement("paragraph");
      p.setAttribute("id", `init-${text}`);
      p.insert(0, [new Y.XmlText(text)]);
      el.insert(0, [p]);
      return el;
    };
    const row = (cells: Y.XmlElement[]) => {
      const r = new Y.XmlElement("tableRow");
      r.insert(0, cells);
      return r;
    };
    const table = new Y.XmlElement("table");
    table.setAttribute("id", "tbl-1");
    table.insert(0, [
      row([cell("tableHeader", "Item", 120), cell("tableHeader", "Notes", 240)]),
      row([cell("tableCell", "A", 120), cell("tableCell", "First", 240)]),
    ]);
    blocks.insert(0, [table]);

    // AI edits cell "First" -> "Updated", adds row "B", inserts middle column "Unit" (average of 120 & 240 = 180)
    // and appends edge column "Status" (inherits neighbour 240).
    const sent = [
      "| Item | Unit | Notes | Status |",
      "| --- | --- | --- | --- |",
      "| A | kg | Updated | Open |",
      "| B | kg | Second | Done |",
    ].join("\n");
    const read = namedNote(blocks, {
      citation: () => null,
      waiting: "(waiting)",
      busy: "(busy)",
    });
    const tableIdx = read.paragraphs.findIndex((p) => p.name === "¶1");
    expect(tableIdx).toBeGreaterThanOrEqual(0);
    let n = 0;
    doc.transact(() => {
      proposeNamed(
        blocks,
        read,
        [{ kind: "rewrite", at: tableIdx, text: sent }],
        optionsWith(() => `p-${++n}`),
      );
    });
    doc.transact(() => decideProposals(blocks, () => true, "accept"));

    const rows = (blocks.get(0) as Y.XmlElement).toArray() as Y.XmlElement[];
    expect(rows).toHaveLength(3);
    for (const r of rows) {
      const widths = (r.toArray() as Y.XmlElement[]).map((c) => c.getAttribute("colwidth"));
      expect(widths).toEqual([[120], [180], [240], [240]]);
    }
  });

  test("a native Note table sized to the page text width cap exports with exact unscaled twips", async () => {
    const core = startCore(await createTempDataFolder(), { systemRegion: () => "GB" });
    try {
      const mind = await core.createMind({ title: "Full page cap" });
      const setup = await core.getPageSetup(mind.id);
      const section = setup.sections[0];
      if (!section) throw new Error("Missing page setup section");
      const textTwips = section.width - section.margins.left - section.margins.right;
      const halfTwips = Math.floor(textTwips / 2);
      const otherTwips = textTwips - halfTwips;
      const w0 = twipsToExactPx(halfTwips);
      const w1 = twipsToExactPx(otherTwips);

      const client = await connectToMind(core, mind.id);
      writeMind(client, [
        {
          type: "table",
          content: [
            {
              type: "tableRow",
              content: [
                {
                  type: "tableHeader",
                  attrs: { colspan: 1, rowspan: 1, colwidth: [w0] },
                  content: [{ type: "paragraph", content: [{ type: "text", text: "Left" }] }],
                },
                {
                  type: "tableHeader",
                  attrs: { colspan: 1, rowspan: 1, colwidth: [w1] },
                  content: [{ type: "paragraph", content: [{ type: "text", text: "Right" }] }],
                },
              ],
            },
          ],
        },
      ]);
      await client.settled();

      const exported = await core.exportMind(mind.id, { format: "docx" });
      const xml = await documentXmlOf(exported.data);
      expect(pxToTwips(w0) + pxToTwips(w1)).toBe(textTwips);
      expect(xml).toContain(`<w:tblW w:w="${textTwips}" w:type="dxa"/>`);
      expect(xml).toContain(`<w:gridCol w:w="${halfTwips}"/><w:gridCol w:w="${otherTwips}"/>`);
    } finally {
      await core.close();
    }
  });

  test("rebuilding an imported table after adding a row preserves exact row height rules, and in-place resize updates vertically merged continuation cells", async () => {
    const core = startCore(await createTempDataFolder(), { systemRegion: () => "GB" });
    try {
      const body =
        "<w:tbl>" +
        '<w:tblPr><w:tblW w:w="4500" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>' +
        '<w:tblGrid><w:gridCol w:w="2250"/><w:gridCol w:w="2250"/></w:tblGrid>' +
        '<w:tr><w:trPr><w:trHeight w:val="600" w:hRule="exact"/></w:trPr>' +
        '<w:tc><w:tcPr><w:tcW w:w="2250" w:type="dxa"/><w:vMerge w:val="restart"/></w:tcPr><w:p><w:r><w:t>Span</w:t></w:r></w:p></w:tc>' +
        '<w:tc><w:tcPr><w:tcW w:w="2250" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>Top</w:t></w:r></w:p></w:tc></w:tr>' +
        "<w:tr>" +
        '<w:tc><w:tcPr><w:tcW w:w="2250" w:type="dxa"/><w:vMerge/></w:tcPr><w:p/></w:tc>' +
        '<w:tc><w:tcPr><w:tcW w:w="2250" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>Bottom</w:t></w:r></w:p></w:tc></w:tr>' +
        "</w:tbl>";
      const imported = await importWord(core, wordFile({ body }), "ExactAndVMerge.docx");

      const content = structuredClone(
        (readMind(imported.client).toJSON() as { content?: Record<string, unknown>[] }).content ??
          [],
      );
      const tbl = findTable(content);
      const rows = (tbl?.content ?? []) as Record<string, unknown>[];
      expect((rows[0]?.attrs as Record<string, unknown>)?.height).toBe(twipsToExactPx(600));
      expect((rows[0]?.attrs as Record<string, unknown>)?.heightRule).toBe("exact");

      // 1. In-place resize (same shape): change columns from [150, 150] -> [120, 180] (1800, 2700 twips).
      // Vertically merged continuation cell in row 1 must also get w:tcW="1800", not stale 2250.
      const r0Cells = (rows[0]?.content ?? []) as Record<string, unknown>[];
      const r1Cells = (rows[1]?.content ?? []) as Record<string, unknown>[];
      if (r0Cells[0]) {
        r0Cells[0].attrs = { ...(r0Cells[0].attrs as Record<string, unknown>), colwidth: [120] };
      }
      if (r0Cells[1]) {
        r0Cells[1].attrs = { ...(r0Cells[1].attrs as Record<string, unknown>), colwidth: [180] };
      }
      if (r1Cells[0]) {
        r1Cells[0].attrs = { ...(r1Cells[0].attrs as Record<string, unknown>), colwidth: [180] };
      }
      writeMind(imported.client, content);
      await imported.client.settled();

      const sameShapeExport = await core.exportMind(imported.mindId, { format: "docx" });
      const sameShapeXml = await documentXmlOf(sameShapeExport.data);
      expect(sameShapeXml).toContain('<w:gridCol w:w="1800"/><w:gridCol w:w="2700"/>');
      expect(sameShapeXml).toContain('<w:tcW w:w="1800" w:type="dxa"/><w:vMerge/>');
      expect(sameShapeXml).not.toContain('<w:tcW w:w="2250" w:type="dxa"/><w:vMerge/>');

      // 2. Add a row (triggers table rebuild in wordPatch): untouched row 0 must keep w:hRule="exact".
      rows.push({
        type: "tableRow",
        content: [
          {
            type: "tableCell",
            attrs: { colspan: 1, rowspan: 1, colwidth: [120] },
            content: [{ type: "paragraph", content: [{ type: "text", text: "New L" }] }],
          },
          {
            type: "tableCell",
            attrs: { colspan: 1, rowspan: 1, colwidth: [180] },
            content: [{ type: "paragraph", content: [{ type: "text", text: "New R" }] }],
          },
        ],
      });
      writeMind(imported.client, content);
      await imported.client.settled();

      const rebuiltExport = await core.exportMind(imported.mindId, { format: "docx" });
      const rebuiltXml = await documentXmlOf(rebuiltExport.data);
      expect(rebuiltXml).toContain('<w:trHeight w:val="600" w:hRule="exact"/>');
    } finally {
      await core.close();
    }
  });
});
