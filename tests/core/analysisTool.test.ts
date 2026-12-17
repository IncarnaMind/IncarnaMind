import { createHash } from "node:crypto";
import type { MockLanguageModelV4 } from "ai/test";
import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import type { Core } from "../../src/core";
import { createFakeAnalysisRuntime, type FakeAnswer } from "../../src/core/analysis/fake";
import { nodeOf } from "../../src/core/answers/blocks";
import { toolRecord } from "../../src/core/answers/toolRecord";
import { plainText } from "../../src/core/mindText";
import { type AnalysisJob, noAnalysisOutput } from "../../src/shared/analysis";
import { answerBlocks, pageBlocks } from "../../src/shared/answerBlocks";
import {
  calculatedFiguresIn,
  figureRunsFor,
  figureRunsOfAnswer,
} from "../../src/shared/figureRuns";
import { askAssistant } from "../helpers/assistant";
import { answerEnded, type ShownPassage, shownPassages } from "../helpers/citations";
import { createTempDataFolder, queryDatabase, startCore } from "../helpers/core";
import { addAndProcess, waitForProcessing, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { answerIn, question, readMind, writeMind } from "../helpers/minds";
import { answerRequests, scriptedModel, scriptedModels } from "../helpers/models";
import { xlsxOf } from "../helpers/office";

const SALES_CSV = [
  "Region,Quarter,Revenue",
  "North,2026Q1,120",
  "North,2026Q2,150.5",
  "South,2026Q1,80",
  "South,2026Q2,n/a",
].join("\n");

type Call = { tool: string; input: unknown };

function analysingModel(plan: {
  query: string;
  runs: ((passages: ShownPassage[]) => Call)[];
  answer: string;
}): MockLanguageModelV4 {
  return scriptedModel((call) => {
    const searches = call.results.filter((result) => result.tool === "search_documents");
    if (searches.length === 0) {
      return { calls: [{ tool: "search_documents", input: { query: plan.query } }] };
    }
    const ran = call.results.filter((result) => result.tool === "run_analysis").length;
    const next = plan.runs[ran];
    if (next) return { calls: [next(searches.flatMap((each) => shownPassages(each.text)))] };
    return { text: plan.answer };
  });
}

const passageOf = (passages: readonly ShownPassage[], name: string): string => {
  const found = passages.find((passage) => passage.document.startsWith(name));
  if (!found) throw new Error(`No Passage of ${name} was shown.`);
  return found.id;
};

const salesRun =
  (code = 'result("total", inputs["sales"]["Revenue"].sum(), "Total revenue", "USD")') =>
  (passages: ShownPassage[]): Call => ({
    tool: "run_analysis",
    input: {
      title: "Revenue by region",
      inputs: [{ name: "sales", passage: passageOf(passages, "sales") }],
      code,
    },
  });

function told(model: MockLanguageModelV4, tool: string): string[] {
  const last = answerRequests(model).at(-1);
  if (!last) throw new Error("The model wasn't asked anything.");
  const texts: string[] = [];
  for (const message of last.prompt) {
    if (message.role !== "tool") continue;
    for (const part of message.content) {
      if (part.type === "tool-result" && part.toolName === tool && part.output.type === "text") {
        texts.push(part.output.value);
      }
    }
  }
  return texts;
}

async function setUp(
  model: MockLanguageModelV4,
  answer: (job: AnalysisJob) => FakeAnswer,
  files: readonly { name: string; contents: string | Uint8Array }[] = [
    { name: "sales.csv", contents: SALES_CSV },
  ],
) {
  const runtime = createFakeAnalysisRuntime({ answer });
  const dataDir = await createTempDataFolder();
  const core = startCore(dataDir, {
    createChatModel: scriptedModels(model).createChatModel,
    analysisRuntime: runtime,
  });
  const saved = await core.saveChatProvider({
    kind: "anthropic",
    apiKey: "sk-test",
    modelId: "claude-haiku-5-5",
  });
  if (saved.service) await core.allowDataFlow("chat", saved.service.id);
  const sources = await createTempDataFolder();
  await addAndProcess(
    core,
    await Promise.all(files.map((file) => writeSourceFile(sources, file.name, file.contents))),
  );
  return { core, runtime, dataDir, sources };
}

async function askAndRead(core: Core, text: string, analyse?: boolean) {
  const asked = await core.askInConversation({ text, ...(analyse && { analyse }) });
  if (!asked.asked) throw new Error(`The Question wasn't asked: ${JSON.stringify(asked)}`);
  const ended = await answerEnded(core, asked.answerId);
  if (ended.event !== "finished") throw new Error(`The Answer failed: ${JSON.stringify(ended)}`);
  const read = async () => {
    const content = await core.getConversation(asked.conversation.id);
    const answer = content.messages.find((message) => message.id === asked.answerId);
    if (answer?.kind !== "answer") throw new Error("No Answer.");
    return answer;
  };
  return { answer: await read(), read };
}

const totalOf = (): FakeAnswer => ({
  output: {
    results: [{ kind: "figure", name: "total", label: "Total revenue", unit: "USD", value: 350.5 }],
  },
});

describe("an Analysis an Answer runs", () => {
  test("two inputs that read the same rows of a sheet are refused before anything runs, so a join can't count a row twice", async () => {
    const twice = (passages: ShownPassage[]): Call => ({
      tool: "run_analysis",
      input: {
        title: "Revenue",
        inputs: [
          { name: "found", passage: passageOf(passages, "sales") },
          { name: "again", passage: passageOf(passages, "sales"), range: "A1:C3" },
        ],
        code: 'df = pd.concat([inputs["found"], inputs["again"]])\nresult("n", len(df), "Rows")',
      },
    });
    const model = analysingModel({
      query: "revenue",
      runs: [twice, salesRun()],
      answer: "The total revenue is [=1].",
    });
    const jobs: AnalysisJob[] = [];
    const { core } = await setUp(model, (job) => {
      jobs.push(job);
      return totalOf();
    });

    await askAndRead(core, "What was the total revenue?");

    expect(told(model, "run_analysis")[0]).toBe(
      'Nothing ran. Fix the inputs and run it again:\n- "found" and "again" read the same rows of "sales", so joined they would count each row twice. Every Passage of a sheet reads the whole sheet: give the sheet once, as one input, and pick its rows in the code',
    );
    // The run that gives the sheet once runs, with its 4 rows once.
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.inputs.map((input) => input.name)).toEqual(["sales"]);
    expect(jobs[0]?.inputs[0]?.kind === "table" && jobs[0].inputs[0].rows).toHaveLength(4);
  });

  test.each(["error", "out-of-memory"] as const)(
    "%s after giving results publishes no figure, table or chart",
    async (kind) => {
      const model = analysingModel({
        query: "revenue",
        runs: [salesRun()],
        answer: "Revenue [=1].\n\n[=table 1]\n\n[=chart 1]",
      });
      const table = {
        columns: ["Region", "Revenue"],
        rows: [["North", 120]],
        rowCount: 1,
        columnCount: 2,
      };
      const { core } = await setUp(model, () => ({
        end: kind === "error" ? { kind, line: 4, message: "Stopped after result()." } : { kind },
        output: {
          results: [
            { kind: "figure", name: "partial", label: "Unfinished total", unit: "USD", value: 200 },
            { kind: "table", name: "partial_table", label: "Unfinished table", unit: null, table },
          ],
          charts: [{ kind: "bar", title: "Unfinished chart", x: "Region", y: ["Revenue"], table }],
        },
      }));
      const { answer } = await askAndRead(core, "What was the total revenue?");
      expect(answer.figures).toEqual([]);
      expect(answer.analyses[0]?.markers).toEqual({
        figures: [],
        tables: [],
        charts: [],
        pictures: [],
      });
      expect(answer.text).not.toContain("| Region | Revenue |");
      const report = told(model, "run_analysis").join("\n");
      expect(report).not.toContain("Unfinished total");
      expect(report).not.toContain("Unfinished table");
      expect(report).not.toContain("Unfinished chart");
      expect(report).toContain("can't be used");
    },
  );

  test("the report asks a figure worked out from an input's rows to name them, so its Citation leads to them (#2378)", async () => {
    const model = analysingModel({
      query: "revenue",
      runs: [salesRun()],
      answer: "Revenue [=1].",
    });
    const { core } = await setUp(model, totalOf);

    await askAndRead(core, "What was the total revenue?");

    expect(told(model, "run_analysis")[0]).toContain(
      "A figure worked out from an input's rows names them with of= that input's DataFrame or column.",
    );
  });

  test("a percent figure keeps its fraction and shows 0.081 as 8.1%", async () => {
    const model = analysingModel({
      query: "revenue",
      runs: [
        salesRun(
          'result("growth", inputs["sales"]["Revenue"].iloc[1] / inputs["sales"]["Revenue"].iloc[0] - 1, "Growth", "%")',
        ),
      ],
      answer: "Revenue grew [=1].",
    });
    const { core } = await setUp(
      model,
      () => ({
        output: {
          results: [{ kind: "figure", name: "growth", label: "Growth", unit: "%", value: 0.081 }],
        },
      }),
      [{ name: "sales.csv", contents: "Revenue\n1000\n1081" }],
    );
    const { answer } = await askAndRead(core, "What was revenue growth?");
    expect(answer.figures).toEqual([
      expect.objectContaining({
        value: 0.081,
        shown: "8.1%",
        unit: { kind: "percent" },
        analysis: { analysis: 1, result: "growth" },
      }),
    ]);
  });

  test.each([
    ["en", "Which year does the sheet cover?"],
    ["zh-CN", "这张表覆盖哪一年？"],
  ])("%s keeps a figure result labelled Year raw", async (_language, asked) => {
    const model = analysingModel({
      query: "revenue",
      runs: [salesRun('result("year", 2026, "Year")')],
      answer: "The sheet covers [=1].",
    });
    const { core } = await setUp(model, () => ({
      output: {
        results: [{ kind: "figure", name: "year", label: "Year", unit: null, value: 2026 }],
      },
    }));
    const { answer } = await askAndRead(core, asked);
    expect(answer.figures).toEqual([
      expect.objectContaining({
        value: 2026,
        shown: "2026",
        analysis: { analysis: 1, result: "year" },
      }),
    ]);
    expect(told(model, "run_analysis")[0]).toContain("Year: 2026");
  });

  test("calculate cannot replace an Analysis marker and can use a new marker", async () => {
    const model = scriptedModel((call) => {
      const searches = call.results.filter((result) => result.tool === "search_documents");
      if (searches.length === 0)
        return { calls: [{ tool: "search_documents", input: { query: "revenue" } }] };
      const passages = searches.flatMap((each) => shownPassages(each.text));
      if (!call.results.some((result) => result.tool === "run_analysis"))
        return { calls: [salesRun()(passages)] };
      if (!call.results.some((result) => result.tool === "cite"))
        return {
          calls: [
            {
              tool: "cite",
              input: {
                citations: [
                  {
                    marker: 1,
                    passage: passageOf(passages, "sales"),
                    location: "rows 2",
                    quote: "120",
                  },
                ],
              },
            },
          ],
        };
      const calculated = call.results.filter((result) => result.tool === "calculate").length;
      if (calculated < 2)
        return {
          calls: [
            {
              tool: "calculate",
              input: {
                figures: [
                  {
                    marker: calculated + 1,
                    label: "North revenue",
                    inputs: [{ name: "a", citation: 1, value: 120 }],
                    formula: "a",
                    shown: "120",
                  },
                ],
              },
            },
          ],
        };
      return { text: "The Analysis gives [=1]. A separate calculation gives [=2]." };
    });
    const { core } = await setUp(model, totalOf);
    const { answer, read } = await askAndRead(core, "What was the total revenue?");
    expect(answer.figures).toEqual([
      expect.objectContaining({
        marker: 1,
        value: 350.5,
        analysis: { analysis: 1, result: "total" },
      }),
      expect.objectContaining({ marker: 2, value: 120 }),
    ]);
    expect(told(model, "calculate")[0]).toContain("belongs to an Analysis");
    expect((await read()).figures).toEqual(answer.figures);
  });

  test("reads the whole sheet into the sandbox, records each input's hash, and gives a figure the Answer shows, also when the conversation is reopened", async () => {
    const model = analysingModel({
      query: "revenue",
      runs: [salesRun()],
      answer: "Revenue came to [=1] in total.",
    });
    const { core, runtime, dataDir, sources } = await setUp(model, totalOf);

    const { answer, read } = await askAndRead(core, "What was the total revenue?");

    const [job] = runtime.jobs;
    const sales = job?.inputs[0];
    expect(sales).toMatchObject({
      kind: "table",
      name: "sales",
      columns: ["Region", "Quarter", "Revenue"],
      rows: [
        ["North", "2026Q1", 120],
        ["North", "2026Q2", 150.5],
        ["South", "2026Q1", 80],
        ["South", "2026Q2", "n/a"],
      ],
      rowNumbers: [2, 3, 4, 5],
    });
    const [analysis] = answer.analyses;
    expect(analysis).toMatchObject({ number: 1, title: "Revenue by region" });
    expect(analysis?.inputs[0]).toMatchObject({
      kind: "range",
      name: "sales",
      range: "A1:C5",
      rows: 4,
      columns: 3,
      cut: false,
      citation: {
        documentName: "sales",
        location: { kind: "rows", sheet: null, from: 1, to: 5 },
      },
    });
    const values = sales?.kind === "table" ? JSON.stringify([sales.columns, sales.rows]) : "";
    expect(analysis?.inputs[0]?.sha256).toBe(createHash("sha256").update(values).digest("hex"));
    expect(analysis?.codeSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(answer.figures).toEqual([
      expect.objectContaining({
        marker: 1,
        value: 350.5,
        analysis: { analysis: 1, result: "total" },
      }),
    ]);
    expect(answer.toolCalls.find((call) => call.tool === "run_analysis")).toMatchObject({
      source: "analysis",
      status: "done",
      analysis: { number: 1, documents: ["sales"], end: "done" },
    });
    expect((await read()).analyses).toEqual(answer.analyses);
    const before = await core.getConversation(answer.conversationId);
    const [document] = await core.listDocuments();
    if (!document) throw new Error("No sales Document.");
    await writeSourceFile(sources, "sales.csv", SALES_CSV.replace("120", "999"));
    await core.reconcileDocuments();
    await waitForProcessing(core, [document.id]);
    core.close();

    const reopened = startCore(dataDir);
    expect(await reopened.getConversation(answer.conversationId)).toEqual(before);
    const old = analysis?.inputs[0];
    if (old?.kind !== "range") throw new Error("No range input.");
    const kept = queryDatabase<{ pages: number }>(
      dataDir,
      "SELECT count(*) AS pages FROM document_pages WHERE content_hash = ? AND deleted_at IS NULL",
      [old.citation.contentHash],
    );
    expect(kept[0]?.pages).toBeGreaterThan(0);
  });

  test("Add to note owns the Analysis figure and its used run after its conversation is purged", async () => {
    const model = analysingModel({
      query: "revenue",
      runs: [salesRun()],
      answer: "Revenue came to [=1] in total.",
    });
    const { core } = await setUp(model, totalOf);
    const { answer } = await askAndRead(core, "What was the total revenue?");
    const mind = await core.createMind({ title: "Revenue" });

    const blocks = answerBlocks(answer);
    await core.addToNote({
      mindId: mind.id,
      blocks,
      figureRuns: figureRunsOfAnswer(answer, blocks),
      model: answer.model,
      origin: null,
    });
    const reader = await connectToMind(core, mind.id);
    const read = readMind(reader);
    expect(
      reader.blocks
        .toArray()
        .flatMap((node) =>
          node instanceof Y.XmlElement || node instanceof Y.XmlText ? [plainText(node)] : [],
        )
        .join("\n"),
    ).toContain("350.5");
    const figures = calculatedFiguresIn(read.toJSON().content ?? []);
    expect(figures).toHaveLength(1);
    expect(figures[0]?.figure).toMatchObject({
      value: 350.5,
      analysis: { analysis: 1, result: "total" },
    });
    const retained = () =>
      figureRunsFor(
        reader.doc,
        reader.blocks
          .toArray()
          .flatMap((node) => (node instanceof Y.XmlElement ? [nodeOf(node)] : [])),
      );
    expect(retained()).toEqual([
      expect.objectContaining({
        code: answer.analyses[0]?.code,
        inputs: answer.analyses[0]?.inputs,
        values: [
          { kind: "figure", name: "total", label: "Total revenue", unit: "USD", value: 350.5 },
        ],
      }),
    ]);
    expect(retained()[0]).not.toHaveProperty("output");
    expect(figures[0]?.figure).not.toHaveProperty("code");
    expect((await core.getConversation(answer.conversationId)).messages).toContainEqual(answer);
    await core.deleteConversation(answer.conversationId);
    await core.deletePermanently([{ kind: "conversation", id: answer.conversationId }]);
    expect(retained()[0]?.values[0]?.value).toBe(350.5);
  });

  test("an Analysis figure the assistant writes into a Note is a figure there, with its used run (#439)", async () => {
    const model = scriptedModel((call) => {
      const searches = call.results.filter((result) => result.tool === "search_documents");
      if (searches.length === 0)
        return { calls: [{ tool: "search_documents", input: { query: "revenue" } }] };
      if (!call.results.some((result) => result.tool === "run_analysis"))
        return { calls: [salesRun()(searches.flatMap((each) => shownPassages(each.text)))] };
      if (!call.results.some((result) => result.tool === "add_to_mind"))
        return {
          calls: [{ tool: "add_to_mind", input: { content: "Revenue came to [=1] in total." } }],
        };
      return { text: "" };
    });
    const { core } = await setUp(model, totalOf);
    const mind = await core.createMind({ title: "Revenue" });
    await askAssistant(core, { text: "Add the total revenue to the note", mindId: mind.id });

    const reader = await connectToMind(core, mind.id);
    const blocks = reader.blocks
      .toArray()
      .flatMap((node) => (node instanceof Y.XmlElement ? [nodeOf(node)] : []));
    const figures = calculatedFiguresIn(blocks);
    expect(figures).toHaveLength(1);
    expect(figures[0]?.figure).toMatchObject({ value: 350.5, analysis: { result: "total" } });
    expect(figureRunsFor(reader.doc, blocks)).toEqual([
      expect.objectContaining({
        values: [
          { kind: "figure", name: "total", label: "Total revenue", unit: "USD", value: 350.5 },
        ],
      }),
    ]);
  });

  test("a follow-up that writes the last Answer into a Note brings that Answer's Analysis run with its figure", async () => {
    const model = scriptedModel((call) => {
      const searches = call.results.filter((result) => result.tool === "search_documents");
      if (call.prompt.includes("Put that in the note")) {
        if (!call.results.some((result) => result.tool === "add_to_mind"))
          return { calls: [{ tool: "add_to_mind", input: { answer: true } }] };
        return { text: "Added." };
      }
      if (searches.length === 0)
        return { calls: [{ tool: "search_documents", input: { query: "revenue" } }] };
      if (!call.results.some((result) => result.tool === "run_analysis"))
        return { calls: [salesRun()(searches.flatMap((each) => shownPassages(each.text)))] };
      return { text: "Revenue came to [=1] in total." };
    });
    const { core } = await setUp(model, totalOf);
    const mind = await core.createMind({ title: "Revenue" });
    const first = await askAssistant(core, {
      text: "What was the total revenue?",
      mindId: mind.id,
    });
    expect(first.analyses).toHaveLength(1);
    const added = await askAssistant(core, {
      text: "Put that in the note",
      mindId: mind.id,
      conversationId: first.conversationId,
    });
    expect(added.analyses).toHaveLength(0);

    const reader = await connectToMind(core, mind.id);
    const blocks = reader.blocks
      .toArray()
      .flatMap((node) => (node instanceof Y.XmlElement ? [nodeOf(node)] : []));
    expect(calculatedFiguresIn(blocks)).toHaveLength(1);
    expect(figureRunsFor(reader.doc, blocks)).toEqual([
      expect.objectContaining({
        values: [
          { kind: "figure", name: "total", label: "Total revenue", unit: "USD", value: 350.5 },
        ],
      }),
    ]);
  });

  test("an Analysis call survives the unchanged Mind editor schema's serialization", async () => {
    const model = analysingModel({
      query: "revenue",
      runs: [salesRun()],
      answer: "Revenue came to [=1] in total.",
    });
    const { core } = await setUp(model, totalOf);
    const mind = await core.createMind({ title: "Revenue" });
    const client = await connectToMind(core, mind.id);
    const asked = question("What was the total revenue?");
    writeMind(client, [asked]);
    await client.settled();
    const result = await core.askQuestion({ mindId: mind.id, questionId: asked.attrs.id });
    if (!result.asked) throw new Error("The Question wasn't asked.");
    await answerEnded(core, result.answerId);
    await client.settled();
    const stored = answerIn(client, result.answerId).attrs.toolCalls;
    expect(JSON.parse(stored)).toContainEqual(
      expect.objectContaining({
        source: "analysis",
        analysis: expect.objectContaining({ number: 1, end: "done" }),
      }),
    );

    writeMind(client, readMind(client).toJSON().content ?? []);
    await client.settled();

    expect(answerIn(client, result.answerId).attrs.toolCalls).toBe(stored);
  });

  test("a sparse sheet cites its actual heading row rather than the row before its first value", async () => {
    const model = analysingModel({
      query: "Revenue",
      runs: [salesRun()],
      answer: "Revenue is [=1].",
    });
    const { core } = await setUp(model, totalOf, [
      {
        name: "sales.xlsx",
        contents: xlsxOf([
          { name: "Sales", rows: [["Region", "Revenue"], [], [], [], ["North", 120]] },
        ]),
      },
    ]);

    const { answer } = await askAndRead(core, "What was the total revenue?");

    expect(answer.analyses[0]?.inputs[0]).toMatchObject({
      kind: "range",
      range: "A1:B5",
      rows: 1,
      citation: {
        location: { kind: "rows", sheet: "Sales", from: 1, to: 5 },
        quote: "Region\tRevenue",
      },
    });
  });

  test.each(["Region", "", '"1,240"'])(
    "column heading %j keeps a Citation to its original text",
    async (heading) => {
      const model = analysingModel({
        query: "Revenue",
        runs: [salesRun()],
        answer: "Revenue is [=1].",
      });
      const { core } = await setUp(model, totalOf, [
        { name: "sales.csv", contents: `${heading},Revenue\nNorth,120\nSouth,80` },
      ]);

      const { answer } = await askAndRead(core, "What was the total revenue?");
      const input = answer.analyses[0]?.inputs[0];
      if (input?.kind !== "range") throw new Error("No range input.");

      expect(await core.recheckCitation({ ...input.citation, mindId: null })).toMatchObject({
        check: "found",
      });
    },
  );

  test("a statistic far below 0.01 shows its digits, not 0.00, a whole count no decimals, and a unit that only says it is a number is no unit", async () => {
    const model = analysingModel({
      query: "revenue",
      runs: [salesRun('result("p", 2.3e-14, "p-value", "number")')],
      answer: "The slope is [=1], with p = [=2], over [=3] months.",
    });
    const { core } = await setUp(model, () => ({
      output: {
        results: [
          {
            kind: "figure",
            name: "slope",
            label: "Slope",
            unit: "number",
            value: 2.999615514509133,
          },
          {
            kind: "figure",
            name: "p",
            label: "p-value",
            unit: "number",
            value: 2.3042123624685662e-14,
          },
          { kind: "figure", name: "n", label: "Months used", unit: "number", value: 29 },
        ],
      },
    }));

    const { answer } = await askAndRead(core, "Is revenue's slope significant?");

    expect(answer.figures.map((figure) => [figure.shown, figure.unit])).toEqual([
      ["3.00", { kind: "plain" }],
      ["2.3e-14", { kind: "plain" }],
      ["29", { kind: "plain" }],
    ]);
  });

  test("a figure() figure gets its marker only when IncarnaMind's own arithmetic over its cells gives the same number, and the model reads what the cells come to when it doesn't", async () => {
    const model = analysingModel({
      query: "revenue",
      runs: [salesRun('figure("total", inputs["sales"]["Revenue"], "sum", "Total revenue")')],
      answer: "Revenue came to [=1], and the slope was [=2].",
    });
    const sales = (rows: [number, number][], how: "sum" | "max" | null, columns = ["Revenue"]) => ({
      input: "sales",
      columns,
      rows,
      count: rows.reduce((n, [from, to]) => n + to - from + 1, 0),
      how,
    });
    const { core } = await setUp(model, () => ({
      output: {
        results: [
          // 120 + 150.5 + 80, the rows before row 5's "n/a".
          {
            kind: "figure",
            name: "total",
            label: "Total",
            unit: "USD",
            value: 350.5,
            of: sales([[2, 4]], "sum"),
          },
          {
            kind: "figure",
            name: "north",
            label: "North",
            unit: "USD",
            value: 999,
            of: sales([[2, 3]], "sum"),
          },
          {
            kind: "figure",
            name: "late",
            label: "Late",
            unit: null,
            value: 1,
            of: sales([[9, 9]], "max"),
          },
          // A run far longer than the sheet: worked out only as far as the sheet's own rows.
          {
            kind: "figure",
            name: "huge",
            label: "Huge",
            unit: null,
            value: 1,
            of: sales([[2, 4_294_967_300]], "sum"),
          },
          {
            kind: "figure",
            name: "slope",
            label: "Slope",
            unit: null,
            value: 1.25,
            of: sales(
              [
                [2, 3],
                [5, 5],
              ],
              null,
              ["Quarter", "Revenue"],
            ),
          },
        ],
      },
    }));

    const { answer } = await askAndRead(core, "What was the total revenue?");

    expect(answer.analyses[0]?.markers.figures).toEqual([
      { result: "total", marker: 1 },
      { result: "slope", marker: 2 },
    ]);
    expect(answer.analyses[0]?.recalculations).toEqual([
      { result: "total", check: { kind: "same", value: 350.5 } },
      { result: "north", check: { kind: "differs", value: 270.5 } },
      { result: "late", check: { kind: "unchecked", reason: "sales has no row 9" } },
      { result: "huge", check: { kind: "unchecked", reason: "sales has no row 6" } },
    ]);
    expect(answer.figures.map((figure) => [figure.marker, figure.value])).toEqual([
      [1, 350.5],
      [2, 1.25],
    ]);
    const report = told(model, "run_analysis")[0] ?? "";
    expect(report).toContain(
      "- [=1] Total: 350.5 USD (the sum of Revenue in 3 rows of sales (rows 2–4), worked out again by IncarnaMind from its cells)",
    );
    expect(report).toContain(
      "- north: no marker, so it can't be used: figure() gave 999, but the sum of Revenue in those rows of sales comes to 270.5",
    );
    expect(report).toContain(
      "- late: no marker, so it can't be used: IncarnaMind couldn't work it out again: sales has no row 9.",
    );
    expect(report).toContain(
      "- huge: no marker, so it can't be used: IncarnaMind couldn't work it out again: sales has no row 6.",
    );
    expect(report).toContain(
      "- [=2] Slope: 1.25 (from 3 rows of sales (rows 2–3, 5): Quarter, Revenue)",
    );
    expect(report).not.toContain("[=3]");

    const blocks = answerBlocks(answer);
    const [run] = figureRunsOfAnswer(answer, blocks);
    expect(run?.values).toEqual([
      expect.objectContaining({
        name: "total",
        of: sales([[2, 4]], "sum"),
        check: { kind: "same", value: 350.5 },
      }),
      expect.objectContaining({
        name: "slope",
        of: sales(
          [
            [2, 3],
            [5, 5],
          ],
          null,
          ["Quarter", "Revenue"],
        ),
      }),
    ]);
    // The app doesn't work a model's own figure out again, so its Note record says no check.
    expect(run?.values[1]).not.toHaveProperty("check");
  });

  test("every plot left out for its characters is counted, past the five whose titles are listed", async () => {
    const model = analysingModel({
      query: "revenue",
      runs: [salesRun("import matplotlib.pyplot as plt")],
      answer: "No plot could be drawn.",
    });
    const { core } = await setUp(model, () => ({
      output: {
        withoutGlyphs: ["매출 1", "매출 2", "매출 3", "매출 4", "매출 5"],
        cut: { ...noAnalysisOutput().cut, withoutGlyphs: 2 },
      },
    }));

    await askAndRead(core, "Plot revenue");

    expect(told(model, "run_analysis")[0]).toContain(
      'Left out: 7 pictures ("매출 1", "매출 2", "매출 3", "매출 4", "매출 5", 2 more) whose text has characters',
    );
    expect(told(model, "run_analysis")[0]).toContain(
      "In the Answer, tell the User these plots were left out and why.",
    );
  });

  test("a chart the Answer says it drew but never placed is shown at its end, the latest of a title once", async () => {
    const model = analysingModel({
      query: "revenue",
      runs: [salesRun(), salesRun()],
      answer: "图表已生成：每个地区的收入。",
    });
    const { core } = await setUp(model, () => ({
      output: {
        charts: [
          {
            kind: "line",
            title: "每个地区的收入",
            x: "地区",
            y: ["收入"],
            table: {
              columns: ["地区", "收入"],
              rows: [["North", 270.5]],
              rowCount: 1,
              columnCount: 2,
            },
          },
        ],
      },
    }));

    const { answer } = await askAndRead(core, "画出每个地区的收入");

    expect(answer.analyses.map((each) => each.markers.charts)).toEqual([[1], [2]]);
    expect(answer.text.split("| North | 270.5 |")).toHaveLength(2);
    expect(answer.text.indexOf("图表已生成")).toBeLessThan(
      answer.text.indexOf("| North | 270.5 |"),
    );
    // Its title is its caption, beside the table's marker: never written again as words (#2378).
    expect(answer.text).not.toContain("**每个地区的收入**");
    const blocks = answerBlocks(answer);
    const at = blocks.findIndex((block) => block.type === "table");
    expect(blocks[at - 1]?.content?.map((node) => node.type)).toEqual(["text", "analysisTable"]);
    expect(blocks[at - 1]?.content?.[0]?.text).toBe("每个地区的收入");
  });

  test("a plot comes back as a picture where the Answer puts [=picture n], in the conversation and in a Note", async () => {
    const png =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    const model = analysingModel({
      query: "revenue",
      runs: [salesRun("import matplotlib.pyplot as plt\nplt.plot([1, 2])")],
      answer: "Revenue over time:\n\n[=picture 1]\n\nIt rose. [=picture 2]",
    });
    const { core } = await setUp(model, () => ({
      output: {
        pictures: [{ title: "Revenue by quarter", png, width: 1200, height: 900 }],
        withoutGlyphs: ["매출 지역별"],
      },
    }));

    const { answer } = await askAndRead(core, "Plot revenue by quarter");

    expect(answer.analyses[0]?.markers.pictures).toEqual([1]);
    const report = told(model, "run_analysis")[0];
    expect(report).toContain("- [=picture 1] Revenue by quarter (a picture matplotlib drew)");
    expect(report).toContain(
      "Left out: a picture (\"매출 지역별\") whose text has characters the plot's fonts don't have, such as Japanese, Korean or a rare Chinese character, which would show as boxes. In the Answer, tell the User this plot was left out and why. To show it, draw with chart(), which the app draws in any language, or write the plot's text without those characters.",
    );
    const picture = {
      type: "picture",
      attrs: {
        src: `data:image/png;base64,${png}`,
        alt: "Revenue by quarter",
        width: 600,
        height: 450,
      },
    };
    const blocks = answerBlocks(answer);
    expect(blocks.filter((block) => block.type === "picture")).toEqual([picture]);
    expect(blocks.map((block) => block.type)).toEqual(["paragraph", "picture", "paragraph"]);
    expect(JSON.stringify(blocks)).not.toContain("[=picture");

    const mind = await core.createMind({ title: "Revenue" });
    await core.addToNote({
      mindId: mind.id,
      blocks,
      figureRuns: figureRunsOfAnswer(answer, blocks),
      model: answer.model,
      origin: null,
    });
    const reader = await connectToMind(core, mind.id);
    expect(
      (readMind(reader).toJSON().content ?? []).filter(
        (block: { type: string }) => block.type === "picture",
      ),
    ).toEqual([expect.objectContaining({ attrs: expect.objectContaining(picture.attrs) })]);
  });

  test("a result table written as [=table 1] on a line of its own is in the Answer as a table, its numbers as a report shows them", async () => {
    const model = analysingModel({
      query: "revenue",
      runs: [salesRun('result("by_region", inputs["sales"].groupby("Region")["Revenue"].sum())')],
      answer: "By region:\n\n[=table 1]\n\nNorth sold most.",
    });
    const { core } = await setUp(model, () => ({
      output: {
        results: [
          {
            kind: "table",
            name: "by_region",
            label: "Revenue by region",
            unit: null,
            table: {
              columns: ["Region", "Revenue", "Share"],
              rows: [
                ["North", 270.5, 0.7717546362339514],
                ["South", 80.00000000000001, 0.22824536376604851],
              ],
              rowCount: 2,
              columnCount: 3,
            },
          },
        ],
      },
    }));

    const { answer } = await askAndRead(core, "Revenue by region?");

    expect(answer.text).toContain("| Region | Revenue | Share |");
    expect(answer.text).toContain("| North | 270.5 | 0.7718 |");
    expect(answer.text).toContain("| South | 80 | 0.2282 |");
    expect(answer.text).not.toContain("[=table");
    expect(told(model, "run_analysis")[0]).toContain("[=table 1] Revenue by region");

    // The Answer's table and what Add to note writes are the Analysis's own, bound to its run
    // under their caption, with no Citation in a heading of their own (#2378).
    for (const blocks of [answerBlocks(answer), pageBlocks(answer)]) {
      const table = blocks.find((block) => block.type === "table");
      if (!table) throw new Error("The Answer has no table.");
      expect(JSON.stringify(table)).not.toContain('"citation"');
      expect(table.attrs?.analysisTable).toMatchObject({ table: { result: "by_region" } });
    }
  });

  test("the model is told the numbers written in the code, the cells that aren't numbers, and an error's own message", async () => {
    const traceback =
      "Traceback (most recent call last):\n  File \"<analysis>\", line 2, in <module>\nKeyError: 'Revnue'";
    const model = analysingModel({
      query: "revenue",
      runs: [salesRun("rate = 0.2\nprint(inputs['sales']['Revnue'])"), salesRun()],
      answer: "Revenue came to [=1].",
    });
    let runs = 0;
    const { core } = await setUp(model, () =>
      ++runs === 1
        ? {
            end: { kind: "error", message: traceback, line: 2 },
            output: {
              literals: [{ value: 0.2, line: 1, text: "0.2" }],
              notNumbers: [
                { input: "sales", column: "Revenue", count: 1, cells: [{ row: 5, value: "n/a" }] },
              ],
            },
          }
        : totalOf(),
    );

    await askAndRead(core, "What was the total revenue?");

    const [first] = told(model, "run_analysis");
    expect(first).toContain("Numbers written in the code: 0.2 (line 1)");
    expect(first).toContain(
      '1 cell of Revenue in sales isn\'t a number, so the code reads it as missing: row 5 "n/a".',
    );
    expect(first).toContain("KeyError: 'Revnue'");
    expect(first).toContain("Fix the code and run it again");
  });

  test("a seventh run in one Answer is refused, in words the model acts on", async () => {
    const model = analysingModel({
      query: "revenue",
      runs: Array.from({ length: 7 }, () => salesRun()),
      answer: "Revenue came to [=1].",
    });
    const { core, runtime } = await setUp(model, totalOf);

    const { answer } = await askAndRead(core, "What was the total revenue?");

    expect(runtime.jobs).toHaveLength(6);
    expect(answer.analyses).toHaveLength(6);
    expect(told(model, "run_analysis").at(-1)).toContain(
      "You have run 6 analyses for this Question",
    );
  });

  test("parallel analysis calls still run at most six times and keep distinct Analysis numbers", async () => {
    const model = scriptedModel((call) => {
      const searches = call.results.filter((result) => result.tool === "search_documents");
      if (searches.length === 0)
        return { calls: [{ tool: "search_documents", input: { query: "revenue" } }] };
      if (!call.results.some((result) => result.tool === "run_analysis")) {
        const passages = searches.flatMap((result) => shownPassages(result.text));
        return { calls: Array.from({ length: 7 }, () => salesRun()(passages)) };
      }
      return { text: "The calculated revenue is [=1]." };
    });
    const { core, runtime } = await setUp(model, totalOf);

    const { answer } = await askAndRead(core, "What was the total revenue?");

    expect(runtime.jobs).toHaveLength(6);
    expect(answer.analyses.map((analysis) => analysis.number).sort()).toEqual([1, 2, 3, 4, 5, 6]);
    expect(told(model, "run_analysis")).toContainEqual(
      expect.stringContaining("You have run 6 analyses for this Question"),
    );
  });

  // protects=each "Python is still starting" wait does not consume one of the 6 analyses allowed per Answer, so a job taken at 299 s (7 calls) succeeds and all 6 real analysis slots remain available (#4213); fails_when=still-starting answers increment the analysis counter and block call 7 at the 6-analyses limit
  test("still-starting waits do not count against the six analyses allowed per Answer", async () => {
    let attempts = 0;
    const model = analysingModel({
      query: "revenue",
      // 6 "still starting" waits + 6 real analyses + 1 extra (7th real) that must hit the limit.
      runs: Array.from({ length: 13 }, () => salesRun()),
      answer: "Revenue came to [=1].",
    });
    const { core, runtime } = await setUp(model, () => {
      attempts += 1;
      if (attempts <= 6) {
        return {
          end: {
            kind: "unavailable",
            reason: "starting",
            detail: "Python is still starting.",
          },
        };
      }
      return totalOf();
    });

    const { answer } = await askAndRead(core, "What was the total revenue?");

    // 6 waits + 6 real analyses ran (12 runtime calls); the 13th call (7th real analysis) was refused.
    expect(runtime.jobs).toHaveLength(12);
    expect(answer.analyses).toHaveLength(6);
    expect(answer.analyses.map((each) => each.number)).toEqual([1, 2, 3, 4, 5, 6]);
    const results = told(model, "run_analysis");
    expect(results.slice(0, 6).every((text) => text.includes("Python is still starting"))).toBe(
      true,
    );
    expect(results[6]).toContain("Analysis 1:");
    expect(results.at(-1)).toContain("You have run 6 analyses for this Question");
    // A still-starting wait is not an analysis: it gets no number and no line in earlier turns' record (#4213).
    const waitingCalls = answer.toolCalls.filter(
      (call) =>
        call.source === "analysis" &&
        call.analysis?.end === "unavailable" &&
        call.analysis.reason === "starting",
    );
    expect(waitingCalls).toHaveLength(6);
    expect(waitingCalls.every((call) => call.analysis?.number === undefined)).toBe(true);
    const record = toolRecord(answer.toolCalls, () => null);
    expect(record).not.toContain("Analysis 0");
    expect(record).not.toContain(": unavailable");
    expect(record).toContain("Analysis 1");
    expect(record).toContain("Analysis 6");
    expect(toolRecord(waitingCalls, () => null)).toBe("");
  });

  // protects=a busy wait that ran out before this call's code was sent tells the AI Python was busy with other analyses, consumes no Analysis number, and leaves no record line (#4213); fails_when=busy waits count toward the 6-analysis limit, emit a record line, or say the code timed out
  test("busy analysis waits say Python was busy, take no Analysis number, and write no record line", async () => {
    let attempts = 0;
    const model = analysingModel({
      query: "revenue",
      runs: [salesRun(), salesRun()],
      answer: "Revenue came to [=1].",
    });
    const { core, runtime } = await setUp(model, () => {
      attempts += 1;
      if (attempts === 1) {
        return {
          end: {
            kind: "unavailable",
            reason: "busy",
            detail: "Python was busy with other analyses.",
          },
        };
      }
      return totalOf();
    });

    const { answer } = await askAndRead(core, "What was the total revenue?");

    expect(runtime.jobs).toHaveLength(2);
    expect(answer.analyses).toHaveLength(1);
    expect(answer.analyses[0]?.number).toBe(1);
    const results = told(model, "run_analysis");
    expect(results[0]).toContain("Python was busy with other analyses");
    expect(results[0]).not.toContain("ran longer than");
    expect(results[0]).not.toContain("Analysis 1");
    expect(results[1]).toContain("Analysis 1:");
    const busyCalls = answer.toolCalls.filter(
      (call) =>
        call.source === "analysis" &&
        call.analysis?.end === "unavailable" &&
        call.analysis.reason === "busy",
    );
    expect(busyCalls).toHaveLength(1);
    expect(busyCalls[0]?.analysis?.number).toBeUndefined();
    const record = toolRecord(answer.toolCalls, () => null);
    expect(record).not.toContain("Analysis 0");
    expect(record).not.toContain(": unavailable");
    expect(record).toContain("Analysis 1");
    expect(toolRecord(busyCalls, () => null)).toBe("");
  });

  test("a sheet longer than an Analysis reads is read only in part, and the model is told to say so", async () => {
    const rows = Array.from(
      { length: 200_050 },
      (_, index) => `R${index % 7},${index},${index * 2}`,
    );
    const model = analysingModel({
      query: "orders",
      runs: [
        (passages) => ({
          tool: "run_analysis",
          input: {
            title: "Orders",
            inputs: [{ name: "orders", passage: passageOf(passages, "orders") }],
            code: 'result("n", len(inputs["orders"]))',
          },
        }),
      ],
      answer: "There are [=1] orders.",
    });
    const { core } = await setUp(model, () => ({}), [
      { name: "orders.csv", contents: ["Region,Order,Value", ...rows].join("\n") },
    ]);

    const { answer } = await askAndRead(core, "How many orders?");

    expect(answer.analyses[0]?.inputs[0]).toMatchObject({ kind: "range", cut: true });
    expect(told(model, "run_analysis")[0]).toContain("cut: only its first");
    expect(told(model, "run_analysis")[0]).toContain("say so in the Answer");
    expect(told(model, "run_analysis")[0]).not.toContain("run_code");
  }, 60_000);

  test("it is offered only with a sheet or CSV to read, or when the User chose Analyse data", async () => {
    const offered: boolean[] = [];
    const model = scriptedModel((call) => {
      offered.push(call.tools.includes("run_analysis"));
      return { text: "No data." };
    });
    const { core } = await setUp(model, totalOf, [
      { name: "notes.md", contents: "# Notes\n\nThe board met in March." },
    ]);

    await askAndRead(core, "What did the board do?");
    await askAndRead(core, "Work it out", true);

    expect(offered.at(0)).toBe(false);
    expect(offered.at(-1)).toBe(true);
  });
});

describe("a number a Passage gives, as an Analysis takes it (#3393)", () => {
  const MINUTES = {
    name: "board minutes.md",
    contents: "# Board minutes\n\nThe board approved a price rise of 4.5% for 2027.\n",
  };
  const QUOTE = "The board approved a price rise of 4.5% for 2027.";

  /** Searches for the sheet and the minutes, then runs one Analysis that reads `rate` from the minutes. */
  function ratedModel(
    rate: Record<string, unknown>,
    answer: string,
    sales: Record<string, unknown>,
  ): MockLanguageModelV4 {
    const queries = ["revenue", "price rise"];
    return scriptedModel((call) => {
      const searches = call.results.filter((result) => result.tool === "search_documents");
      if (searches.length < queries.length) {
        return {
          calls: [{ tool: "search_documents", input: { query: queries[searches.length] } }],
        };
      }
      if (call.results.some((result) => result.tool === "run_analysis")) return { text: answer };
      const passages = searches.flatMap((each) => shownPassages(each.text));
      const minutes = passages.find((each) => each.document.startsWith("board minutes"));
      if (!minutes) throw new Error("No Passage of the minutes was shown.");
      return {
        calls: [
          {
            tool: "run_analysis",
            input: {
              title: "Revenue after the price rise",
              inputs: [
                { name: "sales", passage: passageOf(passages, "sales"), ...sales },
                {
                  name: "rate",
                  passage: minutes.id,
                  location: minutes.location,
                  quote: QUOTE,
                  ...rate,
                },
              ],
              code: 'result("after", inputs["sales"]["Revenue"].sum() * (1 + inputs["rate"]), "Revenue after the rise", "USD")',
            },
          },
        ],
      };
    });
  }

  async function run(
    rate: Record<string, unknown>,
    answer = "Revenue after the rise is [=1].",
    sales: Record<string, unknown> = {},
  ) {
    const model = ratedModel(rate, answer, sales);
    const jobs: AnalysisJob[] = [];
    const { core } = await setUp(
      model,
      (job) => {
        jobs.push(job);
        return {
          output: {
            results: [
              { kind: "figure", name: "after", label: "Revenue", unit: "USD", value: 366.27 },
            ],
          },
        };
      },
      [{ name: "sales.csv", contents: SALES_CSV }, MINUTES],
    );
    await askAndRead(core, "What would revenue be after the price rise?");
    return { jobs, told: told(model, "run_analysis") };
  }

  test("the code reads the value the model gives once the quote writes its digits, at the scale the model means", async () => {
    const { jobs, told: said } = await run({ value: 0.045 });
    expect(said[0]).not.toContain("Nothing ran");
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.inputs.find((input) => input.name === "rate")).toEqual({
      kind: "number",
      name: "rate",
      value: 0.045,
    });
  });

  test("a sheet's Passage given with a quote of a row is still its rows", async () => {
    const { jobs } = await run({ value: 0.045 }, undefined, { quote: "North,2026Q1,120" });
    expect(jobs).toHaveLength(1);
    const sales = jobs[0]?.inputs.find((input) => input.name === "sales");
    expect(sales?.kind === "table" && sales.rows).toHaveLength(4);
  });

  test("a value whose digits the quote doesn't write is refused with the numbers the quote has, and nothing runs", async () => {
    const { jobs, told: said } = await run({ value: 0.054 }, "It couldn't be worked out.");
    expect(jobs).toEqual([]);
    expect(said[0]).toContain(
      "rate: 0.054 isn't in its quote, which has 4.5, 2027: give the number the quote writes, as a plain number",
    );
  });

  test("a number given only as the quote writes it is asked for its value", async () => {
    const { jobs, told: said } = await run({ number: "4.5%" }, "It couldn't be worked out.");
    expect(jobs).toEqual([]);
    expect(said[0]).toContain("rate: give value, the number the code reads, as a plain number.");
  });
});

describe("an Analysis table writes its numbers as the Answer's language does (#2102)", () => {
  const table = (name: string, columns: string[], rows: (string | number)[][]) => ({
    kind: "table" as const,
    name,
    label: name,
    unit: null,
    table: { columns, rows, rowCount: rows.length, columnCount: columns.length },
  });

  const amounts = table(
    "amounts",
    ["Region", "Revenue"],
    [
      ["North", 7509964],
      ["South", -1284.5],
      ["East", 0.7717546362339514],
      ["Precise", 12.5],
    ],
  );
  const strings = table(
    "strings",
    ["Region", "Revenue"],
    [
      ["North", 7509964],
      ["South", "7509964"],
      ["East", "7,509,964"],
      ["West", "n/a"],
      ["Padded", "12.50"],
      ["Huge", "9007199254740993"],
      ["Exponent", "1e3"],
      ["Exact", "1.5e3"],
      ["Grouped", "1234.50"],
      ["Zeroed", "02139"],
    ],
  );
  const postcodes = table("postcodes", ["Postcode"], [["02139"]]);
  const identifiers = table(
    "identifiers",
    ["ID", "Code", "No.", "number", "编号", "代码", "序号"],
    [[7509964, "7509964", 1284, 2024, 7509964, "0012", 2026]],
  );
  const periods = table(
    "periods",
    [
      "Year",
      "FY",
      "Period",
      "Quarter",
      "Fiscal year",
      "Financial year",
      "Reporting period",
      "年",
      "年份",
      "年度",
      "期间",
      "季度",
      "财年",
      "会计年度",
      "报告期",
    ],
    [Array.from({ length: 15 }, () => 2026)],
  );
  const headings = table(
    "headings",
    [
      "Year (FY)",
      "年份（财年）",
      "Period (quarter)",
      "Revenue per year (£)",
      "Yearly revenue",
      "年收入",
      "FY 2024",
    ],
    [[2026, 2026, 2026, 1284, 1284, 1284, 2024]],
  );
  const chart = {
    kind: "bar" as const,
    title: "Revenue",
    x: "Region",
    y: ["Revenue"],
    table: {
      columns: ["Region", "Revenue"],
      rows: [["North", 7509964]],
      rowCount: 1,
      columnCount: 2,
    },
  };

  const answer =
    "[=table 1]\n\n[=table 2]\n\n[=table 3]\n\n[=table 4]\n\n[=table 5]\n\n[=table 6]\n\n[=chart 1]";

  test.each([
    ["en", "What were the figures?"],
    ["zh-CN", "这些数字分别是多少？"],
  ])("%s groups every thousand and keeps identifiers and periods raw", async (_language, asked) => {
    const model = analysingModel({ query: "revenue", runs: [salesRun()], answer });
    const { core } = await setUp(model, () => ({
      output: {
        results: [amounts, strings, identifiers, periods, headings, postcodes],
        charts: [chart],
      },
    }));

    const { answer: read } = await askAndRead(core, asked);

    expect(read.text).toContain("| North | 7,509,964 |");
    expect(read.text).toContain("| South | -1,284.5 |");
    expect(read.text).toContain("| East | 0.7718 |");
    expect(read.text).toContain("| Precise | 12.5 |");
    expect(read.text).toContain("| South | 7,509,964 |");
    expect(read.text).toContain("| East | 7,509,964 |");
    expect(read.text).toContain("| West | n/a |");
    expect(read.text).toContain("| Padded | 12.50 |");
    expect(read.text).toContain("| Huge | 9,007,199,254,740,993 |");
    expect(read.text).toContain("| Exponent | 1e3 |");
    expect(read.text).toContain("| Exact | 1.5e3 |");
    expect(read.text).toContain("| Grouped | 1,234.50 |");
    expect(read.text).toContain("| Zeroed | 02139 |");
    expect(read.text).toContain("| 02139 |");
    expect(read.text).toContain("| 7509964 | 7509964 | 1284 | 2024 | 7509964 | 0012 | 2026 |");
    expect(read.text).toContain(
      "| 2026 | 2026 | 2026 | 2026 | 2026 | 2026 | 2026 | 2026 | 2026 | 2026 | 2026 | 2026 | 2026 | 2026 | 2026 |",
    );
    expect(read.text).toContain("| 2026 | 2026 | 2026 | 1,284 | 1,284 | 1,284 | 2,024 |");
    expect(read.text).toContain("| North | 7,509,964 |");
    expect(read.text).not.toContain("| North | 7509964 |");

    // The report the model reads writes the same table the same way.
    expect(told(model, "run_analysis")[0]).toContain("| North | 7,509,964 |");
  });
});
