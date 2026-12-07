/**
 * Exact-order, latency, and memory gate for catalog-backed large-Library search (#3989, box 8).
 *
 * Test 1: On generated Libraries of 3,000, 5,000, and 10,000 Documents (with duplicate-copy
 * Documents sharing `content_hash`), checks 554 unscoped queries (English, Chinese, names,
 * question-shaped, and words the Library lacks), plus large-scope (>50 Documents), tiny-scope
 * (3 and 10 Documents matching >30% of Passages), and `skip` queries on pages 1 to 4 against
 * `rankedPageSql`. Verifies zero order/Passage/count mismatches and keeps confirmed per-query
 * slowdown within `MAX_ALLOWED_SLOWDOWN_MS` (2 ms).
 *
 * Test 2: Runs a 681-query unscoped pass on a 10,000-Document / 190,000-Passage Library and
 * measures RSS and heap before and after (set `INCARNAMIND_MEM_MODE=sql` to measure `rankedPageSql`
 * in an isolated process for paired comparison).
 *
 * Run:
 *   npx vitest run --config eval/retrieval/vitest.largeLibrary.config.ts eval/retrieval/largeLibraryExactGate.bench.ts
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { expect, test } from "vitest";
import { DATABASE_FILE } from "../../src/core";
import { keywordQuery, keywordText } from "../../src/core/documents/keywords";
import { OWN_INDEX_CURRENT_SINCE } from "../../src/core/documents/processing";
import { DOCUMENT_NAME_WEIGHT, rankedPage } from "../../src/core/documents/search";
import { documentDataStamp, passageCatalog } from "../../src/core/documents/searchCatalog";
import {
  CATALOG_RANK_MIN_DOCS,
  CATALOG_RANK_MIN_SCOPE,
} from "../../src/core/documents/searchRankedCatalog";
import { rankedPageSql } from "../../src/core/documents/searchSql";
import { type Database, migrate, openDatabase } from "../../src/core/storage";
import { generateLargeLibrary } from "./largeLibraryGenerator";
import {
  BENCH_45_QUERIES,
  QUESTION_SHAPED_QUERIES,
  ZH_TWO_WORD_QUERIES,
} from "./largeLibraryQueries";

const MAX_ALLOWED_SLOWDOWN_MS = 2;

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

  for (let i = 0; i < 45; i += 1) {
    const idx = Math.max(1, Math.min(size, Math.floor(((i + 1) * size) / 46)));
    const num = String(idx).padStart(5, "0");
    queries.add(`District ${num}`);
    queries.add(`Wrenfield Quarterly Operating Report 2025 District ${num}`);
    if (i % 2 === 0) queries.add(`分部${num}`);
    if (i % 3 === 0) queries.add(`华东港务季度运营报告 分部${num}`);
  }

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

/** Inserts duplicate copies (same `content_hash`) so copy deduplication runs on every query. */
function addDuplicateCopies(db: Database, count = 12): void {
  const sources = db.all<{
    id: string;
    content_hash: string;
    name: string;
    size: number;
    path: string;
    keywords_version: number;
  }>(
    `SELECT id, content_hash, name, size, path, keywords_version FROM documents
     WHERE deleted_at IS NULL AND content_hash IS NOT NULL LIMIT ?`,
    [count],
  );
  const now = new Date().toISOString();
  db.transaction(() => {
    for (let i = 0; i < sources.length; i += 1) {
      const src = sources[i];
      if (!src) continue;
      const dupId = randomUUID();
      const dupName = `${src.name} Copy ${i + 1}`;
      const status = i % 3 === 0 ? "missing" : "available";
      db.run(
        `INSERT INTO documents (
           id, content_hash, name, kind, size, status, path, source_kind, file_status,
           keywords_version, created_at, updated_at
         ) VALUES (?, ?, ?, 'markdown', ?, 'ready', ?, 'data-folder', ?, ?, ?, ?)`,
        [
          dupId,
          src.content_hash,
          dupName,
          src.size,
          `${src.path}.copy${i}`,
          status,
          src.keywords_version,
          now,
          now,
        ],
      );
      const nr = db.get<{ row: number }>(
        "INSERT INTO document_name_rows (document_id) VALUES (?) RETURNING row",
        [dupId],
      );
      if (nr) {
        db.run("INSERT INTO document_names_fts (rowid, document_id, text) VALUES (?, ?, ?)", [
          nr.row,
          dupId,
          keywordText(dupName),
        ]);
      }
      const srcPassages = db.all<{
        position: number;
        page_from: number;
        page_to: number;
        window_from: number;
        window_to: number;
        text: string;
      }>(
        `SELECT position, page_from, page_to, window_from, window_to, text FROM passages
         WHERE document_id = ? AND deleted_at IS NULL ORDER BY position`,
        [src.id],
      );
      for (const p of srcPassages) {
        const ins = db.get<{ seq: number }>(
          `INSERT INTO passages (
             id, document_id, content_hash, position, page_from, page_to,
             window_from, window_to, text, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING seq`,
          [
            randomUUID(),
            dupId,
            src.content_hash,
            p.position,
            p.page_from,
            p.page_to,
            p.window_from,
            p.window_to,
            p.text,
            now,
            now,
          ],
        );
        if (ins) {
          const kw = keywordText(p.text);
          db.run("INSERT INTO passages_fts (rowid, text) VALUES (?, ?)", [ins.seq, kw]);
          db.run("INSERT INTO passages_own_fts (rowid, text) VALUES (?, ?)", [ins.seq, kw]);
        }
      }
    }
  });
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

function confirmedDelta(
  db: Database,
  q: string,
  match: string,
  scope: readonly string[] | undefined,
  stamp: string,
  initialDelta: number,
  skip?: readonly string[],
): number {
  if (initialDelta <= 1) return initialDelta;
  const deltas: number[] = [];
  for (let r = 0; r < 3; r += 1) {
    const s0 = performance.now();
    rankedPageSql(db, match, DOCUMENT_NAME_WEIGHT, false, scope, {
      byDocument: true,
      offset: 0,
      count: 5,
      skip,
    });
    const sMs = performance.now() - s0;
    const f0 = performance.now();
    rankedPage(db, q, scope, { byDocument: true, offset: 0, count: 5, skip, stamp });
    const fMs = performance.now() - f0;
    deltas.push(fMs - sMs);
  }
  deltas.sort((a, b) => a - b);
  return deltas[1] ?? initialDelta;
}

test("exact order on pages 1-4 across 554 unscoped, scoped, tiny-scope, skip, and duplicate-copy queries at 3k, 5k, 10k (#3989)", async () => {
  const sizes = (process.env.INCARNAMIND_GATE_SIZES ?? "3000,5000,10000")
    .split(",")
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isFinite(n) && n > CATALOG_RANK_MIN_DOCS);

  for (const size of sizes) {
    const lib = await generateLargeLibrary(size);
    const db = openDatabase(join(lib.dataDir, DATABASE_FILE));
    try {
      addDuplicateCopies(db, 12);
      const stamp = documentDataStamp(db);
      const cat = passageCatalog(db, stamp);
      expect(cat.docsWithPassagesCount).toBeGreaterThan(CATALOG_RANK_MIN_DOCS);
      expect(cat.hasDuplicates).toBe(true);

      const queries = buildGateQueries(size);
      expect(queries.length).toBeGreaterThanOrEqual(500);

      // Warm up FTS5 page cache and catalog before timing.
      for (const q of queries.slice(0, 5)) {
        const match = keywordQuery(q);
        if (!match) continue;
        rankedPage(db, q, undefined, { byDocument: true, offset: 0, count: 5, stamp });
        rankedPageSql(db, match, DOCUMENT_NAME_WEIGHT, false, undefined, {
          byDocument: true,
          offset: 0,
          count: 5,
        });
      }

      const fastTimes: number[] = [];
      const sqlTimes: number[] = [];
      let maxSlowdownMs = Number.NEGATIVE_INFINITY;
      let maxSlowdownQuery = "";

      for (const q of queries) {
        const match = keywordQuery(q);
        if (!match) continue;

        const tSql0 = performance.now();
        const sqlTop20 = rankedPageSql(db, match, DOCUMENT_NAME_WEIGHT, false, undefined, {
          byDocument: true,
          offset: 0,
          count: 20,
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

        const delta = confirmedDelta(db, q, match, undefined, stamp, fastMs - sqlMs);
        if (delta > maxSlowdownMs) {
          maxSlowdownMs = delta;
          maxSlowdownQuery = q;
        }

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

      // Scoped queries (large scope >= 25% of Library, narrow scope 200 Docs, tiny scopes of 3 & 10 Docs) and skip.
      const largeScope = cat.docIds.slice(0, Math.ceil(cat.docIds.length * 0.5));
      const narrowScope = cat.docIds.slice(0, CATALOG_RANK_MIN_SCOPE + 150);
      const tinyScope3 = cat.docIds.slice(0, 3);
      const tinyScope10 = cat.docIds.slice(0, 10);
      const skipIds = cat.docIds.slice(0, 4);
      const extraQueries = [
        "Wrenfield harbour 2025",
        "berth schedules maintenance clearances",
        "华东港务 泊位调度 财务核算",
        "What was the regional budget discipline across each quarter of 2025?",
        "Wrenfield zeppelin 2025",
        "Copy 1",
      ];
      let maxTinyScopeDelta = Number.NEGATIVE_INFINITY;
      for (const q of extraQueries) {
        const match = keywordQuery(q);
        if (!match) continue;
        for (const [label, scope, skip] of [
          ["largeScope", largeScope, undefined],
          ["largeScope+skip", largeScope, skipIds],
          ["narrowScope", narrowScope, undefined],
          ["unscoped+skip", undefined, skipIds],
          ["tinyScope3", tinyScope3, undefined],
          ["tinyScope10", tinyScope10, undefined],
        ] as const) {
          const tS0 = performance.now();
          const sql20 = rankedPageSql(db, match, DOCUMENT_NAME_WEIGHT, false, scope, {
            byDocument: true,
            offset: 0,
            count: 20,
            skip,
          });
          const sMs = performance.now() - tS0;

          const tF0 = performance.now();
          const fastP1 = rankedPage(db, q, scope, {
            byDocument: true,
            offset: 0,
            count: 5,
            skip,
            stamp,
          });
          const fMs = performance.now() - tF0;

          const delta = confirmedDelta(db, q, match, scope, stamp, fMs - sMs, skip);
          if (label.startsWith("tinyScope") && delta > maxTinyScopeDelta) {
            maxTinyScopeDelta = delta;
          }
          expect(delta, `${label} size=${size} query=${q}`).toBeLessThanOrEqual(
            MAX_ALLOWED_SLOWDOWN_MS,
          );

          for (let pageIdx = 0; pageIdx < 4; pageIdx += 1) {
            const fastPage =
              pageIdx === 0
                ? fastP1
                : rankedPage(db, q, scope, {
                    byDocument: true,
                    offset: pageIdx * 5,
                    count: 5,
                    skip,
                    stamp,
                  });
            expect(fastPage.hits, `${label} size=${size} page=${pageIdx + 1} query=${q}`).toEqual(
              sql20.hits.slice(pageIdx * 5, pageIdx * 5 + 5),
            );
            expect(fastPage.results).toBe(sql20.results);
            expect(fastPage.documents).toBe(sql20.documents);
            expect(fastPage.passages).toBe(sql20.passages);
          }
        }
      }

      const fStats = stats(fastTimes);
      const sStats = stats(sqlTimes);
      console.log(
        `[gate size=${size} queries=${queries.length}] fast med/p95/max=${fStats.med}/${fStats.p95}/${fStats.max} ms | exactSql med/p95/max=${sStats.med}/${sStats.p95}/${sStats.max} ms | maxDelta=${maxSlowdownMs.toFixed(1)} ms (${maxSlowdownQuery}) | tinyScopeMaxDelta=${maxTinyScopeDelta.toFixed(1)} ms`,
      );
      expect(fStats.med).toBeLessThan(sStats.med);
      expect(maxSlowdownMs).toBeLessThanOrEqual(MAX_ALLOWED_SLOWDOWN_MS);
    } finally {
      db.close();
      await lib.close();
    }
  }
});

test("bounded memory across 681 unscoped queries on 10,000 Documents / 190,000 Passages (#3989)", async () => {
  if (process.env.INCARNAMIND_SKIP_MEM_GATE === "1") return;
  const mode = process.env.INCARNAMIND_MEM_MODE === "sql" ? "sql" : "fast";
  const dir = await mkdtemp(join(tmpdir(), "incarnamind-190k-mem-"));
  const dbPath = join(dir, DATABASE_FILE);
  try {
    const enTemplates = [
      "The harbour office maintains operational records in the north quay archive for berth schedules and maintenance clearances.",
      "Regional budget discipline across each quarter of 2025 reviewed Wrenfield operating margin and freight throughput.",
      "Port inspectors logged crane load limits, vessel turnaround metrics, and southern dockside customs manifests.",
      "Quarterly financial reconciliation confirmed warehouse inventory counts, demurrage charges, and pilotage fees.",
    ];
    const zhTemplates = [
      "华东港务局按季度汇总各港区泊位调度记录、港口安全巡查与财务核算台账。",
      "2025年度运营报告与季度预算口径保持一致，完成第四季度财务明细复核。",
      "集装箱码头岸桥作业效率提升，外贸航线吞吐量与仓储周转率稳步增长。",
    ];
    const enKw = enTemplates.map((t) => keywordText(t));
    const zhKw = zhTemplates.map((t) => keywordText(t));

    const db = openDatabase(dbPath);
    try {
      migrate(db);
      const now = new Date().toISOString();
      db.transaction(() => {
        for (let i = 0; i < 10_000; i += 1) {
          const docId = randomUUID();
          const isZh = i % 4 === 0;
          const num = String(i + 1).padStart(5, "0");
          const name = isZh
            ? `华东港务季度运营报告 2025 分部${num}`
            : `Wrenfield Quarterly Operating Report 2025 District ${num}`;
          const hash = createHash("sha256").update(name).digest("hex");
          db.run(
            `INSERT INTO documents (
               id, content_hash, name, kind, size, status, path, source_kind, file_status,
               keywords_version, created_at, updated_at
             ) VALUES (?, ?, ?, 'markdown', 2000, 'ready', ?, 'data-folder', 'available', ?, ?, ?)`,
            [docId, hash, name, `/tmp/doc-${num}.md`, OWN_INDEX_CURRENT_SINCE, now, now],
          );
          const nr = db.get<{ row: number }>(
            "INSERT INTO document_name_rows (document_id) VALUES (?) RETURNING row",
            [docId],
          );
          if (nr) {
            db.run("INSERT INTO document_names_fts (rowid, document_id, text) VALUES (?, ?, ?)", [
              nr.row,
              docId,
              keywordText(name),
            ]);
          }
          for (let p = 0; p < 19; p += 1) {
            const idx = isZh ? (i + p) % zhTemplates.length : (i + p) % enTemplates.length;
            const text = (isZh ? zhTemplates[idx] : enTemplates[idx]) ?? "";
            const kw = (isZh ? zhKw[idx] : enKw[idx]) ?? "";
            const ins = db.get<{ seq: number }>(
              `INSERT INTO passages (
                 id, document_id, content_hash, position, page_from, page_to,
                 window_from, window_to, text, created_at, updated_at
               ) VALUES (?, ?, ?, ?, 1, 1, 0, ?, ?, ?, ?) RETURNING seq`,
              [randomUUID(), docId, hash, p, text.length, text, now, now],
            );
            if (ins) {
              db.run("INSERT INTO passages_own_fts (rowid, text) VALUES (?, ?)", [ins.seq, kw]);
            }
          }
        }
      });

      const stamp = documentDataStamp(db);
      const cat = passageCatalog(db, stamp);
      expect(cat.totalPassages).toBe(190_000);
      const before = process.memoryUsage();

      const words = [
        "harbour",
        "office",
        "berth",
        "schedules",
        "maintenance",
        "clearances",
        "Wrenfield",
        "operating",
        "margin",
        "budget",
        "2025",
        "crane",
        "vessel",
        "customs",
        "warehouse",
        "reconciliation",
        "华东港务",
        "泊位调度",
        "财务核算",
        "港口安全",
        "运营报告",
        "集装箱",
        "吞吐量",
        "zeppelin",
      ];
      const times: number[] = [];
      for (let i = 0; i < 681; i += 1) {
        const a = words[i % words.length] ?? "harbour";
        const b = words[(i * 7 + 3) % words.length] ?? "2025";
        const c = words[(i * 13 + 5) % words.length] ?? "budget";
        const q = i % 5 === 0 ? `${a} ${b} ${c}` : `${a} ${b}`;
        const match = keywordQuery(q);
        if (!match) continue;
        const t0 = performance.now();
        if (mode === "sql") {
          rankedPageSql(db, match, DOCUMENT_NAME_WEIGHT, false, undefined, {
            byDocument: true,
            offset: 0,
            count: 5,
          });
        } else {
          rankedPage(db, q, undefined, { byDocument: true, offset: 0, count: 5, stamp });
        }
        times.push(performance.now() - t0);
      }

      const after = process.memoryUsage();
      const toMb = (n: number) => Number((n / 1_048_576).toFixed(1));
      const rssDeltaMb = toMb(after.rss - before.rss);
      const heapDeltaMb = toMb(after.heapUsed - before.heapUsed);
      const tStats = stats(times);
      console.log(
        `[mem-190k mode=${mode}] 681 queries: med/p95/max=${tStats.med}/${tStats.p95}/${tStats.max} ms | rss=${toMb(before.rss)}->${toMb(after.rss)} MB (${rssDeltaMb >= 0 ? "+" : ""}${rssDeltaMb} MB) | heap=${toMb(before.heapUsed)}->${toMb(after.heapUsed)} MB (${heapDeltaMb >= 0 ? "+" : ""}${heapDeltaMb} MB)`,
      );
      expect(rssDeltaMb).toBeLessThan(100);
    } finally {
      db.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
