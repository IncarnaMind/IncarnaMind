/**
 * A check asked in a Note's conversation shares the Note's CheckShare so `check_mind_yourself` and
 * `report_check` hand out sentences with Passages and chain automatically, and if the AI still
 * ends its turn early, IncarnaMind carries the check on in the same conversation without the User
 * asking again (#4057).
 */

import { beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import type { OwnAiRunner } from "../../src/core/adapters";
import {
  type AgentLaunch,
  type ConsentRequest,
  MIND_CONTENT_FIELD,
  type NoteRequestStart,
  type NoteTurnEvent,
} from "../../src/core/api";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";
import { noteCheckView } from "../helpers/noteCheckView";

interface Agent {
  callTool(params: { name: string; arguments: Record<string, unknown> }): Promise<unknown>;
}
type RunRequest = Parameters<OwnAiRunner["run"]>[0];
type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;

const structured = <T>(result: unknown): T => {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  expect(isError ?? false, content?.[0]?.text).toBe(false);
  return structuredContent as T;
};

interface DrawnSentence {
  n: number;
  text: string;
  passages?: number[];
}

interface DrawnTaskResult {
  task: string;
  how?: string;
  sentences: DrawnSentence[];
  passages?: { ref: number; text: string }[];
}

interface ReportResult {
  marked: number;
  unconfirmed: number[];
  unreported: number[];
  next: string | null;
  task?: string;
  sentences?: DrawnSentence[];
  passages?: { ref: number; text: string }[];
  left?: number;
}

interface Gate {
  shut: Promise<void>;
  open(): void;
  at: Promise<void>;
  reached(): void;
}

function gate(): Gate {
  let open = () => {};
  const shut = new Promise<void>((resolve) => {
    open = resolve;
  });
  let reached = () => {};
  const at = new Promise<void>((resolve) => {
    reached = resolve;
  });
  return { shut, open: () => open(), at, reached: () => reached() };
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const convOf = (start: NoteRequestStart) =>
  start.kind === "started" || start.kind === "sent" ? start.conversationId : "";

const sentenceFor = (index: number) =>
  `Harbour crossing ${index} carried ${10_000 + index} passengers in 2025.`;

const reportMarkdown = (count: number) =>
  [
    "# Harbour crossing report",
    "",
    ...Array.from({ length: count }, (_, i) => sentenceFor(i + 1)),
  ].join("\n\n");

function runner(act: (agent: Agent, request: RunRequest) => Promise<RunEnd>) {
  const runs: RunRequest[] = [];
  const adapter: OwnAiRunner = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: (client: string) => client === "claude-code",
    async purge() {
      return true;
    },
    async run(request) {
      runs.push(request);
      request.started?.();
      const agent = await connectLegacyAgent(request.server as AgentLaunch);
      return act(agent, request);
    },
  };
  return { adapter, runs };
}

async function setupNote(
  ownAi: OwnAiRunner,
  {
    sentenceCount,
    client: agentClient = "opencode",
    language = "en",
    runMs,
    extraReportLines = [],
  }: {
    sentenceCount: number;
    client?: "claude-code" | "codex" | "opencode";
    language?: "en" | "zh-CN";
    runMs?: number;
    extraReportLines?: string[];
  },
) {
  const started = await startAgentsCore(
    checkingModel({}, []),
    {
      ownAi,
      ...(runMs !== undefined && { ownAiRunMs: runMs }),
    },
    { modelSetUp: false },
  );
  const { core } = started;
  if (language !== "en") {
    await core.updateSettings({ user: { language } });
  }
  const sources = await createSourceFolder();
  const reportBody = [reportMarkdown(sentenceCount), ...extraReportLines].join("\n\n");
  const [report] = await addAndProcess(core, [
    await writeSourceFile(sources, "HarbourReport.md", `${reportBody}\n`),
  ]);
  if (!report) throw new Error("Report was not added.");
  const harbour = await core.createLibraryGroup({ name: "Harbour", description: "" });
  await core.assignDocumentGroup(report.id, harbour.id);
  await core.setAgentsEnabled(true);
  await core.connectAgent({
    name:
      agentClient === "codex" ? "Codex" : agentClient === "opencode" ? "OpenCode" : "Claude Code",
    client: agentClient,
    folderIds: [harbour.id],
    propose: true,
  });
  const consents: ConsentRequest[] = [];
  core.on("consent.requested", (request) => {
    consents.push(request);
    void core.respondToConsent(request.requestId, true);
  });
  const mind = await core.createMind({ title: "Harbour crossings", folderId: harbour.id });
  const mindClient = await connectToMind(core, mind.id);
  writeMind(
    mindClient,
    Array.from({ length: sentenceCount }, (_, i) => note(sentenceFor(i + 1))),
  );
  await mindClient.settled();
  const turns: NoteTurnEvent[] = [];
  core.on("agents.noteTurn", (turn) => turns.push(turn));
  const ended = (count = 1) =>
    expect
      .poll(() => turns.filter((turn) => turn.state !== "working").length, { timeout: 15_000 })
      .toBeGreaterThanOrEqual(count)
      .then(() => turns.filter((turn) => turn.state !== "working")[count - 1]);
  return { ...started, mindId: mind.id, mindClient, turns, ended };
}

/** Extracts the first [cite:...] token from a given Passage text, or cites via search as fallback. */
async function citeForSentence(
  agent: Agent,
  sentence: DrawnSentence,
  passages: { ref: number; text: string }[] | undefined,
): Promise<string> {
  for (const ref of sentence.passages ?? []) {
    const text = passages?.find((p) => p.ref === ref)?.text ?? "";
    const match = text.match(/\[cite:[^\]]+\]/);
    if (match) return match[0];
  }
  const found = structured<{ passages: { passageId: string }[] }>(
    await agent.callTool({ name: "search", arguments: { query: sentence.text } }),
  ).passages[0];
  const cited = structured<{ citations: { cite: string | null }[] }>(
    await agent.callTool({
      name: "cite",
      arguments: { citations: [{ passageId: found?.passageId ?? "", quote: sentence.text }] },
    }),
  ).citations[0]?.cite;
  if (!cited) throw new Error(`No citation found for: ${sentence.text}`);
  return cited;
}

async function reportBatch(
  agent: Agent,
  mindId: string,
  task: string,
  sentences: DrawnSentence[],
  passages: { ref: number; text: string }[] | undefined,
): Promise<ReportResult> {
  const results = [];
  for (const sentence of sentences) {
    const cite = await citeForSentence(agent, sentence, passages);
    results.push({ n: sentence.n, verdict: "supported", cites: [cite] });
  }
  return structured<ReportResult>(
    await agent.callTool({
      name: "report_check",
      arguments: { mindId, task, results },
    }),
  );
}

describe("conversation check continuation (#4057)", () => {
  beforeAll(buildAgentShim);

  // protects=Part 1 shared draw hands Passages and chains automatically via report_check's next sentences so a 60-sentence Note finishes in one round with steady progress and no sentence handed twice (#4057); fails_when=conversation check omits next sentences or requires a carry-on round when the AI follows report_check
  it("hands Passages and chains batches through report_check in a single round with no duplicate sentences", async () => {
    const handedTexts: string[] = [];
    let batchCount = 0;
    let firstHow = "";
    const run = runner(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const first = structured<DrawnTaskResult>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      firstHow = first.how ?? "";
      expect(first.sentences.length).toBeGreaterThan(0);
      expect(first.sentences.length).toBeLessThan(60);
      expect((first.passages ?? []).length).toBeGreaterThan(0);
      let task = first.task;
      let sentences = first.sentences;
      let passages = first.passages;
      while (sentences.length > 0) {
        batchCount += 1;
        for (const s of sentences) handedTexts.push(s.text);
        const reported = await reportBatch(agent, mindId, task, sentences, passages);
        if (reported.task && reported.sentences && reported.sentences.length > 0) {
          task = reported.task;
          sentences = reported.sentences;
          passages = reported.passages;
        } else {
          break;
        }
      }
      return { kind: "finished", reply: "All 60 sentences hold up against the harbour report." };
    });

    const { core, mindId, turns, ended } = await setupNote(run.adapter, {
      sentenceCount: 60,
      client: "opencode",
    });
    const start = await core.askInNote({ mindId, words: "Check this Note." });
    const done = await ended(1);

    expect(run.runs).toHaveLength(1);
    expect(batchCount).toBeGreaterThanOrEqual(3);
    expect(firstHow).toContain("next sentences");
    expect(handedTexts).toHaveLength(60);
    expect(new Set(handedTexts).size).toBe(60);
    expect(done?.state).toBe("landed");
    expect(done?.reply).toBe("All 60 sentences hold up against the harbour report.");

    const checkingEvents = turns.filter(
      (turn) => turn.state === "working" && turn.doing?.kind === "checking",
    );
    expect(checkingEvents.length).toBeGreaterThan(0);

    const view = await noteCheckView(core, mindId);
    expect(view.wholeCheck).toBe(true);
    expect(view.button).toMatchObject({ kind: "checked", words: "Checked" });
    expect(await core.noteConversation(convOf(start))).toHaveLength(1);
  });

  // protects=Part 2 carries on automatically in the same session across every command-line AI when the AI stops after the first hand-over with an "ask me again" reply, never re-handing judged sentences and leaving one final reply (#4057); fails_when=the Note is left partly checked, a second User turn appears, already-judged sentences are re-handed, or "ask me again" survives
  it.each(["claude-code", "codex", "opencode"] as const)(
    "carries on an early-stopped check to completion in the same session on %s",
    async (agentClient) => {
      const handedTexts: string[] = [];
      let round = 0;
      const run = runner(async (agent, request) => {
        round += 1;
        const mindId =
          request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ??
          request.prompt.match(/in note ([^\s:]+)/)?.[1] ??
          "";
        if (round === 1) {
          const first = structured<DrawnTaskResult>(
            await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
          );
          for (const s of first.sentences) handedTexts.push(s.text);
          const reported = await reportBatch(
            agent,
            mindId,
            first.task,
            first.sentences,
            first.passages,
          );
          // Even though report_check hands back the next batch, this model stops early!
          expect(reported.task).toBeTruthy();
          expect(reported.sentences?.length ?? 0).toBeGreaterThan(0);
          request.progress?.({
            kind: "said",
            text: "30 sentences are still unchecked; ask me again to carry on.",
          });
          return {
            kind: "finished",
            reply:
              "Checked the first batch. Remaining sentences are still unchecked; ask me again to carry on.",
          };
        }
        const rest = structured<DrawnTaskResult>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        );
        let task = rest.task;
        let sentences = rest.sentences;
        let passages = rest.passages;
        while (sentences.length > 0) {
          for (const s of sentences) handedTexts.push(s.text);
          const reported = await reportBatch(agent, mindId, task, sentences, passages);
          if (reported.task && reported.sentences && reported.sentences.length > 0) {
            task = reported.task;
            sentences = reported.sentences;
            passages = reported.passages;
          } else {
            break;
          }
        }
        return { kind: "finished", reply: "All 55 sentences in the note match the report." };
      });

      const { core, mindId, turns, ended } = await setupNote(run.adapter, {
        sentenceCount: 55,
        client: agentClient,
      });
      const start = await core.askInNote({ mindId, words: "Check this Note." });
      const done = await ended(1);

      expect(run.runs).toHaveLength(2);
      expect(run.runs[1]?.conversation?.resume).toBe(true);
      expect(run.runs[1]?.conversation?.sessionId).toBe(run.runs[0]?.conversation?.sessionId);
      expect(handedTexts).toHaveLength(55);
      expect(new Set(handedTexts).size).toBe(55);

      // One final turn, no premature "ask me again" reply, and no synthetic User turn stored.
      expect(done?.state).toBe("landed");
      expect(done?.reply).toBe("All 55 sentences in the note match the report.");
      expect(done?.reply).not.toContain("ask me again");
      const savedTurns = await core.noteConversation(convOf(start));
      expect(savedTurns).toHaveLength(1);
      expect(savedTurns[0]?.request).toBe("Check this Note.");
      expect(savedTurns[0]?.reply).toBe("All 55 sentences in the note match the report.");

      // Premature streamed text while checking never leaked into working events.
      const leakedText = turns.some(
        (turn) => turn.state === "working" && turn.reply.includes("ask me again"),
      );
      expect(leakedText).toBe(false);

      // Progress counted across rounds as one check.
      const doneCounts = turns
        .filter((turn) => turn.state === "working" && turn.doing?.kind === "checking")
        .map((turn) => (turn.doing?.kind === "checking" ? turn.doing.done : -1));
      expect(doneCounts.some((count) => count > 0 && count < 55)).toBe(true);

      const view = await noteCheckView(core, mindId);
      expect(view.wholeCheck).toBe(true);
      expect(view.button).toMatchObject({ kind: "checked", words: "Checked" });
    },
  );

  // protects=Condition 3: a compound request ("check this Note, then list the three worst problems") carried on across rounds tells the AI to finish the User's request and ends with that list as the one reply (#4057); fails_when=the carry-on prompt drops the second part of the User's request or leaves the earlier premature reply
  it("tells the carry-on round to finish the User's compound request in one reply", async () => {
    let round = 0;
    const run = runner(async (agent, request) => {
      round += 1;
      const mindId =
        request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ??
        request.prompt.match(/in note ([^\s:]+)/)?.[1] ??
        "";
      if (round === 1) {
        const first = structured<DrawnTaskResult>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        );
        await reportBatch(agent, mindId, first.task, first.sentences, first.passages);
        return { kind: "finished", reply: "25 down, ask me again for the rest." };
      }
      expect(request.prompt).toContain("finish the User's request");
      const rest = structured<DrawnTaskResult>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      let task = rest.task;
      let sentences = rest.sentences;
      let passages = rest.passages;
      while (sentences.length > 0) {
        const reported = await reportBatch(agent, mindId, task, sentences, passages);
        if (reported.task && reported.sentences && reported.sentences.length > 0) {
          task = reported.task;
          sentences = reported.sentences;
          passages = reported.passages;
        } else {
          break;
        }
      }
      return {
        kind: "finished",
        reply:
          "Checked all 35 sentences. Three worst problems:\n1. Problem A\n2. Problem B\n3. Problem C",
      };
    });

    const { core, mindId, ended } = await setupNote(run.adapter, { sentenceCount: 35 });
    const start = await core.askInNote({
      mindId,
      words: "Check this Note, then list the three worst problems.",
    });
    const done = await ended(1);

    expect(run.runs).toHaveLength(2);
    expect(done?.state).toBe("landed");
    expect(done?.reply).toContain("Three worst problems:");
    expect(done?.reply).toContain("1. Problem A");
    expect(done?.reply).not.toContain("ask me again");
    expect(await core.noteConversation(convOf(start))).toHaveLength(1);
  });

  // protects=a carry-on round that adds no new result stops cleanly with plain-word checked/unchecked counts (EN and ZH) and leaves the Check control ready for the rest (#4057); fails_when=the app loops forever, hides how many sentences remain, or leaves Check unavailable
  it.each([
    {
      language: "en" as const,
      expectedPartial: (done: number, left: number) =>
        `Checked ${done} sentences; ${left} sentences are still unchecked.`,
      expectedZero: "No sentences were checked; 30 sentences are still unchecked.",
      checkWord: "Check",
    },
    {
      language: "zh-CN" as const,
      expectedPartial: (done: number, left: number) => `已核对 ${done} 句，还有 ${left} 句未核对。`,
      expectedZero: "尚未核对任何句子，还有 30 句未核对。",
      checkWord: "核对",
    },
  ])(
    "stops with a plain-word count and keeps Check ready when a carry-on round adds nothing ($language)",
    async ({ language, expectedPartial, expectedZero, checkWord }) => {
      // Case A: Round 1 checks first batch of 30, Round 2 adds nothing.
      let roundA = 0;
      let firstBatchCount = 0;
      const runA = runner(async (agent, request) => {
        roundA += 1;
        const mindId =
          request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ??
          request.prompt.match(/in note ([^\s:]+)/)?.[1] ??
          "";
        if (roundA === 1) {
          const first = structured<DrawnTaskResult>(
            await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
          );
          firstBatchCount = first.sentences.length;
          await reportBatch(agent, mindId, first.task, first.sentences, first.passages);
          return { kind: "finished", reply: "Ask me again to finish the rest." };
        }
        return { kind: "finished", reply: "I did not check any more." };
      });
      const envA = await setupNote(runA.adapter, { sentenceCount: 30, language });
      await envA.core.askInNote({ mindId: envA.mindId, words: "Check this Note." });
      const doneA = await envA.ended(1);
      const remainingA = 30 - firstBatchCount;
      expect(firstBatchCount).toBeGreaterThan(0);
      expect(remainingA).toBeGreaterThan(0);
      expect(runA.runs).toHaveLength(2);
      expect(doneA?.state).toBe("landed");
      expect(doneA?.reply).toBe(expectedPartial(firstBatchCount, remainingA));
      const viewA = await noteCheckView(envA.core, envA.mindId, language);
      expect(viewA.wholeCheck).toBe(false);
      expect(viewA.button).toMatchObject({
        kind: "check",
        words: checkWord,
        count: String(remainingA),
      });

      // Case B: Round 1 calls check_mind_yourself and reports 0, Round 2 also reports 0.
      let roundB = 0;
      const runB = runner(async (agent, request) => {
        roundB += 1;
        const mindId =
          request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ??
          request.prompt.match(/in note ([^\s:]+)/)?.[1] ??
          "";
        if (roundB === 1) {
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } });
        }
        return { kind: "finished", reply: "Could not report anything." };
      });
      const envB = await setupNote(runB.adapter, { sentenceCount: 30, language });
      await envB.core.askInNote({ mindId: envB.mindId, words: "Check this Note." });
      const doneB = await envB.ended(1);
      expect(runB.runs).toHaveLength(2);
      expect(doneB?.state).toBe("landed");
      expect(doneB?.reply).toBe(expectedZero);
      const viewB = await noteCheckView(envB.core, envB.mindId, language);
      expect(viewB.wholeCheck).toBe(false);
      expect(viewB.button).toMatchObject({ kind: "check", words: checkWord, count: "30" });
    },
  );

  // protects=Condition 4: a round's reply is dropped ONLY when carrying on — a queued User message, an ask (endedAtAsk), or a failure/limit keeps the reply and does not carry on (#4057); fails_when=the app drops a reply when it didn't carry on, or carries on past a queued message, ask, or limit
  it("keeps the round reply and does not carry on when a User message is queued, the AI asked, or a limit hit", async () => {
    // 1. Queued User message while Round 1 runs.
    const checkedFirst = gate();
    const releaseRound1 = gate();
    const runQueued = runner(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      if (request.prompt.includes("Check this Note")) {
        const first = structured<DrawnTaskResult>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        );
        await reportBatch(agent, mindId, first.task, first.sentences, first.passages);
        checkedFirst.reached();
        await releaseRound1.shut;
        return { kind: "finished", reply: "First 25 checked; pausing for your next question." };
      }
      return { kind: "finished", reply: "Answering your queued follow-up." };
    });
    const envQueued = await setupNote(runQueued.adapter, { sentenceCount: 35 });
    const startQ = await envQueued.core.askInNote({
      mindId: envQueued.mindId,
      words: "Check this Note.",
    });
    await checkedFirst.at;
    await envQueued.core.askInNote({
      mindId: envQueued.mindId,
      conversationId: convOf(startQ),
      words: "Actually stop checking and explain crossing 1.",
    });
    releaseRound1.open();
    const turn1 = await envQueued.ended(1);
    const turn2 = await envQueued.ended(2);
    expect(turn1?.reply).toBe("First 25 checked; pausing for your next question.");
    expect(turn2?.reply).toBe("Answering your queued follow-up.");
    expect(runQueued.runs).toHaveLength(2);

    // 2. Round ends at an ask (endedAtAsk: true).
    const runAsk = runner(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const first = structured<DrawnTaskResult>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      await reportBatch(agent, mindId, first.task, first.sentences, first.passages);
      return {
        kind: "finished",
        reply: "Checked the first 25. Which folder should I use for the rest?",
        endedAtAsk: true,
      };
    });
    const envAsk = await setupNote(runAsk.adapter, { sentenceCount: 35 });
    await envAsk.core.askInNote({ mindId: envAsk.mindId, words: "Check this Note." });
    const doneAsk = await envAsk.ended(1);
    expect(runAsk.runs).toHaveLength(1);
    expect(doneAsk?.state).toBe("landed");
    expect(doneAsk?.reply).toBe("Checked the first 25. Which folder should I use for the rest?");

    // 3. Round ends because the model hit its own limit (endedBy: "plan-limit").
    const runLimit = runner(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const first = structured<DrawnTaskResult>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      await reportBatch(agent, mindId, first.task, first.sentences, first.passages);
      return {
        kind: "finished",
        reply: "Checked the first 25 before hitting the model limit.",
        endedBy: "plan-limit",
      };
    });
    const envLimit = await setupNote(runLimit.adapter, { sentenceCount: 35 });
    await envLimit.core.askInNote({ mindId: envLimit.mindId, words: "Check this Note." });
    const doneLimit = await envLimit.ended(1);
    expect(runLimit.runs).toHaveLength(1);
    expect(doneLimit?.reply).toBe("Checked the first 25 before hitting the model limit.");
    expect(doneLimit?.problem).toBe("plan-limit");
  });

  // protects=Stop stops a carried-on check immediately in Round 2 (preserving Round 1 marks) across every command-line AI (#4057); fails_when=Round 2 ignores Stop, spawns a Round 3, or drops Round 1 marks
  it.each(["claude-code", "codex", "opencode"] as const)(
    "stops immediately on Stop in round 2 on %s",
    async (agentClient) => {
      const inRound2 = gate();
      let round = 0;
      let firstStopBatch = 0;
      const runStop = runner(async (agent, request) => {
        round += 1;
        const mindId =
          request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ??
          request.prompt.match(/in note ([^\s:]+)/)?.[1] ??
          "";
        if (round === 1) {
          const first = structured<DrawnTaskResult>(
            await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
          );
          firstStopBatch = first.sentences.length;
          await reportBatch(agent, mindId, first.task, first.sentences, first.passages);
          return { kind: "finished", reply: "Ask me again." };
        }
        inRound2.reached();
        return new Promise<RunEnd>((resolve) => {
          const done = () => resolve({ kind: "finished", reply: "" });
          if (request.signal.aborted) done();
          else request.signal.addEventListener("abort", done, { once: true });
        });
      });

      const envStop = await setupNote(runStop.adapter, {
        sentenceCount: 35,
        client: agentClient,
      });
      const startStop = await envStop.core.askInNote({
        mindId: envStop.mindId,
        words: "Check this Note.",
      });
      await inRound2.at;
      await envStop.core.stopInNote(convOf(startStop));
      const stopped = await envStop.ended(1);

      expect(runStop.runs).toHaveLength(2);
      expect(stopped?.state).toBe("stopped");
      const viewStop = await noteCheckView(envStop.core, envStop.mindId);
      expect(firstStopBatch).toBeGreaterThan(0);
      expect(viewStop.health.supported).toBe(firstStopBatch);
      expect(viewStop.button).toMatchObject({ kind: "check", count: String(35 - firstStopBatch) });
    },
  );

  // protects=cumulative working-time limit counts across carry-on rounds as one request and surfaces timeout while preserving already-landed marks (#4057, #3955); fails_when=Round 2 gets a fresh full time limit
  it("shares the working-time limit across carry-on rounds", async () => {
    const runMsSeen: number[] = [];
    let timeRound = 0;
    const runTime = runner(async (agent, request) => {
      timeRound += 1;
      if (request.runMs !== undefined) runMsSeen.push(request.runMs);
      const mindId =
        request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ??
        request.prompt.match(/in note ([^\s:]+)/)?.[1] ??
        "";
      if (timeRound === 1) {
        const first = structured<DrawnTaskResult>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        );
        await reportBatch(agent, mindId, first.task, first.sentences, first.passages);
        await pause(120);
        return { kind: "finished", reply: "Ask me again." };
      }
      return new Promise<RunEnd>((resolve) => {
        const finish = () => resolve({ kind: "failed", reason: "timeout" });
        if (request.signal.aborted) finish();
        else request.signal.addEventListener("abort", finish, { once: true });
      });
    });

    const envTime = await setupNote(runTime.adapter, { sentenceCount: 35, runMs: 350 });
    await envTime.core.askInNote({ mindId: envTime.mindId, words: "Check this Note." });
    const timedOut = await envTime.ended(1);

    expect(runTime.runs).toHaveLength(2);
    expect(runMsSeen).toHaveLength(2);
    expect(runMsSeen[1] ?? 999).toBeLessThan(runMsSeen[0] ?? 0);
    // Marks from Round 1 stay landed; the timeout problem says why the request ended (#3955).
    expect(timedOut?.state).toBe("landed");
    expect(timedOut?.problem).toBe("timeout");
  });

  // protects=Condition 5: if the User edits the Note between carry-on rounds (editing an already-judged sentence, deleting an unjudged one, and adding a new one), the share treats them as the Check button's run does (#4057); fails_when=unchanged judged sentences are re-handed, deleted sentences are handed, or edited/added sentences are missed
  it("handles User edits between rounds just like the Check button's run", async () => {
    const editedSentence = "Harbour crossing 1 carried 10,999 passengers in 2025.";
    const addedSentence = "Harbour crossing 31 carried 10,031 passengers in 2025.";
    const round1Done = gate();
    const editDone = gate();
    const handedRound2: string[] = [];
    let firstEditBatch = 0;
    let round = 0;

    const run = runner(async (agent, request) => {
      round += 1;
      const mindId =
        request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ??
        request.prompt.match(/in note ([^\s:]+)/)?.[1] ??
        "";
      if (round === 1) {
        const first = structured<DrawnTaskResult>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        );
        firstEditBatch = first.sentences.length;
        await reportBatch(agent, mindId, first.task, first.sentences, first.passages);
        round1Done.reached();
        await editDone.shut;
        return { kind: "finished", reply: "First batch checked; ask me again for the rest." };
      }
      const next = structured<DrawnTaskResult>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      let task = next.task;
      let sentences = next.sentences;
      let passages = next.passages;
      while (sentences.length > 0) {
        for (const s of sentences) handedRound2.push(s.text);
        const reported = await reportBatch(agent, mindId, task, sentences, passages);
        if (reported.task && reported.sentences && reported.sentences.length > 0) {
          task = reported.task;
          sentences = reported.sentences;
          passages = reported.passages;
        } else {
          break;
        }
      }
      return { kind: "finished", reply: "Finished checking every sentence after your edits." };
    });

    const { core, mindId, mindClient, ended } = await setupNote(run.adapter, {
      sentenceCount: 30,
      extraReportLines: [editedSentence, addedSentence],
    });
    await core.askInNote({ mindId, words: "Check this Note." });
    await round1Done.at;

    // Between rounds: User edits sentence 1 in place, deletes the first unjudged sentence
    // (index `firstEditBatch`), and appends sentence 31 (leaving marks on untouched 2..firstEditBatch intact).
    const deletedIndex = firstEditBatch;
    const deletedSentenceNum = deletedIndex + 1;
    mindClient.doc.transact(() => {
      const fragment = mindClient.doc.getXmlFragment(MIND_CONTENT_FIELD);
      const firstPara = fragment.get(0);
      if (firstPara instanceof Y.XmlElement) {
        const textNode = firstPara.toArray().find((node) => node instanceof Y.XmlText);
        if (textNode instanceof Y.XmlText) {
          textNode.delete(0, textNode.length);
          textNode.insert(0, editedSentence);
        }
      }
      fragment.delete(deletedIndex, 1);
      const added = new Y.XmlElement("paragraph");
      added.setAttribute("id", "user-added-31");
      const addedText = new Y.XmlText();
      addedText.insert(0, addedSentence);
      added.insert(0, [addedText]);
      fragment.insert(fragment.length, [added]);
    });
    await mindClient.settled();
    editDone.open();

    const done = await ended(1);
    expect(run.runs).toHaveLength(2);
    expect(done?.state).toBe("landed");
    expect(done?.reply).toBe("Finished checking every sentence after your edits.");

    // Round 2 receives edited S1, untouched unjudged sentences after the deleted one, and newly added S31 —
    // never the deleted sentence and never already-judged unchanged S2..firstEditBatch!
    expect(handedRound2).toContain(editedSentence);
    expect(handedRound2).toContain(addedSentence);
    expect(handedRound2).toContain(sentenceFor(deletedSentenceNum + 1));
    expect(handedRound2).toContain(sentenceFor(30));
    expect(handedRound2).not.toContain(sentenceFor(deletedSentenceNum));
    expect(handedRound2).not.toContain(sentenceFor(2));
    expect(handedRound2).not.toContain(sentenceFor(firstEditBatch));
    expect(handedRound2).toHaveLength(30 - firstEditBatch - 1 + 2);

    const view = await noteCheckView(core, mindId);
    expect(view.wholeCheck).toBe(true);
    expect(view.button).toMatchObject({ kind: "checked", words: "Checked" });
  });
});
