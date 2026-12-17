/**
 * Core tests for #4319 items (3), (4), and (5):
 * (3) Quit after AI proposed its rewrite, then Accept on the pending card moves the template control.
 * (4) When AI never corrects itself after a refused rewrite, the turn fails with problem "kept-yours"
 *     and step writeProblem "keep-yours" in en and zh-CN; correcting in the same turn still lands.
 * (5) AI-written code blocks carry GENERATED_MARK so refill replaces them cleanly while User-written
 *     or User-edited code blocks stay protected; atom nodes without stored authorship (inlineMath,
 *     horizontalRule, picture) remain protected.
 */
import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import { DATABASE_FILE } from "../../src/core";
import type { CoreAdapters, OwnAiRunner } from "../../src/core/adapters";
import { classifyMeetingBlock } from "../../src/core/agents/meetingNotesGuard";
import {
  appendMeetingWrite,
  type MeetingNotesTurnEndInfo,
  type MeetingWriteAccumulator,
  notifyMeetingNotesHeld,
} from "../../src/core/agents/noteAskPurpose";
import { createElement } from "../../src/core/answers/blocks";
import {
  BLOCK_ID_ATTRIBUTE,
  GENERATED_MARK,
  MIND_CONTENT_FIELD,
  type NoteTurnEvent,
  PICTURE_NODE,
} from "../../src/core/api";
import { openDatabase } from "../../src/core/storage";
import { translate } from "../../src/shared/i18n";
import { pendingProposals, resolveProposals } from "../../src/shared/proposals";
import { buildAgentShim, connectLegacyAgent } from "../helpers/agents";
import { ownAiWithFiles } from "../helpers/conversationFilesOn";
import { startCore } from "../helpers/core";
import { startLiveAgentMeeting } from "../helpers/liveAgentMeeting";
import { until } from "../helpers/transcription";

type Summarize = NonNullable<CoreAdapters["summarizeWithMeetingAgent"]>;
type RunRequest = Parameters<OwnAiRunner["run"]>[0];
type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;

interface Agent {
  callTool(params: { name: string; arguments: Record<string, unknown> }): Promise<{
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  }>;
}

const PNG_1X1 =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aK1cAAAAASUVORK5CYII=";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

function ownAi(act: (agent: Agent, request: RunRequest) => Promise<RunEnd>) {
  const adapter: OwnAiRunner = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    purge: async () => true,
    choosesModes: (client: string) => client === "claude-code",
    async run(request) {
      request.started?.();
      return act((await connectLegacyAgent(request.server)) as unknown as Agent, request);
    },
  };
  return { adapter };
}

function turnsOf(core: Awaited<ReturnType<typeof startLiveAgentMeeting>>["core"]) {
  const turns: NoteTurnEvent[] = [];
  core.on("agents.noteTurn", (turn) => turns.push(turn));
  return {
    turns,
    ended: (turnId?: string) =>
      vi.waitFor(() => {
        const end = turns.find(
          (turn) => turn.state !== "working" && (turnId === undefined || turn.turnId === turnId),
        );
        if (!end) throw new Error("Still working.");
        return end;
      }),
  };
}

function acceptAllProposals(state: Uint8Array): Uint8Array {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, state);
    const before = Y.encodeStateVector(doc);
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    const pending = pendingProposals(blocks);
    expect(pending.length).toBeGreaterThan(0);
    resolveProposals(blocks, () => true, "accept");
    return Y.encodeStateAsUpdate(doc, before);
  } finally {
    doc.destroy();
  }
}

beforeAll(() => {
  buildAgentShim();
});

describe("Meeting templates guard & quit follow-ups (#4319 items 3, 4, 5)", () => {
  // protects=quitting after propose_changes leaves a pending card whose Accept updates writeupTemplateId on reopen (#4319 item 3); fails_when=quit sweep ends the turn as app-closed without keeping the held template record so Accept leaves the control stuck on the old template
  test("item 3: quit after propose_changes then Accept on reopen moves writeupTemplateId to the new template", async () => {
    let proposed!: () => void;
    const waitProposed = new Promise<void>((resolve) => {
      proposed = resolve;
    });
    let releaseQuit!: () => void;
    const holdUntilQuit = new Promise<void>((resolve) => {
      releaseQuit = resolve;
    });

    const firstRunner = ownAi(async (agent, request) => {
      const mindId = request.prompt.match(/mindId:\s*([0-9a-f-]+)/)?.[1] ?? "";
      const readRes = await agent.callTool({
        name: "read_mind",
        arguments: { mindId, named: true },
      });
      const read = readRes.structuredContent as { markdown: string; version: string };
      const res = await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId,
          version: read.version,
          changes: [{ paragraph: "¶0+", text: "## Open commitments\n\n- Ship Friday." }],
        },
      });
      expect(res.isError ?? false, res.content?.[0]?.text).toBe(false);
      proposed();
      await holdUntilQuit;
      return { kind: "failed", reason: "other" } as const;
    });

    const started = await startLiveAgentMeeting(
      vi.fn<Summarize>(),
      false,
      ["We will ship Friday."],
      "claude-code",
      { ownAi: firstRunner.adapter },
    );
    const dir = started.dir;
    tempDirs.push(dir);
    const created = await started.core.createSkill({
      name: "fixture-commitments",
      description: "Commitments template.",
      steps: "## Sections\n\n- Open commitments",
      meetingTemplate: true,
    });
    if (!created.ok) throw new Error("Failed to create fixture-commitments.");
    const templateId = created.skill.id;
    const mindId = started.meeting.mindId;
    const meetingId = started.meeting.id;

    try {
      await started.core.updateAgent(started.pairing.id, { propose: true });
      started.push(4500);
      await until(started.core, meetingId, (state) => state.lines >= 1);
      await started.core.stopMeeting(meetingId);
      await until(
        started.core,
        meetingId,
        (state) => state.state === "saved" && !!state.documentId,
      );
      await vi.waitFor(async () => {
        expect((await started.core.listMeetings())[0]?.fill?.state).toBe("own-ai");
      });

      await started.core.askInNote({
        mindId,
        words: "Write notes using Commitments",
        purpose: { kind: "meeting-notes", templateId },
      });
      await waitProposed;

      // Control must still be on Default while the proposed change waits for Accept.
      expect((await started.core.listMeetings())[0]?.writeupTemplateId).toBeUndefined();
      // Quit mid-run after propose_changes without letting the turn finish.
      started.core.close();
      releaseQuit();
    } catch (error) {
      releaseQuit();
      started.core.close();
      throw error;
    }

    // Reopen on the same data folder: startup quit sweep runs.
    const reopened = startCore(dir, {
      ownAi: ownAi(async () => ({ kind: "finished", reply: "" })).adapter,
    });
    try {
      // Before Accept: control still shows Default (undefined), and turn was marked app-closed.
      expect((await reopened.listMeetings())[0]?.writeupTemplateId).toBeUndefined();
      const turns = await reopened.noteTurnsForMind(mindId);
      expect(turns.at(-1)?.outcome).toBe("stopped");
      expect(turns.at(-1)?.problem).toBe("app-closed");

      // Accept the pending change card left behind by the quit: control must move to templateId.
      const [snap] = await reopened.readMindContents([mindId]);
      if (!snap) throw new Error("Expected Mind snapshot after reopen.");
      await reopened.applyMindUpdate(mindId, acceptAllProposals(snap.state));

      await vi.waitFor(async () => {
        expect((await reopened.listMeetings())[0]?.writeupTemplateId).toBe(templateId);
      });
    } finally {
      reopened.close();
    }
  });

  // protects=an interrupted template turn that wrote nothing never steals an older pending outside-agent Proposal on reopen (#4319); fails_when=startup sweep binds unrelated pending Proposals to the interrupted turn's template
  test("item 3 (no steal): quitting a template turn before it writes leaves an older pending Proposal unattributed", async () => {
    let phase: "ordinary" | "interrupted-template" = "ordinary";
    let templateStarted!: () => void;
    const waitTemplateStarted = new Promise<void>((resolve) => {
      templateStarted = resolve;
    });
    let releaseQuit!: () => void;
    const holdUntilQuit = new Promise<void>((resolve) => {
      releaseQuit = resolve;
    });

    const runner = ownAi(async (agent, request) => {
      const mindId = request.prompt.match(/mindId:\s*([0-9a-f-]+)/)?.[1] ?? "";
      if (phase === "ordinary") {
        const readRes = await agent.callTool({
          name: "read_mind",
          arguments: { mindId, named: true },
        });
        const read = readRes.structuredContent as { markdown: string; version: string };
        const res = await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId,
            version: read.version,
            changes: [{ paragraph: "¶0+", text: "Older unrelated pending note." }],
          },
        });
        expect(res.isError ?? false, res.content?.[0]?.text).toBe(false);
        return { kind: "finished", reply: "Proposed unrelated note." } as const;
      }
      templateStarted();
      await holdUntilQuit;
      return { kind: "failed", reason: "other" } as const;
    });

    const started = await startLiveAgentMeeting(
      vi.fn<Summarize>(),
      false,
      ["We will ship Friday."],
      "claude-code",
      { ownAi: runner.adapter },
    );
    const dir = started.dir;
    tempDirs.push(dir);
    const created = await started.core.createSkill({
      name: "fixture-unused-template",
      description: "Unused template.",
      steps: "## Sections\n\n- Unused section",
      meetingTemplate: true,
    });
    if (!created.ok) throw new Error("Failed to create fixture-unused-template.");
    const templateId = created.skill.id;
    const mindId = started.meeting.mindId;
    const meetingId = started.meeting.id;

    try {
      await started.core.updateAgent(started.pairing.id, { propose: true });
      started.push(4500);
      await until(started.core, meetingId, (state) => state.lines >= 1);
      await started.core.stopMeeting(meetingId);
      await until(
        started.core,
        meetingId,
        (state) => state.state === "saved" && !!state.documentId,
      );
      await vi.waitFor(async () => {
        expect((await started.core.listMeetings())[0]?.fill?.state).toBe("own-ai");
      });

      const { ended: firstEnded } = turnsOf(started.core);
      await started.core.askInNote({ mindId, words: "Add a quick reminder" });
      await firstEnded();

      // Start a template turn and quit before it calls propose_changes.
      phase = "interrupted-template";
      await started.core.askInNote({
        mindId,
        words: "Write notes using Unused",
        purpose: { kind: "meeting-notes", templateId },
      });
      await waitTemplateStarted;
      started.core.close();
      releaseQuit();
    } catch (error) {
      releaseQuit();
      started.core.close();
      throw error;
    }

    const reopened = startCore(dir, {
      ownAi: ownAi(async () => ({ kind: "finished", reply: "" })).adapter,
    });
    try {
      const [snap] = await reopened.readMindContents([mindId]);
      if (!snap) throw new Error("Expected Mind snapshot after reopen.");
      await reopened.applyMindUpdate(mindId, acceptAllProposals(snap.state));
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect((await reopened.listMeetings())[0]?.writeupTemplateId).toBeUndefined();
    } finally {
      reopened.close();
    }
  });

  // protects=notifyMeetingNotesHeld tracks applied vs held requests per request id (#4319); fails_when=an earlier applied write hides a later held request as waitingCount 0
  test("item 3 (accumulator): reports held requests even after an applied write in the same turn", () => {
    const db = {
      get: <T>() =>
        ({ purpose: JSON.stringify({ kind: "meeting-notes", templateId: "tpl-1" }) }) as T,
    };
    const events: MeetingNotesTurnEndInfo[] = [];
    const acc: MeetingWriteAccumulator = { addedIds: [], rewrittenBefore: {}, requests: [] };
    appendMeetingWrite(acc, { addedBlockIds: ["b1"], request: "req-1", applied: true });
    notifyMeetingNotesHeld(db, (info) => events.push(info), { mindId: "m1", turnId: "t1" }, acc);
    expect(events.at(-1)?.waitingCount).toBe(0);
    expect(events.at(-1)?.changedCount).toBeGreaterThan(0);

    appendMeetingWrite(acc, { addedBlockIds: ["b2"], request: "req-2", applied: false });
    notifyMeetingNotesHeld(db, (info) => events.push(info), { mindId: "m1", turnId: "t1" }, acc);
    expect(events.at(-1)?.waitingCount).toBe(1);
    expect(events.at(-1)?.changedCount).toBeGreaterThan(0);
  });

  // protects=when AI never corrects itself after a refused meeting rewrite, the turn fails with problem kept-yours and step writeProblem keep-yours in en and zh-CN; correcting in the same turn still lands (#4319 item 4); fails_when=uncorrected refusal ends as landed or reuses one-paragraph preserve-text wording
  test.each(["en", "zh-CN"] as const)(
    "item 4 (%s): uncorrected refused rewrite ends failed with kept-yours and keep-yours step wording",
    async (language) => {
      let giveUp = true;
      const runner = ownAi(async (agent, request) => {
        const mindId = request.prompt.match(/mindId:\s*([0-9a-f-]+)/)?.[1] ?? "";
        const readRes = await agent.callTool({
          name: "read_mind",
          arguments: { mindId, named: true },
        });
        const read = readRes.structuredContent as { markdown: string; version: string };
        const userPara = read.markdown
          .split("\n")
          .map((line) => /^¶([1-9]\d*)\s+.*Keep my addition/.exec(line.trim())?.[1])
          .find((n): n is string => n !== undefined);
        expect(userPara).toBeDefined();
        const refused = await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId,
            version: read.version,
            changes: [{ paragraph: `¶${userPara}`, remove: true }],
          },
        });
        expect(refused.isError).toBe(true);
        if (giveUp) {
          return { kind: "finished", reply: "I could not remove your paragraph." } as const;
        }
        const fixed = await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId,
            version: read.version,
            changes: [{ paragraph: "¶end+", text: "## Meeting notes\n\n- Launch Friday." }],
          },
        });
        expect(fixed.isError ?? false, fixed.content?.[0]?.text).toBe(false);
        return { kind: "finished", reply: "Kept your addition and wrote notes." } as const;
      });

      const started = await startLiveAgentMeeting(
        vi.fn<Summarize>(),
        false,
        ["Launch moved to Friday."],
        "claude-code",
        { ownAi: runner.adapter },
      );
      try {
        await started.core.updateSettings({ user: { language } });
        await started.core.updateAgent(started.pairing.id, { propose: true });
        started.push(4500);
        await until(started.core, started.meeting.id, (state) => state.lines >= 1);
        await started.core.stopMeeting(started.meeting.id);
        await until(
          started.core,
          started.meeting.id,
          (state) => state.state === "saved" && !!state.documentId,
        );
        await vi.waitFor(async () => {
          expect((await started.core.listMeetings())[0]?.fill?.state).toBe("own-ai");
        });

        const [before] = await started.core.readMindContents([started.meeting.mindId]);
        if (!before) throw new Error("Expected meeting Mind snapshot.");
        const seedDoc = new Y.Doc();
        Y.applyUpdate(seedDoc, before.state);
        const beforeVec = Y.encodeStateVector(seedDoc);
        seedDoc.transact(() => {
          seedDoc.getXmlFragment(MIND_CONTENT_FIELD).push([
            createElement({
              type: "paragraph",
              attrs: { [BLOCK_ID_ATTRIBUTE]: randomUUID() },
              content: [{ type: "text", text: "Keep my addition intact." }],
            }),
          ]);
        });
        await started.core.applyMindUpdate(
          started.meeting.mindId,
          Y.encodeStateAsUpdate(seedDoc, beforeVec),
        );
        seedDoc.destroy();

        // 1. AI tries to remove User's block and gives up without correcting itself.
        const { ended: firstEnded } = turnsOf(started.core);
        await started.core.askInNote({
          mindId: started.meeting.mindId,
          words: "Write notes",
          purpose: { kind: "meeting-notes", templateId: null },
        });
        const end = await firstEnded();
        expect(end.state).toBe("failed");
        expect(end.problem).toBe("kept-yours");

        const turns = await started.core.noteTurnsForMind(started.meeting.mindId);
        const turn = turns.at(-1);
        expect(turn?.outcome).toBe("failed");
        expect(turn?.problem).toBe("kept-yours");
        const refusedStep = turn?.steps?.find(
          (step) =>
            step.kind === "call" &&
            step.tool === "propose_changes" &&
            step.writeProblem === "keep-yours",
        );
        expect(refusedStep).toBeDefined();

        const noteLine = translate(language, "noteAsk.problem.kept-yours", {
          agent: "Claude Code",
        });
        const stepLine = translate(language, "noteColumn.writeProblem.keep-yours");
        if (language === "en") {
          expect(noteLine).toContain("weren’t rewritten");
          expect(noteLine).toContain("your additions");
          expect(noteLine).toContain("were kept");
          expect(stepLine).toContain("rewrite");
          expect(stepLine).not.toContain("revised paragraph");
        } else {
          expect(noteLine).toContain("已保留");
          expect(noteLine).toContain("笔记未重写");
          expect(stepLine).toContain("重写");
          expect(stepLine).not.toContain("修改段落");
        }

        // 2. When AI corrects itself in the same turn, the turn still lands cleanly.
        giveUp = false;
        const { ended: secondEnded } = turnsOf(started.core);
        await started.core.askInNote({
          mindId: started.meeting.mindId,
          words: "Write notes",
          purpose: { kind: "meeting-notes", templateId: null },
        });
        const secondEnd = await secondEnded();
        expect(secondEnd.state).toBe("landed");
        expect(secondEnd.problem).toBeNull();
      } finally {
        started.core.close();
      }
    },
  );

  // protects=AI-written code blocks are classified by GENERATED_MARK so refill replaces them while User-written/edited code blocks and unauthored atoms (inlineMath, horizontalRule, picture) stay protected (#4319 item 5); fails_when=AI code blocks stay marked as User's or User code blocks / atom nodes lose protection
  test("item 5: classifies codeBlock by GENERATED_MARK and keeps unauthored atoms protected", async () => {
    const doc = new Y.Doc();
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    const aiCode = createElement({
      type: "codeBlock",
      attrs: { [BLOCK_ID_ATTRIBUTE]: randomUUID(), language: "ts" },
      content: [{ type: "text", text: "const fromAi = 1;", marks: [{ type: GENERATED_MARK }] }],
    });
    const userCode = createElement({
      type: "codeBlock",
      attrs: { [BLOCK_ID_ATTRIBUTE]: randomUUID(), language: "ts" },
      content: [{ type: "text", text: "const fromUser = 2;" }],
    });
    const editedAiCode = createElement({
      type: "codeBlock",
      attrs: { [BLOCK_ID_ATTRIBUTE]: randomUUID(), language: "ts" },
      content: [
        { type: "text", text: "const fromAi = 1;\n", marks: [{ type: GENERATED_MARK }] },
        { type: "text", text: "const userEdit = 3;" },
      ],
    });
    const indentedAiCode = createElement({
      type: "codeBlock",
      attrs: { [BLOCK_ID_ATTRIBUTE]: randomUUID(), language: "ts" },
      content: [
        { type: "text", text: "  " },
        { type: "text", text: "const fromAi = 1;", marks: [{ type: GENERATED_MARK }] },
      ],
    });
    const emptyCode = createElement({
      type: "codeBlock",
      attrs: { [BLOCK_ID_ATTRIBUTE]: randomUUID(), language: "ts" },
      content: [],
    });
    const inlineMathPara = createElement({
      type: "paragraph",
      attrs: { [BLOCK_ID_ATTRIBUTE]: randomUUID() },
      content: [
        { type: "text", text: "Rate is ", marks: [{ type: GENERATED_MARK }] },
        { type: "inlineMath", attrs: { latex: "x^2" } },
      ],
    });
    const rule = createElement({
      type: "horizontalRule",
      attrs: { [BLOCK_ID_ATTRIBUTE]: randomUUID() },
    });
    const picture = createElement({
      type: PICTURE_NODE,
      attrs: { [BLOCK_ID_ATTRIBUTE]: randomUUID(), src: PNG_1X1, alt: "Diagram" },
    });
    const aiTableWithAiCode = createElement({
      type: "table",
      attrs: { [BLOCK_ID_ATTRIBUTE]: randomUUID() },
      content: [
        {
          type: "tableRow",
          content: [
            {
              type: "tableCell",
              content: [
                {
                  type: "codeBlock",
                  attrs: { language: "ts" },
                  content: [
                    { type: "text", text: "const inTable = 1;", marks: [{ type: GENERATED_MARK }] },
                  ],
                },
              ],
            },
          ],
        },
      ],
    });
    const aiTableWithUserCode = createElement({
      type: "table",
      attrs: { [BLOCK_ID_ATTRIBUTE]: randomUUID() },
      content: [
        {
          type: "tableRow",
          content: [
            {
              type: "tableCell",
              content: [
                {
                  type: "paragraph",
                  content: [{ type: "text", text: "Header", marks: [{ type: GENERATED_MARK }] }],
                },
                {
                  type: "codeBlock",
                  attrs: { language: "ts" },
                  content: [{ type: "text", text: "const userInTable = 2;" }],
                },
              ],
            },
          ],
        },
      ],
    });
    blocks.push([
      aiCode,
      userCode,
      editedAiCode,
      indentedAiCode,
      emptyCode,
      inlineMathPara,
      rule,
      picture,
      aiTableWithAiCode,
      aiTableWithUserCode,
    ]);

    expect(classifyMeetingBlock(aiCode)).toBeNull();
    expect(classifyMeetingBlock(userCode)).toBe("wrote");
    expect(classifyMeetingBlock(editedAiCode)).toBe("changed");
    expect(classifyMeetingBlock(indentedAiCode)).toBe("changed");
    expect(classifyMeetingBlock(emptyCode)).toBe("wrote");
    expect(classifyMeetingBlock(inlineMathPara)).toBe("changed");
    expect(classifyMeetingBlock(rule)).toBe("wrote");
    expect(classifyMeetingBlock(picture)).toBe("wrote");
    expect(classifyMeetingBlock(aiTableWithAiCode)).toBeNull();
    expect(classifyMeetingBlock(aiTableWithUserCode)).toBe("changed");
    doc.destroy();

    // End-to-end core refill: AI-written codeBlock is replaced cleanly; User-written codeBlock is protected.
    let phase: "initial" | "refill" = "initial";
    let refillRead = "";
    const runner = ownAi(async (agent, request) => {
      const mindId = request.prompt.match(/mindId:\s*([0-9a-f-]+)/)?.[1] ?? "";
      const readRes = await agent.callTool({
        name: "read_mind",
        arguments: { mindId, named: true },
      });
      const read = readRes.structuredContent as { markdown: string; version: string };
      if (phase === "initial") {
        const res = await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId,
            version: read.version,
            changes: [
              {
                paragraph: "¶0+",
                text: "## Meeting notes\n\n```ts\nconst aiGeneratedCode = 1;\n```",
              },
            ],
          },
        });
        expect(res.isError ?? false, res.content?.[0]?.text).toBe(false);
        return { kind: "finished", reply: "Wrote initial notes with code." } as const;
      }
      refillRead = read.markdown;
      const aiCodePara = read.markdown
        .split("\n")
        .map((line) => /^¶([1-9]\d*)\s+```(?:ts|typescript)/.exec(line.trim())?.[1])
        .find((n): n is string => n !== undefined);
      const userCodePara = read.markdown
        .split("\n")
        .map(
          (line) =>
            /^¶([1-9]\d*)\s+\(the User wrote this\)\s+```(?:ts|typescript)/.exec(line.trim())?.[1],
        )
        .find((n): n is string => n !== undefined);
      const userTablePara = read.markdown
        .split("\n")
        .map(
          (line) =>
            /^¶([1-9]\d*)\s+\(the User (?:wrote|changed) this\)\s+\(table/.exec(line.trim())?.[1],
        )
        .find((n): n is string => n !== undefined);
      const indentedCodePara = read.markdown
        .split("\n")
        .map(
          (line) =>
            /^¶([1-9]\d*)\s+\(the User changed this\)\s+```(?:ts|typescript)/.exec(
              line.trim(),
            )?.[1],
        )
        .find((n): n is string => n !== undefined);
      const inlineMathParaNum = read.markdown
        .split("\n")
        .map(
          (line) =>
            /^¶([1-9]\d*)\s+\(the User (?:wrote|changed) this\)\s+.*Rate is/.exec(line.trim())?.[1],
        )
        .find((n): n is string => n !== undefined);
      expect(aiCodePara).toBeDefined();
      expect(userCodePara).toBeDefined();
      expect(indentedCodePara).toBeDefined();
      expect(userTablePara).toBeDefined();
      expect(inlineMathParaNum).toBeDefined();
      // Removing User's codeBlock, an indented AI codeBlock, a table containing User code, or an inlineMath paragraph must be refused.
      for (const target of [userCodePara, indentedCodePara, userTablePara, inlineMathParaNum]) {
        const refused = await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId,
            version: read.version,
            changes: [{ paragraph: `¶${target}`, remove: true }],
          },
        });
        expect(refused.isError, `Expected refusal for ¶${target}`).toBe(true);
      }
      // Replacing AI's heading and removing AI's codeBlock succeeds cleanly.
      const replaced = await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId,
          version: read.version,
          changes: [{ paragraph: `¶${aiCodePara}`, text: "## Open commitments\n\n- Fresh item." }],
        },
      });
      expect(replaced.isError ?? false, replaced.content?.[0]?.text).toBe(false);
      return { kind: "finished", reply: "Refilled without leaving old AI code." } as const;
    });

    const started = await startLiveAgentMeeting(
      vi.fn<Summarize>(),
      false,
      ["We will ship Friday."],
      "claude-code",
      { ownAi: runner.adapter },
    );
    try {
      await started.core.updateAgent(started.pairing.id, { propose: true });
      started.push(4500);
      await until(started.core, started.meeting.id, (state) => state.lines >= 1);
      await started.core.stopMeeting(started.meeting.id);
      await until(
        started.core,
        started.meeting.id,
        (state) => state.state === "saved" && !!state.documentId,
      );
      await vi.waitFor(async () => {
        expect((await started.core.listMeetings())[0]?.fill?.state).toBe("own-ai");
      });

      const { ended: firstEnded } = turnsOf(started.core);
      await started.core.askInNote({
        mindId: started.meeting.mindId,
        words: "Write notes",
        purpose: { kind: "meeting-notes", templateId: null },
      });
      await firstEnded();

      // Accept turn 1's proposed notes (no renderer window in core tests) and add a User-written codeBlock beside the AI-written codeBlock.
      const [mid] = await started.core.readMindContents([started.meeting.mindId]);
      if (!mid) throw new Error("Expected snapshot after initial write.");
      await started.core.applyMindUpdate(started.meeting.mindId, acceptAllProposals(mid.state));
      const [acceptedMid] = await started.core.readMindContents([started.meeting.mindId]);
      if (!acceptedMid) throw new Error("Expected accepted snapshot after initial write.");
      const uDoc = new Y.Doc();
      Y.applyUpdate(uDoc, acceptedMid.state);
      const beforeVec = Y.encodeStateVector(uDoc);
      uDoc.transact(() => {
        uDoc.getXmlFragment(MIND_CONTENT_FIELD).push([
          createElement({
            type: "codeBlock",
            attrs: { [BLOCK_ID_ATTRIBUTE]: randomUUID(), language: "ts" },
            content: [{ type: "text", text: "const userKeptCode = 2;" }],
          }),
          createElement({
            type: "codeBlock",
            attrs: { [BLOCK_ID_ATTRIBUTE]: randomUUID(), language: "ts" },
            content: [
              { type: "text", text: "  " },
              {
                type: "text",
                text: "const userIndentedAi = 3;",
                marks: [{ type: GENERATED_MARK }],
              },
            ],
          }),
          createElement({
            type: "table",
            attrs: { [BLOCK_ID_ATTRIBUTE]: randomUUID() },
            content: [
              {
                type: "tableRow",
                content: [
                  {
                    type: "tableCell",
                    content: [
                      {
                        type: "paragraph",
                        content: [{ type: "text", text: "Col", marks: [{ type: GENERATED_MARK }] }],
                      },
                      {
                        type: "codeBlock",
                        attrs: { language: "ts" },
                        content: [{ type: "text", text: "const userTableCode = 9;" }],
                      },
                    ],
                  },
                ],
              },
            ],
          }),
          createElement({
            type: "paragraph",
            attrs: { [BLOCK_ID_ATTRIBUTE]: randomUUID() },
            content: [
              { type: "text", text: "Rate is ", marks: [{ type: GENERATED_MARK }] },
              { type: "inlineMath", attrs: { latex: "x^2" } },
            ],
          }),
        ]);
      });
      await started.core.applyMindUpdate(
        started.meeting.mindId,
        Y.encodeStateAsUpdate(uDoc, beforeVec),
      );
      uDoc.destroy();

      phase = "refill";
      const { ended: secondEnded } = turnsOf(started.core);
      await started.core.askInNote({
        mindId: started.meeting.mindId,
        words: "Refill notes",
        purpose: { kind: "meeting-notes", templateId: null },
      });
      const secondEnd = await secondEnded();
      expect(secondEnd.state, JSON.stringify({ secondEnd, refillRead })).toBe("landed");

      expect(refillRead).toContain("const aiGeneratedCode = 1;");
      expect(refillRead).toMatch(/¶\d+ \(the User wrote this\) ```ts/);

      const [after] = await started.core.readMindContents([started.meeting.mindId]);
      if (!after) throw new Error("Expected snapshot after refill.");
      const checkDoc = new Y.Doc();
      Y.applyUpdate(checkDoc, after.state);
      const hasPending = pendingProposals(checkDoc.getXmlFragment(MIND_CONTENT_FIELD)).length > 0;
      checkDoc.destroy();
      if (hasPending) {
        await started.core.applyMindUpdate(started.meeting.mindId, acceptAllProposals(after.state));
      }
      const [afterAccept] = await started.core.readMindContents([started.meeting.mindId]);
      if (!afterAccept) throw new Error("Expected accepted snapshot after refill.");
      const finalDoc = new Y.Doc();
      Y.applyUpdate(finalDoc, afterAccept.state);
      const xml = finalDoc.getXmlFragment(MIND_CONTENT_FIELD).toString();
      finalDoc.destroy();
      expect(xml).not.toContain("const aiGeneratedCode = 1;");
      expect(xml).toContain("const userKeptCode = 2;");
      expect(xml).toContain("const userIndentedAi = 3;");
      expect(xml).toContain("const userTableCode = 9;");
      expect(xml).toContain("x^2");
      expect(xml).toContain("Fresh item.");
    } finally {
      started.core.close();
    }
  });

  // protects=preloaded meeting Transcript (#4333) combines cleanly with #4319 items 3 and 4: an uncorrected refused rewrite on a preloaded Write notes turn ends with kept-yours, and quitting after proposing with a preloaded Citation handle then accepting on reopen moves writeupTemplateId; fails_when=preloaded Transcript delivery interferes with kept-yours turn outcome or held template tracking across quit
  test.each([false, true])(
    "combined (#4333 + #4319): preloaded Transcript Write notes keeps kept-yours on uncorrected refusal and moves template control on Accept after quit, conversation files %s",
    async (files) => {
      let phase: "refuse" | "propose-and-quit" = "refuse";
      let proposed!: () => void;
      const waitProposed = new Promise<void>((resolve) => {
        proposed = resolve;
      });
      let releaseQuit!: () => void;
      const holdUntilQuit = new Promise<void>((resolve) => {
        releaseQuit = resolve;
      });
      const deliveredPreloads: string[] = [];

      const runner = ownAi(async (agent, request) => {
        const delivered = request.deliverPrompt ? request.deliverPrompt() : request.prompt;
        const match = delivered.match(
          /<preloaded-transcript-data>\n([\s\S]*?)\n<\/preloaded-transcript-data>/,
        );
        expect(
          match?.[1],
          "Expected preloaded Transcript in delivered Write notes prompt",
        ).toBeTruthy();
        const preloaded = JSON.parse(match?.[1] ?? "{}") as { passages?: { text: string }[] };
        const handle =
          preloaded.passages
            ?.map((passage) => /\[:[^\]]+\]/.exec(passage.text)?.[0])
            .find((found): found is string => found !== undefined) ?? "";
        if (files) expect(handle, "no sentence handles on the files path").toBe("");
        else expect(handle).toMatch(/^\[:[^\]]+\]$/);
        deliveredPreloads.push(handle);

        const mindId = delivered.match(/mindId:\s*([0-9a-f-]+)/)?.[1] ?? "";
        const readRes = await agent.callTool({
          name: "read_mind",
          arguments: { mindId, named: true },
        });
        const read = readRes.structuredContent as { markdown: string; version: string };
        if (phase === "refuse") {
          const userPara = read.markdown
            .split("\n")
            .map((line) => /^¶([1-9]\d*)\s+.*Keep my preloaded addition/.exec(line.trim())?.[1])
            .find((n): n is string => n !== undefined);
          expect(userPara).toBeDefined();
          const refused = await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId,
              version: read.version,
              changes: [{ paragraph: `¶${userPara}`, remove: true }],
            },
          });
          expect(refused.isError).toBe(true);
          return { kind: "finished", reply: "Stopped without rewriting." } as const;
        }

        // Propose using the preloaded Transcript's Citation handle (zero read_passages calls), then quit.
        const res = await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId,
            version: read.version,
            changes: [
              {
                paragraph: "¶0+",
                text: `## Preloaded commitments\n\n- Ship Friday${handle ? ` ${handle}` : ""}`,
              },
            ],
          },
        });
        expect(res.isError ?? false, res.content?.[0]?.text).toBe(false);
        proposed();
        await holdUntilQuit;
        return { kind: "failed", reason: "other" } as const;
      });

      const started = await startLiveAgentMeeting(
        vi.fn<Summarize>(),
        false,
        ["We will ship Friday after QA sign-off."],
        "claude-code",
        await ownAiWithFiles(runner.adapter, files),
      );
      const dir = started.dir;
      tempDirs.push(dir);
      const mindId = started.meeting.mindId;
      const meetingId = started.meeting.id;
      const created = await started.core.createSkill({
        name: "fixture-preloaded-quit",
        description: "Preloaded quit template.",
        steps: "## Sections\n\n- Preloaded commitments",
        meetingTemplate: true,
      });
      if (!created.ok) throw new Error("Failed to create fixture-preloaded-quit.");
      const templateId = created.skill.id;

      try {
        await started.core.updateAgent(started.pairing.id, { propose: true });
        started.push(4500);
        await until(started.core, meetingId, (state) => state.lines >= 1);
        await started.core.stopMeeting(meetingId);
        const savedDocId = await until(
          started.core,
          meetingId,
          (state) => state.state === "saved" && !!state.documentId,
        );
        await vi.waitFor(async () => {
          const meeting = (await started.core.listMeetings()).find((each) => each.id === meetingId);
          expect(meeting?.fill?.state).toBe("own-ai");
          const doc = (await started.core.listDocuments()).find(
            (each) => each.id === savedDocId.documentId,
          );
          expect(doc?.status).toBe("ready");
        });

        // Add a User-written paragraph to trigger the meeting-notes guard on the preloaded turn.
        const [snap] = await started.core.readMindContents([mindId]);
        if (!snap) throw new Error("Expected Mind snapshot.");
        const userDoc = new Y.Doc();
        Y.applyUpdate(userDoc, snap.state);
        const beforeVec = Y.encodeStateVector(userDoc);
        userDoc.transact(() => {
          userDoc.getXmlFragment(MIND_CONTENT_FIELD).push([
            createElement({
              type: "paragraph",
              attrs: { [BLOCK_ID_ATTRIBUTE]: randomUUID() },
              content: [{ type: "text", text: "Keep my preloaded addition." }],
            }),
          ]);
        });
        await started.core.applyMindUpdate(mindId, Y.encodeStateAsUpdate(userDoc, beforeVec));
        userDoc.destroy();

        // Part 1: preloaded Transcript turn whose refused rewrite is never corrected -> kept-yours.
        const { ended: firstEnded } = turnsOf(started.core);
        await started.core.askInNote({
          mindId,
          words: "Write notes",
          purpose: { kind: "meeting-notes", templateId: null },
        });
        const firstEnd = await firstEnded();
        expect(firstEnd.state).toBe("failed");
        expect(firstEnd.problem).toBe("kept-yours");
        const firstTurns = await started.core.noteTurnsForMind(mindId);
        expect(firstTurns.at(-1)?.problem).toBe("kept-yours");
        expect(
          firstTurns
            .at(-1)
            ?.steps?.some(
              (step) =>
                step.kind === "call" &&
                step.tool === "propose_changes" &&
                step.writeProblem === "keep-yours",
            ),
        ).toBe(true);

        // Part 2: preloaded Transcript turn with a template proposes a cited change, then quits before ending.
        phase = "propose-and-quit";
        await started.core.askInNote({
          mindId,
          words: "Write notes using Preloaded",
          purpose: { kind: "meeting-notes", templateId },
        });
        await waitProposed;
        expect(deliveredPreloads).toHaveLength(2);
        expect((await started.core.listMeetings())[0]?.writeupTemplateId).toBeUndefined();
        started.core.close();
        releaseQuit();
      } catch (error) {
        releaseQuit();
        started.core.close();
        throw error;
      }

      // Reopen on the same data folder: Accept on the pending card moves writeupTemplateId to templateId.
      const reopened = startCore(dir, {
        ownAi: ownAi(async () => ({ kind: "finished", reply: "" })).adapter,
      });
      try {
        expect((await reopened.listMeetings())[0]?.writeupTemplateId).toBeUndefined();
        const turns = await reopened.noteTurnsForMind(mindId);
        expect(turns.at(-1)?.outcome).toBe("stopped");
        expect(turns.at(-1)?.problem).toBe("app-closed");
        const [snap] = await reopened.readMindContents([mindId]);
        if (!snap) throw new Error("Expected Mind snapshot after reopen.");
        await reopened.applyMindUpdate(mindId, acceptAllProposals(snap.state));
        await vi.waitFor(async () => {
          expect((await reopened.listMeetings())[0]?.writeupTemplateId).toBe(templateId);
        });
      } finally {
        reopened.close();
      }
    },
  );
});

const yoursParagraph = () =>
  createElement({
    type: "paragraph",
    attrs: { [BLOCK_ID_ATTRIBUTE]: randomUUID() },
    content: [{ type: "text", text: "Keep my addition intact." }],
  });

/** A saved meeting on the User's own AI whose Note holds `blocks`: by default, a paragraph of the User's. */
async function meetingWithYours(adapter: OwnAiRunner, blocks = () => [yoursParagraph()]) {
  const started = await startLiveAgentMeeting(
    vi.fn<Summarize>(),
    false,
    ["Launch moved to Friday."],
    "claude-code",
    { ownAi: adapter },
  );
  tempDirs.push(started.dir);
  await started.core.updateAgent(started.pairing.id, { propose: true });
  started.push(4500);
  await until(started.core, started.meeting.id, (state) => state.lines >= 1);
  await started.core.stopMeeting(started.meeting.id);
  await until(
    started.core,
    started.meeting.id,
    (state) => state.state === "saved" && !!state.documentId,
  );
  await vi.waitFor(async () => {
    expect((await started.core.listMeetings())[0]?.fill?.state).toBe("own-ai");
  });
  const [before] = await started.core.readMindContents([started.meeting.mindId]);
  if (!before) throw new Error("Expected meeting Mind snapshot.");
  const doc = new Y.Doc();
  Y.applyUpdate(doc, before.state);
  const vector = Y.encodeStateVector(doc);
  doc.transact(() => {
    doc.getXmlFragment(MIND_CONTENT_FIELD).push(blocks());
  });
  await started.core.applyMindUpdate(started.meeting.mindId, Y.encodeStateAsUpdate(doc, vector));
  doc.destroy();
  return started;
}

/** Its rewrite of the User's paragraph is refused, then `after` runs and its reply ends the run. */
function refusedThen(after: (agent: Agent, mindId: string) => Promise<string>) {
  return ownAi(async (agent, request) => {
    const mindId = request.prompt.match(/mindId:\s*([0-9a-f-]+)/)?.[1] ?? "";
    const read = (await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }))
      .structuredContent as { markdown: string; version: string };
    const yours = read.markdown
      .split("\n")
      .map((line) => /^(¶[1-9]\d*)\s+.*Keep my addition/.exec(line.trim())?.[1])
      .find((name): name is string => name !== undefined);
    const refused = await agent.callTool({
      name: "propose_changes",
      arguments: { mindId, version: read.version, changes: [{ paragraph: yours, remove: true }] },
    });
    expect(refused.isError).toBe(true);
    return { kind: "finished", reply: await after(agent, mindId) } as const;
  });
}

/**
 * `meetingWithYours`, its AI-written Blocks the notes of an earlier press of Write notes, recorded
 * as a version before #4319 kept them: by Block id, with no record of what they held.
 */
async function meetingWithEarlierNotes(adapter: OwnAiRunner, blocks: () => Y.XmlElement[]) {
  const started = await meetingWithYours(adapter, blocks);
  const [note] = await started.core.readMindContents([started.meeting.mindId]);
  if (!note) throw new Error("Expected meeting Mind snapshot.");
  const doc = new Y.Doc();
  Y.applyUpdate(doc, note.state);
  const aiWritten: string[] = [];
  const visit = (parent: Y.XmlFragment | Y.XmlElement) => {
    for (const child of parent.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      const id = child.getAttribute(BLOCK_ID_ATTRIBUTE);
      if (typeof id === "string" && classifyMeetingBlock(child) === null) aiWritten.push(id);
      visit(child);
    }
  };
  visit(doc.getXmlFragment(MIND_CONTENT_FIELD));
  doc.destroy();
  const press = {
    turnId: randomUUID(),
    previousTemplateId: null,
    templateId: null,
    addedIds: aiWritten,
    requests: [],
    state: "applied",
  };
  const db = openDatabase(join(started.dir, DATABASE_FILE));
  try {
    db.run("UPDATE meetings SET fill = json_set(fill, '$.ownAiTemplates', json(?)) WHERE id = ?", [
      JSON.stringify([press]),
      started.meeting.id,
    ]);
  } finally {
    db.close();
  }
  return started;
}

async function writeNotes(started: Awaited<ReturnType<typeof meetingWithYours>>) {
  const { ended } = turnsOf(started.core);
  await started.core.askInNote({
    mindId: started.meeting.mindId,
    words: "Write notes",
    purpose: { kind: "meeting-notes", templateId: null },
  });
  return ended();
}

const answersOf = async (started: Awaited<ReturnType<typeof meetingWithYours>>) =>
  (await started.core.listAiUse(started.meeting.mindId)).filter((each) => each.kind === "answer");

describe("A refused meeting rewrite ends on what the turn did after it (#4319)", () => {
  // protects=a refused rewrite followed by a Word file saved from the Note ends landed, so Try again never saves the file twice (#4319); fails_when=the kept-yours end ignores writes outside the Note
  test("saving the Note as a Word file after the refusal ends landed", async () => {
    let saved = false;
    const started = await meetingWithYours(
      refusedThen(async (agent, mindId) => {
        const result = await agent.callTool({ name: "save_as_word", arguments: { mindId } });
        expect(result.isError ?? false, result.content?.[0]?.text).toBe(false);
        saved = true;
        return "Saved the notes as a Word file and kept your addition.";
      }).adapter,
    );
    try {
      const end = await writeNotes(started);
      expect(saved).toBe(true);
      expect(end.state).toBe("landed");
      expect(end.problem).toBeNull();
      expect((await started.core.noteTurnsForMind(started.meeting.mindId)).at(-1)?.outcome).toBe(
        "landed",
      );
    } finally {
      started.core.close();
    }
  });

  // protects=a refused rewrite followed by a change that waits in another Note ends landed (#4319); fails_when=the kept-yours end ignores waiting changes
  test("a change waiting for the User in another Note after the refusal ends landed", async () => {
    let otherId = "";
    const started = await meetingWithYours(
      refusedThen(async (agent) => {
        const read = (
          await agent.callTool({ name: "read_mind", arguments: { mindId: otherId, named: true } })
        ).structuredContent as { version: string };
        const result = await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: otherId,
            version: read.version,
            changes: [{ paragraph: "¶0+", text: "Launch moved to Friday." }],
          },
        });
        expect(result.isError ?? false, result.content?.[0]?.text).toBe(false);
        return "Put the launch date in your plan.";
      }).adapter,
    );
    try {
      const folder = (await started.core.getLibrary()).groups.find(
        (each) => each.name === "Launch",
      );
      otherId = (await started.core.createMind({ title: "Plan", folderId: folder?.id })).id;
      const end = await writeNotes(started);
      expect(end.waiting.map((each) => each.mindId)).toEqual([otherId]);
      expect(end.state).toBe("landed");
      expect(end.problem).toBeNull();
    } finally {
      started.core.close();
    }
  });

  // protects=a refused rewrite followed by a new Note ends landed (#4319); fails_when=the kept-yours end ignores Notes made
  test("a new Note made after the refusal ends landed", async () => {
    const started = await meetingWithYours(
      refusedThen(async (agent) => {
        const result = await agent.callTool({
          name: "create_mind",
          arguments: { title: "Launch notes", markdown: "Launch moved to Friday." },
        });
        expect(result.isError ?? false, result.content?.[0]?.text).toBe(false);
        return "Wrote the notes in a new Note and kept your addition.";
      }).adapter,
    );
    try {
      const end = await writeNotes(started);
      expect(end.made.map((each) => each.title)).toEqual(["Launch notes"]);
      expect(end.state).toBe("landed");
      expect(end.problem).toBeNull();
    } finally {
      started.core.close();
    }
  });

  // protects=a kept-yours turn the AI answered in words counts once in the record of AI use, as an answer (#4319); fails_when=the failed end drops the answer row the same turn wrote on main
  test("a kept-yours turn answered in words records one answer", async () => {
    const started = await meetingWithYours(
      refusedThen(async () => "Your addition stays; I left the notes as they are.").adapter,
    );
    try {
      const before = (await answersOf(started)).length;
      const end = await writeNotes(started);
      expect(end.state).toBe("failed");
      expect(end.problem).toBe("kept-yours");
      expect((await answersOf(started)).length).toBe(before + 1);
    } finally {
      started.core.close();
    }
  });

  // protects=a kept-yours turn with no words records no answer, as a failed turn with no reply does (#4319); fails_when=an empty reply is counted as an answer
  test("a kept-yours turn with an empty reply records no answer", async () => {
    const started = await meetingWithYours(refusedThen(async () => "").adapter);
    try {
      const before = await started.core.listAiUse(started.meeting.mindId);
      const end = await writeNotes(started);
      expect(end.state).toBe("failed");
      expect(end.problem).toBe("kept-yours");
      expect(await started.core.listAiUse(started.meeting.mindId)).toEqual(before);
    } finally {
      started.core.close();
    }
  });
});

type Content = Parameters<typeof createElement>[0];
const aiWords = (text: string): Content => ({
  type: "paragraph",
  attrs: { [BLOCK_ID_ATTRIBUTE]: randomUUID() },
  content: [{ type: "text", text, marks: [{ type: GENERATED_MARK }] }],
});
const yourCode: Content = {
  type: "codeBlock",
  attrs: { [BLOCK_ID_ATTRIBUTE]: randomUUID(), language: "ts" },
  content: [{ type: "text", text: "const mine = 2;" }],
};
const yourPicture: Content = {
  type: PICTURE_NODE,
  attrs: { [BLOCK_ID_ATTRIBUTE]: randomUUID(), src: PNG_1X1, alt: "Whiteboard" },
};
const yourFormula: Content = {
  type: "blockMath",
  attrs: { [BLOCK_ID_ATTRIBUTE]: randomUUID(), latex: "x^2" },
};
const cell = (...content: Content[]): Content => ({ type: "tableCell", content });
const row = (...cells: Content[]): Content => ({ type: "tableRow", content: cells });
const table = (...rows: Content[]): Content => ({
  type: "table",
  attrs: { [BLOCK_ID_ATTRIBUTE]: randomUUID() },
  content: rows,
});
const quoted = (content: Content): Content => ({ type: "blockquote", content: [content] });

/** The Note's text once the User applies every change waiting in it. */
function appliedText(state: Uint8Array): string {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, state);
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    resolveProposals(blocks, () => true, "accept");
    return blocks.toString();
  } finally {
    doc.destroy();
  }
}

const yourWords = (text: string): Content => ({
  type: "paragraph",
  attrs: { [BLOCK_ID_ATTRIBUTE]: randomUUID() },
  content: [{ type: "text", text }],
});
const headingRow = () => row(cell(aiWords("Owner")), cell(aiWords("Task")));
const danaRow = (...beside: Content[]) =>
  table(headingRow(), row(cell(aiWords("Dana")), cell(...beside)));

describe("A meeting write that takes table parts out keeps the User's writing in them (#4319)", () => {
  // protects=a write that takes out or writes over a table, row, column or cell is judged on everything that part holds (#4319); fails_when=only the paragraphs the call names are judged and the User's code block, picture, formula or words in the same part go with them
  test.each([
    {
      holds: "only AI text, its only named paragraph removed",
      blocks: () => [table(row(cell(aiWords("Owner: Dana"))))],
      ask: { at: ["Owner: Dana"] },
      refused: false,
      stays: [],
    },
    {
      holds: "AI text and the User's code block in one cell, the paragraph removed",
      blocks: () => [table(row(cell(aiWords("Owner: Dana"), yourCode)))],
      ask: { at: ["Owner: Dana"] },
      refused: true,
      stays: ["const mine = 2;"],
    },
    {
      holds: "the User's code block in the row its paragraphs' removal takes out",
      blocks: () => [danaRow(yourCode)],
      ask: { at: ["Dana"] },
      refused: true,
      stays: ["const mine = 2;"],
    },
    {
      holds: "the User's code block in another row than the one taken out",
      blocks: () => [
        table(
          headingRow(),
          row(cell(aiWords("Dana")), cell(yourCode)),
          row(cell(aiWords("Lee")), cell(aiWords("Ship"))),
        ),
      ],
      ask: { at: ["Lee", "Ship"] },
      refused: false,
      stays: ["const mine = 2;"],
    },
    {
      holds: "the User's picture in the column taken out",
      blocks: () => [
        table(headingRow(), row(cell(aiWords("Dana")), cell(aiWords("Ship"), yourPicture))),
      ],
      ask: { at: ["Task", "Ship"] },
      refused: true,
      stays: ["Whiteboard"],
    },
    {
      holds: "the User's display formula, the table in a quote, its only paragraph removed",
      blocks: () => [quoted(table(row(cell(aiWords("Owner: Dana"), yourFormula))))],
      ask: { at: ["Owner: Dana"] },
      refused: true,
      stays: ["x^2"],
    },
    {
      holds: "the User's words in another cell, one AI cell paragraph removed",
      blocks: () => [danaRow(yourWords("My own task"))],
      ask: { at: ["Dana"] },
      refused: false,
      stays: ["My own task"],
    },
    {
      holds: "the User's code block in the next cell, rows sent to a cell replace its row",
      blocks: () => [danaRow(yourCode)],
      ask: { at: ["Dana"], text: "| Dana | Ship |" },
      refused: true,
      stays: ["const mine = 2;"],
    },
    {
      holds: "the User's code block in the AI's own cell, rows sent to it replace its row",
      blocks: () => [
        table(headingRow(), row(cell(aiWords("Dana"), yourCode), cell(aiWords("Ship")))),
      ],
      ask: { at: ["Dana"], text: "| Dana | Ship now |" },
      refused: false,
      stays: ["const mine = 2;", "Ship now"],
    },
    {
      holds: "the User's picture in the next cell, rows sent to a cell replace its row",
      blocks: () => [danaRow(yourPicture)],
      ask: { at: ["Dana"], text: "| Dana | Ship |" },
      refused: true,
      stays: ["Whiteboard"],
    },
    {
      holds: "the User's display formula in the next cell, rows sent to a cell replace its row",
      blocks: () => [danaRow(yourFormula)],
      ask: { at: ["Dana"], text: "| Dana | Ship |" },
      refused: true,
      stays: ["x^2"],
    },
    {
      holds: "the User's words in the next cell, rows sent to a cell replace its row",
      blocks: () => [danaRow(yourWords("My own task"))],
      ask: { at: ["Dana"], text: "| Dana | Ship |" },
      refused: true,
      stays: ["My own task"],
    },
    {
      holds: "the User's code block in the next cell, two rows sent to a cell",
      blocks: () => [danaRow(yourCode)],
      ask: { at: ["Dana"], text: "| Dana | Ship |\n| Lee | Test |" },
      refused: true,
      stays: ["const mine = 2;"],
    },
    {
      holds: "the User's code block in a body cell, the whole table sent to a heading cell",
      blocks: () => [danaRow(yourCode)],
      ask: { at: ["Owner"], text: "| Owner | Task |\n| --- | --- |\n| Dana | Ship |" },
      refused: true,
      stays: ["const mine = 2;"],
    },
    {
      holds: "AI words in the next cell, rows sent to a cell replace its row",
      blocks: () => [danaRow(aiWords("Ship"))],
      ask: { at: ["Dana"], text: "| Dana | Ship Friday |" },
      refused: false,
      stays: ["Ship Friday"],
    },
    {
      holds: "an empty next cell, rows sent to a cell replace its row",
      blocks: () => [danaRow({ type: "paragraph", attrs: { [BLOCK_ID_ATTRIBUTE]: randomUUID() } })],
      ask: { at: ["Dana"], text: "| Dana | Ship |" },
      refused: false,
      stays: ["Ship"],
    },
    {
      holds: "the User's code block in the row, rows added after a cell grow the table",
      blocks: () => [danaRow(yourCode)],
      ask: { at: ["Dana"], text: "| Lee | Test |", add: true },
      refused: false,
      stays: ["const mine = 2;", "Lee"],
    },
  ])("$holds: refused $refused", async ({ blocks, ask, refused, stays }) => {
    const told: { isError: boolean; text: string }[] = [];
    const runner = ownAi(async (agent, request) => {
      const mindId = request.prompt.match(/mindId:\s*([0-9a-f-]+)/)?.[1] ?? "";
      const read = (await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }))
        .structuredContent as { markdown: string; version: string };
      const names = ask.at.map(
        (words) => new RegExp(`(¶\\d+) ${words}(?: \\||$)`, "m").exec(read.markdown)?.[1],
      );
      expect(names, read.markdown).not.toContain(undefined);
      const result = await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId,
          version: read.version,
          changes: names.map((paragraph) =>
            ask.text === undefined
              ? { paragraph, remove: true }
              : { paragraph: ask.add ? `${paragraph}+` : paragraph, text: ask.text },
          ),
        },
      });
      told.push({ isError: result.isError ?? false, text: result.content?.[0]?.text ?? "" });
      return { kind: "finished", reply: "Tidied the table." } as const;
    });
    const started = await meetingWithEarlierNotes(runner.adapter, () =>
      blocks().map((block) => createElement(block)),
    );
    try {
      const end = await writeNotes(started);
      expect(told).toHaveLength(1);
      expect(told[0]?.isError, told[0]?.text).toBe(refused);
      expect(end.state).toBe(refused ? "failed" : "landed");
      if (refused) {
        expect(end.problem).toBe("kept-yours");
        expect(told[0]?.text).toContain("the User’s writing in the table");
      }
      const [after] = await started.core.readMindContents([started.meeting.mindId]);
      if (!after) throw new Error("Expected meeting Mind snapshot.");
      const applied = appliedText(after.state);
      for (const words of stays) expect(applied).toContain(words);
    } finally {
      started.core.close();
    }
  });
});

/** Accepts the waiting changes of `requests` only, as the User's Accept on their cards does. */
function acceptRequests(state: Uint8Array, requests: ReadonlySet<string>): Uint8Array {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, state);
    const before = Y.encodeStateVector(doc);
    resolveProposals(
      doc.getXmlFragment(MIND_CONTENT_FIELD),
      (ref) => requests.has(ref.request),
      "accept",
    );
    return Y.encodeStateAsUpdate(doc, before);
  } finally {
    doc.destroy();
  }
}

/** Takes the Blocks holding `words` out, as Undo of the changes that wrote them does. */
function takeOut(state: Uint8Array, words: readonly string[]): Uint8Array {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, state);
    const before = Y.encodeStateVector(doc);
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    doc.transact(() => {
      for (let at = blocks.length - 1; at >= 0; at -= 1) {
        const block = blocks.get(at);
        if (
          block instanceof Y.XmlElement &&
          words.some((each) => block.toString().includes(each))
        ) {
          blocks.delete(at, 1);
        }
      }
    });
    return Y.encodeStateAsUpdate(doc, before);
  } finally {
    doc.destroy();
  }
}

describe("The template control while a template turn's changes wait (#4319)", () => {
  /** A template turn that writes two changes in two calls, then waits until `finish` before it ends. */
  async function twoWaitingChanges() {
    let proposed!: () => void;
    const bothProposed = new Promise<void>((resolve) => {
      proposed = resolve;
    });
    let finish!: () => void;
    const finished = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const runner = ownAi(async (agent, request) => {
      const mindId = request.prompt.match(/mindId:\s*([0-9a-f-]+)/)?.[1] ?? "";
      for (const text of ["## Open commitments\n\n- Ship Friday.", "## Risks\n\n- QA may slip."]) {
        const read = (
          await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } })
        ).structuredContent as { version: string };
        const res = await agent.callTool({
          name: "propose_changes",
          arguments: { mindId, version: read.version, changes: [{ paragraph: "¶end+", text }] },
        });
        expect(res.isError ?? false, res.content?.[0]?.text).toBe(false);
      }
      proposed();
      await finished;
      return { kind: "finished", reply: "Wrote the notes." } as const;
    });
    const started = await startLiveAgentMeeting(
      vi.fn<Summarize>(),
      false,
      ["We will ship Friday."],
      "claude-code",
      { ownAi: runner.adapter },
    );
    tempDirs.push(started.dir);
    const created = await started.core.createSkill({
      name: "fixture-two-waiting",
      description: "Commitments and risks.",
      steps: "## Sections\n\n- Open commitments\n- Risks",
      meetingTemplate: true,
    });
    if (!created.ok) throw new Error("Failed to create fixture-two-waiting.");
    await started.core.updateAgent(started.pairing.id, { propose: true });
    started.push(4500);
    await until(started.core, started.meeting.id, (state) => state.lines >= 1);
    await started.core.stopMeeting(started.meeting.id);
    await until(
      started.core,
      started.meeting.id,
      (state) => state.state === "saved" && !!state.documentId,
    );
    await vi.waitFor(async () => {
      expect((await started.core.listMeetings())[0]?.fill?.state).toBe("own-ai");
    });
    const { ended } = turnsOf(started.core);
    await started.core.askInNote({
      mindId: started.meeting.mindId,
      words: "Write notes using Commitments and risks",
      purpose: { kind: "meeting-notes", templateId: created.skill.id },
    });
    await bothProposed;
    const state = async () => {
      const [snap] = await started.core.readMindContents([started.meeting.mindId]);
      if (!snap) throw new Error("Expected meeting Mind snapshot.");
      return snap.state;
    };
    const doc = new Y.Doc();
    Y.applyUpdate(doc, await state());
    const requests = [
      ...new Set(
        pendingProposals(doc.getXmlFragment(MIND_CONTENT_FIELD)).map((ref) => ref.request),
      ),
    ];
    doc.destroy();
    const template = async () => (await started.core.listMeetings())[0]?.writeupTemplateId;
    const finishTurn = async () => {
      finish();
      return ended();
    };
    return { started, templateId: created.skill.id, requests, state, template, finishTurn, finish };
  }

  // protects=accepting one of two waiting changes of a template turn leaves the control on the template from before until the last is resolved (#4319); fails_when=a held entry turns applied on its first accepted Block while another of its changes still waits
  test("the control moves only once the last waiting change is accepted", async () => {
    const run = await twoWaitingChanges();
    try {
      expect(run.requests).toHaveLength(2);
      const [first, second] = run.requests;
      expect(await run.template()).toBeUndefined();
      await run.started.core.applyMindUpdate(
        run.started.meeting.mindId,
        acceptRequests(await run.state(), new Set([first ?? ""])),
      );
      expect(await run.template()).toBeUndefined();
      await run.started.core.applyMindUpdate(
        run.started.meeting.mindId,
        acceptRequests(await run.state(), new Set([second ?? ""])),
      );
      expect(await run.template()).toBe(run.templateId);
      expect((await run.finishTurn()).state).toBe("landed");
    } finally {
      run.finish();
      run.started.core.close();
    }
  });

  // protects=a turn whose changes were accepted while it ran keeps the template from before it, so undoing them returns the control there (#4319); fails_when=the entry the turn's end replaces takes the control's new template as the one before it
  test("undoing changes accepted while the turn ran returns the control to the template before it", async () => {
    const run = await twoWaitingChanges();
    try {
      await run.started.core.applyMindUpdate(
        run.started.meeting.mindId,
        acceptRequests(await run.state(), new Set(run.requests)),
      );
      expect(await run.template()).toBe(run.templateId);
      expect((await run.finishTurn()).state).toBe("landed");
      expect(await run.template()).toBe(run.templateId);
      await run.started.core.applyMindUpdate(
        run.started.meeting.mindId,
        takeOut(await run.state(), ["Open commitments", "Ship Friday", "Risks", "QA may slip"]),
      );
      expect(await run.template()).toBeUndefined();
    } finally {
      run.finish();
      run.started.core.close();
    }
  });
});
