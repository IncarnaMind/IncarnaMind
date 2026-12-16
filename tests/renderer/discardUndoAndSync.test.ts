/**
 * Discarding a "Not sent" message puts it on the app's Undo line (no new surface) so Undo brings
 * it back in place and Redo discards it again; and another window showing or caching the same
 * conversation drops or clears it immediately on `agents.noteConversationsChanged` (#3815).
 */
import { DOMParser } from "linkedom";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type {
  AgentPairing,
  NoteConversationSummary,
  NoteTurn,
  NoteTurnRestoreInput,
  RestoreDiscardedResult,
} from "../../src/core/api";
import { InvalidInputError } from "../../src/core/errors";
import { translate } from "../../src/shared/i18n";

const page = new DOMParser().parseFromString("<html><body></body></html>", "text/html");
const view = page.defaultView;
const claude = { id: "p1", name: "Claude Code", client: "claude-code" } as AgentPairing;

type ChangedListener = (payload: { conversationId?: string }) => void;
const bridge = {
  changedListeners: [] as ChangedListener[],
  on: (event: string, listener: ChangedListener) => {
    if (event === "agents.noteConversationsChanged") bridge.changedListeners.push(listener);
    return () => undefined;
  },
  discarded: [] as [string, string][],
  discardResult: true,
  discardInNote: async (conversationId: string, turnId: string) => {
    bridge.discarded.push([conversationId, turnId]);
    return bridge.discardResult;
  },
  restored: [] as [string, string, NoteTurnRestoreInput | string][],
  restoreResult: "restored" as RestoreDiscardedResult,
  restoreError: null as Error | null,
  restoreDiscardedInNote: async (
    conversationId: string,
    turnId: string,
    restore: NoteTurnRestoreInput | string,
  ) => {
    bridge.restored.push([conversationId, turnId, restore]);
    if (bridge.restoreError) throw bridge.restoreError;
    return bridge.restoreResult;
  },
  conversations: [] as NoteConversationSummary[],
  noteConversations: async () => bridge.conversations,
  listAgentsToAsk: async () => [claude],
  noteRunningTurns: async () => [],
};
const methods = new Proxy(bridge, {
  get: (each, name) =>
    name in each ? each[name as keyof typeof each] : () => Promise.resolve(undefined),
});
Object.assign(view, { incarnamind: methods, incarnamindFiles: methods });
vi.stubGlobal("window", view);
vi.stubGlobal("document", page);
vi.stubGlobal("navigator", { userAgent: "node" });

const {
  discardInNote,
  discardUnsentInNote,
  listen,
  selectConversation,
  useNoteAsks,
  useNoteColumns,
} = await import("../../src/renderer/src/ownAiInNote");
const { useUndo } = await import("../../src/renderer/src/undo");

const en = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
  translate("en", key, params);
const zh = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
  translate("zh-CN", key, params);

beforeEach(() => {
  listen();
  bridge.discarded = [];
  bridge.discardResult = true;
  bridge.restored = [];
  bridge.restoreResult = "restored";
  bridge.restoreError = null;
  bridge.conversations = [];
  useUndo.setState({ done: [], undone: [], line: null, running: null, making: 0, places: [] });
  useNoteColumns.setState({
    open: true,
    activeByPairing: { p1: "conv-1" },
    turnsCache: null,
    changed: 0,
  });
});

describe("discarding a Not sent message with Undo and syncing another window (#3815)", () => {
  // protects=discarding a Not sent message pushes onto the app's existing Undo line in English and Simplified Chinese; Undo restores it (re-selecting the conversation if it was the only turn) and Redo discards it again (#3815); fails_when=discard offers no Undo, doesn't call restoreDiscardedInNote, or leaves activeByPairing empty when the only turn was discarded
  test("pushes onto the Undo line, restores on Undo (re-selecting if pruned), and discards again on Redo", async () => {
    await discardUnsentInNote("conv-1", { id: "turn-unsent", request: "And add a title" });
    expect(bridge.discarded).toEqual([["conv-1", "turn-unsent"]]);

    const line = useUndo.getState().line;
    expect(line?.change).toBeDefined();
    const cut = (name: string) => name;
    expect(line?.change?.said(en, cut)).toBe("Discarded the message.");
    expect(line?.change?.said(zh, cut)).toBe("已舍弃这条消息。");
    expect(line?.change?.name?.(en)).toBe("Discard message");
    expect(line?.change?.name?.(zh)).toBe("舍弃消息");

    // Simulate pruning when this was the conversation's only turn.
    useNoteColumns.setState((state) => ({
      activeByPairing: { ...state.activeByPairing, p1: null },
    }));
    const before = useNoteColumns.getState().changed;
    await useUndo.getState().undo();
    expect(bridge.restored).toEqual([["conv-1", "turn-unsent", { request: "And add a title" }]]);
    expect(useNoteColumns.getState().activeByPairing.p1).toBe("conv-1");
    expect(useNoteColumns.getState().changed).toBeGreaterThan(before);

    await useUndo.getState().redo();
    expect(bridge.discarded).toEqual([
      ["conv-1", "turn-unsent"],
      ["conv-1", "turn-unsent"],
    ]);
  });

  // protects=when the conversation was deleted or the message was already brought back in another window, Undo refuses with the right EN and zh-CN words for each (#3815); fails_when=Undo blames deletion for an already-restored message or silently succeeds
  test("says the right thing on Undo when the conversation is gone vs when another window already brought the message back", async () => {
    await discardUnsentInNote("conv-1", { id: "turn-unsent", request: "And add a title" });
    bridge.restoreResult = "gone";
    await useUndo.getState().undo();
    const gone = useUndo.getState().line?.problem;
    expect(gone?.reason(en)).toBe(
      "That conversation was deleted, so the message can’t be brought back.",
    );
    expect(gone?.reason(zh)).toBe("该对话已删除，无法恢复这条消息。");

    await discardUnsentInNote("conv-1", { id: "turn-unsent-2", request: "Already restored" });
    bridge.restoreResult = "already-restored";
    const before = useNoteColumns.getState().changed;
    await useUndo.getState().undo();
    expect(useNoteColumns.getState().changed).toBeGreaterThan(before);
    const already = useUndo.getState().line?.problem;
    expect(already?.reason(en)).toBe("That message is already back.");
    expect(already?.reason(zh)).toBe("这条消息已经恢复了。");
  });

  // protects=another window receiving agents.noteConversationsChanged bumps changed immediately when open and clears stale turnsCache when folded so a discarded message never flashes (#3815); fails_when=the other window waits for another change or flashes a stale discarded turn when re-opening
  test("another window bumps changed when open and clears stale turnsCache when folded", () => {
    const staleTurn = { id: "turn-unsent", request: "Never mind", outcome: "unsent" } as NoteTurn;
    // Open window showing conv-1: bumps changed immediately.
    selectConversation("p1", "conv-1");
    useNoteColumns.setState({
      open: true,
      turnsCache: { conversationId: "conv-1", turns: [staleTurn] },
      changed: 0,
    });
    for (const listener of bridge.changedListeners) listener({ conversationId: "conv-1" });
    expect(useNoteColumns.getState().changed).toBe(1);
    expect(useNoteColumns.getState().turnsCache).not.toBeNull();

    // Folded window with stale turnsCache for conv-1: bumps changed AND drops turnsCache.
    useNoteColumns.setState({
      open: false,
      turnsCache: { conversationId: "conv-1", turns: [staleTurn] },
      changed: 0,
    });
    for (const listener of bridge.changedListeners) listener({ conversationId: "conv-1" });
    expect(useNoteColumns.getState().changed).toBe(1);
    expect(useNoteColumns.getState().turnsCache).toBeNull();
  });

  test("does not mark a turn stopped or push Undo when core.discardInNote replies false (#4292)", async () => {
    // Even before any working event reaches the renderer, core returning false (e.g. turn already
    // promoted to running) must prevent writing endedByTurn[turnId] = stopped or pushing Undo.
    bridge.discardResult = false;
    useNoteAsks.setState({ byConversation: {}, endedByTurn: {}, lastByMind: {} });
    const ok = await discardInNote("conv-1", "turn-promoted");
    expect(ok).toBe(false);
    expect(useNoteAsks.getState().endedByTurn["turn-promoted"]).toBeUndefined();

    await discardUnsentInNote("conv-1", { id: "turn-promoted-2", request: "Still running" });
    expect(useNoteAsks.getState().endedByTurn["turn-promoted-2"]).toBeUndefined();
    expect(useUndo.getState().done).toHaveLength(0);
  });

  // protects=a transient non-size restore refusal keeps the Undo step for one retry with Undo's own wording so retrying Undo brings the 56,837-character Fix all back whole (#822); fails_when=a transient error drops the step immediately or uses send wording
  test("keeps the Undo step for one retry on a transient restore refusal, then restores whole (#822)", async () => {
    const longFixAll = `FIX-START ${"Sentence with audited revenue quote. ".repeat(1536)}FIX-END`;
    expect(longFixAll.length).toBeGreaterThan(56_000);

    await discardUnsentInNote("conv-1", { id: "turn-fix-all", request: longFixAll });
    expect(useUndo.getState().done).toHaveLength(1);

    bridge.restoreError = new Error("Database busy");
    await useUndo.getState().undo();
    expect(useUndo.getState().done).toHaveLength(1);
    expect(useUndo.getState().line?.problem?.reason(en)).toBe(
      "Couldn’t bring that message back: Database busy",
    );
    expect(useUndo.getState().line?.problem?.reason(zh)).toBe("无法恢复这条消息：Database busy");

    bridge.restoreError = null;
    bridge.restored = [];
    await useUndo.getState().undo();
    expect(bridge.restored).toEqual([["conv-1", "turn-fix-all", { request: longFixAll }]]);
    expect(useUndo.getState().done).toHaveLength(0);
    expect(useUndo.getState().undone).toHaveLength(1);
  });

  // protects=Undo is never stuck behind a permanently refused restore: size refusals say once in Undo's own words (not send wording) why the message could not be brought back and the second Undo press reaches the earlier step; persistent non-size errors drop after one retry (#822); fails_when=Undo stays stuck retrying a refused restore or shows "Make it smaller, then send it again"
  test("never gets stuck behind a permanently refused restore and uses Undo wording instead of send wording (#822)", async () => {
    let earlierUndone = 0;
    useUndo.getState().push({
      said: () => "Earlier change.",
      undo: async () => {
        earlierUndone += 1;
      },
      redo: async () => undefined,
    });

    await discardUnsentInNote("conv-1", { id: "turn-too-big", request: "Big Fix all" });
    expect(useUndo.getState().done).toHaveLength(2);

    // Permanent size refusal: Antigravity bound.
    bridge.restoreError = new InvalidInputError({
      key: "error.noteAsk.tooMuchForProgram",
      values: { agent: "Antigravity" },
    });
    await useUndo.getState().undo();
    const enProblem = useUndo.getState().line?.problem?.reason(en) ?? "";
    const zhProblem = useUndo.getState().line?.problem?.reason(zh) ?? "";
    expect(enProblem).toBe(
      "That message is too large for Antigravity to take in one request, so it can’t be brought back.",
    );
    expect(enProblem).not.toContain("send it again");
    expect(zhProblem).toBe("内容太多，Antigravity 一次请求放不下，无法恢复这条消息。");
    expect(zhProblem).not.toContain("发送一次");
    expect(useUndo.getState().done).toHaveLength(1);
    expect(earlierUndone).toBe(0);

    // Second Undo press reaches the earlier step.
    await useUndo.getState().undo();
    expect(earlierUndone).toBe(1);
    expect(useUndo.getState().done).toHaveLength(0);

    // Persistent non-size refusal: retries once, then drops so Undo reaches the earlier step.
    let secondEarlierUndone = 0;
    useUndo.getState().push({
      said: () => "Another earlier change.",
      undo: async () => {
        secondEarlierUndone += 1;
      },
      redo: async () => undefined,
    });
    await discardUnsentInNote("conv-1", { id: "turn-stuck", request: "Still stuck" });
    bridge.restoreError = new Error("Storage unavailable");
    await useUndo.getState().undo();
    expect(useUndo.getState().done).toHaveLength(2);
    await useUndo.getState().undo();
    expect(useUndo.getState().done).toHaveLength(1);
    await useUndo.getState().undo();
    expect(secondEarlierUndone).toBe(1);
    expect(useUndo.getState().done).toHaveLength(0);
  });
});
