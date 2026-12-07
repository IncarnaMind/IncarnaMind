/**
 * All's Check state chips, per-kind marks, and Folder column rendered from `core.checkStates`
 * (#4169, #4170): never-checked items show no chip; Checking n of m, Checked, and n to look at
 * show on grid cards and in the list's Check column in the check's colours; loose items leave the
 * Folder cell empty; each kind gets its own small tile mark.
 */
import { DOMParser } from "linkedom";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { CheckItem, CheckItemState } from "../../src/core/api";
import type { AllItem } from "../../src/renderer/src/allItems";
import { documentOf } from "../helpers/storeDocuments";

const itemOf = (
  over: Partial<AllItem> & Pick<AllItem, "key" | "ref" | "name" | "kind">,
): AllItem => ({
  folderId: null,
  linkedFolderId: null,
  placeId: null,
  madeBy: null,
  added: over.ref.kind === "document",
  contentHash: over.ref.kind === "document" ? `hash-${over.ref.id}` : null,
  canvasVersion: over.ref.kind === "canvas" ? 1 : null,
  addedAt: "2026-11-01T09:00:00.000Z",
  changedAt: "2026-11-02T09:00:00.000Z",
  meetingMs: null,
  status: over.ref.kind === "document" ? "ready" : null,
  ...over,
});

const ITEMS: readonly AllItem[] = [
  itemOf({
    key: "mind:unchecked",
    ref: { kind: "mind", id: "unchecked" },
    name: "Loose draft",
    kind: "note",
  }),
  itemOf({
    key: "mind:checking",
    ref: { kind: "mind", id: "checking" },
    name: "In progress memo",
    kind: "note",
    folderId: "folder-clients",
  }),
  itemOf({
    key: "document:checked",
    ref: { kind: "document", id: "checked" },
    name: "Verified report",
    kind: "docx",
    folderId: "folder-clients",
  }),
  itemOf({
    key: "canvas:look",
    ref: { kind: "canvas", id: "look" },
    name: "Board brief",
    kind: "page",
    madeBy: "Claude Code",
    added: false,
  }),
  itemOf({
    key: "document:deck",
    ref: { kind: "document", id: "deck" },
    name: "Q4 review",
    kind: "pptx",
    madeBy: "Claude Code",
    added: false,
  }),
  itemOf({
    key: "document:sheet",
    ref: { kind: "document", id: "sheet" },
    name: "Budget 2026",
    kind: "xlsx",
    madeBy: "Claude Code",
    added: false,
  }),
  itemOf({
    key: "mind:meeting",
    ref: { kind: "mind", id: "meeting" },
    name: "Harbour standup",
    kind: "meeting",
    meetingMs: 25 * 60_000,
  }),
  itemOf({
    key: "document:pdf",
    ref: { kind: "document", id: "pdf" },
    name: "Tide tables",
    kind: "pdf",
  }),
];

function stateFor(item: CheckItem): CheckItemState {
  if (item.kind === "note" && item.mindId === "checking") {
    return {
      item,
      targetId: "checking",
      kind: "checking",
      done: 3,
      total: 12,
      look: 0,
      checkedAt: null,
    };
  }
  if (item.kind === "file" && item.documentId === "checked") {
    return {
      item,
      targetId: "file:checked:hash-checked",
      kind: "checked",
      done: 5,
      total: 5,
      look: 0,
      checkedAt: "2026-11-03T10:00:00.000Z",
    };
  }
  if (item.kind === "canvas" && item.canvasId === "look") {
    return {
      item,
      targetId: "canvas:look:1",
      kind: "checked",
      done: 4,
      total: 4,
      look: 2,
      checkedAt: "2026-11-03T11:00:00.000Z",
    };
  }
  return { item, targetId: null, kind: "not-checked", done: 0, total: 0, look: 0, checkedAt: null };
}

async function mountAllItems(grid: boolean, language: "en" | "zh-CN") {
  const doc = new DOMParser().parseFromString(
    "<html><head></head><body></body></html>",
    "text/html",
  );
  const checkStates = vi.fn(async (asked: CheckItem[]) => asked.map(stateFor));
  const bridge = new Proxy(
    {
      on: () => () => undefined,
      checkStates,
      readVersionText: vi.fn(async () => ({ pages: [] })),
    },
    {
      get: (target, name) =>
        name in target ? target[name as keyof typeof target] : vi.fn(async () => []),
    },
  );
  class FakeResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  const win = Object.assign(doc.defaultView, {
    incarnamind: bridge,
    ResizeObserver: FakeResizeObserver,
    reportError: () => undefined,
    matchMedia: () => ({ matches: true }),
    localStorage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined },
  });
  const saved = new Map<string, unknown>();
  const globals: Record<string, unknown> = {
    document: doc,
    window: win,
    HTMLElement: win.HTMLElement,
    Element: win.Element,
    Event: win.Event,
    Node: win.Node,
    MutationObserver: win.MutationObserver,
    ResizeObserver: FakeResizeObserver,
    localStorage: win.localStorage,
    requestAnimationFrame: (run: () => void) => {
      run();
      return 0;
    },
    cancelAnimationFrame: () => undefined,
    navigator: { platform: "MacIntel", languages: [language] },
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [key, value] of Object.entries(globals)) {
    saved.set(key, (globalThis as Record<string, unknown>)[key]);
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }

  vi.resetModules();
  const [{ AllItems }, { kindMarkTone }, { useAppStore }] = await Promise.all([
    import("../../src/renderer/src/components/all/AllItems"),
    import("../../src/renderer/src/components/all/AllParts"),
    import("../../src/renderer/src/store"),
  ]);
  useAppStore.setState({
    library: {
      groups: [
        {
          id: "folder-clients",
          name: "Clients",
          description: "",
          parentId: null,
          boundFolderId: null,
          countsOwnFiles: false,
          keepInside: false,
          createdAt: "2026-11-01T00:00:00.000Z",
          updatedAt: "2026-11-01T00:00:00.000Z",
        },
      ],
      assignments: [],
      deletedGroups: [],
      settings: {
        classifier: { kind: "automatic" },
        organizeWith: null,
        automatic: false,
        taggingStopped: [],
      },
      asksFor: [],
      reviewCount: 0,
    },
    folders: [],
    documents: [
      documentOf("deck", {
        name: "Q4 review",
        kind: "pptx",
        notCited: true,
        handedBy: "Claude Code",
        contentHash: "hash-deck",
      }),
    ],
  });

  const scroller = globalThis.document.createElement("div");
  Object.defineProperty(win.HTMLElement.prototype, "clientWidth", {
    get: () => 960,
    configurable: true,
  });
  Object.defineProperty(win.HTMLElement.prototype, "offsetTop", {
    get: () => 0,
    configurable: true,
  });
  Object.defineProperty(scroller, "clientHeight", { value: 900, configurable: true });
  Object.defineProperty(scroller, "scrollTop", { value: 0, writable: true, configurable: true });
  const container = globalThis.document.createElement("div");
  scroller.appendChild(container);
  doc.body.appendChild(scroller);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      createElement(AllItems, {
        shown: ITEMS,
        grid,
        scroller: scroller as unknown as HTMLElement,
        opened: new Map(),
        snippets: new Map(),
        now: new Date("2026-11-04T09:00:00.000Z"),
      }),
    );
  });
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });

  return {
    container,
    checkStates,
    kindMarkTone,
    unmount: async () => {
      await act(async () => root.unmount());
      for (const [key, value] of saved) {
        if (value === undefined) delete (globalThis as Record<string, unknown>)[key];
        else Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
      }
    },
  };
}

let cleanup: (() => Promise<void>) | null = null;
afterEach(async () => {
  if (cleanup) {
    const fn = cleanup;
    cleanup = null;
    await fn();
  }
});

describe("AllItems Check states, per-kind marks, and loose Folder cells (#4169)", () => {
  test.each([
    ["grid", "en", "Checking 3 of 12", "Checked", "2 to look at"],
    ["list", "en", "Checking 3 of 12", "Checked", "2 to look at"],
    ["grid", "zh-CN", "正在核对 3/12", "已核对", "2 处需要看"],
    ["list", "zh-CN", "正在核对 3/12", "已核对", "2 处需要看"],
  ] as const)(
    "%s (%s): never-checked has no chip; Checking, Checked, and look render with check tones and per-kind marks",
    async (mode, language, checkingText, checkedText, lookText) => {
      const mounted = await mountAllItems(mode === "grid", language);
      cleanup = mounted.unmount;

      expect(mounted.checkStates).toHaveBeenCalledTimes(1);
      const cellOf = (key: string) =>
        mounted.container.querySelector(`[data-item="${key}"]`) as HTMLElement | null;
      const chipOf = (key: string) =>
        cellOf(key)?.querySelector('[data-testid="all-check"]') as HTMLElement | null;
      const markOf = (key: string) =>
        cellOf(key)?.querySelector('[data-testid="all-kind-mark"]') as HTMLElement | null;

      expect(chipOf("mind:unchecked")).toBeNull();
      expect(chipOf("document:pdf")).toBeNull();

      const checkingChip = chipOf("mind:checking");
      expect(checkingChip?.textContent).toBe(checkingText);
      expect(checkingChip?.getAttribute("data-tone")).toBe("checking");
      expect(checkingChip?.querySelector(".bg-accent")).not.toBeNull();

      const checkedChip = chipOf("document:checked");
      expect(checkedChip?.textContent).toBe(checkedText);
      expect(checkedChip?.getAttribute("data-tone")).toBe("checked");
      expect(checkedChip?.className).toContain("bg-success-wash");
      expect(checkedChip?.className).toContain("text-success");

      const lookChip = chipOf("canvas:look");
      expect(lookChip?.textContent).toBe(lookText);
      expect(lookChip?.getAttribute("data-tone")).toBe("look");
      expect(lookChip?.className).toContain("bg-warning-wash");
      expect(lookChip?.className).toContain("text-warning");

      expect(markOf("document:checked")?.getAttribute("data-kind-tone")).toBe("word");
      expect(markOf("document:deck")?.getAttribute("data-kind-tone")).toBe("deck");
      expect(markOf("document:sheet")?.getAttribute("data-kind-tone")).toBe("workbook");
      expect(markOf("canvas:look")?.getAttribute("data-kind-tone")).toBe("page");
      expect(markOf("mind:meeting")?.getAttribute("data-kind-tone")).toBe("meeting");
      expect(markOf("mind:unchecked")?.getAttribute("data-kind-tone")).toBe("note");
      expect(markOf("document:pdf")?.getAttribute("data-kind-tone")).toBe("pdf");
      expect(mounted.kindMarkTone("pdf")).toBe("pdf");
      expect(mounted.kindMarkTone("web")).toBe("web");
      expect(mounted.kindMarkTone("html")).toBe("web");
      expect(mounted.kindMarkTone("csv")).toBe("workbook");
      expect(mounted.kindMarkTone("rtf")).toBe("word");
      expect(mounted.kindMarkTone("image")).toBe("page");
      expect(mounted.kindMarkTone("transcript")).toBe("meeting");
      for (const fileKind of ["text", "markdown"] as const) {
        expect(mounted.kindMarkTone(fileKind)).toBe("file");
      }

      if (mode === "grid") {
        const deckMeta = cellOf("document:deck")?.querySelector('[data-testid="all-meta"]');
        expect(deckMeta?.textContent).toContain(
          language === "en" ? "Deck · Claude Code · Not cited" : "演示文稿 · Claude Code · 不引用",
        );
        expect(deckMeta?.querySelector('[data-testid="document-not-cited"]')).not.toBeNull();
      } else {
        expect(
          cellOf("document:deck")?.querySelector('[data-testid="document-not-cited"]')?.textContent,
        ).toBe(language === "en" ? "Not cited" : "不引用");
        expect(
          cellOf("document:deck")?.querySelector('[data-testid="all-check-cell"]')?.textContent,
        ).toBe("");
        expect(
          cellOf("mind:unchecked")?.querySelector('[data-testid="all-folder"]')?.textContent,
        ).toBe("");
        expect(
          cellOf("canvas:look")?.querySelector('[data-testid="all-folder"]')?.textContent,
        ).toBe("");
        expect(
          cellOf("mind:checking")?.querySelector('[data-testid="all-folder"]')?.textContent,
        ).toBe("Clients");
      }
    },
  );
});
