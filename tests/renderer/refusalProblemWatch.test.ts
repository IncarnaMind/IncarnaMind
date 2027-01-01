import type { Page } from "@playwright/test";
import { DOMParser } from "linkedom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  readVisibleProblems,
  refusedStepSpoke,
  startProblemWatch,
  stopProblemWatch,
} from "../../e2e/stress/refusalHarness";
import type { Meeting } from "../../src/core/api";
import { translate } from "../../src/shared/i18n";

const mocks = vi.hoisted(() => ({
  resumeMeeting: vi.fn(),
  logError: vi.fn(),
}));

const dom = new DOMParser().parseFromString(
  "<!doctype html><html><body></body></html>",
  "text/html",
);
const win = dom.defaultView as unknown as Window & typeof globalThis;
const bridge = new Proxy(
  {
    on: () => () => undefined,
    resumeMeeting: (...args: unknown[]) => mocks.resumeMeeting(...args),
  },
  {
    get: (target, name: string) =>
      name in target ? target[name as keyof typeof target] : () => Promise.resolve(undefined),
  },
);
Object.assign(win, {
  incarnamind: bridge,
  incarnamindFiles: {
    logError: (...args: unknown[]) => mocks.logError(...args),
    onPermissionGuide: () => () => undefined,
  },
});

class StubMutationObserver {
  observe() {}
  disconnect() {}
}

for (const [name, value] of Object.entries({
  window: win,
  document: dom,
  HTMLElement: win.HTMLElement,
  Element: win.Element,
  Node: win.Node,
  Event: win.Event,
  MouseEvent: win.MouseEvent,
  KeyboardEvent: win.KeyboardEvent,
  MutationObserver: StubMutationObserver,
  navigator: { languages: ["zh-CN"], userAgent: "node", platform: "MacIntel" },
  requestAnimationFrame: (cb: FrameRequestCallback) => {
    cb(0);
    return 1;
  },
  cancelAnimationFrame: () => {},
  getComputedStyle: () => ({ opacity: "1", visibility: "visible" }),
  IS_REACT_ACT_ENVIRONMENT: true,
})) {
  vi.stubGlobal(name, value);
}

Object.assign(win.Element.prototype, {
  checkVisibility(this: Element) {
    return this.isConnected && !this.hasAttribute("hidden");
  },
});

vi.mock("../../src/renderer/src/i18n", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/renderer/src/i18n")>();
  return {
    ...actual,
    useLanguage: () => "zh-CN",
    languageNow: () => "zh-CN",
    useT: () => (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
      translate("zh-CN", key, params),
  };
});

const { MeetingLines } = await import("../../src/renderer/src/components/MeetingBar");
const { NoteAskSendProblem } = await import(
  "../../src/renderer/src/components/noteAsk/NoteAskPill"
);
const { useMeetings } = await import("../../src/renderer/src/meetings");
const sendErrorState = await import("../../src/renderer/src/noteAskMissing");

const fakePage = {
  evaluate: async <Arg, Out>(fn: (arg: Arg) => Out, arg: Arg): Promise<Out> => fn(arg),
} as unknown as Page;

const pausedMeeting: Meeting = {
  id: "meeting-1",
  mindId: "mind-1",
  kind: "meeting",
  status: "paused",
  pausedBy: "interrupted",
  systemAudio: false,
  sources: { microphone: "off", system: "off" },
  recordedMs: 6_000,
  recordingSince: null,
  gaps: [],
  startedAt: "2026-12-31T01:35:00.000Z",
  stoppedAt: null,
  audio: { kept: false, expiresAt: null, deletedAt: null, keptUntilDeleted: false },
  saveError: null,
  transcript: null,
  screen: null,
  health: { realTimeFactor: null, measuredMs: 0, keepsUp: null, events: [] },
  microphonePausedAtMs: null,
  help: null,
  helps: [],
  helpTemplate: null,
  fill: null,
  createdAt: "2026-12-31T01:35:00.000Z",
  updatedAt: "2026-12-31T01:35:06.000Z",
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  mocks.resumeMeeting.mockReset();
  mocks.logError.mockReset();
  useMeetings.setState({ meetings: [pausedMeeting], problems: {} });
  sendErrorState.clearNoteAskSendError("mind-1");
  container = document.createElement("div");
  dom.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await stopProblemWatch(fakePage);
  await act(async () => {
    root.unmount();
  });
  container.remove();
});

describe("refusal walk problem watch", () => {
  test("recognizes repeated MeetingLines resume refusal when the problem clears and remounts", async () => {
    let rejectSecond!: (error: Error) => void;
    mocks.resumeMeeting
      .mockRejectedValueOnce(new Error("database or disk is full"))
      .mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            rejectSecond = reject;
          }),
      );

    await act(async () => {
      root.render(createElement(MeetingLines, { meeting: pausedMeeting }));
    });

    await act(async () => {
      await useMeetings.getState().resume(pausedMeeting.id);
    });
    const firstEl = container.querySelector('[data-testid="meeting-line-problem"]');
    expect(firstEl).not.toBeNull();

    const before = await startProblemWatch(fakePage);
    expect(before.map((p) => p.where)).toEqual(["meeting-line-problem"]);

    const resumeButton = container.querySelector<HTMLButtonElement>(
      '[data-testid="meeting-line-resume"]',
    );
    expect(resumeButton).not.toBeNull();

    let clickPromise: Promise<void> | undefined;
    await act(async () => {
      clickPromise = useMeetings.getState().resume(pausedMeeting.id);
    });
    // Problem unmounts while the retried action is in flight.
    expect(container.querySelector('[data-testid="meeting-line-problem"]')).toBeNull();

    await act(async () => {
      rejectSecond(new Error("database or disk is full"));
      await clickPromise;
    });
    const secondEl = container.querySelector('[data-testid="meeting-line-problem"]');
    expect(secondEl).not.toBeNull();
    expect(secondEl).not.toBe(firstEl);

    const after = await readVisibleProblems(fakePage);
    expect(after).toHaveLength(1);
    expect(after[0]?.where).toBe("meeting-line-problem");
    expect(after[0]?.fresh).toBe(true);
    expect(
      refusedStepSpoke({
        before,
        after,
        stepKey: "meeting-line-resume button",
        userRefused: [{ method: "resumeMeeting" }],
      }),
    ).toBe(true);
  });

  test("recognizes repeated NoteAsk send refusal when note-ask-pill clears and remounts", async () => {
    await act(async () => {
      sendErrorState.recordNoteAskSendError(
        "mind-1",
        new Error("EBUSY: resource busy or locked, open '/tmp/file'"),
      );
      root.render(createElement(NoteAskSendProblem, { mindId: "mind-1" }));
    });
    const firstEl = container.querySelector(".note-ask-problem-line");
    expect(firstEl).not.toBeNull();

    const before = await startProblemWatch(fakePage);
    expect(before.map((p) => p.where)).toEqual(["note-ask-pill"]);

    // Mirrors NoteAsk.onWords / send(): clear before the next send, then record the same refusal.
    await act(async () => {
      sendErrorState.clearNoteAskSendError("mind-1");
    });
    expect(container.querySelector(".note-ask-problem-line")).toBeNull();

    await act(async () => {
      sendErrorState.recordNoteAskSendError(
        "mind-1",
        new Error("EBUSY: resource busy or locked, open '/tmp/file'"),
      );
    });
    const secondEl = container.querySelector(".note-ask-problem-line");
    expect(secondEl).not.toBeNull();
    expect(secondEl).not.toBe(firstEl);

    const after = await readVisibleProblems(fakePage);
    expect(after).toHaveLength(1);
    expect(after[0]?.where).toBe("note-ask-pill");
    expect(after[0]?.fresh).toBe(true);
    expect(
      refusedStepSpoke({
        before,
        after,
        stepKey: undefined,
        userRefused: [{ method: "askInNote" }],
      }),
    ).toBe(true);
  });

  test("fails when a refused press shows no words on screen", async () => {
    await act(async () => {
      root.render(createElement(MeetingLines, { meeting: pausedMeeting }));
    });
    const before = await startProblemWatch(fakePage);
    const after = await readVisibleProblems(fakePage);
    expect(after).toEqual([]);
    expect(
      refusedStepSpoke({
        before,
        after,
        stepKey: "meeting-line-resume button",
        userRefused: [{ method: "resumeMeeting" }],
      }),
    ).toBe(false);
  });

  test("fails when only an untouched problem from another action or earlier step stays on screen", async () => {
    mocks.resumeMeeting.mockRejectedValueOnce(new Error("database or disk is full"));
    await act(async () => {
      root.render(createElement(MeetingLines, { meeting: pausedMeeting }));
    });
    await act(async () => {
      await useMeetings.getState().resume(pausedMeeting.id);
    });

    const before = await startProblemWatch(fakePage);
    expect(before.map((p) => p.where)).toEqual(["meeting-line-problem"]);

    // Another action is refused and swallows its error silently while meeting-line-problem sits untouched.
    const after = await readVisibleProblems(fakePage);
    expect(after).toHaveLength(1);
    expect(after[0]?.fresh).toBe(false);
    expect(
      refusedStepSpoke({
        before,
        after,
        stepKey: "make-new-version button",
        userRefused: [{ method: "makeNewVersion" }],
      }),
    ).toBe(false);
    // Same if resumeMeeting itself were broken and neither cleared nor updated meeting-line-problem.
    expect(
      refusedStepSpoke({
        before,
        after,
        stepKey: "meeting-line-resume button",
        userRefused: [{ method: "resumeMeeting" }],
      }),
    ).toBe(false);
  });

  test("accepts an in-place read-retry button inside its own problem line, not unrelated buttons", () => {
    const before = [
      {
        where: "agents-read-failed",
        text: "Couldn't load AI settings.",
        fullText: "Couldn't load AI settings.",
        fresh: false,
      },
    ];
    const after = [
      {
        where: "agents-read-failed",
        text: "Couldn't load AI settings.",
        fullText: "Couldn't load AI settings.",
        fresh: false,
      },
    ];
    expect(
      refusedStepSpoke({
        before,
        after,
        stepKey: "agents-read-failed button",
        userRefused: [{ method: "getAgents" }],
      }),
    ).toBe(true);
    expect(
      refusedStepSpoke({
        before,
        after,
        stepKey: "settings-nav-ai button",
        userRefused: [{ method: "getSecretStorage" }],
      }),
    ).toBe(false);

    const readProblem = [
      {
        where: "speech-model-read",
        text: "未能查看语音模型。· 重试",
        fullText: "未能查看语音模型。· 重试",
        fresh: false,
      },
    ];
    expect(
      refusedStepSpoke({
        before: readProblem,
        after: readProblem,
        stepKey: "speech-model-read-retry button",
        userRefused: [{ method: "getTranscriptionModel" }],
      }),
    ).toBe(true);
    expect(
      refusedStepSpoke({
        before: readProblem,
        after: readProblem,
        stepKey: "meeting-line-resume button",
        userRefused: [{ method: "resumeMeeting" }],
      }),
    ).toBe(false);

    const couldNotCheck = [
      {
        where: "checks-problem",
        text: "没能核对 · 重试",
        fullText: "没能核对 · 重试",
        fresh: false,
      },
    ];
    const checkAgain = (after: typeof couldNotCheck) =>
      refusedStepSpoke({
        before: after,
        after,
        stepKey: "checks-added-check button",
        userRefused: [{ method: "holdMindCheck" }],
      });
    expect(checkAgain(couldNotCheck)).toBe(true);
    expect(checkAgain([])).toBe(false);
  });
});
