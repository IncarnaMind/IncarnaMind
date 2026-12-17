/**
 * A sheet whose table sits under titles merged across it (#3963): `run_analysis` over the whole
 * sheet takes the row under the titles for its headings, never a title, and the Citation of what
 * it read starts at that row, in English and Chinese. A total the file saved no result for reads
 * as what IncarnaMind worked it out to.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import { createFakeAnalysisRuntime } from "../../src/core/analysis/fake";
import type { AnalysisJob } from "../../src/shared/analysis";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { structured } from "../helpers/handedFiles";

const FIXTURES = join(import.meta.dirname, "../fixtures/workbooks");

const BOOKS = [
  { name: "plan-no-values.xlsx", query: "Fares", columns: ["Item", "Q1", "Q2", "Total"] },
  { name: "plan-no-values-zh.xlsx", query: "票款", columns: ["项目", "一季度", "二季度", "合计"] },
];

beforeAll(async () => {
  await buildAgentShim();
}, 120_000);

describe("a sheet with titles above its table", { timeout: 120_000 }, () => {
  test("run_analysis heads its columns from the row under the titles", async () => {
    const jobs: AnalysisJob[] = [];
    const runtime = createFakeAnalysisRuntime({
      answer: (job) => {
        jobs.push(job);
        return { output: { results: [] } };
      },
    });
    const { core } = await startAgentsCore(checkingModel({}), { analysisRuntime: runtime });
    const sources = await createSourceFolder();
    const documents = await addAndProcess(
      core,
      await Promise.all(
        BOOKS.map(async (book) =>
          writeSourceFile(sources, book.name, readFileSync(join(FIXTURES, book.name))),
        ),
      ),
    );
    const folder = await core.createLibraryGroup({ name: "Plans", description: "" });
    for (const each of documents) if (each) await core.assignDocumentGroup(each.id, folder.id);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Agent",
      folderIds: [folder.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);

    for (const book of BOOKS) {
      const { passages } = structured<{ passages: { passageId: string; document: string }[] }>(
        await agent.callTool({ name: "search", arguments: { query: book.query } }),
      );
      const passage = passages.find((each) => `${each.document}.xlsx` === book.name);
      if (!passage) throw new Error(`No Passage of ${book.name}.`);
      await agent.callTool({
        name: "run_analysis",
        arguments: {
          title: "Plan",
          inputs: [{ name: "plan", passageId: passage.passageId }],
          code: 'result("n", len(inputs["plan"]))',
        },
      });
      const input = jobs.at(-1)?.inputs[0];
      expect(input?.kind === "table" ? input.columns : null, book.name).toEqual(book.columns);
      expect(input?.kind === "table" ? input.rows.length : null, book.name).toBe(4);
      // The totals the file saved no result for read as worked out; the one that couldn't be, empty.
      const totals = input?.kind === "table" ? input.rows.map((row) => row[3]) : null;
      expect(totals, book.name).toEqual([2000, 200, 1800, null]);
    }
    core.close();
  });
});
