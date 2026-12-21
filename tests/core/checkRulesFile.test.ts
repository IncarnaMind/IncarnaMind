/**
 * Rules-as-file delivery for Note conversations on tight tool-result bounds (#4875):
 * - On Antigravity (10,000-byte result bound), `check_mind_yourself` in a Note conversation
 *   writes `check-rules.txt` beside `library/` and returns `"Read check-rules.txt before you
 *   judge."` (or Chinese) alongside the first sentences in one call, strictly inside 10,000 bytes.
 * - Completing a `read` step on `check-rules.txt` lets `report_check` land marks; reporting
 *   without a completed read step (including shell commands or failed reads) refuses marks and
 *   hands the rules back in parts within 10,000 bytes.
 * - Covers missing/removed files, write failures (fallback to parts), version updates, second
 *   checks in the same conversation (`RULES_GIVEN`), restarts between checks, cleanup on delete,
 *   byte-for-byte unchanged Check button / other programs / outside connections, and Antigravity's
 *   800-line / 46,080-byte single-read limit on the rules file.
 */
import { existsSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { OwnAiRunner } from "../../src/core/adapters";
import type {
  AgentCheckSentence,
  AgentCheckTask,
  AgentReported,
} from "../../src/core/agents/access";
import { CONVERSATION_CHECK_RULES_FILE } from "../../src/core/agents/conversationFilesFormat";
import { ANTIGRAVITY_RESULT_BYTES } from "../../src/core/agents/hostResultLimits";
import { type JudgingRules, RULES_GIVEN, rulesText } from "../../src/core/agents/ownCheck";
import type { AgentLaunch, NoteRequestStart, NoteTurnEvent } from "../../src/core/api";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { translate } from "../../src/shared/i18n";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { fileCitation, filesFolderOf, ownAiWithFiles } from "../helpers/conversationFilesOn";
import { createTempDataFolder } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { heading, note, writeMind } from "../helpers/minds";
import { noteCheckView } from "../helpers/noteCheckView";

type Agent = Awaited<ReturnType<typeof connectLegacyAgent>>;
type RunRequest = Parameters<OwnAiRunner["run"]>[0];
type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;

const sentenceEn = (i: number) => `Berth ${i} handled ${400 + i} thousand tonnes in 2025.`;
const sentenceZh = (i: number) => `东港第${i}号泊位2025年吞吐量为${400 + i}千吨。`;

function parseToolResult<T>(raw: unknown): { text: string; bytes: number; parsed: T } {
  const res = raw as { isError?: boolean; content?: { type?: string; text?: string }[] };
  if (res.isError) throw new Error(`Tool error: ${JSON.stringify(res)}`);
  const text = res.content?.find((part) => part.type === "text")?.text ?? "";
  return { text, bytes: Buffer.byteLength(text, "utf8"), parsed: JSON.parse(text) as T };
}

function expectInsideAntigravityBound<T>(raw: unknown, label: string) {
  const out = parseToolResult<T>(raw);
  expect(out.bytes, `${label} UTF-8 bytes`).toBeLessThanOrEqual(ANTIGRAVITY_RESULT_BYTES);
  return out;
}

const convOf = (start: NoteRequestStart): string => {
  if (start.kind !== "started") throw new Error(`Expected started, got ${start.kind}`);
  return start.conversationId;
};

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
      try {
        return await act(agent, request);
      } catch (error) {
        failure = error;
        throw error;
      } finally {
        await agent.close().catch(() => {});
      }
    },
  };
  return { adapter, failure: () => failure };
}

async function setupEnv(
  act: (agent: Agent, request: RunRequest) => Promise<RunEnd>,
  options: {
    client?: "antigravity" | "claude-code" | "codex" | "opencode";
    language?: "en" | "zh-CN";
    sentences?: readonly string[];
    disableRulesFileWrite?: boolean;
    noFilesStore?: boolean;
  } = {},
) {
  const client = options.client ?? "antigravity";
  const sentences = options.sentences ?? Array.from({ length: 6 }, (_, i) => sentenceEn(i + 1));
  const run = makeRunner(act);
  const filesAdapters = options.noFilesStore
    ? { ownAi: run.adapter }
    : await ownAiWithFiles(run.adapter, true);
  if (options.disableRulesFileWrite && "conversationFilesStore" in filesAdapters) {
    const store = filesAdapters.conversationFilesStore;
    filesAdapters.conversationFilesStore = {
      ...store,
      writeCheckRules: async () => null,
    };
  }
  const { core, dataDir } = await startAgentsCore(checkingModel({}, []), filesAdapters, {
    modelSetUp: false,
  });
  if (options.language) {
    await core.updateSettings({ user: { language: options.language } });
  }
  const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
  const sources = await createSourceFolder();
  const [doc] = await addAndProcess(core, [
    await writeSourceFile(
      sources,
      "Register.md",
      `# Harbour Register\n\n${sentences.join("\n\n")}\n`,
    ),
  ]);
  if (!doc) throw new Error("Missing seeded Document");
  await core.assignDocumentGroup(doc.id, folder.id);
  await core.setAgentsEnabled(true);
  const connected = await core.connectAgent({
    name: client,
    client,
    folderIds: [folder.id],
    propose: true,
  });
  const mind = await core.createMind({ title: "Harbour report", folderId: folder.id });
  const mindClient = await connectToMind(core, mind.id);
  writeMind(
    mindClient,
    sentences.map((text) => note(text)),
  );
  await mindClient.settled();

  const endedTurns: NoteTurnEvent[] = [];
  const offTurn = core.on("agents.noteTurn", (ev) => {
    if (ev.state !== "working") endedTurns.push(ev);
  });
  const offConsent = core.on("consent.requested", (req) => {
    void core.respondToConsent(req.requestId, true);
  });

  return {
    core,
    dataDir,
    folderId: folder.id,
    mindId: mind.id,
    mindClient,
    pairingId: connected.pairing.id,
    launch: connected.launch,
    run,
    ended: async (count: number) => {
      await expect.poll(() => endedTurns.length, { timeout: 30_000 }).toBeGreaterThanOrEqual(count);
      return endedTurns[count - 1];
    },
    counts: async () => {
      await mindClient.settled();
      const view = await noteCheckView(core, mind.id);
      try {
        return {
          supported: view.health.supported,
          notChecked: view.health.unexamined.length + view.health.unchecked.length,
        };
      } finally {
        view.client.doc.destroy();
      }
    },
    cleanup: async () => {
      offTurn();
      offConsent();
      mindClient.doc.destroy();
      await core.close();
    },
  };
}

describe("Check rules as a file on tight tool-result bounds (#4875)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  });

  // protects=rendered rules file stays strictly under Antigravity's single-read limits (800 lines and 46,080 UTF-8 bytes) across all rule combinations so one read_file call always reads the whole file (#4875); fails_when=rules growth causes Antigravity to truncate check-rules.txt on a single read
  it("keeps the check rules file strictly under 800 lines and 46,080 UTF-8 bytes in every combination", () => {
    const combos: JudgingRules[] = [];
    for (const given of [false, true]) {
      for (const framed of [false, true]) {
        for (const sheets of [false, true]) {
          for (const notRead of [false, true]) {
            for (const rows of [false, true]) {
              for (const conversationFiles of [false, true]) {
                combos.push({
                  given,
                  folderId: conversationFiles ? null : "folder-id-1234",
                  framed,
                  sheets,
                  notRead,
                  rows,
                  ...(conversationFiles && { conversationFiles: true }),
                });
              }
            }
          }
        }
      }
    }
    for (const combo of combos) {
      const text = rulesText(combo);
      const lineCount = text.split("\n").length;
      const byteCount = Buffer.byteLength(text, "utf8");
      expect(lineCount, `lines for ${JSON.stringify(combo)}`).toBeLessThan(800);
      expect(byteCount, `bytes for ${JSON.stringify(combo)}`).toBeLessThan(46_080);
    }
  });

  // protects=first check_mind_yourself on Antigravity writes check-rules.txt beside library/ and returns its pointer plus first sentences within 10,000 bytes in both English and Chinese; completing a read step on check-rules.txt lets report_check land marks (#4875); fails_when=Antigravity still takes extra rule-part round trips or fails to land marks after reading check-rules.txt
  it.each([
    [
      "en" as const,
      "Can you go through this note and tell me which numbers are wrong?",
      Array.from({ length: 6 }, (_, i) => sentenceEn(i + 1)),
      false,
    ],
    [
      "zh-CN" as const,
      "这篇笔记里的数字有没有写错的？帮我一条条对一下原文。",
      Array.from({ length: 6 }, (_, i) => sentenceZh(i + 1)),
      true,
    ],
  ])(
    "hands out rules file pointer and first sentences on call 1 within 10,000 bytes (%s)",
    async (language, words, sentences, useAbsoluteReadPath) => {
      let firstHow = "";
      let firstSentenceCount = 0;
      let rulesFileContent = "";
      let rulesFilePath = "";

      const env = await setupEnv(
        async (agent, request) => {
          const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
          const folder = filesFolderOf(request) ?? "";
          const drawn = expectInsideAntigravityBound<AgentCheckTask>(
            await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
            "first check_mind_yourself",
          );
          firstHow = drawn.parsed.how;
          firstSentenceCount = drawn.parsed.sentences.length;
          rulesFilePath = join(folder, CONVERSATION_CHECK_RULES_FILE);
          rulesFileContent = await readFile(rulesFilePath, "utf8");

          // Emit Antigravity's completed read step (relative on EN, absolute on ZH).
          const readPath = useAbsoluteReadPath ? rulesFilePath : CONVERSATION_CHECK_RULES_FILE;
          request.progress?.({
            kind: "own",
            id: "read-rules-1",
            action: { kind: "read", value: readPath, inFolder: true },
            state: "going",
          });
          request.progress?.({
            kind: "own",
            id: "read-rules-1",
            action: { kind: "read", value: readPath, inFolder: true },
            state: "done",
          });

          let task = drawn.parsed.task;
          let batch: AgentCheckSentence[] = drawn.parsed.sentences;
          while (batch.length > 0) {
            const results = [];
            for (const s of batch) {
              const cite = await fileCitation(folder, s.text);
              results.push({ n: s.n, verdict: "supported", cites: cite ? [cite] : [] });
            }
            const rep = expectInsideAntigravityBound<AgentReported>(
              await agent.callTool({ name: "report_check", arguments: { mindId, task, results } }),
              "report_check",
            );
            expect(rep.parsed.marked).toBe(batch.length);
            task = rep.parsed.task ?? "";
            batch = rep.parsed.sentences ?? [];
            if (batch.length > 0) {
              expect(rep.parsed.how).toBe(RULES_GIVEN);
            }
          }
          return { kind: "finished", reply: "All checked." };
        },
        { language, sentences },
      );

      try {
        const start = await env.core.askInNote({
          mindId: env.mindId,
          pairingId: env.pairingId,
          words,
        });
        expect((await env.ended(1))?.state).toBe("landed");
        expect(env.run.failure()).toBeNull();
        expect(firstHow).toBe(
          translate(language, "agents.check.rulesFile", { file: CONVERSATION_CHECK_RULES_FILE }),
        );
        expect(firstSentenceCount).toBe(3);
        expect(rulesFileContent).toBe(
          rulesText({
            given: false,
            folderId: null,
            framed: false,
            sheets: false,
            notRead: false,
            rows: false,
            conversationFiles: true,
          }),
        );
        expect(await env.counts()).toEqual({ supported: 6, notChecked: 0 });

        // Deleting the conversation cleans up check-rules.txt beside library/.
        expect(existsSync(rulesFilePath)).toBe(true);
        await env.core.deleteNoteConversation(convOf(start));
        expect(existsSync(rulesFilePath)).toBe(false);
      } finally {
        await env.cleanup();
      }
    },
    60_000,
  );

  // protects=reporting without a completed read of check-rules.txt (including shell grep/cat or failed read) refuses marks and hands back the rules in parts within 10,000 bytes (#4875); fails_when=marks land without reading the rules or fallback parts exceed the bound
  it("refuses marks and hands rules back in parts when the AI reports without a completed read of check-rules.txt", async () => {
    const unreadReports: AgentReported[] = [];
    const partTexts: string[] = [];

    const env = await setupEnv(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
      const folder = filesFolderOf(request) ?? "";
      const first = expectInsideAntigravityBound<AgentCheckTask>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        "first draw",
      );
      expect(first.parsed.how).toBe("Read check-rules.txt before you judge.");
      expect(first.parsed.sentences.length).toBe(3);

      // Shell commands (grep/cat) and failed or in-progress reads must NEVER count as reading the rules.
      request.progress?.({
        kind: "own",
        id: "cmd-grep",
        action: { kind: "command", value: "grep -n contradicted check-rules.txt" },
        state: "done",
      });
      request.progress?.({
        kind: "own",
        id: "read-failed",
        action: { kind: "read", value: CONVERSATION_CHECK_RULES_FILE, inFolder: true },
        state: "failed",
      });
      request.progress?.({
        kind: "own",
        id: "read-going",
        action: { kind: "read", value: CONVERSATION_CHECK_RULES_FILE, inFolder: true },
        state: "going",
      });

      // Attempt report_check without a completed read step -> 0 marks, Part 1 of 2 returned.
      const firstResults = [];
      for (const s of first.parsed.sentences) {
        const cite = await fileCitation(folder, s.text);
        firstResults.push({ n: s.n, verdict: "supported", cites: cite ? [cite] : [] });
      }
      const refused = expectInsideAntigravityBound<AgentReported>(
        await agent.callTool({
          name: "report_check",
          arguments: { mindId, task: first.parsed.task, results: firstResults },
        }),
        "unread report_check",
      );
      unreadReports.push(refused.parsed);
      partTexts.push(refused.parsed.how ?? "");

      // Follow Part 2 of 2 -> sentences -> report cleanly.
      const p2 = expectInsideAntigravityBound<AgentCheckTask>(
        await agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId, task: refused.parsed.task },
        }),
        "part 2",
      );
      expect(p2.parsed.sentences).toEqual([]);
      expect(p2.parsed.more).toContain("Part 2 of 2");
      partTexts.push(p2.parsed.how);

      const retryDraw = expectInsideAntigravityBound<AgentCheckTask>(
        await agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId, task: p2.parsed.task },
        }),
        "draw after parts",
      );
      expect(retryDraw.parsed.how).toBe(RULES_GIVEN);
      let task = retryDraw.parsed.task;
      let batch = retryDraw.parsed.sentences;
      while (batch.length > 0) {
        const results = [];
        for (const s of batch) {
          const cite = await fileCitation(folder, s.text);
          results.push({ n: s.n, verdict: "supported", cites: cite ? [cite] : [] });
        }
        const rep = expectInsideAntigravityBound<AgentReported>(
          await agent.callTool({ name: "report_check", arguments: { mindId, task, results } }),
          "report after parts",
        );
        expect(rep.parsed.marked).toBe(batch.length);
        task = rep.parsed.task ?? "";
        batch = rep.parsed.sentences ?? [];
      }
      return { kind: "finished", reply: "Recovered via rules parts." };
    });

    try {
      await env.core.askInNote({
        mindId: env.mindId,
        pairingId: env.pairingId,
        words: "Review these numbers against my files.",
      });
      expect((await env.ended(1))?.state).toBe("landed");
      expect(env.run.failure()).toBeNull();
      const unreadReport = unreadReports[0];
      expect(unreadReport).toBeDefined();
      expect(unreadReport?.marked).toBe(0);
      expect(unreadReport?.next).toBe(translate("en", "agents.check.rulesFileUnread"));
      expect(unreadReport?.more).toContain("Part 1 of 2");
      expect(partTexts.join("\n")).toBe(
        rulesText({
          given: false,
          folderId: null,
          framed: false,
          sheets: false,
          notRead: false,
          rows: false,
          conversationFiles: true,
        }),
      );
      expect(await env.counts()).toEqual({ supported: 6, notChecked: 0 });
    } finally {
      await env.cleanup();
    }
  }, 60_000);

  // protects=missing/removed check-rules.txt and unwritable folders degrade safely: removed mid-check triggers rules-in-parts fallback on report, and unwritable store falls back to rules-in-parts at check_mind_yourself (#4875); fails_when=missing file crashes or accepts unread marks
  it("falls back to rules-in-parts when check-rules.txt is removed or cannot be written", async () => {
    // Part A: file removed after check_mind_yourself -> read fails -> report_check hands rules back.
    let removedRefusedMarked = -1;
    let removedMore = "";
    const envRemoved = await setupEnv(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
      const folder = filesFolderOf(request) ?? "";
      const drawn = expectInsideAntigravityBound<AgentCheckTask>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        "removed-file draw",
      );
      const rulesPath = join(folder, CONVERSATION_CHECK_RULES_FILE);
      expect(existsSync(rulesPath)).toBe(true);
      await rm(rulesPath, { force: true });
      expect(existsSync(rulesPath)).toBe(false);

      // Program tries to read deleted file -> fails.
      request.progress?.({
        kind: "own",
        id: "read-missing",
        action: { kind: "read", value: CONVERSATION_CHECK_RULES_FILE, inFolder: true },
        state: "failed",
      });
      const rep = expectInsideAntigravityBound<AgentReported>(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: drawn.parsed.task,
            results: drawn.parsed.sentences.map((s) => ({
              n: s.n,
              verdict: "not found",
              cites: [],
            })),
          },
        }),
        "removed-file report",
      );
      removedRefusedMarked = rep.parsed.marked;
      removedMore = rep.parsed.more ?? "";
      return { kind: "finished", reply: "Stopped." };
    });
    try {
      await envRemoved.core.askInNote({
        mindId: envRemoved.mindId,
        pairingId: envRemoved.pairingId,
        words: "Review these numbers against my files.",
      });
      expect((await envRemoved.ended(1))?.state).toBe("landed");
      expect(envRemoved.run.failure()).toBeNull();
      expect(removedRefusedMarked).toBe(0);
      expect(removedMore).toContain("Part 1 of 2");
    } finally {
      await envRemoved.cleanup();
    }

    // Part B: writeCheckRules returns null (cannot write file) -> check_mind_yourself falls back to Part 1 of 2.
    let fallbackPart1More = "";
    const envUnwritable = await setupEnv(
      async (agent, request) => {
        const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
        const p1 = expectInsideAntigravityBound<AgentCheckTask>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
          "unwritable part 1",
        );
        expect(p1.parsed.sentences).toEqual([]);
        fallbackPart1More = p1.parsed.more ?? "";
        return { kind: "finished", reply: "Fallback verified." };
      },
      { disableRulesFileWrite: true },
    );
    try {
      await envUnwritable.core.askInNote({
        mindId: envUnwritable.mindId,
        pairingId: envUnwritable.pairingId,
        words: "Review these numbers against my files.",
      });
      expect((await envUnwritable.ended(1))?.state).toBe("landed");
      expect(envUnwritable.run.failure()).toBeNull();
      expect(fallbackPart1More).toContain("Part 1 of 2");
    } finally {
      await envUnwritable.cleanup();
    }
  }, 60_000);

  // protects=second check in the same conversation sends RULES_GIVEN with no rules re-read, while a rules version change (e.g. headings added so framed becomes true) rewrites check-rules.txt and requires re-reading (#4875); fails_when=second check re-prompts for rules unnecessarily or skips re-reading when rules change
  it("skips rules on a second check in the same conversation, and rewrites + enforces when rules change", async () => {
    let turn = 0;
    const seenHows: string[] = [];
    let versionChangeRefusedMarked = -1;

    const env = await setupEnv(async (agent, request) => {
      turn += 1;
      const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
      const folder = filesFolderOf(request) ?? "";
      const drawn = expectInsideAntigravityBound<AgentCheckTask>(
        await agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId, ...(turn > 1 && { again: true }) },
        }),
        `turn ${turn} draw`,
      );
      seenHows.push(drawn.parsed.how);

      if (turn === 1) {
        request.progress?.({
          kind: "own",
          id: "read-rules-t1",
          action: { kind: "read", value: CONVERSATION_CHECK_RULES_FILE, inFolder: true },
          state: "done",
        });
      } else if (turn === 3) {
        // On turn 3 the Note gained a heading (framed: true -> new rules version).
        // Reporting without reading the updated file must be refused.
        const updatedText = await readFile(join(folder, CONVERSATION_CHECK_RULES_FILE), "utf8");
        expect(updatedText).toContain("When `frames` is included");
        const refused = expectInsideAntigravityBound<AgentReported>(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId,
              task: drawn.parsed.task,
              results: drawn.parsed.sentences.map((s) => ({
                n: s.n,
                verdict: "not found",
                cites: [],
              })),
            },
          }),
          "turn 3 unread report",
        );
        versionChangeRefusedMarked = refused.parsed.marked;
        expect(refused.parsed.more).toContain("Part 1 of 2");
        return { kind: "finished", reply: "Version change enforced." };
      }

      // Report all pages (turn 2 deliberately emits NO read step because rules were already read on turn 1).
      let task = drawn.parsed.task;
      let batch = drawn.parsed.sentences;
      while (batch.length > 0) {
        const results = [];
        for (const s of batch) {
          const cite = await fileCitation(folder, s.text);
          results.push({ n: s.n, verdict: "supported", cites: cite ? [cite] : [] });
        }
        const rep = expectInsideAntigravityBound<AgentReported>(
          await agent.callTool({ name: "report_check", arguments: { mindId, task, results } }),
          `turn ${turn} report`,
        );
        expect(rep.parsed.marked).toBe(batch.length);
        task = rep.parsed.task ?? "";
        batch = rep.parsed.sentences ?? [];
      }
      return { kind: "finished", reply: `Turn ${turn} done.` };
    });

    try {
      // Turn 1: first check writes and requires reading check-rules.txt.
      const start = await env.core.askInNote({
        mindId: env.mindId,
        pairingId: env.pairingId,
        words: "Review these numbers against my files.",
      });
      const convId = convOf(start);
      expect((await env.ended(1))?.state).toBe("landed");
      expect(env.run.failure()).toBeNull();
      expect(seenHows[0]).toBe("Read check-rules.txt before you judge.");

      // Turn 2: second check in the same conversation gets RULES_GIVEN with no re-read needed.
      await env.core.askInNote({
        mindId: env.mindId,
        conversationId: convId,
        pairingId: env.pairingId,
        words: "Check the numbers again please.",
      });
      expect((await env.ended(2))?.state).toBe("landed");
      expect(env.run.failure()).toBeNull();
      expect(seenHows[1]).toBe(RULES_GIVEN);

      // Turn 3: add a heading so `framed` becomes true (rules version changes) -> rewrites file & enforces read.
      writeMind(env.mindClient, [
        heading(2, "North Terminal"),
        ...Array.from({ length: 6 }, (_, i) => note(sentenceEn(i + 1))),
      ]);
      await env.mindClient.settled();
      await env.core.askInNote({
        mindId: env.mindId,
        conversationId: convId,
        pairingId: env.pairingId,
        words: "Review these numbers again.",
      });
      expect((await env.ended(3))?.state).toBe("landed");
      expect(env.run.failure()).toBeNull();
      expect(seenHows[2]).toBe("Read check-rules.txt before you judge.");
      expect(versionChangeRefusedMarked).toBe(0);
    } finally {
      await env.cleanup();
    }
  }, 60_000);

  // protects=a restart between checks in the same conversation requires reading check-rules.txt again (even if the old file is still on disk) (#4875); fails_when=after restart a check trusts stale pre-restart state and accepts marks without reading rules
  it("requires reading check-rules.txt again after an app restart between checks", async () => {
    const dataDir = await createTempDataFolder();
    const convRoot = await createTempDataFolder();
    const folderFor = async (key: string) => join(convRoot, key);
    const sentences = Array.from({ length: 4 }, (_, i) => sentenceEn(i + 1));

    const makeAdapters = (act: (agent: Agent, request: RunRequest) => Promise<RunEnd>) => {
      const run = makeRunner(act);
      return {
        run,
        adapters: {
          ownAi: { ...run.adapter, folder: folderFor },
          conversationFilesStore: createConversationFilesStore({
            folderOf: folderFor,
            conversationsRoot: () => convRoot,
            stateFile: join(convRoot, "conversation-files-dirs.json"),
          }),
        },
      };
    };

    // Session 1: check Note and read check-rules.txt.
    const r1 = makeAdapters(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
      const folder = join(convRoot, request.conversation?.key ?? "");
      const drawn = expectInsideAntigravityBound<AgentCheckTask>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        "before-restart draw",
      );
      expect(drawn.parsed.how).toBe("Read check-rules.txt before you judge.");
      request.progress?.({
        kind: "own",
        id: "read-before-restart",
        action: { kind: "read", value: CONVERSATION_CHECK_RULES_FILE, inFolder: true },
        state: "done",
      });
      let task = drawn.parsed.task;
      let batch = drawn.parsed.sentences;
      while (batch.length > 0) {
        const results = [];
        for (const s of batch) {
          const cite = await fileCitation(folder, s.text);
          results.push({ n: s.n, verdict: "supported", cites: cite ? [cite] : [] });
        }
        const rep = expectInsideAntigravityBound<AgentReported>(
          await agent.callTool({ name: "report_check", arguments: { mindId, task, results } }),
          "before-restart report",
        );
        expect(rep.parsed.marked).toBe(batch.length);
        task = rep.parsed.task ?? "";
        batch = rep.parsed.sentences ?? [];
      }
      return { kind: "finished", reply: "Done before restart." };
    });

    const { core: core1 } = await startAgentsCore(checkingModel({}, []), r1.adapters, {
      dataDir,
      modelSetUp: false,
    });
    const ended1: NoteTurnEvent[] = [];
    core1.on("agents.noteTurn", (ev) => {
      if (ev.state !== "working") ended1.push(ev);
    });
    core1.on("consent.requested", (req) => {
      void core1.respondToConsent(req.requestId, true);
    });
    const folder = await core1.createLibraryGroup({ name: "Harbour", description: "" });
    const sources = await createSourceFolder();
    const [doc] = await addAndProcess(core1, [
      await writeSourceFile(sources, "Register.md", `# Harbour\n\n${sentences.join("\n\n")}\n`),
    ]);
    if (!doc) throw new Error("Missing doc");
    await core1.assignDocumentGroup(doc.id, folder.id);
    await core1.setAgentsEnabled(true);
    const connected = await core1.connectAgent({
      name: "Antigravity",
      client: "antigravity",
      folderIds: [folder.id],
      propose: true,
    });
    const mind = await core1.createMind({ title: "Harbour report", folderId: folder.id });
    const mc1 = await connectToMind(core1, mind.id);
    writeMind(
      mc1,
      sentences.map((text) => note(text)),
    );
    await mc1.settled();
    const start1 = await core1.askInNote({
      mindId: mind.id,
      pairingId: connected.pairing.id,
      words: "Review these numbers against my files.",
    });
    const convId = convOf(start1);
    await expect.poll(() => ended1.length, { timeout: 30_000 }).toBe(1);
    expect(r1.run.failure()).toBeNull();
    mc1.doc.destroy();
    await core1.close();

    // Session 2 (after restart on the same dataDir & convRoot): check-rules.txt is still on disk,
    // yet the restarted app must still prompt for it and enforce reading it before taking marks.
    let afterRestartHow = "";
    let afterRestartUnreadMarked = -1;
    const r2 = makeAdapters(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
      const drawn = expectInsideAntigravityBound<AgentCheckTask>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId, again: true } }),
        "after-restart draw",
      );
      afterRestartHow = drawn.parsed.how;
      const rep = expectInsideAntigravityBound<AgentReported>(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: drawn.parsed.task,
            results: drawn.parsed.sentences.map((s) => ({
              n: s.n,
              verdict: "not found",
              cites: [],
            })),
          },
        }),
        "after-restart unread report",
      );
      afterRestartUnreadMarked = rep.parsed.marked;
      expect(rep.parsed.more).toContain("Part 1 of 2");
      return { kind: "finished", reply: "Enforced after restart." };
    });

    const { core: core2 } = await startAgentsCore(checkingModel({}, []), r2.adapters, {
      dataDir,
      modelSetUp: false,
    });
    const ended2: NoteTurnEvent[] = [];
    core2.on("agents.noteTurn", (ev) => {
      if (ev.state !== "working") ended2.push(ev);
    });
    core2.on("consent.requested", (req) => {
      void core2.respondToConsent(req.requestId, true);
    });
    try {
      await core2.askInNote({
        mindId: mind.id,
        conversationId: convId,
        pairingId: connected.pairing.id,
        words: "Review these numbers again.",
      });
      await expect.poll(() => ended2.length, { timeout: 30_000 }).toBe(1);
      expect(r2.run.failure()).toBeNull();
      expect(afterRestartHow).toBe("Read check-rules.txt before you judge.");
      expect(afterRestartUnreadMarked).toBe(0);
    } finally {
      await core2.close();
    }
  }, 60_000);

  // protects=Check button on Antigravity, other programs (Claude Code), and outside Antigravity connections behave byte-for-byte as before (#4875); fails_when=rules-as-file changes Check button, other programs, or outside connections
  it("keeps Check button, other programs, and outside connections byte-for-byte unchanged", async () => {
    // 1. Check button on Antigravity still preloads full inline rules in <preloaded-check-data>, no check-rules.txt written.
    let preloadedHow = "";
    let convFolder = "";
    const envButton = await setupEnv(async (_agent, request) => {
      convFolder = filesFolderOf(request) ?? "";
      const prompt = request.deliverPrompt ? request.deliverPrompt() : request.prompt;
      const match = prompt.match(/<preloaded-check-data>\n([\s\S]*?)\n<\/preloaded-check-data>/);
      const preloaded = match?.[1] ? (JSON.parse(match[1]) as { how?: string }) : null;
      preloadedHow = preloaded?.how ?? "";
      return { kind: "finished", reply: "Button seen." };
    });
    try {
      const started = await envButton.core.askInNote({
        mindId: envButton.mindId,
        pairingId: envButton.pairingId,
        words: "Check this Note.",
        purpose: { kind: "check" },
      });
      expect(started.kind).toBe("started");
      await envButton.ended(1);
      expect(preloadedHow).toContain("Judge every sentence below by these rules");
      expect(preloadedHow).not.toContain(CONVERSATION_CHECK_RULES_FILE);
      expect(existsSync(join(convFolder, CONVERSATION_CHECK_RULES_FILE))).toBe(false);
    } finally {
      await envButton.cleanup();
    }

    // 2. Claude Code in a Note conversation gets inline rules on call 1 and never writes check-rules.txt.
    let claudeHow = "";
    let claudeFolder = "";
    const envClaude = await setupEnv(
      async (agent, request) => {
        claudeFolder = filesFolderOf(request) ?? "";
        const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
        const drawn = parseToolResult<AgentCheckTask>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        );
        claudeHow = drawn.parsed.how;
        return { kind: "finished", reply: "Claude seen." };
      },
      { client: "claude-code" },
    );
    try {
      await envClaude.core.askInNote({
        mindId: envClaude.mindId,
        pairingId: envClaude.pairingId,
        words: "Review these numbers against my files.",
      });
      await envClaude.ended(1);
      expect(claudeHow).toBe(
        rulesText({
          given: false,
          folderId: null,
          framed: false,
          sheets: false,
          notRead: false,
          rows: false,
          conversationFiles: true,
        }),
      );
      expect(existsSync(join(claudeFolder, CONVERSATION_CHECK_RULES_FILE))).toBe(false);
    } finally {
      await envClaude.cleanup();
    }

    // 3. Outside Antigravity connection (no conversation folder) still uses rules-in-parts (Part 1 of 2).
    const envOutside = await setupEnv(async () => ({ kind: "finished", reply: "Unused." }));
    const outside = await connectLegacyAgent(envOutside.launch);
    try {
      const created = parseToolResult<{ mindId: string }>(
        await outside.callTool({
          name: "create_mind",
          arguments: {
            title: "Outside Antigravity Note",
            folderId: envOutside.folderId,
            markdown: sentenceEn(1),
          },
        }),
      );
      const p1 = expectInsideAntigravityBound<AgentCheckTask>(
        await outside.callTool({
          name: "check_mind_yourself",
          arguments: { mindId: created.parsed.mindId },
        }),
        "outside antigravity part 1",
      );
      expect(p1.parsed.sentences).toEqual([]);
      expect(p1.parsed.more).toContain("Part 1 of 2");
    } finally {
      await outside.close().catch(() => {});
      await envOutside.cleanup();
    }
  }, 60_000);
});
