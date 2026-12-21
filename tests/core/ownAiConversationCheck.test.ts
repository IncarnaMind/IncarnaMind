/**
 * A check asked in a Note's conversation shares the Note's active `CheckShare` so
 * `check_mind_yourself` and `report_check` size each prose page to at most 10 sentences within
 * 32,000 bytes (with no pre-loaded Passages on conversation pages), number sentences across the
 * whole check, chain through `report_check`, and never inject app carry-on messages (#4057, #4036).
 */

import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import type {
  Logger,
  OwnAiRunner,
  UsageDataSender,
  UsageEventMessage,
} from "../../src/core/adapters";
import {
  type AgentThisNoteCheck,
  CONVERSATION_CHECK_PAGE_SENTENCES,
} from "../../src/core/agents/access";
import { DEFAULT_CHECK_FIRST_DRAW } from "../../src/core/agents/checkFirstDraw";
import {
  AGENT_CLIENT_DEFINITIONS,
  isSealedCheckClient,
  NOTE_CONVERSATION_CLIENTS,
  type NoteConversationClientId,
} from "../../src/core/agents/clients";
import {
  CONVERSATION_INDEX_REL,
  CONVERSATION_LIBRARY_DIR,
} from "../../src/core/agents/conversationFilesFormat";
import { createNoteCheckShares, createTurnChecks } from "../../src/core/agents/noteCheckShares";
import { createOwnAiChecks } from "../../src/core/agents/ownRun";
import {
  createJudgedOutside,
  newCheckNumbering,
  newCheckShare,
} from "../../src/core/answers/checks/judgedOutside";
import {
  type AgentLaunch,
  type ConsentRequest,
  MIND_CONTENT_FIELD,
  type NoteRequestStart,
  type NoteTurnEvent,
  type OwnAiCheckEnd,
  type OwnAiCheckProgress,
} from "../../src/core/api";
import { buildAgentShim, captureLog, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { drawPastRuleParts } from "../helpers/checkRuleParts";
import { checkingModel } from "../helpers/checks";
import { fileCitation, filesFolderOf, ownAiWithFiles } from "../helpers/conversationFilesOn";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, takeResultOff, writeMind } from "../helpers/minds";
import { noteCheckView } from "../helpers/noteCheckView";

interface Agent {
  callTool(params: { name: string; arguments: Record<string, unknown> }): Promise<unknown>;
}
type RunRequest = Parameters<OwnAiRunner["run"]>[0];
type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;
type CiteValue = string | { file: string; quote: string };

const requestOfAgent = new WeakMap<Agent, RunRequest>();
const folderFileCache = new Map<string, { file: string; content: string }[]>();
let activeConvFiles = false;

async function fileCitationCached(
  folder: string,
  quote: string,
): Promise<{ file: string; quote: string } | null> {
  let files = folderFileCache.get(folder);
  if (!files) {
    const index = await readFile(join(folder, CONVERSATION_INDEX_REL), "utf8");
    const rels = [...index.matchAll(/^- ([^|]+?) \| /gm)].map(([, path]) => {
      const rel = path ?? "";
      return rel.startsWith(`${CONVERSATION_LIBRARY_DIR}/`)
        ? rel
        : `${CONVERSATION_LIBRARY_DIR}/${rel}`;
    });
    files = [];
    for (const file of rels) {
      const path = join(folder, file);
      if (existsSync(path)) files.push({ file, content: await readFile(path, "utf8") });
    }
    folderFileCache.set(folder, files);
  }
  for (const { file, content } of files) {
    if (content.includes(quote)) return { file, quote };
  }
  return fileCitation(folder, quote);
}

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
  title?: string;
  how?: string;
  more?: string;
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
  changed?: number[];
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
      requestOfAgent.set(agent, request);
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
    extraNoteLines = [],
    paddedSectionChars = 0,
    captureUsage = false,
    title = "Harbour crossings",
  }: {
    sentenceCount: number;
    client?: NoteConversationClientId;
    extraReportLines?: string[];
    extraNoteLines?: string[];
    paddedSectionChars?: number;
    captureUsage?: boolean;
    title?: string;
  },
) {
  const usageEvents: UsageEventMessage[] = [];
  const usageData: UsageDataSender = {
    service: { id: "https://analytics.example.com", name: "Analytics" },
    testerBuild: false,
    appVersion: "1.2.3",
    setEnabled: () => undefined,
    capture: (message) => {
      usageEvents.push(message);
    },
    captureOnce: () => undefined,
  };
  const filesAdapters = await ownAiWithFiles(ownAi, activeConvFiles);
  const started = await startAgentsCore(
    checkingModel({}, []),
    { ...filesAdapters, ...(captureUsage && { usageData }) },
    { modelSetUp: false },
  );
  const { core } = started;
  if (captureUsage) await core.updatePrivacySettings({ usageData: true });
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
    name: AGENT_CLIENT_DEFINITIONS.find(({ id }) => id === agentClient)?.name || agentClient,
    client: agentClient,
    folderIds: [harbour.id],
    propose: true,
  });
  const consents: ConsentRequest[] = [];
  core.on("consent.requested", (request) => {
    consents.push(request);
    void core.respondToConsent(request.requestId, true);
  });
  const mind = await core.createMind({ title, folderId: harbour.id });
  const mindClient = await connectToMind(core, mind.id);
  writeMind(
    mindClient,
    [...Array.from({ length: sentenceCount }, (_, i) => sentenceFor(i + 1)), ...extraNoteLines].map(
      (sentence) => note(sentence),
    ),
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
  return {
    ...started,
    folderId: harbour.id,
    mindId: mind.id,
    mindClient,
    turns,
    checkEnds,
    usageEvents,
    ended,
    counts,
    cleanup,
  };
}

/**
 * Extracts the first [cite:...] token from a given Passage, or reads the Folder's Documents once
 * with `read_passages` (`cited: true`) and reuses those Citation handles, falling back to `search`
 * + `cite`.
 */
async function loadDocCites(agent: Agent, cache: Map<string, CiteValue>): Promise<void> {
  if (cache.size > 0) return;
  const found = structured<{ passages: { documentId: string }[] }>(
    await agent.callTool({ name: "search", arguments: { query: "Harbour crossing" } }),
  );
  const docIds = [...new Set(found.passages.map((p) => p.documentId))];
  for (const docId of docIds) {
    let from: string | null = null;
    for (;;) {
      const read: { passages: { text: string }[]; next?: string | null } = structured<{
        passages: { text: string }[];
        next?: string | null;
      }>(
        await agent.callTool({
          name: "read_passages",
          arguments: from !== null ? { from, cited: true } : { documentId: docId, cited: true },
        }),
      );
      for (const passage of read.passages) {
        const regex = /(\[:\d+\.\d+[a-z]{2}\]|\[cite:[^\]]+\])\s*([^\n[]+)/g;
        let match = regex.exec(passage.text);
        while (match) {
          const token = match[1];
          const text = match[2]?.trim();
          if (token && text) cache.set(text, token);
          match = regex.exec(passage.text);
        }
      }
      if (!read.next) break;
      from = read.next;
    }
  }
}

async function citeForSentence(
  agent: Agent,
  sentence: DrawnSentence,
  passages: DrawnPassage[] | undefined,
  citeCache?: Map<string, CiteValue>,
): Promise<CiteValue> {
  for (const ref of sentence.passages ?? []) {
    const text = passages?.find((p) => p.ref === ref)?.text ?? "";
    const match = text.match(/\[:\d+\.\d+[a-z]{2}\]|\[cite:[^\]]+\]/);
    if (match) return match[0];
  }
  const req = requestOfAgent.get(agent);
  const folder = req ? filesFolderOf(req) : null;
  if (folder) {
    const text = sentence.text.trim();
    const cached = citeCache?.get(text);
    if (cached) return cached;
    const cited = await fileCitationCached(folder, text);
    if (!cited) throw new Error(`No file citation found for: ${sentence.text}`);
    citeCache?.set(text, cited);
    return cited;
  }
  if (citeCache) {
    await loadDocCites(agent, citeCache);
    const cached = citeCache.get(sentence.text.trim());
    if (cached) return cached;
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
  citeCache?.set(sentence.text.trim(), cited);
  return cited;
}

async function reportBatch(
  agent: Agent,
  mindId: string,
  task: string,
  sentences: DrawnSentence[],
  passages: DrawnPassage[] | undefined,
  citeCache?: Map<string, CiteValue>,
): Promise<ReportResult> {
  const results = [];
  for (const sentence of sentences) {
    const cite = await citeForSentence(agent, sentence, passages, citeCache);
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

  describe.each([true])("conversation files %s", (convFiles) => {
    beforeEach(() => {
      activeConvFiles = convFiles;
    });

    for (const client of NOTE_CONVERSATION_CLIENTS) {
      it(`hands out every sentence through report_check without Passages in one turn (${client})`, async () => {
        let checkMindCalls = 0;
        let batchesReported = 0;
        let sawAskAgainInstruction = false;
        const { adapter, runs } = runner(async (agent, request) => {
          const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
          const cites = new Map<string, CiteValue>();
          checkMindCalls += 1;
          const {
            page: first,
            ruleParts,
            rulesFile,
          } = await drawPastRuleParts(
            async (task) =>
              structured<DrawnTaskResult>(
                await agent.callTool({
                  name: "check_mind_yourself",
                  arguments: { mindId, ...(task && { task }) },
                }),
              ),
            request,
          );
          if (client === "antigravity") {
            expect(rulesFile).toBe("check-rules.txt");
            expect(ruleParts).toHaveLength(0);
          } else {
            expect(rulesFile).toBeUndefined();
            expect(ruleParts).toHaveLength(0);
          }
          const convFolder = filesFolderOf(request);
          const rules =
            rulesFile && convFolder
              ? await readFile(join(convFolder, rulesFile), "utf8")
              : ruleParts.length > 0
                ? ruleParts.join("\n")
                : (first.how ?? "");
          expect(first.sentences.length).toBe(DEFAULT_CHECK_FIRST_DRAW);
          expect(first.passages).toBeUndefined();
          expect(first.sentences[0]?.passages).toBeUndefined();
          expect(rules).toContain(
            convFiles ? "read the relevant Document files in `library/`" : "search",
          );
          expect(rules).not.toContain("read first the Passages its");
          if (/ask again|call check_mind_yourself again/i.test(`${rules}\n${first.how ?? ""}`)) {
            sawAskAgainInstruction = true;
          }
          let task = first.task;
          let sentences = first.sentences;
          let passages = first.passages;
          let secondBatchLength = 0;
          while (sentences.length > 0) {
            expect(passages).toBeUndefined();
            const reported = await reportBatch(agent, mindId, task, sentences, passages, cites);
            batchesReported += 1;
            if (batchesReported === 1) secondBatchLength = reported.sentences?.length ?? 0;
            expect(reported.marked).toBe(sentences.length);
            task = reported.task ?? "";
            sentences = reported.sentences ?? [];
            passages = reported.passages;
          }
          expect(secondBatchLength).toBe(CONVERSATION_CHECK_PAGE_SENTENCES);
          return { kind: "finished", reply: "All 260 sentences are supported." };
        });
        const { core, mindId, turns, ended, counts, cleanup } = await setupNote(adapter, {
          sentenceCount: 260,
          client,
        });
        try {
          const start = await core.askInNote({ mindId, words: "Check this Note." });
          expect(start.kind).toBe("started");
          const final = await ended(1);
          expect(final?.state).toBe("landed");
          expect(final?.reply).toBe("All 260 sentences are supported.");
          expect(runs.map((run) => run.client)).toEqual([client]);
          expect(await core.noteConversation(convOf(start))).toMatchObject([
            { reply: "All 260 sentences are supported." },
          ]);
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
          expect(checkingDoings.every((d) => d.total === 260)).toBe(true);
          expect(checkingDoings.some((d) => d.done > 0 && d.done < 260)).toBe(true);
          const view = await counts();
          expect(view.supported).toBe(260);
          expect(view.notChecked).toBe(0);
        } finally {
          cleanup();
        }
      });
    }

    // protects=#4339: a Note's name past Antigravity's bound is clipped on the shared draw's pages as on the direct page, so its 30 sentences come after the rule parts and every one is checked; fails_when=drawnTask or the shared draw puts the Note's name in unclipped and every sentence is too long to check
    it.each([9_200, 9_400])(
      "checks every sentence of a Note whose name is %i characters on Antigravity",
      async (length) => {
        const name = "Harbour crossings and berth logs "
          .repeat(Math.ceil(length / 33))
          .slice(0, length);
        let seen = 0;
        let firstTitle = "";
        let usedRulesFile = false;
        const { adapter } = runner(async (agent, request) => {
          const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
          const cites = new Map<string, CiteValue>();
          const { page: first, rulesFile } = await drawPastRuleParts(
            async (task) =>
              structured<DrawnTaskResult>(
                await agent.callTool({
                  name: "check_mind_yourself",
                  arguments: { mindId, ...(task && { task }) },
                }),
              ),
            request,
          );
          usedRulesFile = rulesFile === "check-rules.txt";
          firstTitle = first.title ?? "";
          let task = first.task;
          let sentences = first.sentences;
          while (sentences.length > 0) {
            seen += sentences.length;
            const reported = await reportBatch(agent, mindId, task, sentences, undefined, cites);
            task = reported.task ?? "";
            sentences = reported.sentences ?? [];
          }
          return { kind: "finished", reply: `Checked ${seen} sentences.` };
        });
        const { core, mindId, ended, counts, cleanup } = await setupNote(adapter, {
          sentenceCount: 30,
          client: "antigravity",
          title: name,
        });
        try {
          await core.askInNote({ mindId, words: "Check this Note." });
          expect((await ended(1))?.state).toBe("landed");
          expect(usedRulesFile).toBe(true);
          expect(seen).toBe(30);
          expect(firstTitle.length).toBeLessThan(250);
          expect(await counts()).toEqual({ supported: 30, notChecked: 0 });
        } finally {
          cleanup();
        }
      },
    );

    it.each(NOTE_CONVERSATION_CLIENTS)("keeps the compound Answer (%s)", async (client) => {
      const problems = [
        "The harbour handled 90 million passengers.",
        "The bridge reopened in April.",
        "The ferry ran past midnight.",
      ];
      const reply = [
        "The three worst problems have no evidence in the Folder:",
        ...problems.map((problem, index) => `${index + 1}. ${problem}`),
      ].join("\n");
      const { adapter, runs } = runner(async (agent, request) => {
        const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
        const cites = new Map<string, CiteValue>();
        const { page: first } = await drawPastRuleParts(
          async (task) =>
            structured<DrawnTaskResult>(
              await agent.callTool({
                name: "check_mind_yourself",
                arguments: { mindId, ...(task && { task }) },
              }),
            ),
          request,
        );
        let task = first.task;
        let sentences = first.sentences;
        let passages = first.passages;
        expect(sentences.length).toBeLessThan(100);
        while (sentences.length > 0) {
          const results = [];
          for (const sentence of sentences) {
            results.push(
              problems.includes(sentence.text)
                ? { n: sentence.n, verdict: "not found" }
                : {
                    n: sentence.n,
                    verdict: "supported",
                    cites: [await citeForSentence(agent, sentence, passages, cites)],
                  },
            );
          }
          const reported = structured<ReportResult>(
            await agent.callTool({ name: "report_check", arguments: { mindId, task, results } }),
          );
          expect(reported.marked).toBe(sentences.length);
          task = reported.task ?? "";
          sentences = reported.sentences ?? [];
          passages = reported.passages;
        }
        return { kind: "finished", reply };
      });
      const { core, mindId, ended, counts, cleanup } = await setupNote(adapter, {
        sentenceCount: 100,
        client,
        extraNoteLines: problems,
      });
      try {
        const start = await core.askInNote({
          mindId,
          words: "Check this Note, then list the three worst problems.",
        });
        const final = await ended(1);
        expect(final?.state).toBe("landed");
        expect(final?.reply).toBe(reply);
        expect(runs.map((run) => run.client)).toEqual([client]);
        expect(await core.noteConversation(convOf(start))).toMatchObject([{ reply }]);
        const view = await counts();
        expect(view).toEqual({ supported: 100, notChecked: 0 });
      } finally {
        cleanup();
      }
    });

    it.each(NOTE_CONVERSATION_CLIENTS)("returns a partial batch (%s)", async (client) => {
      const { adapter, runs } = runner(async (agent, request) => {
        const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
        const cites = new Map<string, CiteValue>();
        const { page: first } = await drawPastRuleParts(
          async (task) =>
            structured<DrawnTaskResult>(
              await agent.callTool({
                name: "check_mind_yourself",
                arguments: { mindId, ...(task && { task }) },
              }),
            ),
          request,
        );
        expect(first.sentences.length).toBe(DEFAULT_CHECK_FIRST_DRAW);
        const afterFirst = await reportBatch(
          agent,
          mindId,
          first.task,
          first.sentences,
          first.passages,
          cites,
        );
        const page2Sentences = afterFirst.sentences ?? [];
        const page2Task = afterFirst.task ?? "";
        expect(page2Sentences.length).toBe(CONVERSATION_CHECK_PAGE_SENTENCES);
        const partialCount = 6;
        const skipped = page2Sentences.slice(partialCount);
        const reported1 = await reportBatch(
          agent,
          mindId,
          page2Task,
          page2Sentences.slice(0, partialCount),
          afterFirst.passages,
          cites,
        );
        expect(reported1.marked).toBe(partialCount);
        expect(reported1.unreported).toEqual(skipped.map(({ n }) => n));
        expect(reported1.sentences?.slice(0, skipped.length)).toEqual(skipped);
        expect(reported1.next).toContain(
          `IncarnaMind holds ${DEFAULT_CHECK_FIRST_DRAW + partialCount} results of this check`,
        );
        expect(reported1.next).toContain("come first: your report gave them no result.");
        expect(reported1.task).not.toBe(page2Task);
        const judged = new Set([
          ...first.sentences.map(({ n }) => n),
          ...page2Sentences.slice(0, partialCount).map(({ n }) => n),
        ]);
        let task = reported1.task ?? "";
        let sentences = reported1.sentences ?? [];
        let passages = reported1.passages;
        let lastReport: ReportResult | null = null;
        while (sentences.length > 0) {
          for (const { n } of sentences) {
            expect(judged.has(n)).toBe(false);
            judged.add(n);
          }
          const next = await reportBatch(agent, mindId, task, sentences, passages, cites);
          expect(next.marked).toBe(sentences.length);
          lastReport = next;
          task = next.task ?? "";
          sentences = next.sentences ?? [];
          passages = next.passages;
        }
        expect((lastReport?.counts?.supported ?? 0) + (lastReport?.counts?.canBeCited ?? 0)).toBe(
          30,
        );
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
        client,
      });
      try {
        await core.askInNote({ mindId, words: "Check this Note." });
        const final = await ended(1);
        expect(final?.state).toBe("landed");
        expect(final?.reply).toBe("All 30 sentences landed.");
        expect(runs.map((run) => run.client)).toEqual([client]);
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
        const cites = new Map<string, CiteValue>();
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
            const reported = await reportBatch(agent, mindId, task, sentences, passages, cites);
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
          const reported = await reportBatch(agent, mindId, task, sentences, passages, cites);
          task = reported.task ?? "";
          sentences = reported.sentences ?? [];
          passages = reported.passages;
        }
        return { kind: "finished", reply: "Check control done." };
      });

      const { core, mindId, checkEnds, ended, counts, cleanup } = await setupNote(adapter, {
        sentenceCount: 260,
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
        expect(convTexts.size + btnTexts.size).toBe(260);
        expect(convDoneCount).toBe(convTexts.size);
        const view = await counts();
        expect(view.supported).toBe(260);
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
        const cites = new Map<string, CiteValue>();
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
            const reported = await reportBatch(agent, mindId, task, sentences, passages, cites);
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
          const reported = await reportBatch(agent, mindId, task, sentences, passages, cites);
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

    // Partial check in a single-figure question or checked write: when the AI calls
    // check_mind_yourself + report_check on one sentence, the turn runs once with no app carry-on
    // message and keeps the AI's own reply (#4057).
    it("keeps the AI's own reply in one run when a single-fact question or checked write uses check_mind_yourself on part of the Note", async () => {
      let mode: "question" | "write" = "question";
      const writeApplied = gate();
      let applyProposed: (() => Promise<void>) | null = null;
      const { adapter, runs } = runner(async (agent, request) => {
        const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
        const cites = new Map<string, CiteValue>();
        if (mode === "question") {
          const first = structured<DrawnTaskResult>(
            await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
          );
          const target = first.sentences[0];
          expect(target).toBeDefined();
          if (target) {
            await reportBatch(agent, mindId, first.task, [target], first.passages, cites);
          }
          return {
            kind: "finished",
            reply: "Yes, crossing 1 carried 10,001 passengers in 2025.",
          };
        }
        const read = structured<{ version: string; markdown: string }>(
          await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
        );
        const prop = structured<{ status?: string }>(
          await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId,
              version: read.version,
              changes: [
                {
                  paragraph: "¶40+",
                  text: "Harbour crossing 41 carried 10,041 passengers in 2025.",
                },
              ],
            },
          }),
        );
        expect(prop.status).toBe("applied");
        await applyProposed?.();
        await writeApplied.shut;
        const drawn = structured<DrawnTaskResult>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        );
        const added = drawn.sentences.find((s) => s.text.includes("crossing 41"));
        expect(added).toBeDefined();
        if (added) {
          await reportBatch(agent, mindId, drawn.task, [added], drawn.passages, cites);
        }
        return {
          kind: "finished",
          reply: "Added crossing 41 to “Harbour crossings” and checked it.",
        };
      });
      const { core, mindId, turns, ended, counts, cleanup } = await setupNote(adapter, {
        sentenceCount: 40,
        extraReportLines: ["Harbour crossing 41 carried 10,041 passengers in 2025."],
        client: "claude-code",
      });
      try {
        const start1 = await core.askInNote({
          mindId,
          words: "Is the passenger figure for crossing 1 right?",
        });
        const first = await ended(1);
        expect(first?.state).toBe("landed");
        expect(first?.reply).toBe("Yes, crossing 1 carried 10,001 passengers in 2025.");
        expect(runs).toHaveLength(1);
        const saved1 = await core.noteConversation(convOf(start1));
        expect(saved1.map((turn) => turn.reply)).toEqual([
          "Yes, crossing 1 carried 10,001 passengers in 2025.",
        ]);
        const view1 = await counts();
        expect(view1.supported).toBe(1);
        expect(view1.notChecked).toBe(39);

        // Same for writing checked as it lands: apply the proposed addition in the Note window, then
        // the AI checks only its new sentence via check_mind_yourself and replies.
        await core.updateSettings({ user: { checkAssistantWrites: true } });
        mode = "write";
        applyProposed = async () => {
          await expect
            .poll(() => turns.findLast((t) => t.applied.length > 0), { timeout: 5_000 })
            .toBeDefined();
          const turnWithApplied = turns.findLast((t) => t.applied.length > 0);
          if (turnWithApplied) {
            await core.applyAskedChanges({
              answerId: turnWithApplied.turnId,
              mindId,
              requests: turnWithApplied.applied.map((each) => each.request),
            });
          }
          writeApplied.open();
        };
        await core.askInNote({
          mindId,
          conversationId: convOf(start1),
          words: "Add crossing 41 from the Harbour Report.",
        });
        const second = await ended(2);
        expect(second?.state).toBe("landed");
        expect(second?.reply).toBe("Added crossing 41 to “Harbour crossings” and checked it.");
        expect(runs).toHaveLength(2);
        const view2 = await counts();
        expect(view2.supported).toBe(2);
        expect(view2.notChecked).toBe(39);
      } finally {
        cleanup();
      }
    });

    it.each(NOTE_CONVERSATION_CLIENTS)("keeps completed marks after Stop (%s)", async (client) => {
      const afterFirstBatch = gate();
      const completed = new Set<string>();
      const btnDrawn = new Set<string>();
      const { adapter, runs } = runner(async (agent, request) => {
        const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
        const isCheckButton = request.prompt.includes("The User pressed Check");
        const cites = new Map<string, CiteValue>();
        if (!isCheckButton) {
          const { page: first } = await drawPastRuleParts(
            async (task) =>
              structured<DrawnTaskResult>(
                await agent.callTool({
                  name: "check_mind_yourself",
                  arguments: { mindId, ...(task && { task }) },
                }),
              ),
            request,
          );
          const reported = await reportBatch(
            agent,
            mindId,
            first.task,
            first.sentences,
            first.passages,
            cites,
          );
          expect(reported.marked).toBe(first.sentences.length);
          expect(reported.sentences?.length).toBeGreaterThan(0);
          for (const { text } of first.sentences) completed.add(text);
          afterFirstBatch.reached();
          await new Promise<void>((resolve) => {
            if (request.signal.aborted) resolve();
            else request.signal.addEventListener("abort", () => resolve(), { once: true });
          });
          return { kind: "failed", reason: "other" };
        }
        const { page: first } = await drawPastRuleParts(
          async (task) =>
            structured<DrawnTaskResult>(
              await agent.callTool({
                name: "check_mind_yourself",
                arguments: { mindId, ...(task && { task }) },
              }),
            ),
          request,
        );
        let task = first.task;
        let sentences = first.sentences;
        let passages = first.passages;
        while (sentences.length > 0) {
          for (const s of sentences) btnDrawn.add(s.text);
          const reported = await reportBatch(agent, mindId, task, sentences, passages, cites);
          task = reported.task ?? "";
          sentences = reported.sentences ?? [];
          passages = reported.passages;
        }
        return { kind: "finished", reply: "Checked the rest." };
      });
      const { core, folderId, mindId, checkEnds, ended, counts, cleanup } = await setupNote(
        adapter,
        {
          sentenceCount: 260,
          client,
        },
      );
      try {
        const start = await core.askInNote({ mindId, words: "Check this Note." });
        await afterFirstBatch.at;
        await core.stopInNote(convOf(start));
        const stopped = await ended(1);
        expect(stopped?.state).toBe("stopped");
        expect(runs.map((run) => run.client)).toEqual([client]);
        const mid = await counts();
        expect(mid.supported).toBe(completed.size);
        expect(mid.notChecked).toBe(260 - mid.supported);
        if (!isSealedCheckClient(client)) {
          expect(await core.checkWithOwnAi(mindId)).toEqual({ kind: "link" });
          await core.connectAgent({
            name: "Claude Code",
            client: "claude-code",
            folderIds: [folderId],
            propose: true,
          });
        }
        const started = await core.checkWithOwnAi(mindId);
        expect(started.kind).toBe("started");
        await expect.poll(() => checkEnds.length, { timeout: 15_000 }).toBe(1);
        expect(btnDrawn.size).toBe(mid.notChecked);
        expect([...btnDrawn].some((sentence) => completed.has(sentence))).toBe(false);
        const after = await counts();
        expect(after.supported).toBe(260);
        expect(after.notChecked).toBe(0);
      } finally {
        cleanup();
      }
    });

    it.each(NOTE_CONVERSATION_CLIENTS)("checks edits between hand-overs (%s)", async (client) => {
      const editedSentence = "Harbour crossing 2 carried 99,999 passengers in 2025.";
      const editedHeldSentence = "Harbour crossing 10 carried 99,010 passengers in 2025.";
      const addedSentence = "Harbour crossing 999 carried 10,999 passengers in 2025.";
      const afterFirstBatch = gate();
      const edited = gate();
      const seen = new Map<string, number>();

      const { adapter, runs } = runner(async (agent, request) => {
        const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
        const cites = new Map<string, CiteValue>();
        const { page: first } = await drawPastRuleParts(
          async (task) =>
            structured<DrawnTaskResult>(
              await agent.callTool({
                name: "check_mind_yourself",
                arguments: { mindId, ...(task && { task }) },
              }),
            ),
          request,
        );
        for (const s of first.sentences) seen.set(s.text, (seen.get(s.text) ?? 0) + 1);
        const firstReported = await reportBatch(
          agent,
          mindId,
          first.task,
          first.sentences,
          first.passages,
          cites,
        );
        const heldEdits = firstReported.sentences?.filter(
          ({ text }) => text === sentenceFor(10) || text === sentenceFor(11),
        );
        expect(heldEdits).toHaveLength(2);
        afterFirstBatch.reached();
        await edited.shut;
        let task = firstReported.task ?? "";
        let sentences = firstReported.sentences ?? [];
        let passages = firstReported.passages;
        const staleTask = task;
        while (sentences.length > 0) {
          for (const s of sentences) seen.set(s.text, (seen.get(s.text) ?? 0) + 1);
          const next = await reportBatch(agent, mindId, task, sentences, passages, cites);
          if (task === staleTask) {
            expect(next.changed).toEqual(heldEdits?.map(({ n }) => n));
            expect(next.marked).toBe(sentences.length - 2);
            expect(next.next).not.toMatch(/call check_mind_yourself|ask again/i);
          }
          task = next.task ?? "";
          sentences = next.sentences ?? [];
          passages = next.passages;
        }
        return { kind: "finished", reply: "Checked after edits." };
      });

      const { core, mindId, mindClient, ended, counts, cleanup } = await setupNote(adapter, {
        sentenceCount: 260,
        client,
        extraReportLines: [editedSentence, editedHeldSentence, addedSentence],
      });
      try {
        await core.askInNote({ mindId, words: "Check this Note." });
        await afterFirstBatch.at;
        mindClient.doc.transact(() => {
          const fragment = mindClient.doc.getXmlFragment(MIND_CONTENT_FIELD);
          for (const [index, sentence] of [
            [1, editedSentence],
            [9, editedHeldSentence],
          ] as const) {
            const block = fragment.get(index);
            const content = block instanceof Y.XmlElement ? block.get(0) : undefined;
            if (!(content instanceof Y.XmlText)) throw new Error(`Expected a sentence at ${index}`);
            content.delete(0, content.length);
            content.insert(0, sentence);
          }
          fragment.delete(10, 1);
          const extra = new Y.XmlElement("paragraph");
          extra.setAttribute("id", "added-between-handovers");
          extra.insert(0, [new Y.XmlText(addedSentence)]);
          fragment.insert(fragment.length, [extra]);
        });
        await mindClient.settled();
        edited.open();
        const final = await ended(1);
        expect(final?.state).toBe("landed");
        expect(runs.map((run) => run.client)).toEqual([client]);
        expect(seen.size).toBe(263);
        expect(new Set(seen.values())).toEqual(new Set([1]));
        expect(seen.get(editedSentence)).toBe(1);
        expect(seen.get(editedHeldSentence)).toBe(1);
        expect(seen.get(addedSentence)).toBe(1);
        const view = await counts();
        expect(view.supported).toBe(260);
        expect(view.notChecked).toBe(0);
      } finally {
        cleanup();
      }
    });

    it("keeps Check button packing unchanged (FIRST_DRAW, per-batch refs, 1200-char clip) while conversation pages carry no Passages", async () => {
      let firstCount = 0;
      let firstHow = "";
      let secondNext = "";
      let batch1FirstRef = "";
      let batch2FirstRef = "";
      let btnPassageText = "";
      let convPassages: DrawnPassage[] | undefined = [];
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
          convPassages = first.passages;
          return { kind: "finished", reply: "No Passages on conversation page." };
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
        expect(firstHow).toContain("read first the Passages its");
        expect(secondNext).toContain("More sentences of the note follow");
        expect(batch1FirstRef).toBe("P1");
        expect(batch2FirstRef).toBe("P1");
        // Conversation check pages carry no Passages; Check button keeps its 1,200-char clip.
        expect(convPassages).toBeUndefined();
        expect(btnPassageText).toContain("…");
        const view = await counts();
        expect(view.supported).toBe(15);
        expect(view.notChecked).toBe(0);
      } finally {
        cleanup();
      }
    });

    it("numbers sentences monotonically across pages with repeated rules, facts line, folded left: 0 wording, and final counts across 500 sentences", async () => {
      const batches: {
        task: string;
        sentences: DrawnSentence[];
        passages: DrawnPassage[] | undefined;
        left: number | undefined;
        next: string | null;
        how: string | undefined;
        fromReport: boolean;
      }[] = [];
      const finalReports: ReportResult[] = [];
      const { adapter } = runner(async (agent, request) => {
        const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
        const cites = new Map<string, CiteValue>();
        const first = structured<DrawnTaskResult & { left?: number }>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        );
        batches.push({
          task: first.task,
          sentences: first.sentences,
          passages: first.passages,
          left: first.left,
          next: null,
          how: first.how,
          fromReport: false,
        });
        let task = first.task;
        let sentences = first.sentences;
        let passages = first.passages;
        while (sentences.length > 0) {
          const reported = await reportBatch(agent, mindId, task, sentences, passages, cites);
          if ((reported.sentences?.length ?? 0) > 0) {
            batches.push({
              task: reported.task ?? "",
              sentences: reported.sentences ?? [],
              passages: reported.passages,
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
      });
      try {
        await core.askInNote({ mindId, words: "Check this Note." });
        const final = await ended(1, 45_000);
        expect(final?.state).toBe("landed");
        // 500 short sentences: page 1 draws 3, then 10 per page -> 51 pages (3, 49×10, 7).
        expect(batches.length).toBe(51);
        expect(batches[0]?.sentences.length).toBe(DEFAULT_CHECK_FIRST_DRAW);
        expect(batches[1]?.sentences.length).toBe(CONVERSATION_CHECK_PAGE_SENTENCES);
        expect(batches.every((b) => b.sentences.length <= CONVERSATION_CHECK_PAGE_SENTENCES)).toBe(
          true,
        );
        expect(batches.every((b) => b.passages === undefined)).toBe(true);

        const seenTexts = new Set<string>();
        let expectedNext = 1;
        for (const batch of batches) {
          for (const sentence of batch.sentences) {
            expect(sentence.n).toBe(expectedNext);
            expectedNext += 1;
            seenTexts.add(sentence.text);
          }
        }
        expect(expectedNext).toBe(501);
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

    // Compound request where the AI checks part of the Note and replies with its list: one run,
    // the list is kept verbatim as the reply, marks stand, and Check control draws only the rest.
    it("keeps the AI's compound-request reply after a partial check and lets Check draw only the rest", async () => {
      const buttonDrawn = new Set<string>();
      const { adapter, runs } = runner(async (agent, request) => {
        const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
        const isCheckButton = request.prompt.includes("The User pressed Check");
        const cites = new Map<string, CiteValue>();
        if (!isCheckButton) {
          const first = structured<DrawnTaskResult>(
            await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
          );
          await reportBatch(agent, mindId, first.task, first.sentences, first.passages, cites);
          return {
            kind: "finished",
            reply: "Three worst problems:\n1. Problem A\n2. Problem B\n3. Problem C",
          };
        }
        const first = structured<DrawnTaskResult>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        );
        let task = first.task;
        let sentences = first.sentences;
        let passages = first.passages;
        while (sentences.length > 0) {
          for (const s of sentences) buttonDrawn.add(s.text);
          const next = await reportBatch(agent, mindId, task, sentences, passages, cites);
          task = next.task ?? "";
          sentences = next.sentences ?? [];
          passages = next.passages;
        }
        return { kind: "finished", reply: "Remainder checked." };
      });

      const { core, mindId, ended, checkEnds, counts, cleanup } = await setupNote(adapter, {
        sentenceCount: 15,
        client: "claude-code",
      });
      try {
        const start = await core.askInNote({
          mindId,
          words: "Check this Note, then list the three worst problems.",
        });
        const final = await ended(1);
        expect(runs).toHaveLength(1);
        expect(final?.state).toBe("landed");
        expect(final?.reply).toBe(
          "Three worst problems:\n1. Problem A\n2. Problem B\n3. Problem C",
        );
        const saved = await core.noteConversation(convOf(start));
        expect(saved.at(-1)?.reply).toBe(
          "Three worst problems:\n1. Problem A\n2. Problem B\n3. Problem C",
        );
        const afterConv = await counts();
        expect(afterConv.supported).toBe(3);
        expect(afterConv.notChecked).toBe(12);

        const btn = await core.checkWithOwnAi(mindId);
        expect(btn.kind).toBe("started");
        await expect.poll(() => checkEnds.length, { timeout: 15_000 }).toBe(1);
        expect(checkEnds[0]?.outcome).toBe("landed");
        expect(buttonDrawn.size).toBe(12);
        for (let i = 1; i <= 3; i += 1) expect(buttonDrawn.has(sentenceFor(i))).toBe(false);
        for (let i = 4; i <= 15; i += 1) expect(buttonDrawn.has(sentenceFor(i))).toBe(true);
        const finalCounts = await counts();
        expect(finalCounts.supported).toBe(15);
        expect(finalCounts.notChecked).toBe(0);
      } finally {
        cleanup();
      }
    });

    // Whole-Note check ended early silently: one run, no app message, check_run outcome is
    // "stopped" (not "done") with its verdict counts, and "continue" draws only what is left.
    it("records check_run as stopped with counts when a conversation check ends early and lets continue draw only what is left", async () => {
      const turn2Drawn = new Set<string>();
      let turnNumber = 0;
      const { adapter, runs } = runner(async (agent, request) => {
        turnNumber += 1;
        const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
        const cites = new Map<string, CiteValue>();
        const first = structured<DrawnTaskResult & { left?: number }>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        );
        if (turnNumber === 1) {
          let task = first.task;
          let sentences = first.sentences;
          let passages = first.passages;
          let landed = 0;
          while (landed < 93 && sentences.length > 0) {
            const next = await reportBatch(agent, mindId, task, sentences, passages, cites);
            landed += next.marked;
            task = next.task ?? "";
            sentences = next.sentences ?? [];
            passages = next.passages;
          }
          expect(landed).toBe(93);
          expect(sentences.length).toBe(CONVERSATION_CHECK_PAGE_SENTENCES);
          return { kind: "finished", reply: "Checked the first section." };
        }
        let task = first.task;
        let sentences = first.sentences;
        let passages = first.passages;
        while (sentences.length > 0) {
          for (const s of sentences) turn2Drawn.add(s.text);
          const next = await reportBatch(agent, mindId, task, sentences, passages, cites);
          task = next.task ?? "";
          sentences = next.sentences ?? [];
          passages = next.passages;
        }
        return { kind: "finished", reply: "Finished the rest." };
      });

      const { core, mindId, ended, counts, usageEvents, cleanup } = await setupNote(adapter, {
        sentenceCount: 120,
        client: "opencode",
        captureUsage: true,
      });
      try {
        const start = await core.askInNote({ mindId, words: "Check this Note." });
        const firstEnd = await ended(1);
        expect(runs).toHaveLength(1);
        expect(firstEnd?.state).toBe("landed");
        expect(firstEnd?.reply).toBe("Checked the first section.");
        const checkRunsAfter1 = usageEvents
          .filter((e) => e.event === "check_run")
          .map((e) => e.properties);
        expect(checkRunsAfter1).toEqual([
          expect.objectContaining({
            started_by: "conversation",
            outcome: "stopped",
            sentences: "over_50",
            supported: "over_50",
            contradicted: "0",
            unsupported: "0",
            not_found: "0",
            not_checked: "0",
          }),
        ]);
        const midCounts = await counts();
        expect(midCounts.supported).toBe(93);
        expect(midCounts.notChecked).toBe(27);

        await core.askInNote({
          mindId,
          conversationId: convOf(start),
          words: "continue",
        });
        const secondEnd = await ended(2);
        expect(runs).toHaveLength(2);
        expect(secondEnd?.state).toBe("landed");
        expect(secondEnd?.reply).toBe("Finished the rest.");
        expect(turn2Drawn.size).toBe(27);
        for (let i = 1; i <= 93; i += 1) expect(turn2Drawn.has(sentenceFor(i))).toBe(false);
        for (let i = 94; i <= 120; i += 1) expect(turn2Drawn.has(sentenceFor(i))).toBe(true);
        const checkRunsAfter2 = usageEvents
          .filter((e) => e.event === "check_run")
          .map((e) => e.properties);
        expect(checkRunsAfter2).toHaveLength(2);
        expect(checkRunsAfter2[1]).toEqual(
          expect.objectContaining({
            started_by: "conversation",
            outcome: "done",
            sentences: "21_50",
            supported: "21_50",
          }),
        );
        const finalCounts = await counts();
        expect(finalCounts.supported).toBe(120);
        expect(finalCounts.notChecked).toBe(0);
      } finally {
        cleanup();
      }
    }, 60_000);

    // Whole-check sentence numbering and task guard probe (#4057): reporting n=1 with A1's
    // Citation under page B's task is refused; n=999 is refused; reporting page B's number under
    // page A's task is refused; a late report under page A's own task lands only on A's sentence.
    it("refuses foreign sentence numbers across tasks (including n=1 and n=999) and scopes late reports to their own task", async () => {
      const { adapter } = runner(async (agent, request) => {
        const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
        const cites = new Map<string, CiteValue>();
        const pageA = structured<DrawnTaskResult>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        );
        expect(pageA.sentences).toHaveLength(DEFAULT_CHECK_FIRST_DRAW);
        expect(pageA.sentences[0]?.n).toBe(1);
        expect(pageA.sentences.at(-1)?.n).toBe(DEFAULT_CHECK_FIRST_DRAW);

        const sentenceA1 = pageA.sentences[0];
        if (!sentenceA1) throw new Error("Expected sentence A1");
        const citeA1 = await citeForSentence(agent, sentenceA1, pageA.passages, cites);
        const repA = await reportBatch(
          agent,
          mindId,
          pageA.task,
          pageA.sentences,
          pageA.passages,
          cites,
        );
        const taskB = repA.task ?? "";
        const sentencesB = repA.sentences ?? [];
        expect(sentencesB).toHaveLength(CONVERSATION_CHECK_PAGE_SENTENCES);
        expect(sentencesB[0]?.n).toBe(DEFAULT_CHECK_FIRST_DRAW + 1);
        expect(sentencesB.at(-1)?.n).toBe(
          DEFAULT_CHECK_FIRST_DRAW + CONVERSATION_CHECK_PAGE_SENTENCES,
        );

        const probe1 = (await agent.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: taskB,
            results: [
              { n: 1, verdict: "supported", cites: [citeA1], explanation: "Cross-task probe." },
            ],
          },
        })) as { isError?: boolean; content?: { text?: string }[] };
        expect(probe1.isError).toBe(true);

        const probe2 = (await agent.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: taskB,
            results: [{ n: 999, verdict: "nothing to check" }],
          },
        })) as { isError?: boolean };
        expect(probe2.isError).toBe(true);

        const probe3 = (await agent.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: pageA.task,
            results: [{ n: DEFAULT_CHECK_FIRST_DRAW + 1, verdict: "nothing to check" }],
          },
        })) as { isError?: boolean };
        expect(probe3.isError).toBe(true);

        const lateA = structured<ReportResult>(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId,
              task: pageA.task,
              results: [
                { n: 1, verdict: "supported", cites: [citeA1], explanation: "Late update on A1." },
              ],
            },
          }),
        );
        expect(lateA.marked).toBe(1);
        expect(lateA.sentences).toBeUndefined();

        let task = taskB;
        let sentences = sentencesB;
        let passages = repA.passages;
        while (sentences.length > 0) {
          const next = await reportBatch(agent, mindId, task, sentences, passages, cites);
          task = next.task ?? "";
          sentences = next.sentences ?? [];
          passages = next.passages;
        }
        return { kind: "finished", reply: "All 200 checked after probes." };
      });

      const { core, mindId, ended, counts, cleanup } = await setupNote(adapter, {
        sentenceCount: 200,
        client: "claude-code",
      });
      try {
        await core.askInNote({ mindId, words: "Check this Note." });
        const final = await ended(1);
        expect(final?.state).toBe("landed");
        expect(final?.reply).toBe("All 200 checked after probes.");
        const view = await counts();
        expect(view.supported).toBe(200);
        expect(view.notChecked).toBe(0);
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

    // Conversation page 1 draws DEFAULT_CHECK_FIRST_DRAW (3) and later pages cap at
    // CONVERSATION_CHECK_PAGE_SENTENCES (10) as well as 32,000 bytes: 50 short sentences draw 3 on
    // page 1 then 10 per page; boundary checks 3+10 (2 pages, page 2 left: 0) vs 3+11 (3 pages, page
    // 2 left: 1); and the progress line never counts down through a give-back or "nothing to check".
    it("caps conversation pages at 10 sentences (with boundary 10 vs 11) and keeps the progress line monotonic through a give-back", async () => {
      const pageSummary: Record<
        number,
        { firstCount: number; secondCount: number; secondLeft: number; pages: number }
      > = {};
      for (const totalSentences of [
        50,
        DEFAULT_CHECK_FIRST_DRAW + CONVERSATION_CHECK_PAGE_SENTENCES,
        DEFAULT_CHECK_FIRST_DRAW + CONVERSATION_CHECK_PAGE_SENTENCES + 1,
      ]) {
        const { adapter } = runner(async (agent, request) => {
          const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
          const cites = new Map<string, CiteValue>();
          const first = structured<DrawnTaskResult & { left?: number }>(
            await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
          );
          let pages = 1;
          let task = first.task;
          let sentences = first.sentences;
          let passages = first.passages;
          const firstCount = first.sentences.length;
          let secondCount = 0;
          let secondLeft = 0;
          while (sentences.length > 0) {
            const next = await reportBatch(agent, mindId, task, sentences, passages, cites);
            if ((next.sentences?.length ?? 0) > 0) {
              pages += 1;
              if (pages === 2) {
                secondCount = next.sentences?.length ?? 0;
                secondLeft = next.left ?? 0;
              }
            }
            task = next.task ?? "";
            sentences = next.sentences ?? [];
            passages = next.passages;
          }
          pageSummary[totalSentences] = { firstCount, secondCount, secondLeft, pages };
          return { kind: "finished", reply: `Checked ${totalSentences}.` };
        });
        const { core, mindId, ended, counts, cleanup } = await setupNote(adapter, {
          sentenceCount: totalSentences,
          client: "opencode",
        });
        try {
          await core.askInNote({ mindId, words: "Check this Note." });
          const final = await ended(1, 45_000);
          expect(final?.state).toBe("landed");
          const view = await counts();
          expect(view.supported).toBe(totalSentences);
          expect(view.notChecked).toBe(0);
        } finally {
          cleanup();
        }
      }
      expect(pageSummary[50]).toEqual({
        firstCount: 3,
        secondCount: 10,
        secondLeft: 37,
        pages: 6,
      });
      expect(pageSummary[13]).toEqual({ firstCount: 3, secondCount: 10, secondLeft: 0, pages: 2 });
      expect(pageSummary[14]).toEqual({ firstCount: 3, secondCount: 10, secondLeft: 1, pages: 3 });

      const seenProgress: { done: number; total: number }[] = [];
      const { adapter } = runner(async (agent, request) => {
        const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
        const cites = new Map<string, CiteValue>();
        const first = structured<DrawnTaskResult>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        );
        const afterFirst = await reportBatch(
          agent,
          mindId,
          first.task,
          first.sentences,
          first.passages,
          cites,
        );
        const page2 = afterFirst.sentences ?? [];
        const results: { n: number; verdict: string; cites?: CiteValue[]; explanation?: string }[] =
          [];
        for (const s of page2.slice(0, 3)) {
          const cite = await citeForSentence(agent, s, afterFirst.passages, cites);
          results.push({ n: s.n, verdict: "supported", cites: [cite], explanation: "Stated." });
        }
        results.push({ n: 7, verdict: "nothing to check" });
        results.push({ n: 8, verdict: "supported", explanation: "Missing cite for give-back." });
        const rep1 = structured<ReportResult>(
          await agent.callTool({
            name: "report_check",
            arguments: { mindId, task: afterFirst.task ?? "", results },
          }),
        );
        expect(rep1.unconfirmed).toEqual([8]);
        expect(rep1.unreported).toEqual([9, 10]);
        expect(rep1.sentences?.map((s) => s.n)).toEqual([8, 9, 10]);
        const rep2 = await reportBatch(
          agent,
          mindId,
          rep1.task ?? "",
          rep1.sentences ?? [],
          rep1.passages,
          cites,
        );
        expect(rep2.marked).toBe(3);
        return { kind: "finished", reply: "Progress stayed monotonic." };
      });
      const { core, mindId, turns, ended, cleanup } = await setupNote(adapter, {
        sentenceCount: 10,
        client: "claude-code",
      });
      try {
        await core.askInNote({ mindId, words: "Check this Note." });
        const final = await ended(1);
        expect(final?.state).toBe("landed");
        for (const turn of turns) {
          if (turn.doing?.kind === "checking") {
            seenProgress.push({ done: turn.doing.done, total: turn.doing.total });
          }
        }
        expect(seenProgress.length).toBeGreaterThanOrEqual(2);
        for (let i = 0; i < seenProgress.length; i += 1) {
          expect(seenProgress[i]?.total).toBe(10);
          if (i > 0) {
            expect(seenProgress[i]?.done).toBeGreaterThanOrEqual(seenProgress[i - 1]?.done ?? 0);
          }
        }
      } finally {
        cleanup();
      }
    }, 90_000);

    // protects=Point 3 of #4003 on CheckShare (#4057): unconfirmed (supported with no cite) and
    // unreported sentences both come FIRST on the next page under their whole-check numbers 1..2,
    // named by redoUnconfirmed and redoUnreported, and excluded from "IncarnaMind holds ...";
    // fails_when=unconfirmed stays marked landed in share or redo lines miss either sentence.
    it("puts unconfirmed and unreported sentences first on the next page and excludes them from held facts", async () => {
      let redoNext: string | null = null;
      let redoBatch: DrawnSentence[] = [];
      const { adapter } = runner(async (agent, request) => {
        const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
        const cites = new Map<string, CiteValue>();
        const first = structured<DrawnTaskResult>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        );
        // Report sentence 1 supported WITHOUT a cite (unconfirmed), omit sentence 2 (unreported),
        // and land sentence 3 with a confirmed citation; sentences 1..2 come first on page 2 ahead
        // of sentences 4..10.
        const results: { n: number; verdict: string; cites?: CiteValue[]; explanation: string }[] =
          [{ n: 1, verdict: "supported", explanation: "Missing citation." }];
        for (const s of first.sentences.slice(2)) {
          const cite = await citeForSentence(agent, s, first.passages, cites);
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
        expect(redoBatch).toHaveLength(9);
        expect(redoBatch.slice(0, 2).map((s) => s.n)).toEqual([1, 2]);
        expect(redoBatch.slice(0, 2).map((s) => s.text)).toEqual([sentenceFor(1), sentenceFor(2)]);
        const rep2 = await reportBatch(
          agent,
          mindId,
          rep1.task ?? "",
          redoBatch,
          rep1.passages,
          cites,
        );
        expect(rep2.marked).toBe(9);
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
        expect(redoNext).toContain("IncarnaMind holds 1 result of this check");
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
        const cites = new Map<string, CiteValue>();
        const first = structured<DrawnTaskResult>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        );
        page1Count = first.sentences.length;
        // Report page 1 (all its sentences).
        const rep1 = await reportBatch(
          agent,
          mindId,
          first.task,
          first.sentences,
          first.passages,
          cites,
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
          cites,
        );
        page3Next = rep2.next;
        let task = rep2.task ?? "";
        let sentences = rep2.sentences ?? [];
        let passages = rep2.passages;
        while (sentences.length > 0) {
          if (sentences.some((s) => s.text === sentenceFor(1))) redrawnText = sentenceFor(1);
          const next = await reportBatch(agent, mindId, task, sentences, passages, cites);
          task = next.task ?? "";
          sentences = next.sentences ?? [];
          passages = next.passages;
        }
        return { kind: "finished", reply: "Re-checked removed mark." };
      });

      const { core, mindId, ended, counts, cleanup } = await setupNote(adapter, {
        sentenceCount: 320,
        client: "opencode",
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
        expect(view.supported).toBe(320);
        expect(view.notChecked).toBe(0);
      } finally {
        cleanup();
      }
    });

    // Per-party `again: true` isolation beside a Check button run, per-party `finalizeUnkept`
    // count on a shared check, and `ownRun` releasing the share lease & logging `mindId` when
    // `finalizeUnkept` throws (#4057).
    it("isolates again: true per party, scopes finalizeUnkept counts per party, and releases the lease if finalizeUnkept throws", async () => {
      let phase: "pre" | "concurrent" = "pre";
      const btnHeldFirst = gate();
      const convEnded = gate();
      const btnDrawnTexts: string[] = [];
      const { adapter } = runner(async (agent, request) => {
        const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
        const isCheckButton = request.prompt.includes("The User pressed Check");
        const cites = new Map<string, CiteValue>();
        if (phase === "pre") {
          const first = structured<DrawnTaskResult>(
            await agent.callTool({
              name: "check_mind_yourself",
              arguments: {
                mindId,
                only: Array.from({ length: 4 }, (_, i) => sentenceFor(i + 1)),
              },
            }),
          );
          await reportBatch(agent, mindId, first.task, first.sentences, first.passages, cites);
          return { kind: "finished", reply: "Pre-checked 4." };
        }
        if (isCheckButton) {
          const first = structured<DrawnTaskResult>(
            await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
          );
          for (const s of first.sentences) btnDrawnTexts.push(s.text);
          btnHeldFirst.reached();
          await convEnded.shut;
          let task = first.task;
          let sentences = first.sentences;
          let passages = first.passages;
          while (sentences.length > 0) {
            const next = await reportBatch(agent, mindId, task, sentences, passages, cites);
            for (const s of next.sentences ?? []) btnDrawnTexts.push(s.text);
            task = next.task ?? "";
            sentences = next.sentences ?? [];
            passages = next.passages;
          }
          return { kind: "finished", reply: "Button checked remaining." };
        }
        await btnHeldFirst.at;
        const againTask = structured<DrawnTaskResult>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId, again: true } }),
        );
        expect(againTask.sentences.some((s) => s.text === sentenceFor(1))).toBe(true);
        return { kind: "finished", reply: "Conversation stopped after again: true." };
      });

      const { core, mindId, ended, checkEnds, counts, cleanup } = await setupNote(adapter, {
        sentenceCount: 12,
        client: "claude-code",
      });
      try {
        await core.askInNote({ mindId, words: "Check the first four." });
        await ended(1);
        expect((await counts()).supported).toBe(4);

        phase = "concurrent";
        const btnStart = await core.checkWithOwnAi(mindId);
        expect(btnStart.kind).toBe("started");
        await btnHeldFirst.at;
        await core.askInNote({ mindId, words: "Check everything again." });
        await ended(2);
        convEnded.open();
        await expect.poll(() => checkEnds.length, { timeout: 15_000 }).toBe(1);
        expect(btnDrawnTexts).toHaveLength(8);
        for (let i = 1; i <= 4; i += 1) expect(btnDrawnTexts).not.toContain(sentenceFor(i));
        for (let i = 5; i <= 12; i += 1) expect(btnDrawnTexts).toContain(sentenceFor(i));
      } finally {
        cleanup();
      }

      const shared = newCheckShare();
      shared.unkept.add("conv-unkept-line-1");
      shared.unkept.add("conv-unkept-line-2");
      const judged = createJudgedOutside({
        requireMind: () => undefined,
        scopeOf: () => ({
          searchable: 0,
          reading: 0,
          folderId: "f-1",
          empty: null,
          check: {
            scope: { documentIds: [], excluded: new Map() },
            marked: { kind: "folder", folderId: "f-1", widened: false },
            wanted: null,
          },
        }),
        documentVersions: () => new Map(),
        searched: () => [],
        citedOutside: () => false,
        content: {
          read: (_id, fn) => fn(new Y.Doc().getXmlFragment(MIND_CONTENT_FIELD)),
          edit: (_id, fn) => fn(new Y.Doc().getXmlFragment(MIND_CONTENT_FIELD)),
          readSettings: (_id, fn) => fn(new Y.Doc().getMap("settings")),
          editSettings: (_id, fn) => fn(new Y.Doc().getMap("settings")),
        },
        now: () => new Date("2026-01-01T00:00:00.000Z"),
        withResult: (mark) => mark,
        retainEvidence: () => undefined,
      });
      expect(judged.finalizeUnkept("mind-1", shared, "pressed-1:")).toBe(0);

      const shares = createNoteCheckShares();
      const log = captureLog();
      const endedEvents: OwnAiCheckEnd[] = [];
      const pairing = {
        id: "p-throw",
        name: "Claude Code",
        client: "claude-code" as const,
        folderIds: ["f-1"],
        propose: true,
        lastUsedAt: null,
        createdAt: "2026-01-01T00:00:00.000Z",
      };
      const fakeOwnAi: OwnAiRunner = {
        installed: async () => true,
        status: async () => ({ kind: "ready" }),
        folder: async () => "/tmp/unused",
        choosesModes: () => false,
        purge: async () => true,
        run: async ({ started }) => {
          started?.();
          return { kind: "finished", reply: "Done." };
        },
      };
      const checks = createOwnAiChecks({
        runner: fakeOwnAi,
        askable: () => [pairing],
        consented: async () => true,
        emptyScope: () => null,
        checkGrant: (_pid, _mid, _stopped, share, _called, _onRep, _prefix, _sf, onShareTask) => {
          if (share) {
            share.all.add("line-held");
            share.held.set("line-held", "task-held");
            share.tasks.set("task-held", { numbers: [1], lines: ["line-held"], givenBack: false });
            onShareTask?.("task-held");
          }
          return { launch: { command: "noop", args: [], env: {} }, end: async () => undefined };
        },
        acquireShare: (id) => shares.acquire(id),
        titleOf: () => "Throw Note",
        progress: (_id, share) => ({ done: share.landed.size, total: share.all.size, pending: 0 }),
        finalizeUnkept: () => {
          throw new Error("boom");
        },
        heldBack: () => null,
        onReachChange: () => () => undefined,
        ended: (ev) => endedEvents.push(ev),
        lifetime: new AbortController().signal,
        log,
      });
      const startedThrow = await checks.check("mind-throw-id");
      expect(startedThrow.kind).toBe("started");
      await expect.poll(() => endedEvents.length, { timeout: 5_000 }).toBe(1);
      expect(
        log.lines.some(
          (line) => line.includes("ownCheckFinalizeUnkeptFailed") && line.includes("mind-throw-id"),
        ),
      ).toBe(true);
      const freshLease = shares.acquire("mind-throw-id");
      expect(freshLease.share.held.size).toBe(0);
      expect(freshLease.share.all.size).toBe(0);
      freshLease.end();
    });

    // Mixed-party CheckShare numbering invariant (#4057): when the Check button's run and a Note's
    // conversation share one CheckShare, the Check button's re-handed sentence takes the next number
    // (matching main), the conversation's re-handed sentence keeps its number, no number ever names
    // two sentences, and any report naming a number its task does not hold is refused.
    it("keeps Check button re-hand numbering fresh and conversation re-hand numbering steady on one shared CheckShare while refusing foreign numbers", async () => {
      const btnDrewFirst = gate();
      const convCheckedForeignAndRehanded = gate();
      const btnRun2Drew = gate();
      const convFinished = gate();
      const numberToText = new Map<number, string>();
      const recordNumber = (n: number, text: string) => {
        const prev = numberToText.get(n);
        if (prev !== undefined) expect(prev).toBe(text);
        else numberToText.set(n, text);
      };
      const expectRefused = async (
        agent: Agent,
        mindId: string,
        task: string,
        n: number,
        cite: CiteValue,
      ) => {
        const res = (await agent.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task,
            results: [{ n, verdict: "supported", cites: [cite] }],
          },
        })) as { isError?: boolean };
        expect(res.isError).toBe(true);
      };

      let btnRuns = 0;
      let convRehandedN = -1;
      let btnFirstS3N = -1;
      let btnSecondS3N = -1;

      const { adapter } = runner(async (agent, request) => {
        const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
        const isCheckButton = request.prompt.includes("The User pressed Check");
        const cites = new Map<string, CiteValue>();

        if (isCheckButton) {
          btnRuns += 1;
          if (btnRuns === 1) {
            const first = structured<DrawnTaskResult>(
              await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
            );
            expect(first.sentences).toHaveLength(3);
            for (const s of first.sentences) recordNumber(s.n, s.text);
            btnFirstS3N = first.sentences[2]?.n ?? -1;
            btnDrewFirst.reached();

            await convCheckedForeignAndRehanded.shut;
            // Refused: Check button task does not hold the conversation's sentence number (6).
            const s0 = first.sentences[0];
            if (s0) {
              const token1 = await citeForSentence(agent, s0, first.passages, cites);
              await expectRefused(agent, mindId, first.task, convRehandedN, token1);
            }

            // Report only the first 2 sentences and exit so orphan recovery re-hands sentence 3.
            await reportBatch(
              agent,
              mindId,
              first.task,
              first.sentences.slice(0, 2),
              first.passages,
              cites,
            );
            return { kind: "finished", reply: "Reported first two." };
          }

          // Orphan recovery run draws the unlanded sentence 3 under the next fresh number (7, not 3).
          const second = structured<DrawnTaskResult>(
            await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
          );
          expect(second.sentences).toHaveLength(1);
          const s3 = second.sentences[0];
          expect(s3?.text).toBe(sentenceFor(3));
          btnSecondS3N = s3?.n ?? -1;
          recordNumber(btnSecondS3N, s3?.text ?? "");
          expect(btnSecondS3N).toBeGreaterThan(convRehandedN);
          expect(btnSecondS3N).not.toBe(btnFirstS3N);
          btnRun2Drew.reached();

          // Refused: reporting sentence 3 under its stale earlier number (3) on the new task (7).
          if (s3) {
            const token3 = await citeForSentence(agent, s3, second.passages, cites);
            await expectRefused(agent, mindId, second.task, btnFirstS3N, token3);
          }

          await convFinished.shut;
          await reportBatch(agent, mindId, second.task, second.sentences, second.passages, cites);
          return { kind: "finished", reply: "Button finished sentence 3." };
        }

        // Conversation check shares the active CheckShare while Check button holds sentences 1..3.
        await btnDrewFirst.at;
        const convFirst = structured<DrawnTaskResult>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        );
        expect(convFirst.sentences).toHaveLength(3);
        for (const s of convFirst.sentences) recordNumber(s.n, s.text);
        const s6 = convFirst.sentences[2];
        expect(s6?.text).toBe(sentenceFor(6));
        const origS6N = s6?.n ?? -1;

        // Refused: conversation task does not hold the Check button's sentence number (1).
        const convS0 = convFirst.sentences[0];
        if (convS0) {
          const token4 = await citeForSentence(agent, convS0, undefined, cites);
          await expectRefused(agent, mindId, convFirst.task, 1, token4);
        }

        // Report sentences 4 and 5, leaving sentence 6 unreported so it is re-handed keeping its number.
        const rehanded = await reportBatch(
          agent,
          mindId,
          convFirst.task,
          convFirst.sentences.slice(0, 2),
          undefined,
          cites,
        );
        expect(rehanded.sentences).toHaveLength(1);
        const rehandedS6 = rehanded.sentences?.[0];
        expect(rehandedS6?.text).toBe(sentenceFor(6));
        convRehandedN = rehandedS6?.n ?? -1;
        expect(convRehandedN).toBe(origS6N);
        recordNumber(convRehandedN, sentenceFor(6));

        convCheckedForeignAndRehanded.open();
        await btnRun2Drew.at;

        // Refused: conversation task (holding 6) cannot report button run 2's fresh number (7).
        if (rehandedS6) {
          const token6 = await citeForSentence(agent, rehandedS6, undefined, cites);
          await expectRefused(agent, mindId, rehanded.task ?? "", btnSecondS3N, token6);
        }

        await reportBatch(
          agent,
          mindId,
          rehanded.task ?? "",
          rehanded.sentences ?? [],
          undefined,
          cites,
        );
        convFinished.open();
        return { kind: "finished", reply: "Conversation finished sentences 4 to 6." };
      });

      const { core, mindId, ended, checkEnds, counts, cleanup } = await setupNote(adapter, {
        sentenceCount: 6,
        client: "claude-code",
      });
      try {
        const btnStart = await core.checkWithOwnAi(mindId);
        expect(btnStart.kind).toBe("started");
        await btnDrewFirst.at;

        await core.askInNote({ mindId, words: "Check this note." });
        await ended(1);
        await expect.poll(() => checkEnds.length, { timeout: 15_000 }).toBe(1);
        expect(checkEnds[0]?.outcome).toBe("landed");
        expect(btnRuns).toBe(2);
        expect(btnFirstS3N).toBe(3);
        expect(convRehandedN).toBe(6);
        expect(btnSecondS3N).toBe(7);

        const view = await counts();
        expect(view.supported).toBe(6);
        expect(view.notChecked).toBe(0);
      } finally {
        cleanup();
      }
    });

    // Too-long sentence in a conversation check (#4057): a Note with one sentence too long for a
    // page and the rest reported records check_run as "done" with the too-long sentence in its
    // counts (both sentences total and not_checked), and createTurnChecks.finish() sees no remaining
    // sentences because markTooLong lands the too-long sentence on the share.
    it("records check_run as done with the too-long sentence counted when a Note has one too-long sentence and the rest reported", async () => {
      const tooLongSentence = `Harbour dossier note ${"detailed berth inspection log ".repeat(2_200)}ended.`;
      expect(tooLongSentence.length).toBeGreaterThan(60_000);

      const { adapter } = runner(async (agent, request) => {
        const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
        const cites = new Map<string, CiteValue>();
        const first = structured<DrawnTaskResult>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        );
        expect(first.sentences).toHaveLength(DEFAULT_CHECK_FIRST_DRAW);
        let task = first.task;
        let sentences = first.sentences;
        let passages = first.passages;
        while (sentences.length > 0) {
          const next = await reportBatch(agent, mindId, task, sentences, passages, cites);
          task = next.task ?? "";
          sentences = next.sentences ?? [];
          passages = next.passages;
        }
        return { kind: "finished", reply: "Checked all checkable sentences." };
      });

      const { core, mindId, mindClient, ended, usageEvents, cleanup } = await setupNote(adapter, {
        sentenceCount: 5,
        client: "claude-code",
        captureUsage: true,
      });
      try {
        writeMind(mindClient, [
          ...Array.from({ length: 5 }, (_, i) => note(sentenceFor(i + 1))),
          note(tooLongSentence),
        ]);
        await mindClient.settled();
        await core.askInNote({ mindId, words: "Check this note." });
        const end = await ended(1);
        expect(end?.state).toBe("landed");

        const noteView = await noteCheckView(core, mindId);
        try {
          expect(noteView.health.supported).toBe(5);
          expect(noteView.state?.cantCheck).toBe(1);
          expect(
            noteView.marks.filter(
              (each) => each.check.state === "not-checked" && each.check.reason === "too-long",
            ),
          ).toHaveLength(1);
        } finally {
          noteView.client.doc.destroy();
        }

        const checkRuns = usageEvents
          .filter((each) => each.event === "check_run")
          .map((each) => each.properties);
        expect(checkRuns).toHaveLength(1);
        expect(checkRuns[0]).toMatchObject({
          started_by: "conversation",
          outcome: "done",
          // 5 supported + 1 too-long = 6 sentences ("6_20" band, proving the too-long one is counted).
          sentences: "6_20",
          supported: "1_5",
          not_checked: "1_5",
        });
      } finally {
        cleanup();
      }

      // Also verify createTurnChecks.finish() directly against a share whose only remaining sentence
      // was landed by markTooLong: hasRemaining is false (done === total), never "stopped".
      const doc = new Y.Doc();
      const fragment = doc.getXmlFragment(MIND_CONTENT_FIELD);
      const p1 = new Y.XmlElement("paragraph");
      p1.setAttribute("id", "b-1");
      p1.insert(0, [new Y.XmlText(sentenceFor(1))]);
      const p2 = new Y.XmlElement("paragraph");
      p2.setAttribute("id", "b-2");
      p2.insert(0, [new Y.XmlText(tooLongSentence)]);
      fragment.insert(0, [p1, p2]);
      const judged = createJudgedOutside({
        requireMind: () => undefined,
        scopeOf: () => ({
          searchable: 1,
          reading: 0,
          folderId: "f-1",
          empty: null,
          check: {
            scope: { documentIds: ["d-1"], excluded: new Map() },
            marked: { kind: "folder", folderId: "f-1", widened: false },
            wanted: null,
          },
        }),
        documentVersions: () => new Map([["d-1", "v1"]]),
        searched: () => ["d-1"],
        citedOutside: () => false,
        content: {
          read: (_id, fn) => fn(fragment),
          edit: (_id, fn) => fn(fragment),
          readSettings: (_id, fn) => fn(doc.getMap("settings")),
          editSettings: (_id, fn) => fn(doc.getMap("settings")),
        },
        now: () => new Date("2026-01-01T00:00:00.000Z"),
        withResult: (mark, result) => ({
          ...mark,
          state: result.verdict,
          reason: result.verdict === "not-checked" ? result.reason : null,
          evidence: "evidence" in result ? (result.evidence ?? null) : null,
        }),
        retainEvidence: () => undefined,
      });
      const turnChecks = createTurnChecks({
        checkProgress: (id, share) => judged.progress(id, share),
        log: captureLog(),
      });
      const share = turnChecks.share("m-long", true);
      expect(share).toBeDefined();
      if (!share) return;
      const drawn = judged.task("m-long", new Set(["d-1"]), false, null, {
        share,
        most: 10,
        numbering: newCheckNumbering(),
      });
      expect(drawn.ok).toBe(true);
      if (!drawn.ok) return;
      expect(drawn.value.sentences).toHaveLength(2);
      turnChecks.claim("m-long", drawn.value.task);
      // Mark sentence 2 (too-long) via markTooLong and land sentence 1 directly on the share.
      const markedLong = judged.markTooLong(
        "m-long",
        new Set(["d-1"]),
        "Claude Code",
        drawn.value.task,
        [drawn.value.sentences[1]?.n ?? 2],
        null,
        share,
      );
      expect(markedLong).toEqual({ ok: true, value: 1 });
      const landed = judged.land(
        "m-long",
        new Set(["d-1"]),
        "Claude Code",
        drawn.value.task,
        [
          {
            n: drawn.value.sentences[0]?.n ?? 1,
            verdict: "nothing-to-check",
            evidence: [],
            explanation: null,
          },
        ],
        null,
        share,
      );
      expect(landed.ok).toBe(true);
      expect(judged.progress("m-long", share)).toEqual({ done: 2, total: 2, pending: 0 });
      const settled = turnChecks.finish(true, "conv:");
      expect(settled.get("m-long")).toEqual({ unkept: 0, hasRemaining: false });
    });

    // Conversation-scoped per-Note numbering across turns (#4057): on a 120-sentence Note where
    // turn 1 hands #1..#90 and reports 60, turn 2 ("continue") keeps crossing 61 at #61 (and #61..#90
    // on turn-1 sentences, #91..#120 on new ones), no number names two sentences across the turns,
    // and reporting n=1 with crossing 1's Citation under turn 2's task is refused and never lands on 61.
    it("keeps sentence numbers across turns of one conversation on continue and refuses stale n=1 on the later task", async () => {
      let turnNumber = 0;
      let cite1: CiteValue = "";
      let crossing61Turn1N = -1;
      let crossing61Turn2N = -1;
      const numberToText = new Map<number, string>();
      const recordNumber = (n: number, text: string) => {
        const prev = numberToText.get(n);
        if (prev !== undefined) expect(prev).toBe(text);
        else numberToText.set(n, text);
      };
      const staleRefused = gate();
      const continueTurn2 = gate();

      const { adapter } = runner(async (agent, request) => {
        turnNumber += 1;
        const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
        const cites = new Map<string, CiteValue>();
        const first = structured<DrawnTaskResult>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        );
        for (const s of first.sentences) recordNumber(s.n, s.text);

        if (turnNumber === 1) {
          expect(first.sentences).toHaveLength(DEFAULT_CHECK_FIRST_DRAW);
          expect(first.sentences[0]?.n).toBe(1);
          const s1 = first.sentences[0];
          if (!s1) throw new Error("Expected sentence 1");
          cite1 = await citeForSentence(agent, s1, first.passages, cites);
          let task = first.task;
          let sentences = first.sentences;
          let passages = first.passages;
          let landed = 0;
          while (landed < 53 && sentences.length > 0) {
            const next = await reportBatch(agent, mindId, task, sentences, passages, cites);
            landed += next.marked;
            task = next.task ?? "";
            sentences = next.sentences ?? [];
            passages = next.passages;
            for (const s of sentences) recordNumber(s.n, s.text);
          }
          // Page 7 holds sentences 54..63; report 54..60 so 61..63 already carry turn-1 numbers.
          expect(sentences).toHaveLength(10);
          const c61 = sentences.find((s) => s.text === sentenceFor(61));
          crossing61Turn1N = c61?.n ?? -1;
          expect(crossing61Turn1N).toBe(61);
          await reportBatch(agent, mindId, task, sentences.slice(0, 7), passages, cites);
          return { kind: "finished", reply: "Reported first 60." };
        }

        expect(first.sentences).toHaveLength(DEFAULT_CHECK_FIRST_DRAW);
        expect(first.sentences[0]?.text).toBe(sentenceFor(61));
        crossing61Turn2N = first.sentences[0]?.n ?? -1;
        expect(crossing61Turn2N).toBe(61);
        expect(first.sentences.map((s) => s.n)).toEqual([61, 62, 63]);

        // Submitting n=1 with crossing 1's Citation under turn 2's task must be refused and never land on 61.
        const staleReport = (await agent.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: first.task,
            results: [{ n: 1, verdict: "supported", cites: [cite1] }],
          },
        })) as { isError?: boolean };
        expect(staleReport.isError).toBe(true);
        staleRefused.reached();
        await continueTurn2.shut;

        let task = first.task;
        let sentences = first.sentences;
        let passages = first.passages;
        let totalTurn2 = 0;
        while (sentences.length > 0) {
          for (const s of sentences) recordNumber(s.n, s.text);
          const next = await reportBatch(agent, mindId, task, sentences, passages, cites);
          totalTurn2 += next.marked;
          task = next.task ?? "";
          sentences = next.sentences ?? [];
          passages = next.passages;
        }
        expect(totalTurn2).toBe(60);
        return { kind: "finished", reply: "Reported remaining 60." };
      });

      const { core, mindId, ended, counts, cleanup } = await setupNote(adapter, {
        sentenceCount: 120,
        client: "claude-code",
      });
      try {
        const start = await core.askInNote({ mindId, words: "Check this Note." });
        const end1 = await ended(1);
        expect(end1?.state).toBe("landed");
        expect((await counts()).supported).toBe(60);

        await core.askInNote({
          mindId,
          conversationId: convOf(start),
          words: "continue",
        });
        await staleRefused.at;
        // Crossing 61 must still be unchecked right after the refused n=1 report.
        const afterStaleView = await noteCheckView(core, mindId);
        try {
          expect(afterStaleView.health.supported).toBe(60);
          expect(afterStaleView.marks.some((m) => m.check.text === sentenceFor(61))).toBe(false);
        } finally {
          afterStaleView.client.doc.destroy();
        }
        continueTurn2.open();

        const end2 = await ended(2);
        expect(end2?.state).toBe("landed");
        expect(crossing61Turn1N).toBe(61);
        expect(crossing61Turn2N).toBe(61);
        expect(numberToText.size).toBe(120);
        const finalCounts = await counts();
        expect(finalCounts.supported).toBe(120);
        expect(finalCounts.notChecked).toBe(0);
      } finally {
        cleanup();
      }
    }, 60_000);

    // Conversation numbering with edits between turns and joining an active Check button share (#4057):
    // an edited sentence gets a fresh number while untouched sentences keep their turn-1 numbers;
    // when the conversation joins an active share, the share's next is raised to at least the
    // conversation's next so later draws never collide.
    it("gives edited sentences fresh numbers between turns while keeping untouched numbers and raises an active share's next on join", async () => {
      const edited65 = "Harbour crossing 65 carried 999 revised emergency containers on Pier 9.";
      const numberToText = new Map<number, string>();
      const recordNumber = (n: number, text: string) => {
        const prev = numberToText.get(n);
        if (prev !== undefined) expect(prev).toBe(text);
        else numberToText.set(n, text);
      };
      let turnNumber = 0;
      let editedN = -1;
      let btnNextAfterConvJoin = -1;
      const btnDrew1 = gate();
      const convJoined = gate();

      const { adapter } = runner(async (agent, request) => {
        const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
        const isCheckButton = request.prompt.includes("The User pressed Check");
        const cites = new Map<string, CiteValue>();

        if (isCheckButton) {
          const first = structured<DrawnTaskResult>(
            await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
          );
          expect(first.sentences).toHaveLength(3);
          expect(first.sentences.map((s) => s.n)).toEqual([1, 2, 3]);
          btnDrew1.reached();
          await convJoined.shut;
          const next = await reportBatch(
            agent,
            mindId,
            first.task,
            first.sentences,
            first.passages,
            cites,
          );
          // Conversation carried numbering.next >= 101 into this share, so Check button's next draw starts >= 101.
          if (next.sentences && next.sentences.length > 0) {
            btnNextAfterConvJoin = next.sentences[0]?.n ?? -1;
            await reportBatch(agent, mindId, next.task ?? "", next.sentences, next.passages, cites);
          }
          return { kind: "finished", reply: "Button done." };
        }

        turnNumber += 1;
        const first = structured<DrawnTaskResult>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        );
        for (const s of first.sentences) recordNumber(s.n, s.text);

        if (turnNumber === 1) {
          expect(first.sentences).toHaveLength(DEFAULT_CHECK_FIRST_DRAW);
          let task = first.task;
          let sentences = first.sentences;
          let passages = first.passages;
          let landed = 0;
          while (landed < 53 && sentences.length > 0) {
            const next = await reportBatch(agent, mindId, task, sentences, passages, cites);
            landed += next.marked;
            task = next.task ?? "";
            sentences = next.sentences ?? [];
            passages = next.passages;
            for (const s of sentences) recordNumber(s.n, s.text);
          }
          // Report page 7 (54..63), then draw page 8 (64..73) and report only 64 so 65..73 keep turn-1 numbers.
          expect(sentences).toHaveLength(10);
          const after7 = await reportBatch(agent, mindId, task, sentences, passages, cites);
          const page8 = after7.sentences ?? [];
          expect(page8).toHaveLength(10);
          for (const s of page8) recordNumber(s.n, s.text);
          // Report sentence 64 only, leaving 65..73 already numbered from turn 1.
          await reportBatch(
            agent,
            mindId,
            after7.task ?? "",
            page8.slice(0, 1),
            after7.passages,
            cites,
          );
          return { kind: "finished", reply: "Turn 1 reported 64." };
        }

        if (turnNumber === 2) {
          // Collect all remaining sentences across pages of turn 2 except the last 5.
          const byText = new Map<string, number>();
          let task = first.task;
          let sentences = first.sentences;
          let passages = first.passages;
          let reported = 0;
          const targetReport = 31; // 100 - 64 - 5 = 31
          while (sentences.length > 0 && reported < targetReport) {
            for (const s of sentences) {
              recordNumber(s.n, s.text);
              byText.set(s.text, s.n);
            }
            const take = Math.min(sentences.length, targetReport - reported);
            const next = await reportBatch(
              agent,
              mindId,
              task,
              sentences.slice(0, take),
              passages,
              cites,
            );
            reported += next.marked;
            task = next.task ?? "";
            sentences = next.sentences ?? [];
            passages = next.passages;
          }
          // Untouched sentences 66..73 kept their turn-1 numbers; edited sentence 65 got a new number >= 74.
          for (const idx of [66, 67, 68, 69, 70, 71, 72, 73]) {
            expect(byText.get(sentenceFor(idx))).toBe(idx);
          }
          editedN = byText.get(edited65) ?? -1;
          expect(editedN).toBeGreaterThanOrEqual(74);
          expect(editedN).not.toBe(65);
          return { kind: "finished", reply: "Turn 2 reported most." };
        }

        // Turn 3 joins the Check button's active share (button holds 3 of the 5 left; conversation draws 2).
        expect(first.sentences).toHaveLength(2);
        // Report only 1 and let Check button draw the final sentence after join so we observe share.next >= conv.next.
        await reportBatch(
          agent,
          mindId,
          first.task,
          first.sentences.slice(0, 1),
          first.passages,
          cites,
        );
        convJoined.open();
        return { kind: "finished", reply: "Turn 3 done." };
      });

      const { core, mindId, mindClient, ended, checkEnds, counts, cleanup } = await setupNote(
        adapter,
        {
          sentenceCount: 100,
          client: "claude-code",
          extraReportLines: [edited65],
        },
      );
      try {
        const start = await core.askInNote({ mindId, words: "Check this Note." });
        await ended(1);

        // Edit sentence 65 in place between turns so every other paragraph keeps its blockId and text.
        mindClient.doc.transact(() => {
          const para = mindClient.doc.getXmlFragment(MIND_CONTENT_FIELD).get(64);
          if (para instanceof Y.XmlElement) {
            const textNode = para.get(0);
            if (textNode instanceof Y.XmlText) {
              textNode.delete(0, textNode.length);
              textNode.insert(0, edited65);
            }
          }
        });
        await mindClient.settled();

        await core.askInNote({ mindId, conversationId: convOf(start), words: "continue" });
        await ended(2);
        expect(editedN).toBeGreaterThanOrEqual(74);

        // Now Check button starts first on the 5 remaining sentences (draws 3 as 1..3), then turn 3 joins.
        const btnStart = await core.checkWithOwnAi(mindId);
        expect(btnStart.kind).toBe("started");
        await btnDrew1.at;
        await core.askInNote({ mindId, conversationId: convOf(start), words: "continue" });
        await ended(3);
        await expect.poll(() => checkEnds.length, { timeout: 15_000 }).toBe(1);
        expect(btnNextAfterConvJoin).toBeGreaterThanOrEqual(101);
        const finalCounts = await counts();
        expect(finalCounts.supported).toBe(100);
        expect(finalCounts.notChecked).toBe(0);
      } finally {
        cleanup();
      }
    }, 60_000);

    // Progress line monotonic floor and mid-check sentence deletion reset (#4057):
    // removing 5 marks while total stays 120 holds the line at 90 of 120 (not 86);
    // deleting 60 checked sentences resets total to 60 and shows the true done of 60 (never 60 of 60)
    // and holds from there on BOTH the conversation path and the Check button path.
    it("holds progress steady when marks are removed mid-check and resets to true counts when checked sentences are deleted", async () => {
      const page1Reported = gate();
      const marksRemoved5 = gate();
      const after91Reported = gate();
      const sixtyDeleted = gate();
      const after92Reported = gate();
      const marksRemoved2 = gate();
      let doingAfter5Removed: { done: number; total: number } | null = null;
      let doingAfter60Deleted: { done: number; total: number } | null = null;
      let doingAfter2Removed: { done: number; total: number } | null = null;

      const { adapter } = runner(async (agent, request) => {
        const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
        const cites = new Map<string, CiteValue>();
        const page1 = structured<DrawnTaskResult>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        );
        expect(page1.sentences).toHaveLength(DEFAULT_CHECK_FIRST_DRAW);
        let rep1: ReportResult = await reportBatch(
          agent,
          mindId,
          page1.task,
          page1.sentences,
          page1.passages,
          cites,
        );
        expect(rep1.sentences).toHaveLength(CONVERSATION_CHECK_PAGE_SENTENCES);
        let landed = page1.sentences.length;
        while (landed < 93 && (rep1.sentences?.length ?? 0) > 0) {
          rep1 = await reportBatch(
            agent,
            mindId,
            rep1.task ?? "",
            rep1.sentences ?? [],
            rep1.passages,
            cites,
          );
          landed += rep1.marked;
        }
        expect(landed).toBe(93);
        page1Reported.reached();
        await marksRemoved5.shut;

        // Report 1 more sentence (94) after 5 marks were removed: true done is 89 of 120, line holds 93 of 120.
        const s94 = rep1.sentences?.[0];
        if (!s94) throw new Error("Expected sentence 94");
        const rep2 = await reportBatch(agent, mindId, rep1.task ?? "", [s94], rep1.passages, cites);
        after91Reported.reached();
        await sixtyDeleted.shut;

        // Report 1 more sentence (95) after 60 checked sentences were deleted: true done is 30 of 60, never 60 of 60.
        const s95 = rep2.sentences?.find((s) => s.text === sentenceFor(95));
        if (!s95) throw new Error("Expected sentence 95");
        const rep3 = await reportBatch(agent, mindId, rep2.task ?? "", [s95], rep2.passages, cites);
        after92Reported.reached();
        await marksRemoved2.shut;

        // Report 1 more sentence (96) after 2 marks were removed while total stays 60: true done is 29, holds 30 of 60.
        const s96 = rep3.sentences?.find((s) => s.text === sentenceFor(96));
        if (!s96) throw new Error("Expected sentence 96");
        const rep4 = await reportBatch(agent, mindId, rep3.task ?? "", [s96], rep3.passages, cites);

        // Finish the remaining sentences of the 60.
        let task = rep4.task ?? "";
        let sentences = rep4.sentences ?? [];
        let passages = rep4.passages;
        while (sentences.length > 0) {
          const next = await reportBatch(agent, mindId, task, sentences, passages, cites);
          task = next.task ?? "";
          sentences = next.sentences ?? [];
          passages = next.passages;
        }
        return { kind: "finished", reply: "Done." };
      });

      const { core, mindId, mindClient, turns, ended, counts, cleanup } = await setupNote(adapter, {
        sentenceCount: 120,
        client: "claude-code",
      });
      const latestChecking = () => {
        for (let i = turns.length - 1; i >= 0; i -= 1) {
          const doing = turns[i]?.doing;
          if (doing?.kind === "checking") return { done: doing.done, total: doing.total };
        }
        return null;
      };
      try {
        await core.askInNote({ mindId, words: "Check this Note." });
        await page1Reported.at;
        await expect.poll(latestChecking, { timeout: 5_000 }).toEqual({ done: 93, total: 120 });

        // Remove 5 marks mid-check while total stays 120.
        for (let i = 1; i <= 5; i += 1) await takeResultOff(mindClient, sentenceFor(i));
        await mindClient.settled();
        marksRemoved5.open();

        await after91Reported.at;
        doingAfter5Removed = latestChecking();
        expect(doingAfter5Removed).toEqual({ done: 93, total: 120 });

        // Delete 60 checked sentences (sentences 6..65, indices 5..64): 60 sentences remain (29 checked, 31 unchecked).
        mindClient.doc.transact(() => {
          mindClient.doc.getXmlFragment(MIND_CONTENT_FIELD).delete(5, 60);
        });
        await mindClient.settled();
        sixtyDeleted.open();

        await after92Reported.at;
        await expect.poll(latestChecking, { timeout: 5_000 }).toEqual({ done: 30, total: 60 });
        doingAfter60Deleted = latestChecking();
        expect(doingAfter60Deleted).toEqual({ done: 30, total: 60 });
        // Must never have invented "60 of 60" while sentences were still unchecked.
        expect(
          turns.some(
            (turn) =>
              turn.doing?.kind === "checking" && turn.doing.total === 60 && turn.doing.done === 60,
          ),
        ).toBe(false);

        // Remove 2 marks while total stays 60 -> line holds at 30 of 60 after sentence 96 lands (true done 29).
        await takeResultOff(mindClient, sentenceFor(66));
        await takeResultOff(mindClient, sentenceFor(67));
        await mindClient.settled();
        marksRemoved2.open();

        const end = await ended(1);
        expect(end?.state).toBe("landed");
        // After removing 2 marks at total 60, the line must never have dropped below 30 while total stayed 60.
        const atTotal60 = turns
          .map((turn) => turn.doing)
          .filter((d): d is { kind: "checking"; done: number; total: number } =>
            Boolean(d && d.kind === "checking" && d.total === 60),
          );
        expect(atTotal60.length).toBeGreaterThanOrEqual(1);
        doingAfter2Removed = atTotal60[0] ?? null;
        expect(doingAfter2Removed).toMatchObject({ done: 30, total: 60 });
        for (const sample of atTotal60) {
          expect(sample.done).toBeGreaterThanOrEqual(30);
          expect(sample.done).toBeLessThan(60);
        }
        const finalCounts = await counts();
        expect(finalCounts.supported).toBe(60);
        expect(finalCounts.notChecked).toBe(0);
      } finally {
        cleanup();
      }

      // Same floor and deletion-reset checks on the Check button path (`ownRun.ts`).
      const buttonProgress: OwnAiCheckProgress[] = [];
      const buttonEnds: OwnAiCheckEnd[] = [];
      const snapshots = [
        { done: 90, total: 120, pending: 30 },
        { done: 86, total: 120, pending: 34 },
        { done: 30, total: 60, pending: 30 },
        { done: 29, total: 60, pending: 31 },
        { done: 60, total: 60, pending: 0 },
      ];
      let stepIdx = 0;
      let notifyCalled:
        | ((call: {
            tool: "report_check";
            outcome: "done";
            problem: null;
            summary: string;
            count: number;
            effects: [];
            documentIds: [];
          }) => void)
        | null = null;
      const pairing = {
        id: "p-prog",
        name: "Claude Code",
        client: "claude-code" as const,
        folderIds: ["f-1"],
        propose: true,
        lastUsedAt: null,
        createdAt: "2026-01-01T00:00:00.000Z",
      };
      const fakeOwnAi: OwnAiRunner = {
        installed: async () => true,
        status: async () => ({ kind: "ready" }),
        folder: async () => "/tmp/unused",
        choosesModes: () => false,
        purge: async () => true,
        run: async ({ started }) => {
          started?.();
          for (let i = 0; i < snapshots.length; i += 1) {
            stepIdx = i;
            notifyCalled?.({
              tool: "report_check",
              outcome: "done",
              problem: null,
              summary: "",
              count: 1,
              effects: [],
              documentIds: [],
            });
          }
          return { kind: "finished", reply: "Done." };
        },
      };
      const checks = createOwnAiChecks({
        runner: fakeOwnAi,
        askable: () => [pairing],
        consented: async () => true,
        emptyScope: () => null,
        checkGrant: (_pid, _mid, _stopped, _share, called) => {
          notifyCalled = (call) => called?.(call);
          return { launch: { command: "noop", args: [], env: {} }, end: async () => undefined };
        },
        titleOf: () => "Progress Note",
        progress: () => snapshots[stepIdx] ?? { done: 60, total: 60, pending: 0 },
        heldBack: () => null,
        onReachChange: () => () => undefined,
        progressed: (ev) => buttonProgress.push(ev),
        ended: (ev) => buttonEnds.push(ev),
        lifetime: new AbortController().signal,
        log: captureLog(),
      });
      const btnStart = await checks.check("mind-prog");
      expect(btnStart.kind).toBe("started");
      await expect.poll(() => buttonEnds.length, { timeout: 5_000 }).toBe(1);
      expect(buttonProgress.map(({ done, total }) => ({ done, total }))).toEqual([
        { done: 90, total: 120 },
        { done: 30, total: 60 },
        { done: 60, total: 60 },
      ]);
    }, 60_000);

    // Per-party unkept count at finalize time (`judgedOutside.ts`) and both `finally` lease ends
    // (`ownRun.ts` and `noteCheckShares.ts`) when a throw escapes past the inner catch (#4057).
    it("counts finalizeUnkept per party when both parties hold unkept sentences and releases leases in finally on a throw past the inner catch", async () => {
      // 1. Two parties on one shared CheckShare hold 2 and 1 unrepaired unkept sentences respectively.
      const doc = new Y.Doc();
      const fragment = doc.getXmlFragment(MIND_CONTENT_FIELD);
      for (let i = 1; i <= 3; i += 1) {
        const p = new Y.XmlElement("paragraph");
        p.setAttribute("id", `b-${i}`);
        p.insert(0, [new Y.XmlText(sentenceFor(i))]);
        fragment.insert(fragment.length, [p]);
      }
      const judged = createJudgedOutside({
        requireMind: () => undefined,
        scopeOf: () => ({
          searchable: 1,
          reading: 0,
          folderId: "f-1",
          empty: null,
          check: {
            scope: { documentIds: ["d-1"], excluded: new Map() },
            marked: { kind: "folder", folderId: "f-1", widened: false },
            wanted: null,
          },
        }),
        documentVersions: () => new Map([["d-1", "v1"]]),
        searched: () => ["d-1"],
        citedOutside: () => false,
        content: {
          read: (_id, fn) => fn(fragment),
          edit: (_id, fn) => fn(fragment),
          readSettings: (_id, fn) => fn(doc.getMap("settings")),
          editSettings: (_id, fn) => fn(doc.getMap("settings")),
        },
        now: () => new Date("2026-01-01T00:00:00.000Z"),
        withResult: (mark, result) => ({
          ...mark,
          state: result.verdict,
          reason: result.verdict === "not-checked" ? result.reason : null,
          evidence: "evidence" in result ? (result.evidence ?? null) : null,
        }),
        retainEvidence: () => undefined,
      });
      const share = newCheckShare();
      const badEvidence = [
        {
          passageId: "p-1",
          documentId: "d-1",
          documentName: "HarbourReport.md",
          contentHash: "v1",
          quote: sentenceFor(1),
          pageFrom: 5,
          pageTo: 2,
          location: null,
          check: "found" as const,
          checkReason: null,
        },
      ];
      const partyA = judged.task("m-unkept", new Set(["d-1"]), false, null, {
        share,
        most: 2,
        party: "conv-1:",
      });
      const partyB = judged.task("m-unkept", new Set(["d-1"]), false, null, {
        share,
        most: 1,
        party: "pressed-1:",
      });
      expect(partyA.ok && partyB.ok).toBe(true);
      if (!partyA.ok || !partyB.ok) return;
      expect(partyA.value.sentences).toHaveLength(2);
      expect(partyB.value.sentences).toHaveLength(1);
      const landA = judged.land(
        "m-unkept",
        new Set(["d-1"]),
        "Claude Code",
        partyA.value.task,
        partyA.value.sentences.map((s) => ({
          n: s.n,
          verdict: "supported" as const,
          evidence: badEvidence,
          explanation: "Reversed units trigger unkept.",
        })),
        null,
        share,
        "conv-1:t1",
      );
      const landB = judged.land(
        "m-unkept",
        new Set(["d-1"]),
        "Claude Code",
        partyB.value.task,
        partyB.value.sentences.map((s) => ({
          n: s.n,
          verdict: "supported" as const,
          evidence: badEvidence,
          explanation: "Reversed units trigger unkept.",
        })),
        null,
        share,
        "pressed-1:t1",
      );
      expect(landA.ok && landB.ok).toBe(true);
      if (!landA.ok || !landB.ok) return;
      expect(landA.value.evidenceUnkept).toHaveLength(2);
      expect(landB.value.evidenceUnkept).toHaveLength(1);
      expect(judged.finalizeUnkept("m-unkept", share, "conv-1:")).toBe(2);
      expect(share.unkept.size).toBe(2);
      // Party B must receive its own unkept count (1), not the whole share's (3).
      expect(judged.finalizeUnkept("m-unkept", share, "pressed-1:")).toBe(1);
      expect(share.unkept.size).toBe(3);

      // 2. `ownRun.ts` finally releases the share lease & running lock on a throw past the inner catch.
      const shares = createNoteCheckShares();
      const baseLog = captureLog();
      let throwInFinalize = true;
      const throwingRunLog: Logger = {
        ...baseLog,
        warn: (event, fields) => {
          if (event === "agents.ownCheckFinalizeUnkeptFailed" && throwInFinalize) {
            throw new Error("log-boom");
          }
          baseLog.warn(event, fields);
        },
      };
      const endedEvents: OwnAiCheckEnd[] = [];
      const pairing = {
        id: "p-finally",
        name: "Claude Code",
        client: "claude-code" as const,
        folderIds: ["f-1"],
        propose: true,
        lastUsedAt: null,
        createdAt: "2026-01-01T00:00:00.000Z",
      };
      const fakeOwnAi: OwnAiRunner = {
        installed: async () => true,
        status: async () => ({ kind: "ready" }),
        folder: async () => "/tmp/unused",
        choosesModes: () => false,
        purge: async () => true,
        run: async ({ started }) => {
          started?.();
          return { kind: "finished", reply: "Done." };
        },
      };
      const checks = createOwnAiChecks({
        runner: fakeOwnAi,
        askable: () => [pairing],
        consented: async () => true,
        emptyScope: () => null,
        checkGrant: (
          _pid,
          _mid,
          _stopped,
          activeShare,
          _called,
          _onRep,
          _prefix,
          _sf,
          onShareTask,
        ) => {
          if (activeShare) {
            activeShare.all.add("line-held");
            activeShare.held.set("line-held", "task-held");
            activeShare.tasks.set("task-held", {
              numbers: [1],
              lines: ["line-held"],
              givenBack: false,
            });
            onShareTask?.("task-held");
          }
          return { launch: { command: "noop", args: [], env: {} }, end: async () => undefined };
        },
        acquireShare: (id) => shares.acquire(id),
        titleOf: () => "Finally Note",
        progress: (_id, activeShare) => ({
          done: activeShare.landed.size,
          total: activeShare.all.size,
          pending: 0,
        }),
        finalizeUnkept: () => {
          if (throwInFinalize) throw new Error("boom");
          return 0;
        },
        heldBack: () => null,
        onReachChange: () => () => undefined,
        ended: (ev) => endedEvents.push(ev),
        lifetime: new AbortController().signal,
        log: throwingRunLog,
      });
      const firstStart = await checks.check("mind-finally");
      expect(firstStart.kind).toBe("started");
      await expect
        .poll(() => baseLog.lines.some((line) => line.includes("ownCheckFinishFailed")), {
          timeout: 5_000,
        })
        .toBe(true);
      const probeLease = shares.acquire("mind-finally");
      expect(probeLease.share.held.size).toBe(0);
      expect(probeLease.share.all.size).toBe(0);
      probeLease.end();
      // Next check on the same Note can start and finish cleanly.
      throwInFinalize = false;
      const secondStart = await checks.check("mind-finally");
      expect(secondStart.kind).toBe("started");
      await expect.poll(() => endedEvents.length, { timeout: 5_000 }).toBe(1);

      // 3. `noteCheckShares.ts` finally releases the share lease on a throw past the inner catch.
      const convShares = createNoteCheckShares();
      const convBaseLog = captureLog();
      const throwingConvLog: Logger = {
        ...convBaseLog,
        warn: (event, fields) => {
          if (event === "agents.ownAiConversation.finalizeUnkeptFailed") {
            throw new Error("conv-log-boom");
          }
          convBaseLog.warn(event, fields);
        },
      };
      const turnChecks = createTurnChecks({
        acquireShare: (id, numbering) => convShares.acquire(id, numbering),
        finalizeUnkept: () => {
          throw new Error("boom");
        },
        log: throwingConvLog,
      });
      const convShare = turnChecks.share("mind-conv-finally", true);
      expect(convShare).toBeDefined();
      if (!convShare) return;
      convShare.all.add("conv-line-1");
      convShare.held.set("conv-line-1", "conv-task-1");
      turnChecks.claim("mind-conv-finally", "conv-task-1");
      expect(() => turnChecks.finish(true, "conv-1:")).toThrow("conv-log-boom");
      const nextConvLease = convShares.acquire("mind-conv-finally");
      expect(nextConvLease.share.held.size).toBe(0);
      expect(nextConvLease.share.all.size).toBe(0);
      nextConvLease.end();
    });

    // Too-long sentence first met on page 2 inside `report_check` (#4057, #4036): page 1 carries 3
    // normal sentences without touching sentence 4; `report_check` encounters sentence 4 (too-long)
    // when drawing page 2, marks it `too-long`, hands out the next 10 normal sentences (then the
    // rest in pages of 10), and includes the too-long verdict in `check_run`'s `not_checked` count.
    it("counts a too-long sentence first met on page 2 inside report_check in check_run", async () => {
      const tooLongSentence = `Harbour dossier note ${"detailed berth inspection log ".repeat(2_200)}ended.`;
      expect(tooLongSentence.length).toBeGreaterThan(60_000);
      let page2Texts: string[] = [];

      const { adapter } = runner(async (agent, request) => {
        const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
        const cites = new Map<string, CiteValue>();
        const page1 = structured<DrawnTaskResult>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        );
        expect(page1.sentences).toHaveLength(DEFAULT_CHECK_FIRST_DRAW);
        const rep1 = await reportBatch(
          agent,
          mindId,
          page1.task,
          page1.sentences,
          page1.passages,
          cites,
        );
        page2Texts = (rep1.sentences ?? []).map((s) => s.text);
        expect(page2Texts).toHaveLength(CONVERSATION_CHECK_PAGE_SENTENCES);
        expect(page2Texts[0]).toBe(sentenceFor(5));
        expect(page2Texts.at(-1)).toBe(sentenceFor(14));
        let task = rep1.task ?? "";
        let sentences = rep1.sentences ?? [];
        let passages = rep1.passages;
        let restMarked = 0;
        while (sentences.length > 0) {
          const rep = await reportBatch(agent, mindId, task, sentences, passages, cites);
          restMarked += rep.marked;
          task = rep.task ?? "";
          sentences = rep.sentences ?? [];
          passages = rep.passages;
        }
        expect(restMarked).toBe(88);
        return { kind: "finished", reply: "Checked 91 normal and skipped 1 too-long on page 2." };
      });

      const { core, mindId, mindClient, ended, usageEvents, cleanup } = await setupNote(adapter, {
        sentenceCount: 92,
        client: "claude-code",
        captureUsage: true,
      });
      try {
        writeMind(mindClient, [
          ...Array.from({ length: 3 }, (_, i) => note(sentenceFor(i + 1))),
          note(tooLongSentence),
          ...Array.from({ length: 88 }, (_, i) => note(sentenceFor(i + 5))),
        ]);
        await mindClient.settled();
        await core.askInNote({ mindId, words: "Check this Note." });
        const end = await ended(1);
        expect(end?.state).toBe("landed");
        expect(page2Texts).toHaveLength(CONVERSATION_CHECK_PAGE_SENTENCES);

        const noteView = await noteCheckView(core, mindId);
        try {
          expect(noteView.health.supported).toBe(91);
          expect(noteView.state?.cantCheck).toBe(1);
          expect(
            noteView.marks.filter(
              (each) => each.check.state === "not-checked" && each.check.reason === "too-long",
            ),
          ).toHaveLength(1);
        } finally {
          noteView.client.doc.destroy();
        }

        const checkRuns = usageEvents
          .filter((each) => each.event === "check_run")
          .map((each) => each.properties);
        expect(checkRuns).toHaveLength(1);
        expect(checkRuns[0]).toMatchObject({
          started_by: "conversation",
          outcome: "done",
          sentences: "over_50",
          supported: "over_50",
          not_checked: "1_5",
        });
      } finally {
        cleanup();
      }
    }, 60_000);

    // Outer `finally` in `noteCheckShares.ts` ends every remaining Note's lease when an earlier Note
    // throws during `finish`, and `ownRun.ts` `finally` clears `running` when `offReach` or `endGrant`
    // throws so the Check button can start again (#4057).
    it("releases remaining Note leases when finish throws on the first Note, and clears running on offReach/endGrant throw", async () => {
      // 1. Two Notes held on one turn: throw on the first Note inside finish -> second Note's lease ends.
      const convShares = createNoteCheckShares();
      const convBaseLog = captureLog();
      const throwingConvLog: Logger = {
        ...convBaseLog,
        warn: (event, fields) => {
          if (event === "agents.ownAiConversation.finalizeUnkeptFailed") {
            throw new Error("first-note-boom");
          }
          convBaseLog.warn(event, fields);
        },
      };
      const turnChecks = createTurnChecks({
        acquireShare: (id, numbering) => convShares.acquire(id, numbering),
        finalizeUnkept: (id) => {
          if (id === "mind-outer-1") throw new Error("boom-1");
          return 0;
        },
        log: throwingConvLog,
      });
      const share1 = turnChecks.share("mind-outer-1", true);
      const share2 = turnChecks.share("mind-outer-2", true);
      expect(share1).toBeDefined();
      expect(share2).toBeDefined();
      if (!share1 || !share2) return;
      share1.all.add("line-1");
      share1.held.set("line-1", "task-1");
      turnChecks.claim("mind-outer-1", "task-1");
      share2.all.add("line-2");
      share2.held.set("line-2", "task-2");
      turnChecks.claim("mind-outer-2", "task-2");

      expect(() => turnChecks.finish(true, "conv-outer:")).toThrow("first-note-boom");
      // Second Note's lease was ended by the outer finally, so its next check starts with a fresh share.
      const nextLease2 = convShares.acquire("mind-outer-2");
      expect(nextLease2.share.held.size).toBe(0);
      expect(nextLease2.share.all.size).toBe(0);
      nextLease2.end();

      // 2. Throw from `offReach` before `running.delete` inside try -> Check button can still start
      //    again because `finally` deletes `target.targetId` from `running`.
      const shares = createNoteCheckShares();
      const baseLog = captureLog();
      const endedEvents: OwnAiCheckEnd[] = [];
      let throwInOffReach = true;
      const pairing = {
        id: "p-offReach",
        name: "Claude Code",
        client: "claude-code" as const,
        folderIds: ["f-1"],
        propose: true,
        lastUsedAt: null,
        createdAt: "2026-01-01T00:00:00.000Z",
      };
      const fakeOwnAi: OwnAiRunner = {
        installed: async () => true,
        status: async () => ({ kind: "ready" }),
        folder: async () => "/tmp/unused",
        choosesModes: () => false,
        purge: async () => true,
        run: async ({ started }) => {
          started?.();
          return { kind: "finished", reply: "Done." };
        },
      };
      const checks = createOwnAiChecks({
        runner: fakeOwnAi,
        askable: () => [pairing],
        consented: async () => true,
        emptyScope: () => null,
        checkGrant: () => ({
          launch: { command: "noop", args: [], env: {} },
          end: async () => undefined,
        }),
        acquireShare: (id) => shares.acquire(id),
        titleOf: () => "Throw in offReach",
        progress: (_id, activeShare) => ({
          done: activeShare.landed.size,
          total: activeShare.all.size,
          pending: 0,
        }),
        heldBack: () => null,
        onReachChange: () => () => {
          if (throwInOffReach) throw new Error("off-reach-boom");
        },
        ended: (ev) => endedEvents.push(ev),
        lifetime: new AbortController().signal,
        log: baseLog,
      });
      const mindId = "mind-offReach";
      expect((await checks.check(mindId)).kind).toBe("started");
      await expect
        .poll(() => baseLog.lines.some((line) => line.includes("ownCheckFinishFailed")), {
          timeout: 5_000,
        })
        .toBe(true);
      throwInOffReach = false;
      const retry = await checks.check(mindId);
      expect(retry.kind).toBe("started");
      await expect.poll(() => endedEvents.length, { timeout: 5_000 }).toBe(1);
    });

    // Deleting a conversation clears its per-Note sentence numbering, so a new conversation on that
    // Note starts numbering again from 1 (#4057).
    it("clears conversation sentence numbering when the conversation is deleted", async () => {
      let turn = 0;
      const drawnNumbers: number[][] = [];
      const { adapter } = runner(async (agent, request) => {
        turn += 1;
        const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
        const cites = new Map<string, CiteValue>();
        const drawn = structured<DrawnTaskResult>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        );
        drawnNumbers.push(drawn.sentences.map((s) => s.n));
        if (turn === 1) {
          // Report only sentence 1 (n=1), leaving sentence 2 (n=2) unchecked.
          await reportBatch(
            agent,
            mindId,
            drawn.task,
            drawn.sentences.slice(0, 1),
            drawn.passages,
            cites,
          );
          return { kind: "finished", reply: "Checked sentence 1 only." };
        }
        await reportBatch(agent, mindId, drawn.task, drawn.sentences, drawn.passages, cites);
        return { kind: "finished", reply: "Checked remaining sentence." };
      });

      const { core, mindId, ended, cleanup } = await setupNote(adapter, {
        sentenceCount: 2,
        client: "claude-code",
      });
      try {
        const first = await core.askInNote({ mindId, words: "Check sentence 1." });
        expect(first.kind).toBe("started");
        if (first.kind !== "started") return;
        await ended(1);
        expect(drawnNumbers[0]).toEqual([1, 2]);

        await core.deleteNoteConversation(first.conversationId);

        const second = await core.askInNote({ mindId, words: "Check the rest." });
        expect(second.kind).toBe("started");
        await ended(2);
        // New conversation on the same Note starts fresh from 1 rather than keeping n=2.
        expect(drawnNumbers[1]).toEqual([1]);
      } finally {
        cleanup();
      }
    });

    it("preserves again: true across a rules-alone conversation page while keeping Check button rules-alone unchanged", async () => {
      const longSentence = `Harbour station 1 logged 101 high tides in March ${"along the outer seawall gauge ".repeat(860)}at dawn.`;
      expect(longSentence.length).toBeGreaterThan(25_000);
      expect(longSentence.length).toBeLessThan(28_000);

      let phase: "turn1" | "turn2" | "button" = "turn1";
      let turn1RulesMore: string | undefined;
      let turn2RulesMore: string | undefined;
      let turn2FollowUpCount = 0;
      let buttonRulesMore: string | undefined;

      const { adapter } = runner(async (agent, request) => {
        const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
        const citeCrossing1 = async (): Promise<CiteValue> => {
          const folder = filesFolderOf(request);
          if (folder) {
            const cited = await fileCitation(folder, sentenceFor(1));
            if (!cited) throw new Error("Missing crossing 1 file cite");
            return cited;
          }
          const res = structured<{ passages: { text: string }[] }>(
            await agent.callTool({
              name: "search",
              arguments: { query: "Harbour crossing 1", cited: true },
            }),
          );
          const token = res.passages
            .map((p) => p.text)
            .join("\n")
            .match(/(\[:\d+\.\d+[a-z]{2}\]|\[cite:[^\]]+\])\s*Harbour crossing 1/)?.[1];
          if (!token) throw new Error("Missing crossing 1 cite");
          return token;
        };
        if (phase === "turn1") {
          const alone = structured<DrawnTaskResult>(
            await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
          );
          expect(alone.sentences).toEqual([]);
          turn1RulesMore = alone.more;
          const drawn = structured<DrawnTaskResult>(
            await agent.callTool({
              name: "check_mind_yourself",
              arguments: { mindId, task: alone.task },
            }),
          );
          expect(drawn.sentences).toHaveLength(1);
          const token = await citeCrossing1();
          structured<ReportResult>(
            await agent.callTool({
              name: "report_check",
              arguments: {
                mindId,
                task: drawn.task,
                results: [{ n: drawn.sentences[0]?.n ?? 1, verdict: "supported", cites: [token] }],
              },
            }),
          );
          return { kind: "finished", reply: "Turn 1 checked." };
        }
        if (phase === "turn2") {
          const alone = structured<DrawnTaskResult>(
            await agent.callTool({
              name: "check_mind_yourself",
              arguments: { mindId, again: true },
            }),
          );
          expect(alone.sentences).toEqual([]);
          turn2RulesMore = alone.more;
          // Follow-up plain check_mind_yourself (without again: true) must still draw the sentence.
          const drawn = structured<DrawnTaskResult>(
            await agent.callTool({
              name: "check_mind_yourself",
              arguments: { mindId, task: alone.task },
            }),
          );
          turn2FollowUpCount = drawn.sentences.length;
          if (drawn.sentences.length > 0) {
            const token = await citeCrossing1();
            structured<ReportResult>(
              await agent.callTool({
                name: "report_check",
                arguments: {
                  mindId,
                  task: drawn.task,
                  results: [
                    { n: drawn.sentences[0]?.n ?? 1, verdict: "supported", cites: [token] },
                  ],
                },
              }),
            );
          }
          return { kind: "finished", reply: "Turn 2 checked again." };
        }
        const alone = structured<DrawnTaskResult>(
          await agent.callTool({
            name: "check_mind_yourself",
            arguments: { mindId, again: true },
          }),
        );
        expect(alone.sentences).toEqual([]);
        buttonRulesMore = alone.more;
        const drawn = structured<DrawnTaskResult>(
          await agent.callTool({
            name: "check_mind_yourself",
            arguments: { mindId, again: true, task: alone.task },
          }),
        );
        if (drawn.sentences.length > 0) {
          const token = await citeCrossing1();
          structured<ReportResult>(
            await agent.callTool({
              name: "report_check",
              arguments: {
                mindId,
                task: drawn.task,
                results: [{ n: drawn.sentences[0]?.n ?? 1, verdict: "supported", cites: [token] }],
              },
            }),
          );
        }
        return { kind: "finished", reply: "Button checked." };
      });

      const { core, mindId, mindClient, ended, checkEnds, counts, cleanup } = await setupNote(
        adapter,
        { sentenceCount: 1, client: "claude-code" },
      );
      try {
        writeMind(mindClient, [note(longSentence)]);
        await mindClient.settled();

        phase = "turn1";
        await core.askInNote({ mindId, words: "Check this Note." });
        await ended(1);
        expect((await counts()).supported).toBe(1);
        expect(turn1RulesMore).not.toContain("again: true");

        phase = "turn2";
        await core.askInNote({ mindId, words: "Check it again." });
        await ended(2);
        expect(turn2RulesMore).toContain("check_mind_yourself (again: true)");
        expect(turn2FollowUpCount).toBe(1);
        expect((await counts()).supported).toBe(1);

        phase = "button";
        const btn = await core.checkWithOwnAi(mindId);
        expect(btn.kind).toBe("started");
        await expect.poll(() => checkEnds.length, { timeout: 15_000 }).toBe(1);
        expect(buttonRulesMore).toBeDefined();
        expect(buttonRulesMore).not.toContain("again: true");
      } finally {
        cleanup();
      }
    }, 30_000);

    it("refuses a stale conversation report_check sent without a share in both orders beside Check button", async () => {
      for (const order of ["while-button-holds", "after-button-lands"] as const) {
        let phase: "turn1" | "button" | "turn2" = "turn1";
        let staleTask = "";
        const buttonHolding = gate();
        const turn2Done = gate();
        let staleResult: { isError?: boolean; content?: { text?: string }[] } | undefined;

        const { adapter } = runner(async (agent, request) => {
          const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
          const isCheckButton = request.prompt.includes("The User pressed Check");
          const cites = new Map<string, CiteValue>();

          if (phase === "turn1") {
            const drawn = structured<DrawnTaskResult>(
              await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
            );
            expect(drawn.sentences).toHaveLength(DEFAULT_CHECK_FIRST_DRAW);
            staleTask = drawn.task;
            return { kind: "finished", reply: "Drew 3 without reporting." };
          }
          if (isCheckButton) {
            const first = structured<DrawnTaskResult>(
              await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
            );
            expect(first.sentences.length).toBeGreaterThanOrEqual(3);
            if (order === "while-button-holds") {
              buttonHolding.reached();
              await turn2Done.shut;
            }
            let task = first.task;
            let sentences = first.sentences;
            let passages = first.passages;
            while (sentences.length > 0) {
              const next = await reportBatch(agent, mindId, task, sentences, passages, cites);
              task = next.task ?? "";
              sentences = next.sentences ?? [];
              passages = next.passages;
            }
            return { kind: "finished", reply: "Button checked all 6." };
          }
          // Turn 2: before calling check_mind_yourself, try reporting turn 1's stale task as "not found".
          staleResult = (await agent.callTool({
            name: "report_check",
            arguments: {
              mindId,
              task: staleTask,
              results: [
                { n: 1, verdict: "not found" },
                { n: 2, verdict: "not found" },
                { n: 3, verdict: "not found" },
              ],
            },
          })) as { isError?: boolean; content?: { text?: string }[] };
          return { kind: "finished", reply: "Stale report attempted." };
        });

        const { core, mindId, ended, checkEnds, counts, cleanup } = await setupNote(adapter, {
          sentenceCount: 6,
          client: "claude-code",
        });
        try {
          phase = "turn1";
          await core.askInNote({ mindId, words: "Check this Note." });
          await ended(1);
          expect(staleTask).not.toBe("");

          phase = "button";
          const btn = await core.checkWithOwnAi(mindId);
          expect(btn.kind).toBe("started");

          if (order === "while-button-holds") {
            await buttonHolding.at;
            phase = "turn2";
            await core.askInNote({ mindId, words: "Report stale task." });
            await ended(2);
            // S1-S3 must NOT have been marked unsupported while the button holds them.
            const midView = await noteCheckView(core, mindId);
            try {
              expect(midView.health.supported).toBe(0);
              expect(midView.marks.filter((m) => m.check.state === "unsupported")).toHaveLength(0);
            } finally {
              midView.client.doc.destroy();
            }
            turn2Done.open();
            await expect.poll(() => checkEnds.length, { timeout: 15_000 }).toBe(1);
          } else {
            await expect.poll(() => checkEnds.length, { timeout: 15_000 }).toBe(1);
            expect((await counts()).supported).toBe(6);
            phase = "turn2";
            await core.askInNote({ mindId, words: "Report stale task." });
            await ended(2);
          }

          expect(staleResult?.isError).toBe(true);
          expect(staleResult?.content?.[0]?.text).toContain("check_mind_yourself");
          const finalView = await noteCheckView(core, mindId);
          try {
            expect(finalView.health.supported).toBe(6);
            expect(finalView.marks.filter((m) => m.check.state === "unsupported")).toHaveLength(0);
          } finally {
            finalView.client.doc.destroy();
          }
        } finally {
          cleanup();
        }
      }
    }, 30_000);

    // protects=reporting the final sentence via report_check never emits a working event naming report_check before switching to thinking (#4046); fails_when=the last report_check call emits doing.tool==="report_check"
    it("never emits a working event naming report_check when reporting the final sentence (#4046)", async () => {
      const afterLastReport = gate();
      const release = gate();
      const { adapter } = runner(async (agent, request) => {
        const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
        const cites = new Map<string, CiteValue>();
        const first = structured<DrawnTaskResult>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        );
        expect(first.sentences).toHaveLength(2);
        const [s1, s2] = first.sentences;
        if (!s1 || !s2) throw new Error("Expected 2 sentences");
        const r1 = await reportBatch(agent, mindId, first.task, [s1], first.passages, cites);
        await reportBatch(
          agent,
          mindId,
          r1.task ?? first.task,
          r1.sentences ?? [s2],
          r1.passages,
          cites,
        );
        afterLastReport.reached();
        await release.shut;
        return { kind: "finished", reply: "Checked both." };
      });
      const { core, mindId, turns, ended, cleanup } = await setupNote(adapter, {
        sentenceCount: 2,
        client: "claude-code",
      });
      try {
        await core.askInNote({ mindId, words: "Check this Note." });
        await afterLastReport.at;
        await expect
          .poll(() => turns.filter((turn) => turn.state === "working").at(-1)?.doing)
          .toEqual({ kind: "landed", what: "checked" });
        release.open();
        await ended(1);
        const reportCheckDoings = turns
          .filter((turn) => turn.state === "working")
          .map((turn) => turn.doing)
          .filter((doing) => doing?.kind === "call" && doing.tool === "report_check");
        expect(reportCheckDoings).toEqual([]);
      } finally {
        release.open();
        cleanup();
      }
    }, 30_000);
  });
});

describe("Whole-Note Check from the conversation (#4036)", () => {
  beforeAll(buildAgentShim);

  describe.each([true])("conversation files %s", (convFiles) => {
    beforeEach(() => {
      activeConvFiles = convFiles;
    });

    it.each(["conversation", "button"] as const)(
      "shares one Check started by the %s",
      async (first) => {
        const held = gate();
        const results: unknown[] = [];
        const { adapter, runs } = runner(async (agent, request) => {
          if (request.conversation) {
            const firstRequest = results.length === 0;
            results.push(await agent.callTool({ name: "check_this_note", arguments: {} }));
            if (firstRequest)
              results.push(await agent.callTool({ name: "check_this_note", arguments: {} }));
            return { kind: "finished", reply: "8 sentences checked. None needs a look." };
          }
          const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
          const initial = structured<DrawnTaskResult>(
            await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
          );
          expect(initial.passages?.length).toBeGreaterThan(0);
          let report = await reportBatch(
            agent,
            mindId,
            initial.task,
            initial.sentences,
            initial.passages,
          );
          held.reached();
          await held.shut;
          while (report.task && report.sentences?.length) {
            report = await reportBatch(
              agent,
              mindId,
              report.task,
              report.sentences,
              report.passages,
            );
          }
          return { kind: "finished", reply: "Checked." };
        });
        const { core, mindId, turns, checkEnds, ended, cleanup, usageEvents } = await setupNote(
          adapter,
          {
            sentenceCount: 8,
            client: "claude-code",
            captureUsage: true,
          },
        );
        const buttonProgress: OwnAiCheckProgress[] = [];
        core.on("agents.ownCheckProgress", (progress) => buttonProgress.push(progress));
        try {
          if (first === "button") {
            expect(await core.checkWithOwnAi(mindId)).toMatchObject({ kind: "started" });
            await held.at;
          }
          const start = await core.askInNote({
            mindId,
            words: "Can you make sure everything here is right?",
          });
          expect(start.kind).toBe("started");
          await held.at;
          await expect
            .poll(() => turns.at(-1)?.doing)
            .toMatchObject({
              kind: "checking",
              done: buttonProgress.at(-1)?.done,
              total: 8,
            });
          expect(await core.checkWithOwnAi(mindId)).toMatchObject({ kind: "started" });
          expect(runs).toHaveLength(2);
          expect((await core.listRunningChecks()).ownAi).toHaveLength(1);
          expect(
            await core.askInNote({
              mindId,
              conversationId: convOf(start),
              words: "Check it again.",
            }),
          ).toMatchObject({ kind: "sent" });
          held.open();
          const final = await ended();
          const repeated = await ended(2);
          const result = structured<AgentThisNoteCheck>(results[0]);
          expect(result).toMatchObject({
            status: "checked",
            counts: { supported: 8, notChecked: 0, needLook: 0 },
          });
          expect(structured<AgentThisNoteCheck>(results[1])).toEqual(result);
          expect(structured<AgentThisNoteCheck>(results[2])).toEqual(result);
          expect(repeated?.reply).toBe(final?.reply);
          expect(final?.reply).toBe("8 sentences checked. None needs a look.");
          expect(
            final?.steps.filter((step) => step.kind === "call" && step.tool === "check_this_note"),
          ).toHaveLength(1);
          expect(runs).toHaveLength(3);
          expect(checkEnds).toMatchObject([{ mindId, outcome: "landed" }]);
          expect(
            usageEvents
              .filter((event) => event.event === "check_run")
              .map((event) => event.properties),
          ).toEqual([expect.objectContaining({ started_by: first, outcome: "done" })]);
        } finally {
          held.open();
          cleanup();
        }
      },
    );

    it.each([
      ["starts a new Check after each edit in the queued request", 2],
      ["reuses the finished Check for an unchanged queued request", 0],
    ] as const)("%s", async (_name, additions) => {
      const firstCheck = gate();
      const checked: AgentThisNoteCheck[] = [];
      let requests = 0;
      let sealedRuns = 0;
      const { adapter } = runner(async (agent, request) => {
        if (request.conversation) {
          if (++requests === 1 || additions === 0) {
            checked.push(
              structured<AgentThisNoteCheck>(
                await agent.callTool({ name: "check_this_note", arguments: {} }),
              ),
            );
          } else {
            for (let n = 8; n < 8 + additions; n++) {
              const read = structured<{ version: string }>(
                await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
              );
              const proposal = structured<{ status: string }>(
                await agent.callTool({
                  name: "propose_changes",
                  arguments: {
                    mindId,
                    version: read.version,
                    changes: [{ paragraph: `¶${n}+`, text: sentenceFor(n + 1) }],
                  },
                }),
              );
              expect(proposal.status).toBe("applied");
              const appliedTurn = () => turns.findLast((turn) => turn.applied.length === n - 7);
              await expect.poll(appliedTurn).toBeDefined();
              const turn = appliedTurn();
              if (!turn) throw new Error("The edit did not reach the Note.");
              await core.applyAskedChanges({
                answerId: turn.turnId,
                mindId,
                requests: turn.applied.map((change) => change.request),
              });
              checked.push(
                structured<AgentThisNoteCheck>(
                  await agent.callTool({ name: "check_this_note", arguments: {} }),
                ),
              );
            }
          }
          return { kind: "finished", reply: "Checked the Note." };
        }
        const drawn = structured<DrawnTaskResult>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        );
        if (++sealedRuns === 1) {
          firstCheck.reached();
          await firstCheck.shut;
        }
        let report = await reportBatch(agent, mindId, drawn.task, drawn.sentences, drawn.passages);
        while (report.task && report.sentences?.length) {
          report = await reportBatch(agent, mindId, report.task, report.sentences, report.passages);
        }
        return { kind: "finished", reply: "Checked." };
      });
      const { core, mindId, turns, ended, counts, cleanup } = await setupNote(adapter, {
        sentenceCount: 8,
        client: "claude-code",
        extraReportLines: [sentenceFor(9), sentenceFor(10)],
      });
      try {
        const first = await core.askInNote({ mindId, words: "Check this Note." });
        await firstCheck.at;
        expect(
          await core.askInNote({
            mindId,
            conversationId: convOf(first),
            words: additions
              ? "Add the remaining crossings and check the whole Note."
              : "Check it again.",
          }),
        ).toMatchObject({ kind: "sent" });
        firstCheck.open();
        expect((await ended(2))?.state).toBe("landed");
        expect(checked).toMatchObject(
          (additions ? [8, 9, 10] : [8, 8]).map((supported) => ({
            status: "checked",
            counts: { supported, notChecked: 0, needLook: 0 },
          })),
        );
        expect(sealedRuns).toBe(1 + additions);
        expect(await counts()).toEqual({ supported: 8 + additions, notChecked: 0 });
      } finally {
        firstCheck.open();
        cleanup();
      }
    });

    it("stops the shared Check from the conversation and keeps the marks that landed", async () => {
      const held = gate();
      const { adapter } = runner(async (agent, request) => {
        if (request.conversation) {
          await agent.callTool({ name: "check_this_note", arguments: {} });
          return { kind: "finished", reply: "" };
        }
        const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
        const initial = structured<DrawnTaskResult>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        );
        await reportBatch(agent, mindId, initial.task, initial.sentences, initial.passages);
        held.reached();
        await new Promise<void>((resolve) =>
          request.signal.addEventListener("abort", () => resolve(), { once: true }),
        );
        return { kind: "finished", reply: "" };
      });
      const { core, mindId, checkEnds, ended, counts, cleanup } = await setupNote(adapter, {
        sentenceCount: 8,
        client: "claude-code",
      });
      try {
        const start = await core.askInNote({ mindId, words: "Check this Note." });
        await held.at;
        await core.stopInNote(convOf(start));
        expect((await ended())?.state).toBe("stopped");
        await expect.poll(() => checkEnds).toMatchObject([{ mindId, outcome: "stopped" }]);
        expect(await counts()).toEqual({ supported: 3, notChecked: 5 });
      } finally {
        cleanup();
      }
    });

    it.each([
      { action: "delete", joined: true, same: false, stop: false },
      { action: "disconnect", joined: true, same: false, stop: false },
      { action: "delete", joined: true, same: false, stop: true },
      { action: "delete", joined: false, same: false, stop: false },
      { action: "disconnect", joined: false, same: false, stop: false },
      { action: "disconnect", joined: true, same: true, stop: false },
    ])(
      "keeps a conversation Check on $action joined=$joined same=$same stop=$stop",
      async ({ action, joined, same, stop }) => {
        const held = gate();
        let unavailableCheckClient: RunRequest["client"] | undefined;
        const { adapter, runs } = runner(async (agent, request) => {
          if (request.conversation) {
            if (!same) unavailableCheckClient = request.client;
            await agent.callTool({ name: "check_this_note", arguments: {} });
            return { kind: "finished", reply: "" };
          }
          const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
          const initial = structured<DrawnTaskResult>(
            await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
          );
          let report = await reportBatch(
            agent,
            mindId,
            initial.task,
            initial.sentences,
            initial.passages,
          );
          held.reached();
          await Promise.race([
            held.shut,
            new Promise<void>((resolve) => {
              if (request.signal.aborted) resolve();
              else request.signal.addEventListener("abort", () => resolve(), { once: true });
            }),
          ]);
          while (!request.signal.aborted && report.task && report.sentences?.length) {
            report = await reportBatch(
              agent,
              mindId,
              report.task,
              report.sentences,
              report.passages,
            );
          }
          return { kind: "finished", reply: "" };
        });
        adapter.installed = async (client) => client !== unavailableCheckClient;
        const { core, folderId, mindId, checkEnds, counts, cleanup } = await setupNote(adapter, {
          sentenceCount: 8,
          client: "claude-code",
        });
        try {
          await core.connectAgent({
            name: "Codex",
            client: "codex",
            folderIds: [folderId],
            propose: true,
          });
          const pairings = await core.listAgentsToAsk(mindId);
          const conversationPairing = pairings.find(
            (pairing) => pairing.client === (same ? "claude-code" : "codex"),
          );
          if (!conversationPairing) throw new Error("Second program was not connected");
          const start = await core.askInNote({
            mindId,
            pairingId: conversationPairing.id,
            words: "Check this Note.",
          });
          expect(start.kind).toBe("started");
          await expect.poll(() => runs.filter((run) => !run.conversation)).toHaveLength(1);
          await held.at;
          if (joined) {
            const button = await core.checkWithOwnAi(mindId);
            if (button.kind !== "started") throw new Error("The button did not join the Check");
            expect(button.pairing.id === conversationPairing.id).toBe(same);
          }
          if (action === "delete") await core.deleteNoteConversation(convOf(start));
          else await core.disconnectAgent(conversationPairing.id);
          if (joined && !same) {
            expect((await core.listRunningChecks()).ownAi).toMatchObject([{ mindId }]);
            expect(runs.find((run) => !run.conversation)?.signal.aborted).toBe(false);
            if (stop) await core.stopOwnAiCheck(mindId);
            else held.open();
          }
          await expect
            .poll(() => checkEnds)
            .toMatchObject([
              { mindId, outcome: same ? "failed" : joined && !stop ? "landed" : "stopped" },
            ]);
          if (same) expect(checkEnds[0]?.problem).toBe("access");
          if (joined && !same && !stop)
            expect(await counts()).toEqual({ supported: 8, notChecked: 0 });
        } finally {
          held.open();
          cleanup();
        }
      },
      60_000,
    );

    it("keeps a button Check running when a conversation that joined it closes", async () => {
      const held = gate();
      const { adapter, runs } = runner(async (agent, request) => {
        if (request.conversation) {
          await agent.callTool({ name: "check_this_note", arguments: {} });
          return { kind: "finished", reply: "" };
        }
        const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
        const initial = structured<DrawnTaskResult>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        );
        await reportBatch(agent, mindId, initial.task, initial.sentences, initial.passages);
        held.reached();
        await Promise.race([
          held.shut,
          new Promise<void>((resolve) => {
            if (request.signal.aborted) resolve();
            else request.signal.addEventListener("abort", () => resolve(), { once: true });
          }),
        ]);
        return { kind: "finished", reply: "" };
      });
      const { core, folderId, mindId, turns, checkEnds, counts, cleanup } = await setupNote(
        adapter,
        {
          sentenceCount: 8,
          client: "claude-code",
        },
      );
      const join = async (pairingId: string) => {
        const start = await core.askInNote({
          mindId,
          pairingId,
          conversationId: null,
          words: "Check this Note.",
        });
        expect(start.kind).toBe("started");
        const conversationId = convOf(start);
        await expect
          .poll(() => turns.findLast((turn) => turn.conversationId === conversationId)?.doing)
          .toMatchObject({ kind: "checking", done: 3, total: 8 });
        return conversationId;
      };
      try {
        const button = await core.checkWithOwnAi(mindId);
        if (button.kind !== "started") throw new Error("The button Check did not start.");
        await held.at;
        const other = await core.connectAgent({
          name: "Codex",
          client: "codex",
          folderIds: [folderId],
          propose: true,
        });
        const deleted = await join(other.pairing.id);
        await core.deleteNoteConversation(deleted);
        expect((await core.listRunningChecks()).ownAi).toMatchObject([{ mindId }]);
        const disconnected = await join(other.pairing.id);
        await core.disconnectAgent(other.pairing.id);
        await expect
          .poll(() => turns.findLast((turn) => turn.conversationId === disconnected))
          .toMatchObject({ state: "failed", problem: "access" });
        expect((await core.listRunningChecks()).ownAi).toMatchObject([{ mindId }]);
        expect(checkEnds).toEqual([]);
        const stopped = await join(button.pairing.id);
        await core.stopInNote(stopped);
        await expect.poll(() => checkEnds).toMatchObject([{ mindId, outcome: "stopped" }]);
        expect(await counts()).toEqual({ supported: 3, notChecked: 5 });
        expect(runs.filter((run) => !run.conversation)).toHaveLength(1);
      } finally {
        held.open();
        cleanup();
      }
    });
  });
});
