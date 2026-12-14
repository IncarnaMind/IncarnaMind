import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildDisagreeRankFixture } from "../../eval/ownAiLive/checkDisagreeRank";
import { DATABASE_FILE } from "../../src/core";
import {
  CHECK_PASSAGE_SEARCH_PARAMETERS,
  selectSearchedCheckPassages,
} from "../../src/core/agents/diversePassages";
import { checkKeywordSearch } from "../../src/core/documents/checkSearch";
import { keywordTerms } from "../../src/core/documents/keywords";
import {
  distinctPassages,
  fuseRankingScores,
  HYBRID_CANDIDATES,
  keywordSearch,
  passagesInWindow,
  windowedPassagesBySeq,
} from "../../src/core/documents/search";
import { searchDocumentsTool } from "../../src/core/documents/searchTool";
import { openDatabase } from "../../src/core/storage";
import { startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";

type Db = ReturnType<typeof openDatabase>;

async function shownFor(
  db: Db,
  fn: (db: Db, q: string, limit: number, ids?: readonly string[]) => number[],
  query: string,
  ids: readonly string[],
) {
  const listed = Math.max(CHECK_PASSAGE_SEARCH_PARAMETERS.candidates ?? 30, HYBRID_CANDIDATES);
  const kw = fn(db, query, listed, ids);
  const lists = distinctPassages(db, [kw, []]);
  const fused = fuseRankingScores(lists, CHECK_PASSAGE_SEARCH_PARAMETERS.candidates ?? 30);
  const scores = new Map(fused.map((h) => [h.seq, h.score]));
  const cands = windowedPassagesBySeq(
    db,
    fused.map((h) => h.seq),
  ).map((p) => ({ ...p, score: scores.get(p.seq) ?? 0 }));
  const tool = await searchDocumentsTool(
    {
      candidates: async () => cands,
      rerankCandidates: async () => cands,
      window: (id, w) => passagesInWindow(db, id, w),
    },
    query,
    { documentIds: ids, parameters: CHECK_PASSAGE_SEARCH_PARAMETERS },
  );
  return selectSearchedCheckPassages(tool, new Set(ids), keywordTerms(query));
}

describe("check-disagree-rank live fixture (#4346)", () => {
  it("gives 6 head-drops-rival, 6 both-show-rival, and 1 s255 .xlsx target-drop sentence (EN and ZH)", async () => {
    const fixture = buildDisagreeRankFixture();
    expect(fixture.cases).toHaveLength(13);
    expect(fixture.cases.filter((c) => c.group === "head-drops-rival")).toHaveLength(6);
    expect(fixture.cases.filter((c) => c.group === "both-show-rival")).toHaveLength(6);
    expect(fixture.cases.filter((c) => c.group === "head-drops-target")).toHaveLength(1);

    const { core, dataDir } = await startAgentsCore(
      checkingModel({}, []),
      {},
      { modelSetUp: false },
    );
    const sources = await createSourceFolder();
    const paths: string[] = [];
    for (const doc of fixture.documents) {
      paths.push(await writeSourceFile(sources, `folder/${doc.filename}`, doc.content));
    }
    const unrelPaths: string[] = [];
    for (const doc of fixture.unrelatedDocuments) {
      unrelPaths.push(await writeSourceFile(sources, `unrelated/${doc.filename}`, doc.content));
    }
    const added = await addAndProcess(core, paths, 180_000);
    const addedUnrel = await addAndProcess(core, unrelPaths, 180_000);
    expect(added.every((d) => d.status === "ready")).toBe(true);
    expect(addedUnrel.every((d) => d.status === "ready")).toBe(true);
    const ids = added.map((d) => d.id);

    const db = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      for (const c of fixture.cases) {
        const mainShown = await shownFor(db, keywordSearch, c.sentence, ids);
        const headShown = await shownFor(db, checkKeywordSearch, c.sentence, ids);
        const mainHasTarget = mainShown.some((p) => p.text.includes(c.targetNeedle));
        const headHasTarget = headShown.some((p) => p.text.includes(c.targetNeedle));

        if (c.group === "head-drops-target") {
          expect(mainHasTarget, `${c.id}: main must show ${c.targetDoc}`).toBe(true);
          expect(headHasTarget, `${c.id}: head must drop ${c.targetDoc} past rank 3`).toBe(false);
          continue;
        }

        const rivalNeedle = c.rivalNeedle ?? "";
        const mainHasRival = mainShown.some((p) => p.text.includes(rivalNeedle));
        const headHasRival = headShown.some((p) => p.text.includes(rivalNeedle));

        expect(headHasTarget, `${c.id}: head must show Final-Account target`).toBe(true);
        expect(mainHasRival, `${c.id}: main must show Rival-Note`).toBe(true);
        if (c.group === "head-drops-rival") {
          expect(headHasRival, `${c.id}: head must drop Rival-Note`).toBe(false);
        } else {
          expect(headHasRival, `${c.id}: head must also show Rival-Note`).toBe(true);
        }
      }
    } finally {
      db.close();
    }
  }, 180_000);

  it("runs cleanly through eval/ownAiLive/profile.ts in --dry-run mode", () => {
    const work = mkdtempSync(join(tmpdir(), "im-disagree-rank-dry-"));
    try {
      const outPath = join(work, "report.md");
      execFileSync(
        process.execPath,
        [
          "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
          "--import",
          "./eval/ownAiLive/tsLoader.mjs",
          "eval/ownAiLive/profile.ts",
          "--program",
          "claude-code",
          "--shapes",
          "check-disagree-rank",
          "--dry-run",
          "--data-dir",
          join(work, "data"),
          "--out",
          outPath,
        ],
        { cwd: process.cwd(), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
      );
      const report = JSON.parse(readFileSync(join(work, "report.json"), "utf8")) as {
        cases: { id: string; actualMark: string }[];
        errors: string[];
      };
      expect(report.errors).toEqual([]);
      expect(report.cases).toHaveLength(13);
      expect(report.cases.every((c) => c.actualMark !== "unmarked")).toBe(true);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }, 120_000);
});
