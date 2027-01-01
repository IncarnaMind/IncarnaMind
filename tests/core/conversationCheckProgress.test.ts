/**
 * Note-conversation Check progress, one-page-at-a-time guard, 10-sentence prose cap, and `only`
 * narrowing (#4036).
 */
import { readdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { OwnAiRunner } from "../../src/core/adapters";
import { CONVERSATION_CHECK_PAGE_SENTENCES } from "../../src/core/agents/access";
import { DEFAULT_CHECK_FIRST_DRAW } from "../../src/core/agents/checkFirstDraw";
import type { NoteConversationClientId } from "../../src/core/agents/clients";
import { ANTIGRAVITY_RESULT_BYTES } from "../../src/core/agents/hostResultLimits";
import type { AgentLaunch, NoteRequestStart, NoteTurnEvent } from "../../src/core/api";
import { createCanvasFiles } from "../../src/main/canvasFiles";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { drawPastRuleParts } from "../helpers/checkRuleParts";
import { checkingModel } from "../helpers/checks";
import { fileCitation, filesFolderOf, ownAiWithFiles } from "../helpers/conversationFilesOn";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { columnLetters, WorkbookBuilder } from "../helpers/financeWorkbooks";
import { connectToMind } from "../helpers/mindClient";
import { editMind, note, readMind, writeMind } from "../helpers/minds";
import { noteCheckView } from "../helpers/noteCheckView";
import { called } from "../helpers/ownRunShared";

type Agent = Awaited<ReturnType<typeof connectLegacyAgent>>;
type RunRequest = Parameters<OwnAiRunner["run"]>[0];
type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;

const requestOfAgent = new WeakMap<Agent, RunRequest>();

interface DrawnSentence {
  n: number;
  text: string;
  cell?: string;
}

interface DrawnTaskResult {
  task: string;
  how?: string;
  more?: string;
  left?: number;
  sheets?: string[];
  sheetsNext?: number;
  sentences: DrawnSentence[];
}

interface ReportResult {
  marked: number;
  task?: string;
  how?: string;
  next?: string | null;
  left?: number;
  sheets?: string[];
  sheetsNext?: number;
  sentences?: DrawnSentence[];
}

const structured = <T>(result: Awaited<ReturnType<Agent["callTool"]>>): T =>
  (result as { structuredContent?: T }).structuredContent as T;

const sentenceEn = (i: number): string =>
  `Harbour crossing ${i} carried ${10_000 + i} passengers in 2025.`;

const sentenceZh = (i: number): string => `港口航线第${i}班在2025年运送了${10_000 + i}名乘客。`;

const convOf = (start: NoteRequestStart): string => {
  if (start.kind !== "started") throw new Error(`Expected started, got ${start.kind}`);
  return start.conversationId;
};

function gate() {
  let reach = () => {};
  let release = () => {};
  const at = new Promise<void>((resolve) => {
    reach = resolve;
  });
  const shut = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { at, shut, reached: reach, open: release };
}

function makeRunner(act: (agent: Agent, request: RunRequest) => Promise<RunEnd>) {
  let failure: unknown = null;
  const adapter: OwnAiRunner = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: (c) => c === "claude-code",
    async purge() {
      return true;
    },
    async run(request) {
      request.started?.();
      const agent = await connectLegacyAgent(request.server as AgentLaunch);
      requestOfAgent.set(agent, request);
      try {
        return await act(agent, request);
      } catch (error) {
        failure = error;
        throw error;
      } finally {
        await agent.close();
      }
    },
  };
  return { adapter, failure: () => failure };
}

async function sendAllSupported(
  agent: Agent,
  mindId: string,
  task: string,
  sentences: readonly DrawnSentence[],
) {
  const req = requestOfAgent.get(agent);
  const folder = req ? filesFolderOf(req) : null;
  if (!folder) throw new Error("Expected conversation files folder");
  const results = [];
  for (const s of sentences) {
    const cited = await fileCitation(folder, s.text);
    if (!cited) throw new Error(`No file citation found for: ${s.text}`);
    results.push({ n: s.n, verdict: "supported", cites: [cited] });
  }
  return agent.callTool({ name: "report_check", arguments: { mindId, task, results } });
}

async function reportAllSupported(
  agent: Agent,
  mindId: string,
  task: string,
  sentences: readonly DrawnSentence[],
): Promise<ReportResult> {
  const reported = await sendAllSupported(agent, mindId, task, sentences);
  if ((reported as { isError?: boolean }).isError) {
    throw new Error(`report_check failed: ${JSON.stringify(reported)}`);
  }
  return structured<ReportResult>(reported);
}

async function setupNote(
  adapter: OwnAiRunner,
  options: {
    sentences: readonly string[];
    client?: NoteConversationClientId;
    language?: "en" | "zh-CN";
    docName?: string;
    docBody?: string;
  },
) {
  const client = options.client ?? "claude-code";
  const filesAdapters = await ownAiWithFiles(adapter, true);
  const { core } = await startAgentsCore(
    checkingModel({}, []),
    { ...filesAdapters },
    { modelSetUp: false },
  );
  if (options.language) await core.updateSettings({ user: { language: options.language } });
  const folder = await core.createLibraryGroup({ name: "Harbour", description: "Reports." });
  const sources = await createSourceFolder();
  const docName = options.docName ?? "Harbour-Report.md";
  const docBody = options.docBody ?? `# Harbour Report\n\n${options.sentences.join("\n\n")}\n`;
  const [doc] = await addAndProcess(core, [await writeSourceFile(sources, docName, docBody)]);
  if (!doc) throw new Error("Expected indexed Document");
  await core.assignDocumentGroup(doc.id, folder.id);
  await core.setAgentsEnabled(true);
  const connected = await core.connectAgent({
    name: client,
    client,
    folderIds: [folder.id],
    propose: true,
  });
  const mind = await core.createMind({ title: "Harbour crossings", folderId: folder.id });
  const mindClient = await connectToMind(core, mind.id);
  writeMind(
    mindClient,
    options.sentences.map((s) => note(s)),
  );
  await mindClient.settled();
  const doneTurns: NoteTurnEvent[] = [];
  const offTurn = core.on("agents.noteTurn", (ev) => {
    if (ev.state !== "working") doneTurns.push(ev);
  });
  const offConsent = core.on("consent.requested", (req) => {
    void core.respondToConsent(req.requestId, true);
  });
  const ended = async (n: number, timeout = 30_000) => {
    await expect.poll(() => doneTurns.length, { timeout }).toBeGreaterThanOrEqual(n);
    return doneTurns[n - 1];
  };
  const counts = async () => {
    await mindClient.settled();
    const view = await noteCheckView(core, mind.id);
    try {
      return {
        supported: view.health.supported,
        notChecked: view.state?.notChecked ?? 0,
        wholeCheck: view.wholeCheck,
      };
    } finally {
      view.client.doc.destroy();
    }
  };
  return {
    core,
    folderId: folder.id,
    mindId: mind.id,
    mindClient,
    pairingId: connected.pairing.id,
    ended,
    counts,
    cleanup: () => {
      offTurn();
      offConsent();
      mindClient.doc.destroy();
      core.close();
    },
  };
}

describe("Note-conversation Check progress, one-page-at-a-time, and only (#4036)", () => {
  // protects=30 sentences asked in loose words (English and Chinese, on Claude Code and Antigravity) draw 3 then <=10 per page, land marks before the next page is given, and check every sentence exactly once; fails_when=all 30 come in one page or marks wait until the end
  it.each([
    {
      label: "English on Claude Code",
      client: "claude-code" as const,
      language: "en" as const,
      words: "Can you go through this note and tell me which of these numbers are wrong?",
      sentences: Array.from({ length: 30 }, (_, i) => sentenceEn(i + 1)),
    },
    {
      label: "Chinese on Antigravity",
      client: "antigravity" as const,
      language: "zh-CN" as const,
      words: "这篇笔记里的数字有没有写错的？帮我一条条对一下原文。",
      sentences: Array.from({ length: 30 }, (_, i) => sentenceZh(i + 1)),
    },
  ])(
    "checks 30 sentences asked in loose words in small pages with incremental marks ($label)",
    async ({ client, language, words, sentences }) => {
      const pageSizes: number[] = [];
      const marksBeforeNextPage: number[] = [];
      const seenTexts: string[] = [];
      let countsFn: (() => Promise<{ supported: number; notChecked: number }>) | null = null;

      const run = makeRunner(async (agent, request) => {
        const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
        const { page: first } = await drawPastRuleParts(async (task) =>
          structured<DrawnTaskResult>(
            await agent.callTool({
              name: "check_mind_yourself",
              arguments: { mindId, ...(task && { task }) },
            }),
          ),
        );
        let task = first.task;
        let current = first.sentences;
        while (current.length > 0) {
          pageSizes.push(current.length);
          for (const s of current) seenTexts.push(s.text);
          const next = await reportAllSupported(agent, mindId, task, current);
          if (countsFn) marksBeforeNextPage.push((await countsFn()).supported);
          task = next.task ?? "";
          current = next.sentences ?? [];
        }
        return { kind: "finished", reply: "Checked all 30 sentences." };
      });

      const ctx = await setupNote(run.adapter, { sentences, client, language });
      countsFn = ctx.counts;
      try {
        await ctx.core.askInNote({
          mindId: ctx.mindId,
          pairingId: ctx.pairingId,
          words,
        });
        const end = await ctx.ended(1, 60_000);
        expect(run.failure()).toBeNull();
        expect(end?.state).toBe("landed");
        expect(pageSizes[0]).toBe(DEFAULT_CHECK_FIRST_DRAW);
        expect(
          pageSizes.slice(1).every((n) => n > 0 && n <= CONVERSATION_CHECK_PAGE_SENTENCES),
        ).toBe(true);
        expect(pageSizes.reduce((a, b) => a + b, 0)).toBe(30);
        let running = 0;
        const expectedRunning = pageSizes.map((n) => {
          running += n;
          return running;
        });
        expect(marksBeforeNextPage).toEqual(expectedRunning);
        expect(seenTexts).toHaveLength(30);
        expect(new Set(seenTexts).size).toBe(30);
        const final = await ctx.counts();
        expect(final.supported).toBe(30);
        expect(final.notChecked).toBe(0);
      } finally {
        ctx.cleanup();
      }
    },
    60_000,
  );

  // protects=calling check_mind_yourself again while a page is out and unreported replays the same page with the report-first + only line, fits Antigravity's byte bound, and loses nothing; fails_when=a second call advances to page 2 or drops the active task
  it("replays the same page with report-first guidance on a second check_mind_yourself before reporting", async () => {
    let page1Task = "";
    let page1AgainTask = "";
    let page1AgainHow = "";
    let page1AgainBytes = 0;
    let page2Task = "";
    let page2AgainTask = "";
    let page2AgainHow = "";
    const seen = new Map<string, number>();

    const run = makeRunner(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
      const { page: first } = await drawPastRuleParts(async (task) =>
        structured<DrawnTaskResult>(
          await agent.callTool({
            name: "check_mind_yourself",
            arguments: { mindId, ...(task && { task }) },
          }),
        ),
      );
      page1Task = first.task;
      const again1Raw = await agent.callTool({
        name: "check_mind_yourself",
        arguments: { mindId },
      });
      const again1 = structured<DrawnTaskResult>(again1Raw);
      page1AgainTask = again1.task;
      page1AgainHow = again1.how ?? "";
      page1AgainBytes = Buffer.byteLength(JSON.stringify(again1), "utf8");
      expect(again1.sentences).toEqual(first.sentences);

      const after1 = await reportAllSupported(agent, mindId, first.task, first.sentences);
      for (const s of first.sentences) seen.set(s.text, (seen.get(s.text) ?? 0) + 1);

      page2Task = after1.task ?? "";
      const page2Sentences = after1.sentences ?? [];
      expect(page2Sentences.length).toBeGreaterThan(0);
      expect(page2Sentences.length).toBeLessThanOrEqual(CONVERSATION_CHECK_PAGE_SENTENCES);

      // Second call while report_check's handed page 2 is still unreported replays page 2.
      const again2 = structured<DrawnTaskResult>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      page2AgainTask = again2.task;
      page2AgainHow = again2.how ?? "";
      expect(again2.sentences).toEqual(page2Sentences);

      let task = page2Task;
      let current = page2Sentences;
      while (current.length > 0) {
        for (const s of current) seen.set(s.text, (seen.get(s.text) ?? 0) + 1);
        const next = await reportAllSupported(agent, mindId, task, current);
        task = next.task ?? "";
        current = next.sentences ?? [];
      }
      return { kind: "finished", reply: "All checked." };
    });

    const sentences = Array.from({ length: 20 }, (_, i) => sentenceEn(i + 1));
    const ctx = await setupNote(run.adapter, { sentences, client: "antigravity" });
    try {
      await ctx.core.askInNote({
        mindId: ctx.mindId,
        pairingId: ctx.pairingId,
        words: "Go through this note and tell me which figures are wrong.",
      });
      const end = await ctx.ended(1, 60_000);
      expect(run.failure()).toBeNull();
      expect(end?.state).toBe("landed");
      expect(page1AgainTask).toBe(page1Task);
      expect(page1AgainHow).toContain("Report these sentences with report_check first");
      expect(page1AgainHow).toContain("only");
      expect(page1AgainBytes).toBeLessThanOrEqual(ANTIGRAVITY_RESULT_BYTES);
      expect(page2AgainTask).toBe(page2Task);
      expect(page2AgainHow).toContain("Report these sentences with report_check first");
      expect(seen.size).toBe(20);
      expect(new Set(seen.values())).toEqual(new Set([1]));
      const final = await ctx.counts();
      expect(final.supported).toBe(20);
      expect(final.notChecked).toBe(0);
    } finally {
      ctx.cleanup();
    }
  }, 60_000);

  // protects=calling check_mind_yourself without only then with only puts page 1 back cleanly, matches letters/digits across formatting and citation marks (EN & ZH), refuses unmatched queries without changing state, and matches multiple sentences without leaking outside only; fails_when=only misses formatted/Chinese text, drops an active page on refusal, or hands out sentences outside only
  it("handles only narrowing: swaps an unreported page cleanly, refuses unmatched queries without side effects, matches multiple and Chinese sentences, and re-checks already-marked sentences", async () => {
    const sentences = [
      ...Array.from({ length: 14 }, (_, i) => sentenceEn(i + 1)),
      "Alpha ferry carried 5,500 commuters across the north channel.",
      "Alpha ferry carried 6,600 commuters across the south channel.",
      "港口航线第17班在2025年运送了10,017名乘客。",
      ...Array.from({ length: 13 }, (_, i) => sentenceEn(i + 18)),
    ];
    let unmatchedError = "";
    let afterUnmatchedTask = "";
    let firstTask = "";
    let twoMatchTexts: string[] = [];
    let twoMatchHandedAfter: number | undefined;
    let zhMatchTexts: string[] = [];
    const twelvePageSizes: number[] = [];
    let recheckMarked = 0;

    const run = makeRunner(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";

      // 1. First call without `only` draws page 1 (3 sentences).
      const first = structured<DrawnTaskResult>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      expect(first.sentences).toHaveLength(DEFAULT_CHECK_FIRST_DRAW);
      firstTask = first.task;

      // 2. Calling with unmatched `only` refuses naming the unmatched text and leaves page 1 intact.
      const bad = (await agent.callTool({
        name: "check_mind_yourself",
        arguments: { mindId, only: ["Harbour crossing 1", "nonexistent phrase 999"] },
      })) as { isError?: boolean; content?: { text?: string }[] };
      expect(bad.isError).toBe(true);
      unmatchedError = bad.content?.map((c) => c.text ?? "").join(" ") ?? "";
      const stillHeld = structured<DrawnTaskResult>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      afterUnmatchedTask = stillHeld.task;

      // 3. Calling with `only` matching two sentences puts page 1 back cleanly and returns just those two.
      const twoMatch = structured<DrawnTaskResult>(
        await agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId, only: ["**Alpha  ferry** carried"] },
        }),
      );
      twoMatchTexts = twoMatch.sentences.map((s) => s.text);
      const afterTwo = await reportAllSupported(agent, mindId, twoMatch.task, twoMatch.sentences);
      twoMatchHandedAfter = afterTwo.sentences?.length;

      // 4. Chinese sentence matched with extra spacing, bold marks, figure/note handles, and citation marks.
      const zhMatch = structured<DrawnTaskResult>(
        await agent.callTool({
          name: "check_mind_yourself",
          arguments: {
            mindId,
            only: [
              "**港口航线 第17班** 在 2025年 运送了 [figure:1 10,017] 名乘客 [kept:1][note:1][^2]。",
            ],
          },
        }),
      );
      zhMatchTexts = zhMatch.sentences.map((s) => s.text);
      // Plain check_mind_yourself before reporting an `only` draw replays that same `only` page, not the whole Note.
      const replayedZh = structured<DrawnTaskResult>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      expect(replayedZh.task).toBe(zhMatch.task);
      expect(replayedZh.sentences.map((s) => s.text)).toEqual(zhMatchTexts);
      expect(replayedZh.how).toContain("Report these sentences with report_check first");
      const afterZh = await reportAllSupported(agent, mindId, zhMatch.task, zhMatch.sentences);
      expect(afterZh.sentences).toBeUndefined();

      // 5. Re-checking an already-marked sentence via `only` still draws and marks it.
      const recheck = structured<DrawnTaskResult>(
        await agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId, only: ["5,500 commuters across the north channel"] },
        }),
      );
      expect(recheck.sentences).toHaveLength(1);
      const afterRecheck = await reportAllSupported(agent, mindId, recheck.task, recheck.sentences);
      recheckMarked = afterRecheck.marked;
      expect(afterRecheck.sentences).toBeUndefined();

      // 6. `only` matching 12 sentences (>10) pages 10 then 2 and hands out nothing outside those 12.
      const twelveQueries = Array.from({ length: 12 }, (_, i) => sentenceEn(i + 1));
      const twelveFirst = structured<DrawnTaskResult>(
        await agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId, only: twelveQueries },
        }),
      );
      let task = twelveFirst.task;
      let current = twelveFirst.sentences;
      while (current.length > 0) {
        twelvePageSizes.push(current.length);
        const next = await reportAllSupported(agent, mindId, task, current);
        task = next.task ?? "";
        current = next.sentences ?? [];
      }

      return { kind: "finished", reply: "Only checks done." };
    });

    const ctx = await setupNote(run.adapter, { sentences });
    try {
      await ctx.core.askInNote({
        mindId: ctx.mindId,
        pairingId: ctx.pairingId,
        words: "Check the specific lines I asked about.",
      });
      const end = await ctx.ended(1, 60_000);
      expect(run.failure()).toBeNull();
      expect(end?.state).toBe("landed");
      expect(unmatchedError).toContain("nonexistent phrase 999");
      expect(afterUnmatchedTask).toBe(firstTask);
      expect(twoMatchTexts).toEqual([
        "Alpha ferry carried 5,500 commuters across the north channel.",
        "Alpha ferry carried 6,600 commuters across the south channel.",
      ]);
      expect(twoMatchHandedAfter).toBeUndefined();
      expect(zhMatchTexts).toEqual(["港口航线第17班在2025年运送了10,017名乘客。"]);
      expect(recheckMarked).toBe(1);
      expect(twelvePageSizes).toEqual([10, 2]);
      const final = await ctx.counts();
      expect(final.supported).toBe(15);
      expect(final.notChecked).toBe(15);
      expect(final.wholeCheck).toBe(false);
    } finally {
      ctx.cleanup();
    }
  }, 60_000);

  // protects=when a held page becomes stale due to an edit, check_mind_yourself drops it and draws a fresh page instead of replaying stale sentences; fails_when=check_mind_yourself replays edited sentences
  it("draws a fresh page instead of replaying when an edit makes the held page stale", async () => {
    const page1Drawn = gate();
    const editDone = gate();
    const editedLine = "Harbour crossing 1 carried 88,888 passengers in 2025.";
    let firstTask = "";
    let refreshedTask = "";
    let refreshedFirstText = "";

    const run = makeRunner(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
      const first = structured<DrawnTaskResult>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      firstTask = first.task;
      page1Drawn.reached();
      await editDone.shut;

      const fresh = structured<DrawnTaskResult>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      refreshedTask = fresh.task;
      refreshedFirstText = fresh.sentences[0]?.text ?? "";
      let task = fresh.task;
      let current = fresh.sentences;
      while (current.length > 0) {
        const next = await reportAllSupported(agent, mindId, task, current);
        task = next.task ?? "";
        current = next.sentences ?? [];
      }
      return { kind: "finished", reply: "Refreshed and checked." };
    });

    const sentences = Array.from({ length: 10 }, (_, i) => sentenceEn(i + 1));
    const ctx = await setupNote(run.adapter, {
      sentences,
      docBody: `# Harbour Report\n\n${[editedLine, ...sentences].join("\n\n")}\n`,
    });
    try {
      await ctx.core.askInNote({
        mindId: ctx.mindId,
        pairingId: ctx.pairingId,
        words: "Look over all figures in this note.",
      });
      await page1Drawn.at;
      editMind(ctx.mindClient, (blocks) => [note(editedLine), ...blocks.slice(1)]);
      await ctx.mindClient.settled();
      editDone.open();

      const end = await ctx.ended(1, 60_000);
      expect(run.failure()).toBeNull();
      expect(end?.state).toBe("landed");
      expect(refreshedTask).not.toBe(firstTask);
      expect(refreshedFirstText).toBe(editedLine);
      const final = await ctx.counts();
      expect(final.supported).toBe(10);
      expect(final.notChecked).toBe(0);
    } finally {
      ctx.cleanup();
    }
  }, 60_000);

  const nowReads = (i: number) => `Harbour crossing ${i} carried ${88_000 + i} passengers in 2025.`;

  /** Types new figures into the Note's lines, each staying in its block. */
  const editLines = async (client: Parameters<typeof editMind>[0], lines: readonly number[]) => {
    editMind(client, (blocks) =>
      blocks.map((block, index) =>
        lines.includes(index + 1)
          ? { ...block, content: note(nowReads(index + 1)).content ?? [] }
          : block,
      ),
    );
    await client.settled();
  };

  /** Asks for `only`, then does what each result says until none hands or names more sentences. */
  async function checkOnly(
    agent: Agent,
    mindId: string,
    only: readonly string[],
    beforeReport: (report: number) => Promise<void> = async () => {},
  ) {
    const given: string[][] = [];
    const said: string[] = [];
    let result = await agent.callTool({
      name: "check_mind_yourself",
      arguments: { mindId, only: [...only] },
    });
    for (let calls = 0; calls < 12; calls += 1) {
      const words = JSON.stringify(result);
      said.push(words);
      const page = structured<Partial<DrawnTaskResult> | undefined>(result);
      if (page?.task && page.sentences && page.sentences.length > 0) {
        given.push(page.sentences.map((each) => each.text));
        await beforeReport(given.length);
        result = await sendAllSupported(agent, mindId, page.task, page.sentences);
      } else if (
        /[Cc]all check_mind_yourself/.test(words) &&
        !words.includes("This check is done")
      ) {
        const task = words.includes("with this task") ? page?.task : undefined;
        result = await agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId, ...(task && { task }) },
        });
      } else {
        break;
      }
    }
    return { given, said };
  }

  // protects=a check of only some sentences judges those and no others when the User edits them while they are out: an edited one comes again as it reads now; fails_when=the edited one is dropped, or the AI is handed the rest of the Note
  it.each([
    { edited: "one of them", lines: [2] },
    { edited: "every one of them", lines: [2, 3] },
  ])(
    "stays with the sentences asked for when $edited changes while out",
    async ({ lines }) => {
      const out = gate();
      const editDone = gate();
      const nowReads = (i: number) =>
        `Harbour crossing ${i} carried ${88_000 + i} passengers in 2025.`;
      let given: string[][] = [];
      const run = makeRunner(async (agent, request) => {
        const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
        ({ given } = await checkOnly(
          agent,
          mindId,
          [sentenceEn(2), sentenceEn(3)],
          async (report) => {
            if (report > 1) return;
            out.reached();
            await editDone.shut;
          },
        ));
        return { kind: "finished", reply: "Checked." };
      });
      const sentences = Array.from({ length: 12 }, (_, i) => sentenceEn(i + 1));
      const ctx = await setupNote(run.adapter, {
        sentences,
        docBody: `# Harbour Report\n\n${[...sentences, ...lines.map(nowReads)].join("\n\n")}\n`,
      });
      try {
        await ctx.core.askInNote({
          mindId: ctx.mindId,
          pairingId: ctx.pairingId,
          words: "Are the figures for crossings 2 and 3 right?",
        });
        await out.at;
        await editLines(ctx.mindClient, lines);
        editDone.open();
        const end = await ctx.ended(1, 60_000);
        expect(run.failure()).toBeNull();
        expect(end?.state).toBe("landed");
        expect(given).toEqual([[sentenceEn(2), sentenceEn(3)], lines.map(nowReads)]);
        const final = await ctx.counts();
        expect(final.supported).toBe(2);
        expect(final.notChecked).toBe(10);
      } finally {
        ctx.cleanup();
      }
    },
    60_000,
  );

  // protects=a check of only some sentences judges those and no others when the next one is too long to come with a report; fails_when=the call for it hands the rest of the Note
  it("stays with the sentences asked for when the next one waits for its own call", async () => {
    const long = `Harbour crossing 5 carried 10,005 passengers in 2025, ${"counted at the gate on the north quay each morning and each evening ".repeat(400)}by the keeper.`;
    const sentences = Array.from({ length: 12 }, (_, i) => (i === 4 ? long : sentenceEn(i + 1)));
    let given: string[][] = [];
    let said: string[] = [];
    const run = makeRunner(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
      ({ given, said } = await checkOnly(agent, mindId, [sentenceEn(2), long]));
      return { kind: "finished", reply: "Checked." };
    });
    const ctx = await setupNote(run.adapter, { sentences });
    try {
      await ctx.core.askInNote({
        mindId: ctx.mindId,
        pairingId: ctx.pairingId,
        words: "Are the figures for crossings 2 and 5 right?",
      });
      const end = await ctx.ended(1, 60_000);
      expect(run.failure()).toBeNull();
      expect(end?.state).toBe("landed");
      expect(said.some((each) => each.includes("too long to come with"))).toBe(true);
      expect(given).toEqual([[sentenceEn(2)], [long]]);
      expect((await ctx.counts()).supported).toBe(2);
    } finally {
      ctx.cleanup();
    }
  }, 60_000);

  // protects=a check of only some sentences ends for those alone when a wider check begun before it still waits for a sentence's evidence; fails_when=that sentence is marked not checked as the few end, or is handed with them
  it("stays with the sentences asked for when a wider check still waits for evidence", async () => {
    let refused = "";
    let given: string[][] = [];
    let marked: string[][] = [];
    let markedNow: () => Promise<string[][]> = async () => [];
    const run = makeRunner(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
      const folder = filesFolderOf(request);
      if (!folder) throw new Error("Expected conversation files folder");
      const files = await readdir(join(folder, "library"), { recursive: true });
      const snapshot = files.find((each) => each.includes("Harbour crossings"));
      if (!snapshot) throw new Error(`No snapshot among: ${files.join(", ")}`);
      const first = structured<DrawnTaskResult>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      const [itself] = first.sentences;
      if (!itself) throw new Error("Expected a first sentence");
      const file = `library/${snapshot.replaceAll("\\", "/")}`;
      refused = JSON.stringify(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: first.task,
            results: [{ n: itself.n, verdict: "supported", cites: [{ file, quote: itself.text }] }],
          },
        }),
      );
      ({ given } = await checkOnly(agent, mindId, [nowReads(6)]));
      marked = await markedNow();
      return { kind: "finished", reply: "Checked." };
    });
    const sentences = Array.from({ length: 12 }, (_, i) => sentenceEn(i + 1));
    const ctx = await setupNote(run.adapter, {
      sentences,
      docBody: `# Harbour Report\n\n${[...sentences, nowReads(6)].join("\n\n")}\n`,
    });
    markedNow = async () => {
      await ctx.mindClient.settled();
      return claimSpans(readMind(ctx.mindClient), null).map(({ from, to, check }) => [
        readMind(ctx.mindClient).textBetween(from, to),
        check.state,
      ]);
    };
    try {
      const snapshot = await ctx.core.saveMindAsSource(ctx.mindId);
      await ctx.core.assignDocumentGroup(snapshot.id, ctx.folderId);
      await expect
        .poll(async () => (await ctx.core.listDocuments()).map(({ status }) => status), {
          timeout: 30_000,
        })
        .toEqual(["ready", "ready"]);
      await editLines(ctx.mindClient, [6]);
      await ctx.core.askInNote({
        mindId: ctx.mindId,
        pairingId: ctx.pairingId,
        words: "Check this, but first: is the figure for crossing 6 right?",
      });
      const end = await ctx.ended(1, 60_000);
      expect(run.failure()).toBeNull();
      expect(end?.state).toBe("landed");
      expect(refused).toContain("can’t support itself");
      expect(given).toEqual([[nowReads(6)]]);
      expect(marked).toEqual([[nowReads(6), "supported"]]);
    } finally {
      ctx.cleanup();
    }
  }, 60_000);

  // protects=workbook checks in a Note's conversation keep whole rows up to 90 while still enforcing one-page-at-a-time on a second check_mind_yourself call; fails_when=workbook cells are capped at 10 or second call drops the held workbook task
  it("keeps workbook page size up to 90 while enforcing one-page-at-a-time", async () => {
    const wb = new WorkbookBuilder();
    const sheet = wb.sheet("Metrics");
    sheet.text("A1", "Metric");
    for (let c = 1; c <= 12; c += 1) sheet.text(`${columnLetters(c + 1)}1`, `M${c}`);
    for (let r = 1; r <= 5; r += 1) {
      sheet.text(`A${r + 1}`, `Row ${r}`);
      for (let c = 1; c <= 12; c += 1) {
        sheet.number(`${columnLetters(c + 1)}${r + 1}`, r * 100 + c);
      }
    }
    const wbBytes = wb.xlsx();
    const sources = await createSourceFolder();
    const [ledgerPath, wbPath] = await Promise.all([
      writeSourceFile(sources, "Harbour-Metrics.md", "# Harbour\n\nMetrics summary.\n"),
      writeSourceFile(sources, "Metrics.xlsx", wbBytes),
    ]);

    let firstCells = 0;
    let secondPageCells = 0;
    let firstTask = "";
    let replayTask = "";
    let replayHow = "";
    let totalSeenCells = 0;

    const run = makeRunner(async (agent, request) => {
      const convDir = filesFolderOf(request);
      const handPath = convDir
        ? await writeSourceFile(await realpath(convDir), "Metrics.xlsx", wbBytes)
        : wbPath;
      const handed = await called(agent, "hand_over_file", { path: handPath });
      expect(handed.refused).toBe(false);
      const wbMindId = (handed.given as { mindId: string }).mindId;

      const { page: first } = await drawPastRuleParts(async (task) =>
        structured<DrawnTaskResult>(
          await agent.callTool({
            name: "check_mind_yourself",
            arguments: { mindId: wbMindId, ...(task && { task }) },
          }),
        ),
      );
      firstTask = first.task;
      firstCells = first.sentences.filter((s) => s.cell !== undefined).length;

      // Second call before reporting replays the same workbook page with report-first notice.
      const replay = structured<DrawnTaskResult>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId: wbMindId } }),
      );
      replayTask = replay.task;
      replayHow = replay.how ?? "";
      expect(replay.sentences).toEqual(first.sentences);

      let task = first.task;
      let current = first.sentences;
      let pageIdx = 0;
      while (current.length > 0) {
        pageIdx += 1;
        const cellsOnPage = current.filter((s) => s.cell !== undefined).length;
        totalSeenCells += cellsOnPage;
        if (pageIdx === 2) secondPageCells = cellsOnPage;
        const rep = structured<ReportResult>(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId: wbMindId,
              task,
              results: current.map((s) =>
                s.cell ? { n: s.n, verdict: "not found" } : { n: s.n, verdict: "nothing to check" },
              ),
            },
          }),
        );
        task = rep.task ?? "";
        current = rep.sentences ?? [];
      }
      return { kind: "finished", reply: "Workbook checked." };
    });

    const base = await ownAiWithFiles(run.adapter, true);
    const baseFolder = base.ownAi.folder;
    const wbAdapters = {
      ...base,
      ownAi: {
        ...base.ownAi,
        ...(baseFolder && {
          folder: async (key: string) => {
            const dir = await baseFolder(key);
            return dir ? realpath(dir) : null;
          },
        }),
      },
    };
    const { core } = await startAgentsCore(
      checkingModel({}, []),
      { ...wbAdapters, canvasFiles: createCanvasFiles(join(sources, "canvases")) },
      { modelSetUp: false },
    );
    try {
      const [ledgerDoc] = await addAndProcess(core, [ledgerPath]);
      if (!ledgerDoc) throw new Error("Expected ledgerDoc");
      const folder = await core.createLibraryGroup({ name: "Workbook", description: "Data." });
      await core.assignDocumentGroup(ledgerDoc.id, folder.id);
      await core.setAgentsEnabled(true);
      const connected = await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [folder.id],
        propose: true,
      });
      const noteMind = await core.createMind({ title: "Workbook chat", folderId: folder.id });
      const doneTurns: NoteTurnEvent[] = [];
      const off = core.on("agents.noteTurn", (ev) => {
        if (ev.state !== "working") doneTurns.push(ev);
      });
      await core.askInNote({
        mindId: noteMind.id,
        pairingId: connected.pairing.id,
        words: "Go through this workbook and verify every cell.",
      });
      await expect.poll(() => doneTurns.length, { timeout: 60_000 }).toBe(1);
      off();
      expect(run.failure()).toBeNull();
      expect(doneTurns[0]?.state).toBe("landed");
      // First page keeps Row 1's 12 cells whole; page 2 holds the remaining 48 cells (>10, up to 90).
      expect(firstCells).toBe(12);
      expect(secondPageCells).toBe(48);
      expect(totalSeenCells).toBe(60);
      expect(replayTask).toBe(firstTask);
      expect(replayHow).toContain("Report these sentences with report_check first");
    } finally {
      core.close();
    }
  }, 60_000);

  // protects=stopping in the middle of a loose-word check keeps landed marks and carrying on checks every remaining sentence once starting with 3 then 10; fails_when=marks are lost on Stop or sentences repeat on carry-on
  it("keeps landed marks on Stop in the middle and checks the remaining sentences once on carry-on", async () => {
    const afterPage2 = gate();
    let turn = 0;
    const seen = new Map<string, number>();
    const turn2Pages: number[] = [];

    const run = makeRunner(async (agent, request) => {
      turn += 1;
      const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
      const first = structured<DrawnTaskResult>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      if (turn === 1) {
        for (const s of first.sentences) seen.set(s.text, (seen.get(s.text) ?? 0) + 1);
        const after1 = await reportAllSupported(agent, mindId, first.task, first.sentences);
        const page2 = after1.sentences ?? [];
        for (const s of page2) seen.set(s.text, (seen.get(s.text) ?? 0) + 1);
        await reportAllSupported(agent, mindId, after1.task ?? "", page2);
        afterPage2.reached();
        await new Promise<void>((resolve) => {
          if (request.signal.aborted) resolve();
          else request.signal.addEventListener("abort", () => resolve(), { once: true });
        });
        return { kind: "failed", reason: "other" };
      }
      let task = first.task;
      let current = first.sentences;
      while (current.length > 0) {
        turn2Pages.push(current.length);
        for (const s of current) seen.set(s.text, (seen.get(s.text) ?? 0) + 1);
        const next = await reportAllSupported(agent, mindId, task, current);
        task = next.task ?? "";
        current = next.sentences ?? [];
      }
      return { kind: "finished", reply: "Carried on and finished." };
    });

    const sentences = Array.from({ length: 30 }, (_, i) => sentenceEn(i + 1));
    const ctx = await setupNote(run.adapter, { sentences });
    try {
      const start = await ctx.core.askInNote({
        mindId: ctx.mindId,
        pairingId: ctx.pairingId,
        words: "Go through this note and tell me which numbers are wrong.",
      });
      await afterPage2.at;
      await ctx.core.stopInNote(convOf(start));
      expect((await ctx.ended(1))?.state).toBe("stopped");
      expect((await ctx.counts()).supported).toBe(13);
      expect((await ctx.counts()).notChecked).toBe(17);

      await ctx.core.askInNote({
        mindId: ctx.mindId,
        pairingId: ctx.pairingId,
        conversationId: convOf(start),
        words: "Carry on with the rest of this note.",
      });
      expect((await ctx.ended(2, 60_000))?.state).toBe("landed");
      expect(run.failure()).toBeNull();
      expect(turn2Pages).toEqual([3, 10, 4]);
      expect(seen.size).toBe(30);
      expect(new Set(seen.values())).toEqual(new Set([1]));
      const final = await ctx.counts();
      expect(final.supported).toBe(30);
      expect(final.notChecked).toBe(0);
    } finally {
      ctx.cleanup();
    }
  }, 60_000);
});
