import { DOMParser } from "linkedom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import type { AgentPairing, Settings, UnreadFile } from "../../src/core/api";
import { type AllItem, NO_FOLDER_FILTER } from "../../src/renderer/src/allItems";
import { allUnreadScope, filterUnreadFiles } from "../../src/renderer/src/allUnread";
import { showAllOf, useAllView } from "../../src/renderer/src/allView";
import { pickFiles } from "../../src/renderer/src/filePicker";
import { footClearanceIn } from "../../src/renderer/src/pageFoot";
import { translate } from "../../src/shared/i18n";

const bridge = new Proxy(
  {},
  {
    get: (_target, name) => {
      if (name === "getAiUseStatus") return async () => ({ entries: 0 });
      if (name === "on") return () => () => undefined;
      return async () => undefined;
    },
  },
);

let root: Root | null = null;
let container: HTMLElement;

function installDom() {
  const dom = new DOMParser().parseFromString(
    "<!doctype html><html><head></head><body><div id='root'></div></body></html>",
    "text/html",
  );
  const win = dom.defaultView as unknown as Record<string, unknown>;
  win.incarnamind = bridge;
  win.incarnamindFiles = bridge;
  Object.assign(globalThis, {
    window: win,
    document: dom,
    HTMLElement: win.HTMLElement,
    Element: win.Element,
    Node: win.Node,
    Event: win.Event,
    MouseEvent: win.MouseEvent,
    IS_REACT_ACT_ENVIRONMENT: true,
    ResizeObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  });
  const el = dom.getElementById("root");
  if (!el) throw new Error("Missing root element.");
  container = el;
  root = createRoot(container);
}

beforeEach(() => {
  installDom();
});

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  root = null;
  vi.restoreAllMocks();
});

async function setLanguage(language: "en" | "zh-CN") {
  const { useAppStore } = await import("../../src/renderer/src/store");
  useAppStore.setState({
    settings: { language } as unknown as Settings,
  });
}

describe("first-hour alpha.10 fixes (#4853)", () => {
  // protects=#4853 item 1: clicking All in the sidebar or running Open All always clears an active Folder filter, even when All is behind another tab, and ⌘-click still opens to the side; fails_when=openLibrary is called without "all" so the Folder filter sticks
  test("item 1: SidebarAll and Open All clear any Folder filter", async () => {
    const { useAppStore } = await import("../../src/renderer/src/store");
    const { SidebarAll } = await import("../../src/renderer/src/components/SidebarAll");
    const calls: unknown[][] = [];
    const originalOpenLibrary = useAppStore.getState().openLibrary;
    useAppStore.setState({
      settings: { user: { language: "en" } } as unknown as Settings,
      library: {
        groups: [
          { id: "folder-1", name: "Deals", description: "", parentId: null, boundFolderId: null },
        ],
      } as never,
      openLibrary: ((...args: unknown[]) => {
        calls.push(args);
        if (args[0] === "all") showAllOf(null);
      }) as typeof originalOpenLibrary,
    });
    showAllOf("folder-1");
    expect(useAllView.getState().folderIds.has("folder-1")).toBe(true);

    act(() => {
      root?.render(createElement(SidebarAll));
    });
    const button = container.querySelector<HTMLButtonElement>('[data-testid="sidebar-all"]');
    if (!button) throw new Error("Missing sidebar-all button.");

    act(() => {
      button.dispatchEvent(
        Object.assign(new Event("click", { bubbles: true }), { metaKey: false, ctrlKey: false }),
      );
    });
    expect(calls[0]).toEqual(["all", { side: false }]);
    expect(useAllView.getState().folderIds.size).toBe(0);

    // ⌘-click keeps opening to the side while clearing the filter.
    showAllOf("folder-1");
    act(() => {
      button.dispatchEvent(
        Object.assign(new Event("click", { bubbles: true }), { metaKey: true, ctrlKey: false }),
      );
    });
    expect(calls[1]).toEqual(["all", { side: true }]);
    expect(useAllView.getState().folderIds.size).toBe(0);

    // Command palette "Open All" also clears any Folder filter.
    showAllOf("folder-1");
    const { libraryCommands } = await import("../../src/renderer/src/commands/library");
    const openAll = libraryCommands.find((cmd) => cmd.id === "library.open");
    openAll?.run({ surface: "mind", selection: [] } as never);
    expect(calls[2]).toEqual(["all"]);
    expect(useAllView.getState().folderIds.size).toBe(0);

    useAppStore.setState({ openLibrary: originalOpenLibrary });
  });

  // protects=#4853 item 2: pickFiles attaches a hidden out-of-layout <input type="file"> and removes it on cancel or pick; fails_when=the input is visible in layout or leaks in document.body
  test("item 2: pickFiles keeps the file input hidden out of layout and cleans up on cancel", () => {
    let clicked = false;
    const origCreate = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation(((tag: string) => {
      const el = origCreate(tag);
      if (tag === "input") {
        (el as HTMLInputElement).click = () => {
          clicked = true;
        };
      }
      return el;
    }) as typeof document.createElement);

    let cancelled = false;
    const input = pickFiles({
      accept: "image/*",
      multiple: true,
      onPick: () => undefined,
      onCancel: () => {
        cancelled = true;
      },
    });
    expect(clicked).toBe(true);
    expect(input.hidden).toBe(true);
    expect(input.style.display).toBe("none");
    expect(input.getAttribute("aria-hidden")).toBe("true");
    expect(input.tabIndex).toBe(-1);
    expect(document.body.contains(input)).toBe(true);

    input.dispatchEvent(new Event("cancel"));
    expect(cancelled).toBe(true);
    expect(document.body.contains(input)).toBe(false);
  });

  // protects=#4853 item 4: footClearanceIn measures any visible [data-page-foot] in a container and respects horizontal overlap; fails_when=a foot's height is ignored or a non-overlapping foot lifts the pill
  test("item 4: footClearanceIn computes clearance above visible feet with horizontal check", () => {
    const card = document.createElement("div");
    const foot = document.createElement("div");
    foot.setAttribute("data-page-foot", "");
    const inner = document.createElement("div");
    foot.append(inner);
    card.append(foot);

    card.getBoundingClientRect = () =>
      ({ left: 0, right: 1200, top: 0, bottom: 800, width: 1200, height: 800 }) as DOMRect;
    foot.getBoundingClientRect = () =>
      ({ left: 0, right: 1200, top: 740, bottom: 800, width: 1200, height: 60 }) as DOMRect;
    inner.getBoundingClientRect = () =>
      ({ left: 400, right: 900, top: 748, bottom: 788, width: 500, height: 40 }) as DOMRect;

    // Centered toast (no horizontal filter): clears the full 60px foot.
    expect(footClearanceIn(card)).toBe(60);
    // Pill sitting in the left gutter [8..260] does not overlap [400..900].
    expect(footClearanceIn(card, { left: 8, right: 260 })).toBe(0);
    // Pill reaching into [8..440] overlaps [400..900] and clears 60px.
    expect(footClearanceIn(card, { left: 8, right: 440 })).toBe(60);
  });

  // protects=#4853 item 5: Settings › Privacy AI use record omits the usage-data weekly-count clause when usage data is unavailable in this build; fails_when=AiUseSettings contradicts "IncarnaMind collects no usage data"
  test.each(["en", "zh-CN"] as const)(
    "item 5: AiUseSettings matches usageData availability (%s)",
    async (language) => {
      await setLanguage(language);
      const { AiUseSettings } = await import("../../src/renderer/src/components/AiUseSettings");

      await act(async () => {
        root?.render(createElement(AiUseSettings, { usageDataAvailable: false }));
      });
      expect(container.textContent).toContain(translate(language, "privacy.aiUse.private"));
      expect(container.textContent).not.toContain(
        language === "en" ? "weekly count" : "每周发送核对次数",
      );

      await act(async () => {
        root?.render(createElement(AiUseSettings, { usageDataAvailable: true }));
      });
      expect(container.textContent).toContain(
        translate(language, "privacy.aiUse.private.usageData"),
      );
    },
  );

  // protects=#4853 item 6: a Folder's page in All scopes unread files to that Folder (and matches search/filter/unfiled) rather than showing global unread counts; fails_when=another Folder's unreadable files leak into a clean Folder's count
  test("item 6: allUnreadScope and filterUnreadFiles scope unreadable files to the active Folder and filters", () => {
    const groups = [
      { id: "folder-a", boundFolderId: "disk-a" },
      { id: "folder-b", boundFolderId: null },
    ];
    const items: AllItem[] = [
      {
        key: "document:doc-a",
        ref: { kind: "document", id: "doc-a" },
        name: "Locked",
        kind: "pdf",
        folderId: "folder-a",
        linkedFolderId: null,
        placeId: "disk-a",
        madeBy: null,
        added: true,
        contentHash: null,
        canvasVersion: null,
        addedAt: "2026-01-01T00:00:00.000Z",
        changedAt: "2026-01-01T00:00:00.000Z",
        meetingMs: null,
        status: "failed",
      },
      {
        key: "document:doc-b",
        ref: { kind: "document", id: "doc-b" },
        name: "Clean",
        kind: "pdf",
        folderId: "folder-b",
        linkedFolderId: null,
        placeId: null,
        madeBy: null,
        added: true,
        contentHash: "h",
        canvasVersion: null,
        addedAt: "2026-01-01T00:00:00.000Z",
        changedAt: "2026-01-01T00:00:00.000Z",
        meetingMs: null,
        status: "ready",
      },
    ];
    const unread: UnreadFile[] = [
      {
        id: "doc-a",
        name: "Locked.pdf",
        reason: "password",
        extension: null,
        documentId: "doc-a",
        pages: [],
      },
      {
        id: "/disk-a/Notes.pages",
        name: "Notes.pages",
        reason: "format",
        extension: ".pages",
        documentId: null,
        pages: [],
      },
    ];

    // Viewing Folder A includes both Folder A and its bound disk folder.
    expect(allUnreadScope(new Set(["folder-a"]), new Set(["folder-a"]), groups, [], items)).toEqual(
      { folderIds: ["folder-a", "disk-a"], tagIds: [], documentIds: [] },
    );

    // Viewing Folder B scopes only to Folder B, and filtering against Folder B's shown items drops Folder A's doc.
    expect(allUnreadScope(new Set(["folder-b"]), new Set(["folder-b"]), groups, [], items)).toEqual(
      { folderIds: ["folder-b"], tagIds: [], documentIds: [] },
    );
    expect(
      filterUnreadFiles(unread, {
        shown: [items[1] as AllItem],
        batchIds: null,
        filter: "all",
        folderIds: new Set(["folder-b"]),
        kinds: new Set(),
        search: "",
      }).map((f) => f.name),
    ).toEqual(["Notes.pages"]);

    // Filtering to Meetings hides unsupported disk files too.
    expect(
      filterUnreadFiles(unread, {
        shown: [],
        batchIds: null,
        filter: "meetings",
        folderIds: new Set(),
        kinds: new Set(),
        search: "",
      }),
    ).toEqual([]);

    // Filtering to Not in a Folder with no unfiled Documents returns "none".
    expect(
      allUnreadScope(new Set([NO_FOLDER_FILTER]), new Set([NO_FOLDER_FILTER]), groups, [], items),
    ).toBe("none");
  });

  // protects=#4853 item 7: CheckCardHead shows Partly checked / 部分已核对 when unchecked sentences remain beside edited ones, and Checked / 已核对 when only edited sentences wait, never Not checked yet; fails_when=either head says Not checked yet or omits the changed-since line
  test.each(["en", "zh-CN"] as const)(
    "item 7: CheckCardHead distinguishes Partly checked and Checked on partly-checked Notes (%s)",
    async (language) => {
      await setLanguage(language);
      const { CheckCardHead } = await import("../../src/renderer/src/editor/CheckCardHead");
      const doc = new Y.Doc();

      // Some waiting sentences were never checked (1 edited, 6 never checked): Partly checked / 部分已核对.
      act(() => {
        root?.render(
          createElement(CheckCardHead, {
            stage: {
              kind: "partly-checked",
              at: "2026-11-02T21:00:00.000Z",
              edited: 1,
              sentences: 7,
            },
            doc,
            mindId: "mind-1",
            checkedBy: null,
            onNext: () => undefined,
          }),
        );
      });
      const partlyHead = container.querySelector('[data-testid="check-card-head"]');
      expect(partlyHead?.textContent).toContain(translate(language, "checks.head.partly"));
      expect(partlyHead?.textContent).not.toContain(translate(language, "checks.head.notChecked"));
      const changed = container.querySelector('[data-testid="check-card-changed"]');
      expect(changed?.textContent).toBe(translate(language, "checks.head.changed.one"));

      // Only edited sentences wait (1 edited of 1 waiting): Checked / 已核对 with the changed-since line.
      act(() => {
        root?.render(
          createElement(CheckCardHead, {
            stage: {
              kind: "partly-checked",
              at: "2026-11-02T21:00:00.000Z",
              edited: 1,
              sentences: 1,
            },
            doc,
            mindId: "mind-1",
            checkedBy: null,
            onNext: () => undefined,
          }),
        );
      });
      const checkedHead = container.querySelector('[data-testid="check-card-head"]');
      expect(checkedHead?.textContent).toContain(
        translate(language, "health.state.checked.noTime"),
      );
      expect(checkedHead?.textContent).not.toContain(translate(language, "checks.head.notChecked"));
      expect(container.querySelector('[data-testid="health-toCheck"]')?.textContent).toContain(
        translate(language, "checks.head.changed.one"),
      );
    },
  );

  // protects=#4853 item 10: a workbook's check card in Chinese uses neutral counts (处) for rows and the Ask-to-fix button, never 句, while Notes keep 句; fails_when=workbook rows or button say 句 in zh-CN
  test("item 10: workbook check rows and Ask button use neutral counts (处) in Chinese", async () => {
    await setLanguage("zh-CN");
    const { HealthCardBody } = await import("../../src/renderer/src/editor/HealthCardBody");
    const { AskAgentAllButton } = await import("../../src/renderer/src/editor/AskAgentAll");
    const agent = { id: "a1", name: "Claude Code" } as AgentPairing;

    act(() => {
      root?.render(
        createElement(
          "div",
          null,
          createElement(HealthCardBody, {
            testId: "file",
            stage: { kind: "done", at: "2026-11-02T21:00:00.000Z" },
            rows: [
              { row: "look", places: [1, 2, 3] },
              { row: "notYetCited", places: [4, 5] },
            ],
            neutralCount: true,
            onRow: null,
            problem: null,
            everyResult: null,
            onAgain: null,
          }),
          createElement(AskAgentAllButton, {
            editor: {} as never,
            mindId: "m1",
            ask: { agent, count: 3 },
            primary: true,
            disabled: false,
            neutralCount: true,
            onAsked: () => undefined,
          }),
        ),
      );
    });
    expect(container.querySelector('[data-testid="file-health-look"]')?.textContent).toBe(
      "3 处需要留意",
    );
    expect(container.querySelector('[data-testid="file-health-notYetCited"]')?.textContent).toBe(
      "2 处可添加引用",
    );
    expect(container.querySelector('[data-testid="badge-ask-agent-all"]')?.textContent).toBe(
      "交给 Claude Code 修改这 3 处",
    );
    expect(container.textContent).not.toContain("句");

    // Notes (neutralCount false) keep 句.
    act(() => {
      root?.render(
        createElement(HealthCardBody, {
          testId: "note",
          stage: { kind: "done", at: "2026-11-02T21:00:00.000Z" },
          rows: [{ row: "look", places: [1, 2] }],
          onRow: null,
          problem: null,
          everyResult: null,
          onAgain: null,
        }),
      );
    });
    expect(container.querySelector('[data-testid="note-health-look"]')?.textContent).toBe(
      "2 句需要留意",
    );
  });

  // protects=#4853 item 11: skipped unreadable file guidance in English is a complete sentence ending "then add it again."; fails_when=the sentence is missing "again."
  test("item 11: skipped.next.unreadable ends with 'then add it again.'", () => {
    expect(translate("en", "skipped.next.unreadable")).toBe(
      "It couldn’t be opened: check that it opens, then add it again.",
    );
  });
});
