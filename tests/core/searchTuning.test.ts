/**
 * Answer-search tuning (`core/documents/searchTuning.ts`, #4689): when `adapters.answerSearch` is
 * supplied, `tunedSearch` applies `rerankDepth` (including `"off"` to skip reranking) and
 * `maxPassages`, times the reranker, and calls `observe` with the search results.
 */
import { describe, expect, test } from "vitest";
import type { ObservedSearch, Reranker } from "../../src/core";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { replyingModel, scriptedModels } from "../helpers/models";

describe("Answer search tuning via suggestNext (#4689)", { timeout: 60_000 }, () => {
  test("tunedSearch passes maxPassages and rerankDepth, times reranking, calls observe, and skips reranking when rerankDepth is off", async () => {
    const runWith = async (rerankDepth: number | "off", maxPassages: number) => {
      const dataDir = await createTempDataFolder();
      const sources = await createSourceFolder();
      const observed: ObservedSearch[] = [];
      const rerankCalls: { query: string; count: number }[] = [];
      const reranker: Reranker = async (query, candidates) => {
        rerankCalls.push({ query, count: candidates.length });
        return candidates.map((candidate, index) => ({ ...candidate, score: 1 - index * 0.01 }));
      };
      const model = replyingModel(JSON.stringify({ text: "" }));
      const core = startCore(dataDir, {
        createChatModel: scriptedModels(model).createChatModel,
        reranker,
        answerSearch: {
          rerankDepth,
          maxPassages,
          observe: (entry) => observed.push(entry),
        },
      });
      try {
        await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
        await core.updateSettings({ user: { suggestWhileWriting: true } });
        await addAndProcess(core, [
          await writeSourceFile(
            sources,
            "Tides.md",
            "# Tides\n\nSpring tides happen at new moon and at full moon, when the Sun and the Moon pull together.",
          ),
          await writeSourceFile(
            sources,
            "Almanac.md",
            "# Almanac\n\nSpring tides raise the harbour level higher than neap tides.",
          ),
        ]);
        const mind = await core.createMind({ title: "Tides" });
        await core.suggestNext({
          requestId: "req-1",
          mindId: mind.id,
          paragraph:
            "The harbour survey depends on the tides. Twice a month the spring tides are highest, at new moon and full moon, and the",
          scope: { folderIds: [], tagIds: [], documentIds: [] },
        });
        return { observed, rerankCalls };
      } finally {
        core.close();
      }
    };

    const withRerank = await runWith(5, 1);
    expect(withRerank.observed.length).toBeGreaterThanOrEqual(1);
    expect(withRerank.observed[0]?.passages.length).toBeLessThanOrEqual(1);
    expect(withRerank.observed[0]?.rerankMs).not.toBeNull();
    expect(withRerank.rerankCalls.length).toBeGreaterThanOrEqual(1);

    const withoutRerank = await runWith("off", 1);
    expect(withoutRerank.observed.length).toBeGreaterThanOrEqual(1);
    expect(withoutRerank.observed[0]?.rerankMs).toBeNull();
    expect(withoutRerank.rerankCalls).toEqual([]);
  });
});
