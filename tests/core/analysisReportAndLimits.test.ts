/**
 * Analysis reports (set-aside rows, charts, pictures, missing plot glyphs, outcome lines),
 * duplicate input refusal, unknown passage refusal and per-run analysis limits reached through a
 * connected AI's `run_analysis` Tool and `core.checkClaim`.
 */
import { once } from "node:events";
import { createConnection } from "node:net";
import { createInterface } from "node:readline";
import { describe, expect, onTestFinished, test } from "vitest";
import type { AnalysisRuntime } from "../../src/core/adapters";
import { agentSocketPath } from "../../src/core/agents";
import {
  createFakeAnalysisRuntime,
  FAKE_PYTHON,
  type FakeAnswer,
} from "../../src/core/analysis/fake";
import { MAX_ANALYSES_PER_ANSWER } from "../../src/core/analysis/recorder";
import type { AgentLaunch } from "../../src/core/api";
import { ANALYSIS_TOOLS } from "../../src/core/tools";
import { handshakeLine } from "../../src/shared/agentSocket";
import { type AnalysisJob, endedBefore, noAnalysisOutput } from "../../src/shared/analysis";
import { shownPassages } from "../helpers/citations";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { scriptedModel, scriptedModels } from "../helpers/models";
import { buildPdf } from "../helpers/pdf";
import { type SheetRow, sheetWithRows } from "../helpers/sheetRows";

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
      if (result.isError) {
        throw new Error(`Tool ${name} error: ${result.content?.map((p) => p.text).join("")}`);
      }
      return { isError: false, structured: result.structuredContent };
    },
  };
}

function loadWorksheet(earlier: Partial<SheetRow>): Buffer {
  return sheetWithRows("Load", [
    { cells: ["Item", "Unit mass (kg)", "Quantity", "Subtotal (kg)"] },
    { cells: ["Glass beads", 0.125, 2, 0.25], ...earlier },
    { cells: ["Control weights", 0.05, 3, 0.15], ...earlier },
    { cells: ["TOTAL", "", "", 0.4], ...earlier },
    { cells: ["Glass beads", 0.075, 2, 0.15] },
    { cells: ["Control weights", 0.05, 2, 0.1] },
    { cells: ["TOTAL", "", "", 0.25] },
  ]);
}

async function startAgentWithFiles(
  files: { name: string; contents: Uint8Array | string }[],
  runtime: AnalysisRuntime,
) {
  const dataDir = await createTempDataFolder();
  const core = startCore(dataDir, {
    agents: {
      socketPath: agentSocketPath(dataDir),
      launcher: { command: process.execPath, args: [] },
      version: "0.0.0-test",
    },
    analysisRuntime: runtime,
  });
  onTestFinished(() => core.close());
  core.on("consent.requested", (asked) => void core.respondToConsent(asked.requestId, true));
  const sources = await createSourceFolder();
  const docs = await addAndProcess(
    core,
    await Promise.all(files.map((file) => writeSourceFile(sources, file.name, file.contents))),
  );
  const folder = await core.createLibraryGroup({ name: "Files", description: "" });
  for (const doc of docs) await core.assignDocumentGroup(doc.id, folder.id);
  await core.setAgentsEnabled(true);
  const { launch } = await core.connectAgent({ name: "Claude Code", folderIds: [folder.id] });
  const agent = await connectAgent(launch);
  return { agent, docs };
}

describe("analysis reports and limits", () => {
  test.each([
    [{ struck: true }, "rows 2–4, which the file strikes through"],
    [{ hidden: true }, "rows 2–4, which the file hides"],
    [
      { struck: true, hidden: true },
      "rows 2–4, which the file strikes through, and rows 2–4, which the file hides",
    ],
  ] as const)(
    "names set-aside rows in the input line and when a figure counts them (%o)",
    async (earlier, said) => {
      const runtime = createFakeAnalysisRuntime({
        answer: (job: AnalysisJob): FakeAnswer => {
          const [input] = job.inputs;
          const rows = input?.kind === "table" ? (input.rowNumbers ?? []) : [];
          const at = input?.kind === "table" ? input.columns.indexOf("Subtotal (kg)") : -1;
          const cells = input?.kind === "table" ? input.rows.map((row) => row[at]) : [];
          const value = cells.reduce<number>(
            (sum, cell) => sum + (typeof cell === "number" ? cell : 0),
            0,
          );
          return {
            output: {
              results: [
                {
                  kind: "figure",
                  name: "total",
                  label: "Total load",
                  unit: "kg",
                  value,
                  of: {
                    input: "load",
                    columns: ["Subtotal (kg)"],
                    rows: [[rows[0] ?? 2, rows.at(-1) ?? 2]],
                    count: rows.length,
                    how: "sum",
                  },
                },
              ],
            },
          };
        },
      });
      const { agent, docs } = await startAgentWithFiles(
        [{ name: "Load worksheet.xlsx", contents: loadWorksheet(earlier) }],
        runtime,
      );
      const res = await agent.call("run_analysis", {
        title: "Load",
        inputs: [{ name: "load", documentId: docs[0]?.id }],
        code: "figure(...)",
      });
      const report = res.structured?.report ?? "";
      expect(report).toContain(`it holds ${said}: drop such rows by their numbers`);
      expect(report).toContain(`it counts ${said}: never give it as the sheet's current figure`);
      expect(report).toContain("kg");
    },
  );

  test("marks and reports charts, pictures and plots left out for missing font glyphs", async () => {
    const runtime: AnalysisRuntime = {
      languages: [FAKE_PYTHON],
      async run() {
        return {
          end: { kind: "done" },
          ms: 5,
          output: {
            ...noAnalysisOutput(),
            results: [{ kind: "figure", name: "rev", label: "Revenue", unit: "USD", value: 200 }],
            charts: [
              {
                kind: "bar",
                title: "Quarterly revenue",
                x: "Quarter",
                y: ["Revenue"],
                table: {
                  columns: ["Quarter", "Revenue"],
                  rows: [
                    ["Q1", 120],
                    ["Q2", 80],
                  ],
                  rowCount: 2,
                  columnCount: 2,
                },
              },
            ],
            pictures: [
              {
                title: "Trend line",
                png: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==",
                width: 100,
                height: 80,
              },
            ],
            withoutGlyphs: ["日本語チャート", "图表二", "图表三", "图表四", "图表五", "图表六"],
          },
          outFiles: {
            files: [
              { name: "summary.txt", bytes: 12, sha256: "a".repeat(64), text: "Total: 200\n" },
            ],
            left: 2,
          },
        };
      },
      close() {},
    };
    const { agent, docs } = await startAgentWithFiles(
      [{ name: "Sales.csv", contents: "Quarter,Revenue\nQ1,120\nQ2,80\n" }],
      runtime,
    );
    const res = await agent.call("run_analysis", {
      title: "Charts",
      inputs: [{ name: "sales", documentId: docs[0]?.id }],
      code: "chart(...)",
    });
    const report = res.structured?.report ?? "";
    expect(report).toContain("Revenue: 200 USD");
    expect(report).toContain("[=chart 1] Quarterly revenue (bar of Revenue by Quarter)");
    expect(report).toContain("[=picture 1] Trend line (a picture matplotlib drew)");
    expect(report).toContain("Left out: 6 pictures");
    expect(report).toContain("1 more");
  });

  test("reports out-of-memory, stopped, starting and busy outcomes", async () => {
    const outcomes = [
      endedBefore({ kind: "out-of-memory" }),
      endedBefore({ kind: "stopped" }),
      endedBefore({ kind: "unavailable", reason: "starting", detail: "starting" }),
      endedBefore({ kind: "unavailable", reason: "busy", detail: "busy" }),
      endedBefore({ kind: "error", message: "ZeroDivisionError", line: null }),
    ];
    let index = 0;
    const runtime: AnalysisRuntime = {
      languages: [FAKE_PYTHON],
      async run() {
        return outcomes[index++] ?? { end: { kind: "done" }, output: noAnalysisOutput(), ms: 1 };
      },
      close() {},
    };
    const { agent, docs } = await startAgentWithFiles(
      [{ name: "Sales.csv", contents: "Quarter,Revenue\nQ1,120\n" }],
      runtime,
    );
    const callOnce = () =>
      agent.call("run_analysis", {
        title: "Run",
        inputs: [{ name: "sales", documentId: docs[0]?.id }],
        code: "pass",
      });
    expect((await callOnce()).structured?.report).toContain("ran out of memory and was stopped");
    expect((await callOnce()).structured?.report).toContain("was stopped before it finished");
    expect((await callOnce()).structured?.report).toContain(
      "Python is still starting on this computer",
    );
    expect((await callOnce()).structured?.report).toContain("Python was busy with other analyses");
    expect((await callOnce()).structured?.report).toContain(
      "It stopped with an error:\nZeroDivisionError",
    );
  });

  test("refuses reading the same sheet or document table twice in one run", async () => {
    const at = [72, 220] as const;
    const row = (cells: readonly string[], y: number) =>
      cells.map((text, index) => ({ text, x: at[index] ?? 72, y }));
    const pdf = buildPdf([
      {
        lines: ["Prices"],
        placed: [
          ...row(["Item", "Price"], 680),
          ...row(["Bolt", "12"], 660),
          ...row(["Nut", "8"], 640),
        ],
      },
    ]);
    const runtime = createFakeAnalysisRuntime({ answer: () => ({ output: { results: [] } }) });
    const { agent, docs } = await startAgentWithFiles(
      [
        { name: "Sales.csv", contents: "Quarter,Revenue\nQ1,120\n" },
        { name: "Prices.pdf", contents: pdf },
      ],
      runtime,
    );
    const csvDoc = docs.find((each) => each.name.startsWith("Sales"));
    const pdfDoc = docs.find((each) => each.name.startsWith("Prices"));

    const dupCsv = await agent.call("run_analysis", {
      title: "Dup sheet",
      inputs: [
        { name: "first", documentId: csvDoc?.id },
        { name: "second", documentId: csvDoc?.id },
      ],
      code: "pass",
    });
    expect(dupCsv.structured?.id).toBeNull();
    expect(dupCsv.structured?.report).toContain(
      "Every Passage of a sheet reads the whole sheet: give the sheet once",
    );

    const dupPdf = await agent.call("run_analysis", {
      title: "Dup table",
      inputs: [
        { name: "a", documentId: pdfDoc?.id },
        { name: "b", documentId: pdfDoc?.id },
      ],
      code: "pass",
    });
    expect(dupPdf.structured?.id).toBeNull();
    expect(dupPdf.structured?.report).toContain(
      "Every Passage of table 1 reads the whole table: give it once",
    );
  });

  test("refuses an unknown passage id and stops after MAX_ANALYSES_PER_ANSWER in core.checkClaim", async () => {
    const reports: string[] = [];
    let runs = 0;
    const model = scriptedModel((call) => {
      for (const result of call.results) {
        if (result.tool === ANALYSIS_TOOLS.run) reports.push(result.text);
      }
      const searches = call.results.filter((result) => result.tool === "search_documents");
      if (searches.length === 0) {
        return { calls: [{ tool: "search_documents", input: { query: "Revenue" } }] };
      }
      const passage = searches.flatMap((each) => shownPassages(each.text))[0];
      if (runs === 0) {
        runs++;
        return {
          calls: [
            {
              tool: ANALYSIS_TOOLS.run,
              input: {
                title: "Bad passage",
                inputs: [{ name: "bad", passage: "" }],
                code: "pass",
              },
            },
            {
              tool: ANALYSIS_TOOLS.run,
              input: {
                title: "Number input in check",
                inputs: [{ name: "num", citation: 1 }],
                code: "pass",
              },
            },
          ],
        };
      }
      if (runs <= MAX_ANALYSES_PER_ANSWER + 1) {
        runs++;
        return {
          calls: [
            {
              tool: ANALYSIS_TOOLS.run,
              input: {
                title: `Run ${runs}`,
                inputs: [{ name: "sales", passage: passage?.id }],
                code: `result("n", ${runs})`,
              },
            },
          ],
        };
      }
      return { text: "Verdict: supported\nExplanation: Checked.\nEvidence: []" };
    });
    const runtime = createFakeAnalysisRuntime({
      answer: () => ({
        output: { results: [{ kind: "figure", name: "n", label: "N", unit: null, value: 120 }] },
      }),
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
      await writeSourceFile(sources, "Sales.csv", "Quarter,Revenue\nQ1,120\n"),
    ]);
    await core.checkClaim({ claim: "Q1 revenue was 120." });

    expect(reports.some((text) => text.includes("passage isn't a Passage you were given"))).toBe(
      true,
    );
    expect(reports.some((text) => text.includes("a check's Analysis reads rows only"))).toBe(true);
    expect(
      reports.some((text) =>
        text.includes(
          `You have run ${MAX_ANALYSES_PER_ANSWER} analyses for this Question, as many as one Answer may`,
        ),
      ),
    ).toBe(true);
  });

  test("notes a single footnote mark on a Document table cell", async () => {
    const at = [72, 220] as const;
    const row = (cells: readonly string[], y: number) =>
      cells.map((text, index) => ({ text, x: at[index] ?? 72, y }));
    const pdf = buildPdf([
      {
        lines: ["Prices"],
        placed: [
          ...row(["Item", "Price"], 680),
          ...row(["Bolt", "12*"], 660),
          ...row(["Nut", "8"], 640),
        ],
      },
    ]);
    const runtime = createFakeAnalysisRuntime({ answer: () => ({ output: { results: [] } }) });
    const { agent, docs } = await startAgentWithFiles(
      [{ name: "Prices.pdf", contents: pdf }],
      runtime,
    );
    const res = await agent.call("run_analysis", {
      title: "Prices",
      inputs: [{ name: "prices", documentId: docs[0]?.id }],
      code: "pass",
    });
    expect(res.structured?.report).toContain("1 cell has a footnote mark after its number");
  });
});
