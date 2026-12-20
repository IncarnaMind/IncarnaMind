import { randomUUID } from "node:crypto";
import type { JSONContent } from "@tiptap/core";
import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import {
  CHART_NODE,
  
  CONTENT_SCHEMA_VERSION_KEY,
  MIND_CONTENT_FIELD,
  MIND_SETTINGS_FIELD,
  
} from "../../src/core";
import { addCitedVersions, type CitedVersions } from "../../src/core/answers/citedVersions";
import {
  type ChartAttributes,
  
  chartSources,
  readChart,
} from "../../src/shared/charts";
import { chartOf, Q1, Q2, TABLE } from "../helpers/calculatedCharts";
import {
  
  
  citingModel,
  
  type ShownPassage,
  setUpWithDocuments,
} from "../helpers/citations";
import {    writeMind } from "../helpers/minds";
import { buildPdf } from "../helpers/pdf";

/** Acme's quarterly revenue, a year a page. */
const REPORT = buildPdf([
  { lines: ["Revenue by quarter, 2024", "Revenue was 289.4, 301.2, 309.8 and 330.6 in 2024."] },
  { lines: ["Revenue by quarter, 2025", "Revenue was 341.5, 362.0 and 377.9 in 2025."] },
]);
const QUOTE_2024 = "Revenue was 289.4, 301.2, 309.8 and 330.6 in 2024.";
const QUOTE_2025 = "Revenue was 341.5, 362.0 and 377.9 in 2025.";

/** An Answer that writes a table of the figures, each cited to its page but the last. */
const FIGURES_ANSWER = [
  "Revenue by quarter:",
  "| Quarter | 2024 | 2025 |",
  "|:--|--:|--:|",
  "| Q1 | 289.4 [^1] | 341.5 [^2] |",
  "| Q2 | 301.2 [^1] | 362.0 [^2] |",
  "| Q3 | 309.8 [^1] | 377.9 [^2] |",
  "| Q4 | 330.6 [^1] | 401.2 |",
].join("\n");

const figuresModel = () =>
  citingModel({
    query: "revenue by quarter",
    records: (passages: ShownPassage[]) => {
      const passage = passages[0];
      if (!passage) throw new Error("The search showed no Passages.");
      return [
        { marker: 1, passage: passage.id, pageFrom: 1, pageTo: 1, quote: QUOTE_2024 },
        { marker: 2, passage: passage.id, pageFrom: 2, pageTo: 2, quote: QUOTE_2025 },
      ];
    },
    answer: FIGURES_ANSWER,
  });



const chartBlock = (chart: ChartAttributes): JSONContent => ({
  type: CHART_NODE,
  attrs: { id: randomUUID(), ...chart },
});






describe("the versions a chart's Citations quote", () => {
  test("are kept like any Citation's, so its values can still be checked and opened", () => {
    const doc = new Y.Doc();
    const element = new Y.XmlElement(CHART_NODE);
    element.setAttribute("data", {
      labelHeading: "Quarter",
      series: ["2025"],
      rows: [
        {
          label: "Q1",
          values: [
            {
              shown: "341.5",
              value: 341.5,
              unit: { kind: "plain" },
              citation: { documentId: "acme", contentHash: "old-version", pageFrom: 2, pageTo: 2 },
              from: { kind: "cell", row: 1, column: 1 },
            },
          ],
        },
      ],
      cutFrom: null,
    } as unknown as string);
    doc.getXmlFragment(MIND_CONTENT_FIELD).push([element]);
    const cited: CitedVersions = new Map();
    addCitedVersions(doc.getXmlFragment(MIND_CONTENT_FIELD), cited);
    expect(cited.get("acme")).toEqual(new Set(["old-version"]));
  });
});

describe("a chart of calculated figures (#2307)", { timeout: 30_000 }, () => {
  test("an export says its values are calculated and names each Input, never one cell as their source", async () => {
    const model = figuresModel();
    const { core, client, mind } = await setUpWithDocuments(model, [
      { name: "Acme.pdf", contents: REPORT },
    ]);
    writeMind(client, [chartBlock(chartOf(TABLE))]);
    await client.settled();

    const markdown = new TextDecoder().decode(
      (await core.exportMind(mind.id, { format: "markdown" })).data,
    );
    const caption = markdown.split("\n").find((line) => line.startsWith("Source: ")) ?? "";
    expect(caption.slice("Source: ".length).split("; ")).toEqual([
      expect.stringMatching(/^Regional sales 2026, Q1 2026, row 5/),
      expect.stringMatching(/^Regional sales 2026, Q2 2026, row 5/),
      expect.stringMatching(/^Regional sales 2026, Q3 2026, row 5/),
    ]);
    expect(markdown).not.toContain("[^");
    expect(markdown).toContain("2 values are calculated.");
    expect(markdown).not.toContain("no Citation");

    await core.updateSettings({ user: { language: "zh-CN" } });
    const chinese = new TextDecoder().decode(
      (await core.exportMind(mind.id, { format: "markdown" })).data,
    );
    expect(chinese).toContain("2 个数值由计算得出。");
    // An older editor would write its figures away: the Note records a version that keeps them,
    // 43 or a later one.
    expect(
      client.doc.getMap(MIND_SETTINGS_FIELD).get(CONTENT_SCHEMA_VERSION_KEY),
    ).toBeGreaterThanOrEqual(43);
  });

  test("a chart stored before its values kept figures reads its values as quoted, as it did", () => {
    // As the version before stored it: each calculated value with the first Citation in its cell.
    const { data } = chartOf(TABLE);
    const before = readChart({
      data: JSON.parse(
        JSON.stringify(data, (key, value) =>
          key === "figure" ? undefined : key === "citation" && value === null ? Q1.citation : value,
        ),
      ),
    });
    const west = before.data.rows[0]?.values[0];
    expect(west?.figure).toBeUndefined();
    expect(west?.citation?.location).toEqual(Q1.citation.location);
    expect(chartSources(before)).toMatchObject({ values: 3, calculated: 0, uncited: 0 });
  });


  test("keeps the versions each Input quotes", () => {
    const doc = new Y.Doc();
    const element = new Y.XmlElement(CHART_NODE);
    const { data } = chartOf(TABLE);
    // Only West's calculated values: no quoted value's Citation to keep the version for them.
    element.setAttribute("data", { ...data, rows: data.rows.slice(0, 1) } as unknown as string);
    doc.getXmlFragment(MIND_CONTENT_FIELD).push([element]);
    const cited: CitedVersions = new Map();
    addCitedVersions(doc.getXmlFragment(MIND_CONTENT_FIELD), cited);
    expect(cited.get(Q2.citation.documentId)).toEqual(new Set([Q2.citation.contentHash]));
  });
});
