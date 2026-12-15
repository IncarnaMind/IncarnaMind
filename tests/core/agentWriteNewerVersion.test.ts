/**
 * Core tests for #4392 (comment 7721752877 box 2):
 * Covers every Note-writing/marking Tool on a Note from a newer IncarnaMind
 * (`CONTENT_SCHEMA_VERSION + 1`) — `propose_changes` (switch off in EN/zh-CN and switch on in EN),
 * `start_writing` (switch on), `check_mind_yourself`, `check_this_note`, `report_check` (upfront
 * refusal on empty results, mid-check refusal, and keeping landed marks while returning the
 * newer-version message at the next-page draw), and `check_mind` on another AI-owned Note — plus a
 * current-version Note control for the check Tools.
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import * as Y from "yjs";
import type { Core } from "../../src/core";
import type { OwnAiRunner } from "../../src/core/adapters";
import { markedSentences } from "../../src/core/answers/checks/sentences";
import {
  ALL_SHARED_ID,
  CONTENT_SCHEMA_VERSION,
  CONTENT_SCHEMA_VERSION_KEY,
  MIND_SETTINGS_FIELD,
  type NoteRequestStart,
  type NoteTurnEvent,
} from "../../src/core/api";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { translate } from "../../src/shared/i18n";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createSourceFolder, waitForProcessing, writeSourceFile } from "../helpers/documents";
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

async function setupEnv(
  act: (agent: Agent, request: RunRequest) => Promise<RunEnd>,
  options: { conversationFiles?: boolean; language?: "en" | "zh-CN" } = {},
) {
  await buildAgentShim();
  const conversationsDir = await createSourceFolder();
  const folderFor = async (key: string) => {
    const dir = join(conversationsDir, key);
    await mkdir(dir, { recursive: true });
    return dir;
  };
  const adapter: OwnAiRunner = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: (client) => client === "claude-code",
    folder: folderFor,
    purge: async () => true,
    async run(request) {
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
  const store = createConversationFilesStore({
    folderOf: folderFor,
    conversationsRoot: () => conversationsDir,
  });
  const { core } = await startAgentsCore(
    checkingModel({}, []),
    {
      ownAi: adapter,
      ...(filesOn && { conversationFiles: true, conversationFilesStore: store }),
    },
    { modelSetUp: true },
  );
  onTestFinished(async () => {
    await core.close();
  });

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

  return { core, folder, pairing: connected.pairing, waitEnd, addReadyDoc };
}

describe("Note write Tools on a Note from a newer IncarnaMind (#4392)", { timeout: 60_000 }, () => {
  // protects=propose_changes on a newer-version Note returns error.mind.newerVersionEdit (never agents.problem.failed) and ends the User's request with problem "newer-version" with switch off and switch on, in EN and zh-CN; fails_when=MindReadOnlyError falls through to the catch-all "Something went wrong" refusal
  it.each([
    { conversationFiles: false, language: "en" as const },
    { conversationFiles: false, language: "zh-CN" as const },
    { conversationFiles: true, language: "en" as const },
  ])(
    "propose_changes refuses with newerVersionEdit and reports problem newer-version (files=$conversationFiles, lang=$language)",
    async ({ conversationFiles, language }) => {
      let refusedText = "";
      const env = await setupEnv(
        async (agent, request) => {
          const mindId = request.prompt.match(/mindId:\s*([0-9a-f-]+)/)?.[1] ?? "";
          const read = structured<{ version: string }>(
            await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
          );
          refusedText = refusal(
            await agent.callTool({
              name: "propose_changes",
              arguments: {
                mindId,
                version: read.version,
                changes: [{ paragraph: "¶1+", text: "Must not write." }],
              },
            }),
          );
          return { kind: "finished", reply: "" };
        },
        { conversationFiles, language },
      );

      const mind = await env.core.createMind({ title: "Future Note", folderId: env.folder.id });
      const client = await connectToMind(env.core, mind.id);
      await writeMind(client, [note("Written by a newer IncarnaMind.")]);
      await client.settled();
      client.doc.destroy();
      await markNewerVersion(env.core, mind.id);

      const end = await env.waitEnd(
        await env.core.askInNote({
          mindId: mind.id,
          pairingId: env.pairing.id,
          words: "Add a paragraph.",
        }),
      );

      expect(refusedText).toBe(translate(language, "error.mind.newerVersionEdit"));
      expect(refusedText).not.toBe(translate(language, "agents.problem.failed"));
      expect(end.state).toBe("failed");
      expect(end.problem).toBe("newer-version");
    },
  );

  // protects=check_mind_yourself, check_this_note, report_check (when upgraded mid-check), and check_mind on a newer-version Note all return the plain newerVersionEdit refusal instead of "Something went wrong", and report problem "newer-version" to the User for the conversation's own Note; fails_when=check write Tools fall through to agents.problem.failed or run without checking CONTENT_SCHEMA_VERSION
  it("check_mind_yourself refuses with newerVersionEdit and reports problem newer-version with switch off", async () => {
    const expectedRefusal = translate("en", "error.mind.newerVersionEdit");
    const genericFailure = translate("en", "agents.problem.failed");
    let refusedText = "";
    const env = await setupEnv(async (agent, request) => {
      const mindId = request.prompt.match(/mindId:\s*([0-9a-f-]+)/)?.[1] ?? "";
      refusedText = refusal(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      return { kind: "finished", reply: "" };
    });
    await env.addReadyDoc();
    const mind = await env.core.createMind({ title: "Future Check", folderId: env.folder.id });
    const client = await connectToMind(env.core, mind.id);
    await writeMind(client, [note("The harbour opened in 1924.")]);
    await client.settled();
    client.doc.destroy();
    await markNewerVersion(env.core, mind.id);

    const end = await env.waitEnd(
      await env.core.askInNote({
        mindId: mind.id,
        pairingId: env.pairing.id,
        words: "Check this note.",
      }),
    );

    expect(refusedText).toBe(expectedRefusal);
    expect(refusedText).not.toBe(genericFailure);
    expect(end.state).toBe("failed");
    expect(end.problem).toBe("newer-version");
  });

  it("check_this_note refuses with newerVersionEdit and reports problem newer-version with switch off", async () => {
    const expectedRefusal = translate("en", "error.mind.newerVersionEdit");
    const genericFailure = translate("en", "agents.problem.failed");
    let refusedText = "";
    const env = await setupEnv(async (agent) => {
      refusedText = refusal(await agent.callTool({ name: "check_this_note", arguments: {} }));
      return { kind: "finished", reply: "" };
    });
    await env.addReadyDoc();
    const mind = await env.core.createMind({ title: "Future This Note", folderId: env.folder.id });
    const client = await connectToMind(env.core, mind.id);
    await writeMind(client, [note("The harbour opened in 1924.")]);
    await client.settled();
    client.doc.destroy();
    await markNewerVersion(env.core, mind.id);

    const end = await env.waitEnd(
      await env.core.askInNote({
        mindId: mind.id,
        pairingId: env.pairing.id,
        words: "Check this note.",
      }),
    );

    expect(refusedText).toBe(expectedRefusal);
    expect(refusedText).not.toBe(genericFailure);
    expect(end.state).toBe("failed");
    expect(end.problem).toBe("newer-version");
  });

  it("report_check refuses with newerVersionEdit when the Note is upgraded mid-check with switch off", async () => {
    const expectedRefusal = translate("en", "error.mind.newerVersionEdit");
    const genericFailure = translate("en", "agents.problem.failed");
    let refusedText = "";
    let coreRef: Core | null = null;
    const env = await setupEnv(async (agent, request) => {
      const mindId = request.prompt.match(/mindId:\s*([0-9a-f-]+)/)?.[1] ?? "";
      const drawn = structured<{ task?: string; sentences?: { n: number }[] }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      if (!drawn.task || !drawn.sentences?.length) {
        throw new Error("Expected check_mind_yourself to return a task.");
      }
      if (coreRef) await markNewerVersion(coreRef, mindId);
      refusedText = refusal(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: drawn.task,
            results: [
              { n: drawn.sentences[0]?.n ?? 1, verdict: "not found", reason: "No source." },
            ],
          },
        }),
      );
      return { kind: "finished", reply: "" };
    });
    coreRef = env.core;
    await env.addReadyDoc();
    const mind = await env.core.createMind({
      title: "Upgraded Mid-Check",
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
    expect(refusedText).not.toBe(genericFailure);
    expect(end.state).toBe("failed");
    expect(end.problem).toBe("newer-version");
  });

  it("check_mind refuses with newerVersionEdit on another AI-owned Note without failing the host Note as newer-version", async () => {
    const expectedRefusal = translate("en", "error.mind.newerVersionEdit");
    const genericFailure = translate("en", "agents.problem.failed");
    let refusedText = "";
    let coreRef: Core | null = null;
    const env = await setupEnv(async (agent) => {
      const created = structured<{ mindId: string }>(
        await agent.callTool({
          name: "create_mind",
          arguments: {
            title: "AI Future Note",
            markdown: "The harbour opened in 1924.",
            folderId: env.folder.id,
          },
        }),
      );
      if (coreRef) await markNewerVersion(coreRef, created.mindId);
      refusedText = refusal(
        await agent.callTool({ name: "check_mind", arguments: { mindId: created.mindId } }),
      );
      return { kind: "finished", reply: "Could not check." };
    });
    coreRef = env.core;
    await env.addReadyDoc();
    const hostMind = await env.core.createMind({ title: "Host", folderId: env.folder.id });
    const end = await env.waitEnd(
      await env.core.askInNote({
        mindId: hostMind.id,
        pairingId: env.pairing.id,
        words: "Create and check a note.",
      }),
    );

    expect(refusedText).toBe(expectedRefusal);
    expect(refusedText).not.toBe(genericFailure);
    expect(end.problem).not.toBe("newer-version");
  });

  // protects=start_writing with --conversation-files on refuses a newer-version Note with error.mind.newerVersionEdit and ends the turn with problem newer-version; fails_when=start_writing drops the refusal or ends with generic failure
  it("start_writing refuses with newerVersionEdit and reports problem newer-version with switch on", async () => {
    const expectedRefusal = translate("en", "error.mind.newerVersionEdit");
    const genericFailure = translate("en", "agents.problem.failed");
    let refusedText = "";
    const env = await setupEnv(
      async (agent, request) => {
        const mindId = request.prompt.match(/mindId:\s*([0-9a-f-]+)/)?.[1] ?? "";
        const read = structured<{ version: string }>(
          await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
        );
        refusedText = refusal(
          await agent.callTool({
            name: "start_writing",
            arguments: { mindId, paragraph: "¶1+", version: read.version },
          }),
        );
        return { kind: "finished", reply: "" };
      },
      { conversationFiles: true, language: "en" },
    );

    const mind = await env.core.createMind({ title: "Future Stream", folderId: env.folder.id });
    const client = await connectToMind(env.core, mind.id);
    await writeMind(client, [note("Written by a newer IncarnaMind.")]);
    await client.settled();
    client.doc.destroy();
    await markNewerVersion(env.core, mind.id);

    const end = await env.waitEnd(
      await env.core.askInNote({
        mindId: mind.id,
        pairingId: env.pairing.id,
        words: "Stream a paragraph.",
      }),
    );

    expect(refusedText).toBe(expectedRefusal);
    expect(refusedText).not.toBe(genericFailure);
    expect(end.state).toBe("failed");
    expect(end.problem).toBe("newer-version");
  });

  // protects=report_check's upfront newer-version check refuses even when results is empty (a call that never reaches content.edit during landing); fails_when=access.ts:14692 upfront check is removed
  it("report_check refuses upfront with newerVersionEdit on empty results when upgraded mid-check", async () => {
    const expectedRefusal = translate("en", "error.mind.newerVersionEdit");
    const genericFailure = translate("en", "agents.problem.failed");
    let refusedText = "";
    let coreRef: Core | null = null;
    const env = await setupEnv(async (agent, request) => {
      const mindId = request.prompt.match(/mindId:\s*([0-9a-f-]+)/)?.[1] ?? "";
      const drawn = structured<{ task?: string; sentences?: { n: number }[] }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      if (!drawn.task || !drawn.sentences?.length) {
        throw new Error("Expected check_mind_yourself to return a task.");
      }
      if (coreRef) await markNewerVersion(coreRef, mindId);
      refusedText = refusal(
        await agent.callTool({
          name: "report_check",
          arguments: { mindId, task: drawn.task, results: [] },
        }),
      );
      return { kind: "finished", reply: "" };
    });
    coreRef = env.core;
    await env.addReadyDoc();
    const mind = await env.core.createMind({
      title: "Upgraded Empty Report",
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
    expect(refusedText).not.toBe(genericFailure);
    expect(end.state).toBe("failed");
    expect(end.problem).toBe("newer-version");
  });

  // protects=when a Note becomes newer-version after page 1's marks have already landed in report_check, the report succeeds with its landed marks kept and gives the AI error.mind.newerVersionEdit as the next-page draw error instead of turning the report into a refusal or returning nextDrawFailed; fails_when=next-page draw rethrows MindReadOnlyError or falls through to nextDrawFailed
  it("report_check keeps landed marks and returns newerVersionEdit as the next-page draw error when upgraded between landing and next draw", async () => {
    const expectedRefusal = translate("en", "error.mind.newerVersionEdit");
    const nextDrawFailed = translate("en", "agents.check.nextDrawFailed");
    const reported: { value: { marked?: number; next?: string | null } | null } = { value: null };
    let firstPageCount = 0;
    let coreRef: Core | null = null;
    let newerUpdate: Uint8Array | null = null;

    const env = await setupEnv(async (agent, request) => {
      const mindId = request.prompt.match(/mindId:\s*([0-9a-f-]+)/)?.[1] ?? "";
      const drawn = structured<{ task?: string; sentences?: { n: number }[]; left?: number }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      if (!drawn.task || !drawn.sentences?.length || !drawn.left) {
        throw new Error(
          `Expected multi-page check task (got sentences=${drawn.sentences?.length ?? 0}, left=${drawn.left ?? 0}).`,
        );
      }
      firstPageCount = drawn.sentences.length;
      // Upgrade the Note right after landJudged commits both its marks (1st update) and check settings (2nd update), before drawShared runs for page 2.
      let mindUpdates = 0;
      const off = coreRef?.on("mind.update", (event) => {
        if (event.mindId === mindId && newerUpdate) {
          mindUpdates += 1;
          if (mindUpdates === 2) {
            off?.();
            void coreRef?.applyMindUpdate(mindId, newerUpdate);
          }
        }
      });
      reported.value = structured<{ marked?: number; next?: string | null }>(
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
      return { kind: "finished", reply: "Reported first page." };
    });
    coreRef = env.core;
    await env.addReadyDoc();
    const mind = await env.core.createMind({ title: "Two-Page Check", folderId: env.folder.id });
    const client = await connectToMind(env.core, mind.id);
    const filler = "Cargo tonnage verified at berth seven during the winter ledger audit. ".repeat(
      7,
    );
    await writeMind(
      client,
      Array.from({ length: 30 }, (_, index) =>
        note(`Entry ${index + 1}: The harbour opened in ${1920 + index}. ${filler}`),
      ),
    );
    await client.settled();
    client.doc.destroy();
    newerUpdate = await buildNewerVersionUpdate(env.core, mind.id);

    const end = await env.waitEnd(
      await env.core.askInNote({
        mindId: mind.id,
        pairingId: env.pairing.id,
        words: "Check this note.",
      }),
    );

    expect(end.state).toBe("landed");
    expect(reported.value?.marked).toBe(firstPageCount);
    expect(reported.value?.next).toContain(expectedRefusal);
    expect(reported.value?.next).not.toContain(nextDrawFailed);
    // Page 1's marks actually stayed persisted in the Note.
    const verifyClient = await connectToMind(env.core, mind.id);
    await verifyClient.settled();
    const landedMarks = markedSentences(verifyClient.blocks).filter(
      (each) => each.check.state === "unsupported" && each.check.unsupported?.word === "not-found",
    );
    verifyClient.doc.destroy();
    expect(landedMarks.length).toBe(firstPageCount);
  });

  // protects=current-version Notes still work normally across check_mind_yourself, report_check, check_this_note, and check_mind; fails_when=assertEditableBlocks blocks a current CONTENT_SCHEMA_VERSION Note
  it("current-version Note control succeeds across check_mind_yourself, report_check, check_this_note, and check_mind", async () => {
    let drawnCount = 0;
    let markedCount = 0;
    let checkThisStatus = "";
    let checkMindStatus = "";
    let runCount = 0;
    const env = await setupEnv(async (agent, request) => {
      runCount += 1;
      // check_this_note starts a nested own-check run on the same adapter; let it finish cleanly.
      if (runCount > 1) return { kind: "finished", reply: "" };
      const mindId = request.prompt.match(/mindId:\s*([0-9a-f-]+)/)?.[1] ?? "";
      const drawn = structured<{ task?: string; sentences?: { n: number }[] }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      drawnCount = drawn.sentences?.length ?? 0;
      const reported = structured<{ marked?: number }>(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: drawn.task ?? "",
            results: (drawn.sentences ?? []).map((each) => ({
              n: each.n,
              verdict: "not found",
              reason: "No source.",
            })),
          },
        }),
      );
      markedCount = reported.marked ?? 0;
      const thisNote = structured<{ status?: string }>(
        await agent.callTool({ name: "check_this_note", arguments: {} }),
      );
      checkThisStatus = thisNote.status ?? "";
      const created = structured<{ mindId: string }>(
        await agent.callTool({
          name: "create_mind",
          arguments: {
            title: "AI Current Note",
            markdown: "The harbour opened in 1924.",
            folderId: env.folder.id,
          },
        }),
      );
      const checked = structured<{ status?: string }>(
        await agent.callTool({ name: "check_mind", arguments: { mindId: created.mindId } }),
      );
      checkMindStatus = checked.status ?? "";
      return { kind: "finished", reply: "Checked." };
    });
    await env.addReadyDoc();
    const mind = await env.core.createMind({ title: "Current Check", folderId: env.folder.id });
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

    expect(end.state).toBe("landed");
    expect(end.problem).toBeNull();
    expect(drawnCount).toBe(1);
    expect(markedCount).toBe(1);
    expect(checkThisStatus).not.toBe("");
    expect(checkMindStatus).not.toBe("");
  });
});
