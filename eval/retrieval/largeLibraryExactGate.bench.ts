/**
 * Exact-order and latency gate for catalog-backed large-Library search (#3989, box 8).
 *
 * Verifies on generated Libraries of 3,000, 5,000, and 10,000 Documents across 520 diverse
 * queries each (English, Chinese, names, question-shaped, and words the Library lacks) that
 * `rankedPage` returns the exact Documents, Passages, order, and counts of `rankedPageSql` on
 * pages 1 to 4, and never slows down a query by more than a few milliseconds.
 *
 * Run:
 *   npx vitest run --config eval/retrieval/vitest.largeLibrary.config.ts eval/retrieval/largeLibraryExactGate.bench.ts
 */
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { expect, test } from "vitest";
import { DATABASE_FILE } from "../../src/core";
import { rankedPage } from "../../src/core/documents/search";
import { documentDataStamp, passageCatalog } from "../../src/core/documents/searchCatalog";
import { CATALOG_RANK_MIN_DOCS } from "../../src/core/documents/searchRankedCatalog";
import { openDatabase } from "../../src/core/storage";
import { generateLargeLibrary } from "./largeLibraryGenerator";
import {
  BENCH_45_QUERIES,
  QUESTION_SHAPED_QUERIES,
  ZH_TWO_WORD_QUERIES,
} from "./largeLibraryQueries";

function buildGateQueries(size: number): string[] {
  const queries = new Set<string>();
  for (const q of BENCH_45_QUERIES) queries.add(q.query);
  for (const q of ZH_TWO_WORD_QUERIES) queries.add(q.query);
  for (const q of QUESTION_SHAPED_QUERIES) queries.add(q.query);

  const enTerms = [
    "Wrenfield",
    "harbour",
    "berth",
    "schedules",
    "maintenance",
    "clearances",
    "regional",
    "budget",
    "discipline",
    "quarter",
    "2025",
    "operating",
    "margin",
    "north",
    "quay",
    "archive",
    "records",
    "District",
    "Quarterly",
    "Report",
    "reconciliation",
    "policy",
    "Financial",
    "Metric",
    "Value",
    "Summary",
  ];
  // English 1-term, 2-term, and 3-term combinations
  for (let i = 0; i < enTerms.length; i += 1) {
    const a = enTerms[i];
    if (!a) continue;
    queries.add(a);
    const b = enTerms[(i + 5) % enTerms.length];
    const c = enTerms[(i + 11) % enTerms.length];
    if (b) queries.add(`${a} ${b}`);
    if (b && c) queries.add(`${a} ${b} ${c}`);
  }
  for (let i = 0; i < 60; i += 1) {
    const a = enTerms[i % enTerms.length] ?? "Wrenfield";
    const b = enTerms[(i * 7 + 3) % enTerms.length] ?? "harbour";
    const c = enTerms[(i * 13 + 5) % enTerms.length] ?? "2025";
    const d = enTerms[(i * 17 + 2) % enTerms.length] ?? "budget";
    queries.add(`${a} ${b} ${c} ${d}`);
  }

  // Chinese 1-word, 2-word, 3-word, and 4-word combinations
  const zhTerms = [
    "华东港务",
    "华东港务局",
    "港口安全",
    "泊位调度",
    "财务核算",
    "季度预算",
    "运营报告",
    "巡查",
    "台账",
    "港区",
    "2025",
    "口径",
    "分部",
    "第1季度",
    "第2季度",
    "第3季度",
    "第4季度",
    "复核",
    "明细表",
    "金额",
    "概况",
    "稳定",
  ];
  for (let i = 0; i < zhTerms.length; i += 1) {
    const a = zhTerms[i];
    if (!a) continue;
    queries.add(a);
    const b = zhTerms[(i + 4) % zhTerms.length];
    const c = zhTerms[(i + 9) % zhTerms.length];
    if (b) queries.add(`${a} ${b}`);
    if (b && c) queries.add(`${a} ${b} ${c}`);
  }
  for (let i = 0; i < 45; i += 1) {
    const a = zhTerms[i % zhTerms.length] ?? "华东港务";
    const b = zhTerms[(i * 5 + 2) % zhTerms.length] ?? "泊位调度";
    const c = zhTerms[(i * 11 + 3) % zhTerms.length] ?? "季度预算";
    queries.add(`${a}${b} ${c}`);
  }

  // Name-targeted queries (District / 分部 numbers spread across the Library, plus needle titles)
  for (let i = 0; i < 45; i += 1) {
    const idx = Math.max(1, Math.min(size, Math.floor(((i + 1) * size) / 46)));
    const num = String(idx).padStart(5, "0");
    queries.add(`District ${num}`);
    queries.add(`Wrenfield Quarterly Operating Report 2025 District ${num}`);
    if (i % 2 === 0) queries.add(`分部${num}`);
    if (i % 3 === 0) queries.add(`华东港务季度运营报告 分部${num}`);
  }

  // Question-shaped queries (English and Chinese)
  const enQuestions = [
    "What was the regional budget discipline across each quarter of 2025?",
    "How does the harbour office maintain operational records in the north quay archive?",
    "Which district reports review Wrenfield operating margin and berth scheduling?",
    "Where are maintenance clearances logged for the 2025 quarterly operating report?",
    "What did the Q4 reconciliation policy conclude for Wrenfield?",
    "Can you summarize the financial table metrics across Wrenfield reports?",
    "Why did berth schedules and regional budget discipline change in 2025?",
    "Who recorded the north quay archive clearances during the quarter?",
    "What is the total value listed in the financial table for harbour operations?",
    "How were district operating reports reconciled in Q4 2025?",
  ];
  for (let i = 0; i < 45; i += 1) {
    const base = enQuestions[i % enQuestions.length] ?? enQuestions[0] ?? "";
    const suffix = enTerms[(i * 3) % enTerms.length] ?? "2025";
    queries.add(i < enQuestions.length ? base : `${base} ${suffix}`);
  }
  const zhQuestions = [
    "2025年度华东港务局各港区泊位调度与财务核算口径是否一致？",
    "华东港务季度运营报告中港口安全巡查和泊位调度记录了哪些内容？",
    "第4季度财务明细表中的复核金额和执行口径是什么？",
    "哪些分部报告提到了季度预算财务核算台账？",
    "华东港务局按季度汇总的安全检查情况如何？",
  ];
  for (let i = 0; i < 30; i += 1) {
    const base = zhQuestions[i % zhQuestions.length] ?? zhQuestions[0] ?? "";
    const suffix = zhTerms[(i * 5) % zhTerms.length] ?? "2025";
    queries.add(i < zhQuestions.length ? base : `${base} ${suffix}`);
  }

  // Queries containing words the Library lacks (pure absent + mixed real/absent, EN and ZH)
  const absentEn = [
    "zeppelin",
    "xylophone",
    "quasar",
    "fjord",
    "platypus",
    "albatross",
    "monsoon",
    "kaleidoscope",
    "trilobite",
    "catamaran",
    "saffron",
    "obsidian",
    "tundra",
    "permafrost",
    "archipelago",
    "gondola",
    "sundial",
    "labyrinth",
    "solstice",
    "equinox",
  ];
  const absentZh = [
    "量子反应堆",
    "火星基地",
    "极光观测站",
    "深海探测器",
    "恐龙化石",
    "冰川融水",
    "天文望远镜",
    "超导磁铁",
    "核聚变电站",
    "南极科考队",
    "陨石撞击",
    "火山喷发",
    "珊瑚礁保护",
    "热带雨林",
    "航天发射场",
  ];
  for (let i = 0; i < absentEn.length; i += 1) {
    const w = absentEn[i] ?? "zeppelin";
    queries.add(w);
    queries.add(`Wrenfield ${w} 2025`);
    queries.add(`What was the ${w} operating margin in the harbour office?`);
  }
  for (let i = 0; i < absentZh.length; i += 1) {
    const w = absentZh[i] ?? "量子反应堆";
    queries.add(w);
    queries.add(`华东港务 ${w} 2025`);
    queries.add(`2025年度${w}的财务核算台账是多少？`);
  }

  return [...queries];
}

function stats(vals: readonly number[]) {
  const s = [...vals].sort((a, b) => a - b);
  const at = (p: number) => s[Math.min(s.length - 1, Math.floor(s.length * p))] ?? 0;
  return {
    med: Number(at(0.5).toFixed(1)),
    p95: Number(at(0.95).toFixed(1)),
    max: Number((s.at(-1) ?? 0).toFixed(1)),
  };
}

test("exact order on pages 1-4 and zero regression across 500+ queries at 3k, 5k, 10k (#3989)", async () => {
  const sizes = (process.env.INCARNAMIND_GATE_SIZES ?? "3000,5000,10000")
    .split(",")
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isFinite(n) && n > 2500);

  for (const size of sizes) {
    const lib = await generateLargeLibrary(size);
    const db = openDatabase(join(lib.dataDir, DATABASE_FILE));
    try {
      const stamp = documentDataStamp(db);
      expect(passageCatalog(db, stamp).docsWithPassagesCount).toBeGreaterThan(
        CATALOG_RANK_MIN_DOCS,
      );
      const queries = buildGateQueries(size);
      expect(queries.length).toBeGreaterThanOrEqual(500);

      // Warm up FTS5 page cache and catalog before timing.
      for (const q of queries.slice(0, 5)) {
        rankedPage(db, q, undefined, { byDocument: true, offset: 0, count: 5, stamp });
        rankedPage(db, q, undefined, {
          byDocument: true,
          offset: 0,
          count: 5,
          stamp,
          exactSql: true,
        });
      }

      const fastTimes: number[] = [];
      const sqlTimes: number[] = [];
      let maxSlowdownMs = Number.NEGATIVE_INFINITY;
      let maxSlowdownQuery = "";

      for (const q of queries) {
        // Measure page 1 latency of both paths back-to-back.
        const tSql0 = performance.now();
        const sqlTop20 = rankedPage(db, q, undefined, {
          byDocument: true,
          offset: 0,
          count: 20,
          stamp,
          exactSql: true,
        });
        const sqlMs = performance.now() - tSql0;
        sqlTimes.push(sqlMs);

        const tFast0 = performance.now();
        const fastP1 = rankedPage(db, q, undefined, {
          byDocument: true,
          offset: 0,
          count: 5,
          stamp,
        });
        const fastMs = performance.now() - tFast0;
        fastTimes.push(fastMs);

        const delta = fastMs - sqlMs;
        if (delta > 2) {
          // Re-measure with 3 interleaved pairs to filter out one-off V8 GC / OS scheduling spikes.
          const deltas: number[] = [];
          for (let r = 0; r < 3; r += 1) {
            const s0 = performance.now();
            rankedPage(db, q, undefined, {
              byDocument: true,
              offset: 0,
              count: 5,
              stamp,
              exactSql: true,
            });
            const sMs = performance.now() - s0;
            const f0 = performance.now();
            rankedPage(db, q, undefined, { byDocument: true, offset: 0, count: 5, stamp });
            const fMs = performance.now() - f0;
            deltas.push(fMs - sMs);
          }
          deltas.sort((a, b) => a - b);
          const confirmedDelta = deltas[1] ?? delta;
          if (confirmedDelta > maxSlowdownMs) {
            maxSlowdownMs = confirmedDelta;
            maxSlowdownQuery = q;
          }
        } else if (delta > maxSlowdownMs) {
          maxSlowdownMs = delta;
          maxSlowdownQuery = q;
        }

        // Verify exact Documents, Passages, order, and counts on pages 1 to 4.
        for (let pageIdx = 0; pageIdx < 4; pageIdx += 1) {
          const fastPage =
            pageIdx === 0
              ? fastP1
              : rankedPage(db, q, undefined, {
                  byDocument: true,
                  offset: pageIdx * 5,
                  count: 5,
                  stamp,
                });
          const expectedHits = sqlTop20.hits.slice(pageIdx * 5, pageIdx * 5 + 5);
          expect(fastPage.hits, `size=${size} page=${pageIdx + 1} query=${q}`).toEqual(
            expectedHits,
          );
          expect(fastPage.results, `results size=${size} query=${q}`).toBe(sqlTop20.results);
          expect(fastPage.documents, `documents size=${size} query=${q}`).toBe(sqlTop20.documents);
          expect(fastPage.passages, `passages size=${size} query=${q}`).toBe(sqlTop20.passages);
        }
      }

      const fStats = stats(fastTimes);
      const sStats = stats(sqlTimes);
      console.log(
        `[gate size=${size} queries=${queries.length}] fast med/p95/max=${fStats.med}/${fStats.p95}/${fStats.max} ms | exactSql med/p95/max=${sStats.med}/${sStats.p95}/${sStats.max} ms | maxDelta=${maxSlowdownMs.toFixed(1)} ms (${maxSlowdownQuery})`,
      );
      expect(fStats.med).toBeLessThan(sStats.med);
      expect(maxSlowdownMs).toBeLessThan(5);
    } finally {
      db.close();
      await lib.close();
    }
  }
});
