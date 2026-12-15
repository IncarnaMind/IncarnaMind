/**
 * Core tests for #4392 (comment 7721752877 box 2):
 * Every Note-writing Tool (`propose_changes`, `start_writing`, `check_mind`,
 * `check_mind_yourself`, and `report_check`) called on a Note whose content came from a newer
 * IncarnaMind (`CONTENT_SCHEMA_VERSION + 1`) refuses with the plain read-only refusal in EN and
 * zh-CN (never `"Something went wrong in IncarnaMind. Try again."`), records `writeProblem:
 * "newer-version"`, and ends the conversation turn with `problem: "newer-version"` so the User
 * sees why nothing was written — with `--conversation-files` both off (default `main`) and on.
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import type { Core } from "../../src/core";
import type { OwnAiRunner } from "../../src/core/adapters";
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
});
