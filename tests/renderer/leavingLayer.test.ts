import { afterEach, describe, expect, test, vi } from "vitest";
import {
  leavingLayer,
  resetLeavingLayerForTests,
  warmLeavingLayer,
} from "../../src/renderer/src/leavingLayer";
import { usesTwelveHour } from "../../src/shared/dates";

interface FakeSheet {
  cssRules: { cssText: string }[];
  text: string;
  replaceCalls: number;
  replaceSyncCalls: number;
  replace(css: string): Promise<FakeSheet>;
  replaceSync(css: string): void;
}

function installFakeDom(initialSheets: { cssRules: { cssText: string }[] }[]) {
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

describe("leavingLayer pre-warming and per-sheet caching (#1741)", () => {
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
    // Warm-up parsed both app stylesheets asynchronously via replace() and built the override sheet once.
    const asyncParses = createdSheets.reduce((s, sh) => s + sh.replaceCalls, 0);
    expect(asyncParses).toBe(2);
    expect(cssTextReads).toBe(3);

    const syncBefore = createdSheets.reduce((s, sh) => s + sh.replaceSyncCalls, 0);
    const readsBefore = cssTextReads;
    const adoptedBefore = appended[0]?.root?.adoptedStyleSheets;

    // First synchronous call on a user click: zero replaceSync, zero cssText serialization, same adopted sheets.
    leavingLayer();
    expect(createdSheets.reduce((s, sh) => s + sh.replaceSyncCalls, 0)).toBe(syncBefore);
    expect(cssTextReads).toBe(readsBefore);
    expect(appended[0]?.root?.adoptedStyleSheets).toBe(adoptedBefore);
    expect(appended[0]?.popoverOpen).toBe(true);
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
