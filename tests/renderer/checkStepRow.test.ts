/**
 * Whole-Note `check_this_note` step wording and states in English and Simplified Chinese (#4138 boxes 3 & 5).
 */
import { DOMParser } from "linkedom";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type {
  NoteCheckStep,
  NoteStep,
  NoteTurnEvent,
  NoteTurnStepsEvent,
} from "../../src/core/api";
import { visibleClosedStepsOf } from "../../src/renderer/src/components/noteAsk/groupNoteSteps";

type Listener = (payload: unknown) => void;
const eventListeners = new Map<string, Set<Listener>>();

function emitCoreEvent(name: string, payload: unknown): void {
  for (const listener of eventListeners.get(name) ?? []) listener(payload);
}

let root: ReturnType<typeof createRoot> | null = null;
let container: HTMLElement | null = null;

beforeAll(() => {
  const doc = new DOMParser().parseFromString(
    "<!doctype html><html><head></head><body></body></html>",
    "text/html",
  );
  const win = doc.defaultView;
  const bridge = new Proxy(
    {
      on: (name: string, listener: Listener) => {
        let set = eventListeners.get(name);
        if (!set) {
          set = new Set();
          eventListeners.set(name, set);
        }
        set.add(listener);
        return () => set.delete(listener);
      },
      noteUnseenTurns: () => Promise.resolve([]),
      markNoteTurnsSeen: () => Promise.resolve(undefined),
      listNoteConversations: () => Promise.resolve([]),
    },
    {
      get: (target, name) =>
        name in target
          ? (target as Record<string, unknown>)[name as string]
          : () => Promise.resolve(null),
    },
  );
  Object.assign(globalThis, {
    window: Object.assign(win as object, { incarnamind: bridge }),
    document: doc,
    HTMLElement: win?.HTMLElement,
    Node: win?.Node,
    incarnamind: bridge,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
});

afterEach(async () => {
  if (root) {
    await act(() => root?.unmount());
    root = null;
  }
  container?.remove();
  container = null;
});

function checkCall(check: NoteCheckStep): NoteStep {
  return {
    kind: "call",
    tool: "check_this_note",
    summary: "Harbour brief",
    ...(check.state === "checking" && { going: true as const }),
    ...(check.state === "stopped" && { stopped: true as const }),
    ...((check.state === "failed" || check.state === "unavailable") && { done: false }),
    check,
  };
}

describe("whole-Note check_this_note step wording and states (#4138 boxes 3 & 5)", () => {
  // protects=check_this_note uses Checking/Checked the note (and "{agent} is checking/checked the note" when another program ran the Check) with no counts and never "Read the check status", in English and Simplified Chinese (#4138 box 3); fails_when=old "Read the check status" appears, counts appear on the step, or a different checker uses "Checked by" suffix
  it.each([
    ["en", { state: "checking" } as NoteCheckStep, "Checking the note", "running"],
    ["en", { state: "checked" } as NoteCheckStep, "Checked the note", "done"],
    [
      "en",
      { state: "checking", checkedBy: "Codex" } as NoteCheckStep,
      "Codex is checking the note",
      "running",
    ],
    [
      "en",
      { state: "checked", checkedBy: "Codex" } as NoteCheckStep,
      "Codex checked the note",
      "done",
    ],
    [
      "en",
      { state: "stopped", problem: "user", agent: "Claude Code" } as NoteCheckStep,
      "Not checked: stopped before it finished.",
      "stopped",
    ],
    [
      "en",
      { state: "stopped", problem: "app-closed", agent: "Claude Code" } as NoteCheckStep,
      "Not checked: stopped before it finished.",
      "stopped",
    ],
    [
      "en",
      { state: "failed", problem: "offline", agent: "Claude Code" } as NoteCheckStep,
      "Claude Code couldn’t reach its AI service. Check your internet connection, or sign in to this network, and try again.",
      "failed",
    ],
    [
      "en",
      { state: "failed", problem: "no-documents", agent: "Claude Code" } as NoteCheckStep,
      "Nothing to check against: add Documents first.",
      "failed",
    ],
    [
      "en",
      { state: "unavailable" } as NoteCheckStep,
      "None of your connected AIs can run this check in the background.",
      "failed",
    ],
    ["zh-CN", { state: "checking" } as NoteCheckStep, "正在核对笔记", "running"],
    ["zh-CN", { state: "checked" } as NoteCheckStep, "已核对笔记", "done"],
    [
      "zh-CN",
      { state: "checking", checkedBy: "Codex" } as NoteCheckStep,
      "Codex 正在核对笔记",
      "running",
    ],
    [
      "zh-CN",
      { state: "checked", checkedBy: "Codex" } as NoteCheckStep,
      "Codex 已核对笔记",
      "done",
    ],
    [
      "zh-CN",
      { state: "stopped", problem: "user", agent: "Claude Code" } as NoteCheckStep,
      "未核对：核对在完成前已停止。",
      "stopped",
    ],
    [
      "zh-CN",
      { state: "failed", problem: "offline", agent: "Claude Code" } as NoteCheckStep,
      "Claude Code 无法连接它的 AI 服务。请检查网络连接，或先登录当前网络，再重试。",
      "failed",
    ],
    [
      "zh-CN",
      { state: "unavailable" } as NoteCheckStep,
      "已连接的 AI 都无法在后台运行这次核对。",
      "failed",
    ],
    [
      "en",
      { state: "checking", joined: true } as NoteCheckStep,
      "Already checking the note",
      "running",
    ],
    [
      "en",
      { state: "checking", joined: true, checkedBy: "Codex" } as NoteCheckStep,
      "Codex is already checking the note",
      "running",
    ],
    ["en", { state: "checked", partly: true } as NoteCheckStep, "Checked part of the note", "done"],
    [
      "en",
      { state: "checked", partly: true, checkedBy: "Codex" } as NoteCheckStep,
      "Codex checked part of the note",
      "done",
    ],
    [
      "en",
      { state: "stopped", problem: "user", partly: true } as NoteCheckStep,
      "Stopped. What it checked keeps its result.",
      "stopped",
    ],
    [
      "en",
      { state: "stopped", problem: "app-closed", partly: true } as NoteCheckStep,
      "Stopped. What it checked keeps its result.",
      "stopped",
    ],
    [
      "en",
      { state: "failed", problem: "offline", agent: "Claude Code", partly: true } as NoteCheckStep,
      "Claude Code couldn’t reach its AI service. Check your internet connection, or sign in to this network, and try again. What it checked keeps its result.",
      "failed",
    ],
    ["zh-CN", { state: "checking", joined: true } as NoteCheckStep, "已经在核对笔记", "running"],
    [
      "zh-CN",
      { state: "checking", joined: true, checkedBy: "Codex" } as NoteCheckStep,
      "Codex 已经在核对笔记",
      "running",
    ],
    ["zh-CN", { state: "checked", partly: true } as NoteCheckStep, "已核对部分笔记", "done"],
    [
      "zh-CN",
      { state: "checked", partly: true, checkedBy: "Codex" } as NoteCheckStep,
      "Codex 已核对部分笔记",
      "done",
    ],
    [
      "zh-CN",
      { state: "stopped", problem: "user", partly: true } as NoteCheckStep,
      "已停止。已核对的内容保留结果。",
      "stopped",
    ],
    [
      "zh-CN",
      { state: "failed", problem: "offline", agent: "Claude Code", partly: true } as NoteCheckStep,
      "Claude Code 无法连接它的 AI 服务。请检查网络连接，或先登录当前网络，再重试。已核对的内容保留结果。",
      "failed",
    ],
  ] as const)("renders %s %o as %s (%s)", async (language, check, expectedText, expectedState) => {
    const { StepLine } = await import("../../src/renderer/src/components/noteAsk/StepRows");
    const { useAppStore } = await import("../../src/renderer/src/store");
    useAppStore.setState({ settings: { language } } as never);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root?.render(createElement(StepLine, { step: checkCall(check), going: false }));
    });
    const row = container.querySelector('[data-testid="note-column-tool-row"]');
    expect(row?.getAttribute("data-state")).toBe(expectedState);
    expect(row?.textContent).toBe(expectedText);
    expect(row?.textContent).not.toContain("Read the check status");
    expect(row?.textContent).not.toContain("查看了核对状态");
    expect(row?.textContent).not.toContain("Checked by");
    expect(row?.querySelector(".note-column-step-label--problem")?.textContent).toBe(
      expectedState === "failed" ? expectedText : undefined,
    );
  });

  // protects=a check_this_note step stays visible outside a collapsed step list unless the conversation's own AI checked the whole Note (#4138 boxes 3 & 5); fails_when=who ran the Check, or that it stopped, failed or left part of the Note, is read only by opening the fold
  it("pins every check step outside the collapsed fold but one the conversation's own AI finished", () => {
    const checking = checkCall({ state: "checking" });
    const checked = checkCall({ state: "checked" });
    const stopped = checkCall({ state: "stopped", problem: "user" });
    const failed = checkCall({ state: "failed", problem: "offline", agent: "Claude Code" });
    const unavailable = checkCall({ state: "unavailable" });
    const byAnother = checkCall({ state: "checked", checkedBy: "Codex" });
    const partly = checkCall({ state: "checked", partly: true });
    expect(
      visibleClosedStepsOf([checking, checked, byAnother, partly, stopped, failed, unavailable]),
    ).toEqual([checking, byAnother, partly, stopped, failed, unavailable]);
  });

  // protects=a post-turn steps-only Check settlement keeps a closed line closed, never restores a cleared held/queued state, and ignores turns not shown in this window while updating a live trail (#4138); fails_when=a closed line reappears, held/going returns, or a second window without the line gains state
  it("applies post-turn steps-only Check updates without reopening a closed line, restoring held/going, or affecting another window", async () => {
    const { clearNoteAsk, isGoing, listen, useNoteAsks, useNoteTrails } = await import(
      "../../src/renderer/src/ownAiInNote"
    );
    listen();

    const makeEndedTurn = (overrides: Partial<NoteTurnEvent> = {}): NoteTurnEvent => ({
      conversationId: "conv-1",
      mindId: "mind-1",
      turnId: "turn-1",
      pairingId: "pair-1",
      state: "landed",
      problem: null,
      doing: null,
      steps: [checkCall({ state: "checking" })],
      reply: "Check started.",
      citations: [],
      checkDoc: null,
      applied: [],
      waiting: [],
      made: [],
      fresh: false,
      renewed: false,
      quiet: false,
      documentsFound: 0,
      questions: [],
      mode: null,
      modeNew: false,
      model: null,
      startedAt: "2026-12-21T21:00:00.000Z",
      queued: [],
      held: [],
      askedIn: null,
      ...overrides,
    });

    const settledSteps: NoteTurnStepsEvent = {
      conversationId: "conv-1",
      turnId: "turn-1",
      steps: [checkCall({ state: "checked" })],
    };

    // 1. Line closed by typing stays closed when the Check lands, while the live trail updates its step.
    useNoteAsks.setState({ byConversation: {}, endedByTurn: {} });
    useNoteTrails.setState({ byTurn: {} });
    emitCoreEvent("agents.noteTurn", makeEndedTurn());
    expect(useNoteAsks.getState().byConversation["conv-1"]?.turnId).toBe("turn-1");

    clearNoteAsk("conv-1", "mind-1");
    expect(useNoteAsks.getState().byConversation["conv-1"]).toBeUndefined();

    emitCoreEvent("agents.noteTurnSteps", settledSteps);
    expect(useNoteAsks.getState().byConversation["conv-1"]).toBeUndefined();
    expect(useNoteTrails.getState().byTurn["turn-1"]?.steps[0]).toEqual(
      checkCall({ state: "checked" }),
    );

    // 2. A held/queued second request that cleared after the end does not come back as held or going.
    useNoteAsks.setState({ byConversation: {}, endedByTurn: {} });
    useNoteTrails.setState({ byTurn: {} });
    emitCoreEvent("agents.noteTurn", makeEndedTurn({ held: ["turn-2"], queued: ["turn-2"] }));
    emitCoreEvent("agents.noteTurn", makeEndedTurn({ held: [], queued: [] }));
    expect(isGoing(useNoteAsks.getState().byConversation["conv-1"])).toBe(false);
    expect(useNoteAsks.getState().byConversation["conv-1"]?.held).toEqual([]);

    emitCoreEvent("agents.noteTurnSteps", settledSteps);
    expect(isGoing(useNoteAsks.getState().byConversation["conv-1"])).toBe(false);
    expect(useNoteAsks.getState().byConversation["conv-1"]?.held).toEqual([]);
    expect(useNoteAsks.getState().byConversation["conv-1"]?.queued).toEqual([]);

    // 3. A second window without this line/trail gets nothing back when the Check lands.
    useNoteAsks.setState({ byConversation: {}, endedByTurn: {} });
    useNoteTrails.setState({ byTurn: {} });
    emitCoreEvent("agents.noteTurnSteps", settledSteps);
    expect(useNoteAsks.getState().byConversation["conv-1"]).toBeUndefined();
    expect(useNoteTrails.getState().byTurn["turn-1"]).toBeUndefined();
  });
});
