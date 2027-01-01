/**
 * A long check on the User's own AI in the background (#4232): each part of it takes what the
 * program keeps whole of one result, and it goes on for as long as it finds something new.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { partBoundFor, RESULT_BYTES } from "../../src/core/agents/hostResultLimits";
import type { OwnAiCheckEnd } from "../../src/core/api";
import { buildAgentShim, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { WorkbookBuilder } from "../helpers/financeWorkbooks";
import { noteCheckView } from "../helpers/noteCheckView";
import {
  type Agent,
  called,
  type Given,
  LOG,
  mindIdOf,
  pagedRulesRunner,
  type RunRequest,
  runner,
  supportedFrom,
  written,
} from "../helpers/ownRunShared";
import { paragraph, wordFile } from "../helpers/word";

const LIMIT = 3_000;
const TIMED_OUT = expect.objectContaining({ outcome: "failed", problem: "no-new-results" });

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const over = (request: RunRequest) =>
  new Promise<void>((resolve) => {
    if (request.signal.aborted) resolve();
    request.signal.addEventListener("abort", () => resolve(), { once: true });
  });

const report = (agent: Agent, mindId: string, given: Given, only: (at: number) => boolean) =>
  called(agent, "report_check", {
    mindId,
    task: given.task,
    results: supportedFrom(given).filter((_, at) => only(at)),
  });

beforeAll(async () => {
  await buildAgentShim();
}, 120_000);

describe("the clock of a check in the background (#4232)", () => {
  // protects=a check that keeps finding something new goes on past its limit to the end; fails_when=the limit counts from the start, and a long check that is getting on is stopped
  it("goes on past its limit while results come", async () => {
    let took = 0;
    const run = runner(async (agent, request) => {
      const mindId = mindIdOf(request);
      const began = Date.now();
      const pages = [(await called(agent, "check_mind_yourself", { mindId })).given];
      for (const page of pages) {
        for (let at = 0; at < (page.sentences ?? []).length; at += 1) {
          await pause(LIMIT / 6);
          pages.push((await report(agent, mindId, page, (each) => each === at)).given);
        }
      }
      took = Date.now() - began;
      return { kind: "finished", reply: "" };
    });
    const { core, mindId, ended } = await written(run.adapter, LOG.slice(0, 10), {
      overrides: { ownAiCheckMs: LIMIT },
    });

    await core.checkWithOwnAi(mindId);
    expect(await ended()).toEqual([expect.objectContaining({ outcome: "landed", problem: null })]);
    expect(took).toBeGreaterThan(LIMIT);
    expect((await noteCheckView(core, mindId)).button).toMatchObject({ kind: "checked" });
  }, 60_000);

  // protects=a check that goes silent stops its limit after its last result, not after its start, and says so; fails_when=time spent before the last result counts, or a silent check never ends
  it("stops its limit after the last result", async () => {
    let silent = 0;
    const run = runner(async (agent, request) => {
      const mindId = mindIdOf(request);
      const { given } = await called(agent, "check_mind_yourself", { mindId });
      await pause(LIMIT / 2);
      await report(agent, mindId, given, () => true);
      const last = Date.now();
      await over(request);
      silent = Date.now() - last;
      return { kind: "failed", reason: "other" };
    });
    const { core, mindId, ended } = await written(run.adapter, LOG.slice(0, 10), {
      overrides: { ownAiCheckMs: LIMIT },
    });

    await core.checkWithOwnAi(mindId);
    expect(await ended()).toEqual([TIMED_OUT]);
    expect(silent).toBeGreaterThan(LIMIT * 0.9);
    expect((await noteCheckView(core, mindId)).marks).toHaveLength(3);
  }, 60_000);

  // protects=a program going round in circles, reporting the same sentences again, a task it was never given and drawing without a result, doesn't keep the check going; fails_when=any call, or a result already given, starts the 15 minutes again
  it("isn't kept going by repeated or refused reports, or calls with no result", async () => {
    let rounds = 0;
    const run = runner(async (agent, request) => {
      const mindId = mindIdOf(request);
      const { given } = await called(agent, "check_mind_yourself", { mindId });
      await report(agent, mindId, given, () => true);
      const stop = over(request).then(() => true);
      while (!(await Promise.race([stop, pause(LIMIT / 10).then(() => false)]))) {
        await report(agent, mindId, given, () => true);
        await report(agent, mindId, { ...given, task: "never-given" }, () => true);
        await called(agent, "check_mind_yourself", { mindId });
        rounds += 1;
      }
      return { kind: "failed", reason: "other" };
    });
    const { core, mindId, ended } = await written(run.adapter, LOG.slice(0, 10), {
      overrides: { ownAiCheckMs: LIMIT },
    });

    await core.checkWithOwnAi(mindId);
    expect(await ended()).toEqual([TIMED_OUT]);
    expect(rounds).toBeGreaterThan(2);
    expect((await noteCheckView(core, mindId)).marks).toHaveLength(3);
  }, 60_000);
});

const ROWS = 40;
const FIGURES = Array.from({ length: ROWS }, (_, at) => `${10_000 + at * 37}`);
const FILLER = "The harbour office wrote the reading into the ledger the same evening. ".repeat(20);
const LEDGER = FIGURES.map(
  (figure, at) => `## Terminal T${at + 1}\n\nTerminal T${at + 1} handled ${figure} tons. ${FILLER}`,
).join("\n\n");

const workbook = () => {
  const book = new WorkbookBuilder();
  const sheet = book.sheet("Cargo").text("A1", "Terminal").text("B1", "Tons handled");
  FIGURES.forEach((figure, at) => {
    sheet.text(`A${at + 2}`, `Terminal T${at + 1}`).number(`B${at + 2}`, Number(figure));
  });
  return book.xlsx();
};
const word = () =>
  wordFile({
    body: FIGURES.map((figure, at) =>
      paragraph(`Terminal T${at + 1} handled ${figure} tons.`),
    ).join(""),
  });

interface Part extends Given {
  sentences?: { n: number; text: string; cell?: string }[];
}

/** `file` checked by `client`, whose runs report `reports` parts each and then go silent. */
async function fileCheck(
  file: { name: string; bytes: Uint8Array },
  client: "claude-code" | "codex" | "opencode" | "qwen-code",
  reports: () => number = () => Number.POSITIVE_INFINITY,
  checkMs = LIMIT,
) {
  const parts: { bytes: number; asked: string[] }[] = [];
  const judged: string[] = [];
  const run = pagedRulesRunner(async (agent, request) => {
    const mindId = mindIdOf(request);
    let call = await called(agent, "check_mind_yourself", { mindId });
    for (let left = reports(); ; left -= 1) {
      const given = call.given as Part;
      if (!given.task || (given.sentences ?? []).length === 0) break;
      const asked = (given.sentences ?? []).map((each) => each.cell ?? each.text);
      parts.push({ bytes: call.bytes, asked });
      if (left <= 0) {
        await over(request);
        return { kind: "failed", reason: "other" };
      }
      call = await called(agent, "report_check", {
        mindId,
        task: given.task,
        results: (given.sentences ?? []).map(({ n }) => ({ n, verdict: "not found", cites: [] })),
      });
      if (!call.refused) judged.push(...asked);
    }
    return { kind: "finished", reply: "" };
  });
  const { core } = await startAgentsCore(
    checkingModel({}, []),
    { ownAi: run.adapter, ownAiCheckMs: checkMs },
    { modelSetUp: false },
  );
  const sources = await createSourceFolder();
  const documents = await addAndProcess(core, [
    await writeSourceFile(sources, file.name, file.bytes),
    await writeSourceFile(sources, "Ledger.md", `# Ledger\n\n${LEDGER}\n`),
  ]);
  const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
  for (const each of documents) await core.assignDocumentGroup(each.id, folder.id);
  await core.setAgentsEnabled(true);
  await core.connectAgent({ name: "The User's AI", client, folderIds: [folder.id], propose: true });
  const ends: OwnAiCheckEnd[] = [];
  core.on("agents.ownCheck", (end) => ends.push(end));
  const check = async () => {
    const before = ends.length;
    const documentId = documents[0]?.id ?? "";
    const start = await core.checkItem({ item: { kind: "file", documentId } });
    expect(start.kind).toBe("own-ai");
    await expect.poll(() => ends.length, { timeout: 30_000 }).toBe(before + 1);
    return ends.at(-1);
  };
  return { parts, judged, check };
}

describe("a long file checked in the background (#4232)", () => {
  // protects=a part of a background check takes what its program keeps whole of one result, so a workbook takes fewer parts, while Codex, whose exec cuts a longer result with no word (#3948), and a program with no known limit keep 32,000 bytes; fails_when=every program is held to the smallest bound, or one is given more than it keeps
  it("fills a part to what the program keeps", async () => {
    const file = { name: "Cargo.xlsx", bytes: workbook() };
    const largest = async (client: "claude-code" | "codex" | "opencode" | "qwen-code") => {
      const { parts, check } = await fileCheck(file, client, undefined, 60_000);
      expect(await check()).toMatchObject({ outcome: "landed", problem: null });
      const bytes = Math.max(...parts.map((part) => part.bytes));
      expect(bytes).toBeLessThanOrEqual(partBoundFor(client).bytes);
      return { bytes, parts: parts.length };
    };
    const [claude, opencode, codex, qwen] = await Promise.all([
      largest("claude-code"),
      largest("opencode"),
      largest("codex"),
      largest("qwen-code"),
    ]);
    expect(claude.bytes).toBeGreaterThan(RESULT_BYTES);
    expect(opencode.bytes).toBeGreaterThan(RESULT_BYTES);
    expect(codex.bytes).toBeLessThanOrEqual(RESULT_BYTES);
    expect(qwen.bytes).toBeLessThanOrEqual(RESULT_BYTES);
    expect(claude.parts).toBeLessThan(codex.parts);
  }, 120_000);

  // protects=a check stopped by its clock keeps every result so far, and Check again asks only what has none, in a workbook and a Word file alike; fails_when=a stop loses results, or a second check asks what the first one judged
  it.each([
    ["a workbook", { name: "Cargo.xlsx", bytes: workbook() }],
    ["a Word file", { name: "Cargo.docx", bytes: word() }],
  ])(
    "keeps what it judged of %s, and asks only the rest again",
    async (_, file) => {
      let reports = 1;
      const first = await fileCheck(file, "claude-code", () => reports);
      const { parts, check } = first;
      expect(await check()).toEqual(TIMED_OUT);
      const judged = [...first.judged];
      const all = new Set(parts.flatMap((part) => part.asked));
      expect(judged.length).toBeGreaterThan(0);

      parts.length = 0;
      reports = Number.POSITIVE_INFINITY;
      expect((await check())?.outcome).toBe("landed");
      const asked = parts.flatMap((part) => part.asked);
      expect(new Set(asked).size).toBe(asked.length);
      expect(judged.filter((each) => asked.includes(each))).toEqual([]);
      for (const each of all) expect(judged.includes(each) || asked.includes(each)).toBe(true);
    },
    120_000,
  );
});
