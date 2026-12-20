/**
 * Core tests for opening `start_writing` alongside the first reads (#4392):
 * - An undrawn `start_writing` stays open across reading steps (own file reads and non-write Tools)
 *   so the text lands in the Note without an extra model turn.
 * - Drawing starts from the first line break; a single line spoken before a reading step becomes
 *   ordinary conversation reply text and is never drawn in the Note.
 * - Once anything is drawn (multi-line text), a reading step lands it as today.
 * - Stop during reading with an open writing draws nothing and lands nothing.
 * - End of request, another `start_writing`, and `propose_changes` still land as today, and an
 *   unplaceable writing still falls back into the conversation reply.
 */

import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import type { Core } from "../../src/core";
import type { OwnAiRunner } from "../../src/core/adapters";
import {
  ALL_SHARED_ID,
  type NoteDraftEvent,
  type NoteRequestStart,
  type NoteTurnEvent,
} from "../../src/core/api";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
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

async function readNoteTextblocks(core: Core, mindId: string): Promise<string[]> {
  const client = await connectToMind(core, mindId);
  await client.settled();
  const blocks: string[] = [];
  readMind(client).descendants((node) => {
    if (node.isTextblock) {
      blocks.push(node.textContent);
      return false;
    }
    return true;
  });
  client.doc.destroy();
  return blocks;
}

async function setupEnv(act: (agent: Agent, request: RunRequest) => Promise<RunEnd>) {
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
    },
    { modelSetUp: false },
  );
  onTestFinished(async () => {
    await core.close();
  });

  const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
  await core.setAgentsEnabled(true);
  const connected = await core.connectAgent({
    name: "Antigravity",
    client: "antigravity",
    folderIds: [ALL_SHARED_ID],
    propose: true,
  });
  core.on("consent.requested", (req) => {
    void core.respondToConsent(req.requestId, true);
  });
  const drafts: NoteDraftEvent[] = [];
  const turns: NoteTurnEvent[] = [];
  core.on("agents.noteDraft", (event) => drafts.push(event));
  core.on("agents.noteTurn", (event) => turns.push(event));

  const waitEnd = (start: NoteRequestStart): Promise<NoteTurnEvent> => {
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
  };

  return { core, folder, pairing: connected.pairing, drafts, turns, waitEnd };
}

describe("Open start_writing alongside first reads (#4392)", { timeout: 60_000 }, () => {
  // protects=start_writing with nothing drawn stays open across reading steps so the summary lands in the Note with no extra model turn (#4392); fails_when=a reading step closes the undrawn writing and dumps the summary into the reply
  it("keeps start_writing open across three reading steps and lands the summary in the Note", async () => {
    let startWritingCalls = 0;
    const summary = "## Folder Summary\n\nFerries carried 212,000 passengers across 12 documents.";
    const env = await setupEnv(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      startWritingCalls += 1;
      structured(
        await agent.callTool({ name: "start_writing", arguments: { mindId, paragraph: "¶0+" } }),
      );
      for (const [idx, path] of [
        "library/INDEX.txt",
        "library/Harbour/Report-1.txt",
        "library/Harbour/Report-2.txt",
      ].entries()) {
        request.progress?.({
          kind: "own",
          id: `read-${idx + 1}`,
          action: { kind: "read", value: path },
          state: "going",
        });
        request.progress?.({
          kind: "own",
          id: `read-${idx + 1}`,
          action: { kind: "read", value: path },
          state: "done",
        });
      }
      request.progress?.({ kind: "said", text: "## Folder Summary" });
      request.progress?.({ kind: "said", text: summary });
      return { kind: "finished", reply: summary };
    });

    const mind = await env.core.createMind({ title: "Folder Summary", folderId: env.folder.id });
    const end = await env.waitEnd(
      await env.core.askInNote({
        mindId: mind.id,
        pairingId: env.pairing.id,
        words: "Summarise this folder.",
      }),
    );

    expect(startWritingCalls).toBe(1);
    expect(end.state).toBe("landed");
    expect(end.reply).toBe("");
    expect(end.applied.length).toBeGreaterThan(0);
    expect(await readNoteTextblocks(env.core, mind.id)).toEqual([
      "Folder Summary",
      "Ferries carried 212,000 passengers across 12 documents.",
    ]);
    const draftDeltas = env.drafts
      .filter((d) => d.kind === "delta")
      .map((d) => d.parts[0]?.textDelta);
    expect(draftDeltas).toEqual([summary]);
  });

  // protects=a single line spoken before a reading step becomes ordinary conversation reply text and is never drawn in the Note while the writing stays open for the real text (#4392); fails_when=the talk is drawn in the Note, lands in the Note, or closes the writing
  it("puts a single line of talk before a reading step into the reply, never draws it, and lands the text in the Note", async () => {
    const talk = "Let me read the files first.";
    const body = "## Folder Summary\n\nAll 12 documents report steady Q3 growth.";
    const env = await setupEnv(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      structured(
        await agent.callTool({ name: "start_writing", arguments: { mindId, paragraph: "¶0+" } }),
      );
      request.progress?.({ kind: "said", text: "Let me read " });
      request.progress?.({ kind: "said", text: talk });
      request.progress?.({
        kind: "own",
        id: "read-1",
        action: { kind: "read", value: "library/INDEX.txt" },
        state: "going",
      });
      request.progress?.({
        kind: "own",
        id: "read-1",
        action: { kind: "read", value: "library/INDEX.txt" },
        state: "done",
      });
      request.progress?.({ kind: "said", text: body });
      return { kind: "finished", reply: `${talk}\n\n${body}` };
    });

    const mind = await env.core.createMind({ title: "Talk Then Summary", folderId: env.folder.id });
    const end = await env.waitEnd(
      await env.core.askInNote({
        mindId: mind.id,
        pairingId: env.pairing.id,
        words: "Summarise this folder.",
      }),
    );

    expect(end.state).toBe("landed");
    expect(end.reply).toBe(talk);
    expect(await readNoteTextblocks(env.core, mind.id)).toEqual([
      "Folder Summary",
      "All 12 documents report steady Q3 growth.",
    ]);
    const drawnText = env.drafts
      .filter((d) => d.kind === "delta")
      .flatMap((d) => d.parts.map((p) => p.textDelta ?? ""))
      .join("");
    expect(drawnText).not.toContain(talk);
    expect(drawnText).toBe(body);
  });

  // protects=once multi-line text has been drawn, a reading step lands it immediately as today and later words stay in the conversation reply (#4392); fails_when=a drawn writing stays open past a reading step or loses written text
  it("lands multi-line text at a following reading step, keeping existing behaviour", async () => {
    const written = "## Draft Summary\n\nFerries carried 212,000 passengers.";
    const afterRead = "Checked the figures against the index.";
    const env = await setupEnv(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      structured(
        await agent.callTool({ name: "start_writing", arguments: { mindId, paragraph: "¶0+" } }),
      );
      request.progress?.({ kind: "said", text: written });
      request.progress?.({
        kind: "own",
        id: "read-after-draw",
        action: { kind: "read", value: "library/INDEX.txt" },
        state: "going",
      });
      request.progress?.({
        kind: "own",
        id: "read-after-draw",
        action: { kind: "read", value: "library/INDEX.txt" },
        state: "done",
      });
      request.progress?.({ kind: "said", text: afterRead });
      return { kind: "finished", reply: afterRead };
    });

    const mind = await env.core.createMind({
      title: "Multi-line Then Read",
      folderId: env.folder.id,
    });
    const end = await env.waitEnd(
      await env.core.askInNote({
        mindId: mind.id,
        pairingId: env.pairing.id,
        words: "Write and verify.",
      }),
    );

    expect(end.state).toBe("landed");
    expect(end.reply).toBe(afterRead);
    expect(await readNoteTextblocks(env.core, mind.id)).toEqual([
      "Draft Summary",
      "Ferries carried 212,000 passengers.",
    ]);
  });

  // protects=Stop during reading with an open writing draws nothing and lands nothing in the Note (#4392); fails_when=a draft is drawn or content lands on Stop during reading
  it("draws nothing and lands nothing on Stop during reading with an open writing", async () => {
    const reading = gate();
    const env = await setupEnv(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      structured(
        await agent.callTool({ name: "start_writing", arguments: { mindId, paragraph: "¶0+" } }),
      );
      request.progress?.({
        kind: "own",
        id: "read-stop-1",
        action: { kind: "read", value: "library/INDEX.txt" },
        state: "going",
      });
      reading.reached();
      await new Promise<void>((resolve) => {
        if (request.signal.aborted) resolve();
        else request.signal.addEventListener("abort", () => resolve(), { once: true });
      });
      return { kind: "failed", reason: "other" };
    });

    const mind = await env.core.createMind({ title: "Stop Reading", folderId: env.folder.id });
    const start = await env.core.askInNote({
      mindId: mind.id,
      pairingId: env.pairing.id,
      words: "Summarise this folder.",
    });
    await reading.at;
    expect(await env.core.noteDrafts()).toEqual([]);
    if (start.kind === "started") await env.core.stopInNote(start.conversationId);
    const end = await env.waitEnd(start);

    expect(end.state).toBe("stopped");
    expect(end.reply).toBe("");
    expect(end.applied).toEqual([]);
    expect(env.drafts.filter((d) => d.kind === "delta")).toEqual([]);
    expect(await env.core.noteDrafts()).toEqual([]);
    expect(await readNoteTextblocks(env.core, mind.id)).toEqual([]);
  });

  // protects=another start_writing, propose_changes, and unplaceable landings after reading still follow existing landing and fallback rules (#4392); fails_when=a single-line writing is dropped before propose_changes/start_writing or an unplaceable writing is lost instead of becoming the reply
  it("still lands on propose_changes/start_writing and falls back to the reply when landing fails after reading", async () => {
    // 1. Single-line writing followed by propose_changes still lands in the Note (never treated as talk),
    //    and a second start_writing lands the first single-line writing before opening the second.
    const propEnv = await setupEnv(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      structured(
        await agent.callTool({ name: "start_writing", arguments: { mindId, paragraph: "¶0+" } }),
      );
      request.progress?.({ kind: "said", text: "Single line before second start_writing." });
      structured(
        await agent.callTool({ name: "start_writing", arguments: { mindId, paragraph: "¶end+" } }),
      );
      request.progress?.({ kind: "said", text: "Single line before propose." });
      // Calling propose_changes lands the open single-line writing first before executing.
      await agent.callTool({
        name: "propose_changes",
        arguments: { mindId, changes: [{ paragraph: "¶end+", text: "Needs fresh version." }] },
      });
      const read = structured<{ version: string }>(
        await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
      );
      structured(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId,
            version: read.version,
            changes: [{ paragraph: "¶end+", text: "Added by propose." }],
          },
        }),
      );
      return { kind: "finished", reply: "Added all three." };
    });
    const propMind = await propEnv.core.createMind({
      title: "Propose Ends Single Line",
      folderId: propEnv.folder.id,
    });
    const propEnd = await propEnv.waitEnd(
      await propEnv.core.askInNote({
        mindId: propMind.id,
        pairingId: propEnv.pairing.id,
        words: "Write three lines.",
      }),
    );
    expect(propEnd.state).toBe("landed");
    expect(propEnd.reply).toBe("Added all three.");
    expect(await readNoteTextblocks(propEnv.core, propMind.id)).toEqual([
      "Single line before second start_writing.",
      "Single line before propose.",
      "Added by propose.",
    ]);

    // 2. Writing after reading whose Note changed meanwhile falls back into the reply, keeping pre-reading talk.
    const midRead = gate();
    const edited = gate();
    const talk = "Let me read the folder first.";
    const unplaced = "## Folder Summary\n\nFerries carried 212,000 passengers.";
    const fbEnv = await setupEnv(async (agent, request) => {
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
      request.progress?.({ kind: "said", text: talk });
      request.progress?.({
        kind: "own",
        id: "read-fb-1",
        action: { kind: "read", value: "library/INDEX.txt" },
        state: "going",
      });
      midRead.reached();
      await edited.shut;
      request.progress?.({
        kind: "own",
        id: "read-fb-1",
        action: { kind: "read", value: "library/INDEX.txt" },
        state: "done",
      });
      request.progress?.({ kind: "said", text: unplaced });
      return { kind: "finished", reply: `${talk}\n\n${unplaced}` };
    });
    const fbMind = await fbEnv.core.createMind({
      title: "Fallback After Read",
      folderId: fbEnv.folder.id,
    });
    const client = await connectToMind(fbEnv.core, fbMind.id);
    await writeMind(client, [note("Original opening line.")]);
    await client.settled();
    const fbStart = await fbEnv.core.askInNote({
      mindId: fbMind.id,
      pairingId: fbEnv.pairing.id,
      words: "Summarise this folder.",
    });
    await midRead.at;
    await writeMind(client, [note("User edited opening line.")]);
    await client.settled();
    edited.open();
    const fbEnd = await fbEnv.waitEnd(fbStart);
    client.doc.destroy();

    const notice = translate("en", "agents.propose.replyFallbackChanged");
    expect(fbEnd.state).toBe("landed");
    expect(fbEnd.problem).toBe("writing-in-reply");
    expect(fbEnd.reply).toBe(`${talk}\n\n${notice}\n\n${unplaced}`);
    expect(await readNoteTextblocks(fbEnv.core, fbMind.id)).toEqual(["User edited opening line."]);
  });
});
