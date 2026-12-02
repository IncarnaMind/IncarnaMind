/**
 * A check asked in a Note's conversation shares the Note's active `CheckShare` so
 * `check_mind_yourself` and `report_check` hand out sentences with pre-loaded Passages and chain
 * automatically until none are left, without double-judging beside the Check control, and carries
 * on automatically whenever sentences remain unlanded at the end of a turn (#4057).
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
import { note, takeResultOff, writeMind } from "../helpers/minds";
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
  how?: string;
  sentences?: DrawnSentence[];
  passages?: DrawnPassage[];
  left?: number;
  counts?: {
    total?: number;
    supported?: number;
    canBeCited?: number;
    needLook?: number;
    notChecked?: number;
  };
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
    paddedSectionChars = 0,
    ownAiRunMs,
  }: {
    sentenceCount: number;
    client?: "claude-code" | "codex" | "opencode";
    extraReportLines?: string[];
    paddedSectionChars?: number;
    ownAiRunMs?: number;
  },
) {
  const started = await startAgentsCore(
    checkingModel({}, []),
    { ownAi, ...(ownAiRunMs !== undefined && { ownAiRunMs }) },
    { modelSetUp: false },
  );
  const { core } = started;
  const sources = await createSourceFolder();
  const harbour = await core.createLibraryGroup({ name: "Harbour", description: "" });
  if (paddedSectionChars > 0) {
    const groupSize = 25;
    const filler = "Operational log detail verifying berth clearance and tide tables. ".repeat(
      Math.ceil(paddedSectionChars / 66),
    );
    const files: string[] = [];
    for (let start = 1; start <= sentenceCount; start += groupSize) {
      const end = Math.min(sentenceCount, start + groupSize - 1);
      const section = [
        `# Terminal ${Math.ceil(start / groupSize)}`,
        ...Array.from(
          { length: end - start + 1 },
          (_, offset) => `${sentenceFor(start + offset)} ${filler.slice(0, paddedSectionChars)}`,
        ),
      ].join("\n\n");
      files.push(
        await writeSourceFile(
          sources,
          `Terminal-${String(start).padStart(3, "0")}.md`,
          `${section}\n`,
        ),
      );
    }
    const added = await addAndProcess(core, files);
    for (const doc of added) await core.assignDocumentGroup(doc.id, harbour.id);
  } else {
    const reportBody = [reportMarkdown(sentenceCount), ...extraReportLines].join("\n\n");
    const [report] = await addAndProcess(core, [
      await writeSourceFile(sources, "HarbourReport.md", `${reportBody}\n`),
    ]);
    if (!report) throw new Error("Report was not added.");
    await core.assignDocumentGroup(report.id, harbour.id);
  }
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
  const ended = (count = 1, timeout = 30_000) =>
    expect
      .poll(() => turns.filter((turn) => turn.state !== "working").length, { timeout })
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

  it("hands back unreported sentences first on the next page and never falls through to a direct task", async () => {
    let redoNext: string | null = null;
    let redoFirstText = "";
    const { adapter, runs } = runner(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
      const memory = new Map<string, DrawnPassage>();
      const first = structured<DrawnTaskResult>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      expect(first.sentences.length).toBeGreaterThanOrEqual(16);
      for (const p of first.passages ?? []) memory.set(p.ref, p);
      // Report only the first 8 sentences of batch 1, leaving the rest of batch 1 unreported.
      const partialCount = 8;
      const skippedInFirst = first.sentences.length - partialCount;
      const reported1 = await reportBatch(
        agent,
        mindId,
        first.task,
        first.sentences.slice(0, partialCount),
        first.passages,
        memory,
      );
      expect(reported1.marked).toBe(partialCount);
      expect(reported1.unreported.length).toBe(skippedInFirst);
      // #4003 redo-first: unreported sentences come FIRST on the next page, numbered from 1.
      redoNext = reported1.next;
      redoFirstText = reported1.sentences?.[0]?.text ?? "";
      expect(reported1.sentences?.length ?? 0).toBeGreaterThanOrEqual(skippedInFirst);
      expect(reported1.sentences?.[0]?.n).toBe(1);
      expect(redoFirstText).toBe(sentenceFor(partialCount + 1));
      expect(reported1.task).not.toBe(first.task);
      // Now abandon reported1's task and call check_mind_yourself directly: must give back all
      // unlanded sentences on the share, never fall through to a direct task.
      const recovery = structured<DrawnTaskResult>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      expect(recovery.sentences.length).toBeGreaterThan(0);
      expect(recovery.sentences[0]?.n).toBe(1);
      expect(recovery.how).toContain("IncarnaMind holds 8 results of this check");
      let task = recovery.task;
      let sentences = recovery.sentences;
      let passages = recovery.passages;
      let lastReport: ReportResult | null = null;
      while (sentences.length > 0) {
        const next = await reportBatch(agent, mindId, task, sentences, passages, memory);
        expect(next.marked).toBe(sentences.length);
        lastReport = next;
        task = next.task ?? "";
        sentences = next.sentences ?? [];
        passages = next.passages;
      }
      expect((lastReport?.counts?.supported ?? 0) + (lastReport?.counts?.canBeCited ?? 0)).toBe(30);
      expect(lastReport?.counts?.notChecked).toBe(0);
      expect(lastReport?.next).toContain("This check is done:");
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
      expect(redoNext).toContain("IncarnaMind holds 8 results of this check");
      expect(redoNext).toContain("come first: your report gave them no result.");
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

  it("keeps the AI's own answer and sends nothing more when a question doesn't open a Note check", async () => {
    const { adapter, runs } = runner(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
      await agent.callTool({ name: "read_mind", arguments: { mindId } });
      await agent.callTool({ name: "search", arguments: { query: "crossing 1" } });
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
      // No Check marks were written on the Note.
      const view = await counts();
      expect(view.supported).toBe(0);
      expect(view.notChecked).toBe(0);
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
      expect(secondNext).toContain("More sentences of the note follow");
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

  // protects=Conversation check #4003 protocol on CheckShare (#4057): every page starts numbering
  // at 1 under its own task with full repeated rules, live facts line, folded left: 0 owed-report
  // wording (no duplicate next sentence), and final counts + countedStands at the end;
  // fails_when=numbers leak across tasks, rules aren't repeated, facts or left: 0 wording breaks,
  // or final report omits counts/countedStands.
  it("uses per-task 1..K numbering, repeated rules, facts line, folded left: 0 wording, and final counts across 500 sentences", async () => {
    const batches: {
      task: string;
      sentences: DrawnSentence[];
      left: number | undefined;
      next: string | null;
      how: string | undefined;
      fromReport: boolean;
    }[] = [];
    const finalReports: ReportResult[] = [];
    const { adapter } = runner(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
      const memory = new Map<string, DrawnPassage>();
      const first = structured<DrawnTaskResult & { left?: number }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      batches.push({
        task: first.task,
        sentences: first.sentences,
        left: first.left,
        next: null,
        how: first.how,
        fromReport: false,
      });
      let task = first.task;
      let sentences = first.sentences;
      let passages = first.passages;
      while (sentences.length > 0) {
        const reported = await reportBatch(agent, mindId, task, sentences, passages, memory);
        if ((reported.sentences?.length ?? 0) > 0) {
          batches.push({
            task: reported.task ?? "",
            sentences: reported.sentences ?? [],
            left: reported.left,
            next: reported.next,
            how: reported.how,
            fromReport: true,
          });
        } else {
          finalReports.push(reported);
        }
        task = reported.task ?? "";
        sentences = reported.sentences ?? [];
        passages = reported.passages;
      }
      return { kind: "finished", reply: "Checked all 500 sentences." };
    });

    const { core, mindId, ended, counts, cleanup } = await setupNote(adapter, {
      sentenceCount: 500,
      client: "opencode",
      paddedSectionChars: 1800,
    });
    try {
      await core.askInNote({ mindId, words: "Check this Note." });
      const final = await ended(1, 45_000);
      expect(final?.state).toBe("landed");
      expect(batches.length).toBeGreaterThan(8);

      const seenTexts = new Set<string>();
      for (const batch of batches) {
        // Per-task numbering starts at 1 on every page under its own task (#4003).
        expect(batch.sentences[0]?.n).toBe(1);
        for (let i = 0; i < batch.sentences.length; i += 1) {
          expect(batch.sentences[i]?.n).toBe(i + 1);
          seenTexts.add(batch.sentences[i]?.text ?? "");
        }
      }
      expect(seenTexts.size).toBe(500);

      const reportBatches = batches.filter((b) => b.fromReport);
      expect(reportBatches.length).toBeGreaterThan(1);
      for (const mid of reportBatches.slice(0, -1)) {
        expect(mid.left).toBeGreaterThan(0);
        // Full rules repeated on every handed page (#4003).
        expect(mid.how).toContain("These rules are the same as before, repeated here");
        expect(mid.how).toContain("Judge every sentence below by these rules");
        // Live facts line with folded remaining count and no duplicate "More sentences" line.
        expect(mid.next).toContain("IncarnaMind holds ");
        expect(mid.next).toContain(`${mid.left} left after`);
        expect(mid.next).toContain("report_check using this task");
        expect(mid.next).not.toContain("More sentences of the note follow");
      }

      const last = reportBatches.at(-1);
      expect(last?.left).toBe(0);
      expect(last?.how).toContain("These rules are the same as before, repeated here");
      expect(last?.next).toContain("IncarnaMind holds ");
      expect(last?.next).toContain("Below are the last ");
      expect(last?.next).toContain("report_check using this task before replying");
      expect(last?.next).toContain("nothing is left after");
      expect(last?.next).not.toContain("More sentences of the note follow");

      // Final report_check delivers page counts + counted + countedStands (#4003).
      const finalReport = finalReports.at(-1);
      expect((finalReport?.counts?.supported ?? 0) + (finalReport?.counts?.canBeCited ?? 0)).toBe(
        500,
      );
      expect(finalReport?.counts?.notChecked).toBe(0);
      expect(finalReport?.next).toContain("This check is done:");
      expect(finalReport?.next).toContain("Every result of this check stands");

      const view = await counts();
      expect(view.supported).toBe(500);
      expect(view.notChecked).toBe(0);
    } finally {
      cleanup();
    }
  }, 60_000);

  // protects=Carry-on net counts pending from what landed, not `left` (#4057): when the last batch
  // is handed over (`left: 0`) and the model replies without calling `report_check`, the app carries
  // on once with the exact unlanded count so the scripted model reports them and reaches 500 of 500;
  // fails_when=pending relies on `left === 0` and lets the bogus "all 500 checked" reply land.
  it("carries on once when the final left: 0 batch is handed over without report_check and finishes 500 of 500", async () => {
    let skippedFinalBatch = false;
    let skippedCount = 0;
    // Shared across resumed rounds of the same conversation session, like the AI's own context.
    const sessionMemory = new Map<string, DrawnPassage>();
    const { adapter, runs } = runner(async (agent, request) => {
      const mindId =
        request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ??
        request.prompt.match(/note ([a-f0-9-]+):/)?.[1] ??
        "";
      const first = structured<DrawnTaskResult & { left?: number }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      let task = first.task;
      let sentences = first.sentences;
      let passages = first.passages;
      let left = first.left ?? 0;
      for (const p of passages ?? []) sessionMemory.set(p.ref, p);
      while (sentences.length > 0) {
        if (!skippedFinalBatch && left === 0) {
          skippedFinalBatch = true;
          skippedCount = sentences.length;
          return {
            kind: "finished",
            reply: "I checked all 500 sentences, and every mark is now in the Note.",
          };
        }
        const next = await reportBatch(agent, mindId, task, sentences, passages, sessionMemory);
        task = next.task ?? "";
        sentences = next.sentences ?? [];
        passages = next.passages;
        left = next.left ?? 0;
        for (const p of passages ?? []) sessionMemory.set(p.ref, p);
      }
      return { kind: "finished", reply: "All 500 sentences are now checked." };
    });

    const { core, mindId, ended, counts, cleanup } = await setupNote(adapter, {
      sentenceCount: 500,
      client: "opencode",
      paddedSectionChars: 1800,
    });
    try {
      await core.askInNote({ mindId, words: "Check this Note." });
      const final = await ended(1);
      expect(skippedFinalBatch).toBe(true);
      expect(skippedCount).toBeGreaterThan(0);
      expect(runs).toHaveLength(2);
      expect(runs[1]?.conversation?.resume).toBe(true);
      expect(runs[1]?.prompt).toContain(`${skippedCount} sentences are still not checked`);
      expect(final?.state).toBe("landed");
      expect(final?.reply).toBe("All 500 sentences are now checked.");
      const view = await counts();
      expect(view.supported).toBe(500);
      expect(view.notChecked).toBe(0);
    } finally {
      cleanup();
    }
  }, 60_000);

  // protects=No-progress carry-on replaces premature claim with partial reply (#4057): when 475 of
  // 500 sentences landed and the model never reports the remaining 25 even after carry-on, the User
  // sees the partial reply ("Checked 475 sentences; 25 sentences are still not checked.") and never
  // the AI's claim that all 500 were checked; fails_when=the bogus reply lands or carry-on loops.
  it("replaces the reply with the partial reply when 25 sentences remain unlanded and carry-on adds nothing", async () => {
    let landedSoFar = 0;
    const { adapter, runs } = runner(async (agent, request) => {
      const mindId =
        request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ??
        request.prompt.match(/note ([a-f0-9-]+):/)?.[1] ??
        "";
      if (runs.length > 1) {
        // Carry-on round refuses to report anything and repeats the bogus claim.
        request.progress?.({ kind: "said", text: "I checked all 500 sentences already." });
        return { kind: "finished", reply: "I checked all 500 sentences already." };
      }
      const memory = new Map<string, DrawnPassage>();
      const first = structured<DrawnTaskResult & { left?: number }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      let task = first.task;
      let sentences = first.sentences;
      let passages = first.passages;
      while (sentences.length > 0) {
        const cap = 475 - landedSoFar;
        if (cap <= 0) {
          request.progress?.({ kind: "said", text: "I checked all 500 sentences." });
          return { kind: "finished", reply: "I checked all 500 sentences." };
        }
        const toReport = sentences.slice(0, cap);
        const next = await reportBatch(agent, mindId, task, toReport, passages, memory);
        landedSoFar += toReport.length;
        if (landedSoFar >= 475) {
          // Wait until the final left: 0 batch is also drawn if any remained undrawn.
          if ((next.left ?? 0) === 0 || (next.sentences?.length ?? 0) === 0) {
            request.progress?.({ kind: "said", text: "I checked all 500 sentences." });
            return { kind: "finished", reply: "I checked all 500 sentences." };
          }
        }
        task = next.task ?? "";
        sentences = next.sentences ?? [];
        passages = next.passages;
      }
      return { kind: "finished", reply: "I checked all 500 sentences." };
    });

    const { core, mindId, ended, counts, cleanup } = await setupNote(adapter, {
      sentenceCount: 500,
      client: "opencode",
    });
    try {
      const start = await core.askInNote({ mindId, words: "Check this Note." });
      const final = await ended(1);
      expect(runs).toHaveLength(2);
      expect(runs[1]?.prompt).toContain("25 sentences are still not checked");
      expect(final?.state).toBe("landed");
      expect(final?.reply).toBe("Checked 475 sentences; 25 sentences are still not checked.");
      expect(final?.reply).not.toContain("all 500");
      const saved = await core.noteConversation(convOf(start));
      expect(saved.at(-1)?.reply).toBe(
        "Checked 475 sentences; 25 sentences are still not checked.",
      );
      const view = await counts();
      expect(view.supported).toBe(475);
      expect(view.notChecked).toBe(25);
    } finally {
      cleanup();
    }
  }, 60_000);

  // protects=Check button recovery uses the same landed-based pending count (#4057): when a Check
  // button run receives the final `left: 0` batch and exits without `report_check`, the Check button
  // launches a recovery run for those unlanded sentences and lands 100% of the Note.
  it("recovers unlanded final-batch sentences on the Check button path when a run exits at left: 0 without reporting", async () => {
    let skippedFinal = false;
    const { adapter, runs } = runner(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
      const first = structured<DrawnTaskResult & { left?: number }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      let task = first.task;
      let sentences = first.sentences;
      let passages = first.passages;
      let left = first.left ?? 0;
      while (sentences.length > 0) {
        if (!skippedFinal && left === 0) {
          skippedFinal = true;
          return { kind: "finished", reply: "Done." };
        }
        const next = await reportBatch(agent, mindId, task, sentences, passages);
        task = next.task ?? "";
        sentences = next.sentences ?? [];
        passages = next.passages;
        left = next.left ?? 0;
      }
      return { kind: "finished", reply: "Recovered." };
    });

    const { core, mindId, checkEnds, counts, cleanup } = await setupNote(adapter, {
      sentenceCount: 15,
      client: "claude-code",
    });
    try {
      const started = await core.checkWithOwnAi(mindId);
      expect(started.kind).toBe("started");
      await expect.poll(() => checkEnds.length, { timeout: 15_000 }).toBe(1);
      expect(skippedFinal).toBe(true);
      expect(runs.length).toBeGreaterThan(1);
      expect(checkEnds[0]?.outcome).toBe("landed");
      const view = await counts();
      expect(view.supported).toBe(15);
      expect(view.notChecked).toBe(0);
    } finally {
      cleanup();
    }
  });

  // protects=Draw-what-fits without an arbitrary 60-sentence cap or trim (#4057): >60 short
  // sentences fit beside the rules and Passages in ONE draw (more than 60 in page 1, no cap),
  // and all remaining sentences finish cleanly; fails_when=conversation draw caps at 60.
  it("draws more than 60 short sentences in one page without an arbitrary cap or trim", async () => {
    let firstCount = 0;
    const { adapter } = runner(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
      const memory = new Map<string, DrawnPassage>();
      const first = structured<DrawnTaskResult & { left?: number }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      firstCount = first.sentences.length;
      let task = first.task;
      let sentences = first.sentences;
      let passages = first.passages;
      while (sentences.length > 0) {
        const next = await reportBatch(agent, mindId, task, sentences, passages, memory);
        task = next.task ?? "";
        sentences = next.sentences ?? [];
        passages = next.passages;
      }
      return { kind: "finished", reply: "All 80 checked." };
    });

    const { core, mindId, ended, counts, cleanup } = await setupNote(adapter, {
      sentenceCount: 80,
      client: "opencode",
    });
    try {
      await core.askInNote({ mindId, words: "Check this Note." });
      const final = await ended(1);
      expect(final?.state).toBe("landed");
      expect(firstCount).toBeGreaterThan(60);
      const view = await counts();
      expect(view.supported).toBe(80);
      expect(view.notChecked).toBe(0);
    } finally {
      cleanup();
    }
  });

  // protects=Point 3 of #4003 on CheckShare (#4057): unconfirmed (supported with no cite) and
  // unreported sentences both come FIRST on the next page under its new per-task numbers 1..2,
  // named by redoUnconfirmed and redoUnreported, and excluded from "IncarnaMind holds ...";
  // fails_when=unconfirmed stays marked landed in share or redo lines miss either sentence.
  it("puts unconfirmed and unreported sentences first on the next page and excludes them from held facts", async () => {
    let redoNext: string | null = null;
    let redoBatch: DrawnSentence[] = [];
    const { adapter } = runner(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
      const memory = new Map<string, DrawnPassage>();
      const first = structured<DrawnTaskResult>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      for (const p of first.passages ?? []) memory.set(p.ref, p);
      // Report sentence 1 supported WITHOUT a cite (unconfirmed), omit sentence 2 (unreported),
      // and land sentences 3..10 with confirmed citations.
      const results: { n: number; verdict: string; cites?: string[]; explanation: string }[] = [
        { n: 1, verdict: "supported", explanation: "Missing citation." },
      ];
      for (const s of first.sentences.slice(2)) {
        const cite = await citeForSentence(agent, s, first.passages, memory);
        results.push({ n: s.n, verdict: "supported", cites: [cite], explanation: "Stated." });
      }
      const rep1 = structured<ReportResult>(
        await agent.callTool({
          name: "report_check",
          arguments: { mindId, task: first.task, results },
        }),
      );
      expect(rep1.unconfirmed).toEqual([1]);
      expect(rep1.unreported).toEqual([2]);
      redoNext = rep1.next;
      redoBatch = rep1.sentences ?? [];
      expect(redoBatch).toHaveLength(2);
      expect(redoBatch.map((s) => s.n)).toEqual([1, 2]);
      expect(redoBatch.map((s) => s.text)).toEqual([sentenceFor(1), sentenceFor(2)]);
      const rep2 = await reportBatch(
        agent,
        mindId,
        rep1.task ?? "",
        redoBatch,
        rep1.passages,
        memory,
      );
      expect(rep2.marked).toBe(2);
      expect(rep2.unconfirmed).toEqual([]);
      expect(rep2.unreported).toEqual([]);
      expect((rep2.counts?.supported ?? 0) + (rep2.counts?.canBeCited ?? 0)).toBe(10);
      expect(rep2.counts?.notChecked).toBe(0);
      return { kind: "finished", reply: "All 10 landed after redo." };
    });

    const { core, mindId, ended, counts, cleanup } = await setupNote(adapter, {
      sentenceCount: 10,
      client: "claude-code",
    });
    try {
      await core.askInNote({ mindId, words: "Check this Note." });
      const final = await ended(1);
      expect(final?.state).toBe("landed");
      expect(final?.reply).toBe("All 10 landed after redo.");
      expect(redoNext).toContain("IncarnaMind holds 8 results of this check");
      expect(redoNext).toContain("Sentence 1 comes first: IncarnaMind couldn’t take");
      expect(redoNext).toContain("Sentence 2 comes first: your report gave it no result.");
      const view = await counts();
      expect(view.supported).toBe(10);
      expect(view.notChecked).toBe(0);
    } finally {
      cleanup();
    }
  });

  // protects=Point 5 of #4003 on CheckShare (#4057): when a sentence's mark from page 1 is removed
  // before page 2 is reported, page 3's facts line drops that sentence from "IncarnaMind holds ..."
  // and brings it back to be checked; fails_when=sharedFacts trusts share.landed blindly without
  // checking live standsAmong against the Note.
  it("drops a removed mark from the held facts line and re-draws that sentence", async () => {
    let page3Next: string | null = null;
    let redrawnText = "";
    let page1Count = 0;
    const page1Landed = gate();
    const markRemoved = gate();
    const { adapter } = runner(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
      const memory = new Map<string, DrawnPassage>();
      const first = structured<DrawnTaskResult>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      page1Count = first.sentences.length;
      for (const p of first.passages ?? []) memory.set(p.ref, p);
      // Report page 1 (all its sentences).
      const rep1 = await reportBatch(
        agent,
        mindId,
        first.task,
        first.sentences,
        first.passages,
        memory,
      );
      page1Landed.reached();
      await markRemoved.shut;
      // Now report page 2 — sentence 1's mark was removed from the Note meanwhile.
      const rep2 = await reportBatch(
        agent,
        mindId,
        rep1.task ?? "",
        rep1.sentences ?? [],
        rep1.passages,
        memory,
      );
      page3Next = rep2.next;
      let task = rep2.task ?? "";
      let sentences = rep2.sentences ?? [];
      let passages = rep2.passages;
      while (sentences.length > 0) {
        if (sentences.some((s) => s.text === sentenceFor(1))) redrawnText = sentenceFor(1);
        const next = await reportBatch(agent, mindId, task, sentences, passages, memory);
        task = next.task ?? "";
        sentences = next.sentences ?? [];
        passages = next.passages;
      }
      return { kind: "finished", reply: "Re-checked removed mark." };
    });

    const { core, mindId, ended, counts, cleanup } = await setupNote(adapter, {
      sentenceCount: 25,
      client: "opencode",
      paddedSectionChars: 1800,
    });
    try {
      await core.askInNote({ mindId, words: "Check this Note." });
      await page1Landed.at;
      const client = await connectToMind(core, mindId);
      try {
        await takeResultOff(client, sentenceFor(1));
      } finally {
        client.doc.destroy();
      }
      expect((await counts()).supported).toBe(page1Count - 1);
      markRemoved.open();
      const final = await ended(1);
      expect(final?.state).toBe("landed");
      expect(final?.reply).toBe("Re-checked removed mark.");
      expect(redrawnText).toBe(sentenceFor(1));
      // Page 1's sentence 1 must NOT be claimed as standing once its mark was removed.
      expect(page3Next).toContain("IncarnaMind holds ");
      expect(page3Next).not.toMatch(/sentences 1–\d+ of task/);
      const view = await counts();
      expect(view.supported).toBe(25);
      expect(view.notChecked).toBe(0);
    } finally {
      cleanup();
    }
  });

  // protects=Working-time clock across carry-on rounds (#4057): a turn whose working time exceeds
  // ownAiRunMs fails with problem "timeout", while time spent waiting on a User question pauses the
  // clock so answering lets the turn finish cleanly; fails_when=runMs isn't enforced or ticks while
  // waiting on the User.
  it("enforces the working-time clock across carry-on rounds and pauses while a User question waits", async () => {
    const questionAsked = gate();
    let mode: "pause" | "timeout" = "pause";
    const seenRunMs: (number | undefined)[] = [];
    const { adapter } = runner(async (_agent, request) => {
      seenRunMs.push(request.runMs);
      if (mode === "pause") {
        // Ask a question and wait longer than ownAiRunMs (120ms): the clock must pause while
        // waiting so the turn does NOT time out.
        const answerPromise = request.own?.ask(
          {
            step: null,
            action: { kind: "command", value: "echo hi" },
            suggested: [],
          },
          request.signal,
        );
        questionAsked.reached();
        await answerPromise;
        return { kind: "finished", reply: "Finished after user answer." };
      }
      // Busy-wait until aborted by the turn's working-time clock.
      await new Promise<void>((resolve) => {
        if (request.signal.aborted) {
          resolve();
          return;
        }
        request.signal.addEventListener("abort", () => resolve(), { once: true });
      });
      return { kind: "failed", reason: "timeout" };
    });

    const { core, mindId, turns, ended, cleanup } = await setupNote(adapter, {
      sentenceCount: 2,
      client: "claude-code",
      ownAiRunMs: 180,
    });
    try {
      const start1 = await core.askInNote({ mindId, words: "Wait for me." });
      await questionAsked.at;
      await expect
        .poll(() => turns.flatMap((turn) => turn.questions).at(-1), { timeout: 5_000 })
        .toBeDefined();
      // Wait 260ms > ownAiRunMs (180ms) while the question is open so the clock must stay paused.
      await new Promise((resolve) => setTimeout(resolve, 260));
      const question = turns.flatMap((turn) => turn.questions).at(-1);
      expect(question).toBeDefined();
      await core.answerInNote(convOf(start1), question?.id ?? "", "once");
      const first = await ended(1);
      expect(first?.state).toBe("landed");
      expect(first?.reply).toBe("Finished after user answer.");
      expect(seenRunMs[0]).toBeGreaterThan(0);
      expect(seenRunMs[0]).toBeLessThanOrEqual(180);

      // Now run a second turn with no User question: working time hits 180ms -> timeout.
      mode = "timeout";
      await core.askInNote({ mindId, words: "Work too long." });
      const second = await ended(2);
      expect(second?.state).toBe("failed");
      expect(second?.problem).toBe("timeout");
    } finally {
      cleanup();
    }
  });
});
