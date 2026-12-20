import { randomUUID } from "node:crypto";
import type { JSONContent } from "@tiptap/core";
import { describe, expect, test } from "vitest";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { checkGenerate, checkReply, isCheckRun, type Plan, sentenceOf } from "../helpers/checks";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { readMind,  writeMind } from "../helpers/minds";
import {
  type ModelCall,
  type ScriptedReply,
  scriptedModel,
  scriptedModels,
} from "../helpers/models";
import { xlsxOf } from "../helpers/office";

/**
 * A table's cell is checked as a User reads it (#1459): the check after the assistant writes a
 * table reads each cell as Check this Mind does, with its column's heading, its row and the line
 * before the table, and gives each cell its own result; a sentence's check reads the Passage
 * its Citation quotes, headings and all. The model is scripted by the sentence each check is sent;
 * tests/live/tableCellChecks.live.test.ts and tests/live/summaryRowCheck.live.test.ts ask real
 * models.
 */

interface Budget {
  language: "en" | "zh-CN";
  file: { name: string; contents: string };
  caption: string;
  headings: [string, string, string];
  rows: { label: string; quote: string; values: [string, string] }[];
  /** Each cell as its check is sent it, and how the scripted model judges it. */
  plans: Record<string, Plan>;
}

const plan = (verdict: "supported" | "contradicted", quote: string): Plan => ({
  verdict,
  quote,
  says: verdict === "supported" ? "It says so." : "It gives another figure.",
  judgement: "conflict",
});

const EN_REVENUE = "Revenue\t100\t120\tthousand tonnes";
const EN_PROFIT = "Profit\t30\t42\tthousand tonnes";
const ZH_REVENUE = "收入\t100\t120\t万元";
const ZH_PROFIT = "利润\t30\t42\t万元";

const BUDGETS: Budget[] = [
  {
    language: "en",
    file: {
      name: "Budget.csv",
      contents: `Item,2024,2025,Unit\n${EN_REVENUE.replaceAll("\t", ",")}\n${EN_PROFIT.replaceAll("\t", ",")}\n`,
    },
    caption: "Revenue and profit, 2024 against 2025 (thousand tonnes)",
    headings: ["Item", "2024", "2025"],
    rows: [
      { label: "Revenue", quote: EN_REVENUE, values: ["100", "210"] },
      { label: "Profit", quote: EN_PROFIT, values: ["30", "42"] },
    ],
    plans: {
      "100": plan("supported", EN_REVENUE),
      "210": plan("contradicted", EN_REVENUE),
      "30": plan("supported", EN_PROFIT),
      "42": plan("supported", EN_PROFIT),
    },
  },
  {
    language: "zh-CN",
    file: {
      name: "预算表.csv",
      contents: `项目,2024年,2025年,单位\n${ZH_REVENUE.replaceAll("\t", ",")}\n${ZH_PROFIT.replaceAll("\t", ",")}\n`,
    },
    caption: "2024年与2025年收入、利润对比（单位：万元）",
    headings: ["项目", "2024年", "2025年"],
    rows: [
      { label: "收入", quote: ZH_REVENUE, values: ["100", "210"] },
      { label: "利润", quote: ZH_PROFIT, values: ["30", "42"] },
    ],
    plans: {
      "100": plan("supported", ZH_REVENUE),
      "210": plan("contradicted", ZH_REVENUE),
      "30": plan("supported", ZH_PROFIT),
      "42": plan("supported", ZH_PROFIT),
    },
  },
];


const promptOf = (call: ModelCall | undefined) =>
  (call?.options.prompt ?? [])
    .filter((message) => message.role === "user")
    .map((message) =>
      typeof message.content === "string"
        ? message.content
        : message.content.map((part) => ("text" in part ? part.text : "")).join(""),
    )
    .join("\n");



async function budgetMind(budget: Budget, model: ReturnType<typeof scriptedModel>) {
  const dataDir = await createTempDataFolder();
  const adapters = { createChatModel: scriptedModels(model).createChatModel };
  const core = startCore(dataDir, adapters);
  await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
  await core.updateSettings({ user: { checkAssistantWrites: true } });
  await core.updateSettings({ user: { language: budget.language } });
  const sources = await createTempDataFolder();
  const documents = await addAndProcess(core, [
    await writeSourceFile(sources, budget.file.name, budget.file.contents),
  ]);
  const folder = await core.createLibraryGroup({ name: "Budget", description: "" });
  await core.moveToFolder({ documentIds: documents.map((each) => each.id), folderId: folder.id });
  const mind = await core.createMind({ title: "Budget notes", folderId: folder.id });
  const client = await connectToMind(core, mind.id);
  /** Quits the app and opens the Mind again on the same data. */
  const reopen = async () => {
    core.close();
    return connectToMind(startCore(dataDir, adapters), mind.id);
  };
  return { core, client, mindId: mind.id, folderId: folder.id, reopen };
}



describe("A sentence's check reads the Passage its Citation quotes", () => {


  // protects=a check's search may name the Document a Citation quotes, as an Answer's may, and gets that Document's Passages; fails_when=it is told no Document has that name, as checks were before, and searches all of them; no_claim=none beyond protects.
  test("its search may name the Document the Citation quotes", async () => {
    const budget = BUDGETS[0] as Budget;
    const searched: string[] = [];
    const model = scriptedModel(
      (call): ScriptedReply => {
        if (isCheckRun(call)) {
          const search = call.results.find((result) => result.tool === "search_documents");
          if (!search)
            return {
              calls: [
                { tool: "search_documents", input: { query: "Revenue 2024", document: "Budget" } },
              ],
            };
          searched.push(search.text);
          return { text: "Verdict: supported" };
        }
        return { text: "Noted." };
      },
      { generate: checkGenerate({}) },
    );
    const { core } = await budgetMind(budget, model);
    await core.checkClaim({
      claim: "Revenue was 100 in 2024.",
      cited: [{ documentName: "Budget", quote: EN_REVENUE }],
    });
    expect(searched[0]).toContain("<passage");
    expect(searched[0]).not.toContain("No Document to search is called");
  });
});

describe("Check this Mind on the User's own numeric table", () => {
  // protects=a whole-Note check reads an ordinary table the User wrote cell by cell, with its headings: a quantity (3 where the Document gives 2) is checked with its row and column and gets its own result, not left out while the prose is checked (#1459); fails_when=the table's cells get no check, or are counted and left unchecked; no_claim=how well a real model judges it.
  test("checks each numeric cell with its row and column", async () => {
    const rows = [
      ["Item", "Unit mass (kg)", "Quantity"],
      ["Glass beads", 0.075, 2],
      ["Control weights", 0.05, 2],
    ];
    const plans: Record<string, Plan> = {
      "0.075": plan("supported", "Glass beads\t0.075\t2"),
      "3": plan("contradicted", "Glass beads\t0.075\t2"),
      "0.050": plan("supported", "Control weights\t0.05\t2"),
      "2": plan("supported", "Control weights\t0.05\t2"),
    };
    const checks: ModelCall[] = [];
    const model = scriptedModel(
      (call) => {
        checks.push(call);
        // A Run searches with the words it will quote: a bare cell's own words find nothing.
        const sentence = sentenceOf(call);
        if (isCheckRun(call) && call.fresh)
          return {
            calls: [
              {
                tool: "search_documents",
                input: { query: plans[sentence]?.quote ?? sentence },
              },
            ],
          };
        return checkReply(call, plans);
      },
      { generate: checkGenerate(plans) },
    );
    const budget = { ...(BUDGETS[0] as Budget), file: { name: "unused.csv", contents: "a\n" } };
    const { core, client, mindId, folderId } = await budgetMind(budget, model);
    const sources = await createTempDataFolder();
    const added = await addAndProcess(core, [
      await writeSourceFile(sources, "Worksheet.xlsx", xlsxOf([{ name: "Revision B", rows }])),
    ]);
    await core.moveToFolder({ documentIds: added.map((each) => each.id), folderId });
    const cell = (type: "tableHeader" | "tableCell", text: string): JSONContent => ({
      type,
      attrs: { colspan: 1, rowspan: 1 },
      content: [
        { type: "paragraph", attrs: { id: randomUUID() }, content: [{ type: "text", text }] },
      ],
    });
    const row = (type: "tableHeader" | "tableCell", ...cells: string[]): JSONContent => ({
      type: "tableRow",
      content: cells.map((text) => cell(type, text)),
    });
    writeMind(client, [
      {
        type: "table",
        attrs: { id: randomUUID() },
        content: [
          row("tableHeader", "Current worksheet item", "Unit mass (kg)", "Quantity"),
          row("tableCell", "Glass beads", "0.075", "3"),
          row("tableCell", "Control weights", "0.050", "2"),
        ],
      },
    ]);
    await client.settled();

    await core.checkMind({ requestId: randomUUID(), mindId, mode: "all" });

    const sent = checks.filter((call) => call.fresh).map(sentenceOf);
    expect(sent).toEqual(expect.arrayContaining(["0.075", "3", "0.050", "2"]));
    const wrong = checks.find((call) => call.fresh && sentenceOf(call) === "3");
    expect(promptOf(wrong)).toContain("Quantity");
    expect(promptOf(wrong)).toContain("Glass beads | 0.075 | 3");
    // Its result lands on the cell as its own.
    const landed = claimSpans(readMind(client), null).find((span) => span.sentence.text === "3");
    expect(landed?.check.state).toBe("contradicted");
  });
});
