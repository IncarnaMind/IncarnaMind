/**
 * Core integration tests for #4392 comment 7752868098 (box 1):
 * When a `start_writing` editor hand-over rolls back (never-settling editor hitting the 3 s
 * `RECONCILE_SETTLE_MS` limit, late-settling editor, Stop, Note unshared/deleted, or a second
 * writing in the same reply), rollback removes only the AI's staged items and never removes or
 * alters words the User typed (before, inside, after, in another paragraph, several edits,
 * deletions, or in a second window), while Undo still behaves as the User expects and the request
 * still finishes within the 3 s bound.
 */
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import * as Y from "yjs";
import type { Core } from "../../src/core";
import type { OpenNoteEditor, OwnAiRunner } from "../../src/core/adapters";
import { LANDING_DRAIN_MS, RECONCILE_SETTLE_MS } from "../../src/core/agents/replyWriting";
import {
  ALL_SHARED_ID,
  GENERATED_MARK,
  type NoteRequestStart,
  type NoteTurnEvent,
} from "../../src/core/api";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { translate } from "../../src/shared/i18n";
import { decideProposals, pendingProposals } from "../../src/shared/proposals";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createSourceFolder } from "../helpers/documents";
import { connectToMind, type MindClient } from "../helpers/mindClient";
import { readMind } from "../helpers/minds";

interface Agent {
  callTool(params: { name: string; arguments: Record<string, unknown> }): Promise<unknown>;
  close?(): Promise<void>;
}

type RunRequest = Parameters<OwnAiRunner["run"]>[0];
type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;

const USER_ORIGIN = "user-typing";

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

const nextImmediate = () => new Promise<void>((resolve) => setImmediate(resolve));

function readClientTextblocks(client: MindClient): string[] {
  const blocks: string[] = [];
  readMind(client).descendants((node) => {
    if (node.isTextblock) {
      blocks.push(node.textContent);
      return false;
    }
    return true;
  });
  return blocks;
}

async function readNoteTextblocks(core: Core, mindId: string): Promise<string[]> {
  const client = await connectToMind(core, mindId);
  await client.settled();
  const blocks = readClientTextblocks(client);
  client.doc.destroy();
  return blocks;
}

async function countPendingProposals(core: Core, mindId: string): Promise<number> {
  const client = await connectToMind(core, mindId);
  await client.settled();
  const count = pendingProposals(client.blocks).length;
  client.doc.destroy();
  return count;
}

async function applyStagedInEditor(client: MindClient, request: string): Promise<number> {
  await client.settled();
  const matching = pendingProposals(client.blocks).filter((ref) => ref.request === request).length;
  client.doc.transact(() => {
    decideProposals(client.blocks, (ref) => ref.request === request, "accept");
  }, "editor");
  await client.settled();
  return matching;
}

function xmlTextOf(blocks: Y.XmlFragment, blockIndex: number): Y.XmlText {
  const block = blocks.get(blockIndex);
  if (!(block instanceof Y.XmlElement)) {
    throw new Error(`Expected XmlElement at block index ${blockIndex}`);
  }
  const text = block.get(0);
  if (!(text instanceof Y.XmlText)) {
    throw new Error(`Expected XmlText in block ${blockIndex}`);
  }
  return text;
}

/** Simulates User typing at `index`: clears `GENERATED_MARK` as the editor's `ownTyping` plugin does. */
function insertUser(text: Y.XmlText, index: number, value: string): void {
  text.insert(index, value, { [GENERATED_MARK]: null });
}

async function userEdit(client: MindClient, edit: () => void): Promise<void> {
  await client.settled();
  client.doc.transact(edit, USER_ORIGIN);
  await client.settled();
}

function createUserUndo(client: MindClient): Y.UndoManager {
  return new Y.UndoManager(client.blocks, {
    trackedOrigins: new Set([USER_ORIGIN]),
    captureTimeout: 0,
  });
}

async function setupEnv(
  act: (agent: Agent, request: RunRequest) => Promise<RunEnd>,
  openNoteEditor: OpenNoteEditor,
) {
  await buildAgentShim();
  const conversationsDir = await createSourceFolder();
  const folderFor = async (key: string) => {
    const dir = join(conversationsDir, key);
    await mkdir(dir, { recursive: true });
    return dir;
  };
  let actError: unknown = null;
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
      } catch (error) {
        actError = error;
        throw error;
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
      agents: { openNoteEditor },
    },
    { modelSetUp: false },
  );
  onTestFinished(async () => {
    vi.useRealTimers();
    await core.close();
  });
  await core.setAgentsEnabled(true);
  const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
  const connected = await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [ALL_SHARED_ID],
    propose: true,
  });
  core.on("consent.requested", (req) => {
    void core.respondToConsent(req.requestId, true);
  });
  return {
    core,
    folder,
    pairing: connected.pairing,
    rethrowActError() {
      if (actError !== null) throw actError;
    },
  };
}

async function askAndWait(
  core: Core,
  input: { mindId: string; pairingId: string; words: string },
  afterStart?: (started: Extract<NoteRequestStart, { kind: "started" }>) => Promise<void>,
): Promise<NoteTurnEvent> {
  let done!: (event: NoteTurnEvent) => void;
  const finished = new Promise<NoteTurnEvent>((resolve) => {
    done = resolve;
  });
  let targetId: string | null = null;
  const off = core.on("agents.noteTurn", (event) => {
    if (
      targetId &&
      event.conversationId === targetId &&
      (event.state === "landed" || event.state === "failed" || event.state === "stopped")
    ) {
      off();
      done(event);
    }
  });
  try {
    const started = await core.askInNote({
      mindId: input.mindId,
      pairingId: input.pairingId,
      words: input.words,
    });
    if (started.kind !== "started") throw new Error(`Expected started, got ${started.kind}`);
    targetId = started.conversationId;
    if (afterStart) await afterStart(started);
    return await finished;
  } finally {
    off();
  }
}

async function createAiOwnedNote(
  core: Core,
  agent: Agent,
  folderId: string,
  title: string,
  markdown: string,
): Promise<{ mindId: string; version: string; client: MindClient }> {
  const created = structured<{ mindId: string }>(
    await agent.callTool({ name: "create_mind", arguments: { title, markdown, folderId } }),
  );
  const read = structured<{ version: string }>(
    await agent.callTool({
      name: "read_mind",
      arguments: { mindId: created.mindId, named: true },
    }),
  );
  const client = await connectToMind(core, created.mindId);
  await client.settled();
  onTestFinished(() => client.doc.destroy());
  return { mindId: created.mindId, version: read.version, client };
}

/**
 * Runs a single `start_writing` against a never-settling editor, lets `editWhilePending` apply
 * User edits once the proposal is staged in the Note, then advances timers to the 8 s + 3 s limit.
 */
async function runNeverSettlingCase(options: {
  title: string;
  opening: string;
  paragraph: string;
  writing: string;
  editWhilePending: (ctx: {
    core: Core;
    mindId: string;
    client: MindClient;
    request: string;
  }) => Promise<void>;
}) {
  const clientBox: { current: MindClient | null } = { current: null };
  let capturedRequest = "";
  const readyToEnd = gate();
  const enteredAccept = gate();
  let aiMindId = "";

  const editor: OpenNoteEditor = {
    async prepareWrite() {
      return { open: true, busy: false, token: `tok-${randomUUID()}` };
    },
    acceptInEditor(input) {
      capturedRequest = input.request;
      enteredAccept.reached();
      return new Promise(() => undefined);
    },
  };

  const env = await setupEnv(async (agent, request) => {
    const created = await createAiOwnedNote(
      env.core,
      agent,
      env.folder.id,
      options.title,
      options.opening,
    );
    aiMindId = created.mindId;
    clientBox.current = created.client;
    structured(
      await agent.callTool({
        name: "start_writing",
        arguments: { mindId: aiMindId, version: created.version, paragraph: options.paragraph },
      }),
    );
    request.progress?.({ kind: "said", text: options.writing });
    readyToEnd.reached();
    await readyToEnd.shut;
    return { kind: "finished", reply: options.writing };
  }, editor);

  const hostMind = await env.core.createMind({ title: "Host", folderId: env.folder.id });
  let undo!: Y.UndoManager;
  try {
    const end = await askAndWait(
      env.core,
      { mindId: hostMind.id, pairingId: env.pairing.id, words: "Write." },
      async () => {
        await readyToEnd.at;
        const client = clientBox.current;
        if (!client) throw new Error("Missing client");
        undo = createUserUndo(client);
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        readyToEnd.open();
        await enteredAccept.at;
        await nextImmediate();
        await options.editWhilePending({
          core: env.core,
          mindId: aiMindId,
          client,
          request: capturedRequest,
        });
        await vi.advanceTimersByTimeAsync(LANDING_DRAIN_MS);
        await vi.advanceTimersByTimeAsync(RECONCILE_SETTLE_MS);
        vi.useRealTimers();
      },
    );
    env.rethrowActError();
    const client = clientBox.current;
    if (!client) throw new Error("Missing client");
    await client.settled();
    return {
      core: env.core,
      mindId: aiMindId,
      client,
      request: capturedRequest,
      end,
      undo,
    };
  } finally {
    readyToEnd.open();
  }
}

describe("rollback keeps User typing when editor never settles (#4392 comment 7752868098)", () => {
  const notice = translate("en", "agents.propose.replyFallbackOther");

  // protects=when the editor never settles within 3 s and the User typed inside a pending appended paragraph, rollback removes only the AI's staged words and keeps the User's words, with copy text in the reply once and clean Undo; fails_when=rollback deletes the whole staged paragraph along with the User's typed words
  it("pending paragraph (¶end+): keeps words typed inside, before, after, and multiple edits, with clean Undo", async () => {
    const writing = "Harbour ferry timetable draft.";

    // Inside the pending paragraph
    const inside = await runNeverSettlingCase({
      title: "Inside pending",
      opening: "Opening line.",
      paragraph: "¶end+",
      writing,
      async editWhilePending({ client }) {
        await userEdit(client, () => {
          insertUser(xmlTextOf(client.blocks, 2), 8, "USER ");
        });
      },
    });
    expect(inside.end.state).toBe("landed");
    expect(inside.end.problem).toBe("writing-in-reply");
    expect(inside.end.reply).toBe(`${notice}\n\n${writing}`);
    expect(await countPendingProposals(inside.core, inside.mindId)).toBe(0);
    expect(await readNoteTextblocks(inside.core, inside.mindId)).toEqual([
      "Inside pending",
      "Opening line.",
      "USER ",
    ]);
    inside.undo.undo();
    await inside.client.settled();
    expect(readClientTextblocks(inside.client)).toEqual(["Inside pending", "Opening line.", ""]);
    inside.undo.redo();
    await inside.client.settled();
    expect(readClientTextblocks(inside.client)).toEqual([
      "Inside pending",
      "Opening line.",
      "USER ",
    ]);

    // Before (at start of pending paragraph)
    const before = await runNeverSettlingCase({
      title: "Before pending",
      opening: "Opening line.",
      paragraph: "¶end+",
      writing,
      async editWhilePending({ client }) {
        await userEdit(client, () => {
          insertUser(xmlTextOf(client.blocks, 2), 0, "PREFIX ");
        });
      },
    });
    expect(before.end.reply).toBe(`${notice}\n\n${writing}`);
    expect(await countPendingProposals(before.core, before.mindId)).toBe(0);
    expect(await readNoteTextblocks(before.core, before.mindId)).toEqual([
      "Before pending",
      "Opening line.",
      "PREFIX ",
    ]);
    before.undo.undo();
    await before.client.settled();
    expect(readClientTextblocks(before.client)).toEqual(["Before pending", "Opening line.", ""]);

    // After (at end of pending paragraph)
    const after = await runNeverSettlingCase({
      title: "After pending",
      opening: "Opening line.",
      paragraph: "¶end+",
      writing,
      async editWhilePending({ client }) {
        await userEdit(client, () => {
          const text = xmlTextOf(client.blocks, 2);
          insertUser(text, text.length, " SUFFIX");
        });
      },
    });
    expect(after.end.reply).toBe(`${notice}\n\n${writing}`);
    expect(await countPendingProposals(after.core, after.mindId)).toBe(0);
    expect(await readNoteTextblocks(after.core, after.mindId)).toEqual([
      "After pending",
      "Opening line.",
      " SUFFIX",
    ]);
    after.undo.undo();
    await after.client.settled();
    expect(readClientTextblocks(after.client)).toEqual(["After pending", "Opening line.", ""]);

    // Several edits (start, middle, end) in one pending paragraph
    const several = await runNeverSettlingCase({
      title: "Several edits",
      opening: "Opening line.",
      paragraph: "¶end+",
      writing,
      async editWhilePending({ client }) {
        await userEdit(client, () => {
          insertUser(xmlTextOf(client.blocks, 2), 0, "ONE ");
        });
        await userEdit(client, () => {
          insertUser(xmlTextOf(client.blocks, 2), 12, "TWO ");
        });
        await userEdit(client, () => {
          const text = xmlTextOf(client.blocks, 2);
          insertUser(text, text.length, "THREE");
        });
      },
    });
    expect(several.end.reply).toBe(`${notice}\n\n${writing}`);
    expect(await countPendingProposals(several.core, several.mindId)).toBe(0);
    expect(await readNoteTextblocks(several.core, several.mindId)).toEqual([
      "Several edits",
      "Opening line.",
      "ONE TWO THREE",
    ]);
    several.undo.undo();
    await several.client.settled();
    expect(readClientTextblocks(several.client)).toEqual([
      "Several edits",
      "Opening line.",
      "ONE TWO ",
    ]);
  });

  // protects=when propose_changes stages an inline rewrite (PROPOSAL_INSERT_MARK + PROPOSAL_DELETE_MARK) and the User types before, inside, or after the pending inline insertion or deletes their own words before rollback, rollback deletes only the AI's staged items and keeps every User edit and deletion with clean Undo; fails_when=resolveText deletes the whole PROPOSAL_INSERT_MARK run including words the User typed inside it
  it("inline rewrite (propose_changes on ¶1): keeps User typing before/inside/after pending insertion and User deletions", async () => {
    const opening = "The harbour is quiet.";
    const writing = "The harbour is busy today.";
    const clientBox: { current: MindClient | null } = { current: null };
    const enteredAccept = gate();
    const allowFinish = gate();
    let aiMindId = "";
    let proposeRefusal = "";

    const editor: OpenNoteEditor = {
      async prepareWrite() {
        return { open: true, busy: false, token: `tok-${randomUUID()}` };
      },
      async acceptInEditor() {
        enteredAccept.reached();
        await allowFinish.shut;
        return "timeout";
      },
    };

    const env = await setupEnv(async (agent) => {
      const created = await createAiOwnedNote(
        env.core,
        agent,
        env.folder.id,
        "Inline rewrite",
        opening,
      );
      aiMindId = created.mindId;
      clientBox.current = created.client;
      const res = await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: aiMindId,
          version: created.version,
          changes: [{ paragraph: "¶1", text: writing }],
        },
      });
      proposeRefusal = refusal(res);
      return { kind: "finished", reply: "Noted." };
    }, editor);

    const hostMind = await env.core.createMind({ title: "Host", folderId: env.folder.id });
    let undo!: Y.UndoManager;
    try {
      const end = await askAndWait(
        env.core,
        { mindId: hostMind.id, pairingId: env.pairing.id, words: "Rewrite ¶1." },
        async () => {
          await enteredAccept.at;
          const client = clientBox.current;
          if (!client) throw new Error("Missing client");
          undo = createUserUndo(client);
          await client.settled();
          const text = xmlTextOf(client.blocks, 1);
          expect(text.toString()).toContain("busy today");
          // 1. Delete "The " before pending writing
          await userEdit(client, () => {
            text.delete(0, 4);
          });
          // 2. Type "very " inside the pending "busy today" insertion
          await userEdit(client, () => {
            const cur = text.toString();
            insertUser(text, cur.indexOf("today"), "very ");
          });
          // 3. Type " now" after the period
          await userEdit(client, () => {
            insertUser(text, text.length, " now");
          });
          allowFinish.open();
        },
      );
      env.rethrowActError();
      const client = clientBox.current;
      if (!client) throw new Error("Missing client");
      await client.settled();

      expect(proposeRefusal).toContain(translate("en", "agents.problem.changedByUser"));
      expect(end.state).toBe("landed");
      expect(await countPendingProposals(env.core, aiMindId)).toBe(0);
      expect(await readNoteTextblocks(env.core, aiMindId)).toEqual([
        "Inline rewrite",
        "harbour is quiet.very  now",
      ]);
      // Undo the 3rd edit (" now"), then 2nd ("very "), then 1st (deletion of "The ")
      undo.undo();
      await client.settled();
      expect(readClientTextblocks(client)).toEqual(["Inline rewrite", "harbour is quiet.very "]);
      undo.undo();
      await client.settled();
      expect(readClientTextblocks(client)).toEqual(["Inline rewrite", "harbour is quiet."]);
      undo.undo();
      await client.settled();
      expect(readClientTextblocks(client)).toEqual(["Inline rewrite", "The harbour is quiet."]);
    } finally {
      allowFinish.open();
    }
  });

  // protects=User typing in another paragraph, deleting part of the pending writing (with or without typing), or typing in a second window on the same Note all survive rollback cleanly; fails_when=second-window edits or combined delete+type edits inside the pending range are lost
  it("another paragraph, deletions, and second window edits survive rollback with clean Undo", async () => {
    const writing = "Pending ferry schedule update.";

    // Another paragraph
    const otherPara = await runNeverSettlingCase({
      title: "Other paragraph",
      opening: "Opening line.",
      paragraph: "¶end+",
      writing,
      async editWhilePending({ client }) {
        await userEdit(client, () => {
          xmlTextOf(client.blocks, 1).insert(0, "Edited: ");
        });
      },
    });
    expect(otherPara.end.reply).toBe(`${notice}\n\n${writing}`);
    expect(await readNoteTextblocks(otherPara.core, otherPara.mindId)).toEqual([
      "Other paragraph",
      "Edited: Opening line.",
    ]);
    otherPara.undo.undo();
    await otherPara.client.settled();
    expect(readClientTextblocks(otherPara.client)).toEqual(["Other paragraph", "Opening line."]);

    // Deletion of existing words + typed words inside pending paragraph (separate Undo steps)
    const delAndType = await runNeverSettlingCase({
      title: "Delete and type",
      opening: "Opening line.",
      paragraph: "¶end+",
      writing,
      async editWhilePending({ client }) {
        // Delete User's own word in ¶1
        await userEdit(client, () => {
          xmlTextOf(client.blocks, 1).delete(0, 8); // delete "Opening "
        });
        // Delete part of pending AI writing AND type User words inside pending paragraph
        await userEdit(client, () => {
          const text = xmlTextOf(client.blocks, 2);
          text.delete(8, 6); // delete "ferry "
          insertUser(text, 8, "cargo ");
        });
      },
    });
    expect(delAndType.end.reply).toBe(`${notice}\n\n${writing}`);
    expect(await readNoteTextblocks(delAndType.core, delAndType.mindId)).toEqual([
      "Delete and type",
      "line.",
      "cargo ",
    ]);
    // Undoing the replace-in-pending transaction undoes that User transaction; then undoing the ¶1 delete restores "Opening ".
    delAndType.undo.undo();
    await delAndType.client.settled();
    delAndType.undo.undo();
    await delAndType.client.settled();
    expect(readClientTextblocks(delAndType.client)[1]).toBe("Opening line.");

    // Deletion-only inside pending paragraph (no User words added) removes the empty AI paragraph
    const delOnly = await runNeverSettlingCase({
      title: "Delete only",
      opening: "Opening line.",
      paragraph: "¶end+",
      writing,
      async editWhilePending({ client }) {
        await userEdit(client, () => {
          xmlTextOf(client.blocks, 2).delete(8, 6);
        });
      },
    });
    expect(delOnly.end.reply).toBe(`${notice}\n\n${writing}`);
    expect(await readNoteTextblocks(delOnly.core, delOnly.mindId)).toEqual([
      "Delete only",
      "Opening line.",
    ]);
    delOnly.undo.undo();
    await delOnly.client.settled();
    expect(readClientTextblocks(delOnly.client)).toEqual(["Delete only", "Opening line."]);

    // Typed in a second window on the same Note (+ concurrent edit in window 1)
    let secondWindow!: MindClient;
    let secondUndo!: Y.UndoManager;
    const twoWindows = await runNeverSettlingCase({
      title: "Second window",
      opening: "Opening line.",
      paragraph: "¶end+",
      writing,
      async editWhilePending({ core, mindId, client }) {
        secondWindow = await connectToMind(core, mindId);
        onTestFinished(() => secondWindow.doc.destroy());
        await secondWindow.settled();
        secondUndo = createUserUndo(secondWindow);
        await userEdit(client, () => {
          insertUser(xmlTextOf(client.blocks, 2), 8, "WIN1 ");
        });
        await secondWindow.settled();
        await userEdit(secondWindow, () => {
          const text = xmlTextOf(secondWindow.blocks, 2);
          insertUser(text, text.length, " WIN2");
        });
      },
    });
    expect(twoWindows.end.reply).toBe(`${notice}\n\n${writing}`);
    expect(await countPendingProposals(twoWindows.core, twoWindows.mindId)).toBe(0);
    expect(await readNoteTextblocks(twoWindows.core, twoWindows.mindId)).toEqual([
      "Second window",
      "Opening line.",
      "WIN1  WIN2",
    ]);
    await secondWindow.settled();
    secondUndo.undo();
    await secondWindow.settled();
    expect(await readNoteTextblocks(twoWindows.core, twoWindows.mindId)).toEqual([
      "Second window",
      "Opening line.",
      "WIN1 ",
    ]);
  });

  // protects=when the editor settles late (after the 3 s limit) or Stop / Note unshare / Note delete happens while the User typed inside the pending writing, User words stay intact, late apply is a no-op, and reply/Undo follow the rules; fails_when=late settle corrupts Note or Stop/unshare loses User typing
  it("endings: late-settling editor, Stop, Note unshared, and Note deleted", async () => {
    const writing = "Pending words during special ending.";

    // 1. Editor settles late (after the 3 s limit)
    const late = await runNeverSettlingCase({
      title: "Late settle",
      opening: "Opening line.",
      paragraph: "¶end+",
      writing,
      async editWhilePending({ client }) {
        await userEdit(client, () => {
          insertUser(xmlTextOf(client.blocks, 2), 8, "KEPT ");
        });
      },
    });
    expect(late.end.reply).toBe(`${notice}\n\n${writing}`);
    expect(await applyStagedInEditor(late.client, late.request)).toBe(0);
    expect(await readNoteTextblocks(late.core, late.mindId)).toEqual([
      "Late settle",
      "Opening line.",
      "KEPT ",
    ]);
    late.undo.undo();
    await late.client.settled();
    expect(readClientTextblocks(late.client)).toEqual(["Late settle", "Opening line.", ""]);

    // 2. Stop while editor never settles and User typed inside pending writing
    {
      const clientBox: { current: MindClient | null } = { current: null };
      const enteredAccept = gate();
      let aiMindId = "";
      const editor: OpenNoteEditor = {
        async prepareWrite() {
          return { open: true, busy: false, token: `tok-${randomUUID()}` };
        },
        acceptInEditor() {
          enteredAccept.reached();
          return new Promise(() => undefined);
        },
      };
      const env = await setupEnv(async (agent, request) => {
        const created = await createAiOwnedNote(
          env.core,
          agent,
          env.folder.id,
          "Stop keeps typing",
          "Opening line.",
        );
        aiMindId = created.mindId;
        clientBox.current = created.client;
        structured(
          await agent.callTool({
            name: "start_writing",
            arguments: { mindId: aiMindId, version: created.version, paragraph: "¶end+" },
          }),
        );
        request.progress?.({ kind: "said", text: writing });
        return { kind: "finished", reply: writing };
      }, editor);
      const host = await env.core.createMind({ title: "Host", folderId: env.folder.id });
      let undo!: Y.UndoManager;
      const end = await askAndWait(
        env.core,
        { mindId: host.id, pairingId: env.pairing.id, words: "Write." },
        async (started) => {
          await enteredAccept.at;
          const client = clientBox.current;
          if (!client) throw new Error("Missing client");
          undo = createUserUndo(client);
          await userEdit(client, () => {
            insertUser(xmlTextOf(client.blocks, 2), 8, "STOP-KEPT ");
          });
          vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
          await env.core.stopInNote(started.conversationId);
          await nextImmediate();
          await vi.advanceTimersByTimeAsync(RECONCILE_SETTLE_MS);
          vi.useRealTimers();
        },
      );
      expect(end.state).toBe("stopped");
      expect(end.reply).toBe(writing);
      expect(end.reply).not.toContain(notice);
      expect(await countPendingProposals(env.core, aiMindId)).toBe(0);
      expect(await readNoteTextblocks(env.core, aiMindId)).toEqual([
        "Stop keeps typing",
        "Opening line.",
        "STOP-KEPT ",
      ]);
      undo.undo();
      const client = clientBox.current;
      if (!client) throw new Error("Missing client");
      await client.settled();
      expect(readClientTextblocks(client)).toEqual(["Stop keeps typing", "Opening line.", ""]);
    }

    // 3. Note unshared during hand-over while editor never settles and User typed inside
    {
      const clientBox: { current: MindClient | null } = { current: null };
      const enteredAccept = gate();
      let aiMindId = "";
      const editor: OpenNoteEditor = {
        async prepareWrite() {
          return { open: true, busy: false, token: `tok-${randomUUID()}` };
        },
        acceptInEditor() {
          enteredAccept.reached();
          return new Promise(() => undefined);
        },
      };
      const env = await setupEnv(async (agent, request) => {
        const created = await createAiOwnedNote(
          env.core,
          agent,
          env.folder.id,
          "Unshare keeps typing",
          "Opening line.",
        );
        aiMindId = created.mindId;
        clientBox.current = created.client;
        structured(
          await agent.callTool({
            name: "start_writing",
            arguments: { mindId: aiMindId, version: created.version, paragraph: "¶end+" },
          }),
        );
        request.progress?.({ kind: "said", text: writing });
        return { kind: "finished", reply: writing };
      }, editor);
      const host = await env.core.createMind({ title: "Host", folderId: env.folder.id });
      let undo!: Y.UndoManager;
      const end = await askAndWait(
        env.core,
        { mindId: host.id, pairingId: env.pairing.id, words: "Write." },
        async () => {
          await enteredAccept.at;
          const client = clientBox.current;
          if (!client) throw new Error("Missing client");
          undo = createUserUndo(client);
          await userEdit(client, () => {
            insertUser(xmlTextOf(client.blocks, 2), 8, "UNSHARE-KEPT ");
          });
          vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
          await env.core.updateAgent(env.pairing.id, { folderIds: [] });
          await nextImmediate();
          await vi.advanceTimersByTimeAsync(RECONCILE_SETTLE_MS);
          vi.useRealTimers();
        },
      );
      expect(end.state).toBe("failed");
      expect(await countPendingProposals(env.core, aiMindId)).toBe(0);
      expect(await readNoteTextblocks(env.core, aiMindId)).toEqual([
        "Unshare keeps typing",
        "Opening line.",
        "UNSHARE-KEPT ",
      ]);
      undo.undo();
      const client = clientBox.current;
      if (!client) throw new Error("Missing client");
      await client.settled();
      expect(readClientTextblocks(client)).toEqual(["Unshare keeps typing", "Opening line.", ""]);
    }

    // 4. Note deleted during hand-over while editor never settles
    {
      const readyToEnd = gate();
      const enteredAccept = gate();
      let aiMindId = "";
      const editor: OpenNoteEditor = {
        async prepareWrite() {
          return { open: true, busy: false, token: `tok-${randomUUID()}` };
        },
        acceptInEditor() {
          enteredAccept.reached();
          return new Promise(() => undefined);
        },
      };
      const env = await setupEnv(async (agent, request) => {
        const created = await createAiOwnedNote(
          env.core,
          agent,
          env.folder.id,
          "Deleted silent",
          "Opening line.",
        );
        aiMindId = created.mindId;
        structured(
          await agent.callTool({
            name: "start_writing",
            arguments: { mindId: aiMindId, version: created.version, paragraph: "¶end+" },
          }),
        );
        request.progress?.({ kind: "said", text: writing });
        readyToEnd.reached();
        await readyToEnd.shut;
        return { kind: "finished", reply: writing };
      }, editor);
      const host = await env.core.createMind({ title: "Host", folderId: env.folder.id });
      const end = await askAndWait(
        env.core,
        { mindId: host.id, pairingId: env.pairing.id, words: "Write." },
        async () => {
          await readyToEnd.at;
          vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
          readyToEnd.open();
          await enteredAccept.at;
          await nextImmediate();
          await env.core.deleteMind(aiMindId);
          await vi.advanceTimersByTimeAsync(LANDING_DRAIN_MS);
          await vi.advanceTimersByTimeAsync(RECONCILE_SETTLE_MS);
          vi.useRealTimers();
        },
      );
      expect(end.state).toBe("landed");
      expect(end.reply).toBe(`${notice}\n\n${writing}`);
    }
  });

  // protects=when a first writing never settles while the User types inside it and the AI follows with a second writing in the same reply, rollback keeps the User's words, refuses the next Tool with previousWritingTimedOut, and the subsequent read + second writing land cleanly alongside the User's words while only the first writing is in the reply once; fails_when=first rollback deletes User's words or second writing duplicates/corrupts the reply
  it("a second writing in the same reply after first writing rolls back keeps User words and lands the second writing", async () => {
    const clientBox: { current: MindClient | null } = { current: null };
    const readyForSecond = gate();
    const enteredFirstAccept = gate();
    const firstRefused = gate();
    const allowContinue = gate();
    let acceptCount = 0;
    let firstRefusal = "";
    let aiMindId = "";

    const editor: OpenNoteEditor = {
      async prepareWrite() {
        return { open: true, busy: false, token: `tok-${randomUUID()}` };
      },
      acceptInEditor(input) {
        acceptCount += 1;
        if (acceptCount === 1) {
          enteredFirstAccept.reached();
          return new Promise(() => undefined);
        }
        return (async () => {
          if (clientBox.current) await applyStagedInEditor(clientBox.current, input.request);
          return "applied" as const;
        })();
      },
    };

    const firstWriting = "First section that never settled.";
    const secondWriting = "Second section that landed cleanly.";

    const env = await setupEnv(async (agent, request) => {
      const created = await createAiOwnedNote(
        env.core,
        agent,
        env.folder.id,
        "Two writings",
        "Opening line.",
      );
      aiMindId = created.mindId;
      clientBox.current = created.client;

      structured(
        await agent.callTool({
          name: "start_writing",
          arguments: { mindId: aiMindId, version: created.version, paragraph: "¶end+" },
        }),
      );
      request.progress?.({ kind: "said", text: `${firstWriting}\n` });
      readyForSecond.reached();
      await readyForSecond.shut;

      // Next Tool call triggers pre-Tool wait -> 8 s + 3 s -> rollback + refusal
      const refusedRes = await agent.callTool({
        name: "read_mind",
        arguments: { mindId: aiMindId, named: true },
      });
      firstRefusal = refusal(refusedRes);
      firstRefused.reached();
      await allowContinue.shut;

      // Re-read Note (now containing User's typed words) and land a second writing
      const reread = structured<{ markdown: string; version: string }>(
        await agent.callTool({
          name: "read_mind",
          arguments: { mindId: aiMindId, named: true },
        }),
      );
      expect(reread.markdown).toContain("USER NOTE");

      structured(
        await agent.callTool({
          name: "start_writing",
          arguments: { mindId: aiMindId, version: reread.version, paragraph: "¶end+" },
        }),
      );
      request.progress?.({ kind: "said", text: secondWriting });
      return { kind: "finished", reply: secondWriting };
    }, editor);

    const host = await env.core.createMind({ title: "Host", folderId: env.folder.id });
    let undo!: Y.UndoManager;
    try {
      const end = await askAndWait(
        env.core,
        { mindId: host.id, pairingId: env.pairing.id, words: "Write two sections." },
        async () => {
          await readyForSecond.at;
          const client = clientBox.current;
          if (!client) throw new Error("Missing client");
          undo = createUserUndo(client);
          vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
          readyForSecond.open();
          await enteredFirstAccept.at;
          await nextImmediate();
          await userEdit(client, () => {
            insertUser(xmlTextOf(client.blocks, 2), 6, "USER NOTE");
          });
          await vi.advanceTimersByTimeAsync(LANDING_DRAIN_MS);
          await vi.advanceTimersByTimeAsync(RECONCILE_SETTLE_MS);
          await firstRefused.at;
          vi.useRealTimers();
          allowContinue.open();
        },
      );
      env.rethrowActError();

      expect(firstRefusal).toBe(
        translate("en", "agents.propose.previousWritingTimedOut", { tool: "read_mind" }),
      );
      expect(end.state).toBe("landed");
      expect(end.problem).toBe("writing-in-reply");
      expect(end.reply).toBe(`${notice}\n\n${firstWriting}`);
      expect(await countPendingProposals(env.core, aiMindId)).toBe(0);
      expect(await readNoteTextblocks(env.core, aiMindId)).toEqual([
        "Two writings",
        "Opening line.",
        "USER NOTE",
        secondWriting,
      ]);
      undo.undo();
      const client = clientBox.current;
      if (!client) throw new Error("Missing client");
      await client.settled();
      expect(readClientTextblocks(client)).toEqual([
        "Two writings",
        "Opening line.",
        "",
        secondWriting,
      ]);
    } finally {
      readyForSecond.open();
      allowContinue.open();
    }
  });
});
