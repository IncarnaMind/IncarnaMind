/**
 * Earlier versions' stored Answers with Analysis runs, printed figures, bound Analysis tables, and
 * workbook what-if figures: reading them from a stored Conversation (`core.getConversation` ->
 * `answerBlocks` + `figureRunsOfAnswer`), adding them to a Note (`core.addToNote`), projecting
 * them in `core.getFigureSchedule`, and exporting them with `core.saveFigureScheduleExport`.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
  type AnswerAnalysis,
  type CalculatedFigure,
  type ConversationAnswer,
  DATABASE_FILE,
  type MarkedFigure,
} from "../../src/core";
import { openDatabase } from "../../src/core/storage";
import { answerBlocks } from "../../src/shared/answerBlocks";
import { calculatedFigureNode } from "../../src/shared/calculatedFigures";
import { figureRunsOfAnswer } from "../../src/shared/figureRuns";
import { FORMULA_VERSION } from "../../src/shared/formula";
import { checkGenerate, checkReply, isCheckRun } from "../helpers/checks";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, writeSourceFile } from "../helpers/documents";
import { part, unzip } from "../helpers/docx";
import { scriptedModel } from "../helpers/models";

const AT = "2026-10-01T00:00:00.000Z";
const PRINTED = ["   Region  Total", "0  North  $1250.5", "Margin 42.5%"].join("\n");
const PRINTED_AT_MARGIN = PRINTED.indexOf("42.5%");
const PRINTED_AT_ROW0 = PRINTED.indexOf("$1250.5");
const PRINTED_AT_INDEX0 = PRINTED.indexOf("0  North");

function makeAnalysis(doc: { id: string; name: string; contentHash: string }): AnswerAnalysis {
  return {
    number: 1,
    title: "Region totals",
    language: "python",
    code: "print('Margin 42.5%')",
    inputs: [
      {
        kind: "range",
        name: "orders",
        citation: {
          passageId: "p1",
          documentId: doc.id,
          documentName: doc.name,
          contentHash: doc.contentHash,
          pageFrom: 1,
          pageTo: 1,
          location: { kind: "rows", sheet: null, from: 1, to: 3 },
          quote: "North\t1250",
          check: "found",
          checkReason: null,
        },
        range: "A1:B3",
        rows: 2,
        columns: 2,
        rowCount: 2,
        cut: false,
        sha256: "c".repeat(64),
      },
    ],
    codeSha256: "a".repeat(64),
    outputSha256: "b".repeat(64),
    ms: 42,
    ranAt: AT,
    markers: {
      figures: [],
      tables: [{ result: "region_totals", marker: 1 }],
      charts: [],
      pictures: [],
    },
    output: {
      printed: PRINTED,
      cut: {
        figures: 0,
        tables: 0,
        charts: 0,
        pictures: 0,
        steps: 0,
        merges: 0,
        notNumbers: 0,
        literals: 0,
        printed: false,
      },
      results: [
        {
          kind: "table",
          name: "region_totals",
          label: "Total amount by region",
          unit: null,
          table: {
            columns: ["Region", "Total", "Volume"],
            rows: [
              ["North", 1250, "12500"],
              ["South", 840, "8400"],
            ],
            rowCount: 2,
            columnCount: 3,
          },
        },
      ],
      charts: [
        {
          kind: "bar",
          title: "Region chart",
          x: "Region",
          y: ["Total"],
          table: {
            columns: ["Region", "Chart total"],
            rows: [
              ["North", 1250],
              ["South", 840],
            ],
            rowCount: 2,
            columnCount: 2,
          },
        },
      ],
      pictures: [],
      steps: [],
      merges: [],
      notNumbers: [],
      literals: [],
    },
    outFiles: {
      files: [
        { name: "summary.txt", bytes: 18, sha256: "d".repeat(64), text: "Ratio 3.5 units\n" },
      ],
      left: 0,
    },
    recalculations: [],
    tableChecks: [
      {
        table: { result: "region_totals" },
        columns: [
          {
            column: 1,
            rule: { input: "orders", key: "Region", value: "Amount", how: "sum" },
            rows: 2,
          },
        ],
      },
    ],
    end: { kind: "done" },
    versions: {
      language: "python",
      languageVersion: "3.12.7",
      runtime: "pyodide",
      packages: { numpy: "1.26.4" },
      helper: "1",
      app: "0.1.0",
    },
  };
}

function printedFigure(marker: number, result: string, value: number, shown: string): MarkedFigure {
  return {
    marker,
    label: `Printed ${marker}`,
    formula: "",
    inputs: [],
    value,
    unit: result.includes(String(PRINTED_AT_MARGIN))
      ? { kind: "percent" }
      : { kind: "currency", code: "USD" },
    approximate: false,
    shown,
    show: { language: "en", as: null, decimals: 1, scale: null },
    literals: [],
    engine: FORMULA_VERSION,
    written: null,
    analysis: { analysis: 1, result },
  };
}

describe("Stored Analysis records, printed figures, and workbook formulas", {
  timeout: 60_000,
}, () => {
  test("a stored Answer's printed figures, versions, and bound analysis table survive into a Note, its Figure schedule, and Note checks", async () => {
    const checkPrompts: string[] = [];
    const plans = {
      "North reached $1,250.5 with margin 42.5% and index 0.": {
        verdict: "supported" as const,
        says: "Matches Orders.",
      },
    };
    const model = scriptedModel(
      (call) => {
        if (isCheckRun(call)) {
          checkPrompts.push(JSON.stringify(call.options.prompt));
          return checkReply(call, plans);
        }
        return { text: "" };
      },
      { generate: checkGenerate(plans) },
    );
    const dataDir = await createTempDataFolder();
    const sources = await createTempDataFolder();
    const core = startCore(dataDir, { createChatModel: () => model });
    await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
    const [ordersDoc] = await addAndProcess(core, [
      await writeSourceFile(sources, "Orders.csv", "Region,Amount\nNorth,1250\nSouth,840\n"),
    ]);
    if (!ordersDoc) throw new Error("Missing Orders doc.");
    const analysis = makeAnalysis(ordersDoc);
    const figures: MarkedFigure[] = [
      printedFigure(1, `printed@${PRINTED_AT_ROW0}`, 1250.5, "$1,250.5"),
      printedFigure(2, `printed@${PRINTED_AT_MARGIN}`, 0.425, "42.5%"),
      // Row index `0` in a printed DataFrame is skipped by indexLines + firstRow.
      printedFigure(3, `printed@${PRINTED_AT_INDEX0}`, 0, "0"),
    ];
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      db.run(
        "INSERT INTO conversations (id, auto_title, created_at, updated_at) VALUES ('conv-an', 'Analysis', ?, ?)",
        [AT, AT],
      );
      db.run(
        `INSERT INTO conversation_messages
          (id, conversation_id, position, kind, text, folder_asked_in, status, created_at, updated_at)
         VALUES ('q-an', 'conv-an', 0, 'question', 'Summarise regions', '', NULL, ?, ?)`,
        [AT, AT],
      );
      db.run(
        `INSERT INTO conversation_messages
          (id, conversation_id, position, kind, question_id, text, figures, analyses, status, created_at, updated_at)
         VALUES ('a-an', 'conv-an', 1, 'answer', 'q-an', ?, ?, ?, 'done', ?, ?)`,
        [
          "## Regional summary\n\nAll figures in $ thousands.\n\nNorth reached [=1] with margin [=2] and index [=3].\n\n| Region | Total | Volume |\n| --- | --- | --- |\n| North | 1,250 | 12,500 |\n| South | 840 | 8,400 |\n\n| Region | Chart total |\n| --- | --- |\n| North | 1,250 |\n| South | 840 |",
          JSON.stringify(figures),
          JSON.stringify([analysis]),
          AT,
          AT,
        ],
      );
    } finally {
      db.close();
    }

    const { messages } = await core.getConversation("conv-an");
    const answer = messages.find((m): m is ConversationAnswer => m.id === "a-an");
    if (!answer) throw new Error("Missing stored Answer.");

    const blocks = answerBlocks(answer);
    const runs = figureRunsOfAnswer(answer, blocks);
    expect(runs).toHaveLength(1);
    expect(runs[0]?.versions).toEqual(analysis.versions);
    expect(runs[0]?.tables).toHaveLength(2);
    expect(runs[0]?.tables?.map((each) => each.label)).toEqual([
      "Total amount by region",
      "Region chart",
    ]);
    expect(runs[0]?.values.map((v) => v.unit)).toEqual(["USD", "%"]);

    const mind = await core.createMind({ title: "Region Report" });
    await core.addToNote({
      mindId: mind.id,
      blocks,
      figureRuns: runs,
      origin: null,
      model: null,
    });

    const schedule = await core.getFigureSchedule(mind.id);
    const tableRows = schedule.rows.filter((row) => row.analysisTable);
    expect(tableRows).toHaveLength(2);
    expect(tableRows[0]?.analysisTable?.title).toBe("Total amount by region");
    expect(tableRows[0]?.shown).toEqual({ state: "not-checked", reason: "analysis" });
    expect(schedule.rows.some((row) => row.reading.chars === "$1,250.5")).toBe(true);
    expect(schedule.rows.some((row) => row.reading.chars === "42.5%")).toBe(true);

    // Checking the Note sends the heading and framing line above the Analysis figure (`withAboveNow`).
    const checked = await core.checkMind({
      requestId: randomUUID(),
      mindId: mind.id,
      mode: "all",
    });
    expect(checked.kind).toBe("checked");
    expect(checkPrompts.some((p) => p.includes('\\"heading\\":\\"Regional summary\\"'))).toBe(true);
    expect(checkPrompts.some((p) => p.includes("All figures in $ thousands."))).toBe(true);
    core.close();
  });

  test("a Note with a workbook what-if calculated figure projects and exports workbookFormulaText", async () => {
    const dataDir = await createTempDataFolder();
    const sources = await createTempDataFolder();
    const core = startCore(dataDir);
    await core.setOutputLocation(join(dataDir, "Documents", "IncarnaMind"));
    const [doc] = await addAndProcess(core, [
      await writeSourceFile(sources, "Model.txt", "Growth assumption: 3%\nEBITDA: 120\n"),
    ]);
    if (!doc) throw new Error("Missing doc.");

    const workbookFigure: CalculatedFigure = {
      label: "2027 EBITDA",
      formula: "B2*(1+B1)",
      inputs: [
        {
          name: "g",
          label: "Growth",
          citation: {
            passageId: "p1",
            documentId: doc.id,
            documentName: doc.name,
            contentHash: doc.contentHash,
            pageFrom: 1,
            pageTo: 1,
            location: null,
            quote: "Growth assumption: 3%",
            check: "found",
            checkReason: null,
          },
          number: {
            chars: "3%",
            at: 19,
            value: 0.03,
            scale: 1,
            scaleWord: null,
            unit: { kind: "percent" },
            decimals: 0,
            approximate: false,
            reading: null,
          },
          cell: { sheet: "Model", ref: "B1", stored: 0.03 },
          unitStatement: null,
        },
      ],
      value: 126,
      unit: { kind: "plain" },
      approximate: false,
      shown: "126",
      show: { language: "en", as: null, decimals: 0, scale: null },
      literals: [],
      engine: FORMULA_VERSION,
      written: null,
      workbook: {
        cell: {
          sheet: "Model",
          ref: "B3",
          label: "2027 EBITDA",
          formula: "=B2*(1+B1)",
          value: 123.6,
          input: {
            name: "ebitda",
            label: "EBITDA",
            citation: {
              passageId: "p1",
              documentId: doc.id,
              documentName: doc.name,
              contentHash: doc.contentHash,
              pageFrom: 1,
              pageTo: 1,
              location: null,
              quote: "EBITDA: 120",
              check: "found",
              checkReason: null,
            },
            number: {
              chars: "120",
              at: 8,
              value: 120,
              scale: 1,
              scaleWord: null,
              unit: { kind: "plain" },
              decimals: 0,
              approximate: false,
              reading: null,
            },
            cell: { sheet: "Model", ref: "B3", stored: 123.6 },
            unitStatement: null,
          },
        },
        steps: [{ sheet: "Model", ref: "B3", label: "EBITDA", formula: "=B2*(1+B1)", value: 126 }],
        formulaCells: 1,
        moreInputs: 0,
        saved: 123.6,
        savedShown: "123.6",
        text: null,
        changes: [{ input: "g", value: 0.05, shown: "5%" }],
        kept: [{ sheet: "Model", ref: "B2", reason: "too-large", name: null }],
        engine: 1,
      },
    };

    const mind = await core.createMind({ title: "Forecast" });
    await core.addToNote({
      mindId: mind.id,
      origin: null,
      model: null,
      blocks: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "2027 EBITDA is " },
            calculatedFigureNode(workbookFigure, "wb-fig-1"),
            { type: "text", text: "." },
          ],
        },
      ],
    });

    const schedule = await core.getFigureSchedule(mind.id);
    const row = schedule.rows.find((each) => each.calculated !== null);
    expect(row?.calculated?.figure.workbook?.changes).toEqual([
      { input: "g", value: 0.05, shown: "5%" },
    ]);

    const saved = await core.saveFigureScheduleExport(mind.id);
    if (saved.status !== "saved") throw new Error("Export did not save.");
    const files = unzip(new Uint8Array(readFileSync(saved.file.path)));
    const strings = part(files, "xl/sharedStrings.xml");
    expect(strings).toContain("Model!B3");
    expect(strings).toContain("=B2*(1+B1)");
    expect(strings).toContain("Growth");
    expect(strings).toContain("5%");
    core.close();
  });
});
