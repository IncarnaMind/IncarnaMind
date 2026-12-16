/**
 * Failing-first verification for the ten switch-on `#4392` live reply-stream writing boxes
 * (issues/4392#issuecomment-7728827493 and #issuecomment-7728332693).
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import type { Core } from "../../src/core";
import type { OwnAiClient, OwnAiRunner } from "../../src/core/adapters";
import {
  ALL_SHARED_ID,
  CONTENT_SCHEMA_VERSION,
  CONTENT_SCHEMA_VERSION_KEY,
  MIND_SETTINGS_FIELD,
  type NoteRequestStart,
  type NoteTurnEvent,
} from "../../src/core/api";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import {
  failureProblemText,
  landedLineWords,
} from "../../src/renderer/src/components/noteAsk/noteAskProblemText";
import { sendsAgain } from "../../src/renderer/src/components/noteAsk/sendsAgain";
import { translate } from "../../src/shared/i18n";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createSourceFolder } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, readMind, writeMind } from "../helpers/minds";

interface Agent {
  callTool(params: { name: string; arguments: Record<string, unknown> }): Promise<unknown>;
  close?(): Promise<void>;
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

const refusal = (result: unknown): string => {
  const { isError, content } = result as { isError?: boolean; content?: { text?: string }[] };
  expect(isError).toBe(true);
  return content?.[0]?.text ?? "";
};

const gate = () => {
  let reach = () => {};
  let release = () => {};
  const at = new Promise<void>((resolve) => {
    reach = resolve;
  });
  const shut = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { at, shut, reached: () => reach(), open: () => release() };
};

async function readNoteLines(core: Core, mindId: string): Promise<string[]> {
  const client = await connectToMind(core, mindId);
  await client.settled();
  const lines: string[] = [];
  readMind(client).forEach((child) => {
    lines.push(child.textContent);
  });
  client.doc.destroy();
  return lines;
}

async function setupEnv(
  act: (agent: Agent, request: RunRequest) => Promise<RunEnd>,
  options: {
    client?: OwnAiClient;
    propose?: boolean;
    beforeCall?: (tool: string, summary: string) => Promise<void> | void;
  } = {},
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
  const store = createConversationFilesStore({
    folderOf: folderFor,
    conversationsRoot: () => conversationsDir,
  });
  const { core } = await startAgentsCore(
    checkingModel({}, []),
    {
      ownAi: adapter,
      conversationFiles: true,
      conversationFilesStore: store,
      ...(options.beforeCall && { agents: { beforeCall: options.beforeCall } }),
    },
    { modelSetUp: false },
  );
  onTestFinished(async () => {
    await core.close();
  });

  const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
  await core.setAgentsEnabled(true);
  const client = options.client ?? "antigravity";
  const connected = await core.connectAgent({
    name: client === "claude-code" ? "Claude Code" : "Antigravity",
    client,
    folderIds: [ALL_SHARED_ID],
    propose: options.propose ?? true,
  });
  core.on("consent.requested", (req) => {
    void core.respondToConsent(req.requestId, true);
  });
  const turns: NoteTurnEvent[] = [];
  core.on("agents.noteTurn", (event) => turns.push(event));

  const waitTurn = (turnId: string, timeoutMs = 15_000): Promise<NoteTurnEvent> =>
    new Promise((resolve, reject) => {
      const existing = turns.find(
        (each) =>
          each.turnId === turnId &&
          (each.state === "landed" || each.state === "failed" || each.state === "stopped"),
      );
      if (existing) {
        resolve(existing);
        return;
      }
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

  const waitEnd = (start: NoteRequestStart, timeoutMs = 15_000): Promise<NoteTurnEvent> => {
    if (start.kind !== "started" && start.kind !== "sent") {
      throw new Error(`Expected started/sent, got ${start.kind}`);
    }
    return waitTurn(start.turnId, timeoutMs);
  };

  return { core: core as Core, folder, pairing: connected.pairing, turns, waitEnd, waitTurn };
}

describe("Live reply-stream writing ten review boxes (#4392)", { timeout: 60_000 }, () => {
  // protects=Box 1 (#4392): when a writing fails on a read-only or newer-version Note and the AI makes no further Tool call so it never learns of the failure, closing words claiming the writing happened ("Done.") are not shown beside the failure line; fails_when=uninformed "Done." stays in end.reply
  it("Box 1: drops uninformed closing Done. on read-only and newer-version Notes when no Tool call followed", async () => {
    // 1a. Read-only pairing switched mid-stream, no Tool call after, AI closes with "Done."
    const midRo = gate();
    const switchedRo = gate();
    const envRo = await setupEnv(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const read = structured<{ version: string }>(
        await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
      );
      structured(
        await agent.callTool({
          name: "start_writing",
          arguments: { mindId, paragraph: "¶1+", version: read.version },
        }),
      );
      request.progress?.({ kind: "said", text: "Unplaced read-only body." });
      midRo.reached();
      await switchedRo.shut;
      return { kind: "finished", reply: "Done." };
    });
    const mindRo = await envRo.core.createMind({
      title: "Read-only Done",
      folderId: envRo.folder.id,
    });
    const clientRo = await connectToMind(envRo.core, mindRo.id);
    await writeMind(clientRo, [note("Seed line.")]);
    await clientRo.settled();
    const startRo = await envRo.core.askInNote({
      mindId: mindRo.id,
      pairingId: envRo.pairing.id,
      words: "Add notes",
    });
    await midRo.at;
    await envRo.core.updateAgent(envRo.pairing.id, { propose: false });
    switchedRo.open();
    const endRo = await envRo.waitEnd(startRo);
    clientRo.doc.destroy();

    expect(endRo.state).toBe("failed");
    expect(endRo.problem).toBe("read-only");
    expect(endRo.reply).toBe("");

    // 1b. Newer-version Note with no Tool call between the unplaced writing and "Done."
    const midNewer = gate();
    const bumpedNewer = gate();
    const envNewer = await setupEnv(
      async (agent, request) => {
        const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
        request.progress?.({ kind: "said", text: "Checked the files first." });
        const read = structured<{ version: string }>(
          await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
        );
        structured(
          await agent.callTool({
            name: "start_writing",
            arguments: { mindId, paragraph: "¶1+", version: read.version },
          }),
        );
        request.progress?.({ kind: "said", text: "Unplaced newer-version body." });
        midNewer.reached();
        await bumpedNewer.shut;
        return { kind: "finished", reply: "Done." };
      },
      { client: "claude-code" },
    );
    const mindNewer = await envNewer.core.createMind({
      title: "Newer-version Done",
      folderId: envNewer.folder.id,
    });
    const clientNewer = await connectToMind(envNewer.core, mindNewer.id);
    await writeMind(clientNewer, [note("Seed line.")]);
    await clientNewer.settled();
    const startNewer = await envNewer.core.askInNote({
      mindId: mindNewer.id,
      pairingId: envNewer.pairing.id,
      words: "Add notes",
    });
    await midNewer.at;
    clientNewer.doc.transact(() => {
      clientNewer.doc
        .getMap(MIND_SETTINGS_FIELD)
        .set(CONTENT_SCHEMA_VERSION_KEY, CONTENT_SCHEMA_VERSION + 1);
    });
    await clientNewer.settled();
    bumpedNewer.open();
    const endNewer = await envNewer.waitEnd(startNewer);
    clientNewer.doc.destroy();

    expect(endNewer.state).toBe("failed");
    expect(endNewer.reply).toBe("Checked the files first.");
    expect(endNewer.reply).not.toContain("Done.");
  });

  // protects=Box 2 (#4392): a Note from a newer IncarnaMind ends with problem "newer-version" (not retried) and tells the User in EN and zh-CN that a newer IncarnaMind wrote this Note and to update the app; fails_when=User sees generic failed/Try again
  it("Box 2: tells the User a newer IncarnaMind wrote the Note and to update (EN and zh-CN, no Try again)", async () => {
    const mid = gate();
    const bumped = gate();
    const env = await setupEnv(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const read = structured<{ version: string }>(
        await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
      );
      structured(
        await agent.callTool({
          name: "start_writing",
          arguments: { mindId, paragraph: "¶1+", version: read.version },
        }),
      );
      request.progress?.({ kind: "said", text: "Draft for newer-version note." });
      mid.reached();
      await bumped.shut;
      return { kind: "finished", reply: "Draft for newer-version note." };
    });

    const mind = await env.core.createMind({ title: "Newer Note", folderId: env.folder.id });
    const client = await connectToMind(env.core, mind.id);
    await writeMind(client, [note("Original line.")]);
    await client.settled();

    const start = await env.core.askInNote({
      mindId: mind.id,
      pairingId: env.pairing.id,
      words: "Add a line",
    });
    await mid.at;
    client.doc.transact(() => {
      client.doc
        .getMap(MIND_SETTINGS_FIELD)
        .set(CONTENT_SCHEMA_VERSION_KEY, CONTENT_SCHEMA_VERSION + 1);
    });
    await client.settled();
    bumped.open();
    const end = await env.waitEnd(start);
    client.doc.destroy();

    expect(end.state).toBe("failed");
    expect(end.problem).toBe("newer-version");
    expect(sendsAgain(end.problem)).toBe(false);

    const enProblem = failureProblemText((key, params) => translate("en", key, params), "en", {
      problem: end.problem,
      agent: "Antigravity",
      versions: null,
    });
    const zhProblem = failureProblemText(
      (key, params) => translate("zh-CN", key, params),
      "zh-CN",
      { problem: end.problem, agent: "Antigravity", versions: null },
    );
    expect(enProblem).toMatch(/newer IncarnaMind/i);
    expect(enProblem).toMatch(/update/i);
    expect(enProblem).not.toMatch(/Something went wrong/i);
    expect(zhProblem).toMatch(/较新版本的 IncarnaMind/);
    expect(zhProblem).toMatch(/更新/);

    // Direct start_writing refusal on an already newer-version Note also reports newer-version.
    const envDirect = await setupEnv(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      refusal(
        await agent.callTool({
          name: "start_writing",
          arguments: { mindId, paragraph: "¶0+" },
        }),
      );
      return { kind: "finished", reply: "Cannot edit this note." };
    });
    const newerMind = await envDirect.core.createMind({
      title: "Already Newer",
      folderId: envDirect.folder.id,
    });
    const newerClient = await connectToMind(envDirect.core, newerMind.id);
    newerClient.doc.transact(() => {
      newerClient.doc
        .getMap(MIND_SETTINGS_FIELD)
        .set(CONTENT_SCHEMA_VERSION_KEY, CONTENT_SCHEMA_VERSION + 1);
    });
    await newerClient.settled();
    const directEnd = await envDirect.waitEnd(
      await envDirect.core.askInNote({
        mindId: newerMind.id,
        pairingId: envDirect.pairing.id,
        words: "Write here",
      }),
    );
    newerClient.doc.destroy();
    expect(directEnd.state).toBe("failed");
    expect(directEnd.problem).toBe("newer-version");
  });

  // protects=Box 3 (#4392): a writing kept in the reply (Note changed or too long) ends as landed with problem "writing-in-reply" and localized EN/zh-CN line saying the text was not placed in the Note; fails_when=problem is null or line omits that nothing was placed
  it("Box 3: a writing kept in the reply ends as done and its request line says it was not placed in the Note", async () => {
    const mid = gate();
    const edited = gate();
    const env = await setupEnv(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const read = structured<{ version: string }>(
        await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
      );
      structured(
        await agent.callTool({
          name: "start_writing",
          arguments: { mindId, paragraph: "¶1+", version: read.version },
        }),
      );
      request.progress?.({ kind: "said", text: "Draft kept in reply." });
      mid.reached();
      await edited.shut;
      return { kind: "finished", reply: "Draft kept in reply." };
    });

    const mind = await env.core.createMind({ title: "Clashing Note", folderId: env.folder.id });
    const client = await connectToMind(env.core, mind.id);
    await writeMind(client, [note("Initial line.")]);
    await client.settled();

    const start = await env.core.askInNote({
      mindId: mind.id,
      pairingId: env.pairing.id,
      words: "Add summary",
    });
    await mid.at;
    await writeMind(client, [note("User edited line.")]);
    await client.settled();
    edited.open();

    const end = await env.waitEnd(start);
    client.doc.destroy();

    expect(end.state).toBe("landed");
    expect(end.applied).toEqual([]);
    expect(end.problem).toBe("writing-in-reply");
    expect(sendsAgain(end.problem)).toBe(false);

    const enLine = landedLineWords(
      (key, params) => translate("en", key, params),
      { problem: end.problem, agent: "Antigravity", reply: end.reply },
      null,
      (s) => s,
    );
    const zhLine = landedLineWords(
      (key, params) => translate("zh-CN", key, params),
      { problem: end.problem, agent: "Antigravity", reply: end.reply },
      null,
      (s) => s,
    );
    expect(enLine).toMatch(/note/i);
    expect(enLine).toMatch(/reply/i);
    expect(zhLine).toMatch(/笔记/);
    expect(zhLine).toMatch(/回复/);
  });

  // protects=Box 4 (#4392): with no Tool call after a clashing writing, the whole stream stays intact once in the copy text under the notice (including genuine last lines like "Updated." or "已完成。") and the reply never repeats closing words; fails_when=closing words repeat in the reply or the copy text drops its last line
  it("Box 4: shows the full clashing stream once in the copy text without repeating closing words in the reply", async () => {
    const countOf = (haystack: string, needle: string) =>
      needle === "" ? 0 : haystack.split(needle).length - 1;
    const cases: {
      name: string;
      lang: "en" | "zh-CN";
      said: string[];
      finalReply: string;
      expectedCopy: string;
      closingToken: string;
      expectedClosingCount: number;
    }[] = [
      {
        name: "Done. appended in same stream paragraph",
        lang: "en",
        said: ["Harbour traffic rose 14% in Q2.", "Harbour traffic rose 14% in Q2.\n\nDone."],
        finalReply: "Harbour traffic rose 14% in Q2.\n\nDone.",
        expectedCopy: "Harbour traffic rose 14% in Q2.\n\nDone.",
        closingToken: "Done.",
        expectedClosingCount: 1,
      },
      {
        name: "Done. sent as separate said message without Tool call",
        lang: "en",
        said: ["Harbour traffic rose 14% in Q2.", "Done."],
        finalReply: "Done.",
        expectedCopy: "Harbour traffic rose 14% in Q2.\n\nDone.",
        closingToken: "Done.",
        expectedClosingCount: 1,
      },
      {
        name: "Done. in final-reply-only stream",
        lang: "en",
        said: [],
        finalReply: "Harbour traffic rose 14% in Q2.\n\nDone.",
        expectedCopy: "Harbour traffic rose 14% in Q2.\n\nDone.",
        closingToken: "Done.",
        expectedClosingCount: 1,
      },
      {
        name: "Done. only in finalReply after streamed writing",
        lang: "en",
        said: ["Harbour traffic rose 14% in Q2."],
        finalReply: "Done.",
        expectedCopy: "Harbour traffic rose 14% in Q2.",
        closingToken: "Done.",
        expectedClosingCount: 0,
      },
      {
        name: "Chinese closing in same stream",
        lang: "zh-CN",
        said: ["第二季度港口客运量增长了 14%。\n\n已完成。"],
        finalReply: "第二季度港口客运量增长了 14%。\n\n已完成。",
        expectedCopy: "第二季度港口客运量增长了 14%。\n\n已完成。",
        closingToken: "已完成。",
        expectedClosingCount: 1,
      },
      {
        name: "Genuine last paragraph kept whole",
        lang: "en",
        said: ["Harbour traffic rose 14% in Q2.\n\nRevenue rose 12% in the same period."],
        finalReply: "Harbour traffic rose 14% in Q2.\n\nRevenue rose 12% in the same period.",
        expectedCopy: "Harbour traffic rose 14% in Q2.\n\nRevenue rose 12% in the same period.",
        closingToken: "Revenue rose 12% in the same period.",
        expectedClosingCount: 1,
      },
      {
        name: "True last line Updated. kept whole",
        lang: "en",
        said: ["Status log for Berth 4.\n\nUpdated."],
        finalReply: "Status log for Berth 4.\n\nUpdated.",
        expectedCopy: "Status log for Berth 4.\n\nUpdated.",
        closingToken: "Updated.",
        expectedClosingCount: 1,
      },
      {
        name: "True last line 已完成。 kept whole",
        lang: "zh-CN",
        said: ["四号泊位进度清单。\n\n已完成。"],
        finalReply: "四号泊位进度清单。\n\n已完成。",
        expectedCopy: "四号泊位进度清单。\n\n已完成。",
        closingToken: "已完成。",
        expectedClosingCount: 1,
      },
    ];

    let activeCase = cases[0];
    let mid = gate();
    let edited = gate();
    const env = await setupEnv(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const read = structured<{ version: string }>(
        await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
      );
      structured(
        await agent.callTool({
          name: "start_writing",
          arguments: { mindId, paragraph: "¶1+", version: read.version },
        }),
      );
      for (const chunk of activeCase?.said ?? []) {
        request.progress?.({ kind: "said", text: chunk });
      }
      mid.reached();
      await edited.shut;
      return { kind: "finished", reply: activeCase?.finalReply ?? "" };
    });

    for (const tc of cases) {
      activeCase = tc;
      mid = gate();
      edited = gate();
      await env.core.updateSettings({ user: { language: tc.lang } });
      const mind = await env.core.createMind({ title: tc.name, folderId: env.folder.id });
      const client = await connectToMind(env.core, mind.id);
      await writeMind(client, [note("Initial line.")]);
      await client.settled();

      const start = await env.core.askInNote({
        mindId: mind.id,
        pairingId: env.pairing.id,
        words: "Add paragraph",
      });
      await mid.at;
      await writeMind(client, [note("User edited line.")]);
      await client.settled();
      edited.open();

      const end = await env.waitEnd(start);
      client.doc.destroy();

      const notice = translate(tc.lang, "agents.propose.replyFallbackChanged");
      expect(end.state, tc.name).toBe("landed");
      expect(end.reply, tc.name).toBe(`${notice}\n\n${tc.expectedCopy}`);
      expect(countOf(end.reply, tc.closingToken), tc.name).toBe(tc.expectedClosingCount);
    }
  });

  // protects=Box 5 (#4392): on a newer-version Note where the AI calls a Tool after the failed writing and then speaks, words said before the writing are preserved alongside the post-Tool words; fails_when=pre-writing prose is overwritten and dropped
  it("Box 5: keeps words said before a failed newer-version writing when the AI calls a Tool and speaks afterward", async () => {
    const mid = gate();
    const bumped = gate();
    const env = await setupEnv(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      request.progress?.({ kind: "said", text: "Checked the harbour log first." });
      const read = structured<{ version: string }>(
        await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
      );
      structured(
        await agent.callTool({
          name: "start_writing",
          arguments: { mindId, paragraph: "¶1+", version: read.version },
        }),
      );
      request.progress?.({ kind: "said", text: "Unplaced draft paragraph." });
      mid.reached();
      await bumped.shut;
      refusal(await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }));
      const explanation = "I couldn't save the draft because a newer IncarnaMind wrote this note.";
      request.progress?.({ kind: "said", text: explanation });
      return { kind: "finished", reply: explanation };
    });

    const mind = await env.core.createMind({ title: "Newer with Tool", folderId: env.folder.id });
    const client = await connectToMind(env.core, mind.id);
    await writeMind(client, [note("Original line.")]);
    await client.settled();

    const start = await env.core.askInNote({
      mindId: mind.id,
      pairingId: env.pairing.id,
      words: "Update the note",
    });
    await mid.at;
    client.doc.transact(() => {
      client.doc
        .getMap(MIND_SETTINGS_FIELD)
        .set(CONTENT_SCHEMA_VERSION_KEY, CONTENT_SCHEMA_VERSION + 1);
    });
    await client.settled();
    bumped.open();

    const end = await env.waitEnd(start);
    client.doc.destroy();

    expect(end.state).toBe("failed");
    expect(end.reply).toContain("Checked the harbour log first.");
    expect(end.reply).toContain(
      "I couldn't save the draft because a newer IncarnaMind wrote this note.",
    );
    expect(end.reply).not.toContain("Unplaced draft paragraph.");
  });

  // protects=Box 6 (#4392): Stop after a writing has landed keeps both the words spoken before the writing and the words spoken after it; fails_when=pre-writing prose is dropped on Stop
  it("Box 6: Stop after a writing has landed keeps both words before and words after it", async () => {
    const afterPost = gate();
    const stopped = gate();
    const env = await setupEnv(
      async (agent, request) => {
        const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
        request.progress?.({ kind: "said", text: "Starting with the harbour overview." });
        structured(
          await agent.callTool({
            name: "start_writing",
            arguments: { mindId, paragraph: "¶0+" },
          }),
        );
        request.progress?.({ kind: "said", text: "Landed harbour overview paragraph." });
        structured(await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }));
        request.progress?.({ kind: "said", text: "Moving on to check the second table." });
        afterPost.reached();
        await stopped.shut;
        return { kind: "failed", reason: "other" };
      },
      { client: "claude-code" },
    );

    const mind = await env.core.createMind({
      title: "Stop after landed",
      folderId: env.folder.id,
    });
    const start = await env.core.askInNote({
      mindId: mind.id,
      pairingId: env.pairing.id,
      words: "Write overview then check table",
    });
    await afterPost.at;
    if (start.kind === "started") await env.core.stopInNote(start.conversationId);
    stopped.open();

    const end = await env.waitEnd(start);
    expect(end.state).toBe("stopped");
    expect(end.applied.length).toBeGreaterThan(0);
    expect(end.reply).toBe(
      "Starting with the harbour overview.\n\nMoving on to check the second table.",
    );
    expect(end.reply).not.toContain("Landed harbour overview paragraph.");
  });

  // protects=Box 7 (#4392): the refusal on the next Tool call carrying "previous writing was not placed" states that this Tool call did not run and to call it again; fails_when=AI is not told the Tool call did not run
  it("Box 7: tells the AI that the Tool call carrying the unplaced-writing notice did not run", async () => {
    const mid = gate();
    const edited = gate();
    let toolRefusalEn = "";
    const env = await setupEnv(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const read = structured<{ version: string }>(
        await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
      );
      structured(
        await agent.callTool({
          name: "start_writing",
          arguments: { mindId, paragraph: "¶1+", version: read.version },
        }),
      );
      request.progress?.({ kind: "said", text: "Draft that clashes." });
      mid.reached();
      await edited.shut;
      toolRefusalEn = refusal(
        await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
      );
      return { kind: "finished", reply: "Noted." };
    });

    const mind = await env.core.createMind({ title: "Tool not run", folderId: env.folder.id });
    const client = await connectToMind(env.core, mind.id);
    await writeMind(client, [note("Seed line.")]);
    await client.settled();

    const start = await env.core.askInNote({
      mindId: mind.id,
      pairingId: env.pairing.id,
      words: "Write and read",
    });
    await mid.at;
    await writeMind(client, [note("Edited seed line.")]);
    await client.settled();
    edited.open();
    await env.waitEnd(start);
    client.doc.destroy();

    expect(toolRefusalEn).toMatch(/not placed/i);
    expect(toolRefusalEn).toMatch(/read_mind/);
    expect(toolRefusalEn).toMatch(/did not run|was not run/i);
    expect(toolRefusalEn).toMatch(/call it again/i);

    const zhMsg = translate("zh-CN", "agents.propose.previousWritingNotPlaced", {
      reason: "测试原因。",
      tool: "read_mind",
    });
    expect(zhMsg).toContain("read_mind");
    expect(zhMsg).toMatch(/没有执行|未执行/);
    expect(zhMsg).toMatch(/重新调用/);
  });

  // protects=Box 8 (#4392): calling a Tool the conversation does not offer (such as withheld list_minds or an unknown tool) ends the active writing so words after it stay in the reply instead of entering the Note; fails_when=words after an unoffered Tool call land in the Note
  it("Box 8: a Tool the conversation does not offer ends the active writing so later words stay in the reply", async () => {
    for (const unofferedTool of ["list_minds", "nonexistent_tool"] as const) {
      const env = await setupEnv(async (agent, request) => {
        const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
        structured(
          await agent.callTool({
            name: "start_writing",
            arguments: { mindId, paragraph: "¶0+" },
          }),
        );
        request.progress?.({ kind: "said", text: "Only this paragraph belongs in the note." });
        try {
          await agent.callTool({ name: unofferedTool, arguments: {} });
        } catch {
          // Unknown tools return an MCP protocol error; withheld tools return isError: true.
        }
        const replyAfter = "Reply words spoken after the unoffered tool.";
        request.progress?.({ kind: "said", text: replyAfter });
        return { kind: "finished", reply: replyAfter };
      });

      const mind = await env.core.createMind({
        title: `Unoffered ${unofferedTool}`,
        folderId: env.folder.id,
      });
      const end = await env.waitEnd(
        await env.core.askInNote({
          mindId: mind.id,
          pairingId: env.pairing.id,
          words: "Write then list",
        }),
      );
      const lines = await readNoteLines(env.core, mind.id);
      expect(end.state, unofferedTool).toBe("landed");
      expect(lines, unofferedTool).toEqual(["Only this paragraph belongs in the note."]);
      expect(end.reply, unofferedTool).toBe("Reply words spoken after the unoffered tool.");
    }
  });

  // protects=Box 9 (#4392): waiting for pending landings when a run throws without Stop has an upper bound so a stuck landing cannot hang the ending; fails_when=a never-resolving landing hangs run cleanup indefinitely
  it("Box 9: bounds waiting for pending landings when a run throws without Stop", async () => {
    const midWrite = gate();
    const landingEntered = gate();
    const releaseStuckLanding = gate();
    const secondQueued = gate();
    let secondTurnId = "";

    const env = await setupEnv(
      async (agent, request) => {
        const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
        request.own?.meanwhile?.(
          (id) => {
            secondTurnId = id;
            secondQueued.reached();
          },
          () => false,
        );
        structured(
          await agent.callTool({
            name: "start_writing",
            arguments: { mindId, paragraph: "¶0+" },
          }),
        );
        request.progress?.({ kind: "said", text: "Stuck landing text." });
        midWrite.reached();
        await secondQueued.at;
        request.progress?.({
          kind: "answered",
          end: { kind: "finished", reply: "Stuck landing text." },
        });
        await landingEntered.at;
        request.progress?.({ kind: "taken", id: secondTurnId });
        throw new Error("Runner crashed while first landing is stuck");
      },
      {
        client: "claude-code",
        beforeCall: async (tool) => {
          if (tool === "propose_changes") {
            landingEntered.reached();
            await releaseStuckLanding.shut;
          }
        },
      },
    );

    const mind = await env.core.createMind({
      title: "Stuck landing bound",
      folderId: env.folder.id,
    });
    const first = await env.core.askInNote({
      mindId: mind.id,
      pairingId: env.pairing.id,
      words: "Write first",
    });
    if (first.kind !== "started") throw new Error("First request did not start");
    await midWrite.at;
    const second = await env.core.askInNote({
      mindId: mind.id,
      pairingId: env.pairing.id,
      conversationId: first.conversationId,
      words: "Second request",
    });
    if (second.kind === "sent") {
      await env.core.sendNowInNote(second.conversationId, second.turnId);
    }

    try {
      const [end1, end2] = await Promise.all([
        env.waitEnd(first, 12_000),
        env.waitEnd(second, 12_000),
      ]);
      const notice = translate("en", "agents.propose.replyFallbackOther");
      expect(end1.state).toBe("landed");
      expect(end1.problem).toBe("writing-in-reply");
      expect(end1.applied).toEqual([]);
      expect(end1.reply).toBe(`${notice}\n\nStuck landing text.`);
      expect(end2.state).toBe("failed");
      releaseStuckLanding.open();
      await new Promise((resolve) => setTimeout(resolve, 250));
      expect(await readNoteLines(env.core, mind.id)).toEqual([]);
    } finally {
      releaseStuckLanding.open();
    }
  }, 30_000);

  // protects=Box 10 (#4392): streaming with explicit delta over growing concatenated strings stays linear across 4x size (no per-chunk full-string scan or V8 ConsString flattening); fails_when=streaming scans or emits superlinear work in text length
  it("Box 10: streaming with delta stays linear across concatenated 30,000-char vs 4x7,500-char writings", async () => {
    const unit = "Ferries carried 212,000 passengers across the harbour in May. ";
    const makeText = (length: number) =>
      `${unit.repeat(Math.ceil(length / unit.length)).slice(0, length - 1)}.`;
    const smallText = makeText(7_500);
    const largeText = makeText(30_000);
    const chunkSize = 24;

    const STRING_SCAN_METHODS = [
      "startsWith",
      "endsWith",
      "includes",
      "indexOf",
      "lastIndexOf",
      "slice",
      "substring",
      "trim",
      "trimStart",
      "trimEnd",
      "charCodeAt",
      "codePointAt",
      "charAt",
      "match",
      "matchAll",
      "replace",
      "replaceAll",
      "search",
      "split",
      "toLowerCase",
      "toUpperCase",
    ] as const;
    type StringScanMethod = (typeof STRING_SCAN_METHODS)[number];

    const measureWork = (fn: () => void): { scannedChars: number; ops: number } => {
      let scannedChars = 0;
      let ops = 0;
      const restores: (() => void)[] = [];
      const stringProto = String.prototype as unknown as Record<
        StringScanMethod,
        (this: string, ...args: unknown[]) => unknown
      >;
      for (const name of STRING_SCAN_METHODS) {
        const original = stringProto[name];
        stringProto[name] = function (this: string, ...args: unknown[]) {
          scannedChars += this.length;
          ops += 1;
          return Reflect.apply(original, this, args);
        };
        restores.push(() => {
          stringProto[name] = original;
        });
      }
      const regexProto = RegExp.prototype as unknown as Record<
        "test" | "exec",
        (this: RegExp, input: string) => unknown
      >;
      for (const name of ["test", "exec"] as const) {
        const original = regexProto[name];
        regexProto[name] = function (this: RegExp, input: string) {
          scannedChars += String(input).length;
          ops += 1;
          return Reflect.apply(original, this, [input]);
        };
        restores.push(() => {
          regexProto[name] = original;
        });
      }
      const arrayProto = Array.prototype as unknown as {
        join: (this: unknown[], separator?: string) => string;
      };
      const originalJoin = arrayProto.join;
      arrayProto.join = function (this: unknown[], separator?: string) {
        const result = Reflect.apply(
          originalJoin,
          this,
          separator === undefined ? [] : [separator],
        );
        scannedChars += result.length;
        ops += 1;
        return result;
      };
      restores.push(() => {
        arrayProto.join = originalJoin;
      });
      try {
        fn();
      } finally {
        for (let i = restores.length - 1; i >= 0; i--) restores[i]?.();
      }
      return { scannedChars, ops };
    };

    let nextRun: { target: string; count: number } = { target: smallText, count: 1 };
    let lastWork = { scannedChars: 0, ops: 0 };
    const env = await setupEnv(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const { target, count } = nextRun;
      let scannedChars = 0;
      let ops = 0;
      for (let r = 0; r < count; r++) {
        const read =
          r === 0
            ? null
            : structured<{ version: string }>(
                await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
              );
        structured(
          await agent.callTool({
            name: "start_writing",
            arguments:
              read === null
                ? { mindId, paragraph: "¶0+" }
                : { mindId, paragraph: "¶end+", version: read.version },
          }),
        );
        let acc = "";
        for (let i = 0; i < target.length; i += chunkSize) {
          const delta = target.slice(i, i + chunkSize);
          acc = `${acc}${delta}`;
          const step = { kind: "said" as const, text: acc, ...(i > 0 && { delta }) };
          const chunk = measureWork(() => {
            request.progress?.(step);
          });
          scannedChars += chunk.scannedChars;
          ops += chunk.ops;
        }
      }
      lastWork = { scannedChars, ops };
      return { kind: "finished", reply: target };
    });

    let emittedDraftChars = 0;
    env.core.on("agents.noteDraft", (event) => {
      if (event.kind !== "delta") return;
      for (const part of event.parts) {
        if (part.textDelta) emittedDraftChars += part.textDelta.length;
      }
    });

    const runSize = async (size: number, count: number) => {
      nextRun = { target: size === 7_500 ? smallText : largeText, count };
      emittedDraftChars = 0;
      const mind = await env.core.createMind({
        title: `Delta ${size}x${count}`,
        folderId: env.folder.id,
      });
      const end = await env.waitEnd(
        await env.core.askInNote({
          mindId: mind.id,
          pairingId: env.pairing.id,
          words: "Write summary",
        }),
      );
      expect(end.state).toBe("landed");
      const landedChars = (await readNoteLines(env.core, mind.id)).join("").length;
      return { ...lastWork, emittedDraftChars, landedChars };
    };

    const small = await runSize(7_500, 4);
    const large = await runSize(30_000, 1);

    expect(small.landedChars).toBe(smallText.length * 4);
    expect(large.landedChars).toBe(largeText.length);
    expect(small.emittedDraftChars).toBe(smallText.length * 4);
    expect(large.emittedDraftChars).toBe(largeText.length);
    // Counted work must stay within 1.5x (a quadratic scan over 1x30k vs 4x7.5k is ~4x).
    expect(
      large.scannedChars,
      `1x30k scanned ${large.scannedChars} chars (${large.ops} ops) vs 4x7.5k scanned ${small.scannedChars} chars (${small.ops} ops)`,
    ).toBeLessThanOrEqual(Math.max(small.scannedChars * 1.5, largeText.length));
  });

  // protects=Review 1 (#4392): when a writing clashes and is kept in the reply (fallbackReplies) and a later Tool call informs the AI, pre-writing prose stays in the reply even when the runner's final reply holds only the last part (ACP shape); fails_when=pre-writing or mid-turn prose is dropped because fallbackReplies does not set landingFailed
  it("Review 1: preserves prose before a clashing writing kept in the reply across ACP-shaped final replies", async () => {
    const notice = translate("en", "agents.propose.replyFallbackChanged");

    // 1a. User types in the Note while writing streams -> read_mind tells AI -> "Done."
    {
      const mid = gate();
      const edited = gate();
      const env = await setupEnv(async (agent, request) => {
        const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
        request.progress?.({ kind: "said", text: "Checking the harbour log first." });
        const read = structured<{ version: string }>(
          await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
        );
        structured(
          await agent.callTool({
            name: "start_writing",
            arguments: { mindId, paragraph: "¶1+", version: read.version },
          }),
        );
        request.progress?.({ kind: "said", text: "Clashing draft paragraph." });
        mid.reached();
        await edited.shut;
        refusal(await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }));
        request.progress?.({ kind: "said", text: "Done." });
        return { kind: "finished", reply: "Done." };
      });
      const mind = await env.core.createMind({ title: "Clash Tool Done", folderId: env.folder.id });
      const client = await connectToMind(env.core, mind.id);
      await writeMind(client, [note("Seed line.")]);
      await client.settled();
      const start = await env.core.askInNote({
        mindId: mind.id,
        pairingId: env.pairing.id,
        words: "Update note",
      });
      await mid.at;
      await writeMind(client, [note("User typed while streaming.")]);
      await client.settled();
      edited.open();
      const end = await env.waitEnd(start);
      client.doc.destroy();

      expect(end.state).toBe("landed");
      expect(end.problem).toBe("writing-in-reply");
      expect(end.reply).toBe(
        `Checking the harbour log first.\n\n${notice}\n\nClashing draft paragraph.\n\nDone.`,
      );
    }

    // 1b. User types in the Note while writing streams -> read_mind tells AI -> explanation typed after
    {
      const mid = gate();
      const edited = gate();
      const env = await setupEnv(async (agent, request) => {
        const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
        request.progress?.({ kind: "said", text: "Reviewed the Q2 ledger first." });
        const read = structured<{ version: string }>(
          await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
        );
        structured(
          await agent.callTool({
            name: "start_writing",
            arguments: { mindId, paragraph: "¶1+", version: read.version },
          }),
        );
        request.progress?.({ kind: "said", text: "Second clashing draft." });
        mid.reached();
        await edited.shut;
        refusal(await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }));
        const after = "I saw your edit in the note, so I kept the draft here.";
        request.progress?.({ kind: "said", text: after });
        return { kind: "finished", reply: after };
      });
      const mind = await env.core.createMind({
        title: "Clash Tool Typed After",
        folderId: env.folder.id,
      });
      const client = await connectToMind(env.core, mind.id);
      await writeMind(client, [note("Seed line.")]);
      await client.settled();
      const start = await env.core.askInNote({
        mindId: mind.id,
        pairingId: env.pairing.id,
        words: "Update note",
      });
      await mid.at;
      await writeMind(client, [note("User edited seed line.")]);
      await client.settled();
      edited.open();
      const end = await env.waitEnd(start);
      client.doc.destroy();

      expect(end.state).toBe("landed");
      expect(end.problem).toBe("writing-in-reply");
      expect(end.reply).toBe(
        `Reviewed the Q2 ledger first.\n\n${notice}\n\nSecond clashing draft.\n\nI saw your edit in the note, so I kept the draft here.`,
      );
    }

    // 1c. Own tool ends clashing writing -> words -> read_mind tells AI -> more words
    {
      const mid = gate();
      const edited = gate();
      const env = await setupEnv(
        async (agent, request) => {
          const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
          request.progress?.({ kind: "said", text: "Starting with the berth numbers." });
          const read = structured<{ version: string }>(
            await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
          );
          structured(
            await agent.callTool({
              name: "start_writing",
              arguments: { mindId, paragraph: "¶1+", version: read.version },
            }),
          );
          request.progress?.({ kind: "said", text: "Third clashing draft." });
          mid.reached();
          await edited.shut;
          request.progress?.({
            kind: "own",
            id: "own-check-1",
            state: "going",
            action: { kind: "read", value: "library/report.md" },
          });
          request.progress?.({
            kind: "own",
            id: "own-check-1",
            state: "done",
            action: { kind: "read", value: "library/report.md" },
          });
          request.progress?.({ kind: "said", text: "Checked the harbour table too." });
          refusal(await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }));
          request.progress?.({ kind: "said", text: "Noted that you edited the note." });
          return { kind: "finished", reply: "Noted that you edited the note." };
        },
        { client: "claude-code" },
      );
      const mind = await env.core.createMind({
        title: "Clash Own Then ReadMind",
        folderId: env.folder.id,
      });
      const client = await connectToMind(env.core, mind.id);
      await writeMind(client, [note("Seed line.")]);
      await client.settled();
      const start = await env.core.askInNote({
        mindId: mind.id,
        pairingId: env.pairing.id,
        words: "Update note",
      });
      await mid.at;
      await writeMind(client, [note("User edited berth line.")]);
      await client.settled();
      edited.open();
      const end = await env.waitEnd(start);
      client.doc.destroy();

      expect(end.state).toBe("landed");
      expect(end.problem).toBe("writing-in-reply");
      expect(end.reply).toBe(
        `Starting with the berth numbers.\n\n${notice}\n\nThird clashing draft.\n\nChecked the harbour table too.\n\nNoted that you edited the note.`,
      );
    }
  });

  // protects=Review 2 (#4392): when an own tool or an unoffered Tool ends a clashing writing and the AI then answers without calling one of our offered Tools, the answer stays in the reply after the notice and copy text in order once; fails_when=afterUninformedFailure drops substantive post-tool answers
  it("Review 2: keeps answers spoken after an own or unoffered Tool ends a clashing writing", async () => {
    const notice = translate("en", "agents.propose.replyFallbackChanged");
    const answer =
      "The analysis shows ferries carried 212,000 passengers, up 14% over last spring.";
    for (const kind of ["own-answer", "unoffered-answer", "own-closing"] as const) {
      const mid = gate();
      const edited = gate();
      const env = await setupEnv(
        async (agent, request) => {
          const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
          const read = structured<{ version: string }>(
            await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
          );
          structured(
            await agent.callTool({
              name: "start_writing",
              arguments: { mindId, paragraph: "¶1+", version: read.version },
            }),
          );
          request.progress?.({ kind: "said", text: "Clashing harbour summary." });
          mid.reached();
          await edited.shut;
          if (kind === "unoffered-answer") {
            try {
              await agent.callTool({ name: "list_minds", arguments: {} });
            } catch {
              // Withheld/unoffered tool refusal.
            }
          } else {
            request.progress?.({
              kind: "own",
              id: `own-${kind}`,
              state: "going",
              action: { kind: "read", value: "library/ferries.md" },
            });
            request.progress?.({
              kind: "own",
              id: `own-${kind}`,
              state: "done",
              action: { kind: "read", value: "library/ferries.md" },
            });
          }
          const spoken = kind === "own-closing" ? "Done." : answer;
          request.progress?.({ kind: "said", text: spoken });
          return { kind: "finished", reply: spoken };
        },
        { client: "claude-code" },
      );
      const mind = await env.core.createMind({
        title: `Post-tool ${kind}`,
        folderId: env.folder.id,
      });
      const client = await connectToMind(env.core, mind.id);
      await writeMind(client, [note("Seed line.")]);
      await client.settled();
      const start = await env.core.askInNote({
        mindId: mind.id,
        pairingId: env.pairing.id,
        words: "Write summary and analyze",
      });
      await mid.at;
      await writeMind(client, [note("User edited seed line.")]);
      await client.settled();
      edited.open();
      const end = await env.waitEnd(start);
      client.doc.destroy();

      const expectedAfter = kind === "own-closing" ? "Done." : answer;
      expect(end.state, kind).toBe("landed");
      expect(end.problem, kind).toBe("writing-in-reply");
      expect(end.reply, kind).toBe(`${notice}\n\nClashing harbour summary.\n\n${expectedAfter}`);
    }
  });

  // protects=Review 3 (#4392): a landing still held when the 8 s drain bound ends keeps the writing as copy text under the not-placed line and cannot also land once the hold releases later, while a 2 s hold still lands in the Note; fails_when=held writing is lost, hangs, or lands in both places
  it("Review 3: held landing keeps copy text at the 8 s bound without landing later, while a 2 s hold lands", async () => {
    const notice = translate("en", "agents.propose.replyFallbackOther");

    // 3a. Held for ever -> ends at 8 s bound with copy text in reply, nothing in Note.
    {
      const release = gate();
      const env = await setupEnv(
        async (agent, request) => {
          const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
          structured(
            await agent.callTool({
              name: "start_writing",
              arguments: { mindId, paragraph: "¶0+" },
            }),
          );
          request.progress?.({ kind: "said", text: "Held forever paragraph." });
          return { kind: "finished", reply: "Held forever paragraph." };
        },
        {
          beforeCall: async (tool) => {
            if (tool === "propose_changes") await release.shut;
          },
        },
      );
      const mind = await env.core.createMind({ title: "Held forever", folderId: env.folder.id });
      try {
        const start = await env.core.askInNote({
          mindId: mind.id,
          pairingId: env.pairing.id,
          words: "Write note",
        });
        const end = await env.waitEnd(start, 12_000);
        expect(end.state).toBe("landed");
        expect(end.problem).toBe("writing-in-reply");
        expect(end.applied).toEqual([]);
        expect(end.reply).toBe(`${notice}\n\nHeld forever paragraph.`);
        expect(await readNoteLines(env.core, mind.id)).toEqual([]);
      } finally {
        release.open();
      }
    }

    // 3b. Held 9 s (released past 8 s bound) -> ends with copy text in reply and never lands after release.
    {
      const entered = gate();
      const release = gate();
      const env = await setupEnv(
        async (agent, request) => {
          const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
          structured(
            await agent.callTool({
              name: "start_writing",
              arguments: { mindId, paragraph: "¶0+" },
            }),
          );
          request.progress?.({ kind: "said", text: "Held nine seconds paragraph." });
          return { kind: "finished", reply: "Held nine seconds paragraph." };
        },
        {
          beforeCall: async (tool) => {
            if (tool === "propose_changes") {
              entered.reached();
              await release.shut;
            }
          },
        },
      );
      const mind = await env.core.createMind({ title: "Held 9s", folderId: env.folder.id });
      let releaseTimer: ReturnType<typeof setTimeout> | undefined;
      try {
        const start = await env.core.askInNote({
          mindId: mind.id,
          pairingId: env.pairing.id,
          words: "Write note",
        });
        await entered.at;
        releaseTimer = setTimeout(() => release.open(), 9_000);
        const end = await env.waitEnd(start, 12_000);
        expect(end.state).toBe("landed");
        expect(end.problem).toBe("writing-in-reply");
        expect(end.applied).toEqual([]);
        expect(end.reply).toBe(`${notice}\n\nHeld nine seconds paragraph.`);
        // Wait until past the 9 s release so any late write would have happened.
        await release.shut;
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(await readNoteLines(env.core, mind.id)).toEqual([]);
      } finally {
        if (releaseTimer) clearTimeout(releaseTimer);
        release.open();
      }
    }

    // 3c. Held 2 s (within 8 s bound) -> lands in the Note as today.
    {
      const env = await setupEnv(
        async (agent, request) => {
          const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
          structured(
            await agent.callTool({
              name: "start_writing",
              arguments: { mindId, paragraph: "¶0+" },
            }),
          );
          request.progress?.({ kind: "said", text: "Held two seconds paragraph." });
          return { kind: "finished", reply: "Held two seconds paragraph." };
        },
        {
          beforeCall: async (tool) => {
            if (tool === "propose_changes") {
              await new Promise((resolve) => setTimeout(resolve, 2_000));
            }
          },
        },
      );
      const mind = await env.core.createMind({ title: "Held 2s", folderId: env.folder.id });
      const end = await env.waitEnd(
        await env.core.askInNote({
          mindId: mind.id,
          pairingId: env.pairing.id,
          words: "Write note",
        }),
        12_000,
      );
      expect(end.state).toBe("landed");
      expect(end.problem).toBeNull();
      expect(end.applied.length).toBeGreaterThan(0);
      expect(end.reply).toBe("");
      expect(await readNoteLines(env.core, mind.id)).toEqual(["Held two seconds paragraph."]);
    }
  }, 45_000);

  // protects=Review 4 (#4392): isNewerVersionWriteCall checks the conversation's own Note id so a newer-version propose_changes failure on another Note does not mark this request newer-version; fails_when=another Note's newer-version refusal fails this conversation's request as newer-version
  it("Review 4: scopes newer-version write failures to the conversation's own Note", async () => {
    let targetMindId = "";
    const env = await setupEnv(async (agent) => {
      refusal(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: targetMindId,
            changes: [{ paragraph: "¶0+", text: "Proposed line." }],
          },
        }),
      );
      return { kind: "finished", reply: "Could not edit that note." };
    });

    const ownMind = await env.core.createMind({ title: "Own Note", folderId: env.folder.id });
    const otherMind = await env.core.createMind({ title: "Other Note", folderId: env.folder.id });
    const bump = async (mindId: string) => {
      const client = await connectToMind(env.core, mindId);
      client.doc.transact(() => {
        client.doc
          .getMap(MIND_SETTINGS_FIELD)
          .set(CONTENT_SCHEMA_VERSION_KEY, CONTENT_SCHEMA_VERSION + 1);
      });
      await client.settled();
      client.doc.destroy();
    };
    await bump(otherMind.id);

    // 4a. Newer-version propose_changes against ANOTHER Note does not mark own Note's request newer-version.
    targetMindId = otherMind.id;
    const otherEnd = await env.waitEnd(
      await env.core.askInNote({
        mindId: ownMind.id,
        pairingId: env.pairing.id,
        words: "Try editing other note",
      }),
    );
    expect(otherEnd.state).toBe("landed");
    expect(otherEnd.problem).toBeNull();

    // 4b. Newer-version propose_changes against the conversation's OWN Note marks it newer-version.
    await bump(ownMind.id);
    targetMindId = ownMind.id;
    const ownEnd = await env.waitEnd(
      await env.core.askInNote({
        mindId: ownMind.id,
        pairingId: env.pairing.id,
        words: "Try editing own note",
      }),
    );
    expect(ownEnd.state).toBe("failed");
    expect(ownEnd.problem).toBe("newer-version");
  });
});
