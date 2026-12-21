import { DOMParser } from "linkedom";
import { act, createElement, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  leavingLayer,
  resetLeavingLayerForTests,
  scheduleWarmLeavingLayer,
  warmLeavingLayer,
} from "../../src/renderer/src/leavingLayer";
import { useExitToward, useFade } from "../../src/renderer/src/motion";
import { usesTwelveHour } from "../../src/shared/dates";

interface FakeSheet {
  cssRules: { cssText: string }[];
  text: string;
  replaceCalls: number;
  replaceSyncCalls: number;
  replace(css: string): Promise<FakeSheet>;
  replaceSync(css: string): void;
}

interface FakeDomOptions {
  /** Optional hook called inside FakeCSSStyleSheet.replace so tests can pause mid-warm-up. */
  onReplace?: (css: string, sheet: FakeSheet) => Promise<void> | void;
}

function installFakeDom(
  initialSheets: { cssRules: { cssText: string }[] }[],
  options: FakeDomOptions = {},
) {
  const createdSheets: FakeSheet[] = [];
  const appended: FakeHost[] = [];

  class FakeCSSStyleSheet implements FakeSheet {
    cssRules: { cssText: string }[] = [];
    text = "";
    replaceCalls = 0;
    replaceSyncCalls = 0;
    constructor() {
      createdSheets.push(this);
    }
    async replace(css: string): Promise<FakeSheet> {
      this.replaceCalls += 1;
      this.text = css;
      await options.onReplace?.(css, this);
      return this;
    }
    replaceSync(css: string): void {
      this.replaceSyncCalls += 1;
      this.text = css;
    }
  }

  interface FakeRoot {
    adoptedStyleSheets: FakeSheet[];
    childElementCount: number;
    children: Element[];
  }
  interface FakeHost {
    isConnected: boolean;
    inert: boolean;
    style: Record<string, string>;
    attrs: Record<string, string>;
    popoverOpen: boolean;
    root: FakeRoot | null;
    setAttribute(k: string, v: string): void;
    attachShadow(): FakeRoot;
    matches(selector: string): boolean;
    showPopover(): void;
    hidePopover(): void;
    remove(): void;
  }

  const sheets = [...initialSheets];
  const fakeDocument = {
    get styleSheets() {
      return sheets;
    },
    body: {
      append(host: FakeHost) {
        host.isConnected = true;
        appended.push(host);
      },
    },
    createElement(): FakeHost {
      const host: FakeHost = {
        isConnected: false,
        inert: false,
        style: {},
        attrs: {},
        popoverOpen: false,
        root: null,
        setAttribute(k: string, v: string) {
          this.attrs[k] = v;
        },
        attachShadow() {
          this.root = { adoptedStyleSheets: [], childElementCount: 0, children: [] };
          return this.root;
        },
        matches(selector: string) {
          return selector === ":popover-open" && this.popoverOpen;
        },
        showPopover() {
          this.popoverOpen = true;
        },
        hidePopover() {
          this.popoverOpen = false;
        },
        remove() {
          this.isConnected = false;
        },
      };
      return host;
    },
  };

  vi.stubGlobal("document", fakeDocument);
  vi.stubGlobal("CSSStyleSheet", FakeCSSStyleSheet);
  return { sheets, createdSheets, appended };
}

afterEach(() => {
  resetLeavingLayerForTests();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("leavingLayer pre-warming and per-sheet caching (#1741, #4824)", () => {
  test("first synchronous leavingLayer call does zero replaceSync and zero cssText reads after idle warm-up", async () => {
    let cssTextReads = 0;
    const makeRule = (text: string) => ({
      get cssText() {
        cssTextReads += 1;
        return text;
      },
    });
    const { createdSheets, appended } = installFakeDom([
      { cssRules: [makeRule(".a { color: red; }"), makeRule(".b { display: flex; }")] },
      { cssRules: [makeRule(".citation-card { padding: 8px; }")] },
    ]);

    await warmLeavingLayer();
    const asyncParses = createdSheets.reduce((s, sh) => s + sh.replaceCalls, 0);
    expect(asyncParses).toBe(2);
    expect(cssTextReads).toBe(3);

    const syncBefore = createdSheets.reduce((s, sh) => s + sh.replaceSyncCalls, 0);
    const readsBefore = cssTextReads;
    const adoptedBefore = appended[0]?.root?.adoptedStyleSheets;

    leavingLayer();
    expect(createdSheets.reduce((s, sh) => s + sh.replaceSyncCalls, 0)).toBe(syncBefore);
    expect(cssTextReads).toBe(readsBefore);
    expect(appended[0]?.root?.adoptedStyleSheets).toBe(adoptedBefore);
    expect(appended[0]?.popoverOpen).toBe(true);
  });

  test("a sheet added while warm-up waits stays on a fading copy after warm-up ends (#4824)", async () => {
    let releaseFirst = () => {};
    const firstStarted = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let resumeFirst = () => {};
    const firstGate = new Promise<void>((resolve) => {
      resumeFirst = resolve;
    });
    let paused = false;

    const { sheets, appended } = installFakeDom(
      [{ cssRules: [{ cssText: ".base { color: black; }" }] }],
      {
        onReplace: async () => {
          if (!paused) {
            paused = true;
            releaseFirst();
            await firstGate;
          }
        },
      },
    );

    const warming = warmLeavingLayer();
    await firstStarted;

    // A new stylesheet arrives and an element leaves while warm-up is still waiting.
    sheets.push({ cssRules: [{ cssText: ".late-viewer { display: grid; }" }] });
    leavingLayer();
    const textsDuringLeave = (appended[0]?.root?.adoptedStyleSheets ?? []).map((sh) => sh.text);
    expect(textsDuringLeave.some((t) => t.includes(".late-viewer"))).toBe(true);

    // Finishing the earlier warm-up must not overwrite adoptedStyleSheets with a stale list.
    resumeFirst();
    await warming;
    const textsAfterWarm = (appended[0]?.root?.adoptedStyleSheets ?? []).map((sh) => sh.text);
    expect(textsAfterWarm.some((t) => t.includes(".late-viewer"))).toBe(true);
    expect(textsAfterWarm.some((t) => t.includes(".base"))).toBe(true);
  });

  test("appending a lazy stylesheet later only parses the new sheet without re-parsing existing ones", async () => {
    let mainReads = 0;
    let lazyReads = 0;
    const { sheets, createdSheets } = installFakeDom([
      {
        cssRules: [
          {
            get cssText() {
              mainReads += 1;
              return ".main { color: black; }";
            },
          },
        ],
      },
    ]);

    await warmLeavingLayer();
    expect(mainReads).toBe(1);

    sheets.push({
      cssRules: [
        {
          get cssText() {
            lazyReads += 1;
            return ".pdf-viewer { width: 100%; }";
          },
        },
      ],
    });

    leavingLayer();
    expect(mainReads).toBe(1);
    expect(lazyReads).toBe(1);
    expect(createdSheets.some((sh) => sh.text.includes(".pdf-viewer"))).toBe(true);
  });

  test("re-parses a cached sheet when a rule is inserted or deleted (#4824)", async () => {
    const rules = [{ cssText: ".one { color: black; }" }];
    const { appended } = installFakeDom([{ cssRules: rules }]);

    await warmLeavingLayer();
    expect(
      (appended[0]?.root?.adoptedStyleSheets ?? []).some((sh) => sh.text.includes(".two")),
    ).toBe(false);

    // Insert a rule into the same sheet object.
    rules.push({ cssText: ".two { color: blue; }" });
    leavingLayer();
    expect(
      (appended[0]?.root?.adoptedStyleSheets ?? []).some((sh) => sh.text.includes(".two")),
    ).toBe(true);

    // Delete the rule from the same sheet object.
    rules.pop();
    leavingLayer();
    expect(
      (appended[0]?.root?.adoptedStyleSheets ?? []).some((sh) => sh.text.includes(".two")),
    ).toBe(false);
    expect(
      (appended[0]?.root?.adoptedStyleSheets ?? []).some((sh) => sh.text.includes(".one")),
    ).toBe(true);
  });

  test("re-parses when a sheet is replaced at the same index with the same rule count (#4824)", async () => {
    const { sheets, appended } = installFakeDom([
      { cssRules: [{ cssText: ".old-theme { color: gray; }" }] },
    ]);

    await warmLeavingLayer();
    expect(
      (appended[0]?.root?.adoptedStyleSheets ?? []).some((sh) => sh.text.includes(".old-theme")),
    ).toBe(true);

    sheets[0] = { cssRules: [{ cssText: ".new-theme { color: navy; }" }] };
    leavingLayer();
    const texts = (appended[0]?.root?.adoptedStyleSheets ?? []).map((sh) => sh.text);
    expect(texts.some((t) => t.includes(".new-theme"))).toBe(true);
    expect(texts.some((t) => t.includes(".old-theme"))).toBe(false);
  });

  test("drops a removed stylesheet without re-parsing the remaining cached sheet (#4824)", async () => {
    let firstReads = 0;
    const { sheets, appended } = installFakeDom([
      {
        cssRules: [
          {
            get cssText() {
              firstReads += 1;
              return ".kept { display: block; }";
            },
          },
        ],
      },
      { cssRules: [{ cssText: ".removed { display: flex; }" }] },
    ]);

    await warmLeavingLayer();
    expect(firstReads).toBe(1);
    expect(
      (appended[0]?.root?.adoptedStyleSheets ?? []).some((sh) => sh.text.includes(".removed")),
    ).toBe(true);

    sheets.pop();
    leavingLayer();
    const texts = (appended[0]?.root?.adoptedStyleSheets ?? []).map((sh) => sh.text);
    expect(texts.some((t) => t.includes(".kept"))).toBe(true);
    expect(texts.some((t) => t.includes(".removed"))).toBe(false);
    expect(firstReads).toBe(1);
  });

  test("warms one stylesheet per idle callback so no single idle task parses all sheets (#4824)", async () => {
    const idleQueue: (() => void)[] = [];
    vi.stubGlobal("requestIdleCallback", (cb: () => void) => {
      idleQueue.push(cb);
      return idleQueue.length;
    });

    const { createdSheets, appended } = installFakeDom([
      { cssRules: [{ cssText: ".s1 { color: red; }" }] },
      { cssRules: [{ cssText: ".s2 { color: green; }" }] },
      { cssRules: [{ cssText: ".s3 { color: blue; }" }] },
    ]);

    const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

    scheduleWarmLeavingLayer();
    expect(idleQueue).toHaveLength(1);
    expect(createdSheets).toHaveLength(0);

    // Idle callback 1 parses only sheet 1, then yields for the next idle callback.
    idleQueue.shift()?.();
    await flush();
    expect(createdSheets.reduce((s, sh) => s + sh.replaceCalls, 0)).toBe(1);
    expect(idleQueue).toHaveLength(1);

    // Idle callback 2 parses only sheet 2, then yields again.
    idleQueue.shift()?.();
    await flush();
    expect(createdSheets.reduce((s, sh) => s + sh.replaceCalls, 0)).toBe(2);
    expect(idleQueue).toHaveLength(1);

    // Idle callback 3 parses sheet 3 and adopts all three sheets plus the override sheet.
    idleQueue.shift()?.();
    await flush();
    expect(createdSheets.reduce((s, sh) => s + sh.replaceCalls, 0)).toBe(3);
    expect(idleQueue).toHaveLength(0);
    expect(appended[0]?.root?.adoptedStyleSheets).toHaveLength(4);
  });

  test("keeps a copy built by an interleaved synchronous leave when warm-up finishes (#4829)", async () => {
    let releaseFirst = () => {};
    const firstStarted = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let resumeFirst = () => {};
    const firstGate = new Promise<void>((resolve) => {
      resumeFirst = resolve;
    });
    let paused = false;

    const { appended } = installFakeDom([{ cssRules: [{ cssText: ".base { color: black; }" }] }], {
      onReplace: async () => {
        if (!paused) {
          paused = true;
          releaseFirst();
          await firstGate;
        }
      },
    });

    const warming = warmLeavingLayer();
    await firstStarted;

    // A synchronous leave caches and adopts its own copy while the async warm-up is still paused.
    leavingLayer();
    const adoptedDuringLeave = appended[0]?.root?.adoptedStyleSheets;
    const syncCopy = adoptedDuringLeave?.[0];
    expect(syncCopy?.text).toBe(".base { color: black; }");

    // Finishing warm-up must keep the interleaved sync copy without swapping adoptedStyleSheets.
    resumeFirst();
    await warming;
    expect(appended[0]?.root?.adoptedStyleSheets?.[0]).toBe(syncCopy);
    expect(appended[0]?.root?.adoptedStyleSheets).toBe(adoptedDuringLeave);
  });

  test("warmLeavingLayer itself re-reads a cached sheet when its rule count changes (#4829)", async () => {
    const rules = [{ cssText: ".one { color: black; }" }];
    const { createdSheets, appended } = installFakeDom([{ cssRules: rules }]);

    await warmLeavingLayer();
    expect(createdSheets.reduce((s, sh) => s + sh.replaceCalls, 0)).toBe(1);
    expect(
      (appended[0]?.root?.adoptedStyleSheets ?? []).some((sh) => sh.text.includes(".two")),
    ).toBe(false);

    // Insert a rule into the same sheet object and re-run warmLeavingLayer without a sync leave.
    rules.push({ cssText: ".two { color: blue; }" });
    await warmLeavingLayer();
    expect(createdSheets.reduce((s, sh) => s + sh.replaceCalls, 0)).toBe(2);
    expect(
      (appended[0]?.root?.adoptedStyleSheets ?? []).some((sh) => sh.text.includes(".two")),
    ).toBe(true);

    // Delete the rule and verify warmLeavingLayer re-reads and drops it too.
    rules.pop();
    await warmLeavingLayer();
    expect(createdSheets.reduce((s, sh) => s + sh.replaceCalls, 0)).toBe(3);
    expect(
      (appended[0]?.root?.adoptedStyleSheets ?? []).some((sh) => sh.text.includes(".two")),
    ).toBe(false);
    expect(
      (appended[0]?.root?.adoptedStyleSheets ?? []).some((sh) => sh.text.includes(".one")),
    ).toBe(true);
  });

  test("scheduleWarmLeavingLayer queues no extra idle callbacks while a warm-up is in flight (#4829)", async () => {
    const idleQueue: (() => void)[] = [];
    vi.stubGlobal("requestIdleCallback", (cb: () => void) => {
      idleQueue.push(cb);
      return idleQueue.length;
    });

    let releaseFirst = () => {};
    const firstStarted = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let resumeFirst = () => {};
    const firstGate = new Promise<void>((resolve) => {
      resumeFirst = resolve;
    });

    installFakeDom([{ cssRules: [{ cssText: ".s1 { color: red; }" }] }], {
      onReplace: async () => {
        releaseFirst();
        await firstGate;
      },
    });

    scheduleWarmLeavingLayer();
    expect(idleQueue).toHaveLength(1);

    // Run the scheduled callback so warmScheduled is cleared while warming is in flight.
    idleQueue.shift()?.();
    await firstStarted;
    expect(idleQueue).toHaveLength(0);

    // Calling scheduleWarmLeavingLayer again while warming is in flight must queue nothing.
    scheduleWarmLeavingLayer();
    scheduleWarmLeavingLayer();
    expect(idleQueue).toHaveLength(0);

    resumeFirst();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  });

  test("synchronous fallback before warm-up caches sheets so the second call parses nothing", () => {
    let reads = 0;
    const { createdSheets } = installFakeDom([
      {
        cssRules: [
          {
            get cssText() {
              reads += 1;
              return ".x { opacity: 1; }";
            },
          },
        ],
      },
    ]);

    leavingLayer();
    expect(reads).toBe(1);
    const syncAfterFirst = createdSheets.reduce((s, sh) => s + sh.replaceSyncCalls, 0);

    leavingLayer();
    expect(reads).toBe(1);
    expect(createdSheets.reduce((s, sh) => s + sh.replaceSyncCalls, 0)).toBe(syncAfterFirst);
  });
});

describe("useFade and useExitToward schedule leaving-layer warm-up (#4824)", () => {
  function mountDomWithSheet() {
    const doc = new DOMParser().parseFromString(
      "<html><head></head><body></body></html>",
      "text/html",
    );
    const win = doc.defaultView;
    const fakeStyleSheets = [{ cssRules: [{ cssText: ".hook-test { opacity: 1; }" }] }];
    Object.defineProperty(doc, "styleSheets", {
      get: () => fakeStyleSheets,
      configurable: true,
    });
    class FakeCSSStyleSheet {
      text = "";
      async replace(css: string) {
        this.text = css;
        return this;
      }
      replaceSync(css: string) {
        this.text = css;
      }
    }
    const idleQueue: (() => void)[] = [];
    Object.assign(win, { reportError: () => undefined });
    const globals: Record<string, unknown> = {
      document: doc,
      window: win,
      HTMLElement: win.HTMLElement,
      Element: win.Element,
      Event: win.Event,
      Node: win.Node,
      CSSStyleSheet: FakeCSSStyleSheet,
      getComputedStyle: () => ({ opacity: "0", visibility: "hidden" }),
      requestIdleCallback: (cb: () => void) => {
        idleQueue.push(cb);
        return idleQueue.length;
      },
      IS_REACT_ACT_ENVIRONMENT: true,
    };
    for (const [k, v] of Object.entries(globals)) vi.stubGlobal(k, v);
    const container = doc.createElement("div", {});
    doc.body.append(container);
    const root: Root = createRoot(container);
    return { root, container, idleQueue };
  }

  test("useFade schedules idle warm-up when enabled and skips when disabled", async () => {
    const { root, container, idleQueue } = mountDomWithSheet();
    function FadeHarness({ on }: { on: boolean }) {
      const ref = useRef<HTMLDivElement>(null);
      useFade(ref, on);
      return createElement("div", { ref });
    }
    try {
      await act(() => root.render(createElement(FadeHarness, { on: false })));
      expect(idleQueue).toHaveLength(0);

      await act(() => root.render(createElement(FadeHarness, { on: true })));
      expect(idleQueue).toHaveLength(1);
    } finally {
      await act(() => root.unmount());
      container.remove();
    }
  });

  test("useExitToward schedules idle warm-up on mount", async () => {
    const { root, container, idleQueue } = mountDomWithSheet();
    function ExitHarness() {
      const ref = useRef<HTMLDivElement>(null);
      useExitToward(ref, null);
      return createElement("div", { ref });
    }
    try {
      await act(() => root.render(createElement(ExitHarness)));
      expect(idleQueue).toHaveLength(1);
    } finally {
      await act(() => root.unmount());
      container.remove();
    }
  });
});

describe("usesTwelveHour caching (#1741)", () => {
  test("constructs Intl.DateTimeFormat once per locale", () => {
    const spy = vi.spyOn(Intl, "DateTimeFormat");
    const first = usesTwelveHour("en-US");
    const second = usesTwelveHour("en-US");
    expect(first).toBe(true);
    expect(second).toBe(true);
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
