/**
 * Core tests for B1 (protecting User tables, pictures, charts, code blocks, emoji-only and
 * punctuation-only paragraphs in meeting Notes while leaving ordinary Notes/requests untouched),
 * Point 1 (core-owned writeupTemplateId across landing, Stop-after-propose, failure+Try again,
 * queued/held turns, Discard, and multi-step Undo/Redo), and Point 2 (quit mid-run recovery
 * setting problem = "app-closed" while keeping writeupTemplateId on the page's template) (#4270).
 */
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import type { CoreAdapters, OwnAiRunner } from "../../src/core/adapters";
import { createElement } from "../../src/core/answers/blocks";
import {
  BLOCK_ID_ATTRIBUTE,
  CHART_NODE,
  COMMENT_MARK,
  DOCUMENT_CHIP_NODE,
  MIND_CONTENT_FIELD,
  type NoteTurnEvent,
  PICTURE_NODE,
  PROPOSAL_ATTRIBUTE,
} from "../../src/core/api";
import {
  recordOwnAiTemplateTurn,
  syncOwnAiTemplateWithBlocks,
} from "../../src/core/meetings/ownAiTemplate";
import { markKeyOf } from "../../src/shared/markKeys";
import { buildAgentShim, connectLegacyAgent } from "../helpers/agents";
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
  const runs: RunRequest[] = [];
  const adapter: OwnAiRunner = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    purge: async () => true,
    choosesModes: (client: string) => client === "claude-code",
    async run(request) {
      runs.push(request);
      request.started?.();
      return act((await connectLegacyAgent(request.server)) as unknown as Agent, request);
    },
  };
  return { adapter, runs };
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

function seedFiveUserBlocksUpdate(baseState: Uint8Array): Uint8Array {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, baseState);
    const before = Y.encodeStateVector(doc);
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    doc.transact(() => {
      const table = createElement({
        type: "table",
        attrs: { [BLOCK_ID_ATTRIBUTE]: randomUUID() },
        content: [
          {
            type: "tableRow",
            content: [
              {
                type: "tableHeader",
                content: [
                  {
                    type: "paragraph",
                    attrs: { [BLOCK_ID_ATTRIBUTE]: randomUUID() },
                    content: [{ type: "text", text: "Owner" }],
                  },
                ],
              },
              {
                type: "tableHeader",
                content: [
                  {
                    type: "paragraph",
                    attrs: { [BLOCK_ID_ATTRIBUTE]: randomUUID() },
                    content: [{ type: "text", text: "Item" }],
                  },
                ],
              },
            ],
          },
          {
            type: "tableRow",
            content: [
              {
                type: "tableCell",
                content: [
                  {
                    type: "paragraph",
                    attrs: { [BLOCK_ID_ATTRIBUTE]: randomUUID() },
                    content: [{ type: "text", text: "Alice" }],
                  },
                ],
              },
              {
                type: "tableCell",
                content: [
                  {
                    type: "paragraph",
                    attrs: { [BLOCK_ID_ATTRIBUTE]: randomUUID() },
                    content: [{ type: "text", text: "Budget" }],
                  },
                ],
              },
            ],
          },
        ],
      });
      const picture = createElement({
        type: PICTURE_NODE,
        attrs: { [BLOCK_ID_ATTRIBUTE]: randomUUID(), src: PNG_1X1, alt: "Architecture sketch" },
      });
      const chart = createElement({
        type: CHART_NODE,
        attrs: {
          [BLOCK_ID_ATTRIBUTE]: randomUUID(),
          kind: "bar",
          title: "Q4 Spend",
          labels: ["Q3", "Q4"],
          series: [{ name: "Spend", values: [10, 12] }],
        },
      });
      const codeBlock = createElement({
        type: "codeBlock",
        attrs: { [BLOCK_ID_ATTRIBUTE]: randomUUID(), language: "ts" },
        content: [{ type: "text", text: "const shipDate = 'Friday';" }],
      });
      const emoji = createElement({
        type: "paragraph",
        attrs: { [BLOCK_ID_ATTRIBUTE]: randomUUID() },
        content: [{ type: "text", text: "🚀" }],
      });
      const punctuation = createElement({
        type: "paragraph",
        attrs: { [BLOCK_ID_ATTRIBUTE]: randomUUID() },
        content: [{ type: "text", text: "???" }],
      });
      const inlineCode = createElement({
        type: "paragraph",
        attrs: { [BLOCK_ID_ATTRIBUTE]: randomUUID() },
        content: [{ type: "text", text: "npm test", marks: [{ type: "code" }] }],
      });
      blocks.insert(blocks.length, [
        table,
        picture,
        chart,
        codeBlock,
        emoji,
        punctuation,
        inlineCode,
      ]);
    });
    return Y.encodeStateAsUpdate(doc, before);
  } finally {
    doc.destroy();
  }
}

describe("meeting notes protection guard and core-owned template state (#4270)", {
  timeout: 60_000,
}, () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=every User block kind (table, picture, chart, code block, emoji-only, punctuation-only, inline-code-only) is labelled in read_mind on a meeting Note and refused by propose_changes under meeting-notes purpose with zero writes, while a corrected retry lands cleanly, and ordinary Notes, ordinary requests, and hand-typed identical words are untouched (#4270); fails_when=any User block kind is unmarked or removable on meeting-notes, or ordinary Notes/requests are affected
  test("B1: marks and protects all User block kinds under meeting-notes purpose only, leaving ordinary Notes and requests untouched", async () => {
    let meetingRead = "";
    let ordinaryRead = "";
    const refusalMessages: string[] = [];
    let mode: "refuse-then-correct" | "ordinary-remove" | "hand-typed-remove" =
      "refuse-then-correct";

    const runner = ownAi(async (agent, request) => {
      const mindId = request.prompt.match(/mindId:\s*([0-9a-f-]+)/)?.[1] ?? "";
      const readRes = await agent.callTool({
        name: "read_mind",
        arguments: { mindId, named: true },
      });
      expect(readRes.isError ?? false).toBe(false);
      const read = readRes.structuredContent as { markdown: string; version: string };

      if (mode === "refuse-then-correct") {
        meetingRead = read.markdown;
        // Try removing each protected User block one by one: every single call must be refused with nothing written.
        const lines = read.markdown.split("\n");
        const protectedTargets = lines
          .map((line) => /^¶([1-9]\d*)\s+\(the User wrote this\)/.exec(line.trim())?.[1])
          .filter((n): n is string => n !== undefined)
          .map((n) => `¶${n}`);
        expect(protectedTargets.length).toBeGreaterThanOrEqual(7);
        for (const para of protectedTargets) {
          const bad = await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId,
              version: read.version,
              changes: [{ paragraph: para, remove: true }],
            },
          });
          expect(bad.isError).toBe(true);
          const msg = bad.content?.[0]?.text ?? "";
          expect(msg).toContain(para);
          expect(msg).toContain("Nothing was written");
          refusalMessages.push(msg);
        }
        // Corrected call in the same turn (appending after the last paragraph) succeeds cleanly.
        const good = await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId,
            version: read.version,
            changes: [
              { paragraph: "¶end+", text: "## Meeting notes\n\n- Launch moved to Friday." },
            ],
          },
        });
        expect(good.isError ?? false, good.content?.[0]?.text).toBe(false);
        return { kind: "finished", reply: "Kept User blocks and wrote notes." } as const;
      }

      if (mode === "hand-typed-remove") {
        // Hand-typed identical words without purpose must NOT be blocked by the meeting-notes guard.
        const emojiPara = read.markdown
          .split("\n")
          .map((line) => /^¶([1-9]\d*)\s+.*🚀/.exec(line.trim())?.[1])
          .find((n): n is string => n !== undefined);
        expect(emojiPara).toBeDefined();
        const res = await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId,
            version: read.version,
            changes: [{ paragraph: `¶${emojiPara}`, remove: true }],
          },
        });
        expect(res.isError ?? false, res.content?.[0]?.text).toBe(false);
        return { kind: "finished", reply: "Removed emoji on hand-typed request." } as const;
      }

      // Ordinary non-meeting Note: read_mind stays unmarked and removing a table/emoji works.
      ordinaryRead = read.markdown;
      const emojiPara = read.markdown
        .split("\n")
        .map((line) => /^¶([1-9]\d*)\s+🚀/.exec(line.trim())?.[1])
        .find((n): n is string => n !== undefined);
      expect(emojiPara).toBeDefined();
      const res = await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId,
          version: read.version,
          changes: [{ paragraph: `¶${emojiPara}`, remove: true }],
        },
      });
      expect(res.isError ?? false, res.content?.[0]?.text).toBe(false);
      return { kind: "finished", reply: "Removed on ordinary Note." } as const;
    });

    const started = await startLiveAgentMeeting(
      vi.fn<Summarize>(),
      false,
      ["The launch is on Monday.", "We changed it to Friday."],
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
        const current = (await started.core.listMeetings())[0];
        expect(current?.fill?.state).toBe("own-ai");
      });

      // Seed all User block kinds into the stopped meeting Note.
      const [beforeMeeting] = await started.core.readMindContents([started.meeting.mindId]);
      if (!beforeMeeting) throw new Error("Expected meeting Mind snapshot.");
      await started.core.applyMindUpdate(
        started.meeting.mindId,
        seedFiveUserBlocksUpdate(beforeMeeting.state),
      );

      // 1. Meeting-notes purpose: marks every User block kind, refuses removal of each, allows corrected call.
      const { ended: firstEnded } = turnsOf(started.core);
      await started.core.askInNote({
        mindId: started.meeting.mindId,
        words: "Write the notes from the call",
        purpose: { kind: "meeting-notes", templateId: null },
      });
      await firstEnded();

      expect(meetingRead).toMatch(/¶\d+ \(the User wrote this\) \(table,/);
      expect(meetingRead).toMatch(/¶\d+ \(the User wrote this\) !\[Architecture sketch\]/);
      expect(meetingRead).toMatch(/¶\d+ \(the User wrote this\) ```chart/);
      expect(meetingRead).toMatch(/¶\d+ \(the User wrote this\) ```ts/);
      expect(meetingRead).toMatch(/¶\d+ \(the User wrote this\) 🚀/);
      expect(meetingRead).toMatch(/¶\d+ \(the User wrote this\) \?\?\?/);
      expect(meetingRead).toMatch(/¶\d+ \(the User wrote this\) npm test/);
      expect(refusalMessages.length).toBeGreaterThanOrEqual(7);

      // Verify all User blocks survived intact in the Note after the turn.
      const [afterTurn] = await started.core.readMindContents([started.meeting.mindId]);
      if (!afterTurn) throw new Error("Expected meeting Mind snapshot after turn.");
      const doc = new Y.Doc();
      Y.applyUpdate(doc, afterTurn.state);
      const xml = doc.getXmlFragment(MIND_CONTENT_FIELD).toString();
      doc.destroy();
      expect(xml).toContain("Alice");
      expect(xml).toContain("Architecture sketch");
      expect(xml).toContain("Q4 Spend");
      expect(xml).toContain("const shipDate = 'Friday';");
      expect(xml).toContain("🚀");
      expect(xml).toContain("???");
      expect(xml).toContain("npm test");
      expect(xml).toContain("Launch moved to Friday.");

      // 2. Typing the exact same words by hand (no purpose) is untouched by the guard.
      mode = "hand-typed-remove";
      const { ended: handEnded } = turnsOf(started.core);
      await started.core.askInNote({
        mindId: started.meeting.mindId,
        words: "Write the notes from the call",
      });
      await handEnded();

      // 3. Ordinary non-meeting Note: read_mind has no `(the User wrote this)` markers and no guard.
      const [folderId] = started.pairing.folderIds;
      const ordinary = await started.core.createMind({
        title: "Plain Note",
        ...(folderId ? { folderId } : {}),
      });
      const [beforeOrd] = await started.core.readMindContents([ordinary.id]);
      if (!beforeOrd) throw new Error("Expected ordinary Mind snapshot.");
      await started.core.applyMindUpdate(ordinary.id, seedFiveUserBlocksUpdate(beforeOrd.state));
      mode = "ordinary-remove";
      const { ended: ordEnded } = turnsOf(started.core);
      await started.core.askInNote({
        mindId: ordinary.id,
        words: "Remove the rocket line",
      });
      await ordEnded();
      expect(ordinaryRead).not.toContain("(the User wrote this)");
      expect(ordinaryRead).toContain("🚀");
    } finally {
      started.core.close();
    }
  });

  // protects=a Document chip or comment mark the User puts inside an AI-written bullet in a meeting Note is labelled as the User's in read_mind and refused by the meeting-notes guard so a refill keeps both (#4270); fails_when=either bullet reads as wholly AI-written and can be removed by a refill
  test("B1b: protects a Document chip and a comment mark added by the User inside AI-written bullets", async () => {
    let phase: "initial" | "refill" = "initial";
    let refillRead = "";
    const refusals: string[] = [];

    const runner = ownAi(async (agent, request) => {
      const mindId = request.prompt.match(/mindId:\s*([0-9a-f-]+)/)?.[1] ?? "";
      const readRes = await agent.callTool({
        name: "read_mind",
        arguments: { mindId, named: true },
      });
      expect(readRes.isError ?? false).toBe(false);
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
                text: "## Meeting notes\n\n- Chip target bullet.\n- Comment target bullet.\n- Plain AI bullet.",
              },
            ],
          },
        });
        expect(res.isError ?? false, res.content?.[0]?.text).toBe(false);
        return { kind: "finished", reply: "Initial notes written." } as const;
      }

      refillRead = read.markdown;
      const lines = read.markdown.split("\n");
      const findPara = (needle: string) =>
        lines
          .map((line) => /^¶(\d+)\s+(.*)$/.exec(line.trim()) ?? null)
          .find((m) => m !== null && (m[2] ?? "").includes(needle))?.[1];
      const chipNum = findPara("Chip target bullet.");
      const commentNum = findPara("Comment target bullet.");
      const plainNum = findPara("Plain AI bullet.");
      expect(chipNum).toBeDefined();
      expect(commentNum).toBeDefined();
      expect(plainNum).toBeDefined();

      // Removing the Document-chip bullet must be refused with the guard's line.
      const badChip = await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId,
          version: read.version,
          changes: [{ paragraph: `¶${chipNum}`, remove: true }],
        },
      });
      expect(badChip.isError).toBe(true);
      const chipErr = badChip.content?.[0]?.text ?? "";
      expect(chipErr).toContain(`¶${chipNum}`);
      expect(chipErr).toContain("can’t be removed or replaced when writing meeting notes");
      refusals.push(chipErr);

      // Removing the commented bullet must also be refused with the guard's line.
      const badComment = await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId,
          version: read.version,
          changes: [{ paragraph: `¶${commentNum}`, remove: true }],
        },
      });
      expect(badComment.isError).toBe(true);
      const commentErr = badComment.content?.[0]?.text ?? "";
      expect(commentErr).toContain(`¶${commentNum}`);
      expect(commentErr).toContain("can’t be removed or replaced when writing meeting notes");
      refusals.push(commentErr);

      // Corrected call replacing only the wholly-AI bullet lands in the same turn.
      const good = await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId,
          version: read.version,
          changes: [{ paragraph: `¶${plainNum}`, text: "- Refilled AI bullet." }],
        },
      });
      expect(good.isError ?? false, good.content?.[0]?.text).toBe(false);
      return { kind: "finished", reply: "Kept chip and comment bullets." } as const;
    });

    const started = await startLiveAgentMeeting(
      vi.fn<Summarize>(),
      false,
      ["We launch Friday."],
      "claude-code",
      { ownAi: runner.adapter },
    );
    try {
      await started.core.updateAgent(started.pairing.id, { propose: true });
      started.push(4500);
      await until(started.core, started.meeting.id, (state) => state.lines >= 1);
      await started.core.stopMeeting(started.meeting.id);
      const saved = await until(
        started.core,
        started.meeting.id,
        (state) => state.state === "saved" && !!state.documentId,
      );

      // 1. Write initial AI-generated meeting notes and accept them so GENERATED_MARK is committed.
      const firstWatcher = turnsOf(started.core);
      const s1 = await started.core.askInNote({
        mindId: started.meeting.mindId,
        words: "Write the notes from the call",
        purpose: { kind: "meeting-notes", templateId: null },
      });
      const e1 = await firstWatcher.ended(s1.kind === "started" ? s1.turnId : undefined);
      expect(e1.state).toBe("landed");
      await started.core.applyAskedChanges({
        answerId: e1.turnId,
        mindId: started.meeting.mindId,
        requests: e1.applied.map((a) => a.request),
      });

      // 2. User inserts a Document chip into AI bullet 1 and adds a comment mark on AI bullet 2 (zero User text).
      const [snap] = await started.core.readMindContents([started.meeting.mindId]);
      if (!snap) throw new Error("Expected meeting Mind snapshot.");
      const doc = new Y.Doc();
      let userEdit: Uint8Array;
      try {
        Y.applyUpdate(doc, snap.state);
        const before = Y.encodeStateVector(doc);
        const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
        const walkParagraphs = (parent: Y.XmlFragment | Y.XmlElement, out: Y.XmlElement[]) => {
          for (const child of parent.toArray()) {
            if (!(child instanceof Y.XmlElement)) continue;
            if (child.nodeName === "paragraph") out.push(child);
            else walkParagraphs(child, out);
          }
        };
        const paras: Y.XmlElement[] = [];
        walkParagraphs(blocks, paras);
        const chipBullet = paras.find((p) => p.toString().includes("Chip target bullet."));
        const commentBullet = paras.find((p) => p.toString().includes("Comment target bullet."));
        if (!chipBullet || !commentBullet) throw new Error("Expected AI bullets in Note.");
        doc.transact(() => {
          chipBullet.push([
            createElement({
              type: DOCUMENT_CHIP_NODE,
              attrs: { documentId: saved.documentId ?? "doc-1", name: "Launch Brief" },
            }),
          ]);
          const commentText = commentBullet
            .toArray()
            .find((child): child is Y.XmlText => child instanceof Y.XmlText);
          if (!commentText) throw new Error("Expected XmlText in comment bullet.");
          commentText.format(0, commentText.length, {
            [markKeyOf(COMMENT_MARK, "comment-user-1")]: { id: "comment-user-1" },
          });
        });
        userEdit = Y.encodeStateAsUpdate(doc, before);
      } finally {
        doc.destroy();
      }
      await started.core.applyMindUpdate(started.meeting.mindId, userEdit);

      // 3. Refill: both modified AI bullets are labelled "(the User changed this)", refused, and preserved.
      phase = "refill";
      const refillWatcher = turnsOf(started.core);
      const s2 = await started.core.askInNote({
        mindId: started.meeting.mindId,
        words: "Refill the meeting notes",
        purpose: { kind: "meeting-notes", templateId: null },
      });
      const e2 = await refillWatcher.ended(s2.kind === "started" ? s2.turnId : undefined);
      expect(e2.state).toBe("landed");

      expect(refillRead).toMatch(/¶\d+ \(the User changed this\) - Chip target bullet\./);
      expect(refillRead).toMatch(/¶\d+ \(the User changed this\) - Comment target bullet\./);
      expect(refillRead).not.toMatch(/\(the User (?:wrote|changed) this\) - Plain AI bullet\./);
      expect(refusals).toHaveLength(2);

      const [afterSnap] = await started.core.readMindContents([started.meeting.mindId]);
      if (!afterSnap) throw new Error("Expected Mind snapshot after refill.");
      const verifyDoc = new Y.Doc();
      Y.applyUpdate(verifyDoc, afterSnap.state);
      const xml = verifyDoc.getXmlFragment(MIND_CONTENT_FIELD).toString();
      verifyDoc.destroy();
      expect(xml).toContain("<documentchip");
      expect(xml).toContain("Launch Brief");
      expect(xml).toContain("comment-user-1");
      expect(xml).toContain("Comment target bullet.");
      expect(xml).toContain("Refilled");
    } finally {
      started.core.close();
    }
  });

  // protects=core owns writeupTemplateId across landing, Stop-after-propose, failed+Try again, queued turns, and multi-step Undo/Redo without renderer tracking (#4270), and moves it only once the Note shows the new notes (#4319); fails_when=control disagrees with the Note after any of these endings
  test("Point 1: core moves writeupTemplateId once the notes apply, after landing, Stop-after-propose, Try again, and multi-step Undo/Redo", async () => {
    let behavior: "write-a" | "write-b-then-stop" | "fail" | "write-b" = "write-a";
    let stopMidTurn: (() => Promise<void>) | null = null;

    const runner = ownAi(async (agent, request) => {
      const mindId = request.prompt.match(/mindId:\s*([0-9a-f-]+)/)?.[1] ?? "";
      if (behavior === "fail") {
        return { kind: "failed", reason: "other" } as const;
      }
      const readRes = await agent.callTool({
        name: "read_mind",
        arguments: { mindId, named: true },
      });
      const read = readRes.structuredContent as { markdown: string; version: string };
      const aiParas = read.markdown
        .split("\n")
        .map((line) => /^¶([1-9]\d*)\s+(.*)$/.exec(line.trim()))
        .filter((m): m is RegExpExecArray => m !== null && !(m[2] ?? "").includes("(the User"))
        .map((m) => `¶${m[1]}`);
      const heading =
        behavior === "write-a" ? "## Template A\n\n- Point A." : "## Template B\n\n- Point B.";
      const changes =
        aiParas.length > 0
          ? [
              { paragraph: aiParas[0], text: heading },
              ...aiParas.slice(1).map((p) => ({ paragraph: p, remove: true })),
            ]
          : [{ paragraph: "¶0+", text: heading }];
      const prop = await agent.callTool({
        name: "propose_changes",
        arguments: { mindId, version: read.version, changes },
      });
      expect(prop.isError ?? false, prop.content?.[0]?.text).toBe(false);
      if (behavior === "write-b-then-stop" && stopMidTurn) {
        await stopMidTurn();
        return { kind: "failed", reason: "other" } as const;
      }
      return { kind: "finished", reply: "Wrote notes." } as const;
    });

    const started = await startLiveAgentMeeting(
      vi.fn<Summarize>(),
      false,
      ["We launch Friday."],
      "claude-code",
      { ownAi: runner.adapter },
    );
    try {
      await started.core.updateAgent(started.pairing.id, { propose: true });
      const tplA = await started.core.createSkill({
        name: "tpl-a",
        description: "Template A",
        steps: "## Sections\n\n- Template A",
        meetingTemplate: true,
      });
      const tplB = await started.core.createSkill({
        name: "tpl-b",
        description: "Template B",
        steps: "## Sections\n\n- Template B",
        meetingTemplate: true,
      });
      if (!tplA.ok || !tplB.ok) throw new Error("Could not create fixture templates.");

      started.push(4500);
      await until(started.core, started.meeting.id, (state) => state.lines >= 1);
      await started.core.stopMeeting(started.meeting.id);
      await until(
        started.core,
        started.meeting.id,
        (state) => state.state === "saved" && !!state.documentId,
      );
      await vi.waitFor(async () => {
        const current = (await started.core.listMeetings())[0];
        expect(current?.fill?.state).toBe("own-ai");
      });

      // 1. Selecting template A on stopped own-AI meeting does NOT flip writeupTemplateId before landing.
      const beforeLand = await started.core.setMeetingWriteupTemplate(
        started.meeting.id,
        tplA.skill.id,
      );
      expect(beforeLand.fill?.state).toBe("own-ai");
      expect(beforeLand.writeupTemplateId).toBeUndefined();

      // 2. Template A's notes landing wait in the Note (a window reloaded, nobody applied them yet):
      // the control stays as it was; applying them moves it to A.
      const t1Watcher = turnsOf(started.core);
      const s1 = await started.core.askInNote({
        mindId: started.meeting.mindId,
        words: "Write with A",
        purpose: { kind: "meeting-notes", templateId: tplA.skill.id },
      });
      expect(s1).toMatchObject({ kind: "started" });
      const e1 = await t1Watcher.ended(s1.kind === "started" ? s1.turnId : undefined);
      expect(e1.state).toBe("landed");
      expect((await started.core.listMeetings())[0]?.writeupTemplateId).toBeUndefined();
      const app1 = await started.core.applyAskedChanges({
        answerId: e1.turnId,
        mindId: started.meeting.mindId,
        requests: e1.applied.map((a) => a.request),
      });
      expect(app1?.held).toBe(false);
      expect((await started.core.listMeetings())[0]?.writeupTemplateId).toBe(tplA.skill.id);

      // 3. Failed refill with template B leaves writeupTemplateId on A; Try again lands B, which moves to B once applied.
      behavior = "fail";
      const tFailWatcher = turnsOf(started.core);
      const sFail = await started.core.askInNote({
        mindId: started.meeting.mindId,
        words: "Write with B",
        purpose: { kind: "meeting-notes", templateId: tplB.skill.id },
      });
      await tFailWatcher.ended(sFail.kind === "started" ? sFail.turnId : undefined);
      expect((await started.core.listMeetings())[0]?.writeupTemplateId).toBe(tplA.skill.id);

      behavior = "write-b";
      const failedTurn = (await started.core.noteTurnsForMind(started.meeting.mindId)).at(-1);
      expect(failedTurn?.purpose).toEqual({ kind: "meeting-notes", templateId: tplB.skill.id });
      const tRetryWatcher = turnsOf(started.core);
      const sRetry = await started.core.askInNote({
        mindId: started.meeting.mindId,
        ...(sFail.kind === "started" && { conversationId: sFail.conversationId }),
        words: failedTurn?.request ?? "Write with B",
        purpose: failedTurn?.purpose,
      });
      const eRetry = await tRetryWatcher.ended(
        sRetry.kind === "started" ? sRetry.turnId : undefined,
      );
      expect(eRetry.state).toBe("landed");
      expect((await started.core.listMeetings())[0]?.writeupTemplateId).toBe(tplA.skill.id);
      const app2 = await started.core.applyAskedChanges({
        answerId: eRetry.turnId,
        mindId: started.meeting.mindId,
        requests: eRetry.applied.map((a) => a.request),
      });
      expect(app2?.held).toBe(false);
      expect((await started.core.listMeetings())[0]?.writeupTemplateId).toBe(tplB.skill.id);

      // 4. Undo B -> core automatically restores writeupTemplateId to A; Redo B -> back to B!
      if (!app2) throw new Error("Expected app2");
      const undoneB = await started.core.undoAskedChanges(app2.undoId);
      expect(undoneB).not.toBeNull();
      expect((await started.core.listMeetings())[0]?.writeupTemplateId).toBe(tplA.skill.id);
      const redoneB = await started.core.redoAskedChanges(app2.undoId);
      expect(redoneB).not.toBeNull();
      expect((await started.core.listMeetings())[0]?.writeupTemplateId).toBe(tplB.skill.id);

      // Undo B back to A so we can test Stop-after-propose moving A -> B.
      await started.core.undoAskedChanges(app2.undoId);
      expect((await started.core.listMeetings())[0]?.writeupTemplateId).toBe(tplA.skill.id);

      // 5. Stop AFTER propose_changes wrote: turn ends "stopped" with changed > 0; the control moves to B once they apply.
      behavior = "write-b-then-stop";
      const tStopWatcher = turnsOf(started.core);
      const sStop = await started.core.askInNote({
        mindId: started.meeting.mindId,
        words: "Write with B then stop",
        purpose: { kind: "meeting-notes", templateId: tplB.skill.id },
      });
      if (sStop.kind !== "started") throw new Error("Expected started");
      stopMidTurn = async () => {
        await started.core.stopInNote(sStop.conversationId);
      };
      const eStop = await tStopWatcher.ended(sStop.turnId);
      expect(eStop.state).toBe("stopped");
      expect(eStop.applied.length).toBeGreaterThan(0);
      expect((await started.core.listMeetings())[0]?.writeupTemplateId).toBe(tplA.skill.id);
      await started.core.applyAskedChanges({
        answerId: eStop.turnId,
        mindId: started.meeting.mindId,
        requests: eStop.applied.map((a) => a.request),
      });
      expect((await started.core.listMeetings())[0]?.writeupTemplateId).toBe(tplB.skill.id);
    } finally {
      started.core.close();
    }
  });

  // protects=a held meeting-notes turn leaves writeupTemplateId on the earlier template until applied, stays off the control on Discard, and moves on Apply (#4270); fails_when=Discard leaves the new template on the control or Apply fails to move it
  test("Point 1b: held meeting-notes turn stays on old template on Discard and moves on Apply", () => {
    const doc = new Y.Doc();
    try {
      const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
      const heldId = randomUUID();
      doc.transact(() => {
        blocks.push([
          createElement({
            type: "heading",
            attrs: {
              level: 2,
              [BLOCK_ID_ATTRIBUTE]: heldId,
              [PROPOSAL_ATTRIBUTE]: JSON.stringify({ kind: "insert", request: "req-held-1" }),
            },
            content: [{ type: "text", text: "Template B" }],
          }),
        ]);
      });

      const recorded = recordOwnAiTemplateTurn(null, "tpl-a", blocks, {
        turnId: "turn-held-1",
        templateId: "tpl-b",
        changedCount: 0,
        waitingCount: 1,
        addedIds: [heldId],
        requests: ["req-held-1"],
      });
      expect(recorded).not.toBeNull();
      expect(recorded?.templateId).toBeUndefined();

      // Discarding the held proposal removes its block without moving the template off tpl-a.
      doc.transact(() => {
        blocks.delete(0, blocks.length);
      });
      const afterDiscard = syncOwnAiTemplateWithBlocks(recorded?.fill ?? null, "tpl-a", blocks);
      expect(afterDiscard).not.toBeNull();
      expect(afterDiscard?.templateId).toBeUndefined();
      expect(afterDiscard?.fill.ownAiTemplates).toMatchObject([{ state: "undone" }]);

      // Applying a held proposal strips PROPOSAL_ATTRIBUTE and moves writeupTemplateId to tpl-b.
      const heldId2 = randomUUID();
      doc.transact(() => {
        blocks.push([
          createElement({
            type: "heading",
            attrs: {
              level: 2,
              [BLOCK_ID_ATTRIBUTE]: heldId2,
              [PROPOSAL_ATTRIBUTE]: JSON.stringify({ kind: "insert", request: "req-held-2" }),
            },
            content: [{ type: "text", text: "Template B" }],
          }),
        ]);
      });
      const recorded2 = recordOwnAiTemplateTurn(null, "tpl-a", blocks, {
        turnId: "turn-held-2",
        templateId: "tpl-b",
        changedCount: 0,
        waitingCount: 1,
        addedIds: [heldId2],
        requests: ["req-held-2"],
      });
      expect(recorded2?.templateId).toBeUndefined();
      doc.transact(() => {
        const el = blocks.get(0);
        if (el instanceof Y.XmlElement) el.removeAttribute(PROPOSAL_ATTRIBUTE);
      });
      const afterApply = syncOwnAiTemplateWithBlocks(recorded2?.fill ?? null, "tpl-a", blocks);
      expect(afterApply?.templateId).toBe("tpl-b");
    } finally {
      doc.destroy();
    }
  });

  // protects=closing core mid-run (ordinary quit) leaves writeupTemplateId on the earlier template and marks the interrupted turn stopped with problem="app-closed" in unseenTurns and noteTurnsForMind with its purpose intact (#4270); fails_when=control shows the new template or reopen shows no app-closed problem
  test("Point 2: ordinary quit mid-run keeps old writeupTemplateId and surfaces app-closed with Ask again purpose on reopen", async () => {
    const dir = await mkdtemp(join(tmpdir(), "incarnamind-quit-mid-run-"));
    tempDirs.push(dir);
    const entered = Promise.withResolvers<void>();
    const neverEnd = Promise.withResolvers<RunEnd>();

    const firstCore = startCore(dir, {
      ownAi: {
        installed: async () => true,
        status: async () => ({ kind: "ready" }),
        purge: async () => true,
        choosesModes: (client: string) => client === "claude-code",
        async run(request: RunRequest) {
          request.started?.();
          entered.resolve();
          return neverEnd.promise;
        },
      },
    });
    let mindId = "";
    let templateBId = "";
    try {
      const folder = await firstCore.createLibraryGroup({ name: "Meetings", description: "" });
      const { pairing } = await firstCore.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [folder.id],
      });
      await firstCore.allowDataFlow("hosted-agents", `agent:${pairing.id}`);
      const tplB = await firstCore.createSkill({
        name: "tpl-quit-b",
        description: "Template B",
        steps: "## Sections\n\n- Template B",
        meetingTemplate: true,
      });
      if (!tplB.ok) throw new Error("Could not create template B.");
      templateBId = tplB.skill.id;

      const mind = await firstCore.createMind({ title: "Quit test", folderId: folder.id });
      mindId = mind.id;
      const start = await firstCore.askInNote({
        mindId,
        words: "Write the notes from the call using the “tpl-quit-b” template",
        purpose: { kind: "meeting-notes", templateId: templateBId },
      });
      expect(start).toMatchObject({ kind: "started" });
      await entered.promise;
      // Ordinary quit while the turn is still working.
      firstCore.close();
    } finally {
      neverEnd.resolve({ kind: "failed", reason: "other" });
      firstCore.close();
    }

    // Reopen on the same data directory: turn must settle as stopped with problem="app-closed" and purpose intact.
    const secondCore = startCore(dir, {
      ownAi: ownAi(async () => ({ kind: "finished", reply: "Recovered." })).adapter,
    });
    try {
      const turns = await secondCore.noteTurnsForMind(mindId);
      expect(turns).toHaveLength(1);
      expect(turns[0]?.outcome).toBe("stopped");
      expect(turns[0]?.problem).toBe("app-closed");
      expect(turns[0]?.purpose).toEqual({ kind: "meeting-notes", templateId: templateBId });

      const unseen = await secondCore.noteUnseenTurns();
      expect(unseen.some((each) => each.mindId === mindId && each.problem === "app-closed")).toBe(
        true,
      );
    } finally {
      secondCore.close();
    }
  });
});
