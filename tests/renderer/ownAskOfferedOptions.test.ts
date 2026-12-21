/**
 * Renderer tests for offered ACP permission buttons and lasting-option warnings (#4049).
 */
import { DOMParser } from "linkedom";
import { act, type ComponentType, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { NoteQuestion } from "../../src/core/api";

let root: ReturnType<typeof createRoot> | null = null;
let container: HTMLElement | null = null;
const answered: string[] = [];

beforeAll(async () => {
  const document = new DOMParser().parseFromString(
    "<!doctype html><html><head></head><body></body></html>",
    "text/html",
  );
  const window = document.defaultView;
  const bridge = new Proxy(
    {
      on: () => () => undefined,
      answerInNote: (_conversation: string, _question: string, answer: string) => {
        answered.push(answer);
        return Promise.resolve();
      },
    },
    {
      get: (target, name) =>
        name in target
          ? (target as Record<string, unknown>)[name as string]
          : () => Promise.resolve(undefined),
    },
  );
  Object.assign(window, { incarnamind: bridge, incarnamindFiles: bridge });
  window.Element.prototype.getBoundingClientRect = () =>
    ({ top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 }) as DOMRect;
  const globals: Record<string, unknown> = {
    document,
    window,
    HTMLElement: window.HTMLElement,
    Element: window.Element,
    Event: window.Event,
    Node: window.Node,
    MutationObserver: window.MutationObserver,
    requestAnimationFrame: (cb: FrameRequestCallback) => {
      cb(0);
      return 0;
    },
    cancelAnimationFrame: () => undefined,
    ResizeObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    getComputedStyle: () => ({}),
    CSS: { escape: (value: string) => value },
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [name, value] of Object.entries(globals)) vi.stubGlobal(name, value);
  const { useAppStore } = await import("../../src/renderer/src/store");
  useAppStore.setState({ settings: { language: "en" } } as never);
});

afterEach(async () => {
  if (root) await act(() => root?.unmount());
  root = null;
  container?.remove();
  container = null;
  answered.length = 0;
  const { useAppStore } = await import("../../src/renderer/src/store");
  useAppStore.setState({ settings: { language: "en" } } as never);
});

async function renderCard(question: NoteQuestion, agent: string) {
  const { QuestionCard } = await import("../../src/renderer/src/components/noteAsk/OwnAsk");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(
      createElement(
        QuestionCard as ComponentType<{
          question: NoteQuestion;
          agent: string;
          mindId: string;
          conversationId: string;
        }>,
        { question, agent, mindId: "m-1", conversationId: "c-1" },
      ),
    );
  });
  return container;
}

describe("OwnAsk offered ACP options (#4049)", () => {
  it("renders Goose's 4 options in program order in EN and zh-CN with no Covers block, and sends option:<id> on click", async () => {
    const question: NoteQuestion = {
      id: "q-goose",
      action: { kind: "command", value: "echo hello" },
      answers: [
        "option:allow_always",
        "option:allow_once",
        "option:reject_once",
        "option:reject_always",
      ],
      options: [
        { id: "allow_always", label: "", kind: "allow_always" },
        { id: "allow_once", label: "", kind: "allow_once" },
        { id: "reject_once", label: "", kind: "reject_once" },
        { id: "reject_always", label: "", kind: "reject_always" },
      ],
      suggested: [],
      forRequest: [],
    };
    vi.useFakeTimers();
    try {
      const el = await renderCard(question, "Goose");
      await act(async () => {
        vi.advanceTimersByTime(1_000);
      });
      const buttons = [...el.querySelectorAll('[data-testid="own-ask-answers"] button')];
      expect(buttons.map((b) => b.textContent)).toEqual([
        "Always allow",
        "Allow",
        "Deny",
        "Always deny",
      ]);
      expect(el.querySelectorAll('[data-testid="own-ask-covers"]').length).toBe(0);
      expect(el.querySelectorAll('[data-testid="own-ask-option-warning"]').length).toBe(0);

      await act(async () => {
        (buttons[0] as HTMLButtonElement).click();
      });
      expect(answered).toEqual(["option:allow_always"]);

      // Switch to Simplified Chinese: Goose's kind-named options relabel to zh-CN.
      const { useAppStore } = await import("../../src/renderer/src/store");
      await act(async () => {
        useAppStore.setState({ settings: { language: "zh-CN" } } as never);
      });
      const zhButtons = [...el.querySelectorAll('[data-testid="own-ask-answers"] button')];
      expect(zhButtons.map((b) => b.textContent)).toEqual(["始终允许", "允许", "拒绝", "始终拒绝"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("renders one short warning line under a lasting option only when the program sends a warning", async () => {
    const question: NoteQuestion = {
      id: "q-agy",
      action: { kind: "command", value: "rm -rf build" },
      answers: ["option:allow", "option:allow_always", "option:deny"],
      options: [
        { id: "allow", label: "Allow", kind: "allow_once" },
        {
          id: "allow_always",
          label: "Always allow",
          kind: "allow_always",
          warning: "Allows future commands without asking.",
        },
        { id: "deny", label: "Deny", kind: "reject_once" },
      ],
      suggested: [],
      forRequest: [],
    };
    const el = await renderCard(question, "Antigravity");
    const warnings = [...el.querySelectorAll('[data-testid="own-ask-option-warning"]')];
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.textContent).toBe("Allows future commands without asking.");
    expect(warnings[0]?.getAttribute("data-for")).toBe("allow_always");
  });

  it("renders a plain heading in EN and zh-CN for a program question ask with no title or name", async () => {
    const question: NoteQuestion = {
      id: "q-bare",
      action: { kind: "other", value: "", question: true },
      answers: ["option:yes", "option:no"],
      options: [
        { id: "yes", label: "Proceed", kind: "allow_once" },
        { id: "no", label: "Cancel", kind: "reject_once" },
      ],
      suggested: [],
      forRequest: [],
    };
    const el = await renderCard(question, "Antigravity");
    expect(el.textContent).toContain("Antigravity is asking you");
    expect(el.textContent).not.toContain("Uses");
    const buttons = [...el.querySelectorAll('[data-testid="own-ask-answers"] button')];
    expect(buttons.map((b) => b.textContent)).toEqual(["Proceed", "Cancel"]);

    const { useAppStore } = await import("../../src/renderer/src/store");
    await act(async () => {
      useAppStore.setState({ settings: { language: "zh-CN" } } as never);
    });
    expect(el.textContent).toContain("Antigravity 向你提问");
  });

  it("shows one plain-words scope line under every lasting option in EN and zh-CN and shows warnings on any option (Item 1)", async () => {
    const question: NoteQuestion = {
      id: "q-scope",
      action: { kind: "command", value: "echo hi" },
      answers: ["option:allow_always", "option:allow_once", "option:reject_once"],
      options: [
        { id: "allow_always", label: "", kind: "allow_always", scope: "goose-command" },
        {
          id: "allow_once",
          label: "Allow",
          kind: "allow_once",
          warning: "Runs outside sandbox.",
        },
        { id: "reject_once", label: "", kind: "reject_once" },
      ],
      suggested: [],
      forRequest: [],
    };
    const el = await renderCard(question, "Goose");
    const scopes = [...el.querySelectorAll('[data-testid="own-ask-option-scope"]')];
    expect(scopes).toHaveLength(1);
    expect(scopes[0]?.textContent).toBe(
      "Every shell command, in every Goose session, also outside IncarnaMind.",
    );
    expect(scopes[0]?.getAttribute("data-for")).toBe("allow_always");

    const warnings = [...el.querySelectorAll('[data-testid="own-ask-option-warning"]')];
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.textContent).toBe("Runs outside sandbox.");
    expect(warnings[0]?.getAttribute("data-for")).toBe("allow_once");

    const { useAppStore } = await import("../../src/renderer/src/store");
    await act(async () => {
      useAppStore.setState({ settings: { language: "zh-CN" } } as never);
    });
    expect(el.querySelector('[data-testid="own-ask-option-scope"]')?.textContent).toBe(
      "所有终端命令，在每次 Goose 会话中生效，包括 IncarnaMind 之外。",
    );

    // Unmeasured fallback: "Kept by <program> in its own settings."
    await act(() => root?.unmount());
    root = null;
    container?.remove();
    container = null;
    useAppStore.setState({ settings: { language: "en" } } as never);
    const unmeasured = await renderCard(
      {
        id: "q-custom",
        action: { kind: "command", value: "ls" },
        answers: ["option:always", "option:once"],
        options: [
          { id: "always", label: "Always", kind: "allow_always" },
          { id: "once", label: "Once", kind: "allow_once" },
        ],
        suggested: [],
        forRequest: [],
      },
      "MyTool",
    );
    expect(unmeasured.querySelector('[data-testid="own-ask-option-scope"]')?.textContent).toBe(
      "Kept by MyTool in its own settings.",
    );
  });

  it("never makes a lasting option the default action or first keyboard stop, even with [allow_always, allow_once] and no reject (Item 2)", async () => {
    const { OfferedAskButtons, PlainAskButtons, defaultOfferedAnswer } = await import(
      "../../src/renderer/src/components/noteAsk/OfferedAskButtons"
    );
    expect(
      defaultOfferedAnswer([
        { id: "allow_always", label: "Always", kind: "allow_always" },
        { id: "allow_once", label: "Once", kind: "allow_once" },
      ]),
    ).toBe("option:allow_once");
    expect(
      defaultOfferedAnswer([
        { id: "allow_once", label: "Once", kind: "allow_once" },
        { id: "reject_always", label: "Always deny", kind: "reject_always" },
      ]),
    ).toBe("option:allow_once");
    expect(
      defaultOfferedAnswer([{ id: "allow_always", label: "Always", kind: "allow_always" }]),
    ).toBeNull();

    const noRejectOptions = [
      { id: "allow_always", label: "Always allow", kind: "allow_always" as const },
      { id: "allow_once", label: "Allow once", kind: "allow_once" as const },
    ];
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root?.render(
        createElement(OfferedAskButtons, {
          options: noRejectOptions,
          agent: "TestACP",
          at: defaultOfferedAnswer(noRejectOptions),
          roving: true,
          shown: true,
          reachable: true,
          waiting: false,
          onAnswer: () => {},
        }),
      );
    });
    const tabbable = [...container.querySelectorAll("button")].filter(
      (b) => b.getAttribute("tabindex") === "0",
    );
    expect(tabbable.map((b) => b.getAttribute("data-testid"))).toEqual([
      "own-ask-option-allow_once",
    ]);

    // PlainAskButtons (used by PlainCard) also lands Tab and Shift+Tab on allow_once, never allow_always.
    await act(async () => {
      root?.render(
        createElement(PlainAskButtons, {
          options: noRejectOptions,
          agent: "TestACP",
          answers: ["option:allow_always", "option:allow_once"],
          read: true,
          waiting: false,
          onAnswer: () => {},
        }),
      );
    });
    const plainTabbable = [...container.querySelectorAll("button")].filter(
      (b) => b.getAttribute("tabindex") === "0",
    );
    expect(plainTabbable.map((b) => b.getAttribute("data-testid"))).toEqual([
      "own-ask-option-allow_once",
    ]);
  });

  it("highlights only the plain allow_once button as primary when Qwen offers a switch-to-default allow_once too (Item 5)", async () => {
    const question: NoteQuestion = {
      id: "q-qwen-two",
      action: { kind: "command", value: "mkdir qwen_dir" },
      answers: [
        "option:proceed_once",
        "option:proceed_once_and_switch_to_default",
        "option:cancel",
      ],
      options: [
        { id: "proceed_once", label: "Allow", kind: "allow_once" },
        {
          id: "proceed_once_and_switch_to_default",
          label: "Switch to Default Mode and allow once (recommended)",
          kind: "allow_once",
        },
        { id: "cancel", label: "Reject", kind: "reject_once" },
      ],
      suggested: [],
      forRequest: [],
    };
    const el = await renderCard(question, "Qwen Code");
    const primaries = [
      ...el.querySelectorAll('[data-testid="own-ask-answers"] button.approval-button--primary'),
    ];
    expect(primaries.map((b) => b.getAttribute("data-testid"))).toEqual([
      "own-ask-option-proceed_once",
    ]);
  });

  // protects=#4872 in zh-CN, plain English answer names matching their option kind localize to ownAsk.option.*, while mismatched kinds, richer labels, English labels byte-for-byte, and option ids stay untouched; fails_when=Allow/Deny stay English in zh-CN, mismatched Allow on allow_always is rewritten, or English text changes
  it("localizes plain English option names matching their kind in zh-CN while keeping English, mismatches and richer labels untouched (#4872)", async () => {
    const { offeredOptionLabel } = await import(
      "../../src/renderer/src/components/noteAsk/OfferedAskButtons"
    );
    const { translate } = await import("../../src/shared/i18n");
    const tEn = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
      translate("en", key, params);
    const tZh = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
      translate("zh-CN", key, params);

    const matchingCases = [
      ["Allow", "allow_once", "允许"],
      ["  allow once  ", "allow_once", "允许"],
      ["Always allow", "allow_always", "始终允许"],
      ["ALLOW ALWAYS", "allow_always", "始终允许"],
      ["Deny", "reject_once", "拒绝"],
      ["Reject", "reject_once", "拒绝"],
      ["Reject once", "reject_once", "拒绝"],
      ["  deny ONCE ", "reject_once", "拒绝"],
      ["Always deny", "reject_always", "始终拒绝"],
      ["Reject always", "reject_always", "始终拒绝"],
      ["Always reject", "reject_always", "始终拒绝"],
    ] as const;

    for (const [label, kind, zhExpected] of matchingCases) {
      const option = { id: `opt-${kind}`, label, kind };
      expect(offeredOptionLabel(tZh, option, "zh-CN"), `zh:${label}:${kind}`).toBe(zhExpected);
      expect(offeredOptionLabel(tEn, option, "en"), `en:${label}:${kind}`).toBe(label);
    }

    const keptCases = [
      ["Allow", "allow_always"],
      ["Allow once", "allow_always"],
      ["Always allow", "allow_once"],
      ["Deny", "reject_always"],
      ["Always deny", "reject_once"],
      ["Allow for this session", "allow_always"],
      ["Allow git status", "allow_once"],
      ["Always allow in ~/Harbour", "allow_always"],
      ["Proceed", "allow_once"],
      ["Cancel", "reject_once"],
    ] as const;

    for (const [label, kind] of keptCases) {
      const option = { id: `keep-${kind}`, label, kind };
      expect(offeredOptionLabel(tZh, option, "zh-CN"), `keep-zh:${label}:${kind}`).toBe(label);
      expect(offeredOptionLabel(tEn, option, "en"), `keep-en:${label}:${kind}`).toBe(label);
    }

    // Rendered card in zh-CN shows Chinese button text and still sends back the original option id.
    const { useAppStore } = await import("../../src/renderer/src/store");
    useAppStore.setState({ settings: { language: "zh-CN" } } as never);
    vi.useFakeTimers();
    try {
      const el = await renderCard(
        {
          id: "q-zh-agy",
          action: { kind: "command", value: "ls -la" },
          answers: ["option:allow_id", "option:session_id", "option:deny_id"],
          options: [
            { id: "allow_id", label: "Allow", kind: "allow_once" },
            { id: "session_id", label: "Allow for this session", kind: "allow_always" },
            { id: "deny_id", label: "Deny", kind: "reject_once" },
          ],
          suggested: [],
          forRequest: [],
        },
        "Antigravity",
      );
      await act(async () => {
        vi.advanceTimersByTime(1_000);
      });
      const buttons = [...el.querySelectorAll('[data-testid="own-ask-answers"] button')];
      expect(buttons.map((b) => b.textContent)).toEqual(["允许", "Allow for this session", "拒绝"]);
      await act(async () => {
        (buttons[0] as HTMLButtonElement).click();
      });
      expect(answered).toEqual(["option:allow_id"]);
    } finally {
      vi.useRealTimers();
    }
  });
});
