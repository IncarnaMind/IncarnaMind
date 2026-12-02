/**
 * A check asked in a Note's conversation shares the Note's active `CheckShare` so
 * `check_mind_yourself` and `report_check` hand out sentences with pre-loaded Passages and chain
 * automatically until none are left, without double-judging beside the Check control and without
 * sending follow-up rounds on its own (#4057).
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
  type OwnAiCheckEnd,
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
  passages?: string[];
}

interface DrawnPassage {
  ref: string;
  passageId: string;
  text: string;
}

interface DrawnTaskResult {
  task: string;
  how?: string;
  sentences: DrawnSentence[];
  passages?: DrawnPassage[];
  checked?: {
    total?: number;
    supported?: number;
    canBeCited?: number;
    needLook?: number;
    notChecked?: number;
  };
}

interface ReportResult {
  marked: number;
  unconfirmed: number[];
  unreported: number[];
  next: string | null;
  task?: string;
  sentences?: DrawnSentence[];
  passages?: DrawnPassage[];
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
    extraReportLines = [],
  }: {
    sentenceCount: number;
    client?: "claude-code" | "codex" | "opencode";
    extraReportLines?: string[];
  },
) {
  const started = await startAgentsCore(checkingModel({}, []), { ownAi }, { modelSetUp: false });
  const { core } = started;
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
  const checkEnds: OwnAiCheckEnd[] = [];
  core.on("agents.ownCheck", (end) => checkEnds.push(end));
  const ended = (count = 1) =>
    expect
      .poll(() => turns.filter((turn) => turn.state !== "working").length, { timeout: 15_000 })
      .toBeGreaterThanOrEqual(count)
      .then(() => turns.filter((turn) => turn.state !== "working")[count - 1]);
  const counts = async () => {
    const view = await noteCheckView(core, mind.id);
    view.client.doc.destroy();
    return {
      supported: view.health.supported,
      notChecked: view.health.unexamined.length + view.health.unchecked.length,
    };
  };
  const cleanup = () => {
    mindClient.doc.destroy();
  };
  return { ...started, mindId: mind.id, mindClient, turns, checkEnds, ended, counts, cleanup };
}

/** Extracts the first [cite:...] token from a given or remembered Passage text, or cites via search. */
async function citeForSentence(
  agent: Agent,
  sentence: DrawnSentence,
  passages: DrawnPassage[] | undefined,
  memory?: Map<string, DrawnPassage>,
): Promise<string> {
  if (memory) {
    for (const p of passages ?? []) memory.set(p.ref, p);
  }
  for (const ref of sentence.passages ?? []) {
    const text = passages?.find((p) => p.ref === ref)?.text ?? memory?.get(ref)?.text ?? "";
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
  passages: DrawnPassage[] | undefined,
  memory?: Map<string, DrawnPassage>,
): Promise<ReportResult> {
  const results = [];
  for (const sentence of sentences) {
    const cite = await citeForSentence(agent, sentence, passages, memory);
    results.push({ n: sentence.n, verdict: "supported", cites: [cite] });
  }
  return structured<ReportResult>(
    await agent.callTool({
      name: "report_check",
      arguments: { mindId, task, results },
    }),
  );
}

describe("Note conversation shared check hand-overs (#4057)", () => {
  beforeAll(buildAgentShim);

  for (const client of ["claude-code", "codex", "opencode"] as const) {
    it(`hands out every sentence with Passages through report_check in one turn (${client})`, async () => {
      let checkMindCalls = 0;
      let batchesReported = 0;
      let sawAskAgainInstruction = false;
      const { adapter, runs } = runner(async (agent, request) => {
        const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
        const memory = new Map<string, DrawnPassage>();
        checkMindCalls += 1;
        const first = structured<DrawnTaskResult>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        );
        expect(first.sentences.length).toBeGreaterThan(0);
        expect(first.sentences.length).toBeLessThan(75);
        expect((first.passages ?? []).length).toBeGreaterThan(0);
        if (/ask again|call check_mind_yourself again/i.test(first.how ?? "")) {
          sawAskAgainInstruction = true;
        }
        let task = first.task;
        let sentences = first.sentences;
        let passages = first.passages;
        while (sentences.length > 0) {
          const reported = await reportBatch(agent, mindId, task, sentences, passages, memory);
          batchesReported += 1;
          expect(reported.marked).toBe(sentences.length);
          task = reported.task ?? "";
          sentences = reported.sentences ?? [];
          passages = reported.passages;
        }
        return { kind: "finished", reply: "All 75 sentences are supported." };
      });
      const { core, mindId, turns, ended, counts, cleanup } = await setupNote(adapter, {
        sentenceCount: 75,
        client,
      });
      try {
        const start = await core.askInNote({ mindId, words: "Check this Note." });
        expect(start.kind).toBe("started");
        const final = await ended(1);
        expect(final?.state).toBe("landed");
        expect(final?.reply).toBe("All 75 sentences are supported.");
        expect(runs).toHaveLength(1);
        expect(checkMindCalls).toBe(1);
        expect(batchesReported).toBeGreaterThanOrEqual(2);
        expect(sawAskAgainInstruction).toBe(false);
        const checkingDoings = turns
          .map((turn) => turn.doing)
          .filter(
            (doing): doing is { kind: "checking"; done: number; total: number } =>
              doing?.kind === "checking",
          );
        expect(checkingDoings.length).toBeGreaterThan(0);
        expect(checkingDoings.every((d) => d.total === 75)).toBe(true);
        const view = await counts();
        expect(view.supported).toBe(75);
        expect(view.notChecked).toBe(0);
      } finally {
        cleanup();
      }
    });
  }

  it("finishes a compound request in one turn through the hand-over", async () => {
    const { adapter, runs } = runner(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
      const first = structured<DrawnTaskResult>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      let task = first.task;
      let sentences = first.sentences;
      let passages = first.passages;
      while (sentences.length > 0) {
        const reported = await reportBatch(agent, mindId, task, sentences, passages);
        task = reported.task ?? "";
        sentences = reported.sentences ?? [];
        passages = reported.passages;
      }
      return {
        kind: "finished",
        reply:
          "Worst three problems:\n1. None found\n2. All 30 crossings matched\n3. Ready to send",
      };
    });
    const { core, mindId, ended, counts, cleanup } = await setupNote(adapter, {
      sentenceCount: 30,
      client: "claude-code",
    });
    try {
      await core.askInNote({
        mindId,
        words: "Check this Note, then list the three worst problems.",
      });
      const final = await ended(1);
      expect(final?.state).toBe("landed");
      expect(final?.reply).toContain("Worst three problems:");
      expect(runs).toHaveLength(1);
      const view = await counts();
      expect(view.supported).toBe(30);
    } finally {
      cleanup();
    }
  });

  it("hands back unreported sentences from an earlier batch and never falls through to a direct task", async () => {
    const { adapter, runs } = runner(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
      const first = structured<DrawnTaskResult>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      expect(first.sentences.length).toBeGreaterThanOrEqual(16);
      // Report only the first 8 sentences of batch 1, leaving the rest unreported.
      const partialCount = 8;
      const reported1 = await reportBatch(
        agent,
        mindId,
        first.task,
        first.sentences.slice(0, partialCount),
        first.passages,
      );
      expect(reported1.marked).toBe(partialCount);
      expect(reported1.unreported.length).toBe(first.sentences.length - partialCount);
      // Follow every hand-over batch to the end.
      let task = reported1.task ?? "";
      let sentences = reported1.sentences ?? [];
      let passages = reported1.passages;
      while (sentences.length > 0) {
        const next = await reportBatch(agent, mindId, task, sentences, passages);
        expect(next.marked).toBe(sentences.length);
        task = next.task ?? "";
        sentences = next.sentences ?? [];
        passages = next.passages;
      }
      // Call check_mind_yourself again: must give back batch 1's unreported sentences on the share,
      // never fall through to a direct task whose report would be refused.
      const recovery = structured<DrawnTaskResult>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      expect(recovery.sentences.length).toBe(first.sentences.length - partialCount);
      const recovered = await reportBatch(
        agent,
        mindId,
        recovery.task,
        recovery.sentences,
        recovery.passages,
      );
      expect(recovered.marked).toBe(recovery.sentences.length);
      expect(recovered.sentences ?? []).toHaveLength(0);
      // One more check_mind_yourself once everything is judged returns the checked summary cleanly.
      const done = structured<DrawnTaskResult>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      expect(done.sentences).toHaveLength(0);
      expect(done.checked).toBeDefined();
      expect((done.checked?.supported ?? 0) + (done.checked?.canBeCited ?? 0)).toBe(30);
      expect(done.checked?.needLook).toBe(0);
      expect(done.checked?.notChecked).toBe(0);
      return { kind: "finished", reply: "All 30 sentences landed." };
    });
    const { core, mindId, ended, counts, cleanup } = await setupNote(adapter, {
      sentenceCount: 30,
      client: "claude-code",
    });
    try {
      await core.askInNote({ mindId, words: "Check this Note." });
      const final = await ended(1);
      expect(final?.state).toBe("landed");
      expect(final?.reply).toBe("All 30 sentences landed.");
      expect(runs).toHaveLength(1);
      const view = await counts();
      expect(view.supported).toBe(30);
      expect(view.notChecked).toBe(0);
    } finally {
      cleanup();
    }
  });

  it("shares one CheckShare when the Check control is pressed while a conversation holds a batch", async () => {
    const convHeld = gate();
    const btnDone = gate();
    const convTexts = new Set<string>();
    const btnTexts = new Set<string>();
    let convDoneCount = 0;

    const { adapter } = runner(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
      const isCheckButton = request.prompt.includes("The User pressed Check");
      if (!isCheckButton) {
        const first = structured<DrawnTaskResult>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        );
        for (const s of first.sentences) convTexts.add(s.text);
        convHeld.reached();
        await btnDone.shut;
        let task = first.task;
        let sentences = first.sentences;
        let passages = first.passages;
        while (sentences.length > 0) {
          const reported = await reportBatch(agent, mindId, task, sentences, passages);
          convDoneCount += reported.marked;
          task = reported.task ?? "";
          sentences = reported.sentences ?? [];
          passages = reported.passages;
          for (const s of sentences) convTexts.add(s.text);
        }
        return { kind: "finished", reply: "Conversation finished its share." };
      }
      const first = structured<DrawnTaskResult>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      let task = first.task;
      let sentences = first.sentences;
      let passages = first.passages;
      while (sentences.length > 0) {
        for (const s of sentences) btnTexts.add(s.text);
        const reported = await reportBatch(agent, mindId, task, sentences, passages);
        task = reported.task ?? "";
        sentences = reported.sentences ?? [];
        passages = reported.passages;
      }
      return { kind: "finished", reply: "Check control done." };
    });

    const { core, mindId, checkEnds, ended, counts, cleanup } = await setupNote(adapter, {
      sentenceCount: 75,
      client: "claude-code",
    });
    try {
      await core.askInNote({ mindId, words: "Check this Note." });
      await convHeld.at;
      const started = await core.checkWithOwnAi(mindId);
      expect(started.kind).toBe("started");
      await expect.poll(() => checkEnds.length, { timeout: 15_000 }).toBe(1);
      expect(checkEnds[0]?.outcome).toBe("landed");
      btnDone.open();
      const convEnd = await ended(1);
      expect(convEnd?.state).toBe("landed");
      // Neither side ever received a sentence held by the other.
      const overlap = [...convTexts].filter((text) => btnTexts.has(text));
      expect(overlap).toHaveLength(0);
      expect(convTexts.size).toBeGreaterThan(0);
      expect(btnTexts.size).toBeGreaterThan(0);
      expect(convTexts.size + btnTexts.size).toBe(75);
      expect(convDoneCount).toBe(convTexts.size);
      const view = await counts();
      expect(view.supported).toBe(75);
      expect(view.notChecked).toBe(0);
    } finally {
      cleanup();
    }
  });

  it("shares one CheckShare when a conversation checks while the Check control holds a batch", async () => {
    const btnHeld = gate();
    const convDone = gate();
    const btnTexts = new Set<string>();
    const convTexts = new Set<string>();
    let firstBtnWorker = true;

    const { adapter } = runner(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
      const isCheckButton = request.prompt.includes("The User pressed Check");
      if (isCheckButton) {
        const isFirst = firstBtnWorker;
        firstBtnWorker = false;
        if (!isFirst) {
          // Wait until the first worker and conversation are done so only the first holds a batch first.
          await convDone.shut;
        }
        const first = structured<DrawnTaskResult>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        );
        for (const s of first.sentences) btnTexts.add(s.text);
        if (isFirst) {
          btnHeld.reached();
          await convDone.shut;
        }
        let task = first.task;
        let sentences = first.sentences;
        let passages = first.passages;
        while (sentences.length > 0) {
          const reported = await reportBatch(agent, mindId, task, sentences, passages);
          task = reported.task ?? "";
          sentences = reported.sentences ?? [];
          passages = reported.passages;
          for (const s of sentences) btnTexts.add(s.text);
        }
        return { kind: "finished", reply: "Check control done." };
      }
      const first = structured<DrawnTaskResult>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      let task = first.task;
      let sentences = first.sentences;
      let passages = first.passages;
      while (sentences.length > 0) {
        for (const s of sentences) convTexts.add(s.text);
        const reported = await reportBatch(agent, mindId, task, sentences, passages);
        task = reported.task ?? "";
        sentences = reported.sentences ?? [];
        passages = reported.passages;
      }
      return { kind: "finished", reply: "Conversation finished remaining share." };
    });

    const { core, mindId, checkEnds, ended, counts, cleanup } = await setupNote(adapter, {
      sentenceCount: 40,
      client: "claude-code",
    });
    try {
      const started = await core.checkWithOwnAi(mindId);
      expect(started.kind).toBe("started");
      await btnHeld.at;
      await core.askInNote({ mindId, words: "Check this Note." });
      const convEnd = await ended(1);
      expect(convEnd?.state).toBe("landed");
      convDone.open();
      await expect.poll(() => checkEnds.length, { timeout: 15_000 }).toBe(1);
      expect(checkEnds[0]?.outcome).toBe("landed");
      const overlap = [...btnTexts].filter((text) => convTexts.has(text));
      expect(overlap).toHaveLength(0);
      expect(btnTexts.size).toBeGreaterThan(0);
      expect(convTexts.size).toBeGreaterThan(0);
      expect(btnTexts.size + convTexts.size).toBe(40);
      const view = await counts();
      expect(view.supported).toBe(40);
      expect(view.notChecked).toBe(0);
    } finally {
      cleanup();
    }
  });

  it("keeps the AI's own answer and sends nothing more when only one figure was asked about", async () => {
    const { adapter, runs } = runner(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
      const first = structured<DrawnTaskResult>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      const onlyFirst = first.sentences.slice(0, 1);
      await reportBatch(agent, mindId, first.task, onlyFirst, first.passages);
      return {
        kind: "finished",
        reply: "Yes — crossing 1 carried 10,001 passengers in 2025.",
      };
    });
    const { core, mindId, ended, counts, cleanup } = await setupNote(adapter, {
      sentenceCount: 40,
      client: "claude-code",
    });
    try {
      const start = await core.askInNote({
        mindId,
        words: "Is the passenger figure for crossing 1 right?",
      });
      const final = await ended(1);
      expect(final?.state).toBe("landed");
      expect(final?.reply).toBe("Yes — crossing 1 carried 10,001 passengers in 2025.");
      expect(runs).toHaveLength(1);
      const saved = await core.noteConversation(convOf(start));
      expect(saved.map((turn) => turn.reply)).toEqual([
        "Yes — crossing 1 carried 10,001 passengers in 2025.",
      ]);
      // The rest remain not checked for the Note's Check control.
      const view = await counts();
      expect(view.supported).toBe(1);
      expect(view.notChecked).toBe(39);
    } finally {
      cleanup();
    }
  });

  it("keeps checked marks on Stop in the middle and lets the Check control check only what is left", async () => {
    const afterFirstBatch = gate();
    const btnDrawn = new Set<string>();
    const { adapter, runs } = runner(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
      const isCheckButton = request.prompt.includes("The User pressed Check");
      if (!isCheckButton) {
        const first = structured<DrawnTaskResult>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        );
        await reportBatch(agent, mindId, first.task, first.sentences, first.passages);
        afterFirstBatch.reached();
        await new Promise<void>((resolve) => {
          if (request.signal.aborted) resolve();
          else request.signal.addEventListener("abort", () => resolve(), { once: true });
        });
        return { kind: "failed", reason: "other" };
      }
      const first = structured<DrawnTaskResult>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      let task = first.task;
      let sentences = first.sentences;
      let passages = first.passages;
      while (sentences.length > 0) {
        for (const s of sentences) btnDrawn.add(s.text);
        const reported = await reportBatch(agent, mindId, task, sentences, passages);
        task = reported.task ?? "";
        sentences = reported.sentences ?? [];
        passages = reported.passages;
      }
      return { kind: "finished", reply: "Checked the rest." };
    });
    const { core, mindId, checkEnds, ended, counts, cleanup } = await setupNote(adapter, {
      sentenceCount: 30,
      client: "claude-code",
    });
    try {
      const start = await core.askInNote({ mindId, words: "Check this Note." });
      await afterFirstBatch.at;
      await core.stopInNote(convOf(start));
      const stopped = await ended(1);
      expect(stopped?.state).toBe("stopped");
      expect(runs).toHaveLength(1);
      const mid = await counts();
      expect(mid.supported).toBeGreaterThan(0);
      expect(mid.notChecked).toBe(30 - mid.supported);
      // Now press Check: it must check ONLY the remaining not-checked sentences.
      const started = await core.checkWithOwnAi(mindId);
      expect(started.kind).toBe("started");
      await expect.poll(() => checkEnds.length, { timeout: 15_000 }).toBe(1);
      expect(btnDrawn.size).toBe(mid.notChecked);
      const after = await counts();
      expect(after.supported).toBe(30);
      expect(after.notChecked).toBe(0);
    } finally {
      cleanup();
    }
  });

  it("handles User edits between hand-overs without re-judging unchanged sentences", async () => {
    const editedSentence = "Harbour crossing 2 carried 99,999 passengers in 2025.";
    const addedSentence = "Harbour crossing 99 carried 10,099 passengers in 2025.";
    const afterFirstBatch = gate();
    const edited = gate();
    const seen = new Map<string, number>();

    const { adapter } = runner(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
      const first = structured<DrawnTaskResult>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      for (const s of first.sentences) seen.set(s.text, (seen.get(s.text) ?? 0) + 1);
      const firstReported = await reportBatch(
        agent,
        mindId,
        first.task,
        first.sentences,
        first.passages,
      );
      afterFirstBatch.reached();
      await edited.shut;
      // After the User edits, report_check's held batch may be invalidated by edits; call
      // check_mind_yourself again to pick up the edited, added, and remaining sentences.
      let task = firstReported.task ?? "";
      let sentences = firstReported.sentences ?? [];
      let passages = firstReported.passages;
      while (sentences.length > 0) {
        const res = await agent.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task,
            results: await Promise.all(
              sentences.map(async (s) => ({
                n: s.n,
                verdict: "supported",
                cites: [await citeForSentence(agent, s, passages)],
              })),
            ),
          },
        });
        const r = res as { isError?: boolean; structuredContent?: ReportResult };
        if (r.isError) {
          const fresh = structured<DrawnTaskResult>(
            await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
          );
          task = fresh.task;
          sentences = fresh.sentences;
          passages = fresh.passages;
          continue;
        }
        for (const s of sentences) seen.set(s.text, (seen.get(s.text) ?? 0) + 1);
        task = r.structuredContent?.task ?? "";
        sentences = r.structuredContent?.sentences ?? [];
        passages = r.structuredContent?.passages;
      }
      // One follow-up check_mind_yourself picks up edited + added sentences if not yet drawn.
      const tail = structured<DrawnTaskResult>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      task = tail.task;
      sentences = tail.sentences;
      passages = tail.passages;
      while (sentences.length > 0) {
        for (const s of sentences) seen.set(s.text, (seen.get(s.text) ?? 0) + 1);
        const next = await reportBatch(agent, mindId, task, sentences, passages);
        task = next.task ?? "";
        sentences = next.sentences ?? [];
        passages = next.passages;
      }
      return { kind: "finished", reply: "Checked after edits." };
    });

    const { core, mindId, mindClient, ended, counts, cleanup } = await setupNote(adapter, {
      sentenceCount: 25,
      client: "claude-code",
      extraReportLines: [editedSentence, addedSentence],
    });
    try {
      await core.askInNote({ mindId, words: "Check this Note." });
      await afterFirstBatch.at;
      mindClient.doc.transact(() => {
        const fragment = mindClient.doc.getXmlFragment(MIND_CONTENT_FIELD);
        const second = fragment.get(1);
        if (second instanceof Y.XmlElement) {
          const child = second.get(0);
          if (child instanceof Y.XmlText) {
            child.delete(0, child.length);
            child.insert(0, editedSentence);
          }
        }
        fragment.delete(2, 1);
        const extra = new Y.XmlElement("paragraph");
        extra.setAttribute("id", "added-between-handovers");
        extra.insert(0, [new Y.XmlText(addedSentence)]);
        fragment.insert(fragment.length, [extra]);
      });
      await mindClient.settled();
      edited.open();
      const final = await ended(1);
      expect(final?.state).toBe("landed");
      expect(seen.get(sentenceFor(1))).toBe(1);
      expect(seen.get(editedSentence)).toBe(1);
      expect(seen.get(addedSentence)).toBe(1);
      const view = await counts();
      expect(view.supported).toBe(25);
      expect(view.notChecked).toBe(0);
    } finally {
      cleanup();
    }
  });

  it("sends each Passage once per session, reuses its ref in later batches, and recovers it via read_passages after compaction", async () => {
    let firstHow = "";
    let secondNext = "";
    let batch1PassageIds: string[] = [];
    let batch2PassageIds: string[] = [];
    let reusedRef = "";
    let rereadResult: {
      passages: { passageId: string; text: string }[];
    } | null = null;
    const { adapter } = runner(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
      const memory = new Map<string, DrawnPassage>();
      const first = structured<DrawnTaskResult>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      firstHow = first.how ?? "";
      batch1PassageIds = (first.passages ?? []).map((p) => p.passageId);
      for (const p of first.passages ?? []) memory.set(p.ref, p);
      expect(batch1PassageIds.length).toBeGreaterThan(0);

      const reported1 = await reportBatch(
        agent,
        mindId,
        first.task,
        first.sentences,
        first.passages,
        memory,
      );
      secondNext = reported1.next ?? "";
      batch2PassageIds = (reported1.passages ?? []).map((p) => p.passageId);
      const batch2Sentences = reported1.sentences ?? [];
      expect(batch2Sentences.length).toBeGreaterThan(0);

      // Find a ref referenced by batch 2 that was already handed in batch 1 (and NOT resent).
      const batch2RefsSent = new Set((reported1.passages ?? []).map((p) => p.ref));
      const foundReused = batch2Sentences
        .flatMap((s) => s.passages ?? [])
        .find((ref) => memory.has(ref) && !batch2RefsSent.has(ref));
      expect(foundReused).toBeDefined();
      reusedRef = foundReused ?? "";

      // Simulate compaction: ask read_passages with the session ref directly (without passageId UUID).
      rereadResult = structured<{ passages: { passageId: string; text: string }[] }>(
        await agent.callTool({
          name: "read_passages",
          arguments: { passageId: reusedRef },
        }),
      );
      expect(rereadResult.passages).toHaveLength(1);
      expect(rereadResult.passages[0]?.passageId).toBe(memory.get(reusedRef)?.passageId);
      expect(rereadResult.passages[0]?.text).toContain("[cite:");

      // Use a handle from the re-read Passage to finish checking the remaining batches.
      let task = reported1.task ?? "";
      let sentences = batch2Sentences;
      let passages = reported1.passages;
      while (sentences.length > 0) {
        const next = await reportBatch(agent, mindId, task, sentences, passages, memory);
        task = next.task ?? "";
        sentences = next.sentences ?? [];
        passages = next.passages;
      }
      return { kind: "finished", reply: "Recovered compacted Passage and finished." };
    });

    const { core, mindId, ended, counts, cleanup } = await setupNote(adapter, {
      sentenceCount: 75,
      client: "claude-code",
    });
    try {
      await core.askInNote({ mindId, words: "Check this Note." });
      const final = await ended(1);
      expect(final?.state).toBe("landed");
      expect(final?.reply).toBe("Recovered compacted Passage and finished.");
      expect(firstHow).toContain("read_passages");
      expect(firstHow).toContain("stay valid");
      // The compaction/read_passages line is sent once on the first hand-over, not in every batch.
      expect(secondNext).not.toContain("read_passages");
      expect(reusedRef).toMatch(/^P\d+$/);
      // No Passage handed in batch 1 was resent in batch 2.
      const batch1Set = new Set(batch1PassageIds);
      expect(batch2PassageIds.filter((id) => batch1Set.has(id))).toEqual([]);
      const view = await counts();
      expect(view.supported).toBe(75);
      expect(view.notChecked).toBe(0);
    } finally {
      cleanup();
    }
  });

  it("forgets handed Passages on compaction so later batches re-send them while read_passages still resolves earlier refs", async () => {
    let batch1PassageIds: string[] = [];
    let batch2PassageIds: string[] = [];
    let batch1FirstRef = "";
    let batch1FirstId = "";
    let rereadAfterCompactionId = "";
    const { adapter } = runner(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
      const memory = new Map<string, DrawnPassage>();
      const first = structured<DrawnTaskResult>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      batch1PassageIds = (first.passages ?? []).map((p) => p.passageId);
      batch1FirstRef = first.passages?.[0]?.ref ?? "";
      batch1FirstId = first.passages?.[0]?.passageId ?? "";
      for (const p of first.passages ?? []) memory.set(p.ref, p);

      // Program reports context compaction before the next batch is drawn.
      request.progress?.({ kind: "compacting" });
      request.progress?.({ kind: "compacted" });

      const reported1 = await reportBatch(
        agent,
        mindId,
        first.task,
        first.sentences,
        first.passages,
        memory,
      );
      batch2PassageIds = (reported1.passages ?? []).map((p) => p.passageId);

      // Earlier ref still resolves through read_passages after compaction.
      const reread = structured<{ passages: { passageId: string; text: string }[] }>(
        await agent.callTool({ name: "read_passages", arguments: { passageId: batch1FirstRef } }),
      );
      rereadAfterCompactionId = reread.passages[0]?.passageId ?? "";

      let task = reported1.task ?? "";
      let sentences = reported1.sentences ?? [];
      let passages = reported1.passages;
      while (sentences.length > 0) {
        const next = await reportBatch(agent, mindId, task, sentences, passages, memory);
        task = next.task ?? "";
        sentences = next.sentences ?? [];
        passages = next.passages;
      }
      return { kind: "finished", reply: "Re-sent after compaction." };
    });

    const { core, mindId, ended, counts, cleanup } = await setupNote(adapter, {
      sentenceCount: 75,
      client: "claude-code",
    });
    try {
      await core.askInNote({ mindId, words: "Check this Note." });
      const final = await ended(1);
      expect(final?.state).toBe("landed");
      expect(final?.reply).toBe("Re-sent after compaction.");
      // After compaction, batch 2 re-sent Passages that batch 1 had already sent.
      const batch1Set = new Set(batch1PassageIds);
      expect(batch2PassageIds.some((id) => batch1Set.has(id))).toBe(true);
      expect(rereadAfterCompactionId).toBe(batch1FirstId);
      const view = await counts();
      expect(view.supported).toBe(75);
      expect(view.notChecked).toBe(0);
    } finally {
      cleanup();
    }
  });

  it("keeps Check button packing unchanged (FIRST_DRAW, per-batch refs, 1200-char clip, no session note)", async () => {
    let firstCount = 0;
    let firstHow = "";
    let secondNext = "";
    let batch1FirstRef = "";
    let batch2FirstRef = "";
    let btnPassageText = "";
    let convPassageText = "";
    const longParagraph = [
      "Harbour crossing 1 carried 10,001 passengers in 2025.",
      ...Array.from(
        { length: 28 },
        (_, i) =>
          `Additional harbour operations note number ${i + 1} recorded steady tidal clearance along the outer berth.`,
      ),
      "Harbour crossing 2 carried 10,002 passengers in 2025.",
    ].join(" ");
    const { adapter } = runner(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
      const isCheckButton = request.prompt.includes("The User pressed Check");
      const first = structured<DrawnTaskResult>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      if (!isCheckButton) {
        convPassageText = first.passages?.[0]?.text ?? "";
        return { kind: "finished", reply: "Saw whole Passage." };
      }
      firstCount = first.sentences.length;
      firstHow = first.how ?? "";
      batch1FirstRef = first.passages?.[0]?.ref ?? "";
      btnPassageText = first.passages?.[0]?.text ?? "";
      let task = first.task;
      let sentences = first.sentences;
      let passages = first.passages;
      let step = 0;
      while (sentences.length > 0) {
        const reported = await reportBatch(agent, mindId, task, sentences, passages);
        if (step === 0 && (reported.sentences?.length ?? 0) > 0) {
          secondNext = reported.next ?? "";
          batch2FirstRef = reported.passages?.[0]?.ref ?? "";
        }
        step += 1;
        task = reported.task ?? "";
        sentences = reported.sentences ?? [];
        passages = reported.passages;
      }
      return { kind: "finished", reply: "Check button done." };
    });

    const { core, mindId, checkEnds, ended, counts, cleanup } = await setupNote(adapter, {
      sentenceCount: 15,
      client: "claude-code",
      extraReportLines: [longParagraph],
    });
    try {
      await core.askInNote({ mindId, words: "Check this Note." });
      await ended(1);
      const started = await core.checkWithOwnAi(mindId);
      expect(started.kind).toBe("started");
      await expect.poll(() => checkEnds.length, { timeout: 15_000 }).toBe(1);
      expect(checkEnds[0]?.outcome).toBe("landed");
      expect(firstCount).toBe(3);
      expect(firstHow).not.toContain("compacted");
      expect(secondNext).not.toContain("compacted");
      expect(batch1FirstRef).toBe("P1");
      expect(batch2FirstRef).toBe("P1");
      // Conversation sends the whole Passage (no ellipsis clip); Check button keeps its 1,200-char clip.
      expect(convPassageText).not.toContain("…");
      expect(btnPassageText).toContain("…");
      const view = await counts();
      expect(view.supported).toBe(15);
      expect(view.notChecked).toBe(0);
    } finally {
      cleanup();
    }
  });
});
