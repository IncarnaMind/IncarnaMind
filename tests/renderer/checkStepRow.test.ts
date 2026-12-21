/**
 * Whole-Note `check_this_note` step wording and states in English and Simplified Chinese (#4138 boxes 3 & 5).
 */
import { DOMParser } from "linkedom";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type { NoteCheckStep, NoteStep } from "../../src/core/api";
import { visibleClosedStepsOf } from "../../src/renderer/src/components/noteAsk/groupNoteSteps";

let root: ReturnType<typeof createRoot> | null = null;
let container: HTMLElement | null = null;

beforeAll(() => {
  const doc = new DOMParser().parseFromString(
    "<!doctype html><html><head></head><body></body></html>",
    "text/html",
  );
  const win = doc.defaultView;
  const bridge = new Proxy(
    { on: () => () => undefined },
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
      "Claude Code couldn’t connect. Check your internet connection.",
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
    ["zh-CN", { state: "checked" } as NoteCheckStep, "核对了笔记", "done"],
    [
      "zh-CN",
      { state: "checking", checkedBy: "Codex" } as NoteCheckStep,
      "Codex 正在核对笔记",
      "running",
    ],
    [
      "zh-CN",
      { state: "checked", checkedBy: "Codex" } as NoteCheckStep,
      "Codex 核对了笔记",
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
      "Claude Code 无法连接。请检查网络连接。",
      "failed",
    ],
    [
      "zh-CN",
      { state: "unavailable" } as NoteCheckStep,
      "已连接的 AI 都无法在后台运行这次核对。",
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
  });

  // protects=still-checking, stopped, failed, and unavailable check_this_note steps stay visible outside a collapsed step list while landed check steps tuck inside the fold (#4138 boxes 3 & 5); fails_when=a live checking or stopped check step disappears behind the collapsed fold after the reply ends
  it("pins checking, stopped, failed, and unavailable check steps outside the collapsed fold", () => {
    const checking = checkCall({ state: "checking" });
    const checked = checkCall({ state: "checked" });
    const stopped = checkCall({ state: "stopped", problem: "user" });
    const failed = checkCall({ state: "failed", problem: "offline", agent: "Claude Code" });
    const unavailable = checkCall({ state: "unavailable" });
    expect(visibleClosedStepsOf([checking, checked, stopped, failed, unavailable])).toEqual([
      checking,
      stopped,
      failed,
      unavailable,
    ]);
  });
});
