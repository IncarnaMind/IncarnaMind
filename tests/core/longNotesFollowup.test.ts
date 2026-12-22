/**
 * Follow-up tests for long notes and failed-request preloaded-note settling (#4886):
 * verifies all six points (each red on main before its fix).
 */
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getSchema, type JSONContent } from "@tiptap/core";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import type { OwnAiRunner } from "../../src/core/adapters";
import { pipeTableAt } from "../../src/core/agents/access/notePaging";
import { MAX_PRELOADED_NOTE_CHARS, NOTE_DATA_TAG } from "../../src/core/agents/preloadedRequest";
import { createPreloadNoteState } from "../../src/core/agents/preloadNoteState";
import { windowNamedNote } from "../../src/core/agents/preloadNoteWindow";
import type { NamedNote, Settled } from "../../src/core/agents/proposals";
import {
  ALL_SHARED_ID,
  CITATION_NODE,
  MIND_CONTENT_FIELD,
  type NoteTurnEvent,
} from "../../src/core/api";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { applyKeepingTyping } from "../../src/renderer/src/keptTyping";
import { selectedForRequest } from "../../src/renderer/src/noteAskSelection";
import { NODE_CHARACTER } from "../../src/shared/proposals";
import { connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind, FROM_CORE } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

function extractPreloadedNote(prompt: string): {
  mindId: string;
  version: string;
  markdown: string;
  range?: string;
  kept?: string;
} | null {
  const open = `<${NOTE_DATA_TAG}>\n`;
  const close = `\n</${NOTE_DATA_TAG}>`;
  const start = prompt.indexOf(open);
  if (start === -1) return null;
  const end = prompt.indexOf(close, start + open.length);
  if (end === -1) return null;
  const raw = prompt
    .slice(start + open.length, end)
    .replace(new RegExp(`<\\\\/(${NOTE_DATA_TAG})`, "gi"), "</$1");
  return JSON.parse(raw) as {
    mindId: string;
    version: string;
    markdown: string;
    range?: string;
    kept?: string;
  };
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

async function setupCoreHarness(
  onRun: (
    request: Parameters<OwnAiRunner["run"]>[0],
    deliveredPrompt: string,
  ) => ReturnType<OwnAiRunner["run"]>,
  options: { shareFolders?: "all" | "folder-only"; autoDeliver?: boolean } = {},
) {
  const base = await mkdtemp(join(tmpdir(), "im-long-notes-"));
  tempDirs.push(base);
  const convRoot = join(base, "conversations");
  await mkdir(convRoot, { recursive: true });
  const folderFor = async (key: string) => {
    const dir = join(convRoot, key);
    await mkdir(dir, { recursive: true });
    return dir;
  };
  const store = createConversationFilesStore({
    folderOf: folderFor,
    conversationsRoot: () => convRoot,
    stateFile: join(base, "state.json"),
  });
  const ownAi: OwnAiRunner = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: () => true,
    folder: folderFor,
    purge: async () => true,
    async run(request) {
      request.started?.();
      const autoDeliver = options.autoDeliver ?? true;
      const delivered =
        autoDeliver && request.deliverPrompt ? request.deliverPrompt() : request.prompt;
      return onRun(request, delivered);
    },
  };
  const started = await startAgentsCore(checkingModel({}), {
    ownAi,
    conversationFilesStore: store,
  });
  const { core } = started;
  core.on("consent.requested", (req) => {
    void core.respondToConsent(req.requestId, true);
  });
  await core.setAgentsEnabled(true);
  const folder = await core.createLibraryGroup({ name: "Notes", description: "" });
  const { pairing, launch } = await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: options.shareFolders === "folder-only" ? [folder.id] : [ALL_SHARED_ID],
    propose: true,
  });
  const turns: NoteTurnEvent[] = [];
  core.on("agents.noteTurn", (e) => turns.push(e));
  const waitEnd = (turnId: string) =>
    new Promise<NoteTurnEvent>((resolve, reject) => {
      const done = turns.find((t) => t.turnId === turnId && t.state !== "working");
      if (done) return resolve(done);
      const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${turnId}`)), 15_000);
      const off = core.on("agents.noteTurn", (e) => {
        if (e.turnId === turnId && e.state !== "working") {
          clearTimeout(timer);
          off();
          resolve(e);
        }
      });
    });
  return { core, folder, pairing, launch, turns, waitEnd };
}

describe("long notes and preloaded-note follow-ups (#4886)", { timeout: 60_000 }, () => {
  // Point 1: selected list far down a long note centers on the list's items by id and by words.
  it("centers a long note window on a selected list far down the note by block id and by multi-item quote", async () => {
    const prompts: string[] = [];
    const { core, folder, pairing, waitEnd } = await setupCoreHarness(
      async (_request, delivered) => {
        prompts.push(delivered);
        return { kind: "finished", reply: "Ok." };
      },
    );
    try {
      const mind = await core.createMind({ title: "Long list note", folderId: folder.id });
      const client = await connectToMind(core, mind.id);
      const filler =
        "Harbour ferry timetable filler paragraph with ordinary background notes. ".repeat(6);
      writeMind(client, [
        ...Array.from({ length: 45 }, (_, i) => ({
          type: "paragraph",
          attrs: { id: `p-${i}` },
          content: [{ type: "text", text: `Opening section ${i}: ${filler}` }],
        })),
        {
          type: "bulletList",
          attrs: { id: "late-list-id" },
          content: [
            {
              type: "listItem",
              content: [
                {
                  type: "paragraph",
                  attrs: { id: "late-item-0" },
                  content: [
                    { type: "text", text: "First late selected list item about drydock schedule." },
                  ],
                },
              ],
            },
            {
              type: "listItem",
              content: [
                {
                  type: "paragraph",
                  attrs: { id: "late-item-1" },
                  content: [
                    {
                      type: "text",
                      text: "Second late selected list item about crane inspection.",
                    },
                  ],
                },
              ],
            },
          ],
        },
      ]);
      await client.settled();

      // By innermost list-item blockIds (as selectedForRequest sends them since #4921):
      const a0 = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        words: "Tighten these items",
        selection: [
          { blockId: "late-item-0", before: "", after: "" },
          { blockId: "late-item-1", before: "", after: "" },
        ],
      });
      if (a0.kind !== "started") throw new Error("expected started");
      await waitEnd(a0.turnId);
      const p0 = extractPreloadedNote(prompts[0] ?? "");
      expect(p0?.markdown ?? "").toContain("First late selected list item about drydock schedule.");
      expect(p0?.markdown ?? "").toContain(
        "Second late selected list item about crane inspection.",
      );
      expect(prompts[0] ?? "").toContain("around the selection");

      // By legacy top-level list blockId (backward compatibility for selections stored before #4921):
      const a1 = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        words: "Tighten these items",
        selection: [{ blockId: "late-list-id", before: "", after: "" }],
      });
      if (a1.kind !== "started") throw new Error("expected started");
      await waitEnd(a1.turnId);
      const p1 = extractPreloadedNote(prompts[1] ?? "");
      expect(p1?.markdown ?? "").toContain("First late selected list item about drydock schedule.");
      expect(p1?.markdown ?? "").toContain(
        "Second late selected list item about crane inspection.",
      );
      expect(prompts[1] ?? "").toContain("around the selection");

      // By multi-item quote across list items (when selection blockIds are absent):
      const a2 = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        words: "Tighten these quoted items",
        quote:
          "First late selected list item about drydock schedule.\nSecond late selected list item about crane inspection.",
      });
      if (a2.kind !== "started") throw new Error("expected started");
      await waitEnd(a2.turnId);
      const p2 = extractPreloadedNote(prompts[2] ?? "");
      expect(p2?.markdown ?? "").toContain("First late selected list item about drydock schedule.");
      expect(p2?.markdown ?? "").toContain(
        "Second late selected list item about crane inspection.",
      );
      expect(prompts[2] ?? "").toContain("around the selection");
    } finally {
      core.close();
    }
  });

  // Point 2: a window starting inside a table repeats the table's name and header row within maxChars.
  it("repeats table name and header row within maxChars when a long-note window starts mid-table", async () => {
    const prompts: string[] = [];
    const { core, folder, pairing, waitEnd } = await setupCoreHarness(
      async (_request, delivered) => {
        prompts.push(delivered);
        return { kind: "finished", reply: "Ok." };
      },
    );
    try {
      const mind = await core.createMind({ title: "Long table note", folderId: folder.id });
      const client = await connectToMind(core, mind.id);
      const makeRow = (
        cellType: "tableHeader" | "tableCell",
        cells: readonly string[],
        prefix: string,
      ) => ({
        type: "tableRow",
        content: cells.map((text, c) => ({
          type: cellType,
          content: [
            {
              type: "paragraph",
              attrs: { id: `${prefix}-c${c}` },
              content: [{ type: "text", text }],
            },
          ],
        })),
      });
      writeMind(client, [
        {
          type: "table",
          attrs: { id: "big-table" },
          content: [
            makeRow("tableHeader", ["Vessel Name", "Annual Crossings", "Notes"], "hdr"),
            ...Array.from({ length: 110 }, (_, r) =>
              makeRow(
                "tableCell",
                [
                  `Ferry Vessel ${r}`,
                  `${1000 + r}`,
                  `Long operational remarks for route ${r} covering maintenance windows, crew shifts, and fuel telemetry across the summer quarter.`,
                ],
                `row-${r}`,
              ),
            ),
          ],
        },
      ]);
      await client.settled();

      const ask = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        words: "Check row 105",
        selection: [{ blockId: "row-105-c0", before: "", after: "" }],
      });
      if (ask.kind !== "started") throw new Error("expected started");
      await waitEnd(ask.turnId);

      const preloaded = extractPreloadedNote(prompts[0] ?? "");
      expect(preloaded).not.toBeNull();
      expect(preloaded?.markdown.length ?? 0).toBeLessThanOrEqual(MAX_PRELOADED_NOTE_CHARS);
      expect(preloaded?.markdown ?? "").toContain("Ferry Vessel 105");
      expect(preloaded?.markdown ?? "").toContain("Vessel Name");
      expect(preloaded?.markdown ?? "").toContain("Annual Crossings");
    } finally {
      core.close();
    }
  });

  // Point 3: failed request after AI read one paragraph itself keeps only what it read, forgetting the rest of preloaded text.
  it("forgets unread paragraphs from a failed preloaded request even if the AI called read_mind for one paragraph", async () => {
    let runNo = 0;
    let targetMindId = "";
    let versionFromFirst = "";
    let unreadEditErrorText = "";
    let firstParagraphEditOk = false;

    const { core, folder, pairing, waitEnd } = await setupCoreHarness(
      async (request, delivered) => {
        runNo += 1;
        const agent = await connectLegacyAgent(request.server);
        try {
          const preloaded = extractPreloadedNote(delivered);
          if (runNo === 1) {
            expect(preloaded).not.toBeNull();
            targetMindId = preloaded?.mindId ?? "";
            versionFromFirst = preloaded?.version ?? "";
            // AI explicitly reads ONLY ¶1 via read_mind, then the turn FAILS.
            const readRes = (await agent.callTool({
              name: "read_mind",
              arguments: { mindId: targetMindId, named: true, from: "¶1", to: "¶1" },
            })) as { isError?: boolean };
            expect(readRes.isError).not.toBe(true);
            return { kind: "failed", reason: "timeout" };
          }
          // On a second turn (check purpose: no fresh preloaded note):
          // Editing ¶4 (only in the failed turn's preloaded text, never read_mind'd) must be refused!
          const editUnread = (await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: targetMindId,
              version: versionFromFirst,
              changes: [{ paragraph: "¶4", text: "Changed unread paragraph 4." }],
            },
          })) as { isError?: boolean; content?: { type: string; text?: string }[] };
          if (editUnread.isError) {
            unreadEditErrorText = editUnread.content?.[0]?.text ?? "error";
          }

          // Editing ¶1 (which WAS read via read_mind in turn 1) must still be allowed!
          const editRead = (await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: targetMindId,
              version: versionFromFirst,
              changes: [{ paragraph: "¶1", text: "Updated paragraph 1 that was read." }],
            },
          })) as { isError?: boolean };
          firstParagraphEditOk = editRead.isError !== true;
          return { kind: "finished", reply: "Checked." };
        } finally {
          await agent.close();
        }
      },
    );

    try {
      const mind = await core.createMind({ title: "Partial read", folderId: folder.id });
      const client = await connectToMind(core, mind.id);
      writeMind(client, [
        note("Paragraph one."),
        note("Paragraph two."),
        note("Paragraph three."),
        note("Paragraph four."),
      ]);
      await client.settled();

      const first = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        words: "Review paragraph one",
      });
      expect(first.kind).toBe("started");
      if (first.kind !== "started") throw new Error("expected started");
      const end1 = await waitEnd(first.turnId);
      expect(end1.state).toBe("failed");

      // Turn 2 uses check purpose so no fresh preloaded note overwrites version knowledge before testing.
      const second = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        conversationId: first.conversationId,
        words: "Check this note",
        purpose: { kind: "check" },
      });
      expect(second.kind).toBe("started");
      if (second.kind !== "started") throw new Error("expected started");
      await waitEnd(second.turnId);

      expect(unreadEditErrorText).toContain("haven’t read ¶4");
      expect(firstParagraphEditOk).toBe(true);
    } finally {
      core.close();
    }
  });

  // Point 4: each request's preloaded note settles by its own outcome, not by the last request of the run.
  it("settles each request's preloaded note by its own outcome when two requests share a run", async () => {
    let runNo = 0;
    let targetMindId = "";
    let landedVersion = "";
    let editAfterLandedOk = false;
    let runEntered!: () => void;
    const waitRunEntered = new Promise<void>((r) => {
      runEntered = r;
    });
    let releaseSecond!: () => void;
    const waitSecondRelease = new Promise<void>((r) => {
      releaseSecond = r;
    });

    const { core, folder, pairing, waitEnd } = await setupCoreHarness(
      async (request, delivered) => {
        runNo += 1;
        const agent = await connectLegacyAgent(request.server);
        try {
          if (runNo === 1) {
            const preloaded = extractPreloadedNote(delivered);
            expect(preloaded).not.toBeNull();
            targetMindId = preloaded?.mindId ?? "";
            landedVersion = preloaded?.version ?? "";
            runEntered();
            await waitSecondRelease;
            let sent: { id: string; prompt: string }[] = [];
            await vi.waitFor(() => {
              const batch: { id: string; prompt: string }[] = [];
              request.own?.meanwhile?.((id, prompt) =>
                batch.push({ id, prompt: typeof prompt === "function" ? prompt() : prompt }),
              );
              sent = batch;
              expect(sent).toHaveLength(1);
            });
            // Turn 1 lands via mid-run "answered" event, then the same run takes Turn 2 which FAILS.
            request.progress?.({
              kind: "answered",
              end: { kind: "finished", reply: "First landed." },
            });
            const next = sent[0];
            if (next) request.progress?.({ kind: "taken", id: next.id });
            return { kind: "failed", reason: "timeout" };
          }
          // Run 2 (check purpose: no new preloaded note): Turn 1's landed preloaded version MUST still be known.
          const edit = (await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: targetMindId,
              version: landedVersion,
              changes: [{ paragraph: "¶1", text: "Updated after first turn landed." }],
            },
          })) as { isError?: boolean };
          editAfterLandedOk = edit.isError !== true;
          return { kind: "finished", reply: "Done." };
        } finally {
          await agent.close();
        }
      },
    );

    try {
      const mind = await core.createMind({ title: "Two turns one run", folderId: folder.id });
      const client = await connectToMind(core, mind.id);
      writeMind(client, [note("First line."), note("Second line.")]);
      await client.settled();

      const t1 = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        words: "First request",
      });
      expect(t1.kind).toBe("started");
      if (t1.kind !== "started") throw new Error("expected started");
      await waitRunEntered;

      // Queue a second request into the same running session (with check purpose so it doesn't preload again).
      const t2 = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        conversationId: t1.conversationId,
        words: "Check this note",
        purpose: { kind: "check" },
      });
      expect(t2.kind).toBe("sent");
      if (t2.kind !== "sent") throw new Error("expected sent");
      await core.sendNowInNote(t1.conversationId, t2.turnId);
      releaseSecond();
      const e1 = await waitEnd(t1.turnId);
      const e2 = await waitEnd(t2.turnId);
      expect(e1.state).toBe("landed");
      expect(e2.state).toBe("failed");
      expect(runNo).toBe(1);

      // Next turn verifies Turn 1's landed preloaded text stayed known despite Turn 2 failing in the same run.
      const t3 = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        conversationId: t1.conversationId,
        words: "Check this note again",
        purpose: { kind: "check" },
      });
      expect(t3.kind).toBe("started");
      if (t3.kind === "started") await waitEnd(t3.turnId);

      expect(editAfterLandedOk).toBe(true);
    } finally {
      core.close();
    }
  });

  // Point 5: when a cited Document becomes shared before delivery, newer settled state is kept so edits aren't refused.
  it("keeps the refreshed settled state when a cited Document becomes shared before preloaded delivery", async () => {
    let beforeDeliver!: () => Promise<void>;
    let editSucceeded = false;

    const { core, folder, pairing, waitEnd } = await setupCoreHarness(
      async (request) => {
        await beforeDeliver();
        const delivered = request.deliverPrompt ? request.deliverPrompt() : request.prompt;
        const preloaded = extractPreloadedNote(delivered);
        expect(preloaded).not.toBeNull();
        const agent = await connectLegacyAgent(request.server);
        try {
          const proposed = (await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: preloaded?.mindId,
              version: preloaded?.version,
              changes: [{ paragraph: "¶1", text: "Updated cited sentence [kept:1]." }],
            },
          })) as { isError?: boolean; content?: { text?: string }[] };
          editSucceeded = proposed.isError !== true;
          return { kind: "finished", reply: "Updated." };
        } finally {
          await agent.close();
        }
      },
      { shareFolders: "folder-only", autoDeliver: false },
    );

    try {
      const otherFolder = await core.createLibraryGroup({ name: "Extra", description: "" });
      const sources = await createSourceFolder();
      const [doc] = await addAndProcess(core, [
        await writeSourceFile(sources, "report.md", "Quarterly revenue reached 4.2 million."),
      ]);
      if (!doc) throw new Error("missing doc");
      await core.assignDocumentGroup(doc.id, otherFolder.id);

      const mind = await core.createMind({ title: "Cited note", folderId: folder.id });
      const client = await connectToMind(core, mind.id);
      writeMind(client, [
        {
          type: "paragraph",
          attrs: { id: "p-cited" },
          content: [
            { type: "text", text: "Quarterly revenue reached 4.2 million." },
            {
              type: CITATION_NODE,
              attrs: {
                id: randomUUID(),
                documentId: doc.id,
                documentName: doc.name,
                passageId: "p-1",
                quote: "Quarterly revenue reached 4.2 million.",
                location: "p. 1",
                check: "found",
              },
            },
          ],
        },
      ]);
      await client.settled();

      // Share otherFolder AFTER prepare (which happens inside askInNote) and BEFORE deliverPrompt!
      beforeDeliver = async () => {
        await core.updateAgent(pairing.id, { folderIds: [folder.id, otherFolder.id] });
      };

      const ask = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        words: "Tighten the opening sentence.",
      });
      expect(ask.kind).toBe("started");
      if (ask.kind !== "started") throw new Error("expected started");
      await waitEnd(ask.turnId);

      expect(editSucceeded).toBe(true);
    } finally {
      core.close();
    }
  });

  // Point 6: a waiting "the User typed here" line is consumed only when read_mind succeeds.
  it("preserves the waiting kept-typing notice when a named read_mind fails on invalid boundaries", async () => {
    let runNo = 0;
    let secondReadKept: string | undefined;

    const { core, folder, pairing, launch, waitEnd } = await setupCoreHarness(async (request) => {
      runNo += 1;
      const agent = await connectLegacyAgent(request.server);
      try {
        const mindId = /\(mindId: ([^)]+)\)/.exec(request.prompt)?.[1] ?? "";
        if (runNo === 1) {
          const read = structured<{ version: string }>(
            await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
          );
          structured(
            await agent.callTool({
              name: "propose_changes",
              arguments: {
                mindId,
                version: read.version,
                changes: [{ paragraph: "¶2", remove: true }],
              },
            }),
          );
          return { kind: "finished", reply: "Removed." };
        }
        const failed = (await agent.callTool({
          name: "read_mind",
          arguments: { mindId, named: true, from: "not-a-valid-heading-or-paragraph" },
        })) as { isError?: boolean };
        expect(failed.isError).toBe(true);

        const ok = structured<{ kept?: string }>(
          await agent.callTool({
            name: "read_mind",
            arguments: { mindId, named: true },
          }),
        );
        secondReadKept = ok.kept;
        return { kind: "finished", reply: "Read." };
      } finally {
        await agent.close();
      }
    });

    try {
      const agentInit = await connectLegacyAgent(launch);
      let aiMindId = "";
      try {
        const created = structured<{ mindId: string }>(
          await agentInit.callTool({
            name: "create_mind",
            arguments: {
              title: "AI Draft",
              folderId: folder.id,
              markdown: "First paragraph.\n\nSecond paragraph to keep.\n\nThird paragraph.",
            },
          }),
        );
        aiMindId = created.mindId;
      } finally {
        await agentInit.close();
      }

      // Open a window doc holding concurrent User typing in paragraph 2.
      const doc = new Y.Doc();
      const incoming: Uint8Array[] = [];
      const outgoing: Uint8Array[] = [];
      core.on("mind.update", (ev) => {
        if (ev.mindId === aiMindId) incoming.push(ev.update);
      });
      doc.on("update", (update: Uint8Array, origin: unknown) => {
        if (origin !== FROM_CORE) outgoing.push(update);
      });
      Y.applyUpdate(doc, (await core.openMind(aiMindId)).state, FROM_CORE);
      const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
      const p2Text = (blocks.get(2) as Y.XmlElement).get(0) as Y.XmlText;
      p2Text.insert(p2Text.length, " User still typing.");

      const t1 = await core.askInNote({
        mindId: aiMindId,
        pairingId: pairing.id,
        words: "Remove the second paragraph",
      });
      if (t1.kind !== "started") throw new Error("expected started");
      await waitEnd(t1.turnId);
      for (const update of outgoing.splice(0)) await core.applyMindUpdate(aiMindId, update);
      for (const update of incoming.splice(0)) {
        const repair = applyKeepingTyping(doc, update, FROM_CORE);
        if (repair) await core.applyMindUpdate(aiMindId, repair);
      }

      // Use check purpose so preloaded note does not consume the flag before read_mind runs.
      const t2 = await core.askInNote({
        mindId: aiMindId,
        pairingId: pairing.id,
        conversationId: t1.conversationId,
        words: "Check this note",
        purpose: { kind: "check" },
      });
      if (t2.kind !== "started") throw new Error("expected started");
      await waitEnd(t2.turnId);

      expect(secondReadKept).toBeTruthy();
    } finally {
      core.close();
    }
  });

  // Regression 1: selecting an item deep inside a >12k-char list, blockquote, or task list centers on that item.
  it("centers a long list, blockquote, or task list on the selected item for both real selectedForRequest and legacy container ids", async () => {
    const schema = getSchema(noteExtensions());
    const selectInBlock = (content: JSONContent[], blockId: string, needle: string) => {
      const doc = schema.nodeFromJSON({ type: "doc", content });
      const base = EditorState.create({ doc });
      let found: { from: number; to: number } | null = null;
      base.doc.descendants((node, pos) => {
        if (found) return false;
        if (node.attrs.id !== blockId || !node.isTextblock) return true;
        const text = node.textBetween(0, node.content.size, " ", () => NODE_CHARACTER);
        const index = text.indexOf(needle);
        if (index >= 0) found = { from: pos + 1 + index, to: pos + 1 + index + needle.length };
        return false;
      });
      if (!found) throw new Error(`Could not find ${needle} in ${blockId}`);
      const span = found as { from: number; to: number };
      return base.apply(base.tr.setSelection(TextSelection.create(base.doc, span.from, span.to)));
    };

    const prompts: string[] = [];
    const { core, folder, pairing, waitEnd } = await setupCoreHarness(
      async (_request, delivered) => {
        prompts.push(delivered);
        return { kind: "finished", reply: "Ok." };
      },
    );

    try {
      const pad =
        "Operational berth maintenance log entry with routine inspection commentary and harbour tide observations.";

      const cases: {
        title: string;
        containerId: string;
        targetId: string;
        targetNeedle: string;
        content: JSONContent[];
        beforePrefix: string;
        afterSuffix: string;
      }[] = [
        (() => {
          const items = Array.from({ length: 200 }, (_, i) => `List item ${i + 1}: ${pad}`);
          return {
            title: "200-item list",
            containerId: "long-bullet-list",
            targetId: "bl-item-149",
            targetNeedle: "List item 150:",
            content: [
              {
                type: "bulletList",
                attrs: { id: "long-bullet-list" },
                content: items.map((text, i) => ({
                  type: "listItem",
                  content: [
                    {
                      type: "paragraph",
                      attrs: { id: `bl-item-${i}` },
                      content: [{ type: "text", text }],
                    },
                  ],
                })),
              },
            ],
            beforePrefix: items.slice(0, 149).join(" "),
            afterSuffix: items.slice(150).join(" "),
          };
        })(),
        (() => {
          const paras = Array.from({ length: 150 }, (_, i) => `Quoted clause ${i + 1}: ${pad}`);
          return {
            title: "150-paragraph quote",
            containerId: "long-blockquote",
            targetId: "bq-p-109",
            targetNeedle: "Quoted clause 110:",
            content: [
              {
                type: "blockquote",
                attrs: { id: "long-blockquote" },
                content: paras.map((text, i) => ({
                  type: "paragraph",
                  attrs: { id: `bq-p-${i}` },
                  content: [{ type: "text", text }],
                })),
              },
            ],
            beforePrefix: paras.slice(0, 109).join(" "),
            afterSuffix: paras.slice(110).join(" "),
          };
        })(),
        (() => {
          const tasks = Array.from({ length: 150 }, (_, i) => `Task step ${i + 1}: ${pad}`);
          return {
            title: "150-item task list",
            containerId: "long-task-list",
            targetId: "tl-item-109",
            targetNeedle: "Task step 110:",
            content: [
              {
                type: "taskList",
                attrs: { id: "long-task-list" },
                content: tasks.map((text, i) => ({
                  type: "taskItem",
                  attrs: { checked: false },
                  content: [
                    {
                      type: "paragraph",
                      attrs: { id: `tl-item-${i}` },
                      content: [{ type: "text", text }],
                    },
                  ],
                })),
              },
            ],
            beforePrefix: tasks.slice(0, 109).join(" "),
            afterSuffix: tasks.slice(110).join(" "),
          };
        })(),
      ];

      for (const each of cases) {
        const mind = await core.createMind({ title: each.title, folderId: folder.id });
        const client = await connectToMind(core, mind.id);
        writeMind(client, each.content);
        await client.settled();

        // Real selectedForRequest output (what the app really sends).
        const selected = selectedForRequest(
          selectInBlock(each.content, each.targetId, each.targetNeedle),
        );
        expect(selected, each.title).not.toBeNull();
        const aReal = await core.askInNote({
          mindId: mind.id,
          pairingId: pairing.id,
          words: "Tighten this item",
          quote: selected?.quote ?? "",
          selection: selected?.selection,
        });
        expect(aReal.kind).toBe("started");
        if (aReal.kind !== "started") throw new Error("expected started");
        await waitEnd(aReal.turnId);
        const realPrompt = prompts.at(-1) ?? "";
        const realPreloaded = extractPreloadedNote(realPrompt);
        expect(realPreloaded?.markdown ?? "", `${each.title} real`).toContain(each.targetNeedle);
        expect(realPreloaded?.markdown ?? "", `${each.title} real`).not.toContain("¶1 ");
        expect(realPrompt, `${each.title} real`).toContain("around the selection");

        // Legacy stored request: top-level container blockId with quote.
        const aLegacyQuote = await core.askInNote({
          mindId: mind.id,
          pairingId: pairing.id,
          words: "Tighten legacy quoted item",
          quote: each.targetNeedle,
          selection: [
            { blockId: each.containerId, before: each.beforePrefix, after: each.afterSuffix },
          ],
        });
        expect(aLegacyQuote.kind).toBe("started");
        if (aLegacyQuote.kind !== "started") throw new Error("expected started");
        await waitEnd(aLegacyQuote.turnId);
        const legacyQuotePrompt = prompts.at(-1) ?? "";
        const legacyQuotePreloaded = extractPreloadedNote(legacyQuotePrompt);
        expect(legacyQuotePreloaded?.markdown ?? "", `${each.title} legacy quote`).toContain(
          each.targetNeedle,
        );
        expect(legacyQuotePreloaded?.markdown ?? "", `${each.title} legacy quote`).not.toContain(
          "¶1 ",
        );

        // Legacy stored request: top-level container blockId with before/after words only (no quote).
        const aLegacyContext = await core.askInNote({
          mindId: mind.id,
          pairingId: pairing.id,
          words: "Tighten legacy context item",
          selection: [
            { blockId: each.containerId, before: each.beforePrefix, after: each.afterSuffix },
          ],
        });
        expect(aLegacyContext.kind).toBe("started");
        if (aLegacyContext.kind !== "started") throw new Error("expected started");
        await waitEnd(aLegacyContext.turnId);
        const legacyCtxPrompt = prompts.at(-1) ?? "";
        const legacyCtxPreloaded = extractPreloadedNote(legacyCtxPrompt);
        expect(legacyCtxPreloaded?.markdown ?? "", `${each.title} legacy before/after`).toContain(
          each.targetNeedle,
        );
        expect(
          legacyCtxPreloaded?.markdown ?? "",
          `${each.title} legacy before/after`,
        ).not.toContain("¶1 ");
      }
    } finally {
      core.close();
    }
  });

  // Regression 2: when A fails after B was delivered at the same Note version, B can still edit what it was sent.
  it("keeps request B's delivered text when request A fails first in the same run (long note, short note, and after earlier read)", async () => {
    const makeLongNote = () =>
      Array.from({ length: 200 }, (_, i) =>
        note(
          `Paragraph ${i + 1}: Detailed marine terminal dispatch record with routine berth allocations and tide tables.`,
        ),
      );

    // Case 2a: long note, A near ¶20, B near ¶180, B delivered before A fails (timeout), B edits ¶180 (ok) and ¶20 (refused).
    {
      let bEdit180Ok = false;
      let bEdit20Err = "";
      let runEntered!: () => void;
      const waitRunEntered = new Promise<void>((r) => {
        runEntered = r;
      });
      let releaseQueued!: () => void;
      const waitQueued = new Promise<void>((r) => {
        releaseQueued = r;
      });

      const { core, folder, pairing, waitEnd } = await setupCoreHarness(
        async (request, delivered) => {
          const preloadedA = extractPreloadedNote(delivered);
          expect(preloadedA?.markdown ?? "").toContain("Paragraph 20:");
          runEntered();
          await waitQueued;
          let queued: { id: string; prompt: string }[] = [];
          await vi.waitFor(() => {
            const batch: { id: string; prompt: string }[] = [];
            request.own?.meanwhile?.((id, prompt) =>
              batch.push({ id, prompt: typeof prompt === "function" ? prompt() : prompt }),
            );
            queued = batch;
            expect(queued).toHaveLength(1);
          });
          const preloadedB = extractPreloadedNote(queued[0]?.prompt ?? "");
          expect(preloadedB?.markdown ?? "").toContain("Paragraph 180:");
          expect(preloadedB?.version).toBe(preloadedA?.version);

          // A fails (timeout) AFTER B's prompt was already delivered, then B is taken!
          request.progress?.({
            kind: "answered",
            end: { kind: "failed", reason: "timeout" },
          });
          const next = queued[0];
          if (next) request.progress?.({ kind: "taken", id: next.id });

          const agent = await connectLegacyAgent(request.server);
          try {
            const edit20 = (await agent.callTool({
              name: "propose_changes",
              arguments: {
                mindId: preloadedB?.mindId,
                version: preloadedB?.version,
                changes: [{ paragraph: "¶20", text: "Should fail because A failed." }],
              },
            })) as { isError?: boolean; content?: { text?: string }[] };
            if (edit20.isError) bEdit20Err = edit20.content?.[0]?.text ?? "error";

            const edit180 = (await agent.callTool({
              name: "propose_changes",
              arguments: {
                mindId: preloadedB?.mindId,
                version: preloadedB?.version,
                changes: [{ paragraph: "¶180", text: "Updated paragraph 180 by request B." }],
              },
            })) as { isError?: boolean };
            bEdit180Ok = edit180.isError !== true;
            return { kind: "finished", reply: "Updated paragraph 180." };
          } finally {
            await agent.close();
          }
        },
      );

      try {
        const mind = await core.createMind({ title: "Long A fail B edit", folderId: folder.id });
        const client = await connectToMind(core, mind.id);
        writeMind(client, makeLongNote());
        await client.settled();

        const tA = await core.askInNote({
          mindId: mind.id,
          pairingId: pairing.id,
          words: "Review paragraph 20",
          caret: "Paragraph 20:",
        });
        if (tA.kind !== "started") throw new Error("expected started");
        await waitRunEntered;

        const tB = await core.askInNote({
          mindId: mind.id,
          pairingId: pairing.id,
          conversationId: tA.conversationId,
          words: "Edit paragraph 180",
          caret: "Paragraph 180:",
        });
        expect(tB.kind).toBe("sent");
        if (tB.kind !== "sent") throw new Error("expected sent");
        await core.sendNowInNote(tA.conversationId, tB.turnId);
        releaseQueued();

        const eA = await waitEnd(tA.turnId);
        const eB = await waitEnd(tB.turnId);
        expect(eA.state).toBe("failed");
        expect(eB.state).toBe("landed");
        expect(bEdit180Ok).toBe(true);
        expect(bEdit20Err).toContain("haven’t read ¶20");
      } finally {
        core.close();
      }
    }

    // Case 2b: short note where both A and B were sent the whole note, A fails with no reply, B edits ¶2.
    {
      let bEditOk = false;
      let runEntered!: () => void;
      const waitRunEntered = new Promise<void>((r) => {
        runEntered = r;
      });
      let releaseQueued!: () => void;
      const waitQueued = new Promise<void>((r) => {
        releaseQueued = r;
      });

      const { core, folder, pairing, waitEnd } = await setupCoreHarness(
        async (request, delivered) => {
          const preloadedA = extractPreloadedNote(delivered);
          expect(preloadedA).not.toBeNull();
          runEntered();
          await waitQueued;
          let queued: { id: string; prompt: string }[] = [];
          await vi.waitFor(() => {
            const batch: { id: string; prompt: string }[] = [];
            request.own?.meanwhile?.((id, prompt) =>
              batch.push({ id, prompt: typeof prompt === "function" ? prompt() : prompt }),
            );
            queued = batch;
            expect(queued).toHaveLength(1);
          });
          const preloadedB = extractPreloadedNote(queued[0]?.prompt ?? "");
          expect(preloadedB?.version).toBe(preloadedA?.version);

          // A fails with no reply AFTER B was delivered, then B is taken.
          request.progress?.({
            kind: "answered",
            end: { kind: "finished", reply: "" },
          });
          const next = queued[0];
          if (next) request.progress?.({ kind: "taken", id: next.id });

          const agent = await connectLegacyAgent(request.server);
          try {
            const edit = (await agent.callTool({
              name: "propose_changes",
              arguments: {
                mindId: preloadedB?.mindId,
                version: preloadedB?.version,
                changes: [{ paragraph: "¶2", text: "Short note updated by B." }],
              },
            })) as { isError?: boolean };
            bEditOk = edit.isError !== true;
            return { kind: "finished", reply: "Updated." };
          } finally {
            await agent.close();
          }
        },
      );

      try {
        const mind = await core.createMind({ title: "Short A fail B edit", folderId: folder.id });
        const client = await connectToMind(core, mind.id);
        writeMind(client, [note("Short line one."), note("Short line two.")]);
        await client.settled();

        const tA = await core.askInNote({
          mindId: mind.id,
          pairingId: pairing.id,
          words: "First short ask",
        });
        if (tA.kind !== "started") throw new Error("expected started");
        await waitRunEntered;

        const tB = await core.askInNote({
          mindId: mind.id,
          pairingId: pairing.id,
          conversationId: tA.conversationId,
          words: "Second short ask",
        });
        if (tB.kind !== "sent") throw new Error("expected sent");
        await core.sendNowInNote(tA.conversationId, tB.turnId);
        releaseQueued();

        const eA = await waitEnd(tA.turnId);
        const eB = await waitEnd(tB.turnId);
        expect(eA.state).toBe("failed");
        expect(eB.state).toBe("landed");
        expect(bEditOk).toBe(true);
      } finally {
        core.close();
      }
    }

    // Case 2c: after an earlier read of ¶1–3, A near ¶20 fails after B near ¶180 was delivered -> B edits ¶180 and ¶2.
    {
      let runNo = 0;
      let bEdit180Ok = false;
      let bEdit2Ok = false;
      let run2Entered!: () => void;
      const waitRun2Entered = new Promise<void>((r) => {
        run2Entered = r;
      });
      let releaseQueued!: () => void;
      const waitQueued = new Promise<void>((r) => {
        releaseQueued = r;
      });

      const { core, folder, pairing, waitEnd } = await setupCoreHarness(
        async (request, delivered) => {
          runNo += 1;
          const agent = await connectLegacyAgent(request.server);
          try {
            if (runNo === 1) {
              const mindId = /\(mindId: ([^)]+)\)/.exec(request.prompt)?.[1] ?? "";
              structured(
                await agent.callTool({
                  name: "read_mind",
                  arguments: { mindId, named: true, from: "¶1", to: "¶3" },
                }),
              );
              return { kind: "finished", reply: "Read 1-3." };
            }
            const preloadedA = extractPreloadedNote(delivered);
            expect(preloadedA?.markdown ?? "").toContain("Paragraph 20:");
            run2Entered();
            await waitQueued;
            let queued: { id: string; prompt: string }[] = [];
            await vi.waitFor(() => {
              const batch: { id: string; prompt: string }[] = [];
              request.own?.meanwhile?.((id, prompt) =>
                batch.push({ id, prompt: typeof prompt === "function" ? prompt() : prompt }),
              );
              queued = batch;
              expect(queued).toHaveLength(1);
            });
            const preloadedB = extractPreloadedNote(queued[0]?.prompt ?? "");
            expect(preloadedB?.markdown ?? "").toContain("Paragraph 180:");

            request.progress?.({
              kind: "answered",
              end: { kind: "failed", reason: "timeout" },
            });
            const next = queued[0];
            if (next) request.progress?.({ kind: "taken", id: next.id });

            const editBoth = (await agent.callTool({
              name: "propose_changes",
              arguments: {
                mindId: preloadedB?.mindId,
                version: preloadedB?.version,
                changes: [
                  { paragraph: "¶180", text: "Updated 180 after earlier read." },
                  { paragraph: "¶2", text: "Updated 2 from earlier read." },
                ],
              },
            })) as { isError?: boolean };
            bEdit180Ok = editBoth.isError !== true;
            bEdit2Ok = editBoth.isError !== true;

            return { kind: "finished", reply: "Updated both." };
          } finally {
            await agent.close();
          }
        },
      );

      try {
        const mind = await core.createMind({
          title: "Earlier read then A fail",
          folderId: folder.id,
        });
        const client = await connectToMind(core, mind.id);
        writeMind(client, makeLongNote());
        await client.settled();

        // Run 1 reads ¶1–3 without preloading (check purpose).
        const t0 = await core.askInNote({
          mindId: mind.id,
          pairingId: pairing.id,
          words: "Check this note",
          purpose: { kind: "check" },
        });
        if (t0.kind !== "started") throw new Error("expected started");
        await waitEnd(t0.turnId);

        const tA = await core.askInNote({
          mindId: mind.id,
          pairingId: pairing.id,
          conversationId: t0.conversationId,
          words: "Review paragraph 20",
          caret: "Paragraph 20:",
        });
        if (tA.kind !== "started") throw new Error("expected started");
        await waitRun2Entered;

        const tB = await core.askInNote({
          mindId: mind.id,
          pairingId: pairing.id,
          conversationId: t0.conversationId,
          words: "Edit paragraph 180",
          caret: "Paragraph 180:",
        });
        if (tB.kind !== "sent") throw new Error("expected sent");
        await core.sendNowInNote(t0.conversationId, tB.turnId);
        releaseQueued();

        const eA = await waitEnd(tA.turnId);
        const eB = await waitEnd(tB.turnId);
        expect(eA.state).toBe("failed");
        expect(eB.state).toBe("landed");
        expect(bEdit180Ok).toBe(true);
        expect(bEdit2Ok).toBe(true);
      } finally {
        core.close();
      }
    }
  });

  // Regression 3: a failed request that read something keeps earlier reads from an older version with the same settled text.
  it("keeps earlier reads from an older version with the same settled text after a failed partial read", async () => {
    const runScenario = async (
      run2Caret: string,
      run2Read: string,
      run2UnreadPreloaded: string,
    ) => {
      let runNo = 0;
      let targetMindId = "";
      let run2Version = "";
      let edit5Ok = false;
      let editReadOk = false;
      let editUnreadErr = "";

      const { core, folder, pairing, waitEnd } = await setupCoreHarness(
        async (request, delivered) => {
          runNo += 1;
          const agent = await connectLegacyAgent(request.server);
          try {
            if (runNo === 1) {
              targetMindId = /\(mindId: ([^)]+)\)/.exec(request.prompt)?.[1] ?? "";
              const read = structured<{ version: string }>(
                await agent.callTool({
                  name: "read_mind",
                  arguments: { mindId: targetMindId, named: true, from: "¶1", to: "¶10" },
                }),
              );
              structured(
                await agent.callTool({
                  name: "propose_changes",
                  arguments: {
                    mindId: targetMindId,
                    version: read.version,
                    changes: [{ paragraph: "¶9", text: "Changed paragraph 9 in run 1." }],
                  },
                }),
              );
              return { kind: "finished", reply: "Proposed change on 9." };
            }
            if (runNo === 2) {
              const preloaded = extractPreloadedNote(delivered);
              expect(preloaded).not.toBeNull();
              run2Version = preloaded?.version ?? "";
              structured(
                await agent.callTool({
                  name: "read_mind",
                  arguments: {
                    mindId: targetMindId,
                    named: true,
                    from: run2Read,
                    to: run2Read,
                  },
                }),
              );
              return { kind: "failed", reason: "timeout" };
            }
            const editUnread = (await agent.callTool({
              name: "propose_changes",
              arguments: {
                mindId: targetMindId,
                version: run2Version,
                changes: [{ paragraph: run2UnreadPreloaded, text: "Unread preloaded edit." }],
              },
            })) as { isError?: boolean; content?: { text?: string }[] };
            if (editUnread.isError) editUnreadErr = editUnread.content?.[0]?.text ?? "error";

            const editBoth = (await agent.callTool({
              name: "propose_changes",
              arguments: {
                mindId: targetMindId,
                version: run2Version,
                changes: [
                  { paragraph: "¶5", text: "Updated paragraph 5 in run 3." },
                  { paragraph: run2Read, text: "Updated real-read paragraph in run 3." },
                ],
              },
            })) as { isError?: boolean };
            edit5Ok = editBoth.isError !== true;
            editReadOk = editBoth.isError !== true;

            return { kind: "finished", reply: "Run 3 done." };
          } finally {
            await agent.close();
          }
        },
      );

      try {
        const mind = await core.createMind({
          title: `Rollback keeps earlier reads (${run2Caret})`,
          folderId: folder.id,
        });
        const client = await connectToMind(core, mind.id);
        writeMind(
          client,
          Array.from({ length: 200 }, (_, i) =>
            note(
              `Paragraph ${i + 1}: Routine maritime dispatch commentary with harbour berth timing notes.`,
            ),
          ),
        );
        await client.settled();

        // Run 1 reads ¶1–10 and proposes a change to ¶9.
        const t1 = await core.askInNote({
          mindId: mind.id,
          pairingId: pairing.id,
          words: "Check this note",
          purpose: { kind: "check" },
        });
        if (t1.kind !== "started") throw new Error("expected started");
        await waitEnd(t1.turnId);

        // Run 2 is preloaded near run2Caret, reads run2Read, and fails.
        const t2 = await core.askInNote({
          mindId: mind.id,
          pairingId: pairing.id,
          conversationId: t1.conversationId,
          words: `Look near ${run2Caret}`,
          caret: run2Caret,
        });
        if (t2.kind !== "started") throw new Error("expected started");
        const e2 = await waitEnd(t2.turnId);
        expect(e2.state).toBe("failed");

        // Run 3 (no preload) edits ¶5 (from Run 1) and run2Read (from Run 2's read_mind).
        const t3 = await core.askInNote({
          mindId: mind.id,
          pairingId: pairing.id,
          conversationId: t1.conversationId,
          words: "Check this note again",
          purpose: { kind: "check" },
        });
        if (t3.kind !== "started") throw new Error("expected started");
        await waitEnd(t3.turnId);

        expect(edit5Ok, `${run2Caret}: edit ¶5`).toBe(true);
        expect(editReadOk, `${run2Caret}: edit ${run2Read}`).toBe(true);
        expect(editUnreadErr, `${run2Caret}: unread ${run2UnreadPreloaded}`).toContain(
          `haven’t read ${run2UnreadPreloaded}`,
        );
      } finally {
        core.close();
      }
    };

    await runScenario("Paragraph 180:", "¶170", "¶180");
    await runScenario("Paragraph 20:", "¶50", "¶20");
  });

  // Narrow case of Regression 3: request B built but never taken, User typed in between, run fails -> later edit at B's version refused.
  it("refuses an edit at a queued request's version when it was built after User typing, never taken, and the run failed", async () => {
    let runNo = 0;
    let versionB = "";
    let targetMindId = "";
    let laterEditRefused = false;
    let runEntered!: () => void;
    const waitRunEntered = new Promise<void>((r) => {
      runEntered = r;
    });
    let releaseQueued!: () => void;
    const waitQueued = new Promise<void>((r) => {
      releaseQueued = r;
    });

    const { core, folder, pairing, waitEnd } = await setupCoreHarness(
      async (request, delivered) => {
        runNo += 1;
        if (runNo === 1) {
          const preloadedA = extractPreloadedNote(delivered);
          expect(preloadedA).not.toBeNull();
          targetMindId = preloadedA?.mindId ?? "";
          runEntered();
          await waitQueued;
          let queued: { id: string; prompt: string }[] = [];
          await vi.waitFor(() => {
            const batch: { id: string; prompt: string }[] = [];
            request.own?.meanwhile?.((id, prompt) =>
              batch.push({ id, prompt: typeof prompt === "function" ? prompt() : prompt }),
            );
            queued = batch;
            expect(queued).toHaveLength(1);
          });
          const preloadedB = extractPreloadedNote(queued[0]?.prompt ?? "");
          expect(preloadedB).not.toBeNull();
          expect(preloadedB?.version).not.toBe(preloadedA?.version);
          versionB = preloadedB?.version ?? "";
          // Fail WITHOUT taking B!
          return { kind: "failed", reason: "timeout" };
        }
        const agent = await connectLegacyAgent(request.server);
        try {
          const edit = (await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: targetMindId,
              version: versionB,
              changes: [{ paragraph: "¶1", text: "Should be refused." }],
            },
          })) as { isError?: boolean };
          laterEditRefused = edit.isError === true;
          return { kind: "finished", reply: "Done." };
        } finally {
          await agent.close();
        }
      },
    );

    try {
      const mind = await core.createMind({ title: "Never taken B", folderId: folder.id });
      const client = await connectToMind(core, mind.id);
      writeMind(client, [note("Original line one."), note("Original line two.")]);
      await client.settled();

      const tA = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        words: "First request",
      });
      if (tA.kind !== "started") throw new Error("expected started");
      await waitRunEntered;

      // User types while A is running, creating a new Note version for B.
      writeMind(client, [note("User edited line one."), note("Original line two.")]);
      await client.settled();

      const tB = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        conversationId: tA.conversationId,
        words: "Queued request B",
      });
      if (tB.kind !== "sent") throw new Error("expected sent");
      await core.sendNowInNote(tA.conversationId, tB.turnId);
      releaseQueued();

      const eA = await waitEnd(tA.turnId);
      expect(eA.state).toBe("failed");

      const t2 = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        conversationId: tA.conversationId,
        words: "Check this note",
        purpose: { kind: "check" },
      });
      if (t2.kind !== "started") throw new Error("expected started");
      await waitEnd(t2.turnId);

      expect(laterEditRefused).toBe(true);
    } finally {
      core.close();
    }
  });

  // Guard: settling by turnId keeps B's pending rollback intact when A lands first, so B failing still rolls B back.
  it("settles by request id so request A landing does not discard request B's rollback before B fails", async () => {
    let runNo = 0;
    let targetMindId = "";
    let sharedVersion = "";
    let edit20Ok = false;
    let edit180Err = "";
    let runEntered!: () => void;
    const waitRunEntered = new Promise<void>((r) => {
      runEntered = r;
    });
    let releaseQueued!: () => void;
    const waitQueued = new Promise<void>((r) => {
      releaseQueued = r;
    });

    const { core, folder, pairing, waitEnd } = await setupCoreHarness(
      async (request, delivered) => {
        runNo += 1;
        if (runNo === 1) {
          const preloadedA = extractPreloadedNote(delivered);
          expect(preloadedA?.markdown ?? "").toContain("Paragraph 20:");
          targetMindId = preloadedA?.mindId ?? "";
          sharedVersion = preloadedA?.version ?? "";
          runEntered();
          await waitQueued;
          let queued: { id: string; prompt: string }[] = [];
          await vi.waitFor(() => {
            const batch: { id: string; prompt: string }[] = [];
            request.own?.meanwhile?.((id, prompt) =>
              batch.push({ id, prompt: typeof prompt === "function" ? prompt() : prompt }),
            );
            queued = batch;
            expect(queued).toHaveLength(1);
          });
          const preloadedB = extractPreloadedNote(queued[0]?.prompt ?? "");
          expect(preloadedB?.markdown ?? "").toContain("Paragraph 180:");

          // A lands BEFORE B is taken; then B is taken and FAILS.
          request.progress?.({
            kind: "answered",
            end: { kind: "finished", reply: "A landed." },
          });
          const next = queued[0];
          if (next) request.progress?.({ kind: "taken", id: next.id });
          return { kind: "failed", reason: "timeout" };
        }
        const agent = await connectLegacyAgent(request.server);
        try {
          const edit180 = (await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: targetMindId,
              version: sharedVersion,
              changes: [{ paragraph: "¶180", text: "B failed so 180 must be refused." }],
            },
          })) as { isError?: boolean; content?: { text?: string }[] };
          if (edit180.isError) edit180Err = edit180.content?.[0]?.text ?? "error";

          const edit20 = (await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: targetMindId,
              version: sharedVersion,
              changes: [{ paragraph: "¶20", text: "A landed so 20 must succeed." }],
            },
          })) as { isError?: boolean };
          edit20Ok = edit20.isError !== true;
          return { kind: "finished", reply: "Checked." };
        } finally {
          await agent.close();
        }
      },
    );

    try {
      const mind = await core.createMind({ title: "Settle by turnId", folderId: folder.id });
      const client = await connectToMind(core, mind.id);
      writeMind(
        client,
        Array.from({ length: 200 }, (_, i) =>
          note(
            `Paragraph ${i + 1}: Routine maritime dispatch commentary with harbour berth timing notes.`,
          ),
        ),
      );
      await client.settled();

      const tA = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        words: "Review paragraph 20",
        caret: "Paragraph 20:",
      });
      if (tA.kind !== "started") throw new Error("expected started");
      await waitRunEntered;

      const tB = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        conversationId: tA.conversationId,
        words: "Review paragraph 180",
        caret: "Paragraph 180:",
      });
      if (tB.kind !== "sent") throw new Error("expected sent");
      await core.sendNowInNote(tA.conversationId, tB.turnId);
      releaseQueued();

      const eA = await waitEnd(tA.turnId);
      const eB = await waitEnd(tB.turnId);
      expect(eA.state).toBe("landed");
      expect(eB.state).toBe("failed");

      const t2 = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        conversationId: tA.conversationId,
        words: "Check this note",
        purpose: { kind: "check" },
      });
      if (t2.kind !== "started") throw new Error("expected started");
      await waitEnd(t2.turnId);

      expect(edit20Ok).toBe(true);
      expect(edit180Err).toContain("haven’t read ¶180");
    } finally {
      core.close();
    }
  });

  // Guards: settled.version and prompt.json comparisons in deliver, and name-only table fallback in windowNamedNote.
  it("refreshes on settled.version or prompt.json change alone, and falls back to table name only when table header exceeds maxChars", () => {
    const baseNote: NamedNote = {
      version: "v1",
      text: "¶1 First paragraph.",
      paragraphs: [
        { name: "¶1", blockId: "b1", text: "First paragraph.", held: null, users: null },
      ],
      tables: new Map(),
      outline: [],
    };

    // Guard 1: settled.version changes while note.version, prompt.kind, prompt.json, hasKept, and cited stay identical.
    let settledVersion = "s1";
    const recordedSettled: string[] = [];
    const settledState = createPreloadNoteState({
      pairingId: "p1",
      clipSummary: (t) => t,
      canReadMind: () => true,
      pipeTableAt,
      renderNamed: (mindId) => ({
        mindId,
        title: "Note",
        note: baseNote,
        settled: { version: settledVersion, kept: new Map() } as Settled,
        cited: [],
      }),
      isFresh: () => false,
      recordTold: (_mindId, _note, settled) => {
        recordedSettled.push(settled.version);
        return () => undefined;
      },
      recordDisclosure: () => undefined,
      recordActivity: () => undefined,
      reportError: (e) => {
        throw e;
      },
    });
    settledState.prepare("m1");
    expect(settledState.deliver(true, "t1")?.newlyRecorded).toBe(true);
    settledVersion = "s2";
    const afterSettled = settledState.deliver(true, "t2");
    expect(afterSettled?.newlyRecorded).toBe(true);
    expect(recordedSettled).toEqual(["s1", "s2"]);

    // Guard 2: prompt.json changes (kept text changes) while note.version, settled.version, prompt.kind, hasKept (true), and cited stay identical.
    let keptText = "Notice A";
    const jsonState = createPreloadNoteState({
      pairingId: "p1",
      clipSummary: (t) => t,
      canReadMind: () => true,
      pipeTableAt,
      renderNamed: (mindId) => ({
        mindId,
        title: "Note",
        note: baseNote,
        settled: { version: "s1", kept: new Map() } as Settled,
        cited: [],
        kept: keptText,
      }),
      isFresh: () => false,
      recordTold: () => () => undefined,
      recordDisclosure: () => undefined,
      recordActivity: () => undefined,
      reportError: (e) => {
        throw e;
      },
    });
    jsonState.prepare("m1");
    expect(jsonState.deliver(true, "t1")?.prompt.json).toContain("Notice A");
    keptText = "Notice B";
    const afterJson = jsonState.deliver(true, "t2");
    expect(afterJson?.newlyRecorded).toBe(true);
    expect(afterJson?.prompt.json).toContain("Notice B");

    // Guard 3: name-only table fallback when tableHeader + row > maxChars but tableName + row <= maxChars.
    const tableName = "¶1 (table, 3 rows)";
    const wideHeader = `| ¶2 ${"Long Header Column A ".repeat(6).trim()} | ¶3 ${"Long Header Column B ".repeat(6).trim()} |\n| --- | --- |`;
    const row1 = "| ¶4 Alpha | ¶5 100 |";
    const row2 = "| ¶6 Target Row Beta | ¶7 200 |";
    const row3 = "| ¶8 Gamma | ¶9 300 |";
    const tableMarkdown = `${tableName}\n${wideHeader}\n${row1}\n${row2}\n${row3}`;
    const tableNote: NamedNote = {
      version: "v-table",
      text: tableMarkdown,
      paragraphs: [
        { name: "¶1", blockId: "tbl-1", text: tableMarkdown, held: null, users: null },
        { name: "¶6", blockId: "r2", text: "Target Row Beta", held: null, users: null },
      ],
      tables: new Map(),
      outline: [],
    };
    const headerPlusRow = `${tableName}\n${wideHeader}\n${row2}`.length;
    const namePlusRow = `${tableName}\n${row2}`.length;
    const tightMax = Math.floor((headerPlusRow + namePlusRow) / 2);
    expect(tightMax).toBeGreaterThanOrEqual(namePlusRow);
    expect(tightMax).toBeLessThan(headerPlusRow);

    const win = windowNamedNote(tableNote, pipeTableAt, {
      quote: "Target Row Beta",
      maxChars: tightMax,
    });
    expect(win).not.toBeNull();
    expect(win?.kind).toBe("window");
    if (win?.kind === "window") {
      expect(win.markdown.length).toBeLessThanOrEqual(tightMax);
      expect(win.markdown.startsWith(`${tableName}\n`)).toBe(true);
      expect(win.markdown).toContain("Target Row Beta");
      expect(win.markdown).not.toContain("Long Header Column A");
    }
  });
});
