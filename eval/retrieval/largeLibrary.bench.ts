/**
 * Large-Library search benchmark (#3989): measures warm median, p95, and worst latency (plus
 * two-word Chinese query latency) and recall across 12, 200, 2,000, and 10,000 generated
 * Documents through the outside agent's MCP `search` Tool, alongside plain `rg -il` on the same
 * files.
 *
 * Run:
 *   npx vitest run --config eval/retrieval/vitest.largeLibrary.config.ts eval/retrieval/largeLibrary.bench.ts
 *   INCARNAMIND_BENCH_SIZES=12,200,2000,10000 INCARNAMIND_BENCH_OUT=/tmp/bench.json npx vitest run --config eval/retrieval/vitest.largeLibrary.config.ts eval/retrieval/largeLibrary.bench.ts
 */
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { test } from "vitest";
import { ALL_SHARED_ID } from "../../src/core";
import { legacyAgentClient } from "../../tests/helpers/agentClients";
import { generateLargeLibrary } from "./largeLibraryGenerator";
import {
  BENCH_45_QUERIES,
  type BenchCategory,
  type BenchQuery,
  QUESTION_SHAPED_QUERIES,
  ZH_TWO_WORD_QUERIES,
} from "./largeLibraryQueries";

interface SearchResponse {
  note?: string;
  passages: { document: string; text: string }[];
  more: boolean;
}

interface LatencyStats {
  median: number;
  p95: number;
  worst: number;
  samples: number;
}

interface SizeBenchReport {
  size: number;
  search45: LatencyStats;
  zhTwoWord: LatencyStats;
  questionShaped: LatencyStats;
  rg45: LatencyStats | null;
  memoryMb: { rss: number; heapUsed: number };
  recall: Record<string, { hits: number; total: number }>;
}

function statsOf(values: readonly number[]): LatencyStats {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0;
  return {
    median: Number(at(0.5).toFixed(1)),
    p95: Number(at(0.95).toFixed(1)),
    worst: Number((sorted.at(-1) ?? 0).toFixed(1)),
    samples: sorted.length,
  };
}

function parseSearch(raw: unknown): SearchResponse {
  const structured = (raw as { structuredContent?: SearchResponse }).structuredContent;
  if (structured) return structured;
  const content = (raw as { content?: { type?: string; text?: string }[] }).content ?? [];
  const text = content.map((p) => (p.type === "text" ? (p.text ?? "") : "")).join("");
  return JSON.parse(text) as SearchResponse;
}

function timeRg(filesDir: string, queries: readonly BenchQuery[]): LatencyStats | null {
  try {
    execFileSync("rg", ["--version"], { stdio: "ignore" });
  } catch {
    return null;
  }
  const times: number[] = [];
  for (const q of queries) {
    const start = performance.now();
    try {
      execFileSync("rg", ["-il", q.rgTerm, filesDir], { stdio: "ignore" });
    } catch {
      // Exit code 1 simply means no file matched.
    }
    times.push(performance.now() - start);
  }
  return statsOf(times);
}

async function benchSize(size: number): Promise<SizeBenchReport> {
  const lib = await generateLargeLibrary(size);
  try {
    await lib.core.setAgentsEnabled(true);
    const { launch } = await lib.core.connectAgent({
      name: "Bench Agent",
      client: "claude-code",
      folderIds: [ALL_SHARED_ID],
    });
    const client = await legacyAgentClient(launch);
    try {
      // Warm up catalog, JIT, and FTS5 page cache before timing.
      for (const warm of [
        "Wrenfield 2025",
        "华东港务 2025",
        "运营 报告",
        "Bridge toll rebate",
        "Wrenfield zeppelin",
      ]) {
        await client.callTool({ name: "search", arguments: { query: warm } });
      }

      const times45: number[] = [];
      const recallMap = new Map<BenchCategory, { hits: number; total: number }>();

      for (const q of BENCH_45_QUERIES) {
        const start = performance.now();
        const raw = await client.callTool({ name: "search", arguments: { query: q.query } });
        times45.push(performance.now() - start);
        const res = parseSearch(raw);

        if (size >= 40) {
          const entry = recallMap.get(q.category) ?? { hits: 0, total: 0 };
          entry.total += 1;
          if (q.expectedDoc !== null && q.expectedText !== null) {
            const hit = res.passages.some(
              (p) => p.document === q.expectedDoc && p.text.includes(q.expectedText ?? ""),
            );
            if (hit) entry.hits += 1;
          } else if (q.expectedNoteTerms) {
            const note = (res.note ?? "").toLowerCase();
            if (q.expectedNoteTerms.every((t) => note.includes(t.toLowerCase()))) entry.hits += 1;
          }
          recallMap.set(q.category, entry);
        }
      }

      const timesZh2: number[] = [];
      for (let round = 0; round < 3; round += 1) {
        for (const q of ZH_TWO_WORD_QUERIES) {
          const start = performance.now();
          await client.callTool({ name: "search", arguments: { query: q.query } });
          timesZh2.push(performance.now() - start);
        }
      }

      const timesQuestion: number[] = [];
      for (let round = 0; round < 3; round += 1) {
        for (const q of QUESTION_SHAPED_QUERIES) {
          const start = performance.now();
          await client.callTool({ name: "search", arguments: { query: q.query } });
          timesQuestion.push(performance.now() - start);
        }
      }

      const mem = process.memoryUsage();
      const memoryMb = {
        rss: Number((mem.rss / 1_048_576).toFixed(1)),
        heapUsed: Number((mem.heapUsed / 1_048_576).toFixed(1)),
      };
      const rg45 = timeRg(lib.filesDir, BENCH_45_QUERIES);
      const recall: Record<string, { hits: number; total: number }> = {};
      for (const [k, v] of recallMap) recall[k] = v;

      return {
        size,
        search45: statsOf(times45),
        zhTwoWord: statsOf(timesZh2),
        questionShaped: statsOf(timesQuestion),
        rg45,
        memoryMb,
        recall,
      };
    } finally {
      await client.close();
    }
  } finally {
    await lib.close();
  }
}

test("large-Library search latency and recall benchmark (#3989)", async () => {
  const sizes = (process.env.INCARNAMIND_BENCH_SIZES ?? "12,200,2000,3000,5000,10000")
    .split(",")
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isFinite(n) && n > 0);
  const reports: SizeBenchReport[] = [];
  for (const size of sizes) {
    const r = await benchSize(size);
    reports.push(r);
    const rgStr = r.rg45 ? `rg ${r.rg45.median}/${r.rg45.p95} ms` : "rg n/a";
    const recStr = Object.entries(r.recall)
      .map(([k, v]) => `${k}:${v.hits}/${v.total}`)
      .join(" ");
    console.log(
      `[size=${r.size}] search45 med/p95/max=${r.search45.median}/${r.search45.p95}/${r.search45.worst} ms | zh2 med/p95/max=${r.zhTwoWord.median}/${r.zhTwoWord.p95}/${r.zhTwoWord.worst} ms | q med/p95/max=${r.questionShaped.median}/${r.questionShaped.p95}/${r.questionShaped.worst} ms | ${rgStr} | mem rss/heap=${r.memoryMb.rss}/${r.memoryMb.heapUsed} MB${recStr ? ` | ${recStr}` : ""}`,
    );
  }
  const outPath = process.env.INCARNAMIND_BENCH_OUT;
  if (outPath) {
    const abs = outPath.startsWith("/") ? outPath : join(process.cwd(), outPath);
    writeFileSync(abs, JSON.stringify(reports, null, 2));
    console.log(`Wrote ${abs}`);
  }
});
