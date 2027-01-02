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

let bridgeOverrides: Record<string, unknown> = {};

const bridge = new Proxy(
  {},
  {
    get: (_target, name) => {
      if (typeof name === "string" && name in bridgeOverrides) return bridgeOverrides[name];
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
  win.reportError = () => undefined;
  Object.assign(globalThis, {
    window: win,
    document: dom,
    HTMLElement: win.HTMLElement,
    Element: win.Element,
    Node: win.Node,
    Event: win.Event,
    MouseEvent: win.MouseEvent,
    MutationObserver: win.MutationObserver,
    getComputedStyle:
      win.getComputedStyle ?? (() => ({ opacity: "1", visibility: "visible", display: "block" })),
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
  bridgeOverrides = {};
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

    // Look rows match the Check button's 处 in Chinese.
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
      "2 处需要留意",
    );
  });

  // protects=#4853 item 11: skipped unreadable file guidance in English is a complete sentence ending "then add it again."; fails_when=the sentence is missing "again."
  test("item 11: skipped.next.unreadable ends with 'then add it again.'", () => {
    expect(translate("en", "skipped.next.unreadable")).toBe(
      "It couldn’t be opened: check that it opens, then add it again.",
    );
  });

  // protects=#4863: changing Folder never flashes the previous Folder's unread files while the new list is loading; fails_when=useUnreadFiles returns stale files from the previous scope
  test("useUnreadFiles hides previous Folder's unread files immediately on Folder change (#4863)", async () => {
    const { useUnreadFiles } = await import("../../src/renderer/src/unreadFiles");
    let resolveSecond!: (files: UnreadFile[]) => void;
    const secondPromise = new Promise<UnreadFile[]>((resolve) => {
      resolveSecond = resolve;
    });
    let calls = 0;
    bridgeOverrides.listUnreadFiles = () => {
      calls += 1;
      if (calls === 1) {
        return Promise.resolve([
          {
            id: "a",
            name: "alpha.doc",
            reason: "format",
            extension: ".doc",
            documentId: null,
            pages: [],
          },
        ] satisfies UnreadFile[]);
      }
      return secondPromise;
    };

    let latest: UnreadFile[] = [];
    function Probe({ folderId }: { folderId: string }) {
      latest = useUnreadFiles({ folderIds: [folderId], tagIds: [], documentIds: [] });
      return null;
    }

    act(() => {
      root?.render(createElement(Probe, { folderId: "folder-a" }));
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(latest.map((f) => f.name)).toEqual(["alpha.doc"]);

    // Switch to folder-b while its list is still pending: must immediately show nothing, never alpha.doc.
    act(() => {
      root?.render(createElement(Probe, { folderId: "folder-b" }));
    });
    expect(latest).toEqual([]);

    await act(async () => {
      resolveSecond([
        {
          id: "b",
          name: "beta.doc",
          reason: "format",
          extension: ".doc",
          documentId: null,
          pages: [],
        },
      ]);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(latest.map((f) => f.name)).toEqual(["beta.doc"]);
  });

  // protects=#4863: a Meeting's Transcript that can't be read is listed on All (and under Unfiled); fails_when=filterUnreadFiles drops Meeting Transcripts because All lists the Meeting Mind instead of the Transcript Document
  test("allUnreadScope and filterUnreadFiles list unreadable Meeting Transcripts (#4863)", async () => {
    const { allUnreadScope, filterUnreadFiles } = await import("../../src/renderer/src/allUnread");
    const { NO_FOLDER_FILTER } = await import("../../src/renderer/src/allItems");
    const meetingItem = {
      key: "mind:m-1",
      ref: { kind: "mind" as const, id: "m-1" },
      name: "Weekly Standup",
      kind: "meeting" as const,
      folderId: null,
      linkedFolderId: null,
      placeId: null,
      madeBy: null,
      added: false,
      contentHash: null,
      canvasVersion: null,
      addedAt: "2026-05-01T00:00:00.000Z",
      changedAt: "2026-05-01T00:00:00.000Z",
      meetingMs: 60_000,
      status: null,
    };
    const docs = [{ id: "tr-1", meetingMindId: "m-1" }];
    const scope = allUnreadScope(
      new Set([NO_FOLDER_FILTER]),
      new Set([NO_FOLDER_FILTER]),
      [],
      [],
      [meetingItem],
      docs,
    );
    expect(scope).toEqual({ folderIds: [], tagIds: [], documentIds: ["tr-1"] });

    const unread: UnreadFile[] = [
      {
        id: "tr-1",
        name: "Transcript.vtt",
        reason: "damaged",
        extension: null,
        documentId: "tr-1",
        pages: [],
      },
    ];
    expect(
      filterUnreadFiles(unread, {
        shown: [meetingItem],
        documents: docs,
        batchIds: null,
        filter: "all",
        folderIds: new Set(),
        kinds: new Set(),
        search: "",
      }).map((f) => f.name),
    ).toEqual(["Transcript.vtt"]);
  });

  // protects=#4863: watchPageFeet watches only feet and their shell ancestors (typing/Enter/paste/list edits in a long Note measure nothing), reacts when a foot grows or leaves and returns, stops watching closed tabs, and clamps Saved line when foot exceeds container height; fails_when=editor edits trigger measurements, closed tabs stay observed, or a tall foot pushes PageFootToast off screen
  test("pageFoot watches only feet/shell, measures nothing on Note edits, handles foot grow/remove/return and closed tabs, and clamps tall feet (#4863)", async () => {
    const { clampedFootBottom, watchPageFeet } = await import("../../src/renderer/src/pageFoot");
    expect(clampedFootBottom(600, 12, 500, 40)).toBe(448);
    expect(clampedFootBottom(60, 12, 500, 40)).toBe(72);
    expect(clampedFootBottom(0, 12, 500, 40)).toBe(0);

    const observed = new Set<Element>();
    const unobserved: Element[] = [];
    const resizeCbs: (() => void)[] = [];
    class StubResizeObserver {
      constructor(cb: () => void) {
        resizeCbs.push(cb);
      }
      observe(el: Element) {
        observed.add(el);
      }
      unobserve(el: Element) {
        observed.delete(el);
        unobserved.push(el);
      }
      disconnect() {
        observed.clear();
      }
    }
    vi.stubGlobal("ResizeObserver", StubResizeObserver);

    const tab = document.createElement("div");
    const row = document.createElement("div");
    const col = document.createElement("div");
    const scroller = document.createElement("div");
    scroller.className = "mind-scroller";
    const editor = document.createElement("div");
    editor.className = "ProseMirror";
    scroller.appendChild(editor);
    const foot = document.createElement("div");
    foot.setAttribute("data-page-foot", "");
    col.append(scroller, foot);
    row.appendChild(col);
    tab.appendChild(row);
    container.appendChild(tab);

    let measures = 0;
    const stop = watchPageFeet(tab, () => {
      measures += 1;
    });
    expect(measures).toBe(1);
    expect(observed.has(foot)).toBe(true);

    // Typing, pressing Enter, pasting, and adding a list inside the Note must trigger ZERO measurements.
    measures = 0;
    for (let i = 0; i < 10; i += 1) {
      const p = document.createElement("p");
      p.textContent = `Paragraph ${i}`;
      editor.appendChild(p);
    }
    const ul = document.createElement("ul");
    ul.appendChild(document.createElement("li"));
    editor.appendChild(ul);
    await new Promise((r) => setTimeout(r, 10));
    expect(measures).toBe(0);

    // Foot grows -> ResizeObserver fires measure.
    for (const cb of resizeCbs) cb();
    expect(measures).toBe(1);

    // Foot goes away -> measured and unobserved; foot comes back -> measured and re-observed.
    measures = 0;
    foot.remove();
    await new Promise((r) => setTimeout(r, 10));
    expect(measures).toBe(1);
    expect(unobserved).toContain(foot);

    measures = 0;
    const foot2 = document.createElement("div");
    foot2.setAttribute("data-page-foot", "");
    col.appendChild(foot2);
    await new Promise((r) => setTimeout(r, 10));
    expect(measures).toBe(1);
    expect(observed.has(foot2)).toBe(true);

    // Closing the tab (removing its shell row) unobserves foot2 and stops measuring mutations inside it.
    measures = 0;
    row.remove();
    await new Promise((r) => setTimeout(r, 10));
    expect(observed.has(foot2)).toBe(false);
    measures = 0;
    col.appendChild(document.createElement("div"));
    await new Promise((r) => setTimeout(r, 10));
    expect(measures).toBe(0);

    stop();

    // Viewer scrollers (.viewer-backdrop, .viewer-grid-scroll) measure nothing when rows are added, while the Saved line still follows the viewer's foot.
    const viewerTab = document.createElement("div");
    const viewerShell = document.createElement("div");
    const backdrop = document.createElement("div");
    backdrop.className = "viewer-backdrop";
    const gridScroll = document.createElement("div");
    gridScroll.className = "viewer-grid-scroll";
    const viewerFoot = document.createElement("div");
    viewerFoot.setAttribute("data-page-foot", "");
    viewerShell.append(backdrop, gridScroll, viewerFoot);
    viewerTab.appendChild(viewerShell);
    container.appendChild(viewerTab);

    let viewerMeasures = 0;
    const stopViewer = watchPageFeet(viewerTab, () => {
      viewerMeasures += 1;
    });
    expect(viewerMeasures).toBe(1);
    expect(observed.has(viewerFoot)).toBe(true);

    viewerMeasures = 0;
    for (let i = 0; i < 20; i += 1) {
      backdrop.appendChild(document.createElement("div"));
      gridScroll.appendChild(document.createElement("tr"));
    }
    await new Promise((r) => setTimeout(r, 10));
    expect(viewerMeasures).toBe(0);

    // Viewer foot resize / removal / return still triggers measurement.
    for (const cb of resizeCbs) cb();
    expect(viewerMeasures).toBeGreaterThanOrEqual(1);
    viewerMeasures = 0;
    viewerFoot.remove();
    await new Promise((r) => setTimeout(r, 10));
    expect(viewerMeasures).toBe(1);
    stopViewer();
  });

  // protects=#4863: Settings -> Privacy does not render the "not available" wording while choices are still loading; fails_when=privacy.intro or privacy.aiUse.private appears when choices is null
  test("PrivacySettings and AiUseSettings do not flash 'not available' wording while choices load (#4863)", async () => {
    await setLanguage("en");
    const { useAppStore } = await import("../../src/renderer/src/store");
    const { AiUseSettings } = await import("../../src/renderer/src/components/AiUseSettings");
    const { PrivacySettings } = await import("../../src/renderer/src/components/PrivacySettings");

    act(() => {
      root?.render(createElement(AiUseSettings, { usageDataAvailable: null }));
    });
    expect(container.textContent).not.toContain(translate("en", "privacy.aiUse.private"));
    expect(container.textContent).not.toContain(translate("en", "privacy.aiUse.private.usageData"));

    act(() => {
      root?.render(createElement(AiUseSettings, { usageDataAvailable: true }));
    });
    expect(container.textContent).toContain(translate("en", "privacy.aiUse.private.usageData"));

    useAppStore.setState({ privacy: null });
    const never = () => new Promise(() => {});
    bridgeOverrides.listRegisteredDataFlows = never;
    bridgeOverrides.listNetworkTraffic = never;
    bridgeOverrides.getPrivacySettings = never;
    bridgeOverrides.listTranscriptionServices = never;
    act(() => {
      root?.render(createElement(PrivacySettings));
    });
    expect(container.textContent).not.toContain(translate("en", "privacy.intro"));
    expect(container.textContent).not.toContain(translate("en", "privacy.intro.usageData"));
    expect(container.textContent).not.toContain(translate("en", "privacy.aiUse.private"));
  });

  // protects=#4884: a descendant inside a Note's foot growing by a class change alone moves the Saved line (PageFootToast) with it while Note edits still trigger zero measurements; fails_when=watchPageFeet misses subtree class changes inside a foot
  test("a class change inside a Note foot triggers measurement and moves PageFootToast (#4884)", async () => {
    const { PageFootToast } = await import("../../src/renderer/src/components/PageFootToast");

    let footHeight = 48;
    const shell = document.createElement("div");
    shell.getBoundingClientRect = () =>
      ({ left: 0, right: 1200, top: 0, bottom: 800, width: 1200, height: 800 }) as DOMRect;
    const col = document.createElement("div");
    const scroller = document.createElement("div");
    scroller.className = "mind-scroller";
    const editor = document.createElement("div");
    editor.className = "ProseMirror";
    scroller.appendChild(editor);
    const foot = document.createElement("div");
    foot.setAttribute("data-page-foot", "");
    const askBox = document.createElement("div");
    askBox.className = "note-ask-box";
    foot.appendChild(askBox);
    foot.getBoundingClientRect = () =>
      ({
        left: 0,
        right: 1200,
        top: 800 - footHeight,
        bottom: 800,
        width: 1200,
        height: footHeight,
      }) as DOMRect;
    col.append(scroller, foot);
    container.appendChild(shell);

    const toastR = createRoot(shell);
    try {
      act(() => {
        toastR.render(
          createElement(PageFootToast, { shown: true }, createElement("span", null, "Saved")),
        );
      });
      shell.insertBefore(col, shell.firstChild);
      const wrapper = shell.lastElementChild as HTMLElement;
      wrapper.getBoundingClientRect = () =>
        ({ left: 500, right: 700, top: 700, bottom: 740, width: 200, height: 40 }) as DOMRect;

      // Re-render to run watchPageFeet with `col` already inside `shell`.
      act(() => {
        toastR.render(
          createElement(PageFootToast, { shown: false }, createElement("span", null, "Saved")),
        );
      });
      act(() => {
        toastR.render(
          createElement(PageFootToast, { shown: true }, createElement("span", null, "Saved")),
        );
      });
      expect(wrapper.style.bottom).toBe("60px");

      // Grow the foot solely by toggling a class on its descendant (no ResizeObserver callback).
      footHeight = 112;
      await act(async () => {
        askBox.classList.add("is-expanded");
        await new Promise((r) => setTimeout(r, 10));
      });
      expect(wrapper.style.bottom).toBe("124px");
    } finally {
      act(() => {
        toastR.unmount();
      });
    }
  });

  // protects=#4884: if getPrivacySettings fails and never loads choices, PrivacySettings and AiUseSettings fall back to the unavailable wording rather than staying empty forever; fails_when=choices stays null and omits privacy.aiUse.private and privacy.intro
  test.each(["en", "zh-CN"] as const)(
    "PrivacySettings and AiUseSettings show unavailable wording when privacy choices fail to load (%s) (#4884)",
    async (language) => {
      await setLanguage(language);
      const { useAppStore } = await import("../../src/renderer/src/store");
      const { PrivacySettings } = await import("../../src/renderer/src/components/PrivacySettings");

      useAppStore.setState({ privacy: null });
      const never = () => new Promise(() => {});
      bridgeOverrides.listRegisteredDataFlows = never;
      bridgeOverrides.listNetworkTraffic = never;
      bridgeOverrides.listTranscriptionServices = never;
      bridgeOverrides.getPrivacySettings = () => Promise.reject(new Error("privacy read failed"));

      await act(async () => {
        root?.render(createElement(PrivacySettings));
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(container.textContent).toContain(translate(language, "privacy.intro"));
      expect(container.textContent).toContain(translate(language, "privacy.aiUse.private"));
      expect(container.textContent).not.toContain(
        translate(language, "privacy.aiUse.private.usageData"),
      );
    },
  );

  // protects=#4884: watchPageFeet keeps watching a connected parent after its foot is removed so a returning foot is seen, and drops it once the parent leaves the container even if still connected elsewhere; fails_when=keptParents drops a connected parent early or leaks one moved outside container
  test("watchPageFeet keeps parents when a foot is removed and drops them when moved outside container (#4884)", async () => {
    const { watchPageFeet } = await import("../../src/renderer/src/pageFoot");
    const host = document.createElement("div");
    const outer = document.createElement("div");
    const inner = document.createElement("div");
    const foot = document.createElement("div");
    foot.setAttribute("data-page-foot", "");
    inner.appendChild(foot);
    outer.appendChild(inner);
    host.appendChild(outer);
    container.appendChild(host);

    let measures = 0;
    const stop = watchPageFeet(host, () => {
      measures += 1;
    });
    expect(measures).toBe(1);

    // Removing the foot keeps `inner` watched while it stays inside `host`.
    measures = 0;
    foot.remove();
    await new Promise((r) => setTimeout(r, 10));
    expect(measures).toBe(1);

    // A returning foot inside `inner` is detected immediately.
    measures = 0;
    const returned = document.createElement("div");
    returned.setAttribute("data-page-foot", "");
    inner.appendChild(returned);
    await new Promise((r) => setTimeout(r, 10));
    expect(measures).toBe(1);

    // Removing the foot and moving `inner` into document.body (connected, but outside `host`) drops it from keptParents.
    returned.remove();
    document.body.appendChild(inner);
    await new Promise((r) => setTimeout(r, 10));
    expect(inner.isConnected).toBe(true);
    expect(host.contains(inner)).toBe(false);

    measures = 0;
    inner.appendChild(document.createElement("div"));
    await new Promise((r) => setTimeout(r, 10));
    expect(measures).toBe(0);

    inner.remove();
    stop();
  });

  // protects=#4884: UndoPill at the window's bottom-left edge stays clear of non-overlapping feet, lifts above overlapping feet, and clamps inside the window's top edge when a foot is taller than the window; fails_when=UndoPill overlaps a bottom-left foot or is pushed off the top edge
  test("UndoPill at the window's edge clears overlapping feet and clamps when the foot is tall (#4884)", async () => {
    await setLanguage("en");
    const { UndoPill } = await import("../../src/renderer/src/components/UndoPill");
    const { SidebarControlContext } = await import(
      "../../src/renderer/src/components/SidebarToggle"
    );
    const { useUndo } = await import("../../src/renderer/src/undo");

    let cardHeight = 600;
    let footTop = 540;
    let footChildLeft = 400;
    const footChildRight = 900;

    const card = document.createElement("div");
    card.getBoundingClientRect = () =>
      ({
        left: 0,
        right: 1200,
        top: 0,
        bottom: cardHeight,
        width: 1200,
        height: cardHeight,
      }) as DOMRect;
    const foot = document.createElement("div");
    foot.setAttribute("data-page-foot", "");
    foot.getBoundingClientRect = () =>
      ({
        left: 0,
        right: 1200,
        top: footTop,
        bottom: cardHeight,
        width: 1200,
        height: Math.max(0, cardHeight - footTop),
      }) as DOMRect;
    const footInner = document.createElement("div");
    footInner.getBoundingClientRect = () =>
      ({
        left: footChildLeft,
        right: footChildRight,
        top: footTop,
        bottom: cardHeight,
        width: footChildRight - footChildLeft,
        height: Math.max(0, cardHeight - footTop),
      }) as DOMRect;
    foot.appendChild(footInner);
    container.appendChild(card);

    const makeLine = (id: number) => ({ id, note: () => "Renamed note" });
    useUndo.setState({ line: makeLine(77), places: [] });

    const cardRoot = createRoot(card);
    try {
      act(() => {
        cardRoot.render(
          createElement(
            SidebarControlContext.Provider,
            {
              value: {
                hidden: true,
                peeking: false,
                toggle: () => undefined,
                takeRefocus: () => false,
              },
            },
            createElement(UndoPill),
          ),
        );
      });
      card.insertBefore(foot, card.firstChild);
      const anchor = card.querySelector<HTMLElement>('[data-testid="undo-pill-place"]');
      if (!anchor) throw new Error("Missing undo-pill-place.");
      anchor.getBoundingClientRect = () =>
        ({ left: 8, right: 220, top: 552, bottom: 592, width: 212, height: 40 }) as DOMRect;

      // 1. Foot content [400..900] does not overlap the pill at the left edge [8..220] -> stays at bottom edge.
      act(() => {
        useUndo.setState({ line: makeLine(78) });
      });
      expect(anchor.style.bottom).toBe("");

      // 2. Foot content reaches into [160..900] -> overlaps pill [8..220] and lifts 60 + 8 = 68px.
      footChildLeft = 160;
      act(() => {
        useUndo.setState({ line: makeLine(79) });
      });
      expect(anchor.style.bottom).toBe("68px");

      // 3. Foot taller than the window (700px in a 500px window) -> clamped to 500 - 40 - 8 = 452px.
      cardHeight = 500;
      footTop = -200;
      act(() => {
        useUndo.setState({ line: makeLine(80) });
      });
      expect(anchor.style.bottom).toBe("452px");
    } finally {
      act(() => {
        cardRoot.unmount();
      });
      useUndo.setState({ line: null, places: [] });
    }
  });
});
