/**
 * Document tables (PDF, Word, PowerPoint), explicit ranges, scan refusals, unplaced cells and
 * column number parsing reached through a connected AI's `run_analysis` Tool and `core.checkClaim`.
 */
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createConnection } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { describe, expect, onTestFinished, test } from "vitest";
import { DATABASE_FILE } from "../../src/core";
import { agentSocketPath } from "../../src/core/agents";
import { createFakeAnalysisRuntime, type FakeAnswer } from "../../src/core/analysis/fake";
import type { AgentLaunch } from "../../src/core/api";
import { createFakeTextRecognizer, type FakeScanScript } from "../../src/core/documents/scan/fake";
import { openDatabase } from "../../src/core/storage";
import { ANALYSIS_TOOLS } from "../../src/core/tools";
import { handshakeLine } from "../../src/shared/agentSocket";
import type {
  AnalysisCell,
  AnalysisFigureRows,
  AnalysisInput,
  AnalysisJob,
  AnalysisValue,
  FigureHow,
} from "../../src/shared/analysis";
import { shownPassages } from "../helpers/citations";
import { createTempDataFolder, NO_MODEL_FILES, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { scriptedModel, scriptedModels } from "../helpers/models";
import { buildPdf, type PdfPage } from "../helpers/pdf";
import { para, pptxOf, sp, txBody, xfrm } from "../helpers/pptx";
import { escapeXml, paragraph, STYLES, table, wordFile } from "../helpers/word";

type TableInput = Extract<AnalysisInput, { kind: "table" }>;

const isNumber = (cell: AnalysisCell): cell is number =>
  typeof cell === "number" && Number.isFinite(cell);

function runsOf(rows: readonly number[]): [number, number][] {
  const runs: [number, number][] = [];
  for (const row of rows) {
    const last = runs.at(-1);
    if (last && last[1] === row - 1) last[1] = row;
    else runs.push([row, row]);
  }
  return runs;
}

function figureOf(input: TableInput, column: string, how: FigureHow): AnalysisValue {
  const at = input.columns.indexOf(column);
  if (at < 0) throw new Error(`${input.name} has no column ${column}`);
  const rows = input.rowNumbers ?? [];
  const values = input.rows.map((row) => row[at] ?? null).filter(isNumber);
  const value = how === "count" ? values.length : values.reduce((sum, each) => sum + each, 0);
  const of: AnalysisFigureRows = {
    input: input.name,
    columns: [column],
    rows: runsOf(rows),
    count: rows.length,
    how,
  };
  return { kind: "figure", name: `${how}_${at}`, label: column, unit: null, value, of };
}

const column = (input: TableInput | undefined, heading: string) => {
  const at = input?.columns.indexOf(heading) ?? -1;
  return input?.rows.map((row) => row[at] ?? null) ?? [];
};

async function connectAgent(launch: AgentLaunch) {
  const socketPath = launch.env.INCARNAMIND_AGENT_SOCKET;
  const token = launch.env.INCARNAMIND_AGENT_TOKEN;
  if (!socketPath || !token) throw new Error("Missing agent connection settings.");
  const socket = createConnection(socketPath);
  await once(socket, "connect");
  onTestFinished(() => {
    socket.destroy();
  });
  const lines = createInterface({ input: socket })[Symbol.asyncIterator]();
  let id = 0;
  const send = (message: object) => socket.write(`${JSON.stringify(message)}\n`);
  const request = async (method: string, params: object) => {
    const callId = ++id;
    send({ jsonrpc: "2.0", id: callId, method, params });
    for (;;) {
      const next = await lines.next();
      if (next.done) throw new Error("Agent socket closed.");
      const message = JSON.parse(next.value) as { id?: number; error?: unknown; result?: unknown };
      if (message.id !== callId) continue;
      if ("error" in message) throw new Error(`Agent RPC error: ${JSON.stringify(message.error)}`);
      return message.result;
    }
  };
  socket.write(handshakeLine(token));
  await request("initialize", {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "test", version: "0.0.0" },
  });
  send({ jsonrpc: "2.0", method: "notifications/initialized" });
  await request("tools/list", {});
  return {
    async call(name: string, args: Record<string, unknown>) {
      const result = (await request("tools/call", { name, arguments: args })) as {
        isError?: boolean;
        structuredContent?: { id: string | null; report: string };
        content?: { text?: string }[];
      };
      return {
        isError: result.isError ?? false,
        structured: result.structuredContent,
        text: result.content?.map((part) => part.text ?? "").join("") ?? "",
      };
    },
  };
}

async function runViaAgent(options: {
  files: { name: string; contents: Uint8Array | string }[];
  helper: (job: AnalysisJob) => FakeAnswer;
  scans?: FakeScanScript;
  stored?: (dataDir: string) => void;
}) {
  const dataDir = await createTempDataFolder();
  const runtime = createFakeAnalysisRuntime({ answer: options.helper });
  const adapters = {
    agents: {
      socketPath: agentSocketPath(dataDir),
      launcher: { command: process.execPath, args: [] },
      version: "0.0.0-test",
    },
    analysisRuntime: runtime,
    ...(options.scans && {
      textRecognizer: createFakeTextRecognizer({ script: options.scans }),
      textRecognitionModelSource: NO_MODEL_FILES,
    }),
  };
  let core = startCore(dataDir, adapters);
  const sources = await createSourceFolder();
  const docs = await addAndProcess(
    core,
    await Promise.all(
      options.files.map((file) => writeSourceFile(sources, file.name, file.contents)),
    ),
  );
  if (options.stored) {
    await core.close();
    options.stored(dataDir);
    core = startCore(dataDir, adapters);
  }
  onTestFinished(() => core.close());
  core.on("consent.requested", (asked) => void core.respondToConsent(asked.requestId, true));
  const folder = await core.createLibraryGroup({ name: "Files", description: "" });
  for (const doc of docs) await core.assignDocumentGroup(doc.id, folder.id);
  await core.setAgentsEnabled(true);
  const { launch } = await core.connectAgent({ name: "Claude Code", folderIds: [folder.id] });
  const agent = await connectAgent(launch);
  const docId = (prefix: string) => {
    const found = docs.find((doc) => doc.name.startsWith(prefix));
    if (!found) throw new Error(`No Document starting with ${prefix}`);
    return found.id;
  };
  const passageFor = async (prefix: string, query: string) => {
    const res = await agent.call("search", { query });
    const passages =
      (
        res.structured as unknown as {
          passages?: { passageId: string; document: string }[];
        }
      )?.passages ?? [];
    const found = passages.find((each) => each.document.startsWith(prefix));
    if (!found)
      throw new Error(
        `No Passage of ${prefix} for "${query}" (docs: ${JSON.stringify(docs.map((d) => [d.name, d.status]))})`,
      );
    return found.passageId;
  };
  return {
    agent,
    docId,
    passageFor,
    inputs: () =>
      runtime.jobs.flatMap((job) =>
        job.inputs.flatMap((input) => (input.kind === "table" ? [input] : [])),
      ),
  };
}

const PAYMENTS = [
  ["2025-04-02", "Hollin Pumps", "1,240.50¹"],
  ["2025-04-03", "Garth Fencing*", "3,980.00"],
  ["2025-04-07", "Mere Lane Haulage", "615.25"],
  ["2025-04-09", "Hollin Pumps", "2,075.75²"],
  ["2025-04-14", "Tarn Electrical", "9,410.00"],
  ["2025-04-16", "Garth Fencing", "4,402.10"],
  ["2025-04-22", "Brack Survey Co", "1,118.40¹"],
  ["2025-04-25", "Mere Lane Haulage", "780.00"],
  ["2025-05-01", "Tarn Electrical", "6,333.33"],
  ["2025-05-06", "Hollin Pumps", "2,250.00"],
  ["2025-05-12", "Brack Survey Co", "3,019.95"],
  ["2025-05-19", "Garth Fencing", "1,650.60²"],
  ["2025-05-27", "Tarn Electrical", "5,125.00"],
] as const;
const PAID = [
  124_050, 398_000, 61_525, 207_575, 941_000, 440_210, 111_840, 78_000, 633_333, 225_000, 301_995,
  165_060, 512_500,
];
const pounds = (cents: number) =>
  (cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function registerPdf(): Uint8Array {
  const footer = (page: number) => ({
    text: `Northfield Water - grants register - page ${page}`,
    x: 72,
    y: 40,
  });
  const at = [72, 160, 380] as const;
  const row = (cells: readonly string[], y: number) =>
    cells.flatMap((text, index) => (text ? [{ text, x: at[index] ?? 72, y }] : []));
  const parts = [PAYMENTS.slice(0, 5), PAYMENTS.slice(5, 10), PAYMENTS.slice(10)];
  let carried = 0;
  let paid = 0;
  const register = parts.map((rows, index): PdfPage => {
    const placed = [...row(["Date", "Supplier", "Amount (GBP)"], 700)];
    let y = 684;
    if (index > 0) {
      placed.push(...row(["", "Brought forward", pounds(carried)], y));
      y -= 16;
    }
    for (const payment of rows) {
      placed.push(...row(payment, y));
      carried += PAID[paid++] ?? 0;
      y -= 16;
    }
    const last = index === parts.length - 1;
    placed.push(...row(["", last ? "Total paid" : "Carried forward", pounds(carried)], y - 4));
    return {
      lines: [`Grants register, April and May 2025${index > 0 ? " (continued)" : ""}`],
      placed: [...placed, footer(index + 2)],
    };
  });
  return buildPdf([
    { lines: ["Northfield Water", "", "Grants register: April and May 2025"] },
    ...register,
  ]);
}

function twoTablePdf(): Uint8Array {
  const at = [72, 220, 320] as const;
  const row = (cells: readonly string[], y: number) =>
    cells.map((text, index) => ({ text, x: at[index] ?? 72, y }));
  return buildPdf([
    {
      lines: ["Quarterly figures"],
      placed: [
        ...row(["Region", "2024", "2025"], 680),
        ...row(["North", "100", "120"], 660),
        ...row(["South", "80", "95"], 640),
        ...row(["Line", "Q1", "Q2"], 540),
        ...row(["Pumps", "40", "50"], 520),
        ...row(["Valves", "30", "35"], 500),
      ],
    },
  ]);
}

function twoTableWord(): Buffer {
  return wordFile({
    body: [
      paragraph("Summary"),
      table([
        ["Region", "2024", "2025"],
        ["North", "100", "120"],
        ["South", "80", "95"],
      ]),
      paragraph("Breakdown"),
      table([
        ["Item", "Units", "Cost"],
        ["Pipe", "10", "500"],
        ["Valve", "5", "250"],
      ]),
    ].join(""),
    styles: STYLES,
  });
}

function slideTable(rows: readonly (readonly string[])[]): string {
  const grid = `<a:tblGrid>${rows[0]?.map(() => '<a:gridCol w="1200000"/>').join("") ?? ""}</a:tblGrid>`;
  const body = rows
    .map(
      (cells) =>
        `<a:tr h="300000">${cells
          .map(
            (text) =>
              `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>${escapeXml(text)}</a:t></a:r></a:p></a:txBody></a:tc>`,
          )
          .join("")}</a:tr>`,
    )
    .join("");
  return [
    `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="2" name="Table"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>`,
    xfrm(457200, 914400, 5000000, 1500000),
    `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl>${grid}${body}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`,
  ].join("");
}

function twoTableDeck(): Buffer {
  return pptxOf({
    slides: [
      {
        shapes: [
          sp({
            id: 2,
            name: "Title",
            spPr: xfrm(457200, 200000, 5000000, 400000),
            body: txBody(para("Metrics")),
          }),
          slideTable([
            ["Metric", "2024", "2025"],
            ["ARR", "10", "14"],
            ["NRR", "110", "115"],
          ]),
          slideTable([
            ["Region", "Q1", "Q2"],
            ["East", "4", "6"],
            ["West", "5", "7"],
          ]),
        ].join(""),
      },
    ],
  });
}

const SCANS = join(import.meta.dirname, "..", "fixtures", "scans");

function scanScript(): FakeScanScript {
  const read = JSON.parse(readFileSync(join(SCANS, "read.json"), "utf8")) as FakeScanScript;
  const page = read.pages.table ?? {};
  return { pages: { 1: page.lines ? { ...page, lines: page.lines.slice(0, 25) } : page } };
}

describe("document tables in run_analysis", () => {
  test("reads a multi-page PDF table as one table, strips footnote marks and reports page span", async () => {
    const ctx = await runViaAgent({
      files: [{ name: "Grants register.pdf", contents: registerPdf() }],
      helper: (job) => {
        const [input] = job.inputs;
        if (input?.kind !== "table") throw new Error("No table.");
        return { output: { results: [figureOf(input, "Amount (GBP)", "sum")] } };
      },
    });
    const res = await ctx.agent.call("run_analysis", {
      title: "Payments",
      inputs: [{ name: "payments", documentId: ctx.docId("Grants register") }],
      code: "figure(...)",
    });
    expect(res.isError).toBe(false);
    const report = res.structured?.report ?? "";
    expect(report).toContain("table 1 (pp. 2–4)");
    expect(report).toContain("4 cells have a footnote mark after their numbers");
    const [input] = ctx.inputs();
    expect(column(input, "Amount (GBP)").slice(0, 5)).toEqual([
      1240.5, 3980, 615.25, 2075.75, 9410,
    ]);
  });

  test("refuses a Document with no table of figures", async () => {
    const ctx = await runViaAgent({
      files: [
        { name: "Notes.pdf", contents: buildPdf([{ lines: ["Only prose here, no figures."] }]) },
      ],
      helper: () => ({ output: { results: [] } }),
    });
    const res = await ctx.agent.call("run_analysis", {
      title: "Check",
      inputs: [{ name: "notes", documentId: ctx.docId("Notes") }],
      code: "pass",
    });
    expect(res.structured?.id).toBeNull();
    expect(res.structured?.report).toContain("has no table of figures with rows and columns");
    expect(ctx.inputs()).toEqual([]);
  });

  test("lists multiple tables with p., section and slide locations when no table is chosen", async () => {
    const ctx = await runViaAgent({
      files: [
        { name: "TwoPdf.pdf", contents: twoTablePdf() },
        { name: "TwoWord.docx", contents: twoTableWord() },
        { name: "TwoDeck.pptx", contents: twoTableDeck() },
      ],
      helper: () => ({ output: { results: [] } }),
    });
    const pdfRes = await ctx.agent.call("run_analysis", {
      title: "PDF",
      inputs: [{ name: "t", documentId: ctx.docId("TwoPdf") }],
      code: "pass",
    });
    expect(pdfRes.structured?.report).toContain("more than one table");
    expect(pdfRes.structured?.report).toContain('table 1 (p. 1): "Region | 2024 | 2025", 2 rows');
    expect(pdfRes.structured?.report).toContain('table 2 (p. 1): "Line | Q1 | Q2", 2 rows');

    const wordRes = await ctx.agent.call("run_analysis", {
      title: "Word",
      inputs: [{ name: "t", passageId: await ctx.passageFor("TwoWord", "North South") }],
      code: "pass",
    });
    expect(wordRes.structured?.report).toContain("more than one table");
    expect(wordRes.structured?.report).toContain("table 1 (section 1)");

    const deckRes = await ctx.agent.call("run_analysis", {
      title: "Deck",
      inputs: [{ name: "t", passageId: await ctx.passageFor("TwoDeck", "ARR NRR") }],
      code: "pass",
    });
    expect(deckRes.structured?.report).toContain("more than one table");
    expect(deckRes.structured?.report).toContain("table 1 (slide 1)");
  });

  test("warns on scanned tables and refuses to recalculate figures from them", async () => {
    const ctx = await runViaAgent({
      files: [
        {
          name: "Scanned.pdf",
          contents: buildPdf([{ scan: readFileSync(join(SCANS, "table.jpg")) }]),
        },
      ],
      scans: scanScript(),
      helper: (job) => {
        const [input] = job.inputs;
        if (input?.kind !== "table") throw new Error("No table.");
        return { output: { results: [figureOf(input, "2025", "sum")] } };
      },
    });
    const res = await ctx.agent.call("run_analysis", {
      title: "Scan",
      inputs: [{ name: "lines", passageId: await ctx.passageFor("Scanned", "Freight software") }],
      code: "figure(...)",
    });
    const report = res.structured?.report ?? "";
    expect(report).toContain("Its numbers were read from a scan by text recognition");
    expect(report).toContain("cells were read from a scan, which may have misread them");
    expect(ctx.inputs()[0]?.readFromScan).toBe(true);
  });

  test("falls back to onlyPlace when a row span breaks, leaving unfound cells as text", async () => {
    const at = [72, 220, 320] as const;
    const row = (cells: readonly string[], y: number) =>
      cells.map((text, index) => ({ text, x: at[index] ?? 72, y }));
    const pdf = buildPdf([
      {
        lines: ["Statement"],
        placed: [
          ...row(["Metric", "2024", "2025"], 680),
          ...row(["Revenue", "412.6", "601.2"], 660),
          ...row(["Profit", "90.0", "110.5"], 640),
        ],
      },
    ]);
    const ctx = await runViaAgent({
      files: [{ name: "Statement.pdf", contents: pdf }],
      helper: (job) => {
        const [input] = job.inputs;
        if (input?.kind !== "table") throw new Error("No table.");
        return { output: { results: [figureOf(input, "2025", "sum")] } };
      },
      stored: (dataDir) => {
        const db = openDatabase(join(dataDir, DATABASE_FILE));
        try {
          db.run("UPDATE document_pages SET text = replace(text, '601.2', '601,2')");
        } finally {
          db.close();
        }
      },
    });
    const res = await ctx.agent.call("run_analysis", {
      title: "Statement",
      inputs: [{ name: "pnl", documentId: ctx.docId("Statement") }],
      code: "figure(...)",
    });
    const [input] = ctx.inputs();
    // "412.6" still occurs once in the page text (onlyPlace places it); "601.2" is missing so it stays text.
    expect(column(input, "2024")[0]).toBe(412.6);
    expect(column(input, "2025")[0]).toBe("601.2");
    expect(res.structured?.report).toContain("isn't a number");
  });

  test("chooses a numbered table and parses explicit ranges during core.checkClaim", async () => {
    const reports: string[] = [];
    let step = 0;
    const model = scriptedModel((call) => {
      for (const result of call.results) {
        if (result.tool === ANALYSIS_TOOLS.run && !reports.includes(result.text)) {
          reports.push(result.text);
        }
      }
      const searches = call.results.filter((result) => result.tool === "search_documents");
      if (searches.length === 0) {
        return { calls: [{ tool: "search_documents", input: { query: "Pumps Valves North" } }] };
      }
      const passages = searches.flatMap((each) => shownPassages(each.text));
      const pdfPassage = passages.find((each) => each.document.startsWith("Two"));
      const csvPassage = passages.find((each) => each.document.startsWith("Sales"));
      if (step === 0) {
        step++;
        return {
          calls: [
            {
              tool: ANALYSIS_TOOLS.run,
              input: {
                title: "Table two",
                inputs: [{ name: "t2", passage: pdfPassage?.id, table: 2, range: "A1:C2" }],
                code: "figure(...)",
              },
            },
          ],
        };
      }
      if (step === 1) {
        step++;
        return {
          calls: [
            {
              tool: ANALYSIS_TOOLS.run,
              input: {
                title: "Named range",
                inputs: [{ name: "bad", passage: csvPassage?.id, range: "C3:A1" }],
                code: "pass",
              },
            },
          ],
        };
      }
      if (step === 2) {
        step++;
        return {
          calls: [
            {
              tool: ANALYSIS_TOOLS.run,
              input: {
                title: "Sheet range",
                inputs: [{ name: "ok", passage: csvPassage?.id, range: "A1:B2" }],
                code: "pass",
              },
            },
          ],
        };
      }
      return {
        text: "Verdict: supported\nExplanation: Checked.\nEvidence: []",
      };
    });
    const runtime = createFakeAnalysisRuntime({
      answer: (job) => {
        const [input] = job.inputs;
        if (input?.kind !== "table") return { output: { results: [] } };
        const numericCol = input.columns[1] ?? "";
        return { output: { results: [figureOf(input, numericCol, "sum")] } };
      },
    });
    const core = startCore(await createTempDataFolder(), {
      createChatModel: scriptedModels(model).createChatModel,
      analysisRuntime: runtime,
    });
    onTestFinished(() => core.close());
    core.on("consent.requested", (asked) => void core.respondToConsent(asked.requestId, true));
    await core.saveChatProvider({
      kind: "anthropic",
      apiKey: "sk-test",
      modelId: "claude-haiku-5-5",
    });
    const sources = await createSourceFolder();
    await addAndProcess(core, [
      await writeSourceFile(sources, "Two.pdf", twoTablePdf()),
      await writeSourceFile(sources, "Sales.csv", "Region,Revenue\nNorth,120\nSouth,80\n"),
    ]);
    await core.checkClaim({ claim: "Pumps Q1 was 40 and North was 120." });

    expect(reports[0]).toContain("table 2 (p. 1)");
    expect(reports[0]).toContain("Q1: 40");
    expect(reports[1]).toContain("Nothing ran.");
    expect(reports[1]).toContain("C3:A1");
    expect(reports[2]).toContain("A1:B2");
    expect(reports[2]).toContain("Revenue: 120");
  });
});

describe("column numbers and non-numeric cells in run_analysis", () => {
  test("parses column-consistent formats and reports non-numeric cells and mixed formats", async () => {
    const csv = [
      "Item,Pair,Comma,MixedSign,MixedCurrency,TrailingSign",
      'a,"(100)","1.234,56","(100)",$100,5-',
      'b,"(20)","2,5",-5,€20,10',
      'c,50,"1.234",10,5,20',
      "d,10,1,20,10,30",
    ].join("\n");
    const ctx = await runViaAgent({
      files: [{ name: "ledger.csv", contents: csv }],
      helper: (job) => {
        const [input] = job.inputs;
        if (input?.kind !== "table") throw new Error("No table.");
        const rows = input.rowNumbers ?? [];
        const results: AnalysisValue[] = [];
        const notNumbers = [];
        for (const [colIndex, heading] of input.columns.entries()) {
          if (colIndex === 0) continue;
          const cells = input.rows.map((row) => row[colIndex] ?? null);
          const missing = cells.flatMap((cell, rowIndex) =>
            isNumber(cell) ? [] : [{ row: rows[rowIndex] ?? 0, value: String(cell ?? "") }],
          );
          results.push(figureOf(input, heading, "sum"));
          if (missing.length > 0) {
            notNumbers.push({
              input: input.name,
              column: heading,
              count: missing.length,
              cells: missing,
            });
          }
        }
        return { output: { results, notNumbers } };
      },
    });
    const res = await ctx.agent.call("run_analysis", {
      title: "Columns",
      inputs: [{ name: "ledger", documentId: ctx.docId("ledger") }],
      code: "figure(...)",
    });
    const report = res.structured?.report ?? "";
    const [input] = ctx.inputs();
    expect(column(input, "Pair")).toEqual([-100, -20, 50, 10]);
    expect(column(input, "Comma")).toEqual([1234.56, 2.5, 1234, 1]);
    expect(column(input, "MixedSign")[0]).toBe("(100)");
    expect(column(input, "MixedCurrency").slice(0, 2)).toEqual(["$100", "€20"]);
    expect(column(input, "TrailingSign")[0]).toBe("5-");
    expect(report).toContain(`2 cells of MixedCurrency in ledger aren't numbers`);
    expect(report).toContain(`1 cell of TrailingSign in ledger isn't a number`);
    expect(report).toContain(`row 2 "5-"`);
  });
});
