/**
 * Follow-up tests for `#4392` live Note writing from the reply stream (`start_writing`),
 * covering the five switch-on boxes from #4397's reviews:
 * 1. A writing that fails to land never ends as done (User and AI both told it was not placed;
 *    newer-schema Note gets the read-only refusal instead of generic failure).
 * 2. Stop during a writing and read-only Note ending normally keep plain prose said before writing.
 * 3. Closing words beginning with the writing's own text ("The" then "The end of it.") stay whole
 *    when the final reply omits the writing.
 * 4. An earlier fallback writing kept in the reply survives a later Stop or Local mode cut-off.
 * 5. Two queued requests in one run: the first's still-preparing landing is awaited before cleanup
 *    and lands into the Note attributed to the first request.
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { Core } from "../../src/core";
import type { OwnAiClient, OwnAiRunner } from "../../src/core/adapters";
import { createReplyWritingController } from "../../src/core/agents/replyWriting";
import { createStreamedDrafts } from "../../src/core/agents/streamedDrafts";
import {
  ALL_SHARED_ID,
  CONTENT_SCHEMA_VERSION,
  CONTENT_SCHEMA_VERSION_KEY,
  MIND_SETTINGS_FIELD,
  type NoteRequestStart,
  type NoteTurnEvent,
} from "../../src/core/api";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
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

  const waitTurn = (turnId: string): Promise<NoteTurnEvent> =>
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
      }, 15_000);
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

  const waitEnd = (start: NoteRequestStart): Promise<NoteTurnEvent> => {
    if (start.kind !== "started" && start.kind !== "sent") {
      throw new Error(`Expected started/sent, got ${start.kind}`);
    }
    return waitTurn(start.turnId);
  };

  return { core: core as Core, folder, pairing: connected.pairing, turns, waitEnd, waitTurn };
}

describe("Live reply-stream writing follow-ups (#4392)", { timeout: 60_000 }, () => {
  it("Box 1: a writing that fails to land after prior prose or before Done never ends as done, and tells both AI and User", async () => {
    // 1a. Newer-schema Note before landing, after AI already spoke prose and ended normally ("Done.").
    const midStream = gate();
    const bumped = gate();
    let secondToolRefusal = "";
    const env = await setupEnv(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      request.progress?.({ kind: "said", text: "Checking the harbour notes." });
      const read = structured<{ version: string }>(
        await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
      );
      structured(
        await agent.callTool({
          name: "start_writing",
          arguments: { mindId, paragraph: "¶1+", version: read.version },
        }),
      );
      request.progress?.({ kind: "said", text: "Unplaced paragraph body." });
      midStream.reached();
      await bumped.shut;
      // Calling another tool flushes the writing mid-turn and tells the AI it was not placed.
      secondToolRefusal = refusal(
        await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
      );
      // A subsequent retry of read_mind succeeds once the refusal has been delivered.
      structured(await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }));
      request.progress?.({ kind: "said", text: "Done." });
      return { kind: "finished", reply: "Done." };
    });

    const mind = await env.core.createMind({
      title: "Newer schema prose",
      folderId: env.folder.id,
    });
    const client = await connectToMind(env.core, mind.id);
    await writeMind(client, [note("Original line.")]);
    await client.settled();

    const start = await env.core.askInNote({
      mindId: mind.id,
      pairingId: env.pairing.id,
      words: "Add a paragraph",
    });
    await midStream.at;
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
    expect(end.applied).toEqual([]);
    expect(secondToolRefusal).toMatch(/not placed/i);
    expect(secondToolRefusal).toMatch(/newer IncarnaMind/i);

    // 1b. Direct start_writing on a newer-schema Note returns the newer-IncarnaMind message, not generic failure.
    let directError = "";
    const envDirect = await setupEnv(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      directError = refusal(
        await agent.callTool({
          name: "start_writing",
          arguments: { mindId, paragraph: "¶0+" },
        }),
      );
      return { kind: "finished", reply: "Cannot edit this note." };
    });
    const newerMind = await envDirect.core.createMind({
      title: "Already newer",
      folderId: envDirect.folder.id,
    });
    const newerClient = await connectToMind(envDirect.core, newerMind.id);
    newerClient.doc.transact(() => {
      newerClient.doc
        .getMap(MIND_SETTINGS_FIELD)
        .set(CONTENT_SCHEMA_VERSION_KEY, CONTENT_SCHEMA_VERSION + 1);
    });
    await newerClient.settled();
    await envDirect.waitEnd(
      await envDirect.core.askInNote({
        mindId: newerMind.id,
        pairingId: envDirect.pairing.id,
        words: "Write here",
      }),
    );
    newerClient.doc.destroy();
    expect(directError).toMatch(/newer IncarnaMind/i);
    expect(directError).not.toMatch(/Something went wrong/i);

    // 1c. Writing targeting another Note in scope that is deleted before landing, after prior prose
    // and followed by "Done.", must fail (never landed/null) and tell the AI on the next tool call.
    const midOther = gate();
    const deletedOther = gate();
    let otherToolRefusal = "";
    let otherMindId = "";
    const envOther = await setupEnv(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      request.progress?.({ kind: "said", text: "Updating the linked note." });
      structured(
        await agent.callTool({
          name: "start_writing",
          arguments: { mindId: otherMindId, paragraph: "¶0+" },
        }),
      );
      request.progress?.({ kind: "said", text: "Text for deleted note." });
      midOther.reached();
      await deletedOther.shut;
      otherToolRefusal = refusal(
        await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
      );
      request.progress?.({ kind: "said", text: "Done." });
      return { kind: "finished", reply: "Done." };
    });
    const hostMind = await envOther.core.createMind({
      title: "Host note",
      folderId: envOther.folder.id,
    });
    const otherMind = await envOther.core.createMind({
      title: "Other note",
      folderId: envOther.folder.id,
    });
    otherMindId = otherMind.id;
    const otherStart = await envOther.core.askInNote({
      mindId: hostMind.id,
      pairingId: envOther.pairing.id,
      words: "Write into the other note",
    });
    await midOther.at;
    await envOther.core.deleteMind(otherMind.id);
    deletedOther.open();
    const otherEnd = await envOther.waitEnd(otherStart);
    expect(otherEnd.state).toBe("failed");
    expect(otherEnd.problem).toBe("failed");
    expect(otherEnd.applied).toEqual([]);
    expect(otherToolRefusal).toMatch(/not placed/i);
  });

  it("Box 2: Stop during a writing keeps pre-writing prose and streamed writing; read-only Note ending normally keeps pre-writing prose", async () => {
    // 2a. Stop during writing keeps pre-writing prose and the text streamed before Stop.
    const midStream = gate();
    const stopped = gate();
    const envStop = await setupEnv(
      async (agent, request) => {
        const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
        request.progress?.({ kind: "said", text: "Checking the harbour log first." });
        structured(
          await agent.callTool({
            name: "start_writing",
            arguments: { mindId, paragraph: "¶0+" },
          }),
        );
        request.progress?.({ kind: "said", text: "Half of the aborted writing" });
        midStream.reached();
        await stopped.shut;
        return { kind: "failed", reason: "other" };
      },
      { client: "claude-code" },
    );
    const mindStop = await envStop.core.createMind({
      title: "Stop with prose",
      folderId: envStop.folder.id,
    });
    const startStop = await envStop.core.askInNote({
      mindId: mindStop.id,
      pairingId: envStop.pairing.id,
      words: "Write a summary",
    });
    await midStream.at;
    if (startStop.kind === "started") await envStop.core.stopInNote(startStop.conversationId);
    stopped.open();
    const endStop = await envStop.waitEnd(startStop);
    expect(endStop.state).toBe("stopped");
    expect(endStop.reply).toBe("Checking the harbour log first.\n\nHalf of the aborted writing");

    // 2b. Read-only pairing (switched to read-only before landing) ending normally keeps pre-writing prose.
    const midRo = gate();
    const switchedRo = gate();
    const envRo = await setupEnv(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      request.progress?.({ kind: "said", text: "I read the files before writing." });
      const read = structured<{ version: string }>(
        await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
      );
      structured(
        await agent.callTool({
          name: "start_writing",
          arguments: { mindId, paragraph: "¶1+", version: read.version },
        }),
      );
      request.progress?.({ kind: "said", text: "Unplaced read-only writing." });
      midRo.reached();
      await switchedRo.shut;
      return {
        kind: "finished",
        reply: "I read the files before writing.\n\nUnplaced read-only writing.",
      };
    });
    const mindRo = await envRo.core.createMind({
      title: "Read-only with prose",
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
    expect(endRo.reply).toBe("I read the files before writing.");
    expect(endRo.reply).not.toContain("Unplaced read-only writing.");

    // 2c. Newer-schema Note ending normally keeps pre-writing prose and drops unplaced writing text.
    const midNewer = gate();
    const bumpedNewer = gate();
    const envNewer = await setupEnv(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      request.progress?.({ kind: "said", text: "Checked the harbour notes first." });
      const read = structured<{ version: string }>(
        await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
      );
      structured(
        await agent.callTool({
          name: "start_writing",
          arguments: { mindId, paragraph: "¶1+", version: read.version },
        }),
      );
      request.progress?.({ kind: "said", text: "Unplaced newer-schema writing." });
      midNewer.reached();
      await bumpedNewer.shut;
      return {
        kind: "finished",
        reply: "Checked the harbour notes first.\n\nUnplaced newer-schema writing.",
      };
    });
    const mindNewer = await envNewer.core.createMind({
      title: "Newer-schema with prose",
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
    expect(endNewer.problem).toBe("newer-version");
    expect(endNewer.reply).toBe("Checked the harbour notes first.");
    expect(endNewer.reply).not.toContain("Unplaced newer-schema writing.");
  });

  it("Box 3: closing words starting with the writing's own text stay whole when the final reply omits the writing", async () => {
    const cases: {
      name: string;
      preSaid?: string;
      written: string;
      postSaid?: string;
      finalReply: string;
      expectedReply: string;
    }[] = [
      {
        name: "pre-prose + closing starting with writing (no postSaid)",
        preSaid: "Opening.",
        written: "The",
        finalReply: "Opening.\n\nThe end of it.",
        expectedReply: "Opening.\n\nThe end of it.",
      },
      {
        name: "pre-prose + closing starting with writing (with postSaid)",
        preSaid: "Opening.",
        written: "The",
        postSaid: "The end of it.",
        finalReply: "Opening.\n\nThe end of it.",
        expectedReply: "Opening.\n\nThe end of it.",
      },
      {
        name: "no pre-prose, closing starting with writing (no postSaid)",
        written: "The",
        finalReply: "The end of it.",
        expectedReply: "The end of it.",
      },
      {
        name: "joined writing line + closing starting with writing still strips writing line only",
        written: "The",
        postSaid: "The end of it.",
        finalReply: "The\n\nThe end of it.",
        expectedReply: "The end of it.",
      },
    ];

    for (const tc of cases) {
      const env = await setupEnv(
        async (agent, request) => {
          const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
          if (tc.preSaid) request.progress?.({ kind: "said", text: tc.preSaid });
          structured(
            await agent.callTool({
              name: "start_writing",
              arguments: { mindId, paragraph: "¶0+" },
            }),
          );
          request.progress?.({ kind: "said", text: tc.written });
          await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } });
          if (tc.postSaid) request.progress?.({ kind: "said", text: tc.postSaid });
          return { kind: "finished", reply: tc.finalReply };
        },
        { client: "claude-code" },
      );
      const mind = await env.core.createMind({ title: tc.name, folderId: env.folder.id });
      const end = await env.waitEnd(
        await env.core.askInNote({
          mindId: mind.id,
          pairingId: env.pairing.id,
          words: "Write it",
        }),
      );
      expect(end.state, tc.name).toBe("landed");
      expect(end.reply, tc.name).toBe(tc.expectedReply);
    }
  });

  it("Box 4: an earlier writing kept as a fallback reply survives a later Stop or Local mode cut-off", async () => {
    for (const cutOff of ["stop", "localMode"] as const) {
      const midFirst = gate();
      const noteEdited = gate();
      const midSecond = gate();
      const cutApplied = gate();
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
          request.progress?.({ kind: "said", text: "First writing kept in reply." });
          midFirst.reached();
          await noteEdited.shut;
          // Flushing via read_mind lands Writing #1 against a changed Note -> fallback reply saved
          // and first tool call tells the AI Writing #1 was not placed; retry reads fresh version.
          const firstFlushNotice = refusal(
            await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
          );
          expect(firstFlushNotice).toMatch(/not placed/i);
          const reread = structured<{ version: string }>(
            await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
          );
          structured(
            await agent.callTool({
              name: "start_writing",
              arguments: { mindId, paragraph: "¶1+", version: reread.version },
            }),
          );
          request.progress?.({ kind: "said", text: "Second writing cut off mid-stream." });
          midSecond.reached();
          await cutApplied.shut;
          return { kind: "failed", reason: "other" };
        },
        { client: "claude-code" },
      );

      const mind = await env.core.createMind({
        title: `Fallback ${cutOff}`,
        folderId: env.folder.id,
      });
      const client = await connectToMind(env.core, mind.id);
      await writeMind(client, [note("Initial paragraph.")]);
      await client.settled();

      const start = await env.core.askInNote({
        mindId: mind.id,
        pairingId: env.pairing.id,
        words: "Write two sections",
      });
      await midFirst.at;
      await writeMind(client, [note("Initial paragraph edited by User.")]);
      await client.settled();
      noteEdited.open();

      await midSecond.at;
      if (cutOff === "stop" && start.kind === "started") {
        await env.core.stopInNote(start.conversationId);
      } else if (cutOff === "localMode") {
        await env.core.setLocalOnly(true);
      }
      cutApplied.open();

      const end = await env.waitEnd(start);
      client.doc.destroy();

      expect(end.state, cutOff).toBe(cutOff === "stop" ? "stopped" : "failed");
      expect(end.reply, cutOff).toContain("First writing kept in reply.");
      expect(end.reply, cutOff).toMatch(/note changed while it was being written/i);
      if (cutOff === "stop") {
        expect(end.reply, cutOff).toContain("Second writing cut off mid-stream.");
      } else {
        expect(end.reply, cutOff).not.toContain("Second writing cut off mid-stream.");
      }
    }
  });

  it("Box 5: two queued requests in one run wait for the first writing's landing before cleanup", async () => {
    for (const secondThrows of [false, true]) {
      const midWrite = gate();
      const firstLandingEntered = gate();
      const releaseFirstLanding = gate();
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
          request.progress?.({ kind: "said", text: "First queued writing text." });
          midWrite.reached();
          await secondQueued.at;
          // Request 1 answers (starting its async landing via propose_changes) while Request 2 is taken and ends immediately.
          request.progress?.({
            kind: "answered",
            end: { kind: "finished", reply: "First queued writing text." },
          });
          await firstLandingEntered.at;
          request.progress?.({ kind: "taken", id: secondTurnId });
          setTimeout(() => releaseFirstLanding.open(), 40);
          if (secondThrows) {
            throw new Error("Simulated second-request runner failure");
          }
          return { kind: "finished", reply: "Second request answered quickly." };
        },
        {
          client: "claude-code",
          beforeCall: async (tool) => {
            if (tool === "propose_changes") {
              firstLandingEntered.reached();
              await releaseFirstLanding.shut;
            }
          },
        },
      );

      const mind = await env.core.createMind({
        title: secondThrows ? "Two queued turns (second throws)" : "Two queued turns",
        folderId: env.folder.id,
      });
      const first = await env.core.askInNote({
        mindId: mind.id,
        pairingId: env.pairing.id,
        words: "Write the first section",
      });
      if (first.kind !== "started") throw new Error("First request did not start");
      await midWrite.at;
      const second = await env.core.askInNote({
        mindId: mind.id,
        pairingId: env.pairing.id,
        conversationId: first.conversationId,
        words: "Quick follow-up question",
      });
      if (second.kind === "sent") {
        await env.core.sendNowInNote(second.conversationId, second.turnId);
      }
      if (second.kind !== "started" && second.kind !== "sent") {
        throw new Error(`Second request did not queue: ${second.kind}`);
      }

      const [end1, end2] = await Promise.all([env.waitEnd(first), env.waitEnd(second)]);
      const closedOrder = env.turns
        .filter(
          (each) => each.state === "landed" || each.state === "failed" || each.state === "stopped",
        )
        .map((each) => each.turnId);
      expect(closedOrder, String(secondThrows)).toEqual([first.turnId, second.turnId]);
      expect(end1.state, String(secondThrows)).toBe("landed");
      expect(end1.applied.length, String(secondThrows)).toBeGreaterThan(0);
      if (secondThrows) {
        expect(end2.state).toBe("failed");
      } else {
        expect(end2.state).toBe("landed");
        expect(end2.reply).toBe("Second request answered quickly.");
      }
      expect(end2.applied, String(secondThrows)).toEqual([]);

      const client = await connectToMind(env.core, mind.id);
      await client.settled();
      const lines: string[] = [];
      readMind(client).forEach((child) => {
        lines.push(child.textContent);
      });
      client.doc.destroy();
      expect(lines.join("\n"), String(secondThrows)).toContain("First queued writing text.");
    }

    // 5b. Request 1 is still streaming when Request 2 is taken directly (no `answered` event),
    // and Request 2 finishes immediately while Request 1's landing is still preparing.
    const midTake = gate();
    const takeLandingEntered = gate();
    const releaseTakeLanding = gate();
    const takeQueued = gate();
    let takeSecondTurnId = "";
    const envTake = await setupEnv(
      async (agent, request) => {
        const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
        request.own?.meanwhile?.(
          (id) => {
            takeSecondTurnId = id;
            takeQueued.reached();
          },
          () => false,
        );
        structured(
          await agent.callTool({
            name: "start_writing",
            arguments: { mindId, paragraph: "¶0+" },
          }),
        );
        request.progress?.({ kind: "said", text: "Direct taken writing text." });
        midTake.reached();
        await takeQueued.at;
        request.progress?.({ kind: "taken", id: takeSecondTurnId });
        await takeLandingEntered.at;
        setTimeout(() => releaseTakeLanding.open(), 40);
        return { kind: "finished", reply: "Direct second answer." };
      },
      {
        client: "claude-code",
        beforeCall: async (tool) => {
          if (tool === "propose_changes") {
            takeLandingEntered.reached();
            await releaseTakeLanding.shut;
          }
        },
      },
    );
    const takeMind = await envTake.core.createMind({
      title: "Two queued turns (taken directly)",
      folderId: envTake.folder.id,
    });
    const takeFirst = await envTake.core.askInNote({
      mindId: takeMind.id,
      pairingId: envTake.pairing.id,
      words: "Write directly",
    });
    if (takeFirst.kind !== "started") throw new Error("First request did not start");
    await midTake.at;
    const takeSecond = await envTake.core.askInNote({
      mindId: takeMind.id,
      pairingId: envTake.pairing.id,
      conversationId: takeFirst.conversationId,
      words: "Interrupt and answer",
    });
    if (takeSecond.kind === "sent") {
      await envTake.core.sendNowInNote(takeSecond.conversationId, takeSecond.turnId);
    }
    if (takeSecond.kind !== "started" && takeSecond.kind !== "sent") {
      throw new Error(`Second request did not queue: ${takeSecond.kind}`);
    }
    const [takeEnd1, takeEnd2] = await Promise.all([
      envTake.waitEnd(takeFirst),
      envTake.waitEnd(takeSecond),
    ]);
    const takeClosedOrder = envTake.turns
      .filter(
        (each) => each.state === "landed" || each.state === "failed" || each.state === "stopped",
      )
      .map((each) => each.turnId);
    expect(takeClosedOrder).toEqual([takeFirst.turnId, takeSecond.turnId]);
    expect(takeEnd1.state).toBe("landed");
    expect(takeEnd1.applied.length).toBeGreaterThan(0);
    expect(takeEnd2.state).toBe("landed");
    expect(takeEnd2.reply).toBe("Direct second answer.");
    expect(takeEnd2.applied).toEqual([]);
  });

  // protects=when an arriving start_writing is cleared without Stop (drain time limit, lost access, or unshared), its unlanded words are never recorded as a landed writing segment that strips text out of a finished reply (#4392, #4501); fails_when=clearActive writes unlanded chunks into entry.segment.text without Stop so stripWrittenSegments removes matching words from the finished reply
  it("keeps a finished reply whole when an arriving writing is cleared without Stop (time limit, lost access, unshared)", async () => {
    vi.useFakeTimers();
    try {
      for (const reason of ["timeout", "lost-access", "unshared"] as const) {
        const drafts = createStreamedDrafts(() => undefined);
        let stopped = false;
        let lost = false;
        let unshared = false;
        const controller = createReplyWritingController({
          enabled: true,
          conversationId: `conv-${reason}`,
          drafts,
          resolveTarget: () => ({
            emptyNote: true,
            hasSelection: false,
            resolveAnchor: () => ({ kind: "top" }),
            modeFor: () => "apply",
          }),
          isStopped: () => stopped,
          unshared: () => unshared,
          isLost: () => lost,
          hasLanded: () => false,
          keepsDoing: () => false,
          hasActiveOwn: () => false,
          tellWorking: () => undefined,
          t: (key) => key,
          onLandError: () => undefined,
        });

        const turn = {
          mindId: "mind-1",
          written: "",
          steps: [],
          activeCalls: [],
          doing: null,
          readOnly: false,
          keptYours: false,
          newerVersion: false,
        };
        const hears = controller.hearsFor(() => turn);

        // 1. Start a first writing whose landing hangs so we can exercise timeout/cancel while a
        //    second writing's text is still arriving.
        let finishHangingLand!: () => void;
        hears.beginReplyWriting?.({
          callId: "w-1",
          mindId: "mind-1",
          paragraph: "¶0+",
          version: "v1",
          inputVersion: "v1",
          land: () =>
            new Promise((resolve) => {
              finishHangingLand = () => resolve({ kind: "refused", message: "timed out" });
            }),
        });
        controller.onSaid(turn, "First hung text.");
        // Starting a second writing flushes the first into allInFlight, then begins streaming text.
        controller.onToolProgress(turn, { kind: "tool", name: "start_writing", id: "t-2" });
        hears.beginReplyWriting?.({
          callId: "w-2",
          mindId: "mind-1",
          paragraph: "¶0+",
          version: "v1",
          inputVersion: "v1",
          land: async () => ({ kind: "landed", version: "v2", settled: "s2" }),
        });
        const arriving = "Arriving words never landed in the Note.";
        controller.onSaid(turn, arriving);

        if (reason === "timeout") {
          const drain = controller.drainPending(new Set());
          await vi.advanceTimersByTimeAsync(15_000);
          await drain;
        } else {
          stopped = true;
          lost = true;
          if (reason === "unshared") unshared = true;
          const cancelling = controller.cancelInFlight();
          finishHangingLand();
          await vi.advanceTimersByTimeAsync(500);
          await cancelling;
        }
        finishHangingLand();

        const fullReply = `Opening summary.\n\n${arriving}\n\nClosing line.`;
        const finalized = controller.finalizeTurn(
          turn,
          { kind: "finished", reply: fullReply },
          () => ({
            state: "landed",
            problem: null,
          }),
        );
        expect(finalized.reply, reason).toContain(arriving);
        expect(finalized.reply, reason).toContain("Opening summary.");
        expect(finalized.reply, reason).toContain("Closing line.");
      }
    } finally {
      vi.useRealTimers();
    }
  });
});
