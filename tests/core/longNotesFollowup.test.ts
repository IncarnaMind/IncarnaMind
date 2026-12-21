/**
 * Follow-up tests for long notes and failed-request preloaded-note settling (#4886):
 * verifies all six points (each red on main before its fix).
 */
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import type { OwnAiRunner } from "../../src/core/adapters";
import { MAX_PRELOADED_NOTE_CHARS, NOTE_DATA_TAG } from "../../src/core/agents/preloadedRequest";
import {
  ALL_SHARED_ID,
  CITATION_NODE,
  MIND_CONTENT_FIELD,
  type NoteTurnEvent,
} from "../../src/core/api";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { applyKeepingTyping } from "../../src/renderer/src/keptTyping";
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
});
