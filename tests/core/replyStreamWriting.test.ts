/**
 * Core end-to-end tests for `#4392` live Note writing from the reply stream (`start_writing`):
 * tests through the core's public interface with the scripted OwnAiRunner, covering live chunked
 * `agents.noteDraft` deltas, parity with `propose_changes` (headings, lists, tables, Chinese text),
 * pre-flight refusals before any text, selection rule, Stop/failure/empty handling, reply before
 * and after writing, later Tool call ending and landing, two writings in one request, mid-word /
 * mid-table-row cuts, 30,000-char cost guard (< 100 ms), switch-off byte-for-byte parity, and
 * standing-connection / sealed-check gating.
 */

import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import type { Core } from "../../src/core";
import type { OwnAiClient, OwnAiRunner } from "../../src/core/adapters";
import { conversationToolsFor } from "../../src/core/agents/askedChecks";
import { instructionsOf, promptOf } from "../../src/core/agents/noteRequestPrompt";
import {
  ALL_SHARED_ID,
  CONTENT_SCHEMA_VERSION,
  CONTENT_SCHEMA_VERSION_KEY,
  MIND_SETTINGS_FIELD,
  type NoteDraftEvent,
  type NoteRequestStart,
  type NoteTurnEvent,
} from "../../src/core/api";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { createStreamedPart } from "../../src/main/streamedPartText";
import { pendingProposals } from "../../src/shared/proposals";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { measureStringWork } from "../helpers/measureStringWork";
import { connectToMind } from "../helpers/mindClient";
import { editMind, note, readMind, writeMind } from "../helpers/minds";

interface Agent {
  callTool(params: { name: string; arguments: Record<string, unknown> }): Promise<unknown>;
  listTools(): Promise<{
    tools: {
      name: string;
      description?: string;
      inputSchema?: unknown;
      outputSchema?: unknown;
    }[];
  }>;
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
    conversationFiles?: boolean;
    client?: OwnAiClient;
    propose?: boolean;
    sealCheckAct?: (agent: Agent, request: RunRequest) => Promise<RunEnd>;
  } = {},
) {
  await buildAgentShim();
  const conversationsDir = await createSourceFolder();
  const folderFor = async (key: string) => {
    const dir = join(conversationsDir, key);
    await mkdir(dir, { recursive: true });
    return dir;
  };
  const runs: RunRequest[] = [];
  const adapter: OwnAiRunner = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: (client) => client === "claude-code",
    folder: folderFor,
    purge: async () => true,
    async run(request) {
      runs.push(request);
      request.started?.();
      const agent = (await connectLegacyAgent(request.server)) as unknown as Agent;
      try {
        if (!request.conversation && options.sealCheckAct) {
          return await options.sealCheckAct(agent, request);
        }
        return await act(agent, request);
      } finally {
        await agent.close?.();
      }
    },
  };
  const enabled = options.conversationFiles !== false;
  const store = createConversationFilesStore({
    folderOf: folderFor,
    conversationsRoot: () => conversationsDir,
  });
  const { core } = await startAgentsCore(
    checkingModel({}, []),
    {
      ownAi: adapter,
      conversationFiles: enabled,
      ...(enabled && { conversationFilesStore: store }),
    },
    { modelSetUp: false },
  );
  onTestFinished(async () => {
    await core.close();
  });
  const sources = await createSourceFolder();
  const [doc] = await addAndProcess(core, [
    await writeSourceFile(
      sources,
      "Harbour.md",
      "# Harbour\n\nFerries carried 212,000 passengers.\n",
    ),
  ]);
  if (!doc) throw new Error("Document missing.");
  const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
  await core.assignDocumentGroup(doc.id, folder.id);
  await core.setAgentsEnabled(true);
  const client = options.client ?? "antigravity";
  const connected = await core.connectAgent({
    name: client === "claude-code" ? "Claude Code" : "Antigravity",
    client,
    folderIds: [folder.id],
    propose: options.propose ?? true,
  });
  core.on("consent.requested", (req) => {
    void core.respondToConsent(req.requestId, true);
  });

  const drafts: NoteDraftEvent[] = [];
  const turns: NoteTurnEvent[] = [];
  core.on("agents.noteDraft", (event) => drafts.push(event));
  core.on("agents.noteTurn", (event) => turns.push(event));

  const waitEnd = (start: NoteRequestStart): Promise<NoteTurnEvent> => {
    expect(start.kind === "started" || start.kind === "sent").toBe(true);
    if (start.kind !== "started" && start.kind !== "sent") {
      throw new Error(`Unexpected start kind: ${start.kind}`);
    }
    const { turnId } = start;
    const settled = () =>
      turns.find(
        (each) =>
          each.turnId === turnId &&
          (each.state === "landed" || each.state === "failed" || each.state === "stopped"),
      );
    const existing = settled();
    if (existing) return Promise.resolve(existing);
    return new Promise<NoteTurnEvent>((resolve, reject) => {
      const timer = setTimeout(() => {
        off();
        reject(new Error(`Turn ${turnId} did not settle`));
      }, 20_000);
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

  return { core, folder, pairing: connected.pairing, drafts, turns, runs, waitEnd };
}

function stripIds(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripIds);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === "id" || k === "proposal" || k === "request" || k === "createdAt") continue;
      out[k] = stripIds(v);
    }
    return out;
  }
  return value;
}

async function readNoteText(core: Core, mindId: string) {
  const client = await connectToMind(core, mindId);
  await client.settled();
  const root = readMind(client);
  const blocks: { type: string; text: string; id: string }[] = [];
  root.forEach((child) => {
    blocks.push({
      type: child.type.name,
      text: child.textContent,
      id: typeof child.attrs.id === "string" ? child.attrs.id : "",
    });
  });
  const json = stripIds(root.toJSON());
  const pending = pendingProposals(client.blocks);
  const requestIds = [...new Set(pending.map((each) => each.request))];
  client.doc.destroy();
  return { blocks, json, pendingCount: pending.length, requestCount: requestIds.length };
}

describe("Live Note writing from the reply stream (#4392)", () => {
  // protects=text after start_writing streams chunk by chunk as NoteDraftEvent deltas, shows writing status, never leaks as conversation reply, and lands identically to propose_changes (#4392); fails_when=text appears in reply, skips draft deltas, or differs from propose_changes
  it("streams chunk-by-chunk draft deltas, keeps reply empty, and lands identically to propose_changes", async () => {
    const richMarkdown = [
      "# Harbour Summary",
      "",
      "Ferries carried **212,000** passengers across the northern crossing.",
      "",
      "- Berth 4 opened in May",
      "- Peak crossings ran every 20 minutes",
      "",
      "| Metric | Value |",
      "| --- | --- |",
      "| Passengers | 212,000 |",
      "| Berths | 4 |",
      "",
      "中文摘要：渡轮全年运送了 212,000 名乘客，四号泊位于五月启用。",
    ].join("\n");
    const chunks = [
      "# Harb",
      "our Summary\n\nFerries carried **212,0",
      "00** passengers across the northern crossing.\n\n- Berth 4 opened in May\n- Peak crossings ran every 20 minutes\n\n| Metric | Val",
      "ue |\n| --- | --- |\n| Pass",
      "engers | 212,000 |\n| Berths | 4 |\n\n中文摘要：渡轮全年运",
      "送了 212,000 名乘客，四号泊位于五月启用。",
    ];
    const hold = gate();
    let startMessage = "";
    let midSnapshots: Awaited<ReturnType<Core["noteDrafts"]>> = [];

    const env = await setupEnv(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      startMessage = structured<{ message: string }>(
        await agent.callTool({
          name: "start_writing",
          arguments: { mindId, paragraph: "¶0+" },
        }),
      ).message;
      let acc = "";
      for (let i = 0; i < chunks.length; i += 1) {
        acc += chunks[i];
        request.progress?.({ kind: "said", text: acc });
        if (i === 2) {
          hold.reached();
          await hold.shut;
        }
      }
      return { kind: "finished", reply: acc };
    });

    const mind = await env.core.createMind({ title: "Summary", folderId: env.folder.id });
    const start = await env.core.askInNote({
      mindId: mind.id,
      pairingId: env.pairing.id,
      words: "Write a detailed summary into this note.",
    });

    await hold.at;
    midSnapshots = await env.core.noteDrafts();
    expect(midSnapshots).toHaveLength(1);
    expect(midSnapshots[0]?.mindId).toBe(mind.id);
    expect(midSnapshots[0]?.mode).toBe("apply");
    expect(midSnapshots[0]?.parts[0]?.text).toBe(chunks.slice(0, 3).join(""));

    // While writing, no reply text leaked into any working turn event and doing says writing.
    const workingEvents = env.turns.filter((e) => e.state === "working");
    for (const ev of workingEvents) {
      expect(ev.reply).toBe("");
    }
    expect(
      workingEvents.some(
        (ev) => ev.doing?.kind === "writing" && ev.doing.tool === "propose_changes",
      ),
    ).toBe(true);

    hold.open();
    const ended = await env.waitEnd(start);

    expect(startMessage).toContain("¶0+");
    expect(ended.state).toBe("landed");
    expect(ended.reply).toBe("");
    expect(ended.applied.length).toBeGreaterThan(0);
    expect(await env.core.noteDrafts()).toEqual([]);

    // Draft events draw from the first line break (chunk 0 + chunk 1 together, then one delta per
    // remaining chunk) and end with an atomic landing swap.
    const deltas = env.drafts.filter((d) => d.kind === "delta");
    const expectedDeltas = [`${chunks[0]}${chunks[1]}`, ...chunks.slice(2)];
    expect(deltas).toHaveLength(expectedDeltas.length);
    expect(deltas.map((d) => d.parts[0]?.textDelta)).toEqual(expectedDeltas);
    expect(env.drafts.some((d) => d.kind === "landing" && d.mindId === mind.id)).toBe(true);

    // Compare landed Note block-for-block, pending count, and one-request grouping against a
    // conversation propose_changes insertion of the exact same Markdown.
    const refEnv = await setupEnv(async (agent, request) => {
      const targetId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      structured(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: targetId,
            changes: [{ paragraph: "¶0+", text: richMarkdown }],
          },
        }),
      );
      return { kind: "finished", reply: "" };
    });
    const referenceMind = await refEnv.core.createMind({
      title: "Summary",
      folderId: refEnv.folder.id,
    });
    const refEnd = await refEnv.waitEnd(
      await refEnv.core.askInNote({
        mindId: referenceMind.id,
        pairingId: refEnv.pairing.id,
        words: "Write a detailed summary into this note.",
      }),
    );
    expect(refEnd.state).toBe("landed");

    const streamedNote = await readNoteText(env.core, mind.id);
    const proposedNote = await readNoteText(refEnv.core, referenceMind.id);
    expect(streamedNote.json).toEqual(proposedNote.json);
    expect(streamedNote.pendingCount).toBe(proposedNote.pendingCount);
    expect(streamedNote.pendingCount).toBeGreaterThan(0);
    expect(streamedNote.requestCount).toBe(1);
    expect(proposedNote.requestCount).toBe(1);
    expect(
      ended.applied.map((a) => ({ added: a.added, changed: a.changed, tables: a.tables })),
    ).toEqual(
      refEnd.applied.map((a) => ({ added: a.added, changed: a.changed, tables: a.tables })),
    );
    expect(streamedNote.blocks.map((b) => b.type)).toEqual([
      "heading",
      "paragraph",
      "bulletList",
      "table",
      "paragraph",
    ]);
  });

  // protects=start_writing refuses bad places, non-+ places, stale/missing versions, unshared Notes, read-only pairings, and newer-schema Notes before any text is written, and respects the selection rule (#4392); fails_when=a refusal arrives only after writing or differs from propose_changes
  it("refuses invalid places, stale versions, unshared or read-only Notes before any text, and obeys the selection rule", async () => {
    const refusals: Record<string, string> = {};
    let otherMindId = "";
    let schemaMindId = "";
    let proposeStaleMsg = "";
    let proposeOutOfRangeMsg = "";
    let proposeMissingVersionMsg = "";

    const env = await setupEnv(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const read = structured<{ version: string }>(
        await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
      );
      refusals.nonPlus = refusal(
        await agent.callTool({
          name: "start_writing",
          arguments: { mindId, paragraph: "¶1", version: read.version },
        }),
      );
      refusals.outOfRange = refusal(
        await agent.callTool({
          name: "start_writing",
          arguments: { mindId, paragraph: "¶99+", version: read.version },
        }),
      );
      proposeOutOfRangeMsg = refusal(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId,
            version: read.version,
            changes: [{ paragraph: "¶99+", text: "x" }],
          },
        }),
      );
      refusals.stale = refusal(
        await agent.callTool({
          name: "start_writing",
          arguments: { mindId, paragraph: "¶end+", version: "stale-version" },
        }),
      );
      proposeStaleMsg = refusal(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId,
            version: "stale-version",
            changes: [{ paragraph: "¶end+", text: "x" }],
          },
        }),
      );
      refusals.missingVersion = refusal(
        await agent.callTool({
          name: "start_writing",
          arguments: { mindId, paragraph: "¶0+" },
        }),
      );
      proposeMissingVersionMsg = refusal(
        await agent.callTool({
          name: "propose_changes",
          arguments: { mindId, changes: [{ paragraph: "¶0+", text: "x" }] },
        }),
      );
      refusals.unshared = refusal(
        await agent.callTool({
          name: "start_writing",
          arguments: { mindId: otherMindId, paragraph: "¶0+" },
        }),
      );
      refusals.newerSchema = refusal(
        await agent.callTool({
          name: "start_writing",
          arguments: { mindId: schemaMindId, paragraph: "¶0+" },
        }),
      );
      return { kind: "finished", reply: "Checked refusals." };
    });

    const mind = await env.core.createMind({ title: "Main Note", folderId: env.folder.id });
    const mindClient = await connectToMind(env.core, mind.id);
    await writeMind(mindClient, [note("Opening paragraph.")]);
    mindClient.doc.destroy();

    const unsharedFolder = await env.core.createLibraryGroup({ name: "Private", description: "" });
    const otherMind = await env.core.createMind({
      title: "Private Note",
      folderId: unsharedFolder.id,
    });
    otherMindId = otherMind.id;

    const schemaMind = await env.core.createMind({ title: "Future Note", folderId: env.folder.id });
    schemaMindId = schemaMind.id;
    const schemaClient = await connectToMind(env.core, schemaMind.id);
    schemaClient.doc.transact(() => {
      schemaClient.doc
        .getMap(MIND_SETTINGS_FIELD)
        .set(CONTENT_SCHEMA_VERSION_KEY, CONTENT_SCHEMA_VERSION + 1);
    });
    await schemaClient.settled();
    schemaClient.doc.destroy();

    const start = await env.core.askInNote({
      mindId: mind.id,
      pairingId: env.pairing.id,
      words: "Test refusals.",
    });
    const ended = await env.waitEnd(start);
    expect(ended.state).toBe("landed");
    expect(env.drafts).toEqual([]);
    expect(refusals.nonPlus).toContain("start_writing");
    expect(refusals.outOfRange).toBe(proposeOutOfRangeMsg);
    expect(refusals.stale).toBe(proposeStaleMsg);
    expect(refusals.missingVersion).toBe(proposeMissingVersionMsg);
    expect(refusals.unshared).not.toBe("");
    expect(refusals.newerSchema).not.toBe("");

    // Read-only pairing refuses start_writing in the same words as propose_changes.
    let roStartMsg = "";
    let roProposeMsg = "";
    const roEnv = await setupEnv(
      async (agent, request) => {
        const id = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
        roStartMsg = refusal(
          await agent.callTool({
            name: "start_writing",
            arguments: { mindId: id, paragraph: "¶0+" },
          }),
        );
        roProposeMsg = refusal(
          await agent.callTool({
            name: "propose_changes",
            arguments: { mindId: id, changes: [{ paragraph: "¶0+", text: "x" }] },
          }),
        );
        return { kind: "finished", reply: "Cannot write." };
      },
      { propose: false },
    );
    const roMind = await roEnv.core.createMind({ title: "RO Note", folderId: roEnv.folder.id });
    await roEnv.waitEnd(
      await roEnv.core.askInNote({
        mindId: roMind.id,
        pairingId: roEnv.pairing.id,
        words: "Write here.",
      }),
    );
    expect(roStartMsg).toBe(roProposeMsg);

    // Selection rule: insertion outside selected words draws as waiting and lands as waiting Proposal.
    const selEnv = await setupEnv(async (agent, request) => {
      const id = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const read = structured<{ version: string }>(
        await agent.callTool({ name: "read_mind", arguments: { mindId: id, named: true } }),
      );
      structured(
        await agent.callTool({
          name: "start_writing",
          arguments: { mindId: id, paragraph: "¶end+", version: read.version },
        }),
      );
      const written = "Appended beyond selection.\n";
      request.progress?.({ kind: "said", text: written });
      return { kind: "finished", reply: written };
    });
    const selMind = await selEnv.core.createMind({
      title: "Selected Note",
      folderId: selEnv.folder.id,
    });
    const selClient = await connectToMind(selEnv.core, selMind.id);
    await writeMind(selClient, [note("First sentence kept by user.")]);
    await selClient.settled();
    const blockId = String(readMind(selClient).firstChild?.attrs.id ?? "");
    selClient.doc.destroy();
    const selEnd = await selEnv.waitEnd(
      await selEnv.core.askInNote({
        mindId: selMind.id,
        pairingId: selEnv.pairing.id,
        words: "Add more at the end.",
        quote: "First sentence",
        selection: [{ blockId, before: "", after: " kept by user." }],
      }),
    );
    expect(selEnd.state).toBe("landed");
    expect(selEnd.reply).toBe("");
    expect(selEnv.drafts.find((d) => d.kind === "delta")?.mode).toBe("waiting");
    expect(selEnd.waiting.length).toBeGreaterThan(0);
    expect((await readNoteText(selEnv.core, selMind.id)).pendingCount).toBeGreaterThan(0);
  });

  // protects=Stop mid-writing clears the draft, writes nothing to the Note, and keeps the streamed words in the stopped reply; failed request mid-writing writes nothing and keeps no reply; empty writing lands nothing and ends as changed-nothing (#4392); fails_when=partial draft lands after Stop/fail, Stop loses streamed words, or empty writing leaves stale draft
  it("clears draft and writes nothing on Stop, failure, or empty text after start_writing", async () => {
    const hold = gate();
    const stopEnv = await setupEnv(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      structured(
        await agent.callTool({ name: "start_writing", arguments: { mindId, paragraph: "¶0+" } }),
      );
      request.progress?.({ kind: "said", text: "Half-written draft that must not land\n" });
      hold.reached();
      await new Promise<void>((resolve) => {
        if (request.signal.aborted) resolve();
        else request.signal.addEventListener("abort", () => resolve(), { once: true });
      });
      return { kind: "failed", reason: "other" };
    });
    const stopMind = await stopEnv.core.createMind({
      title: "Stop Note",
      folderId: stopEnv.folder.id,
    });
    const stopStart = await stopEnv.core.askInNote({
      mindId: stopMind.id,
      pairingId: stopEnv.pairing.id,
      words: "Write a long draft.",
    });
    await hold.at;
    expect(await stopEnv.core.noteDrafts()).toHaveLength(1);
    const convId = stopStart.kind === "started" ? stopStart.conversationId : "";
    await stopEnv.core.stopInNote(convId);
    const stopped = await stopEnv.waitEnd(stopStart);
    expect(stopped.state).toBe("stopped");
    expect(stopped.reply).toBe("Half-written draft that must not land");
    expect(await stopEnv.core.noteDrafts()).toEqual([]);
    expect(stopEnv.drafts.some((d) => d.kind === "clear")).toBe(true);
    expect((await readNoteText(stopEnv.core, stopMind.id)).blocks.map((b) => b.text)).toEqual([]);

    // Failed request / process exit mid-writing writes nothing.
    const failEnv = await setupEnv(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      structured(
        await agent.callTool({ name: "start_writing", arguments: { mindId, paragraph: "¶0+" } }),
      );
      request.progress?.({ kind: "said", text: "Crashed mid-stream" });
      return { kind: "failed", reason: "other" };
    });
    const failMind = await failEnv.core.createMind({
      title: "Fail Note",
      folderId: failEnv.folder.id,
    });
    const failed = await failEnv.waitEnd(
      await failEnv.core.askInNote({
        mindId: failMind.id,
        pairingId: failEnv.pairing.id,
        words: "Write and fail.",
      }),
    );
    expect(failed.state).toBe("failed");
    expect(failed.reply).toBe("");
    expect(await failEnv.core.noteDrafts()).toEqual([]);
    expect((await readNoteText(failEnv.core, failMind.id)).blocks.map((b) => b.text)).toEqual([]);

    // No text after start_writing: nothing lands, ends as changed-nothing (no-reply).
    const emptyEnv = await setupEnv(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      structured(
        await agent.callTool({ name: "start_writing", arguments: { mindId, paragraph: "¶0+" } }),
      );
      return { kind: "finished", reply: "" };
    });
    const emptyMind = await emptyEnv.core.createMind({
      title: "Empty Write",
      folderId: emptyEnv.folder.id,
    });
    const emptyEnd = await emptyEnv.waitEnd(
      await emptyEnv.core.askInNote({
        mindId: emptyMind.id,
        pairingId: emptyEnv.pairing.id,
        words: "Start writing and stop.",
      }),
    );
    expect(emptyEnd.state).toBe("failed");
    expect(emptyEnd.problem).toBe("no-reply");
    expect(emptyEnd.applied).toEqual([]);
    expect((await readNoteText(emptyEnv.core, emptyMind.id)).blocks.map((b) => b.text)).toEqual([]);
  });

  // protects=text before start_writing stays the conversation reply, a later Tool call ends and lands the writing before executing, text after a later Tool call is ordinary reply, and two writings in one request land both in order (#4392); fails_when=reply text mixes with writing or a later Tool call sees unlanded content
  it("preserves text before/after writing, lands on a later Tool call, and lands two writings in one request", async () => {
    // 1. Text before start_writing stays the reply when the writing ends the request.
    const beforeEnv = await setupEnv(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      request.progress?.({ kind: "said", text: "Putting the overview in your note now." });
      structured(
        await agent.callTool({ name: "start_writing", arguments: { mindId, paragraph: "¶0+" } }),
      );
      const body = "Overview written directly to the note.";
      request.progress?.({ kind: "said", text: body });
      return { kind: "finished", reply: body };
    });
    const beforeMind = await beforeEnv.core.createMind({
      title: "Before",
      folderId: beforeEnv.folder.id,
    });
    const beforeEnd = await beforeEnv.waitEnd(
      await beforeEnv.core.askInNote({
        mindId: beforeMind.id,
        pairingId: beforeEnv.pairing.id,
        words: "Add overview.",
      }),
    );
    expect(beforeEnd.state).toBe("landed");
    expect(beforeEnd.reply).toBe("Putting the overview in your note now.");
    expect((await readNoteText(beforeEnv.core, beforeMind.id)).blocks.map((b) => b.text)).toEqual([
      "Overview written directly to the note.",
    ]);

    // 2. Later Tool call ends and lands the writing BEFORE read_mind runs, and reply after read_mind is ordinary reply.
    let readBackMarkdown = "";
    const laterEnv = await setupEnv(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      structured(
        await agent.callTool({ name: "start_writing", arguments: { mindId, paragraph: "¶0+" } }),
      );
      const written = "First drafted section.\n";
      request.progress?.({ kind: "said", text: written });
      const readBack = structured<{ markdown: string }>(
        await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
      );
      readBackMarkdown = readBack.markdown;
      const closing = "Verified the section in your note.";
      request.progress?.({ kind: "said", text: closing });
      return { kind: "finished", reply: closing };
    });
    const laterMind = await laterEnv.core.createMind({
      title: "Later Tool",
      folderId: laterEnv.folder.id,
    });
    const laterEnd = await laterEnv.waitEnd(
      await laterEnv.core.askInNote({
        mindId: laterMind.id,
        pairingId: laterEnv.pairing.id,
        words: "Write and verify.",
      }),
    );
    expect(readBackMarkdown).toContain("First drafted section.");
    expect(laterEnd.state).toBe("landed");
    expect(laterEnd.reply).toBe("Verified the section in your note.");
    expect((await readNoteText(laterEnv.core, laterMind.id)).blocks.map((b) => b.text)).toEqual([
      "First drafted section.",
    ]);

    // 3. Two writings in one request (back-to-back at their own places) land both in order.
    const twoEnv = await setupEnv(async (agent, request) => {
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
      request.progress?.({ kind: "said", text: "Inserted after paragraph one." });
      structured(
        await agent.callTool({
          name: "start_writing",
          arguments: { mindId, paragraph: "¶end+", version: read.version },
        }),
      );
      const second = "Appended at the end.";
      request.progress?.({ kind: "said", text: second });
      return { kind: "finished", reply: second };
    });
    const twoMind = await twoEnv.core.createMind({
      title: "Two Writings",
      folderId: twoEnv.folder.id,
    });
    const twoClient = await connectToMind(twoEnv.core, twoMind.id);
    await writeMind(twoClient, [note("Paragraph one."), note("Paragraph two.")]);
    twoClient.doc.destroy();
    const twoEnd = await twoEnv.waitEnd(
      await twoEnv.core.askInNote({
        mindId: twoMind.id,
        pairingId: twoEnv.pairing.id,
        words: "Add two sections.",
      }),
    );
    expect(twoEnd.state).toBe("landed");
    expect(twoEnd.reply).toBe("");
    expect((await readNoteText(twoEnv.core, twoMind.id)).blocks.map((b) => b.text)).toEqual([
      "Paragraph one.",
      "Inserted after paragraph one.",
      "Paragraph two.",
      "Appended at the end.",
    ]);

    // 4. Later Tool call with NO reply text after it (adapter end.reply still holds writing text): writing text never leaks into reply.
    const quietAfterToolEnv = await setupEnv(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      structured(
        await agent.callTool({ name: "start_writing", arguments: { mindId, paragraph: "¶0+" } }),
      );
      const written = "Draft text that must not become the reply.\n";
      request.progress?.({ kind: "said", text: written });
      structured(await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }));
      // Simulates ACP where `reply` still holds the last message segment when no text follows the tool call.
      return { kind: "finished", reply: written };
    });
    const quietMind = await quietAfterToolEnv.core.createMind({
      title: "Quiet After Tool",
      folderId: quietAfterToolEnv.folder.id,
    });
    const quietEnd = await quietAfterToolEnv.waitEnd(
      await quietAfterToolEnv.core.askInNote({
        mindId: quietMind.id,
        pairingId: quietAfterToolEnv.pairing.id,
        words: "Write then read.",
      }),
    );
    expect(quietEnd.state).toBe("landed");
    expect(quietEnd.reply).toBe("");
    expect(
      (await readNoteText(quietAfterToolEnv.core, quietMind.id)).blocks.map((b) => b.text),
    ).toEqual(["Draft text that must not become the reply."]);

    // 5. A paragraph the User adds between Writing 1 and Writing 2 stays, and Writing 2 lands after it.
    const editBetween = gate();
    const resumeSecond = gate();
    const conflictEnv = await setupEnv(async (agent, request) => {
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
      request.progress?.({ kind: "said", text: "First writing lands before user edits.\n" });
      // Land Writing 1 first via read_mind, then pause for the User edit.
      const reread = structured<{ version: string }>(
        await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
      );
      editBetween.reached();
      await resumeSecond.shut;
      structured(
        await agent.callTool({
          name: "start_writing",
          arguments: { mindId, paragraph: "¶end+", version: reread.version },
        }),
      );
      request.progress?.({ kind: "said", text: "Second writing lands after the User's words." });
      return { kind: "finished", reply: "Second writing lands after the User's words." };
    });
    const conflictMind = await conflictEnv.core.createMind({
      title: "User Edit Between",
      folderId: conflictEnv.folder.id,
    });
    const conflictClient = await connectToMind(conflictEnv.core, conflictMind.id);
    await writeMind(conflictClient, [note("Base paragraph.")]);
    const conflictStart = await conflictEnv.core.askInNote({
      mindId: conflictMind.id,
      pairingId: conflictEnv.pairing.id,
      words: "Write twice.",
    });
    await editBetween.at;
    await conflictClient.settled();
    editMind(conflictClient, (blocks) => [...blocks, note("User typed this meanwhile.")]);
    await conflictClient.settled();
    conflictClient.doc.destroy();
    resumeSecond.open();
    expect((await conflictEnv.waitEnd(conflictStart)).state).toBe("landed");
    expect(
      (await readNoteText(conflictEnv.core, conflictMind.id)).blocks.map((b) => b.text),
    ).toEqual([
      "Base paragraph.",
      "First writing lands before user edits.",
      "User typed this meanwhile.",
      "Second writing lands after the User's words.",
    ]);

    // 6. A new own tool call after start_writing also ends and lands the writing, and later text is ordinary reply.
    const ownToolEnv = await setupEnv(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      structured(
        await agent.callTool({ name: "start_writing", arguments: { mindId, paragraph: "¶0+" } }),
      );
      request.progress?.({ kind: "said", text: "Draft written before own tool.\n" });
      request.progress?.({
        kind: "own",
        id: "own-after-write",
        action: { kind: "command", value: "ls" },
        state: "going",
      });
      request.progress?.({
        kind: "own",
        id: "own-after-write",
        action: { kind: "command", value: "ls" },
        state: "done",
      });
      const replyAfterOwn = "Finished checking after writing.";
      request.progress?.({ kind: "said", text: replyAfterOwn });
      return { kind: "finished", reply: replyAfterOwn };
    });
    const ownToolMind = await ownToolEnv.core.createMind({
      title: "Own Tool End",
      folderId: ownToolEnv.folder.id,
    });
    const ownToolEnd = await ownToolEnv.waitEnd(
      await ownToolEnv.core.askInNote({
        mindId: ownToolMind.id,
        pairingId: ownToolEnv.pairing.id,
        words: "Write then inspect.",
      }),
    );
    expect(ownToolEnd.state).toBe("landed");
    expect(ownToolEnd.reply).toBe("Finished checking after writing.");
    expect((await readNoteText(ownToolEnv.core, ownToolMind.id)).blocks.map((b) => b.text)).toEqual(
      ["Draft written before own tool."],
    );
  });

  // protects=Box 10 (#4392): streaming a 30,000-character reply writing as Note-conversation producers do (createStreamedPart with delta and partId) scales linearly with length compared to four 7,500-character writings and lands intact; fails_when=per-character streaming cost grows superlinearly with text length
  it("streams a 30,000-character writing linearly compared to four 7,500-character writings", async () => {
    const unit = "Ferries carried 212,000 passengers across the harbour in May. ";
    const makeText = (length: number) =>
      `${unit.slice(0, -1)}\n${unit.repeat(Math.ceil(length / unit.length))}`.slice(0, length - 1) +
      ".";
    const smallText = makeText(7_500);
    const largeText = makeText(30_000);
    const chunkSize = 24;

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
        const part = createStreamedPart(true);
        for (let i = 0; i < target.length; i += chunkSize) {
          const piece = target.slice(i, i + chunkSize);
          const chunk = measureStringWork(() => {
            const step = part.append(piece);
            if (step) request.progress?.(step);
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

    const measureRun = async (size: number, count: number) => {
      nextRun = { target: size === 7_500 ? smallText : largeText, count };
      emittedDraftChars = 0;
      const mind = await env.core.createMind({
        title: `Size ${size}x${count}`,
        folderId: env.folder.id,
      });
      const end = await env.waitEnd(
        await env.core.askInNote({
          mindId: mind.id,
          pairingId: env.pairing.id,
          words: "Write the summary.",
        }),
      );
      expect(end.state).toBe("landed");
      expect(end.reply).toBe("");
      const landedLen = (await readNoteText(env.core, mind.id)).blocks
        .map((b) => b.text)
        .join("").length;
      return { ...lastWork, emittedDraftChars, landedLen };
    };

    const small = await measureRun(7_500, 4);
    const large = await measureRun(30_000, 1);

    expect(small.landedLen).toBe(smallText.replace(/\n/g, "").length * 4);
    expect(large.landedLen).toBe(largeText.replace(/\n/g, "").length);
    expect(small.emittedDraftChars).toBe(smallText.length * 4);
    expect(large.emittedDraftChars).toBe(largeText.length);
    // Counted work must stay within 1.5x (a quadratic scan over 1x30k vs 4x7.5k is ~4x).
    expect(
      large.scannedChars,
      `1x30k scanned ${large.scannedChars} chars (${large.ops} ops) vs 4x7.5k scanned ${small.scannedChars} chars (${small.ops} ops)`,
    ).toBeLessThanOrEqual(Math.max(small.scannedChars * 1.5, largeText.length));
  }, 60_000);

  // protects=switch-off parity (#4392): with conversationFiles off, start_writing is not listed, not callable, instructions/prompts/Tool descriptions are unchanged, and standing connections / sealed Checks never list start_writing; fails_when=switch-off path leaks start_writing or alters instructions
  it("preserves switch-off parity and never offers start_writing on standing connections or sealed Checks", async () => {
    let offTools: { name: string; description?: string }[] = [];
    let offInstructions = "";
    let offPrompt = "";
    let offCallError = "";

    const offEnv = await setupEnv(
      async (agent, request) => {
        offInstructions = request.instructions;
        offPrompt = request.prompt;
        offTools = (await agent.listTools()).tools.map((t) => ({
          name: t.name,
          description: t.description,
        }));
        try {
          const res = await agent.callTool({
            name: "start_writing",
            arguments: { mindId: "any", paragraph: "¶0+" },
          });
          offCallError = refusal(res);
        } catch (error) {
          offCallError = error instanceof Error ? error.message : String(error);
        }
        return { kind: "finished", reply: "Switch off ok." };
      },
      { conversationFiles: false, client: "claude-code" },
    );

    const offMind = await offEnv.core.createMind({ title: "Off Note", folderId: offEnv.folder.id });
    const offEnd = await offEnv.waitEnd(
      await offEnv.core.askInNote({
        mindId: offMind.id,
        pairingId: offEnv.pairing.id,
        words: "Hello",
      }),
    );
    expect(offEnd.state).toBe("landed");
    expect(offTools.map((t) => t.name)).not.toContain("start_writing");
    expect(offCallError).not.toBe("");
    expect(offInstructions).toBe(instructionsOf("English"));
    expect(offPrompt).toBe(
      promptOf(
        "Off Note",
        offMind.id,
        "Hello",
        "",
        "",
        null,
        "English",
        false,
        {
          folderId: offEnv.folder.id,
          name: "Harbour",
          documents: 1,
          whole: { parts: 1, tokens: 100 },
        },
        true,
        true,
        undefined,
        null,
      ),
    );
    expect(offInstructions).not.toContain("start_writing");
    expect(offPrompt).not.toContain("start_writing");
    expect(offTools.map((t) => t.description ?? "").join("\n")).not.toContain("start_writing");
    expect(conversationToolsFor("claude-code", { conversationFiles: false })).not.toContain(
      "start_writing",
    );
    expect(conversationToolsFor("antigravity", { conversationFiles: true })).toContain(
      "start_writing",
    );

    // Standing connection and sealed background Check never list start_writing even when switch is ON.
    let sealedTools: string[] = [];
    const onEnv = await setupEnv(async () => ({ kind: "finished", reply: "ok" }), {
      conversationFiles: true,
      client: "claude-code",
      sealCheckAct: async (agent) => {
        sealedTools = (await agent.listTools()).tools.map((t) => t.name);
        return { kind: "finished", reply: "done" };
      },
    });
    const desktop = await onEnv.core.connectAgent({
      name: "Claude Desktop",
      client: "claude-desktop",
      folderIds: [ALL_SHARED_ID],
      propose: true,
    });
    const desktopAgent = (await connectLegacyAgent(desktop.launch)) as unknown as Agent;
    try {
      const desktopTools = (await desktopAgent.listTools()).tools.map((t) => t.name);
      expect(desktopTools).not.toContain("start_writing");
    } finally {
      await desktopAgent.close?.();
    }

    const checkMind = await onEnv.core.createMind({
      title: "Check Note",
      folderId: onEnv.folder.id,
    });
    const checkClient = await connectToMind(onEnv.core, checkMind.id);
    await writeMind(checkClient, [note("Ferries carried 212,000 passengers.")]);
    await checkClient.settled();
    checkClient.doc.destroy();
    const checkDone = new Promise<void>((resolve) => {
      onEnv.core.on("agents.ownCheck", () => resolve());
    });
    await onEnv.core.checkWithOwnAi(checkMind.id, onEnv.pairing.id);
    await checkDone;
    expect(sealedTools.length).toBeGreaterThan(0);
    expect(sealedTools).not.toContain("start_writing");
  });

  // protects=with conversationFiles off, the answered branch keeps main's exact reply expression across all 5 empty/failed/endedBy cases and the 2 equal cases (#4392); fails_when=partial streamed words leak into an answered turn's reply with the switch off
  it("keeps switch-off answered replies identical to main across empty, failed, endedBy, and normal turns", async () => {
    const cases: {
      name: string;
      said: string | null;
      answeredEnd: RunEnd;
      expectedReply: string;
    }[] = [
      {
        name: "finished empty after partial said",
        said: "Partial draft words",
        answeredEnd: { kind: "finished", reply: "" },
        expectedReply: "",
      },
      {
        name: "finished whitespace after partial said",
        said: "Partial draft words",
        answeredEnd: { kind: "finished", reply: "   " },
        expectedReply: "",
      },
      {
        name: "failed other after partial said",
        said: "Partial draft words",
        answeredEnd: { kind: "failed", reason: "other" },
        expectedReply: "",
      },
      {
        name: "failed plan-limit after partial said",
        said: "Partial draft words",
        answeredEnd: { kind: "failed", reason: "plan-limit" },
        expectedReply: "",
      },
      {
        name: "finished with endedBy after partial said",
        said: "Partial draft words",
        answeredEnd: { kind: "finished", reply: "", endedBy: "timeout" },
        expectedReply: "",
      },
      {
        name: "no words said and finished empty",
        said: null,
        answeredEnd: { kind: "finished", reply: "" },
        expectedReply: "",
      },
      {
        name: "finished with words",
        said: "Partial draft words",
        answeredEnd: { kind: "finished", reply: "  Final answer.  " },
        expectedReply: "Final answer.",
      },
    ];

    for (const tc of cases) {
      const ready = gate();
      const gotFollowup = gate();
      let followupId = "";
      const env = await setupEnv(
        async (_agent, request) => {
          request.own?.meanwhile?.(
            (id) => {
              followupId = id;
              gotFollowup.reached();
            },
            () => false,
          );
          if (tc.said !== null) request.progress?.({ kind: "said", text: tc.said });
          ready.reached();
          await gotFollowup.at;
          request.progress?.({ kind: "answered", end: tc.answeredEnd });
          request.progress?.({ kind: "taken", id: followupId });
          return { kind: "finished", reply: "Follow-up reply." };
        },
        { conversationFiles: false, client: "claude-code" },
      );

      const mind = await env.core.createMind({ title: tc.name, folderId: env.folder.id });
      const first = await env.core.askInNote({
        mindId: mind.id,
        pairingId: env.pairing.id,
        words: "First request",
      });
      await ready.at;
      const second = await env.core.askInNote({
        mindId: mind.id,
        pairingId: env.pairing.id,
        conversationId: first.kind === "started" ? first.conversationId : undefined,
        words: "Second request",
      });
      if (second.kind === "sent") {
        await env.core.sendNowInNote(second.conversationId, second.turnId);
      }
      const firstEnd = await env.waitEnd(first);
      const secondEnd = await env.waitEnd(second);
      expect(firstEnd.reply, tc.name).toBe(tc.expectedReply);
      expect(secondEnd.reply, tc.name).toBe("Follow-up reply.");
    }
  });

  // protects=when a follow-up request is taken mid-writing without a preceding answered event, the first writing lands whole under request 1, clears its drawing, and request 2 starts clean (with or without its own writing) (#4392); fails_when=writing is dropped, drawing lingers into request 2, or both drawings overlap
  it("lands active writing cleanly when steered by taken mid-writing, with and without a second writing", async () => {
    for (const secondWrites of [false, true]) {
      const midWrite = gate();
      const gotFollowup = gate();
      let followupId = "";
      const env = await setupEnv(
        async (agent, request) => {
          const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
          request.own?.meanwhile?.(
            (id) => {
              followupId = id;
              gotFollowup.reached();
            },
            () => false,
          );
          structured(
            await agent.callTool({
              name: "start_writing",
              arguments: { mindId, paragraph: "¶0+" },
            }),
          );
          request.progress?.({ kind: "said", text: "First request streamed paragraph.\n" });
          midWrite.reached();
          await gotFollowup.at;
          // Steer directly via `taken` with no preceding `answered` event.
          request.progress?.({ kind: "taken", id: followupId });
          if (secondWrites) {
            const read = structured<{ version: string }>(
              await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
            );
            structured(
              await agent.callTool({
                name: "start_writing",
                arguments: { mindId, paragraph: "¶end+", version: read.version },
              }),
            );
            request.progress?.({ kind: "said", text: "Second request streamed paragraph.\n" });
            return { kind: "finished", reply: "Second request streamed paragraph.\n" };
          }
          return { kind: "finished", reply: "Follow-up answered without writing." };
        },
        { conversationFiles: true, client: "claude-code" },
      );

      const mind = await env.core.createMind({
        title: secondWrites ? "Taken two writes" : "Taken one write",
        folderId: env.folder.id,
      });
      const first = await env.core.askInNote({
        mindId: mind.id,
        pairingId: env.pairing.id,
        words: "Write first part",
      });
      await midWrite.at;
      expect((await env.core.noteDrafts()).length).toBe(1);
      const second = await env.core.askInNote({
        mindId: mind.id,
        pairingId: env.pairing.id,
        conversationId: first.kind === "started" ? first.conversationId : undefined,
        words: secondWrites ? "Write second part" : "Just answer me",
      });
      if (second.kind === "sent") {
        await env.core.sendNowInNote(second.conversationId, second.turnId);
      }

      const firstEnd = await env.waitEnd(first);
      const secondEnd = await env.waitEnd(second);
      expect(firstEnd.state).toBe("landed");
      expect(firstEnd.applied.length).toBeGreaterThan(0);
      expect(firstEnd.reply).toBe("");
      expect(secondEnd.state).toBe("landed");
      expect(await env.core.noteDrafts()).toEqual([]);

      const noteState = await readNoteText(env.core, mind.id);
      const texts = noteState.blocks.map((b) => b.text);
      expect(texts).toContain("First request streamed paragraph.");
      if (secondWrites) {
        expect(secondEnd.applied.length).toBeGreaterThan(0);
        expect(secondEnd.reply).toBe("");
        expect(texts).toContain("Second request streamed paragraph.");
        const landingCount = env.drafts.filter((d) => d.kind === "landing").length;
        expect(landingCount).toBe(2);
      } else {
        expect(secondEnd.reply).toBe("Follow-up answered without writing.");
      }
    }
  });

  // protects=when landing is refused because the User edited the Note mid-writing or the writing exceeds 100,000 characters, the written text becomes the request's reply under a plain notice in EN/zh-CN, the request ends landed, the drawing clears, and the Note stays untouched (#4392); fails_when=text is lost, request fails, or Note is modified
  it("falls back to reply with plain EN/zh-CN notice when Note changes mid-writing or writing exceeds 100,000 chars", async () => {
    // 1. User edits above the place mid-writing (English and Simplified Chinese).
    for (const lang of ["en", "zh-CN"] as const) {
      const midStream = gate();
      const edited = gate();
      let startToolDescription = "";
      const writtenText = "## Preserved Summary\n\nEvery word of this writing must survive.";
      const env = await setupEnv(async (agent, request) => {
        const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
        const tools = (await agent.listTools()).tools;
        startToolDescription =
          tools.find((tool) => tool.name === "start_writing")?.description ?? "";
        const read = structured<{ version: string }>(
          await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
        );
        structured(
          await agent.callTool({
            name: "start_writing",
            arguments: { mindId, paragraph: "¶1+", version: read.version },
          }),
        );
        request.progress?.({ kind: "said", text: writtenText });
        midStream.reached();
        await edited.shut;
        return { kind: "finished", reply: writtenText };
      });
      await env.core.updateSettings({ user: { language: lang } });

      const mind = await env.core.createMind({
        title: "Edited mid-write",
        folderId: env.folder.id,
      });
      const client = await connectToMind(env.core, mind.id);
      await writeMind(client, [note("Original first paragraph.")]);
      await client.settled();

      const start = await env.core.askInNote({
        mindId: mind.id,
        pairingId: env.pairing.id,
        words: "Add a summary after paragraph 1",
      });
      await midStream.at;
      // User edits paragraph 1 while the AI is writing.
      await writeMind(client, [note("User edited first paragraph.")]);
      await client.settled();
      edited.open();

      const end = await env.waitEnd(start);
      client.doc.destroy();

      expect(startToolDescription).toContain("100,000");
      expect(end.state).toBe("landed");
      expect(end.problem).toBe("writing-in-reply");
      expect(end.applied).toEqual([]);
      expect(end.reply).toContain(writtenText);
      expect(end.reply).toContain(
        lang === "en"
          ? "Could not place this in the note because the note changed"
          : "写入期间笔记内容已变动，无法直接放入笔记",
      );
      expect(await env.core.noteDrafts()).toEqual([]);
      expect(env.drafts.some((d) => d.kind === "clear")).toBe(true);
      const after = await readNoteText(env.core, mind.id);
      expect(after.blocks.map((b) => b.text)).toEqual(["User edited first paragraph."]);
    }

    // 2. Writing over 100,000 characters.
    const hugeWriting = "A".repeat(100_050);
    const longEnv = await setupEnv(async (agent, request) => {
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
      request.progress?.({ kind: "said", text: hugeWriting });
      return { kind: "finished", reply: hugeWriting };
    });
    const longMind = await longEnv.core.createMind({
      title: "Too long write",
      folderId: longEnv.folder.id,
    });
    const longClient = await connectToMind(longEnv.core, longMind.id);
    await writeMind(longClient, [note("Keep this paragraph intact.")]);
    await longClient.settled();
    longClient.doc.destroy();

    const longEnd = await longEnv.waitEnd(
      await longEnv.core.askInNote({
        mindId: longMind.id,
        pairingId: longEnv.pairing.id,
        words: "Write a huge summary",
      }),
    );
    expect(longEnd.state).toBe("landed");
    expect(longEnd.problem).toBe("writing-in-reply");
    expect(longEnd.applied).toEqual([]);
    expect(longEnd.reply).toContain("Could not place this in the note because it is too long");
    expect(longEnd.reply).toContain(hugeWriting);
    expect(await longEnv.core.noteDrafts()).toEqual([]);
    const afterLong = await readNoteText(longEnv.core, longMind.id);
    expect(afterLong.blocks.map((b) => b.text)).toEqual(["Keep this paragraph intact."]);
  });

  // protects=when a program's final reply joins text before or after the streamed writing (e.g. Claude Code replies.join), the written run is stripped while surrounding prose is preserved (#4392); fails_when=joined final reply repeats the written Markdown
  it("strips the written run from a joined final reply while keeping surrounding words", async () => {
    const written = "## Findings\n\nFerries carried 212,000 passengers.";
    const env = await setupEnv(
      async (agent, request) => {
        const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
        request.progress?.({ kind: "said", text: "Checked the harbour log." });
        structured(
          await agent.callTool({
            name: "start_writing",
            arguments: { mindId, paragraph: "¶0+" },
          }),
        );
        request.progress?.({ kind: "said", text: written });
        return {
          kind: "finished",
          reply: `Checked the harbour log.\n\n${written}\n\nLet me know if you want a breakdown by month.`,
        };
      },
      { conversationFiles: true, client: "claude-code" },
    );

    const mind = await env.core.createMind({ title: "Joined reply", folderId: env.folder.id });
    const end = await env.waitEnd(
      await env.core.askInNote({
        mindId: mind.id,
        pairingId: env.pairing.id,
        words: "Summarise the harbour log",
      }),
    );
    expect(end.state).toBe("landed");
    expect(end.applied.length).toBeGreaterThan(0);
    expect(end.reply).toBe(
      "Checked the harbour log.\n\nLet me know if you want a breakdown by month.",
    );
    expect(end.reply).not.toContain("Ferries carried 212,000 passengers.");
  });

  // protects=Stop mid-writing keeps only the text streamed before Stop (never post-Stop text), while deleted Note, lost access, and Local mode keep no written text in the reply whether the program ends finished or failed (#4392); fails_when=Stop loses pre-Stop text or keeps post-Stop text, or deleted Note/lost access/Local mode leaks written text
  it("keeps pre-Stop text on Stop and never leaks written text on deleted Note, lost access, or Local mode (finished or failed end)", async () => {
    const causes = ["deleteMind", "lostAccess", "localMode", "stop"] as const;
    const endKinds = ["finished", "failed"] as const;

    for (const cause of causes) {
      for (const endKind of endKinds) {
        const midStream = gate();
        const acted = gate();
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
            request.progress?.({ kind: "said", text: "Half of the writing" });
            midStream.reached();
            await acted.shut;
            request.progress?.({ kind: "said", text: "Half of the writing and the rest of it." });
            return endKind === "finished"
              ? { kind: "finished", reply: "Half of the writing and the rest of it." }
              : { kind: "failed", reason: "other" };
          },
          { conversationFiles: true, client: "claude-code" },
        );

        const otherFolder = await env.core.createLibraryGroup({ name: "Other", description: "" });
        const mind = await env.core.createMind({
          title: `${cause}-${endKind}`,
          folderId: env.folder.id,
        });
        const client = await connectToMind(env.core, mind.id);
        await writeMind(client, [note("Baseline line.")]);
        await client.settled();
        client.doc.destroy();

        const start = await env.core.askInNote({
          mindId: mind.id,
          pairingId: env.pairing.id,
          words: "Write a paragraph",
        });
        await midStream.at;

        if (cause === "deleteMind") {
          await env.core.deleteMind(mind.id);
        } else if (cause === "lostAccess") {
          await env.core.updateAgent(env.pairing.id, { folderIds: [otherFolder.id] });
        } else if (cause === "localMode") {
          await env.core.setLocalOnly(true);
        } else if (cause === "stop" && start.kind === "started") {
          await env.core.stopInNote(start.conversationId);
        }
        acted.open();

        const end = await env.waitEnd(start);
        expect(end.applied, `${cause}/${endKind}`).toEqual([]);
        expect(await env.core.noteDrafts(), `${cause}/${endKind}`).toEqual([]);
        if (cause === "stop") {
          expect(end.state, `${cause}/${endKind}`).toBe("stopped");
          expect(end.reply, `${cause}/${endKind}`).toBe("Half of the writing");
        } else {
          expect(end.state, `${cause}/${endKind}`).toBe("failed");
          expect(end.reply, `${cause}/${endKind}`).toBe("");
        }
      }
    }
  });

  // protects=a Note bumped to a newer content schema before landing ends failed with no text kept, never landed with the generic fallback line (#4392); fails_when=newer-schema refusal lands with a fallback reply
  it("fails with no kept text when the Note moves to a newer content schema before landing", async () => {
    const midStream = gate();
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
      request.progress?.({ kind: "said", text: "Text for a newer schema note." });
      midStream.reached();
      await bumped.shut;
      return { kind: "finished", reply: "Text for a newer schema note." };
    });

    const mind = await env.core.createMind({ title: "Newer schema", folderId: env.folder.id });
    const client = await connectToMind(env.core, mind.id);
    await writeMind(client, [note("Original line.")]);
    await client.settled();

    const start = await env.core.askInNote({
      mindId: mind.id,
      pairingId: env.pairing.id,
      words: "Add more",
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
    expect(end.reply).toBe("");
    expect(end.applied).toEqual([]);
    expect(await env.core.noteDrafts()).toEqual([]);
  });

  // protects=written text is removed from final replies by position in the reply stream, preserving repeated words in closing sentences and handling Chinese text with no whitespace around it (#4392); fails_when=later closing words are eaten or Chinese written text leaks into the reply
  it("removes written text by stream position without eating closing words or leaving Chinese text behind", async () => {
    const cases: {
      name: string;
      preSaid?: string;
      written: string;
      postTool?: boolean;
      postSaid?: string;
      finalReply: string;
      expectedReply: string;
    }[] = [
      {
        name: "word repeated in closing sentence",
        preSaid: "Intro words.",
        written: "Summary",
        postTool: true,
        postSaid: "The Summary above covers the year.",
        finalReply: "Intro words.\n\nSummary\n\nThe Summary above covers the year.",
        expectedReply: "Intro words.\n\nThe Summary above covers the year.",
      },
      {
        name: "written sentence quoted in joined closing remark",
        written: "Ferries carried 212,000 passengers.",
        postTool: true,
        postSaid: "As I said: Ferries carried 212,000 passengers. That is all.",
        finalReply:
          "Ferries carried 212,000 passengers.\n\nAs I said: Ferries carried 212,000 passengers. That is all.",
        expectedReply: "As I said: Ferries carried 212,000 passengers. That is all.",
      },
      {
        name: "written sentence quoted in closing-only reply",
        written: "Ferries carried 212,000 passengers.",
        postTool: true,
        postSaid: "As I said: Ferries carried 212,000 passengers. That is all.",
        finalReply: "As I said: Ferries carried 212,000 passengers. That is all.",
        expectedReply: "As I said: Ferries carried 212,000 passengers. That is all.",
      },
      {
        name: "Chinese text with no whitespace around the writing",
        preSaid: "我写好了：",
        written: "渡轮全年运送了乘客。",
        postTool: true,
        postSaid: "请查看。",
        finalReply: "我写好了：渡轮全年运送了乘客。请查看。",
        expectedReply: "我写好了：请查看。",
      },
      {
        name: "markdown heading block in joined reply",
        preSaid: "Checked the harbour log.",
        written: "## Summary\n\nFerries carried 212,000 passengers.",
        postTool: true,
        postSaid: "Done.",
        finalReply:
          "Checked the harbour log.\n\n## Summary\n\nFerries carried 212,000 passengers.\n\nDone.",
        expectedReply: "Checked the harbour log.\n\nDone.",
      },
      {
        name: "Chinese separated by blank lines",
        preSaid: "已查看记录。",
        written: "渡轮全年运送了 212,000 名乘客。",
        postTool: true,
        postSaid: "如需补充请告诉我。",
        finalReply: "已查看记录。\n\n渡轮全年运送了 212,000 名乘客。\n\n如需补充请告诉我。",
        expectedReply: "已查看记录。\n\n如需补充请告诉我。",
      },
      {
        name: "short word Yes against Yes, I wrote it.",
        written: "Yes",
        postTool: true,
        postSaid: "Yes, I wrote it.",
        finalReply: "Yes, I wrote it.",
        expectedReply: "Yes, I wrote it.",
      },
      {
        name: "short word Yes joined before Yes, I wrote it.",
        written: "Yes",
        postTool: true,
        postSaid: "Yes, I wrote it.",
        finalReply: "Yes\n\nYes, I wrote it.",
        expectedReply: "Yes, I wrote it.",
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
          const written =
            tc.postTool && !tc.written.includes("\n") ? `${tc.written}\n` : tc.written;
          request.progress?.({ kind: "said", text: written });
          if (tc.postTool) {
            await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } });
          }
          if (tc.postSaid) request.progress?.({ kind: "said", text: tc.postSaid });
          return { kind: "finished", reply: tc.finalReply };
        },
        { conversationFiles: true, client: "claude-code" },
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
      expect(end.applied.length, tc.name).toBeGreaterThan(0);
      expect(end.reply, tc.name).toBe(tc.expectedReply);
    }
  });
});

describe("start_writing tool-progress notice ordering (#4392)", () => {
  it("lands the summary in the Note when the start_writing notice arrives after the MCP handler", async () => {
    const summary =
      "## Harbour summary\n\nFerries carried 212,000 passengers across the harbour in May.";
    const env = await setupEnv(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      structured(
        await agent.callTool({ name: "start_writing", arguments: { mindId, paragraph: "¶0+" } }),
      );
      // Late ACP directOurTool notice arrives after the MCP handler has already begun writing.
      request.progress?.({ kind: "tool", name: "start_writing", id: "call-late-1" });
      request.progress?.({ kind: "tool", name: "start_writing", id: "call-late-1", done: true });
      request.progress?.({ kind: "said", text: summary });
      return { kind: "finished", reply: summary };
    });
    const mind = await env.core.createMind({ title: "Late notice", folderId: env.folder.id });
    const end = await env.waitEnd(
      await env.core.askInNote({
        mindId: mind.id,
        pairingId: env.pairing.id,
        words: "Summarise this folder.",
      }),
    );
    expect(end.state).toBe("landed");
    expect(end.reply).toBe("");
    expect((await readNoteText(env.core, mind.id)).blocks.map((b) => b.text)).toEqual([
      "Harbour summary",
      "Ferries carried 212,000 passengers across the harbour in May.",
    ]);
  });

  it("lands the summary in the Note when the start_writing notice arrives before the MCP handler", async () => {
    const summary =
      "## Harbour summary\n\nFerries carried 212,000 passengers across the harbour in May.";
    const env = await setupEnv(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      request.progress?.({ kind: "tool", name: "start_writing", id: "call-early-1" });
      structured(
        await agent.callTool({ name: "start_writing", arguments: { mindId, paragraph: "¶0+" } }),
      );
      request.progress?.({ kind: "tool", name: "start_writing", id: "call-early-1", done: true });
      request.progress?.({ kind: "said", text: summary });
      return { kind: "finished", reply: summary };
    });
    const mind = await env.core.createMind({ title: "Early notice", folderId: env.folder.id });
    const end = await env.waitEnd(
      await env.core.askInNote({
        mindId: mind.id,
        pairingId: env.pairing.id,
        words: "Summarise this folder.",
      }),
    );
    expect(end.state).toBe("landed");
    expect(end.reply).toBe("");
    expect((await readNoteText(env.core, mind.id)).blocks.map((b) => b.text)).toEqual([
      "Harbour summary",
      "Ferries carried 212,000 passengers across the harbour in May.",
    ]);
  });

  it("ignores a late start_writing notice repeated as pending and then in_progress with its input", async () => {
    const firstChunk = "## Harbour summary\n\n";
    const fullSummary = `${firstChunk}Ferries carried 212,000 passengers across the harbour in May.`;
    const env = await setupEnv(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      structured(
        await agent.callTool({ name: "start_writing", arguments: { mindId, paragraph: "¶0+" } }),
      );
      // Pending notice arrives late after begin(); in_progress with input arrives even after first text.
      request.progress?.({ kind: "tool", name: "start_writing", id: "call-rep-1" });
      request.progress?.({ kind: "said", text: firstChunk });
      request.progress?.({
        kind: "tool",
        name: "start_writing",
        id: "call-rep-1",
        input: { mindId, paragraph: "¶0+" },
      });
      request.progress?.({ kind: "tool", name: "start_writing", id: "call-rep-1", done: true });
      request.progress?.({ kind: "said", text: fullSummary });
      return { kind: "finished", reply: fullSummary };
    });
    const mind = await env.core.createMind({ title: "Repeated notice", folderId: env.folder.id });
    const end = await env.waitEnd(
      await env.core.askInNote({
        mindId: mind.id,
        pairingId: env.pairing.id,
        words: "Summarise this folder.",
      }),
    );
    expect(end.state).toBe("landed");
    expect(end.reply).toBe("");
    expect((await readNoteText(env.core, mind.id)).blocks.map((b) => b.text)).toEqual([
      "Harbour summary",
      "Ferries carried 212,000 passengers across the harbour in May.",
    ]);
  });

  it("still ends and lands the writing when a real read_file call arrives after some text", async () => {
    const noteText = "Ferries carried 212,000 passengers across the harbour in May.";
    const followUpReply = "Checked the source file and the figure matches.";
    const env = await setupEnv(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      structured(
        await agent.callTool({ name: "start_writing", arguments: { mindId, paragraph: "¶0+" } }),
      );
      request.progress?.({ kind: "tool", name: "start_writing", id: "call-write-1" });
      request.progress?.({ kind: "tool", name: "start_writing", id: "call-write-1", done: true });
      request.progress?.({ kind: "said", text: `${noteText}\n` });
      request.progress?.({
        kind: "own",
        id: "read-1",
        action: { kind: "read", value: "library/Harbour.md" },
        state: "going",
      });
      request.progress?.({
        kind: "own",
        id: "read-1",
        action: { kind: "read", value: "library/Harbour.md" },
        state: "done",
      });
      request.progress?.({ kind: "said", text: followUpReply });
      return { kind: "finished", reply: followUpReply };
    });
    const mind = await env.core.createMind({
      title: "Read after writing",
      folderId: env.folder.id,
    });
    const end = await env.waitEnd(
      await env.core.askInNote({
        mindId: mind.id,
        pairingId: env.pairing.id,
        words: "Summarise and double check Harbour.md.",
      }),
    );
    expect(end.state).toBe("landed");
    expect(end.reply).toBe(followUpReply);
    expect((await readNoteText(env.core, mind.id)).blocks.map((b) => b.text)).toEqual([noteText]);
  });

  it("lands both writings in order across two start_writing calls in one turn", async () => {
    const first = "First section on passenger volume.";
    const second = "Second section on berth capacity.";
    const env = await setupEnv(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      // First start_writing: late notice after handler.
      structured(
        await agent.callTool({ name: "start_writing", arguments: { mindId, paragraph: "¶0+" } }),
      );
      request.progress?.({ kind: "tool", name: "start_writing", id: "call-two-1" });
      request.progress?.({
        kind: "tool",
        name: "start_writing",
        id: "call-two-1",
        input: { mindId, paragraph: "¶0+" },
      });
      request.progress?.({ kind: "tool", name: "start_writing", id: "call-two-1", done: true });
      request.progress?.({ kind: "said", text: first });

      // Second start_writing: notice arrives after first text (ends first writing), then handler
      // advances past the landed version, and repeated in_progress notice must not end the second.
      request.progress?.({ kind: "tool", name: "start_writing", id: "call-two-2" });
      structured(
        await agent.callTool({
          name: "start_writing",
          arguments: { mindId, paragraph: "¶end+" },
        }),
      );
      request.progress?.({
        kind: "tool",
        name: "start_writing",
        id: "call-two-2",
        input: { mindId, paragraph: "¶end+" },
      });
      request.progress?.({ kind: "tool", name: "start_writing", id: "call-two-2", done: true });
      request.progress?.({ kind: "said", text: second });
      return { kind: "finished", reply: `${first}\n\n${second}` };
    });
    const mind = await env.core.createMind({
      title: "Two start_writing calls",
      folderId: env.folder.id,
    });
    const end = await env.waitEnd(
      await env.core.askInNote({
        mindId: mind.id,
        pairingId: env.pairing.id,
        words: "Write two sections.",
      }),
    );
    expect(end.state).toBe("landed");
    expect(end.reply).toBe("");
    expect((await readNoteText(env.core, mind.id)).blocks.map((b) => b.text)).toEqual([
      first,
      second,
    ]);

    // Also when the second start_writing's notice arrives after its own MCP handler.
    const bothLateEnv = await setupEnv(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      structured(
        await agent.callTool({ name: "start_writing", arguments: { mindId, paragraph: "¶0+" } }),
      );
      request.progress?.({ kind: "tool", name: "start_writing", id: "call-both-1" });
      request.progress?.({ kind: "tool", name: "start_writing", id: "call-both-1", done: true });
      request.progress?.({ kind: "said", text: first });

      structured(
        await agent.callTool({
          name: "start_writing",
          arguments: { mindId, paragraph: "¶end+" },
        }),
      );
      request.progress?.({ kind: "tool", name: "start_writing", id: "call-both-2" });
      request.progress?.({
        kind: "tool",
        name: "start_writing",
        id: "call-both-2",
        input: { mindId, paragraph: "¶end+" },
      });
      request.progress?.({ kind: "tool", name: "start_writing", id: "call-both-2", done: true });
      request.progress?.({ kind: "said", text: second });
      return { kind: "finished", reply: `${first}\n\n${second}` };
    });
    const bothLateMind = await bothLateEnv.core.createMind({
      title: "Two late start_writing calls",
      folderId: bothLateEnv.folder.id,
    });
    const bothLateEnd = await bothLateEnv.waitEnd(
      await bothLateEnv.core.askInNote({
        mindId: bothLateMind.id,
        pairingId: bothLateEnv.pairing.id,
        words: "Write two sections.",
      }),
    );
    expect(bothLateEnd.state).toBe("landed");
    expect(bothLateEnd.reply).toBe("");
    expect(
      (await readNoteText(bothLateEnv.core, bothLateMind.id)).blocks.map((b) => b.text),
    ).toEqual([first, second]);
  });

  // protects=a late own-step notice (preview or classified) of start_writing before text never ends the active writing and shares its call id with a subsequent tool notice, while a real command mentioning start_writing or a second distinct start_writing id still ends writing (#4392); fails_when=a late own start_writing notice drops the Note write or a real command/second call fails to end writing
  it("ignores a late own start_writing notice before text, while real commands and a second id still end writing", async () => {
    const summary = "Harbour ferries carried 212,000 passengers.";
    const previewThenToolEnv = await setupEnv(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      structured(
        await agent.callTool({ name: "start_writing", arguments: { mindId, paragraph: "¶0+" } }),
      );
      request.progress?.({
        kind: "own",
        id: "own-sw-1",
        preview: true,
        action: { kind: "other", value: "MCP Tool start_writing" },
        state: "going",
      });
      request.progress?.({
        kind: "own",
        id: "own-sw-1",
        preview: true,
        action: { kind: "other", value: "MCP Tool start_writing" },
        state: "dropped",
      });
      request.progress?.({
        kind: "tool",
        name: "start_writing",
        id: "own-sw-1",
        input: { mindId, paragraph: "¶0+" },
      });
      request.progress?.({ kind: "tool", name: "start_writing", id: "own-sw-1", done: true });
      request.progress?.({ kind: "said", text: summary });
      return { kind: "finished", reply: summary };
    });
    const previewMind = await previewThenToolEnv.core.createMind({
      title: "Preview then tool",
      folderId: previewThenToolEnv.folder.id,
    });
    const previewEnd = await previewThenToolEnv.waitEnd(
      await previewThenToolEnv.core.askInNote({
        mindId: previewMind.id,
        pairingId: previewThenToolEnv.pairing.id,
        words: "Summarise.",
      }),
    );
    expect(previewEnd.state).toBe("landed");
    expect(previewEnd.reply).toBe("");
    expect(
      (await readNoteText(previewThenToolEnv.core, previewMind.id)).blocks.map((b) => b.text),
    ).toEqual([summary]);

    // A real shell command whose text mentions start_writing must still end a drawn writing.
    for (const command of ["rg start_writing src/", "./start_writing"]) {
      const drawn = "Line one.\n\nLine two.";
      const replyAfter = "Ran the command instead.";
      const cmdEnv = await setupEnv(async (agent, request) => {
        const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
        structured(
          await agent.callTool({ name: "start_writing", arguments: { mindId, paragraph: "¶0+" } }),
        );
        request.progress?.({ kind: "said", text: drawn });
        request.progress?.({
          kind: "own",
          id: "cmd-1",
          action: { kind: "command", value: command },
          state: "going",
        });
        request.progress?.({
          kind: "own",
          id: "cmd-1",
          action: { kind: "command", value: command },
          state: "done",
        });
        request.progress?.({ kind: "said", text: replyAfter });
        return { kind: "finished", reply: replyAfter };
      });
      const cmdMind = await cmdEnv.core.createMind({
        title: `Command ${command}`,
        folderId: cmdEnv.folder.id,
      });
      const cmdEnd = await cmdEnv.waitEnd(
        await cmdEnv.core.askInNote({
          mindId: cmdMind.id,
          pairingId: cmdEnv.pairing.id,
          words: "Check command.",
        }),
      );
      expect(cmdEnd.state, command).toBe("landed");
      expect(cmdEnd.reply, command).toBe(replyAfter);
      expect(
        (await readNoteText(cmdEnv.core, cmdMind.id)).blocks.map((b) => b.text),
        command,
      ).toEqual(["Line one.", "Line two."]);
    }

    // A second distinct late start_writing own id before text ends writing rather than chaining.
    const secondIdReply = "Stopped after second id.";
    const secondIdEnv = await setupEnv(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      structured(
        await agent.callTool({ name: "start_writing", arguments: { mindId, paragraph: "¶0+" } }),
      );
      request.progress?.({
        kind: "own",
        id: "own-sw-a",
        action: { kind: "other", value: "start_writing" },
        state: "going",
      });
      request.progress?.({
        kind: "own",
        id: "own-sw-b",
        action: { kind: "other", value: "start_writing" },
        state: "going",
      });
      request.progress?.({ kind: "said", text: secondIdReply });
      return { kind: "finished", reply: secondIdReply };
    });
    const secondIdMind = await secondIdEnv.core.createMind({
      title: "Second own start_writing id",
      folderId: secondIdEnv.folder.id,
    });
    const secondIdEnd = await secondIdEnv.waitEnd(
      await secondIdEnv.core.askInNote({
        mindId: secondIdMind.id,
        pairingId: secondIdEnv.pairing.id,
        words: "Two ids.",
      }),
    );
    expect(secondIdEnd.state).toBe("landed");
    expect(secondIdEnd.reply).toBe(secondIdReply);
    expect(
      (await readNoteText(secondIdEnv.core, secondIdMind.id)).blocks.map((b) => b.text),
    ).toEqual([]);
  });
});
