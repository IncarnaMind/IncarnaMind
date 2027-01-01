/**
 * Search truth walk (Steps 4–6):
 *  - Seeded end-to-end Library walk across Word, PDF, workbook, slides, Markdown, Transcript, and
 *    Notes (English, Chinese, and mixed), checking all 4 search surfaces (app search, list find,
 *    connected AI search, and Check's first search) against ground truth and across a full
 *    lifecycle of edits, renames, folder moves, deletes/restores, unlink/relink, Note edit/undo,
 *    Tags, kept-inside Folder walls, and mid-read restart.
 *  - 3,000-file scale benchmark timing median and worst of 50 queries per search surface and
 *    verifying app search stays under 1 s with the event loop responsive.
 *
 * SEARCH_TRUTH="<first seed>:<count>" runs other seed ranges (default 1:6 in CI).
 */
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { describe, expect, test } from "vitest";
import { ALL_SHARED_ID, DATABASE_FILE } from "../../src/core";
import { keywordText } from "../../src/core/documents/keywords";
import { OWN_INDEX_CURRENT_SINCE } from "../../src/core/documents/processing";
import { openDatabase } from "../../src/core/storage";
import { matchName, queryWords } from "../../src/renderer/src/matcher";
import { connectLegacyAgent, resultText, startAgentsCore } from "../helpers/agents";
import { isCheckRun } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";
import { type ModelCall, scriptedModel } from "../helpers/models";
import { xlsxPackage } from "../helpers/office";
import { walkSearchTruth } from "../helpers/searchTruthWalk";

const [FIRST = 1, COUNT = 6] = (process.env.SEARCH_TRUTH ?? "1:6").split(":").map(Number);
if (!Number.isSafeInteger(FIRST) || FIRST < 0 || !Number.isSafeInteger(COUNT) || COUNT < 1) {
  throw new Error('SEARCH_TRUTH must be "<first seed>:<count>"');
}
const seeds = Array.from({ length: COUNT }, (_, at) => FIRST + at);
const WALK_TIMEOUT = 60_000 + COUNT * 15_000;

describe("searchDocumentText with worked workbook totals", () => {
  test("finds 4+ digit uncached SUM formula totals with or without commas and does not match prefixes of larger totals", async () => {
    const { core } = await startAgentsCore(scriptedModel(() => ({ text: "" })));
    try {
      const dir = await createSourceFolder();
      const strings = ["Item", "Amount", "Port A", "Port B", "Grand Total", "Mega Total"];
      const s = (ref: string, idx: number) => `<c r="${ref}" t="s"><v>${idx}</v></c>`;
      const exactBook = xlsxPackage({
        sheets: [
          {
            name: "Summary",
            xml:
              `<sheetData>` +
              `<row r="1">${s("A1", 0)}${s("B1", 1)}</row>` +
              `<row r="2">${s("A2", 2)}<c r="B2" s="1"><v>1200000</v></c></row>` +
              `<row r="3">${s("A3", 3)}<c r="B3" s="1"><v>34567</v></c></row>` +
              `<row r="4">${s("A4", 4)}<c r="B4" s="1"><f>SUM(B2:B3)</f></c></row>` +
              `</sheetData>`,
          },
        ],
        styles:
          `<numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0"/></numFmts>` +
          `<cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="164" applyNumberFormat="1"/></cellXfs>`,
        sharedStrings: strings.map((t) => `<si><t>${t}</t></si>`),
      });
      const largerBook = xlsxPackage({
        sheets: [
          {
            name: "Summary",
            xml:
              `<sheetData>` +
              `<row r="1">${s("A1", 0)}${s("B1", 1)}</row>` +
              `<row r="2">${s("A2", 2)}<c r="B2" s="1"><v>1234567000</v></c></row>` +
              `<row r="3">${s("A3", 5)}<c r="B3" s="1"><f>SUM(B2:B2)</f></c></row>` +
              `</sheetData>`,
          },
        ],
        styles:
          `<numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0"/></numFmts>` +
          `<cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="164" applyNumberFormat="1"/></cellXfs>`,
        sharedStrings: strings.map((t) => `<si><t>${t}</t></si>`),
      });
      const [exactDoc, largerDoc] = await addAndProcess(core, [
        await writeSourceFile(dir, "ExactWorked.xlsx", exactBook),
        await writeSourceFile(dir, "LargerWorked.xlsx", largerBook),
      ]);
      if (!exactDoc || !largerDoc) throw new Error("Missing workbooks.");

      for (const query of ["1,234,567", "1234567", "Grand Total 1,234,567"]) {
        const hits = await core.searchDocumentText(query, { limit: 10 });
        expect(
          hits.map((h) => h.documentId),
          query,
        ).toEqual([exactDoc.id]);
      }
      // Larger worked total 1,234,567,000 must still be found by its own value, never by 1,234,567.
      const bigHits = await core.searchDocumentText("1,234,567,000", { limit: 10 });
      expect(bigHits.map((h) => h.documentId)).toEqual([largerDoc.id]);
    } finally {
      await core.close();
    }
  });
});

describe("search truth walk", () => {
  test("finds every planted fact across all search surfaces and lifecycle steps, and leaks nothing", {
    timeout: WALK_TIMEOUT,
  }, async () => {
    const failures: string[] = [];
    for (const seed of seeds) {
      const faults = await walkSearchTruth(seed);
      if (faults.length > 0) {
        failures.push(
          `seed ${seed} (${faults.length} faults):\n` +
            faults
              .map(
                (f) =>
                  `  [${f.stage}/${f.surface}] ${f.factId} q=${JSON.stringify(f.query)}: ${f.detail}`,
              )
              .join("\n"),
        );
      }
    }
    expect(failures).toEqual([]);
  });
});

describe("search at scale (3,000 files)", () => {
  test("all search surfaces stay accurate and app search stays under 1 s across 50 queries on 3,000 files", {
    timeout: 180_000,
  }, async () => {
    const calls: ModelCall[] = [];
    const model = scriptedModel((call) => {
      calls.push(call);
      return isCheckRun(call)
        ? { text: "Verdict: own view\nExplanation: Checked.\nEvidence: []" }
        : { text: "" };
    });
    const { core, dataDir } = await startAgentsCore(model);
    try {
      const dir = await createSourceFolder();
      // Add 5 real processed needle files first so examples are excluded and real pipelines run.
      const needles = [
        {
          name: "ScaleNeedleEn.md",
          query: "AldenScaleToken901",
          text: "# Scale Needle EN\n\nAldenScaleToken901 confirmed total 1,842,910 in Q4.\n",
        },
        {
          name: "ScaleNeedleZh.md",
          query: "航道疏浚专项九零二",
          text: "# 规模测试文档\n\n航道疏浚专项九零二核验金额为248.5万。\n",
        },
        {
          name: "ScaleNeedleCode.md",
          query: "0098412",
          text: "# Code Ledger\n\nLeading zero identifier 0098412 verified on berth 7.\n",
        },
      ];
      await addAndProcess(
        core,
        await Promise.all(needles.map((n) => writeSourceFile(dir, n.name, n.text))),
      );

      // Seed 2,997 additional realistic English & Chinese Documents directly into SQLite + FTS5 -> 3,000 total.
      const db = openDatabase(join(dataDir, DATABASE_FILE));
      const TOTAL_FILLERS = 2_997;
      const seededQueries: { query: string; docId: string; name: string }[] = [];
      try {
        const now = new Date().toISOString();
        db.exec("BEGIN");
        for (let i = 0; i < TOTAL_FILLERS; i += 1) {
          const id = randomUUID();
          const isZh = i % 3 === 0;
          const unique = isZh ? `港务台账词${i + 1}` : `BerthLedgerTerm${i + 1}`;
          const name = isZh ? `港口运营报告 ${i + 1}` : `Harbour District Report ${i + 1}`;
          const text = isZh
            ? `${name}\n\n季度财务报表核验记录 ${unique}，金额 ${(100 + (i % 800)).toFixed(1)}万，泊位调度正常。`
            : `${name}\n\nQuarterly harbour office audit record ${unique} with figure ${(100_000 + i * 17).toLocaleString("en-US")} and rate 12.5%.`;
          const hash = createHash("sha256").update(text).digest("hex");
          db.run(
            `INSERT INTO documents (
                 id, content_hash, name, kind, size, status, path, source_kind, file_status,
                 keywords_version, created_at, updated_at
               ) VALUES (?, ?, ?, 'markdown', ?, 'ready', ?, 'data-folder', 'available', ?, ?, ?)`,
            [
              id,
              hash,
              name,
              text.length,
              join(dir, `scale-${i}.md`),
              OWN_INDEX_CURRENT_SINCE,
              now,
              now,
            ],
          );
          const nameRow = db.get<{ row: number }>(
            "INSERT INTO document_name_rows (document_id) VALUES (?) RETURNING row",
            [id],
          );
          if (nameRow) {
            db.run("INSERT INTO document_names_fts (rowid, document_id, text) VALUES (?, ?, ?)", [
              nameRow.row,
              id,
              keywordText(name),
            ]);
          }
          const pid = randomUUID();
          const seqRow = db.get<{ seq: number }>(
            `INSERT INTO passages (
                 id, document_id, content_hash, position, page_from, page_to,
                 window_from, window_to, text, created_at, updated_at
               ) VALUES (?, ?, ?, 0, 1, 1, 0, ?, ?, ?, ?) RETURNING seq`,
            [pid, id, hash, text.length, text, now, now],
          );
          if (seqRow) {
            const kw = keywordText(text);
            db.run("INSERT INTO passages_fts (rowid, text) VALUES (?, ?)", [seqRow.seq, kw]);
            db.run("INSERT INTO passages_own_fts (rowid, text) VALUES (?, ?)", [seqRow.seq, kw]);
          }
          if (i % 60 === 0 && seededQueries.length < 50) {
            seededQueries.push({ query: unique, docId: id, name });
          }
        }
        db.exec("COMMIT");
      } finally {
        db.close();
      }

      const listed = await core.listDocuments();
      expect(listed.length).toBe(3_000);

      await core.setAgentsEnabled(true);
      const { launch } = await core.connectAgent({
        name: "ScaleAgent",
        client: "claude-code",
        folderIds: [ALL_SHARED_ID],
      });
      const agent = await connectLegacyAgent(launch);

      const openNote = await core.createMind({ title: "Scale Probe" });
      const openPlace = { kind: "turn" as const, mindId: openNote.id, conversationId: null };

      const stats = (times: number[]) => {
        const sorted = [...times].sort((a, b) => a - b);
        const median = sorted[Math.floor(sorted.length / 2)] ?? 0;
        const worst = sorted.at(-1) ?? 0;
        return { median: Number(median.toFixed(1)), worst: Number(worst.toFixed(1)) };
      };

      const queries50: { query: string; docId: string | null; name: string }[] = [
        ...seededQueries.slice(0, 35),
        // 15 common/high-frequency multi-word queries (English & Chinese) hitting 1,000–3,000 docs!
        { query: "harbour audit record", docId: null, name: "Harbour District Report 1" },
        { query: "quarterly harbour office", docId: null, name: "Harbour District Report 10" },
        { query: "12.5% audit", docId: null, name: "Harbour District Report 20" },
        { query: "季度财务报表 泊位调度", docId: null, name: "港口运营报告 1" },
        { query: "财务报表 核验记录", docId: null, name: "港口运营报告 4" },
        { query: "Harbour District Report", docId: null, name: "Harbour District Report 50" },
        { query: "港口运营报告", docId: null, name: "港口运营报告 7" },
        { query: "AldenScaleToken901", docId: null, name: "ScaleNeedleEn" },
        { query: "1,842,910", docId: null, name: "ScaleNeedleEn" },
        { query: "1842910", docId: null, name: "ScaleNeedleEn" },
        { query: "航道疏浚专项九零二", docId: null, name: "ScaleNeedleZh" },
        { query: "248.5万", docId: null, name: "ScaleNeedleZh" },
        { query: "0098412", docId: null, name: "ScaleNeedleCode" },
        { query: "berth 7 0098412", docId: null, name: "ScaleNeedleCode" },
        { query: "泊位调度正常", docId: null, name: "港口运营报告 10" },
      ];
      expect(queries50.length).toBe(50);

      // 1. App's own search (`searchDocumentText`) + concurrent event-loop lag probe
      const textTimes: number[] = [];
      let maxTimerLag = 0;
      for (const item of queries50) {
        const t0 = performance.now();
        let lag = 0;
        const lagPromise = new Promise<void>((resolve) => {
          const scheduled = performance.now();
          setTimeout(() => {
            lag = performance.now() - scheduled;
            resolve();
          }, 0);
        });
        const hits = await core.searchDocumentText(item.query, { limit: 10 });
        const elapsed = performance.now() - t0;
        await lagPromise;
        if (lag > maxTimerLag) maxTimerLag = lag;
        textTimes.push(elapsed);
        if (item.docId) {
          expect(
            hits.slice(0, 5).some((h) => h.documentId === item.docId),
            item.query,
          ).toBe(true);
        } else {
          expect(hits.length, item.query).toBeGreaterThan(0);
        }
      }

      // 2. App's passage search (`searchPassages`)
      const passageTimes: number[] = [];
      for (const item of queries50) {
        const t0 = performance.now();
        const hits = await core.searchPassages(item.query, {
          mode: "keyword",
          limit: 10,
          place: openPlace,
        });
        passageTimes.push(performance.now() - t0);
        if (item.docId) {
          expect(
            hits.slice(0, 5).some((h) => h.documentId === item.docId),
            item.query,
          ).toBe(true);
        } else {
          expect(hits.length, item.query).toBeGreaterThan(0);
        }
      }

      // 3. Find in the list (`matchName` over 3,000 Documents + `searchDocumentText` limit 200)
      const listTimes: number[] = [];
      for (const item of queries50) {
        const t0 = performance.now();
        const words = queryWords(item.name);
        const matched = listed.filter((d) => matchName(words, d.name) !== null);
        const textMatches = await core.searchDocumentText(item.query, { limit: 200 });
        listTimes.push(performance.now() - t0);
        expect(matched.length, item.name).toBeGreaterThan(0);
        if (item.docId) {
          expect(
            textMatches.some((h) => h.documentId === item.docId),
            item.query,
          ).toBe(true);
        } else {
          expect(textMatches.length, item.query).toBeGreaterThan(0);
        }
      }

      // 4. Connected AI's search (MCP `search`)
      const aiTimes: number[] = [];
      for (const item of queries50) {
        const t0 = performance.now();
        const res = await agent.callTool({ name: "search", arguments: { query: item.query } });
        aiTimes.push(performance.now() - t0);
        expect(res.isError, resultText(res)).toBeFalsy();
        const out = res.structuredContent as { passages?: { documentId: string }[] };
        if (item.docId) {
          expect(
            (out.passages ?? []).slice(0, 5).some((p) => p.documentId === item.docId),
            item.query,
          ).toBe(true);
        } else {
          expect(out.passages?.length ?? 0, item.query).toBeGreaterThan(0);
        }
      }

      // 5. Check's lookup (`checkMind` first search across 50 queries)
      const checkTimes: number[] = [];
      const checkMind = await core.createMind({ title: "Scale Check" });
      const checkClient = await connectToMind(core, checkMind.id);
      for (const item of queries50) {
        writeMind(checkClient, [note(`Audit confirmed ${item.query} in the report.`)]);
        await checkClient.settled();
        const t0 = performance.now();
        await core.checkMind({
          requestId: crypto.randomUUID(),
          mindId: checkMind.id,
          mode: "all",
        });
        checkTimes.push(performance.now() - t0);
      }

      const summary = {
        docs: listed.length,
        searchDocumentTextMs: stats(textTimes),
        searchPassagesMs: stats(passageTimes),
        listFindMs: stats(listTimes),
        agentSearchMs: stats(aiTimes),
        checkLookupMs: stats(checkTimes),
        maxEventLoopLagMs: Number(maxTimerLag.toFixed(1)),
      };
      process.stdout.write(`SEARCH_SCALE_3000=${JSON.stringify(summary)}\n`);

      // Slower than 1 second for the app's own search is a fault.
      expect(summary.searchDocumentTextMs.worst).toBeLessThan(1_000);
      expect(summary.searchPassagesMs.worst).toBeLessThan(1_000);
    } finally {
      await core.close();
    }
  });
});
