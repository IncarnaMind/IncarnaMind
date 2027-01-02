/**
 * Regression tests for three Word tracked-table editing faults:
 * 1. An unwrapped run beside an inline `<w:del>` inside a `<w:trPr><w:del/>` row stays deleted
 *    when the row mark is pushed down (seed 18001139).
 * 2. Filling a cell on a newly added row in an imported `<w:cellDel>` column resolves the
 *    column mark so the User's figure survives export and Accept All (seed 18001374).
 * 3. Adding a column to a table with a `<w:trPr><w:ins/>` row and editing another cell in that
 *    row never attributes the User's figure to the original reviewer (seed 18000773).
 */
import { describe, expect, test } from "vitest";
import {
  type ExportMindOptions,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
} from "../../src/core/api";
import { extractDocx } from "../../src/core/documents/formats/docx";
import { createTempDataFolder, startCore } from "../helpers/core";
import { acceptedParagraphs, rejectedParagraphs, unzip } from "../helpers/docx";
import { editMind } from "../helpers/minds";
import { packageFaults } from "../helpers/sentPackage";
import { walkWordFile } from "../helpers/sentWordWalk";
import { paragraph, run, tracked, wordFile } from "../helpers/word";
import { importWordBytes } from "../helpers/wordMinds";

const WANG = 'w:author="王丽" w:date="2026-10-02T09:00:00Z"';
const LUIS = 'w:author="Luis Ortega" w:date="2026-10-02T09:00:00Z"';

const cellXml = (inside: string, tcPr = "") =>
  `<w:tc><w:tcPr><w:tcW w:w="2400" w:type="dxa"/>${tcPr}</w:tcPr>${inside}</w:tc>`;

const tblXml = (cols: number, rows: string[]) =>
  `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid>${'<w:gridCol w:w="2400"/>'.repeat(cols)}</w:tblGrid>${rows.join("")}</w:tbl>`;

const newCell = (text: string) => ({
  type: "tableCell",
  attrs: { colspan: 1, rowspan: 1 },
  content: [{ type: "paragraph", content: text ? [{ type: "text", text }] : [] }],
});

const EXPORT_MODES: readonly [string, ExportMindOptions][] = [
  ["as-is", { format: "docx" }],
  ["trackChanges", { format: "docx", trackChanges: true }],
  ["cleanCopy", { format: "docx", cleanCopy: true }],
  ["comments+ai", { format: "docx", includeMyComments: true, markAiText: true }],
];

describe("Word tracked-table edits (seeds 18001139, 18001374, 18000773)", () => {
  test.each([false, true] as const)(
    "unwrapped run beside inline w:del inside a w:trPr/w:del row stays deleted when a column is added (demoted=%s, seed 18001139)",
    async (demoted) => {
      const dataDir = await createTempDataFolder();
      const core = startCore(dataDir);
      try {
        await core.updateSettings({ user: { authorName: "Robin Vale", language: "en" } });
        const original = wordFile({
          body: tblXml(2, [
            `<w:tr>${cellXml(paragraph(run("展望")))}${cellXml(paragraph(run("48,950")))}</w:tr>`,
            `<w:tr><w:trPr><w:del w:id="102" ${WANG}/></w:trPr>` +
              `${cellXml(paragraph(run("北码头收入")))}` +
              `${cellXml(paragraph(`${run("冬季基金  ")}${tracked("del", 101, "王丽", "港口人工成本 12,628")}`))}</w:tr>`,
          ]),
        });
        const { mindId, client } = await importWordBytes(core, dataDir, original, {
          name: `MixedDelRow-${demoted}.docx`,
          origin: "own",
        });

        editMind(client, (blocks) => {
          const rows = blocks[0]?.content ?? [];
          rows[0]?.content?.push(newCell("Notes"));
          const delRow = rows[1];
          if (delRow) {
            if (demoted) {
              const prop = delRow.attrs?.[PROPOSAL_ATTRIBUTE] as
                | { id: string; request: string; target?: string }
                | undefined;
              if (delRow.attrs) delete delRow.attrs[PROPOSAL_ATTRIBUTE];
              if (prop) {
                for (const c of delRow.content ?? []) {
                  for (const p of c.content ?? []) {
                    for (const t of p.content ?? []) {
                      t.marks = [
                        ...(t.marks ?? []),
                        {
                          type: PROPOSAL_DELETE_MARK,
                          attrs: {
                            id: prop.id,
                            request: prop.request,
                            target: prop.target ?? null,
                          },
                        },
                      ];
                    }
                  }
                }
              }
            }
            delRow.content?.push(newCell("77,054"));
          }
          return blocks;
        });
        await client.settled();

        for (const [label, opts] of EXPORT_MODES) {
          const { data } = await core.exportMind(mindId, opts);
          const parts = unzip(data);
          expect(packageFaults(parts), label).toEqual([]);
          const xml = parts.get("word/document.xml")?.toString("utf8") ?? "";
          // "冬季基金" must remain deleted by 王丽, never resurfaced as live text, and "77,054" stays live.
          expect(acceptedParagraphs(xml), label).toEqual([
            "展望",
            "48,950",
            "Notes",
            "",
            "",
            "77,054",
          ]);
          // Reject All keeps 王丽's original row text once without duplicating "冬季基金" under Robin Vale.
          expect(rejectedParagraphs(xml), label).toEqual(
            opts.trackChanges
              ? ["展望", "48,950", "北码头收入", "冬季基金  港口人工成本 12,628"]
              : [
                  "展望",
                  "48,950",
                  "Notes",
                  "北码头收入",
                  "冬季基金  港口人工成本 12,628",
                  "77,054",
                ],
          );
          if (opts.trackChanges) {
            expect(xml, label).not.toMatch(/<w:del\b[^>]*w:author="Robin Vale"[^>]*>.*?冬季基金/s);
          }
        }
      } finally {
        core.close();
      }
    },
  );

  test("filling a cell on a newly added row in an imported w:cellDel column resolves the deletion so the User's figure survives across all export modes (seed 18001374)", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    try {
      await core.updateSettings({ user: { authorName: "Robin Vale", language: "en" } });
      const colMark = (id: number) => `<w:cellDel w:id="${id}" ${LUIS}/>`;
      const original = wordFile({
        body: tblXml(3, [
          `<w:tr>${cellXml(paragraph(run("Terms")))}${cellXml(paragraph(run("24,334")))}` +
            `${cellXml(paragraph(tracked("del", 101, "Luis Ortega", "61,274")), colMark(102))}</w:tr>`,
          `<w:tr>${cellXml(paragraph(run("Winter")))}${cellXml(paragraph(run("68,861")))}` +
            `${cellXml(paragraph(tracked("del", 103, "Luis Ortega", "22,519")), colMark(104))}</w:tr>`,
        ]),
      });
      const { mindId, client } = await importWordBytes(core, dataDir, original, {
        name: "NewRowInTrackedDelCol.docx",
        origin: "own",
      });

      editMind(client, (blocks) => {
        blocks[0]?.content?.push({
          type: "tableRow",
          content: [newCell("East"), newCell("37,361"), newCell("96,725")],
        });
        return blocks;
      });
      await client.settled();

      for (const [label, opts] of EXPORT_MODES) {
        const { data } = await core.exportMind(mindId, opts);
        const parts = unzip(data);
        expect(packageFaults(parts), label).toEqual([]);
        const xml = parts.get("word/document.xml")?.toString("utf8") ?? "";
        expect(xml, label).not.toContain("w:cellDel");
        expect(acceptedParagraphs(xml), label).toContain("96,725");
        const readBack = await extractDocx(data);
        expect(readBack.units.map((u) => u.text).join("\n"), label).toContain("96,725");
      }
    } finally {
      core.close();
    }
  });

  test("adding a column with a figure in a tracked inserted row and editing another cell keeps the User's figure off the reviewer's name (seed 18000773)", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    try {
      await core.updateSettings({ user: { authorName: "Robin Vale", language: "en" } });
      const original = wordFile({
        body: tblXml(2, [
          `<w:tr>${cellXml(paragraph(run("展望")))}${cellXml(paragraph(run("38,570")))}</w:tr>`,
          `<w:tr><w:trPr><w:ins w:id="108" ${WANG}/></w:trPr>` +
            `${cellXml(paragraph(tracked("ins", 106, "王丽", "港口人工成本")))}` +
            `${cellXml(paragraph(tracked("ins", 107, "王丽", "85,356")))}</w:tr>`,
        ]),
      });
      const { mindId, client } = await importWordBytes(core, dataDir, original, {
        name: "AddColTrackedInsRow.docx",
        origin: "own",
      });

      // Mirror editor demotion on adding a column cell, then filling col 2 with "48,953".
      editMind(client, (blocks) => {
        const rows = blocks[0]?.content ?? [];
        rows[0]?.content?.push(newCell("Notes"));
        const insRow = rows[1];
        if (insRow) {
          const prop = insRow.attrs?.[PROPOSAL_ATTRIBUTE] as
            | { id: string; request: string; target?: string }
            | undefined;
          if (insRow.attrs) delete insRow.attrs[PROPOSAL_ATTRIBUTE];
          if (prop) {
            for (const c of insRow.content ?? []) {
              for (const p of c.content ?? []) {
                for (const t of p.content ?? []) {
                  t.marks = [
                    ...(t.marks ?? []),
                    {
                      type: PROPOSAL_INSERT_MARK,
                      attrs: { id: prop.id, request: prop.request, target: prop.target ?? null },
                    },
                  ];
                }
              }
            }
          }
          insRow.content?.push(newCell("27,130"));
          const c1 = insRow.content?.[1]?.content?.[0];
          if (c1) c1.content = [{ type: "text", text: "48,953" }];
        }
        return blocks;
      });
      await client.settled();

      for (const [label, opts] of EXPORT_MODES) {
        const { data } = await core.exportMind(mindId, opts);
        const parts = unzip(data);
        expect(packageFaults(parts), label).toEqual([]);
        const xml = parts.get("word/document.xml")?.toString("utf8") ?? "";
        expect(xml, label).not.toMatch(
          /<w:ins\b[^>]*w:author="王丽"[^>]*>(?:(?!<\/w:ins>).)*?27,130/s,
        );
        expect(acceptedParagraphs(xml), label).toContain("27,130");
        expect(acceptedParagraphs(xml), label).toContain("48,953");
      }
    } finally {
      core.close();
    }
  });

  test("editing a paragraph imported from a vMerge continuation cell moves it into the visible restart cell in Note order (seed 16352325)", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    try {
      await core.updateSettings({ user: { authorName: "Robin Vale", language: "zh-CN" } });
      const original = wordFile({
        body: tblXml(3, [
          `<w:tr>${cellXml(paragraph(run("收入")), '<w:gridSpan w:val="2"/>')}${cellXml(paragraph(run("88,594")))}</w:tr>`,
          `<w:tr>${cellXml(paragraph(run("货运收入")), '<w:vMerge w:val="restart"/>')}${cellXml(paragraph(run("港口人工成本")))}${cellXml(paragraph(run("34,681")))}</w:tr>`,
          `<w:tr>${cellXml(paragraph(tracked("ins", 103, "王丽", "北码头收入")), "<w:vMerge/>")}${cellXml(paragraph(run("冬季基金")))}${cellXml(paragraph(run("71,085")))}</w:tr>`,
        ]),
      });
      const { mindId, client } = await importWordBytes(core, dataDir, original, {
        name: "VMergeEdited.docx",
        origin: "own",
      });

      // Untouched export keeps every part byte-for-byte identical (including the continuation cell).
      const untouched = await core.exportMind(mindId, { format: "docx" });
      const origParts = unzip(original);
      const outParts = unzip(untouched.data);
      expect(outParts.size).toBe(origParts.size);
      for (const [name, bytes] of origParts)
        expect(outParts.get(name)?.equals(bytes), name).toBe(true);

      // Accept 王丽's text in the merged cell, add a column, and replace it with a figure (28,102).
      editMind(client, (blocks) => {
        const rows = blocks[0]?.content ?? [];
        const mergedCell = rows[1]?.content?.[0];
        const secondPara = mergedCell?.content?.[1];
        if (secondPara) {
          secondPara.content = [{ type: "text", text: "港口人工成本降至28,102万元。" }];
        }
        rows[0]?.content?.push(newCell("Notes"));
        rows[1]?.content?.push(newCell("55,437"));
        rows[2]?.content?.push(newCell("18,854"));
        return blocks;
      });
      await client.settled();

      for (const [label, opts] of EXPORT_MODES) {
        const { data } = await core.exportMind(mindId, opts);
        const parts = unzip(data);
        expect(packageFaults(parts), label).toEqual([]);
        const xml = parts.get("word/document.xml")?.toString("utf8") ?? "";
        const accepted = acceptedParagraphs(xml);
        const at28 = accepted.findIndex((p) => p.includes("28,102"));
        const at34 = accepted.findIndex((p) => p.includes("34,681"));
        const at55 = accepted.findIndex((p) => p.includes("55,437"));
        expect(at28, label).toBeGreaterThan(-1);
        expect(at28, label).toBeLessThan(at34);
        expect(at34, label).toBeLessThan(at55);
        // The continuation <w:vMerge/> cell is empty rather than holding hidden edited text.
        expect(xml, label).not.toMatch(/<w:vMerge\/>.*?<\/w:tcPr>[^<]*<w:p>[^<]*28,102/s);
      }
    } finally {
      core.close();
    }
  });

  test("deleting a table or row with trackChanges never wraps another reviewer's already-deleted row or cell under the User's name (seed 16351472)", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    try {
      await core.updateSettings({ user: { authorName: "Robin Vale", language: "en" } });
      const DANA = 'w:author="Dana Kim" w:date="2026-10-02T09:00:00Z"';
      const original = wordFile({
        body: tblXml(3, [
          `<w:tr>${cellXml(paragraph(run("Costs")))}${cellXml(paragraph(run("83,948")))}${cellXml(paragraph(run("43,471")), `<w:cellDel w:id="108" ${LUIS}/>`)}</w:tr>`,
          `<w:tr><w:trPr><w:del w:id="107" ${DANA}/></w:trPr>${cellXml(paragraph(run("The north quay")))}${cellXml(paragraph(run("64,871")))}${cellXml(paragraph(run("56,383")), `<w:cellDel w:id="109" ${LUIS}/>`)}</w:tr>`,
        ]),
      });
      const { mindId, client } = await importWordBytes(core, dataDir, original, {
        name: "DeletedTableWithTrackedRow.docx",
        origin: "own",
      });

      // Robin Vale deletes the whole table.
      editMind(client, () => []);
      await client.settled();

      const { data } = await core.exportMind(mindId, { format: "docx", trackChanges: true });
      const parts = unzip(data);
      expect(packageFaults(parts)).toEqual([]);
      const xml = parts.get("word/document.xml")?.toString("utf8") ?? "";
      // Row 1's live cells are deleted under Robin Vale; Luis's cellDel cell and Dana's deleted row are not.
      expect(xml).toMatch(/<w:del\b[^>]*w:author="Robin Vale"[^>]*>(?:(?!<\/w:del>).)*?83,948/s);
      expect(xml).not.toMatch(
        /<w:del\b[^>]*w:author="Robin Vale"[^>]*>(?:(?!<\/w:del>).)*?The north quay/s,
      );
      expect(xml).not.toMatch(
        /<w:del\b[^>]*w:author="Robin Vale"[^>]*>(?:(?!<\/w:del>).)*?64,871/s,
      );
      expect(xml).not.toMatch(
        /<w:del\b[^>]*w:author="Robin Vale"[^>]*>(?:(?!<\/w:del>).)*?43,471/s,
      );
      expect(xml).toContain('w:author="Dana Kim"');
      expect(xml).toContain('w:author="Luis Ortega"');
      expect(acceptedParagraphs(xml).filter(Boolean)).toEqual([]);
      expect(rejectedParagraphs(xml).filter(Boolean)).toEqual([
        "Costs",
        "83,948",
        "43,471",
        "The north quay",
        "64,871",
        "56,383",
      ]);
    } finally {
      core.close();
    }
  });

  test("regression seeds 18000773, 18001139, 18001374, 16352325, and 16351472 pass end-to-end", async () => {
    for (const seed of [18000773, 18001139, 18001374, 16352325, 16351472]) {
      const { steps, faults } = await walkWordFile(seed);
      expect(faults, `seed ${seed}: ${steps.join(" > ")}`).toEqual([]);
    }
  }, 60_000);
});
