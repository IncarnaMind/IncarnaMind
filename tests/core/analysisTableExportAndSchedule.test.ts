/**
 * Exporting and inspecting a Note that keeps a bound Analysis table (from an earlier version or
 * `core.addToNote`), plus `core.previewExport` checking for matching pictures already in the target
 * folder.
 */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { JSONContent } from "@tiptap/core";
import { describe, expect, onTestFinished, test } from "vitest";
import {
  ANALYSIS_TABLE_ATTRIBUTE,
  ANALYSIS_TABLE_NODE,
  type RetainedFigureAnalysis,
} from "../../src/core";
import { differingLine, footedLine } from "../../src/shared/analysisTables";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { writeMind } from "../helpers/minds";

const PIXEL_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

function boundTableBlocks(binding: {
  id: string;
  table: { chart: number } | { result: string };
}): JSONContent[] {
  return [
    {
      type: "paragraph",
      content: [
        { type: "text", text: "Regional totals " },
        { type: ANALYSIS_TABLE_NODE, attrs: { [ANALYSIS_TABLE_ATTRIBUTE]: binding } },
      ],
    },
    {
      type: "table",
      attrs: { [ANALYSIS_TABLE_ATTRIBUTE]: binding },
      content: [
        {
          type: "tableRow",
          content: [
            {
              type: "tableHeader",
              content: [{ type: "paragraph", content: [{ type: "text", text: "Region" }] }],
            },
            {
              type: "tableHeader",
              content: [{ type: "paragraph", content: [{ type: "text", text: "Revenue" }] }],
            },
          ],
        },
        {
          type: "tableRow",
          content: [
            {
              type: "tableCell",
              content: [{ type: "paragraph", content: [{ type: "text", text: "North" }] }],
            },
            {
              type: "tableCell",
              content: [{ type: "paragraph", content: [{ type: "text", text: "120" }] }],
            },
          ],
        },
        {
          type: "tableRow",
          content: [
            {
              type: "tableCell",
              content: [{ type: "paragraph", content: [{ type: "text", text: "South" }] }],
            },
            {
              type: "tableCell",
              content: [{ type: "paragraph", content: [{ type: "text", text: "80" }] }],
            },
          ],
        },
      ],
    },
  ];
}

function retainedRun(
  doc: { id: string; name: string; contentHash: string },
  secondDoc?: { id: string; name: string; contentHash: string },
): RetainedFigureAnalysis {
  const rangeInput = (
    name: string,
    d: { id: string; name: string; contentHash: string },
    rows: number,
  ) => ({
    kind: "range" as const,
    name,
    citation: {
      passageId: `p-${d.id}`,
      documentId: d.id,
      documentName: d.name,
      contentHash: d.contentHash,
      pageFrom: 1,
      pageTo: 1,
      location: { kind: "rows" as const, sheet: null, from: 1, to: rows + 1 },
      quote: "Region\tRevenue\nNorth\t120",
      check: "found" as const,
      checkReason: null,
    },
    range: `A1:B${rows + 1}`,
    rows,
    columns: 2,
    rowCount: rows,
    cut: false,
    sha256: d.contentHash,
  });

  return {
    id: "run-1",
    title: "Revenue by region",
    language: "python",
    code: "chart(...)",
    inputs: [
      rangeInput("sales", doc, 2),
      ...(secondDoc ? [rangeInput("extra", secondDoc, 1)] : []),
    ],
    versions: null,
    codeSha256: "a".repeat(64),
    ranAt: "2026-11-01T10:00:00.000Z",
    values: [],
    tables: [
      {
        key: { chart: 0 },
        label: "Regional totals",
        table: {
          columns: ["Region", "Revenue"],
          rows: [
            ["North", 120],
            ["South", 80],
          ],
          rowCount: 2,
          columnCount: 2,
        },
        columns: [
          {
            column: 1,
            rule: { input: "sales", key: "Region", value: "Revenue", how: "sum" },
            rows: 2,
          },
        ],
      },
    ],
  };
}

describe("bound analysis table export and figure schedule", () => {
  test("exports a bound analysis table with its multi-source footnote and reads its chart-keyed table check and kept-inside wall state", async () => {
    const core = startCore(await createTempDataFolder());
    onTestFinished(() => core.close());
    const sources = await createSourceFolder();
    const [sales, extra] = await addAndProcess(core, [
      await writeSourceFile(sources, "Sales.csv", "Region,Revenue\nNorth,120\nSouth,80\n"),
      await writeSourceFile(sources, "Extra.csv", "Region,Revenue\nEast,50\n"),
    ]);
    if (!sales || !extra) throw new Error("Documents were not added.");

    const mind = await core.createMind({ title: "Report" });
    const binding = { id: "run-1", table: { chart: 0 as const } };
    await core.addToNote({
      mindId: mind.id,
      blocks: boundTableBlocks(binding),
      origin: null,
      model: null,
      figureRuns: [retainedRun(sales, extra)],
    });

    const exported = new TextDecoder().decode(
      (await core.exportMind(mind.id, { format: "markdown" })).data,
    );
    expect(exported).toContain("Revenue by region");
    expect(exported).toContain("2 rows of Sales");
    expect(exported).toContain("1 row of Extra");

    // Figure schedule inspects the bound table and its verified column rule.
    const schedule = await core.getFigureSchedule(mind.id);
    const tableRow = schedule.rows.find((row) => row.analysisTable !== null);
    expect(tableRow?.shown).toEqual({ state: "supported" });
    expect(tableRow?.analysisTable?.columns[0]?.rule?.how).toBe("sum");

    // A Note with a footing Total row exercises footedLine, and editing a cell exercises differingLine.
    const footedMind = await core.createMind({ title: "Footed report" });
    const withTotal = boundTableBlocks(binding);
    withTotal[1]?.content?.push({
      type: "tableRow",
      content: [
        {
          type: "tableCell",
          content: [{ type: "paragraph", content: [{ type: "text", text: "Total" }] }],
        },
        {
          type: "tableCell",
          content: [{ type: "paragraph", content: [{ type: "text", text: "200" }] }],
        },
      ],
    });
    await core.addToNote({
      mindId: footedMind.id,
      blocks: withTotal,
      origin: null,
      model: null,
      figureRuns: [retainedRun(sales, extra)],
    });
    const footedSchedule = await core.getFigureSchedule(footedMind.id);
    const footedRow = footedSchedule.rows.find((row) => row.analysisTable !== null);
    expect(footedRow?.shown).toEqual({ state: "supported" });
    const footedLines =
      footedRow?.analysisTable?.columns.flatMap((each) =>
        each.footed.map((one) => footedLine(one, "en")),
      ) ?? [];
    expect(footedLines).toEqual([expect.stringContaining("200")]);

    // A Note whose table cell disagrees with the analysis triggers differingLine (both differs and notInAnalysis).
    const differingMind = await core.createMind({ title: "Edited report" });
    const editedBlocks = boundTableBlocks(binding);
    const northCell = editedBlocks[1]?.content?.[1]?.content?.[1]?.content?.[0]?.content?.[0] as
      | { text?: string }
      | undefined;
    if (northCell) northCell.text = "999";
    editedBlocks[1]?.content?.push({
      type: "tableRow",
      content: [
        {
          type: "tableCell",
          content: [{ type: "paragraph", content: [{ type: "text", text: "Total" }] }],
        },
        {
          type: "tableCell",
          content: [{ type: "paragraph", content: [{ type: "text", text: "201" }] }],
        },
      ],
    });
    await core.addToNote({
      mindId: differingMind.id,
      blocks: editedBlocks,
      origin: null,
      model: null,
      figureRuns: [retainedRun(sales, extra)],
    });
    const diffSchedule = await core.getFigureSchedule(differingMind.id);
    const diffRow = diffSchedule.rows.find((row) => row.analysisTable !== null);
    expect(diffRow?.reason).toBe("differs-from-analysis");
    const diffLines =
      diffRow?.analysisTable?.columns.flatMap((each) =>
        each.differs.map((cell) => differingLine(cell, "en")),
      ) ?? [];
    expect(diffLines.some((line) => line.includes("999") && line.includes("120"))).toBe(true);
    expect(diffLines.some((line) => line.includes("201"))).toBe(true);

    // Moving the source Document behind a work wall turns the Note's bound table to kept-inside.
    const walled = await core.createLibraryGroup({ name: "Private deal", description: "" });
    await core.updateLibraryGroup(walled.id, {
      name: "Private deal",
      description: "",
      keepInside: true,
    });
    await core.assignDocumentGroup(sales.id, walled.id);

    const behindWall = await core.getFigureSchedule(mind.id);
    const walledRow = behindWall.rows.find((row) => row.analysisTable !== null);
    expect(walledRow?.shown).toEqual({ state: "not-checked", reason: "kept-inside" });
  });

  test("previewExport skips rewriting a picture file when the folder already holds a matching picture", async () => {
    const core = startCore(await createTempDataFolder());
    onTestFinished(() => core.close());
    const mind = await core.createMind({ title: "Visual" });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [
      {
        type: "picture",
        attrs: {
          src: `data:image/png;base64,${PIXEL_BASE64}`,
          width: 10,
          height: 10,
          alt: "Chart",
        },
      },
    ]);
    await client.settled();

    const exportDir = await createTempDataFolder();
    const first = await core.previewMindExport(mind.id, { format: "markdown" }, exportDir);
    expect(first.pictures).toHaveLength(1);
    const pictureName = first.pictures[0];
    if (!pictureName) throw new Error("Expected a picture in preview.");

    // Place a valid PNG at that exact name in the target folder: preview skips re-creating it.
    await writeFile(join(exportDir, pictureName), Buffer.from(PIXEL_BASE64, "base64"));
    const second = await core.previewMindExport(mind.id, { format: "markdown" }, exportDir);
    expect(second.pictures).toEqual([]);
  });
});
