/** A Note's Analysis table with the run it is bound to: revenue by region, summed from a file. */
import type { JSONContent } from "@tiptap/core";
import {
  ANALYSIS_TABLE_ATTRIBUTE,
  ANALYSIS_TABLE_NODE,
  type RetainedFigureAnalysis,
} from "../../src/core";

export function boundTableBlocks(binding: {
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

export function retainedRun(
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
