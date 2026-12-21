import { DOMParser } from "linkedom";
import { act, type ComponentType, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import type { NoteQuestion } from "../../src/core/api";
import { ALLOW_REVEAL_WAIT_MS } from "../../src/renderer/src/components/noteAsk/answersWait";

let root: ReturnType<typeof createRoot> | null = null;
let container: HTMLElement | null = null;
const answered: string[] = [];
const resizeObservers: { callback: ResizeObserverCallback; targets: Set<Element> }[] = [];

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
  Object.assign(window, { incarnamind: bridge, incarnamindFiles: bridge, innerHeight: 800 });
  window.Element.prototype.scrollIntoView = () => undefined;
  const origMatches = window.Element.prototype.matches;
  window.Element.prototype.matches = function (this: Element, selector: string) {
    if (selector === ":focus-visible") return false;
    return origMatches.call(this, selector);
  } as typeof origMatches;
  for (const prop of [
    "scrollHeight",
    "clientHeight",
    "clientTop",
    "offsetHeight",
    "offsetWidth",
    "offsetTop",
    "offsetLeft",
  ]) {
    if (!(prop in window.HTMLElement.prototype)) {
      Object.defineProperty(window.HTMLElement.prototype, prop, {
        get: () => 0,
        configurable: true,
      });
    }
  }
  const globals: Record<string, unknown> = {
    document,
    window,
    HTMLElement: window.HTMLElement,
    Element: window.Element,
    Event: window.Event,
    Node: window.Node,
    NodeFilter: { SHOW_TEXT: 4 },
    MutationObserver: window.MutationObserver,
    requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 16),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
    ResizeObserver: class {
      private entry: { callback: ResizeObserverCallback; targets: Set<Element> };
      constructor(callback: ResizeObserverCallback) {
        this.entry = { callback, targets: new Set() };
        resizeObservers.push(this.entry);
      }
      observe(target: Element) {
        this.entry.targets.add(target);
      }
      unobserve(target: Element) {
        this.entry.targets.delete(target);
      }
      disconnect() {
        this.entry.targets.clear();
      }
    },
    IntersectionObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    getComputedStyle: (el: Element) => ({
      overflowX: "visible",
      overflowY: el.classList.contains("own-ask-scroller") ? "auto" : "visible",
      paddingTop: "8px",
      paddingBottom: "8px",
      lineHeight: "20px",
      rowGap: "4px",
      maskImage: "none",
      maxHeight: "none",
    }),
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
  resizeObservers.length = 0;
  vi.useRealTimers();
  vi.restoreAllMocks();
  const { useAppStore } = await import("../../src/renderer/src/store");
  useAppStore.setState({ settings: { language: "en" } } as never);
});

async function mountOverflowingCommand(
  question: NoteQuestion,
  agent: string,
  language: "en" | "zh-CN" = "en",
) {
  vi.useFakeTimers();
  const { useAppStore } = await import("../../src/renderer/src/store");
  useAppStore.setState({ settings: { language } } as never);

  container = document.createElement("div");
  container.className = "own-ask-scroller";
  Object.defineProperty(container, "clientHeight", { get: () => 500, configurable: true });
  Object.defineProperty(container, "scrollHeight", { get: () => 500, configurable: true });
  Object.defineProperty(container, "clientTop", { get: () => 0, configurable: true });
  container.getBoundingClientRect = () =>
    ({ top: 100, bottom: 600, left: 0, right: 600, width: 600, height: 500 }) as DOMRect;
  document.body.append(container);

  let boxScroll = 0;
  vi.spyOn(document, "createRange").mockImplementation(() => {
    let active: Node | null = null;
    return {
      setStart(node: Node) {
        active = node;
      },
      setEnd() {},
      getClientRects() {
        const text = active?.textContent ?? "";
        const isLast = text.includes("line-4");
        const top = 160 + (isLast ? 120 : 0) - boxScroll;
        return [
          { top, bottom: top + 20, left: 16, right: 300, width: 284, height: 20 },
        ] as unknown as DOMRectList;
      },
    } as unknown as Range;
  });

  const path = "../../src/renderer/src/components/noteAsk/OwnAsk.tsx";
  const { QuestionCard }: { QuestionCard: ComponentType<Record<string, unknown>> } = await import(
    path
  );
  root = createRoot(container);
  await act(() =>
    root?.render(
      createElement(QuestionCard, {
        question,
        agent,
        mindId: "mind",
        conversationId: "conv-1",
      }),
    ),
  );

  const cardEl = container.querySelector<HTMLElement>('[data-testid="own-ask-card"]');
  const bodyEl = container.querySelector<HTMLElement>(".own-ask-body");
  const shownEl = container.querySelector<HTMLElement>(".own-ask-shown");
  const valueEl = container.querySelector<HTMLElement>(".own-ask-value");
  const actionsEl = container.querySelector<HTMLElement>(".own-ask-actions");
  if (!cardEl || !bodyEl || !shownEl || !valueEl || !actionsEl) {
    throw new Error("Command card elements missing");
  }

  Object.defineProperty(shownEl, "scrollTop", {
    get: () => boxScroll,
    set: (v: number) => {
      boxScroll = Math.max(0, Math.min(80, v));
    },
    configurable: true,
  });
  Object.defineProperty(shownEl, "scrollHeight", { get: () => 160, configurable: true });
  Object.defineProperty(shownEl, "clientHeight", { get: () => 80, configurable: true });
  Object.defineProperty(shownEl, "clientTop", { get: () => 0, configurable: true });
  Object.defineProperty(bodyEl, "scrollHeight", { get: () => 220, configurable: true });
  Object.defineProperty(bodyEl, "clientHeight", { get: () => 220, configurable: true });
  Object.defineProperty(cardEl, "offsetWidth", { get: () => 560, configurable: true });
  Object.defineProperty(cardEl, "offsetHeight", { get: () => 280, configurable: true });
  Object.defineProperty(cardEl, "clientHeight", { get: () => 280, configurable: true });

  bodyEl.getBoundingClientRect = () =>
    ({ top: 108, bottom: 328, left: 0, right: 560, width: 560, height: 220 }) as DOMRect;
  shownEl.getBoundingClientRect = () =>
    ({ top: 152, bottom: 232, left: 16, right: 544, width: 528, height: 80 }) as DOMRect;
  valueEl.getBoundingClientRect = () =>
    ({
      top: 160 - boxScroll,
      bottom: 300 - boxScroll,
      left: 16,
      right: 544,
      width: 528,
      height: 140,
    }) as DOMRect;
  actionsEl.getBoundingClientRect = () =>
    ({ top: 328, bottom: 384, left: 0, right: 560, width: 560, height: 56 }) as DOMRect;
  cardEl.getBoundingClientRect = () =>
    ({ top: 108, bottom: 384, left: 0, right: 560, width: 560, height: 276 }) as DOMRect;
  for (const btn of cardEl.querySelectorAll("button")) {
    btn.getBoundingClientRect = () =>
      ({ top: 340, bottom: 372, left: 400, right: 520, width: 120, height: 32 }) as DOMRect;
  }

  await act(async () => {
    for (const obs of resizeObservers) {
      if (obs.targets.has(shownEl) || obs.targets.has(cardEl)) {
        obs.callback([], {} as ResizeObserver);
      }
    }
    vi.advanceTimersByTime(64);
  });

  return { cardEl, shownEl, actionsEl, getScroll: () => boxScroll };
}

describe("Show the rest button on unread command cards (#3942)", () => {
  const fourLineCommand = "echo line-1\necho line-2\necho line-3\necho line-4";

  // protects=Claude Code command card shows ordinary-style Show the rest in Allow's place while unread, scrolls to end on press, announces Allow ready, holds Allow for 500 ms so double-click/held-Enter never allows unseen, and accepts a fresh press after 500 ms; fails_when=Allow is clickable early, Show the rest uses primary style, or announcement is missing
  test.each([
    ["en", "Show the rest", "Allow once is now available."],
    ["zh-CN", "显示其余内容", "现在可以选择“允许一次”。"],
  ] as const)("Claude Code card (%s)", async (language, showLabel, readyAnnouncement) => {
    const { cardEl, actionsEl, getScroll } = await mountOverflowingCommand(
      {
        id: `ask-cc-${language}`,
        action: { kind: "command", value: fourLineCommand, description: "Print four lines" },
        answers: ["deny", "suggested", "once"],
        suggested: [
          {
            kind: "rules",
            kept: "conversation",
            rules: [{ kind: "commands", start: "echo" }],
          },
        ],
        forRequest: [],
      },
      "Claude Code",
      language,
    );

    expect(actionsEl.hasAttribute("data-unseen")).toBe(true);
    const showRest = cardEl.querySelector<HTMLButtonElement>('[data-testid="own-ask-show-rest"]');
    expect(showRest).not.toBeNull();
    expect(showRest?.textContent).toBe(showLabel);
    expect(showRest?.className).toBe("approval-button");
    const once = cardEl.querySelector<HTMLButtonElement>('[data-testid="own-ask-once"]');
    expect(once?.hasAttribute("data-replaced-by-show-rest")).toBe(true);
    expect(once?.getAttribute("tabindex")).toBe("-1");
    expect(once?.getAttribute("aria-hidden")).toBe("true");
    const covers = cardEl.querySelector<HTMLElement>('[data-testid="own-ask-covers"]');
    expect(covers?.getAttribute("aria-hidden")).toBe("true");
    const live = cardEl.querySelector<HTMLElement>('[data-testid="own-ask-allow-ready"]');
    expect(live?.textContent).toBe("");

    // Clicking Allow while unread never answers.
    await act(async () => {
      once?.dispatchEvent(
        Object.assign(new window.Event("click", { bubbles: true }), { detail: 1 }),
      );
    });
    expect(answered).toEqual([]);

    // Press Show the rest: scrolls command box to its end and unlocks after painted frames.
    await act(async () => {
      showRest?.dispatchEvent(
        Object.assign(new window.Event("click", { bubbles: true }), { detail: 1 }),
      );
      vi.advanceTimersByTime(64);
    });
    expect(getScroll()).toBe(80);
    expect(actionsEl.hasAttribute("data-unseen")).toBe(false);
    expect(cardEl.querySelector('[data-testid="own-ask-show-rest"]')).toBeNull();
    expect(live?.textContent).toBe(readyAnnouncement);
    expect(covers?.getAttribute("aria-hidden")).toBeNull();

    // New Allow takes no press for its first 500 ms (blocked at 499 ms).
    expect(cardEl.hasAttribute("data-answers-wait")).toBe(true);
    await act(async () => {
      vi.advanceTimersByTime(ALLOW_REVEAL_WAIT_MS - 1);
      once?.dispatchEvent(
        Object.assign(new window.Event("click", { bubbles: true }), { detail: 2 }),
      );
    });
    expect(answered).toEqual([]);
    expect(cardEl.hasAttribute("data-answers-wait")).toBe(true);

    // At 500 ms, a fresh press allows.
    await act(async () => {
      vi.advanceTimersByTime(1);
    });
    expect(cardEl.hasAttribute("data-answers-wait")).toBe(false);
    await act(async () => {
      once?.dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
      once?.dispatchEvent(
        Object.assign(new window.Event("click", { bubbles: true }), { detail: 1 }),
      );
    });
    expect(answered).toEqual(["once"]);
  });

  // protects=offered-options cards (Antigravity/Goose/OpenCode) also show Show the rest in Allow's place, hide lasting option scope/warning lines while unread, transfer focus to Allow on reveal, and hold Allow for 500 ms; fails_when=offered-options cards lack Show the rest or drop focus
  test("offered-options card (Antigravity) keeps focus on Allow and hides lasting scope lines until read", async () => {
    let active: Element | null = null;
    const originalFocus = window.HTMLElement.prototype.focus;
    Object.defineProperty(document, "activeElement", {
      configurable: true,
      get: () => active,
    });
    window.HTMLElement.prototype.focus = function (this: HTMLElement) {
      active = this;
      this.dispatchEvent(new window.Event("focusin", { bubbles: true }));
    };
    try {
      const { cardEl, actionsEl } = await mountOverflowingCommand(
        {
          id: "ask-agy-show-rest",
          action: { kind: "command", value: fourLineCommand },
          answers: ["option:allow", "option:allow_always", "option:deny"],
          options: [
            { id: "allow", label: "Allow", kind: "allow_once" },
            {
              id: "allow_always",
              label: "Always allow",
              kind: "allow_always",
              scope: "program-settings",
            },
            { id: "deny", label: "Deny", kind: "reject_once" },
          ],
          suggested: [],
          forRequest: [],
        },
        "Antigravity",
        "en",
      );

      expect(actionsEl.hasAttribute("data-unseen")).toBe(true);
      const showRest = cardEl.querySelector<HTMLButtonElement>('[data-testid="own-ask-show-rest"]');
      const allow = cardEl.querySelector<HTMLButtonElement>('[data-testid="own-ask-option-allow"]');
      const scope = cardEl.querySelector<HTMLElement>('[data-testid="own-ask-option-scope"]');
      expect(showRest?.textContent).toBe("Show the rest");
      expect(allow?.hasAttribute("data-replaced-by-show-rest")).toBe(true);
      expect(scope?.getAttribute("aria-hidden")).toBe("true");

      // Focus Show the rest and press by keyboard.
      await act(async () => {
        showRest?.focus();
        showRest?.dispatchEvent(
          Object.assign(new window.Event("click", { bubbles: true }), { detail: 0 }),
        );
        vi.advanceTimersByTime(64);
      });

      expect(actionsEl.hasAttribute("data-unseen")).toBe(false);
      expect(active).toBe(allow);
      expect(scope?.getAttribute("aria-hidden")).toBeNull();
      expect(cardEl.querySelector('[data-testid="own-ask-allow-ready"]')?.textContent).toBe(
        "Allow is now available.",
      );

      // Held Enter during the 500 ms wait never allows.
      if (allow) {
        allow.getBoundingClientRect = () =>
          ({ top: 340, bottom: 372, left: 400, right: 520, width: 120, height: 32 }) as DOMRect;
      }
      await act(async () => {
        allow?.dispatchEvent(
          Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), {
            key: "Enter",
            repeat: true,
          }),
        );
        allow?.dispatchEvent(
          Object.assign(new window.Event("click", { bubbles: true }), { detail: 0 }),
        );
      });
      expect(answered).toEqual([]);

      await act(async () => {
        vi.advanceTimersByTime(ALLOW_REVEAL_WAIT_MS);
      });
      await act(async () => {
        allow?.dispatchEvent(
          Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), {
            key: "Enter",
            repeat: false,
          }),
        );
        allow?.dispatchEvent(
          Object.assign(new window.Event("click", { bubbles: true }), { detail: 0 }),
        );
      });
      expect(answered).toEqual(["option:allow"]);
    } finally {
      window.HTMLElement.prototype.focus = originalFocus;
      delete (document as unknown as Record<string, unknown>).activeElement;
    }
  });
});
