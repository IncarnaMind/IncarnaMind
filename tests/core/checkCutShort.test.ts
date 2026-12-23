import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { DATABASE_FILE } from "../../src/core";
import type { OwnAiCheckEnd } from "../../src/core/api";
import { openDatabase } from "../../src/core/storage";
import { buildAgentShim, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import {
  called,
  type Given,
  LOG,
  mindIdOf,
  runner,
  supportedFrom,
  written,
} from "../helpers/ownRunShared";
import { paragraph, wordFile } from "../helpers/word";

/** Refuses every write to the data folder's database, as a full disk does; the answer frees it. */
function fillDisk(dataDir: string) {
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  const tables = db
    .all<{ name: string }>(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
         AND sql NOT LIKE 'CREATE VIRTUAL%' AND name NOT GLOB '*_fts_*' AND name NOT GLOB '*_vec_*'`,
    )
    .map(({ name }) => name);
  const triggers = tables.flatMap((table) =>
    ["INSERT", "UPDATE"].map((event) => {
      const trigger = `disk_full_${table}_${event}`;
      db.run(`CREATE TRIGGER "${trigger}" BEFORE ${event} ON "${table}"
        BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END`);
      return trigger;
    }),
  );
  return () => {
    for (const trigger of triggers) db.run(`DROP TRIGGER "${trigger}"`);
    db.close();
  };
}

const REPEATED = "See the annual return.";

/** Judges every page of the check, a line that says nothing to check among them. */
const judged = (given: Given) =>
  supportedFrom(given).map((result, at) =>
    given.sentences?.[at]?.text === REPEATED
      ? { n: result.n, verdict: "nothing to check", cites: [] }
      : result,
  );

describe("a check on the User's own AI that is cut short", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=a line that repeats and has nothing to check counts as done wherever it stands, so the check ends whole after the runs that were given sentences; fails_when=the count stops short of the total, or more runs start with nothing to judge and one that fails ends a finished check as failed.
  it("ends whole when a repeated line has nothing to check", async () => {
    const lines = [...LOG.slice(0, 6), REPEATED, ...LOG.slice(6, 40)].flatMap((line, at) =>
      at > 8 && at % 5 === 0 ? [line, REPEATED] : [line],
    );
    let empty = 0;
    const run = runner(async (agent, request) => {
      const mindId = mindIdOf(request);
      let { given } = await called(agent, "check_mind_yourself", { mindId });
      if ((given.sentences ?? []).length === 0) {
        empty += 1;
        return { kind: "failed", reason: "plan-limit" };
      }
      while ((given.sentences ?? []).length > 0) {
        given = (
          await called(agent, "report_check", { mindId, task: given.task, results: judged(given) })
        ).given;
      }
      return { kind: "finished", reply: "" };
    });
    const { core, mindId, ended, progress } = await written(run.adapter, lines);
    await core.checkWithOwnAi(mindId);
    expect((await ended())[0]).toMatchObject({ outcome: "landed", problem: null });
    expect(empty).toBe(0);
    const last = progress.at(-1);
    expect(last?.done).toBe(last?.total);
  }, 60_000);

  // protects=a check whose results can't be kept because the disk is full stops at once and says so; fails_when=it goes on asking the AI for results that can't be kept, or blames the AI's program.
  it("stops and says the disk is full", async () => {
    let reports = 0;
    const run = runner(async (agent, request) => {
      const mindId = mindIdOf(request);
      let { given } = await called(agent, "check_mind_yourself", { mindId });
      while ((given.sentences ?? []).length > 0 && !request.signal.aborted) {
        reports += 1;
        const next = await called(agent, "report_check", {
          mindId,
          task: given.task,
          results: supportedFrom(given),
        }).catch(() => null);
        if (next === null) break;
        given = next.given;
      }
      return { kind: "finished", reply: "" };
    });
    const { core, dataDir, mindId, ended, marks } = await written(run.adapter, LOG);
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    db.run(`CREATE TRIGGER disk_full BEFORE INSERT ON retained_versions
      BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END`);
    db.close();
    await core.checkWithOwnAi(mindId);
    expect((await ended())[0]).toMatchObject({ outcome: "failed", problem: "disk-full" });
    expect((await marks()).map(([, state]) => state)).not.toContain("supported");
    expect(reports).toBeLessThan(6);
  }, 60_000);

  // protects=a file's check on a full disk stops at once and says so, keeps what it had, and goes on with the rest when there is space; fails_when=the disk isn't named, the results before it are lost, or they are asked again.
  it("stops a file's check on a full disk and goes on with the rest", async () => {
    let free: (() => void) | null = null;
    const asked: string[] = [];
    const kept: string[] = [];
    let refused = 0;
    let dataDir = "";
    const run = runner(async (agent, request) => {
      const mindId = mindIdOf(request);
      let { given } = await called(agent, "check_mind_yourself", { mindId });
      while ((given.sentences ?? []).length > 0 && !request.signal.aborted) {
        const texts = (given.sentences ?? []).map(({ text }) => text);
        asked.push(...texts);
        if (kept.length > 0 && refused === 0) free = fillDisk(dataDir);
        const next = await called(agent, "report_check", {
          mindId,
          task: given.task,
          results: (given.sentences ?? []).map(({ n }) => ({ n, verdict: "not found", cites: [] })),
        });
        if (next.refused) {
          refused += 1;
          if (refused > 5) break;
          continue;
        }
        kept.push(...texts);
        given = next.given;
      }
      return { kind: "finished", reply: "" };
    });
    const started = await startAgentsCore(
      checkingModel({}, []),
      { ownAi: run.adapter },
      { modelSetUp: false },
    );
    const { core } = started;
    dataDir = started.dataDir;
    const sources = await createSourceFolder();
    const filler = "The office wrote the reading into the ledger the same evening. ".repeat(20);
    const files = await addAndProcess(core, [
      await writeSourceFile(
        sources,
        "Report.docx",
        wordFile({
          body: Array.from({ length: 60 }, (_, at) =>
            paragraph(`Terminal T${at + 1} handled ${10_000 + at * 37} tons.`),
          ).join(""),
        }),
      ),
      await writeSourceFile(sources, "Ledger.md", `# Ledger\n\n${filler}\n`),
    ]);
    const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
    for (const each of files) await core.assignDocumentGroup(each.id, folder.id);
    await core.setAgentsEnabled(true);
    await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: false,
    });
    const ends: OwnAiCheckEnd[] = [];
    core.on("agents.ownCheck", (end) => ends.push(end));
    const check = async () => {
      const before = ends.length;
      await core.checkItem({ item: { kind: "file", documentId: files[0]?.id ?? "" } });
      await expect.poll(() => ends.length, { timeout: 30_000 }).toBe(before + 1);
      return ends.at(-1);
    };
    expect(await check()).toMatchObject({ outcome: "failed", problem: "disk-full" });
    expect(refused).toBeLessThan(3);
    (free as (() => void) | null)?.();
    refused = 1;
    const before = [...kept];
    asked.length = 0;
    expect(await check()).toMatchObject({ outcome: "landed", problem: null });
    expect(before.length).toBeGreaterThan(0);
    expect(asked.filter((text) => before.includes(text))).toEqual([]);
    expect(new Set([...before, ...asked]).size).toBe(60);
  }, 60_000);
});
