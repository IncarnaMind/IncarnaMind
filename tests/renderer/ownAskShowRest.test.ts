import { DOMParser } from "linkedom";
import { act, type ComponentType, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { optionAnswerOf } from "../../src/core/agents/noteAskOptions";
import type { NoteQuestion } from "../../src/core/api";
import {
  ALLOW_REVEAL_WAIT_MS,
  ANSWERS_WAIT_MS,
} from "../../src/renderer/src/components/noteAsk/answersWait";

const fitFails = vi.hoisted(() => ({ now: false }));
vi.mock("../../src/renderer/src/components/useTip", async (actual) => {
  const real = await actual<typeof import("../../src/renderer/src/components/useTip")>();
  const { useLayoutEffect } = await import("react");
  return {
    ...real,
    useTip: (...given: Parameters<typeof real.useTip>) => {
      useLayoutEffect(() => {
        if (fitFails.now) throw new Error("Maximum update depth exceeded.");
      });
      return real.useTip(...given);
    },
  };
});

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
  if (!("scrollTop" in window.HTMLElement.prototype)) {
    const scrolls = new WeakMap<Element, number>();
    Object.defineProperty(window.HTMLElement.prototype, "scrollTop", {
      get() {
        return scrolls.get(this) ?? 0;
      },
      set(v: number) {
        scrolls.set(this, v);
      },
      configurable: true,
    });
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
  fitFails.now = false;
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
  buttonWidths?: Record<string, number>,
  options?: { plain?: boolean },
) {
  vi.useFakeTimers();
  const { useAppStore } = await import("../../src/renderer/src/store");
  useAppStore.setState({ settings: { language } } as never);

  const quiet = options?.plain
    ? vi.spyOn(console, "error").mockImplementation(() => undefined)
    : null;
  if (options?.plain) fitFails.now = true;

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
  try {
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
  } finally {
    fitFails.now = false;
    quiet?.mockRestore();
  }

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
    const w = buttonWidths?.[btn.getAttribute("data-testid") ?? ""] ?? 120;
    btn.getBoundingClientRect = () =>
      ({ top: 340, bottom: 372, left: 400, right: 400 + w, width: w, height: 32 }) as DOMRect;
  }

  await act(async () => {
    for (const obs of resizeObservers) {
      if (obs.targets.has(shownEl) || obs.targets.has(cardEl)) {
        obs.callback([], {} as ResizeObserver);
      }
    }
  });
  await act(async () => {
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

    // Clicking Allow or Show the rest during the initial answers wait does nothing.
    expect(cardEl.hasAttribute("data-answers-wait")).toBe(true);
    expect(showRest?.getAttribute("aria-disabled")).toBe("true");
    await act(async () => {
      once?.dispatchEvent(
        Object.assign(new window.Event("click", { bubbles: true }), { detail: 1 }),
      );
      showRest?.dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
      showRest?.dispatchEvent(
        Object.assign(new window.Event("click", { bubbles: true }), { detail: 1 }),
      );
    });
    expect(answered).toEqual([]);
    expect(getScroll()).toBe(0);
    expect(actionsEl.hasAttribute("data-unseen")).toBe(true);

    // Once the initial wait finishes, Show the rest scrolls to the end and unlocks after painted frames.
    await act(async () => {
      vi.advanceTimersByTime(ANSWERS_WAIT_MS);
    });
    expect(cardEl.hasAttribute("data-answers-wait")).toBe(false);
    expect(showRest?.getAttribute("aria-disabled")).toBeNull();
    await act(async () => {
      showRest?.dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
      showRest?.dispatchEvent(
        Object.assign(new window.Event("click", { bubbles: true }), { detail: 1 }),
      );
      vi.advanceTimersByTime(64);
    });
    expect(getScroll()).toBe(80);
    expect(actionsEl.hasAttribute("data-unseen")).toBe(false);
    expect(cardEl.querySelector('[data-testid="own-ask-show-rest"]')).toBeNull();
    expect(covers?.getAttribute("aria-hidden")).toBeNull();

    // New Allow takes no press for its first 500 ms (blocked at 499 ms), and waits to announce until actionable.
    expect(cardEl.hasAttribute("data-answers-wait")).toBe(true);
    expect(live?.textContent).toBe("");
    await act(async () => {
      vi.advanceTimersByTime(ALLOW_REVEAL_WAIT_MS - 1);
      once?.dispatchEvent(
        Object.assign(new window.Event("click", { bubbles: true }), { detail: 2 }),
      );
    });
    expect(answered).toEqual([]);
    expect(cardEl.hasAttribute("data-answers-wait")).toBe(true);

    // At 500 ms, Allow announces readiness and a fresh press allows.
    await act(async () => {
      vi.advanceTimersByTime(1);
    });
    expect(cardEl.hasAttribute("data-answers-wait")).toBe(false);
    expect(live?.textContent).toBe(readyAnnouncement);
    await act(async () => {
      once?.dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
      once?.dispatchEvent(
        Object.assign(new window.Event("click", { bubbles: true }), { detail: 1 }),
      );
    });
    expect(answered).toEqual(["once"]);
  });

  // protects=offered-options cards (Antigravity/Goose/OpenCode) show Show the rest in Allow's place, hide lasting option scope/warning lines while unread, move keyboard focus to the command box without scrolling (never to Allow), and hold Allow for 500 ms; fails_when=focus moves to Allow, scrollIntoView fires, or offered-options cards lack Show the rest
  test("offered-options card (Antigravity) focuses command box without scrolling on keyboard press and hides lasting scope lines until read", async () => {
    let active: Element | null = null;
    let scrolledIntoView = 0;
    const originalFocus = window.HTMLElement.prototype.focus;
    const originalScrollIntoView = window.Element.prototype.scrollIntoView;
    Object.defineProperty(document, "activeElement", {
      configurable: true,
      get: () => active,
    });
    window.HTMLElement.prototype.focus = function (this: HTMLElement) {
      active = this;
      this.dispatchEvent(new window.Event("focusin", { bubbles: true }));
    };
    window.Element.prototype.scrollIntoView = () => {
      scrolledIntoView += 1;
    };
    try {
      const { cardEl, shownEl, actionsEl } = await mountOverflowingCommand(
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

      // Wait for the initial answers wait, then focus Show the rest and press by keyboard.
      await act(async () => {
        vi.advanceTimersByTime(ANSWERS_WAIT_MS);
      });
      scrolledIntoView = 0;
      await act(async () => {
        showRest?.focus();
        showRest?.dispatchEvent(
          Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), {
            key: "Enter",
            repeat: false,
          }),
        );
        showRest?.dispatchEvent(
          Object.assign(new window.Event("click", { bubbles: true }), { detail: 0 }),
        );
        vi.advanceTimersByTime(64);
      });

      expect(actionsEl.hasAttribute("data-unseen")).toBe(false);
      expect(active).toBe(shownEl);
      expect(scrolledIntoView).toBe(0);
      expect(scope?.getAttribute("aria-hidden")).toBeNull();
      expect(cardEl.querySelector('[data-testid="own-ask-allow-ready"]')?.textContent).toBe("");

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
      expect(cardEl.querySelector('[data-testid="own-ask-allow-ready"]')?.textContent).toBe(
        "Allow is now available.",
      );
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
      window.Element.prototype.scrollIntoView = originalScrollIntoView;
      delete (document as unknown as Record<string, unknown>).activeElement;
    }
  });

  // protects=a lasting-only option set (allow_always, or reject_always + allow_always) never makes a lasting answer the first keyboard stop in either the fitted or the plain card; fails_when=toolbar loses tabIndex=0 or a lasting button gets tabIndex=0
  test("lasting-only options keep the neutral toolbar stop on both fitted and plain cards", async () => {
    vi.useFakeTimers();
    const { QuestionCard } = await import("../../src/renderer/src/components/noteAsk/OwnAsk");
    const { PlainAskButtons } = await import(
      "../../src/renderer/src/components/noteAsk/OfferedAskButtons"
    );

    for (const [label, action, options] of [
      [
        "one-line command with allow_always",
        { kind: "command" as const, value: "ls -la" },
        [{ id: "always", label: "Always allow", kind: "allow_always" as const }],
      ],
      [
        "web request with reject_always + allow_always",
        { kind: "web" as const, value: "https://example.com", host: "example.com" },
        [
          { id: "never", label: "Always deny", kind: "reject_always" as const },
          { id: "always", label: "Always allow", kind: "allow_always" as const },
        ],
      ],
    ] as const) {
      const answers = options.map((each) => optionAnswerOf(each.id));
      container = document.createElement("div");
      container.className = "own-ask-scroller";
      Object.defineProperty(container, "clientHeight", { get: () => 500, configurable: true });
      Object.defineProperty(container, "scrollHeight", { get: () => 500, configurable: true });
      Object.defineProperty(container, "clientTop", { get: () => 0, configurable: true });
      container.getBoundingClientRect = () =>
        ({ top: 100, bottom: 600, left: 0, right: 600, width: 600, height: 500 }) as DOMRect;
      document.body.append(container);
      vi.spyOn(document, "createRange").mockImplementation(
        () =>
          ({
            setStart() {},
            setEnd() {},
            getClientRects: () =>
              [
                { top: 160, bottom: 180, left: 16, right: 300, width: 284, height: 20 },
              ] as unknown as DOMRectList,
          }) as unknown as Range,
      );
      root = createRoot(container);
      await act(() =>
        root?.render(
          createElement(QuestionCard, {
            question: {
              id: `ask-lasting-only-${label}`,
              action,
              answers,
              options: [...options],
              suggested: [],
              forRequest: [],
            },
            agent: "Antigravity",
            mindId: "mind",
            conversationId: "conv-1",
          }),
        ),
      );
      const cardEl = container.querySelector<HTMLElement>('[data-testid="own-ask-card"]');
      const bodyEl = container.querySelector<HTMLElement>(".own-ask-body");
      const actionsEl = container.querySelector<HTMLElement>(".own-ask-actions");
      const shownEl = container.querySelector<HTMLElement>(".own-ask-shown");
      const valueEl = container.querySelector<HTMLElement>(".own-ask-value");
      const factsEl = container.querySelector<HTMLElement>('[data-testid="own-ask-facts"]');
      const titleEl = container.querySelector<HTMLElement>(".approval-title");
      for (const el of [cardEl, bodyEl, actionsEl, shownEl, valueEl, factsEl, titleEl]) {
        if (!el) continue;
        Object.defineProperty(el, "clientHeight", { get: () => 40, configurable: true });
        Object.defineProperty(el, "scrollHeight", { get: () => 40, configurable: true });
        el.getBoundingClientRect = () =>
          ({ top: 150, bottom: 190, left: 16, right: 544, width: 528, height: 40 }) as DOMRect;
      }
      if (cardEl) {
        Object.defineProperty(cardEl, "clientHeight", { get: () => 220, configurable: true });
        cardEl.getBoundingClientRect = () =>
          ({ top: 108, bottom: 328, left: 0, right: 560, width: 560, height: 220 }) as DOMRect;
      }
      if (bodyEl) {
        Object.defineProperty(bodyEl, "clientHeight", { get: () => 160, configurable: true });
        Object.defineProperty(bodyEl, "scrollHeight", { get: () => 160, configurable: true });
        bodyEl.getBoundingClientRect = () =>
          ({ top: 108, bottom: 268, left: 0, right: 560, width: 560, height: 160 }) as DOMRect;
      }
      if (actionsEl) {
        actionsEl.getBoundingClientRect = () =>
          ({ top: 268, bottom: 328, left: 0, right: 560, width: 560, height: 60 }) as DOMRect;
      }
      await act(async () => {
        for (const obs of resizeObservers) {
          if (cardEl && obs.targets.has(cardEl)) obs.callback([], {} as ResizeObserver);
        }
        vi.advanceTimersByTime(ANSWERS_WAIT_MS + 64);
      });
      const toolbar = container.querySelector<HTMLElement>('[data-testid="own-ask-answers"]');
      expect(actionsEl?.hasAttribute("data-unseen"), label).toBe(false);
      expect(toolbar?.getAttribute("tabindex"), label).toBe("0");
      for (const option of options) {
        const btn = container.querySelector<HTMLButtonElement>(
          `[data-testid="own-ask-option-${option.id}"]`,
        );
        expect(btn?.getAttribute("tabindex"), `${label}:${option.id}`).toBe("-1");
      }
      await act(async () => {
        toolbar?.dispatchEvent(
          Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), {
            key: "Enter",
          }),
        );
      });
      expect(answered, label).toEqual([]);
      await act(() => root?.unmount());
      root = null;
      container.remove();
      container = null;

      // PlainAskButtons (PlainCard path) keeps the same neutral stop.
      container = document.createElement("div");
      document.body.append(container);
      root = createRoot(container);
      await act(() =>
        root?.render(
          createElement(PlainAskButtons, {
            options: [...options],
            agent: "Antigravity",
            answers,
            read: true,
            waiting: false,
            onAnswer: (choice) => {
              answered.push(choice);
            },
          }),
        ),
      );
      const wrapper = container.firstElementChild as HTMLElement | null;
      expect(wrapper?.getAttribute("tabindex"), `plain:${label}`).toBe("0");
      for (const option of options) {
        const btn = container.querySelector<HTMLButtonElement>(
          `[data-testid="own-ask-option-${option.id}"]`,
        );
        expect(btn?.getAttribute("tabindex"), `plain:${label}:${option.id}`).toBe("-1");
      }
      await act(() => root?.unmount());
      root = null;
      container.remove();
      container = null;
    }
  });

  // protects=scrollCommandToEnd subtracts the 24 px body fade so a 72 px command box in a 108-111 px body (180-183 px card) clears the fade on one press; fails_when=body scroll stops at bare bottom edge leaving the command end inside the fade
  test.each([180, 181, 182, 183])(
    "scrollCommandToEnd clears the body bottom fade in a %d px box",
    async (outerHeight) => {
      const { scrollCommandToEnd } = await import(
        "../../src/renderer/src/components/noteAsk/ShowRestButton"
      );
      const bodyHeight = outerHeight - 72; // 108..111 px
      const body = document.createElement("div");
      const shownBox = document.createElement("div");
      let bodyScroll = 0;
      let boxScroll = 0;
      Object.defineProperty(body, "clientHeight", { get: () => bodyHeight, configurable: true });
      Object.defineProperty(body, "scrollHeight", { get: () => 180, configurable: true });
      Object.defineProperty(body, "clientTop", { get: () => 0, configurable: true });
      Object.defineProperty(body, "scrollTop", {
        get: () => bodyScroll,
        set: (v: number) => {
          bodyScroll = Math.max(0, Math.min(180 - bodyHeight, v));
        },
        configurable: true,
      });
      Object.defineProperty(shownBox, "clientHeight", { get: () => 72, configurable: true });
      Object.defineProperty(shownBox, "scrollHeight", { get: () => 140, configurable: true });
      Object.defineProperty(shownBox, "scrollTop", {
        get: () => boxScroll,
        set: (v: number) => {
          boxScroll = Math.max(0, Math.min(68, v));
        },
        configurable: true,
      });
      body.getBoundingClientRect = () =>
        ({
          top: 0,
          bottom: bodyHeight,
          left: 0,
          right: 560,
          width: 560,
          height: bodyHeight,
        }) as DOMRect;
      // Command box starts at y = 34, so its bottom is 106 (inside 108-111 px body but under the 24 px fade).
      shownBox.getBoundingClientRect = () =>
        ({
          top: 34 - bodyScroll,
          bottom: 106 - bodyScroll,
          left: 16,
          right: 544,
          width: 528,
          height: 72,
        }) as DOMRect;
      body.append(shownBox);

      let afterCalled = 0;
      scrollCommandToEnd(null, body, shownBox, null, () => {
        afterCalled += 1;
      });
      expect(afterCalled).toBe(1);
      expect(boxScroll).toBe(68);
      const bottomAfter = shownBox.getBoundingClientRect().bottom;
      const maxBodyScroll = 180 - bodyHeight;
      const clearBottom = bodyHeight - (bodyScroll < maxBodyScroll - 1 ? 24 : 0);
      expect(bottomAfter).toBeLessThanOrEqual(clearBottom + 0.5);
    },
  );

  // protects=when an offered Allow label is wider than Show the rest, the toolbar slot reserves the wider button's width in both states, and a narrower Allow label keeps Show the rest's width in useStacked so three- and four-option narrow cards never flip between stacked and row on reveal; fails_when=useStacked drops the reserved slot width after Show the rest unmounts
  test.each([
    ["en", "three options", 260],
    ["zh-CN", "four options", 260],
  ] as const)(
    "reserves slot width across reveal without flipping layout (%s, %s)",
    async (language, _desc, toolbarWidth) => {
      const options =
        language === "en"
          ? [
              { id: "deny", label: "Deny", kind: "reject_once" as const },
              { id: "always", label: "Always allow", kind: "allow_always" as const },
              { id: "allow", label: "Allow", kind: "allow_once" as const },
            ]
          : [
              { id: "deny", label: "拒绝", kind: "reject_once" as const },
              { id: "session", label: "本对话内不再询问", kind: "allow_always" as const },
              { id: "always", label: "始终允许", kind: "allow_always" as const },
              { id: "allow", label: "允许", kind: "allow_once" as const },
            ];
      const widths: Record<string, number> = {
        "own-ask-show-rest": 116,
        "own-ask-option-allow": 64,
        "own-ask-option-deny": 60,
        "own-ask-option-always": 100,
        "own-ask-option-session": 120,
      };
      const { cardEl, actionsEl } = await mountOverflowingCommand(
        {
          id: `ask-slot-stable-${language}`,
          action: { kind: "command", value: fourLineCommand },
          answers: options.map((each) => optionAnswerOf(each.id)),
          options,
          suggested: [],
          forRequest: [],
        },
        "Antigravity",
        language,
        widths,
      );
      const toolbar = cardEl.querySelector<HTMLElement>('[data-testid="own-ask-answers"]');
      const showRest = cardEl.querySelector<HTMLButtonElement>('[data-testid="own-ask-show-rest"]');
      const allow = cardEl.querySelector<HTMLButtonElement>('[data-testid="own-ask-option-allow"]');
      if (!toolbar || !showRest || !allow) throw new Error("Buttons missing");
      Object.defineProperty(toolbar, "clientWidth", {
        get: () => toolbarWidth,
        configurable: true,
      });
      const origClone = toolbar.cloneNode.bind(toolbar);
      toolbar.cloneNode = ((deep?: boolean) => {
        const cloned = origClone(deep) as HTMLElement;
        for (const btn of cloned.querySelectorAll<HTMLButtonElement>("button")) {
          const w = widths[btn.getAttribute("data-testid") ?? ""] ?? 80;
          btn.getBoundingClientRect = () =>
            ({ top: 0, bottom: 32, left: 0, right: w, width: w, height: 32 }) as DOMRect;
        }
        return cloned;
      }) as typeof toolbar.cloneNode;

      await act(async () => {
        for (const obs of resizeObservers) {
          if (obs.targets.has(toolbar)) obs.callback([], {} as ResizeObserver);
        }
        vi.advanceTimersByTime(ANSWERS_WAIT_MS);
      });
      const stackedBefore = toolbar.hasAttribute("data-stacked");
      expect(stackedBefore).toBe(true);
      expect(toolbar.style.getPropertyValue("--own-ask-allow-slot")).toBe("116px");

      await act(async () => {
        showRest.dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
        showRest.dispatchEvent(
          Object.assign(new window.Event("click", { bubbles: true }), { detail: 1 }),
        );
        vi.advanceTimersByTime(64);
      });
      expect(actionsEl.hasAttribute("data-unseen")).toBe(false);
      // Narrower Allow (64 px) would fit in 280 px if slot (116 px) were dropped, flipping stacked -> row.
      expect(toolbar.hasAttribute("data-stacked")).toBe(stackedBefore);
    },
  );

  // protects=when an offered Allow label is wider than Show the rest, the toolbar slot reserves the wider button's width in both states so Deny does not shift on reveal; fails_when=--own-ask-allow-slot measures only Show the rest
  test("reserves the wider of Show the rest and Allow on offered-options cards", async () => {
    const { cardEl } = await mountOverflowingCommand(
      {
        id: "ask-wide-allow",
        action: { kind: "command", value: fourLineCommand },
        answers: ["option:deny", "option:allow"],
        options: [
          { id: "deny", label: "Deny", kind: "reject_once" },
          { id: "allow", label: "Allow this shell command once", kind: "allow_once" },
        ],
        suggested: [],
        forRequest: [],
      },
      "OpenCode",
      "en",
    );
    const toolbar = cardEl.querySelector<HTMLElement>('[data-testid="own-ask-answers"]');
    const showRest = cardEl.querySelector<HTMLButtonElement>('[data-testid="own-ask-show-rest"]');
    const allow = cardEl.querySelector<HTMLButtonElement>('[data-testid="own-ask-option-allow"]');
    if (!toolbar || !showRest || !allow) throw new Error("Buttons missing");
    showRest.getBoundingClientRect = () =>
      ({ top: 340, bottom: 372, left: 400, right: 512, width: 112, height: 32 }) as DOMRect;
    allow.getBoundingClientRect = () =>
      ({ top: 340, bottom: 372, left: 320, right: 530, width: 210, height: 32 }) as DOMRect;

    await act(async () => {
      vi.advanceTimersByTime(ANSWERS_WAIT_MS);
    });
    expect(showRest.hasAttribute("data-allow-slot")).toBe(true);
    expect(toolbar.style.getPropertyValue("--own-ask-allow-slot")).toBe("210px");
  });

  // protects=a second or later unlock on the same question (after Allow hides behind Show the rest again) waits the full 500 ms ALLOW_REVEAL_WAIT_MS rather than falling back to 400 ms; fails_when=settledUnseen.revealed stays true after allowShown returns to false
  test("second unlock on the same question waits the full 500 ms again", async () => {
    vi.useFakeTimers();
    const { useAnswersWait } = await import(
      "../../src/renderer/src/components/noteAsk/ShowRestButton"
    );
    const cardEl = document.createElement("div");
    const rowEl = document.createElement("div");
    const btnEl = document.createElement("button");
    rowEl.append(btnEl);
    cardEl.append(rowEl);
    document.body.append(cardEl);
    container = cardEl;

    let latestWaiting = true;
    const cardRef = { current: cardEl };
    const rowRef = { current: rowEl };
    function Harness({ allowShown }: { allowShown: boolean }) {
      latestWaiting = useAnswersWait("ask-rehide", cardRef, rowRef, allowShown, true);
      return null;
    }

    root = createRoot(document.createElement("div"));
    // 1. Initial unseen mount -> wait 400 ms.
    await act(() => root?.render(createElement(Harness, { allowShown: false })));
    await act(() => vi.advanceTimersByTime(ANSWERS_WAIT_MS));
    expect(latestWaiting).toBe(false);

    // 2. First reveal -> holds for full 500 ms.
    await act(() => root?.render(createElement(Harness, { allowShown: true })));
    expect(latestWaiting).toBe(true);
    await act(() => vi.advanceTimersByTime(ALLOW_REVEAL_WAIT_MS - 1));
    expect(latestWaiting).toBe(true);
    await act(() => vi.advanceTimersByTime(1));
    expect(latestWaiting).toBe(false);

    // 3. Re-hidden (Show the rest returns) -> wait clears.
    await act(() => root?.render(createElement(Harness, { allowShown: false })));
    await act(() => vi.advanceTimersByTime(ANSWERS_WAIT_MS));
    expect(latestWaiting).toBe(false);

    // 4. Second reveal on the same question -> must hold for full 500 ms, not 400 ms.
    await act(() => root?.render(createElement(Harness, { allowShown: true })));
    expect(latestWaiting).toBe(true);
    await act(() => vi.advanceTimersByTime(ALLOW_REVEAL_WAIT_MS - 1));
    expect(latestWaiting).toBe(true);
    await act(() => vi.advanceTimersByTime(1));
    expect(latestWaiting).toBe(false);
  });

  // protects=ShowRestButton prevents default on mousedown even after answersWait finishes (so focus stays in the Note's input on mouse click), and moves focus to the command box without scrolling if the button leaves while focused (such as keyboard focus followed by wheel scroll to the end), across fitted card, plain card, and offered options; fails_when=mousedown only prevents default while waiting or wheel-scrolling drops focus to document.body
  test.each([
    ["fitted standard", false, false],
    ["plain standard", true, false],
    ["fitted offered options", false, true],
    ["plain offered options", true, true],
  ] as const)(
    "preserves input focus on mouse press and moves focus to command box on wheel scroll (%s)",
    async (variant, plain, offered) => {
      let active: Element | null = null;
      let scrolledIntoView = 0;
      const originalFocus = window.HTMLElement.prototype.focus;
      const originalScrollIntoView = window.Element.prototype.scrollIntoView;
      Object.defineProperty(document, "activeElement", {
        configurable: true,
        get: () => active,
      });
      window.HTMLElement.prototype.focus = function (this: HTMLElement) {
        const previous = active;
        active = this;
        if (previous && previous !== this) {
          previous.dispatchEvent(new window.Event("blur", { bubbles: false }));
        }
        this.dispatchEvent(new window.Event("focus", { bubbles: false }));
        this.dispatchEvent(new window.Event("focusin", { bubbles: true }));
      };
      window.Element.prototype.scrollIntoView = () => {
        scrolledIntoView += 1;
      };
      try {
        const makeQuestion = (id: string): NoteQuestion =>
          offered
            ? {
                id,
                action: { kind: "command", value: fourLineCommand },
                answers: ["option:deny", "option:allow"],
                options: [
                  { id: "deny", label: "Deny", kind: "reject_once" },
                  { id: "allow", label: "Allow", kind: "allow_once" },
                ],
                suggested: [],
                forRequest: [],
              }
            : {
                id,
                action: { kind: "command", value: fourLineCommand },
                answers: ["deny", "once"],
                suggested: [],
                forRequest: [],
              };

        // 1. Mouse press: mousedown prevents default even when waiting is false, so focus stays in an outside input.
        const input = document.createElement("textarea");
        document.body.append(input);
        try {
          const first = await mountOverflowingCommand(
            makeQuestion(`ask-mouse-focus-${variant}`),
            offered ? "Antigravity" : "Claude Code",
            "en",
            undefined,
            { plain },
          );
          expect(first.cardEl.hasAttribute("data-plain")).toBe(plain);
          await act(async () => {
            vi.advanceTimersByTime(ANSWERS_WAIT_MS);
          });
          expect(first.cardEl.hasAttribute("data-answers-wait")).toBe(false);
          const showRest = first.cardEl.querySelector<HTMLButtonElement>(
            '[data-testid="own-ask-show-rest"]',
          );
          expect(showRest).not.toBeNull();
          input.focus();
          expect(active).toBe(input);

          const mousedown = Object.assign(
            new window.Event("mousedown", { bubbles: true, cancelable: true }),
            { detail: 1 },
          );
          await act(async () => {
            showRest?.dispatchEvent(mousedown);
            showRest?.dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
            showRest?.dispatchEvent(
              Object.assign(new window.Event("click", { bubbles: true }), { detail: 1 }),
            );
            vi.advanceTimersByTime(64);
          });
          expect(mousedown.defaultPrevented).toBe(true);
          expect(first.actionsEl.hasAttribute("data-unseen")).toBe(false);
          expect(first.cardEl.querySelector('[data-testid="own-ask-show-rest"]')).toBeNull();
          expect(active).toBe(input);
        } finally {
          input.remove();
        }

        // Unmount before mounting the wheel-scroll card.
        if (root) await act(() => root?.unmount());
        root = null;
        container?.remove();
        container = null;
        resizeObservers.length = 0;

        // 2. Keyboard focus on Show the rest -> user reads command to end by wheel -> focus moves to command box.
        const second = await mountOverflowingCommand(
          makeQuestion(`ask-wheel-focus-${variant}`),
          offered ? "Antigravity" : "Claude Code",
          "en",
          undefined,
          { plain },
        );
        expect(second.cardEl.hasAttribute("data-plain")).toBe(plain);
        await act(async () => {
          vi.advanceTimersByTime(ANSWERS_WAIT_MS);
        });
        const showRest2 = second.cardEl.querySelector<HTMLButtonElement>(
          '[data-testid="own-ask-show-rest"]',
        );
        expect(showRest2).not.toBeNull();
        scrolledIntoView = 0;
        await act(async () => {
          showRest2?.focus();
        });
        expect(active).toBe(showRest2);

        // Simulate wheel scroll to the end; when React removes the focused button, browser focus drops to body.
        await act(async () => {
          second.shownEl.scrollTop = 80;
          second.shownEl.dispatchEvent(new window.Event("scroll", { bubbles: false }));
          vi.advanceTimersByTime(64);
        });
        expect(second.actionsEl.hasAttribute("data-unseen")).toBe(false);
        expect(second.cardEl.querySelector('[data-testid="own-ask-show-rest"]')).toBeNull();
        expect(active).toBe(second.shownEl);
        expect(scrolledIntoView).toBe(0);
      } finally {
        window.HTMLElement.prototype.focus = originalFocus;
        window.Element.prototype.scrollIntoView = originalScrollIntoView;
        delete (document as unknown as Record<string, unknown>).activeElement;
      }
    },
  );

  // protects=a slower double click (300, 420, or 480 ms after the next card is drawn) or triple click whose first press was not on Show the rest never scrolls the next command unseen, across fitted card, plain card, and offered options; fails_when=Show the rest lacks the firstPress check and triggers at 420 or 480 ms past the 400 ms wait
  test.each([
    ["fitted standard", false, false],
    ["plain standard", true, false],
    ["fitted offered options", false, true],
    ["plain offered options", true, true],
  ] as const)(
    "blocks repeat clicks at 300, 420, and 480 ms and triple clicks on Show the rest (%s)",
    async (variant, plain, offered) => {
      const makeQuestion = (id: string): NoteQuestion =>
        offered
          ? {
              id,
              action: { kind: "command", value: fourLineCommand },
              answers: ["option:deny", "option:allow"],
              options: [
                { id: "deny", label: "Deny", kind: "reject_once" },
                { id: "allow", label: "Allow", kind: "allow_once" },
              ],
              suggested: [],
              forRequest: [],
            }
          : {
              id,
              action: { kind: "command", value: fourLineCommand },
              answers: ["deny", "once"],
              suggested: [],
              forRequest: [],
            };

      const outside = document.createElement("button");
      document.body.append(outside);
      try {
        // Test each repeat-click delay (300 ms, 420 ms, 480 ms) plus triple click (detail: 3).
        for (const [label, delayMs, detail] of [
          ["300ms-dbl", 300, 2],
          ["420ms-dbl", 420, 2],
          ["480ms-dbl", 480, 2],
          ["480ms-triple", 480, 3],
        ] as const) {
          // Simulate the first press (detail: 1) landing on the previous card's Allow button before the next card mounts.
          outside.dispatchEvent(
            Object.assign(new window.Event("mousedown", { bubbles: true, cancelable: true }), {
              detail: 1,
            }),
          );
          const mounted = await mountOverflowingCommand(
            makeQuestion(`ask-repeat-${variant}-${label}`),
            offered ? "Antigravity" : "Claude Code",
            "en",
            undefined,
            { plain },
          );
          expect(mounted.cardEl.hasAttribute("data-plain")).toBe(plain);
          const showRest = mounted.cardEl.querySelector<HTMLButtonElement>(
            '[data-testid="own-ask-show-rest"]',
          );
          expect(showRest, label).not.toBeNull();

          // mountOverflowingCommand already advanced 64 ms; advance the remainder to delayMs since draw.
          await act(async () => {
            vi.advanceTimersByTime(Math.max(0, delayMs - 64));
          });
          if (delayMs >= ANSWERS_WAIT_MS) {
            expect(mounted.cardEl.hasAttribute("data-answers-wait"), label).toBe(false);
          }

          // The second (or third) press of the multi-click lands on the new card's Show the rest.
          await act(async () => {
            showRest?.dispatchEvent(
              Object.assign(new window.Event("mousedown", { bubbles: true, cancelable: true }), {
                detail,
              }),
            );
            showRest?.dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
            showRest?.dispatchEvent(
              Object.assign(new window.Event("click", { bubbles: true }), { detail }),
            );
            vi.advanceTimersByTime(64);
          });
          expect(mounted.getScroll(), label).toBe(0);
          expect(mounted.actionsEl.hasAttribute("data-unseen"), label).toBe(true);
          expect(
            mounted.cardEl.querySelector('[data-testid="own-ask-show-rest"]'),
            label,
          ).not.toBeNull();

          // A fresh single click (detail: 1) after the 400 ms wait still works as expected.
          await act(async () => {
            vi.advanceTimersByTime(ANSWERS_WAIT_MS);
          });
          await act(async () => {
            showRest?.dispatchEvent(
              Object.assign(new window.Event("mousedown", { bubbles: true, cancelable: true }), {
                detail: 1,
              }),
            );
            showRest?.dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
            showRest?.dispatchEvent(
              Object.assign(new window.Event("click", { bubbles: true }), { detail: 1 }),
            );
          });
          await act(async () => {
            vi.advanceTimersByTime(64);
          });
          expect(mounted.getScroll(), `${label}-fresh`).toBe(80);
          expect(mounted.actionsEl.hasAttribute("data-unseen"), `${label}-fresh`).toBe(false);

          if (root) await act(() => root?.unmount());
          root = null;
          container?.remove();
          container = null;
          resizeObservers.length = 0;
          vi.restoreAllMocks();
        }
      } finally {
        outside.remove();
      }
    },
  );

  // protects=AllowReadyAnnouncement speaks once per command and stays steady across later window/card resizes instead of clearing and re-announcing; fails_when=waiting flipping true->false on resize clears and re-inserts the live region text
  test("announces Allow ready once per command and does not re-announce after resize", async () => {
    const { cardEl, actionsEl } = await mountOverflowingCommand(
      {
        id: "ask-announce-once",
        action: { kind: "command", value: fourLineCommand },
        answers: ["deny", "once"],
        suggested: [],
        forRequest: [],
      },
      "Claude Code",
      "en",
    );
    await act(async () => {
      vi.advanceTimersByTime(ANSWERS_WAIT_MS);
    });
    const showRest = cardEl.querySelector<HTMLButtonElement>('[data-testid="own-ask-show-rest"]');
    const live = cardEl.querySelector<HTMLElement>('[data-testid="own-ask-allow-ready"]');
    expect(live?.textContent).toBe("");

    await act(async () => {
      showRest?.dispatchEvent(
        Object.assign(new window.Event("mousedown", { bubbles: true, cancelable: true }), {
          detail: 1,
        }),
      );
      showRest?.dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
      showRest?.dispatchEvent(
        Object.assign(new window.Event("click", { bubbles: true }), { detail: 1 }),
      );
      vi.advanceTimersByTime(64);
    });
    expect(actionsEl.hasAttribute("data-unseen")).toBe(false);
    expect(live?.textContent).toBe("");

    await act(async () => {
      vi.advanceTimersByTime(ALLOW_REVEAL_WAIT_MS);
    });
    expect(cardEl.hasAttribute("data-answers-wait")).toBe(false);
    expect(live?.textContent).toBe("Allow once is now available.");

    // Resize the card/window so answersWait re-enters waiting -> live text must NOT clear or change.
    const seenTexts: string[] = [];
    const observer = new window.MutationObserver(() => {
      seenTexts.push(live?.textContent ?? "");
    });
    if (live) observer.observe(live, { childList: true, characterData: true, subtree: true });
    try {
      Object.defineProperty(cardEl, "offsetWidth", { get: () => 520, configurable: true });
      cardEl.getBoundingClientRect = () =>
        ({ top: 120, bottom: 396, left: 0, right: 520, width: 520, height: 276 }) as DOMRect;
      await act(async () => {
        for (const obs of resizeObservers) {
          if (obs.targets.has(cardEl)) obs.callback([], {} as ResizeObserver);
        }
        window.dispatchEvent(new window.Event("resize"));
      });
      expect(cardEl.hasAttribute("data-answers-wait")).toBe(true);
      expect(live?.textContent).toBe("Allow once is now available.");

      await act(async () => {
        vi.advanceTimersByTime(ALLOW_REVEAL_WAIT_MS);
      });
      expect(cardEl.hasAttribute("data-answers-wait")).toBe(false);
      expect(live?.textContent).toBe("Allow once is now available.");
      expect(seenTexts).toEqual([]);
    } finally {
      observer.disconnect();
    }
  });
});
