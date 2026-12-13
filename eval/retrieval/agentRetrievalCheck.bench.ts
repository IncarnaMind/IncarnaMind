/**
 * Evaluates the repository's retrieval sets (`eval/retrieval/questions.json` and
 * `eval/retrieval/formats.json`) through the outside agent's MCP `search` Tool (#3989),
 * measuring three readings (own query page 1; own query following `more` to 3 pages; and
 * with the translated second query) plus the per-question Document rank.
 *
 * Run:
 *   npx vitest run --config eval/retrieval/vitest.largeLibrary.config.ts eval/retrieval/agentRetrievalCheck.bench.ts
 */
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "vitest";
import { ALL_SHARED_ID } from "../../src/core";
import { createFakeEmbedder } from "../../src/core/embedding/fake";
import { findQuote } from "../../src/shared/quoteMatch";
import { legacyAgentClient } from "../../tests/helpers/agentClients";
import { buildAgentShim } from "../../tests/helpers/agents";
import { EVALUATION_SET, FORMATS_SET, isGating, loadEvaluationSet } from "../lib/evaluationSet";
import { openLibrary } from "../lib/library";

interface AgentSearchPassage {
  passageId: string;
  documentId: string;
  document: string;
  text: string;
}

interface AgentSearchResponse {
  note?: string;
  passages: AgentSearchPassage[];
  page: number;
  more: boolean;
  matched?: { passages: number; documents: number };
  unmatched?: string[];
}

interface QuestionResult {
  id: string;
  gating: boolean;
  crossLingual: boolean;
  paraphrase: boolean;
  expectedDocKey: string;
  /** 1-based Document rank across pages (up to 20 pages), null if never found. */
  docRank: number | null;
  hitPage1: boolean;
  hitMore3: boolean;
  hitTranslatedPage1: boolean;
  hitTranslatedMore3: boolean;
  page1More: boolean;
  page1Note: string | null;
}

interface SetReport {
  set: string;
  total: number;
  gatingTotal: number;
  page1Hits: number;
  more3Hits: number;
  translatedPage1Hits: number;
  translatedMore3Hits: number;
  gatingPage1Hits: number;
  gatingMore3Hits: number;
  questions: QuestionResult[];
}

const root = fileURLToPath(new URL("../..", import.meta.url));
const MAX_FOLLOW_PAGES = 3;
const MAX_RANK_PAGES = 20;

function parseSearch(raw: unknown): AgentSearchResponse {
  const structured = (raw as { structuredContent?: AgentSearchResponse }).structuredContent;
  if (structured) return structured;
  const content = (raw as { content?: { type?: string; text?: string }[] }).content ?? [];
  const text = content.map((p) => (p.type === "text" ? (p.text ?? "") : "")).join("");
  return JSON.parse(text) as AgentSearchResponse;
}

async function runSet(setPath: string): Promise<SetReport> {
  const set = loadEvaluationSet(root, setPath);
  const shimPath = await buildAgentShim();
  const socketPath = join(
    tmpdir(),
    `im-ret-${process.pid}-${Date.now()}-${setPath.includes("formats") ? "f" : "q"}.sock`,
  );
  const library = await openLibrary({
    name: `agent-ret-${setPath.includes("formats") ? "formats" : "questions"}`,
    embedder: createFakeEmbedder(),
    embeddings: false,
    documents: set.documents,
    agents: {
      socketPath,
      launcher: { command: process.execPath, args: [shimPath] },
      version: "0.0.0-bench",
    },
    keep: false,
    log: () => {},
    allowUnprocessed: setPath.includes("formats"),
  });

  try {
    await library.core.setAgentsEnabled(true);
    const { launch } = await library.core.connectAgent({
      name: "Bench Agent",
      client: "claude-code",
      folderIds: [ALL_SHARED_ID],
    });
    const client = await legacyAgentClient(launch);
    try {
      const docIds = new Map([...library.documents].map(([k, doc]) => [k, doc.id]));
      const searchPage = async (query: string, page: number) =>
        parseSearch(await client.callTool({ name: "search", arguments: { query, page } }));

      const hasHit = (
        passages: readonly AgentSearchPassage[],
        expectedDocId: string,
        pages: readonly [number, number],
        quote: string,
      ): boolean => {
        for (const p of passages) {
          if (p.documentId !== expectedDocId) continue;
          const pPages = library.passagePages(p.passageId);
          const coversPages = pPages !== null && pPages[0] <= pages[0] && pPages[1] >= pages[1];
          if (coversPages && findQuote(p.text, quote) !== null) return true;
        }
        return false;
      };

      const searchQuery = async (
        query: string,
        expectedDocId: string,
        pages: readonly [number, number],
        quote: string,
        findFullRank: boolean,
      ) => {
        const first = await searchPage(query, 1);
        const hit1 = hasHit(first.passages, expectedDocId, pages, quote);
        let hit3 = hit1;
        const seenDocs: string[] = [];
        const recordDocs = (res: AgentSearchResponse) => {
          for (const p of res.passages) {
            if (seenDocs.at(-1) !== p.documentId && !seenDocs.includes(p.documentId)) {
              seenDocs.push(p.documentId);
            }
          }
        };
        recordDocs(first);
        let following = first.more;
        for (let page = 2; page <= (findFullRank ? MAX_RANK_PAGES : MAX_FOLLOW_PAGES); page += 1) {
          const needFollow = page <= MAX_FOLLOW_PAGES && following;
          const needRank = findFullRank && !seenDocs.includes(expectedDocId);
          if (!needFollow && !needRank) break;
          const next = await searchPage(query, page);
          if (next.passages.length === 0) break;
          recordDocs(next);
          if (needFollow) {
            if (hasHit(next.passages, expectedDocId, pages, quote)) hit3 = true;
            following = next.more;
          }
          if (!next.more && !needRank) break;
        }
        const rankIdx = seenDocs.indexOf(expectedDocId);
        return {
          hit1,
          hit3,
          docRank: rankIdx >= 0 ? rankIdx + 1 : null,
          page1More: first.more,
          page1Note: first.note ?? null,
        };
      };

      const results: QuestionResult[] = [];
      for (const q of set.questions) {
        const expectedDocId = docIds.get(q.expected.document);
        if (!expectedDocId) continue;
        const own = await searchQuery(
          q.question,
          expectedDocId,
          q.expected.pages,
          q.expected.quote,
          true,
        );
        let trHit1 = own.hit1;
        let trHit3 = own.hit3;
        if (q.translatedQuery && (!trHit1 || !trHit3)) {
          const tr = await searchQuery(
            q.translatedQuery,
            expectedDocId,
            q.expected.pages,
            q.expected.quote,
            false,
          );
          if (tr.hit1) trHit1 = true;
          if (tr.hit3) trHit3 = true;
        }
        results.push({
          id: q.id,
          gating: isGating(q),
          crossLingual: q.crossLingual,
          paraphrase: q.paraphrase === true,
          expectedDocKey: q.expected.document,
          docRank: own.docRank,
          hitPage1: own.hit1,
          hitMore3: own.hit3,
          hitTranslatedPage1: trHit1,
          hitTranslatedMore3: trHit3,
          page1More: own.page1More,
          page1Note: own.page1Note,
        });
      }

      const gatingRows = results.filter((r) => r.gating);
      return {
        set: setPath,
        total: results.length,
        gatingTotal: gatingRows.length,
        page1Hits: results.filter((r) => r.hitPage1).length,
        more3Hits: results.filter((r) => r.hitMore3).length,
        translatedPage1Hits: results.filter((r) => r.hitTranslatedPage1).length,
        translatedMore3Hits: results.filter((r) => r.hitTranslatedMore3).length,
        gatingPage1Hits: gatingRows.filter((r) => r.hitPage1).length,
        gatingMore3Hits: gatingRows.filter((r) => r.hitMore3).length,
        questions: results,
      };
    } finally {
      await client.close();
    }
  } finally {
    await library.close();
  }
}

test("agent MCP search retrieval check on questions.json and formats.json (#3989)", async () => {
  const reports = [await runSet(EVALUATION_SET), await runSet(FORMATS_SET)];
  for (const r of reports) {
    console.log(
      `${r.set}: own-p1 ${r.page1Hits}/${r.total} (gating ${r.gatingPage1Hits}/${r.gatingTotal}) | own-more3 ${r.more3Hits}/${r.total} (gating ${r.gatingMore3Hits}/${r.gatingTotal}) | translated-p1 ${r.translatedPage1Hits}/${r.total} | translated-more3 ${r.translatedMore3Hits}/${r.total}`,
    );
  }
  const outPath = process.env.INCARNAMIND_BENCH_OUT;
  if (outPath) {
    const abs = outPath.startsWith("/") ? outPath : join(process.cwd(), outPath);
    writeFileSync(abs, JSON.stringify(reports, null, 2));
    console.log(`Wrote ${abs}`);
  }
});
