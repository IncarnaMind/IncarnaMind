/**
 * Core tests for #4392 (comments 7752714612, 7753640547, 7755150558):
 * Covers unified newer-version Check handling across direct, conversation (switch on and off),
 * hosted background Check (`checkWithOwnAi` / `check_this_note`), and built-in Check / held-change
 * acceptance, plus the non-newer-version draw control on the conversation path.
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import * as Y from "yjs";
import type { Core } from "../../src/core";
import type {
  Logger,
  OwnAiRunner,
  UsageDataSender,
  UsageEventMessage,
} from "../../src/core/adapters";
import { applyCallLandedUpdate } from "../../src/core/agents/callLandedUpdate";
import { createTurnChecks } from "../../src/core/agents/noteCheckShares";
import { prepareCheckTaskOn } from "../../src/core/agents/preloadCheckTask";
import { markedSentences } from "../../src/core/answers/checks/sentences";
import {
  ALL_SHARED_ID,
  type AskedCheckEnd,
  CONTENT_SCHEMA_VERSION,
  CONTENT_SCHEMA_VERSION_KEY,
  MIND_SETTINGS_FIELD,
  type Mind,
  type NoteRequestStart,
  type NoteTurnEvent,
  type OwnAiCheckEnd,
} from "../../src/core/api";
import { MindReadOnlyError } from "../../src/core/errors";
import { libraryLists } from "../../src/core/library/lists";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { ownCheckEndProblem } from "../../src/renderer/src/askedEndProblem";
import { translate } from "../../src/shared/i18n";
import { pendingProposals } from "../../src/shared/proposals";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createSourceFolder, waitForProcessing, writeSourceFile } from "../helpers/documents";
import { accessAnswering } from "../helpers/fakeAgentAccess";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";

interface Agent {
  callTool(params: { name: string; arguments: Record<string, unknown> }): Promise<{
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  }>;
  close?(): Promise<void>;
}

type RunRequest = Parameters<OwnAiRunner["run"]>[0];
type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;

const structured = <T>(result: {
  isError?: boolean;
  structuredContent?: unknown;
  content?: { text?: string }[];
}): T => {
  expect(result.isError ?? false, result.content?.[0]?.text).toBe(false);
  return result.structuredContent as T;
};

const refusal = (result: { isError?: boolean; content?: { text?: string }[] }): string => {
  expect(result.isError).toBe(true);
  return result.content?.[0]?.text ?? "";
};

async function markNewerVersion(core: Core, mindId: string): Promise<void> {
  const client = await connectToMind(core, mindId);
  await client.settled();
  client.doc
    .getMap(MIND_SETTINGS_FIELD)
    .set(CONTENT_SCHEMA_VERSION_KEY, CONTENT_SCHEMA_VERSION + 1);
  await client.settled();
  client.doc.destroy();
}

async function buildNewerVersionUpdate(core: Core, mindId: string): Promise<Uint8Array> {
  const client = await connectToMind(core, mindId);
  await client.settled();
  const clone = new Y.Doc();
  Y.applyUpdate(clone, Y.encodeStateAsUpdate(client.doc));
  client.doc.destroy();
  const stateBefore = Y.encodeStateVector(clone);
  clone.getMap(MIND_SETTINGS_FIELD).set(CONTENT_SCHEMA_VERSION_KEY, CONTENT_SCHEMA_VERSION + 1);
  const update = Y.encodeStateAsUpdate(clone, stateBefore);
  clone.destroy();
  return update;
}

async function writeMultiPageNote(core: Core, mindId: string): Promise<void> {
  const client = await connectToMind(core, mindId);
  await writeMind(
    client,
    Array.from({ length: 80 }, (_, index) =>
      note(
        Array.from(
          { length: 4 },
          (__, part) =>
            `Entry ${index + 1}.${part + 1}: Vessel ${index * 10 + part} cleared harbour berth ${((index + part) % 9) + 1} with manifest #${1000 + index * 10 + part} in ${1920 + (index % 80)}.`,
        ).join(" "),
      ),
    ),
  );
  await client.settled();
  client.doc.destroy();
}

async function setupEnv(
  act: (agent: Agent, request: RunRequest) => Promise<RunEnd>,
  options: { conversationFiles?: boolean; language?: "en" | "zh-CN"; captureUsage?: boolean } = {},
) {
  await buildAgentShim();
  const conversationsDir = await createSourceFolder();
  const folderFor = async (key: string) => {
    const dir = join(conversationsDir, key);
    await mkdir(dir, { recursive: true });
    return dir;
  };
  let runCalls = 0;
  const adapter: OwnAiRunner = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: (client) => client === "claude-code",
    folder: folderFor,
    purge: async () => true,
    async run(request) {
      runCalls += 1;
      request.started?.();
      const agent = (await connectLegacyAgent(request.server)) as unknown as Agent;
      try {
        return await act(agent, request);
      } finally {
        await agent.close?.();
      }
    },
  };
  const filesOn = options.conversationFiles ?? false;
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
  const store = createConversationFilesStore({
    folderOf: folderFor,
    conversationsRoot: () => conversationsDir,
  });
  const { core } = await startAgentsCore(
    checkingModel({}, []),
    {
      ownAi: adapter,
      ...(filesOn && { conversationFiles: true, conversationFilesStore: store }),
      ...(options.captureUsage && { usageData }),
    },
    { modelSetUp: true },
  );
  onTestFinished(async () => {
    await core.close();
  });

  if (options.captureUsage) {
    await core.updatePrivacySettings({ usageData: true });
  }
  if (options.language) {
    await core.updateSettings({ user: { language: options.language } });
  }
  const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
  await core.setAgentsEnabled(true);
  const connected = await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [ALL_SHARED_ID],
    propose: true,
  });
  core.on("consent.requested", (req) => {
    void core.respondToConsent(req.requestId, true);
  });
  const turns: NoteTurnEvent[] = [];
  core.on("agents.noteTurn", (event) => turns.push(event));

  const waitEnd = (start: NoteRequestStart, timeoutMs = 15_000): Promise<NoteTurnEvent> => {
    if (start.kind !== "started" && start.kind !== "sent") {
      throw new Error(`Expected started/sent, got ${start.kind}`);
    }
    const { turnId } = start;
    const existing = turns.find(
      (each) =>
        each.turnId === turnId &&
        (each.state === "landed" || each.state === "failed" || each.state === "stopped"),
    );
    if (existing) return Promise.resolve(existing);
    return new Promise<NoteTurnEvent>((resolve, reject) => {
      const timer = setTimeout(() => {
        off();
        reject(new Error(`Timed out waiting for turn ${turnId}`));
      }, timeoutMs);
      const off = core.on("agents.noteTurn", (event) => {
        if (
          event.turnId === turnId &&
          (event.state === "landed" || event.state === "failed" || event.state === "stopped")
        ) {
          clearTimeout(timer);
          off();
          resolve(event);
        }
      });
    });
  };

  const addReadyDoc = async () => {
    const docFolder = await createSourceFolder();
    const path = await writeSourceFile(docFolder, "harbour.txt", "Harbour records from 1924.");
    const { documents } = await core.addDocuments([path], { groupId: folder.id });
    await waitForProcessing(
      core,
      documents.map((each) => each.id),
    );
  };

  return {
    core,
    folder,
    pairing: connected.pairing,
    launch: connected.launch,
    turns,
    usageEvents,
    waitEnd,
    addReadyDoc,
    getRunCalls: () => runCalls,
  };
}

describe("Newer-version Note Check follow-ups (#4392)", { timeout: 60_000 }, () => {
  // protects=when a Note turns newer before the first draw or before report_check on the direct Check path, askedCheckEnded fires at once (never stuck working until timeout), check_run settles as stopped if a check had started, and a repeated check_mind_yourself/report_check call still gets newerVersionEdit instead of "Only a note this agent wrote"; fails_when=entry-guard refusal skips Check teardown or noteToCheck hits ownNote before mindReadOnly
  it("direct check: ends askedCheckEnded at once on entry-guard refusal (before first draw and before report) and keeps newer-version reason on repeated calls", async () => {
    const expectedRefusal = translate("en", "error.mind.newerVersionEdit");
    const notYours = translate("en", "agents.check.notYours");
    const env = await setupEnv(async () => ({ kind: "finished", reply: "" }), {
      captureUsage: true,
    });
    await env.addReadyDoc();

    // Case A: Note turns newer before first draw.
    const mindA = await env.core.createMind({
      title: "Newer Before Draw",
      folderId: env.folder.id,
    });
    const clientA = await connectToMind(env.core, mindA.id);
    await writeMind(clientA, [note("The harbour opened in 1924.")]);
    await clientA.settled();
    clientA.doc.destroy();

    await env.core.askAgent({
      pairingId: env.pairing.id,
      mindId: mindA.id,
      ask: { kind: "check" },
    });
    const endedAsks: AskedCheckEnd[] = [];
    env.core.on("agents.askedCheckEnded", (event) => endedAsks.push(event));
    await markNewerVersion(env.core, mindA.id);

    const agent = (await connectLegacyAgent(env.launch)) as unknown as Agent;
    try {
      const firstRefusal = refusal(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId: mindA.id } }),
      );
      expect(firstRefusal).toBe(expectedRefusal);
      expect(endedAsks).toEqual([{ pairingId: env.pairing.id, mindId: mindA.id }]);

      // Repeated check call after the ask ended must still give the newer-version words, never "not yours".
      const repeatRefusal = refusal(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId: mindA.id } }),
      );
      expect(repeatRefusal).toBe(expectedRefusal);
      expect(repeatRefusal).not.toBe(notYours);

      // Case B: page 1 drawn, then Note turns newer before report_check.
      endedAsks.length = 0;
      const mindB = await env.core.createMind({
        title: "Newer Before Report",
        folderId: env.folder.id,
      });
      const clientB = await connectToMind(env.core, mindB.id);
      await writeMind(clientB, [note("The harbour opened in 1924.")]);
      await clientB.settled();
      clientB.doc.destroy();

      await env.core.askAgent({
        pairingId: env.pairing.id,
        mindId: mindB.id,
        ask: { kind: "check" },
      });
      const drawn = structured<{ task: string; sentences: { n: number }[] }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId: mindB.id } }),
      );
      await markNewerVersion(env.core, mindB.id);

      const reportRefusal = refusal(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId: mindB.id,
            task: drawn.task,
            results: drawn.sentences.map((each) => ({
              n: each.n,
              verdict: "not found",
              reason: "No source.",
            })),
          },
        }),
      );
      expect(reportRefusal).toBe(expectedRefusal);
      expect(endedAsks).toEqual([{ pairingId: env.pairing.id, mindId: mindB.id }]);
      expect(
        env.usageEvents.filter((each) => each.event === "check_run").map((each) => each.properties),
      ).toEqual([expect.objectContaining({ outcome: "stopped" })]);

      const repeatAfterReport = refusal(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId: mindB.id } }),
      );
      expect(repeatAfterReport).toBe(expectedRefusal);
      expect(repeatAfterReport).not.toBe(notYours);
    } finally {
      await agent.close?.();
    }
  });

  // protects=on the conversation Check path (both switch off and switch on), a Note turning newer before report_check clears the checking working state at once and settles check_run as stopped; fails_when=entry-guard MindReadOnlyError leaves turnChecks and doing stuck in "checking"
  it.each([false, true])(
    "conversation check: ends checking state at once when Note turns newer before report_check (files=%s)",
    async (conversationFiles) => {
      const expectedRefusal = translate("en", "error.mind.newerVersionEdit");
      let coreRef: Core | null = null;
      let turnsRef: NoteTurnEvent[] = [];
      let usageRef: UsageEventMessage[] = [];
      const captured: { doing: NoteTurnEvent["doing"] } = { doing: null };
      let checkRunsAfterRefusal = 0;
      let refusedText = "";

      const env = await setupEnv(
        async (agent, request) => {
          const mindId = request.prompt.match(/mindId:\s*([0-9a-f-]+)/)?.[1] ?? "";
          const drawn = structured<{ task: string; sentences: { n: number }[] }>(
            await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
          );
          if (!coreRef) throw new Error("Expected coreRef");
          await markNewerVersion(coreRef, mindId);
          refusedText = refusal(
            await agent.callTool({
              name: "report_check",
              arguments: {
                mindId,
                task: drawn.task,
                results: drawn.sentences.map((each) => ({
                  n: each.n,
                  verdict: "not found",
                  reason: "No source.",
                })),
              },
            }),
          );
          captured.doing = turnsRef.at(-1)?.doing ?? null;
          checkRunsAfterRefusal = usageRef.filter((each) => each.event === "check_run").length;
          return { kind: "finished", reply: "Stopped." };
        },
        { conversationFiles, captureUsage: true },
      );
      coreRef = env.core;
      turnsRef = env.turns;
      usageRef = env.usageEvents;
      await env.addReadyDoc();

      const mind = await env.core.createMind({
        title: "Conv Newer Before Report",
        folderId: env.folder.id,
      });
      const client = await connectToMind(env.core, mind.id);
      await writeMind(client, [note("The harbour opened in 1924.")]);
      await client.settled();
      client.doc.destroy();

      const end = await env.waitEnd(
        await env.core.askInNote({
          mindId: mind.id,
          pairingId: env.pairing.id,
          words: "Check this note.",
        }),
      );

      expect(refusedText).toBe(expectedRefusal);
      expect(captured.doing?.kind).not.toBe("checking");
      expect(checkRunsAfterRefusal).toBe(1);
      expect(end.state).toBe("failed");
      expect(end.problem).toBe("newer-version");
      expect(
        env.usageEvents.filter((each) => each.event === "check_run").map((each) => each.properties),
      ).toEqual([expect.objectContaining({ outcome: "stopped" })]);
    },
  );

  // protects=when a Note turns newer between a report's marks write (update 1) and its settings write (editSettings), report_check is NOT refused: its marks stay, next carries newerVersionEdit, and the Check ends cleanly as stopped; fails_when=MindReadOnlyError from editSettings throws out of landJudged and refuses a landed report
  it("report_check is not refused when the Note turns newer between marks landing and settings write (#4392 comment 7753640547)", async () => {
    const expectedRefusal = translate("en", "error.mind.newerVersionEdit");
    const env = await setupEnv(async () => ({ kind: "finished", reply: "" }), {
      captureUsage: true,
    });
    await env.addReadyDoc();
    const mind = await env.core.createMind({
      title: "Between Marks And Settings",
      folderId: env.folder.id,
    });
    await writeMultiPageNote(env.core, mind.id);
    const newerUpdate = await buildNewerVersionUpdate(env.core, mind.id);

    await env.core.askAgent({
      pairingId: env.pairing.id,
      mindId: mind.id,
      ask: { kind: "check" },
    });
    const endedAsks: AskedCheckEnd[] = [];
    env.core.on("agents.askedCheckEnded", (event) => endedAsks.push(event));

    const agent = (await connectLegacyAgent(env.launch)) as unknown as Agent;
    try {
      const drawn = structured<{ task: string; sentences: { n: number }[] }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId: mind.id } }),
      );
      const firstPageCount = drawn.sentences.length;

      // Apply the newer-version update right after update 1 (marks landed), BEFORE update 2 (editSettings).
      let mindUpdates = 0;
      const off = env.core.on("mind.update", (event) => {
        if (event.mindId === mind.id) {
          mindUpdates += 1;
          if (mindUpdates === 1) {
            off();
            void env.core.applyMindUpdate(mind.id, newerUpdate);
          }
        }
      });

      const reported = structured<{ marked?: number; next?: string | null }>(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId: mind.id,
            task: drawn.task,
            results: drawn.sentences.map((each) => ({
              n: each.n,
              verdict: "not found",
              reason: "No source.",
            })),
          },
        }),
      );

      expect(reported.marked).toBe(firstPageCount);
      expect(reported.next).toContain(expectedRefusal);
      expect(endedAsks).toEqual([{ pairingId: env.pairing.id, mindId: mind.id }]);
      expect(
        env.usageEvents.filter((each) => each.event === "check_run").map((each) => each.properties),
      ).toEqual([expect.objectContaining({ outcome: "stopped" })]);

      const verifyClient = await connectToMind(env.core, mind.id);
      await verifyClient.settled();
      const landedMarks = markedSentences(verifyClient.blocks).filter(
        (each) =>
          each.check.state === "unsupported" && each.check.unsupported?.word === "not-found",
      );
      verifyClient.doc.destroy();
      expect(landedMarks.length).toBe(firstPageCount);
    } finally {
      await agent.close?.();
    }
  });

  // protects=hosted Check button (checkWithOwnAi) on an already-newer Note returns problem "newer-version" immediately without launching a run, and built-in checkMind refuses with MindReadOnlyError; fails_when=Check button launches a run or returns generic failure
  it("Check button (own AI and built-in) on a newer-version Note refuses with newer-version immediately", async () => {
    const env = await setupEnv(async () => ({ kind: "finished", reply: "" }));
    await env.addReadyDoc();
    const mind = await env.core.createMind({
      title: "Button Newer Note",
      folderId: env.folder.id,
    });
    const client = await connectToMind(env.core, mind.id);
    await writeMind(client, [note("The harbour opened in 1924.")]);
    await client.settled();
    client.doc.destroy();
    await markNewerVersion(env.core, mind.id);

    const ownStart = await env.core.checkWithOwnAi(mind.id, env.pairing.id);
    expect(ownStart).toMatchObject({ kind: "problem", problem: "newer-version" });
    expect(env.getRunCalls()).toBe(0);

    await expect(
      env.core.checkMind({ mindId: mind.id, requestId: "req-newer-1", mode: "all" }),
    ).rejects.toBeInstanceOf(MindReadOnlyError);
  });

  // protects=whole-Note check_this_note whose Note turns newer during the run tells the AI the newer-version reason (not "stopped before it finished") and ends the request with problem "newer-version", and a failed check_this_note step names the Note; fails_when=check_this_note returns generic failed message or empty step summary
  it.each([false, true])(
    "check_this_note reports newer-version when Note turns newer mid-run and names the Note on failure (files=%s)",
    async (conversationFiles) => {
      const expectedRefusal = translate("en", "error.mind.newerVersionEdit");
      let coreRef: Core | null = null;
      let targetMindId = "";
      let checkThisResult: { status?: string; message?: string } | undefined;
      let checkThisRefusal = "";
      let callCount = 0;

      const env = await setupEnv(
        async (agent) => {
          callCount += 1;
          if (callCount === 1) {
            const raw = await agent.callTool({ name: "check_this_note", arguments: {} });
            if (raw.isError) {
              checkThisRefusal = raw.content?.[0]?.text ?? "";
            } else {
              checkThisResult = structured<{ status?: string; message?: string }>(raw);
            }
            return { kind: "finished", reply: "" };
          }
          // Nested background Check run: Note turns newer before first draw.
          if (!coreRef) throw new Error("Expected coreRef");
          await markNewerVersion(coreRef, targetMindId);
          await agent.callTool({
            name: "check_mind_yourself",
            arguments: { mindId: targetMindId },
          });
          return { kind: "finished", reply: "" };
        },
        { conversationFiles },
      );
      coreRef = env.core;
      await env.addReadyDoc();

      // Case 1: Note turns newer mid-run during check_this_note.
      const mind = await env.core.createMind({
        title: "Mid-Run Newer Check",
        folderId: env.folder.id,
      });
      targetMindId = mind.id;
      const client = await connectToMind(env.core, mind.id);
      await writeMind(client, [note("The harbour opened in 1924.")]);
      await client.settled();
      client.doc.destroy();

      const end = await env.waitEnd(
        await env.core.askInNote({
          mindId: mind.id,
          pairingId: env.pairing.id,
          words: "Check this note.",
        }),
      );
      expect(checkThisResult?.status).toBe("failed");
      expect(checkThisResult?.message).toBe(expectedRefusal);
      expect(end.state).toBe("failed");
      expect(end.problem).toBe("newer-version");

      // Case 2: Already-newer Note: check_this_note failed step names the Note.
      callCount = 0;
      const newerMind = await env.core.createMind({
        title: "Named Failed Step Note",
        folderId: env.folder.id,
      });
      const client2 = await connectToMind(env.core, newerMind.id);
      await writeMind(client2, [note("Written by a newer IncarnaMind.")]);
      await client2.settled();
      client2.doc.destroy();
      await markNewerVersion(env.core, newerMind.id);

      const end2 = await env.waitEnd(
        await env.core.askInNote({
          mindId: newerMind.id,
          pairingId: env.pairing.id,
          words: "Check this note.",
        }),
      );
      expect(checkThisRefusal).toBe(expectedRefusal);
      expect(end2.state).toBe("failed");
      expect(end2.problem).toBe("newer-version");
      const failedCheckStep = end2.steps.find(
        (step) => step.kind === "call" && step.tool === "check_this_note",
      );
      expect(failedCheckStep).toMatchObject({
        kind: "call",
        tool: "check_this_note",
        summary: "Named Failed Step Note",
        done: false,
      });
    },
  );

  // protects=hosted background Check stopped after page 1 because the Note turned newer settles as outcome "stopped" (not "landed") with problem "newer-version", records check_run "stopped", and keeps page 1's marks; fails_when=grant.kind === "check" drops stopped flag or ownRun settles as complete
  it("hosted Check (checkWithOwnAi): settles as stopped with landed marks kept when Note turns newer after page 1", async () => {
    let coreRef: Core | null = null;
    let targetMindId = "";
    let newerUpdate: Uint8Array = new Uint8Array();
    let firstPageCount = 0;
    let markedNewer = false;

    const env = await setupEnv(
      async (agent) => {
        const rawDraw = await agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId: targetMindId },
        });
        if (rawDraw.isError) return { kind: "finished", reply: "" };
        const drawn = structured<{ task: string; sentences: { n: number }[] }>(rawDraw);
        if (!coreRef) throw new Error("Expected coreRef");
        if (!markedNewer) {
          markedNewer = true;
          firstPageCount = drawn.sentences.length;
          let mindUpdates = 0;
          const off = coreRef.on("mind.update", (event) => {
            if (event.mindId === targetMindId) {
              mindUpdates += 1;
              if (mindUpdates === 2) {
                off();
                void coreRef?.applyMindUpdate(targetMindId, newerUpdate);
              }
            }
          });
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId: targetMindId,
              task: drawn.task,
              results: drawn.sentences.map((each) => ({
                n: each.n,
                verdict: "not found",
                reason: "No source.",
              })),
            },
          });
        }
        return { kind: "finished", reply: "" };
      },
      { captureUsage: true },
    );
    coreRef = env.core;
    await env.addReadyDoc();

    const mind = await env.core.createMind({
      title: "Hosted Two-Page Newer",
      folderId: env.folder.id,
    });
    targetMindId = mind.id;
    await writeMultiPageNote(env.core, mind.id);
    newerUpdate = await buildNewerVersionUpdate(env.core, mind.id);

    const endedPromise = new Promise<OwnAiCheckEnd>((resolve) => {
      const off = env.core.on("agents.ownCheck", (event) => {
        if (event.mindId === mind.id) {
          off();
          resolve(event);
        }
      });
    });

    const start = await env.core.checkWithOwnAi(mind.id, env.pairing.id);
    expect(start.kind).toBe("started");
    const ended = await endedPromise;

    expect(ended).toMatchObject({
      mindId: mind.id,
      outcome: "stopped",
      problem: "newer-version",
      marked: true,
    });
    expect(
      env.usageEvents.filter((each) => each.event === "check_run").map((each) => each.properties),
    ).toEqual([expect.objectContaining({ outcome: "stopped" })]);

    const verifyClient = await connectToMind(env.core, mind.id);
    await verifyClient.settled();
    const landedMarks = markedSentences(verifyClient.blocks).filter(
      (each) => each.check.state === "unsupported" && each.check.unsupported?.word === "not-found",
    );
    verifyClient.doc.destroy();
    expect(landedMarks.length).toBe(firstPageCount);
  });

  // protects=silent Check preload treats MindReadOnlyError as an expected refusal without logging a warning; fails_when=prepareCheckTaskOn logs agents.prepareCheckTask.failed on MindReadOnlyError
  it("silent Check preload does not log a warning on MindReadOnlyError", async () => {
    const warnings: string[] = [];
    const log: Logger = {
      info: () => undefined,
      warn: (event) => warnings.push(event),
      error: () => undefined,
    };
    const fakeAccess = {
      preloadCheckTask: async () => {
        throw new MindReadOnlyError({ key: "error.mind.newerVersionEdit" });
      },
    } as unknown as Parameters<typeof prepareCheckTaskOn>[0];

    const result = await prepareCheckTaskOn(fakeAccess, "mind-newer", () => false, log);
    expect(result).toBeNull();
    expect(warnings).toEqual([]);
  });

  // protects=accepting held changes after a Note turns newer is refused with MindReadOnlyError and leaves the held Proposal intact; fails_when=applyAskedChanges writes into a newer-version Note
  it("accepting held changes after the Note turns newer refuses with MindReadOnlyError and keeps Proposals intact", async () => {
    let targetMindId = "";
    const env = await setupEnv(async (agent) => {
      const read = structured<{ version: string }>(
        await agent.callTool({
          name: "read_mind",
          arguments: { mindId: targetMindId, named: true },
        }),
      );
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: targetMindId,
          version: read.version,
          changes: [{ paragraph: "¶1", text: "Updated harbour note." }],
        },
      });
      return { kind: "finished", reply: "Proposed." };
    });
    await env.addReadyDoc();

    const mind = await env.core.createMind({ title: "Held Change Newer", folderId: env.folder.id });
    targetMindId = mind.id;
    const client = await connectToMind(env.core, mind.id);
    await writeMind(client, [note("Original harbour note.")]);
    await client.settled();

    const end = await env.waitEnd(
      await env.core.askInNote({
        mindId: mind.id,
        pairingId: env.pairing.id,
        words: "Update the note.",
      }),
    );
    expect(end.state).toBe("landed");
    const requests = (end.applied ?? []).map((each) => each.request);
    expect(requests.length).toBeGreaterThan(0);
    await client.settled();
    const pendingBefore = pendingProposals(client.blocks).length;
    expect(pendingBefore).toBeGreaterThan(0);
    client.doc.destroy();

    await markNewerVersion(env.core, mind.id);

    await expect(
      env.core.applyAskedChanges({
        answerId: end.turnId,
        mindId: mind.id,
        requests,
      }),
    ).rejects.toBeInstanceOf(MindReadOnlyError);

    const verifyClient = await connectToMind(env.core, mind.id);
    await verifyClient.settled();
    expect(pendingProposals(verifyClient.blocks).length).toBe(pendingBefore);
    verifyClient.doc.destroy();
  });

  // protects=a non-newer-version draw failure on the conversation Check path keeps the Check open (no stopped flag, turnChecks stays active); fails_when=non-read-only draw errors also stop conversation Checks
  it("control: a non-newer-version draw problem on the conversation path keeps the Check open", async () => {
    const AT = "2026-11-01T09:00:00.000Z";
    const noteMind: Mind = {
      id: "note-conv-transient",
      title: "Conv Transient",
      autoTitle: "",
      kind: "note",
      createdAt: AT,
      updatedAt: AT,
      folderId: "coast",
    };
    const log: Logger = { info: () => undefined, warn: () => undefined, error: () => undefined };
    const turnChecks = createTurnChecks({
      log,
      checkProgress: (_mindId, share) => ({
        done: share.landed.size,
        total: share.all.size,
        pending: share.left,
      }),
    });
    const recordedReports: { finished: boolean; stopped?: boolean }[] = [];
    let failNextDraw = false;

    const access = accessAnswering(
      { asked: false, reason: "not-ready" },
      {
        minds: () => [noteMind],
        documentsIn: () => ["doc-1"],
        libraryLists: ({ source, documentIds, folderIds, mindIds }) =>
          libraryLists({
            source,
            documents: documentIds.map((id) => ({ id, name: id, kind: "markdown", tags: [] })),
            folders: folderIds.map((id) => ({ id, name: id, parentId: null })),
            folderOf: new Map(),
            tagNames: new Map(),
            notes: mindIds.map((id) => ({ name: id, folderId: null })),
          }),
        checkTask: (_mindId, _reach, _every, _lib, draw) => {
          if (failNextDraw) throw new Error("Transient conversation draw failure.");
          if (draw?.share) {
            draw.share.all.add("s1");
            draw.share.all.add("s2");
            draw.share.held.set("s1", "t1");
            draw.share.tasks.set("t1", { numbers: [1], lines: ["s1"], givenBack: false });
            draw.share.left = 1;
          }
          return {
            ok: true,
            value: {
              task: "t1",
              sentences: [{ n: 1, id: "s1", text: "First sentence." }],
              passages: [],
              drawn: { cited: [[]], documentIds: ["doc-1"] },
            },
          };
        },
        landJudged: (_mindId, _reach, _agent, _task, _judged, _lib, share) => {
          if (share) {
            share.landed.add("s1");
            share.held.delete("s1");
          }
          return {
            ok: true,
            value: {
              marked: 1,
              unreported: [],
              unknown: [],
              unconfirmed: [],
              changed: [],
              changesNotKept: [],
              explainIn: null,
              evidenceUnkept: [],
              morePending: true,
              results: new Map(),
              verdicts: [{ id: "s1", verdict: "not_found" }],
            },
          };
        },
        reportError: () => undefined,
      },
      {
        kind: "conversation",
        tools: ["check_mind_yourself", "report_check"],
        front: { mindId: noteMind.id, selection: null, words: "Check this note.", folder: null },
        calling: () => ({
          own: new Set(),
          asked: () => undefined,
          called: (call) => {
            if (call.tool === "report_check" && call.checkReport) {
              recordedReports.push({
                finished: call.checkReport.finished,
                stopped: call.checkReport.stopped,
              });
            }
          },
          ended: () => undefined,
          stopped: () => false,
          checkShare: (id, create) => turnChecks.share(id, create),
          peekShare: (id) => turnChecks.peekShare(id),
          checkNumbering: (id) => turnChecks.numbering(id),
          onShareTask: (id, task) => turnChecks.claim(id, task),
        }),
      },
    );

    const drawn = await access.checkMindYourself({ mindId: noteMind.id });
    expect(drawn.task).toBe("t1");
    expect(turnChecks.peekShare(noteMind.id)).toBeDefined();

    failNextDraw = true;
    const reported = await access.reportCheck({
      mindId: noteMind.id,
      task: "t1",
      results: [{ n: 1, verdict: "not found", explanation: "Not in source." }],
    });

    expect(reported.marked).toBe(1);
    expect(reported.next).toContain(translate("en", "agents.check.nextDrawFailed"));
    expect(recordedReports).toEqual([{ finished: false, stopped: undefined }]);
    expect(turnChecks.peekShare(noteMind.id)).toBeDefined();
    turnChecks.finish(false, "conv:");
  });

  // protects=ownCheckEndProblem reports newer-version when a hosted Check stops with landed marks (while keeping User Stop null), and EN/zh-CN wording matches error.mind.newerVersionEdit; fails_when=stopped outcome with problem is dropped by ownCheckEndProblem or i18n key is missing
  it("ownCheckEndProblem surfaces newer-version on stopped Check and both languages match newerVersionEdit", () => {
    expect(
      ownCheckEndProblem({
        mindId: "m1",
        pairingId: "p1",
        outcome: "stopped",
        problem: "newer-version",
        marked: true,
      }),
    ).toEqual({ problem: "newer-version", marked: true });
    expect(
      ownCheckEndProblem({
        mindId: "m1",
        pairingId: "p1",
        outcome: "stopped",
        problem: null,
      }),
    ).toBeNull();
    expect(translate("en", "agents.ownCheck.problem.newer-version")).toBe(
      translate("en", "error.mind.newerVersionEdit"),
    );
    expect(translate("zh-CN", "agents.ownCheck.problem.newer-version")).toBe(
      translate("zh-CN", "error.mind.newerVersionEdit"),
    );
  });

  // protects=propose_changes refuses via mindReadOnly before calling mindBlocks to decode blocks; fails_when=propose_changes calls mindBlocks before checking mindReadOnly
  it("propose_changes checks mindReadOnly before decoding blocks via mindBlocks", async () => {
    const AT = "2026-11-01T09:00:00.000Z";
    const noteMind: Mind = {
      id: "note-readonly-no-decode",
      title: "No Decode",
      autoTitle: "",
      kind: "note",
      createdAt: AT,
      updatedAt: AT,
      folderId: "coast",
    };
    let mindBlocksCalls = 0;
    const access = accessAnswering(
      { asked: false, reason: "not-ready" },
      {
        admit: (pairingId) => ({
          id: pairingId,
          name: "Codex",
          folderIds: ["coast"],
          createdAt: AT,
          propose: true,
        }),
        minds: () => [noteMind],
        mindReadOnly: (id) => id === noteMind.id,
        mindBlocks: () => {
          mindBlocksCalls += 1;
          throw new Error("mindBlocks must not be called on a read-only newer-version Note");
        },
        editMind: () => {
          throw new Error("editMind must not be called on a read-only newer-version Note");
        },
      },
    );
    await expect(
      access.proposeChanges({
        mindId: noteMind.id,
        version: "v1",
        changes: [{ paragraph: "¶1", text: "Should be refused." }],
      }),
    ).rejects.toThrow(translate("en", "error.mind.newerVersionEdit"));
    expect(mindBlocksCalls).toBe(0);
  });

  // protects=when two Checks run at once (two Notes on one pairing, or two programs on one Note), only the Check whose own call was refused ends; and applyCallLandedUpdate ends a Check only on stopReason "newer-version"; fails_when=teardown affects a sibling Note's or sibling program's Check, or applyCallLandedUpdate ends on an unrelated stop reason
  it("two Checks at once (two Notes, and two programs on one Note): only the refused Check ends, and applyCallLandedUpdate requires stopReason newer-version", async () => {
    const expectedRefusal = translate("en", "error.mind.newerVersionEdit");

    // Unit check: applyCallLandedUpdate ends a Check only for stopReason "newer-version".
    const endedTargets: string[] = [];
    const checkState = {
      landedOnNote: null as "written" | "checked" | null,
      doing: { kind: "checking" as const, done: 0, total: 2 },
      activeCalls: [],
      turnChecks: {
        advance: () => false,
        end: (id: string) => {
          endedTargets.push(id);
        },
        current: () => (endedTargets.length === 0 ? { done: 0, total: 2 } : null),
      },
    };
    applyCallLandedUpdate(
      checkState,
      {
        outcome: "failed",
        tool: "report_check",
        checkReport: { finished: false, stopped: true, stopReason: "other" },
      },
      "mind-1",
      "mind-1",
    );
    expect(endedTargets).toEqual([]);
    expect(checkState.doing?.kind).toBe("checking");

    applyCallLandedUpdate(
      checkState,
      {
        outcome: "failed",
        tool: "report_check",
        checkReport: { finished: false, stopped: true, stopReason: "newer-version" },
      },
      "mind-1",
      "mind-1",
    );
    expect(endedTargets).toEqual(["mind-1"]);
    expect(checkState.doing).toBeNull();

    // Part A: Two Notes checked at once on the same direct pairing (mindA turns newer, mindB stays editable).
    const env = await setupEnv(async () => ({ kind: "finished", reply: "" }), {
      captureUsage: true,
    });
    await env.addReadyDoc();

    const mindA = await env.core.createMind({ title: "Parallel Note A", folderId: env.folder.id });
    const clientA = await connectToMind(env.core, mindA.id);
    await writeMind(clientA, [note("The harbour opened in 1924.")]);
    await clientA.settled();
    clientA.doc.destroy();

    const mindB = await env.core.createMind({ title: "Parallel Note B", folderId: env.folder.id });
    const clientB = await connectToMind(env.core, mindB.id);
    await writeMind(clientB, [note("The pier opened in 1931.")]);
    await clientB.settled();
    clientB.doc.destroy();

    const endedAsks: AskedCheckEnd[] = [];
    env.core.on("agents.askedCheckEnded", (event) => endedAsks.push(event));

    await env.core.askAgent({
      pairingId: env.pairing.id,
      mindId: mindA.id,
      ask: { kind: "check" },
    });
    await env.core.askAgent({
      pairingId: env.pairing.id,
      mindId: mindB.id,
      ask: { kind: "check" },
    });

    const agent = (await connectLegacyAgent(env.launch)) as unknown as Agent;
    try {
      const drawnA = structured<{ task: string; sentences: { n: number }[] }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId: mindA.id } }),
      );
      const drawnB = structured<{ task: string; sentences: { n: number }[] }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId: mindB.id } }),
      );

      await markNewerVersion(env.core, mindA.id);
      const refusedA = refusal(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId: mindA.id,
            task: drawnA.task,
            results: drawnA.sentences.map((each) => ({
              n: each.n,
              verdict: "not found",
              reason: "No source.",
            })),
          },
        }),
      );
      expect(refusedA).toBe(expectedRefusal);
      // Only mindA ended; mindB is still active and finishes cleanly.
      expect(endedAsks).toEqual([{ pairingId: env.pairing.id, mindId: mindA.id }]);

      const reportedB = structured<{ marked: number }>(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId: mindB.id,
            task: drawnB.task,
            results: drawnB.sentences.map((each) => ({
              n: each.n,
              verdict: "not found",
              reason: "No source.",
            })),
          },
        }),
      );
      expect(reportedB.marked).toBe(drawnB.sentences.length);
      expect(endedAsks).toEqual([
        { pairingId: env.pairing.id, mindId: mindA.id },
        { pairingId: env.pairing.id, mindId: mindB.id },
      ]);
    } finally {
      await agent.close?.();
    }

    // Part B: Two programs (Claude Code in conversation + Codex via direct askAgent) checking one Note concurrently.
    let sharedMindId = "";
    let coreB: Core | null = null;
    let turnsB: NoteTurnEvent[] = [];
    let usageB: UsageEventMessage[] = [];
    const endedAsksB: AskedCheckEnd[] = [];
    const claudeAfterRefusal: {
      doing: NoteTurnEvent["doing"];
      codexEndedCount: number;
      codexCheckRuns: number;
    } = {
      doing: null,
      codexEndedCount: -1,
      codexCheckRuns: -1,
    };

    const envB = await setupEnv(
      async (convAgent) => {
        const drawn = structured<{ task: string; sentences: { n: number }[] }>(
          await convAgent.callTool({
            name: "check_mind_yourself",
            arguments: { mindId: sharedMindId },
          }),
        );
        if (!coreB) throw new Error("Expected coreB");
        await markNewerVersion(coreB, sharedMindId);
        const claudeRefused = refusal(
          await convAgent.callTool({
            name: "report_check",
            arguments: {
              mindId: sharedMindId,
              task: drawn.task,
              results: drawn.sentences.map((each) => ({
                n: each.n,
                verdict: "not found",
                reason: "No source.",
              })),
            },
          }),
        );
        expect(claudeRefused).toBe(expectedRefusal);
        claudeAfterRefusal.doing =
          [...turnsB].reverse().find((each) => each.pairingId === envB.pairing.id)?.doing ?? null;
        claudeAfterRefusal.codexEndedCount = endedAsksB.length;
        claudeAfterRefusal.codexCheckRuns = usageB.filter(
          (each) => each.event === "check_run" && each.properties.program === "codex",
        ).length;
        return { kind: "finished", reply: "" };
      },
      { captureUsage: true },
    );
    coreB = envB.core;
    turnsB = envB.turns;
    usageB = envB.usageEvents;
    envB.core.on("agents.askedCheckEnded", (event) => endedAsksB.push(event));
    await envB.addReadyDoc();
    const codexConnected = await envB.core.connectAgent({
      name: "Codex",
      client: "codex",
      folderIds: [ALL_SHARED_ID],
      propose: true,
    });

    const mindC = await envB.core.createMind({
      title: "Two Programs One Note",
      folderId: envB.folder.id,
    });
    sharedMindId = mindC.id;
    const clientC = await connectToMind(envB.core, mindC.id);
    await writeMind(clientC, [note("The beacon lit in 1909."), note("The seawall rose in 1915.")]);
    await clientC.settled();
    clientC.doc.destroy();

    await envB.core.askAgent({
      pairingId: codexConnected.pairing.id,
      mindId: mindC.id,
      ask: { kind: "check" },
    });
    const codexAgent = (await connectLegacyAgent(codexConnected.launch)) as unknown as Agent;
    try {
      const drawnCodex = structured<{ task: string; sentences: { n: number }[] }>(
        await codexAgent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId: mindC.id },
        }),
      );
      const endClaude = await envB.waitEnd(
        await envB.core.askInNote({
          mindId: mindC.id,
          pairingId: envB.pairing.id,
          words: "Check this note.",
        }),
      );

      // Only Claude Code's Check ended on its refusal; Codex's Check on the same Note stayed open.
      expect(claudeAfterRefusal.doing?.kind).not.toBe("checking");
      expect(claudeAfterRefusal.codexEndedCount).toBe(0);
      expect(claudeAfterRefusal.codexCheckRuns).toBe(0);
      expect(endedAsksB).toEqual([]);
      expect(endClaude.state).toBe("failed");
      expect(endClaude.problem).toBe("newer-version");

      // Now Codex's own report_check is refused and ends Codex's Check cleanly.
      const codexRefused = refusal(
        await codexAgent.callTool({
          name: "report_check",
          arguments: {
            mindId: mindC.id,
            task: drawnCodex.task,
            results: drawnCodex.sentences.map((each) => ({
              n: each.n,
              verdict: "not found",
              reason: "No source.",
            })),
          },
        }),
      );
      expect(codexRefused).toBe(expectedRefusal);
      expect(endedAsksB).toEqual([{ pairingId: codexConnected.pairing.id, mindId: mindC.id }]);
      expect(
        envB.usageEvents.filter(
          (each) => each.event === "check_run" && each.properties.program === "codex",
        ),
      ).toEqual([
        expect.objectContaining({ properties: expect.objectContaining({ outcome: "stopped" }) }),
      ]);
    } finally {
      await codexAgent.close?.();
    }
  });
});
