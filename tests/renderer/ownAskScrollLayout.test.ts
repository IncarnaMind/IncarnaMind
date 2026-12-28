import { DOMParser } from "linkedom";
import { act, type ComponentType, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import type { NoteAction, NoteQuestion } from "../../src/core/api";
import {
  ALLOW_REVEAL_WAIT_MS,
  ANSWERS_WAIT_MS,
} from "../../src/renderer/src/components/noteAsk/answersWait";
import {
  bodyTextLines,
  floorPx,
  planBodyLayout,
  sentenceLinesInBody,
  targetSpanInBody,
  upwardRoomOf,
  verticalBorderOf,
} from "../../src/renderer/src/components/noteAsk/ownAskBodyLayout";
import {
  hasMoreBelow,
  isAtScrollEnd,
  overflowsVertically,
  scrollEndSlack,
} from "../../src/renderer/src/components/noteAsk/scrollEnd";

/*
 * Scrolling a capped ask card never re-plans layout or re-arms the 400 ms answers wait (#3942):
 * text-line measurements are independent of scrollTop so fractional-zoom subpixel snapping never
 * jitters bodyMax, while a real resize still re-arms the wait.
 */

let root: ReturnType<typeof createRoot> | null = null;
let container: HTMLElement | null = null;
const answered: string[] = [];
const resizeObservers: { callback: ResizeObserverCallback; targets: Set<Element> }[] = [];

const snapAt = (value: number, zoom: number) => Math.round(value * zoom) / zoom;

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
  Object.assign(window, { incarnamind: bridge, incarnamindFiles: bridge, innerHeight: 600 });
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
    getComputedStyle: (el: Element) => {
      const classes = el.classList;
      return {
        overflowX: "visible",
        overflowY:
          classes.contains("own-ask-scroller") || classes.contains("own-ask-body")
            ? "auto"
            : "visible",
        paddingTop: "8px",
        paddingBottom: "8px",
        lineHeight: "20px",
        rowGap: "4px",
        maskImage: "none",
        maxHeight: "none",
      };
    },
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
});

function buildBodyWithZoomSnapping(zoom: number, lineTops: readonly number[]) {
  const body = document.createElement("div");
  body.className = "own-ask-body";
  const head = document.createElement("div");
  head.className = "approval-head";
  const title = document.createElement("p");
  title.className = "approval-title";
  title.textContent = "Claude Code wants to run the skill report";
  head.append(title);
  body.append(head);

  const linesEl = document.createElement("div");
  const textNodes: Node[] = [];
  for (let i = 0; i < lineTops.length; i++) {
    const p = document.createElement("p");
    p.textContent = `Line${i}`;
    linesEl.append(p);
    if (p.firstChild) textNodes.push(p.firstChild);
  }
  body.append(linesEl);

  const bodyTop = 100;
  const lineHeight = 20;
  let scrollTopValue = 0;
  Object.defineProperty(body, "scrollTop", {
    get: () => scrollTopValue,
    set: (v: number) => {
      scrollTopValue = v;
    },
    configurable: true,
  });
  Object.defineProperty(body, "scrollHeight", { get: () => 260, configurable: true });
  Object.defineProperty(body, "clientHeight", { get: () => 115, configurable: true });
  Object.defineProperty(body, "clientTop", { get: () => 0, configurable: true });
  body.getBoundingClientRect = () =>
    ({
      top: snapAt(bodyTop, zoom),
      bottom: snapAt(bodyTop + 115, zoom),
      left: 0,
      right: 320,
      width: 320,
      height: 115,
    }) as DOMRect;

  const topByNode = new Map<Node, number>();
  if (title.firstChild) topByNode.set(title.firstChild, 12);
  for (let i = 0; i < textNodes.length; i++) {
    const node = textNodes[i];
    const top = lineTops[i];
    if (node && top !== undefined) topByNode.set(node, top);
  }

  vi.spyOn(document, "createRange").mockImplementation(() => {
    let active: Node | null = null;
    return {
      setStart(node: Node) {
        active = node;
      },
      setEnd() {},
      getClientRects() {
        const y = active ? (topByNode.get(active) ?? 0) : 0;
        // Mirrors Chromium's device-pixel snapping of scrolled text against float scrollTop.
        const top = snapAt(bodyTop + y - scrollTopValue, zoom);
        const bottom = snapAt(bodyTop + y + lineHeight - scrollTopValue, zoom);
        return [
          { top, bottom, left: 0, right: 200, width: 200, height: bottom - top },
        ] as unknown as DOMRectList;
      },
    } as unknown as Range;
  });

  return { body, getScrollTop: () => scrollTopValue };
}

describe("OwnAsk scroll-independent body layout (#3942)", () => {
  // protects=bodyTextLines, sentenceLinesInBody, targetSpanInBody, and planBodyLayout produce identical bodyMax and landingScroll whether body is scrolled at fractional zoom or at top, and restore scrollTop unchanged; fails_when=subpixel scrollTop rounding jitters bodyMax by 1 px
  test.each([
    [1, [36, 60, 86, 110, 134, 158]],
    [1.25, [36, 60, 86, 110, 134, 158]],
    [1.5, [36, 60, 86, 110, 134, 158]],
    [1.75, [36, 60, 86, 110, 134, 158]],
  ])("plans identically at %sx zoom regardless of fractional scrollTop", (zoom, lineTops) => {
    const { body, getScrollTop } = buildBodyWithZoomSnapping(zoom, lineTops);
    const maxBody = 115;

    body.scrollTop = 0;
    const atTopLines = bodyTextLines(body);
    const atTopSentence = sentenceLinesInBody(body, null);
    const atTopPlan = planBodyLayout(body, maxBody, false, null, atTopSentence, atTopLines);
    expect(atTopPlan.bodyMax).toBe(110);

    for (const scroll of [
      3.3333332538604736, 8.666666984558105, 16.66666603088379, 26, 35.33333206176758,
      44.66666793823242,
    ]) {
      body.scrollTop = scroll;
      const lines = bodyTextLines(body);
      const sentence = sentenceLinesInBody(body, null);
      const plan = planBodyLayout(body, maxBody, false, null, sentence, lines);
      expect(plan).toEqual(atTopPlan);
      expect(getScrollTop()).toBe(scroll);
    }

    const shown = document.createElement("div");
    shown.className = "own-ask-shown";
    let shownScroll = 0;
    Object.defineProperty(shown, "scrollTop", {
      get: () => shownScroll,
      set: (v: number) => {
        shownScroll = v;
      },
      configurable: true,
    });
    Object.defineProperty(shown, "scrollHeight", { get: () => 200, configurable: true });
    Object.defineProperty(shown, "clientHeight", { get: () => 80, configurable: true });
    Object.defineProperty(shown, "clientTop", { get: () => 0, configurable: true });
    shown.getBoundingClientRect = () =>
      ({
        top: snapAt(140 - getScrollTop(), zoom),
        bottom: snapAt(220 - getScrollTop(), zoom),
        left: 0,
        right: 300,
        width: 300,
        height: 80,
      }) as DOMRect;
    body.append(shown);

    body.scrollTop = 0;
    shown.scrollTop = 0;
    const targetAtTop = targetSpanInBody(body, shown, null, false);
    body.scrollTop = 16.66666603088379;
    shown.scrollTop = 42.5;
    const targetScrolled = targetSpanInBody(body, shown, null, false);
    expect(targetScrolled).toEqual(targetAtTop);
    expect(getScrollTop()).toBe(16.66666603088379);
    expect(shownScroll).toBe(42.5);
  });

  // protects=scrolling a capped QuestionCard body never changes bodyMax or re-arms data-answers-wait, so both click and Enter on Deny answer during and just after scrolling at 100%, 125%, and 150% zoom, while a genuine resize still re-arms the 400 ms wait; fails_when=scroll re-plans layout or re-arms data-answers-wait and swallows click/Enter
  test.each([1, 1.25, 1.5])(
    "click and Enter during and after scroll answer immediately at %sx zoom while resize still waits 400 ms",
    async (zoom) => {
      vi.useFakeTimers();
      vi.stubGlobal("devicePixelRatio", zoom);
      container = document.createElement("div");
      container.className = "own-ask-scroller";
      Object.defineProperty(container, "clientHeight", { get: () => 189, configurable: true });
      Object.defineProperty(container, "scrollHeight", { get: () => 189, configurable: true });
      Object.defineProperty(container, "clientTop", { get: () => 0, configurable: true });
      container.getBoundingClientRect = () =>
        ({ top: 100, bottom: 289, left: 0, right: 400, width: 400, height: 189 }) as DOMRect;
      document.body.append(container);

      const path = "../../src/renderer/src/components/noteAsk/OwnAsk.tsx";
      const { QuestionCard }: { QuestionCard: ComponentType<Record<string, unknown>> } =
        await import(path);
      const action: NoteAction = {
        kind: "skill",
        value: "report",
        content: "Line 1\nLine 2\nLine 3\nLine 4\nLine 5\nLine 6",
      };

      const mountCard = async (id: string) => {
        if (root) await act(() => root?.unmount());
        let bodyScroll = 0;
        vi.spyOn(document, "createRange").mockImplementation(() => {
          let active: Node | null = null;
          return {
            setStart(node: Node) {
              active = node;
            },
            setEnd() {},
            getClientRects() {
              const parent = active?.parentElement ?? null;
              const inTitle = parent?.closest(".approval-title") !== null;
              const y = inTitle ? 12 : 110;
              const top = snapAt(108 + y - bodyScroll, zoom);
              const bottom = snapAt(108 + y + 20 - bodyScroll, zoom);
              return [
                { top, bottom, left: 0, right: 200, width: 200, height: bottom - top },
              ] as unknown as DOMRectList;
            },
          } as unknown as Range;
        });
        root = createRoot(container as HTMLElement);
        const question: NoteQuestion = {
          id,
          action,
          answers: ["deny", "once"],
          suggested: [],
          forRequest: [],
        };
        await act(() =>
          root?.render(
            createElement(QuestionCard, {
              question,
              agent: "Claude Code",
              mindId: "mind",
              conversationId: "conv-1",
            }),
          ),
        );
        const cardEl = container?.querySelector<HTMLElement>('[data-testid="own-ask-card"]');
        const bodyEl = container?.querySelector<HTMLElement>(".own-ask-body");
        const actionsEl = container?.querySelector<HTMLElement>(".own-ask-actions");
        const denyEl = container?.querySelector<HTMLElement>('[data-testid="own-ask-deny"]');
        if (!cardEl || !bodyEl || !actionsEl || !denyEl) throw new Error("Card elements missing");
        expect(cardEl.hasAttribute("data-plain")).toBe(false);

        let cardWidth = 380;
        const bodyCap = () => Number.parseFloat(bodyEl.style.maxHeight) || 115;
        Object.defineProperty(bodyEl, "scrollTop", {
          get: () => bodyScroll,
          set: (v: number) => {
            bodyScroll = v;
          },
          configurable: true,
        });
        Object.defineProperty(bodyEl, "scrollHeight", { get: () => 260, configurable: true });
        Object.defineProperty(bodyEl, "clientHeight", { get: () => bodyCap(), configurable: true });
        Object.defineProperty(bodyEl, "clientTop", { get: () => 0, configurable: true });
        Object.defineProperty(cardEl, "offsetWidth", { get: () => cardWidth, configurable: true });
        Object.defineProperty(cardEl, "offsetHeight", {
          get: () => bodyCap() + 56,
          configurable: true,
        });
        Object.defineProperty(cardEl, "clientHeight", {
          get: () => bodyCap() + 54,
          configurable: true,
        });
        Object.defineProperty(denyEl, "offsetTop", {
          get: () => bodyCap() + 12,
          configurable: true,
        });
        Object.defineProperty(denyEl, "offsetWidth", { get: () => 64, configurable: true });
        Object.defineProperty(denyEl, "offsetHeight", { get: () => 32, configurable: true });
        bodyEl.getBoundingClientRect = () =>
          ({
            top: 108,
            bottom: 108 + bodyCap(),
            left: 0,
            right: cardWidth,
            width: cardWidth,
            height: bodyCap(),
          }) as DOMRect;
        actionsEl.getBoundingClientRect = () =>
          ({
            top: 108 + bodyCap(),
            bottom: 164 + bodyCap(),
            left: 0,
            right: cardWidth,
            width: cardWidth,
            height: 56,
          }) as DOMRect;
        cardEl.getBoundingClientRect = () =>
          ({
            top: 108,
            bottom: 164 + bodyCap(),
            left: 0,
            right: cardWidth,
            width: cardWidth,
            height: bodyCap() + 56,
          }) as DOMRect;
        denyEl.getBoundingClientRect = () =>
          ({
            top: 120 + bodyCap(),
            bottom: 152 + bodyCap(),
            left: 16,
            right: 80,
            width: 64,
            height: 32,
          }) as DOMRect;

        // Trigger initial layout measurement and let the 400 ms wait clear.
        await act(async () => {
          for (const obs of resizeObservers) {
            if (obs.targets.has(cardEl)) obs.callback([], {} as ResizeObserver);
          }
        });
        await act(async () => {
          vi.advanceTimersByTime(ANSWERS_WAIT_MS);
        });
        expect(cardEl.hasAttribute("data-answers-wait")).toBe(false);
        return {
          cardEl,
          bodyEl,
          denyEl,
          setWidth: (w: number) => {
            cardWidth = w;
          },
          scrollTo: async (top: number) => {
            bodyEl.scrollTop = top;
            await act(async () => {
              bodyEl.dispatchEvent(new window.Event("scroll", { bubbles: false }));
            });
          },
        };
      };

      // 1. Click during fractional scroll answers immediately.
      const c1 = await mountCard(`ask-click-${zoom}`);
      const maxBefore = c1.bodyEl.style.maxHeight;
      expect(maxBefore).toBe("110px");
      for (const top of [35.33333206176758, 16.66666603088379, 8.666666984558105]) {
        await c1.scrollTo(top);
        expect(c1.bodyEl.style.maxHeight).toBe(maxBefore);
        expect(c1.cardEl.hasAttribute("data-answers-wait")).toBe(false);
      }
      await act(async () => {
        c1.denyEl.dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
        c1.denyEl.dispatchEvent(
          Object.assign(new window.Event("click", { bubbles: true }), { detail: 1 }),
        );
      });
      expect(answered).toEqual(["deny"]);

      // 2. Enter on Deny just after scroll answers immediately.
      answered.length = 0;
      const c2 = await mountCard(`ask-key-${zoom}`);
      await c2.scrollTo(16.66666603088379);
      await c2.scrollTo(0);
      expect(c2.cardEl.hasAttribute("data-answers-wait")).toBe(false);
      await act(async () => {
        c2.denyEl.dispatchEvent(
          Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), {
            key: "Enter",
            repeat: false,
          }),
        );
        c2.denyEl.dispatchEvent(
          Object.assign(new window.Event("click", { bubbles: true }), { detail: 0 }),
        );
      });
      expect(answered).toEqual(["deny"]);

      // 3. A genuine resize STILL re-arms the 400 ms answers wait.
      answered.length = 0;
      const c3 = await mountCard(`ask-resize-${zoom}`);
      c3.setWidth(320);
      await act(async () => {
        for (const obs of resizeObservers) {
          if (obs.targets.has(c3.cardEl)) obs.callback([], {} as ResizeObserver);
        }
      });
      expect(c3.cardEl.hasAttribute("data-answers-wait")).toBe(true);
      await act(async () => {
        c3.denyEl.dispatchEvent(
          Object.assign(new window.Event("click", { bubbles: true }), { detail: 1 }),
        );
      });
      expect(answered).toEqual([]);
      await act(async () => {
        vi.advanceTimersByTime(ANSWERS_WAIT_MS);
      });
      expect(c3.cardEl.hasAttribute("data-answers-wait")).toBe(false);
    },
  );

  // protects=a capped command card matches main's visibility when scrolled so the command is out of sight and back at 100%, 125%, and 150% zoom (hidden before read, kept drawn after read with no layout re-plan or wait re-arm); fails_when=scroll re-plans layout, re-arms data-answers-wait, or disagrees with main's visibility
  test.each([1, 1.25, 1.5])(
    "capped command card scrolled out of sight and back matches main before and after read at %sx zoom",
    async (zoom) => {
      vi.useFakeTimers();
      vi.stubGlobal("devicePixelRatio", zoom);
      container = document.createElement("div");
      container.className = "own-ask-scroller";
      Object.defineProperty(container, "clientHeight", { get: () => 220, configurable: true });
      Object.defineProperty(container, "scrollHeight", { get: () => 220, configurable: true });
      Object.defineProperty(container, "clientTop", { get: () => 0, configurable: true });
      container.getBoundingClientRect = () =>
        ({ top: 100, bottom: 320, left: 0, right: 400, width: 400, height: 220 }) as DOMRect;
      document.body.append(container);

      const path = "../../src/renderer/src/components/noteAsk/OwnAsk.tsx";
      const { QuestionCard }: { QuestionCard: ComponentType<Record<string, unknown>> } =
        await import(path);

      const flushRaf = async () => {
        await act(async () => {
          vi.advanceTimersByTime(32);
        });
      };

      const action: NoteAction = {
        kind: "command",
        value: "echo hello",
        description: "Print a greeting line",
        folder: "/workspace/harbour",
      };

      let bodyScroll = 0;
      let bodyCapVal = 140;
      vi.spyOn(document, "createRange").mockImplementation(() => {
        let active: Node | null = null;
        return {
          setStart(node: Node) {
            active = node;
          },
          setEnd() {},
          getClientRects() {
            const parent = active?.parentElement ?? null;
            const inValue = parent?.closest(".own-ask-value") !== null;
            const y = inValue ? 48 : 12;
            const top = snapAt(108 + y - bodyScroll, zoom);
            const bottom = snapAt(108 + y + 20 - bodyScroll, zoom);
            return [
              { top, bottom, left: 0, right: 200, width: 200, height: bottom - top },
            ] as unknown as DOMRectList;
          },
        } as unknown as Range;
      });

      root = createRoot(container);
      await act(() =>
        root?.render(
          createElement(QuestionCard, {
            question: {
              id: `ask-cmd-${zoom}`,
              action,
              answers: ["deny", "once"],
              suggested: [],
              forRequest: [],
            },
            agent: "Claude Code",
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
      expect(cardEl.hasAttribute("data-plain")).toBe(false);

      const bodyCap = () => Number.parseFloat(bodyEl.style.maxHeight) || bodyCapVal;
      Object.defineProperty(bodyEl, "scrollTop", {
        get: () => bodyScroll,
        set: (v: number) => {
          bodyScroll = v;
        },
        configurable: true,
      });
      Object.defineProperty(bodyEl, "scrollHeight", { get: () => 260, configurable: true });
      Object.defineProperty(bodyEl, "clientHeight", { get: () => bodyCap(), configurable: true });
      Object.defineProperty(bodyEl, "clientTop", { get: () => 0, configurable: true });
      Object.defineProperty(shownEl, "scrollTop", {
        get: () => 0,
        set: () => {},
        configurable: true,
      });
      Object.defineProperty(shownEl, "scrollHeight", { get: () => 36, configurable: true });
      Object.defineProperty(shownEl, "clientHeight", { get: () => 36, configurable: true });
      Object.defineProperty(shownEl, "clientTop", { get: () => 0, configurable: true });
      Object.defineProperty(cardEl, "offsetWidth", { get: () => 380, configurable: true });
      Object.defineProperty(cardEl, "offsetHeight", {
        get: () => bodyCap() + 56,
        configurable: true,
      });
      Object.defineProperty(cardEl, "clientHeight", {
        get: () => bodyCap() + 54,
        configurable: true,
      });
      bodyEl.getBoundingClientRect = () =>
        ({
          top: 108,
          bottom: 108 + bodyCap(),
          left: 0,
          right: 380,
          width: 380,
          height: bodyCap(),
        }) as DOMRect;
      shownEl.getBoundingClientRect = () =>
        ({
          top: 108 + 42 - bodyScroll,
          bottom: 108 + 78 - bodyScroll,
          left: 16,
          right: 364,
          width: 348,
          height: 36,
        }) as DOMRect;
      valueEl.getBoundingClientRect = () =>
        ({
          top: 108 + 48 - bodyScroll,
          bottom: 108 + 68 - bodyScroll,
          left: 16,
          right: 364,
          width: 348,
          height: 20,
        }) as DOMRect;
      actionsEl.getBoundingClientRect = () =>
        ({
          top: 108 + bodyCap(),
          bottom: 164 + bodyCap(),
          left: 0,
          right: 380,
          width: 380,
          height: 56,
        }) as DOMRect;
      cardEl.getBoundingClientRect = () =>
        ({
          top: 108,
          bottom: 164 + bodyCap(),
          left: 0,
          right: 380,
          width: 380,
          height: bodyCap() + 56,
        }) as DOMRect;

      // Trigger layout plan (capped body).
      await act(async () => {
        for (const obs of resizeObservers) {
          if (obs.targets.has(cardEl)) obs.callback([], {} as ResizeObserver);
        }
      });
      const plannedMax = bodyEl.style.maxHeight;
      expect(plannedMax).not.toBe("");
      bodyCapVal = Number.parseFloat(plannedMax);

      // 1. Before read: Allow stays hidden in sight, scrolled out of sight, and scrolled back.
      expect(actionsEl.hasAttribute("data-unseen")).toBe(true);
      bodyEl.scrollTop = 120;
      await act(async () => {
        bodyEl.dispatchEvent(new window.Event("scroll", { bubbles: false }));
      });
      expect(actionsEl.hasAttribute("data-unseen")).toBe(true);
      expect(bodyEl.style.maxHeight).toBe(plannedMax);
      bodyEl.scrollTop = 0;
      await act(async () => {
        bodyEl.dispatchEvent(new window.Event("scroll", { bubbles: false }));
      });
      expect(actionsEl.hasAttribute("data-unseen")).toBe(true);

      // 2. Mark command as read via painted animation frames, then clear the 500 ms reveal wait.
      await flushRaf();
      await flushRaf();
      await act(async () => {
        vi.advanceTimersByTime(ALLOW_REVEAL_WAIT_MS);
      });
      expect(actionsEl.hasAttribute("data-unseen")).toBe(false);
      expect(cardEl.hasAttribute("data-answers-wait")).toBe(false);

      // 3. After read on a capped body: matches main ("Once read, the pinned row stays through any
      // scroll of the upper body") — scrolling the command out of sight and back keeps Allow drawn,
      // never re-plans bodyMax, and never re-arms the 400 ms wait.
      bodyEl.scrollTop = 120;
      await act(async () => {
        bodyEl.dispatchEvent(new window.Event("scroll", { bubbles: false }));
      });
      expect(actionsEl.hasAttribute("data-unseen")).toBe(false);
      expect(bodyEl.style.maxHeight).toBe(plannedMax);
      expect(cardEl.hasAttribute("data-answers-wait")).toBe(false);

      bodyEl.scrollTop = 0;
      await act(async () => {
        bodyEl.dispatchEvent(new window.Event("scroll", { bubbles: false }));
      });
      expect(actionsEl.hasAttribute("data-unseen")).toBe(false);
      expect(bodyEl.style.maxHeight).toBe(plannedMax);
      expect(cardEl.hasAttribute("data-answers-wait")).toBe(false);
    },
  );

  // protects=an uncapped command card hides Allow when the command scrolls out of sight and restores it when scrolled back, matching main without re-planning layout; fails_when=scroll skips seen recomputation on an uncapped card
  test.each([1, 1.25, 1.5])(
    "uncapped command card hides Allow when scrolled out of sight and restores it on return at %sx zoom",
    async (zoom) => {
      vi.useFakeTimers();
      vi.stubGlobal("devicePixelRatio", zoom);
      container = document.createElement("div");
      container.className = "own-ask-scroller";
      let scrollerScroll = 0;
      Object.defineProperty(container, "scrollTop", {
        get: () => scrollerScroll,
        set: (v: number) => {
          scrollerScroll = v;
        },
        configurable: true,
      });
      Object.defineProperty(container, "clientHeight", { get: () => 156, configurable: true });
      Object.defineProperty(container, "scrollHeight", { get: () => 520, configurable: true });
      Object.defineProperty(container, "clientTop", { get: () => 0, configurable: true });
      container.getBoundingClientRect = () =>
        ({ top: 100, bottom: 256, left: 0, right: 400, width: 400, height: 156 }) as DOMRect;
      document.body.append(container);

      const path = "../../src/renderer/src/components/noteAsk/OwnAsk.tsx";
      const { QuestionCard }: { QuestionCard: ComponentType<Record<string, unknown>> } =
        await import(path);

      const flushRaf = async () => {
        await act(async () => {
          vi.advanceTimersByTime(32);
        });
      };

      const action: NoteAction = {
        kind: "command",
        value: "echo hello\necho world",
        description: "Print two greeting lines",
        folder: "/workspace/harbour",
      };

      vi.spyOn(document, "createRange").mockImplementation(() => {
        let active: Node | null = null;
        return {
          setStart(node: Node) {
            active = node;
          },
          setEnd() {},
          getClientRects() {
            const parent = active?.parentElement ?? null;
            const inValue = parent?.closest(".own-ask-value") !== null;
            if (inValue) {
              const isSecond = (active?.textContent ?? "").includes("world");
              const y = isSecond ? 68 : 48;
              const top = snapAt(108 + y - scrollerScroll, zoom);
              const bottom = snapAt(108 + y + 20 - scrollerScroll, zoom);
              return [
                { top, bottom, left: 0, right: 200, width: 200, height: bottom - top },
              ] as unknown as DOMRectList;
            }
            const top = snapAt(108 + 12 - scrollerScroll, zoom);
            const bottom = snapAt(108 + 32 - scrollerScroll, zoom);
            return [
              { top, bottom, left: 0, right: 200, width: 200, height: bottom - top },
            ] as unknown as DOMRectList;
          },
        } as unknown as Range;
      });

      root = createRoot(container);
      await act(() =>
        root?.render(
          createElement(QuestionCard, {
            question: {
              id: `ask-uncapped-${zoom}`,
              action,
              answers: ["deny", "once"],
              suggested: [],
              forRequest: [],
            },
            agent: "Claude Code",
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

      Object.defineProperty(bodyEl, "scrollTop", {
        get: () => 0,
        set: () => {},
        configurable: true,
      });
      Object.defineProperty(bodyEl, "scrollHeight", { get: () => 260, configurable: true });
      Object.defineProperty(bodyEl, "clientHeight", { get: () => 260, configurable: true });
      Object.defineProperty(bodyEl, "clientTop", { get: () => 0, configurable: true });
      Object.defineProperty(shownEl, "scrollTop", {
        get: () => 0,
        set: () => {},
        configurable: true,
      });
      Object.defineProperty(shownEl, "scrollHeight", { get: () => 46, configurable: true });
      Object.defineProperty(shownEl, "clientHeight", { get: () => 46, configurable: true });
      Object.defineProperty(shownEl, "clientTop", { get: () => 0, configurable: true });
      Object.defineProperty(cardEl, "offsetWidth", { get: () => 380, configurable: true });
      Object.defineProperty(cardEl, "offsetHeight", { get: () => 176, configurable: true });
      Object.defineProperty(cardEl, "clientHeight", { get: () => 174, configurable: true });
      bodyEl.getBoundingClientRect = () =>
        ({
          top: 108 - scrollerScroll,
          bottom: 228 - scrollerScroll,
          left: 0,
          right: 380,
          width: 380,
          height: 120,
        }) as DOMRect;
      shownEl.getBoundingClientRect = () =>
        ({
          top: 150 - scrollerScroll,
          bottom: 196 - scrollerScroll,
          left: 16,
          right: 364,
          width: 348,
          height: 46,
        }) as DOMRect;
      valueEl.getBoundingClientRect = () =>
        ({
          top: 156 - scrollerScroll,
          bottom: 196 - scrollerScroll,
          left: 16,
          right: 364,
          width: 348,
          height: 40,
        }) as DOMRect;
      actionsEl.getBoundingClientRect = () =>
        ({
          top: 228 - scrollerScroll,
          bottom: 284 - scrollerScroll,
          left: 0,
          right: 380,
          width: 380,
          height: 56,
        }) as DOMRect;
      cardEl.getBoundingClientRect = () =>
        ({
          top: 108 - scrollerScroll,
          bottom: 284 - scrollerScroll,
          left: 0,
          right: 380,
          width: 380,
          height: 176,
        }) as DOMRect;

      await act(async () => {
        for (const obs of resizeObservers) {
          if (obs.targets.has(cardEl)) obs.callback([], {} as ResizeObserver);
        }
      });
      expect(bodyEl.style.maxHeight).toBe("");

      // Before read: Allow stays hidden.
      expect(actionsEl.hasAttribute("data-unseen")).toBe(true);

      // After read: Allow shows in sight, hides when scrolled out of sight, and returns when scrolled back.
      await flushRaf();
      await flushRaf();
      await act(async () => {
        vi.advanceTimersByTime(ANSWERS_WAIT_MS);
      });
      expect(actionsEl.hasAttribute("data-unseen")).toBe(false);

      scrollerScroll = 140;
      await act(async () => {
        container?.dispatchEvent(new window.Event("scroll", { bubbles: false }));
      });
      expect(actionsEl.hasAttribute("data-unseen")).toBe(true);
      expect(bodyEl.style.maxHeight).toBe("");

      scrollerScroll = 0;
      await act(async () => {
        container?.dispatchEvent(new window.Event("scroll", { bubbles: false }));
      });
      expect(actionsEl.hasAttribute("data-unseen")).toBe(false);
      expect(bodyEl.style.maxHeight).toBe("");
    },
  );

  // protects=fractional-zoom card border and upward room calculations stay invariant across body height changes so resizing back from a taller window produces the same bodyMax (#3942); fails_when=offsetHeight-clientHeight fluctuates by 1 px or upward room depends on scroller.height + drawn.top rounding
  test("verticalBorderOf, upwardRoomOf, and floorPx stay invariant across height changes at 1.5x zoom", () => {
    const card = document.createElement("div");
    let oh = 1731;
    let ch = 1729;
    Object.defineProperty(card, "offsetHeight", { get: () => oh, configurable: true });
    Object.defineProperty(card, "clientHeight", { get: () => ch, configurable: true });
    const origStyle = globalThis.getComputedStyle;
    vi.stubGlobal("getComputedStyle", (el: Element) => {
      if (el === card) {
        return { borderTopWidth: "0.666667px", borderBottomWidth: "0.666667px" };
      }
      if (el.getAttribute("data-probe") === "drawn") {
        return { borderTopWidth: "0.666667px" };
      }
      return origStyle(el);
    });
    try {
      const borderAtFull = verticalBorderOf(card);
      oh = 156;
      ch = 155;
      const borderAtCapped = verticalBorderOf(card);
      expect(borderAtFull).toBeCloseTo(1.333334, 5);
      expect(borderAtCapped).toBe(borderAtFull);

      const note = document.createElement("div");
      const drawn = document.createElement("div");
      drawn.setAttribute("data-probe", "drawn");
      const scroller = document.createElement("div");
      note.getBoundingClientRect = () =>
        ({ top: 44, bottom: 260, left: 0, right: 300, width: 300, height: 216 }) as DOMRect;
      // Short scroller (100px bodyMax) vs tall scroller (111px bodyMax), same fixed bottom edge 234.
      drawn.getBoundingClientRect = () =>
        ({
          top: 54.333333,
          bottom: 349.333333,
          left: 0,
          right: 300,
          width: 300,
          height: 295,
        }) as DOMRect;
      scroller.getBoundingClientRect = () =>
        ({ top: 55, bottom: 234, left: 0, right: 300, width: 300, height: 179 }) as DOMRect;
      const roomWhenShort = upwardRoomOf(note, drawn, scroller);

      drawn.getBoundingClientRect = () =>
        ({
          top: 44.333333,
          bottom: 349.333333,
          left: 0,
          right: 300,
          width: 300,
          height: 305,
        }) as DOMRect;
      scroller.getBoundingClientRect = () =>
        ({ top: 45, bottom: 234, left: 0, right: 300, width: 300, height: 189 }) as DOMRect;
      const roomWhenTall = upwardRoomOf(note, drawn, scroller);
      expect(roomWhenShort).toBe(roomWhenTall);
      expect(floorPx(roomWhenShort)).toBe(189);
      expect(floorPx(167 - 54.666667 - borderAtFull)).toBe(111);
      expect(floorPx(110.6667)).toBe(110);
    } finally {
      vi.stubGlobal("getComputedStyle", origStyle);
    }
  });

  // protects=float32 DOMRect subtraction noise around the 55% sliver threshold (e.g. 10.999996 vs 11.000008 on a 20 px line at 1.5x zoom) never oscillates bodyMax between 100 px and 111 px across layout passes (#3942); fails_when=sliverAt treats 10.999996 < 11.0 as a sliver while 11.000008 is not
  test("planBodyLayout does not oscillate at the 0.55 sliver boundary under float32 DOMRect noise", () => {
    const body = document.createElement("div");
    Object.defineProperty(body, "scrollHeight", { get: () => 1675, configurable: true });
    const sentence = [
      { top: 12, bottom: 32 },
      { top: 34, bottom: 54 },
    ];
    // Simulate exact Linux 1.5x float32 DOMRect subtraction at bTop=55.6666679 vs bTop=66.6666641:
    const topAtTall = Math.fround(155 + 2 / 3) - Math.fround(55 + 2 / 3); // 100.00000381469727
    const topAtShort = Math.fround(166 + 2 / 3) - Math.fround(66 + 2 / 3); // 99.99999237060547
    const linesAtTall = [...sentence, { top: topAtTall, bottom: topAtTall + 20 }];
    const linesAtShort = [...sentence, { top: topAtShort, bottom: topAtShort + 20 }];
    const tallPlan = planBodyLayout(body, 111, false, null, sentence, linesAtTall);
    const shortPlan = planBodyLayout(body, 111, false, null, sentence, linesAtShort);
    expect(tallPlan.bodyMax).toBe(111);
    expect(shortPlan.bodyMax).toBe(111);
  });

  // protects=once tight room drops lasting controls and hands focus from Details to Deny, restoring room never yanks focus back off Deny onto Details (#1741, #3942); fails_when=OwnAsk keeps refocus pointing at Details after handing focus to Deny and steals focus back when Details remounts
  test("keeps focus on Deny after tight room drops Details and room returns (#1741)", async () => {
    const QuestionCard = (
      await import("../../src/renderer/src/components/noteAsk/OwnAsk" as string)
    ).QuestionCard as ComponentType<{
      question: NoteQuestion;
      agent: string;
      mindId: string;
      conversationId: string;
    }>;

    // linkedom does not implement focus()/activeElement tracking natively; wire a minimal tracker.
    let activeEl: Element | null = document.body;
    const origActive = Object.getOwnPropertyDescriptor(document, "activeElement");
    const origFocus = window.HTMLElement.prototype.focus;
    const origMatches = window.Element.prototype.matches;
    const origScrollIntoView = window.Element.prototype.scrollIntoView;
    window.Element.prototype.matches = function (this: Element, selector: string) {
      if (selector === ":focus-visible") return false;
      return origMatches.call(this, selector);
    } as typeof origMatches;
    Object.defineProperty(document, "activeElement", {
      get: () => (activeEl?.isConnected ? activeEl : document.body),
      configurable: true,
    });
    window.HTMLElement.prototype.focus = function (this: HTMLElement) {
      const prev = activeEl;
      if (prev === this) return;
      activeEl = this;
      if (prev && prev !== document.body) {
        prev.dispatchEvent(new window.Event("blur", { bubbles: false }));
        prev.dispatchEvent(new window.Event("focusout", { bubbles: true }));
      }
      this.dispatchEvent(new window.Event("focus", { bubbles: false }));
      this.dispatchEvent(new window.Event("focusin", { bubbles: true }));
    };

    try {
      vi.spyOn(document, "createRange").mockImplementation(
        () =>
          ({
            setStart() {},
            setEnd() {},
            getClientRects: () =>
              [
                { top: 100, bottom: 120, left: 0, right: 200, width: 200, height: 20 },
              ] as unknown as DOMRectList,
          }) as unknown as Range,
      );
      let scrolledIntoView: Element[] = [];
      let scrollByCalls = 0;
      window.Element.prototype.scrollIntoView = function (this: Element) {
        scrolledIntoView.push(this);
      };
      container = document.createElement("div");
      container.className = "own-ask-scroller";
      container.scrollBy = () => {
        scrollByCalls += 1;
      };
      document.body.append(container);
      let roomTop = 40;
      const roomBottom = 600;
      container.getBoundingClientRect = () =>
        ({
          top: roomTop,
          bottom: roomBottom,
          left: 0,
          right: 400,
          width: 400,
          height: roomBottom - roomTop,
        }) as DOMRect;
      Object.defineProperty(container, "clientHeight", {
        get: () => roomBottom - roomTop,
        configurable: true,
      });

      const action: NoteAction = {
        kind: "command",
        value: "python3 late_crossings.py --crossing 07:40 delays-2026.csv > late.md",
        description: "Count the late 07:40 crossings and write them to late.md",
        folder: "/workspace/harbour",
      };
      root = createRoot(container);
      await act(() =>
        root?.render(
          createElement(QuestionCard, {
            question: {
              id: "ask-refocus-deny",
              action,
              answers: ["deny", "request", "suggested", "once"],
              suggested: [
                {
                  kind: "rules",
                  kept: "conversation",
                  rules: [{ kind: "commands", start: "python3 late_crossings.py" }],
                },
                { kind: "mode", kept: "request", mode: "acceptEdits" },
                { kind: "folders", kept: "request", folders: [""] },
              ],
              forRequest: [
                { kind: "mode", kept: "request", mode: "acceptEdits" },
                { kind: "folders", kept: "request", folders: [""] },
              ],
            },
            agent: "Claude Code",
            mindId: "mind",
            conversationId: "conv-1",
          }),
        ),
      );

      const cardEl = container.querySelector<HTMLElement>('[data-testid="own-ask-card"]');
      const bodyEl = container.querySelector<HTMLElement>(".own-ask-body");
      const shownEl = container.querySelector<HTMLElement>(".own-ask-shown");
      const actionsEl = container.querySelector<HTMLElement>(".own-ask-actions");
      if (!cardEl || !bodyEl || !shownEl || !actionsEl) {
        throw new Error("Command card elements missing");
      }
      Object.defineProperty(cardEl, "offsetHeight", { get: () => 220, configurable: true });
      Object.defineProperty(cardEl, "clientHeight", { get: () => 218, configurable: true });
      Object.defineProperty(bodyEl, "scrollHeight", { get: () => 140, configurable: true });
      Object.defineProperty(bodyEl, "clientHeight", { get: () => 140, configurable: true });
      Object.defineProperty(shownEl, "scrollHeight", { get: () => 60, configurable: true });
      Object.defineProperty(shownEl, "clientHeight", { get: () => 60, configurable: true });
      const rectOf = (h: number) =>
        ({
          top: roomBottom - h,
          bottom: roomBottom,
          left: 0,
          right: 400,
          width: 400,
          height: h,
        }) as DOMRect;
      cardEl.getBoundingClientRect = () => rectOf(220);
      bodyEl.getBoundingClientRect = () => rectOf(140);
      actionsEl.getBoundingClientRect = () =>
        ({
          top: roomBottom - 80,
          bottom: roomBottom,
          left: 0,
          right: 400,
          width: 400,
          height: 80,
        }) as DOMRect;

      const triggerResize = async () => {
        await act(async () => {
          for (const entry of resizeObservers) {
            entry.callback([], {} as ResizeObserver);
          }
        });
      };

      await triggerResize();
      const more = container.querySelector<HTMLButtonElement>(
        '[data-testid="own-ask-covers-more"]',
      );
      const deny = container.querySelector<HTMLButtonElement>('[data-testid="own-ask-deny"]');
      expect(more).not.toBeNull();
      expect(deny).not.toBeNull();

      await act(async () => {
        more?.focus();
      });
      expect(document.activeElement).toBe(more);

      // Shrink room so lasting controls (and Details) drop; focus hands off to Deny and brings it into view.
      scrolledIntoView = [];
      scrollByCalls = 0;
      roomTop = 440;
      await triggerResize();
      expect(container.querySelector('[data-testid="own-ask-covers-more"]')).toBeNull();
      expect(document.activeElement).toBe(deny);
      expect(deny ? scrolledIntoView.includes(deny) : false).toBe(true);

      // A further fit/layout pass while Deny holds focus keeps Deny in view instead of scrolling the card back to its top.
      scrolledIntoView = [];
      scrollByCalls = 0;
      roomTop = 430;
      await triggerResize();
      expect(document.activeElement).toBe(deny);
      expect(scrollByCalls).toBe(0);
      expect(deny ? scrolledIntoView.includes(deny) : false).toBe(true);

      // Restore room so Details remounts: focus must stay on Deny, not jump back to Details.
      roomTop = 40;
      await triggerResize();
      expect(container.querySelector('[data-testid="own-ask-covers-more"]')).not.toBeNull();
      expect(document.activeElement).toBe(deny);
    } finally {
      window.Element.prototype.scrollIntoView = origScrollIntoView;
      window.Element.prototype.matches = origMatches;
      window.HTMLElement.prototype.focus = origFocus;
      if (origActive) Object.defineProperty(document, "activeElement", origActive);
      else delete (document as { activeElement?: Element | null }).activeElement;
    }
  });

  // protects=at fractional zoom (125%, 150%) where integer scrollHeight/clientHeight and physical-pixel-clamped scrollTop leave up to 1 + 1/dpr px of rounding gap at the real bottom, OwnAsk clears data-more-below and unlocks Allow once instead of stranding the User at the end; fails_when=a 1.8 px subpixel gap at 125% zoom still reports data-more-below or holds back Allow once, or a real 4 px gap unlocks early
  test("clears data-more-below and unlocks Allow once at a 125% fractional-height scroll end", async () => {
    expect(scrollEndSlack(1)).toBe(1);
    expect(scrollEndSlack(2)).toBe(1);
    expect(scrollEndSlack(1.25)).toBeCloseTo(1.85, 5);
    expect(scrollEndSlack(1.5)).toBeCloseTo(1.7167, 3);

    const origDpr = Object.getOwnPropertyDescriptor(window, "devicePixelRatio");
    Object.defineProperty(window, "devicePixelRatio", { value: 1, configurable: true });
    expect(hasMoreBelow({ scrollHeight: 400, clientHeight: 58, scrollTop: 340 })).toBe(true);
    expect(hasMoreBelow({ scrollHeight: 400, clientHeight: 58, scrollTop: 341 })).toBe(false);
    Object.defineProperty(window, "devicePixelRatio", { value: 1.25, configurable: true });
    vi.useFakeTimers();
    try {
      // Worst-case 125% fractional rounding: real height 200.51 -> 201, client 80.49 -> 80,
      // clamped scrollTop = floor(119.99 * 1.25) / 1.25 = 119.2 (1.8 px short of 201 - 80).
      const atFractionalEnd = { scrollHeight: 201, clientHeight: 80, scrollTop: 119.2 };
      expect(overflowsVertically(atFractionalEnd)).toBe(true);
      expect(hasMoreBelow(atFractionalEnd)).toBe(false);
      expect(isAtScrollEnd(atFractionalEnd)).toBe(true);

      // Still 4 px above the bottom must keep reporting more below.
      const fourPxShort = { scrollHeight: 201, clientHeight: 80, scrollTop: 117 };
      expect(hasMoreBelow(fourPxShort)).toBe(true);
      expect(isAtScrollEnd(fourPxShort)).toBe(false);

      const { QuestionCard } = (await import(
        "../../src/renderer/src/components/noteAsk/OwnAsk" as string
      )) as {
        QuestionCard: ComponentType<{
          question: NoteQuestion;
          agent: string;
          mindId: string;
          conversationId: string | null;
        }>;
      };

      container = document.createElement("div");
      container.className = "own-ask-scroller";
      document.body.appendChild(container);
      Object.defineProperty(container, "clientHeight", { get: () => 400, configurable: true });
      Object.defineProperty(container, "scrollHeight", { get: () => 400, configurable: true });
      container.getBoundingClientRect = () =>
        ({ top: 0, bottom: 400, left: 0, right: 420, width: 420, height: 400 }) as DOMRect;

      let currentScrollTop = 0;
      const createRangeSpy = vi.spyOn(document, "createRange").mockImplementation(() => {
        return {
          setStart() {},
          setEnd() {},
          getClientRects() {
            const top = 148 + (119.2 - currentScrollTop);
            return [
              {
                top,
                bottom: top + 18,
                left: 8,
                right: 120,
                width: 112,
                height: 18,
              },
            ] as unknown as DOMRectList;
          },
        } as unknown as Range;
      });
      try {
        const lines = Array.from({ length: 12 }, (_, i) => `echo line-${i + 1}`).join("\n");
        root = createRoot(container);
        await act(() =>
          root?.render(
            createElement(QuestionCard, {
              question: {
                id: "ask-fractional-end",
                action: {
                  kind: "command",
                  value: lines,
                  description: "Print lines",
                  folder: "/workspace/harbour",
                },
                answers: ["deny", "once"],
                suggested: [],
                forRequest: [],
              },
              agent: "Claude Code",
              mindId: "mind",
              conversationId: "conv-1",
            }),
          ),
        );

        const cardEl = container.querySelector<HTMLElement>('[data-testid="own-ask-card"]');
        const bodyEl = container.querySelector<HTMLElement>(".own-ask-body");
        const frameEl = container.querySelector<HTMLElement>(".own-ask-frame");
        const shownEl = container.querySelector<HTMLElement>(".own-ask-shown");
        const valueEl = container.querySelector<HTMLElement>('[data-testid="own-ask-value"]');
        const actionsEl = container.querySelector<HTMLElement>(".own-ask-actions");
        if (!cardEl || !bodyEl || !frameEl || !shownEl || !valueEl || !actionsEl) {
          throw new Error("Command card elements missing");
        }

        Object.defineProperty(cardEl, "clientHeight", { get: () => 220, configurable: true });
        Object.defineProperty(cardEl, "offsetHeight", { get: () => 222, configurable: true });
        Object.defineProperty(bodyEl, "clientHeight", { get: () => 140, configurable: true });
        Object.defineProperty(bodyEl, "scrollHeight", { get: () => 140, configurable: true });
        Object.defineProperty(shownEl, "clientHeight", { get: () => 80, configurable: true });
        Object.defineProperty(shownEl, "scrollHeight", { get: () => 201, configurable: true });
        Object.defineProperty(shownEl, "scrollTop", {
          get: () => currentScrollTop,
          set: (value: number) => {
            currentScrollTop = Math.min(119.2, Math.max(0, value));
          },
          configurable: true,
        });
        cardEl.getBoundingClientRect = () =>
          ({ top: 40, bottom: 260, left: 0, right: 400, width: 400, height: 220 }) as DOMRect;
        bodyEl.getBoundingClientRect = () =>
          ({ top: 50, bottom: 190, left: 0, right: 400, width: 400, height: 140 }) as DOMRect;
        shownEl.getBoundingClientRect = () =>
          ({ top: 90, bottom: 170, left: 0, right: 380, width: 380, height: 80 }) as DOMRect;
        actionsEl.getBoundingClientRect = () =>
          ({ top: 200, bottom: 250, left: 0, right: 400, width: 400, height: 50 }) as DOMRect;

        await act(async () => {
          for (const entry of resizeObservers) entry.callback([], {} as ResizeObserver);
          vi.advanceTimersByTime(64);
        });
        expect(frameEl.hasAttribute("data-more-below")).toBe(true);
        expect(actionsEl.hasAttribute("data-unseen")).toBe(true);

        // Scroll to 4 px short of the integer end: still more below and still unseen.
        await act(async () => {
          currentScrollTop = 117;
          shownEl.dispatchEvent(new Event("scroll", { bubbles: true }));
          vi.advanceTimersByTime(64);
        });
        expect(frameEl.hasAttribute("data-more-below")).toBe(true);
        expect(actionsEl.hasAttribute("data-unseen")).toBe(true);

        // Scroll to the clamped 125% physical bottom (119.2, 1.8 px short of 201 - 80):
        // data-more-below clears and Allow once unlocks after two painted frames.
        await act(async () => {
          currentScrollTop = 119.2;
          shownEl.dispatchEvent(new Event("scroll", { bubbles: true }));
          vi.advanceTimersByTime(64);
        });
        expect(frameEl.hasAttribute("data-more-below")).toBe(false);
        expect(actionsEl.hasAttribute("data-unseen")).toBe(false);
      } finally {
        createRangeSpy.mockRestore();
      }
    } finally {
      vi.useRealTimers();
      if (origDpr) Object.defineProperty(window, "devicePixelRatio", origDpr);
    }
  });
});
