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
    requestAnimationFrame: () => 0,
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
});
