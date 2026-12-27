/**
 * Imported Word table revision marks (`w:cellDel`, `w:cellIns`, `w:cellMerge`, `w:trPr/w:del`,
 * `w:trPr/w:ins`) leave no trace once resolved or superseded in the Note, in both same-shape and
 * rebuilt tables and in both tracked and clean copies (seed 15021916).
 */
import type { JSONContent } from "@tiptap/core";
import { afterEach, describe, expect, test } from "vitest";
import type { Core } from "../../src/core";
import { extractDocx } from "../../src/core/documents/formats/docx";
import { child, elements, parseXml } from "../../src/core/documents/formats/xml";
import { resolveProposals } from "../../src/shared/proposals";
import { createTempDataFolder, startCore } from "../helpers/core";
import { acceptedParagraphs, rejectedParagraphs, unzip } from "../helpers/docx";
import { editMind } from "../helpers/minds";
import { paragraph, wordFile } from "../helpers/word";
import { importWordBytes } from "../helpers/wordMinds";

const docXml = (data: Uint8Array) =>
  unzip(Buffer.from(data)).get("word/document.xml")?.toString("utf8") ?? "";

const openCores: Core[] = [];
afterEach(() => {
  for (const core of openCores.splice(0)) core.close();
});

async function startWith(body: string, name = "Table.docx") {
  const core = startCore(await createTempDataFolder());
  openCores.push(core);
  await core.updateSettings({ user: { authorName: "Robin Vale", language: "en" } });
  const { mindId, client } = await importWordBytes(
    core,
    await createTempDataFolder(),
    wordFile({ body: body + paragraph("End.") }),
    { name, origin: "own" },
  );
  await client.settled();
  return { core, mindId, client };
}

const extraRow = (cells: string[]): JSONContent => ({
  type: "tableRow",
  content: cells.map((text) => ({
    type: "tableCell",
    attrs: { colspan: 1, rowspan: 1 },
    content: [{ type: "paragraph", content: text ? [{ type: "text", text }] : [] }],
  })),
});

describe("resolved Word table revision marks (seed 15021916)", () => {
  const DELETED_COLUMN_XML =
    `<w:tbl><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>` +
    `<w:tr><w:tc><w:p><w:r><w:t>Item</w:t></w:r></w:p></w:tc>` +
    `<w:tc><w:tcPr><w:cellDel w:id="10" w:author="Alex" w:date="2026-11-01T00:00:00Z"/></w:tcPr><w:p><w:del w:id="11" w:author="Alex" w:date="2026-11-01T00:00:00Z"><w:r><w:delText>Cost</w:delText></w:r></w:del></w:p></w:tc></w:tr>` +
    `<w:tr><w:tc><w:p><w:r><w:t>North</w:t></w:r></w:p></w:tc>` +
    `<w:tc><w:tcPr><w:cellDel w:id="12" w:author="Alex" w:date="2026-11-01T00:00:00Z"/></w:tcPr><w:p><w:del w:id="13" w:author="Alex" w:date="2026-11-01T00:00:00Z"><w:r><w:delText>69,405</w:delText></w:r></w:del></w:p></w:tc></w:tr>` +
    `<w:tr><w:tc><w:p><w:r><w:t>Blank</w:t></w:r></w:p></w:tc>` +
    `<w:tc><w:tcPr><w:cellDel w:id="14" w:author="Alex" w:date="2026-11-01T00:00:00Z"/></w:tcPr><w:p/></w:tc></w:tr>` +
    `</w:tbl>`;

  test.each(["same-shape", "rebuilt"] as const)(
    "refusing a tracked column deletion keeps 69,405 without w:cellDel in tracked and clean copies (%s)",
    async (mode) => {
      const { core, mindId, client } = await startWith(DELETED_COLUMN_XML);
      client.doc.transact(() => {
        resolveProposals(client.blocks, () => true, "reject");
      }, "user");
      if (mode === "rebuilt") {
        editMind(client, (blocks) =>
          blocks.map((block) =>
            block.type === "table"
              ? { ...block, content: [...(block.content ?? []), extraRow(["South", "12,300"])] }
              : block,
          ),
        );
      }
      await client.settled();

      for (const options of [
        { format: "docx" as const, trackChanges: true },
        { format: "docx" as const, cleanCopy: true },
      ]) {
        const exported = await core.exportMind(mindId, options);
        const xml = docXml(exported.data);
        expect(xml).not.toContain("w:cellDel");
        expect(acceptedParagraphs(xml)).toContain("69,405");
        expect(rejectedParagraphs(xml)).toContain("69,405");
        expect(exported.word?.notKept ?? []).toEqual([]);
        const readBack = await extractDocx(exported.data);
        expect(readBack.units.map((u) => u.text).join("\n")).toContain("69,405");
      }
    },
  );

  test.each(["same-shape", "rebuilt"] as const)(
    "accepting a tracked column insertion drops w:cellIns so Reject All keeps the accepted column (%s)",
    async (mode) => {
      const xmlIn =
        `<w:tbl><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>` +
        `<w:tr><w:tc><w:p><w:r><w:t>Item</w:t></w:r></w:p></w:tc>` +
        `<w:tc><w:tcPr><w:cellIns w:id="10" w:author="Alex" w:date="2026-11-01T00:00:00Z"/></w:tcPr><w:p><w:ins w:id="11" w:author="Alex" w:date="2026-11-01T00:00:00Z"><w:r><w:t>Cost</w:t></w:r></w:ins></w:p></w:tc></w:tr>` +
        `<w:tr><w:tc><w:p><w:r><w:t>North</w:t></w:r></w:p></w:tc>` +
        `<w:tc><w:tcPr><w:cellIns w:id="12" w:author="Alex" w:date="2026-11-01T00:00:00Z"/></w:tcPr><w:p><w:ins w:id="13" w:author="Alex" w:date="2026-11-01T00:00:00Z"><w:r><w:t>45,200</w:t></w:r></w:ins></w:p></w:tc></w:tr>` +
        `</w:tbl>`;
      const { core, mindId, client } = await startWith(xmlIn);
      client.doc.transact(() => {
        resolveProposals(client.blocks, () => true, "accept");
      }, "user");
      if (mode === "rebuilt") {
        editMind(client, (blocks) =>
          blocks.map((block) =>
            block.type === "table"
              ? { ...block, content: [...(block.content ?? []), extraRow(["South", "12,300"])] }
              : block,
          ),
        );
      }
      await client.settled();

      for (const options of [
        { format: "docx" as const, trackChanges: true },
        { format: "docx" as const, cleanCopy: true },
      ]) {
        const exported = await core.exportMind(mindId, options);
        const xml = docXml(exported.data);
        expect(xml).not.toContain("w:cellIns");
        expect(acceptedParagraphs(xml)).toContain("45,200");
        expect(rejectedParagraphs(xml)).toContain("45,200");
      }
    },
  );

  test.each(["same-shape", "rebuilt"] as const)(
    "refusing a tracked row deletion (w:trPr/w:del) keeps the row in tracked and clean copies (%s)",
    async (mode) => {
      const xmlIn =
        `<w:tbl><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>` +
        `<w:tr><w:tc><w:p><w:r><w:t>Item</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Cost</w:t></w:r></w:p></w:tc></w:tr>` +
        `<w:tr><w:trPr><w:del w:id="20" w:author="Alex" w:date="2026-11-01T00:00:00Z"/></w:trPr>` +
        `<w:tc><w:p><w:del w:id="21" w:author="Alex" w:date="2026-11-01T00:00:00Z"><w:r><w:delText>North</w:delText></w:r></w:del></w:p></w:tc>` +
        `<w:tc><w:p><w:del w:id="22" w:author="Alex" w:date="2026-11-01T00:00:00Z"><w:r><w:delText>69,405</w:delText></w:r></w:del></w:p></w:tc></w:tr>` +
        `</w:tbl>`;
      const { core, mindId, client } = await startWith(xmlIn);
      client.doc.transact(() => {
        resolveProposals(client.blocks, () => true, "reject");
      }, "user");
      if (mode === "rebuilt") {
        editMind(client, (blocks) =>
          blocks.map((block) =>
            block.type === "table"
              ? { ...block, content: [...(block.content ?? []), extraRow(["South", "12,300"])] }
              : block,
          ),
        );
      }
      await client.settled();

      for (const options of [
        { format: "docx" as const, trackChanges: true },
        { format: "docx" as const, cleanCopy: true },
      ]) {
        const exported = await core.exportMind(mindId, options);
        const xml = docXml(exported.data);
        expect(xml).not.toMatch(/<w:trPr>[\s\S]*?<w:del\b/);
        expect(acceptedParagraphs(xml)).toContain("69,405");
        expect(rejectedParagraphs(xml)).toContain("69,405");
      }
    },
  );

  test.each(["same-shape", "rebuilt"] as const)(
    "accepting a tracked row insertion (w:trPr/w:ins) drops w:trPr/w:ins in tracked and clean copies (%s)",
    async (mode) => {
      const xmlIn =
        `<w:tbl><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>` +
        `<w:tr><w:tc><w:p><w:r><w:t>Item</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Cost</w:t></w:r></w:p></w:tc></w:tr>` +
        `<w:tr><w:trPr><w:ins w:id="30" w:author="Alex" w:date="2026-11-01T00:00:00Z"/></w:trPr>` +
        `<w:tc><w:p><w:ins w:id="31" w:author="Alex" w:date="2026-11-01T00:00:00Z"><w:r><w:t>North</w:t></w:r></w:ins></w:p></w:tc>` +
        `<w:tc><w:p><w:ins w:id="32" w:author="Alex" w:date="2026-11-01T00:00:00Z"><w:r><w:t>88,100</w:t></w:r></w:ins></w:p></w:tc></w:tr>` +
        `</w:tbl>`;
      const { core, mindId, client } = await startWith(xmlIn);
      client.doc.transact(() => {
        resolveProposals(client.blocks, () => true, "accept");
      }, "user");
      if (mode === "rebuilt") {
        editMind(client, (blocks) =>
          blocks.map((block) =>
            block.type === "table"
              ? { ...block, content: [...(block.content ?? []), extraRow(["South", "12,300"])] }
              : block,
          ),
        );
      }
      await client.settled();

      for (const options of [
        { format: "docx" as const, trackChanges: true },
        { format: "docx" as const, cleanCopy: true },
      ]) {
        const exported = await core.exportMind(mindId, options);
        const xml = docXml(exported.data);
        expect(xml).not.toContain('w:id="30"');
        expect(acceptedParagraphs(xml)).toContain("88,100");
        expect(rejectedParagraphs(xml)).toContain("88,100");
      }
    },
  );

  test("unmerging a cell carrying w:cellMerge drops the stale w:cellMerge mark on rebuild", async () => {
    const xmlIn =
      `<w:tbl><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>` +
      `<w:tr><w:tc><w:tcPr><w:vMerge w:val="restart"/><w:cellMerge w:id="40" w:author="Alex" w:date="2026-11-01T00:00:00Z" w:vMerge="rest"/></w:tcPr><w:p><w:r><w:t>North</w:t></w:r></w:p></w:tc>` +
      `<w:tc><w:p><w:r><w:t>100</w:t></w:r></w:p></w:tc></w:tr>` +
      `<w:tr><w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p/></w:tc>` +
      `<w:tc><w:p><w:r><w:t>200</w:t></w:r></w:p></w:tc></w:tr>` +
      `</w:tbl>`;
    const { core, mindId, client } = await startWith(xmlIn);
    // Split the vertically merged cell back into two separate rows.
    editMind(client, (blocks) =>
      blocks.map((block) => {
        if (block.type !== "table" || !block.content) return block;
        const [r0, r1] = block.content;
        const c00 = r0?.content?.[0];
        const c01 = r0?.content?.[1];
        const c11 = r1?.content?.[0];
        if (!c00 || !c01 || !c11) return block;
        return {
          ...block,
          content: [
            { ...r0, content: [{ ...c00, attrs: { ...c00.attrs, rowspan: 1 } }, c01] },
            {
              ...r1,
              content: [
                {
                  type: "tableCell",
                  attrs: { colspan: 1, rowspan: 1 },
                  content: [{ type: "paragraph", content: [{ type: "text", text: "North 2" }] }],
                },
                c11,
              ],
            },
          ],
        };
      }),
    );
    await client.settled();

    const exported = await core.exportMind(mindId, { format: "docx", trackChanges: true });
    expect(docXml(exported.data)).not.toContain("w:cellMerge");
  });

  test("refusing a tracked deletion on a vertically merged cell clears w:cellDel from its continuation cell too", async () => {
    const xmlIn =
      `<w:tbl><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>` +
      `<w:tr><w:tc><w:p><w:r><w:t>North</w:t></w:r></w:p></w:tc>` +
      `<w:tc><w:tcPr><w:vMerge w:val="restart"/><w:cellDel w:id="50" w:author="Alex" w:date="2026-11-01T00:00:00Z"/></w:tcPr>` +
      `<w:p><w:del w:id="51" w:author="Alex" w:date="2026-11-01T00:00:00Z"><w:r><w:delText>69,405</w:delText></w:r></w:del></w:p></w:tc></w:tr>` +
      `<w:tr><w:tc><w:p><w:r><w:t>South</w:t></w:r></w:p></w:tc>` +
      `<w:tc><w:tcPr><w:vMerge/><w:cellDel w:id="52" w:author="Alex" w:date="2026-11-01T00:00:00Z"/></w:tcPr><w:p/></w:tc></w:tr>` +
      `</w:tbl>`;
    const { core, mindId, client } = await startWith(xmlIn);
    // While still pending, both the starting cell and its continuation keep w:cellDel.
    const pendingExport = await core.exportMind(mindId, { format: "docx", trackChanges: true });
    expect(docXml(pendingExport.data).match(/w:cellDel\b/g)?.length).toBe(2);

    client.doc.transact(() => {
      resolveProposals(client.blocks, () => true, "reject");
    }, "user");
    await client.settled();

    const exported = await core.exportMind(mindId, { format: "docx", trackChanges: true });
    const xml = docXml(exported.data);
    expect(xml).not.toContain("w:cellDel");
    // Word's accepted table view keeps both rows at 2 cells (continuation cell not dropped).
    const doc = parseXml(xml);
    const body = child(doc, "w:body");
    const tbl = body && child(body, "w:tbl");
    const acceptedWidths = elements(tbl ?? doc)
      .filter((el) => el.name === "w:tr")
      .map(
        (tr) =>
          elements(tr).filter((tc) => {
            if (tc.name !== "w:tc") return false;
            const tcPr = child(tc, "w:tcPr");
            return !(tcPr && child(tcPr, "w:cellDel"));
          }).length,
      );
    expect(acceptedWidths).toEqual([2, 2]);
    expect(acceptedParagraphs(xml)).toContain("69,405");
  });

  test("accepting a tracked insertion on a vertically merged cell clears w:cellIns from its continuation cell too", async () => {
    const xmlIn =
      `<w:tbl><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>` +
      `<w:tr><w:tc><w:p><w:r><w:t>North</w:t></w:r></w:p></w:tc>` +
      `<w:tc><w:tcPr><w:vMerge w:val="restart"/><w:cellIns w:id="60" w:author="Alex" w:date="2026-11-01T00:00:00Z"/></w:tcPr>` +
      `<w:p><w:ins w:id="61" w:author="Alex" w:date="2026-11-01T00:00:00Z"><w:r><w:t>45,200</w:t></w:r></w:ins></w:p></w:tc></w:tr>` +
      `<w:tr><w:tc><w:p><w:r><w:t>South</w:t></w:r></w:p></w:tc>` +
      `<w:tc><w:tcPr><w:vMerge/><w:cellIns w:id="62" w:author="Alex" w:date="2026-11-01T00:00:00Z"/></w:tcPr><w:p/></w:tc></w:tr>` +
      `</w:tbl>`;
    const { core, mindId, client } = await startWith(xmlIn);
    client.doc.transact(() => {
      resolveProposals(client.blocks, () => true, "accept");
    }, "user");
    await client.settled();

    const exported = await core.exportMind(mindId, { format: "docx", trackChanges: true });
    const xml = docXml(exported.data);
    expect(xml).not.toContain("w:cellIns");
    expect(rejectedParagraphs(xml)).toContain("45,200");
  });
});
