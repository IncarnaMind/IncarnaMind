/**
 * Core public-interface coverage for Write notes Undo/Redo across nothing-happened, Undo-Redo-Undo,
 * newer request in the same conversation, conversation switched away and back, and app restart
 * (#4341).
 */
import { beforeAll, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import type { CoreAdapters, OwnAiRunner } from "../../src/core/adapters";
import { topLevelBlocks } from "../../src/core/answers/blocks";
import { MIND_CONTENT_FIELD, type NoteTurnEvent } from "../../src/core/api";
import { plainText } from "../../src/core/mindText";
import { appliedChangeRecordOf } from "../../src/shared/appliedChangeRecord";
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

async function readNoteState(
  core: Awaited<ReturnType<typeof startLiveAgentMeeting>>["core"],
  mindId: string,
) {
  const [snap] = await core.readMindContents([mindId]);
  if (!snap) throw new Error("Expected Mind snapshot.");
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, snap.state);
    const text = topLevelBlocks(doc.getXmlFragment(MIND_CONTENT_FIELD))
      .map((block) => plainText(block))
      .join("\n");
    return { text, record: appliedChangeRecordOf(doc) };
  } finally {
    doc.destroy();
  }
}

describe("Write notes Undo/Redo and restart semantics through Core (#4341)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  test("Undo, Redo, Undo again, newer request, switch away and back, and app restart", async () => {
    let mode: "write-notes" | "question-only" | "other-conv" | "write-second" = "write-notes";
    const runner = ownAi(async (agent, request) => {
      const mindId = request.prompt.match(/mindId:\s*([0-9a-f-]+)/)?.[1] ?? "";
      if (mode === "question-only") {
        return { kind: "finished", reply: "The launch is set for Friday." } as const;
      }
      if (mode === "other-conv") {
        return { kind: "finished", reply: "Other conversation reply." } as const;
      }
      const readRes = await agent.callTool({
        name: "read_mind",
        arguments: { mindId, named: true },
      });
      const read = readRes.structuredContent as { version: string };
      const text =
        mode === "write-notes"
          ? "## Launch notes\n\n- We launch Friday."
          : "## Follow-up\n\n- Added a second note.";
      const prop = await agent.callTool({
        name: "propose_changes",
        arguments: { mindId, version: read.version, changes: [{ paragraph: "¶0+", text }] },
      });
      expect(prop.isError ?? false, prop.content?.[0]?.text).toBe(false);
      return { kind: "finished", reply: "Wrote meeting notes." } as const;
    });

    const started = await startLiveAgentMeeting(
      vi.fn<Summarize>(),
      false,
      ["We launch Friday."],
      "claude-code",
      { ownAi: runner.adapter },
    );
    let restartedCore: ReturnType<typeof startCore> | null = null;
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

      // 1. Write notes lands and applies in core.
      const watcher = turnsOf(started.core);
      const s1 = await started.core.askInNote({
        mindId: started.meeting.mindId,
        words: "Write the meeting notes",
        purpose: { kind: "meeting-notes" },
      });
      if (s1.kind !== "started") throw new Error("Expected started Write notes turn.");
      const e1 = await watcher.ended(s1.turnId);
      expect(e1.state).toBe("landed");
      const app1 = await started.core.applyAskedChanges({
        answerId: e1.turnId,
        mindId: started.meeting.mindId,
        requests: e1.applied.map((each) => each.request),
      });
      if (!app1 || app1.held) throw new Error("Expected unheld asked-change application.");

      const afterApply = await readNoteState(started.core, started.meeting.mindId);
      expect(afterApply.text).toContain("We launch Friday.");
      expect(afterApply.record?.id).toBe(app1.undoId);

      // 2. Undo -> Redo -> Undo again restores and clears both Note text and appliedChangeRecord.
      expect(await started.core.undoAskedChanges(app1.undoId)).not.toBeNull();
      const afterUndo1 = await readNoteState(started.core, started.meeting.mindId);
      expect(afterUndo1.text).not.toContain("We launch Friday.");
      expect(afterUndo1.record).toBeNull();

      expect(await started.core.redoAskedChanges(app1.undoId)).not.toBeNull();
      const afterRedo1 = await readNoteState(started.core, started.meeting.mindId);
      expect(afterRedo1.text).toContain("We launch Friday.");
      expect(afterRedo1.record?.id).toBe(app1.undoId);

      expect(await started.core.undoAskedChanges(app1.undoId)).not.toBeNull();
      const afterUndo2 = await readNoteState(started.core, started.meeting.mindId);
      expect(afterUndo2.text).not.toContain("We launch Friday.");
      expect(afterUndo2.record).toBeNull();

      // 3. Newer question-only request in the same conversation records a second turn and emits
      // agents.noteTurn with a distinct turnId; switching conversation away and back persists.
      mode = "question-only";
      const s2 = await started.core.askInNote({
        mindId: started.meeting.mindId,
        conversationId: s1.conversationId,
        words: "What day do we launch?",
      });
      if (s2.kind !== "started") throw new Error("Expected started follow-up turn.");
      const e2 = await watcher.ended(s2.turnId);
      expect(e2.state).toBe("landed");
      expect(e2.turnId).not.toBe(e1.turnId);
      expect(e2.conversationId).toBe(s1.conversationId);
      expect(await started.core.noteConversation(s1.conversationId)).toHaveLength(2);

      mode = "other-conv";
      const sOther = await started.core.askInNote({
        mindId: started.meeting.mindId,
        conversationId: null,
        words: "Start another conversation",
      });
      if (sOther.kind !== "started") throw new Error("Expected started other conversation.");
      await watcher.ended(sOther.turnId);

      await started.core.selectNoteConversation(started.pairing.id, sOther.conversationId);
      expect((await started.core.noteActiveConversations())[started.pairing.id]).toBe(
        sOther.conversationId,
      );
      await started.core.selectNoteConversation(started.pairing.id, s1.conversationId);
      expect((await started.core.noteActiveConversations())[started.pairing.id]).toBe(
        s1.conversationId,
      );

      // 4. App restart after Undo: in-memory Undo/Redo handle is gone, Note stays undone with no
      // appliedChangeRecord, and redoAskedChanges returns null.
      started.core.close();
      restartedCore = startCore(started.dir, {
        agents: started.adapters.agents,
        ownAi: runner.adapter,
      });
      const afterRestart = await readNoteState(restartedCore, started.meeting.mindId);
      expect(afterRestart.text).not.toContain("We launch Friday.");
      expect(afterRestart.record).toBeNull();
      expect(await restartedCore.redoAskedChanges(app1.undoId)).toBeNull();
      expect((await restartedCore.noteActiveConversations())[started.pairing.id]).toBe(
        s1.conversationId,
      );

      // 5. Newer write request in the same conversation supersedes Undo of an earlier write:
      // once the Note changes, core releases the earlier Undo handle so Redo returns null.
      const watcherAfter = turnsOf(restartedCore);
      mode = "write-notes";
      const s3 = await restartedCore.askInNote({
        mindId: started.meeting.mindId,
        conversationId: s1.conversationId,
        words: "Write the meeting notes again",
        purpose: { kind: "meeting-notes" },
      });
      if (s3.kind !== "started") throw new Error("Expected started write turn after restart.");
      const e3 = await watcherAfter.ended(s3.turnId);
      const app3 = await restartedCore.applyAskedChanges({
        answerId: e3.turnId,
        mindId: started.meeting.mindId,
        requests: e3.applied.map((each) => each.request),
      });
      if (!app3 || app3.held) throw new Error("Expected unheld application after restart.");
      expect(await restartedCore.undoAskedChanges(app3.undoId)).not.toBeNull();

      mode = "write-second";
      const s4 = await restartedCore.askInNote({
        mindId: started.meeting.mindId,
        conversationId: s1.conversationId,
        words: "Add a follow-up section",
      });
      if (s4.kind !== "started") throw new Error("Expected started second write turn.");
      await watcherAfter.ended(s4.turnId);
      expect(await restartedCore.redoAskedChanges(app3.undoId)).toBeNull();
    } finally {
      restartedCore?.close();
      started.core.close();
    }
  }, 60_000);
});
