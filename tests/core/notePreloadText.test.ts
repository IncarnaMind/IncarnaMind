/**
 * Preloading a Note's named text in its conversation request (#4852):
 * - English and Chinese edits (single paragraph, end addition, full rewrite) land via
 *   propose_changes directly without calling read_mind.
 * - Stale version after User typing is refused without overwriting User text.
 * - Notes over MAX_PRELOADED_NOTE_CHARS send whole paragraphs around the selection or cursor.
 * - Follow-ups always carry the Note's current text at delivery (never an "unchanged" shortcut).
 * - App-given Note text leaves the AI's last-change anchor alone for bare ¶+.
 * - Byte-limit fitting drops Note text before Transcript on limited programs (Antigravity).
 * - Walled Folders, unshared Folders, mid-delivery reach loss, and failed starts never leak text
 *   or write false read_mind Activity.
 * - Built-in examples are not counted in INDEX.txt as "Documents outside your shared Folders".
 * - Special cases: empty Note, table/chart/image parity with read_mind(named:true), Check request,
 *   and a meeting's My notes.
 */
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OwnAiRunner } from "../../src/core/adapters";
import { MAX_PRELOADED_NOTE_CHARS, NOTE_DATA_TAG } from "../../src/core/agents/preloadedRequest";
import { NO_PRELOADS, preloadsThatFit } from "../../src/core/agents/requestPreloads";
import { ALL_SHARED_ID, type NoteTurnEvent } from "../../src/core/api";
import { createFakeCapture } from "../../src/core/meetings/fakeCapture";
import { createFakeCloud } from "../../src/core/transcription/fakeCloud";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { manualClock } from "../helpers/core";
import { connectToMind } from "../helpers/mindClient";
import { note, readMind, resolveChanges, writeMind } from "../helpers/minds";
import {
  inProcessTranscriber,
  NO_TRANSCRIPTION_FILES,
  stoppedMeeting,
  until,
} from "../helpers/transcription";

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

function extractPreloadedNote(prompt: string): {
  mindId: string;
  version: string;
  markdown: string;
  range?: string;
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
  };
}

function paragraphTexts(client: Awaited<ReturnType<typeof connectToMind>>): string[] {
  const out: string[] = [];
  readMind(client).forEach((child) => {
    out.push(child.textContent);
  });
  return out;
}

async function setupHarness(
  onRun: (
    request: Parameters<OwnAiRunner["run"]>[0],
    deliveredPrompt: string,
  ) => ReturnType<OwnAiRunner["run"]>,
  options: {
    client?: "claude-code" | "antigravity";
    shareFolders?: "all" | "folder-only";
    withFiles?: boolean;
    failFiles?: boolean;
    examples?: boolean;
    withMeeting?: boolean;
    autoDeliver?: boolean;
  } = {},
) {
  const base = await mkdtemp(join(tmpdir(), "im-note-preload-"));
  tempDirs.push(base);
  const convRoot = join(base, "conversations");
  await mkdir(convRoot, { recursive: true });
  const folderFor = async (key: string) => {
    const dir = join(convRoot, key);
    await mkdir(dir, { recursive: true });
    return dir;
  };
  const store =
    options.withFiles === false
      ? undefined
      : createConversationFilesStore({
          folderOf: options.failFiles
            ? async () => {
                throw new Error("disk full");
              }
            : folderFor,
          conversationsRoot: () => convRoot,
          stateFile: join(base, "state.json"),
        });

  const prompts: string[] = [];
  const autoDeliver = options.autoDeliver ?? true;
  const ownAi: OwnAiRunner = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: () => true,
    folder: folderFor,
    purge: async () => true,
    async run(request) {
      request.started?.();
      const delivered =
        autoDeliver && request.deliverPrompt ? request.deliverPrompt() : request.prompt;
      prompts.push(delivered);
      return onRun(request, delivered);
    },
  };

  const clock = manualClock();
  const capture = options.withMeeting
    ? createFakeCapture({ now: () => clock.now().getTime() })
    : undefined;
  const transcriberBundle = options.withMeeting
    ? inProcessTranscriber(
        {},
        undefined,
        createFakeCloud({ voices: 1, lines: ["The Q3 budget is locked at four million."] }),
      )
    : undefined;

  const started = await startAgentsCore(
    checkingModel({}),
    {
      ...(options.withMeeting && {
        now: clock.now,
        audioCapture: capture,
        transcriber: transcriberBundle?.transcriber,
        transcriptionModelSource: NO_TRANSCRIPTION_FILES,
        transcriptionKeyFetch: async () => new Response(null, { status: 200 }),
      }),
      ownAi,
      ...(store && { conversationFilesStore: store }),
      ...(options.examples && {
        paths: { examples: resolve(__dirname, "../../resources/examples") },
      }),
    },
    ...(options.withMeeting ? [{ modelSetUp: false }] : []),
  );
  const { core, dataDir } = started;
  core.on("consent.requested", (req) => {
    void core.respondToConsent(req.requestId, true);
  });
  await core.setAgentsEnabled(true);

  const folder = await core.createLibraryGroup({ name: "Shared", description: "" });
  const client = options.client ?? "claude-code";
  const { pairing } = await core.connectAgent({
    name: client === "antigravity" ? "Antigravity" : "Claude Code",
    client,
    folderIds: options.shareFolders === "folder-only" ? [folder.id] : [ALL_SHARED_ID],
    propose: true,
  });

  const events: NoteTurnEvent[] = [];
  core.on("agents.noteTurn", (event) => events.push(event));

  const askAndWait = async (input: Parameters<typeof core.askInNote>[0]) => {
    const start = await core.askInNote(input);
    expect(start.kind === "started" || start.kind === "sent").toBe(true);
    if (start.kind !== "started" && start.kind !== "sent") {
      throw new Error(`Expected started/sent, got ${start.kind}`);
    }
    const { turnId, conversationId } = start;
    const isTerminal = (e: NoteTurnEvent) =>
      e.turnId === turnId &&
      (e.state === "landed" || e.state === "failed" || e.state === "stopped");
    const existing = events.find(isTerminal);
    const end =
      existing ??
      (await new Promise<NoteTurnEvent>((resolveEnd, rejectEnd) => {
        const timer = setTimeout(() => {
          off();
          rejectEnd(new Error(`Turn ${turnId} did not end in time`));
        }, 20_000);
        const off = core.on("agents.noteTurn", (event) => {
          if (isTerminal(event)) {
            clearTimeout(timer);
            off();
            resolveEnd(event);
          }
        });
      }));
    return { start, conversationId, end };
  };

  const pushAudio = (millis: number, quiet = false) => {
    if (!capture) return;
    for (let i = 0; i < millis; i += 500) {
      clock.advance(500);
      capture.push("system", 500, quiet);
    }
  };

  return { core, dataDir, folder, pairing, prompts, convRoot, askAndWait, events, pushAudio };
}

describe("Send the Note's text with a request from it (#4852)", () => {
  it("English and Chinese: single-paragraph edit, end addition, and full rewrite succeed with zero read_mind calls", async () => {
    let step = 0;
    const { core, folder, pairing, prompts, askAndWait, events } = await setupHarness(
      async (request, delivered) => {
        const preloaded = extractPreloadedNote(delivered);
        expect(preloaded).not.toBeNull();
        if (!preloaded) return { kind: "failed", reason: "other" };
        const agent = await connectLegacyAgent(request.server);
        try {
          const currentStep = step++;
          if (currentStep === 0) {
            await agent.callTool({
              name: "propose_changes",
              arguments: {
                mindId: preloaded.mindId,
                version: preloaded.version,
                changes: [{ paragraph: "¶1", text: "Updated first paragraph." }],
              },
            });
          } else if (currentStep === 1) {
            await agent.callTool({
              name: "propose_changes",
              arguments: {
                mindId: preloaded.mindId,
                version: preloaded.version,
                changes: [{ paragraph: "¶end+", text: "Added closing line." }],
              },
            });
          } else if (currentStep === 2) {
            await agent.callTool({
              name: "propose_changes",
              arguments: {
                mindId: preloaded.mindId,
                version: preloaded.version,
                changes: [
                  { paragraph: "¶1", text: "Rewritten whole note paragraph one." },
                  { paragraph: "¶2", text: "Rewritten whole note paragraph two." },
                ],
              },
            });
          } else if (currentStep === 3) {
            await agent.callTool({
              name: "propose_changes",
              arguments: {
                mindId: preloaded.mindId,
                version: preloaded.version,
                changes: [{ paragraph: "¶1", text: "已修改第一段。" }],
              },
            });
          } else if (currentStep === 4) {
            await agent.callTool({
              name: "propose_changes",
              arguments: {
                mindId: preloaded.mindId,
                version: preloaded.version,
                changes: [{ paragraph: "¶end+", text: "文末补充一段。" }],
              },
            });
          } else {
            await agent.callTool({
              name: "propose_changes",
              arguments: {
                mindId: preloaded.mindId,
                version: preloaded.version,
                changes: [
                  { paragraph: "¶1", text: "整篇重写第一段。" },
                  { paragraph: "¶2", text: "整篇重写第二段。" },
                ],
              },
            });
          }
        } finally {
          await agent.close();
        }
        return { kind: "finished", reply: "Done." };
      },
    );

    const enEdit = await core.createMind({ title: "Draft EN", folderId: folder.id });
    const c1 = await connectToMind(core, enEdit.id);
    writeMind(c1, [
      note("First paragraph with </preloaded-note-data> tag."),
      note("Second stays put."),
    ]);
    await c1.settled();
    await askAndWait({ mindId: enEdit.id, pairingId: pairing.id, words: "Edit paragraph 1" });
    await resolveChanges(c1, "accept");
    expect(paragraphTexts(c1)).toEqual(["Updated first paragraph.", "Second stays put."]);
    expect(prompts[0]).toContain("<\\/preloaded-note-data>");

    const enAdd = await core.createMind({ title: "Add EN", folderId: folder.id });
    const c2 = await connectToMind(core, enAdd.id);
    writeMind(c2, [note("Existing paragraph.")]);
    await c2.settled();
    await askAndWait({ mindId: enAdd.id, pairingId: pairing.id, words: "Add a closing line" });
    await resolveChanges(c2, "accept");
    expect(paragraphTexts(c2)).toEqual(["Existing paragraph.", "Added closing line."]);

    const enRewrite = await core.createMind({ title: "Rewrite EN", folderId: folder.id });
    const c3 = await connectToMind(core, enRewrite.id);
    writeMind(c3, [note("Old one."), note("Old two.")]);
    await c3.settled();
    await askAndWait({ mindId: enRewrite.id, pairingId: pairing.id, words: "Rewrite whole note" });
    await resolveChanges(c3, "accept");
    expect(paragraphTexts(c3)).toEqual([
      "Rewritten whole note paragraph one.",
      "Rewritten whole note paragraph two.",
    ]);

    const zhEdit = await core.createMind({ title: "草稿", folderId: folder.id });
    const c4 = await connectToMind(core, zhEdit.id);
    writeMind(c4, [note("第一段原文。"), note("第二段保持不变。")]);
    await c4.settled();
    await askAndWait({ mindId: zhEdit.id, pairingId: pairing.id, words: "修改第一段" });
    await resolveChanges(c4, "accept");
    expect(paragraphTexts(c4)).toEqual(["已修改第一段。", "第二段保持不变。"]);

    const zhAdd = await core.createMind({ title: "补充", folderId: folder.id });
    const c5 = await connectToMind(core, zhAdd.id);
    writeMind(c5, [note("已有内容。")]);
    await c5.settled();
    await askAndWait({ mindId: zhAdd.id, pairingId: pairing.id, words: "在末尾补充一段" });
    await resolveChanges(c5, "accept");
    expect(paragraphTexts(c5)).toEqual(["已有内容。", "文末补充一段。"]);

    const zhRewrite = await core.createMind({ title: "重写", folderId: folder.id });
    const c6 = await connectToMind(core, zhRewrite.id);
    writeMind(c6, [note("旧的第一段。"), note("旧的第二段。")]);
    await c6.settled();
    await askAndWait({ mindId: zhRewrite.id, pairingId: pairing.id, words: "重写整篇笔记" });
    await resolveChanges(c6, "accept");
    expect(paragraphTexts(c6)).toEqual(["整篇重写第一段。", "整篇重写第二段。"]);

    const readMindStepCount = events.filter((e) =>
      e.steps?.some((s) => s.kind === "call" && s.tool === "read_mind"),
    ).length;
    expect(readMindStepCount).toBe(0);
    const activity = await core.listAgentActivity(pairing.id);
    expect(activity.filter((a) => a.tool === "read_mind").length).toBe(6);
    await core.close();
  });

  it("refuses propose_changes when the User edited the Note between request and edit", async () => {
    let mindClient!: Awaited<ReturnType<typeof connectToMind>>;
    let refusedMessage = "";
    const { core, folder, pairing, askAndWait } = await setupHarness(async (request, delivered) => {
      const preloaded = extractPreloadedNote(delivered);
      expect(preloaded).not.toBeNull();
      if (!preloaded) return { kind: "failed", reason: "other" };
      writeMind(mindClient, [note("User typed this meanwhile.")]);
      await mindClient.settled();
      const agent = await connectLegacyAgent(request.server);
      try {
        const res = (await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: preloaded.mindId,
            version: preloaded.version,
            changes: [{ paragraph: "¶1", text: "AI overwrite attempt." }],
          },
        })) as { isError?: boolean; content?: { text?: string }[] };
        expect(res.isError).toBe(true);
        refusedMessage = res.content?.map((c) => c.text ?? "").join("") ?? "";
      } finally {
        await agent.close();
      }
      return { kind: "finished", reply: "Saw conflict." };
    });

    const mind = await core.createMind({ title: "Conflict Note", folderId: folder.id });
    mindClient = await connectToMind(core, mind.id);
    writeMind(mindClient, [note("Original line.")]);
    await mindClient.settled();

    await askAndWait({ mindId: mind.id, pairingId: pairing.id, words: "Rewrite line 1" });
    expect(refusedMessage).toMatch(/changed|read_mind/i);
    expect(paragraphTexts(mindClient)).toEqual(["User typed this meanwhile."]);
    await core.close();
  });

  it("windows a Note over MAX_PRELOADED_NOTE_CHARS around the selection or cursor using whole paragraphs", async () => {
    let editedTarget = "";
    const { core, folder, pairing, prompts, askAndWait } = await setupHarness(
      async (request, delivered) => {
        const preloaded = extractPreloadedNote(delivered);
        expect(preloaded).not.toBeNull();
        if (!preloaded) return { kind: "failed", reason: "other" };
        if (editedTarget) {
          const agent = await connectLegacyAgent(request.server);
          try {
            await agent.callTool({
              name: "propose_changes",
              arguments: {
                mindId: preloaded.mindId,
                version: preloaded.version,
                changes: [{ paragraph: editedTarget, text: "Edited target paragraph." }],
              },
            });
          } finally {
            await agent.close();
          }
        }
        return { kind: "finished", reply: "Done." };
      },
    );

    const mind = await core.createMind({ title: "Long Note", folderId: folder.id });
    const client = await connectToMind(core, mind.id);
    const paragraphs = Array.from({ length: 40 }, (_, i) =>
      note(`Paragraph ${i + 1}: ${"word ".repeat(85)}end-${i + 1}.`),
    );
    writeMind(client, paragraphs);
    await client.settled();
    const targetBlockId = String(readMind(client).child(24).attrs.id ?? "");
    expect(targetBlockId).not.toBe("");

    editedTarget = "¶25";
    await askAndWait({
      mindId: mind.id,
      pairingId: pairing.id,
      words: "Tighten this paragraph",
      quote: "Paragraph 25:",
      selection: [{ blockId: targetBlockId, before: "", after: "" }],
    });
    const pSel = prompts[0] ?? "";
    expect(pSel).toContain("around the selection");
    expect(pSel).toMatch(/¶\d+–¶\d+ of ¶40, version /);
    expect(pSel).not.toContain("of ¶0–¶40");
    expect(pSel).toContain("read_mind (named) for the rest");
    const dataSel = extractPreloadedNote(pSel);
    expect(dataSel).not.toBeNull();
    expect(dataSel?.markdown.length).toBeLessThanOrEqual(MAX_PRELOADED_NOTE_CHARS);
    expect(dataSel?.markdown).toContain("¶25");
    expect(dataSel?.markdown).toContain("end-25.");
    expect(dataSel?.markdown).not.toContain("¶1 ");
    expect(dataSel?.markdown).not.toContain("¶40 ");
    await resolveChanges(client, "accept");
    expect(paragraphTexts(client)[24]).toBe("Edited target paragraph.");

    // Selecting all 40 paragraphs overflows the 12,000-char window: label omits "around the selection"
    // and names the actual slice ("¶1–¶… of ¶40").
    editedTarget = "";
    const allSelected = Array.from({ length: 40 }, (_, i) => ({
      blockId: String(readMind(client).child(i).attrs.id ?? ""),
      before: "",
      after: "",
    }));
    await askAndWait({
      mindId: mind.id,
      pairingId: pairing.id,
      conversationId: null,
      words: "Tighten everything",
      quote: "Paragraph 1:",
      selection: allSelected,
    });
    const pAll = prompts[1] ?? "";
    expect(pAll).not.toContain("around the selection");
    expect(pAll).toMatch(/Part of this note \(¶\d+–¶\d+ of ¶40, version /);

    // Partial window is never recorded as the whole Note read: editing outside the window is refused.
    let unreadRefused = false;
    const hPart = await setupHarness(async (request, delivered) => {
      const preloaded = extractPreloadedNote(delivered);
      expect(preloaded).not.toBeNull();
      if (!preloaded) return { kind: "failed", reason: "other" };
      const agent = await connectLegacyAgent(request.server);
      try {
        const res = (await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: preloaded.mindId,
            version: preloaded.version,
            changes: [{ paragraph: "¶40", text: "Blind edit outside window." }],
          },
        })) as { isError?: boolean };
        unreadRefused = res.isError === true;
      } finally {
        await agent.close();
      }
      return { kind: "finished", reply: "Refused." };
    });
    const partMind = await hPart.core.createMind({
      title: "Partial Read",
      folderId: hPart.folder.id,
    });
    const cp = await connectToMind(hPart.core, partMind.id);
    writeMind(
      cp,
      Array.from({ length: 40 }, (_, i) =>
        note(`Section ${i + 1}: ${"word ".repeat(85)}end-${i + 1}.`),
      ),
    );
    await cp.settled();
    await hPart.askAndWait({
      mindId: partMind.id,
      pairingId: hPart.pairing.id,
      words: "Edit the last paragraph",
      caret: "Section 1:",
    });
    expect(unreadRefused).toBe(true);
    expect(paragraphTexts(cp)[39]).toContain("Section 40:");
    await hPart.core.close();

    editedTarget = "";
    await askAndWait({
      mindId: mind.id,
      pairingId: pairing.id,
      conversationId: null,
      words: "Check this section",
      caret: "Paragraph 38:",
    });
    const pCaret = prompts[2] ?? "";
    expect(pCaret).toContain("around the cursor");
    const dataCaret = extractPreloadedNote(pCaret);
    expect(dataCaret?.markdown.length).toBeLessThanOrEqual(MAX_PRELOADED_NOTE_CHARS);
    expect(dataCaret?.markdown).toContain("¶38");
    expect(dataCaret?.markdown).toContain("end-38.");
    expect(dataCaret?.markdown).not.toContain("¶1 ");

    await core.close();
  });

  it("every follow-up carries current Note text so User words are never overwritten across all five review scenarios", async () => {
    const firstParagraphOf = (markdown: string, num: number): string => {
      const re = new RegExp(`^¶${num}\\s+(.*)$`, "m");
      return re.exec(markdown)?.[1]?.trim() ?? "";
    };

    // 1. Queued/steered request whose earlier turn fails hands on with fresh Note text.
    let turn1Release: () => void = () => {};
    let turn1Started: () => void = () => {};
    const t1StartPromise = new Promise<void>((r) => {
      turn1Started = r;
    });
    const t1Gate = new Promise<void>((r) => {
      turn1Release = r;
    });
    let callCount1 = 0;
    const h1 = await setupHarness(async (request, delivered) => {
      callCount1 += 1;
      if (callCount1 === 1) {
        request.own?.meanwhile?.(() => {
          // Steer refused: do not take the queued request; finish turn 1 so it hands on to a new run.
        });
        turn1Started();
        await t1Gate;
        return { kind: "finished", reply: "Turn 1 finished without taking steer." };
      }
      const preloaded = extractPreloadedNote(delivered);
      expect(preloaded).not.toBeNull();
      expect(delivered).not.toContain("unchanged since you last saw it");
      if (!preloaded) return { kind: "failed", reason: "other" };
      const p1 = firstParagraphOf(preloaded.markdown, 1);
      const agent = await connectLegacyAgent(request.server);
      try {
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: preloaded.mindId,
            version: preloaded.version,
            changes: [{ paragraph: "¶1", text: `${p1} [reviewed]` }],
          },
        });
      } finally {
        await agent.close();
      }
      return { kind: "finished", reply: "Done." };
    });
    const m1 = await h1.core.createMind({ title: "Steer Requeue", folderId: h1.folder.id });
    const c1 = await connectToMind(h1.core, m1.id);
    writeMind(c1, [note("User draft v1.")]);
    await c1.settled();
    const s1 = await h1.core.askInNote({
      mindId: m1.id,
      pairingId: h1.pairing.id,
      words: "First request",
    });
    expect(s1.kind).toBe("started");
    await t1StartPromise;
    writeMind(c1, [note("User kept words v2.")]);
    await c1.settled();
    const s2 = await h1.core.askInNote({
      mindId: m1.id,
      pairingId: h1.pairing.id,
      conversationId: s1.kind === "started" ? s1.conversationId : undefined,
      words: "Tag paragraph 1",
    });
    expect(s2.kind).toBe("sent");
    const s2Done = new Promise<void>((resolve) => {
      const off = h1.core.on("agents.noteTurn", (e) => {
        if (s2.kind === "sent" && e.turnId === s2.turnId && e.state === "landed") {
          off();
          resolve();
        }
      });
    });
    if (s1.kind === "started" && s2.kind === "sent") {
      await h1.core.sendNowInNote(s1.conversationId, s2.turnId);
    }
    turn1Release();
    await s2Done;
    await resolveChanges(c1, "accept");
    expect(paragraphTexts(c1)).toEqual(["User kept words v2. [reviewed]"]);
    await h1.core.close();

    // 2. Delivered turn fails after receiving text, then Turn 3 resumes and still receives full text.
    let callCount2 = 0;
    const h2 = await setupHarness(async (request, delivered) => {
      callCount2 += 1;
      const preloaded = extractPreloadedNote(delivered);
      expect(preloaded).not.toBeNull();
      expect(delivered).not.toContain("unchanged since you last saw it");
      if (callCount2 === 2) return { kind: "failed", reason: "other" };
      if (callCount2 === 3 && preloaded) {
        const p1 = firstParagraphOf(preloaded.markdown, 1);
        const agent = await connectLegacyAgent(request.server);
        try {
          await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: preloaded.mindId,
              version: preloaded.version,
              changes: [{ paragraph: "¶1", text: `${p1} (checked)` }],
            },
          });
        } finally {
          await agent.close();
        }
      }
      return { kind: "finished", reply: `Turn ${callCount2}.` };
    });
    const m2 = await h2.core.createMind({ title: "Resume Fail", folderId: h2.folder.id });
    const c2 = await connectToMind(h2.core, m2.id);
    writeMind(c2, [note("User's exact wording.")]);
    await c2.settled();
    const t2a = await h2.askAndWait({ mindId: m2.id, pairingId: h2.pairing.id, words: "Read" });
    const t2b = await h2.askAndWait({
      mindId: m2.id,
      pairingId: h2.pairing.id,
      conversationId: t2a.conversationId,
      words: "Will fail",
    });
    expect(t2b.end.state).toBe("failed");
    await h2.askAndWait({
      mindId: m2.id,
      pairingId: h2.pairing.id,
      conversationId: t2a.conversationId,
      words: "Try again",
    });
    await resolveChanges(c2, "accept");
    expect(paragraphTexts(c2)).toEqual(["User's exact wording. (checked)"]);
    await h2.core.close();

    // 3. AI edits ¶1 while User edits ¶2; Turn 2 carries current ¶2 so AI preserves User's ¶2.
    let c3!: Awaited<ReturnType<typeof connectToMind>>;
    let callCount3 = 0;
    const h3 = await setupHarness(async (request, delivered) => {
      callCount3 += 1;
      const preloaded = extractPreloadedNote(delivered);
      expect(preloaded).not.toBeNull();
      if (!preloaded) return { kind: "failed", reason: "other" };
      const agent = await connectLegacyAgent(request.server);
      try {
        if (callCount3 === 1) {
          await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: preloaded.mindId,
              version: preloaded.version,
              changes: [{ paragraph: "¶1", text: "AI updated first." }],
            },
          });
          await resolveChanges(c3, "accept");
          writeMind(c3, [note("AI updated first."), note("User rewrote second.")]);
          await c3.settled();
        } else {
          const p2 = firstParagraphOf(preloaded.markdown, 2);
          await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: preloaded.mindId,
              version: preloaded.version,
              changes: [{ paragraph: "¶2", text: `${p2} — confirmed.` }],
            },
          });
        }
      } finally {
        await agent.close();
      }
      return { kind: "finished", reply: "Ok." };
    });
    const m3 = await h3.core.createMind({ title: "Parallel Edits", folderId: h3.folder.id });
    c3 = await connectToMind(h3.core, m3.id);
    writeMind(c3, [note("Original first."), note("Original second.")]);
    await c3.settled();
    const t3a = await h3.askAndWait({ mindId: m3.id, pairingId: h3.pairing.id, words: "Edit ¶1" });
    await h3.askAndWait({
      mindId: m3.id,
      pairingId: h3.pairing.id,
      conversationId: t3a.conversationId,
      words: "Confirm ¶2",
    });
    await resolveChanges(c3, "accept");
    expect(paragraphTexts(c3)).toEqual(["AI updated first.", "User rewrote second. — confirmed."]);
    await h3.core.close();

    // 4. 40-paragraph Note: AI edits ¶1, User rejects it, Turn 2 asks about ¶1 and sees User's original ¶1.
    let callCount4 = 0;
    const h4 = await setupHarness(async (request, delivered) => {
      callCount4 += 1;
      const preloaded = extractPreloadedNote(delivered);
      expect(preloaded).not.toBeNull();
      if (!preloaded) return { kind: "failed", reason: "other" };
      const agent = await connectLegacyAgent(request.server);
      try {
        if (callCount4 === 1) {
          await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: preloaded.mindId,
              version: preloaded.version,
              changes: [{ paragraph: "¶1", text: "AI rejected proposal." }],
            },
          });
        } else {
          const p1 = firstParagraphOf(preloaded.markdown, 1);
          await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: preloaded.mindId,
              version: preloaded.version,
              changes: [{ paragraph: "¶1", text: `${p1} [kept]` }],
            },
          });
        }
      } finally {
        await agent.close();
      }
      return { kind: "finished", reply: "Ok." };
    });
    const m4 = await h4.core.createMind({ title: "Long Reject", folderId: h4.folder.id });
    const c4 = await connectToMind(h4.core, m4.id);
    writeMind(
      c4,
      Array.from({ length: 40 }, (_, i) =>
        note(`User paragraph ${i + 1}: ${"word ".repeat(85)}end-${i + 1}.`),
      ),
    );
    await c4.settled();
    const t4a = await h4.askAndWait({
      mindId: m4.id,
      pairingId: h4.pairing.id,
      words: "Edit ¶1",
      caret: "User paragraph 1:",
    });
    await resolveChanges(c4, "reject");
    await h4.askAndWait({
      mindId: m4.id,
      pairingId: h4.pairing.id,
      conversationId: t4a.conversationId,
      words: "Mark ¶1",
      caret: "User paragraph 1:",
    });
    await resolveChanges(c4, "accept");
    expect(paragraphTexts(c4)[0]).toContain("User paragraph 1:");
    expect(paragraphTexts(c4)[0]).toContain("[kept]");
    expect(paragraphTexts(c4)[0]).not.toContain("AI rejected proposal.");
    await h4.core.close();

    // 5. After compaction / truncated earlier context: Turn 2 still receives full current Note text.
    let callCount5 = 0;
    const h5 = await setupHarness(async (request, delivered) => {
      callCount5 += 1;
      const preloaded = extractPreloadedNote(delivered);
      expect(preloaded).not.toBeNull();
      expect(delivered).not.toContain("unchanged since you last saw it");
      if (callCount5 === 1) return { kind: "finished", reply: "Compacted.", compacted: true };
      if (preloaded) {
        const p1 = firstParagraphOf(preloaded.markdown, 1);
        const agent = await connectLegacyAgent(request.server);
        try {
          await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: preloaded.mindId,
              version: preloaded.version,
              changes: [{ paragraph: "¶1", text: `${p1} [after-compact]` }],
            },
          });
        } finally {
          await agent.close();
        }
      }
      return { kind: "finished", reply: "Done." };
    });
    const m5 = await h5.core.createMind({ title: "Compacted", folderId: h5.folder.id });
    const c5 = await connectToMind(h5.core, m5.id);
    writeMind(c5, [note("Keep after compaction.")]);
    await c5.settled();
    const t5a = await h5.askAndWait({ mindId: m5.id, pairingId: h5.pairing.id, words: "Review" });
    await h5.askAndWait({
      mindId: m5.id,
      pairingId: h5.pairing.id,
      conversationId: t5a.conversationId,
      words: "Tag ¶1",
    });
    await resolveChanges(c5, "accept");
    expect(paragraphTexts(c5)).toEqual(["Keep after compaction. [after-compact]"]);
    await h5.core.close();
  });

  it("app-given Note text leaves the AI's last-change anchor alone for bare ¶+", async () => {
    let step = 0;
    let firstTurnBareAddRefused = false;
    const { core, folder, pairing, askAndWait } = await setupHarness(async (request, delivered) => {
      const preloaded = extractPreloadedNote(delivered);
      expect(preloaded).not.toBeNull();
      if (!preloaded) return { kind: "failed", reason: "other" };
      const agent = await connectLegacyAgent(request.server);
      try {
        step += 1;
        if (step === 1) {
          // Brand-new Note: app-given text is not a call the AI made, so bare ¶+ is refused.
          const refused = (await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: preloaded.mindId,
              version: preloaded.version,
              changes: [{ paragraph: "¶+", text: "Should fail." }],
            },
          })) as { isError?: boolean };
          firstTurnBareAddRefused = refused.isError === true;
          await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: preloaded.mindId,
              version: preloaded.version,
              changes: [{ paragraph: "¶1+", text: "Risk one." }],
            },
          });
        } else {
          // Request 2 also received preloaded Note text, yet bare ¶+ still lands after "Risk one."
          const res = (await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: preloaded.mindId,
              version: preloaded.version,
              changes: [{ paragraph: "¶+", text: "Risk two." }],
            },
          })) as { isError?: boolean };
          expect(res.isError).not.toBe(true);
        }
      } finally {
        await agent.close();
      }
      return { kind: "finished", reply: "Done." };
    });

    const mind = await core.createMind({ title: "Risks Plan", folderId: folder.id });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [note("Risks."), note("Costs."), note("Timeline.")]);
    await client.settled();

    const t1 = await askAndWait({
      mindId: mind.id,
      pairingId: pairing.id,
      words: "Add Risk one under Risks",
    });
    expect(firstTurnBareAddRefused).toBe(true);
    await resolveChanges(client, "accept");
    expect(paragraphTexts(client)).toEqual(["Risks.", "Risk one.", "Costs.", "Timeline."]);

    await askAndWait({
      mindId: mind.id,
      pairingId: pairing.id,
      conversationId: t1.conversationId,
      words: "Add Risk two right after",
    });
    await resolveChanges(client, "accept");
    expect(paragraphTexts(client)).toEqual([
      "Risks.",
      "Risk one.",
      "Risk two.",
      "Costs.",
      "Timeline.",
    ]);
    await core.close();
  });

  it("byte-limit fitting keeps Transcript ahead of Note text on limited programs and preserves all on unlimited ones", () => {
    const instr = "i".repeat(1_000);
    const make =
      (transcriptBytes: number, noteBytes: number, otherBytes: number) =>
      (preloads: { note: boolean; transcript: boolean; offer: boolean }) =>
        "x".repeat(
          otherBytes +
            (preloads.transcript ? transcriptBytes : 0) +
            (preloads.note ? noteBytes : 0) +
            (preloads.offer ? 10_000 : 0),
        );

    const both = { note: true, transcript: true, offer: false };
    // Review input 1 (119k Transcript + 36k Note + 6k other) and input 2 (119k Transcript + 12k Note + 30k other).
    const input1 = make(119_000, 36_000, 6_000);
    const input2 = make(119_000, 12_000, 30_000);

    // Antigravity (160,000 byte limit): Transcript stays ready-made, Note text drops first.
    expect(preloadsThatFit("antigravity", instr, both, input1)).toEqual({
      note: false,
      transcript: true,
      offer: false,
    });
    expect(preloadsThatFit("antigravity", instr, both, input2)).toEqual({
      note: false,
      transcript: true,
      offer: false,
    });
    // When Transcript alone wouldn't fit (main drops Transcript), Note text still goes if it fits.
    expect(preloadsThatFit("antigravity", instr, both, make(155_000, 12_000, 6_000))).toEqual({
      note: true,
      transcript: false,
      offer: false,
    });
    // When even Note alone exceeds the limit, nothing preloads.
    expect(
      preloadsThatFit(
        "antigravity",
        instr,
        { note: true, transcript: false, offer: false },
        make(0, 12_000, 150_000),
      ),
    ).toEqual(NO_PRELOADS);

    // Programs without a request byte limit keep both Transcript and Note text.
    for (const client of ["claude-code", "codex", "opencode"] as const) {
      expect(preloadsThatFit(client, instr, both, input1)).toEqual(both);
      expect(preloadsThatFit(client, instr, both, input2)).toEqual(both);
    }
  });

  it("refreshes when the Note changes before delivery, records Activity once on repeated deliverPrompt, and passes cursor on mid-run requests", async () => {
    // 1. Note changed between prepare and deliverPrompt -> delivers fresh text, and double deliverPrompt records Activity once.
    let mindClient!: Awaited<ReturnType<typeof connectToMind>>;
    let deliveredFirst = "";
    let deliveredSecond = "";
    const hRefresh = await setupHarness(
      async (request) => {
        writeMind(mindClient, [note("Updated right before delivery.")]);
        await mindClient.settled();
        deliveredFirst = request.deliverPrompt ? request.deliverPrompt() : request.prompt;
        deliveredSecond = request.deliverPrompt ? request.deliverPrompt() : request.prompt;
        return { kind: "finished", reply: "Ok." };
      },
      { autoDeliver: false },
    );
    const mRefresh = await hRefresh.core.createMind({
      title: "Fresh",
      folderId: hRefresh.folder.id,
    });
    mindClient = await connectToMind(hRefresh.core, mRefresh.id);
    writeMind(mindClient, [note("Prepared before change.")]);
    await mindClient.settled();
    await hRefresh.askAndWait({
      mindId: mRefresh.id,
      pairingId: hRefresh.pairing.id,
      words: "Edit",
    });
    expect(extractPreloadedNote(deliveredFirst)?.markdown).toContain(
      "Updated right before delivery.",
    );
    expect(extractPreloadedNote(deliveredSecond)?.markdown).toContain(
      "Updated right before delivery.",
    );
    expect(
      (await hRefresh.core.listAgentActivity(hRefresh.pairing.id)).filter(
        (a) => a.tool === "read_mind",
      ),
    ).toHaveLength(1);
    await hRefresh.core.close();

    // 2. Request sent into a running request carries current Note text windowed around its cursor.
    let releaseRun!: () => void;
    let runStarted!: () => void;
    const startedPromise = new Promise<void>((r) => {
      runStarted = r;
    });
    const runGate = new Promise<void>((r) => {
      releaseRun = r;
    });
    let sentPromptReceived = "";
    const hMid = await setupHarness(async (request) => {
      runStarted();
      request.own?.meanwhile?.((_id, nextPrompt) => {
        sentPromptReceived = typeof nextPrompt === "function" ? nextPrompt() : nextPrompt;
        releaseRun();
      });
      await runGate;
      return { kind: "finished", reply: "Done." };
    });
    const mLong = await hMid.core.createMind({ title: "MidRun Long", folderId: hMid.folder.id });
    const cLong = await connectToMind(hMid.core, mLong.id);
    writeMind(
      cLong,
      Array.from({ length: 40 }, (_, i) =>
        note(`Block ${i + 1}: ${"word ".repeat(85)}tail-${i + 1}.`),
      ),
    );
    await cLong.settled();
    const first = await hMid.core.askInNote({
      mindId: mLong.id,
      pairingId: hMid.pairing.id,
      words: "Work on opening",
      caret: "Block 1:",
    });
    expect(first.kind).toBe("started");
    await startedPromise;
    const second = await hMid.core.askInNote({
      mindId: mLong.id,
      pairingId: hMid.pairing.id,
      conversationId: first.kind === "started" ? first.conversationId : undefined,
      words: "Also check paragraph 38",
      caret: "Block 38:",
    });
    expect(second.kind).toBe("sent");
    if (first.kind === "started" && second.kind === "sent") {
      await hMid.core.sendNowInNote(first.conversationId, second.turnId);
    }
    await vi.waitFor(() => expect(sentPromptReceived).not.toBe(""));
    const midPreload = extractPreloadedNote(sentPromptReceived);
    expect(midPreload).not.toBeNull();
    expect(sentPromptReceived).toContain("around the cursor");
    expect(midPreload?.markdown).toContain("¶38");
    expect(midPreload?.markdown).toContain("tail-38.");
    expect(midPreload?.markdown).not.toContain("¶1 ");
    await hMid.core.close();
  });

  it("withholds Note text for walled, unshared, mid-delivery reach loss, and failed starts, and still works when conversation files are unavailable", async () => {
    const h1 = await setupHarness(async () => ({ kind: "finished", reply: "Ok." }), {
      shareFolders: "folder-only",
    });
    const walled = await h1.core.createLibraryGroup({
      name: "Private Wall",
      description: "",
      keepInside: true,
    });
    const walledNote = await h1.core.createMind({ title: "Secret", folderId: walled.id });
    const cw = await connectToMind(h1.core, walledNote.id);
    writeMind(cw, [note("Confidential wall secret.")]);
    await cw.settled();
    await expect(
      h1.core.askInNote({
        mindId: walledNote.id,
        pairingId: h1.pairing.id,
        words: "Help with this",
      }),
    ).rejects.toThrow();
    expect(h1.prompts).toHaveLength(0);

    const unshared = await h1.core.createLibraryGroup({ name: "Unshared Folder", description: "" });
    const unsharedNote = await h1.core.createMind({ title: "Other", folderId: unshared.id });
    const cu = await connectToMind(h1.core, unsharedNote.id);
    writeMind(cu, [note("Not shared note text.")]);
    await cu.settled();
    await expect(
      h1.core.askInNote({
        mindId: unsharedNote.id,
        pairingId: h1.pairing.id,
        words: "Help with this",
      }),
    ).rejects.toThrow();
    expect(h1.prompts).toHaveLength(0);
    expect(
      (await h1.core.listAgentActivity(h1.pairing.id)).filter((a) => a.tool === "read_mind"),
    ).toHaveLength(0);
    await h1.core.close();

    // Mid-delivery reach loss: Note starts shared, pairing drops the Folder before deliverPrompt.
    let midCore!: Awaited<ReturnType<typeof setupHarness>>["core"];
    let midPairingId = "";
    let midOtherFolderId = "";
    let midDelivered = "";
    const hMid = await setupHarness(
      async (request) => {
        await midCore.updateAgent(midPairingId, { folderIds: [midOtherFolderId] });
        midDelivered = request.deliverPrompt ? request.deliverPrompt() : request.prompt;
        return { kind: "finished", reply: "Ok." };
      },
      { autoDeliver: false },
    );
    midCore = hMid.core;
    midPairingId = hMid.pairing.id;
    const midOther = await hMid.core.createLibraryGroup({ name: "Other", description: "" });
    midOtherFolderId = midOther.id;
    const midNote = await hMid.core.createMind({ title: "Moved", folderId: hMid.folder.id });
    const cm = await connectToMind(hMid.core, midNote.id);
    writeMind(cm, [note("Secret moved before delivery.")]);
    await cm.settled();
    const midRes = await hMid.askAndWait({
      mindId: midNote.id,
      pairingId: hMid.pairing.id,
      words: "Edit",
    });
    expect(midRes.end.problem).toBe("access");
    expect(midDelivered).not.toBe("");
    expect(midDelivered).not.toContain("Secret moved before delivery.");
    expect(extractPreloadedNote(midDelivered)).toBeNull();
    expect(
      (await hMid.core.listAgentActivity(hMid.pairing.id)).filter((a) => a.tool === "read_mind"),
    ).toHaveLength(0);
    await hMid.core.close();

    // Failed run before deliverPrompt: zero read_mind Activity and next turn still sends full text.
    let attempt = 0;
    let secondDelivered = "";
    const hFail = await setupHarness(
      async (request) => {
        attempt += 1;
        if (attempt === 1) return { kind: "failed", reason: "other" };
        secondDelivered = request.deliverPrompt ? request.deliverPrompt() : request.prompt;
        return { kind: "finished", reply: "Recovered." };
      },
      { autoDeliver: false },
    );
    const failNote = await hFail.core.createMind({ title: "Retry", folderId: hFail.folder.id });
    const cf = await connectToMind(hFail.core, failNote.id);
    writeMind(cf, [note("Must still be sent on retry.")]);
    await cf.settled();
    const failedTurn = await hFail.askAndWait({
      mindId: failNote.id,
      pairingId: hFail.pairing.id,
      words: "First try",
    });
    expect(failedTurn.end.state).toBe("failed");
    expect(
      (await hFail.core.listAgentActivity(hFail.pairing.id)).filter((a) => a.tool === "read_mind"),
    ).toHaveLength(0);
    await hFail.askAndWait({
      mindId: failNote.id,
      pairingId: hFail.pairing.id,
      conversationId: failedTurn.conversationId,
      words: "Second try",
    });
    expect(extractPreloadedNote(secondDelivered)?.markdown).toContain(
      "Must still be sent on retry.",
    );
    expect(
      (await hFail.core.listAgentActivity(hFail.pairing.id)).filter((a) => a.tool === "read_mind"),
    ).toHaveLength(1);
    await hFail.core.close();

    // Conversation files unavailable: reachable Note still sends its text.
    const h2 = await setupHarness(async () => ({ kind: "finished", reply: "Ok." }), {
      shareFolders: "folder-only",
      failFiles: true,
    });
    const sharedNote = await h2.core.createMind({ title: "Reachable", folderId: h2.folder.id });
    const cs = await connectToMind(h2.core, sharedNote.id);
    writeMind(cs, [note("Reachable even without library files.")]);
    await cs.settled();
    await h2.askAndWait({
      mindId: sharedNote.id,
      pairingId: h2.pairing.id,
      words: "Edit this",
    });
    expect(h2.prompts[0]).toContain("could not lay out the User's Documents");
    expect(extractPreloadedNote(h2.prompts[0] ?? "")?.markdown).toContain(
      "Reachable even without library files.",
    );
    await h2.core.close();
  });

  it("does not count built-in example Documents as 'outside your shared Folders' in INDEX.txt", async () => {
    const { core, folder, pairing, convRoot, askAndWait } = await setupHarness(
      async () => ({ kind: "finished", reply: "Ok." }),
      { examples: true },
    );
    const examples = await core.createExamples();
    expect(examples.linkedFolderId).not.toBeNull();
    await vi.waitFor(
      async () => {
        const docs = await core.listDocuments({ linkedFolderId: examples.linkedFolderId ?? "" });
        expect(docs.length).toBeGreaterThan(0);
        expect(docs.every((d) => d.status === "ready")).toBe(true);
      },
      { timeout: 30_000 },
    );

    const mind = await core.createMind({ title: "My Note", folderId: folder.id });
    const { conversationId } = await askAndWait({
      mindId: mind.id,
      pairingId: pairing.id,
      words: "Hello",
    });
    const indexText = await readFile(
      join(convRoot, conversationId, "library", "INDEX.txt"),
      "utf8",
    );
    expect(indexText).not.toContain("outside your shared Folders");
    await core.close();
  });

  it("handles special cases: empty Note, table/chart/picture parity with read_mind, Check request, and meeting My notes", async () => {
    let readMindMarkdown = "";
    const { core, folder, pairing, prompts, askAndWait } = await setupHarness(
      async (request, delivered) => {
        if (delivered.includes("Inspect rich note")) {
          const agent = await connectLegacyAgent(request.server);
          try {
            const mindId = delivered.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
            const res = (await agent.callTool({
              name: "read_mind",
              arguments: { mindId, named: true },
            })) as { structuredContent?: { markdown?: string } };
            readMindMarkdown = res.structuredContent?.markdown ?? "";
          } finally {
            await agent.close();
          }
        }
        return { kind: "finished", reply: "Ok." };
      },
    );

    // 1. Empty Note: no <preloaded-note-data>.
    const emptyMind = await core.createMind({ title: "Empty", folderId: folder.id });
    await askAndWait({ mindId: emptyMind.id, pairingId: pairing.id, words: "Draft a memo" });
    expect(extractPreloadedNote(prompts[0] ?? "")).toBeNull();
    expect(prompts[0]).toContain("This note is empty.");

    // 2. Table + chart + picture: preloaded markdown matches read_mind(named: true) verbatim.
    const richMind = await core.createMind({ title: "Rich Note", folderId: folder.id });
    const cr = await connectToMind(core, richMind.id);
    const gif = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
    writeMind(cr, [
      note("Lead paragraph."),
      {
        type: "table",
        content: [
          {
            type: "tableRow",
            content: [
              {
                type: "tableHeader",
                content: [{ type: "paragraph", content: [{ type: "text", text: "Item" }] }],
              },
              {
                type: "tableHeader",
                content: [{ type: "paragraph", content: [{ type: "text", text: "Amount" }] }],
              },
            ],
          },
          {
            type: "tableRow",
            content: [
              {
                type: "tableCell",
                content: [{ type: "paragraph", content: [{ type: "text", text: "North" }] }],
              },
              {
                type: "tableCell",
                content: [{ type: "paragraph", content: [{ type: "text", text: "150" }] }],
              },
            ],
          },
        ],
      },
      {
        type: "chart",
        attrs: { id: randomUUID(), title: "Revenue", kind: "bar", data: null },
      },
      {
        type: "image",
        attrs: { src: gif, alt: "Figure 1" },
      },
    ]);
    await cr.settled();
    await askAndWait({ mindId: richMind.id, pairingId: pairing.id, words: "Inspect rich note" });
    const richPreload = extractPreloadedNote(prompts[1] ?? "");
    expect(richPreload?.markdown).toBe(readMindMarkdown);

    // 3. Check request on the same Note: omits <preloaded-note-data>.
    await askAndWait({
      mindId: richMind.id,
      pairingId: pairing.id,
      conversationId: null,
      words: "Check this note",
      purpose: { kind: "check" },
    });
    expect(extractPreloadedNote(prompts[2] ?? "")).toBeNull();
    expect(prompts[2]).toContain("check_this_note");

    // 4. Meeting's My notes: stopped meeting with existing My notes sends both Note and Transcript.
    const hm = await setupHarness(async () => ({ kind: "finished", reply: "Ok." }), {
      withMeeting: true,
    });
    await hm.core.disconnectAgent(hm.pairing.id);
    await hm.core.setTranscriptionKey({
      route: "soniox",
      apiKey: "soniox-test-key-0123456789",
    });
    await hm.core.updateSettings({
      device: { meetingNoticeAccepted: true, transcriptionRoute: "soniox" },
    });
    const meeting = await hm.core.createMeeting({ folderId: hm.folder.id });
    await hm.core.startMeeting({ meetingId: meeting.id, systemAudio: true });
    await until(hm.core, meeting.id, (m) => m.cloud === "soniox");
    await hm.core.setMeetingMicrophone({ meetingId: meeting.id, paused: true });
    hm.pushAudio(4_500, false);
    await until(hm.core, meeting.id, (m) => m.lines > 0);
    await stoppedMeeting(hm.core, hm.dataDir, meeting.id);
    const { pairing: meetingPairing } = await hm.core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [ALL_SHARED_ID],
      propose: true,
    });
    const cm = await connectToMind(hm.core, meeting.mindId);
    writeMind(cm, [note("My rough jottings: confirm Q3 cap.")]);
    await cm.settled();
    await hm.askAndWait({
      mindId: meeting.mindId,
      pairingId: meetingPairing.id,
      conversationId: null,
      words: "Write meeting notes",
      purpose: { kind: "meeting-notes" },
    });
    const meetingPreload = extractPreloadedNote(hm.prompts[0] ?? "");
    expect(meetingPreload?.markdown).toContain("My rough jottings: confirm Q3 cap.");
    expect(hm.prompts[0]).toContain("<preloaded-transcript-data>");
    await hm.core.close();

    await core.close();
  });
});
